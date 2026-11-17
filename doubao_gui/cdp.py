# -*- coding: utf-8 -*-
"""cdp.py —— 专属 Chrome + CDP 自动化（Python 版）。

页面内执行的 JS 片段与 Node 版逐字一致（CDP 在浏览器里跑的是 JS，无需翻译）:
SIDEBAR_HELPERS / LOGIN_MARKER_FN / PROBE_FN / recent_conv 枚举 / 坐标定位与点击。
"""
import base64
import json
import os
import random
import re
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request

import websocket  # websocket-client

from browser import find_browser
from setting import settings, DOUBAO_URL, DEFAULT_CDP_PORT
from utils import log, sleep, rand, now_str
from db import state_write  # 状态文件写统一入口（withLock 边界; 编排层不直接 _atomic_write_json）
from pure_crypto import encrypt_publish_config, decrypt_publish_config  # S4: 会话状态加密落盘

# 兼容 re-export: 既有调用点 `from cdp import DEFAULT_CDP_PORT`（selftest 步骤 11 等）
__all__ = ["CDP_SEND_TIMEOUT", "RECENT_CONV_EVAL_TIMEOUT", "SESSION_STATE_FILE",
           "resolve_cdp_config", "cdp_alive", "CDPError", "raise_cdp_error", "auto_port",
           "CdpClient", "Page", "NetworkListener", "DataPacket", "ensure_chrome",
           "close_chrome", "CdpCollector", "DEFAULT_CDP_PORT", "DOUBAO_URL"]

def _env_float(name, dflt):
    """环境变量 → float 的宽容解析: 非数字/非正数打 warn 回落默认。此前 float() 在
    DOUBAO_CDP_TIMEOUT=60s 这类值上于 import 期直接抛 ValueError, GUI 起不来。"""
    raw = os.environ.get(name)
    if raw is None or str(raw).strip() == "":
        return dflt
    try:
        v = float(str(raw).strip())
    except ValueError:
        log.warn(f"环境变量 {name}={raw!r} 不是数字，回退默认值 {dflt}")
        return dflt
    if v != v or v in (float("inf"), float("-inf")) or v <= 0:
        log.warn(f"环境变量 {name}={raw!r} 不是合法正数，回退默认值 {dflt}")
        return dflt
    return v


# P8: CDP 单请求超时此前硬编码 60s —— recent_conv 全量枚举是"一次 evaluate 内跑最多 300 页
# fetch"的长操作，大会话账号（>1000 会话）必然撞线。现在默认值可被环境变量覆盖，
# 长操作在调用点显式传更长上限（只是天花板, 枚举正常结束就立刻返回）。
CDP_SEND_TIMEOUT = _env_float("DOUBAO_CDP_TIMEOUT", 60)
# recent_conv 枚举上限: 300 页 × (fetch ~3s + 0.25s 间隔) ≈ 975s, 取 1200s 留裕量
RECENT_CONV_EVAL_TIMEOUT = _env_float("DOUBAO_CDP_ENUM_TIMEOUT", 1200)

# 会话持久化: 登录态导出/注入文件（落在账号工作区根，与 Node 端约定同格式互通——
# Node 侧落地前以本文件注释为格式契约）:
# {"version":1, "exportedAt":<可读时间>, "url":<导出时页面>,
#  "cookies":[CDP Storage.getCookies 原样条目（name/value/domain/path/secure/httpOnly/
#             sameSite/expires/priority）],
#  "storage":{"origin":<导出 origin>, "localStorage":{k:v}, "sessionStorage":{k:v}}}
SESSION_STATE_FILE = "session_state.json"
_SESSION_COOKIE_FIELDS = ("name", "value", "domain", "path", "secure", "httpOnly",
                          "sameSite", "expires", "priority", "sameParty")
_STATE_PLAIN_HINT_SHOWN = False


def _is_doubao_cookie(ck):
    """S4（导出侧, 严格）: cookie 域必须显式为 doubao.com 及其子域（domain 可带前导点）。
    Storage.getCookies 是浏览器全量 Cookie, 导出不该触其它域的凭据。"""
    d = str((ck or {}).get("domain") or "").lstrip(".").lower().rstrip(".")
    return d == "doubao.com" or d.endswith(".doubao.com")


def _cookie_domain_injectable(ck):
    """S3（注入侧）: 显式 domain 必须是 doubao.com/子域；无 domain 的条目允许 —— 兜底 url
    固定为注入目标页（DOUBAO_URL 常量），不用文件里攻击者可控的 state.url 定域。"""
    d = str((ck or {}).get("domain") or "").strip()
    if not d:
        return True
    d = d.lstrip(".").lower().rstrip(".")
    return d == "doubao.com" or d.endswith(".doubao.com")


def write_session_state(path, state):
    """S4: 会话状态落盘 —— 设置了 DOUBAO_PUBLISH_MASTER_KEY 时复用 DPE1 加密格式
    （publish.json 凭据同一套主口令与 pure_crypto 实现）; 未设置时明文落盘并警示一次
    （工作区是可搬移目录, 明文 Cookie 罐 = 账号接管凭据; 建议设置主口令后再发布/采集）。"""
    global _STATE_PLAIN_HINT_SHOWN
    master_key = os.environ.get("DOUBAO_PUBLISH_MASTER_KEY") or ""
    if master_key:
        text = encrypt_publish_config(state, master_key)
        # 统一 JSON 容器（旧版/未设主口令的读取端可识别 _fmt 标记）
        state_write(path, {"_fmt": "DPE1", "_payload": text})
    else:
        if not _STATE_PLAIN_HINT_SHOWN:
            _STATE_PLAIN_HINT_SHOWN = True
            log.warn("  session_state.json 以明文保存（含豆包登录 Cookie，等同账号凭据）—— "
                     "设置 DOUBAO_PUBLISH_MASTER_KEY 后将加密落盘；分享工作区整包前请删除该文件")
        state_write(path, state)


def read_session_state(path):
    """S4: 读取会话状态（兼容两形态）: DPE1 加密容器（需主口令）/ 明文 JSON（旧版与未设主口令）。
    加密但无主口令/口令错误 → 抛错（绝不静默当无登录态处理 —— 与 publish.json 同边界）。"""
    if not path or not os.path.exists(path):
        raise RuntimeError(f"会话状态文件不存在: {path}")
    with open(path, "r", encoding="utf-8") as f:
        raw = f.read()
    try:
        j = json.loads(raw)
    except Exception as e:
        raise RuntimeError(f"会话状态文件不是合法 JSON（{e}）: {path}")
    if isinstance(j, dict) and j.get("_fmt") == "DPE1":
        master_key = os.environ.get("DOUBAO_PUBLISH_MASTER_KEY") or ""
        if not master_key:
            raise RuntimeError(f"检测到加密的会话状态 {path}，但未设置 DOUBAO_PUBLISH_MASTER_KEY —— 无法解密")
        return decrypt_publish_config(j.get("_payload") or "", master_key)
    if not isinstance(j, dict):
        raise RuntimeError("会话状态文件格式异常（顶层不是对象）")
    return j


def resolve_cdp_config(ws_root, chrome_path=None, port=None, profile_dir=None, url=None, headless=False,
                       existing_only=False):
    """chrome 路径解析改走 browser.find_browser() 三级策略（运行时/捆绑/系统 Chrome→Edge）。
    port="auto" → auto_port() 在 9600-59600 取空闲端口（⑧）。
    existing_only=True → 端口无浏览器监听时报错而不启动新进程（复用/接管已运行实例的官方路径）。
    port 支持 "host:port" 形态（接管远端/本机非默认地址的已运行调试端口）; host 缺省 127.0.0.1 ——
    但「启动新进程」只允许回环: CDP 调试端口强制绑 127.0.0.1（--remote-debugging-address），
    非 127.0.0.1 地址只走「探测→附着」接管路径，绝不 spawn（非回环被拒, SECURITY-v1.0.0 §5 第 2 条）。"""
    if chrome_path:
        chrome = chrome_path
    else:
        found, _src = find_browser()
        chrome = found or "chrome.exe"
    host = "127.0.0.1"
    # accounts.json 手填非数字 port（"9222a"/None/""）时 int() 会抛 ValueError 击穿整个启动流程,
    # 回退默认端口并 warn（与 Node Number(port) || DEFAULT 语义一致）。port="auto" 走自动分配。
    if isinstance(port, str) and port.strip().lower() == "auto":
        port_n = auto_port()
        log.info(f"CDP 端口自动分配: {port_n}")
    else:
        raw_port = port
        if isinstance(raw_port, str):
            # "127.0.0.1:9222" / "192.168.1.10:9222" 形态: 拆出 host（接管已运行实例用）
            m = re.match(r"^\[([0-9A-Fa-f:]+)\]:(\d+)$", raw_port.strip()) or \
                re.match(r"^(\d{1,3}(?:\.\d{1,3}){3}):(\d+)$", raw_port.strip())
            if m:
                host, raw_port = m.group(1), m.group(2)
        try:
            port_n = int(raw_port) if raw_port not in (None, "") else DEFAULT_CDP_PORT
            if port_n <= 0:
                raise ValueError(f"非法端口: {port!r}")
        except (TypeError, ValueError):
            log.warn(f"CDP 端口配置非法（{port!r}），已回退默认端口 {DEFAULT_CDP_PORT}")
            port_n = DEFAULT_CDP_PORT
    return {
        "chromePath": chrome,
        "profileDir": profile_dir or os.path.join(ws_root, "chrome-profile"),
        "host": host,
        "port": port_n,
        "url": url or DOUBAO_URL,
        "headless": bool(headless),
        "existing_only": bool(existing_only),
        "stepDelay": settings.STEP_DELAY,
    }


# 一次性 HTTP 探测通道（⑧ 接管模式）: trust_env=False + keep_alive=False 的等价实现 ——
# urllib 默认 opener 会读 http_proxy/https_proxy 环境变量把 127.0.0.1 探测请求发进代理
# （无 no_proxy 时直接失败或被代理劫持），这里显式 ProxyHandler({}) 清空代理；
# Connection: close 禁连接复用，每次探测都是独立一次性连接。
_HTTP_ONCE_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _http_json(url, timeout=5):
    req = urllib.request.Request(url, headers={"Connection": "close"})
    with _HTTP_ONCE_OPENER.open(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def probe_debug_endpoint(host, port, timeout=1.5):
    """对 <host>:<port>/json/version 做一次性探测（trust_env=False, keep_alive=False）。
    返回 version dict（含 webSocketDebuggerUrl）= 有 CDP 浏览器在监听（可复用/接管已运行实例）；
    返回 None = 无 CDP 应答（端口空闲，或被非 CDP 服务占用）。"""
    try:
        info = _http_json(f"http://{host}:{port}/json/version", timeout=timeout)
    except Exception:
        return None
    return info if isinstance(info, dict) and info.get("webSocketDebuggerUrl") else None


def port_listening(port, host="127.0.0.1", timeout=0.6):
    """TCP 层探测端口是否被任何进程监听（区分「空闲」与「被占用但不是 CDP」）。"""
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True
    except OSError:
        return False


def cdp_alive(port):
    return probe_debug_endpoint("127.0.0.1", port) is not None


def _list_num(v):
    """宽松数值解析（Node Number() 语义，水位线用）: 解析失败返回 0。"""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return 0
    if f != f or f in (float("inf"), float("-inf")):
        return 0
    return f


# ================= ⑧ CDP 单一错误出口（错误串 → 领域异常映射） =================

class CDPError(RuntimeError):
    """CDP 领域异常（RuntimeError 子类 —— 既有 except RuntimeError 调用方不破坏）。
    kind ∈ node-gone / context-gone / target-closed / connection-closed / timeout / internal / unknown;
    携带 method 与原始错误串，调用方可按 kind 决定重试或放弃。"""

    def __init__(self, method, message, kind="unknown", params=None):
        super().__init__(f"CDP {method}: {message}")
        self.method = method
        self.message = str(message or "")
        self.kind = kind
        self.params = dict(params or {})


_CDP_ERROR_KINDS = (
    ("No node with given id", "node-gone"),
    ("Node with given id does not belong to the document", "node-gone"),
    ("Could not compute box quad", "node-gone"),
    ("Cannot find context with specified id", "context-gone"),
    ("Cannot find default execution context", "context-gone"),
    ("Execution context was destroyed", "context-gone"),
    ("Inspected target navigated or closed", "target-closed"),
    ("Target closed", "target-closed"),
    ("Session closed", "session-closed"),
    ("WebSocket is closed", "connection-closed"),
    ("connection already closed", "connection-closed"),
    ("Timed out", "timeout"),
    ("timed out", "timeout"),
    ("Internal error", "internal"),
)


def _cdp_error_of(method, error_obj, params=None):
    """协议 error 对象/错误串 → CDPError 领域异常（不抛出, 供 send 的 ignore 判定复用）。"""
    msg = ""
    if isinstance(error_obj, dict):
        msg = str(error_obj.get("message") or error_obj.get("data") or json.dumps(error_obj)[:200])
    else:
        msg = str(error_obj or "")
    for pat, kind in _CDP_ERROR_KINDS:
        if pat in msg:
            return CDPError(method, msg, kind, params)
    return CDPError(method, msg or "未知错误", "unknown", params)


def _ignore_hit(err, ignore):
    """`_ignore` 逐点声明命中判定: ignore 元素 = CDPError.kind 或错误串子串。"""
    for want in ignore or ():
        w = str(want)
        if w == getattr(err, "kind", None) or (w and w in getattr(err, "message", "")):
            return True
    return False


def raise_cdp_error(method, error_obj, params=None):
    """CDP 调用统一单一出口: 协议 error 对象/错误串 → 领域异常。未知错误包 CDPError(kind=unknown)。
    （DrissionPage raise_error 思路: 所有出口走同一处映射，_ignore 由调用方逐点声明。）"""
    raise _cdp_error_of(method, error_obj, params)


# ================= ⑧ auto_port: 9600-59600 随机取空闲端口（占位 + TTL + 孤儿清理） =================

_AUTO_PORT_DIR = os.path.join(tempfile.gettempdir(), "doubao-cdp-ports")
_AUTO_PORT_TTL = settings.AUTO_PORT_TTL  # 秒: 占位文件过期即可被其他进程复用（孤儿清理）


def auto_port(low=None, high=None, ttl_sec=None):
    """在 [low, high]（默认 9600-59600, setting.settings.AUTO_PORT_*）随机取空闲端口并写占位
    标记（防多进程并发选中同一端口）。占位带 mtime TTL，孤儿自动清理；bind 探测兜底真实可用性。"""
    low = settings.AUTO_PORT_LOW if low is None else low
    high = settings.AUTO_PORT_HIGH if high is None else high
    ttl_sec = _AUTO_PORT_TTL if ttl_sec is None else ttl_sec
    try:
        os.makedirs(_AUTO_PORT_DIR, exist_ok=True)
        now = time.time()
        for fn in os.listdir(_AUTO_PORT_DIR):  # 孤儿清理
            fp = os.path.join(_AUTO_PORT_DIR, fn)
            try:
                if now - os.path.getmtime(fp) > ttl_sec:
                    os.remove(fp)
            except OSError:
                pass
    except OSError:
        pass  # 占位目录不可用（只读 tmp 等）→ 退化为纯 bind 探测
    for _ in range(settings.AUTO_PORT_RETRY):
        p = random.randint(low, high)
        marker = os.path.join(_AUTO_PORT_DIR, f"port-{p}.tmp")
        claimed = False
        try:
            fd = os.open(marker, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            try:
                os.write(fd, str(os.getpid()).encode("utf-8"))
            finally:
                os.close(fd)
            claimed = True
        except FileExistsError:
            continue
        except OSError:
            claimed = False
        s = socket.socket()
        bound = False
        try:
            s.bind(("127.0.0.1", p))
            bound = True
            return p
        except OSError:
            continue
        finally:
            try:
                s.close()
            except Exception:
                pass
            # PY2-01（增补轮三）: bind 成功时保留占位标记 —— 此前 finally 无条件删除，
            # 「防多进程并发选中同一端口」的设计完全失效（返回端口到 Chrome 真正监听之间
            # 是空窗，另一进程可重复选中同端口各自 spawn）。占位交由 mtime TTL/孤儿清理回收，
            # TTL 过期后仍有 bind 探测兜底真实可用性。
            if claimed and not bound:
                try:
                    os.remove(marker)
                except OSError:
                    pass
    raise RuntimeError(f"auto_port: [{low}, {high}] 内重试 {settings.AUTO_PORT_RETRY} 次未找到空闲端口")


class CdpClient:
    """极简 CDP 客户端（websocket-client + 读线程）—— Driver 内核只做四件事（⑧/借鉴 DrissionPage）:
      ① 回环地址建连（connect 只对 http://host:port/json/version 的一次性探测结果建 ws）;
      ② 按 id 关联响应（pending 表: id → fut, 读线程唤醒）;
      ③ 按 sessionId 分派事件（on_event(fn, session_id=None): 指定 session 的监听者只收该
         session 的事件, 未指定的收全部 —— 常规事件带 sessionId, 浏览器级事件不带）;
      ④ 断线回调（读线程退出路径清空队列并回调 owner._on_disconnect + on_disconnect 注册的钩子;
         失效状态显式炸: 断线后所有 send 抛约定 RuntimeError, 绝不静默假死）。"""

    def __init__(self, ws, owner=None):
        self.ws = ws
        self.owner = owner
        self.next_id = 0
        self.lock = threading.Lock()
        self.pending = {}
        # listeners: (fn, session_id|None) 元组; session_id=None 表示不过滤
        self.listeners = []
        self.disconnect_hooks = []
        self.closed = False
        self.reader = None

    @classmethod
    def connect(cls, port, owner=None, host="127.0.0.1"):
        # PY-07（增补轮三）: /json/version 探测尊重 host —— resolve_cdp_config 支持
        # 「192.168.x.x:9222」远端接管形态（探测/_find_target 都用 cfg.host），但此前 connect
        # 把 host 写死 127.0.0.1: 远端接管必失败；若本机恰有同端口调试浏览器还会错误附着。
        info = _http_json(f"http://{host}:{port}/json/version")
        ws_url = info["webSocketDebuggerUrl"]
        # Chrome 校验 Origin 头: websocket-client 默认会带 Origin → 403, 必须 suppress
        # socket 层不设超时: 此前 timeout=30 让 websocket-client 在 30s 无帧时抛
        # WebSocketTimeoutException, 被 reader 的 except 吞掉后读线程退出并清空 pending ——
        # 连接假死（后续 send 全拿到"CDP 连接已关闭"）。send 侧已有独立超时（CDP_SEND_TIMEOUT）,
        # socket 不需要自己的超时。
        ws = websocket.create_connection(ws_url, timeout=None, enable_multithread=True, suppress_origin=True)
        client = cls(ws, owner=owner)

        def reader():
            # 读线程的退出条件只有两个: close() 主动断开, 或持续读失败判定真·断线。
            # 单帧读失败（含历史遗留的空闲超时/网络抖动）绝不能退出 —— 退出即清空 pending,
            # 所有在途请求被唤醒成"连接已关闭", 连接整体假死。此时只记 warn 并 continue 重试。
            soft_fail = 0
            try:
                while not client.closed:
                    try:
                        raw = ws.recv()
                        if not raw:
                            break  # 对端正常关闭
                        soft_fail = 0
                        client._handle(json.loads(raw))
                    except Exception as e:
                        if client.closed:
                            break  # close() 主动断开: 正常退出路径
                        if isinstance(e, websocket.WebSocketConnectionClosedException):
                            break  # 对端已关闭连接: 真断线, 立即退出并唤醒在途请求（不反复重试）
                        soft_fail += 1
                        if soft_fail <= 3 or soft_fail % 20 == 0:
                            log.warn(f"CDP 读线程单帧读取失败（第 {soft_fail} 次，继续重试，不清空在途请求）: {e}")
                        if soft_fail > 200:
                            break  # 长时间持续失败 → 判定真断线, 走退出路径唤醒 pending
                        time.sleep(min(0.1 * soft_fail, 1.0))
            finally:
                # 退出路径统一收尾（try/finally 保证任何 break/异常路径都执行）:
                # 先回写 closed 标记 —— ensure() 借此识别死连接不再复用; 再唤醒并清空在途请求;
                # 最后回调 owner._on_disconnect / on_disconnect 钩子（断线回调④: 失效状态显式炸,
                # owner 可借机复位连接缓存 —— 下次 ensure() 走重连而不是复用死连接）。
                client.closed = True
                for fut in list(client.pending.values()):
                    try:
                        fut["err"] = RuntimeError("CDP 连接已关闭")
                        fut["event"].set()
                    except Exception:
                        pass
                client.pending.clear()
                client._fire_disconnect()

        t = threading.Thread(target=reader, daemon=True)
        t.start()
        client.reader = t
        return client

    def _handle(self, msg):
        if "id" in msg:
            fut = self.pending.pop(msg["id"], None)
            if fut:
                fut["msg"] = msg
                fut["event"].set()
        else:
            sid = msg.get("sessionId")
            for fn, want_sid in list(self.listeners):
                if want_sid is not None and want_sid != sid:
                    continue  # 按 sessionId 分派: 指定了 session 的监听者只收该 session 的事件
                try:
                    fn(msg)
                except Exception:
                    pass

    def on_event(self, fn, session_id=None):
        """注册事件监听。session_id=None 收全部事件; 指定则只收该 sessionId 的事件。"""
        self.listeners.append((fn, session_id))

    def on_disconnect(self, fn):
        """注册断线钩子（读线程退出路径回调, 与 owner._on_disconnect 并行）。"""
        self.disconnect_hooks.append(fn)

    def _fire_disconnect(self):
        for fn in list(self.disconnect_hooks):
            try:
                fn()
            except Exception:
                pass
        owner = self.owner
        if owner is not None and hasattr(owner, "_on_disconnect"):
            try:
                owner._on_disconnect(self)
            except Exception:
                pass

    def send(self, method, params=None, session_id=None, timeout=None, ignore=()):
        """CDP 调用统一出口。ignore（DrissionPage `_ignore` 逐点声明语义）: 本调用点声明要容忍的
        错误 —— 元素可以是 CDPError.kind（"node-gone"/"context-gone"/…）或错误串子串;
        命中则返回 {} 而不抛错。除 ignore 显式声明的点之外, 任何协议错误一律经 raise_cdp_error
        单一出口炸成领域异常（调用方按 kind 决定重试或放弃）。"""
        if self.closed:
            # 死连接直接炸成约定 RuntimeError（而非底层 WebSocketConnectionClosedException）
            raise RuntimeError("CDP 连接已关闭")
        with self.lock:
            self.next_id += 1
            mid = self.next_id
            payload = {"id": mid, "method": method, "params": params or {}}
            if session_id:
                payload["sessionId"] = session_id
            fut = {"event": threading.Event(), "msg": None, "err": None}
            self.pending[mid] = fut
            try:
                self.ws.send(json.dumps(payload))
            except Exception as e:
                # 发送失败=连接已断: 立刻摘除在途记录（否则每次失败泄漏一条 pending）,
                # 并抛约定 RuntimeError（「断线即炸」共同约束, 调用方按可预期错误处理）
                self.pending.pop(mid, None)
                raise RuntimeError(f"CDP 连接已关闭（发送失败: {e}）") from e
        if not fut["event"].wait(timeout=CDP_SEND_TIMEOUT if timeout is None else timeout):
            self.pending.pop(mid, None)
            raise RuntimeError(f"CDP 请求超时: {method}（等待 {CDP_SEND_TIMEOUT if timeout is None else timeout:.0f}s）")
        if fut["err"]:
            raise fut["err"]
        msg = fut["msg"]
        if "error" in msg:
            # ⑧ 单一错误出口: 协议 error 统一映射成 CDPError 领域异常（RuntimeError 子类），
            # params 附请求参数（args）供诊断; ignore 命中（kind 或错误串子串）→ 本调用点容忍
            err = _cdp_error_of(method, msg["error"], payload.get("params") or payload)
            if not _ignore_hit(err, ignore):
                raise err
            return {}
        return msg.get("result", {})

    def wait_silent(self, timeout=10.0, poll=0.05):
        """等待全部在途请求收敛（DrissionPage wait_silent 语义, 以 pending 表为在途计数）:
        pending 清空即静默。超时返回 False（仍可能有在途请求）。"""
        deadline = time.time() + max(0.0, float(timeout))
        while time.time() < deadline:
            if not self.pending and not self.closed:
                return True
            if self.closed:
                return False
            time.sleep(poll)
        return not self.pending and not self.closed

    def close(self):
        """显式回收: 断开 websocket 让阻塞在 recv() 的读线程退出, 并清空 listeners 破坏引用环。
        此前全库无一处关闭, 连接与守护读线程只能等 GC。"""
        if self.closed:
            return
        self.closed = True
        self.listeners.clear()
        try:
            self.ws.close()
        except Exception:
            pass
        t = self.reader
        if t is not None and t is not threading.current_thread():
            try:
                t.join(timeout=2)
            except Exception:
                pass


class Page:
    """附着到某个 page target 的会话封装: evaluate / screenshot。"""

    def __init__(self, client, session_id):
        self.client = client
        self.sessionId = session_id

    def evaluate(self, src, timeout=None):
        r = self.client.send("Runtime.evaluate", {
            "expression": src, "returnByValue": True, "awaitPromise": True, "userGesture": True,
        }, self.sessionId, timeout=timeout)
        if r.get("exceptionDetails"):
            d = r["exceptionDetails"]
            desc = (d.get("exception") or {}).get("description") or d.get("text") or "unknown"
            raise RuntimeError(f"页面执行失败: {desc}")
        return r.get("result", {}).get("value")

    def screenshot(self, file_path):
        r = self.client.send("Page.captureScreenshot", {"format": "png"}, self.sessionId)
        with open(file_path, "wb") as f:
            f.write(base64.b64decode(r["data"]))
        return file_path


# ================= ⑧/B4 抓包监听: Network 事件 → DataPacket「请求/响应/包体/失败信息」四段式 ==========
# 借鉴 DrissionPage Listener/DataPacket 的状态机形态（勿拷代码）: requestWillBeSent 建包、
# responseReceived 挂响应、loadingFinished 取包体、loadingFailed 记失败信息 —— 失败包同样入队
# （is_failed=True，绝不丢包）; _running 计数支撑 wait_silent（网络静默判定）;
# responseReceivedExtraInfo 的 ExtraInfo 合并进响应段（headers/statusCode 以 ExtraInfo 为准）。
# 字段清单（与 Node 端抓包实现核对的双端契约，Node 侧落地时逐字段对齐）:
#   请求段: requestId/url/method/headers/postData
#   响应段: status/statusText/headers/mimeType/remoteIPAddress(+fromExtraInfo 合并标记)
#   包体段: body/bodyBase64（loadingFinished 后按需 getResponseBody 拉取）
#   失败段: failure{errorText,canceled}/is_failed

class DataPacket:
    """一次请求的四段式容器: 请求/响应/包体/失败信息（失败包也入队）。"""

    def __init__(self, request_id, url, method, headers=None, post_data=None, ts=None):
        self.request_id = request_id
        self.url = url
        self.method = method
        self.request_headers = dict(headers or {})
        self.post_data = post_data
        self.response = None          # 响应段: {status, statusText, headers, mimeType, ...}
        self.extra_info = None        # ExtraInfo 原始段（合并进 response 后仍留档）
        self.body = None              # 包体段（文本）
        self.body_base64 = None       # 包体段（二进制原样 base64）
        self.failure = None           # 失败段: {errorText, canceled}
        self.is_failed = False
        self.ts = ts if ts is not None else time.time()

    def to_dict(self):
        """四段式快照（与 Node 端抓包结果做字段级核对时的对齐形态）。"""
        return {"requestId": self.request_id, "request": {"url": self.url, "method": self.method,
                                                          "headers": self.request_headers,
                                                          "postData": self.post_data},
                "response": self.response, "body": self.body, "bodyBase64": self.body_base64,
                "failure": self.failure, "isFailed": self.is_failed, "ts": self.ts}


class NetworkListener:
    """Network 域事件 → DataPacket 状态机（按 sessionId 过滤, 借助 client.on_event 的分派）。"""

    def __init__(self, client, session_id=None, res_types=None):
        self.client = client
        self.session_id = session_id
        self.res_types = set(res_types) if res_types else None  # None = 不过滤资源类型
        self.packets = []
        self.by_request_id = {}
        self._running = 0            # 在途请求计数（requestWillBeSent ++, loadingFinished/Failed --）
        self._running_lock = threading.Lock()
        self._attached = False

    # -- 事件入口 --

    def attach(self):
        if not self._attached:
            self._attached = True
            self.client.on_event(self.handle_event, self.session_id)
        return self

    def detach(self):
        try:
            self.client.listeners = [(fn, sid) for fn, sid in self.client.listeners
                                     if not (fn is self.handle_event and sid == self.session_id)]
        except Exception:
            pass
        self._attached = False

    def handle_event(self, msg):
        method = msg.get("method") or ""
        p = msg.get("params") or {}
        if method == "Network.requestWillBeSent":
            req = p.get("request") or {}
            rtype = p.get("type")
            if self.res_types and rtype and rtype not in self.res_types:
                return
            url = str(req.get("url") or "")
            if url.startswith("data:"):
                return
            packet = DataPacket(str(p.get("requestId") or ""), url, str(req.get("method") or ""),
                                headers=req.get("headers"), post_data=req.get("postData"))
            self.by_request_id[packet.request_id] = packet
            self.packets.append(packet)
            with self._running_lock:
                self._running += 1
        elif method == "Network.responseReceived":
            packet = self.by_request_id.get(str(p.get("requestId") or ""))
            if packet is None:
                return
            resp = dict(p.get("response") or {})
            packet.response = {"url": resp.get("url") or packet.url,
                               "status": resp.get("status"), "statusText": resp.get("statusText"),
                               "headers": dict(resp.get("headers") or {}),
                               "mimeType": resp.get("mimeType"),
                               "remoteIPAddress": resp.get("remoteIPAddress"),
                               "fromExtraInfo": False}
        elif method == "Network.responseReceivedExtraInfo":
            # ExtraInfo 合并: 响应头/状态码以 ExtraInfo 为准（响应段被底层面板截断时这里是全量）
            packet = self.by_request_id.get(str(p.get("requestId") or ""))
            if packet is None:
                return
            packet.extra_info = {"statusCode": p.get("statusCode"), "headers": dict(p.get("headers") or {})}
            if packet.response is None:
                packet.response = {"url": packet.url, "status": p.get("statusCode"),
                                   "statusText": None, "headers": dict(p.get("headers") or {}),
                                   "mimeType": None, "remoteIPAddress": None, "fromExtraInfo": True}
            else:
                if p.get("statusCode") is not None:
                    packet.response["status"] = p.get("statusCode")
                if p.get("headers"):
                    merged = dict(p["headers"])
                    merged.update(packet.response.get("headers") or {})
                    packet.response["headers"] = merged
                packet.response["fromExtraInfo"] = True
        elif method == "Network.loadingFinished":
            packet = self.by_request_id.get(str(p.get("requestId") or ""))
            with self._running_lock:
                self._running = max(0, self._running - 1)
            # 包体不自动拉取（大响应会拖垮读线程）; 需要时调用方逐包 fetch_bodies
        elif method == "Network.loadingFailed":
            packet = self.by_request_id.get(str(p.get("requestId") or ""))
            with self._running_lock:
                self._running = max(0, self._running - 1)
            if packet is None:
                return  # 被资源类型过滤掉的请求不建包, 失败事件同样忽略
            # 失败包入队（is_failed=True, 绝不丢包 —— 失败信息也是抓包结果的一部分）
            packet.is_failed = True
            packet.failure = {"errorText": p.get("errorText"), "canceled": bool(p.get("canceled")),
                              "type": p.get("type")}

    # -- 查询 --

    def in_flight(self):
        with self._running_lock:
            return self._running

    def wait_silent(self, timeout=10.0, poll=0.05):
        """等待网络静默（在途请求全部收敛: finished/failed 都算收敛 —— 失败包也出队计数）。"""
        deadline = time.time() + max(0.0, float(timeout))
        while time.time() < deadline:
            if self.in_flight() == 0:
                return True
            time.sleep(poll)
        return self.in_flight() == 0

    def fetch_bodies(self, only_failed=False, max_packets=None):
        """对已收敛的包补拉包体段（Network.getResponseBody）。返回成功取到包体的包数。
        失败包按需拉取（only_failed=True 时只处理失败包 —— 排查用）。"""
        n = 0
        targets = [p for p in self.packets if p.response is not None or p.is_failed]
        if only_failed:
            targets = [p for p in targets if p.is_failed]
        if max_packets is not None:
            targets = targets[-int(max_packets):]
        for packet in targets:
            try:
                r = self.client.send("Network.getResponseBody",
                                     {"requestId": packet.request_id}, self.session_id, timeout=10)
                if r.get("base64Encoded"):
                    packet.body_base64 = r.get("body")
                else:
                    packet.body = r.get("body")
                n += 1
            except Exception:
                continue  # 包体可能已被浏览器丢弃（网络层清空）—— 保留四段式中的其余三段
        return n

    def urls(self):
        return [p.url for p in self.packets]


def _find_target(port, host="127.0.0.1"):
    tabs = _http_json(f"http://{host}:{port}/json/list")
    pages = [t for t in tabs if t.get("type") == "page"]
    # 锚定主机匹配（此前 re.search 子串匹配: https://evil.example/?u=doubao.com 会被误认成豆包页）。
    # 只认 doubao.com（含子域）主机下的页面; 没有就退回第一个 page target（ensure_chrome 会导航过去）。
    return next((t for t in pages
                 if re.match(r"^https?://([^/?#]+\.)?doubao\.com/", t.get("url") or "")),
                pages[0] if pages else None)


def ensure_chrome(cfg):
    """与 Node ensureChrome 一致: 端口活着就附着，否则拉起专属 Chrome 并等待 CDP 就绪。
    ⑧ 接管模式（与 Node 项同步）:
    · 先用一次性连接（trust_env=False, keep_alive=False）GET /json/version 探测 —— 通就复用
      已运行浏览器、不启动新进程（接管已登录浏览器 = 「保持会话」官方路径, 与会话持久化配套）;
    · existing_only=True 时不启动新进程（端口无 CDP 应答即报错）;
    · 端口被占用但不是 CDP 调试端点 → 显式报错，绝不往死端口上 spawn（必超时）;
    · CDP 端口强制回环: spawn 参数带 --remote-debugging-address=127.0.0.1，且 cfg.host 非
      127.0.0.1 时只允许「探测→附着」接管，绝不 spawn 新进程（非回环被拒;
      缓解说明见 SECURITY-v1.0.0 §5 第 2 条 R-2 —— 局域网内其它主机不再能直连调试端口）。"""
    host = cfg.get("host") or "127.0.0.1"
    spawned_pid = None
    client = None
    info = probe_debug_endpoint(host, cfg["port"])
    if info is None:
        occupied = port_listening(cfg["port"], host=host)
        if occupied and cfg.get("existing_only"):
            raise RuntimeError(
                f"existing_only: 调试端口 {cfg['port']} 被 非 CDP 服务 占用（/json/version 无调试端点应答），"
                "按配置不启动新进程。请改端口或清理占用进程。")
        if occupied:
            raise RuntimeError(
                f"调试端口 {cfg['port']} 已被其它服务占用（TCP 可连但 /json/version 不是 CDP 调试端点）——"
                "不要在此端口拉起 Chrome（必然启动超时）。请换端口（accounts.json cdpPort 或 port=\"auto\"）")
        if cfg.get("existing_only"):
            raise RuntimeError(
                f"existing_only: 调试端口 {cfg['port']} 无浏览器在监听（按配置不启动新进程）。"
                "先「打开浏览器登录」拉起专属 Chrome，或去掉 existing_only。")
        if host != "127.0.0.1":
            # 回环强制: 非回环地址只做「接管已运行实例」，绝不 spawn（spawn 恒绑 127.0.0.1,
            # 远端地址根本不可能由本进程拉起; 显式拒绝防止误导成"启动超时"假故障）
            raise RuntimeError(
                f"CDP 地址 {host}:{cfg['port']} 无浏览器在监听。非 127.0.0.1 地址只支持接管已运行的"
                "调试端口（保持会话官方路径），不启动新进程 —— 请先在目标机上手动拉起带"
                " --remote-debugging-address 的 Chrome，或把地址改回 127.0.0.1")
        if not os.path.exists(cfg["chromePath"]):
            raise RuntimeError(
                f"未找到可用的 Chrome/Edge 浏览器: {cfg['chromePath']}\n"
                "解决方式任选其一: ① GUI「账号接入」页点「下载浏览器运行时」自动获取便携版；"
                "② 安装 Chrome 后重试；③ 设置环境变量 CHROME_PATH 指向 chrome.exe/msedge.exe")
        args = [
            f"--user-data-dir={cfg['profileDir']}",
            f"--remote-debugging-port={cfg['port']}",
            # 回环强制（⑧）: 调试端口只绑 127.0.0.1 —— 此前缺失该参数时 Chrome 按平台默认绑定,
            # 局域网内其它主机可直连调试端口控制浏览器（SECURITY-v1.0.0 §5 第 2 条 R-2 的代码侧缓解）
            "--remote-debugging-address=127.0.0.1",
            "--no-first-run", "--no-default-browser-check", "--disable-features=Translate",
            "--window-size=1366,860",
        ]
        if cfg["headless"]:
            args.append("--headless=new")
        args.append(cfg["url"])
        child = subprocess.Popen([cfg["chromePath"]] + args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        spawned_pid = child.pid
    else:
        # 附着到已在运行的外部浏览器（非本次拉起）: 端口被外来 Chrome 占用时会把用户当前页导航走。
        # 至少明示日志供使用者核实（当前 GUI 常驻登录窗口按设计跨任务附着, 不能一律拒绝）。
        # 探测已通过 /json/version（一次性连接 trust_env=False）——复用已运行实例，不启动新进程。
        log.warn(f"调试端口 {host}:{cfg['port']} 已有浏览器在监听（非本次拉起）—— 正在附着到该已运行实例，"
                 "请确认它是本工具的专属 Chrome 而非外部浏览器")
    try:
        if spawned_pid is not None:
            deadline = time.time() + 20
            while probe_debug_endpoint("127.0.0.1", cfg["port"]) is None:
                if time.time() > deadline:
                    raise RuntimeError(f"Chrome 启动超时（调试端口 {cfg['port']}）")
                time.sleep(0.3)
        client = CdpClient.connect(cfg["port"], host=cfg.get("host") or "127.0.0.1")   # PY-07: 远端接管形态透传 host
        # _ignore 逐点声明（DrissionPage 语义）: grantPermissions 在部分 target/旧内核上不存在,
        # 本调用点显式声明容忍「方法不存在」类错误（错误串含方法名），其余错误照常炸出
        client.send("Browser.grantPermissions",
                    {"permissions": ["clipboardReadWrite", "clipboardSanitizedWrite"]},
                    ignore=("grantPermissions", "Browser.grantPermissions"))
        target = _find_target(cfg["port"], host)
        if not target:
            raise RuntimeError("未找到可附着的页面 target")
        r = client.send("Target.attachToTarget", {"targetId": target["id"], "flatten": True})
        session_id = r["sessionId"]
        client.send("Page.enable", {}, session_id)
        client.send("Runtime.enable", {}, session_id)
        client.send("Network.enable", {}, session_id)
        page = Page(client, session_id)
        # 页面尚未打开豆包（附着到空白页）时导航过去
        try:
            cur = page.evaluate("location.href")
            if not re.search(r"doubao\.com", str(cur or "")):
                client.send("Page.navigate", {"url": cfg["url"]}, session_id)
                time.sleep(3)
        except Exception:
            pass
        return {"client": client, "page": page, "spawned_pid": spawned_pid, "cfg": cfg}
    except Exception:
        # spawn 之后任一步失败都要先回收再抛，避免无头 Chrome 常驻/持 profile 锁（P3）。
        # 已建立的 CDP 连接同样要关（websocket fd + 守护读线程）—— 此前只回收 spawned_pid,
        # 端口本就活着时附着后任一步失败 → ws fd/读线程/client 对象在进程生命周期内泄漏,
        # 反复重试持续累积。先关 client（reader 退出路径会回写 closed 并唤醒 pending）,
        # client 未赋值（connect 之前就失败）时跳过。
        if client is not None:
            try:
                client.close()
            except Exception:
                pass
        if spawned_pid is not None:
            close_chrome(spawned_pid)
        raise


def close_chrome(pid):
    if not pid:
        return
    try:
        subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
    except Exception:
        pass


# ================= 页面内 JS 片段（与 Node 版语义逐字一致） =================

SIDEBAR_HELPERS = r"""
  const ITEM_SEL = "[data-testid='conversation-list-v2-item']";
  const CHAT_HREF = "a[href*='/chat/']";
  const ID_RE = /\/chat\/(\d{6,})/;
  const itemEls = () => {
    const nodes = [...document.querySelectorAll(ITEM_SEL)];
    if (nodes.length) return nodes.map((el) => ({ el, root: el.closest(CHAT_HREF) || el }));
    return [...document.querySelectorAll(CHAT_HREF)]
      .filter((a) => ID_RE.test(String(a.getAttribute("href") || "")))
      .map((a) => ({ el: a, root: a }));
  };
  const itemTitleOf = (el) => {
    const lines = (el.innerText || "").split("\n").map(norm).filter(Boolean);
    return lines.length ? lines[0] : "";
  };
  const itemIdOf = (el) => {
    const own = el.getAttribute("data-conversation-id");
    if (own) return own;
    const a = el.closest(CHAT_HREF);
    const m = a && String(a.getAttribute("href") || "").match(ID_RE);
    return m ? m[1] : null;
  };
  const itemTitle = (x) => itemTitleOf(x.el) || norm(x.el.textContent).slice(0, 60);
  const sidebarItems = () => {
    const out = []; const seen = new Set();
    for (const x of itemEls()) {
      const title = itemTitle(x);
      if (!title) continue;
      const id = itemIdOf(x.el);
      const key = id || title;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id, title });
    }
    return out;
  };
"""

PROBE_FN = """(() => {
  const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
""" + SIDEBAR_HELPERS + """
  const items = sidebarItems();
  const buttons = [...new Set([...document.querySelectorAll("[aria-label], [title]")]
    .map((el) => el.getAttribute("aria-label") || el.getAttribute("title"))
    .map(norm).filter(Boolean))].slice(0, 80);
  return { url: location.href, title: document.title, sidebarItems: items.slice(0, 500), buttons };
})()"""

LOGIN_MARKER_FN = """(() => {
  const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const visible = (el) => {
    if (!el || typeof el.getBoundingClientRect !== "function") return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0";
  };
""" + SIDEBAR_HELPERS + """
  const inputEls = [...document.querySelectorAll("textarea, [contenteditable='true']")];
  const hasChatInput = inputEls.some(visible);
  const LOGIN_WORDS = ["登录", "立即登录", "扫码登录", "手机号登录", "验证码登录"];
  const loginHits = [];
  for (const el of document.querySelectorAll("button, a, span, div, [role='button']")) {
    if (el.children.length > 0) continue;
    const t = norm(el.textContent);
    const a = norm(el.getAttribute("aria-label") || "");
    const ti = norm(el.getAttribute("title") || "");
    if ((LOGIN_WORDS.includes(t) || LOGIN_WORDS.includes(a) || LOGIN_WORDS.includes(ti)) && visible(el)) {
      loginHits.push(t || a || ti);
    }
  }
  const USER_RE = /个人|账号|我的|用户/;
  const userHits = [];
  for (const el of document.querySelectorAll("[aria-label], [title], [class], img")) {
    if (!visible(el)) continue;
    const a = norm(el.getAttribute("aria-label") || "");
    const ti = norm(el.getAttribute("title") || "");
    const t = el.children.length === 0 ? norm(el.textContent) : "";
    const cls = typeof el.className === "string" ? el.className : "";
    const isAvatar = /avatar/i.test(cls) || (el.tagName === "IMG" && /avatar/i.test(el.src || el.currentSrc || ""));
    if (USER_RE.test(a) || USER_RE.test(ti) || (t && t.length <= 20 && USER_RE.test(t)) || isAvatar) {
      userHits.push(a || ti || t || "avatar");
    }
  }
  let historyCount = sidebarItems().length;
  if (!historyCount) {
    const HISTORY_SEL = "[class*='session'], [class*='conversation'], [class*='history'], [data-testid*='session'], [data-testid*='conversation'], [data-testid*='history']";
    const ACTION_RE = /create|new|switch|mode|btn|button/i;
    for (const scope of [document.querySelector("nav"), document.querySelector("aside"), document.querySelector("[class*='sidebar']")].filter(Boolean)) {
      const n = [...scope.querySelectorAll(HISTORY_SEL)].filter((el) => {
        if (!visible(el) || !norm(el.textContent).length) return false;
        const sig = (typeof el.className === "string" ? el.className : "") + " " + (el.getAttribute("data-testid") || "");
        return !ACTION_RE.test(sig);
      }).length;
      if (n > historyCount) historyCount = n;
    }
  }
  return {
    url: location.href, title: document.title,
    hasChatInput, loginEntries: loginHits.length, userEntries: userHits.length,
    hasHistoryList: historyCount > 0, historyCount,
    loginSamples: loginHits.slice(0, 5), userSamples: userHits.slice(0, 5),
    loggedIn: hasChatInput && loginHits.length === 0 && (userHits.length > 0 || historyCount > 0),
  };
})()"""

SCROLL_SIDEBAR_FN = """(() => {
  const scrollers = [];
  for (let node = document.querySelector("[data-history-container]"); node && node !== document.body; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 40) { scrollers.push(node); break; }
  }
  if (!scrollers.length) {
    const walk = (el) => {
      if (!el) return;
      if (el.scrollHeight > el.clientHeight + 40) scrollers.push(el);
      for (const c of el.children) walk(c);
    };
    for (const r of [document.querySelector("nav"), document.querySelector("[data-testid='chat_list_wrapper']")].filter(Boolean)) walk(r);
  }
  if (!scrollers.length) { window.scrollBy(0, 600); return "window"; }
  for (const s of scrollers) s.scrollTop = Math.min(s.scrollTop + Math.max(200, s.clientHeight * 0.8), s.scrollHeight);
  return "containers:" + scrollers.length;
})()"""

SCROLL_SIDEBAR_TOP_FN = """(() => {
  const scrollers = [];
  for (let node = document.querySelector("[data-history-container]"); node && node !== document.body; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 40) { scrollers.push(node); break; }
  }
  if (!scrollers.length) { window.scrollTo(0, 0); return "window"; }
  for (const s of scrollers) s.scrollTop = 0;
  return "containers:" + scrollers.length;
})()"""

RECENT_CONV_URL_FN = """(() => {
  // S9: 此前是子串匹配 —— 会话正文引入的子资源（img src=…/im/chain/recent_conv）也会命中,
  // 工具随后带着用户凭据向攻击者指定路径发起至多 300 页的认证 POST。收紧为同源 + 路径段
  // 精确等于 /im/chain/recent_conv（query 允许, 路径前缀不允许）。
  const hit = performance.getEntriesByType("resource").map((e) => e.name || "").find((u) => {
    try {
      const x = new URL(u, location.href);
      return x.origin === location.origin && x.pathname === "/im/chain/recent_conv";
    } catch (e2) { return false; }
  });
  return hit || null;
})()"""


def recent_conv_enum_src(url, only_archive, watermark=0):
    """watermark（增量水位线，单位与 recent_conv 接口一致故不做换算）: 列表按 update_time 倒序，
    一旦某一页的全部条目 update_time 都 <= 水位线，说明这一页及其后所有会话上次都已枚举过
    （现在存在却上次不在清单里的会话必然是之后新建/更新的，update_time 一定更大），直接停翻。
    另加游标去重（seenCursors）防接口回环死循环。（与 Node recentConvEnumSrc 逐字段对齐。）"""
    return """(async () => {
    const url = """ + json.dumps(url, ensure_ascii=False) + """;
    const onlyArchive = """ + ("true" if only_archive else "false") + """;
    const watermark = """ + json.dumps(float(watermark or 0)) + """;
    const seen = new Map();
    const seenCursors = new Set();
    let stoppedEarly = false;
    try {
      const headers = { "Content-Type": "application/json; encoding=utf-8", "Agw-Js-Conv": "str", "Accept": "application/json, text/plain, */*" };
      const mkBody = () => ({
        cmd: 3200,
        uplink_body: { pull_recent_conv_chain_uplink_body: {
          limit: 50,
          filter: { conversation_type: [], project_filter: 0, device_filter: 1 },
          message_count_per_conv: 0, api_version: 1, conv_version: 0, direction: 3,
          option: { not_need_message: true, need_complete_conversation: true, need_coco_bot: true, need_pc_pin_chain: true, pc_pin_query_type: 1, exclude_archive: !onlyArchive, only_archive: onlyArchive },
        } },
        sequence_id: (crypto.randomUUID ? crypto.randomUUID() : "seq-" + Date.now() + "-" + Math.random().toString(36).slice(2)),
        channel: 2, version: "1",
      });
      let cursor = 0, dir = 3;
      for (let i = 0; i < 300; i++) {
        if (cursor && seenCursors.has(cursor)) break; // 游标防环: 同一游标重复出现即停（接口回环时不能死循环）
        seenCursors.add(cursor);
        const b = mkBody();
        const up = b.uplink_body.pull_recent_conv_chain_uplink_body;
        up.conv_version = cursor;
        up.direction = dir;
        const resp = await fetch(url, { method: "POST", headers, body: JSON.stringify(b), credentials: "include" });
        const j = await resp.json().catch(() => null);
        const d = j && j.downlink_body && j.downlink_body.pull_recent_conv_chain_downlink_body;
        if (!d) return { error: "recent_conv 响应异常: " + JSON.stringify(j).slice(0, 160) };
        const cells = d.cells || [];
        let pageMaxUpd = 0, pageAllDated = cells.length > 0;
        for (const cell of cells) {
          const c = cell.conversation;
          if (!c || !c.conversation_id) { pageAllDated = false; continue; }
          // 字段名按豆包实际返回探测（不同版本可能叫 update_time/updated_at/mtime），
          // 取不到就不参与早停判定（宁可不早停，不可漏会话）
          const upd = Number(c.update_time || c.updated_at || c.updateTime || c.mtime || 0) || 0;
          if (!upd) pageAllDated = false;
          else if (upd > pageMaxUpd) pageMaxUpd = upd;
          if (!seen.has(c.conversation_id)) {
            seen.set(c.conversation_id, { id: c.conversation_id, title: String(c.name || "").trim(), message_count: null, update_time: upd });
          }
        }
        if (watermark > 0 && pageAllDated && pageMaxUpd <= watermark) { stoppedEarly = true; break; }
        if (!d.has_more) break;
        const nx = Number(d.next_conv_version);
        if (!nx) break;
        cursor = nx;
        dir = 1;
        await new Promise((r2) => setTimeout(r2, 250));
      }
    } catch (e) {
      return { error: "recent_conv 枚举异常: " + ((e && e.message) || e) };
    }
    return { total: seen.size, sessions: [...seen.values()], stoppedEarly };
  })()"""


def find_item_src(title):
    return """(() => {
    const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
""" + SIDEBAR_HELPERS + """
    const want = norm(""" + json.dumps(str(title), ensure_ascii=False) + """);
    const all = itemEls();
    const hit = all.find((x) => itemTitle(x) === want)
      || all.find((x) => { const t = itemTitle(x); return t && (t.includes(want) || want.includes(t)); });
    if (!hit) return null;
    hit.root.scrollIntoView({ block: "center" });
    const r = hit.root.getBoundingClientRect();
    return { text: itemTitle(hit), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()"""


def find_item_by_id_src(conversation_id):
    return """(() => {
    const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
""" + SIDEBAR_HELPERS + """
    const want = String(""" + json.dumps(str(conversation_id)) + """);
    const hit = itemEls().find((x) => itemIdOf(x.el) === want);
    if (!hit) return null;
    hit.root.scrollIntoView({ block: "center" });
    const r = hit.root.getBoundingClientRect();
    return { text: itemTitle(hit), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()"""


def find_menu_item_src(texts):
    return """(() => {
    const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
    const wants = """ + json.dumps(list(texts), ensure_ascii=False) + """;
    for (const want of wants) {
      for (const el of document.querySelectorAll("div, span, li, button, [role='menuitem'], [role='button']")) {
        const t = norm(el.textContent);
        if (!t || (t !== want && t !== want + "…")) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && el.offsetParent !== null) {
          return { text: t, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
      }
    }
    return null;
  })()"""


def nearby_texts_src(pt):
    return """(() => {
    const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
    const p = """ + json.dumps(pt) + """;
    const out = [];
    for (const el of document.querySelectorAll("div, span, li, button, a, [role='menuitem'], [role='menu']")) {
      const t = norm(el.textContent);
      if (!t || t.length > 24) continue;
      if (el.children.length && t.length > 12) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || el.offsetParent === null) continue;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      if (Math.abs(cx - p.x) > 320 || Math.abs(cy - p.y) > 320) continue;
      if (!out.includes(t)) out.push(t);
    }
    return out.slice(0, 40);
  })()"""


def find_more_src(anchor):
    return """(() => {
    const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
""" + SIDEBAR_HELPERS + """
    const a = """ + json.dumps(anchor) + """;
    let scope = null, bestDy = Infinity;
    for (const x of itemEls()) {
      const r = x.root.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const dy = Math.abs(r.top + r.height / 2 - a.y);
      if (a.x >= r.left - 12 && a.x <= r.right + 12 && dy < bestDy) { bestDy = dy; scope = x.root; }
    }
    if (scope && a.text && norm(itemTitleOf(scope)) !== norm(a.text)) scope = null;
    if (scope) {
      for (const el of scope.querySelectorAll("button[data-testid='chat_list_item_more_button']")) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        return { key: "chat_list_item_more_button", x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      }
      return null;
    }
    const keys = ["更多", "⋯", "...", "操作", "选项", "More", "more"];
    for (const el of document.querySelectorAll("[aria-label], [title], button, [role='button']")) {
      const k = (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").trim();
      if (!keys.includes(k)) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (Math.abs(r.left + r.width / 2 - a.x) > 320 || Math.abs(r.top + r.height / 2 - a.y) > 24) continue;
      return { key: k, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }
    return null;
  })()"""


COLLECT_URLS_FN = """(async () => {
    const out = [];
    const m = (document.body.innerText || "").match(/https:\\/\\/[^\\s]*doubao\\.com\\/(?:thread|share)\\/[^\\s]+/g);
    if (m) out.push(...m);
    try {
      const clip = await (navigator.clipboard ? navigator.clipboard.readText() : Promise.resolve(null));
      if (clip) out.push(String(clip).trim());
    } catch { /* 未授权 → 忽略 */ }
    return out;
  })()"""


# ================= CDP 采集驱动（契约与 Node cdpCollector 一致） =================

class CdpCollector:
    name = "cdp-gui"

    def __init__(self, ws=None, headless=False, chrome_path=None, port=None, profile_dir=None, url=None,
                 state_file=None, existing_only=False, **_):
        self.ws = ws
        ws_root = ws.root if ws else os.getcwd()
        self.cfg = resolve_cdp_config(ws_root, chrome_path=chrome_path, port=port,
                                      profile_dir=profile_dir, url=url, headless=headless,
                                      existing_only=existing_only)
        self.conn = None
        self.network_urls = set()
        # 会话持久化（⑨-G5）: 启动时若工作区有导出的登录态文件则注入一次（不覆盖 profile 里
        # 更新的 Cookie —— CDP setCookies 只补齐同名键，其余保持 profile 现状，属增量合并）。
        self.state_file = state_file or (os.path.join(ws_root, SESSION_STATE_FILE) if ws else None)
        self._state_imported = False

    def ensure(self):
        # 断线后 conn 里的 client 已死: 显式作废缓存, 下次调用走重连（失效状态显式炸的恢复侧）
        if self.conn is not None:
            cli = (self.conn or {}).get("client")
            if cli is not None and getattr(cli, "closed", False):
                log.warn("CDP 连接已断开（读线程退出），缓存作废 —— 下次操作自动重连")
                self.conn = None
        if self.conn:
            return self.conn
        self.conn = ensure_chrome(self.cfg)
        client = self.conn["client"]
        client.owner = self  # 断线回调: 读线程退出时回调 owner._on_disconnect
        client.on_event(self._on_event)
        if not self._state_imported:
            self._state_imported = True
            if self.state_file and os.path.exists(self.state_file):
                try:
                    r = self.import_session(path=self.state_file)
                    log.info(f"  已注入会话状态: {self.state_file}（cookies={r.get('cookies')}，"
                             f"storage 注入 {'有' if r.get('script') else '跳过'}）")
                except Exception as e:
                    # 注入失败绝不能阻断主流程: profile 里的登录态仍然可用
                    log.warn(f"  会话状态注入失败（继续用 profile 现有登录态）: {e}")
        return self.conn

    def _on_disconnect(self, client=None):
        """断线回调（Driver 内核④）: 读线程清空队列后回调到这里。只做状态复位与告警 ——
        绝不在读线程里做重连（重连由下一次 ensure() 完成）; 在途请求已被唤醒成
        「CDP 连接已关闭」的 RuntimeError，上层按可预期失败处理。"""
        self.network_urls.clear()
        log.warn("CDP 连接断线: 在途请求已按失败唤醒、网络缓存已清空；后续操作会自动重连")

    def start_capture(self, res_types=None, session_id=None):
        """开启 DataPacket 四段式抓包（⑧/B4）: 返回 NetworkListener（已 attach 到当前 page session）。
        与 _on_event 的分享链接嗅探并行不悖（监听器各自独立注册）。"""
        c = self.ensure()
        listener = NetworkListener(c["client"], session_id=session_id or c["page"].sessionId,
                                   res_types=res_types)
        listener.attach()
        return listener

    def stop_capture(self, listener):
        try:
            listener.detach()
        except Exception:
            pass

    def _on_event(self, msg):
        if msg.get("method") == "Network.responseReceived":
            u = ((msg.get("params") or {}).get("response") or {}).get("url") or ""
            if re.search(r"doubao\.com/(thread|share)/", u):
                self.network_urls.add(u)

    def eval_js(self, src, timeout=None):
        return self.ensure()["page"].evaluate(src, timeout=timeout)

    def pace(self):
        sleep(rand(self.cfg["stepDelay"][0], self.cfg["stepDelay"][1]))

    def dump_for_calibration(self, tag):
        try:
            c = self.ensure()
            d = self.ws.root if self.ws else os.getcwd()
            png = c["page"].screenshot(os.path.join(d, f"calib_{tag}.png"))
            with open(os.path.join(d, f"calib_{tag}.html"), "w", encoding="utf-8") as f:
                f.write(self.eval_js("document.documentElement.outerHTML"))
            return [os.path.basename(png), f"calib_{tag}.html"]
        except Exception:
            return []

    def mouse(self, x, y, click=True):
        c = self.ensure()
        base = {"x": x, "y": y, "button": "left", "clickCount": 1}
        c["client"].send("Input.dispatchMouseEvent", {"type": "mouseMoved", **base}, c["page"].sessionId)
        time.sleep(0.12)
        if not click:
            return
        c["client"].send("Input.dispatchMouseEvent", {"type": "mousePressed", **base}, c["page"].sessionId)
        c["client"].send("Input.dispatchMouseEvent", {"type": "mouseReleased", **base}, c["page"].sessionId)

    def press_esc(self):
        c = self.ensure()
        for t in ("keyDown", "keyUp"):
            c["client"].send("Input.dispatchKeyEvent", {"type": t, "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27}, c["page"].sessionId)

    def wait_ready(self, timeout_ms=20000):
        page = self.ensure()["page"]
        deadline = time.time() + timeout_ms / 1000
        m = None
        while time.time() < deadline:
            try:
                m = page.evaluate(LOGIN_MARKER_FN)
            except Exception:
                pass
            if m and (m.get("hasChatInput") or (m.get("loginEntries") or 0) > 0):
                return m
            time.sleep(0.7)
        return m

    # ---- 会话列表: recent_conv API 全量枚举优先, DOM 滚动兜底 ----

    def list_sessions(self, cloud=None, watermark=0):
        """真实模式忽略本地 cloud 参数（契约与 mock 驱动一致: 调用方会传入云端缓存），以网页/接口为准。
        watermark: 增量水位线（sync_state.json 的 syncedTo），非 0 时 recent_conv 整页早停。"""
        self.ensure()
        try:
            via_api = self.list_sessions_api(watermark=watermark)
            if via_api:
                log.info(f"API 全量枚举: 共 {len(via_api)} 个会话（含归档，来源: 豆包会话列表接口）")
                try:
                    self.eval_js(SCROLL_SIDEBAR_TOP_FN)
                except Exception:
                    pass
                return via_api
            log.warn("API 枚举未取到会话，回退侧边栏滚动加载…")
        except Exception as e:
            log.warn(f"API 枚举失败（{str(e)[:120]}），回退侧边栏滚动加载…")
        found = {}

        def absorb():
            snap = self.eval_js(PROBE_FN)
            added = 0
            for it in (snap or {}).get("sidebarItems") or []:
                key = it.get("id") or it.get("title")
                if key and key not in found:
                    found[key] = it
                    added += 1
            return added

        absorb()
        log.info(f"首屏 {len(found)} 个会话，开始滚动懒加载…")
        quiet = 0
        rounds = 0
        t0 = time.time()
        while rounds < 200 and quiet < 6 and time.time() - t0 < 480:
            rounds += 1
            self.eval_js(SCROLL_SIDEBAR_FN)
            added = 0
            deadline = time.time() + 4.5
            while time.time() < deadline:
                added = absorb()
                if added > 0:
                    break
                time.sleep(0.5)
            if added > 0:
                if rounds % 5 == 0 or len(found) >= 100:
                    log.info(f"  滚动加载中: 已发现 {len(found)} 个会话（第 {rounds} 轮，本轮 +{added}）")
                quiet = 0
            else:
                quiet += 1
        log.info(f"侧边栏滚动加载收敛: 共 {len(found)} 个会话（{rounds} 轮）")
        try:
            self.eval_js(SCROLL_SIDEBAR_TOP_FN)
        except Exception:
            pass
        return list(found.values())

    def list_sessions_api(self, watermark=0):
        """全量/增量枚举 recent_conv: URL 从页面 performance 记录取（设备标识 query 原样带），
        页面本次加载没调用过就刷新专属 Chrome 一次再取；归档会话（only_archive）单独拉一遍合并。
        watermark 只对非归档主列表生效（归档是另一份列表，排序与口径都不同）。
        返回 list 子对象并附 meta 属性（F2 修复，与 Node listSessionsApi 一致）:
        mainMaxUpdateTime / archiveMaxUpdateTime 分列表计算 —— 归档会话的 update_time 不得把
        采集水位线抬到主列表之上，否则下一轮主列表第 1 页即整页早停、第 2 页以后永远翻不到。"""
        watermark = float(watermark or 0)
        url = self.eval_js(RECENT_CONV_URL_FN)
        if not url:
            log.info("  页面未捕获到会话列表请求，刷新专属 Chrome 以获取…")
            self.eval_js("location.reload()")
            for _ in range(15):
                time.sleep(1.0)
                try:
                    url = self.eval_js(RECENT_CONV_URL_FN)
                except Exception:
                    url = None
                if url:
                    break
        if not url:
            return []
        sessions = {}
        stopped_early = False
        list_max = {"main": 0, "archive": 0}

        class _SessionList(list):
            pass

        for only_archive in (False, True):
            # P8: 枚举是单次 evaluate 内的 300 页循环, 用长上限天花板, 正常结束立即返回
            r = self.eval_js(recent_conv_enum_src(url, only_archive, 0 if only_archive else watermark),
                             timeout=RECENT_CONV_EVAL_TIMEOUT)
            if not r or r.get("error"):
                log.warn(f"  recent_conv 枚举{'（归档）' if only_archive else ''}失败: {(r or {}).get('error') or '无返回'}")
                continue
            if r.get("stoppedEarly"):
                stopped_early = True
            for s in r.get("sessions") or []:
                sessions.setdefault(s["id"], s)
                upd = _list_num((s or {}).get("update_time"))
                if upd > list_max["archive" if only_archive else "main"]:
                    list_max["archive" if only_archive else "main"] = upd
        if watermark > 0 and stopped_early:
            log.info(f"  增量枚举: 命中水位线 {watermark:g}，翻到「本页全部条目均未更新」即停（未翻到的部分与上次一致）")
        out = _SessionList(sessions.values())
        # 分列表各自的最大 update_time: 采集水位线只消费主列表那个（cmd_collect），归档值仅留档
        out.meta = {"mainMaxUpdateTime": list_max["main"], "archiveMaxUpdateTime": list_max["archive"],
                    "stoppedEarly": stopped_early}
        return out

    # ---- 单会话: 生成分享链接（GUI 循环） ----

    def produce_share_link(self, session):
        try:
            self.ensure()
            self.network_urls.clear()
            title = session.get("title")
            has_real_id = session.get("id") and not str(session.get("id")).startswith("title-")

            def locate():
                if has_real_id:
                    by_id = self.eval_js(find_item_by_id_src(session["id"]))
                    if by_id:
                        return by_id
                return self.eval_js(find_item_src(title))

            pos = locate()
            if not pos:
                self.eval_js(SCROLL_SIDEBAR_TOP_FN)
                pos = locate()
            for _ in range(24):
                if pos:
                    break
                self.eval_js(SCROLL_SIDEBAR_FN)
                time.sleep(0.45)
                pos = locate()
            if not pos:
                return {"ok": False, "reason": f"侧边栏未找到会话「{title}」(id={session.get('id')}，已滚动搜索全列表)"}
            self.mouse(pos["x"], pos["y"], click=False)
            self.pace()
            more = self.eval_js(find_more_src(pos))
            if not more:
                self.mouse(pos["x"], pos["y"])
                self.pace()
                more = self.eval_js(find_more_src(pos))
            if not more:
                self.dump_for_calibration("more")
                return {"ok": False, "reason": "未找到会话操作入口(⋯)，已留档 calib_more.* 供校准"}
            self.mouse(more["x"], more["y"])
            self.pace()
            mi = self.wait_menu_item(["复制分享链接"])
            if not mi:
                copy = self.wait_menu_item(["复制"], 4)
                if copy:
                    self.mouse(copy["x"], copy["y"], click=False)
                    self.pace()
                    mi = self.wait_menu_item(["复制分享链接"], 4)
            if not mi:
                share = self.wait_menu_item(["分享", "创建分享链接"], 4)
                if share:
                    self.mouse(share["x"], share["y"])
                    self.pace()
                    mi = self.wait_menu_item(["复制链接", "复制分享链接", "复制"], 4)
            if not mi:
                near = self.eval_js(nearby_texts_src(more))
                self.dump_for_calibration("menu")
                self.press_esc()
                return {"ok": False, "reason": f"菜单中未找到「复制分享链接」；⋯ 附近可见项: {json.dumps(near, ensure_ascii=False)}，已留档 calib_menu.* 供校准"}
            baseline = self.eval_js(COLLECT_URLS_FN) or []
            self.network_urls.clear()
            self.mouse(mi["x"], mi["y"])
            url, via = self.acquire_share_url(baseline)
            if not url:
                self.dump_for_calibration("share")
                self.press_esc()
                return {"ok": False, "reason": "点击复制分享链接后未取到 URL（弹窗/剪贴板/正文/网络四通道均未命中新链接），已留档"}
            self.press_esc()
            if not re.search(r"doubao\.com", url):
                return {"ok": False, "reason": f"取到的链接异常: {url}"}
            log.info(f"  [{title}] 分享链接({via}): {url}")
            return {"ok": True, "url": url, "via": via}
        except Exception as e:
            try:
                self.dump_for_calibration("error")
            except Exception:
                pass
            try:
                self.press_esc()
            except Exception:
                pass
            return {"ok": False, "reason": f"网页操作失败: {e}"}

    def wait_menu_item(self, texts, tries=8):
        for _ in range(tries):
            mi = self.eval_js(find_menu_item_src(texts))
            if mi:
                return mi
            time.sleep(0.25)
        return None

    def acquire_share_url(self, baseline=()):
        stale = {str(s).strip() for s in baseline}
        deadline = time.time() + 8
        grab_dialog = """(() => {
          const inputs = [...document.querySelectorAll("input, textarea")].filter((el) => el.value && /doubao\\.com\\/(thread|share)\\//i.test(el.value));
          return inputs.length ? inputs[0].value.trim() : null;
        })()"""
        grab_body = """(() => {
          const m = (document.body.innerText || "").match(/https:\\/\\/[^\\s]*doubao\\.com\\/(?:thread|share)\\/[^\\s]+/);
          return m ? m[0] : null;
        })()"""
        while time.time() < deadline:
            from_dialog = self.eval_js(grab_dialog)
            # dialog 通道与剪贴板/正文通道同规: 必须 /thread|/share/ 路径且非本轮已见过的 stale 值
            if from_dialog and re.search(r"doubao\.com/(thread|share)/", str(from_dialog)) \
                    and str(from_dialog).strip() not in stale:
                return from_dialog, "dialog"
            try:
                clip = self.eval_js("navigator.clipboard ? navigator.clipboard.readText().catch(() => null) : null")
                c = clip and str(clip).strip()
                if c and re.search(r"doubao\.com/(thread|share)/", c) and c not in stale:
                    return c, "clipboard"
            except Exception:
                pass
            from_body = self.eval_js(grab_body)
            if from_body and from_body not in stale:
                return from_body, "body"
            # network_urls 由 CDP 读线程并发 add（_on_event）: 直接 for in set 迭代会抛
            # "Set changed size during iteration"，先快照成 list 再遍历。
            for u in list(self.network_urls):
                if re.search(r"doubao\.com/(thread|share)/", u) and u not in stale:
                    return u, "network"
            time.sleep(0.5)
        return None, None

    # ---- 网页端删除单个会话 ----

    def _assert_doubao_page(self, action="该操作"):
        """破坏性操作前的页面主机校验: 附着到的浏览器被外来占用/被导航到别站时绝不能点击删除。"""
        try:
            cur = str(self.eval_js("location.href") or "")
        except Exception:
            cur = ""
        if not re.match(r"^https?://([^/?#]+\.)?doubao\.com/", cur):
            raise RuntimeError(f"当前页面不在 doubao.com（{cur or '(取不到 URL)'}），拒绝执行{action}")

    def delete_session(self, session):
        self.ensure()
        self._assert_doubao_page("删除操作")
        conversation_id = session.get("conversationId")
        title = session.get("title")
        where = f"会话 {conversation_id}" if conversation_id else f"会话「{title}」"
        src = find_item_by_id_src(conversation_id) if conversation_id else find_item_src(title)
        pos = self.eval_js(src)
        if not pos:
            self.eval_js(SCROLL_SIDEBAR_TOP_FN)
            time.sleep(0.4)
            for _ in range(8):
                self.eval_js(SCROLL_SIDEBAR_FN)
                time.sleep(0.5)
                pos = self.eval_js(src)
                if pos:
                    break
        if not pos:
            raise RuntimeError(f"侧边栏未找到{where}（已尝试滚动加载）")
        self.mouse(pos["x"], pos["y"], click=False)
        self.pace()
        more = self.eval_js(find_more_src(pos))
        if not more:
            self.mouse(pos["x"], pos["y"])
            self.pace()
            more = self.eval_js(find_more_src(pos))
        if not more:
            raise RuntimeError("未找到 ⋯ 操作入口")
        self.mouse(more["x"], more["y"])
        self.pace()
        del_btn = self.wait_menu_item(["删除"])
        if not del_btn:
            near = self.eval_js(nearby_texts_src(more))
            self.dump_for_calibration("delete")
            self.press_esc()
            raise RuntimeError(f"菜单中未找到「删除」；⋯ 附近可见项: {json.dumps(near, ensure_ascii=False)}（为防误删不盲点，需校准）")
        self.mouse(del_btn["x"], del_btn["y"])
        self.pace()
        confirm = self.wait_menu_item(["确定", "确认", "确认删除", "删除"], 4)
        if confirm:
            self.mouse(confirm["x"], confirm["y"])
        time.sleep(0.8)
        check = find_item_by_id_src(conversation_id) if conversation_id else find_item_src(title)
        gone = not self.eval_js(check)
        if not gone:
            raise RuntimeError("点击删除后会话仍存在于列表（复核未通过）")

    def probe(self):
        self.ensure()
        m = self.wait_ready()
        snap = self.eval_js(PROBE_FN)
        return m, snap

    # ---- 会话持久化（⑨-G5）: 导出/注入登录态（cookies + localStorage/sessionStorage） ----

    def export_session(self, path=None, conn=None):
        """导出当前登录态到账号目录 session_state.json（Storage.getCookies + 页面 evaluate 读存储）。
        S4: 只导出 doubao.com 域的 Cookie（Storage.getCookies 返回的是浏览器全量 Cookie ——
        把其它域的凭据一并写盘等于凭据放大）；S4: 落盘复用 DPE1 加密格式（pure_crypto），
        主口令来自 DOUBAO_PUBLISH_MASTER_KEY —— 未设置主口令时才明文落盘并打警示
        （工作区是可搬移目录，明文 Cookie 罐 = 任何能读该目录的人可直接接管账号）。
        返回 {ok, path, cookies}。浏览器已断开/页面不可用时抛错（调用方自行决定吞不吞）。
        PY2-02（增补轮三）: conn 给定时直接用现有连接导出，不走 ensure() —— close() 的收尾
        导出此前会经 ensure 重连（连接已死时甚至重新拉起 Chrome），只为导出一次状态；现在
        断线就静默放弃（导出只是锦上添花），旧连接对象与新 spawned_pid 的回收语义不再混乱。"""
        c = conn if conn is not None else self.ensure()
        client, page = c["client"], c["page"]
        cookies = (client.send("Storage.getCookies", {}, None) or {}).get("cookies") or []
        cookies = [ck for ck in cookies if _is_doubao_cookie(ck)]
        storage = page.evaluate(
            "(() => { const dump = (s) => { const o = {}; for (let i = 0; i < s.length; i++) "
            "{ const k = s.key(i); o[k] = s.getItem(k); } return o; };"
            " return { origin: location.origin, localStorage: dump(window.localStorage), "
            "sessionStorage: dump(window.sessionStorage) }; })()") or {}
        state = {"version": 1, "exportedAt": now_str(),
                 "url": page.evaluate("location.href") or "",
                 "cookies": cookies, "storage": storage}
        out = path or self.state_file or (os.path.join(self.ws.root, SESSION_STATE_FILE) if self.ws
                                         else os.path.join(os.getcwd(), SESSION_STATE_FILE))
        write_session_state(out, state)
        return {"ok": True, "path": out, "cookies": len(cookies)}

    def import_session(self, state=None, path=None):
        """注入登录态: Network.setCookies 回放 cookies；Page.addScriptToEvaluateOnNewDocument
        注入 localStorage/sessionStorage（origin 匹配才写）—— 同 target 的后续导航/新 frame 自动带上；
        新开的独立 target 需重新附着后再注入一次（调用方按需重放）。返回 {ok, cookies, script}。
        S3: cookie 域白名单 —— 只接受 doubao.com 及其子域（恶意共享工作区的 session_state.json
        此前可向任意域注入 Cookie: 会话固定/登录态污染）；无 domain 的条目一律落到
        DOUBAO_URL（注入目标页），不再采用文件里攻击者可控的 state.url 定域。"""
        c = self.ensure()
        client, page = c["client"], c["page"]
        state = read_session_state(path) if (state is None and path) else state
        if state is None:
            raise RuntimeError("会话状态缺失（需要 state 对象或可读的 path）")
        if not isinstance(state, dict):
            raise RuntimeError("会话状态文件格式异常（顶层不是对象）")
        cookies_in = state.get("cookies") or []
        cookies_out = []
        rejected = 0
        for ck in cookies_in:
            if not isinstance(ck, dict) or not ck.get("name"):
                continue
            if not _cookie_domain_injectable(ck):
                rejected += 1  # S3: 跨域条目静默丢弃（不注入、不报错中断）
                continue
            mapped = {k: ck[k] for k in _SESSION_COOKIE_FIELDS if k in ck}
            if not mapped.get("domain"):
                # S3: 无 domain 的兜底 url 只允许取注入目标页（常量），不用文件里可控的 state.url
                mapped["url"] = DOUBAO_URL
            cookies_out.append(mapped)
        if rejected:
            log.warn(f"  会话状态注入: 丢弃 {rejected} 条非 doubao.com 域的 Cookie（S3 域白名单）")
        if cookies_out:
            client.send("Network.setCookies", {"cookies": cookies_out}, page.sessionId)
        script_id = None
        storage = state.get("storage") or {}
        if isinstance(storage, dict) and (storage.get("localStorage") or storage.get("sessionStorage")):
            src = ("(() => { const data = " + json.dumps(storage, ensure_ascii=False) + ";"
                   " const apply = () => { try { if (location.origin !== data.origin) return;"
                   " for (const [k, v] of Object.entries(data.localStorage || {}))"
                   " { try { localStorage.setItem(k, v); } catch (e2) {} }"
                   " for (const [k, v] of Object.entries(data.sessionStorage || {}))"
                   " { try { sessionStorage.setItem(k, v); } catch (e3) {} } } catch (e1) {} }; apply(); })()")
            r = client.send("Page.addScriptToEvaluateOnNewDocument", {"source": src}, page.sessionId)
            script_id = (r or {}).get("identifier")
        return {"ok": True, "cookies": len(cookies_out), "script": script_id}

    def close(self, kill=None):
        """统一资源回收: 先关 websocket+读线程，再按需回收本次拉起的 Chrome（M2/P3/P9）。

        kill=None（默认）: 自动判定 —— headless 拉起的 Chrome 必须回收（否则任务结束后常驻、
        占内存并持 profile 锁）；可见窗口保留（登录态常驻设计）。kill=True/False 可强制覆盖。
        退出前尽力导出一次会话状态（⑨-G5; 失败静默 —— 导出只是锦上添花，不能阻断回收）。
        """
        if self.conn is not None:
            try:
                # PY2-02: 用现有连接收尾导出（不走 ensure 重连），失败静默
                self.export_session(conn=self.conn)
            except Exception:
                pass
        conn, self.conn = self.conn, None
        if conn:
            client = conn.get("client")
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass
        spawned = (conn or {}).get("spawned_pid")
        if spawned and (kill if kill is not None else bool(self.cfg.get("headless"))):
            close_chrome(spawned)

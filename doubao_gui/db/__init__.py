# -*- coding: utf-8 -*-
"""db 包 —— 状态文件存取抽象（① 借鉴 feapder 拆包边界: db）。

工作区全部状态文件（manifest/cloud/registry/sync_state/batch_state/账号租约）的读写
只在这里实现（统一入口，禁止重复定义）。写路径收敛到单一 withLock 边界（④）:

  with_state_lock(paths)  = 进程内 RLock（同线程重入判重, 防自重入死锁）
                          + 跨进程文件锁（Windows: msvcrt 区域锁 on <file>.pylock 侧车;
                            非 Windows 退化为进程锁）
  save_manifest/save_cloud/save_registry/save_batch_state/save_sync_state
                          全部经 _atomic_write_json + with_state_lock —— 读-改-写段
                          （如 cmd_batch 记账）在外层再套一把同名锁即可整段互斥（重入安全）。
  版本号乐观并发: batch_state 带 _version，读-改-写冲突（外部改写）时重读重放而非覆盖。
"""
import json
import os
import re
import socket
import tempfile
import threading
import time
from contextlib import contextmanager

from utils import log, now_str, as_int, num_or_none
from setting import settings


# ================= 原子写 + 进程内 IO 锁 =================

# 进程内工作区文件读写互斥（P6）: Windows 上读者句柄未关闭时 os.replace 会报共享冲突
# （WinError 32/5）。GUI 的 UI 线程读 manifest/cloud 与工作线程 save_* 在此锁上串行化;
# os.replace 的短退避重试继续兜底跨进程冲突。
_WS_IO_LOCK = threading.RLock()


def _atomic_write_json(p, obj):
    """原子写 JSON（manifest/cloud/accounts.json/batch_state 统一入口）:
    同目录 tempfile.mkstemp 建临时文件（杜绝手拼随机名撞号/残留），os.replace 原子替换,
    finally 保证任何异常路径都不留 .tmp 垃圾。半截 JSON 曾被静默当成"文件不存在/损坏"。"""
    d = os.path.dirname(os.path.abspath(p)) or "."
    fd, tmp = tempfile.mkstemp(prefix=os.path.basename(p) + ".", suffix=".tmp", dir=d)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, indent=2)
        with _WS_IO_LOCK:
            for attempt in range(6):
                try:
                    os.replace(tmp, p)
                    return
                except PermissionError:
                    # Windows 共享冲突（目标正被外部进程读取）: 短退避重试, 否则整轮爬取/导出结果会随异常丢失（P6）
                    if attempt >= 5:
                        raise
                    time.sleep(0.02 * (2 ** attempt))
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


# ================= withLock 单一写边界（④: 进程锁 + 跨进程文件锁, 重入判重） =================

try:
    import msvcrt  # Windows 区域文件锁
except ImportError:  # 非 Windows（CI/容器）退化为进程锁
    msvcrt = None

_LOCKS_GUARD = threading.Lock()
_STATE_LOCKS = {}  # abspath(key) -> _StateLock（按路径复用, 同路径同线程重入走深度计数）
LOCK_TIMEOUT = 15.0


class _StateLock:
    """同进程 RLock（可重入）+ 跨进程 msvcrt 区域锁。深度只在 0→1 时碰 OS 锁,
    归零才释放 —— 同线程嵌套（cmd_batch 记账段内再 save_batch_state）绝不自锁。"""

    def __init__(self, path):
        self.path = os.path.abspath(path)
        self.lock_path = self.path + ".pylock"
        self.rlock = threading.RLock()
        self.depth = 0
        self.fd = None

    def _os_lock(self, timeout):
        if msvcrt is None:
            return None
        fd = os.open(self.lock_path, os.O_CREAT | os.O_RDWR)
        deadline = time.time() + max(0.5, float(timeout))
        while True:
            try:
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                return fd
            except OSError:
                if time.time() >= deadline:
                    # 拿不到跨进程锁（杀毒/备份工具长期占用）: 降级为进程内互斥并告警 ——
                    # 原子替换仍保证文件不半截; 不抛错避免把可继续的任务毒化
                    os.close(fd)
                    log.warn(f"跨进程状态锁等待超时（降级为进程内互斥）: {self.lock_path}")
                    return None
                time.sleep(0.05)

    @contextmanager
    def acquire(self, timeout=LOCK_TIMEOUT):
        self.rlock.acquire()
        try:
            first = self.depth == 0
            if first:
                try:
                    self.fd = self._os_lock(timeout)
                except OSError:
                    self.fd = None
            self.depth += 1
            try:
                yield
            finally:
                self.depth -= 1
                if self.depth == 0 and self.fd is not None:
                    try:
                        msvcrt.locking(self.fd, msvcrt.LK_UNLCK, 1)
                    except OSError:
                        pass
                    try:
                        os.close(self.fd)
                    except OSError:
                        pass
                    self.fd = None
                    try:
                        os.remove(self.lock_path)  # 侧车锁不留垃圾（正在被他人抢时 remove 失败无害）
                    except OSError:
                        pass
        finally:
            self.rlock.release()


def _state_lock_for(path):
    key = os.path.abspath(path)
    with _LOCKS_GUARD:
        lock = _STATE_LOCKS.get(key)
        if lock is None:
            lock = _StateLock(path)
            _STATE_LOCKS[key] = lock
        return lock


@contextmanager
def with_state_lock(paths, timeout=LOCK_TIMEOUT):
    """状态文件读-改-写段的单一锁边界。多路径按规范化顺序加锁（防 ABBA 死锁）;
    同线程重复进入同一路径走 RLock 重入（防自重入死锁）。"""
    norm = sorted({os.path.abspath(p) for p in paths})
    if not norm:
        yield
        return
    locks = [_state_lock_for(p) for p in norm]
    if len(locks) == 1:
        with locks[0].acquire(timeout):
            yield
        return

    def _enter_all(i):
        if i >= len(locks):
            yield
            return
        with locks[i].acquire(timeout):
            for _ in _enter_all(i + 1):
                yield

    for _ in _enter_all(0):
        yield


def state_write(path, obj, lock_paths=None):
    """带锁原子写（save_* 家族的统一落点）。lock_paths 缺省锁目标文件自身。"""
    with with_state_lock([path] + list(lock_paths or [])):
        _atomic_write_json(path, obj)


# ================= 工作区（与 Node 版同构） =================

class Workspace:
    def __init__(self, root):
        self.root = os.path.abspath(root)
        self.linksPath = os.path.join(self.root, "links.txt")
        self.manifestPath = os.path.join(self.root, "manifest.json")
        self.cloudPath = os.path.join(self.root, "cloud_sessions.json")
        self.reportPath = os.path.join(self.root, "report.md")
        self.rawDir = os.path.join(self.root, "raw")
        self.exportDir = os.path.join(self.root, "exports")
        self.downloadDir = os.path.join(self.root, "downloads")
        self.sampleDir = os.path.join(self.root, "sample_data")

    def ensure_dirs(self):
        for d in (self.root, self.rawDir, self.exportDir, self.downloadDir, self.sampleDir):
            os.makedirs(d, exist_ok=True)

    def load_manifest(self):
        return self.load_json(self.manifestPath, {})

    def save_manifest(self, m):
        state_write(self.manifestPath, m)

    def load_cloud(self):
        c = self.load_json(self.cloudPath, {"sessions": []})
        # 归一化: 手改/旧版可能写出 sessions:null 或顶层非 dict —— 统一收敛成 {"sessions": [...]},
        # 否则 cmd_batch/cmd_scan 逐点崩溃（NoneType not iterable / None.append）。
        if not isinstance(c, dict):
            c = {"sessions": []}
        if not isinstance(c.get("sessions"), list):
            c["sessions"] = []
        return c

    def save_cloud(self, c):
        state_write(self.cloudPath, c)

    def _archive_corrupt_json(self, p, e):
        """解析失败留档（复刻 load_registry 策略）: 先把 p 改名 <p>.corrupt-<毫秒>（撞名递增 -n）。
        绝不能静默回退 —— 半截文件里还有全部业务状态，后续 save_* 会用空/默认状态永久覆写它。
        留档失败（文件被独占占用等）直接 raise，阻止后续用空状态覆盖。"""
        base = f"{p}.corrupt-{int(time.time() * 1000)}"
        corrupt = base
        n = 1
        while os.path.exists(corrupt):  # 留档命名不能与已有文件撞名
            corrupt = f"{base}-{n}"
            n += 1
        try:
            os.replace(p, corrupt)
        except Exception as e2:
            raise RuntimeError(
                f"{os.path.basename(p)} 损坏（{e}）且留档失败（{e2}）: {p}；"
                f"请手工处理该文件后重试（恢复前请勿执行任何会写盘的操作）")
        log.error(f"{os.path.basename(p)} 解析失败（{e}），原文件已留档为 {corrupt}，本次按默认值继续；"
                  f"恢复前请勿执行会写盘的操作（修复后把 {corrupt} 改名回原名即可）")

    def load_json(self, p, dflt):
        """读 JSON: 文件不存在静默返回默认值; JSON/编码损坏 → 留档后返回默认值（见 _archive_corrupt_json）;
        其余读失败 warn 后返回默认值。PermissionError（Windows 共享冲突）短退避重试一次（P6）。
        整个读取持进程内 IO 锁, 与 write_json 的 os.replace 串行化。"""
        for attempt in range(2):
            try:
                with _WS_IO_LOCK:
                    with open(p, "r", encoding="utf-8") as f:
                        raw = f.read()
                return json.loads(raw)
            except FileNotFoundError:
                return dflt
            except (json.JSONDecodeError, UnicodeDecodeError) as e:
                # 损坏 ≠ 不存在: 先留档再回退默认值（与 load_registry/accounts.json 同策略）
                self._archive_corrupt_json(p, e)
                return dflt
            except PermissionError as e:
                if attempt == 0:
                    time.sleep(0.05)
                    continue
                log.warn(f"读取失败（返回默认值）: {p}: {e}")
                return dflt
            except OSError as e:
                log.warn(f"读取失败（返回默认值）: {p}: {e}")
                return dflt
        return dflt

    def write_json(self, p, obj):
        state_write(p, obj)


def new_record(sid, url):
    return {
        "id": sid, "url": url, "status": "pending", "title": None, "safe_title": None,
        "raw_path": None, "export_dir": None, "files": None, "message_count": None,
        "conversation_id": None, "cloud_message_count": None, "fetch_attempts": 0,
        "parse_attempts": 0, "last_error": None, "verify_note": None,
        "deleted_at": None, "deleted_by": None,
        "created_at": now_str(), "updated_at": now_str(),
    }


def cloud_find(cloud, sid):
    for s in cloud.get("sessions", []):
        if s.get("id") == sid:
            return s
    return None


def cloud_upsert(cloud, sid, title, count, update_time=None):
    """云端缓存按会话 upsert。update_time 一并落库: 分批流水线的失败预算恢复判定
    （failUpd）要用它判断"会话自上次失败后有没有新更新"（与 Node cloudUpsert 对齐）。"""
    cloud.setdefault("sessions", [])
    for s in cloud["sessions"]:
        if s.get("id") == sid:
            if title:
                s["title"] = title
            if count is not None:
                s["message_count"] = count
            upd = num_or_none(update_time)
            if upd is not None:
                s["update_time"] = upd
            return
    entry = {"id": sid, "title": title if title else sid, "message_count": count, "update_time": None}
    upd = num_or_none(update_time)
    if upd is not None:
        entry["update_time"] = upd
    cloud["sessions"].append(entry)


# ================= 采集增量水位线（sync_state.json，与 Node 版同格式互通） =================
# recent_conv 列表按 update_time 倒序，「某一页全部条目 update_time <= 水位线」即这一页及其后
# 全部会话上次都已枚举过，可整页早停。水位线只增不减（取 max）: 某轮枚举失败/不完整时不回退。
# 该文件只是游标不参与业务数据: ① 不进工作区整包 ② 清空业务数据时随 _FORCE_CLEAN_FILES 删除。
SYNC_STATE_FILE = "sync_state.json"


def load_sync_state(ws):
    """读水位线游标。损坏/不存在 → {syncedTo:0}（游标回退只会全量重枚举一次，可接受）。"""
    st = ws.load_json(os.path.join(ws.root, SYNC_STATE_FILE), {})
    return {"syncedTo": as_int((st or {}).get("syncedTo")) or 0,
            "at": (st or {}).get("at"),
            "sessions": as_int((st or {}).get("sessions")) or 0}


def save_sync_state(ws, max_upd, sessions):
    """记一笔水位线。max_upd=本次枚举到的最大 update_time（只增不减取 max）；
    sessions=本次枚举条数（仅日志用）。无变化不重写；取不到正数不推进。"""
    max_upd = as_int(max_upd) or 0
    if max_upd <= 0:
        return
    cur = load_sync_state(ws)
    nxt = max(cur["syncedTo"], max_upd)
    if nxt == cur["syncedTo"] and cur["sessions"] == (sessions or 0):
        return  # 无变化不重写
    state_write(os.path.join(ws.root, SYNC_STATE_FILE),
                {"version": 1, "syncedTo": nxt, "at": now_str(), "sessions": int(sessions or 0)})


def max_update_time(sessions):
    """从枚举结果取最大 update_time（取不到时间戳的会话不参与，返回 0 表示不该推进水位线）。"""
    m = 0
    for s in sessions or []:
        u = num_or_none((s or {}).get("update_time")) or 0
        if u > m:
            m = u
    return m


# ================= 账号级锁与租约（Windows 无 fcntl: O_EXCL 原子创建 + TTL/mtime 超时接管） =================
# 锁文件格式（与 Node doubao_session_tool.mjs acquireAccountLease 同格式同判定, 双端互通——
# Node selftest 以本格式写"Python 形态"锁做交叉接管断言）: <工作区>/.account-lock.json（1 工作区 = 1 账号）
#   {"version":1, "host":<主机名>, "pid":<持有进程>, "startedAt":<可读时间>, "startedAtMs":<毫秒>,
#    "ttlSec":<租约时长>, "command":"collect"}
# 判定: 未过期且（跨主机 或 同主机进程仍活着）→ 拒绝启动并报占用者；过期或宿主进程已死 → 接管。
# 进程崩溃后锁由 TTL/存活检测释放（"锁由 OS/超时释放"的等价实现）。
# 「in_flight 条目原子重置」的对等语义: 本工具没有任何"标记为采集中的"持久化状态（pending 记录
# 天然可重入, 失败留失败队列），接管即等价于把残留工作归位 pending —— 无需显式重置动作。
ACCOUNT_LOCK_FILE = ".account-lock.json"
ACCOUNT_LOCK_DEFAULT_TTL = settings.ACCOUNT_LOCK_DEFAULT_TTL  # 15 分钟: 过期即可安全接管

# 进程内租约持有深度（与 Node accountLeaseDepth 同构）: 同进程重复获取直接放行计数
# （cmdBatch→cmdCollect / cmdRun 的采集+删除嵌套会走到这里），归零才真正摘锁。
_LEASE_DEPTH = {}
_LEASE_DEPTH_GUARD = threading.Lock()


def _pid_alive(pid):
    """进程存活检测（Windows: OpenProcess；判定不了时保守返回 True——宁可不采，不可双采）。
    S8: pid 字段来自工作区互通文件 .account-lock.json（可能被改坏/类型怪异）——
    int() 解析失败按「进程不明」保守返回 True 并 warn，绝不击穿 acquire_account_lease
    （此前 ValueError/TypeError 直接抛出会让 cmd_collect/cmd_batch 任务整体失败，直到手工删锁）。"""
    try:
        pid = int(pid or 0)
    except (TypeError, ValueError):
        log.warn(f"账号锁 pid 字段异常（{pid!r}），按「进程不明」保守处理（等 TTL 过期或手工删锁）")
        return True
    if pid <= 0:
        return False
    if pid == os.getpid():
        return True
    try:
        import ctypes
        k32 = ctypes.windll.kernel32  # 本工具仅面向 Windows（taskkill/run.bat 同假设）
        h = k32.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if not h:
            return False
        try:
            # 仅 OpenProcess 成功不够: 终止后未被回收的进程句柄仍可打开 —— 用 0ms Wait
            # 区分「仍在运行」（WAIT_TIMEOUT）与「已终止」（WAIT_OBJECT_0）, 后者视为死进程
            WAIT_TIMEOUT = 0x00000102
            return k32.WaitForSingleObject(h, 0) == WAIT_TIMEOUT
        finally:
            k32.CloseHandle(h)
    except Exception:
        return True


def acquire_account_lease(ws, command="collect", ttl_sec=ACCOUNT_LOCK_DEFAULT_TTL):
    """获取账号采集租约。返回 (True, lease dict) 或 (False, 占用者描述)。
    · 同进程重入: 锁是本进程（host+pid 相同）→ 直接放行并计深度（嵌套调用不自锁）
    · 启动顺手清孤儿: 已过期或宿主进程已死的旧锁直接接管（原子 O_EXCL 重建）
    · 未过期且占用者健在 → 拒绝（GUI 双开 / CLI+GUI 同账号双采会互踩 profile、CDP 端口与清单）"""
    lock_path = os.path.join(ws.root, ACCOUNT_LOCK_FILE)
    os.makedirs(ws.root, exist_ok=True)
    now_ms = int(time.time() * 1000)
    with _LEASE_DEPTH_GUARD:
        depth = _LEASE_DEPTH.get(ws.root, 0)

    def _read_lock():
        try:
            with open(lock_path, "r", encoding="utf-8") as f:
                j = json.load(f)
            return j if isinstance(j, dict) else None
        except Exception:
            return None  # 半截/不可读 = 无效锁, 视同孤儿接管

    existing = _read_lock()
    if existing:
        same_host = str(existing.get("host") or "") == socket.gethostname()
        if same_host and as_int(existing.get("pid")) == os.getpid():
            with _LEASE_DEPTH_GUARD:
                _LEASE_DEPTH[ws.root] = depth + 1
            return True, existing  # 本进程重入: 不动锁文件
        started_ms = as_int(existing.get("startedAtMs")) or 0
        ttl = as_int(existing.get("ttlSec")) or ACCOUNT_LOCK_DEFAULT_TTL
        expired = now_ms > started_ms + ttl * 1000
        holder_alive = (not same_host) or _pid_alive(existing.get("pid"))
        if not expired and holder_alive:
            return False, (f"主机 {existing.get('host') or '?'} pid={existing.get('pid')} "
                           f"自 {existing.get('startedAt') or '?'}（TTL {ttl}s，命令 {existing.get('command') or '?'}）")
        try:
            os.remove(lock_path)
        except OSError:
            return False, f"过期旧锁删除失败（可能被占用）: {lock_path}"
    payload = {"version": 1, "host": socket.gethostname(), "pid": os.getpid(),
               "startedAt": now_str(), "startedAtMs": now_ms,
               "ttlSec": int(ttl_sec), "command": command}
    try:
        fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        j = _read_lock() or {}
        return False, f"主机 {j.get('host') or '?'} pid={j.get('pid')}（并发竞争，稍后重试）"
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    with _LEASE_DEPTH_GUARD:
        _LEASE_DEPTH[ws.root] = 1
    return True, payload


def release_account_lease(ws):
    """释放本进程持有的租约（校验 host+pid 匹配才删，避免误摘他人锁）。深度归零才真正摘锁。"""
    lock_path = os.path.join(ws.root, ACCOUNT_LOCK_FILE)
    with _LEASE_DEPTH_GUARD:
        depth = _LEASE_DEPTH.get(ws.root, 0) - 1
        if depth > 0:
            _LEASE_DEPTH[ws.root] = depth
            return
        _LEASE_DEPTH.pop(ws.root, None)
    try:
        with open(lock_path, "r", encoding="utf-8") as f:
            j = json.load(f)
    except Exception:
        return
    if isinstance(j, dict) and str(j.get("host") or "") == socket.gethostname() \
            and as_int(j.get("pid")) == os.getpid():
        try:
            os.remove(lock_path)
        except OSError:
            pass


# ================= 多账号注册表（accounts.json 与 Node 版互通） =================

ACCOUNTS_FILE = "accounts.json"
ACCOUNTS_DIR = "accounts"
DEFAULT_ACCOUNT_ID = "default"
ACCOUNT_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")


def default_registry(root):
    return {
        "version": 1,
        "defaultAccountId": DEFAULT_ACCOUNT_ID,
        "accounts": [{
            "id": DEFAULT_ACCOUNT_ID, "name": "默认账号", "workspaceRoot": ".",
            "profileDir": "chrome-profile", "cdpPort": settings.DEFAULT_CDP_PORT,
            "createdAt": now_str(), "note": "兼容旧单工作区布局（直接使用 <root>）",
        }],
    }


def load_registry(root):
    """读多账号注册表。与 Node 版 loadRegistry 对齐:
    · 文件不存在 → 惰性返回默认注册表（不落盘，老用户目录不凭空多文件）
    · 读取失败（权限/占用）→ warn 后按未初始化处理
    · JSON 损坏 → 先改名留档 <name>.corrupt-<时间戳>（不撞名）再回退 —— 绝不能静默回退:
      半截文件里还有全部多账号配置，静默回退会让后续 save_registry 用默认注册表
      永久覆写残存文件，表现为「其他账号凭空消失」。留档失败则直接抛错阻止覆盖。"""
    file = os.path.join(root, ACCOUNTS_FILE)
    reg = None
    try:
        with open(file, "r", encoding="utf-8") as f:
            raw = f.read()
    except FileNotFoundError:
        return default_registry(root)
    except Exception as e:
        log.warn(f"[registry] 读取 {file} 失败（{e}），按未初始化处理")
        return default_registry(root)
    try:
        reg = json.loads(raw)
    except Exception as e:
        base = f"{file}.corrupt-{int(time.time() * 1000)}"
        corrupt = base
        n = 1
        while os.path.exists(corrupt):  # 留档命名不能与已有文件撞名
            corrupt = f"{base}-{n}"
            n += 1
        try:
            os.replace(file, corrupt)
        except Exception as e2:
            # 留档失败（文件被占用等）→ 直接抛错, 绝不用默认注册表覆盖它
            raise RuntimeError(
                f"accounts.json 损坏（{e}）且留档失败（{e2}）: {file}；请手工处理该文件后重试")
        log.error(f"[registry] accounts.json 解析失败（{e}），原文件已留档为 {corrupt}，"
                  f"账号列表已按空注册表重建；修复后把 {corrupt} 改名回 accounts.json 即可。"
                  f"在留档恢复前请勿新建/修改账号（否则会用默认注册表覆盖该文件）")
        reg = None
    if not isinstance(reg, dict) or not isinstance(reg.get("accounts"), list) or not reg["accounts"]:
        return default_registry(root)
    if not reg.get("defaultAccountId") or not any(a.get("id") == reg["defaultAccountId"] for a in reg["accounts"]):
        reg["defaultAccountId"] = reg["accounts"][0]["id"]
    for a in reg["accounts"]:
        # 账号 ID 合法性校验（与 Node loadRegistry 对齐）: ACCOUNT_ID_RE 是唯一信任边界 ——
        # 后续 remove_account(purge) 会用 id 拼 rmtree 路径, 非法 ID（如 "../../evil"）＝路径注入。
        # 校验必须落在任何默认值补齐之前。
        if not ACCOUNT_ID_RE.match(str(a.get("id") or "")):
            raise RuntimeError(f"账号 ID 非法: {a.get('id')!r}（须匹配 {ACCOUNT_ID_RE.pattern}）")
        if not a.get("workspaceRoot"):
            a["workspaceRoot"] = "." if a["id"] == reg["defaultAccountId"] else os.path.join(ACCOUNTS_DIR, a["id"], "workspace")
        if not a.get("profileDir"):
            a["profileDir"] = "chrome-profile" if a["id"] == reg["defaultAccountId"] else os.path.join(ACCOUNTS_DIR, a["id"], "chrome-profile")
        if not a.get("cdpPort"):
            a["cdpPort"] = settings.DEFAULT_CDP_PORT
    return reg


def batch_pending_ids(cloud_s, state_s, whitelist, replay=True):
    """待处理判定（三态 + 重放开关，与 Node batchPendingIds 同构）:
    done（completed 有条目）/ 白名单 / in_flight（含他人活着的认领租约）一律不重跑；
    failed 按开关重放 —— 默认重放（断点续跑语义，采集失败的会话下一轮仍被处理）；
    replay=False（对应 Node --skip-failed）只处理从未跑过的。"""
    out = []
    for s in (cloud_s.get("sessions") or []):
        sid = str(s.get("id") or "")
        if not sid or sid.startswith("title-"):
            continue
        if sid in (state_s.get("completed") or {}):
            continue
        if sid in whitelist:
            continue
        if sid in (state_s.get("in_flight") or {}):
            continue
        if not replay and batch_entry_state(state_s, sid) == "failed":
            continue
        out.append(sid)
    return out


def save_registry(root, reg):
    os.makedirs(root, exist_ok=True)
    # 原子写（tmp 同目录 + os.replace）: 直接开写会留下半截 accounts.json, 下次启动被当成损坏
    state_write(os.path.join(root, ACCOUNTS_FILE), reg)


def account_workspace(root, acc):
    wr = acc.get("workspaceRoot") or "."
    return Workspace(os.path.join(root, wr) if not os.path.isabs(wr) else wr)


# ================= 分批账本 batch_state.json（与 Node 版三态账本同契约互通） =================
# 双端互通格式（与 Node doubao_session_tool.mjs migrateBatchState 注释逐字段同契约）:
#   {
#     completed: {id: {at, note}},                       ← 终结投影（兼容旧工具，永远保留）
#     attempts:  {id: n},                                ← 重试计数
#     failUpd:   {id: upd},                              ← 上次失败时的 update_time 快照（恢复判定）
#     results:   {id: {state:"confirmed"|"failed", at, note}},  ← fail-closed 账本:
#                  只有「明确确认」的终结才记 confirmed，未确认一律 failed，failed 永不进 completed
#     in_flight: {id: {claimedAt, host, pid, command}},  ← 认领租约（三态的 in_flight）:
#                  进程中断残留由 load_batch_state 按租约（TTL/同主机死进程）读即回收 → 回到 pending
#     _version:  n                                       ← 乐观并发版本号（每次 flush 自增，双端同名同语义）
#   }
BATCH_STATE_FILE = "batch_state.json"
BATCH_CLAIM_TTL_MS = 15 * 60 * 1000  # 认领租约: 超时未确认即回收重排队（配合账号锁的租约思想）
_BATCH_KEYS = ("completed", "attempts", "failUpd", "results", "in_flight")


def batch_claim_expired(j, now_ms=None):
    """认领租约是否已失效（回收重排队）: 超时必回收；同主机认领进程已死即回收（pid 存活探测）；
    跨主机活着的认领者只能等 TTL —— 宁可不重跑，不可双跑（与账号锁接管判定同思路）。"""
    claimed_at = as_int((j or {}).get("claimedAt")) or 0
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    if not claimed_at or now_ms > claimed_at + BATCH_CLAIM_TTL_MS:
        return True
    same_host = str((j or {}).get("host") or "") == socket.gethostname()
    return same_host and not _pid_alive(as_int((j or {}).get("pid")))


def migrate_batch_state(raw):
    """旧 {completed,attempts,failUpd} 文件 → 新三态结构（迁移先于 schema）: results 补齐、
    attempts/failUpd 原样透传（failUpd 丢了恢复判定就永远失效）、completed 的 at/note 无损。
    幂等且不覆盖: results 里已有的 confirmed 条目（无论哪端写的）一律保留；未知键透传（不抹除他端扩展）。

    双端字面同构记录（2026-11-08 Python 范围确认, 消 OPTIMIZATION §11「字面一致待确认」态;
    selftest 步骤 21 batch-state-parity 组与 Node selftest S4（doubao_session_tool.mjs:4685-4692）互为交叉断言）:
      ✅ 与 Node migrateBatchState（doubao_session_tool.mjs:3706-3730）逐字段 diff 确认同构:
         ① 非 dict 输入归零 ② 五键（completed/attempts/failUpd/results/in_flight）浅拷贝补齐
         ③ 未知键透传 ④ completed→confirmed 回填（已有 confirmed 不覆盖、at/note 无损）
         ⑤ attempts∪failUpd→failed 回填（completed 已终结跳过、note 同串） ⑥ 遍历序/去重语义。
         （completed 值为 {} 时 JS 真值跳过/Python 假值进入 failed 分支, 但 confirmed 回填已先行
          把该键写为 confirmed, 两端终态一致 —— 端态等价, 不算差异。）
      ⚠️ 显式差异两点（均为垃圾输入边界, 合法账本无感）:
         a) _version 非整数标量: Node Number() 保留真值浮点（12.7→12.7）, 本端 as_int 截断（12.7→12）。
            显式不对齐: peek_batch_state_version/update_batch_state 同用 as_int, 读取与版本探测必须
            同一归一口径, 否则 12.7 会制造乐观并发「自假冲突」; 双端 save_* 只写整数。
         b) completed/results 值为非 dict 真值: Node (rec && rec.at) 静默降级, 本端原先会 AttributeError
            —— 已对齐 Node 语义（下方 isinstance 降级）, 见 selftest batch-state-parity 垃圾输入断言。
    OPTIMIZATION §11 旧断语「Python 读取侧不做 results 回填」与现码不符: load_batch_state → 本函数
    会回填 results（selftest「旧 batch_state 迁移」组在钉）; 「读取侧」的真实承诺是纯读不写盘。"""
    src = raw if isinstance(raw, dict) else {}
    out = {k: dict(src[k]) if isinstance(src.get(k), dict) else {} for k in _BATCH_KEYS}
    out["_version"] = as_int(src.get("_version")) or 0
    for k, v in src.items():
        if k not in out:
            out[k] = v
    for rid, rec in out["completed"].items():
        r = out["results"].get(rid)
        if isinstance(r, dict) and r.get("state") == "confirmed":
            continue  # 双端已确认 → 不覆盖
        rd = rec if isinstance(rec, dict) else {}  # 非 dict 真值按 Node (rec && rec.at) 语义降级为空记录
        out["results"][rid] = {"state": "confirmed", "at": rd.get("at") or "",
                               "note": rd.get("note") or ""}
    for rid in dict.fromkeys(list(out["attempts"].keys()) + list(out["failUpd"].keys())):
        if out["completed"].get(rid):
            continue  # 已终结 → attempts/failUpd 只是残留计数，不记 failed
        r = out["results"].get(rid)
        if isinstance(r, dict) and r.get("state") in ("confirmed", "failed"):
            continue
        out["results"][rid] = {"state": "failed", "at": "",
                               "note": "旧账本迁移: 未终结记录（attempts/failUpd 透传）"}
    return out


def batch_entry_state(state, sid):
    """显式三态: done = completed 有条目；failed = results.state==="failed"；in_flight = 认领租约
    未回收；其余 = pending。唯一的状态判定口，避免各处手写判定漂移（与 Node batchEntryState 同构）。"""
    sid = str(sid)
    if (state.get("in_flight") or {}).get(sid):
        return "in_flight"
    r = (state.get("results") or {}).get(sid)
    if isinstance(r, dict) and r.get("state") == "failed":
        return "failed"
    if (state.get("completed") or {}).get(sid):
        return "done"
    return "pending"


def ledger_del(state, map_name, sid):
    """延迟删除登记（③）: 删除类操作不立即落盘，记入 _del，统一在下一 flush（save_batch_state）应用。"""
    if isinstance(state.get(map_name), dict):
        state[map_name].pop(str(sid), None)
    dels = state.setdefault("_del", {})
    if not isinstance(dels.get(map_name), list):
        dels[map_name] = []
    dels[map_name].append(str(sid))


def ledger_set(state, map_name, sid, value):
    """写入并从延迟删除清单取差集（③）: 本期新增的键即使此前登记过删除也要保留。"""
    if not isinstance(state.get(map_name), dict):
        state[map_name] = {}
    state[map_name][str(sid)] = value
    dels = state.get("_del") or {}
    if isinstance(dels.get(map_name), list):
        state["_del"][map_name] = [x for x in state["_del"][map_name] if x != str(sid)]


def load_batch_state(ws):
    """读分批账本（含三态迁移与失效认领回收）。failUpd 透传（写回时删掉它会让恢复判定失效）；
    results/in_flight 缺省补齐；未知键一律透传（不抹除他端扩展）。损坏留档策略与 Workspace.load_json 同构。
    模拟进程中断（in_flight 残留）后的自动回收: 读取即回收失效租约，会话回到 pending；
    持久化发生在下一次 flush（读不写盘，保持 load 纯读语义）。"""
    st = ws.load_json(os.path.join(ws.root, BATCH_STATE_FILE), {})
    state = migrate_batch_state(st if isinstance(st, dict) else {})
    now_ms = int(time.time() * 1000)
    for k, v in list((state.get("in_flight") or {}).items()):
        if batch_claim_expired(v, now_ms):
            state["in_flight"].pop(k, None)
    return state


def peek_batch_state_version(ws):
    """只读探测磁盘上的 _version（乐观并发用）。文件不存在/不可读 → None（无从冲突，首写直接放行）。"""
    try:
        with open(os.path.join(ws.root, BATCH_STATE_FILE), "r", encoding="utf-8") as f:
            j = json.load(f)
        return (as_int(j.get("_version")) or 0) if isinstance(j, dict) else None
    except Exception:
        return None


def save_batch_state(ws, state):
    """单一写入边界（③）: 应用延迟删除清单（与本期新增取差集）后 _version 自增、原子写（带锁）。"""
    st = dict(state or {})
    if isinstance(st.get("_del"), dict):
        for map_name, keys in st["_del"].items():
            m = st.get(map_name)
            if isinstance(m, dict):
                for k in keys:
                    m.pop(str(k), None)
        st.pop("_del", None)
    st["_version"] = (as_int((state or {}).get("_version")) or 0) + 1
    for k in _BATCH_KEYS:
        if not isinstance(st.get(k), dict):
            st[k] = {}
    state_write(os.path.join(ws.root, BATCH_STATE_FILE), st)


def update_batch_state(ws, mutator, max_retries=3):
    """账本读-改-写唯一入口（③ 乐观并发）: 冲突时重读重放 mutator（而非覆盖，fresh load 重新累计
    计数），重试耗尽才抛错。mutator 返回 False 表示无变化不落盘。同进程由 with_state_lock 串行化，
    跨进程由侧车文件锁串行化，_version 比对是双端同语义的最后防线（与 Node updateBatchState 同构）。"""
    last_conflict = None
    lock_path = os.path.join(ws.root, BATCH_STATE_FILE)
    for attempt in range(1, max_retries + 1):
        with with_state_lock([lock_path]):
            state = load_batch_state(ws)
            rev_before = as_int(state.get("_version")) or 0
            outcome = mutator(state)
            if outcome is False:
                return state
            disk_rev = peek_batch_state_version(ws)
            if disk_rev is not None and disk_rev != rev_before:
                last_conflict = RuntimeError(
                    f"batch_state 版本冲突（磁盘 _version={disk_rev}，读时={rev_before}），"
                    f"第 {attempt}/{max_retries} 次重读重放")
                log.warn(f"[batch] {last_conflict}")
                continue
            save_batch_state(ws, state)
            return state
    raise last_conflict or RuntimeError("batch_state 写入冲突重试耗尽")

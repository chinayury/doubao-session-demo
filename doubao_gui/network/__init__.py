# -*- coding: utf-8 -*-
"""network 包 —— 请求/响应/选择器（① 借鉴 feapder 拆包边界: network）。

抓取层的统一入口: thread 页面抓取（default_fetch）、带重试与事件回调的抓取包装
（try_fetch）、来源解析（resolve_source）、导出 HTML 的 scheme 白名单（safe_href ——
响应侧链接选择器，javascript:/data: 等任意 scheme 一律降级）。
"""
import os
import re
import time
import urllib.parse
import urllib.request


def _is_unc_path(p):
    """S7: Windows UNC 形态（\\\\host\\share\\… 或 //host/share —— win32 下两者等价）。"""
    s = str(p or "")
    if s.startswith("\\\\"):
        return True
    return s.startswith("//") and len(s) > 2 and s[2] not in ("/", "\\")


def default_fetch(url):
    # S7: UNC 形态在任何分支都不许触 —— os.path.exists/open 对 \\\\host\\share 会发起 SMB
    # 出站连接并自动 NTLM 认证（凭据材料外泄）且不可达时每 token 阻塞 ~22s（本地 DoS）。
    if _is_unc_path(url):
        raise RuntimeError(f"S7: 拒绝 UNC 路径（防 SMB 凭据外泄/阻塞）: {url}")
    if url.startswith("file://"):
        local = urllib.parse.url2pathname(urllib.parse.urlparse(url).path)
        if _is_unc_path(local):
            raise RuntimeError(f"S7: 拒绝 UNC 路径（防 SMB 凭据外泄/阻塞）: {local}")
        with open(local, "r", encoding="utf-8") as f:
            return f.read()
    if re.match(r"^https?://", url, re.I):
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (doubao-session-demo)"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            if resp.status != 200:
                raise RuntimeError(f"HTTP {resp.status}")
            return resp.read().decode("utf-8", "replace")
    if os.path.exists(url):
        with open(url, "r", encoding="utf-8") as f:
            return f.read()
    raise RuntimeError(f"无法获取: {url}（不是可用的本地路径或 http(s) URL）")


def is_deterministic_fetch_error(e):
    """增补轮七 B1（借鉴 apify/crawlee 错误分类，与 Node isDeterministicFetchError 对齐）：
    确定性错误不重试——HTTP 403/404/410（链接撤销/失效/资源不存在）、源不可用（无法获取:）、
    本地文件不存在（FileNotFoundError）。瞬态错误（超时/网络抖动/5xx）维持退避重试。"""
    if isinstance(e, FileNotFoundError):
        return True
    m = str(getattr(e, "message", e))
    if re.match(r"^HTTP (403|404|410)\b", m):
        return True
    if m.startswith("无法获取: "):
        return True
    return False


def try_fetch(url, retries=5, fetcher=None, on_event=None):
    fetcher = fetcher or default_fetch
    last_err = None
    for attempt in range(1, retries + 1):
        try:
            return fetcher(url), attempt
        except Exception as e:
            last_err = e
            if on_event:
                on_event(attempt, e)
            # 增补轮七 B1: 确定性错误 1 次即抛（不重试），异常带 fetch_attempts 真实尝试数
            if is_deterministic_fetch_error(e):
                err = RuntimeError(f"第 {attempt} 次即确定性失败（不重试）: {last_err}")
                err.fetch_attempts = attempt
                raise err from e
            if attempt < retries:
                time.sleep(min(0.4 * attempt, 3.0))
    err = RuntimeError(f"重试 {retries} 次仍失败: {last_err}")
    err.fetch_attempts = retries
    raise err


def resolve_source(ws, url):
    """S6/S7: 把清单/manifest 里的 url 解析成可抓取来源。url 是工作区互通文件里的不可信字段:
    · UNC 形态一律拒绝（SMB 凭据外泄/阻塞）;
    · file:// 与绝对本地路径只允许解析后落在工作区内（越界按不可抓取处理, 由调用方记 failed）;
    · 相对路径仍以 ws.root 为基。"""
    u = str(url or "")
    if _is_unc_path(u):
        raise RuntimeError(f"S7: 拒绝 UNC 路径（防 SMB 凭据外泄/阻塞）: {u}")
    if re.match(r"^https?://", u, re.I):
        return u
    root_real = os.path.realpath(ws.root)
    if u.startswith("file://"):
        local = urllib.request.url2pathname(urllib.parse.urlparse(u).path)
        if _is_unc_path(local):
            raise RuntimeError(f"S7: 拒绝 UNC 路径（防 SMB 凭据外泄/阻塞）: {u}")
        real = os.path.realpath(local)
        if not real.lower().startswith(root_real.lower() + os.sep):
            raise RuntimeError(f"S6: 本地抓取目标越界（只允许工作区内文件）: {u} → {local}")
        return u
    if os.path.isabs(u):
        real = os.path.realpath(u)
        if not real.lower().startswith(root_real.lower() + os.sep):
            raise RuntimeError(f"S6: 本地抓取目标越界（只允许工作区内文件）: {u}")
        return u
    joined = os.path.join(ws.root, u)
    # PY2-08（增补轮三）: 相对路径 token 在工作区内不存在时不再回落裸 token —— 此前返回
    # 原 token 后，default_fetch 的 os.path.exists 会按「进程 CWD」二次解析，CWD 恰有同名
    # 文件时读入工作区之外的文件并导出为本会话产物，绕过 S6 的「只允许工作区内」不变量。
    # 现在不存在即判不可抓取（调用方记 failed），根目录只认 ws.root。
    if not os.path.exists(joined):
        raise RuntimeError(f"S6: 本地抓取目标不存在（只允许工作区内文件）: {u} → {joined}")
    return joined


def safe_href(url):
    """只放行 http/https 的 href（与 Node safeHref 逐字对齐），其余 scheme
    （javascript:/data:/vbscript:/file:）返回 None，调用方降级为纯文本。导出 HTML 会在本地
    浏览器打开，不能把快照里的任意 scheme 当链接渲染 —— 一个 javascript: 链接就是一次脚本执行。"""
    u = str(url if url is not None else "").strip()
    if not u:
        return None
    # 协议相对 URL（//host/path）按 https 处理；无 scheme 的相对路径一律不当外链
    if u.startswith("//"):
        return "https:" + u
    if not re.match(r"^https?://", u, re.I):
        return None
    return u

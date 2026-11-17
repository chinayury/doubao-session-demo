# -*- coding: utf-8 -*-
"""browser.py —— 单机版浏览器运行时管理（发行形态: PyInstaller exe + 懒下载）。

背景: CDP 采集依赖本机 Chrome，此前要求用户自装并探测系统路径，分发体验差。
现在把便携版 Chromium（Chrome for Testing）作为首选运行时:

三级解析（find_browser）:
  1) 显式指定: 环境变量 CHROME_PATH（与 CLI / Node 版保持兼容）
  2) 浏览器运行时: 按序查 <应用目录>/runtime/（exe 同目录，绿色便携，随目录整体搬移）
     与 %LOCALAPPDATA%/DoubaoSessionTool/runtime/（应用目录只读时的兜底）
  3) 系统兜底: Chrome → Edge（Windows 10/11 自带）
都没有 → GUI 弹「下载浏览器运行时」对话框。

懒下载双源（download_runtime）: 官方 Chrome for Testing + 用户备用镜像（browser_runtime.json
的 mirrorSources），按序尝试; 任一源下载完成但 SHA256 校验失败 → 视为该源失败自动切换。
安装位置优先应用自身 runtime 目录（不可写才退 %LOCALAPPDATA%），实现整目录绿色便携。
校验值以 browser_runtime.json 为准（scripts/make_browser_manifest.py 对官方包实测生成），
未提供校验值时拒绝安装（防篡改优先于可用性）。仅标准库实现，保持零第三方依赖。
"""
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import urllib.request
import zipfile

APP_DIR_NAME = "DoubaoSessionTool"
RUNTIME_DIR_NAME = "runtime"
RUNTIME_ZIP_NAME = "chrome-win64.zip"
RUNTIME_SUBDIR = "chrome-win64"          # zip 内层目录名（Chrome for Testing 的固定结构）
RUNTIME_DIR_PREFIX = "chrome-"           # 版本键安装目录前缀: chrome-<version>/
RUNTIME_EXE = "chrome.exe"
MARKER_FILE = ".runtime_version"         # 完成标记: 只有解压并验证过 exe 存在的目录才写
ACTIVE_FILE = "active.json"              # 当前生效的运行时目录名（指针，便于多版本切换/回滚）
LINKS_FILE = ".runtime_links"            # 在册版本清单（一行一个），不在册的旧版本目录才被回收
RUNTIME_KEEP_VERSIONS = 3                # 运行时保留策略（⑫）: 每安装根最多保留 N 个版本（active + 回滚窗口）
OFFICIAL_URL_TMPL = "https://storage.googleapis.com/chrome-for-testing-public/{version}/win64/{zip}"
CFT_MIRROR_LIST = "https://registry.npmmirror.com/-/binary/chrome-for-testing/"
DOWNLOAD_ROUNDS = 3                      # 源列表轮换重试轮数（每轮必换起始源，见 download_runtime）
# 安装目录名由版本号拼出（chrome-<version>/）: 版本串只允许版本号常用字符, 挡掉 "../" 之类
# 逃逸安装根的写法（. 允许, / \ 空格 不允许 → 天然无法构成路径穿越）。
VERSION_RE = re.compile(r"^[0-9A-Za-z.+-]+$")
# 下载源只允许 https: —— browser_runtime.json 里被塞进 file:// 时, 下载器会把本地文件
# 当运行时包读走（信息泄漏 + 校验形同虚设）。dl_smoke 用 file:// 小 zip 做离线冒烟
# （不拉 196MB），显式置本开关放行（仅测试用途）。
ALLOW_INSECURE_RUNTIME_SOURCES = False


class Cancelled(Exception):
    """用户取消下载（区别于失败: 取消不再尝试下一个源）。"""


class _HTTPSOnlyRedirectHandler(urllib.request.HTTPRedirectHandler):
    """S1(浏览器): 下载源重定向仅放行 https 目标 —— 此前 urlopen 默认跟随 30x 且不校验
    目标 scheme, https 源 302 跳 http:// 时载荷仍被明文拉取（SHA256 兜底能拒装, 但传输
    已降级）。非 https 重定向直接报错, 由调用方切下一个源。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        u = str(newurl or "")
        if not u.lower().startswith("https:"):
            raise RuntimeError(f"S1: 下载源重定向到非 https 地址，已拒绝: {u}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_DOWNLOADER_OPENER = urllib.request.build_opener(_HTTPSOnlyRedirectHandler)


def app_dir():
    """应用运行区目录: 打包形态=exe 同目录; 源码形态=项目根。运行时安装在这里实现绿色便携。"""
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _app_data_dir():
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    return os.path.join(base, APP_DIR_NAME)


def iter_runtime_roots():
    """运行时查找/安装根目录，按优先级: 应用自身 runtime 目录 → %LOCALAPPDATA% 兜底（兼容旧下载）。"""
    return [
        os.path.join(app_dir(), RUNTIME_DIR_NAME),
        os.path.join(_app_data_dir(), RUNTIME_DIR_NAME),
    ]


def _is_writable(dirpath):
    try:
        os.makedirs(dirpath, exist_ok=True)
        probe = os.path.join(dirpath, ".writable_probe")
        with open(probe, "w", encoding="utf-8") as f:
            f.write("1")
        os.remove(probe)
        return True
    except Exception:
        return False


def choose_install_root():
    """选运行时安装根: 应用目录可写就用应用目录（绿色便携），否则 %LOCALAPPDATA%。"""
    roots = iter_runtime_roots()
    for root in roots:
        if _is_writable(root):
            return root
    return roots[-1]


def _valid_runtime_dir(root, name):
    """目录里有完成标记且 chrome.exe 存在才算可用。
    下载/解压中断留下的半成品目录一律不认（否则 find_browser 会指向一个跑不起来的浏览器）。"""
    if not name or name.startswith(".") or "/" in name or "\\" in name:
        return None
    d = os.path.join(root, name)
    if not os.path.isdir(d):
        return None
    if not os.path.exists(os.path.join(d, MARKER_FILE)):
        return None
    exe = os.path.join(d, RUNTIME_EXE)
    return exe if os.path.exists(exe) else None


def _read_active(root):
    """读 active.json 指针，返回目录名（非法/缺失返回 None）。"""
    try:
        with open(os.path.join(root, ACTIVE_FILE), "r", encoding="utf-8") as f:
            j = json.load(f)
        name = str(j.get("dir") or "")
        return name if name and not name.startswith(".") and "/" not in name and "\\" not in name else None
    except Exception:
        return None


def _atomic_write(path, text):
    """同目录临时文件 + os.replace 原子替换。
    不走 tempfile.mkstemp(): Windows 上 %TEMP% 下建的文件属主-only ACL，
    换账户登录同一台机器会读不到（camoufox write_atomic 的 docstring 明确踩过）。"""
    tmp = os.path.join(os.path.dirname(path), "." + os.path.basename(path) + "." + str(os.getpid()) + ".tmp")
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except Exception:
                pass


def _write_active(root, dir_name):
    try:
        _atomic_write(os.path.join(root, ACTIVE_FILE),
                      json.dumps({"dir": dir_name, "at": _now_str()}, ensure_ascii=False, indent=2) + "\n")
    except Exception:
        pass  # 指针写不了不致命: runtime_browser_path 会退回归档扫描


def _now_str():
    import datetime
    return datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _gc_stale_runtimes(root, keep):
    """回收没有引用的旧版本运行时目录（借鉴 playwright registry 的 .links 引用计数）。
    在册版本（.runtime_links 里有的 + 当前生效的）保留，可回滚；其余删掉省磁盘。"""
    try:
        names = [n for n in os.listdir(root)
                 if n.startswith(RUNTIME_DIR_PREFIX) and n != RUNTIME_SUBDIR
                 and os.path.isdir(os.path.join(root, n))]
    except Exception:
        return
    keep_set = {keep}
    try:
        with open(os.path.join(root, LINKS_FILE), "r", encoding="utf-8") as f:
            for line in f:
                s = line.strip()
                if s:
                    keep_set.add(s)
    except Exception:
        pass
    for n in names:
        if n not in keep_set:
            shutil.rmtree(os.path.join(root, n), ignore_errors=True)


def _prune_registered_versions(root, keep_count=RUNTIME_KEEP_VERSIONS):
    """运行时保留策略（⑫）: active + 最近 N 个在册版本保留，更旧的在册条目移出清单并删除目录。
    同步清理僵尸条目（.runtime_links 里已无对应目录的行）——保证清单与实际目录一一对应。
    安装新版本时在 _gc_stale_runtimes 之前调用：先移除非 active 旧条目，GC 随后兜底。"""
    p = os.path.join(root, LINKS_FILE)
    links = []
    try:
        with open(p, "r", encoding="utf-8") as f:
            links = [ln.strip() for ln in f if ln.strip()]
    except Exception:
        return
    valid = [n for n in links if _valid_runtime_dir(root, n)]  # 僵尸条目剔除
    active = _read_active(root)

    def _mtime(n):
        try:
            return os.path.getmtime(os.path.join(root, n))
        except OSError:
            return 0.0

    # 版本新的优先; 同键（非数字后缀等）按目录 mtime（≈安装时间）新者优先
    ordered = sorted(valid, key=lambda n: (_runtime_version_key(n), _mtime(n)), reverse=True)
    keep = []
    if active and active in valid:
        keep.append(active)
    for n in ordered:
        if len(keep) >= max(1, int(keep_count or 1)):
            break
        if n not in keep:
            keep.append(n)
    removed = [n for n in valid if n not in keep and n != active]
    if removed or len(valid) != len(links):
        try:
            _atomic_write(p, "\n".join(sorted(keep)) + "\n")
        except Exception:
            pass
    for n in removed:
        shutil.rmtree(os.path.join(root, n), ignore_errors=True)


def _register_version(root, dir_name):
    """把版本登记进 .runtime_links（去重追加），供 GC 判定引用。"""
    try:
        have = set()
        p = os.path.join(root, LINKS_FILE)
        if os.path.exists(p):
            with open(p, "r", encoding="utf-8") as f:
                have = {ln.strip() for ln in f if ln.strip()}
        if dir_name not in have:
            have.add(dir_name)
            _atomic_write(p, "\n".join(sorted(have)) + "\n")
    except Exception:
        pass


def _cleanup_stale_staging(root):
    """清理历史下载崩溃留下的 .staging-* 暂存目录（staging 名含 pid, 非当前进程的都是残留）。"""
    try:
        for n in os.listdir(root):
            if n.startswith(".staging-"):
                shutil.rmtree(os.path.join(root, n), ignore_errors=True)
    except Exception:
        pass


def _runtime_version_key(name):
    """'chrome-154.0.8037.92' → (1, (154, 0, 8037, 92)); 解析不了的 → (0, ()) 排最后。
    字典序排序是坑: "chrome-99" > "chrome-154"（'9' > '1'），会选错运行时版本。
    先剥 build 元数据（'+' 之后, 语义版本约定）再分段, 否则 '154.0.1+build' 整段解析失败排最后。"""
    s = str(name or "")
    v = s[len(RUNTIME_DIR_PREFIX):] if s.startswith(RUNTIME_DIR_PREFIX) else s
    v = v.split("+", 1)[0]
    parts = []
    for p in v.split("."):
        if p.isdigit():
            parts.append(int(p))
        else:
            return (0, ())
    return (1, tuple(parts)) if parts else (0, ())


def runtime_browser_path():
    """按序解析运行时 exe: active.json 指针 → 版本目录扫描（版本号数值最大）→ 旧布局兼容。
    只有带完成标记的目录才会返回。"""
    for root in iter_runtime_roots():
        name = _read_active(root)
        if name:
            exe = _valid_runtime_dir(root, name)
            if exe:
                return exe
        cands = []
        try:
            for n in os.listdir(root):
                if n.startswith(RUNTIME_DIR_PREFIX) and n != RUNTIME_SUBDIR and os.path.isdir(os.path.join(root, n)):
                    cands.append(n)
        except Exception:
            cands = []
        for n in sorted(cands, key=_runtime_version_key, reverse=True):
            exe = _valid_runtime_dir(root, n)
            if exe:
                return exe
        legacy = _valid_runtime_dir(root, RUNTIME_SUBDIR)
        if legacy:
            return legacy
    return None


# （bundled_browser_path 已删除: 与 runtime_browser_path 的首个查找根 app_dir()/runtime 完全重叠,
#  find_browser 的 "runtime" 分支已覆盖"随包捆绑"语义, 保留只会误导读者以为有第三条解析路径。）


SYSTEM_CHROME_CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
]
SYSTEM_EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]
SOURCE_LABELS = {
    "env": "环境变量 CHROME_PATH 指定",
    "runtime": "浏览器运行时（应用目录/已下载）",
    "bundled": "随包捆绑运行时",
    "chrome": "系统 Chrome",
    "edge": "系统 Edge（兜底）",
    "none": "未检测到浏览器",
}


def find_browser():
    """返回 (浏览器路径或 None, 来源标签)。"""
    explicit = os.environ.get("CHROME_PATH")
    if explicit and os.path.exists(explicit):
        return explicit, "env"
    p = runtime_browser_path()
    if p:
        return p, "runtime"
    la = os.environ.get("LOCALAPPDATA")
    for p in SYSTEM_CHROME_CANDIDATES + ([os.path.join(la, r"Google\Chrome\Application\chrome.exe")] if la else []):
        if p and os.path.exists(p):
            return p, "chrome"
    for p in SYSTEM_EDGE_CANDIDATES:
        if p and os.path.exists(p):
            return p, "edge"
    return None, "none"


def load_manifest():
    """browser_runtime.json: 源码形态在 doubao_gui/ 下; PyInstaller 冻结后在 _MEIPASS。"""
    here = os.path.dirname(os.path.abspath(__file__))
    bases = [getattr(sys, "_MEIPASS", None), here]
    for base in bases:
        if not base:
            continue
        p = os.path.join(base, "browser_runtime.json")
        if os.path.exists(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    return data
            except Exception:
                pass
    return {}


def official_source(version):
    return OFFICIAL_URL_TMPL.format(version=version, zip=RUNTIME_ZIP_NAME)


def iter_sources(manifest):
    """按序产出 (名称, URL): 官方源在前, 备用镜像在后（可空/可多个）。
    只放行 https: 源（ALLOW_INSECURE_RUNTIME_SOURCES 测试开关除外）—— file:// 会让
    下载器把本地文件当运行时包读走。"""
    version = manifest.get("version")
    if version:
        yield "官方 Chrome for Testing", official_source(version)
    for s in manifest.get("mirrorSources") or []:
        url = _safe_source_url((s or {}).get("url"))
        if url:
            yield (s or {}).get("name") or "备用镜像", url


def _safe_source_url(url):
    """下载源 URL 白名单: https（或测试开关放行的 file）。非法 scheme 返回 None。"""
    u = str(url or "").strip()
    if u.startswith("https:"):
        return u
    if ALLOW_INSECURE_RUNTIME_SOURCES and u.startswith("file:"):
        return u
    return None


def _sha256_file(path, chunk=1 << 20):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def download_runtime(manifest, source_name=None, progress=None, should_cancel=None):
    """下载 + SHA256 校验 + 解压浏览器运行时。

    progress(done_bytes, total_bytes, note) 用于进度条; should_cancel() 返回 True 中止。
    双源按序尝试 + 轮换重试（DOWNLOAD_ROUNDS 轮，每轮换一个起始源）: 单个源下载失败或校验失败
    都自动切下一个; 全部失败返回 {"ok": False, "error": ...}。
    manifest 无 sha256 时拒绝安装（校验值缺失无法防篡改, 需先跑 scripts/make_browser_manifest.py）。

    安装到版本键目录 runtime/chrome-<version>/，并维护 active.json 指针与 .runtime_links 在册清单:
      · 已装好同版本直接复用（不重复下 196MB）
      · 解压先进暂存目录、验证通过后同目录 os.replace 原子改名 —— 绝不在验证通过前动已能用的
        旧运行时（旧代码先 rmtree 再解压，下载一断用户就连浏览器都没了）
      · 完成后回收不在册的旧版本目录（可回滚的版本仍保留）
    """
    sources = list(iter_sources(manifest))
    if source_name:
        # 指定了源名却匹配不上 → 显式报错而不是静默回退到全部源（否则用户以为在用备用源,
        # 实际走了官方源 —— 排障时完全对不上）
        sources = [s for s in sources if s[0] == source_name]
        if not sources:
            return {"ok": False, "error": f"未找到名为「{source_name}」的下载源（browser_runtime.json 的 "
                                          f"mirrorSources 里不存在该名称）"}
    if not sources:
        return {"ok": False, "error": "browser_runtime.json 缺少 version / mirrorSources，无可用下载源"}
    version = str(manifest.get("version") or "").strip()
    if not version:
        return {"ok": False, "error": "browser_runtime.json 缺少 version（无法确定安装目录）"}
    if not VERSION_RE.match(version):
        # 版本号直接拼进安装目录名 chrome-<version>/ 与下载 URL: "../x" 之类会逃逸安装根
        return {"ok": False, "error": f"browser_runtime.json 的 version 非法（仅允许 [0-9A-Za-z.+-]）: {version!r}"}
    expect = str(manifest.get("sha256") or "").strip().lower()
    size_expect = int(manifest.get("sizeBytes") or 0)
    if not expect:
        return {"ok": False,
                "error": "browser_runtime.json 未提供 SHA256 校验值（防篡改校验不可跳过）。"
                         "请先用 scripts/make_browser_manifest.py 生成后再分发。"}
    dir_name = RUNTIME_DIR_PREFIX + version
    # 幂等复用跨安装根: 任一根里同版本已装好就直接切指针复用（此前只查 choose_install_root
    # 选中的那个根, 另一个根里已有同版本时会白下 196MB 装出第二份）
    for root in iter_runtime_roots():
        existing = _valid_runtime_dir(root, dir_name)
        if existing:
            _write_active(root, dir_name)
            return {"ok": True, "path": existing, "source": "已安装（复用）", "version": version,
                    "installRoot": root, "reused": True}
    target_root = choose_install_root()
    # 重试计划: 每轮把源列表轮换一位，避免同一个坏源连续撞满三轮
    plan = []
    for rnd in range(DOWNLOAD_ROUNDS):
        k = rnd % len(sources)
        for name, url in sources[k:] + sources[:k]:
            plan.append((rnd + 1, name, url))
    errors = []
    for rnd, name, url in plan:
        if should_cancel and should_cancel():
            return {"ok": False, "error": "已取消", "cancelled": True}
        if not _safe_source_url(url):
            # 兜底复核（iter_sources 已过滤）: file:// 等本地源会把本机文件当运行时包读走
            errors.append(f"[第{rnd}轮/{name}] 非法下载源 scheme（仅支持 https）: {url}")
            continue
        tmp_zip = None
        try:
            if progress:
                progress(0, size_expect or 1, f"连接下载源 · {name}（第 {rnd}/{DOWNLOAD_ROUNDS} 轮）")
            fd, tmp_zip = tempfile.mkstemp(prefix="chrome_rt_", suffix=".zip")
            os.close(fd)
            req = urllib.request.Request(url, headers={"User-Agent": "doubao-session-tool/browser-runtime"})
            done = 0
            total = size_expect
            # S1(浏览器): 走仅放行 https 重定向的 opener（初始 URL 的 scheme 白名单此前不覆盖重定向链）
            with _DOWNLOADER_OPENER.open(req, timeout=60) as r, open(tmp_zip, "wb") as out:
                try:
                    total = int(r.headers.get("Content-Length") or 0) or total
                except Exception:
                    pass
                while True:
                    if should_cancel and should_cancel():
                        raise Cancelled()
                    b = r.read(1 << 17)
                    if not b:
                        break
                    done += len(b)
                    # S1(浏览器): 流式字节上限 —— sizeBytes 已知时超限立即中断（此前下载完成后
                    # 才比对, 恶意镜像可在校验拒绝前向 %TEMP% 无限写入耗尽磁盘）
                    if size_expect and done > size_expect:
                        raise RuntimeError(f"下载字节数超过清单 sizeBytes（{done} > {size_expect}）—— 中止")
                    out.write(b)
                    if progress and (total == 0 or done % (4 << 20) < (1 << 17)):
                        progress(done, total or done, f"下载中 · {name}")
            if size_expect and done != size_expect:
                raise RuntimeError(f"文件大小不符: 实际 {done} vs 清单 {size_expect}（下载不完整）")
            if progress:
                progress(done, done or 1, "校验 SHA256…")
            got = _sha256_file(tmp_zip)
            if got != expect:
                raise RuntimeError(f"SHA256 校验失败（期望 {expect[:12]}…，实际 {got[:12]}…）—— 文件不完整或被改动")
            if progress:
                progress(done, done or 1, "解压运行时…")
            # 解压进暂存目录，验证通过后才原子改名到版本键目录
            staging = os.path.join(target_root, ".staging-" + dir_name + "-" + str(os.getpid()))
            shutil.rmtree(staging, ignore_errors=True)
            os.makedirs(target_root, exist_ok=True)
            _cleanup_stale_staging(target_root)
            # 磁盘预检: 解压需要约 zip 体积 3 倍（暂存+最终目录+余量）的空闲空间, 下限 256MB
            # （Chrome 运行时解包约 350MB）。此前磁盘满时解压半途炸出 IOError, 留半成品目录。
            try:
                need = max(int(size_expect or 0) * 3, 256 * 1024 * 1024)
                free = shutil.disk_usage(target_root).free
                if free < need:
                    raise RuntimeError(f"磁盘空间不足: {target_root} 仅剩 {free / 1048576:.0f} MB，"
                                       f"解压运行时约需 {need / 1048576:.0f} MB（请清理后重试）")
            except RuntimeError:
                raise
            except Exception:
                pass  # disk_usage 不可用（网络盘等）: 不预检, 后续解压报错兜底
            try:
                with zipfile.ZipFile(tmp_zip) as z:
                    z.extractall(staging)
                inner = os.path.join(staging, RUNTIME_SUBDIR)  # CfT zip 内层固定是 chrome-win64/
                src_dir = inner if os.path.isdir(inner) else staging
                if not os.path.exists(os.path.join(src_dir, RUNTIME_EXE)):
                    raise RuntimeError(f"解压后未找到 {RUNTIME_SUBDIR}/{RUNTIME_EXE}（zip 结构与清单版本不符）")
                dest = os.path.join(target_root, dir_name)
                shutil.rmtree(dest, ignore_errors=True)
                os.replace(src_dir, dest)  # 同文件系统内的原子改名
                # 完成标记只在 exe 验证通过后写 —— 半成品目录没有标记，runtime_browser_path 不会认
                with open(os.path.join(dest, MARKER_FILE), "w", encoding="utf-8") as f:
                    f.write(version + "\n")
                _register_version(target_root, dir_name)
                _write_active(target_root, dir_name)
                # ⑫ 保留策略: active + 最近 N 个在册保留；先移除非 active 旧条目（清单+目录），
                # 再 GC 兜底回收不在册目录。
                _prune_registered_versions(target_root)
                _gc_stale_runtimes(target_root, dir_name)
            finally:
                shutil.rmtree(staging, ignore_errors=True)
            if progress:
                progress(done, done or 1, "完成")
            return {"ok": True, "path": os.path.join(target_root, dir_name, RUNTIME_EXE), "source": name,
                    "version": version, "installRoot": target_root}
        except Cancelled:
            return {"ok": False, "error": "已取消", "cancelled": True}
        except Exception as e:
            errors.append(f"[第{rnd}轮/{name}] {e}")
        finally:
            if tmp_zip:
                try:
                    os.remove(tmp_zip)
                except Exception:
                    pass
    return {"ok": False, "error": "；".join(errors)}

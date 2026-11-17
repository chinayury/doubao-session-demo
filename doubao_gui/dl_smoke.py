# -*- coding: utf-8 -*-
"""dl_smoke.py —— 懒下载器核心流程冒烟: 下载→SHA256 校验→解压→版本标记（file:// 小 zip, 不拉 196MB）。

覆盖（v0.2.2 起，对齐 browser.py 的版本键安装/active 指针/暂存原子改名/轮换重试）:
  1) 缺 SHA256 拒绝安装
  2) 装进版本键目录 runtime/chrome-<version>/，active.json 指针生效，runtime_browser_path 认得出
  3) 半成品目录（有 exe 无完成标记）不被认 —— 下载中断不产生"能指向但跑不起来"的运行时
  4) 同版本二次安装直接复用，不重复下载
  5) 版本升级走暂存目录原子改名: 新版装好前，旧版始终可用（不再"先删旧再解压"）
  6) 应用目录不可写 → 回退 %LOCALAPPDATA% 兜底
"""
import atexit
import hashlib
import os
import shutil
import sys
import tempfile
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import browser as b

tmp = tempfile.mkdtemp(prefix="dl_test_")


@atexit.register
def _cleanup_tmp():
    # 冒烟跑完清理临时目录（对照 test_publish_e2e 的 finally 清理; 扁平脚本用 atexit 兜底）
    shutil.rmtree(tmp, ignore_errors=True)
zpath = os.path.join(tmp, "chrome-win64.zip")
with zipfile.ZipFile(zpath, "w") as z:
    z.writestr("chrome-win64/chrome.exe", "FAKE-EXE")
    z.writestr("chrome-win64/ABOUT", "x")
data = open(zpath, "rb").read()
man = {"version": "0.0-test", "sha256": hashlib.sha256(data).hexdigest(), "sizeBytes": len(data),
       "mirrorSources": [{"name": "本地测试源", "url": "file:///" + zpath.replace(os.sep, "/")}]}

# P1-5: 下载源默认只放行 https: —— file:// 会让下载器把本机文件当运行时包读走。
# 本冒烟用 file:// 小 zip 离线跑（不拉 196MB），显式开测试开关放行。
assert b._safe_source_url("file:///x.zip") is None, "file:// 源默认必须被拒"
assert b._safe_source_url("http://x/y.zip") is None, "http: 源默认必须被拒"
assert b._safe_source_url("https://x/y.zip") == "https://x/y.zip"
srcs = list(b.iter_sources({"version": "1.2.3", "mirrorSources": [
    {"name": "本地", "url": "file:///x.zip"}, {"name": "备用", "url": "https://mirror/x.zip"}]}))
assert len(srcs) == 2 and all(u.startswith("https:") for _, u in srcs), srcs
assert b.VERSION_RE.match("154.0.8037.92") and not b.VERSION_RE.match("../evil")
assert b._runtime_version_key("chrome-154") > b._runtime_version_key("chrome-99")
b.ALLOW_INSECURE_RUNTIME_SOURCES = True
print("  [OK] 下载源默认只放行 https（file:// 被拒）+ version 字符白名单 + 版本数值排序")

# 秒级冒烟不碰网络: man 带 version 时 iter_sources 会把官方 https 源排在第一（browser.py 的
# iter_sources 契约），download_runtime 会真的去请求它（404/连接重置都耗时，最坏 3 轮 × 2 源 ×
# 60s 超时）。man 去 version 行不通（download_runtime:352-354 要求 version 才能定安装目录）——
# 把 iter_sources 打成只返回本地 file:// 镜像源，官方源不参与。
_only_local = lambda m: [(s.get("name") or "本地", s.get("url"))
                         for s in (m.get("mirrorSources") or []) if b._safe_source_url(s.get("url"))]
_orig_iter_sources = b.iter_sources
b.iter_sources = _only_local

r = b.download_runtime(dict(man, sha256="0" * 64))
assert not r["ok"] and "SHA256" in r["error"], r
print("  [OK] 错误 SHA256 被拒绝:", r["error"][:60])

r_nosh = b.download_runtime({"version": man["version"], "sizeBytes": man["sizeBytes"],
                             "mirrorSources": man["mirrorSources"]})
assert not r_nosh["ok"] and "SHA256" in r_nosh["error"], r_nosh
print("  [OK] 缺 SHA256 被拒绝安装:", r_nosh["error"][:60])

# 场景一: 应用目录可写 → 安装进应用自身 runtime\（绿色便携）
app_rt = os.path.join(tmp, "app_runtime")
b.app_dir = lambda: os.path.dirname(app_rt)
b.iter_runtime_roots = lambda: [app_rt, os.path.join(tmp, "ladir_runtime")]
_orig_choose_install_root = b.choose_install_root  # 场景四要恢复真实回退逻辑
b.choose_install_root = lambda: app_rt
notes = []
r = b.download_runtime(man, progress=lambda d, t, n: notes.append((d, t, n)))
assert r["ok"] and r["source"] == "本地测试源", r
assert r.get("installRoot") == app_rt, r
ver_dir = os.path.join(app_rt, b.RUNTIME_DIR_PREFIX + "0.0-test")
with open(os.path.join(ver_dir, "chrome.exe"), "r", encoding="utf-8") as f:
    assert f.read() == "FAKE-EXE"
with open(os.path.join(ver_dir, b.MARKER_FILE), "r", encoding="utf-8") as f:
    assert f.read().strip() == "0.0-test"
assert any(n == "校验 SHA256…" for _, _, n in notes)
# active.json 指针 + runtime_browser_path 认得出（且指向版本键目录）
assert b._read_active(app_rt) == b.RUNTIME_DIR_PREFIX + "0.0-test"
assert b.runtime_browser_path() == os.path.join(ver_dir, "chrome.exe")
print("  [OK] 装进版本键目录 chrome-<version>/ + active.json 指针生效")

# 场景一点五: 半成品目录不被认（有 exe 但没完成标记）
half = os.path.join(app_rt, "chrome-9.9-half")
os.makedirs(half, exist_ok=True)
with open(os.path.join(half, "chrome.exe"), "w", encoding="utf-8") as f:
    f.write("HALF")
assert b._valid_runtime_dir(app_rt, "chrome-9.9-half") is None
assert b.runtime_browser_path() == os.path.join(ver_dir, "chrome.exe")
print("  [OK] 半成品目录（无完成标记）不被认，不会指向跑不起来的浏览器")

# 场景二: 同版本二次安装直接复用（不重复下载）
r2 = b.download_runtime(man)
assert r2["ok"] and r2.get("reused") and r2["path"] == os.path.join(ver_dir, "chrome.exe"), r2
print("  [OK] 同版本已装好 → 直接复用，不再下载")

# 场景三: 版本升级 —— 新版装好前旧版始终可用（暂存目录 + 原子改名）
zpath2 = os.path.join(tmp, "chrome-win64-v2.zip")
with zipfile.ZipFile(zpath2, "w") as z:
    z.writestr("chrome-win64/chrome.exe", "FAKE-EXE-V2")
data2 = open(zpath2, "rb").read()
man2 = {"version": "1.0-test", "sha256": hashlib.sha256(data2).hexdigest(), "sizeBytes": len(data2),
        "mirrorSources": [{"name": "本地测试源v2", "url": "file:///" + zpath2.replace(os.sep, "/")}]}
r3 = b.download_runtime(man2)
assert r3["ok"] and r3["version"] == "1.0-test", r3
ver2 = os.path.join(app_rt, b.RUNTIME_DIR_PREFIX + "1.0-test")
assert os.path.exists(os.path.join(ver2, "chrome.exe"))
assert b._read_active(app_rt) == b.RUNTIME_DIR_PREFIX + "1.0-test"
assert b.runtime_browser_path() == os.path.join(ver2, "chrome.exe")
# 旧版本仍在（在册，可回滚），且不在册的 chrome-9.9-half 已被回收
assert os.path.isdir(ver_dir), "旧版本应保留以便回滚"
assert not os.path.isdir(half), "不在册的半成品目录应被回收"
print("  [OK] 版本升级走暂存+原子改名；旧版本保留可回滚，不在册目录被回收")

# 场景三点五: 运行时保留策略（⑫）—— active + 最近 N=b.RUNTIME_KEEP_VERSIONS 个在册保留,
# 更旧的在册条目（0.0-test）被移出清单并删除目录; .runtime_links 行数与实际目录一一对应。
# 已装 0.0/1.0-test, 再装 2.5-test → 共 3 版在册, 未超窗口 → 先验证三版全保留;
# 再装 3.0-test → 0.0-test 超出窗口被移除（keep: 3.0(active)+2.0+1.0）。
zpath35 = os.path.join(tmp, "chrome-win64-v25.zip")
with zipfile.ZipFile(zpath35, "w") as z:
    z.writestr("chrome-win64/chrome.exe", "FAKE-EXE-V25")
data35 = open(zpath35, "rb").read()
man35 = {"version": "2.5-test", "sha256": hashlib.sha256(data35).hexdigest(), "sizeBytes": len(data35),
         "mirrorSources": [{"name": "本地测试源v25", "url": "file:///" + zpath35.replace(os.sep, "/")}]}
r35 = b.download_runtime(man35)
assert r35["ok"] and r35["version"] == "2.5-test", r35
assert os.path.isdir(ver_dir), "在册版本数未超保留窗口时 0.0-test 仍保留"
zpath36 = os.path.join(tmp, "chrome-win64-v26.zip")
with zipfile.ZipFile(zpath36, "w") as z:
    z.writestr("chrome-win64/chrome.exe", "FAKE-EXE-V26")
data36 = open(zpath36, "rb").read()
man36 = {"version": "3.0-test", "sha256": hashlib.sha256(data36).hexdigest(), "sizeBytes": len(data36),
         "mirrorSources": [{"name": "本地测试源v26", "url": "file:///" + zpath36.replace(os.sep, "/")}]}
r36 = b.download_runtime(man36)
assert r36["ok"] and r36["version"] == "3.0-test", r36
assert os.path.isdir(ver_dir) is False, "超出保留窗口的最旧在册版本 0.0-test 应被移除"
assert os.path.isdir(ver2), "保留窗口内的次新版本 1.0-test 应保留（回滚）"
assert b._read_active(app_rt) == b.RUNTIME_DIR_PREFIX + "3.0-test"
with open(os.path.join(app_rt, b.LINKS_FILE), "r", encoding="utf-8") as f:
    links_lines = [ln.strip() for ln in f if ln.strip()]
actual_dirs = sorted(n for n in os.listdir(app_rt)
                     if n.startswith(b.RUNTIME_DIR_PREFIX) and os.path.isdir(os.path.join(app_rt, n)))
assert sorted(links_lines) == actual_dirs, (links_lines, actual_dirs)
print(f"  [OK] 保留策略: active+最近 {b.RUNTIME_KEEP_VERSIONS} 个在册保留, 0.0-test 已回收, 清单与目录一一对应")

# 场景四: 应用目录不可写 → choose_install_root 走真实回退逻辑到 %LOCALAPPDATA% 兜底
# （只桩 _is_writable, 不再桩 choose_install_root 本身 —— 桩掉它就测不到回退判定）。
# 用全新版本（4.0-test）: 1.0/2.5/3.0-test 已装在 app_rt, 跨根幂等复用会直接复用而不落新根。
ladir = os.path.join(tmp, "ladir_runtime")
b.choose_install_root = _orig_choose_install_root
b._is_writable = lambda d: os.path.normpath(d) == os.path.normpath(ladir)
zpath4 = os.path.join(tmp, "chrome-win64-v4.zip")
with zipfile.ZipFile(zpath4, "w") as z:
    z.writestr("chrome-win64/chrome.exe", "FAKE-EXE-V4")
data4 = open(zpath4, "rb").read()
man3 = {"version": "4.0-test", "sha256": hashlib.sha256(data4).hexdigest(), "sizeBytes": len(data4),
        "mirrorSources": [{"name": "本地测试源v4", "url": "file:///" + zpath4.replace(os.sep, "/")}]}
r = b.download_runtime(man3)
assert r["ok"] and r.get("installRoot") == ladir, r
assert os.path.exists(os.path.join(ladir, b.RUNTIME_DIR_PREFIX + "4.0-test", "chrome.exe"))
print("  [OK] 应用目录不可写时回退 %LOCALAPPDATA% 兜底")
print("DL-SMOKE PASS")

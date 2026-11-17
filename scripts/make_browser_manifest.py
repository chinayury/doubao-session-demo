# -*- coding: utf-8 -*-
"""make_browser_manifest.py —— 生成/刷新 doubao_gui/browser_runtime.json（浏览器运行时清单）。

对指定版本的官方 chrome-win64.zip 实测字节数与 SHA256 并写回清单。SHA256 是懒下载的
防篡改闸门，**发布前必须运行本脚本**（清单里没有 sha256 时 GUI 会拒绝安装运行时）。

用法:
  py -X utf8 scripts/make_browser_manifest.py                  # 用 browser_runtime.json 里现有版本
  py -X utf8 scripts/make_browser_manifest.py --version 154.0.8037.92
  py -X utf8 scripts/make_browser_manifest.py --from-mirror    # 本机连不上官方源时走 npmmirror 同步镜像下载

下载源优先级: 官方 storage.googleapis.com → npmmirror 官方同步镜像。两源字节一致，
SHA256 与来源无关；换版本号后必须重跑本脚本。
"""
import argparse
import hashlib
import json
import os
import sys
import tempfile
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
MANIFEST_PATH = os.path.join(os.path.dirname(HERE), "doubao_gui", "browser_runtime.json")
OFFICIAL_TMPL = "https://storage.googleapis.com/chrome-for-testing-public/{v}/win64/chrome-win64.zip"
MIRROR_TMPL = "https://registry.npmmirror.com/-/binary/chrome-for-testing/{v}/win64/chrome-win64.zip"


def sha256_file(path, chunk=1 << 20):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", help="Chrome for Testing 版本号（默认沿用清单里的现有值）")
    ap.add_argument("--from-mirror", action="store_true", help="优先从 npmmirror 镜像下载（官方源不通时用）")
    args = ap.parse_args()

    with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    version = args.version or manifest.get("version")
    if not version:
        print("错误: 未指定 --version 且清单里没有现有版本号")
        return 2
    urls = ([MIRROR_TMPL.format(v=version)] if args.from_mirror else []) + \
           [OFFICIAL_TMPL.format(v=version), MIRROR_TMPL.format(v=version)]
    tmp_fd, tmp_zip = tempfile.mkstemp(prefix="cft_", suffix=".zip")
    os.close(tmp_fd)
    try:
        last_err = None
        for url in urls:
            try:
                print(f"下载 {url} …")
                req = urllib.request.Request(url, headers={"User-Agent": "doubao-session-tool/manifest"})
                with urllib.request.urlopen(req, timeout=120) as r, open(tmp_zip, "wb") as out:
                    while True:
                        b = r.read(1 << 20)
                        if not b:
                            break
                        out.write(b)
                        print(f"  {out.tell() / 1048576:.1f} MB", end="\r")
                print()
                break
            except Exception as e:
                last_err = e
                print(f"  失败: {e}")
        else:
            print(f"错误: 所有下载源均失败（{last_err}）")
            return 1
        size = os.path.getsize(tmp_zip)
        digest = sha256_file(tmp_zip)
        manifest.update({
            "version": version,
            "zipName": "chrome-win64.zip",
            "sha256": digest,
            "sizeBytes": size,
        })
        mirrors = manifest.get("mirrorSources") or []
        for m in mirrors:
            m.setdefault("name", "备用镜像")
        manifest["notes"] = (f"sha256/sizeBytes 由 scripts/make_browser_manifest.py 对 {version} 官方 "
                             f"chrome-win64.zip 实测生成; mirrorSources.url 填备用直链"
                             f"(内容必须与官方 zip 字节一致, 否则 SHA256 校验不过会自动弃用该源)。")
        # 原子写（同目录 tmp + os.replace）: 直接开写会在崩溃/断电时留下半截清单,
        # 下次下载把损坏 JSON 当成"缺 version"拒绝服务。
        manifest_dir = os.path.dirname(os.path.abspath(MANIFEST_PATH))
        fd, tmp_path = tempfile.mkstemp(prefix=os.path.basename(MANIFEST_PATH) + ".", suffix=".tmp",
                                        dir=manifest_dir)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(manifest, f, ensure_ascii=False, indent=2)
                f.write("\n")
            os.replace(tmp_path, MANIFEST_PATH)
        finally:
            if os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
        print(f"清单已更新 → {MANIFEST_PATH}")
        print(f"  version : {version}")
        print(f"  size    : {size} bytes")
        print(f"  sha256  : {digest}")
        return 0
    finally:
        try:
            os.remove(tmp_zip)
        except Exception:
            pass


if __name__ == "__main__":
    sys.exit(main())

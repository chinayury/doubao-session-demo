# -*- coding: utf-8 -*-
"""test_publish_e2e.py —— Python GUI 版发布引擎端到端验收（真实网络: MinIO + WordPress）。

流程（与 scripts/test_publish_e2e.mjs 对齐，验证 publish_wp.py 与 Node 版行为一致）:
  1. 临时工作区 init→collect→crawl→export 产出真实导出文档
  2. 复制真实工作区 publish.json（或用 DOUBAO_WP_*/DOUBAO_MINIO_* 环境变量）
  3. cmd_publish(all) 发布全部 → 断言 WP 文章创建且可回读
  4. 重跑 → 断言幂等跳过；force 重跑 → 断言原文章更新（无重复）
  5. 富文档（本地图片+远程图片+表格/代码/列表）发布 → 断言图片转存 MinIO、
     URL 重写、匿名 GET 直链 200、文章页可访问、块结构完整
  6. 清理: 删除本轮创建的文章与 MinIO 测试对象

用法: py -3.14 doubao_gui/test_publish_e2e.py
"""
import base64
import hashlib
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from core import Workspace
from pipeline import cmd_init, cmd_collect
from core import cmd_crawl, cmd_export
from publish_wp import (cmd_publish, load_publish_config, wp_api_request,
                        s3_authorization_header, minio_upload_if_absent)

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

# 1x1 红色 PNG
PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"

fails = []


def check(name, cond, detail=""):
    print(f"  [{'OK' if cond else 'FAIL'}] {name}" + ("" if cond else f" — {detail}"))
    if not cond:
        fails.append(name)


def main():
    tmp = tempfile.mkdtemp(prefix="doubao_publish_e2e_py_")
    ws = Workspace(tmp)
    print(f"临时工作区: {tmp}")

    # ---- 配置: 环境变量优先，否则复制真实工作区 publish.json ----
    if not os.environ.get("DOUBAO_WP_URL"):
        src = os.path.join(ROOT, "doubao_workspace", "publish.json")
        if not os.path.exists(src):
            print("缺配置: 设置 DOUBAO_WP_*/DOUBAO_MINIO_* 环境变量，或在 doubao_workspace/publish.json 提供配置")
            shutil.rmtree(tmp, ignore_errors=True)
            return 2
        shutil.copyfile(src, os.path.join(tmp, "publish.json"))
    cfg = load_publish_config(tmp)
    if cfg is None:
        # publish.json 缺项是最常见错误形态: 此前继续往下跑, 在 wp_api_request(None,...) 处
        # TypeError 穿出（try 只有 finally）—— 现在给出可读清单后干净退出。
        print("配置不完整: publish.json 需含 wpUrl/wpUser/wpAppPassword/minioEndpoint/minioBucket/"
              "minioAccessKey/minioSecretKey（或同名 DOUBAO_* 环境变量）")
        shutil.rmtree(tmp, ignore_errors=True)
        return 2
    check("配置加载成功（WP + MinIO 全齐）", cfg is not None)

    # ---- 1) 样例 → 导出 ----
    check("init 生成示例数据", cmd_init(ws, force=True) == 0)
    cmd_collect(ws, text="https://www.doubao.com/thread/a001 https://www.doubao.com/thread/b002")
    cmd_crawl(ws, retries=2)
    cmd_export(ws, retries=2)
    m0 = ws.load_manifest()
    exported = [r for r in m0.values() if r.get("status") == "exported"]
    check(f"样例导出成功（{len(exported)} 篇）", len(exported) >= 2)

    created_posts = []
    minio_test_keys = []
    try:
        # ---- 2) publish 全部 ----
        r1 = cmd_publish(ws, all_docs=True)
        check(f"publish 全部成功（{len(r1['published'])} 篇，失败 {len(r1['failed'])}）",
              r1["ok"] and len(r1["published"]) == len(exported), json.dumps(r1, ensure_ascii=False)[:300])
        created_posts += [p["post_id"] for p in r1["published"] if p.get("post_id")]
        for p in r1["published"]:
            _, post = wp_api_request(cfg, "GET", f"/wp-json/wp/v2/posts/{p['post_id']}")
            check(f"文章 {p['id']} 可回读（title 非空）", bool(post.get("id")) and bool(post.get("title", {}).get("rendered")))

        # ---- 3) 幂等: 重跑跳过 ----
        r2 = cmd_publish(ws, all_docs=True)
        check("重跑幂等: 已发布文档全部跳过",
              r2["ok"] and len(r2["published"]) == 0 and len(r2["skipped"]) == len(exported),
              json.dumps(r2, ensure_ascii=False)[:300])

        # ---- 3.5) WP 侧同题幂等（B1）: 清空 manifest 发布状态后重跑 → 按同题跳过而非新建 ----
        m_wipe = ws.load_manifest()
        for r in m_wipe.values():
            r.pop("publish", None)
        ws.save_manifest(m_wipe)
        r2b = cmd_publish(ws, all_docs=True)
        check("WP 同题幂等: 发布状态清零后重跑 → 全部按同题跳过",
              r2b["ok"] and len(r2b["published"]) == 0 and len(r2b["skipped"]) == len(exported)
              and all("同题" in (s.get("reason") or "") for s in r2b["skipped"]),
              json.dumps(r2b, ensure_ascii=False)[:300])

        # ---- 4) force: 更新而非新建 ----
        r3 = cmd_publish(ws, all_docs=True, force=True)
        check("force 更新全部（不新建）",
              r3["ok"] and len(r3["published"]) == len(exported)
              and all(p.get("updated") for p in r3["published"]),
              json.dumps(r3, ensure_ascii=False)[:300])
        created_posts += [p["post_id"] for p in r3["published"] if p.get("post_id")]
        _, lst = wp_api_request(cfg, "GET", "/wp-json/wp/v2/posts?per_page=100&_fields=id")
        dup = [p for p in r3["published"] if len([x for x in lst if x["id"] == p["post_id"]]) != 1]
        check("WP 中无重复文章", not dup, json.dumps(dup, ensure_ascii=False)[:200])
        for p in (r1["published"] + r3["published"]):
            minio_test_keys.extend(p.get("imageKeys") or [])

        # ---- 前置断言闸门: 前面已失败就不进富文档段（网络段), 避免把根因淹没在后续失败里 ----
        if fails:
            print("E2E FAIL — 前置断言未通过，跳过富文档段")
            return 2

        # ---- 5) 富文档（图片转存 MinIO）----
        # 远程图改用本地 http.server（allowPrivateImages 显式放开）: 无外网环境也能验「远程 URL → MinIO」
        # 全链路, 同时覆盖 SSRF 防护的 allowPrivateImages 放开分支。
        import http.server
        import functools
        remote_name = "e2e_remote_test.png"
        with open(os.path.join(tmp, remote_name), "wb") as f:
            f.write(base64.b64decode(PNG_B64))
        handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=tmp)
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        remote_port = httpd.server_address[1]
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        prev_allow = os.environ.get("DOUBAO_ALLOW_PRIVATE_IMAGES")
        os.environ["DOUBAO_ALLOW_PRIVATE_IMAGES"] = "true"
        try:
            img_name = "e2e_local_test.png"
            with open(os.path.join(tmp, img_name), "wb") as f:
                f.write(base64.b64decode(PNG_B64))
            rich_md = "\n".join([
                "# 【Py发布验收】富格式转换与图片转存",
                "",
                "这是 Python GUI 发布引擎的端到端验收文档，覆盖标题、**行内加粗**、`行内代码`、列表、表格、代码块与图片。",
                "",
                "## 列表与表格",
                "",
                "- 列表项一",
                "- 列表项二",
                "",
                "| 功能 | 状态 |",
                "| ---- | ---: |",
                "| 区块转换 | 通过 |",
                "| 图片转存 MinIO | 通过 |",
                "",
                "## 代码块",
                "",
                "```js",
                'const hello = "world";',
                "```",
                "",
                "## 图片（本地文件 → MinIO）",
                "",
                f"![本地测试图]({img_name})",
                "",
                "## 图片（远程 URL → MinIO）",
                "",
                f"![远程图片](http://127.0.0.1:{remote_port}/{remote_name})",
                "",
                "> 引用块：图片应通过匿名直链可访问。",
                "",
                "---",
            ])
            md_path = os.path.join(tmp, "rich_e2e.md")
            with open(md_path, "w", encoding="utf-8") as f:
                f.write(rich_md)
            r4 = cmd_publish(ws, file=md_path)
        finally:
            if prev_allow is None:
                os.environ.pop("DOUBAO_ALLOW_PRIVATE_IMAGES", None)
            else:
                os.environ["DOUBAO_ALLOW_PRIVATE_IMAGES"] = prev_allow
            httpd.shutdown()
            httpd.server_close()
        check("富文档发布成功", r4["ok"] and len(r4["published"]) == 1, json.dumps(r4, ensure_ascii=False)[:300])
        created_posts += [p["post_id"] for p in r4["published"] if p.get("post_id")]
        for p in r4["published"]:
            minio_test_keys.extend(p.get("imageKeys") or [])  # published 项带 imageKeys 供 finally 清理
        rich = r4["published"][0]

        _, post = wp_api_request(cfg, "GET", f"/wp-json/wp/v2/posts/{rich['post_id']}?context=edit")
        content = (post.get("content") or {}).get("raw") or ""
        check("文章含 wp:image 图片块", "<!-- wp:image -->" in content)
        check("文章含 MinIO 直链（dev/202610/blog/）", "/developer/dev/202610/blog/" in content)
        check("文章含表格块", "<!-- wp:table -->" in content)
        check("文章含代码块", "<!-- wp:code -->" in content)
        check("文章含列表块", "<!-- wp:list -->" in content)

        urls = []
        for seg in content.split('src="')[1:]:
            u = seg.split('"')[0]
            if "/developer/dev/" in u:
                urls.append(u)
        check(f"文章中提取到 MinIO 图片直链（{len(urls)} 张）", len(urls) >= 1)
        for u in sorted(set(urls)):
            with urllib.request.urlopen(u, timeout=60) as resp:
                check(f"匿名 GET 图片直链 → 200（{os.path.basename(u)}）", resp.status == 200)

        page = urllib.request.urlopen(rich["link"], timeout=60)
        page_text = page.read().decode("utf-8", "replace")
        check("文章 permalink 页面 200 且含图片",
              page.status == 200 and "/developer/dev/202610/blog/" in page_text)

        # ---- 6) MinIO 不覆盖语义: 每 unique key 首传新建、再传复用 ----
        run_tag = f"pyreuse_{int(time.time() * 1000):x}.png"
        minio_test_keys.append(f"{cfg['minioPrefix']}/{run_tag}")
        buf = base64.b64decode(PNG_B64)
        first = minio_upload_if_absent(cfg, f"{cfg['minioPrefix']}/{run_tag}", buf, "image/png")
        second = minio_upload_if_absent(cfg, f"{cfg['minioPrefix']}/{run_tag}", buf, "image/png")
        check("MinIO 幂等: 首传新建、二传复用（不覆盖）",
              first["existed"] is False and second["existed"] is True and second["url"] == first["url"],
              json.dumps({"first": first, "second": second}, ensure_ascii=False))

        print()
        if fails:
            print(f"E2E FAIL — {len(fails)} 项未通过: {fails}")
            print(f"（临时工作区保留: {tmp}）")
            return 2
        print("E2E PASS — Python 发布引擎端到端验收全部通过")
        return 0
    finally:
        # ---- 清理: 删除本轮创建的文章与 MinIO 测试对象（尽力而为） ----
        for pid in sorted(set(created_posts)):
            try:
                wp_api_request(cfg, "DELETE", f"/wp-json/wp/v2/posts/{pid}?force=true")
            except Exception:
                pass
        for key in minio_test_keys:
            try:
                amz_date = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
                payload_hash = hashlib.sha256(b"").hexdigest()
                url = f"{cfg['minioEndpoint']}/{cfg['minioBucket']}/" + "/".join(urllib.parse.quote(s) for s in key.split("/"))
                auth = s3_authorization_header("DELETE", url, payload_hash, cfg["minioAccessKey"],
                                               cfg["minioSecretKey"], amz_date=amz_date)
                req = urllib.request.Request(url, method="DELETE")
                req.add_header("Authorization", auth)
                req.add_header("x-amz-date", amz_date)
                req.add_header("x-amz-content-sha256", payload_hash)
                urllib.request.urlopen(req, timeout=60)
            except Exception:
                pass
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())

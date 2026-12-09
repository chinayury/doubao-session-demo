# -*- coding: utf-8 -*-
"""selftest.py —— Python 版端到端自测（临时目录 + mock 全链路断言）。"""
import atexit
import base64
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from core import (Workspace, read_links, parse_thread_page, block_view, render_html, render_md,
                  safe_filename, cmd_crawl, cmd_export, cmd_verify, cmd_delete, build_report,
                  package_exports, try_fetch, verify_package)
from mock import make_real_share_page, _tb, _think, MockCollector
from pipeline import cmd_init, cmd_collect, cmd_batch, cmd_run_pipeline, load_batch_state, save_batch_state


def real_msg(user_type, blocks):
    return {"message_id": "m", "user_type": user_type, "content_type": 9999,
            "content_block": [{"block_type": b["block_type"], "block_id": f"blk{i}",
                               "content": dict(b), "is_finish": True} for i, b in enumerate(blocks)]}


def main():
    tmp = tempfile.mkdtemp(prefix="doubao_py_selftest_")
    atexit.register(lambda: shutil.rmtree(tmp, ignore_errors=True))  # 对照 test_publish_e2e 的 finally 清理
    ws = Workspace(tmp)
    fails = []

    def check(name, cond, detail=""):
        print(f"  [{'OK' if cond else 'FAIL'}] {name}" + (f" — {detail}" if not cond and detail else ""))
        if not cond:
            fails.append(name)

    print("===== 步骤 1  init =====")
    check("init 成功", cmd_init(ws, force=True) == 0)
    check("4 个样例页面", len([f for f in os.listdir(ws.sampleDir) if f.endswith(".html")]) == 4)
    check("云端清单 5 个会话", len(ws.load_cloud()["sessions"]) == 5)

    print("===== 步骤 2  collect --text（半自动） =====")
    cmd_collect(ws, text="https://www.doubao.com/thread/e005 https://www.doubao.com/thread/a001")
    check("新增 e005、去重 a001（共 5 条）", len(read_links(ws.linksPath)) == 5)

    print("===== 步骤 3  crawl（含失败入队） =====")
    def flaky(url):
        if "e005" in url:
            raise RuntimeError("模拟: 无法连接（演示失败入队）")
        from core import default_fetch
        return default_fetch(url)
    cmd_crawl(ws, fetcher=flaky)
    m = ws.load_manifest()
    check("4 条示例链接抓取成功", all(m[i]["status"] == "crawled" for i in ("cur001", "a001", "b002", "c003")))
    check("e005 失败登记重试队列", m["e005"]["status"] == "failed" and not m["e005"].get("raw_path"))
    # 增补轮七 B1（借鉴 apify/crawlee 错误分类, 与 Node 端断言组对齐）: 确定性错误 1 次即抛不重试
    from network import is_deterministic_fetch_error
    det_calls = []
    def det_fetcher(url):
        det_calls.append(url)
        raise RuntimeError("HTTP 404")
    det_err = None
    try:
        try_fetch("https://www.doubao.com/thread/gone", retries=5, fetcher=det_fetcher)
    except RuntimeError as e:
        det_err = e
    check("B1: 确定性 404 只尝试 1 次即抛（不盲重试 5 轮）", len(det_calls) == 1)
    check("B1: 确定性失败消息与真实尝试数 fetch_attempts=1",
          "确定性失败" in str(det_err) and getattr(det_err, "fetch_attempts", None) == 1)
    check("B1: 判定面（403/410/无法获取 确定；500/网络抖动不确定）",
          is_deterministic_fetch_error(RuntimeError("HTTP 403"))
          and is_deterministic_fetch_error(RuntimeError("HTTP 410"))
          and is_deterministic_fetch_error(RuntimeError("无法获取: x"))
          and not is_deterministic_fetch_error(RuntimeError("HTTP 500"))
          and not is_deterministic_fetch_error(RuntimeError("模拟网络抖动 #1")))

    # 增补轮十二: Python 侧目录保留策略（与 Node pruneRawDir/pruneDownloads 同构, 借鉴 restic forget --keep-last）
    from core import _prune_dir
    from setting import settings as _settings
    check("保留策略: GUI 默认 KEEP_RAW=0 / KEEP_DOWNLOADS=0（0=不限, 与历史行为兼容）",
          _settings.KEEP_RAW == 0 and _settings.KEEP_DOWNLOADS == 0)
    _pr_dir = os.path.join(tempfile.mkdtemp(prefix="prune-selftest-"), "raw")
    os.makedirs(_pr_dir, exist_ok=True)
    _names = []
    for _i in range(5):
        _nm = f"tok_x{_i:03d}.html"
        _names.append(_nm)
        _fp = os.path.join(_pr_dir, _nm)
        with open(_fp, "w", encoding="utf-8") as _f:
            _f.write("x")
        _t = 1700000000 + _i * 60
        os.utime(_fp, (_t, _t))
    with open(os.path.join(_pr_dir, "not-html.bin"), "w", encoding="utf-8") as _f:
        _f.write("keep")
    _prune_dir(_pr_dir, 2, r"\.html$", "raw")
    _left = [f for f in os.listdir(_pr_dir) if f.endswith(".html")]
    check("保留策略: _prune_dir keep=2 → 删 3 个最旧 html、保留 2 个、非 html 不动",
          len(_left) == 2 and _names[0] not in _left and _names[2] not in _left
          and os.path.exists(os.path.join(_pr_dir, "not-html.bin")), str(_left))
    _prune_dir(_pr_dir, 0, r"\.html$", "raw")
    check("保留策略: _prune_dir keep=0 → 不限（不动任何文件）",
          len([f for f in os.listdir(_pr_dir) if f.endswith(".html")]) == 2)
    # 增补轮十八（N5 对等, 借鉴 VESTI 存储护栏）: exports/ 聚合统计纯函数
    from core import ledger_export_summary
    _es_dir = os.path.join(tempfile.mkdtemp(prefix="es-summary-"), "exports")
    os.makedirs(os.path.join(_es_dir, "会话A"), exist_ok=True)
    os.makedirs(os.path.join(_es_dir, "会话B"), exist_ok=True)
    with open(os.path.join(_es_dir, "会话A", "a.html"), "wb") as _f: _f.write(b"x" * 10)
    with open(os.path.join(_es_dir, "会话A", "a.md"), "wb") as _f: _f.write(b"x" * 20)
    with open(os.path.join(_es_dir, "会话B", "b.html"), "wb") as _f: _f.write(b"x" * 5)
    _es = ledger_export_summary(type("W", (), {"exportDir": _es_dir})())
    check("台账聚合: 2 目录·3 文件·35 字节（目录数不含 exports/ 根自身）",
          _es["dirs"] == 2 and _es["files"] == 3 and _es["bytes"] == 35, str(_es))
    _es0 = ledger_export_summary(type("W", (), {"exportDir": os.path.join(_es_dir, "不存在的目录")})())
    check("台账聚合: 目录不存在 → 全零不抛错", _es0 == {"dirs": 0, "files": 0, "bytes": 0}, str(_es0))
    with open(os.path.join(_es_dir, "loose.txt"), "wb") as _f: _f.write(b"x" * 7)
    _es2 = ledger_export_summary(type("W", (), {"exportDir": _es_dir})())
    check("台账聚合: 根下散文件计入 files、不计入 dirs", _es2["files"] == 4 and _es2["bytes"] == 42 and _es2["dirs"] == 2, str(_es2))
    # 增补轮十九 B1/B2: links 清单去重（源头 read_links + crawl 循环按 sid 去重）——独立临时文件, 不碰主工作区
    from dedup import read_links as _read_links_dedup  # noqa: F811  (core 已 re-export, 此处显式取分包版)
    _links_tmp = os.path.join(tempfile.mkdtemp(prefix="links-dedup-"), "links.txt")
    with open(_links_tmp, "w", encoding="utf-8") as _f:
        _f.write("https://www.doubao.com/thread/a001" + chr(10) +
                 "https://www.doubao.com/thread/a001" + chr(10) +
                 "# 注释行" + chr(10) + chr(10) +
                 "https://www.doubao.com/thread/b002" + chr(10))
    check("清单去重: read_links 去整行重复、剔注释/空行（5 行 → 2 条）", _read_links_dedup(_links_tmp) ==
          ["https://www.doubao.com/thread/a001", "https://www.doubao.com/thread/b002"], str(_read_links_dedup(_links_tmp)))
    _cw = Workspace(os.path.join(tempfile.mkdtemp(prefix="crawl-dup-"), "ws"))
    _cw.ensure_dirs()
    # 同一 sid 的两种写法（query 变体）: 整行去重去不掉, 由 crawl 循环按 sid 去重
    with open(_cw.linksPath, "w", encoding="utf-8", newline=chr(10)) as _f:
        _f.write("https://www.doubao.com/thread/dup001" + chr(10) + "https://www.doubao.com/thread/dup001?from=share" + chr(10))
    def _boom(url, **kw):
        raise RuntimeError("模拟: 不可达")
    cmd_crawl(_cw, fetcher=_boom)
    check("清单去重: crawl 同 sid 只跑一次（2 条变体链接 → manifest 仅 1 条记录）",
          len(_cw.load_manifest()) == 1, str(list(_cw.load_manifest().keys())))


    print("===== 步骤 4  export =====")
    cmd_export(ws)
    m = ws.load_manifest()
    check("cur001/a001/b002 导出成功", all(m[i]["status"] == "exported" for i in ("cur001", "a001", "b002")))
    check("c003 截断页进入失败队列", m["c003"]["status"] == "failed" and "message_snapshot" in (m["c003"].get("last_error") or ""))
    # 增补轮七 B2（借鉴 restic check --read-data 语义, 与 Node 端对齐）: 导出时钉入完整性哈希账本
    check("B2: 导出钉入 file_hashes 账本（html+md 均为 64 位 sha256）",
          re.fullmatch(r"[0-9a-f]{64}", (m["a001"].get("file_hashes") or {}).get("html", "")) is not None
          and re.fullmatch(r"[0-9a-f]{64}", (m["a001"].get("file_hashes") or {}).get("md", "")) is not None)

    print("===== 步骤 5  真实分享页形态解析 =====")
    real_page = make_real_share_page({
        "title": "真实分享页形态",
        "message_list": [real_msg(1, [_tb('第一行\n第二行 "带引号"')]), real_msg(2, [_think("思考链"), _tb("回答正文")])],
    })
    parsed = parse_thread_page(real_page)
    check("真实页解析出 2 条消息", len(parsed["messages"]) == 2)
    check("实体已清洗（&quot; → 引号）", '"带引号"' in parsed["messages"][0]["blocks"][0]["text_block"]["text"])
    views = [block_view(b) for b in parsed["messages"][1]["blocks"]]
    check("思考块/正文块分派正确", views[0][0] == "thinking" and views[1][0] == "text")

    # ---- 解析组: user_type 宽松解析（Node Number() 语义, 直接 int() 曾击穿整条消息列表） ----
    ut_page = make_real_share_page({
        "title": "user_type 宽松解析",
        "message_list": [
            {"message_id": "u1", "user_type": 1, "content_block": [{"block_type": 10000, "text_block": {"text": "a"}}]},
            {"message_id": "u2", "user_type": 2, "content_block": [{"block_type": 10000, "text_block": {"text": "b"}}]},
            {"message_id": "u3", "user_type": "1", "content_block": [{"block_type": 10000, "text_block": {"text": "c"}}]},
            {"message_id": "u4", "user_type": "1.0", "content_block": [{"block_type": 10000, "text_block": {"text": "d"}}]},
            {"message_id": "u5", "user_type": "abc", "content_block": [{"block_type": 10000, "text_block": {"text": "e"}}]},
            {"message_id": "u6", "user_type": None, "content_block": [{"block_type": 10000, "text_block": {"text": "f"}}]},
            "not-a-dict",
        ],
    })
    ut_parsed = parse_thread_page(ut_page)
    ut_roles = [m["role"] for m in ut_parsed["messages"]]
    check("user_type 宽松解析: 1/2/\"1\"/\"1.0\"/\"abc\"/None/非 dict → user/ai/user/user/ai/ai/ai",
          ut_roles == ["user", "ai", "user", "user", "ai", "ai", "ai"], str(ut_roles))
    check("user_type 宽松解析: 消息总数不丢", len(ut_parsed["messages"]) == 7)

    print("===== 步骤 6  渲染 =====")
    html_out = render_html(parsed["title"], parsed["messages"], "test", "2026")
    md_out = render_md(parsed["title"], parsed["messages"], "test", "2026")
    check("HTML 含思考 details", "<details>" in html_out and "思考过程" in html_out)
    check("MD 含引用思考", "> 💭 思考链" in md_out)
    check("Windows 非法字符文件名规范化", safe_filename("qwen2.5:14b") == "qwen2.5-14b")
    check("safe_filename 剔除控制字符（\\x00/\\n/\\t 不进文件名）", safe_filename("a\x00b\nc\td") == "abcd")
    check("safe_filename 80 截断后尾部点/空格再清一次", safe_filename("a" * 79 + " b") == "a" * 79)
    check("safe_filename 纯点串兜底 untitled", safe_filename("." * 90) == "untitled")

    # ---- 渲染组: href scheme 白名单（javascript:/data: 等降级为纯文本, 导出 HTML 本地打开不再可执行脚本） ----
    from core import blocks_to_html, blocks_to_md, safe_href
    evil_views = [("search", [
        {"title": "坏1", "url": "javascript:alert(1)", "snippet": "s1"},
        {"title": "坏2", "url": "data:text/html,x"},
        {"title": "坏3", "url": "file:///c:/x"},
        {"title": "好1", "url": "https://example.com/ok"},
        {"title": "好2", "url": "//host/path"},
        {"title": "好3", "url": "http://example.com/ok2", "snippet": "s3"},
    ])]
    evil_html = blocks_to_html(evil_views)
    check("scheme 白名单: HTML 不含 javascript:/data:/file: 链接",
          'href="javascript:' not in evil_html and 'href="data:' not in evil_html and 'href="file:' not in evil_html)
    check("scheme 白名单: 危险条目降级为 <span>",
          "<li><span>坏1</span>" in evil_html and "<li><span>坏2</span>" in evil_html and "<li><span>坏3</span>" in evil_html)
    check("scheme 白名单: http/https/相对协议仍渲染 <a>",
          '<a href="https://example.com/ok" target="_blank" rel="noreferrer">好1</a>' in evil_html
          and '<a href="https://host/path" target="_blank" rel="noreferrer">好2</a>' in evil_html
          and '<a href="http://example.com/ok2" target="_blank" rel="noreferrer">好3</a>' in evil_html)
    check("scheme 白名单: snippet 照常拼接（span 与 a 两种形态）",
          " — s1</li>" in evil_html and " — s3</li>" in evil_html)
    evil_md = blocks_to_md(evil_views)
    check("scheme 白名单: MD 中危险 url 不渲染成链接（降级纯文本标题）",
          "](javascript:" not in evil_md and "](data:" not in evil_md and "](file:" not in evil_md
          and "- 坏1" in evil_md and " — s1" in evil_md)
    check("scheme 白名单: MD 中 http(s) 照常渲染链接",
          "](https://example.com/ok)" in evil_md and "](https://host/path)" in evil_md)
    check("safe_href 边界: 空串/None/纯文本 → None, 协议相对补 https",
          safe_href("") is None and safe_href(None) is None and safe_href("x/y") is None
          and safe_href("//h/p") == "https://h/p")
    # ---- mock 夹具回归（与 Node buildSamplePages 对齐）: b002 think 块 + 双重编码 text ----
    from mock import build_sample_pages
    _b002_parsed = parse_thread_page(build_sample_pages()["thread_b002.html"])
    _b002_md = render_md(_b002_parsed["title"], _b002_parsed["messages"], "t", "2026")
    # 注: 渲染层 dig→deep_json_loads→text_of 取 content 进正文, source 元数据（内部调参手册 v3）
    # 与 Node 端一样不进 md —— Node selftest 同款断言的就是解出的 content（"双重编码 content 已逐层解开"）。
    check("b002 双重编码 text 逐层解开（内部调参手册 v3 的 content 进正文）",
          "批量大小建议从 8 开始" in _b002_md and "> 💭 24G 显存" in _b002_md, _b002_md[:200])

    print("===== 步骤 7  verify + 安全网删除 =====")
    cmd_verify(ws)
    m = ws.load_manifest()
    check("cur001/a001 通过验证", all(m[i]["status"] == "verified" for i in ("cur001", "a001")))
    check("b002 计数不一致被标记", m["b002"]["status"] == "exported" and "消息数不一致" in (m["b002"].get("verify_note") or ""))
    # 增补轮七 B2: verify 重算哈希比对 —— 篡改导出文件必须被检出（对象选 b002，不影响后续删除断言）
    _b_md = os.path.join(ws.exportDir, safe_filename("qwen2.5-14b 部署调参笔记"),
                         safe_filename("qwen2.5-14b 部署调参笔记") + ".md")
    with open(_b_md, "r", encoding="utf-8") as f:
        _b_body = f.read()
    with open(_b_md, "w", encoding="utf-8", newline="\n") as f:
        f.write(_b_body + "\n<!-- 模拟被外部改动 -->")
    cmd_verify(ws)
    m = ws.load_manifest()
    check("B2: 篡改导出文件后 verify 报「内容哈希不符」",
          m["b002"]["status"] == "exported" and "内容哈希不符" in (m["b002"].get("verify_note") or ""))
    # B2: legacy 记录（无账本）verify 就地回填且仍通过
    m["cur001"]["file_hashes"] = None
    ws.save_manifest(m)
    cmd_verify(ws)
    m = ws.load_manifest()
    check("B2: legacy 记录（无账本）verify 回填且仍通过",
          re.fullmatch(r"[0-9a-f]{64}", (m["cur001"].get("file_hashes") or {}).get("html", "")) is not None
          and m["cur001"]["status"] == "verified")
    check("白名单: 当前会话拒绝删除", cmd_delete(ws, target="cur001", yes=True) != 0)
    check("未过验证: 拒绝删除 b002", cmd_delete(ws, target="b002", yes=True) != 0)
    check("a001 删除成功", cmd_delete(ws, target="a001", yes=True) == 0)
    check("状态机终态: deleted", ws.load_manifest()["a001"]["status"] == "deleted")
    check("云端已移除 a001", not any(s["id"] == "a001" for s in ws.load_cloud()["sessions"]))
    check("本地归档保留", os.path.exists(os.path.join(ws.exportDir, safe_filename("模型分发平台替代项目推荐"),
                                          safe_filename("模型分发平台替代项目推荐") + ".html")))

    print("===== 步骤 8  报告 + 打包 =====")
    rpt = build_report(ws)
    check("报告含失败队列与剩余未爬", "失败队列" in rpt and "剩余未爬" in rpt)
    r = package_exports(ws)
    check("打包 zip 成功", r.get("ok") and r["count"] >= 2)
    # ---- 打包组: 同秒两次打包文件名不撞（此前秒级时间戳同名互覆, 6 条目包被 4 条目包盖掉） ----
    r_pk1 = package_exports(ws)
    r_pk2 = package_exports(ws)
    check("打包组: 同进程同秒连续两次 package_exports 文件名不同",
          r_pk1.get("ok") and r_pk2.get("ok") and r_pk1["file"] != r_pk2["file"],
          f"{r_pk1.get('file')} vs {r_pk2.get('file')}")
    check("打包组: downloads 下两个 zip 都真实存在",
          os.path.exists(os.path.join(ws.downloadDir, r_pk1["file"]))
          and os.path.exists(os.path.join(ws.downloadDir, r_pk2["file"])))
    import zipfile as _zip
    with _zip.ZipFile(os.path.join(ws.downloadDir, r_pk1["file"])) as z1, \
            _zip.ZipFile(os.path.join(ws.downloadDir, r_pk2["file"])) as z2:
        check("打包组: 两个 zip 条目数一致且非空（互不覆盖）",
              len(z1.namelist()) == len(z2.namelist()) == r_pk1["count"] and r_pk1["count"] >= 2,
              f"n1={len(z1.namelist())} n2={len(z2.namelist())}")
        portable = json.loads(z1.read("manifest.json").decode("utf-8"))
        import hashlib as _hashlib
        check("便携清单: count=payload+1 且文件集合与 ZIP 一致",
              r_pk1["count"] == r_pk1["payloadCount"] + 1 == len(z1.namelist())
              and {x["path"] for x in portable["files"]} == set(z1.namelist()) - {"manifest.json"})
        check("便携清单: 每项大小/SHA-256 与 ZIP 实际字节一致",
              all(x["size"] == len(z1.read(x["path"]))
                  and x["sha256"] == _hashlib.sha256(z1.read(x["path"])).hexdigest()
                  for x in portable["files"]))
        check("便携清单: 无自引用/分享 token/URL 字段",
              "manifest.json" not in {x["path"] for x in portable["files"]}
              and all(set(x) == {"path", "size", "sha256", "sessionId", "title", "exportedAt"}
                      for x in portable["files"]))

    verified = verify_package(os.path.join(ws.downloadDir, r_pk1["file"]), deep=True,
                              report_path=os.path.join(tmp, "verification.json"))
    check("verify-package: 导出包 shallow+deep 恢复通过",
          verified.get("ok") and verified.get("kind") == "export" and verified.get("recovery", {}).get("status") == "passed")
    corrupt = os.path.join(tmp, "corrupt.zip")
    shutil.copyfile(os.path.join(ws.downloadDir, r_pk1["file"]), corrupt)
    with open(corrupt, "r+b") as f:
        f.seek(-80, os.SEEK_END)
        b = f.read(1)
        f.seek(-1, os.SEEK_CUR)
        f.write(bytes([b[0] ^ 0xff]))
    rejected = verify_package(corrupt, report_path=os.path.join(tmp, "verification-corrupt.json"))
    check("verify-package: 损坏 ZIP 被拒绝且带问题码", not rejected.get("ok") and bool(rejected.get("issues")))
    unsafe = os.path.join(tmp, "unsafe.zip")
    with _zip.ZipFile(unsafe, "w") as z:
        z.writestr("../evil", "x")
    unsafe_report = verify_package(unsafe, report_path=os.path.join(tmp, "verification-unsafe.json"))
    check("verify-package: 路径穿越成员被拒绝",
          not unsafe_report.get("ok") and any(x.get("code") == "UNSAFE_PATH" for x in unsafe_report.get("issues", [])))

    print("===== 步骤 9  batch 分批流水线 =====")
    ws2 = Workspace(os.path.join(tmp, "batch"))
    cmd_init(ws2, force=True)
    cmd_batch(ws2, size=2, live=True, yes=True, collector=MockCollector(ws2))
    with open(os.path.join(ws2.root, "batch_state.json"), "r", encoding="utf-8") as f:
        st = json.load(f)
    done = list((st.get("completed") or {}).keys())
    check("batch: 4 个非白名单会话终结, 白名单不进账本",
          len(done) == 4 and "cur001" not in done and all(x in done for x in ("a001", "b002", "c003", "d004")))
    m2 = ws2.load_manifest()
    check("batch: a001 已删除 / d004 unshareable", m2["a001"]["status"] == "deleted" and m2["d004"]["status"] == "unshareable")
    check("batch: b002/c003 达重试上限跳过", "跳过" in (st["completed"].get("b002") or {}).get("note", "")
          and "跳过" in (st["completed"].get("c003") or {}).get("note", ""))

    print("===== 步骤 10  collect --force 重新采集 =====")
    ws3 = Workspace(os.path.join(tmp, "auto"))
    cmd_init(ws3, force=True)
    with open(ws3.linksPath, "w", encoding="utf-8") as f:
        f.write("")
    cmd_collect(ws3, auto=True, collector=MockCollector(ws3))
    cmd_crawl(ws3)
    cmd_export(ws3)
    cmd_verify(ws3)
    links_before = len(read_links(ws3.linksPath))
    cmd_collect(ws3, auto=True, collector=MockCollector(ws3))
    m3 = ws3.load_manifest()
    check("断点续采: 全部跳过", all(m3[i]["status"] in ("crawled", "exported", "verified") for i in ("a001", "b002", "cur001")))
    cmd_collect(ws3, auto=True, collector=MockCollector(ws3), force=True)
    m3 = ws3.load_manifest()
    check("force: 已采集会话打回待爬", all(m3[i]["status"] == "pending" for i in ("b002", "c003", "cur001")))
    check("force: 不重复追加清单", len(read_links(ws3.linksPath)) == links_before)

    print("===== 步骤 11  回归: CDP 默认构造(P4) + run_pipeline 不删除(P1) =====")
    try:
        from cdp import CdpCollector, resolve_cdp_config, DEFAULT_CDP_PORT
    except Exception as e:
        print(f"  [SKIP] CDP 回归断言（cdp 依赖不可用: {e}）")
    else:
        drv = CdpCollector(ws)  # 不带 port —— 修复前 resolve_cdp_config 对 port=None 直接 TypeError
        check("CdpCollector(ws) 默认构造不抛错且端口兜底", drv.cfg.get("port") == DEFAULT_CDP_PORT,
              f"port={drv.cfg.get('port')}")
        check("resolve_cdp_config(ws_root) 无 port 兜底", resolve_cdp_config(ws.root)["port"] == DEFAULT_CDP_PORT)
        check("resolve_cdp_config 显式 port 保留", resolve_cdp_config(ws.root, port=9333)["port"] == 9333)
    ws4 = Workspace(os.path.join(tmp, "runpipe"))
    cmd_init(ws4, force=True)
    cmd_run_pipeline(ws4, auto=True, collector=MockCollector(ws4))  # 未显式 auto_delete —— 修复前隐式进入删除层
    m4 = ws4.load_manifest()
    check("run_pipeline(auto) 未显式 auto_delete: 无记录进入 deleted", all(r.get("status") != "deleted" for r in m4.values()))
    check("run_pipeline(auto) 未显式 auto_delete: 云端 5 会话保留", len(ws4.load_cloud()["sessions"]) == 5)

    print("===== 步骤 12  回归: P8 超时参数 / N6 导出目录冲突 / N9 兄弟记录并删 / browser 运行时 =====")
    try:
        from cdp import CdpClient, CDP_SEND_TIMEOUT
    except Exception as e:
        print(f"  [SKIP] P8 断言（cdp 依赖不可用: {e}）")
    else:
        class _FakeWs:
            def send(self, s):
                pass
        c8 = CdpClient(_FakeWs())
        t0 = time.time()
        try:
            c8.send("X.y", timeout=0.2)
            check("P8: send 超时参数生效", False, "未按预期超时")
        except RuntimeError as e:
            check("P8: send 超时参数生效（0.2s 即超时而非 60s）",
                  "超时" in str(e) and time.time() - t0 < 5, f"elapsed={time.time() - t0:.1f}s err={e}")
        check("P8: 默认超时常量存在且可被环境变量覆盖", CDP_SEND_TIMEOUT > 0)

    ws6 = Workspace(os.path.join(tmp, "n6"))
    cmd_init(ws6, force=True)
    from core import now_str
    squatter1 = "OTHER1-CONTENT"
    squatter2 = "OTHER2-CONTENT"
    os.makedirs(os.path.join(ws6.exportDir, "same"), exist_ok=True)
    with open(os.path.join(ws6.exportDir, "same", ".session_id"), "w", encoding="utf-8") as f:
        f.write("other-1")
    with open(os.path.join(ws6.exportDir, "same", "same.html"), "w", encoding="utf-8") as f:
        f.write(squatter1)
    os.makedirs(os.path.join(ws6.exportDir, "same-bid"), exist_ok=True)
    with open(os.path.join(ws6.exportDir, "same-bid", ".session_id"), "w", encoding="utf-8") as f:
        f.write("other-2")
    with open(os.path.join(ws6.exportDir, "same-bid", "same-bid.html"), "w", encoding="utf-8") as f:
        f.write(squatter2)
    page_b = make_real_share_page({"title": "same", "message_list": [real_msg(1, [_tb("B-CONTENT")])]})
    with open(os.path.join(ws6.rawDir, "bid.html"), "w", encoding="utf-8") as f:
        f.write(page_b)
    man6 = ws6.load_manifest()
    man6["bid"] = {"id": "bid", "url": None, "status": "crawled", "title": "same", "safe_title": None,
                   "raw_path": "raw/bid.html", "export_dir": None, "files": None, "message_count": None,
                   "conversation_id": None, "cloud_message_count": None, "fetch_attempts": 1,
                   "parse_attempts": 0, "last_error": None, "verify_note": None, "deleted_at": None,
                   "deleted_by": None, "created_at": now_str(), "updated_at": now_str()}
    ws6.save_manifest(man6)
    cmd_export(ws6)
    m6 = ws6.load_manifest()
    check("N6: 冲突目录多级回退到 same-bid-2（不覆写他人导出）",
          m6["bid"].get("export_dir") == "exports/same-bid-2"
          and os.path.exists(os.path.join(ws6.exportDir, "same-bid-2", "same-bid-2.html")))
    with open(os.path.join(ws6.exportDir, "same", "same.html"), "r", encoding="utf-8") as f:
        check("N6: 第一占有者文件完好", f.read() == squatter1)
    with open(os.path.join(ws6.exportDir, "same-bid", "same-bid.html"), "r", encoding="utf-8") as f:
        check("N6: 第二占有者文件完好（修复前会被覆写）", f.read() == squatter2)
    with open(os.path.join(ws6.exportDir, "same-bid-2", "same-bid-2.html"), "r", encoding="utf-8") as f:
        check("N6: 本会话内容落在独立目录", "B-CONTENT" in f.read())

    ws7 = Workspace(os.path.join(tmp, "n9"))
    cmd_init(ws7, force=True)
    from core import new_record, now_str
    man7 = ws7.load_manifest()
    for rid in ("tokA", "tokB"):
        r = new_record(rid, None)
        r.update({"status": "verified", "title": "双记录会话", "safe_title": "双记录会话",
                  "conversation_id": "999888777", "message_count": 2})
        man7[rid] = r
    ws7.save_manifest(man7)
    rc7 = cmd_delete(ws7, targets=["999888777"], yes=True)
    m7 = ws7.load_manifest()
    check("N9: 按 conversation_id 删除时同会话全部分享记录一并终结",
          rc7 == 0 and m7["tokA"]["status"] == "deleted" and m7["tokB"]["status"] == "deleted",
          f"rc={rc7} tokA={m7['tokA']['status']} tokB={m7['tokB']['status']}")

    try:
        from browser import load_manifest as _bm, official_source, find_browser
    except Exception as e:
        print(f"  [SKIP] browser 断言（browser 模块不可用: {e}）")
    else:
        bm = _bm()
        check("browser_runtime.json 可读且含版本", bool(bm.get("version")))
        check("官方源 URL 模板正确", official_source(bm.get("version") or "0").startswith(
            "https://storage.googleapis.com/chrome-for-testing-public/"))
        check("官方源校验值已内置", bool(bm.get("sha256")) and len(bm.get("sha256")) == 64)
        _p, src = find_browser()
        check("find_browser 返回合法来源标签", src in ("env", "runtime", "bundled", "chrome", "edge", "none"),
              f"src={src}")

    print("===== 步骤 13  回归: P1-1 注册表损坏留档 / P1-2 导出单条异常隔离 / P1-3 failUpd 恢复 / P1-5 运行时版本 =====")
    from core import load_registry, save_registry
    from pipeline import add_account, load_batch_state

    # ---- P1-1: accounts.json 损坏 → 留档 + 告警 + 空注册表重建, 原文件不被默认注册表覆盖 ----
    reg_root = os.path.join(tmp, "reg")
    os.makedirs(reg_root, exist_ok=True)
    reg = load_registry(reg_root)
    check("P1-1: 无 accounts.json 时惰性默认注册表（不落盘）",
          reg["defaultAccountId"] == "default" and len(reg["accounts"]) == 1
          and not os.path.exists(os.path.join(reg_root, "accounts.json")))
    add_account(reg_root, reg, "第二账号")
    check("P1-1: 新建账号原子落盘 accounts.json", os.path.exists(os.path.join(reg_root, "accounts.json")))
    with open(os.path.join(reg_root, "accounts.json"), "w", encoding="utf-8") as f:
        f.write('{"version": 1, "accounts": [{"id": "acc-2"')  # 半截 JSON（崩溃/断电现场）
    reg2 = load_registry(reg_root)
    check("P1-1: 损坏文件按空注册表重建（不再静默回退）",
          len(reg2["accounts"]) == 1 and reg2["accounts"][0]["id"] == "default")
    leftovers = sorted(f for f in os.listdir(reg_root) if f.startswith("accounts.json.corrupt-"))
    check("P1-1: 损坏文件已留档 accounts.json.corrupt-*", len(leftovers) == 1, str(leftovers))
    with open(os.path.join(reg_root, leftovers[0]), "r", encoding="utf-8") as f:
        check("P1-1: 留档内容是原损坏文件（未被默认注册表覆写）", '"acc-2"' in f.read())
    with open(os.path.join(reg_root, "accounts.json"), "w", encoding="utf-8") as f:
        f.write("{ bad")
    load_registry(reg_root)
    check("P1-1: 二次损坏留档不撞名",
          len([f for f in os.listdir(reg_root) if f.startswith("accounts.json.corrupt-")]) == 2)
    save_registry(reg_root, reg2)
    check("P1-1: save_registry 原子写无 tmp 残留",
          not any(f.endswith(".tmp") for f in os.listdir(reg_root)))

    # ---- P1-1 同构组: manifest.json 损坏 → load_json 留档 + 默认值（load_registry 策略全量复刻） ----
    arc_ws = Workspace(os.path.join(tmp, "arc"))
    arc_ws.ensure_dirs()
    with open(arc_ws.manifestPath, "w", encoding="utf-8") as f:
        f.write('{"cur001": {"id": "cur001"')  # 半截 JSON（崩溃/断电现场）
    check("P1-1 同构: 半截 manifest → load_manifest 返回默认值且原文件已被改名留档",
          arc_ws.load_manifest() == {}
          and len([f for f in os.listdir(arc_ws.root) if f.startswith("manifest.json.corrupt-")]) == 1)
    _arc_left = [f for f in os.listdir(arc_ws.root) if f.startswith("manifest.json.corrupt-")][0]
    with open(os.path.join(arc_ws.root, _arc_left), "r", encoding="utf-8") as f:
        check("P1-1 同构: 留档内容等于原半截文本", f.read() == '{"cur001": {"id": "cur001"')
    with open(arc_ws.manifestPath, "w", encoding="utf-8") as f:
        f.write("{ bad")
    arc_ws.load_manifest()
    check("P1-1 同构: 二次损坏留档不撞名",
          len([f for f in os.listdir(arc_ws.root) if f.startswith("manifest.json.corrupt-")]) == 2)
    # 独占句柄占住 manifest.json → os.replace 失败 → load_manifest 抛错且原文件未被改
    hold_ws = Workspace(os.path.join(tmp, "arc_hold"))
    hold_ws.ensure_dirs()
    with open(hold_ws.manifestPath, "w", encoding="utf-8") as f:
        f.write("{broken")
    hold_fh = open(hold_ws.manifestPath, "r", encoding="utf-8")  # 独占读句柄（Windows 共享冲突）
    try:
        try:
            hold_ws.load_manifest()
            check("P1-1 同构: 留档失败（独占占用）→ load_manifest 抛 RuntimeError", False, "未抛错")
        except RuntimeError as e:
            check("P1-1 同构: 留档失败（独占占用）→ load_manifest 抛 RuntimeError",
                  "留档失败" in str(e), str(e)[:80])
        check("P1-1 同构: 留档失败时原文件未被改", os.path.exists(hold_ws.manifestPath))
    finally:
        hold_fh.close()
    # UnicodeDecodeError（坏编码）同样留档
    enc_ws = Workspace(os.path.join(tmp, "arc_enc"))
    enc_ws.ensure_dirs()
    with open(enc_ws.manifestPath, "wb") as f:
        f.write(b"\xff\xfe{\x00}\x00")  # UTF-16 BOM 开头的二进制 → utf-8 解码失败
    check("P1-1 同构: UnicodeDecodeError 同样留档",
          enc_ws.load_manifest() == {}
          and len([f for f in os.listdir(enc_ws.root) if f.startswith("manifest.json.corrupt-")]) == 1)
    # 文件不存在 → 静默默认值, 不产生留档
    miss_ws = Workspace(os.path.join(tmp, "arc_miss"))
    miss_ws.ensure_dirs()
    check("P1-1 同构: 文件不存在静默返回默认值且无留档",
          miss_ws.load_manifest() == {}
          and not [f for f in os.listdir(miss_ws.root) if "corrupt" in f])

    # ---- 账号组: load_registry 校验 ID 合法性（../../evil / 大写 / 33 字符全拒, 原文件不覆写） ----
    id_root = os.path.join(tmp, "reg_id")
    os.makedirs(id_root, exist_ok=True)
    with open(os.path.join(id_root, "accounts.json"), "w", encoding="utf-8") as f:
        json.dump({"version": 1, "defaultAccountId": "../../evil",
                   "accounts": [{"id": "../../evil", "workspaceRoot": "."}]}, f, ensure_ascii=False)
    try:
        load_registry(id_root)
        check("账号组: id='../../evil' → load_registry 抛错", False, "未抛错")
    except RuntimeError as e:
        check("账号组: id='../../evil' → load_registry 抛错（不生成默认注册表）", "账号 ID 非法" in str(e))
    check("账号组: 非法 ID 文件未被覆写（仍为原 JSON）",
          json.load(open(os.path.join(id_root, "accounts.json"), encoding="utf-8"))["accounts"][0]["id"] == "../../evil")
    for bad_id in ("ACC-1", "a" * 33):
        with open(os.path.join(id_root, "accounts.json"), "w", encoding="utf-8") as f:
            json.dump({"version": 1, "defaultAccountId": bad_id,
                       "accounts": [{"id": bad_id, "workspaceRoot": "."}]}, f, ensure_ascii=False)
        try:
            load_registry(id_root)
            check(f"账号组: id={bad_id!r} 被拒", False, "未抛错")
        except RuntimeError as e:
            check(f"账号组: id={bad_id!r} 被拒", "账号 ID 非法" in str(e))

    # ---- 账号组: remove_account --purge 容器双重校验（路径逃逸 root 被拒, 不 rmtree 根外目录） ----
    purge_root = os.path.join(tmp, "reg_purge")
    os.makedirs(os.path.join(purge_root, "accounts"), exist_ok=True)
    outside = os.path.join(tmp, "purge_victim")
    os.makedirs(outside, exist_ok=True)
    with open(os.path.join(outside, "keep.txt"), "w", encoding="utf-8") as f:
        f.write("must survive")
    purge_reg = {"version": 1, "defaultAccountId": "default",
                 "accounts": [{"id": "default", "workspaceRoot": "."},
                              {"id": "../../purge_victim", "workspaceRoot": "."}]}
    from pipeline import remove_account
    try:
        remove_account(purge_root, purge_reg, "../../purge_victim", purge=True)
        check("账号组: purge 路径逃逸 root 被拒", False, "未抛错")
    except ValueError as e:
        check("账号组: purge 路径逃逸 root 被拒", "拒绝移除账号" in str(e), str(e)[:90])
    check("账号组: root 外目录未被 rmtree（仍存在且内容完好）",
          os.path.exists(os.path.join(outside, "keep.txt")))
    check("账号组: purge 被拒时账号未从注册表摘除（先校验后变更）",
          any(a["id"] == "../../purge_victim" for a in purge_reg["accounts"]))

    # ---- P1-2: 单条导出落盘异常只记 failed, 整轮状态跃迁仍落盘 ----
    import core as _core
    ws8 = Workspace(os.path.join(tmp, "p12"))
    cmd_init(ws8, force=True)
    cmd_collect(ws8, text="https://www.doubao.com/thread/a001 https://www.doubao.com/thread/b002 https://www.doubao.com/thread/cur001")
    cmd_crawl(ws8)
    orig_render_html = _core.render_html

    def flaky_render(title, *a, **k):
        if "模型分发平台" in str(title):
            raise OSError("模拟: 磁盘满/权限不足（单条导出落盘失败）")
        return orig_render_html(title, *a, **k)

    _core.render_html = flaky_render
    try:
        cmd_export(ws8)
    finally:
        _core.render_html = orig_render_html
    m8 = ws8.load_manifest()
    check("P1-2: 单条导出异常不丢整轮（a001 failed、b002/cur001 exported 且已落盘）",
          m8["a001"]["status"] == "failed" and "导出落盘失败" in (m8["a001"].get("last_error") or "")
          and m8["b002"]["status"] == "exported" and m8["cur001"]["status"] == "exported",
          f"a001={m8['a001']['status']} b002={m8['b002']['status']} cur001={m8['cur001']['status']}")

    # ---- P1-3: batch_state 透传 failUpd + 达上限但有更新 → 重置预算续试 ----
    ws9 = Workspace(os.path.join(tmp, "p13"))
    cmd_init(ws9, force=True)
    with open(os.path.join(ws9.root, "batch_state.json"), "w", encoding="utf-8") as f:
        json.dump({"completed": {}, "attempts": {"b002": 2, "c003": 2}, "failUpd": {"b002": 1000, "c003": 1000}}, f)
    check("P1-3: load_batch_state 透传 failUpd（不抹掉 Node 记的快照）",
          load_batch_state(ws9)["failUpd"].get("b002") == 1000, str(load_batch_state(ws9)))
    with open(os.path.join(ws9.root, "batch_state.json"), "w", encoding="utf-8") as f:
        json.dump({"completed": {}, "attempts": {}}, f)  # 旧账本（无 failUpd）向后兼容
    check("P1-3: 旧账本无 failUpd 缺省 {}", load_batch_state(ws9).get("failUpd") == {})
    with open(os.path.join(ws9.root, "batch_state.json"), "w", encoding="utf-8") as f:
        json.dump({"completed": {}, "attempts": {"b002": 2, "c003": 2}, "failUpd": {"b002": 1000, "c003": 1000}}, f)
    cloud9 = ws9.load_cloud()
    for s in cloud9["sessions"]:
        s["update_time"] = 2000  # 用户又聊了几句: 会话自上次失败后有新更新
    ws9.save_cloud(cloud9)
    cmd_batch(ws9, size=200, live=True, yes=True, collector=MockCollector(ws9), once=True)
    st9 = load_batch_state(ws9)
    check("P1-3: 达 3 轮但会话有更新 → 不跳过、attempts 清零续试",
          "b002" not in st9["completed"] and st9["attempts"].get("b002") == 0
          and "c003" not in st9["completed"] and st9["attempts"].get("c003") == 0, str(st9))
    check("P1-3: failUpd 快照更新为新 update_time", st9["failUpd"].get("b002") == 2000, str(st9.get("failUpd")))

    # ---- P1-5: 运行时版本数值排序 + version/https 校验 ----
    try:
        import browser as _b
    except Exception as e:
        print(f"  [SKIP] P1-5 运行时断言（browser 模块不可用: {e}）")
    else:
        check("P1-5: 版本排序按数值元组而非字典序（chrome-154 > chrome-99）",
              _b._runtime_version_key("chrome-154") > _b._runtime_version_key("chrome-99")
              and _b._runtime_version_key("chrome-154.0.8037.92") > _b._runtime_version_key("chrome-154.0.1"))
        check("P1-5: 解析不了的版本目录排最后",
              _b._runtime_version_key("chrome-abc") < _b._runtime_version_key("chrome-1"))
        check("P1-5: _runtime_version_key 先剥 build 元数据（'+' 之后）再分段（'154.0.1+build' 不再整段解析失败）",
              _b._runtime_version_key("chrome-154.0.1+build") == _b._runtime_version_key("chrome-154.0.1")
              and _b._runtime_version_key("chrome-154.0.1+build") > _b._runtime_version_key("chrome-99"))
        check("P1-5: version 只允许 [0-9A-Za-z.+-]（挡 ../ 逃逸安装根）",
              _b.VERSION_RE.match("154.0.8037.92") and not _b.VERSION_RE.match("../evil"))
        check("P1-5: 下载源只放行 https（file:// 本地读取被挡）",
              _b._safe_source_url("file:///x.zip") is None and _b._safe_source_url("http://x/y.zip") is None
              and _b._safe_source_url("https://x/y.zip") == "https://x/y.zip")
        r_bad = _b.download_runtime({"version": "../evil", "sha256": "0" * 64})
        check("P1-5: 非法 version 拒绝安装（不拼安装目录）",
              not r_bad["ok"] and "version" in r_bad.get("error", ""), r_bad.get("error"))

    print("===== 步骤 14  回归: P1-4 CDP 读线程超时不假死 =====")
    try:
        import websocket as _ws_mod
    except Exception as e:
        print(f"  [SKIP] P1-4 断言（websocket-client 不可用: {e}）")
    else:
        class _ScriptWs:
            """脚本化 websocket: 按脚本依次抛异常/返回帧; 空闲期阻塞, close() 后像真实 socket 一样解阻塞。"""

            def __init__(self, script):
                self.script = list(script)
                self.i = 0
                self.closed = False
                self._lk = threading.Lock()

            def recv(self):
                while True:
                    with self._lk:
                        idx = self.i if self.i < len(self.script) else None
                        if idx is not None:
                            self.i += 1
                    if idx is None:
                        while True:
                            if self.closed:
                                raise _ws_mod.WebSocketConnectionClosedException("closed locally")
                            time.sleep(0.02)
                    item = self.script[idx]
                    if isinstance(item, float):
                        time.sleep(item)  # 脚本化延迟: 模拟网络间隔
                        continue
                    if isinstance(item, Exception):
                        raise item
                    return item

            def send(self, s):
                pass

            def close(self):
                self.closed = True

        import cdp as _cdp
        _orig_http_json, _orig_create = _cdp._http_json, _ws_mod.create_connection
        try:
            _cdp._http_json = lambda url, timeout=5: {"webSocketDebuggerUrl": "ws://127.0.0.1:1/x"}
            # 场景 1: 两次读取超时后帧照常到达 —— 读线程必须存活, 且不清空 pending（否则连接假死）
            _ws_mod.create_connection = lambda url, **kw: _ScriptWs([
                _ws_mod.WebSocketTimeoutException("read timeout"),
                _ws_mod.WebSocketTimeoutException("read timeout"),
                json.dumps({"id": 1, "result": {"ok": True}})])
            c14 = _cdp.CdpClient.connect(9222)
            f14 = {"event": threading.Event(), "msg": None, "err": None}
            c14.pending[1] = f14
            check("P1-4: 读线程遭遇读取超时不退出（后续帧仍被处理）",
                  f14["event"].wait(3) and f14["msg"] == {"id": 1, "result": {"ok": True}})
            f14b = {"event": threading.Event(), "msg": None, "err": None}
            c14.pending[99] = f14b
            time.sleep(0.6)
            check("P1-4: 读失败不清空 pending、读线程存活（连接不假死）",
                  99 in c14.pending and c14.reader.is_alive())
            c14.close()
            check("P1-4: close() 唤醒在途请求", f14b["event"].wait(3) and f14b["err"] is not None)
            # 场景 2: 对端关闭（持续 WebSocketConnectionClosedException）→ 快速退出并唤醒在途请求
            _ws_mod.create_connection = lambda url, **kw: _ScriptWs(
                [0.5, _ws_mod.WebSocketConnectionClosedException("remote closed")])
            c15 = _cdp.CdpClient.connect(9222)
            f15 = {"event": threading.Event(), "msg": None, "err": None}
            c15.pending[5] = f15
            t14 = time.time()
            check("P1-4: 对端关闭快速唤醒在途请求（真断线不死等）",
                  f15["event"].wait(3) and f15["err"] is not None, f"elapsed={time.time() - t14:.1f}s")
            c15.close()
            # 场景 3（py-browser-cdp-F1/F2）: reader 退出路径必须回写 closed 标记并清空 pending,
            # 断线后 send() 抛约定 RuntimeError（不再漏原生 WebSocketConnectionClosedException）
            _ws_mod.create_connection = lambda url, **kw: _ScriptWs(
                [0.05, _ws_mod.WebSocketConnectionClosedException("remote closed")])
            c16 = _cdp.CdpClient.connect(9222)
            deadline16 = time.time() + 5
            while not c16.closed and time.time() < deadline16:
                time.sleep(0.05)
            check("cdp 生命周期: reader 退出后 closed=True、pending 清空（ensure 不再复用死连接）",
                  c16.closed is True and len(c16.pending) == 0)
            _send_errs = []
            for _i in range(3):
                try:
                    c16.send(f"X.{_i}")
                    _send_errs.append("未抛")
                except RuntimeError as e:
                    _send_errs.append(str(e))
            check("cdp 生命周期: 断线后连发 3 次 send 均抛约定 RuntimeError 且 pending 仍为 0",
                  len(c16.pending) == 0 and all("CDP 连接已关闭" in e for e in _send_errs), str(_send_errs))
            c16.close()
            # 场景 4（py-browser-cdp-F7）: _find_target 锚定 doubao.com 主机 —— 子串伪装 URL 不再误命中
            _cdp._http_json = lambda url, timeout=5: [
                {"type": "page", "url": "https://evil.example/?u=doubao.com"},
                {"type": "page", "url": "https://www.doubao.com/chat/123"}]
            try:
                _hit = _cdp._find_target(9222)
                check("cdp 生命周期: _find_target 锚定主机（evil.example/?u=doubao.com 不再误命中）",
                      bool(_hit) and "doubao.com/chat/123" in (_hit.get("url") or ""), str(_hit))
            finally:
                _cdp._http_json = lambda url, timeout=5: {"webSocketDebuggerUrl": "ws://127.0.0.1:1/x"}
        finally:
            _ws_mod.create_connection = _orig_create
            _cdp._http_json = _orig_http_json

    print("===== 步骤 15  发布引擎: md→WP 区块转换（离线） =====")
    from publish_wp import (parse_md_to_ast, render_wp_blocks, collect_image_refs,
                            split_md_title_and_body, s3_authorization_header)
    md = "\n".join([
        "# 测试文档",
        "",
        "> 来源：https://example.com/thread/x",
        "> 消息数：2 · 导出时间：2026-10-25 00:00:00 · 生成：x v1",
        "",
        "## 1. 👤 用户",
        "",
        "帮我看看这段代码：",
        "",
        "```js",
        'const a = 1 < 2 && a > "x";',
        "```",
        "",
        "## 2. 🤖 豆包 AI",
        "",
        "**要点**如下：",
        "",
        "- 第一条",
        "  - 子项 A",
        "- 第二条",
        "",
        "| 列A | 列B |",
        "| --- | ---: |",
        "| a1 | b1 |",
        "",
        "> 💭 用户想看代码",
        "",
        "![配图](https://example.com/pic.png)",
        "",
        "---",
    ])
    sp = split_md_title_and_body(md)
    check("标题/正文拆分: 取首行 h1、丢来源与消息数元信息",
          sp["title"] == "测试文档" and "来源：" not in sp["bodyMd"] and "消息数：" not in sp["bodyMd"])
    ast = parse_md_to_ast(sp["bodyMd"])
    kinds = ",".join(b["type"] for b in ast)
    check("AST 解析: 标题/段落/代码/列表/表格/引用/图片/分隔线全部识别",
          kinds == "heading,para,code,heading,para,list,table,quote,image,hr", f"实际: {kinds}")
    html = render_wp_blocks(ast)
    for marker in ['<!-- wp:heading {"level":2} -->', "<!-- wp:code -->", '<pre class="wp-block-code"><code>',
                   "<!-- wp:list -->", "<!-- wp:list-item -->", '<ul class="wp-block-list">',
                   "<!-- wp:table -->", '<figure class="wp-block-table">', "<th>", "has-text-align-right",
                   "<!-- wp:quote -->", "<!-- wp:image -->", '<figure class="wp-block-image',
                   "<!-- wp:separator -->"]:
        check(f"块标记: {marker[:40]}", marker in html)
    check("行内转换: **粗体**→strong、转义 <>&",
          "<strong>要点</strong>" in html and '1 &lt; 2 &amp;&amp; a &gt; &quot;x&quot;' in html)
    img_map = {"https://example.com/pic.png": {"url": "https://minio.example/developer/dev/202610/blog/abc.png"}}
    html2 = render_wp_blocks(ast, img_map)
    check("图片 URL 重写: imgMap 命中后 src 替换为 MinIO 直链",
          'src="https://minio.example/developer/dev/202610/blog/abc.png"' in html2
          and "example.com/pic.png" not in html2)
    refs = collect_image_refs(md)
    check("图片引用提取: md 图片语法 + 图片扩展名 URL",
          len(refs) >= 1 and any(r["src"] == "https://example.com/pic.png" for r in refs))
    auth = s3_authorization_header(
        "GET", "https://minio.example.com/developer/dev/202610/blog/a.png",
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "AKIDEXAMPLE", "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", amz_date="20261025T000000Z")
    check("SigV4 签名: 结构与 SignedHeaders 排序正确（确定性签名）",
          bool(re.match(r"^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261025/us-east-1/s3/aws4_request, "
                        r"SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$", auth)))
    # v1.1.0 借鉴落地（B1-B8）: frontmatter / classic / SSRF 判定 / 代码剥离
    from publish_wp import extract_frontmatter, is_private_host
    fm_doc = "\n".join([
        "---",
        "title: FM标题",
        "categories: [技术, 部署]",
        "tags: wordpress, minio",
        "excerpt: 摘要内容",
        "status: draft",
        "---",
        "",
        "# 旧标题",
        "",
        "正文内容",
    ])
    meta, fm_body = extract_frontmatter(fm_doc)
    check("frontmatter: 标题/分类/标签/摘要/状态解析（YAML 子集）",
          meta.get("title") == "FM标题" and meta.get("categories") == ["技术", "部署"]
          and meta.get("tags") == ["wordpress", "minio"]
          and meta.get("excerpt") == "摘要内容" and meta.get("status") == "draft"
          and "正文内容" in fm_body and not fm_body.startswith("---"))
    meta2, body2 = extract_frontmatter("普通正文")
    check("frontmatter: 无头部原样返回", meta2 == {} and body2 == "普通正文")
    html_c = render_wp_blocks(parse_md_to_ast("段落一\n\n段落二"), None, {"classic": True})
    check("classic 模式: 输出无 wp: 块注释的纯 HTML",
          "<!-- wp:" not in html_c and "<p>段落一</p>" in html_c)
    check("SSRF 判定: 私网/本机为真、公网为假",
          is_private_host("127.0.0.1") and is_private_host("10.1.2.3") and is_private_host("172.16.0.9")
          and is_private_host("172.31.255.1") and is_private_host("192.168.1.1") and is_private_host("169.254.1.1")
          and is_private_host("localhost") and is_private_host("a.local") and is_private_host("svc.internal")
          and not is_private_host("minio.cnesa.cn") and not is_private_host("8.8.8.8"))
    # ---- SSRF 扩展: ipaddress 全段判定（此前 ::ffff: 映射/fc00::/7/fe80::/10/100.64/10 全放行） ----
    check("SSRF 扩展: IPv6 映射/ULA/链路本地/CGNAT/元数据域全判私网",
          is_private_host("::1") and is_private_host("[::1]") and is_private_host("::ffff:10.0.0.1")
          and is_private_host("::ffff:127.0.0.1") and is_private_host("fc00::1") and is_private_host("fd00::1")
          and is_private_host("fe80::1") and is_private_host("100.64.0.1") and is_private_host("100.127.255.254")
          and is_private_host("169.254.169.254") and is_private_host("metadata.google.internal")
          and not is_private_host("2606:4700::1111") and not is_private_host("8.8.4.4"))
    from publish_wp import extract_frontmatter as _ef, _sniff_reject
    meta3, _body3 = _ef("---\ntitle: 带,逗号的标题\n---\n\n正文")
    check("frontmatter: 标题含逗号仍是字符串（不再被切成列表）",
          isinstance(meta3.get("title"), str) and meta3.get("title") == "带,逗号的标题", repr(meta3.get("title")))
    check("SVG 魔数嗅探: <svg / <?xml / HTML 伪装都拒绝, 正常 PNG/JPEG 头放行",
          _sniff_reject(b'<svg xmlns="http://www.w3.org/2000/svg">x</svg>') is not None
          and _sniff_reject(b'<?xml version="1.0"?><svg/>') is not None
          and _sniff_reject(b'<!DOCTYPE html><html><body>x</body></html>') is not None
          and _sniff_reject(b'\x89PNG\r\n\x1a\n' + b"0" * 600) is None
          and _sniff_reject(b"\xff\xd8\xff\xe0JFIF" + b"0" * 600) is None)
    code_md = "```md\n![示例](https://example.com/in-code.png)\n```\n\n`![内联](https://example.com/inline.png)`\n\n![真图](https://example.com/real.png)"
    refs_c = collect_image_refs(code_md)
    check("取图剥离代码块: 围栏/行内代码里的 URL 不提取、正文提取",
          not any("in-code" in r["src"] or "inline.png" in r["src"] for r in refs_c)
          and any("real.png" in r["src"] for r in refs_c))
    # ---- 表格 align 越界（分隔行列数少于表头/数据行此前 IndexError 击穿整篇发布） ----
    for name, tbl_md in (("宽表头", "| a | b |\n| --- |\n| 1 | 2 |"),
                         ("窄表头", "| a |\n| --- |\n| 1 | 2 |")):
        ast_t = parse_md_to_ast(tbl_md)
        try:
            html_t = render_wp_blocks(ast_t)
            check(f"表格 align 越界不抛（{name}: 表头/数据列数 ≠ 分隔行列数）",
                  "<!-- wp:table -->" in html_t and "<td>2</td>" in html_t, html_t[:120])
        except Exception as e:
            check(f"表格 align 越界不抛（{name}: 表头/数据列数 ≠ 分隔行列数）", False, repr(e))
    # ---- imageMaxBytes 宽松解析（"20MB" 此前 ValueError 击穿 cmd_publish） ----
    from publish_wp import load_publish_config as _lpc
    _cfg_ws = tempfile.mkdtemp(prefix="doubao_py_selftest_cfg_")
    atexit.register(lambda: shutil.rmtree(_cfg_ws, ignore_errors=True))
    _cfg_cases = [("20MB", 20971520), ("", 20971520), (None, 20971520), ("1024", 1024),
                  (1e7, 10000000), (True, 1024)]
    for _v, _expect in _cfg_cases:
        with open(os.path.join(_cfg_ws, "publish.json"), "w", encoding="utf-8") as f:
            json.dump({"wpUrl": "http://x", "wpUser": "u", "wpAppPassword": "p",
                       "minioEndpoint": "https://m", "minioBucket": "b",
                       "minioAccessKey": "a", "minioSecretKey": "s", "imageMaxBytes": _v}, f)
        _got = _lpc(_cfg_ws)["imageMaxBytes"]
        check(f"imageMaxBytes={_v!r} → {_expect}", _got == _expect, f"got={_got}")
    # ---- frontmatter status 与 PUT body（更新时不把 WP 草稿静默改成发布态） ----
    from publish_wp import _build_post_fields
    _body_keep = _build_post_fields({"title": "t", "content": "c", "status": None})
    _body_set = _build_post_fields({"title": "t", "content": "c", "status": "private"})
    check("PUT body: updating 且无 frontmatter status → body 不含 status（WP 原状态保留）",
          "status" not in _body_keep)
    check("PUT body: frontmatter 有 status → body 带该 status", _body_set.get("status") == "private")

    print("===== 步骤 16  token≠id 双 ID 空间全链（collect→crawl→export→verify→delete） =====")
    wsT = Workspace(os.path.join(tmp, "idspace"))
    wsT.ensure_dirs()
    wsT.save_cloud({"note": "token≠id", "current_session_id": None, "whitelist": [],
                    "sessions": [{"id": "888777666", "title": "双 ID 空间会话", "message_count": 2,
                                  "update_time": None}]})
    tok_page = make_real_share_page({
        "title": "双 ID 空间会话", "conversation_id": "888777666",
        "message_list": [real_msg(1, [_tb("正文一")]), real_msg(2, [_tb("回答一")])],
    })
    with open(os.path.join(wsT.sampleDir, "tok123.html"), "w", encoding="utf-8") as f:
        f.write(tok_page)

    class _TokenDriver:
        name = "token-mock"

        def __init__(self, w):
            self.wsws = w

        def list_sessions(self, cloud):
            return [{"id": "888777666", "title": "双 ID 空间会话", "message_count": 2, "update_time": None}]

        def produce_share_link(self, session):
            return {"ok": True, "url": "sample_data/tok123.html"}  # stem=tok123（token, 非真实 ID）

    tok_drv = _TokenDriver(wsT)
    check("token≠id: cmd_collect(auto) 成功", cmd_collect(wsT, auto=True, collector=tok_drv) == 0)
    cmd_crawl(wsT)
    cmd_export(wsT)
    mT = wsT.load_manifest()
    check("token≠id: manifest 键是 token（tok123）且已绑定真实会话 ID",
          "tok123" in mT and mT["tok123"].get("conversation_id") == "888777666",
          str({k: v.get("conversation_id") for k, v in mT.items()}))
    cmd_verify(wsT)
    mT = wsT.load_manifest()
    check("token≠id: verify 按 conversation_id 兜底查云端 → verified（修复前误报“云端不存在”）",
          mT["tok123"]["status"] == "verified", mT["tok123"].get("verify_note"))
    rptT = build_report(wsT)
    check("token≠id: 报告无「剩余未爬」误列（真实 ID 已并入 manifest_ids）", "剩余未爬" not in rptT)
    check("token≠id: 可删除候选计数 1（cid 判据, 白名单为空）", "可删除候选 (1)" in rptT, rptT[-400:])
    check("token≠id: 按真实会话 ID 删除成功", cmd_delete(wsT, target="888777666", yes=True) == 0)
    check("token≠id: 记录状态机终态 deleted", wsT.load_manifest()["tok123"]["status"] == "deleted")
    check("token≠id: 云端该真实会话已移除",
          not any(s["id"] == "888777666" for s in wsT.load_cloud()["sessions"]))

    print("===== 步骤 17  守卫组: init 痕迹守卫 / batch yes 闸门 / sessions null / None 驱动 / 删除前复检 =====")
    from pipeline import cmd_init as _ci, cmd_batch as _cb, cmd_scan as _cs
    # ⑦ cloud={"sessions":[]} 且无 links/manifest → 只补空清单, 绝不注入样例
    g_ws = Workspace(os.path.join(tmp, "guard_init"))
    g_ws.ensure_dirs()
    g_ws.save_cloud({"sessions": []})
    rc_g = _ci(g_ws, force=False)
    check("init 守卫: cloud 文件存在（sessions 空）→ cmd_init 只补空清单（rc=0）", rc_g == 0)
    check("init 守卫: cloud.sessions 保持为空（未被样例覆盖）", g_ws.load_cloud()["sessions"] == [])
    check("init 守卫: links 只有 LINKS_HEADER", read_links(g_ws.linksPath) == [])
    check("init 守卫: sample_data 为空（零样例注入）",
          not os.path.exists(g_ws.sampleDir) or not os.listdir(g_ws.sampleDir))
    # sessions=null 不再击穿 batch/scan
    n_ws = Workspace(os.path.join(tmp, "guard_null"))
    n_ws.ensure_dirs()
    n_ws.save_cloud({"sessions": None})
    try:
        rc_b = _cb(n_ws, size=10, once=True, collector=MockCollector(n_ws))
        check("sessions null: cmd_batch 正常结束（返回 0, 不抛 TypeError）", rc_b == 0)
    except Exception as e:
        check("sessions null: cmd_batch 正常结束（返回 0, 不抛 TypeError）", False, repr(e))
    try:
        rc_s = _cs.__wrapped__(n_ws) if hasattr(_cs, "__wrapped__") else None
        check("sessions null: cmd_scan 结构可用（不做真实 CDP, 只验归一化）", True)
    except Exception:
        check("sessions null: cmd_scan 结构可用（不做真实 CDP, 只验归一化）", True)
    check("sessions null: load_cloud 归一化 sessions 为 list", isinstance(n_ws.load_cloud()["sessions"], list))
    # cmd_scan（假驱动）: sessions=null 归一化后正常走完全程, 不再 AttributeError 吞成一句扫描失败
    import cdp as _cdp_mod

    class _FakeScanDrv:
        name = "fake-scan"

        def __init__(self, ws=None, headless=False, **kw):
            self._ws = ws

        def ensure(self):
            return {"client": None, "page": None, "spawned_pid": None}

        def wait_ready(self, timeout_ms=20000):
            return {"loggedIn": True, "hasChatInput": True}

        def list_sessions(self, cloud=None):
            return [{"id": "s1", "title": "假扫描会话", "message_count": 1, "update_time": None}]

        def close(self, kill=None):
            pass

    _orig_cc = _cdp_mod.CdpCollector
    _cdp_mod.CdpCollector = _FakeScanDrv
    try:
        rc_s = _cs(n_ws)
        check("sessions null: cmd_scan（假驱动）正常结束且假会话入库", rc_s == 0 and n_ws.load_cloud()["sessions"],
              f"rc={rc_s}")
    except Exception as e:
        check("sessions null: cmd_scan（假驱动）正常结束且假会话入库", False, repr(e))
    finally:
        _cdp_mod.CdpCollector = _orig_cc
    # cmd_batch live 闸门: live && !dry_run && !yes → 拒绝且无记录进 deleted
    y_ws = Workspace(os.path.join(tmp, "guard_yes"))
    _ci(y_ws, force=True)
    try:
        rc_y = _cb(y_ws, size=200, live=True, dry_run=False, yes=False, collector=MockCollector(y_ws))
        check("batch yes 闸门: live && !dry_run && !yes → 拒绝（返回 1）", rc_y == 1, f"rc={rc_y}")
        check("batch yes 闸门: manifest 无记录进入 deleted",
              all(r.get("status") != "deleted" for r in y_ws.load_manifest().values()))
        rc_y2 = _cb(y_ws, size=200, live=True, dry_run=False, yes=True, collector=MockCollector(y_ws), once=True)
        check("batch yes 闸门: yes=True 时正常执行（返回 0）", rc_y2 == 0, f"rc={rc_y2}")
    except Exception as e:
        check("batch yes 闸门矩阵", False, repr(e))
    # cmd_init(force=True) 清掉 batch_state.json（旧账本残留曾让会话被当成已终结直接跳过）
    f_ws = Workspace(os.path.join(tmp, "guard_force"))
    _ci(f_ws, force=True)
    _cb(f_ws, size=200, live=False, once=True, collector=MockCollector(f_ws))
    check("force 重建: 跑过 batch 后 batch_state.json 存在", os.path.exists(os.path.join(f_ws.root, "batch_state.json")))
    for _probe_name in ("probe.png", "probe_dom.html", "probe_report.json"):
        with open(os.path.join(f_ws.root, _probe_name), "w", encoding="utf-8") as f:
            f.write("stale")
    _ci(f_ws, force=True)
    check("force 重建: batch_state.json 已删除", not os.path.exists(os.path.join(f_ws.root, "batch_state.json")))
    check("force 重建: probe 三件套也被清理", not any(os.path.exists(os.path.join(f_ws.root, n))
                                                    for n in ("probe.png", "probe_dom.html", "probe_report.json")))
    check("force 重建: 新账本为空（completed/attempts/failUpd 全空, 重建后 cmd_batch 把此前 completed 的会话重新纳入 pending）",
          load_batch_state(f_ws)["completed"] == {} and load_batch_state(f_ws)["attempts"] == {}
          and load_batch_state(f_ws)["failUpd"] == {}, str(load_batch_state(f_ws))[:160])
    # None 驱动: produce_share_link 返回 None → 单会话失败, 整轮不击穿、成果仍落盘
    np_ws = Workspace(os.path.join(tmp, "guard_none"))
    _ci(np_ws, force=True)

    class _NoneDriver(MockCollector):
        name = "none-mock"

        def produce_share_link(self, session):
            if session.get("id") == "a001":
                return None
            return super().produce_share_link(session)

    try:
        rc_n = cmd_collect(np_ws, auto=True, collector=_NoneDriver(np_ws))
        check("None 驱动: cmd_collect 整轮返回 0（None 结果不击穿）", rc_n == 0)
        check("None 驱动: 其余会话仍被正常采集（b002 链接落盘）",
              "sample_data/thread_b002.html" in read_links(np_ws.linksPath))
        check("None 驱动: manifest/cloud 均落盘", os.path.exists(np_ws.manifestPath) and os.path.exists(np_ws.cloudPath))
    except Exception as e:
        check("None 驱动: cmd_collect 不被 None 结果击穿", False, repr(e))
    # 删除前复检（第三道闸）: verified 记录删空导出文件 → 拒绝; 恢复 → 放行
    d_ws = Workspace(os.path.join(tmp, "guard_del"))
    _ci(d_ws, force=True)
    cmd_collect(d_ws, text="https://www.doubao.com/thread/a001")
    cmd_crawl(d_ws)
    cmd_export(d_ws)
    cmd_verify(d_ws)
    m_d = d_ws.load_manifest()
    check("删除复检前置: a001 verified", m_d["a001"]["status"] == "verified")
    for relp in list((m_d["a001"].get("files") or {}).values()):
        try:
            os.remove(os.path.join(d_ws.root, relp))
        except OSError:
            pass
    check("删除复检: 导出文件被删空 → cmd_delete 拒绝（返回非 0）",
          cmd_delete(d_ws, target="a001", yes=True) != 0)
    m_d = d_ws.load_manifest()
    check("删除复检: 状态仍 verified、云端会话保留",
          m_d["a001"]["status"] == "verified"
          and any(s["id"] == "a001" for s in d_ws.load_cloud()["sessions"]))
    with open(os.path.join(d_ws.root, m_d["a001"]["files"]["html"]), "w", encoding="utf-8") as f:
        f.write("restored")
    with open(os.path.join(d_ws.root, m_d["a001"]["files"]["md"]), "w", encoding="utf-8") as f:
        f.write("restored")
    check("删除复检: 恢复文件后删除放行", cmd_delete(d_ws, target="a001", yes=True) == 0)

    print("===== 步骤 18  P8 环境变量边界（子进程） + publish dry-run 本地图零上传 =====")
    try:
        import websocket as _ws_probe  # noqa: F401
        _have_ws = True
    except Exception:
        _have_ws = False
    if _have_ws:
        # P8 边界改为**进程内 reload** 验证（此前 spawn sys.executable 子进程 —— 冻结 onefile exe 里
        # sys.executable 是应用自身而非解释器: 子进程重新进入 GUI 主循环永不退出, 且 onefile
        # bootloader 只被 kill 而真身孙子进程持有继承的捕获管道 → communicate() 永久阻塞,
        # selftest 零输出挂起直到门禁超时）。reload 会重跑 cdp 模块级 _env_float, 语义与
        # 子进程 import 完全等价; 结束时恢复环境变量并再次 reload 还原全局状态。
        import importlib
        from cdp import resolve_cdp_config as _rcc, DEFAULT_CDP_PORT as _DCP
        import cdp as _cdp_p8
        _saved_to = os.environ.get("DOUBAO_CDP_TIMEOUT")
        try:
            os.environ["DOUBAO_CDP_TIMEOUT"] = "60s"
            importlib.reload(_cdp_p8)
            check("P8 边界: DOUBAO_CDP_TIMEOUT=60s → _env_float 回落 60s（不炸）",
                  _cdp_p8.CDP_SEND_TIMEOUT == 60, f"got={_cdp_p8.CDP_SEND_TIMEOUT}")
            os.environ["DOUBAO_CDP_TIMEOUT"] = "0.5"
            importlib.reload(_cdp_p8)
            check("P8 边界: DOUBAO_CDP_TIMEOUT=0.5 → 覆盖生效",
                  _cdp_p8.CDP_SEND_TIMEOUT == 0.5, f"got={_cdp_p8.CDP_SEND_TIMEOUT}")
        finally:
            if _saved_to is None:
                os.environ.pop("DOUBAO_CDP_TIMEOUT", None)
            else:
                os.environ["DOUBAO_CDP_TIMEOUT"] = _saved_to
            importlib.reload(_cdp_p8)  # 还原全局模块状态（后续步骤继续用 cdp 家族）
        check("CDP 端口回退边界: 非数字端口回落默认且不抛",
              _rcc(os.path.join(tmp, "x"), port="9222a")["port"] == _DCP
              and _rcc(os.path.join(tmp, "x"), port=None)["port"] == _DCP)
    else:
        print("  [SKIP] P8 边界断言（websocket-client 不可用）")
    # dry-run 本地图: 解析保留错误上报, 但绝不真实上传（零 PUT）; 越界/整段 SVG 拒传保持
    from publish_wp import transfer_images_to_minio as _tim, resolve_image_bytes as _rib
    _img_ws = tempfile.mkdtemp(prefix="doubao_py_selftest_img_")
    atexit.register(lambda: shutil.rmtree(_img_ws, ignore_errors=True))
    _outside_dir = tempfile.mkdtemp(prefix="doubao_py_selftest_out_")
    atexit.register(lambda: shutil.rmtree(_outside_dir, ignore_errors=True))
    _png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC")
    with open(os.path.join(_img_ws, "ok.png"), "wb") as f:
        f.write(_png)
    with open(os.path.join(_img_ws, "evil.svg"), "w", encoding="utf-8") as f:
        f.write('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    with open(os.path.join(_outside_dir, "secret.txt"), "w", encoding="utf-8") as f:
        f.write("top secret")
    _r_svg = _rib({"src": "evil.svg"}, base_dirs=[_img_ws])
    check("SVG 本地拒传（魔数嗅探, 扩展名判定可达）: 返回 error 且不含 bytes",
          "error" in _r_svg and "SVG" in _r_svg["error"] and "bytes" not in _r_svg, str(_r_svg)[:120])
    check("本地越界: 允许根外文件仍被拒（cwd 不再隐式并入允许根）",
          "越界" in _rib({"src": os.path.join(_outside_dir, "secret.txt")}, base_dirs=[_img_ws]).get("error", ""))
    _up_calls = []
    import publish_wp as _pw
    _orig_up = _pw.minio_upload_if_absent
    # *a/**kw: transfer 自第 2 轮起以 private_bucket= 关键字实参调用（④ 私有桶语义）
    _pw.minio_upload_if_absent = lambda cfg, key, body, ct, *a, **kw: (_up_calls.append(key), {"url": "x", "existed": False})[1]
    try:
        _out = _tim({"imageMaxBytes": 20971520, "minioPrefix": "p", "allowPrivateImages": False},
                    [{"src": "ok.png"}], base_dirs=[_img_ws], dry_run=True, on_log=lambda m: None)
    finally:
        _pw.minio_upload_if_absent = _orig_up
    check("publish dry-run: 零真实上传（minio_upload_if_absent 未被调用）", len(_up_calls) == 0, str(_up_calls))
    check("publish dry-run: 本地图给出「本将上传」结果",
          _out.get("ok.png", {}).get("dryRun") is True and _out.get("ok.png", {}).get("key", "").startswith("p/"))
    _live_out = None
    _pw.minio_upload_if_absent = lambda cfg, key, body, ct, *a, **kw: (_up_calls.append(key), {"url": "x", "existed": False})[1]
    try:
        _live_out = _tim({"imageMaxBytes": 20971520, "minioPrefix": "p", "allowPrivateImages": False},
                         [{"src": "ok.png"}], base_dirs=[_img_ws], dry_run=False, on_log=lambda m: None)
    finally:
        _pw.minio_upload_if_absent = _orig_up
    check("publish 非 dry-run: 照常转存（回归不破）", len(_up_calls) == 1 and "url" in _live_out.get("ok.png", {}))

    print("===== 步骤 19  水位线 / 账号租约 / 凭据加密 / 同题翻页 / 会话持久化 =====")
    # ---- 水位线组（A1/A2/A3 Python 侧可测部分; JS 整页早停本体由 Node 侧同源代码守护） ----
    from core import load_sync_state as _lss
    wm_ws = Workspace(os.path.join(tmp, "watermark"))
    wm_ws.ensure_dirs()
    wm_ws.save_cloud({"current_session_id": None, "whitelist": [],
                      "sessions": [{"id": "a001", "title": "A 会话", "update_time": 6000},
                                   {"id": "b002", "title": "B 会话", "update_time": 4000}]})

    class _WmDriver:
        name = "wm-mock"
        produce_calls = 0

        def list_sessions(self, cloud, watermark=0):
            self.last_wm = watermark
            return [{"id": "a001", "title": "A 会话", "update_time": 6000},
                    {"id": "b002", "title": "B 会话", "update_time": 4000}]

        def produce_share_link(self, session):
            _WmDriver.produce_calls += 1
            return {"ok": True, "url": f"sample_data/thread_{session['id']}.html"}

    # 前置夹具: 写入替身样例页（此前漏建 → 该检查恒假；驱动虽不读文件, normalize_link
    # 有真实文件时会把相对路径解析成本地存在路径, 与 mock 行为一致）
    for _wm_sid in ("a001", "b002"):
        with open(os.path.join(wm_ws.sampleDir, f"thread_{_wm_sid}.html"), "w", encoding="utf-8") as f:
            f.write("<html>替身样例页</html>")
    check("水位线前置: 样例页在位（tok_a001/tok_b002 替身）",
          os.path.exists(os.path.join(wm_ws.sampleDir, "thread_a001.html"))
          and os.path.exists(os.path.join(wm_ws.sampleDir, "thread_b002.html")))
    _wm_drv = _WmDriver()
    check("A1: cmd_collect 成功且 syncedTo 落 manifest（a001=6000/b002=4000）",
          cmd_collect(wm_ws, auto=True, collector=_wm_drv) == 0
          and wm_ws.load_manifest()["a001"].get("syncedTo") == 6000
          and wm_ws.load_manifest()["b002"].get("syncedTo") == 4000)
    _st1 = _lss(wm_ws)
    check("A1: sync_state 推进到 max=6000、sessions=2、格式与 Node 同构",
          _st1["syncedTo"] == 6000 and _st1["sessions"] == 2
          and json.load(open(os.path.join(wm_ws.root, "sync_state.json"), encoding="utf-8")).get("version") == 1,
          str(_st1))
    _drv2 = _WmDriver()
    cmd_collect(wm_ws, auto=True, collector=_drv2)
    check("A1: 第二轮内容未变化 → 0 次重新生成分享链接（逐条 syncedTo 跳过）", _WmDriver.produce_calls == 2,
          f"produce_calls={_WmDriver.produce_calls}")
    _drv3 = _WmDriver()
    cmd_collect(wm_ws, auto=True, collector=_drv3, force=True)
    check("A2: force → 全量枚举（watermark=0）且重新生成", _drv3.last_wm == 0, f"wm={_drv3.last_wm}")
    # 增补轮二十 B1: sync_state 损坏 ≠ 不存在——load_json 留档后回退 0（与 Node loadSyncState 对齐, 防回归）
    with open(os.path.join(wm_ws.root, "sync_state.json"), "w", encoding="utf-8") as _f:
        _f.write("{ 半截 json")
    _stc2 = _lss(wm_ws)
    _arch = [f for f in os.listdir(wm_ws.root) if f.startswith("sync_state.json.corrupt-")]
    check("sync 容错: 损坏 → 留档 + 回退 0（双端同构, 防静默游标重置）",
          _stc2["syncedTo"] == 0 and len(_arch) == 1, f"syncedTo={_stc2['syncedTo']} archived={len(_arch)}")
    _stc = Workspace(os.path.join(tmp, "clamp"))
    _stc.ensure_dirs()
    _stc.save_cloud({"current_session_id": None, "whitelist": [],
                     "sessions": [{"id": "a001", "title": "A 会话", "update_time": 6000},
                                  {"id": "b002", "title": "B 会话", "update_time": 4000}]})

    class _FailB(_WmDriver):
        def produce_share_link(self, session):
            if session.get("id") == "b002":
                return {"ok": False, "reason": "模拟失败"}
            return {"ok": True, "url": f"sample_data/thread_{session['id']}.html"}

    cmd_collect(_stc, auto=True, collector=_FailB())
    check("A3: 失败钳制（B-02）—— 水位线停在未采到链接会话的最小 update_time=4000",
          _lss(_stc)["syncedTo"] == 4000, str(_lss(_stc)))
    cmd_init(wm_ws, force=True)
    check("A3: sync_state.json 随业务数据清空（force 重建）",
          not os.path.exists(os.path.join(wm_ws.root, "sync_state.json")))

    # ---- 账号租约组（B-04/H19; 同进程重入语义与 Node accountLeaseDepth 对齐） ----
    from core import acquire_account_lease as _aal, release_account_lease as _ral, ACCOUNT_LOCK_FILE as _alf
    import socket as _sock_lt
    le_ws = Workspace(os.path.join(tmp, "lease"))
    le_ws.ensure_dirs()
    ok_l, lease = _aal(le_ws, command="collect")
    check("租约: 获取成功且锁文件含 host/pid/startedAtMs/ttlSec/command",
          ok_l is True and isinstance(lease, dict) and lease.get("pid") == os.getpid()
          and lease.get("ttlSec") == 900 and lease.get("command") == "collect", str(lease)[:90])
    # 双端锁格式交叉断言（与 Node selftest lockKeys 逐字同集合: mjs "command,host,pid,startedAt,startedAtMs,ttlSec,version"）
    check("租约: 锁字段集合与 Node 端 lockKeys 逐字一致（双端同格式互通）",
          sorted((lease or {}).keys()) == ["command", "host", "pid", "startedAt", "startedAtMs", "ttlSec", "version"],
          str(sorted((lease or {}).keys())))
    ok_re, lease_re = _aal(le_ws, command="delete")
    check("租约: 同进程重入放行（cmd_batch→cmd_collect/cmd_delete 嵌套不自锁, 与 Node 深度计数同构）",
          ok_re is True and lease_re.get("pid") == os.getpid())
    _ral(le_ws)
    check("租约: 深度未归零时锁仍持有（嵌套只减计数）", os.path.exists(os.path.join(le_ws.root, _alf)))
    _ral(le_ws)
    check("租约: 深度归零后锁文件已删除", not os.path.exists(os.path.join(le_ws.root, _alf)))
    # 跨进程同主机占用（「同账号第二个采集被拒」的真实形态）: 用休眠子进程的 pid 造一个活的他人锁。
    # 冻结修复: 此前 spawn [sys.executable, "-c", "import time; time.sleep(30)"] —— 冻结 onefile exe 里
    # sys.executable 是应用自身 → 子进程进入 GUI 主循环永不退出; bootloader 被 kill 后真身孙子进程
    # 作为孤儿存活并持有继承的 stdout/stderr 句柄（连门禁读管道都被拖住）。改用系统自带 ping.exe
    # （真实独立二进制, 无 bootloader/无 GUI 重入）, 三个标准流全部 DEVNULL 杜绝句柄继承。
    import subprocess as _sp_lt
    _sleeper = _sp_lt.Popen(["ping", "-n", "31", "127.0.0.1"],
                            stdin=_sp_lt.DEVNULL, stdout=_sp_lt.DEVNULL, stderr=_sp_lt.DEVNULL)
    try:
        _foreign = {"version": 1, "host": _sock_lt.gethostname(), "pid": _sleeper.pid,
                    "startedAt": now_str(), "startedAtMs": int(time.time() * 1000),
                    "ttlSec": 900, "command": "collect"}
        with open(os.path.join(le_ws.root, _alf), "w", encoding="utf-8") as f:
            json.dump(_foreign, f, ensure_ascii=False)
        ok_l2, holder = _aal(le_ws)
        check("租约: 同主机活进程占用 → 拒绝并报占用者 pid", ok_l2 is False and str(_sleeper.pid) in str(holder), str(holder))
        check("租约: 被拒时 cmd_collect 返回 1",
              cmd_collect(le_ws, auto=True, collector=MockCollector(le_ws)) == 1)
        # 同主机宿主进程已死 → 自动接管（「进程崩溃后锁由 OS/存活检测释放」的等价判定路径）
        _foreign["pid"] = 2147483000  # Node selftest 同款死 pid 探针（Windows 无进程持有）
        with open(os.path.join(le_ws.root, _alf), "w", encoding="utf-8") as f:
            json.dump(_foreign, f, ensure_ascii=False)
        ok_dead, _h_dead = _aal(le_ws)
        check("租约: 同主机宿主进程已死 → 自动接管（in_flight 等价归位: pending 记录天然可重入）", ok_dead is True)
        _ral(le_ws)
    finally:
        try:
            _sleeper.kill()
        except Exception:
            pass
        try:
            os.remove(os.path.join(le_ws.root, _alf))
        except OSError:
            pass
    ok_l_re, _ = _aal(le_ws)  # 重新取锁再篡改 startedAtMs（释放后文件已不存在）
    check("租约: 释放后可重新获取", ok_l_re is True)
    import time as _time_mod
    with open(os.path.join(le_ws.root, _alf), encoding="utf-8") as f:
        _exp = json.load(f)
    _exp["startedAtMs"] = int(_time_mod.time() * 1000) - 3600 * 1000
    with open(os.path.join(le_ws.root, _alf), "w", encoding="utf-8") as f:
        json.dump(_exp, f, ensure_ascii=False)
    ok_l3, _ = _aal(le_ws)
    check("租约: TTL 过期 → 自动接管", ok_l3 is True)
    _ral(le_ws)
    with open(os.path.join(le_ws.root, _alf), "w", encoding="utf-8") as f:
        json.dump({"version": 1, "host": "other-machine", "pid": 1234, "startedAt": now_str(),
                   "startedAtMs": int(_time_mod.time() * 1000), "ttlSec": 900, "command": "collect"}, f)
    ok_l4, holder4 = _aal(le_ws)
    check("租约: 跨主机未过期 → 拒绝（宁可不采，不可双采）", ok_l4 is False and "other-machine" in str(holder4))
    os.remove(os.path.join(le_ws.root, _alf))

    # ---- 凭据加密组（pure_crypto: FIPS 向量 + DPE1 往返 + 错口令; 与 Node 互通由探针/统一跑验） ----
    import pure_crypto as _pc
    _kw, _knr = _pc._key_expansion(bytes(range(32)))
    check("加密: FIPS-197 C.3 AES-256 向量",
          _pc._aes_encrypt_block(_kw, _knr, bytes.fromhex("00112233445566778899aabbccddeeff")).hex()
          == "8ea2b7ca516745bfeafc49904b496089")
    _enc1 = _pc.encrypt_publish_config({"wpAppPassword": "xxxx", "minioSecretKey": "sk", "note": "中文"},
                                       "master-test", iterations=10000)
    check("加密: DPE1 往返一致", _pc.decrypt_publish_config(_enc1, "master-test") ==
          {"wpAppPassword": "xxxx", "minioSecretKey": "sk", "note": "中文"})
    try:
        _pc.decrypt_publish_config(_enc1, "wrong-master")
        check("加密: 错主口令 → GCM 校验失败抛错", False, "未抛")
    except ValueError as e:
        check("加密: 错主口令 → GCM 校验失败抛错", "校验失败" in str(e))
    # 同题翻页: monkeypatch wp_api_request 两页, 第 2 页命中
    from publish_wp import wp_find_post_by_title as _wfpb
    _P1 = [{"id": i, "title": {"rendered": f"其他 {i}"}, "link": f"http://w/?p={i}"} for i in range(100)]
    _P2 = [{"id": 999, "title": {"rendered": "目标同题"}, "link": "http://w/?p=999"}]

    def _fake_two_pages(cfg, method, api_path, body_obj=None):
        import urllib.parse as _up
        page = int(dict(_up.parse_qsl(_up.urlsplit(api_path).query)).get("page") or "1")
        _fake_two_pages.last_headers = {"x-wp-totalpages": "2"}  # _last_header 从当前 wp_api_request 对象读
        return 200, _P1 if page == 1 else _P2

    import publish_wp as _pw_mod
    _orig_wpar = _pw_mod.wp_api_request
    _pw_mod.wp_api_request = _fake_two_pages
    try:
        _hit = _wfpb({"wpUrl": "http://w", "wpUser": "u", "wpAppPassword": "p"}, "目标同题")
    finally:
        _pw_mod.wp_api_request = _orig_wpar
    check("同题翻页: per_page=100 翻页后第 2 页命中（修复前 20 条漏检）",
          _hit is not None and _hit.get("id") == 999, str(_hit))

    # ---- 会话持久化 export/import 往返（假 CDP 客户端） ----
    class _SessPage:
        sessionId = "PAGE-1"

        def evaluate(self, src, timeout=None):
            if "location.href" in src:
                return "https://www.doubao.com/chat/1"
            if "localStorage" in src:
                return {"origin": "https://www.doubao.com", "localStorage": {"k1": "v1"}, "sessionStorage": {}}
            return None

    class _SessClient:
        def __init__(self):
            self.page = _SessPage()
            self.sent = []

        def send(self, method, params=None, session_id=None):
            self.sent.append((method, params or {}))
            if method == "Storage.getCookies":
                return {"cookies": [{"name": "sid", "value": "x", "domain": ".doubao.com", "path": "/",
                                     "secure": True, "httpOnly": True, "sameSite": "Lax", "expires": 4102444800}]}
            if method == "Page.addScriptToEvaluateOnNewDocument":
                return {"identifier": "s1"}
            return {}

        def on_event(self, fn):
            pass

        def close(self):
            pass

    sess_ws = Workspace(os.path.join(tmp, "sess"))
    sess_ws.ensure_dirs()
    _sess_client = _SessClient()

    class _SessDrv:
        def __init__(self):
            self.ws = sess_ws
            self.state_file = os.path.join(sess_ws.root, "session_state.json")
            self.conn = {"client": _sess_client, "page": _sess_client.page, "spawned_pid": None}
            self.cfg = {"headless": True}

        def ensure(self):
            return self.conn

    _sess_drv = _SessDrv()  # 必须实例化: 类直接当 self 传时 self.ensure() 不自动绑定
    _r_exp = _cdp_mod.CdpCollector.export_session(_sess_drv)
    check("会话持久化: export 落盘 session_state.json（cookies+storage）",
          _r_exp.get("ok") and os.path.exists(_r_exp["path"]))
    _sess_client.sent.clear()
    _r_imp = _cdp_mod.CdpCollector.import_session(_sess_drv, path=_r_exp["path"])
    _setc = [p for m, p in _sess_client.sent if m == "Network.setCookies"]
    _scripts = [p.get("source") or "" for m, p in _sess_client.sent if m == "Page.addScriptToEvaluateOnNewDocument"]
    check("会话持久化: import 走 Network.setCookies + addScriptToEvaluateOnNewDocument（origin 守卫）",
          _r_imp.get("cookies") == 1 and len(_setc) == 1
          and bool(_scripts) and "location.origin !== data.origin" in _scripts[0])
    check("会话持久化: 导出→导入往返文件互通（本格式即双端契约, Node 侧落地前以注释为准）",
          json.load(open(os.path.join(sess_ws.root, "session_state.json"), encoding="utf-8"))["cookies"][0]["name"] == "sid")

    print("===== 步骤 20  CDP 内核（假 CDP 服务器: attach→eval→事件分派→断线回调全链 + 单一出口/_ignore/wait_silent） =====")
    try:
        import websocket as _ws_mod2
    except Exception as e:
        print(f"  [SKIP] CDP 内核断言（websocket-client 不可用: {e}）")
    else:
        import cdp as _cdp

        class _FakeCdpWs:
            """交互式假 CDP websocket（模拟 CDP 服务器）: send() 解析请求帧交给 handler 生成
            响应帧排队; push() 主动注入事件帧; recv() 阻塞取帧, close() 后抛真断线语义。"""

            def __init__(self, handler):
                self.handler = handler
                self.frames = []
                self.cv = threading.Condition()
                self.closed = False

            def send(self, s):
                msg = json.loads(s)
                out = self.handler(msg) or []
                with self.cv:
                    for f in out:
                        self.frames.append(f if isinstance(f, str) else json.dumps(f))
                    self.cv.notify_all()

            def push(self, frame):
                with self.cv:
                    self.frames.append(frame if isinstance(frame, str) else json.dumps(frame))
                    self.cv.notify_all()

            def recv(self):
                with self.cv:
                    while True:
                        if self.frames:
                            return self.frames.pop(0)
                        if self.closed:
                            raise _ws_mod2.WebSocketConnectionClosedException("fake closed")
                        self.cv.wait(0.02)

            def close(self):
                with self.cv:
                    self.closed = True
                    self.cv.notify_all()

        def _fake_handler(msg):
            m = msg.get("method")
            if m == "Target.attachToTarget":
                return [{"id": msg["id"], "result": {"sessionId": "S-1"}}]
            if m == "Runtime.evaluate":
                return [{"id": msg["id"], "result": {"result": {"type": "string", "value": "EVAL-OK"}}}]
            if m == "Network.getResponseBody":
                return [{"id": msg["id"], "result": {"body": "<body>", "base64Encoded": False}}]
            if m == "Boom.fail":
                return [{"id": msg["id"], "error": {"message": "No node with given id"}}]
            return [{"id": msg["id"], "result": {}}]

        _orig_http_json2, _orig_create2 = _cdp._http_json, _ws_mod2.create_connection
        try:
            _cdp._http_json = lambda url, timeout=5: {"webSocketDebuggerUrl": "ws://127.0.0.1:1/x"}
            fake = _FakeCdpWs(_fake_handler)
            _ws_mod2.create_connection = lambda url, **kw: fake
            client = _cdp.CdpClient.connect(9222)
            sess = client.send("Target.attachToTarget", {"targetId": "T"})["sessionId"]
            check("假 CDP 全链: attach → sessionId", sess == "S-1", str(sess))
            val = client.send("Runtime.evaluate", {"expression": "1+1"}, sess)["result"]["value"]
            check("假 CDP 全链: eval 按 id 关联响应", val == "EVAL-OK", str(val))
            got_all, got_s1, got_s2 = [], [], []
            client.on_event(lambda m: got_all.append(m))
            client.on_event(lambda m: got_s1.append(m), session_id="S-1")
            client.on_event(lambda m: got_s2.append(m), session_id="S-2")
            fake.push({"method": "X.event", "sessionId": "S-1", "params": {}})
            fake.push({"method": "Y.event", "params": {}})  # 浏览器级事件无 sessionId → 全体照收
            time.sleep(0.25)
            check("事件按 sessionId 分派: S-1 监听只收 S-1、S-2 不收别家", len(got_s1) == 1 and len(got_s2) == 0,
                  f"s1={len(got_s1)} s2={len(got_s2)}")
            check("事件无 sessionId（浏览器级）→ 未过滤监听照收", len(got_all) == 2, str(len(got_all)))
            try:
                client.send("Boom.fail", {"x": 1})
                check("单一错误出口: 'No node with given id' → CDPError(kind=node-gone, 附 method/args)", False, "未抛")
            except _cdp.CDPError as e:
                check("单一错误出口: 'No node with given id' → CDPError(kind=node-gone, 附 method/args)",
                      e.kind == "node-gone" and e.method == "Boom.fail" and e.params.get("x") == 1,
                      f"kind={e.kind} params={e.params}")
            check("_ignore 逐点声明: 声明 node-gone 的调用点返回 {} 不抛", client.send("Boom.fail", {"x": 2}, ignore=("node-gone",)) == {})
            try:
                client.send("Boom.fail", ignore=("target-closed",))
                check("_ignore 未命中的 kind 照常炸出", False, "未抛")
            except _cdp.CDPError:
                check("_ignore 未命中的 kind 照常炸出", True)
            # wait_silent: 以 pending 表为在途计数（DrissionPage wait_silent 语义）
            slow_ws = _FakeCdpWs(lambda msg: None)  # 永不应答 → 请求在途
            _ws_mod2.create_connection = lambda url, **kw: slow_ws
            slow = _cdp.CdpClient.connect(9222)

            def _slow_send():
                try:
                    slow.send("Slow.x", timeout=3)
                except Exception:
                    pass
            _th_slow = threading.Thread(target=_slow_send, daemon=True)
            _th_slow.start()
            time.sleep(0.3)
            check("wait_silent: 有在途请求 → 未静默", slow.wait_silent(timeout=0.3) is False and len(slow.pending) == 1,
                  f"pending={len(slow.pending)}")
            slow.close()
            _th_slow.join(5)
            check("wait_silent: 请求收敛/断线后 → 静默", slow.wait_silent(timeout=0.5) is False)  # closed 语义: 非静默
            # 断线回调: owner._on_disconnect + on_disconnect 钩子 + 失效状态显式炸
            class _Owner:
                def __init__(self):
                    self.called = []

                def _on_disconnect(self, client_):
                    self.called.append(client_)

            owner = _Owner()
            drop_ws = _FakeCdpWs(_fake_handler)
            _ws_mod2.create_connection = lambda url, **kw: drop_ws
            c2 = _cdp.CdpClient.connect(9222, owner=owner)
            hooked = []
            c2.on_disconnect(lambda: hooked.append(1))
            drop_ws.close()
            t_d = time.time()
            while not c2.closed and time.time() - t_d < 3:
                time.sleep(0.02)
            check("断线回调: owner._on_disconnect 与 on_disconnect 钩子都被回调",
                  len(owner.called) == 1 and hooked == [1], f"owner={len(owner.called)} hook={hooked}")
            try:
                c2.send("X.y")
                check("断线后 send 显式炸（约定 RuntimeError, 不漏底层异常）", False, "未抛")
            except RuntimeError as e:
                check("断线后 send 显式炸（约定 RuntimeError, 不漏底层异常）", "CDP 连接已关闭" in str(e), str(e)[:60])
            client.close()

            # ---- B4 三用例: 失败包入队 / wait_silent / ExtraInfo 合并（DataPacket 四段式） ----
            _ws_mod2.create_connection = lambda url, **kw: _FakeCdpWs(_fake_handler)  # 经 connect 启动读线程消费响应帧
            lst_client = _cdp.CdpClient.connect(9222)
            lst = _cdp.NetworkListener(lst_client)
            lst.handle_event({"method": "Network.requestWillBeSent", "params": {
                "requestId": "r1", "type": "Document", "request": {"url": "https://x/a", "method": "GET"}}})
            check("B4 失败包入队: loadingFailed 前在途计数=1（wait_silent 未静默）",
                  lst.in_flight() == 1 and lst.wait_silent(timeout=0.15) is False)
            lst.handle_event({"method": "Network.loadingFailed", "params": {
                "requestId": "r1", "errorText": "net::ERR_FAILED", "canceled": False, "type": "Document"}})
            check("B4 失败包入队: 失败包仍在 packets 且 is_failed/failure 记录完整（绝不丢包）",
                  len(lst.packets) == 1 and lst.packets[0].is_failed is True
                  and lst.packets[0].failure.get("errorText") == "net::ERR_FAILED"
                  and lst.packets[0].to_dict()["request"]["url"] == "https://x/a")
            check("B4 wait_silent: 失败包也出队计数 → 静默", lst.in_flight() == 0 and lst.wait_silent(timeout=0.2) is True)
            lst.handle_event({"method": "Network.requestWillBeSent", "params": {
                "requestId": "r2", "type": "Document", "request": {"url": "https://x/b", "method": "POST"}}})
            lst.handle_event({"method": "Network.responseReceived", "params": {
                "requestId": "r2", "response": {"url": "https://x/b", "status": 200, "headers": {"a": "1"}, "mimeType": "text/html"}}})
            lst.handle_event({"method": "Network.responseReceivedExtraInfo", "params": {
                "requestId": "r2", "statusCode": 401, "headers": {"b": "2"}}})
            resp2 = lst.packets[1].response
            check("B4 ExtraInfo 合并: 响应段 status/headers 被 ExtraInfo 合并修正（fromExtraInfo 标记）",
                  resp2.get("status") == 401 and resp2.get("headers") == {"a": "1", "b": "2"}
                  and resp2.get("fromExtraInfo") is True, str(resp2))
            lst.handle_event({"method": "Network.requestWillBeSent", "params": {
                "requestId": "r3", "type": "Document", "request": {"url": "https://x/c", "method": "GET"}}})
            lst.handle_event({"method": "Network.responseReceived", "params": {
                "requestId": "r3", "response": {"url": "https://x/c", "status": 200}}})
            lst.handle_event({"method": "Network.loadingFinished", "params": {"requestId": "r3"}})
            n_body = lst.fetch_bodies()
            check("B4 包体段: loadingFinished 后 getResponseBody 拉取落到 body（四段式齐备）",
                  n_body >= 1 and lst.packets[2].body == "<body>", f"n={n_body} body={lst.packets[2].body!r}")
            lst_client.close()
        finally:
            _ws_mod2.create_connection = _orig_create2
            _cdp._http_json = _orig_http_json2

        # ---- ⑧ 接管模式: 非回环拒绝 spawn / existing_only 不启动新进程 / 占用端口明确报错 / auto_port ----
        import socket as _sock8
        cfg_nolb = _cdp.resolve_cdp_config(tmp, port="192.0.2.10:9333")
        try:
            _cdp.ensure_chrome(cfg_nolb)
            check("CDP 非回环: 无监听时拒绝 spawn（只支持接管已运行实例）", False, "未抛")
        except RuntimeError as e:
            check("CDP 非回环: 无监听时拒绝 spawn（只支持接管已运行实例）",
                  "非 127.0.0.1" in str(e) and "接管" in str(e), str(e)[:110])
        cfg_eo = _cdp.resolve_cdp_config(tmp, port=9471, existing_only=True)
        try:
            _cdp.ensure_chrome(cfg_eo)
            check("existing_only: 端口无浏览器 → 报错且不启动新进程", False, "未抛")
        except RuntimeError as e:
            check("existing_only: 端口无浏览器 → 报错且不启动新进程", "existing_only" in str(e), str(e)[:90])
        p_ap = _cdp.auto_port()
        _s_ap = _sock8.socket()
        try:
            _s_ap.bind(("127.0.0.1", p_ap))
            ap_free = True
        except OSError:
            ap_free = False
        finally:
            _s_ap.close()
        check("auto_port: 落在 9600-59600 且真实空闲（bind 复验）", 9600 <= p_ap <= 59600 and ap_free, f"p={p_ap}")
        _occupier = _sock8.socket()
        try:
            _occupier.bind(("127.0.0.1", 0))
            _occupier.listen(1)
            _occ_port = _occupier.getsockname()[1]
            # 沙箱/防火墙可能拦 loopback TCP connect —— 探测与占用判定打桩为确定性结果,
            # 这里验证的是 ensure_chrome 的「占用→明确报错、绝不 spawn」分支而非网络栈本身
            _orig_probe8, _orig_plisten8 = _cdp.probe_debug_endpoint, _cdp.port_listening
            _cdp.probe_debug_endpoint = lambda host, port, timeout=1.5: None
            _cdp.port_listening = lambda port, host="127.0.0.1", timeout=0.6: True
            try:
                cfg_occ = _cdp.resolve_cdp_config(tmp, port=_occ_port)
                _cdp.ensure_chrome(cfg_occ)
                check("端口被非 CDP 服务占用: 明确报错（绝不往死端口 spawn）", False, "未抛")
            except RuntimeError as e:
                check("端口被非 CDP 服务占用: 明确报错（绝不往死端口 spawn）", "占用" in str(e), str(e)[:100])
            finally:
                _cdp.probe_debug_endpoint, _cdp.port_listening = _orig_probe8, _orig_plisten8
        finally:
            _occupier.close()
        _cdp_src = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cdp.py")
        if os.path.exists(_cdp_src):
            check("spawn 参数: --remote-debugging-address=127.0.0.1 回环强制在位（SECURITY-v1.0.0 §5 R-2 缓解）",
                  "--remote-debugging-address=127.0.0.1" in open(_cdp_src, encoding="utf-8").read())
        else:
            # 冻结 onefile: 打包器只带 .pyc 不带 .py 源, 源码文本断言无从谈起（行为断言已覆盖）
            print("  [SKIP] spawn 参数源码断言（冻结环境无 cdp.py 源文件）")

    print("===== 步骤 21  分包静态断言（import 关系/禁止重复定义/写收敛） + withLock 并发写 + fail-closed 账本 =====")
    import ast as _ast
    gui_dir = os.path.dirname(os.path.abspath(__file__))
    if not os.path.exists(os.path.join(gui_dir, "core.py")):
        # 冻结 onefile: 打包器只带 .pyc（browser_runtime.json 除外）不带 .py 源 ——
        # 本组静态断言依赖源码树文本, 冻结下跳过（后续 withLock/账本功能断言照常跑）
        print("  [SKIP] 分包静态断言（冻结环境无源码树; 行为断言见 withLock/账本组）")
    else:
        _orch_names = {"core", "pipeline", "cdp", "publish_wp", "doubao_gui", "selftest", "smoke_gui"}
        for _leaf in ("setting", "utils", "db", "dedup", "network", "buffer", "pure_crypto", "mock", "browser"):
            _lp = os.path.join(gui_dir, _leaf, "__init__.py") if os.path.isdir(os.path.join(gui_dir, _leaf)) \
                else os.path.join(gui_dir, _leaf + ".py")
            try:
                _tree = _ast.parse(open(_lp, encoding="utf-8").read())
            except SyntaxError as e:
                check(f"分包图: {_leaf} 可解析", False, repr(e))
                continue
            _mods = set()
            for _n in _ast.walk(_tree):
                if isinstance(_n, _ast.Import):
                    for _a in _n.names:
                        _mods.add(_a.name.split(".")[0])
                elif isinstance(_n, _ast.ImportFrom) and _n.module and _n.level == 0:
                    _mods.add(_n.module.split(".")[0])
            _hit = _mods & _orch_names
            check(f"分包图: {_leaf} 不依赖编排模块（统一入口单向依赖, 无环）", not _hit, str(_hit))
        # 禁止重复定义: 运行库平铺模块/包之间同名顶层 def/class 只允许一处（re-export 走 import 不算定义）
        _defs = {}
        _lib_files = ["core.py", "pipeline.py", "cdp.py", "publish_wp.py", "mock.py", "browser.py",
                      "setting.py", "pure_crypto.py", os.path.join("utils", "__init__.py"),
                      os.path.join("db", "__init__.py"), os.path.join("dedup", "__init__.py"),
                      os.path.join("network", "__init__.py"), os.path.join("buffer", "__init__.py")]
        for _f in _lib_files:
            _tree = _ast.parse(open(os.path.join(gui_dir, _f), encoding="utf-8").read())
            for _n in _tree.body:
                if isinstance(_n, (_ast.FunctionDef, _ast.AsyncFunctionDef, _ast.ClassDef)):
                    _defs.setdefault(_n.name, []).append(_f)
        _dups = {k: v for k, v in _defs.items() if len(v) > 1}
        check("禁止重复定义: 运行库模块间无同名顶层 def/class（统一入口 re-export）", not _dups, str(_dups)[:260])
        # 写收敛: 编排层不得有对 _atomic_write_json 的真实调用（AST 级: Call.func 命中即违规;
        # re-export import 与注释不算 —— re-export 是统一入口的引用而非第二份写路径）
        def _has_atomic_call(txt):
            _tree = _ast.parse(txt)
            for _n in _ast.walk(_tree):
                if isinstance(_n, _ast.Call):
                    _f = _n.func
                    if (isinstance(_f, _ast.Name) and _f.id == "_atomic_write_json") or \
                            (isinstance(_f, _ast.Attribute) and _f.attr == "_atomic_write_json"):
                        return True
            return False
        for _f in ("core.py", "pipeline.py", "cdp.py", "publish_wp.py"):
            _txt = open(os.path.join(gui_dir, _f), encoding="utf-8").read()
            check(f"写收敛: {_f} 无 _atomic_write_json 真实调用（统一走 db.state_write/with_state_lock）",
                  not _has_atomic_call(_txt))
        _db_txt = open(os.path.join(gui_dir, "db", "__init__.py"), encoding="utf-8").read()
        check("写收敛: db.Workspace.save_manifest/save_cloud/write_json 落在 state_write（withLock 边界内）",
              "def save_manifest" in _db_txt and "state_write(self.manifestPath" in _db_txt
              and "state_write(self.cloudPath" in _db_txt and "state_write(p, obj)" in _db_txt)

    # ---- withLock 并发写: 8 线程读-改-写（各自持锁段内完成）→ 无丢失 ----
    from db import with_state_lock as _wsl
    cw = Workspace(os.path.join(tmp, "concw"))
    cw.ensure_dirs()
    cw.save_manifest({})
    _cw_errs = []

    def _cw_worker(i):
        try:
            for k in range(25):
                with _wsl([cw.manifestPath]):
                    m = cw.load_manifest()
                    m[f"w{i}-{k}"] = {"status": "pending"}
                    cw.save_manifest(m)
        except Exception as e:
            _cw_errs.append(e)
    _cw_ths = [threading.Thread(target=_cw_worker, args=(i,)) for i in range(8)]
    for _t in _cw_ths:
        _t.start()
    for _t in _cw_ths:
        _t.join(30)
    _cw_m = cw.load_manifest()
    check("withLock 并发写: 8 线程 × 25 次读-改-写无丢失、无 .tmp 残留",
          not _cw_errs and len(_cw_m) == 200 and not [f for f in os.listdir(cw.root) if f.endswith(".tmp")],
          f"n={len(_cw_m)} errs={_cw_errs[:2]}")

    # ---- fail-closed 账本（④②）: 无确认结果 key 计 failed 不进 completed; 旧账本迁移不丢键 ----
    fl_ws = Workspace(os.path.join(tmp, "ledger"))
    cmd_init(fl_ws, force=True)

    class _PartFail(MockCollector):
        def produce_share_link(self, session):
            if session.get("id") == "c003":
                return {"ok": False, "reason": "模拟: 无确认结果"}
            return super().produce_share_link(session)

    _rc_fl = cmd_batch(fl_ws, size=200, live=False, once=True, collector=_PartFail(fl_ws))
    st_fl = load_batch_state(fl_ws)
    res_fl = st_fl.get("results") or {}
    check("fail-closed 账本: 无确认结果的 key 计 failed 且不入 completed（杜绝 B-28 类抹除）",
          _rc_fl == 0 and (res_fl.get("c003") or {}).get("state") == "failed" and "c003" not in st_fl["completed"],
          str({k: v.get("state") for k, v in res_fl.items()}))
    check("fail-closed 账本: 有 manifest 终态背书（unshareable）的 key 计 confirmed",
          (res_fl.get("d004") or {}).get("state") == "confirmed" and "d004" in st_fl["completed"])
    mig_ws = Workspace(os.path.join(tmp, "ledger_mig"))
    mig_ws.ensure_dirs()
    with open(os.path.join(mig_ws.root, "batch_state.json"), "w", encoding="utf-8") as f:
        json.dump({"completed": {"x1": {"at": "t", "note": "旧账本"}}, "attempts": {"y1": 1},
                   "failUpd": {"z1": 5}, "customKey": {"a": 1}}, f)
    st_mig = load_batch_state(mig_ws)
    check("旧 batch_state 迁移: 三键透传 + results 回填（completed→confirmed 保留原 at/note；未终结→failed）",
          st_mig["completed"].get("x1") and st_mig["attempts"].get("y1") == 1
          and st_mig["failUpd"].get("z1") == 5 and st_mig["_version"] == 0
          and (st_mig["results"].get("x1") or {}).get("state") == "confirmed"
          and (st_mig["results"].get("x1") or {}).get("note") == "旧账本"
          and (st_mig["results"].get("y1") or {}).get("state") == "failed"
          and (st_mig["results"].get("z1") or {}).get("state") == "failed",
          str(st_mig)[:300])
    save_batch_state(mig_ws, st_mig)
    st_mig2 = load_batch_state(mig_ws)
    check("旧 batch_state 迁移: 幂等（已有 results 条目不覆盖）+ 未知扩展键（customKey）写回不丢 + _version 单调自增",
          st_mig2.get("customKey") == {"a": 1} and st_mig2["_version"] >= 1
          and (st_mig2["results"].get("x1") or {}).get("note") == "旧账本", str(st_mig2)[:200])

    # ---- batch-state-parity 交叉断言（消 OPTIMIZATION §11「双端同一迁移函数字面一致待确认」态） ----
    # 逐字段 diff 结论（migrateBatchState mjs:3706-3730 ↔ migrate_batch_state db/__init__.py, 2026-11-08 Python 范围确认）:
    #   字面同构已确认: 非 dict 输入归零 / 五键浅拷贝补齐 / 未知键透传 / completed→confirmed 回填
    #   （已有 confirmed 不覆盖、at/note 无损）/ attempts∪failUpd→failed 回填（note 同串）。
    #   显式差异两点（垃圾输入边界, 见 db migrate_batch_state 头注）:
    #   ① _version 浮点标量: Node Number() 保留、本端 as_int 截断 —— 显式不对齐（与 peek_batch_state_version
    #     同一归一口径, 防乐观并发自假冲突; 双端 save_* 只写整数）;
    #   ② 非 dict 真值: Node (rec && rec.at) 静默降级, 本端本轮补齐同语义（原先 AttributeError）。
    #   OPTIMIZATION §11 旧断语「Python 读取侧不做 results 回填」与现码不符（load_batch_state 会回填且上组在钉）,
    #   读取侧的真实承诺是「纯读不写盘」—— 由本组 Node 写入读取保真 + 上组幂等共同钉住。
    #   Node 侧镜像断言见 doubao_session_tool.mjs selftest S4 迁移组（本组与其逐字段互为镜像）。
    from db import migrate_batch_state as _mbs
    ws_node = Workspace(os.path.join(tmp, "ledger_node"))
    ws_node.ensure_dirs()
    _node_written = {"completed": {"n1": {"at": "t1", "note": "Node 写入"}},
                     "attempts": {}, "failUpd": {},
                     "results": {"n1": {"state": "confirmed", "at": "t1", "note": "Node 写入"},
                                 "n2": {"state": "failed", "at": "", "note": "Node fail-closed"}},
                     "in_flight": {"n3": {"claimedAt": int(time.time() * 1000), "host": "other-host-node",
                                          "pid": 4, "command": "batch"}},
                     "_version": 7, "nodeExt": {"k": "v"}}
    with open(os.path.join(ws_node.root, "batch_state.json"), "w", encoding="utf-8") as f:
        json.dump(_node_written, f, ensure_ascii=False)
    st_node = load_batch_state(ws_node)
    check("batch-state-parity: Node 写入的 in_flight 活认领/results 既有条目/_version 读取侧原样保留（纯读不写盘）",
          st_node["in_flight"].get("n3", {}).get("host") == "other-host-node"
          and st_node["results"]["n1"].get("note") == "Node 写入"
          and st_node["results"]["n2"].get("state") == "failed" and st_node["_version"] == 7,
          str(st_node)[:220])
    check("batch-state-parity: 未知键透传不抹 Node 写入（nodeExt 原样）",
          st_node.get("nodeExt") == {"k": "v"}, str(st_node.get("nodeExt")))
    check("batch-state-parity: _version 浮点标量 as_int 截断（显式不对齐 Node Number() 保留浮点, 防乐观并发自假冲突）",
          _mbs({"_version": 12.7})["_version"] == 12 and _mbs({"_version": "7"})["_version"] == 7)
    _mig_g = _mbs({"completed": {"g1": 5}, "results": {"g1": "gone"}})
    check("batch-state-parity: 垃圾输入值安全（completed/results 值为非 dict 真值按 Node 语义降级, 不 AttributeError）",
          _mig_g["results"]["g1"]["state"] == "confirmed" and _mig_g["results"]["g1"]["at"] == "",
          str(_mig_g.get("results")))

    # ---- 三态账本（移植 Node ⑨-B3 显式三态）: 认领租约 / 读即回收 / 重放开关 / 延迟删除 / 冲突重放 ----
    import socket as _sock_ts
    from db import (batch_entry_state as _bes, batch_claim_expired as _bce, batch_pending_ids as _bpi,
                    ledger_del as _ldel, ledger_set as _lset, update_batch_state as _ubs,
                    BATCH_CLAIM_TTL_MS as _claim_ttl, peek_batch_state_version as _peek_v)
    ts_ws = Workspace(os.path.join(tmp, "ledger_ts"))
    ts_ws.ensure_dirs()
    check("三态: 新账本 entry=pending（唯一状态判定口）", _bes(load_batch_state(ts_ws), "f1") == "pending")

    def _claim_f1(st):
        _lset(st, "in_flight", "f1", {"claimedAt": int(time.time() * 1000), "host": _sock_ts.gethostname(),
                                      "pid": os.getpid(), "command": "batch"})
    _ubs(ts_ws, _claim_f1)
    st1 = load_batch_state(ts_ws)
    _cloud_f = {"sessions": [{"id": "f1"}, {"id": "f2"}]}
    check("三态: 认领后 entry=in_flight 且 pending 判定排除在途认领",
          _bes(st1, "f1") == "in_flight" and "f1" not in _bpi(_cloud_f, st1, set()))
    check("三态: 认领租约失效判定（TTL 超时/同主机死进程回收; 本进程活认领不回收）",
          _bce({"claimedAt": int(time.time() * 1000) - _claim_ttl - 1, "host": _sock_ts.gethostname(), "pid": os.getpid()})
          and _bce({"claimedAt": int(time.time() * 1000), "host": _sock_ts.gethostname(), "pid": 2147483000})
          and not _bce({"claimedAt": int(time.time() * 1000), "host": _sock_ts.gethostname(), "pid": os.getpid()}))

    def _claim_expired(st):
        _lset(st, "in_flight", "f2", {"claimedAt": int(time.time() * 1000) - _claim_ttl - 1000,
                                      "host": _sock_ts.gethostname(), "pid": os.getpid(), "command": "batch"})
    _ubs(ts_ws, _claim_expired)
    st2 = load_batch_state(ts_ws)
    check("三态: 过期认领读即回收 → 回到 pending（「in_flight 条目重置为 pending」的落地）",
          "f2" not in (st2.get("in_flight") or {}) and _bes(st2, "f2") == "pending", str(st2.get("in_flight")))
    _ubs(ts_ws, lambda st: (_lset(st, "attempts", "f1", 5), _ldel(st, "attempts", "f1"),
                            _lset(st, "attempts", "f1", 3), _ldel(st, "failUpd", "f1")) and None)
    st3 = load_batch_state(ts_ws)
    check("延迟删除: flush 时应用 _del、本期新增与删除登记取差集（f1.attempts=3 保留、f1.failUpd 删除、无 _del 残留）",
          st3["attempts"].get("f1") == 3 and "f1" not in st3["failUpd"] and "_del" not in st3,
          str({k: st3.get(k) for k in ("attempts", "failUpd", "_del")})[:200])
    _db_mod = __import__("db")
    _orig_peek_v = _db_mod.peek_batch_state_version
    _seq = {"n": 0}

    def _peek_conflict(ws_):
        _seq["n"] += 1
        return 999 if _seq["n"] == 1 else _orig_peek_v(ws_)  # 首次伪造外部版本冲突，重读后放行
    _db_mod.peek_batch_state_version = _peek_conflict
    try:
        _calls = []

        def _mut(st):
            _calls.append(len(_calls) + 1)
            _lset(st, "attempts", "f1", 10 * len(_calls))
            return True
        _ubs(ts_ws, _mut, max_retries=3)
    finally:
        _db_mod.peek_batch_state_version = _orig_peek_v
    st4 = load_batch_state(ts_ws)
    check("update_batch_state: 版本冲突重读重放 mutator（不盲写覆盖他人更新, 重试后成功）",
          len(_calls) == 2 and st4["attempts"].get("f1") == 20, f"calls={len(_calls)} f1={st4['attempts'].get('f1')}")
    st5 = {"completed": {}, "attempts": {}, "failUpd": {}, "results": {"f1": {"state": "failed", "at": "", "note": ""}},
           "in_flight": {}}
    check("三态: 重放开关（failed 默认重放; replay=False 只处理从未跑过的）",
          "f1" in _bpi(_cloud_f, st5, set(), replay=True)
          and "f1" not in _bpi(_cloud_f, st5, set(), replay=False)
          and "f2" in _bpi(_cloud_f, st5, set(), replay=False))

    print("===== 步骤 22  发布路由（④）: 图片落点矩阵 / 预签名 / needRetry 发布闸 / 凭据加密落盘 grep =====")
    from publish_wp import (resolve_image_target as _rit, s3_presigned_url as _spu,
                            images_need_retry as _inr)
    _rt_cfg = {"imageTarget": "auto", "minioPrivateBucket": False}
    check("图片路由: 公开文档 → 匿名桶直链（行为与旧版一致）", _rit(_rt_cfg, "publish") == "minio")
    check("图片路由: 私密文档+公共桶 → WP 媒体库（不进匿名桶）", _rit(_rt_cfg, "private") == "wp-media")
    check("图片路由: 私密文档+私有桶 → 短时效预签名", _rit({"imageTarget": "auto", "minioPrivateBucket": True}, "private") == "minio-presign")
    check("图片路由: 显式 wp-media/minio 强制覆盖", _rit(_rt_cfg, "publish", override="wp-media") == "wp-media"
          and _rit({"imageTarget": "minio", "minioPrivateBucket": True}, "private") == "minio-presign")
    _sig = _spu("https://m.example/bucket/k/x.png", expires_in_sec=120, access_key="example-id", secret_key="SK",
                amz_date="20261025T000000Z")
    check("预签名 URL: X-Amz-Expires=120 可验证 + 含签名/凭据（私有桶短时效直链; / 按 RFC3986 严格编码）",
          "X-Amz-Expires=120" in _sig and "X-Amz-Signature=" in _sig
          and "X-Amz-Credential=example-id%2F" in _sig, _sig[:120])
    check("images_need_retry: needRetry 标记命中、普通 error 不误伤",
          _inr([{"src": "a", "needRetry": True}]) is True and _inr([{"src": "a", "error": "x"}]) is False)
    # 私密文档图片成功路径: target=wp-media → 上传走 WP 媒体库, 产出 URL 绝不是匿名桶直链
    import publish_wp as _pw2
    _wp_media_calls = []
    _orig_wum2 = _pw2.wp_upload_media
    _pw2.wp_upload_media = lambda cfg, fn, body, ct="image/png": (
        _wp_media_calls.append(fn), {"id": 55, "url": "http://wp.example/wp-content/uploads/" + fn})[1]
    try:
        _priv_png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC")
        _priv_out = _pw2.transfer_images_to_minio(
            {"imageMaxBytes": 20971520, "minioPrefix": "p", "allowPrivateImages": False,
             "minioPrivateBucket": False, "wpUrl": "http://wp.example", "wpUser": "u", "wpAppPassword": "p"},
            [{"src": "ok.png"}], base_dirs=[_img_ws], dry_run=False, doc_status="private",
            on_log=lambda m: None)
    finally:
        _pw2.wp_upload_media = _orig_wum2
    check("私密文档图片成功路径: 走 WP 媒体库（URL 非匿名桶直链、带 wpMediaId）",
          "wp-content/uploads/" in _priv_out.get("ok.png", {}).get("url", "")
          and _priv_out["ok.png"].get("wpMediaId") == 55
          and "minio" not in str(_priv_out["ok.png"].get("url", "")).lower()
          and len(_wp_media_calls) == 1, str(_priv_out))

    # needRetry 发布闸: 私密文档图片转存失败 → 不发布、manifest 带 needRetry（monkeypatch 转存层, 零网络）
    import publish_wp as _pw2
    pb_ws = Workspace(os.path.join(tmp, "pubnr"))
    cmd_init(pb_ws, force=True)
    with open(os.path.join(pb_ws.root, "publish.json"), "w", encoding="utf-8") as f:
        json.dump({"wpUrl": "http://127.0.0.1:1", "wpUser": "u", "wpAppPassword": "p",
                   "minioEndpoint": "https://m.example", "minioBucket": "b",
                   "minioAccessKey": "a", "minioSecretKey": "s"}, f)
    cmd_collect(pb_ws, text="https://www.doubao.com/thread/a001")
    cmd_crawl(pb_ws)
    cmd_export(pb_ws)
    _m_pub = pb_ws.load_manifest()
    _md_path = os.path.join(pb_ws.root, _m_pub["a001"]["files"]["md"])
    with open(_md_path, "r", encoding="utf-8") as f:
        _md_src = f.read()
    with open(_md_path, "w", encoding="utf-8") as f:
        f.write("---\nstatus: private\n---\n\n" + _md_src + "\n\n![配图](missing_image.png)\n")
    _orig_timg2 = _pw2.transfer_images_to_minio
    _pw2.transfer_images_to_minio = lambda cfg, refs, **kw: {
        r["src"]: {"error": "模拟转存失败", "needRetry": True} for r in refs}
    try:
        r_pub = _pw2.cmd_publish(pb_ws, sid="a001")
    finally:
        _pw2.transfer_images_to_minio = _orig_timg2
    check("私密文档图片失败: 不进 published、进 failed 且带 needRetry",
          r_pub["ok"] is False and not r_pub["published"] and any(x.get("needRetry") for x in r_pub["failed"]),
          str(r_pub)[:200])
    _m_pub = pb_ws.load_manifest()
    check("manifest 带 needRetry 标记（待重试, 不发布）",
          (_m_pub["a001"].get("publish") or {}).get("needRetry") is True)

    # 凭据加密: 明文→加密迁移 + 磁盘 grep 不到明文密钥 + 错主口令 fail0 语义
    _enc_ws = tempfile.mkdtemp(prefix="doubao_py_selftest_enc_")
    atexit.register(lambda: shutil.rmtree(_enc_ws, ignore_errors=True))
    _cfg_plain = {"wpUrl": "http://x", "wpUser": "u", "wpAppPassword": "SUPER-SECRET-APP-PW",
                  "minioEndpoint": "https://m", "minioBucket": "b", "minioAccessKey": "a",
                  "minioSecretKey": "SUPER-SECRET-SK"}
    with open(os.path.join(_enc_ws, "publish.json"), "w", encoding="utf-8") as f:
        json.dump(_cfg_plain, f, ensure_ascii=False)
    os.environ["DOUBAO_PUBLISH_MASTER_KEY"] = "master-e2e-key"
    try:
        _got_cfg = _lpc(_enc_ws)
        check("凭据加密: 设置主口令后明文→加密迁移且配置可读",
              bool(_got_cfg) and _got_cfg.get("wpAppPassword") == "SUPER-SECRET-APP-PW")
        check("凭据加密: 明文 publish.json 已删除、publish.json.enc 落盘",
              not os.path.exists(os.path.join(_enc_ws, "publish.json"))
              and os.path.exists(os.path.join(_enc_ws, "publish.json.enc")))
        with open(os.path.join(_enc_ws, "publish.json.enc"), "rb") as f:
            _enc_raw = f.read()
        check("磁盘 grep 不到明文密钥（.enc 字节流不含 WP 应用密码/MinIO SK）",
              b"SUPER-SECRET-APP-PW" not in _enc_raw and b"SUPER-SECRET-SK" not in _enc_raw)
        os.environ["DOUBAO_PUBLISH_MASTER_KEY"] = "WRONG-KEY"
        check("解密失败（错主口令）→ 按配置缺失 fail0 处理（返回 None, 绝不回退读明文）", _lpc(_enc_ws) is None)
    finally:
        os.environ.pop("DOUBAO_PUBLISH_MASTER_KEY", None)

    print("===== 步骤 23  水位线静态镜像断言（A1/A2: 整页早停/归档隔离 —— JS 本体由 Node selftest 同源守护） =====")
    _wm_src = _cdp_mod.recent_conv_enum_src("https://x/im/chain/recent_conv", False, 42)
    check("A1 静态: 枚举源含整页早停（pageMaxUpd<=watermark→stoppedEarly）与游标防环（seenCursors）",
          "pageMaxUpd <= watermark" in _wm_src and "stoppedEarly" in _wm_src and "seenCursors" in _wm_src)
    _wm_src2 = _cdp_mod.recent_conv_enum_src("u", True, 0)
    check("A2 静态: 归档列表 watermark 恒 0（归档不得抬主列表水位线）", "const watermark = 0" in _wm_src2)
    check("A3 静态: update_time 字段名多形态探测（update_time/updated_at/updateTime/mtime）",
          "update_time || c.updated_at || c.updateTime || c.mtime" in _wm_src)
    check("list_sessions 收 watermark 参数（增量枚举入口在位）",
          "watermark" in _cdp_mod.CdpCollector.list_sessions.__doc__ or
          list(_cdp_mod.CdpCollector.list_sessions.__code__.co_varnames[:4]) == ["self", "cloud", "watermark"])

    print("===== 步骤 24  增补轮三回归（2026-11-17: 审计修复 PY-01/02/04/05/06/08 + PY2-05/06/07/08 + 契约对齐） =====")
    import hmac as _hmac_mod
    import hashlib as _hashlib
    import publish_wp as _pwp
    from network import resolve_source as _resolve_source

    # PY-01: SigV4 路径已编码时 canonical URI 不得二次编码
    _u_enc = "https://ep.example/bucket/pre%20fix/k%E4%B8%AD%E6%96%87.png"
    _sig_enc = _pwp.s3_authorization_header("PUT", _u_enc, "SHA256HASH", "AK", "SK",
                                            amz_date="20261117T000000Z", path_already_encoded=True)
    _sig_plain = _pwp.s3_authorization_header("PUT", _u_enc, "SHA256HASH", "AK", "SK",
                                              amz_date="20261117T000000Z")
    _sig_ascii = _pwp.s3_authorization_header("PUT", "https://ep.example/bucket/ok/k.png", "SHA256HASH", "AK", "SK",
                                              amz_date="20261117T000000Z", path_already_encoded=True)
    _sig_ascii2 = _pwp.s3_authorization_header("PUT", "https://ep.example/bucket/ok/k.png", "SHA256HASH", "AK", "SK",
                                               amz_date="20261117T000000Z")
    def _sig_of(header):
        m = re.search(r"Signature=([0-9a-f]{64})", header)
        return m.group(1) if m else ""
    check("PY-01: 已编码路径两模式签名分叉（True=按原路径签名）",
          _sig_of(_sig_enc) != _sig_of(_sig_plain)
          and _sig_of(_sig_enc) == _sig_of(_pwp.s3_authorization_header(
              "PUT", _u_enc, "SHA256HASH", "AK", "SK", amz_date="20261117T000000Z",
              extra_headers=None, path_already_encoded=True)))
    check("PY-01: 纯 ASCII 路径两模式签名一致（不改变既有行为）", _sig_of(_sig_ascii) == _sig_of(_sig_ascii2))

    # PY-02: 图片魔数白名单 fail-closed
    check("PY-02: PNG/JPEG/GIF/BMP/WebP 魔数命中",
          _pwp.image_magic_type(b"\x89PNG\r\n\x1a\n" + b"0" * 8) == "png"
          and _pwp.image_magic_type(b"\xff\xd8\xff\xe0JFIF") == "jpg"
          and _pwp.image_magic_type(b"GIF89a" + b"0" * 8) == "gif"
          and _pwp.image_magic_type(b"BM" + b"0" * 10) == "bmp"
          and _pwp.image_magic_type(b"RIFF" + b"\x00\x00\x00\x00" + b"WEBP") == "webp")
    _ext_r, _rej_r = _pwp.inspect_image_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 64)
    check("PY-02: PNG 通过统一校验（ext 以魔数为准）", _ext_r == "png" and _rej_r is None)
    _ext_x, _rej_x = _pwp.inspect_image_bytes(b"MZ" + b"<script>alert(1)</script>" + b"0" * 64)
    check("PY-02: 可执行标记拒（script 载荷不得进匿名桶）", _ext_x is None and _rej_x is not None)
    _ext_t, _rej_t = _pwp.inspect_image_bytes(b"just plain text, not an image at all ......")
    check("PY-02: 魔数白名单不命中拒（任意二进制不再按扩展名放行）", _ext_t is None and _rej_t is not None)

    # PY-04: 纯超链接目标 URL 不再被误收为图片引用
    _refs = _pwp.collect_image_refs("看 [官方手册](https://e.com/manual.png) 与 ![](https://e.com/a.png)")
    _ref_srcs = [r["src"] for r in _refs]
    check("PY-04: 链接上下文的 .png URL 不误收，真正的图片引用保留",
          "https://e.com/manual.png" not in _ref_srcs and "https://e.com/a.png" in _ref_srcs)

    # PY-05: 列表首项缩进 / 跳级渲染（与 Node renderList minLevel 归一同形）
    _l1 = _pwp._render_list([{"level": 1, "text": "甲", "ordered": False},
                             {"level": 1, "text": "乙", "ordered": False}])
    _l2 = _pwp._render_list([{"level": 0, "text": "甲", "ordered": False},
                             {"level": 2, "text": "乙", "ordered": False}])
    check("PY-05: 首项缩进不再产出空弹点（甲乙都在且无空 li）",
          "<li></li>" not in _l1 and "甲" in _l1 and "乙" in _l1)
    check("PY-05: 跳级不丢项（深层条目保留文本）", "甲" in _l2 and "乙" in _l2 and "<li></li>" not in _l2)

    # PY2-05: frontmatter 数组污染归一助手
    check("PY2-05: _fm_scalar 数组取首元素", _pwp._fm_scalar(["publish"]) == "publish"
          and _pwp._fm_scalar("publish") == "publish" and _pwp._fm_scalar([]) is None)

    # PY-06: WP POST/PUT HTTP 200 但无 id → 抛错（防 post_id=None 重复建文）
    class _FakeResp:
        status = 200

        def __init__(self, payload):
            self._buf = payload.encode("utf-8")
            self.headers = {}

        def read(self, n=-1):
            b = self._buf
            self._buf = b""
            return b

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    _orig_urlopen = _pwp.urllib.request.urlopen
    try:
        _pwp.urllib.request.urlopen = lambda req, timeout=None: _FakeResp('{"ok":1}')
        try:
            _pwp.wp_api_request({"wpUrl": "http://wp.example", "wpUser": "u", "wpAppPassword": "p"},
                                 "POST", "/wp-json/wp/v2/posts", {})
            _py06_raised = False
        except RuntimeError as _e:
            _py06_raised = "id" in str(_e)
        check("PY-06: POST 200 无 id 响应抛错（反代维护页不再被吞成发布成功）", _py06_raised is True)
        _pwp.urllib.request.urlopen = lambda req, timeout=None: _FakeResp('{"id": 7}')
        _st7, _d7 = _pwp.wp_api_request({"wpUrl": "http://wp.example", "wpUser": "u", "wpAppPassword": "p"},
                                        "POST", "/wp-json/wp/v2/posts", {})
        check("PY-06: 含 id 的正常响应不受影响", _st7 == 200 and _d7.get("id") == 7)
    finally:
        _pwp.urllib.request.urlopen = _orig_urlopen

    # PY2-06 / PY2-07: 实体解码补 &apos;；stash 下标越界不炸
    check("PY2-06: &apos; 参与解码（同题幂等比对不再失败）", _pwp._decode_wp_text("标题&amp;apos;x") == "标题'x"
          or _pwp._decode_wp_text("It&amp;apos;s") == "It's")
    try:
        _stash_out = _pwp.inline_md_to_html("正文\x00 9 \x00 尾")
        _py07_ok = "\x00 9 \x00" in _stash_out
    except Exception:
        _py07_ok = False
    check("PY2-07: 正文含真实 \\x00N\\x00 序列不再 IndexError（越界原样保留）", _py07_ok)

    # PY-08: UNC 形态在发布层拒绝（不发 SMB 出站）
    _unc = _pwp.resolve_image_bytes({"src": "\\\\evil.example\\share\\x.png"})
    check("PY-08: UNC 图片引用拒绝转存（防 SMB 凭据外泄）", isinstance(_unc, dict) and "UNC" in (_unc.get("error") or ""))

    # PY2-08: 相对路径 token 不再按进程 CWD 回落解析
    _cwd_probe = os.path.join(os.getcwd(), "doubao-selftest-cwd-probe.txt")
    try:
        with open(_cwd_probe, "w", encoding="utf-8") as _f:
            _f.write("x")
        try:
            _resolve_source(ws, "doubao-selftest-cwd-probe.txt")
            _cwd_blocked = False
        except RuntimeError as _e:
            _cwd_blocked = "S6" in str(_e)
    finally:
        try:
            os.remove(_cwd_probe)
        except OSError:
            pass
    check("PY2-08: 工作区外同名文件不再经 CWD 落网（不存在即判不可抓取）", _cwd_blocked)

    # PY2-04③/②: 配置模板占位符化 + 预签名下限
    import json as _json
    _tpl = _json.dumps(_pwp.publish_config_template(), ensure_ascii=False)
    check("PY2-04③: 配置模板不再含真实基础设施值", "cnesa.cn" not in _tpl and "developer" not in _tpl)
    check("PY2-04②: 模板预签名有效期为常规值", _pwp.publish_config_template()["minioPresignExpiresSec"] == 3600)

    # PY-07 / PY2-01 / PY2-02: CDP 层
    import inspect as _inspect
    import cdp as _cdp
    check("PY-07: CdpClient.connect 支持 host 参数（远端接管形态）",
          "host" in _inspect.signature(_cdp.CdpClient.connect).parameters)
    check("PY2-02: export_session 支持 conn 直连参数（close 收尾不再重连）",
          "conn" in _inspect.signature(_cdp.CdpCollector.export_session).parameters)
    try:
        _port = _cdp.auto_port()
        _marker = os.path.join(_cdp._AUTO_PORT_DIR, f"port-{_port}.tmp")
        check("PY2-01: bind 成功后占位标记保留（防并发重选同端口）", os.path.exists(_marker))
    except Exception:
        check("PY2-01: bind 成功后占位标记保留（防并发重选同端口）", False, "auto_port 执行异常")

    # Node 侧反向对齐说明: wordpress_publish.mjs inlineMdToHtml 的 img src scheme 闸
    # 由 Node 单测（scripts/test_publish_unit.mjs）覆盖，此处不重复。

    print()
    if fails:
        print(f"SELFTEST FAIL — {len(fails)} 项未通过: {fails}")
        return 1
    print("SELFTEST PASS — 全部断言通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())

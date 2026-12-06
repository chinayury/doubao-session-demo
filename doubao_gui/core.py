# -*- coding: utf-8 -*-
"""core.py —— 豆包会话工具 Python 版核心层:解析 / 渲染 / 六层流水线（调度/重试/失败处理）。

分包布局（① 借鉴 feapder 拆包边界, 与 Node 版 doubao_session_tool.mjs 数据格式完全兼容:
  manifest.json / cloud_sessions.json / links.txt / batch_state.json / accounts.json
可直接复用 Node 版工作区(含登录 profile 与历史数据)）:

  setting.py  单一默认配置（类级覆写）
  utils/      log/sleep/rand/文件名/HTML 转义/宽松数值/JSON 深解
  dedup/      采集清单指纹与过滤器（extract_session_id/normalize_link/read_links）
  db/         状态文件存取抽象（Workspace/registry/sync_state/batch_state/账号租约 + withLock 写边界）
  network/    请求/响应/链接选择器（fetch 家族/safe_href）
  buffer/     清单链接队列与 flush（LinksBuffer）
  core(本模块) 解析/渲染/调度编排（cmd_crawl/export/verify/delete/report/打包）

本模块同时把分包内既有公开名 re-export（兼容历史调用点 `from core import X`;
re-export 是统一入口的引用而非第二份定义 —— 禁止重复定义由 selftest 静态断言守护）。
"""
import hashlib
import json
import os
import re
import time
import zipfile
from datetime import datetime

# ---- 分包统一入口（re-export 兼容历史 `from core import X` 调用点） ----
from setting import (TOOL_NAME, TOOL_VERSION, STATUS_LABELS, settings,
                     BLOCK_TEXT, BLOCK_THINKING, BLOCK_SEARCH, BLOCK_LINK, BLOCK_FILE,
                     BLOCK_PAYLOAD_KEYS, DOUBAO_URL, DEFAULT_CDP_PORT)
from utils import (log, sleep, rand, now_str, safe_filename, html_unescape, html_escape,
                   deep_json_loads, dig, text_of, num_or_none as _num_or_none, as_int as _as_int)
from dedup import (LINKS_HEADER, LINKS_TEXT, SAMPLE_LINK_NAMES, read_links, normalize_link,
                   extract_session_id)
from network import default_fetch, try_fetch, resolve_source, safe_href
from db import (_WS_IO_LOCK, _atomic_write_json, with_state_lock, state_write, Workspace,
                new_record, cloud_find, cloud_upsert, SYNC_STATE_FILE, load_sync_state,
                save_sync_state, max_update_time, ACCOUNT_LOCK_FILE, ACCOUNT_LOCK_DEFAULT_TTL,
                acquire_account_lease, release_account_lease, ACCOUNTS_FILE, ACCOUNTS_DIR,
                DEFAULT_ACCOUNT_ID, ACCOUNT_ID_RE, default_registry, load_registry,
                save_registry, account_workspace, BATCH_STATE_FILE, load_batch_state,
                save_batch_state)


# ================= 解析层：JSON 锚点 → 多层试解 → block_type 分派 =================

class ParseError(Exception):
    pass


SNAPSHOT_RE = re.compile(r'"message_snapshot"\s*:\s*("(?:\\.|[^"\\])*")')


def unescape_js_escapes(s):
    def repl(m):
        g = m.group(1)
        if g == "n":
            return "\n"
        if g == "r":
            return "\r"
        if g == "t":
            return "\t"
        if g[0] in ("u", "x"):
            try:
                code = int(g[1:], 16)
            except ValueError:
                return m.group(0)
            return chr(code) if code > 0 else m.group(0)
        return g

    return re.sub(r"\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)", repl, str(s))


def match_balanced_brace(text, start):
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i + 1
    return -1


def extract_snapshot_json(page_html):
    legacy = SNAPSHOT_RE.search(page_html)
    if legacy:
        return legacy.group(1)
    anchor = "message_snapshot"
    text = html_unescape(page_html)
    for depth in range(5):
        if depth > 0:
            text = unescape_js_escapes(text)
        frm = 0
        while True:
            k = text.find(anchor, frm)
            if k < 0:
                break
            frm = k + len(anchor)
            start = text.find("{", frm)
            if start < 0:
                continue
            end = match_balanced_brace(text, start)
            if end < 0:
                continue
            candidate = text[start:end]
            try:
                obj = json.loads(candidate)
                if isinstance(obj, dict) and isinstance(obj.get("message_list"), list):
                    return candidate
            except Exception:
                pass
    raise ParseError("未找到可解析的 message_snapshot（页面可能被截断或结构变更）")


def extract_share_name(page_html):
    text = html_unescape(page_html)
    for depth in range(5):
        if depth > 0:
            text = unescape_js_escapes(text)
        m = re.search(r'"share_name"\s*:\s*"((?:[^"\\]|\\.)*?)"\s*[,}]', text)
        if m:
            v = unescape_js_escapes(m.group(1)).strip()
            if v and "\\" not in v:
                return v
    return ""


def extract_conversation_id(page_html, share_token=""):
    text = html_unescape(page_html)
    for depth in range(5):
        if depth > 0:
            text = unescape_js_escapes(text)
        for m in re.finditer(r'"conversation_id"\s*:\s*"(\d{6,})"\s*,\s*"share_id"\s*:\s*"([^"]*)"', text):
            if not share_token or m.group(2) == share_token:
                return m.group(1)
        uniq = list(dict.fromkeys(m.group(1) for m in re.finditer(r'"conversation_id"\s*:\s*"?(\d{6,})"?', text)))
        if len(uniq) == 1:
            return uniq[0]
        if len(uniq) > 1:
            return None
    return None


def normalize_blocks(msg):
    raw = msg.get("content_block") if isinstance(msg.get("content_block"), list) else (
        msg.get("blocks") if isinstance(msg.get("blocks"), list) else [])
    out = []
    for b in raw:
        if isinstance(b, dict) and isinstance(b.get("content"), dict):
            merged = dict(b)
            merged.update(b["content"])
            b = merged
        if isinstance(b, dict) and any(b.get(k) for k in BLOCK_PAYLOAD_KEYS):
            out.append(b)
    return out


def parse_thread_page(page_html):
    raw = extract_snapshot_json(page_html)
    try:
        snapshot = deep_json_loads(json.loads(raw))
    except Exception as e:
        raise ParseError(f"message_snapshot JSON 解析失败: {e}")
    if not isinstance(snapshot, dict) or not isinstance(snapshot.get("message_list"), list):
        raise ParseError("message_snapshot 结构异常：缺少 message_list")
    title = str(snapshot.get("title") or "").strip() or extract_share_name(page_html)
    # user_type 宽松解析（与 Node Number() 语义一致）: 直接 int() 会在 "1.0"/"abc" 上抛
    # ValueError 击穿整条消息列表；同时容忍 message_list 里混入非 dict 项。
    messages = []
    for i, m in enumerate(snapshot["message_list"]):
        v = _num_or_none(m.get("user_type")) if isinstance(m, dict) else None
        messages.append({
            "index": i,
            "role": "user" if v == 1 else "ai",
            "blocks": normalize_blocks(m) if isinstance(m, dict) else [],
        })
    return {"title": title, "messages": messages}


def block_view(block):
    bt = block.get("block_type") if isinstance(block, dict) else None
    if bt == BLOCK_TEXT:
        return ("text", html_unescape(text_of(dig(block, "text_block", "text"))))
    if bt == BLOCK_THINKING:
        tk = dig(block, "thinking_block") or {}
        txt = text_of(tk.get("text")) or text_of(tk.get("finish_title")) or text_of(tk.get("streaming_title"))
        return ("thinking", html_unescape(txt))
    if bt == BLOCK_SEARCH:
        items = dig(block, "search_block", "search_results") or []
        refs = [{
            "title": html_unescape(str(i.get("title") or "")).strip(),
            "url": str(i.get("url") or "").strip(),
            "snippet": html_unescape(str(i.get("snippet") or "")).strip(),
        } for i in items if isinstance(i, dict)]
        return ("search", refs)
    if bt == BLOCK_LINK:
        items = dig(block, "link_reader_block", "results") or []
        refs = [{
            "title": html_unescape(str(i.get("title") or "")).strip(),
            "url": str(i.get("url") or "").strip(),
        } for i in items if isinstance(i, dict)]
        return ("link", refs)
    if bt == BLOCK_FILE:
        ops = dig(block, "file_operation_block", "operations")
        if isinstance(ops, list):
            lines = [f"{i.get('action') or '操作'} · {i.get('file_name') or ''}".rstrip(" ·") for i in ops if isinstance(i, dict)]
            return ("file", lines)
        fo = dig(block, "file_operation_block") or {}
        line = text_of(dig(fo, "header", "summary")) or text_of(dig(fo, "display_content", "operation"))
        return ("file", [line] if line else [])
    return ("unknown", {"block_type": bt, "raw": json.dumps(block, ensure_ascii=False)[:300]})


# ================= 渲染层：HTML（内联 CSS 单文件）+ MD =================

def blocks_to_html(views):
    parts = []
    for kind, payload in views:
        if kind == "text":
            parts.append(f'<div class="text">{html_escape(payload)}</div>')
        elif kind == "thinking":
            parts.append(f'<details><summary>💭 思考过程</summary><div class="think">{html_escape(payload)}</div></details>')
        elif kind in ("search", "link"):
            head = "🔍 联网搜索" if kind == "search" else "📖 读网页"
            if not payload:
                parts.append(f'<div class="refs">{head}：（无结果）</div>')
                continue
            lis = ""
            for it in payload:
                t = html_escape(it.get("title") or it.get("url") or "")
                sn = (" — " + html_escape(it["snippet"])) if it.get("snippet") else ""
                href = safe_href(it.get("url"))
                if href:
                    lis += f'<li><a href="{html_escape(href)}" target="_blank" rel="noreferrer">{t}</a>{sn}</li>'
                else:
                    lis += f"<li><span>{t}</span>{sn}</li>"
            parts.append(f'<div class="refs">{head}：<ul>{lis}</ul></div>')
        elif kind == "file":
            parts.append('<div class="refs">📎 文件操作：' + ("<br>".join(html_escape(s) for s in payload) or "（无）") + "</div>")
        else:
            parts.append(f'<div class="refs">⚠️ 未支持的块类型 {html_escape(str(payload.get("block_type")))}：<code>{html_escape(payload.get("raw"))}</code></div>')
    return "\n".join(parts)


def message_to_html(m):
    inner = blocks_to_html([block_view(b) for b in m["blocks"]])
    cls = "user" if m["role"] == "user" else "ai"
    label = "用户" if m["role"] == "user" else "豆包 AI"
    return f'<div class="msg {cls}"><div class="bubble"><div class="role">{label}</div>{inner}</div></div>'


def render_html(title, messages, source_url, exported_at):
    body = "\n".join(message_to_html(m) for m in messages)
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html_escape(title)}</title>
<style>
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; background: #f2f3f5; color: #1f2329;
         font: 15px/1.7 "Microsoft YaHei", "PingFang SC", system-ui, sans-serif; }}
  .wrap {{ max-width: 860px; margin: 0 auto; padding: 28px 16px 56px; }}
  header.session {{ background: #fff; border: 1px solid #e5e6eb; border-radius: 12px; padding: 18px 22px; margin-bottom: 18px; }}
  header.session h1 {{ margin: 0 0 6px; font-size: 20px; }}
  header.session .meta {{ color: #86909c; font-size: 13px; }}
  .msg {{ display: flex; margin: 14px 0; }}
  .msg.user {{ justify-content: flex-end; }}
  .bubble {{ max-width: 80%; padding: 12px 16px; border-radius: 12px; }}
  .msg.user .bubble {{ background: #4e6ef2; color: #fff; border-top-right-radius: 4px; }}
  .msg.ai .bubble {{ background: #fff; border: 1px solid #e5e6eb; border-top-left-radius: 4px; }}
  .role {{ font-size: 12px; color: #86909c; margin-bottom: 6px; }}
  .msg.user .role {{ color: rgba(255,255,255,.75); }}
  .text {{ white-space: pre-wrap; word-break: break-word; }}
  details {{ margin: 0 0 10px; padding: 8px 12px; background: #f7f8fa; border-radius: 8px; font-size: 13px; color: #4e5969; }}
  details summary {{ cursor: pointer; font-weight: 600; }}
  details .think {{ white-space: pre-wrap; margin-top: 6px; }}
  .refs {{ margin-top: 10px; padding-top: 8px; border-top: 1px dashed #e5e6eb; font-size: 13px; color: #4e5969; }}
  .refs ul {{ margin: 6px 0 0; padding-left: 18px; }}
  .refs a {{ color: #4e6ef2; text-decoration: none; }}
  .foot {{ margin-top: 28px; text-align: center; color: #86909c; font-size: 12px; }}
</style>
</head>
<body>
<div class="wrap">
  <header class="session">
    <h1>{html_escape(title)}</h1>
    <div class="meta">来源：{html_escape(source_url)} · 消息数：{len(messages)} · 导出时间：{html_escape(exported_at)}</div>
  </header>
{body}
  <div class="foot">{TOOL_NAME} v{TOOL_VERSION} · 本地单文件存档 · 离线可读</div>
</div>
</body>
</html>
"""


def blocks_to_md(views):
    out = []
    for kind, payload in views:
        if kind == "text":
            out.append(payload)
        elif kind == "thinking":
            for ln in payload.splitlines():
                out.append(f"> 💭 {ln}")
        elif kind == "search":
            out.append("**联网搜索**：")
            if payload:
                for it in payload:
                    href = safe_href(it.get("url"))
                    title = it.get("title") or it.get("url") or ""
                    sn = (" — " + it["snippet"]) if it.get("snippet") else ""
                    # 与 HTML 侧同策略: 非 http(s) 的 url 不渲染成 md 链接，降级为纯文本标题
                    out.append(f"- [{title}]({href}){sn}" if href else f"- {title}{sn}")
            else:
                out.append("- （无结果）")
        elif kind == "link":
            out.append("**读网页**：")
            for it in payload:
                href = safe_href(it.get("url"))
                title = it.get("title") or it.get("url") or ""
                out.append(f"- [{title}]({href})" if href else f"- {title}")
        elif kind == "file":
            out.append("**文件操作**：")
            for op in payload:
                out.append(f"- {op}")
        else:
            out.append(f"> ⚠️ 未支持的块类型：{payload.get('block_type')}（原始片段：{payload.get('raw')}）")
    return "\n\n".join(out)


def render_md(title, messages, source_url, exported_at):
    L = [f"# {title}", "", f"> 来源：{source_url}",
         f"> 消息数：{len(messages)} · 导出时间：{exported_at} · 生成：{TOOL_NAME} v{TOOL_VERSION}", ""]
    for i, m in enumerate(messages):
        who = "👤 用户" if m["role"] == "user" else "🤖 豆包 AI"
        L.append(f"## {i + 1}. {who}")
        L.append("")
        L.append(blocks_to_md([block_view(b) for b in m["blocks"]]))
        L.extend(["", "---", ""])
    return re.sub(r"\n+$", "\n", "\n".join(L))


# ================= 采集层（调度/重试/失败处理; 抓取本体在 network 包） =================

def cmd_crawl(ws, retries=None, fetcher=None):
    links = read_links(ws.linksPath)
    if not links:
        log.error("采集清单为空：先执行 init 或 collect")
        return 1
    retries = settings.CRAWL_RETRIES if retries is None else retries
    manifest = ws.load_manifest()
    ok = fail = skip = dup = 0  # 增补轮十九 B2: 清单内重复条目（同一会话不同写法的分享链接）
    seen_sids = set()
    for url in links:
        sid = extract_session_id(url)
        if sid in seen_sids:  # 同一 sid 只跑一次
            dup += 1
            continue
        seen_sids.add(sid)
        rec = manifest.get(sid)
        if rec:
            if rec.get("status") in ("crawled", "exported", "verified", "deleted"):
                skip += 1
                continue
            if rec.get("status") == "failed" and rec.get("raw_path"):
                skip += 1
                continue
        rec = rec or new_record(sid, url)
        manifest[sid] = rec
        try:
            content, attempts = try_fetch(resolve_source(ws, url), retries=retries, fetcher=fetcher,
                                          on_event=lambda a, e: log.warn(f"  [{sid}] 第 {a}/{retries} 次获取失败: {e}"))
            with open(os.path.join(ws.rawDir, f"{sid}.html"), "w", encoding="utf-8", newline="\n") as f:
                f.write(content)
            rec["status"] = "crawled"
            rec["raw_path"] = f"raw/{sid}.html"
            cid = extract_conversation_id(content, sid)
            if cid:
                rec["conversation_id"] = cid
            rec["fetch_attempts"] += attempts
            rec["last_error"] = None
            rec["url"] = url
            rec["updated_at"] = now_str()
            ok += 1
            log.info(f"[{sid}] 抓取成功（第 {attempts} 次尝试）→ {rec['raw_path']}")
        except Exception as e:
            rec["status"] = "failed"
            rec["last_error"] = str(e)
            # 增补轮七 B1: 记真实尝试数（确定性失败=1，与 Node cmdCrawl 对齐）
            rec["fetch_attempts"] += getattr(e, "fetch_attempts", None) or retries
            rec["updated_at"] = now_str()
            fail += 1
            log.error(f"[{sid}] {e}（已登记失败队列）")
    ws.save_manifest(manifest)
    _prune_dir(ws.rawDir, settings.KEEP_RAW, r"\.html$", "raw")  # 增补轮十二: 爬取原文保留策略
    log.info(f"爬取完成：成功 {ok}，失败 {fail}，跳过(已完成) {skip}" + (f"，重复条目 {dup}（同会话只跑一次）" if dup else ""))
    if fail:
        log.info("失败会话已登记 manifest，重跑 crawl/export 即自动重试（幂等）")
    return 0


def _prune_dir(dir_path, keep, pattern, label):
    """增补轮十二: 目录保留策略（与 Node pruneRawDir/pruneDownloads 同构, 借鉴 restic forget --keep-last）。
    按 mtime 新→旧保留 keep 个匹配文件、超出删除; keep<=0 表示不限（默认, 与历史行为兼容）。
    不匹配 pattern 的文件一律不动; 目录不存在/枚举失败静默跳过。"""
    if not keep or keep < 1:
        return
    files = []
    try:
        for name in os.listdir(dir_path):
            fp = os.path.join(dir_path, name)
            if os.path.isfile(fp) and re.search(pattern, name, re.I):
                try:
                    files.append((name, fp, os.path.getmtime(fp)))
                except Exception:
                    pass
    except Exception:
        return
    if len(files) <= keep:
        return
    files.sort(key=lambda t: -t[2])
    for name, fp, _mt in files[keep:]:
        try:
            os.remove(fp)
            log.info(f"[{label}] 保留策略: 删除超额 {name}（保留最近 {keep} 个）")
        except Exception as e:
            log.warn(f"[{label}] 保留策略: 删除 {name} 失败（{e}），跳过")


def _read_export_owner(out_dir):
    """读导出目录的属主标记（.session_id）；目录不存在/无标记返回 None。"""
    try:
        with open(os.path.join(out_dir, ".session_id"), "r", encoding="utf-8") as f:
            return f.read().strip()
    except Exception:
        return None


def cmd_export(ws, retries=None, fetcher=None):
    retries = settings.CRAWL_RETRIES if retries is None else retries
    manifest = ws.load_manifest()
    targets = [r for r in manifest.values()
               if r.get("status") == "crawled" or (r.get("status") == "failed" and r.get("raw_path") and os.path.exists(os.path.join(ws.root, r["raw_path"])))]
    if not targets:
        log.info("没有待导出的记录（需要先 crawl）")
        return 0
    ok = fail = 0
    _raw_root_real = os.path.realpath(ws.rawDir).lower()
    try:
        for rec in targets:
            try:
                raw_abs = os.path.join(ws.root, rec["raw_path"])
                # S6: raw_path 是 manifest.json（工作区互通文件, 可来自他人共享/被篡改）里的
                # 不可信路径字段 —— realpath 必须落在 ws.rawDir 内, 越界记录按 failed 处理,
                # 绝不把工作区外的文件读进来再导出成"本会话产物"。
                if not os.path.realpath(raw_abs).lower().startswith(_raw_root_real + os.sep):
                    raise RuntimeError(f"S6: raw_path 越界（只允许 raw/ 目录内的文件）: {rec['raw_path']}")
                data = None
                last_err = None
                attempts_used = 0
                cid_found = None
                for attempt in range(1, retries + 1):
                    try:
                        if attempt == 1 and os.path.exists(raw_abs):
                            with open(raw_abs, "r", encoding="utf-8") as f:
                                content = f.read()
                        else:
                            content, _ = try_fetch(resolve_source(ws, rec.get("url")), retries=1, fetcher=fetcher or default_fetch)
                        attempts_used = attempt
                        cid_found = extract_conversation_id(content, rec["id"]) or cid_found
                        data = parse_thread_page(content)
                        break
                    except Exception as e:
                        last_err = e
                        if attempt < retries:
                            time.sleep(min(0.15 * attempt, 1.0))
                if not data:
                    rec["status"] = "failed"
                    rec["parse_attempts"] = attempts_used or retries
                    rec["last_error"] = str(last_err)
                    rec["updated_at"] = now_str()
                    fail += 1
                    log.error(f"[{rec['id']}] 导出失败（已重试 {retries} 次，登记失败队列）: {rec['last_error']}")
                    continue
                title = (data["title"] or rec["id"]).strip()
                safe = safe_filename(title)
                out_dir = os.path.join(ws.exportDir, safe)
                if os.path.exists(out_dir) and _read_export_owner(out_dir) != rec["id"]:
                    # N6: 目录冲突不能只回退一层 —— 「标题-id」也可能恰好被第三个会话的字面标题占用,
                    # 单层回退会 makedirs(exist_ok=True) 后互相覆写同名导出文件。这里持续叠后缀,
                    # 直到找到「空闲目录」或「本会话已有的目录」（后者=同会话重复导出, 就地复用）。
                    base = f"{safe}-{rec['id']}"
                    n = 1
                    while True:
                        cand = os.path.join(ws.exportDir, base if n == 1 else f"{base}-{n}")
                        if not os.path.exists(cand) or _read_export_owner(cand) == rec["id"]:
                            safe = os.path.basename(cand)
                            out_dir = cand
                            break
                        n += 1
                os.makedirs(out_dir, exist_ok=True)
                with open(os.path.join(out_dir, ".session_id"), "w", encoding="utf-8") as f:
                    f.write(rec["id"])
                exported_at = now_str()
                html_path = os.path.join(out_dir, f"{safe}.html")
                md_path = os.path.join(out_dir, f"{safe}.md")
                html_body = render_html(title, data["messages"], rec.get("url") or "", exported_at)
                md_body = render_md(title, data["messages"], rec.get("url") or "", exported_at)
                with open(html_path, "w", encoding="utf-8", newline="\n") as f:
                    f.write(html_body)
                with open(md_path, "w", encoding="utf-8", newline="\n") as f:
                    f.write(md_body)
                rec["status"] = "exported"
                rec["title"] = title
                rec["safe_title"] = safe
                rec["export_dir"] = os.path.relpath(out_dir, ws.root).replace("\\", "/")
                rec["exported_at"] = exported_at
                rec["files"] = {"html": os.path.relpath(html_path, ws.root).replace("\\", "/"),
                                "md": os.path.relpath(md_path, ws.root).replace("\\", "/")}
                # 增补轮七 B2（借鉴 restic check --read-data 语义，与 Node 端字段同名 file_hashes）:
                # 导出完整性哈希账本 —— 写盘时钉 sha256，verify 重算比对
                rec["file_hashes"] = {
                    "html": hashlib.sha256(html_body.encode("utf-8")).hexdigest(),
                    "md": hashlib.sha256(md_body.encode("utf-8")).hexdigest(),
                }
                rec["message_count"] = len(data["messages"])
                if cid_found:
                    rec["conversation_id"] = cid_found
                rec["parse_attempts"] = attempts_used
                rec["last_error"] = None
                rec["updated_at"] = now_str()
                ok += 1
                log.info(f"[{rec['id']}] 导出成功（{len(data['messages'])} 条消息）→ {rec['export_dir']}/")
            except Exception as e:
                # P1-2: 单条导出的落盘异常（标题含控制字符致 makedirs 失败、磁盘满、权限不足…）
                # 绝不能抛出循环 —— 否则 ws.save_manifest 不执行, 整轮所有状态跃迁全部丢失。
                # 记 failed 入队后继续处理其余记录。
                try:
                    rec["status"] = "failed"
                    rec["last_error"] = f"导出落盘失败: {e}"
                    rec["updated_at"] = now_str()
                except Exception:
                    pass
                fail += 1
                log.error(f"[{rec.get('id') if isinstance(rec, dict) else '?'}] 导出落盘失败"
                          f"（已登记失败队列，其余记录继续）: {e}")
    finally:
        # 无论如何都落盘: 本轮状态跃迁（含前面已成功的记录与失败登记）不因异常丢失
        ws.save_manifest(manifest)
    log.info(f"导出完成：成功 {ok}，失败 {fail}")
    return 0


def cmd_verify(ws):
    manifest = ws.load_manifest()
    cloud = ws.load_cloud()
    targets = [r for r in manifest.values() if r.get("status") in ("exported", "verified")]
    if not targets:
        log.info("没有待验证的导出记录（需要先 export）")
        auto_package(ws)
        return 0
    npass = nissue = 0
    for rec in targets:
        issues = []
        for kind, relp in (rec.get("files") or {}).items():
            size = -1
            try:
                size = os.path.getsize(os.path.join(ws.root, relp))
            except Exception:
                pass
            if size <= 0:
                issues.append(f"{kind} 缺失或为空")
                continue
            # 增补轮七 B2: 完整性哈希账本 —— 账本在位则重算比对；legacy 记录（无账本）就地回填
            # （与 Node cmdVerify 对齐；防导出物静默损坏/被外部改动后仍「验证通过」）
            try:
                with open(os.path.join(ws.root, relp), "r", encoding="utf-8") as f:
                    actual = hashlib.sha256(f.read().encode("utf-8")).hexdigest()
            except Exception:
                continue
            ledger = rec.get("file_hashes") or {}
            rec["file_hashes"] = ledger
            if ledger.get(kind) is None:
                ledger[kind] = actual
            elif ledger[kind] != actual:
                issues.append(f"{kind} 内容哈希不符（疑似被改动/损坏）")
        # 双 ID 空间打通: manifest 键是分享链接 stem（token），云端缓存键是真实会话 ID。
        # 真实 cdp 模式下两者不同（mock 下重合所以旧 selftest 全绿）—— 只按 rec.id 找必然
        # 误报「云端清单中不存在该会话」把 verified 打回 exported。先按记录 ID 找，再按
        # crawl/export 解出的 conversation_id 兜底（与 Node 端同修对齐）。
        c = cloud_find(cloud, rec["id"])
        if c is None and rec.get("conversation_id"):
            c = cloud_find(cloud, rec["conversation_id"])
        if not c:
            issues.append("云端清单中不存在该会话")
        else:
            rec["cloud_message_count"] = c.get("message_count")
            c_cnt = _as_int(c.get("message_count"))
            l_cnt = _as_int(rec.get("message_count"))
            if c_cnt is not None and l_cnt is not None and c_cnt != l_cnt:
                issues.append(f"消息数不一致: 本地 {rec['message_count']} vs 云端 {c['message_count']}（云端可能在导出后有新增）")
        rec["updated_at"] = now_str()
        if issues:
            rec["status"] = "exported"
            rec["verify_note"] = "；".join(issues)
            nissue += 1
            log.warn(f"[{rec['id']}] 验证未通过: {rec['verify_note']}")
        else:
            rec["status"] = "verified"
            rec["verify_note"] = None
            npass += 1
            log.info(f"[{rec['id']}] 验证通过（{rec['message_count']} 条消息，文件完整）")
    ws.save_manifest(manifest)
    log.info(f"验证完成：通过 {npass}，异常 {nissue}")
    auto_package(ws)
    return 0


# ================= 打包层 =================

def collect_export_entries(ws):
    manifest = ws.load_manifest()
    recs = [r for r in manifest.values() if r.get("status") in ("verified", "exported")]
    entries = []
    seen = set()
    export_root = os.path.abspath(ws.exportDir)
    for rec in recs:
        if not rec.get("export_dir"):
            continue
        dir_abs = os.path.abspath(os.path.join(ws.root, rec["export_dir"]))
        if os.path.dirname(dir_abs) != export_root or dir_abs in seen:
            continue
        seen.add(dir_abs)
        prefix = os.path.basename(dir_abs) + "/"
        try:
            names = sorted(os.listdir(dir_abs))
        except Exception:
            continue
        for name in names:
            if name.startswith("."):
                continue
            fp = os.path.join(dir_abs, name)
            if os.path.isfile(fp):
                with open(fp, "rb") as f:
                    entries.append((prefix + name, f.read()))
    return entries


def build_portable_manifest(entries, ws, kind="export"):
    """增补轮二十八 B1: 生成随 ZIP 分发的便携清单，只保留白名单字段。"""
    recs = list(ws.load_manifest().values())
    files = []
    for name, data in entries:
        rel = str(name).replace("\\", "/")
        if rel.startswith("./"):
            rel = rel[2:]
        if not rel or rel.startswith("/") or re.match(r"^[A-Za-z]:", rel) or ".." in rel.split("/"):
            raise ValueError(f"便携清单拒绝不安全路径: {name}")
        rec = None
        for candidate in recs:
            directory = str(candidate.get("export_dir") or "").replace("\\", "/")
            if directory.startswith("./"):
                directory = directory[2:]
            directory = directory.rstrip("/")
            if not directory:
                continue
            short_prefix = directory[len("exports/"):] + "/" if directory.startswith("exports/") else directory + "/"
            if rel.startswith(directory + "/") or rel.startswith(short_prefix):
                rec = candidate
                break
        files.append({
            "path": rel,
            "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            "sessionId": str(rec.get("conversation_id")) if rec and rec.get("conversation_id") is not None else None,
            "title": str(rec.get("title")) if rec and rec.get("title") is not None else None,
            "exportedAt": str(rec.get("exported_at")) if rec and rec.get("exported_at") is not None else None,
        })
    files.sort(key=lambda item: item["path"])
    doc = {"version": 1, "kind": kind, "generatedAt": datetime.now().astimezone().isoformat(), "files": files}
    manifest_name = "portable-manifest.json" if kind == "workspace" else "manifest.json"
    return manifest_name, (json.dumps(doc, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


# 打包文件名序号（移植 Node pkStamp）: 秒级时间戳在同一秒内两次打包
# （verify 自动打包 + 手动打包撞秒 / 用户连点）会同名互覆 —— 追加进程内自增序号。
_PK_SEQ = 0


def _pk_stamp():
    global _PK_SEQ
    _PK_SEQ = (_PK_SEQ + 1) % 1000
    d = datetime.now()
    return f"{d.strftime('%Y%m%d_%H%M%S')}_{_PK_SEQ:03d}"


def ledger_export_summary(ws):
    """增补轮十八（N5 对等, 借鉴 VESTI 存储护栏）: exports/ 聚合统计——目录数/文件数/总字节。
    纯函数无副作用, GUI 台账页展示与 Node 控制台 exportSummary 同口径; 目录不存在返回全零。"""
    dirs = files = total = 0
    try:
        for _root, _dnames, fnames in os.walk(ws.exportDir):
            dirs += 1  # 含根目录自身（与 Node「每会话一夹」目录计数一致: 根=exports/ 本身不计, 逐夹计）
            dirs -= 1 if _root == ws.exportDir else 0
            files += len(fnames)
            for fn in fnames:
                try:
                    total += os.path.getsize(os.path.join(_root, fn))
                except Exception:
                    pass
    except Exception:
        pass
    return {"dirs": dirs, "files": files, "bytes": total}


def package_exports(ws):
    entries = collect_export_entries(ws)
    if not entries:
        return {"ok": False, "error": "没有可打包的导出文件（需先完成爬取/验证）"}
    payload_count = len(entries)
    entries.append(build_portable_manifest(entries, ws, "export"))
    os.makedirs(ws.downloadDir, exist_ok=True)
    fp = os.path.join(ws.downloadDir, f"doubao_exports_{_pk_stamp()}.zip")
    with zipfile.ZipFile(fp, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in entries:
            z.writestr(name, data)
    size = os.path.getsize(fp)
    log.info(f"[package] 已打包 {payload_count} 个文件 + 便携清单 → {os.path.relpath(fp, ws.root)}（{size / 1048576:.2f} MB）")
    _prune_dir(ws.downloadDir, settings.KEEP_DOWNLOADS, r"\.zip$", "downloads")  # 增补轮十二: 下载包保留策略
    return {"ok": True, "file": os.path.basename(fp), "count": len(entries), "payloadCount": payload_count, "size": size, "path": fp}


def auto_package(ws):
    try:
        entries = collect_export_entries(ws)
        if not entries:
            return
        package_exports(ws)
    except Exception as e:
        log.warn(f"[package] 自动打包失败: {e}")


# ================= 删除层（安全网三道闸） =================

def resolve_conversation_id(ws, rec):
    if rec.get("conversation_id"):
        return rec["conversation_id"]
    if not rec.get("raw_path"):
        return None
    fp = os.path.join(ws.root, rec["raw_path"])
    if not os.path.exists(fp):
        return None
    try:
        with open(fp, "r", encoding="utf-8") as f:
            content = f.read()
    except Exception:
        return None
    cid = extract_conversation_id(content, rec["id"])
    if cid:
        rec["conversation_id"] = cid
    return cid


def delete_guard_reason(ws, rec, cloud, extra_whitelist=()):
    if rec.get("status") != "verified":
        return f"状态为 {rec.get('status')}，未通过完整性校验" + (f"；{rec.get('verify_note')}" if rec.get("verify_note") else "")
    wl = set(cloud.get("whitelist") or []) | set(extra_whitelist)
    cid = resolve_conversation_id(ws, rec)
    if rec["id"] == cloud.get("current_session_id") or (cid and cid == cloud.get("current_session_id")):
        return "白名单保护：当前活跃会话绝对不删"
    if rec["id"] in wl or (rec.get("title") in wl) or (rec.get("safe_title") in wl) or (cid and cid in wl):
        return "白名单保护"
    # 第三道闸: 删除前对导出文件再复检一遍（cmd_verify 通过后文件仍可能被移动/清空）。
    # 与 Node deleteGuardReason 同构；复用 cmd_verify 的判定（getsize 失败或 <=0 即缺失/空）。
    for kind, relp in (rec.get("files") or {}).items():
        size = -1
        try:
            size = os.path.getsize(os.path.join(ws.root, relp))
        except Exception:
            pass
        if size <= 0:
            return "删除前复检失败：导出文件缺失或为空"
    return None


def cmd_delete(ws, target=None, targets=None, all_verified=False, yes=False, whitelist=(), dry_run=False, by="manual", driver=None):
    # ④ 账号级租约: 与 Node cmdDelete 同构 —— 网页端真实删除同样要占住账号
    # （同进程重入由租约深度计数兜底, cmd_batch → cmd_delete 嵌套不会自锁）。
    ok_lease, lease_info = acquire_account_lease(ws, command="delete")
    if not ok_lease:
        log.error(f"该账号正被其它任务占用（占用者: {lease_info}）——删除操作同样要求账号独占。"
                  f"可等 TTL 过期或删除 {os.path.join(ws.root, ACCOUNT_LOCK_FILE)} 后重试。")
        return 1
    try:
        return _cmd_delete_impl(ws, target=target, targets=targets, all_verified=all_verified,
                                yes=yes, whitelist=whitelist, dry_run=dry_run, by=by, driver=driver)
    finally:
        release_account_lease(ws)


def _cmd_delete_impl(ws, target=None, targets=None, all_verified=False, yes=False, whitelist=(), dry_run=False, by="manual", driver=None):
    manifest = ws.load_manifest()
    cloud = ws.load_cloud()
    wl = set(cloud.get("whitelist") or []) | set(whitelist)
    all_recs = list(manifest.values())
    cands = []
    if isinstance(targets, list) and targets:
        for t in targets:
            want = str(t if t is not None else "").strip()
            # F1: collect_only 记录（真实会话 ID 键名的水位线载体）不是可删的业务记录，不参与匹配
            matches = [r for r in all_recs if not r.get("collect_only")
                       and want in (r.get("id"), r.get("conversation_id"), r.get("title"), r.get("safe_title"))]
            if matches:
                cands.extend(matches)
            else:
                log.error(f"未找到会话: {want}")
        if not cands:
            return 1
    elif all_verified:
        cands = [r for r in all_recs if r.get("status") == "verified" and not r.get("collect_only")
                 and r["id"] != cloud.get("current_session_id")
                 and r["id"] not in wl and r.get("title") not in wl and r.get("safe_title") not in wl]
        if not cands:
            log.info("没有可删除候选（verified 且不在白名单）")
            return 0
    else:
        if not target:
            log.error("请指定会话 ID/标题，或使用 --all-verified")
            return 2
        cands = [r for r in all_recs if not r.get("collect_only")
                 and target in (r.get("id"), r.get("conversation_id"), r.get("title"), r.get("safe_title"))]
        if not cands:
            if cloud_find(cloud, target) or any(s.get("title") == target for s in cloud.get("sessions", [])):
                log.error(f"拒绝删除「{target}」：云端存在但本地未导出/未验证（先 crawl + export + verify）")
                return 1
            log.error(f"未找到会话: {target}")
            return 1
    # N9: 同一会话可能有多条分享记录（不同分享 token → 不同记录 id）。删除按真实会话粒度生效,
    # 此前只取第一条匹配, 其余记录滞留 verified, 被后续轮次反复当成删除候选空转。
    # 这里把同 conversation_id 的兄弟记录并入候选, 再由统一的安全网闸门逐条校验（不绕过任何闸）。
    if cands:
        seen = set()
        uniq = []
        for r in cands:
            if id(r) not in seen:
                seen.add(id(r))
                uniq.append(r)
        cid_seed = {r.get("conversation_id") for r in uniq if r.get("conversation_id")}
        for r in all_recs:
            if id(r) not in seen and r.get("conversation_id") and r["conversation_id"] in cid_seed:
                seen.add(id(r))
                uniq.append(r)
        cands = uniq
    cid_of = {}
    for rec in cands:
        cid_of[id(rec)] = resolve_conversation_id(ws, rec)
    deleted, blocked = [], []
    guard_reason_of = {}
    for rec in cands:
        reason = delete_guard_reason(ws, rec, cloud, whitelist)
        guard_reason_of[id(rec)] = reason
        if reason:
            blocked.append(rec)
            log.error(f"拒绝删除 [{rec['id']}] {rec.get('title') or ''}: {reason}")
        else:
            deleted.append(rec)
    if not deleted:
        return 1
    # S5: 分组按**全部候选**（含被单条闸拦下的记录）——同一真实会话（同 cid）的兄弟记录
    # 标题可能不同（collect_only 记录用侧栏标题、爬取记录用分享页标题），若只把过闸记录分组，
    # 白名单按标题保护的会话会被另一条标题不同的分享记录带刀进组、整组真删（白名单失效）。
    groups = {}
    no_cid = 0
    for rec in cands:
        cid = cid_of.get(id(rec)) or None
        key = cid or rec["id"]
        groups.setdefault(key, {"key": key, "conversationId": cid, "recs": []})
        groups[key]["recs"].append(rec)
    # 组级闸门（S5 第二道）: 同组任一记录未过单条闸 → 整组拒绝；并按 cid 反查云端缓存,
    # 该会话的 id/title 命中白名单或 current_session_id 同样整组拒绝（白名单按真实会话生效）。
    wl_all = set(cloud.get("whitelist") or []) | set(whitelist)
    if cloud.get("current_session_id"):
        wl_all.add(cloud["current_session_id"])
    gs = []
    for g in groups.values():
        cid = g["conversationId"]
        blocked_in_group = [r for r in g["recs"] if guard_reason_of.get(id(r))]
        wl_hit = None
        if str(cid or "") in wl_all:
            wl_hit = str(cid)
        if wl_hit is None and cid:
            cs = cloud_find(cloud, cid)
            for cand in (str((cs or {}).get("id") or ""), str((cs or {}).get("title") or "")):
                if cand and cand in wl_all:
                    wl_hit = cand
                    break
        if blocked_in_group or wl_hit:
            for r in g["recs"]:
                if guard_reason_of.get(id(r)) is None:
                    blocked.append(r)
            who = blocked_in_group[0] if blocked_in_group else None
            detail = (f"同会话其它分享记录未过安全闸（[{who['id']}] {who.get('title') or ''}: "
                      f"{guard_reason_of.get(id(who))}）" if who else f"云端会话命中白名单（{wl_hit}）")
            log.error(f"拒绝删除 [{cid or g['key']}] {g['recs'][0].get('title') or ''}: "
                      f"组级安全闸 —— {detail}；白名单保护按真实会话整组生效")
            continue
        for rec in g["recs"]:
            if not cid:
                no_cid += 1
        gs.append(g)
    if not gs:
        return 1
    if no_cid:
        log.warn(f"其中 {no_cid} 条未能从原文解出真实会话 ID，将按分享记录逐条删除")
    if dry_run:
        accepted = sum(len(g["recs"]) for g in gs)  # S5: 组级闸拒绝的记录不计入"将删除"
        log.info(f"[DRY-RUN] 预演：{accepted} 条已验证记录 → 去重后共 {len(gs)} 个真实会话，去掉 --dry-run 后将被删除：")
        for g in gs:
            t = g["recs"][0].get("title") or g["recs"][0].get("safe_title")
            log.info(f"  [DRY-RUN] 将删除 [{g['conversationId'] or g['key']}] {t}" + (f"（合并 {len(g['recs'])} 条分享记录）" if len(g["recs"]) > 1 else ""))
        ws.save_manifest(manifest)
        return 0
    if not yes:
        head = gs[0]["recs"][0]
        ans = input(f"  确认删除云端会话「{head.get('title')}」？输入 DELETE 继续：").strip()
        if ans != "DELETE":
            log.warn("已取消（未删除任何会话）")
            return 1
    apply_failed = []
    for g in gs:
        lead = g["recs"][0]
        if driver and hasattr(driver, "delete_session"):
            try:
                driver.delete_session({"id": lead["id"], "conversationId": g["conversationId"], "title": lead.get("title") or lead.get("safe_title")})
                log.info(f"[{g['conversationId'] or lead['id']}] 网页端删除成功")
            except Exception as e:
                apply_failed.append(lead["id"])
                log.error(f"[{g['conversationId'] or lead['id']}] 网页端删除失败: {e}（本地状态未变，可重跑重试）")
                continue
        for rec in g["recs"]:
            rec["status"] = "deleted"
            rec["deleted_at"] = now_str()
            rec["deleted_by"] = by
            rec["updated_at"] = now_str()
            log.info(f"已删除{'' if driver else '（模拟云端）'} [{rec['id']}] {rec.get('title')}")
            # 仅当本地归档目录确实还在时才打日志（此前文件没了也打，日志与实际不符）
            if rec.get("export_dir") and os.path.isdir(os.path.join(ws.root, rec["export_dir"])):
                log.info(f"  本地归档保留: {rec['export_dir']}/")
        rec_ids = {r["id"] for r in g["recs"]}
        cloud["sessions"] = [s for s in cloud.get("sessions", [])
                             if s.get("id") != g["conversationId"] and s.get("id") not in rec_ids]
    ws.save_cloud(cloud)
    ws.save_manifest(manifest)
    log.info(f"云端剩余会话: {len(cloud.get('sessions', []))}")
    return 1 if (blocked or apply_failed) else 0


# ================= 报告 =================

def build_report(ws):
    manifest = ws.load_manifest()
    cloud = ws.load_cloud()
    links = read_links(ws.linksPath)
    counts = {k: 0 for k in STATUS_LABELS}
    # collect_only 记录（真实会话 ID 键名的水位线/断点续采载体，F1）不进状态机统计/报告 ——
    # 否则留下永不推进的 pending 幻影记录污染统计。
    machine_recs = [r for r in manifest.values() if not r.get("collect_only")]
    for r in machine_recs:
        counts[r.get("status")] = counts.get(r.get("status"), 0) + 1
    cloud_by_id = {s.get("id"): s for s in cloud.get("sessions", [])}
    # manifest 键是分享 stem（token），云端键是真实会话 ID —— 「剩余未爬」必须把各记录已解出的
    # conversation_id 一并算作"已有本地记录"，否则真实模式下 token≠id 会把已爬会话误列进来。
    manifest_ids = set(manifest.keys()) | {str(r.get("conversation_id")) for r in manifest.values()
                                           if r.get("conversation_id")}
    remaining = [i for i in cloud_by_id if i not in manifest_ids]
    failed = [r for r in machine_recs if r.get("status") == "failed"]
    unshareable = [r for r in machine_recs if r.get("status") == "unshareable"]
    verified = [r for r in machine_recs if r.get("status") == "verified"]
    wl = set(cloud.get("whitelist") or []) | {cloud.get("current_session_id")}
    # deletable 判据补 cid（与 delete_guard_reason 的白名单闸一致: cid 命中白名单同样不可删）
    deletable = [r for r in verified
                 if r["id"] not in wl and r.get("title") not in wl and r.get("safe_title") not in wl
                 and not (r.get("conversation_id") and r["conversation_id"] in wl)]
    L = ["====================================================",
         f"豆包会话流水线报告    生成时间: {now_str()}",
         "====================================================",
         f"云端会话: {len(cloud_by_id)} 个 | 采集清单: {len(links)} 条 | 工作区: {ws.root}", "", "状态统计:"]
    for k, label in STATUS_LABELS.items():
        if k == "cloud_only":
            continue
        L.append(f"  {label}\t{counts.get(k, 0)}")
    L.append("")
    if failed:
        L.append(f"失败队列 ({len(failed)}) —— 重跑 crawl / export 即自动重试:")
        for r in failed:
            L.append(f"  - [{r['id']}] {cloud_by_id.get(r['id'], {}).get('title') or r.get('title') or '(标题未知)'}: {r.get('last_error') or ''}")
        L.append("")
    if remaining:
        L.append(f"剩余未爬 ({len(remaining)}) —— 在云端存在但不在采集清单中:")
        for i in remaining:
            L.append(f"  - [{i}] {cloud_by_id[i].get('title') or ''}")
        L.append("")
    if unshareable:
        L.append(f"不可分享 ({len(unshareable)}) —— 平台限制无法生成分享链接（如消息数>500），需单独处理:")
        for r in unshareable:
            L.append(f"  - [{r['id']}] {r.get('title') or ''}: {r.get('last_error') or ''}")
        L.append("")
    if deletable:
        L.append(f"可删除候选 ({len(deletable)}) —— verified 且不在白名单:")
        for r in deletable:
            L.append(f"  - [{r['id']}] {r.get('title')}")
        L.append("")
    L.append("安全网: 仅 verified 会话可删；白名单会话永不删；删除需二次确认")
    L.append(f"白名单: 当前会话={cloud.get('current_session_id') or '(无)'}" +
             ("；" + "、".join(cloud.get("whitelist") or []) if cloud.get("whitelist") else ""))
    return "\n".join(L)


def cmd_report(ws):
    text = build_report(ws)
    print(text)
    with open(ws.reportPath, "w", encoding="utf-8", newline="\n") as f:
        f.write(text + "\n")
    log.info(f"报告已写入: {os.path.relpath(ws.reportPath, ws.root)}")
    return 0

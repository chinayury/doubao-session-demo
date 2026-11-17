# -*- coding: utf-8 -*-
"""pipeline.py —— scan / collect / batch / init / 账号管理（与 Node 版语义一致）。

分包布局（① 借鉴 feapder 拆包边界）: 编排层。清单指纹走 dedup、队列缓冲走 buffer、
状态文件读写走 db（withLock 单一写边界）、抓取/解析调度走 core。
"""
import os
import re
import time

from setting import settings
from utils import log, now_str, safe_filename, num_or_none as _loose_num
from dedup import (read_links, normalize_link, extract_session_id, LINKS_HEADER, LINKS_TEXT)
from db import (cloud_upsert, save_registry, account_workspace, ACCOUNTS_DIR, new_record,
                load_sync_state, save_sync_state, max_update_time, acquire_account_lease,
                release_account_lease, ACCOUNT_LOCK_FILE, load_batch_state, save_batch_state,
                update_batch_state, batch_entry_state, batch_pending_ids, ledger_del, ledger_set,
                BATCH_STATE_FILE, with_state_lock)
from buffer import LinksBuffer
from core import (cmd_crawl, cmd_export, cmd_verify, cmd_delete, cmd_report)


def _num(v):
    """宽松数值解析（Node Number() 语义）: 解析失败/NaN/inf 返回 0。"""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return 0
    if f != f or f in (float("inf"), float("-inf")):
        return 0
    return int(f) if f == int(f) else f


# ================= init（离线样例注入见 mock.py，此处只做防污染守卫） =================

_FORCE_CLEAN_FILES = ("links.txt", "manifest.json", "cloud_sessions.json", "report.md",
                      "batch_state.json", "sync_state.json",
                      "probe.png", "probe_dom.html", "probe_report.json")


def _ws_has_real_traces(ws):
    """工作区是否已有真实痕迹（防样例污染守卫，参照 GUI act_demo 的检查）:
    · cloud_sessions.json 文件存在（哪怕 sessions 为空/null/读不出 —— scan 只写云端缓存不写清单）
    · manifest 非空
    · raw/export/download 任一目录非空
    命中任一条即视为真实数据，绝不注入离线样例。"""
    if os.path.exists(ws.cloudPath):
        return True
    if ws.load_manifest():
        return True
    for d in (ws.rawDir, ws.exportDir, ws.downloadDir):
        try:
            if os.path.isdir(d) and os.listdir(d):
                return True
        except OSError:
            return True
    return False


def cmd_init(ws, force=False, sample_builder=None):
    if os.path.exists(ws.manifestPath) or os.path.exists(ws.linksPath):
        if not force:
            log.warn(f"工作区已初始化：{ws.root}（如需重建加 --force）")
            return 1
        import shutil
        for d in (ws.rawDir, ws.exportDir, ws.downloadDir, ws.sampleDir):
            if os.path.exists(d):
                shutil.rmtree(d, ignore_errors=True)
        for name in _FORCE_CLEAN_FILES:
            f = os.path.join(ws.root, name)
            if os.path.exists(f):
                os.remove(f)
    ws.ensure_dirs()
    # 数据保护（与 Node cmdInit 同源缺陷修复）: scan 只写 cloud_sessions.json（不生成
    # links.txt/manifest.json），run 在 links.txt 缺失时走到这里。此前只挡「会话数>0」，
    # cloud={"sessions":[]}/null/损坏 或仅剩 raw/export 残件时会把真实工作区污染成
    # "4 个假会话 + 4 条假链接"。现在只要工作区有任何真实痕迹就只补空清单，绝不注入样例。
    if _ws_has_real_traces(ws):
        log.warn(f"检测到工作区已有真实数据痕迹（云端缓存/清单/导出产物任一存在），跳过离线样例注入，只补空清单: {ws.root}")
        if not os.path.exists(ws.linksPath):
            with open(ws.linksPath, "w", encoding="utf-8") as f:
                f.write(LINKS_HEADER)
        if not os.path.exists(ws.manifestPath):
            ws.save_manifest({})
        return 0
    if sample_builder is None:
        from mock import build_sample_pages, build_cloud
        sample_builder = (build_sample_pages, build_cloud)
    log.warn(f"工作区确认为全新（{ws.root} 无任何数据痕迹），即将注入离线样例数据 —— 样例仅供演示/回归，"
             "请勿把样例链接当作真实会话使用")
    pages = sample_builder[0]()
    cloud = sample_builder[1]()
    for name, content in pages.items():
        with open(os.path.join(ws.sampleDir, name), "w", encoding="utf-8") as f:
            f.write(content)
    with open(ws.linksPath, "w", encoding="utf-8") as f:
        f.write(LINKS_TEXT)
    ws.save_cloud(cloud)
    ws.save_manifest({})
    log.info(f"示例数据已生成 → {ws.root}")
    for name in pages:
        log.info(f"  sample_data/{name}")
    log.info("  links.txt / cloud_sessions.json / manifest.json")
    return 0


# ================= collect（自动采集 + 断点续采 + force + ids + 账号级租约） =================

def cmd_collect(ws, text=None, file=None, clipboard=False, auto=False, collector=None, only=None, force=False, ids=None, read_clipboard_fn=None):
    """采集入口（带账号级租约）: 同一账号同时只允许一个采集任务 —— GUI 双开 / CLI+GUI 同账号
    双采会互踩 chrome-profile、CDP 端口与 links.txt。未过期租约 → 拒绝并报占用者；
    过期/宿主进程已死 → 自动接管（B-04/H19）。半自动模式同样持锁（links.txt 是共享队列;
    同进程嵌套由租约深度计数放行，cmd_batch → cmd_collect 不会自锁）。"""
    ok_lease, lease_info = acquire_account_lease(ws, command="collect")
    if not ok_lease:
        log.error(f"该账号正在采（占用者: {lease_info}）——同一账号同时只允许一个采集任务。"
                  f"如确认没有任务在跑，可删除 {os.path.join(ws.root, ACCOUNT_LOCK_FILE)} 或等 TTL 过期后重试。")
        return 1
    try:
        return _cmd_collect_impl(ws, text=text, file=file, clipboard=clipboard, auto=auto,
                                 collector=collector, only=only, force=force, ids=ids,
                                 read_clipboard_fn=read_clipboard_fn)
    finally:
        release_account_lease(ws)


def _cmd_collect_impl(ws, text=None, file=None, clipboard=False, auto=False, collector=None, only=None, force=False, ids=None, read_clipboard_fn=None):
    ws.ensure_dirs()
    existing = read_links(ws.linksPath)
    buf = LinksBuffer(ws, existing=existing)
    added = buf.added
    clipboard_retries = 0
    refreshed = 0
    unshareable = []
    skipped_unchanged = 0

    if auto:
        drv = collector
        if drv is None:
            from mock import MockCollector
            drv = MockCollector(ws)
        manifest = ws.load_manifest()
        cloud = ws.load_cloud()
        log.info(f"自动采集（驱动: {drv.name}）：遍历会话列表，逐个生成分享链接…")
        # 增量水位线: 传给枚举器做整页早停（云端没变动时不必翻完 1100+ 条）。
        # force = 重新采集，必须全量枚举（否则被早停跳过的会话永远排不上）。
        sync = load_sync_state(ws)
        wm = 0 if force else sync["syncedTo"]
        try:
            live_list = drv.list_sessions(cloud, watermark=wm)
        except TypeError:
            live_list = drv.list_sessions(cloud)  # 旧驱动/mock 未收 watermark 参数
        if sync["syncedTo"] > 0 and len(live_list) and not force:
            log.info(f"  增量基准: 上次枚举水位线 {sync['syncedTo']}（{sync['at'] or '时间未知'}，{sync['sessions']} 条），本次取到 {len(live_list)} 条")
        if force and sync["syncedTo"] > 0:
            log.info(f"  --force: 忽略水位线 {sync['syncedTo']}，本次全量枚举（确保被早停跳过的会话也能重新采集）")
        # 本次网页清单里的真实会话 ID 集合 —— 用于鉴别"链接 stem 是不是会话 ID"（见下方防污染注释）
        live_id_set = {str(s.get("id") or "") for s in live_list}
        only_key = str(only or "").strip()
        id_set = {str(x) for x in ids} if ids else None
        queue = [s for s in live_list
                 if (not id_set or str(s.get("id")) in id_set)
                 and (not only_key or str(s.get("id") or "") == only_key or only_key in str(s.get("title") or ""))]
        if (only_key or id_set) and not queue:
            log.error(f"过滤条件未命中任何会话（共 {len(live_list)} 个），请检查 ID / 标题关键词")
            return 1
        if id_set:
            log.info(f"本批指定 {len(id_set)} 个会话 ID，命中 {len(queue)} 个")
        if only_key:
            log.info(f"--only 命中 {len(queue)} 个会话: " + " / ".join(str(s.get("title") or s.get("id") or "") for s in queue))
        for session in queue:
            title_key = str(session.get("title") or "").strip()
            sid = session.get("id") or ("title-" + safe_filename(title_key or "untitled"))
            rec = manifest.get(sid)
            if rec is None and title_key:
                rec = next((r for r in manifest.values() if r.get("title") == title_key), None)
            if not force and rec and rec.get("status") in ("crawled", "exported", "verified", "deleted", "unshareable"):
                continue
            if not force and rec and rec.get("status") == "failed" and rec.get("raw_path"):
                continue
            # 逐条水位线跳过（A1）: 上次成功拿到过链接、链接还在清单里、且这次会话的 update_time
            # 没变 → 内容与链接都没变，重新生成纯浪费（一次要跑整套 GUI 循环，有风控成本）。
            # 只对 pending/failed 且已有 url 的记录生效: crawled+ 上面已跳过；没有 url 说明
            # 从没拿到过链接，必须采（绝不会把没拿到链接的会话误跳过，不死循环）。
            # 两侧 update_time 都解析得出来才比较（与 Node JS 数值比较语义一致，垃圾值不误跳）。
            sess_upd = _loose_num(session.get("update_time"))
            rec_upd = _loose_num(rec.get("syncedTo")) if rec else None
            if (not force and rec and rec.get("syncedTo") and session.get("update_time")
                    and sess_upd is not None and rec_upd is not None and sess_upd <= rec_upd
                    and rec.get("status") in ("pending", "failed") and rec.get("url")):
                skipped_unchanged += 1
                continue
            result = None
            for attempt in (1, 2):
                try:
                    # 驱动返回 None 不再击穿整轮（与 Node mjs 兜底对齐）:
                    # 此前 result.get("ok") 直接 AttributeError，同轮已采成果也因崩溃在保存之前而丢失。
                    result = drv.produce_share_link(session) or {
                        "ok": False, "reason": "驱动未返回结果（produce_share_link 返回了空值）"}
                except Exception as e:
                    # 单个会话的驱动异常按失败结果处理，不中断整轮采集
                    log.error(f"  [{sid}] 驱动 produce_share_link 异常（按失败处理，继续其余会话）: {e}")
                    result = {"ok": False, "reason": f"驱动异常: {e}"}
                    break
                if result.get("ok"):
                    break
                if result.get("reason") == "clipboard-empty" and attempt < 2:
                    clipboard_retries += 1
                    log.warn(f"  [{sid}] 剪贴板读到空串（第 {attempt} 次），双通道重试…")
                    continue
                break
            if result.get("ok"):
                norm = normalize_link(result["url"], ws) or result["url"]
                known = norm in buf.seen_strs or extract_session_id(norm) in buf.seen_ids
                if known and force:
                    refreshed += 1
                    rrec = manifest.get(extract_session_id(norm))
                    if rrec and rrec.get("status") != "pending":
                        rrec["status"] = "pending"
                        rrec["last_error"] = None
                        rrec["updated_at"] = now_str()
                    log.info(f"  [{sid}] 分享链接已生成（复用已有链接，将重新爬取）→ {norm}")
                elif known:
                    buf.dup += 1
                    log.info(f"  [{sid}] 链接已存在，跳过 → {norm}")
                else:
                    buf.seen_strs.add(norm)
                    buf.seen_ids.add(extract_session_id(norm))
                    buf.added.append(norm)
                    log.info(f"  [{sid}] 分享链接已生成 → {norm}")
                # 逐条水位线（A1）: 链接拿到了就在 manifest 里记下本次会话的 update_time 与链接本身。
                # 只在成功拿到链接时写 → 绝不会把从没拿到链接的会话误跳过（不会死循环）。
                srec = manifest.get(sid) or new_record(sid, norm)
                if not srec.get("url"):
                    srec["url"] = norm
                upd = _loose_num(session.get("update_time"))
                if upd is not None and upd > 0:
                    srec["syncedTo"] = upd
                if not srec.get("title") and (session.get("title") if session.get("title") is not None else title_key):
                    srec["title"] = session.get("title") if session.get("title") is not None else title_key
                # F1: 记录键 ≠ 链接 stem（真实会话 ID 键名 vs 分享 token 键名）时，本记录只是采集层的
                # 水位线/断点续采载体，状态机会推进到链接 stem 命名的记录上。打上 collect_only:
                # 统计/报告/删除候选把它排除（否则留下永不推进的 pending 幻影记录），但 collect 自身的
                # 断点续采与 syncedTo 跳过照常消费它。仅对还没推进过的记录打标（pending/failed/无状态）:
                # 混用 mock 与 cdp 时旧记录可能早已 verified —— 那是真实状态机记录，不能误标。
                link_stem = extract_session_id(norm)
                if str(sid) != link_stem and srec.get("status") in ("pending", "failed", None):
                    srec["collect_only"] = True
                manifest[sid] = srec
                # 同步云端缓存。防污染（与 Node 端同步修复）: 真实分享链接的 URL stem 是 share token
                # 而非会话 ID —— 照 stem 落库会让 token 以"会话"身份进 cloud_sessions.json，
                # 被分批流水线当作 pending 反复空转。仅当 stem 恰为本次清单里的真实会话 ID 才按 stem 落；
                # 否则挂到该会话的真实 ID（list_sessions 产出）名下；解析不出真实 ID（title- 临时键）时不写。
                link_id = extract_session_id(norm)
                if link_id in live_id_set:
                    cloud_id = link_id
                elif sid and not str(sid).startswith("title-"):
                    cloud_id = str(sid)
                else:
                    cloud_id = None
                if cloud_id:
                    cloud_upsert(cloud, cloud_id, session.get("title") or title_key or None,
                                 session.get("message_count"), session.get("update_time"))
            elif result.get("terminal"):
                r = manifest.get(sid) or new_record(sid, None)
                r["status"] = "unshareable"
                r["title"] = session.get("title") if session.get("title") is not None else r.get("title")
                r["last_error"] = result.get("reason")
                r["updated_at"] = now_str()
                manifest[sid] = r
                unshareable.append(sid)
                cloud_upsert(cloud, sid, session.get("title") or title_key or None,
                             session.get("message_count"), session.get("update_time"))
                log.warn(f"  [{sid}] 无法生成分享链接: {result.get('reason')}（登记 unshareable）")
            else:
                log.error(f"  [{sid}] 采集失败: {result.get('reason')}（本次跳过，下次运行自动重试）")
        with with_state_lock([ws.manifestPath, ws.cloudPath]):
            ws.save_manifest(manifest)
            ws.save_cloud(cloud)
        # 推进水位线 —— 但不能越过「还没采到链接的会话」（B-02 钳制）。反例: 某会话
        # produce_share_link 失败后水位线仍按本次最大 update_time 推进，下一轮枚举首页全部
        # <= 水位线即整页早停，该会话再也翻不出来 → 永久跳过。修法: 水位线取
        # min(本次最大 update_time, 仍未取得链接会话的最小 update_time)；失败会话一旦采到
        # 链接就退出该集合，水位线随即继续上行。水位线只按「非归档主列表」的最大值推进
        # （cdp 驱动在 list_sessions_api 里分列表算好附在 meta 上；旧驱动/mock 无 meta 回退全列表）。
        retry = []
        for s in live_list:
            s_id = str(s.get("id") or "")
            if not s_id:
                continue
            r2 = manifest.get(s_id) or next(
                (rr for rr in manifest.values() if rr.get("title") == str(s.get("title") or "").strip()), None)
            has_link = bool(r2 and r2.get("url"))
            terminal = bool(r2 and r2.get("status") in ("crawled", "exported", "verified", "deleted", "unshareable"))
            if not has_link and not terminal:
                retry.append(s)
        meta = getattr(live_list, "meta", None)
        meta_main = meta.get("mainMaxUpdateTime") if isinstance(meta, dict) else None
        max_upd = meta_main if isinstance(meta_main, (int, float)) and meta_main == meta_main else max_update_time(live_list)
        wm_next = max_upd
        if retry:
            upds = [float(_num(s.get("update_time"))) for s in retry if _num(s.get("update_time")) > 0]
            if upds:
                retry_min = min(upds)
                if retry_min < wm_next:
                    wm_next = retry_min
                    log.warn(f"  水位线停在 {wm_next:g}（不越过 {len(retry)} 个尚未采到链接的会话，确保它们下轮还能被枚举到并重试）")
        if wm_next and wm_next > 0:
            save_sync_state(ws, wm_next, len(live_list))
        if retry:
            log.info(f"  仍有 {len(retry)} 个会话未取得分享链接，下次运行会自动重试；勾选「重新采集」可全量重采")
    else:
        inp = text
        if clipboard and read_clipboard_fn:
            inp = read_clipboard_fn()
        elif file:
            try:
                with open(file, "r", encoding="utf-8") as f:
                    inp = f.read()
            except FileNotFoundError:
                log.error(f"输入文件不存在: {file}")
                return 1
            except UnicodeDecodeError as e:
                # 此前的 except Exception: inp = None 把真实原因吞成一句"没有输入内容"
                log.error(f"输入文件解码失败（请确认为 UTF-8 编码）: {file}: {e}")
                return 1
            except OSError as e:
                log.error(f"读取输入文件失败: {file}: {e}")
                return 1
        if not inp or not inp.strip():
            log.error("没有输入内容：请用 --text / --file / --clipboard，或使用 --auto 全自动采集")
            return 1
        for raw_tok in inp.split():
            tok = re.sub(r'^["\'，。；]+|["\'，。；]+$', "", raw_tok)
            if not tok or tok.startswith("#"):
                continue
            buf.append(tok)

    added = buf.added
    buf.flush()
    if auto:
        log.info(f"自动采集完成：生成 {len(added)} 条新链接，重新采集 {refreshed} 条（复用已有链接），内容未变化跳过 {skipped_unchanged} 条，"
                 f"清单已有/重复 {buf.dup} 条，不可分享 {len(unshareable)} 个"
                 + (f"，剪贴板空读重试 {clipboard_retries} 次" if clipboard_retries else "") + " → links.txt")
        if not added and not refreshed and not force:
            log.warn("没有新增链接：队列里的会话此前都已采集过，已被断点续采跳过。要全部重新采集请勾选「重新采集」；如果云端有新会话，请先执行「获取会话列表」(scan) 再采集。")
    else:
        log.info(f"采集完成：新增 {len(added)} 条，重复/无效 {buf.dup} 条 → links.txt（按会话 ID 去重）")
    return 0


# ================= scan（扫描会话列表 → cloud_sessions.json） =================

def cmd_scan(ws, cdp_opts=None, headless=False):
    from cdp import CdpCollector
    drv = CdpCollector(ws, headless=headless, **(cdp_opts or {}))
    try:
        drv.ensure()
        m = drv.wait_ready()
        if not m or not m.get("loggedIn"):
            log.error("尚未登录（或登录态已失效）: 先执行「打开浏览器登录」完成登录，再扫描会话列表。")
            if m:
                log.warn(f"  信号: hasChatInput={m.get('hasChatInput')} loginEntries={m.get('loginEntries')} userEntries={m.get('userEntries')} historyCount={m.get('historyCount')}")
            return 1
        log.info("已连接专属 Chrome，正在获取全部会话…")
        # scan 只消费水位线做整页早停（不推进 —— 推进只在 collect 成功拿到链接时发生）
        sync_scan = load_sync_state(ws)
        try:
            sessions = drv.list_sessions(None, watermark=sync_scan["syncedTo"])
        except TypeError:
            sessions = drv.list_sessions(None)  # 旧驱动未收 watermark 参数
        if sync_scan["syncedTo"] > 0 and sessions:
            log.info(f"  增量基准: 上次枚举水位线 {sync_scan['syncedTo']}（{sync_scan['at'] or '时间未知'}，{sync_scan['sessions']} 条），本次取到 {len(sessions)} 条")
        if not sessions:
            log.warn("扫描到 0 个会话: 若侧边栏确有历史会话，说明定位策略需校准——请执行 probe 并把 probe_report.json 提供给助手校准。")
        cloud = ws.load_cloud()
        cloud["sessions"] = cloud.get("sessions") or []  # sessions:null 防御（load_cloud 已归一化，双保险）
        added = merged = 0
        for s in sessions:
            title = str(s.get("title") or "").strip()
            if not title:
                continue
            sid = s.get("id") or ("title-" + safe_filename(title))
            exist = next((x for x in cloud["sessions"] if x.get("id") == sid), None) \
                or next((x for x in cloud["sessions"] if x.get("title") == title), None)
            if exist:
                exist["title"] = title
                if exist.get("id") != sid:
                    exist["id"] = sid
                if s.get("message_count") is not None:
                    exist["message_count"] = s.get("message_count")
                upd = _num(s.get("update_time"))
                if upd > 0:
                    exist["update_time"] = upd  # 失败预算恢复判定要用（与 Node cmdScan 对齐）
                merged += 1
                continue
            entry = {"id": sid, "title": title, "message_count": s.get("message_count"), "update_time": None}
            upd = _num(s.get("update_time"))
            if upd > 0:
                entry["update_time"] = upd
            cloud["sessions"].append(entry)
            added += 1
        pruned = 0
        before = len(cloud["sessions"])
        if sessions and len(sessions) * 2 >= before:
            seen = set()
            for s in sessions:
                t = str(s.get("title") or "").strip()
                if t:
                    seen.add(s.get("id") or ("title-" + safe_filename(t)))
            cloud["sessions"] = [x for x in cloud["sessions"] if x.get("id") in seen]
            pruned = before - len(cloud["sessions"])
        elif before > len(sessions):
            log.warn(f"  缓存 {before} 条 > 本次扫描 {len(sessions)} 条，覆盖面不足，跳过残留清理（防误删）")
        ws.save_cloud(cloud)
        log.info(f"扫描完成: 共 {len(sessions)} 个会话，新入库 {added} 个，已存在 {merged} 个"
                 + (f"，清理残留 {pruned} 个" if pruned else "") + " → cloud_sessions.json")
        if pruned:
            log.info(f"  已移出云端表 {pruned} 个（网页端已不存在，多为早前已删除的会话）")
        for s in sessions[:200]:
            log.info(f"  - [{s.get('id') or '-'}] {s.get('title')}")
        return 0
    except Exception as e:
        log.error(f"扫描失败: {e}（工作区: {ws.root}）")
        log.error("提示: cloud_sessions.json 的 sessions 不是数组（如为 null）也会导致本错误；"
                  "删除该文件后重扫即可重建（load_cloud 已对 null/非数组归一化，正常不应再触发）。")
        return 1
    finally:
        # 与 GUI act_* 统一约定: 关闭 websocket/读线程并回收本次拉起的 Chrome（M2）
        try:
            drv.close(kill=True)
        except Exception:
            pass


# ================= batch（分批全自动流水线，与 Node 版账本互通） =================

def cmd_batch(ws, size=None, live=False, dry_run=False, yes=False, collector=None, driver=None, once=False, replay_failed=True):
    log.info(f"工作区: {ws.root}")
    size_n = max(1, int(size or settings.BATCH_SIZE))
    if not os.path.exists(ws.linksPath):
        rc = cmd_init(ws, force=False)
        if rc != 0:
            return rc
    # live 且非预演 = 网页端真实删除。此前 yes 收下却从未使用、cmd_delete 恒传 yes=True ——
    # 同步函数跑在 GUI 工作线程里，不引入 input()，这里做成非交互式显式闸门（与 Node cmdBatch 对齐）。
    if live and not dry_run and not yes:
        log.error("即将执行网页端真实删除：请显式传 yes=True 确认（或先 dry_run=True 预演）")
        return 1
    # ④ 账号级租约（与 Node cmdBatch 对齐）: 整个分批流水线（采集+爬取+导出+删除）占住账号;
    # 内层 cmd_collect/cmd_delete 经租约深度计数重入，不会自锁。
    ok_lease, lease_info = acquire_account_lease(ws, command="batch")
    if not ok_lease:
        log.error(f"该账号正被其它任务占用（占用者: {lease_info}）——分批流水线要求账号独占。")
        return 1
    try:
        return _cmd_batch_impl(ws, size_n=size_n, live=live, dry_run=dry_run, yes=yes,
                               collector=collector, driver=driver, once=once,
                               replay_failed=replay_failed)
    finally:
        release_account_lease(ws)


def _cmd_batch_impl(ws, size_n=200, live=False, dry_run=False, yes=False, collector=None, driver=None, once=False, replay_failed=True):
    import socket as _socket
    batch_no = 0
    max_loops = settings.BATCH_MAX_LOOPS
    while batch_no < max_loops:
        state = load_batch_state(ws)
        cloud = ws.load_cloud()
        whitelist = {str(x) for x in ((cloud.get("whitelist") or []) + ([cloud.get("current_session_id")] if cloud.get("current_session_id") else [])) if x}
        all_ids = [str(s.get("id") or "") for s in cloud.get("sessions", [])]
        all_ids = [i for i in all_ids if i and not i.startswith("title-")]
        # 待处理判定走 batch_pendingIds（显式三态 + 重放开关）: done/白名单/in_flight（含他人
        # 活着的认领）不重跑; failed 默认重放（断点续跑语义），replay_failed=False 只处理从未跑过的。
        pending = batch_pending_ids(cloud, state, whitelist, replay=replay_failed)
        done_count = sum(1 for i in all_ids if i in state["completed"])
        if batch_no == 0:
            failed_count = sum(1 for i in all_ids if batch_entry_state(state, i) == "failed")
            log.info(f"分批流水线: 清单 {len(all_ids)} 个 · 账本已完成 {done_count} · 失败待重放 {failed_count}"
                     + ("" if replay_failed else "（本轮不重放: replay_failed=False）")
                     + f" · 白名单保护 {len(whitelist)} 个 · 待处理 {len(pending)} · 每批 {size_n} 个"
                     + (" · DRY-RUN 预演" if dry_run else (" · 含网页端删除" if live else " · 不删除（仅导出验证）")))
            if not pending:
                log.info("没有待处理会话，分批任务结束。")
                return 0
        batch = pending[:size_n]
        if not batch:
            # 第 0 轮之后的循环轮: pending 可能已被上一批清空（此前 batch[0] 直接 IndexError）
            log.info("没有待处理会话，分批任务结束。")
            break
        batch_no += 1
        by_id = {str(s.get("id")): s for s in cloud.get("sessions", [])}
        head = by_id.get(batch[0], {})
        tail = by_id.get(batch[-1], {})
        log.step(f"分批第 {batch_no} 轮: 本批 {len(batch)} 个（待处理剩 {len(pending)}）「{head.get('title') or batch[0]}」→「{tail.get('title') or batch[-1]}」 —— 采集 → 爬取 → 导出 → 验证" + (" → 删除" if live else ""))
        # ① 认领（pending → in_flight）: 只改账本状态、带认领时间戳/主机/PID，不动水位线。
        # 进程中断后残留的认领由 load_batch_state 按租约（BATCH_CLAIM_TTL_MS 超时 / 同主机认领
        # 进程已死）读即回收 → 会话回到 pending 重排队（「in_flight 条目重置为 pending」的落地）。
        def _claim(st):
            now_ms = int(time.time() * 1000)
            for sid in batch:
                ledger_set(st, "in_flight", sid, {"claimedAt": now_ms, "host": _socket.gethostname(),
                                                  "pid": os.getpid(), "command": "batch"})
        update_batch_state(ws, _claim)
        # pending 链 catch 吞错（④①）: 单个阶段的异常只让本批按 fail-closed 记账后继续下一轮,
        # 绝不毒化整条流水线（同批已采成果由各层自己的 finally 落盘保证不丢）。
        stage_errors = []
        for stage_name, stage_fn in (
                ("collect", lambda: cmd_collect(ws, auto=True, collector=collector, ids=batch)),
                ("crawl", lambda: cmd_crawl(ws)),
                ("export", lambda: cmd_export(ws)),
                ("verify", lambda: cmd_verify(ws))):
            try:
                stage_fn()
            except Exception as e:
                stage_errors.append(f"{stage_name}: {e}")
                log.error(f"  [batch] 第 {batch_no} 轮 {stage_name} 阶段异常（本批按 fail-closed 记账，流水线继续）: {e}")
        if dry_run:
            log.warn("[DRY-RUN] 预演模式: 删除只列出、不执行")
            try:
                cmd_delete(ws, targets=batch, yes=True, dry_run=True, by="batch")
            except Exception as e:
                stage_errors.append(f"delete: {e}")
                log.error(f"  [batch] 删除预演异常: {e}")
        elif live:
            try:
                cmd_delete(ws, targets=batch, yes=True, by="batch", driver=driver)
            except Exception as e:
                stage_errors.append(f"delete: {e}")
                log.error(f"  [batch] 删除阶段异常（本批按 fail-closed 记账）: {e}")
        else:
            log.info("未开启删除（仅导出验证模式），本批会话保留在云端")
        # ⑦ 记账（fail-closed + 单一写入边界 + _version 乐观并发）: 只有「明确确认」的终结
        #    （deleted/unshareable 有 manifest 终态背书）与「达上限显式跳过」记 confirmed；
        #    其余一律 failed（B-28 语义），failed 永不进 completed。冲突时 update_batch_state
        #    重读重放本 mutator（fresh load 重新累计计数），绝不盲写覆盖他人更新。
        manifest_after = ws.load_manifest()
        cid_after = {}
        for rec in manifest_after.values():
            if rec.get("conversation_id"):
                cid_after[str(rec["conversation_id"])] = rec
        # 云端清单里的会话 update_time（拿不到就不参与恢复判定）—— 与 Node cmdBatch 对齐
        upd_of = {}
        for s in cloud.get("sessions") or []:
            u = _num(s.get("update_time"))
            if u > 0:
                upd_of[str(s.get("id") or "")] = u

        tail4 = {}

        def _account(st):
            # 本批认领统一释放（①）: 记账是本进程对本批的最终结论 —— 无论终结/重试/跳过，in_flight
            # 都要摘掉（failed 靠 results 账本驱动下一轮重放，不靠残留认领）。
            for sid in batch:
                ledger_del(st, "in_flight", sid)
            cnt = {"done": 0, "skipped": 0, "retried": 0, "failed_n": 0}
            for sid in batch:
                rec = cid_after.get(sid) or manifest_after.get(sid)
                if rec and rec.get("status") == "deleted":
                    ledger_set(st, "completed", sid, {"at": now_str(), "note": "已删除"})
                    ledger_set(st, "results", sid, {"state": "confirmed", "at": now_str(), "note": "已删除"})
                    ledger_del(st, "attempts", sid)
                    ledger_del(st, "failUpd", sid)  # 成功即清计数（延迟到 flush 应用）
                    cnt["done"] += 1
                    continue
                if rec and rec.get("status") == "unshareable":
                    ledger_set(st, "completed", sid, {"at": now_str(), "note": "不可分享: " + (rec.get("last_error") or "")})
                    ledger_set(st, "results", sid, {"state": "confirmed", "at": now_str(),
                                                    "note": "不可分享: " + (rec.get("last_error") or "")})
                    ledger_del(st, "attempts", sid)
                    ledger_del(st, "failUpd", sid)
                    cnt["done"] += 1
                    continue
                n = (st.get("attempts") or {}).get(sid, 0) + 1
                ledger_set(st, "attempts", sid, n)
                upd = upd_of.get(sid, 0)
                # 失败预算: 必须先读旧 failUpd 快照再写新值 —— 顺序反了会让「upd <= failUpd」恒真，恢复分支失效
                prev_fail_upd = _num((st.get("failUpd") or {}).get(sid))
                ledger_set(st, "failUpd", sid, upd or prev_fail_upd)
                recovered = upd > 0 and upd > prev_fail_upd  # 会话自上次失败后又有新更新
                if n >= settings.BATCH_MAX_ATTEMPTS and not recovered:
                    ledger_set(st, "completed", sid, {"at": now_str(), "note": f"连续 {n} 轮未能终结且会话无更新，跳过（删除 batch_state.json 后可重试）"})
                    ledger_set(st, "results", sid, {"state": "confirmed", "at": now_str(), "note": f"达 {n} 轮上限显式跳过（会话无更新）"})
                    cnt["skipped"] += 1
                    log.info(f"  [{sid}] 连续 {n} 轮未终结，登记跳过（会话无新更新，重试无意义）")
                elif n >= settings.BATCH_MAX_ATTEMPTS:
                    # 达上限但会话有新内容: 清零重新给预算, 避免「用户又聊了几句」的会话被永久跳过
                    ledger_set(st, "attempts", sid, 0)
                    ledger_set(st, "results", sid, {"state": "failed", "at": now_str(),
                                                    "note": f"达 {n} 轮上限但有更新（update_time={upd} > {prev_fail_upd}），重置预算续试"})
                    cnt["retried"] += 1
                    log.info(f"  [{sid}] 虽已达 {n} 轮，但会话有新更新（update_time={upd} > 上次失败 {prev_fail_upd}），重置重试预算继续处理")
                else:
                    note = f"第 {n} 轮未终结，留待重试" + (f"（阶段异常: {stage_errors[-1]}）" if stage_errors else "")
                    ledger_set(st, "results", sid, {"state": "failed", "at": now_str(), "note": note})
                    cnt["failed_n"] += 1
                    cnt["retried"] += 1
            tail4.update(cnt)  # 与 Node 同构: 计数经 mutator 闭包带出（冲突重放时 fresh 覆盖）
            return cnt

        update_batch_state(ws, _account)
        state_after = load_batch_state(ws)
        log.info(f"第 {batch_no} 轮完成: 终结 {tail4['done']} · 留待重试 {tail4['retried']}（其中 fail-closed 记账 {tail4['failed_n']}） · 达上限跳过 {tail4['skipped']} · 账本累计完成 {len(state_after['completed'])}"
                 + (f" · 阶段异常 {len(stage_errors)} 项" if stage_errors else ""))
        if once:
            break
        cloud_now = ws.load_cloud()
        wl_now = {str(x) for x in ((cloud_now.get("whitelist") or []) + ([cloud_now.get("current_session_id")] if cloud_now.get("current_session_id") else [])) if x}
        if not tail4["retried"] and not batch_pending_ids(cloud_now, state_after, wl_now, replay=replay_failed):
            log.info("全部会话处理完毕，分批任务结束。")
            break
    if batch_no >= max_loops:
        log.warn(f"达到轮数上限（{max_loops}），剩余会话下次继续（账本已保存，直接重跑即可断点续跑）")
    return 0


# ================= 账号管理 =================

def add_account(root, reg, name=None):
    import re as _re
    existing = {a["id"] for a in reg["accounts"]}
    n = 2
    while f"acc-{n}" in existing:
        n += 1
    acc_id = f"acc-{n}"
    if not _re.match(r"^[a-z0-9][a-z0-9_-]{0,31}$", acc_id):
        raise ValueError(f"账号 ID 非法: {acc_id}")
    used_ports = {a.get("cdpPort") for a in reg["accounts"]}
    port = 9222
    while port in used_ports:
        port += 1
    acc = {
        "id": acc_id, "name": name or acc_id,
        "workspaceRoot": f"{ACCOUNTS_DIR}/{acc_id}/workspace",
        "profileDir": f"{ACCOUNTS_DIR}/{acc_id}/chrome-profile",
        "cdpPort": port, "createdAt": now_str(),
    }
    reg["accounts"].append(acc)
    save_registry(root, reg)
    account_workspace(root, acc).ensure_dirs()
    return acc


def remove_account(root, reg, acc_id, purge=False):
    if acc_id == reg.get("defaultAccountId"):
        raise ValueError("不能移除默认账号")
    acc = next((a for a in reg["accounts"] if a["id"] == acc_id), None)
    if not acc:
        raise ValueError(f"账号不存在: {acc_id}")
    if purge:
        import shutil
        root_abs = os.path.abspath(root)
        # accounts/<id> 由 acc_id 拼出 —— load_registry 的 ID 校验堵住注入源头，这里是兜住
        # 已入库越界值的第二道容器校验（与 Node removeAccount 一致）:
        # 待删路径不得等于注册表根/文件系统根，必须是 <root> 的严格子路径，否则宁可手工修正。
        # 校验与删除先于注册表变更: 抛错时不留下"账号已摘除但数据还在"的半程状态。
        base = os.path.abspath(os.path.join(root_abs, ACCOUNTS_DIR, acc_id))
        fs_root = os.path.abspath(os.sep)
        if base == root_abs or base == fs_root or base.rstrip(os.sep) == os.path.splitdrive(base)[0]:
            raise ValueError(f"拒绝移除账号 {acc_id}: 待删路径 {base} 是注册表根或文件系统根，"
                             "疑似 accounts.json 被改坏；请先手工修正 accounts.json")
        if not base.startswith(root_abs + os.sep):
            raise ValueError(f"拒绝移除账号 {acc_id}: 待删路径 {base} 不在注册表根 {root_abs} 之内，"
                             "疑似 accounts.json 被改坏；请先手工修正 accounts.json")
        if os.path.exists(base):
            shutil.rmtree(base, ignore_errors=True)
    reg["accounts"] = [a for a in reg["accounts"] if a["id"] != acc_id]
    save_registry(root, reg)
    return acc


def cmd_run_pipeline(ws, auto=False, auto_delete=False, dry_run=False, collector=None, live=False, force=False, only=None):
    """一键流水线（与 Node cmdRun 对应）"""
    log.info(f"工作区: {ws.root}")
    if not os.path.exists(ws.linksPath):
        rc = cmd_init(ws, force=False)
        if rc != 0:
            return rc
    if auto:
        log.step(f"① 采集层(自动) —— {'连接专属 Chrome 遍历网页会话列表' if live else '遍历会话列表'}自动生成分享链接" + ("（force: 已采集过的重新采集）" if force else ""))
        cmd_collect(ws, auto=True, collector=collector, only=only, force=force)
    else:
        log.step("① 采集层 —— links.txt（GUI 半自动采集的产物；collect 可追加，--auto 可全自动）")
        log.info(f"清单链接 {len(read_links(ws.linksPath))} 条")
    log.step("② 爬取层 —— 抓取 thread 页面（重试 + 断点续爬）")
    cmd_crawl(ws)
    log.step("③ 解析+渲染层 —— 两层 JSON 解析 → 每会话一夹（HTML+MD）")
    cmd_export(ws)
    log.step("④ 验证层 —— 文件完整性 + 消息数与云端比对")
    cmd_verify(ws)
    # 仅显式 auto_delete=True 才进入清理层。此前 auto=True 且 live=False 会被隐式带进删除层,
    # 导致「全自动(不删除)」按钮实际执行删除, 与 GUI 的 DELETE 闸门/文案直接矛盾（P1）。
    eff_auto_delete = bool(auto_delete)
    if dry_run:
        # dry_run 只在删除层被消费: 未启用自动删除时它是死参数 —— 必须点破（与 Node cmdRun 对齐），
        # 否则用户以为已预演过、带着"预演过了"的错误安心去跑真实删除。
        log.warn("DRY-RUN 预演模式：所有删除操作只列出、不执行" if eff_auto_delete else
                 "DRY-RUN 只作用于删除层：本次未启用自动删除，不会产出「将删除清单」——请与「网页端删除」同用")
    if eff_auto_delete:
        log.step(f"⑤ 清理层(自动) —— {'网页端' if live else ''}已验证会话自动删除（白名单/完整性校验强制生效）")
        cmd_delete(ws, all_verified=True, yes=True, dry_run=dry_run, by="auto", driver=collector if live else None)
    else:
        log.step("⑤ 清理层 —— 未执行（安全默认）")
    log.step("⑥ 报告 —— 统计与失败队列")
    cmd_report(ws)
    return 0

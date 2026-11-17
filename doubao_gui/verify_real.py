# -*- coding: utf-8 -*-
"""真实环境连通性验证: 附着指定账号的专属 Chrome, 检查登录态。用法: py verify_real.py [账号ID]

退出码: 0=验证通过（已登录且 recent_conv 可捕获）；2=验证失败（未登录/信号缺失/超时）；
1=参数错误。此前所有失败路径都退 0 并打印 VERIFY_DONE, 与真正通过无法区分 —— 现在末尾
输出 VERIFY:PASS / VERIFY:FAIL 供脚本断言。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from core import load_registry, account_workspace
from cdp import CdpCollector, close_chrome, RECENT_CONV_URL_FN

root = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "doubao_workspace"))
reg = load_registry(root)
want_id = sys.argv[1] if len(sys.argv) > 1 else reg.get("defaultAccountId")
acc = next((a for a in reg["accounts"] if a["id"] == want_id), None)
if not acc:
    print(f"账号不存在: {want_id}（可用: {', '.join(a['id'] for a in reg['accounts'])}）")
    sys.exit(1)
ws = account_workspace(root, acc)
drv = CdpCollector(ws, port=acc.get("cdpPort"), profile_dir=os.path.join(root, acc.get("profileDir")))
conn = None
ok = False
try:
    conn = drv.ensure()
    print(f"[1] 附着成功: port={acc.get('cdpPort')} spawned_pid={conn.get('spawned_pid')}")
    m = drv.wait_ready() or {}
    ok = bool(m.get("loggedIn"))
    print(f"[2] 登录态: loggedIn={m.get('loggedIn')} hasChatInput={m.get('hasChatInput')} loginEntries={m.get('loginEntries')} userEntries={m.get('userEntries')} historyCount={m.get('historyCount')}")
    try:
        url = drv.eval_js(RECENT_CONV_URL_FN)
        recent_ok = bool(url)
    except Exception as e:
        print(f"[3] recent_conv URL 捕获异常: {e}")
        recent_ok = False
    ok = ok and recent_ok
    print(f"[3] recent_conv URL 捕获: {'OK (' + url[:80] + '...)' if recent_ok else '本页未调用过（登录后 scan 会自动刷新捕获）→ 计入 FAIL'}")
    print("VERIFY:" + ("PASS" if ok else "FAIL"))
    sys.exit(0 if ok else 2)
finally:
    # 契约顺序（cdp.py close 注释）: 先关 websocket+读线程, 再回收本次拉起的 Chrome。
    # 此前先 close_chrome 再 drv.close(), 顺序违背契约。
    drv.close()
    if conn is not None and conn.get("spawned_pid"):
        close_chrome(conn["spawned_pid"])

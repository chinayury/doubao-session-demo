# -*- coding: utf-8 -*-
"""dedup 包 —— 指纹与过滤器（① 借鉴 feapder 拆包边界: dedup）。

采集清单的指纹口径集中在这里: 会话 ID 提取（extract_session_id）、链接规范化
（normalize_link）、清单读取（read_links）。collect/去重判定统一走本包，
不允许在编排层散落第二套 ID 提取逻辑（禁止重复定义）。
"""
import os
import re

# ================= 采集清单 links.txt =================

LINKS_HEADER = "\n".join([
    "# links.txt —— 采集层产物（GUI 半自动：在豆包里点 [..] → 复制 → 复制分享链接 → 落盘到本清单）",
    "# 支持：http(s) 分享链接 / file:// / 本地路径；# 开头为注释行",
    "",
])

SAMPLE_LINK_NAMES = ["cur001", "a001", "b002", "c003"]
LINKS_TEXT = LINKS_HEADER + "\n".join(f"sample_data/thread_{n}.html" for n in SAMPLE_LINK_NAMES) + \
    "\n# 注：d004（Anolis 8.9 重置 root 密码）故意不在清单中 → 用于演示「剩余未爬」\n"


def read_links(links_path):
    if not os.path.exists(links_path):
        return []
    # 增补轮十九 B1: 手工编辑的清单可有整行重复——去重（保留首次出现顺序），与 Node readLinks 对齐
    seen, out = set(), []
    with open(links_path, "r", encoding="utf-8") as f:
        for ln in f.read().splitlines():
            t = ln.strip()
            if not t or t.startswith("#") or t in seen:
                continue
            seen.add(t)
            out.append(t)
    return out


def _is_unc_token(tok):
    """S7: Windows UNC 形态（\\\\host\\share 或 //host/share —— win32 等价）。"""
    s = str(tok or "")
    if s.startswith("\\\\"):
        return True
    return s.startswith("//") and len(s) > 2 and s[2] not in ("/", "\\")


def normalize_link(tok, ws):
    # S7: UNC 形态直接判无效 —— os.path.exists 对 \\\\host\\share 会发起 SMB 出站连接并自动
    # NTLM 认证（恶意共享工作区的 links.txt 可让用户机器向攻击者泄漏凭据材料），不可达时
    # 每 token 阻塞 ~22s 可拖死整轮采集。必须在任何 exists/realpath 之前拦截。
    if _is_unc_token(tok):
        return None
    if re.match(r"^https?://", tok, re.I) or tok.startswith("file://"):
        return tok
    if os.path.exists(tok):
        return tok
    p = os.path.join(ws.root, tok)
    if os.path.exists(p):
        return tok
    return None


def extract_session_id(url):
    raw = str(url)
    u = re.split(r"[?#]", raw)[0]
    u = u.rstrip("/\\")
    stem = u.replace("\\", "/").split("/")[-1] or "session"
    stem = re.sub(r"\.(html?|json|txt)$", "", stem, flags=re.I)
    stem = re.sub(r"^thread[_-]?", "", stem, flags=re.I)
    # 裸域名（https://doubao.com）不要被当成会话 ID: 取最后一段时它等于主机名，
    # 会让 links.txt 里手写的无路径链接凭空造出一个叫 "doubao.com" 的会话
    # （v1.0.0 与 Node 端 extractSessionId 同步修）。
    if re.match(r"^https?://", raw, flags=re.I):
        host = re.split(r"[/\\?#]", re.sub(r"^https?://", "", raw, flags=re.I))[0].lower()
        if stem.lower() == host:
            return "session"
    return stem or "session"

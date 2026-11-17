# -*- coding: utf-8 -*-
"""mock.py —— 离线样例数据 + mock 采集驱动（无需登录的演示/回归）。"""
import json

from setting import (BLOCK_TEXT, BLOCK_THINKING, BLOCK_SEARCH, BLOCK_LINK, BLOCK_FILE)
from utils import html_escape, now_str


def _tb(text):
    return {"block_type": BLOCK_TEXT, "text_block": {"text": text}}


def _think(text):
    return {"block_type": BLOCK_THINKING, "thinking_block": {"text": text}}


def _search(items):
    return {"block_type": BLOCK_SEARCH, "search_block": {"search_results": items}}


def _link(items):
    return {"block_type": BLOCK_LINK, "link_reader_block": {"results": items}}


def _fileop(ops):
    return {"block_type": BLOCK_FILE, "file_operation_block": {"operations": ops}}


def _msg(user_type, blocks, mid):
    return {"message_id": mid, "user_type": user_type, "blocks": blocks}


def make_thread_page(snapshot):
    """合成页: <script>window.__INITIAL_STATE__ = {..., "message_snapshot": "<两层编码 JSON 字符串>"}</script>"""
    inner = json.dumps(snapshot, ensure_ascii=False)
    state = {"convo": {"message_snapshot": inner}, "cur_user": "VIDO6t"}
    return ('<!DOCTYPE html>\n<html lang="zh-CN">\n<head><meta charset="utf-8">'
            f"<title>{html_escape(str(snapshot.get('title') or ''))}</title></head>\n"
            '<body><div id="app"><!-- 模拟 SPA 骨架：真实页面布局由 CDN 的 CSS/JS 渲染，离线打开即乱 --></div>\n'
            f"<script>window.__INITIAL_STATE__ = {json.dumps(state, ensure_ascii=False)};</script>\n"
            "</body></html>\n")


def make_real_share_page(snapshot):
    """真实分享页形态: <script data-fn-args="<HTML 实体 + 多层 JS 转义>">，message_snapshot 是对象、消息用 content_block。"""
    router_data = json.dumps({"message_snapshot": snapshot}, ensure_ascii=False)
    fn_arg = json.dumps(router_data, ensure_ascii=False)
    attr = f'["thread_x/page",[{{"key":"shareInfo","routerDataFnName":"p","routerDataFnArgs":[{fn_arg}]}}]]'
    return ('<!DOCTYPE html>\n<html lang="zh-CN">\n<head><meta charset="utf-8"><title>share</title></head>\n'
            '<body><div id="app"></div>\n'
            f'<script async data-fn-name="mergeLoaderData" data-fn-args="{html_escape(attr)}"></script>\n'
            "</body></html>\n")


def truncate_page(page):
    i = page.find("@@CUT@@")
    return page[:i + 3] if i >= 0 else page


def build_sample_pages():
    cur001 = {
        "title": "当前活跃会话（请勿删除）",
        "message_list": [
            _msg(1, [_tb("帮我整理一下今天的待办事项")], "m1"),
            _msg(2, [
                _fileop([{"action": "创建", "file_name": "todo-2026-09-26.md"}]),
                _tb("已为你创建今日待办：\n1) 复盘流水线 demo\n2) 验证导出文件完整性\n3) 清理云端会话前先跑一遍 verify"),
            ], "m2"),
        ],
    }
    a001 = {
        "title": "模型分发平台替代项目推荐",
        "message_list": [
            _msg(1, [_tb("有没有能替代自建模型分发平台的开源项目？帮我联网查一下最新方案")], "m1"),
            _msg(2, [
                _think("用户想找开源的模型网关/分发平台。先联网搜索主流方案，再按部署成本与协议兼容性给推荐。"),
                _search([
                    {"title": "LiteLLM Proxy：统一 100+ 模型的 API 网关", "url": "https://example.com/litellm", "snippet": "OpenAI 协议兼容，支持路由、限流与预算控制。"},
                    {"title": "OpenRouter 的三个开源平替方案", "url": "https://example.com/openrouter-alt", "snippet": "对比 LocalAI、LiteLLM、Portkey 的网关能力。"},
                ]),
                _link([{"title": "LiteLLM 官方文档（快速开始）", "url": "https://example.com/litellm-docs"}]),
                _tb("推荐两个：\n1) LiteLLM Proxy——&quot;统一网关&quot;思路，OpenAI 协议直接兼容；\n2) LocalAI——纯本地部署，离线可用。"),
            ], "m2"),
            _msg(1, [_tb("LiteLLM 支持本地部署吗？")], "m3"),
            _msg(2, [_tb("支持：pip 安装后单进程即可跑，也提供 Docker 镜像，可对接 vLLM / Ollama 后端。")], "m4"),
        ],
    }
    b002 = {
        "title": "qwen2.5:14b 部署调参笔记",
        "message_list": [
            _msg(1, [_tb("qwen2.5:14b 在 24G 显存上怎么调参？")], "m1"),
            _msg(2, [
                _think("24G 显存跑 14B 模型：优先考虑量化与上下文长度，再看并发。"),
                # 双重编码示例（对应原文踩坑 #4，与 Node buildSamplePages 夹具一致）:
                # text 字段本身又是一层 JSON。渲染器 dig→deep_json_loads→text_of 会取 content 进正文
                # （source 元数据与 Node 端一样不进 md，selftest 断言的是解出的 content）。
                _tb(json.dumps({"content": "建议：上下文 8K 起步；批量大小建议从 8 开始；开启 KV Cache 量化。",
                                "source": "内部调参手册 v3"}, ensure_ascii=False)),
            ], "m2"),
            _msg(1, [_tb("显存还不够怎么办？")], "m3"),
            _msg(2, [_tb("退一步用 Q4 量化版，或把上下文降到 4K；再不够就上双卡流水线并行。")], "m4"),
        ],
    }
    c003_snapshot = {
        "title": "NVIDIA K系列显卡参数对比",
        "message_list": [
            _msg(1, [_tb("整理一下 NVIDIA K 系列数据中心显卡的关键参数对比")], "m1"),
            _msg(2, [_tb("K 系列关键参数对比如下（显存/带宽/互联）：\n@@CUT@@（此处之后的内容在真实场景中因传输截断而丢失）")], "m2"),
        ],
    }
    pages = {}
    for sid, snap in (("cur001", cur001), ("a001", a001), ("b002", b002)):
        pages[f"thread_{sid}.html"] = make_thread_page(snap)
    pages["thread_c003.html"] = truncate_page(make_thread_page(c003_snapshot))
    return pages


def build_cloud():
    return {
        "note": "模拟云端会话清单：删除操作只改这个文件（demo 安全边界），真实环境需对接平台接口",
        "exported_at": now_str(),
        "current_session_id": "cur001",
        "whitelist": ["当前活跃会话（请勿删除）"],
        "sessions": [
            {"id": "cur001", "title": "当前活跃会话（请勿删除）", "message_count": 2},
            {"id": "a001", "title": "模型分发平台替代项目推荐", "message_count": 4},
            {"id": "b002", "title": "qwen2.5:14b 部署调参笔记", "message_count": 5},
            {"id": "c003", "title": "NVIDIA K系列显卡参数对比", "message_count": 6},
            {"id": "d004", "title": "Anolis 8.9 重置 root 密码", "message_count": 620},
        ],
    }


class MockCollector:
    """离线 mock 驱动：sample_data 充当分享链接产物，模拟剪贴板首读为空与 >500 条限制。"""

    name = "mock-gui"

    def __init__(self, ws=None):
        self.ws = ws
        self.clipboard_reads = {}

    def list_sessions(self, cloud, watermark=0):
        # watermark 与 cdp 驱动契约对齐（增量水位线）; mock 无增量概念, 忽略之
        return cloud.get("sessions", [])

    def produce_share_link(self, session):
        if (session.get("message_count") or 0) > 500:
            return {"ok": False, "terminal": True, "reason": "平台限制: 消息数>500，豆包不支持生成分享链接"}
        import os
        rel = f"sample_data/thread_{session['id']}.html"
        if self.ws and not os.path.exists(os.path.join(self.ws.root, rel)):
            return {"ok": False, "reason": f"离线演示缺样例页 {rel}：mock 驱动仅适用于 sample_data 里的样例会话；真实会话请改用 CDP 驱动"}
        n = self.clipboard_reads.get(session["id"], 0) + 1
        self.clipboard_reads[session["id"]] = n
        if session["id"] == "a001" and n == 1:
            return {"ok": False, "reason": "clipboard-empty"}
        return {"ok": True, "url": rel}

# -*- coding: utf-8 -*-
"""buffer 包 —— 队列与 flush（① 借鉴 feapder 拆包边界: buffer）。

采集清单 links.txt 的「待处理队列」抽象: 半自动/自动采集共用同一套追加去重指纹，
缓冲在本对象里，一轮采集收尾统一 flush 落盘（此前散在 pipeline 的 seen_strs/seen_ids/added
三件套收敛于此，禁止在编排层重写第二套去重）。
"""
import os

from dedup import extract_session_id, normalize_link, LINKS_HEADER


class LinksBuffer:
    """清单链接缓冲: append 时按「URL 串 + 会话 ID 指纹」双重去重，flush 原子追加落盘。"""

    def __init__(self, ws, existing=None):
        self.ws = ws
        existing = existing if existing is not None else []
        self.existing = list(existing)
        self.seen_strs = set(self.existing)
        self.seen_ids = {extract_session_id(x) for x in self.existing}
        self.added = []
        self.dup = 0

    def append(self, tok):
        """追加一条链接/本地路径: 规范化失败或指纹已见 → 计 dup 返回 False。"""
        norm = normalize_link(tok, self.ws)
        if not norm:
            self.dup += 1
            return False
        if norm in self.seen_strs or extract_session_id(norm) in self.seen_ids:
            self.dup += 1
            return False
        self.seen_strs.add(norm)
        self.seen_ids.add(extract_session_id(norm))
        self.added.append(norm)
        return True

    def __len__(self):
        return len(self.added)

    def flush(self):
        """把缓冲追加到 links.txt（无清单文件先写表头）。返回本轮新增条数。"""
        if not self.added:
            return 0
        if not self.existing and not os.path.exists(self.ws.linksPath):
            with open(self.ws.linksPath, "w", encoding="utf-8") as f:
                f.write(LINKS_HEADER)
        with open(self.ws.linksPath, "a", encoding="utf-8") as f:
            f.write("\n".join(self.added) + "\n")
        n = len(self.added)
        self.existing.extend(self.added)
        self.added = []
        return n

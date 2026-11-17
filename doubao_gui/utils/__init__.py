# -*- coding: utf-8 -*-
"""utils 包 —— 通用小工具（① 借鉴 feapder 拆包边界: utils）。

平铺脚本布局: 脚本目录在 sys.path 前列，`from utils import log` 命中本包。
统一入口约定: log/sleep/rand/now_str/safe_filename/HTML 转义/宽松数值解析/JSON 深解
只在这里定义（禁止重复定义），core/pipeline/cdp/publish_wp 等编排模块从这里 import。
"""
import json
import random
import re
import time
from datetime import datetime


# ================= 日志（控制台 + 订阅者，GUI 借此实时显示） =================

class LogBus:
    def __init__(self):
        self.subscribers = []

    def _emit(self, level, msg):
        line = {"level": level, "msg": msg, "ts": datetime.now().strftime("%H:%M:%S")}
        for fn in list(self.subscribers):
            try:
                fn(line)
            except Exception:
                pass

    def info(self, m):
        print(f"[INFO] {m}")
        self._emit("info", m)

    def warn(self, m):
        print(f"[WARN] {m}")
        self._emit("warn", m)

    def error(self, m):
        print(f"[ERROR] {m}")
        self._emit("error", m)

    def step(self, t):
        print(f"\n===== {t} =====")
        self._emit("step", t)


log = LogBus()


def sleep(ms):
    time.sleep(ms / 1000.0)


def rand(a, b):
    return random.randint(a, b)


def now_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def safe_filename(name):
    # 控制字符（\x00-\x1f/\x7f）会击穿 Windows 文件名规则（如 \n 让目录创建语义错乱），先剔除再走非法字符替换
    s = re.sub(r"[\x00-\x1f\x7f]", "", str(name or ""))
    s = re.sub(r'[\\/:*?"<>|]', "-", s)
    s = re.sub(r"\s+", " ", s).strip().strip(". ")
    if not s:
        s = "untitled"
    reserved = {"CON", "PRN", "AUX", "NUL"} | {f"COM{i}" for i in range(1, 10)} | {f"LPT{i}" for i in range(1, 10)}
    if s.split(".")[0].upper() in reserved:
        s = "_" + s
    # 截断到 80 字符后尾部可能又留下点/空格（Windows 不允许文件名以它们结尾），必须再清一次
    s = s[:80].rstrip(". ")
    return s or "untitled"


ENTITY_MAP = {"quot": '"', "amp": "&", "apos": "'", "lt": "<", "gt": ">", "nbsp": " "}


def html_unescape(s):
    def repl(m):
        name = m.group(1).lower()
        if name in ENTITY_MAP:
            return ENTITY_MAP[name]
        if name.startswith("#x"):
            try:
                return chr(int(name[2:], 16))
            except ValueError:
                return m.group(0)
        if name.startswith("#"):
            try:
                return chr(int(name[1:]))
            except ValueError:
                return m.group(0)
        return m.group(0)

    return re.sub(r"&(quot|amp|apos|lt|gt|nbsp|#\d+|#x[0-9a-fA-F]+);", repl, str(s))


def html_escape(s, quote=True):
    t = str(s if s is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    if quote:
        t = t.replace('"', "&quot;").replace("'", "&#39;")
    return t


def deep_json_loads(value, max_layers=4):
    for _ in range(max_layers):
        if not isinstance(value, str):
            break
        s = value.strip()
        if not s or s[0] not in '{["':
            break
        try:
            decoded = json.loads(s)
        except Exception:
            break
        if decoded == value:
            break
        value = decoded
    return value


def dig(obj, *keys_path):
    cur = obj
    for k in keys_path:
        if isinstance(cur, str):
            cur = deep_json_loads(cur)
        if not isinstance(cur, dict):
            return None
        cur = cur.get(k)
        if cur is None:
            return None
    if isinstance(cur, str):
        cur = deep_json_loads(cur)
    return cur


def text_of(val):
    if val is None:
        return ""
    if isinstance(val, (dict, list)):
        if isinstance(val, list):
            return "\n".join(text_of(x) for x in val)
        for k in ("text", "content", "value", "body"):
            if isinstance(val.get(k), str):
                return val[k]
        return json.dumps(val, ensure_ascii=False, indent=2)
    return str(val)


def num_or_none(v):
    """宽松数值解析（Node Number() 语义）: 解析不了/非正数返回 None。"""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f != f or f in (float("inf"), float("-inf")) or f <= 0:
        return None
    return int(f) if f == int(f) else f


def as_int(v):
    """宽松 int 化: 手改过的 manifest/cloud 可能存 "12"/"12.0"/None/垃圾串,
    直接 int() 会抛 ValueError 击穿整个 cmd_verify。解析失败返回 None（跳过比对）。"""
    if isinstance(v, bool):
        return int(v)
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f != f or f in (float("inf"), float("-inf")):
        return None
    return int(f)


# 兼容别名: 既有调用点用带下划线的私有名（core._num_or_none/_as_int），统一入口收敛后保留别名
_num_or_none = num_or_none
_as_int = as_int

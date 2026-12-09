# -*- coding: utf-8 -*-
"""doubao_gui.py —— 豆包会话工具 Python GUI 版 · Session Atelier 视觉体系 v3。

视觉: 墨玉青主色·暖杏纸底 · 全高左侧栏(品牌块/账号卡/编号章导航) + 顶部上下文条 + 多卡片分区(浅色主题)。
功能与 Node 版 Web 控制台对齐: ①账号接入 ②流水线作业 ③数据台账 ④事件日志流 ⑤执行队列 ⑥危险操作。
工作区数据格式与 Node 版完全互通(同一 doubao_workspace)。

用法:
  py -X utf8 doubao_gui.py            # 默认工作区 = 项目目录 doubao_workspace
  py -X utf8 doubao_gui.py --workspace <目录>
"""
import os
import queue
import sys
import threading
import time
import shutil
import json
import weakref
import tkinter as tk
from tkinter import ttk, messagebox

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from core import (TOOL_NAME, TOOL_VERSION, STATUS_LABELS, log, load_registry,
                  account_workspace, cmd_report, package_exports, cmd_verify,
                  read_links, DEFAULT_CDP_PORT)
from pipeline import (cmd_scan, cmd_collect, cmd_batch, cmd_run_pipeline,
                      add_account, remove_account)
from publish_wp import cmd_publish as wp_cmd_publish
from cdp import CdpCollector, CdpClient, cdp_alive
from browser import (find_browser, load_manifest as load_browser_manifest, download_runtime,
                     iter_sources as iter_browser_sources, SOURCE_LABELS, iter_runtime_roots,
                     _cleanup_stale_staging, _prune_registered_versions)
from mock import MockCollector

PKG_DIR = os.path.dirname(os.path.abspath(__file__))


def _default_workspace():
    """PyInstaller 冻结后 __file__ 在解包临时目录里, 工作区必须落在 exe 同目录（便携约定）。"""
    if getattr(sys, "frozen", False):
        base = os.path.dirname(os.path.abspath(sys.executable))
    else:
        base = os.path.join(PKG_DIR, "..")
    return os.path.abspath(os.path.join(base, "doubao_workspace"))


DEFAULT_WS = _default_workspace()

# ---- Session Atelier 视觉体系 v3 · 墨玉·暖杏 · 侧栏 + 上下文条 ----
C_ACCENT = "#14655B"        # 主色: 墨玉青
C_ACCENT_DK = "#0C4A42"     # 主色加深: 品牌块/按压态
C_ACCENT_HV = "#1E7A6F"     # 主色提亮: 悬停态
C_GOLD = "#9C731D"          # 赭金点缀: 眉题/英文题标
C_CHIP = "#E7EFE8"          # 主色浅底: 编号章/选中导航
C_SEL = "#DCE9DF"           # 列表选中行底
C_BG = "#F5EFE3"            # 页面底色: 暖杏纸
C_CARD = "#FFFDF7"          # 卡片: 米白
C_SIDE = "#F2EAD9"          # 侧栏底: 浅砂纸
C_LINE = "#E3D9C4"          # 细分隔线
C_LINE2 = "#CFC3A8"         # 粗分隔线/描边
C_FIELD = "#FBF6EA"         # 输出控制台浅底
C_STRIPE = "#F8F3E7"        # 列表斑马纹/注脚底
C_HOVER = "#F3EDE0"         # 悬停底
C_INK = "#1F2B26"           # 主文字: 墨玉黑绿
C_BODY = "#3E4C46"          # 次级文字
C_MUTED = "#6E7F78"         # 弱化文字
C_DANGER = "#B03226"        # 危险: 赭红
C_DANGER_DK = "#8C261C"     # 危险加深
C_DANGER_BG = "#FAEBE3"     # 危险浅底
C_WARN_BG = "#FBF1D9"       # 提示条浅底
C_WARN_FG = "#92610E"       # 提示条文字
F_BASE = ("Microsoft YaHei UI", 10)
F_SMALL = ("Microsoft YaHei UI", 9)
F_TITLE = ("Microsoft YaHei UI", 14, "bold")
F_TOP = ("Microsoft YaHei UI", 13, "bold")
F_CAP = ("Microsoft YaHei UI", 10, "bold")
F_NAV = ("Microsoft YaHei UI", 10)
F_BTN = ("Microsoft YaHei UI", 9, "bold")
F_EN = ("Consolas", 7, "bold")
F_MONO = ("Consolas", 9)
F_CHIP = ("Consolas", 9, "bold")    # 编号章: 方角数字方块
F_GLYPH = ("Segoe UI Symbol", 11)   # 统一单色图标

# 页面元数据: 编号章 + 页名 + 副题（编号章替代旧字符图标, 与 Web 控制台 01-08 编号语言对齐）
PAGE_META = {
    "access": ("01", "账号接入", "浏览器登录 · Cookie 持久化 · 多账号隔离"),
    "pipe": ("02", "流水线作业", "扫描 → 采集 → 爬取 → 验证 → 发布 · 单任务串行执行"),
    "data": ("03", "数据台账", "会话清单 · 状态统计 · 导出产物"),
    "logs": ("04", "事件日志流", "实时日志流 · 全量滚动 · 自动跟随"),
    "queue": ("05", "执行队列", "已提交任务与执行状态 · 同一时间只运行一个"),
    "danger": ("06", "危险操作", "数据重置与登录态清除 · 不可撤销 · 需键入 DELETE"),
}
NAV_ITEMS = [(k, PAGE_META[k][0], PAGE_META[k][1])
             for k in ("access", "pipe", "data", "logs", "queue", "danger")]


def parse_args(argv):
    ws = DEFAULT_WS
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--workspace":
            if i + 1 >= len(argv):
                # 此前漏值静默保持默认工作区 —— 用户以为在操作指定目录，实际写进了默认目录
                print("错误: --workspace 需要一个目录参数（如 --workspace D:\\data\\ws）")
                sys.exit(2)
            ws = os.path.abspath(argv[i + 1])
            i += 2
            continue
        if a.startswith("--workspace="):
            v = a.split("=", 1)[1].strip()
            if not v:
                print("错误: --workspace= 需要一个目录参数（如 --workspace=D:\\data\\ws）")
                sys.exit(2)
            ws = os.path.abspath(v)
            i += 1
            continue
        i += 1
    return ws


class TaskRunner:
    """后台任务队列: 同一时间只执行一个任务（与 Node 控制台同账号串行等价的保守策略）。"""

    def __init__(self, on_update):
        self.q = queue.Queue()
        self.tasks = []
        self.current = None
        self.on_update = on_update  # 任务状态每次跃迁(queued→running→done/failed)都会回调
        self.counter = 0
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def submit(self, label, fn):
        self.counter += 1
        task = {"id": f"t-{self.counter}", "label": label, "status": "queued", "started": "", "error": None}
        self.tasks.insert(0, task)
        self.tasks[:] = self.tasks[:200]
        self.q.put((task, fn))
        return task

    def stop(self):
        """投停止哨兵让 _loop 退出（App 关闭时调用）—— 此前 daemon 线程永不退出,
        每个 App 实例都常驻一条线程, 反复实例化（冒烟/自动化）线程持续累积。"""
        self.q.put(None)

    def _loop(self):
        while True:
            item = self.q.get()
            if item is None:
                break  # 停止哨兵
            task, fn = item
            self.current = task
            task["status"] = "running"
            task["started"] = time.strftime("%H:%M:%S")
            # P7: 开跑也要推送一次状态。此前只在任务结束时回调, UI 永远收不到 running 事件,
            # _poll 的 running 分支成了死代码 —— 状态条/队列页看不到「运行中」。
            try:
                self.on_update(task)
            except Exception:
                pass
            try:
                fn()
                task["status"] = "done"
            except Exception as e:
                task["status"] = "failed"
                task["error"] = str(e)
                log.error(f"任务 {task['label']} 异常: {e}")
            self.current = None
            try:
                self.on_update(task)
            except Exception:
                pass


class App:
    def __init__(self, ws_root):
        self.ws_root = ws_root
        self.root = tk.Tk()
        self.root.title(f"{TOOL_NAME} · 墨玉工坊 · {os.path.basename(ws_root)}")
        self.root.geometry("1200x840")
        self.root.minsize(1020, 690)
        self.root.configure(bg=C_BG)
        self.ui_q = queue.Queue()
        # 全局 log.subscribers 会跨 App 实例累积（smoke_gui/自动化测试反复实例化 App）:
        # 同一行日志被多个已销毁实例的队列重复消费。实例化时先摘除"宿主已死"的订阅者,
        # 再挂上弱引用可追溯的本实例订阅者（宿主被回收后下一实例自动清理）。
        log.subscribers[:] = [fn for fn in log.subscribers
                              if not (getattr(fn, "_owner_ref", None) is not None and fn._owner_ref() is None)]
        self._log_sub = lambda line: self.ui_q.put(("log", line))
        self._log_sub._owner_ref = weakref.ref(self)
        log.subscribers.append(self._log_sub)
        self.runner = TaskRunner(lambda task: self.ui_q.put(("task", task)))
        self._style()
        self._build()
        self._poll()
        self.show_page("access")
        self.refresh_accounts()
        self.refresh_browser_status()
        self.root.after(500, self.refresh_session_table)
        # 单机版引导: 无浏览器运行时 → 弹懒下载; 全新工作区 → 三步上手提示
        # 保存 job id 并提供取消入口（smoke_gui/自动化在 update() 前取消, 杜绝冒烟期弹模态下载框）
        self._guide_jobs = [self.root.after(250, self._ensure_browser),
                            self.root.after(900, self._first_run_hint)]
        self.root.protocol("WM_DELETE_WINDOW", self.shutdown)
        self._startup_runtime_sweep()

    def _startup_runtime_sweep(self):
        """启动轻量清理（⑫）: 后台线程清掉历史下载崩溃留下的 .staging-* 暂存目录，并按
        保留策略修剪运行时（active + 最近 N 个在册; .runtime_links 僵尸条目同步剔除，
        清单与实际目录保持一一对应）。纯文件系统操作不碰 UI；失败静默 —— 只影响磁盘占用。"""
        def sweep():
            for root in iter_runtime_roots():
                try:
                    _cleanup_stale_staging(root)
                except Exception:
                    pass
                try:
                    _prune_registered_versions(root)
                except Exception:
                    pass
        threading.Thread(target=sweep, name="runtime-sweep", daemon=True).start()

    def cancel_guide_jobs(self):
        """取消首启引导定时（无 Chrome/Edge 机器上引导会弹 grab_set 模态框污染自动化）。"""
        for job in getattr(self, "_guide_jobs", None) or []:
            try:
                self.root.after_cancel(job)
            except Exception:
                pass
        self._guide_jobs = []

    def shutdown(self):
        """统一退出入口（窗口关闭按钮同路径）: 摘除全局日志订阅者 → 停 TaskRunner 线程 → 销毁窗口。
        此前 log.subscribers 的 lambda 强引用 self、TaskRunner daemon 线程永不退出 ——
        App 永不回收、线程/日志队列随实例数累积（每条日志都灌进死实例的 ui_q 且永不消费）。"""
        try:
            log.subscribers.remove(self._log_sub)
        except (ValueError, AttributeError):
            pass
        try:
            self.runner.stop()
            self.runner.thread.join(timeout=2)
        except Exception:
            pass
        try:
            self.root.destroy()
        except Exception:
            pass

    # ---------- 浏览器运行时（单机版懒下载） ----------
    def _browser_label(self):
        p, src = find_browser()
        if not p:
            return "⚠ 未检测到可用浏览器（流水线任务将无法启动）"
        short = p if len(p) <= 66 else "…" + p[-64:]
        return f"浏览器: {short}（{SOURCE_LABELS.get(src, src)}）"

    def refresh_browser_status(self):
        try:
            self.browser_status.configure(text=self._browser_label())
        except Exception:
            pass

    def _ensure_browser(self):
        p, _src = find_browser()
        if p:
            return
        self.refresh_browser_status()
        if not messagebox.askyesno("下载浏览器运行时",
                                   "未检测到本机 Chrome/Edge。\n\n本工具需要浏览器驱动豆包网页（CDP 自动化）。\n"
                                   "是否现在下载便携版浏览器运行时（约 196 MB，只下载一次，\n"
                                   "存放在本机应用数据目录，不影响系统已装浏览器）？"):
            self._notice("未安装浏览器运行时: 扫描/采集等任务无法运行。可随时点「下载浏览器运行时」补装。")
            return
        self.show_browser_download_dialog()

    def show_browser_download_dialog(self):
        """懒下载对话框: 双源(官方/备用镜像)自动按序尝试, SHA256 校验, 进度条。"""
        manifest = load_browser_manifest()
        if not manifest.get("version"):
            messagebox.showerror("下载浏览器运行时", "browser_runtime.json 缺失或损坏，无法确定下载版本。\n请重新安装本工具。")
            return
        dlg = tk.Toplevel(self.root)
        dlg.title("下载浏览器运行时")
        dlg.geometry("560x220")
        dlg.configure(bg=C_CARD)
        dlg.resizable(False, False)
        dlg.transient(self.root)
        dlg.grab_set()
        tk.Label(dlg, text=f"浏览器运行时 · Chrome for Testing {manifest.get('version')}",
                 bg=C_CARD, fg=C_INK, font=F_TITLE).pack(anchor="w", padx=18, pady=(16, 2))
        tk.Label(dlg, text="官方源与备用镜像内容字节一致（同一把 SHA256 校验），任一源失败自动切换。",
                 bg=C_CARD, fg=C_MUTED, font=F_SMALL).pack(anchor="w", padx=18)
        row = tk.Frame(dlg, bg=C_CARD)
        row.pack(fill="x", padx=18, pady=(10, 4))
        names = ["自动（按序尝试全部源）"] + [n for n, _ in iter_browser_sources(manifest)]
        combo = ttk.Combobox(row, state="readonly", values=names, width=30)
        combo.current(0)
        combo.pack(side="left")
        bar = ttk.Progressbar(dlg, maximum=1, value=0, length=520, style="Accent.Horizontal.TProgressbar")
        bar.pack(fill="x", padx=18, pady=8)
        status = tk.Label(dlg, text="等待开始…", bg=C_CARD, fg=C_MUTED, font=F_SMALL, anchor="w")
        status.pack(fill="x", padx=18)
        btns = tk.Frame(dlg, bg=C_CARD)
        btns.pack(fill="x", padx=18, pady=(6, 14))
        cancel_flag = threading.Event()

        def work(name):
            def prog(done, total, note):
                def apply():
                    if not dlg.winfo_exists():
                        return  # 对话框已关（=取消）: 不再碰已销毁控件
                    bar.configure(maximum=max(int(total or 1), 1), value=int(done or 0))
                    status.configure(text=f"{note}  {done / 1048576:.1f} / {(total or 0) / 1048576:.1f} MB")
                try:
                    dlg.after(0, apply)
                except Exception:
                    pass
            r = download_runtime(manifest, source_name=name, progress=prog,
                                 should_cancel=lambda: cancel_flag.is_set())
            def finish():
                if not dlg.winfo_exists():
                    return
                if r.get("ok"):
                    status.configure(text=f"完成（来源: {r.get('source')}）")
                    dlg.after(600, dlg.destroy)
                    self.refresh_browser_status()
                    # 完成通知走主窗口 after —— 对话框随时可能被关闭, _notice 不能依赖它存活
                    self.root.after(0, lambda: self._notice(f"浏览器运行时已就绪: {r.get('path')}"))
                elif r.get("cancelled"):
                    status.configure(text="已取消")
                    btn_start.configure(state="normal")
                else:
                    status.configure(text=f"失败: {r.get('error')}")
                    btn_start.configure(state="normal")
                    messagebox.showerror("下载浏览器运行时",
                                         f"下载失败（所有源已尝试）:\n{r.get('error')}\n\n"
                                         "可尝试: ① 在下拉框手动切换源重试 ② 检查网络/代理 "
                                         "③ 在 browser_runtime.json 的 mirrorSources 里填入备用直链")
            dlg.after(0, finish)

        def start():
            sel = combo.get()
            name = None if sel.startswith("自动") else sel
            btn_start.configure(state="disabled")
            bar.configure(value=0)
            status.configure(text="准备下载…")
            threading.Thread(target=work, args=(name,), daemon=True).start()

        def cancel():
            cancel_flag.set()
            if dlg.winfo_exists():
                status.configure(text="正在取消…")

        def on_close():
            # 关闭窗口=取消下载（cancel_flag 让下载循环尽快退出, 不留后台线程空转）
            cancel_flag.set()
            dlg.destroy()

        dlg.protocol("WM_DELETE_WINDOW", on_close)
        btn_start = ttk.Button(btns, text="开始下载", style="Primary.TButton", command=start)
        btn_start.pack(side="left")
        ttk.Button(btns, text="取消", command=cancel).pack(side="left", padx=8)
        ttk.Button(btns, text="关闭窗口", command=on_close).pack(side="right")

    def _first_run_hint(self):
        try:
            reg = load_registry(self.ws_root)
            ws, _ = self.ws()
            clean = not (ws.load_cloud().get("sessions") or ws.load_manifest() or read_links(ws.linksPath))
        except Exception:
            return
        if len(reg.get("accounts") or []) <= 1 and clean:
            messagebox.showinfo(
                "开始使用",
                "三步上手:\n\n"
                "1. 左侧「当前账号」区点「＋ 新建账号」建一个豆包账号槽位（或直接使用默认账号）\n"
                "2. 到「账号接入」点「打开浏览器登录」，在弹出的 Chrome 窗口完成 手机号+验证码 或 扫码登录\n"
                "3. 点「检测登录状态」→ 到「流水线作业」点「扫描云端会话」\n\n"
                "安全网始终生效: 仅「已验证」会话可删除，白名单会话永不删除。建议先用「预演」。")

    # ---------- ttk 样式 ----------
    def _style(self):
        st = ttk.Style(self.root)
        try:
            st.theme_use("clam")
        except Exception:
            pass
        self.root.option_add("*Font", F_BASE)
        st.configure(".", background=C_BG, foreground=C_INK, font=F_BASE)
        st.configure("TFrame", background=C_BG)
        st.configure("TLabel", background=C_CARD, foreground=C_INK)
        st.configure("Muted.TLabel", background=C_CARD, foreground=C_MUTED, font=F_SMALL)
        # 按钮: 默认(描边米白底) / 主色(墨玉青) / 危险(赭红) / 侧栏窄距
        st.configure("TButton", background=C_CARD, foreground=C_BODY, bordercolor=C_LINE2,
                     lightcolor=C_CARD, darkcolor=C_CARD, relief="flat", focusthickness=0,
                     padding=(14, 6), font=F_BTN, cursor="hand2")
        st.map("TButton",
               background=[("pressed", C_CHIP), ("active", C_HOVER)],
               foreground=[("pressed", C_ACCENT), ("active", C_ACCENT)],
               bordercolor=[("active", C_ACCENT)])
        st.configure("Primary.TButton", background=C_ACCENT, foreground="#FFFFFF",
                     bordercolor=C_ACCENT_DK, lightcolor=C_ACCENT, darkcolor=C_ACCENT)
        st.map("Primary.TButton",
               background=[("pressed", C_ACCENT_DK), ("active", C_ACCENT_HV)],
               foreground=[("disabled", "#ffffff")])
        st.configure("Danger.TButton", background=C_DANGER, foreground="#FFFFFF",
                     bordercolor=C_DANGER_DK, lightcolor=C_DANGER, darkcolor=C_DANGER)
        st.map("Danger.TButton",
               background=[("pressed", C_DANGER_DK), ("active", "#C6402F")],
               foreground=[("disabled", "#ffffff")])
        st.configure("Side.TButton", padding=(8, 5))
        # 复选框
        st.configure("TCheckbutton", background=C_CARD, foreground=C_BODY, focusthickness=0)
        st.map("TCheckbutton",
               background=[("active", C_CARD)],
               foreground=[("active", C_ACCENT)])
        # 输入
        st.configure("TEntry", fieldbackground=C_FIELD, bordercolor=C_LINE2, lightcolor=C_LINE, padding=4)
        st.map("TEntry", bordercolor=[("focus", C_ACCENT)])
        st.configure("TCombobox", fieldbackground=C_FIELD, bordercolor=C_LINE2, lightcolor=C_LINE,
                     arrowcolor=C_MUTED, padding=3)
        # 树
        st.configure("Treeview", background=C_CARD, fieldbackground=C_CARD, borderwidth=0, rowheight=28, font=F_BASE)
        st.configure("Treeview.Heading", background=C_STRIPE, foreground=C_MUTED,
                     font=("Microsoft YaHei UI", 8, "bold"), relief="flat", padding=(8, 7))
        st.map("Treeview", background=[("selected", C_SEL)], foreground=[("selected", C_ACCENT_DK)])
        st.configure("TScrollbar", background="#E7DFC9", bordercolor=C_CARD, troughcolor=C_CARD, arrowcolor=C_MUTED)
        st.configure("Separator", background=C_LINE)
        st.configure("Accent.Horizontal.TProgressbar", troughcolor=C_LINE, background=C_ACCENT,
                     bordercolor=C_CARD, lightcolor=C_ACCENT, darkcolor=C_ACCENT)

    # ---------- 布局骨架: 全高左侧栏(品牌/账号/导航) + 右侧上下文条与页面栈 ----------
    def _build(self):
        # 左侧栏
        side = tk.Frame(self.root, width=236, bg=C_SIDE, highlightthickness=1, highlightbackground=C_LINE2)
        side.pack(side="left", fill="y")
        side.pack_propagate(False)
        brand = tk.Frame(side, bg=C_ACCENT_DK, height=64)
        brand.pack(fill="x")
        brand.pack_propagate(False)
        tk.Label(brand, text="豆", bg="#FFFDF7", fg=C_ACCENT_DK,
                 font=("Microsoft YaHei UI", 13, "bold"), width=2).pack(side="left", padx=(14, 10), fill="y", pady=14)
        bbox = tk.Frame(brand, bg=C_ACCENT_DK)
        bbox.pack(side="left", pady=12)
        tk.Label(bbox, text="豆包会话工坊", bg=C_ACCENT_DK, fg="#FFFFFF",
                 font=("Microsoft YaHei UI", 12, "bold")).pack(anchor="w")
        tk.Label(bbox, text="DOUBAO SESSION ATELIER", bg=C_ACCENT_DK, fg="#D9C08A", font=F_EN).pack(anchor="w")
        # 账号卡(自旧版顶栏迁入侧栏)
        acct = tk.Frame(side, bg=C_SIDE)
        acct.pack(fill="x", padx=14, pady=(14, 0))
        tk.Label(acct, text="当前账号", bg=C_SIDE, fg=C_MUTED,
                 font=("Microsoft YaHei UI", 8, "bold")).pack(anchor="w")
        self.acct_var = tk.StringVar()
        self.acct_sel = ttk.Combobox(acct, textvariable=self.acct_var, state="readonly")
        self.acct_sel.pack(fill="x", pady=(6, 8))
        self.acct_sel.bind("<<ComboboxSelected>>", lambda e: self.refresh_session_table())
        self.acct_name = ttk.Entry(acct)
        self.acct_name.pack(fill="x")
        self.acct_name.insert(0, "新账号名（可选）")
        self.acct_name.configure(foreground=C_MUTED)

        def _clear_hint(e):
            if self.acct_name.get() == "新账号名（可选）":
                self.acct_name.delete(0, "end")
                self.acct_name.configure(foreground=C_INK)
        self.acct_name.bind("<FocusIn>", _clear_hint)
        arow = tk.Frame(acct, bg=C_SIDE)
        arow.pack(fill="x", pady=(8, 0))
        ttk.Button(arow, text="＋ 新建账号", style="Primary.TButton", command=self.act_acct_add).pack(
            side="left", fill="x", expand=True)
        ttk.Button(arow, text="移除当前账号", style="Side.TButton", command=self.act_acct_remove).pack(
            side="left", fill="x", expand=True, padx=(6, 0))
        tk.Frame(side, bg=C_LINE2, height=1).pack(fill="x", padx=14, pady=(14, 0))
        tk.Label(side, text="功能导航", bg=C_SIDE, fg=C_MUTED,
                 font=("Microsoft YaHei UI", 8, "bold")).pack(anchor="w", padx=24, pady=(12, 4))
        self.nav_items = {}
        for key, glyph, label in NAV_ITEMS:
            self._nav_row(side, key, glyph, label)
        foot = tk.Frame(side, bg=C_STRIPE, highlightthickness=1, highlightbackground=C_LINE2)
        foot.pack(fill="x", side="bottom", padx=10, pady=10)
        tk.Label(foot, text="安全网 · 始终生效", bg=C_STRIPE, fg=C_GOLD,
                 font=("Microsoft YaHei UI", 8, "bold"), anchor="w").pack(fill="x", padx=10, pady=(8, 2))
        tk.Label(foot, text="◦ 仅「已验证」会话可删除\n◦ 白名单会话永不删除\n◦ 删除类操作需键入 DELETE",
                 bg=C_STRIPE, fg=C_MUTED, font=("Microsoft YaHei UI", 8),
                 justify="left", anchor="w").pack(fill="x", padx=10, pady=(0, 8))

        # 右侧主列: 上下文条 + 页面栈 + 底部状态区
        self.body = tk.Frame(self.root, bg=C_BG)
        self.body.pack(side="left", fill="both", expand=True)
        self.topbar = tk.Frame(self.body, bg=C_CARD, height=56)
        self.topbar.pack(fill="x")
        self.topbar.pack_propagate(False)
        self.page_glyph = tk.Label(self.topbar, text="", bg=C_CHIP, fg=C_ACCENT_DK, font=F_CHIP,
                                   width=3, highlightthickness=1, highlightbackground=C_LINE2)
        self.page_glyph.pack(side="left", padx=(18, 10), pady=13)
        self.page_title = tk.Label(self.topbar, text="", bg=C_CARD, fg=C_INK, font=F_TOP)
        self.page_title.pack(side="left")
        self.page_sub = tk.Label(self.topbar, text="", bg=C_CARD, fg=C_MUTED, font=F_SMALL)
        self.page_sub.pack(side="left", padx=(12, 0))
        tk.Label(self.topbar, text="DOUBAO SESSION ATELIER", bg=C_CARD, fg=C_LINE2, font=F_EN).pack(side="right", padx=18)
        tk.Frame(self.body, bg=C_LINE, height=1).pack(fill="x")
        self.acct_info = tk.Label(self.body, text="", bg=C_WARN_BG, fg=C_WARN_FG, font=F_SMALL, anchor="w", padx=16, pady=7)

        self.container = tk.Frame(self.body, bg=C_BG)
        self.container.pack(fill="both", expand=True, padx=18, pady=14)
        self.pages = {}
        self._build_access()
        self._build_pipe()
        self._build_data()
        self._build_logs()
        self._build_queue()
        self._build_danger()

        # 底部: 任务状态条(每页可见: 点按钮即刻有反馈) + 状态栏
        sbar = tk.Frame(self.body, bg=C_CARD, height=30)
        sbar.pack(fill="x", side="bottom")
        sbar.pack_propagate(False)
        tk.Frame(self.body, bg=C_LINE, height=1).pack(fill="x", side="bottom")
        strip = tk.Frame(self.body, bg=C_CARD, height=38)
        strip.pack(fill="x", side="bottom")
        strip.pack_propagate(False)
        self.task_dot = tk.Label(strip, text="●", bg=C_CARD, fg=C_MUTED, font=("Segoe UI Symbol", 9))
        self.task_dot.pack(side="left", padx=(18, 7))
        self.task_status = tk.Label(strip, text="空闲 · 提交任务后此处显示进度；输出实时写入当前页与「事件日志流」",
                                    bg=C_CARD, fg=C_MUTED, font=F_SMALL)
        self.task_status.pack(side="left")
        self.log_tail = tk.Label(strip, text="", bg=C_CARD, fg=C_MUTED, font=("Consolas", 8), anchor="w")
        self.log_tail.pack(side="left", padx=16, fill="x", expand=True)
        tk.Label(sbar, text=f"工作区: {self.ws_root}", bg=C_CARD, fg=C_MUTED, font=F_SMALL).pack(side="left", padx=18)
        self.version_label = tk.Label(sbar, text=f"{TOOL_NAME} py v{TOOL_VERSION} · 数据与 Node 版互通", bg=C_CARD, fg=C_MUTED, font=F_SMALL)
        self.version_label.pack(side="right", padx=18)
        tk.Button(sbar, text="打开工作区文件夹", relief="flat", bg=C_CARD, fg=C_ACCENT, font=F_SMALL,
                  bd=0, cursor="hand2", command=self.open_workspace,
                  activebackground=C_CARD, activeforeground=C_ACCENT_DK).pack(side="right")

    # ---------- 侧栏导航 ----------
    def _nav_row(self, parent, key, glyph, label):
        row = tk.Frame(parent, bg=C_SIDE, cursor="hand2")
        row.pack(fill="x", padx=10, pady=2)
        bar = tk.Frame(row, width=3, bg=C_SIDE)
        bar.pack(side="left", fill="y")
        chip = tk.Label(row, text=glyph, bg=C_STRIPE, fg=C_MUTED, font=F_CHIP, width=3,
                        highlightthickness=1, highlightbackground=C_LINE2)
        chip.pack(side="left", padx=(6, 9), pady=8)
        txt = tk.Label(row, text=label, bg=C_SIDE, fg=C_BODY, font=F_NAV, anchor="w")
        txt.pack(side="left", fill="x", expand=True)
        row.bar, row.chip, row.txt = bar, chip, txt
        for w in (row, bar, chip, txt):
            w.bind("<Button-1>", lambda e, k=key: self.show_page(k))
            w.bind("<Enter>", lambda e, k=key: self._nav_hover(k, True))
            w.bind("<Leave>", lambda e, k=key: self._nav_hover(k, False))
        self.nav_items[key] = row

    def _paint_nav(self, active):
        for k, row in self.nav_items.items():
            on = (k == active)
            row.configure(bg=C_CHIP if on else C_SIDE)
            row.bar.configure(bg=C_ACCENT if on else C_SIDE)
            row.chip.configure(bg=C_ACCENT if on else C_STRIPE,
                               fg="#FFFFFF" if on else C_MUTED,
                               highlightbackground=C_ACCENT if on else C_LINE2)
            row.txt.configure(bg=C_CHIP if on else C_SIDE, fg=C_ACCENT_DK if on else C_BODY)

    def _nav_hover(self, key, entered):
        if entered and getattr(self, "_page", "") != key:
            row = self.nav_items[key]
            row.configure(bg=C_HOVER)
            row.chip.configure(bg=C_HOVER)
            row.txt.configure(bg=C_HOVER)
        else:
            self._paint_nav(getattr(self, "_page", ""))

    # ---------- 页面脚手架: 卡片 / 区块题标 / 编号章 / 控制台 ----------
    def _make_page(self, key):
        pg = tk.Frame(self.container, bg=C_BG)
        self.pages[key] = pg
        return pg

    def _card(self, parent, danger=False, expand=True, pady=(0, 12)):
        card = tk.Frame(parent, bg=C_CARD, highlightthickness=1,
                        highlightbackground=C_DANGER_BG if danger else C_LINE2)
        card.pack(fill="both", expand=expand, pady=pady)
        if danger:
            tk.Frame(card, bg=C_DANGER, width=4).pack(side="left", fill="y")
        return card

    def _inner(self, card, padx=18, pady=16):
        inner = tk.Frame(card, bg=C_CARD)
        inner.pack(side="left", fill="both", expand=True, padx=padx, pady=pady)
        return inner

    def _caption(self, parent, title, note=None, danger=False):
        """区块题标: 赭金竖条 + 加粗小标题 + 可选说明, 下衬一条 hairline。"""
        row = tk.Frame(parent, bg=C_CARD)
        row.pack(fill="x")
        tk.Frame(row, width=3, bg=C_GOLD if not danger else C_DANGER).pack(side="left", fill="y")
        tk.Label(row, text=" " + title, bg=C_CARD, fg=C_DANGER_DK if danger else C_INK,
                 font=F_CAP).pack(side="left")
        if note:
            tk.Label(row, text=note, bg=C_CARD, fg=C_MUTED, font=F_SMALL).pack(side="left", padx=(10, 0))
        tk.Frame(parent, bg=C_LINE, height=1).pack(fill="x", pady=(6, 10))
        return row

    def _stage(self, parent, num, name):
        """编号章: 描边方块编号 + 步骤名(流水线阶段统一标记)。"""
        g = tk.Frame(parent, bg=C_CARD)
        g.pack(side="left", padx=(0, 12))
        tk.Label(g, text=num, bg=C_STRIPE, fg=C_ACCENT_DK, font=F_CHIP,
                 width=3, pady=2, highlightthickness=1, highlightbackground=C_LINE2).pack(side="left", fill="y")
        tk.Label(g, text=name, bg=C_CARD, fg=C_INK, font=F_CAP).pack(side="left", padx=(8, 0))

    def _console(self, parent, pady=(10, 0)):
        box = tk.Frame(parent, bg=C_FIELD, highlightthickness=1, highlightbackground=C_LINE)
        box.pack(fill="both", expand=True, pady=pady)
        return box

    def _console_text(self, box, height):
        t = tk.Text(box, height=height, state="disabled", wrap="word", bd=0, bg=C_FIELD,
                    fg=C_INK, font=F_MONO, padx=12, pady=10)
        t.pack(fill="both", expand=True)
        return t

    def show_page(self, key):
        self._page = key
        self._paint_nav(key)
        glyph, title, sub = PAGE_META.get(key, ("", key, ""))
        self.page_glyph.configure(text=glyph)
        self.page_title.configure(text=title)
        self.page_sub.configure(text=sub)
        self.pages[key].pack(fill="both", expand=True)
        for k, pg in self.pages.items():
            if k != key:
                pg.pack_forget()

    # ---------- ① 账号接入 ----------
    def _build_access(self):
        pg = self._make_page("access")
        card = self._card(pg)
        inner = self._inner(card)
        self._caption(inner, "登录与账号接入", "一次登录 · 长期有效")
        tk.Label(inner, text="① 点「打开专属浏览器」，在弹出的真实 Chrome 窗口完成 手机号+验证码 或 扫码；\n"
                             "② 回到本页点「检测登录状态」确认信号；拿不准时用「二次复核」再做一轮校验；\n"
                             "③ 多账号各用隔离 profile 与 CDP 端口，登录态持久化在本地，日常任务无需重复登录。",
                 bg=C_CARD, fg=C_MUTED, font=F_SMALL, justify="left", anchor="w").pack(fill="x", pady=(0, 10))
        btns = tk.Frame(inner, bg=C_CARD)
        btns.pack(fill="x")
        ttk.Button(btns, text="打开专属浏览器", style="Primary.TButton", command=self.act_login_open).pack(side="left")
        ttk.Button(btns, text="检测登录状态", command=self.act_login_check).pack(side="left", padx=8)
        ttk.Button(btns, text="二次复核（约 10 秒）", command=self.act_login_confirm).pack(side="left")
        ttk.Button(btns, text="probe 校准巡检", command=self.act_probe).pack(side="left", padx=8)
        self.headless_var = tk.BooleanVar(value=False)
        ttk.Checkbutton(btns, text="probe 使用无头模式", variable=self.headless_var).pack(side="left", padx=4)
        tk.Label(inner, text="操作输出 · 与「事件日志流」页同步", bg=C_CARD, fg=C_MUTED,
                 font=("Microsoft YaHei UI", 8, "bold")).pack(anchor="w", pady=(12, 0))
        box = self._console(inner)
        self.login_out = self._console_text(box, 14)
        card2 = self._card(pg, expand=False, pady=(0, 0))
        inner2 = self._inner(card2, pady=14)
        env = tk.Frame(inner2, bg=C_CARD)
        env.pack(fill="x")
        tk.Label(env, text="浏览器运行环境", bg=C_CARD, fg=C_INK, font=F_CAP).pack(side="left")
        self.browser_status = tk.Label(env, text="浏览器: 检测中…", bg=C_CARD, fg=C_MUTED, font=F_SMALL, anchor="w")
        self.browser_status.pack(side="left", padx=14, fill="x", expand=True)
        ttk.Button(env, text="下载/修复浏览器运行时", command=self.show_browser_download_dialog).pack(side="left")

    # ---------- ② 处理流水线 ----------
    def _build_pipe(self):
        pg = self._make_page("pipe")
        card = self._card(pg)
        inner = self._inner(card, pady=12)
        self._caption(inner, "分步执行", "各步骤可独立运行 · 扫描与采集均为只读")

        def row(parent):
            r = tk.Frame(parent, bg=C_CARD)
            r.pack(fill="x", pady=3)
            return r

        def desc(parent, text):
            tk.Label(parent, text=text, bg=C_CARD, fg=C_MUTED, font=F_SMALL,
                     anchor="w").pack(fill="x", padx=(96, 0), pady=(0, 2))

        sec1 = row(inner)
        self._stage(sec1, "01", "扫描")
        ttk.Button(sec1, text="扫描云端会话（全量枚举）", style="Primary.TButton", command=self.act_scan).pack(side="left", padx=6)
        tk.Label(sec1, text="拉取全部会话 → cloud_sessions.json（只读）", bg=C_CARD, fg=C_MUTED, font=F_SMALL).pack(side="left")

        sec2 = row(inner)
        self._stage(sec2, "02", "采集")
        ttk.Button(sec2, text="生成分享链接", style="Primary.TButton", command=self.act_collect).pack(side="left", padx=6)
        self.collect_only = tk.StringVar()
        ttk.Entry(sec2, width=24, textvariable=self.collect_only).pack(side="left")
        tk.Label(sec2, text="只处理该会话(ID/关键词)", bg=C_CARD, fg=C_MUTED, font=F_SMALL).pack(side="left", padx=6)
        self.collect_force = tk.BooleanVar()
        ttk.Checkbutton(sec2, text="重新采集（已采集过的也重来）", variable=self.collect_force).pack(side="left", padx=6)

        sec2b = row(inner)
        self.headless_run = tk.BooleanVar(value=False)
        ttk.Checkbutton(sec2b, text="后台无头模式（不弹窗 · CDP 不占鼠标键盘 · 无头下剪贴板通道自动降级为弹窗/网络通道）",
                        variable=self.headless_run).pack(side="left")
        tk.Label(sec2b, text="作用于 扫描/采集/一键/分批；登录检查本来就是无头的", bg=C_CARD, fg=C_MUTED, font=F_SMALL).pack(side="left", padx=8)

        sec3 = row(inner)
        self._stage(sec3, "03", "爬取")
        ttk.Button(sec3, text="抓取分享页并落地", command=self.act_crawl).pack(side="left", padx=6)
        self._stage(sec3, "04", "验证")
        ttk.Button(sec3, text="完整性校验", command=self.act_verify).pack(side="left", padx=6)
        tk.Label(sec3, text="抓分享页 → 解析 → exports/ 每会话一夹（HTML+MD）", bg=C_CARD, fg=C_MUTED, font=F_SMALL).pack(side="left", padx=4)

        sec4 = row(inner)
        self._stage(sec4, "05", "发布")
        ttk.Button(sec4, text="发布到 WordPress", style="Primary.TButton", command=self.act_publish).pack(side="left", padx=6)
        self.publish_force = tk.BooleanVar(value=False)
        ttk.Checkbutton(sec4, text="已发布过的更新原文（不新建）", variable=self.publish_force).pack(side="left", padx=6)
        self.publish_dry = tk.BooleanVar(value=False)
        ttk.Checkbutton(sec4, text="预演（不写 WP/MinIO）", variable=self.publish_dry).pack(side="left", padx=6)
        desc(inner, "导出 md → Gutenberg 区块文章 · 图片自动转存 MinIO 直链（配置 <工作区>/publish.json，详见 docs/PUBLISH.md）")

        sec5 = row(inner)
        self._stage(sec5, "06", "工具")
        ttk.Button(sec5, text="打包下载档案 (zip)", command=self.act_package).pack(side="left", padx=6)
        ttk.Button(sec5, text="生成状态报告", command=self.act_report).pack(side="left")
        ttk.Button(sec5, text="离线演示 (mock 全自动)", command=self.act_demo).pack(side="left", padx=6)

        # 卡片②: 自动执行与清理(危险边条)
        card2 = self._card(pg, danger=True)
        inner2 = self._inner(card2, pady=12)
        self._caption(inner2, "自动执行与清理", "删除类操作需确认", danger=True)
        k1 = row(inner2)
        tk.Label(k1, text="一键模式", bg=C_CARD, fg=C_MUTED, font=("Microsoft YaHei UI", 9, "bold")).pack(side="left")
        ttk.Button(k1, text="全自动（不删除）", command=lambda: self.act_run(auto=True, delete=False)).pack(side="left", padx=10)
        ttk.Button(k1, text="全自动 + 网页端删除", style="Danger.TButton", command=self.act_run_full).pack(side="left")
        ttk.Button(k1, text="半自动（links.txt 驱动）", command=lambda: self.act_run(auto=False, delete=False)).pack(side="left", padx=10)
        ttk.Separator(inner2).pack(fill="x", pady=6)
        k2 = row(inner2)
        tk.Label(k2, text="分批清理", bg=C_CARD, fg=C_DANGER, font=F_CAP).pack(side="left")
        tk.Label(k2, text="每批依次 采集→爬取→导出→验证→删除 · 断点续跑 · 连续 3 轮未终结自动跳过",
                 bg=C_CARD, fg=C_MUTED, font=F_SMALL).pack(side="left", padx=10)
        k3 = row(inner2)
        self.batch_size = tk.StringVar(value="200")
        tk.Label(k3, text="每批", bg=C_CARD, fg=C_BODY, font=F_BASE).pack(side="left")
        ttk.Entry(k3, width=7, textvariable=self.batch_size).pack(side="left", padx=4)
        tk.Label(k3, text="个", bg=C_CARD, fg=C_BODY, font=F_BASE).pack(side="left")
        self.batch_dry = tk.BooleanVar(value=True)
        ttk.Checkbutton(k3, text="预演（只列出将删除，不执行）", variable=self.batch_dry).pack(side="left", padx=10)
        self.batch_confirm = tk.StringVar()
        ttk.Entry(k3, width=22, textvariable=self.batch_confirm, show="*").pack(side="left")
        tk.Label(k3, text="真实删除须键入大写 DELETE", bg=C_CARD, fg=C_MUTED, font=F_SMALL).pack(side="left", padx=6)
        ttk.Button(k3, text="分批全自动清理", style="Danger.TButton", command=self.act_batch).pack(side="left", padx=10)
        tk.Label(inner2, text="只有清理（勾选删除并键入 DELETE）会真实删除云端会话；安全网（verified 校验 / 白名单）始终强制生效，建议先用预演确认范围。",
                 bg=C_DANGER_BG, fg="#8C261C", font=F_SMALL, justify="left", anchor="w", padx=12, pady=6).pack(fill="x", pady=(4, 0))

        # 卡片③: 任务输出
        card3 = self._card(pg, pady=(0, 0))
        inner3 = self._inner(card3, pady=12)
        self._caption(inner3, "任务输出", "实时 · 与「事件日志流」页同步")
        box = self._console(inner3, pady=(0, 0))
        self.pipe_out = self._console_text(box, 6)
        self._echo_out(self.pipe_out, {"ts": time.strftime("%H:%M:%S"), "msg": "↓ 任务输出实时显示在这里（点任意按钮开始）"})

    # ---------- ③ 数据总览 ----------
    def _build_data(self):
        pg = self._make_page("data")
        card = self._card(pg, expand=False, pady=(0, 12))
        inner = self._inner(card, pady=14)
        self._caption(inner, "状态统计", "按会话状态汇总（来自本账号清单）")
        self.stat_text = tk.Text(inner, height=2, state="disabled", wrap="none", bd=0, bg=C_FIELD,
                                 fg=C_INK, font=F_MONO, padx=12, pady=8)
        self.stat_text.pack(fill="x")
        card2 = self._card(pg)
        inner2 = self._inner(card2, pady=14)
        self._caption(inner2, "云端清单")
        fr = tk.Frame(inner2, bg=C_CARD)
        fr.pack(fill="x", pady=(0, 10))
        tk.Label(fr, text="筛选", bg=C_CARD, fg=C_MUTED, font=F_SMALL).pack(side="left")
        self.filter_var = tk.StringVar()
        ent = ttk.Entry(fr, width=30, textvariable=self.filter_var)
        ent.pack(side="left", padx=8)
        ent.bind("<KeyRelease>", lambda e: self._schedule_filter())
        self.cloud_count = tk.Label(fr, text="", bg=C_CARD, fg=C_MUTED, font=F_SMALL)
        self.cloud_count.pack(side="left")
        tree_wrap = tk.Frame(inner2, bg=C_CARD)
        tree_wrap.pack(fill="both", expand=True)
        cols = ("id", "title", "count", "status")
        self.tree = ttk.Treeview(tree_wrap, columns=cols, show="headings", height=14)
        for c, w, t in (("id", 160, "ID"), ("title", 460, "标题"), ("count", 90, "消息数"), ("status", 130, "状态")):
            self.tree.heading(c, text=t)
            self.tree.column(c, width=w, anchor="w")
        self.tree.tag_configure("odd", background=C_STRIPE)
        vs = ttk.Scrollbar(tree_wrap, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=vs.set)
        self.tree.pack(side="left", fill="both", expand=True)
        vs.pack(side="left", fill="y")
        card3 = self._card(pg, expand=False, pady=(0, 0))
        inner3 = self._inner(card3, pady=14)
        self._caption(inner3, "exports 导出产物", "每会话一夹 · HTML + Markdown")
        self.export_text = tk.Text(inner3, height=5, state="disabled", wrap="word", bd=0, bg=C_FIELD,
                                   fg=C_INK, font=F_MONO, padx=12, pady=8)
        self.export_text.pack(fill="x")

    # ---------- ④ 运行日志 ----------
    def _build_logs(self):
        pg = self._make_page("logs")
        card = self._card(pg)
        inner = self._inner(card)
        self._caption(inner, "日志画布", "实时推送 · 全量滚动")
        top = tk.Frame(inner, bg=C_CARD)
        top.pack(fill="x", pady=(0, 8))
        self.auto_scroll = tk.BooleanVar(value=True)
        ttk.Checkbutton(top, text="自动滚动", variable=self.auto_scroll).pack(side="left")
        ttk.Button(top, text="清空画布", command=lambda: self.log_text.delete("1.0", "end")).pack(side="left", padx=8)
        self.log_text = tk.Text(inner, wrap="word", state="disabled", bd=0, bg=C_FIELD,
                                fg="#33413A", font=F_MONO, padx=12, pady=10,
                                highlightthickness=1, highlightbackground=C_LINE)
        self.log_text.pack(fill="both", expand=True)
        self.log_text.tag_configure("err", foreground=C_DANGER)
        self.log_text.tag_configure("warn", foreground="#92610E")
        self.log_text.tag_configure("step", foreground=C_ACCENT, font=("Consolas", 9, "bold"))

    # ---------- ⑤ 任务队列 ----------
    def _build_queue(self):
        pg = self._make_page("queue")
        card = self._card(pg)
        inner = self._inner(card, pady=14)
        self._caption(inner, "任务台账", "最近 200 条 · 串行执行（同一时间一个）")
        cols = ("id", "label", "status", "started", "error")
        self.task_tree = ttk.Treeview(inner, columns=cols, show="headings", height=18)
        for c, w, t in (("id", 80, "ID"), ("label", 340, "任务"), ("status", 100, "状态"), ("started", 100, "开始"), ("error", 380, "错误")):
            self.task_tree.heading(c, text=t)
            self.task_tree.column(c, width=w, anchor="w")
        self.task_tree.tag_configure("odd", background=C_STRIPE)
        vs = ttk.Scrollbar(inner, orient="vertical", command=self.task_tree.yview)
        self.task_tree.configure(yscrollcommand=vs.set)  # 对照数据页 tree 的同款滚动条
        self.task_tree.pack(side="left", fill="both", expand=True)
        vs.pack(side="left", fill="y")

    # ---------- ⑥ 危险区 ----------
    def _build_danger(self):
        pg = self._make_page("danger")
        card = self._card(pg, danger=True)
        inner = self._inner(card)
        self._caption(inner, "数据重置与登录态清除", "不可撤销 · 执行前键入大写 DELETE", danger=True)
        r1 = tk.Frame(inner, bg=C_CARD)
        r1.pack(fill="x", pady=4)
        self.reset_deep = tk.BooleanVar(value=False)
        ttk.Checkbutton(r1, text="连登录态一起重置（深度，之后需重新扫码登录）", variable=self.reset_deep).pack(side="left")
        r2 = tk.Frame(inner, bg=C_CARD)
        r2.pack(fill="x", pady=8)
        tk.Label(r2, text="确认词", bg=C_CARD, fg=C_BODY, font=F_BASE).pack(side="left")
        self.reset_confirm = tk.StringVar()
        ttk.Entry(r2, width=18, textvariable=self.reset_confirm, show="*").pack(side="left", padx=8)
        ttk.Button(r2, text="清空业务数据（保留登录态）", command=lambda: self.act_reset(False)).pack(side="left", padx=6)
        ttk.Button(r2, text="重置（深度时含登录态）", style="Danger.TButton", command=lambda: self.act_reset(True)).pack(side="left", padx=6)
        tk.Label(inner, text="「清空业务数据」只删 会话清单/链接/原始页/导出/下载包/账本，保留 chrome-profile 登录态；\n"
                             "「重置」按上方勾选执行，深度时连登录 profile 一起删除。两者都需先键入大写 DELETE。\n"
                             "当前账号数据不会被备份，请谨慎操作。",
                 bg=C_DANGER_BG, fg="#8C261C", font=F_SMALL, justify="left", anchor="w", padx=12, pady=10).pack(fill="x", pady=(10, 0))

    # ---------- 账号操作 ----------
    @staticmethod
    def _acct_display(acc):
        return f"{acc['id']}（{acc.get('name') or acc['id']}）"

    @staticmethod
    def _acct_id_of(disp):
        """显示串 "id（name）" 或裸 id → 原始 id（id 本身不含全角括号, 取第一个全角括号前缀即可）。"""
        return str(disp or "").split("（")[0].strip()

    def _selected_account(self, reg):
        """唯一取值入口: 下拉框当前值 → 账号 dict（找不到返回 None）。"""
        want = self._acct_id_of(self.acct_var.get())
        return next((a for a in reg["accounts"] if a["id"] == want), None)

    def refresh_accounts(self):
        reg = load_registry(self.ws_root)
        # 按原始 id 记忆选中项（P2: 此前拿显示串对原始 id 求索引, 永不相等 → 每次刷新恒弹回第一个账号）
        cur_id = self._acct_id_of(self.acct_var.get())
        vals = [self._acct_display(a) for a in reg["accounts"]]
        self.acct_sel["values"] = vals
        by_id = {a["id"]: self._acct_display(a) for a in reg["accounts"]}
        self.acct_var.set(by_id.get(cur_id, vals[0] if vals else ""))

    def act_acct_add(self):
        name = self.acct_name.get().strip()
        if name in ("", "新账号名（可选）"):
            name = None
        try:
            reg = load_registry(self.ws_root)
            acc = add_account(self.ws_root, reg, name)
        except Exception as e:
            messagebox.showerror("新建账号", str(e))
            return
        self.acct_name.delete(0, "end")
        self.refresh_accounts()
        self.acct_var.set(self._acct_display(acc))
        self._notice(f"账号 {acc['id']} 已创建: 工作区与 profile 已隔离，点「打开浏览器登录」完成登录。")

    def act_acct_remove(self):
        reg = load_registry(self.ws_root)
        acc = self._selected_account(reg)
        if not acc:
            return
        if acc["id"] == reg.get("defaultAccountId"):
            messagebox.showwarning("移除账号", "默认账号不能移除。")
            return
        if not messagebox.askyesno("移除账号",
                                   f"移除账号 {acc['id']}（{acc.get('name')}）？\n\n仅从账号列表删除，工作区数据与登录 profile 保留在磁盘；\n要连数据一起清空请用「危险操作」页。"):
            return
        try:
            remove_account(self.ws_root, reg, acc["id"], purge=False)
        except Exception as e:
            messagebox.showerror("移除账号", str(e))
            return
        self.refresh_accounts()
        self._notice(f"账号 {acc['id']} 已从列表移除（数据保留）。要彻底删除请用「危险区」或手动清理 accounts/{acc['id']}。")

    def _notice(self, text):
        self.acct_info.configure(text="⚠ " + text)
        if not self.acct_info.winfo_ismapped():
            self.acct_info.pack(fill="x", before=self.topbar)

    # ---------- 基础 ----------
    def ws(self):
        reg = load_registry(self.ws_root)
        acc = self._selected_account(reg) or reg["accounts"][0]
        return account_workspace(self.ws_root, acc), acc

    def snapshot_ctx(self):
        """主线程快照当前账号与工作区 —— TaskRunner 后台线程禁止再读 Tk 控件/变量:
        (1) 下拉框在任务提交后被切换会让任务实际作用于另一个账号（深度重置/全自动删除
            曾因此删错账号的 profile/云端会话）; (2) 主线程不在 mainloop 时后台读 Tk
            变量直接 RuntimeError。所有 act_* 在 submit_task 之前调用本方法并闭包快照值。"""
        reg = load_registry(self.ws_root)
        acc = self._selected_account(reg) or (reg["accounts"][0] if reg["accounts"] else None)
        ws = account_workspace(self.ws_root, acc) if acc else account_workspace(self.ws_root, {"workspaceRoot": "."})
        return ws, acc

    def submit_task(self, label, fn):
        self.runner.submit(label, fn)
        # 即时反馈: 状态条变色 + 日志流里打一条提交记录（不管人在哪一页都看得见）
        self._set_strip("wait", f"已提交: {label} · 排队/执行中（完整输出见下方与「运行日志」页）")
        self.ui_q.put(("log", {"level": "step", "msg": f"→ 任务已提交: {label}", "ts": time.strftime("%H:%M:%S")}))

    def _set_strip(self, kind, text):
        colors = {"wait": "#C77700", "run": C_ACCENT, "ok": "#188554", "bad": C_DANGER, "idle": "#9AA6A3"}
        self.task_dot.configure(fg=colors.get(kind, "#9AA6A3"))
        self.task_status.configure(text=text, fg=C_INK if kind in ("run", "wait") else C_MUTED)

    def open_workspace(self):
        ws, _ = self.ws()
        os.startfile(ws.root)

    # ---------- ① 登录动作 ----------
    def _cdp_for(self, ws, acc, headless=False):
        """构建 CDP 驱动。ws/acc 必须来自主线程快照（snapshot_ctx），本方法内不再读任何 Tk 控件。"""
        return CdpCollector(ws, headless=headless, port=acc.get("cdpPort"), profile_dir=os.path.join(self.ws_root, acc.get("profileDir")))

    def act_login_open(self):
        ws, acc = self.snapshot_ctx()  # 主线程快照（提交时即解析账号, 后台线程不再碰 Tk）

        def fn():
            drv = self._cdp_for(ws, acc)
            try:
                conn = drv.ensure()
                pid = conn.get("spawned_pid")
                m = drv.wait_ready()
                self.ui_q.put(("login", ("专属 Chrome 已启动" if pid else "已附着到正在运行的专属 Chrome")
                               + f"（账号 {acc['id']}，profile: {acc.get('profileDir')}）。请在窗口中完成登录（手机号+验证码 或 扫码），"
                                 "完成后点「检测登录状态」。"))
                if m:
                    self.ui_q.put(("login", f"当前信号: loggedIn={m.get('loggedIn')} loginEntries={m.get('loginEntries')} userEntries={m.get('userEntries')}"))
            finally:
                drv.close(kill=False)  # 只断开调试连接（websocket+读线程）；登录窗口按设计常驻
        self.submit_task("打开浏览器登录", fn)

    def act_login_check(self):
        ws, acc = self.snapshot_ctx()

        def fn():
            drv = self._cdp_for(ws, acc, headless=True)
            try:
                drv.ensure()
                time.sleep(2.5)
                from cdp import LOGIN_MARKER_FN
                # evaluate 可能返回 None（页面导航中/执行异常）: 直接 .get 会 AttributeError 击穿任务
                m = drv.conn["page"].evaluate(LOGIN_MARKER_FN) or {}
                ok = bool(m.get("loggedIn"))
                self.ui_q.put(("login", ("[已登录] " if ok else "[未登录] ") +
                               f"hasChatInput={m.get('hasChatInput')} loginEntries={m.get('loginEntries')} userEntries={m.get('userEntries')} hasHistoryList={m.get('hasHistoryList')}"))
            finally:
                drv.close()  # headless: 关闭 websocket/读线程并回收本次拉起的 Chrome（M2）
        self.submit_task("检测登录状态", fn)

    def act_login_confirm(self):
        ws, acc = self.snapshot_ctx()

        def fn():
            drv = self._cdp_for(ws, acc, headless=True)
            try:
                drv.ensure()
                from cdp import LOGIN_MARKER_FN
                results = []
                for i in range(3):
                    time.sleep(5 if i else 2.5)
                    # evaluate 返回 None 时兜底成 {}（.get 不再 AttributeError）
                    mk = drv.conn["page"].evaluate(LOGIN_MARKER_FN) or {}
                    results.append(bool(mk.get("loggedIn")))
                ok = results[0] and results[1] and results[2]
                self.ui_q.put(("login", ("[确认已登录] 三次复核全部通过，可直接执行真实模式任务。" if ok
                                         else f"[未登录] 复核结果: {results}。请先「打开浏览器登录」。")))
            finally:
                drv.close()  # headless: 关闭 websocket/读线程并回收本次拉起的 Chrome（M2）
        self.submit_task("确认已登录", fn)

    def act_probe(self):
        ws, acc = self.snapshot_ctx()
        headless = bool(self.headless_var.get())  # Tk 变量只在主线程读

        def fn():
            drv = self._cdp_for(ws, acc, headless=headless)
            try:
                drv.ensure()
                m = drv.wait_ready()
                from cdp import PROBE_FN
                snap = drv.eval_js(PROBE_FN)
                with open(os.path.join(ws.root, "probe_report.json"), "w", encoding="utf-8") as f:
                    json.dump({"login": m, "probe": snap}, f, ensure_ascii=False, indent=2)
                drv.conn["page"].screenshot(os.path.join(ws.root, "probe.png"))
                with open(os.path.join(ws.root, "probe_dom.html"), "w", encoding="utf-8") as f:
                    f.write(drv.eval_js("document.documentElement.outerHTML") or "")
                items = (snap or {}).get("sidebarItems") or []
                self.ui_q.put(("login", f"probe 完成: 侧边栏会话条目 {len(items)} 个，已落盘 probe_report.json / probe.png / probe_dom.html"))
            finally:
                drv.close(kill=True)  # 与原行为一致: probe 结束必回收本次拉起的 Chrome（含可见模式）
        self.submit_task("probe 校准巡检", fn)

    # ---------- ② 流水线动作 ----------
    def act_scan(self):
        ws, acc = self.snapshot_ctx()
        headless = bool(getattr(self, "headless_run", None) and self.headless_run.get())

        def fn():
            cmd_scan(ws, headless=headless,
                     cdp_opts={"port": acc.get("cdpPort"), "profile_dir": os.path.join(self.ws_root, acc.get("profileDir"))})
            self.ui_q.put(("refresh", None))
        self.submit_task("扫描云端会话", fn)

    def act_collect(self):
        ws, acc = self.snapshot_ctx()
        only = self.collect_only.get().strip()
        headless = bool(getattr(self, "headless_run", None) and self.headless_run.get())
        force = bool(self.collect_force.get())

        def fn():
            drv = self._cdp_for(ws, acc, headless=headless)
            try:
                cmd_collect(ws, auto=True, collector=drv, only=only or None, force=force)
            finally:
                drv.close()
            self.ui_q.put(("refresh", None))
        self.submit_task("生成分享链接" + (f"（仅 {only}）" if only else ""), fn)

    def act_crawl(self):
        ws, _acc = self.snapshot_ctx()

        def fn():
            cmd_crawl_export(ws)
            self.ui_q.put(("refresh", None))
        self.submit_task("爬取并落地到本地", fn)

    def act_verify(self):
        ws, _acc = self.snapshot_ctx()

        def fn():
            cmd_verify(ws)
            self.ui_q.put(("refresh", None))
        self.submit_task("验证内容", fn)

    def act_publish(self):
        # tkinter 变量在主线程读好再进后台任务（TaskRunner 线程里不碰控件/变量）
        force = bool(self.publish_force.get())
        dry_run = bool(getattr(self, "publish_dry", None) and self.publish_dry.get())
        ws, _acc = self.snapshot_ctx()

        def fn():
            r = wp_cmd_publish(ws, all_docs=True, force=force, dry_run=dry_run)
            if r.get("ok"):
                links = "；".join(p.get("link") or "" for p in r.get("published", []) if p.get("link"))
                msg = f"发布完成: 成功 {len(r['published'])}，跳过 {len(r['skipped'])}，失败 {len(r['failed'])}"
                if dry_run:
                    msg = "发布预演完成（dry-run）: " + msg
                if links:
                    msg += f" → {links}"
                self.ui_q.put(("login", msg))
            else:
                # 失败必须显式报错: 此前状态条永远显示「✓ 完成」，失败被吞
                raise RuntimeError("发布失败: " + "；".join(f.get("error") or "" for f in r.get("failed", []) if f.get("error")))
            self.ui_q.put(("refresh", None))
        self.submit_task("发布到 WordPress（图片转存 MinIO）", fn)

    def act_package(self):
        ws, _acc = self.snapshot_ctx()

        def fn():
            r = package_exports(ws)
            if r.get("ok"):
                self.ui_q.put(("login", f"打包完成: {r['file']}（{r['count']} 个文件）→ downloads/"))
            else:
                raise RuntimeError(r.get("error") or "打包失败")
        self.submit_task("生成下载包", fn)

    def act_report(self):
        ws, _acc = self.snapshot_ctx()

        def fn():
            cmd_report(ws)
            with open(ws.reportPath, "r", encoding="utf-8") as f:
                self.ui_q.put(("report", f.read()))
        self.submit_task("查看报告", fn)

    def act_demo(self):
        ws, _acc = self.snapshot_ctx()

        def fn():
            # 防污染守卫（P10）: 工作区非干净（云端缓存/采集清单/会话清单任一存在且非空）即拒绝。
            # 此前仅拦「云端缓存非空且不含样例 id」, 未扫描过的真实工作区会被静默注入 mock 样例。
            has_cloud = bool(ws.load_cloud().get("sessions"))
            has_manifest = bool(ws.load_manifest())
            has_links = bool(read_links(ws.linksPath))
            if has_cloud or has_manifest or has_links:
                self.ui_q.put(("login", "当前工作区已有数据（云端缓存/采集清单/会话清单任一非空），离线演示已取消（防污染）。"
                                       "请先「＋ 新建账号」建一个演示账号，或用「危险区」清空当前账号后再演示。"))
                return
            # auto_delete=True 仅作用于本账号 mock 的 cloud_sessions.json（模拟云端删除, 不触真实网页端）
            cmd_run_pipeline(ws, auto=True, auto_delete=True, collector=MockCollector(ws))
            self.ui_q.put(("refresh", None))
        self.submit_task("离线演示 (mock 全自动)", fn)

    def act_batch(self):
        try:
            size = int(self.batch_size.get() or 200)
        except ValueError:
            messagebox.showwarning("分批清理", f"「每批」必须是整数，当前输入: {self.batch_size.get()!r}")
            return
        dry = self.batch_dry.get()
        confirm_word = self.batch_confirm.get().strip()
        if not dry and confirm_word != "DELETE":
            messagebox.showwarning("分批清理", "真实删除会作用于网页端: 请先勾「预演」查看将删除清单，\n或在输入框键入大写 DELETE 确认。")
            return
        if not dry and not messagebox.askyesno("分批清理", f"将以每批 {size} 个执行 采集→…→网页端真实删除，循环到清空。\n确认执行？"):
            return
        ws, acc = self.snapshot_ctx()
        headless = bool(getattr(self, "headless_run", None) and self.headless_run.get())

        def fn():
            drv = self._cdp_for(ws, acc, headless=headless)
            try:
                cmd_batch(ws, size=size, live=True, dry_run=dry, yes=True, collector=drv, driver=drv)
            finally:
                drv.close()
            self.ui_q.put(("refresh", None))
        self.submit_task(f"分批全自动清理（每批 {size}{' · 预演' if dry else ' · 含删除'}）", fn)

    def act_run(self, auto, delete):
        ws, acc = self.snapshot_ctx()
        headless = bool(getattr(self, "headless_run", None) and self.headless_run.get())

        def fn():
            drv = self._cdp_for(ws, acc, headless=headless) if auto else None
            try:
                cmd_run_pipeline(ws, auto=auto, auto_delete=bool(delete), collector=drv, live=False)
            finally:
                if drv:
                    drv.close()
            self.ui_q.put(("refresh", None))
        self.submit_task("全自动流水线" if auto else "半自动流水线", fn)

    def act_run_full(self):
        if self.batch_confirm.get().strip() != "DELETE":
            messagebox.showwarning("全自动+删除", "请在「分批清理」的确认框键入大写 DELETE 后再点（防误触）。")
            return
        if not messagebox.askyesno("全自动+删除", "将对已验证会话执行网页端真实删除（白名单保护仍生效）。\n确认执行？"):
            return
        ws, acc = self.snapshot_ctx()
        headless = bool(getattr(self, "headless_run", None) and self.headless_run.get())

        def fn():
            drv = self._cdp_for(ws, acc, headless=headless)
            try:
                cmd_run_pipeline(ws, auto=True, auto_delete=True, collector=drv, live=True)
            finally:
                drv.close()
            self.ui_q.put(("refresh", None))
        self.submit_task("全自动 + 网页端删除", fn)

    def act_reset(self, is_reset):
        if self.reset_confirm.get().strip() != "DELETE":
            messagebox.showwarning("清空/重置", "请先在确认词输入框键入大写 DELETE。")
            return
        deep = self.reset_deep.get()
        if not messagebox.askyesno("清空/重置", ("深度重置（含登录态）" if deep else "清空业务数据（保留登录态）") + "？该操作不可撤销。"):
            return
        # 危险操作必须按提交时刻选中的账号执行（此前后台线程里再读下拉框, 切换后会删错账号的 profile）
        ws, acc = self.snapshot_ctx()

        def fn():
            profile_abs = os.path.join(self.ws_root, acc.get("profileDir"))
            for d in (ws.rawDir, ws.exportDir, ws.downloadDir, ws.sampleDir):
                if os.path.exists(d):
                    shutil.rmtree(d, ignore_errors=True)
            for fp in (ws.linksPath, ws.manifestPath, ws.cloudPath, ws.reportPath,
                       os.path.join(ws.root, "batch_state.json"),
                       os.path.join(ws.root, "sync_state.json")):
                if os.path.exists(fp):
                    try:
                        os.remove(fp)
                    except Exception:
                        pass
            if is_reset and deep:
                # 该账号常驻登录 Chrome 会占用 profile（Windows 上 rmtree 必 EBUSY/EPERM）:
                # 先经 CDP 请求浏览器自身退出（P5, 对应 Node 版 rmrfRetry 要解决的同一问题）
                try:
                    port = acc.get("cdpPort") or DEFAULT_CDP_PORT
                    if cdp_alive(port):
                        c = CdpClient.connect(port)
                        try:
                            c.send("Browser.close")
                        finally:
                            c.close()
                        time.sleep(1.5)
                except Exception as e:
                    log.warn(f"通知浏览器退出失败（将直接尝试删除 profile）: {e}")
                err = None
                for _ in range(4):
                    if not os.path.exists(profile_abs):
                        err = None
                        break
                    try:
                        shutil.rmtree(profile_abs, ignore_errors=False)
                        err = None
                        break
                    except Exception as e:
                        err = e
                        time.sleep(0.5)
                if err or os.path.exists(profile_abs):
                    # 删除失败绝不能静默吞掉: 含 Cookie 的 profile 仍在磁盘, 必须报错并回传 UI（P5）
                    log.error(f"深度重置: 登录 profile 删除失败（可能仍被 Chrome 占用，请先关闭该账号的浏览器窗口）: {profile_abs}: {err}")
                    self.ui_q.put(("login", f"[深度重置] 登录 profile 删除失败（登录态/凭据仍留在磁盘）: {profile_abs}"
                                            f"（{err}）。请关闭该账号的 Chrome 窗口后重试。"))
                    raise RuntimeError(f"深度重置未完成: 登录 profile 删除失败（{err}）")
                log.info(f"  登录 profile 已删除: {profile_abs}")
            ws.ensure_dirs()
            log.info(f"{'深度重置' if deep else '清空业务数据'} 完成: 账号 {acc['id']}")
            self.ui_q.put(("refresh", None))
        self.submit_task("深度重置" if deep else "清空业务数据", fn)

    # ---------- ③ 数据刷新 ----------
    def refresh_session_table(self):
        try:
            ws, acc = self.ws()
        except Exception:
            return
        manifest = ws.load_manifest()
        status_by_any = {}
        for r in manifest.values():
            status_by_any[str(r.get("id"))] = r.get("status")
            if r.get("conversation_id"):
                status_by_any[str(r["conversation_id"])] = r.get("status")
        cloud = ws.load_cloud().get("sessions") or []
        kw = self.filter_var.get().strip().lower()
        rows = [s for s in cloud if not kw or kw in str(s.get("id", "")).lower() or kw in str(s.get("title", "")).lower()]
        self.tree.delete(*self.tree.get_children())
        CAP = 500
        for i, s in enumerate(rows[:CAP]):
            sid = str(s.get("id") or "")
            st = status_by_any.get(sid) or "cloud_only"
            self.tree.insert("", "end", values=(sid, s.get("title") or "",
                                                s.get("message_count") if s.get("message_count") is not None else "-",
                                                STATUS_LABELS.get(st, st)), tags=("odd",) if i % 2 else ())
        self.cloud_count.configure(text=f"共 {len(cloud)} 条" + (f" · 匹配 {len(rows)} 条" if kw else "") + (f" · 仅渲染前 {CAP} 条" if len(rows) > CAP else ""))
        counts = {}
        for r in manifest.values():
            counts[r.get("status")] = counts.get(r.get("status"), 0) + 1
        self.stat_text.configure(state="normal")
        self.stat_text.delete("1.0", "end")
        self.stat_text.insert("end", "   ".join(f"{STATUS_LABELS[k]}: {counts.get(k, 0)}" for k in STATUS_LABELS if k != "cloud_only"))
        self.stat_text.configure(state="disabled")
        try:
            dirs = sorted(os.listdir(ws.exportDir))
        except Exception:
            dirs = []
        self.export_text.configure(state="normal")
        self.export_text.delete("1.0", "end")
        # 增补轮十八（N5 对等, 借鉴 VESTI 存储护栏）: 聚合统计 + 超 500MB 软告警（与 Node 控制台同口径）
        from core import ledger_export_summary
        es = ledger_export_summary(ws)
        summary = "共 %d 目录 · %d 文件 · %.1f MB" % (es["dirs"], es["files"], es["bytes"] / 1048576)
        if es["bytes"] > 524288000:
            summary += "\n" + "⚠ 导出物已超过 500MB，建议整包下载后清理工作区导出目录"
        self.export_text.insert("end", summary + "\n" + ("\n".join("exports/" + d for d in dirs) if dirs else "（暂无导出产物）"))
        self.export_text.configure(state="disabled")

    # ---------- 事件泵 ----------
    def _poll(self):
        try:
            while True:
                kind, payload = self.ui_q.get_nowait()
                if kind == "log":
                    line = payload
                    self.log_text.configure(state="normal")
                    tag = {"error": "err", "warn": "warn", "step": "step"}.get(line["level"])
                    self.log_text.insert("end", f"{line['ts']} {line['msg']}\n", tag or ())
                    if self.auto_scroll.get():
                        self.log_text.see("end")
                    self.log_text.configure(state="disabled")
                    # 日志回流: 账号接入 / 处理流水线两页的输出框同步显示(人在哪页都能看到进度)
                    self._echo_out(self.pipe_out, line)
                    self._echo_out(self.login_out, line)
                    self.log_tail.configure(text=line["msg"][:160])
                elif kind == "task":
                    self.task_tree.delete(*self.task_tree.get_children())
                    for i, t in enumerate(self.runner.tasks):
                        self.task_tree.insert("", "end", values=(t["id"], t["label"], t["status"], t["started"], t.get("error") or ""),
                                              tags=("odd",) if i % 2 else ())
                    t = payload
                    if t["status"] == "running":
                        self._set_strip("run", f"运行中: {t['label']}（开始于 {t['started']}）· 输出实时显示在下方")
                    elif t["status"] == "done":
                        if self.runner.current is None and not self.runner.q.qsize():
                            self._set_strip("ok", f"✓ 完成: {t['label']} · {time.strftime('%H:%M:%S')}")
                    elif t["status"] == "failed":
                        self._set_strip("bad", f"✗ 失败: {t['label']} — {t.get('error') or '详见运行日志'}")
                elif kind == "login":
                    self._log_to(self.login_out, payload if isinstance(payload, str) else str(payload))
                elif kind == "report":
                    self._log_to(self.login_out, payload)
                elif kind == "refresh":
                    self.refresh_accounts()
                    self.refresh_session_table()
        except queue.Empty:
            pass
        except Exception as e:
            # 只捕 queue.Empty 时, 任何 UI 刷新异常都会让 after() 不再 reschedule →
            # 日志/任务状态静默冻结（界面像卡死但进程还活着）。异常后必须恢复调度。
            try:
                log.error(f"界面事件泵异常（已自动恢复，下一拍继续）: {e}")
            except Exception:
                pass
        finally:
            try:
                self.root.after(150, self._poll)
            except Exception:
                pass  # 根窗口已销毁: 无需再调度

    def _echo_out(self, box, line):
        """把日志同步写进页面上的输出框(裁剪到最近 ~300 行, 防止无限增长拖慢界面)。"""
        try:
            box.configure(state="normal")
            box.insert("end", f"{line['ts']} {line['msg']}\n")
            if int(box.index("end-1c").split(".")[0]) > 300:
                box.delete("1.0", "100.0")
            box.see("end")
            box.configure(state="disabled")
        except Exception:
            pass

    def _schedule_filter(self):
        """过滤输入防抖: 停止输入 250ms 后才重建表格, 避免每敲一个字全量重渲染。"""
        job = getattr(self, "_filter_job", None)
        if job:
            try:
                self.root.after_cancel(job)
            except Exception:
                pass
        self._filter_job = self.root.after(250, self.refresh_session_table)

    def _log_to(self, widget, msg):
        widget.configure(state="normal")
        widget.insert("end", msg + "\n")
        # 与 _echo_out 同款裁剪: login/report 输出框此前无上限增长, 长会话拖慢界面
        if int(widget.index("end-1c").split(".")[0]) > 300:
            widget.delete("1.0", "100.0")
        widget.see("end")
        widget.configure(state="disabled")


def cmd_crawl_export(ws):
    from core import cmd_crawl, cmd_export
    cmd_crawl(ws)
    cmd_export(ws)


def main():
    argv = sys.argv[1:]
    if argv and argv[0] == "verify-package":
        if len(argv) not in (2, 3) or (len(argv) == 3 and argv[2] != "--deep"):
            print("用法: doubao_gui.py verify-package <zip路径> [--deep]")
            return 2
        from core import verify_package
        report = verify_package(argv[1], deep=(len(argv) == 3))
        return 0 if report.get("ok") else 1
    # 无 GUI 子命令（打包冒烟/脚本化验收用）: exe --version / exe --selftest
    if "--version" in argv or "-v" in argv:
        print(f"{TOOL_NAME} python-gui v{TOOL_VERSION}")
        return 0
    if "--selftest" in argv:
        import io
        import selftest
        buf = io.StringIO()
        real_out = sys.stdout
        sys.stdout = buf
        rc = 1
        out = ""
        try:
            try:
                rc = selftest.main()
            finally:
                sys.stdout = real_out
                # 先取缓冲再走任何后续写盘/写 stderr —— selftest.main() 中途异常时
                # 缓冲输出是冻结 noconsole 环境下唯一可观测面, 绝不能丢（此前 try/finally
                # 直接 return rc, 异常路径 out 未赋值 → 崩溃零输出）
                out = buf.getvalue()
        except Exception:
            try:
                sys.stderr.write(out + "\n[SELFTEST-ABORTED]\n")
                sys.stderr.flush()
            except Exception:
                pass
            try:
                base = os.path.dirname(os.path.abspath(sys.executable)) if getattr(sys, "frozen", False) else os.getcwd()
                with open(os.path.join(base, "selftest_result.txt"), "w", encoding="utf-8") as f:
                    f.write(out)
            except Exception:
                pass
            raise
        try:
            sys.stderr.write(out)
            sys.stderr.flush()
        except Exception:
            pass
        try:
            # 打包为 --noconsole 后无控制台可见, 落盘一份供验收断言
            base = os.path.dirname(os.path.abspath(sys.executable)) if getattr(sys, "frozen", False) else os.getcwd()
            with open(os.path.join(base, "selftest_result.txt"), "w", encoding="utf-8") as f:
                f.write(out)
        except Exception:
            pass
        return rc
    ws_root = parse_args(argv)
    try:
        os.makedirs(ws_root, exist_ok=True)
    except OSError as e:
        # 工作区建不出来（盘不存在/只读/权限）: 回退 %LOCALAPPDATA% 兜底, 再不行给可读报错退出。
        # 此前直接崩溃, exe 双击启动表现为"窗口一闪而过"。
        fallback = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"),
                                "DoubaoSessionTool", "workspace")
        log.error(f"工作区目录创建失败: {ws_root}（{e}）—— 回退默认工作区: {fallback}")
        try:
            os.makedirs(fallback, exist_ok=True)
        except OSError as e2:
            print(f"错误: 工作区目录创建失败且兜底目录也不可用: {ws_root}（{e}）→ {fallback}（{e2}）")
            return 2
        ws_root = fallback
    app = App(ws_root)
    log.info(f"{TOOL_NAME} Python GUI（Session Studio）v{TOOL_VERSION} 已启动 · 工作区: {ws_root}")
    log.info("提示: 与 Node 版工作区互通（同一 doubao_workspace），账号/登录态/清单共用。")
    app.root.mainloop()
    return 0


if __name__ == "__main__":
    # 退出码透传（spec console=False, 退出码是唯一现成信号）: --version→0、--selftest→rc、GUI→0。
    # 此前 main() 返回值被丢弃, exe --selftest 失败也退 0。
    sys.exit(main())

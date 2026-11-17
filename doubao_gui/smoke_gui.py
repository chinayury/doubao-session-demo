# -*- coding: utf-8 -*-
"""smoke_gui.py —— GUI 冒烟: 打桩(防阻塞) → 构建 App → update → 断言 → 销毁。

用法: py -X utf8 smoke_gui.py   （退出码 0 = 通过）

防污染三件套（对齐 py-tests-support-F2）:
  1) update() 前 cancel_guide_jobs() —— 构建耗时可能已超过 after(250/900), 引导定时一旦
     触发, 无 Chrome/Edge 机器上会弹 grab_set 模态下载框污染冒烟输出;
  2) _ensure_browser/_first_run_hint 打成 no-op —— 从根上杜绝引导路径被真实执行;
  3) ask* 桩返回 False —— 任何遗漏的询问弹窗都视为"用户拒绝", 绝不自动同意下载。
"""
import gc
import os
import sys
import tempfile
import threading
import time
import weakref

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import doubao_gui as g

if not hasattr(g, "App"):
    # -m doubao_gui.smoke_gui 方式下 `import doubao_gui` 命中的是「包 __init__」（本目录按
    # 平铺脚本布局使用, 包语义仅作占位声明, 见 __init__.py）——此时按文件路径显式加载
    # doubao_gui.py 模块本体, 保证 `py -X utf8 -m doubao_gui.smoke_gui` 与
    # `py -X utf8 doubao_gui\smoke_gui.py` 两种方式行为一致（分包边界决策: 平铺优先）。
    import importlib.util
    _spec = importlib.util.spec_from_file_location(
        "doubao_gui_app", os.path.join(os.path.dirname(os.path.abspath(__file__)), "doubao_gui.py"))
    g = importlib.util.module_from_spec(_spec)
    sys.modules["doubao_gui_app"] = g
    _spec.loader.exec_module(g)

# ask* 一律拒绝（杜绝「自动同意下载浏览器」）; show* 吞掉提示
for name in ("showinfo", "showwarning", "showerror"):
    setattr(g.messagebox, name, lambda *a, **k: "ok")
for name in ("askyesno", "askokcancel"):
    setattr(g.messagebox, name, lambda *a, **k: False)

# 下载器打桩计数: 冒烟期绝不允许真实触发下载
_download_calls = []
_orig_download = g.download_runtime


def _count_download(*a, **k):
    _download_calls.append(a)
    return {"ok": False, "error": "smoke 环境禁止真实下载"}


g.download_runtime = _count_download

fails = []


def check(name, cond, detail=""):
    print(f"  [{'OK' if cond else 'FAIL'}] {name}" + (f" — {detail}" if not cond else ""))
    if not cond:
        fails.append(name)


tmp_ws = tempfile.mkdtemp(prefix="gui_smoke_")
import atexit
atexit.register(lambda: __import__("shutil").rmtree(tmp_ws, ignore_errors=True))

app = g.App(tmp_ws)
# 构建耗时可能已超过 after(250/900) 定时: update 前先取消引导定时 + 引导方法打 no-op
app.cancel_guide_jobs()
app._ensure_browser = lambda: None
app._first_run_hint = lambda: None
try:
    app.root.update()
except Exception as e:
    check("root.update 不抛错", False, str(e))
else:
    check("root.update 不抛错", True)
check("工作区生效", os.path.basename(app.ws_root) == os.path.basename(tmp_ws), app.ws_root)
check("版本哨兵: 状态栏版本 Label 实际渲染 v" + g.TOOL_VERSION,
      f"py v{g.TOOL_VERSION}" in str(app.version_label.cget("text")), app.version_label.cget("text"))
check("账号名占位符已填充（FocusIn 清空守卫可生效）", app.acct_name.get() == "新账号名（可选）", app.acct_name.get())
check("任务队列页挂了滚动条", bool(app.task_tree.cget("yscrollcommand")), "yscrollcommand 为空")
check("发布 dry-run 控件已构建", isinstance(getattr(app, "publish_dry", None), g.tk.BooleanVar))
check("下载器冒烟期零调用", len(_download_calls) == 0, str(_download_calls))
p, src = g.find_browser()
check("浏览器三级探测返回合法来源", src in ("env", "runtime", "bundled", "chrome", "edge", "none"), f"src={src}")
check("浏览器状态标签已填充", bool(app.browser_status.cget("text")) and "检测中" not in app.browser_status.cget("text"),
      app.browser_status.cget("text"))
check("账号下拉已填充", len(app.acct_sel["values"]) >= 1)
check("任务队列 TaskRunner 运行中回调已挂接", hasattr(app.runner, "on_update"))
ws_obj, acc = app.ws()
check("ws() 返回工作区与账号", ws_obj.root == os.path.abspath(tmp_ws) and acc.get("id") == "default")
check("发布功能控件: 发布按钮处理与 force 勾选已在管道页构建",
      callable(getattr(app, "act_publish", None)) and isinstance(getattr(app, "publish_force", None), g.tk.BooleanVar))

# ---- py-gui-F1: 提交时主线程快照账号 —— 提交后切换下拉框, 任务仍作用于提交时账号 ----
try:
    import pipeline as _pl
    reg = g.load_registry(app.ws_root)
    _acc2 = _pl.add_account(app.ws_root, reg, "冒烟二号")
    app.refresh_accounts()
    _disp1 = app._acct_display(next(a for a in reg["accounts"] if a["id"] == "default"))
    _disp2 = app._acct_display(_acc2)
    app.acct_var.set(_disp1)  # 提交时下拉 = default
    acted_on = []
    released = threading.Event()

    def _occupy():
        released.wait(10)  # 占住唯一 worker

    def _probe_task(ws_arg, acc_arg):
        acted_on.append((ws_arg.root, acc_arg["id"]))

    app.runner.submit("冒烟·占位", _occupy)
    ws_snap, acc_snap = app.snapshot_ctx()
    app.submit_task("冒烟·账号快照探测", lambda: _probe_task(ws_snap, acc_snap))
    app.acct_var.set(_disp2)  # 主线程把下拉切到 acc-2 —— 任务必须仍作用于提交时的 default
    released.set()
    deadline = time.time() + 10
    while not acted_on and time.time() < deadline:
        app.root.update()
        time.sleep(0.05)
    check("提交后切下拉不影响已提交任务（任务作用于提交时账号 default）",
          len(acted_on) == 1 and acted_on[0][1] == "default", str(acted_on))
    check("快照工作区指向提交时账号工作区（default 账号 = 根工作区）",
          bool(acted_on) and os.path.abspath(acted_on[0][0]) == os.path.abspath(tmp_ws),
          str(acted_on))

    # ---- py-gui-F1: 主线程不在 mainloop（手动 update 驱动）时提交并执行任务不抛 RuntimeError ----
    rterr = []

    def _plain_task(ws_arg, acc_arg):
        time.sleep(0.1)

    try:
        ws2, acc2 = app.snapshot_ctx()
        app.submit_task("冒烟·手动泵任务", lambda: _plain_task(ws2, acc2))
        deadline = time.time() + 10
        done = False
        while time.time() < deadline:
            app.root.update()  # 不进 mainloop, 手动泵事件
            t = app.runner.tasks[0]
            if t["label"] == "冒烟·手动泵任务" and t["status"] in ("done", "failed"):
                done = t["status"] == "done"
                if t["status"] == "failed":
                    rterr.append(t.get("error"))
                break
            time.sleep(0.05)
        check("主线程不在 mainloop 时任务正常完成（无 RuntimeError/不挂死）", done, str(rterr))
    except Exception as e:
        check("主线程不在 mainloop 时任务正常完成（无 RuntimeError/不挂死）", False, repr(e))

    # ---- py-gui-F2/F3: App 生命周期 —— shutdown 摘订阅者 + 停线程, App 可被 gc ----
    check("当前订阅者恰 1 个（本实例）", len(g.log.subscribers) == 1, str(len(g.log.subscribers)))
    app_ref = weakref.ref(app)
    thread_before = threading.active_count()
    app.shutdown()  # 摘除 log.subscribers + TaskRunner 收哨兵退出 + destroy
    del app
    gc.collect()
    deadline = time.time() + 5
    while threading.active_count() > thread_before - 1 and time.time() < deadline:
        time.sleep(0.05)
    check("shutdown 后 App 可被 gc 回收（无强引用环残留）", app_ref() is None)
    check("shutdown 后 TaskRunner 线程已退出（active_count 不随实例累积）",
          threading.active_count() <= thread_before - 1, f"before={thread_before} now={threading.active_count()}")

    # 第二个 App 实例化后: 订阅者仍为 1（旧实例订阅已摘除, 不累积）
    app2 = g.App(tmp_ws)
    app2.cancel_guide_jobs()
    app2._ensure_browser = lambda: None
    app2._first_run_hint = lambda: None
    app2.root.update()
    check("第二个 App 实例化后 log.subscribers 仍为 1（不随实例累积）", len(g.log.subscribers) == 1,
          str(len(g.log.subscribers)))
    thr2 = threading.active_count()
    app2.shutdown()
    del app2
    gc.collect()
    deadline = time.time() + 5
    while threading.active_count() > thr2 - 1 and time.time() < deadline:
        time.sleep(0.05)
    check("第二个 App shutdown 后线程数回落", threading.active_count() <= thr2 - 1,
          f"peak={thr2} now={threading.active_count()}")
except Exception as e:
    check("GUI 冒烟探针链不抛异常", False, repr(e))

check("冒烟期下载器零调用（收尾复核）", len(_download_calls) == 0, str(_download_calls))

print()
if fails:
    print(f"GUI SMOKE FAIL — {len(fails)} 项未通过: {fails}")
    sys.exit(1)
print("GUI SMOKE PASS")
sys.exit(0)

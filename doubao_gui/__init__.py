# -*- coding: utf-8 -*-
"""doubao_gui —— 平铺脚本布局（约定显式化）。

本目录按「平铺脚本」方式使用: 每个脚本用 `py -X utf8 doubao_gui\\<script>.py` 直接运行
（run.bat / run.vbs 同理），脚本内部 `sys.path.insert(0, 本目录)` 后以顶层模块名互相
`from core import ...`（而不是 `from doubao_gui.core import ...`）。

模块解析规则（为什么不走常规包导入）: 各脚本都把「本目录」插到 sys.path 前列，
`import core` / `import doubao_gui` 命中的是本目录下的同名 .py 模块 ——
若从项目根以 `py -X utf8 -m doubao_gui.smoke_gui` 方式运行，父目录在 sys.path 里，
`import core` 将找不到模块。因此请始终用平铺脚本方式运行（run.bat），
不要依赖 `-m doubao_gui.*` 包语义。启动方式见 run.bat 或 doubao_gui.py 顶部注释。
"""

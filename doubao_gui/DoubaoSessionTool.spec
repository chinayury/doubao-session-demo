# -*- mode: python ; coding: utf-8 -*-
# DoubaoSessionTool.spec —— Python 单机版 PyInstaller 打包配置（构建事实源）。
#
# S10: 早期 scripts/build_exe.bat 用一长串 CLI 参数打包、与本 spec 双配置并存，已产生漂移
# （spec upx=True vs CLI 默认不用 UPX）。现统一为: bat 只负责前置检查与 cd，
# 实际执行 `py -3.14 -m PyInstaller --noconfirm --clean DoubaoSessionTool.spec`，
# 所有构建配置以本文件为唯一事实源（datas/hiddenimports/onefile/noconsole 都在这里改）。
#
# 用法（bat 内部等价）:
#   cd doubao_gui && py -3.14 -m PyInstaller --noconfirm --clean DoubaoSessionTool.spec
# 产物: doubao_gui/dist/DoubaoSessionTool.exe
#
# 注意: 必须用常规版解释器 py -3.14（免线程版 3.14t 无 PyInstaller 支持）。
# 路径以 spec 自身位置解析，不依赖调用方 cwd。
# PyInstaller exec spec 时注入 SPECPATH（= spec 所在目录）；注意 spec 里没有 __file__。
import os

HERE = os.path.abspath(globals().get("SPECPATH") or os.getcwd())
SCRIPT = os.path.join(HERE, "doubao_gui.py")
BROWSER_RUNTIME_JSON = os.path.join(HERE, "browser_runtime.json")

a = Analysis(
    [SCRIPT],
    pathex=[HERE],
    binaries=[],
    datas=[(BROWSER_RUNTIME_JSON, '.')],
    # selftest/browser 是运行时按需 import 的模块（--selftest 冒烟闸门与懒下载器），
    # 静态分析扫不到，必须显式声明，与早期 build_exe.bat 的 --hidden-import 一致。
    hiddenimports=['selftest', 'browser'],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='DoubaoSessionTool',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    # upx=False（S10）: 早期 spec 与 bat 行为漂移的点。CLI 打包从未启用 UPX；
    # UPX 压缩易触发杀软误报且要求装机装 UPX，与 bat 历史产物（11.3MB，未压缩）保持一致。
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

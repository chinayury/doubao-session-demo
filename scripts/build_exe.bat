@echo off
rem build_exe.bat -- Python single-file build (PyInstaller onefile, no console window)
rem Output: doubao_gui\dist\DoubaoSessionTool.exe (tens of MB; first launch guides
rem         lazy browser-runtime download when no browser is present)
rem Prereq: py -3.14 -m pip install pyinstaller websocket-client
rem Note:   must use the regular interpreter py -3.14 (free-threaded 3.14t has no PyInstaller support)
rem S10:    build config lives in doubao_gui\DoubaoSessionTool.spec as the single source of
rem         truth (datas/hiddenimports/onefile/noconsole/upx). This bat only does prereq
rem         checks and cd; inline CLI args were removed to end the bat/spec config drift.
rem Keep this file ASCII-only: cmd.exe reads .bat in the OEM codepage (e.g. 936), and
rem UTF-8 Chinese comments get mangled into stray commands that break later lines.
setlocal
cd /d "%~dp0..\doubao_gui"

py -3.14 -m PyInstaller --noconfirm --clean DoubaoSessionTool.spec
if errorlevel 1 (
  echo [build_exe] build failed
  exit /b 1
)
echo [build_exe] done: dist\DoubaoSessionTool.exe
echo [build_exe] verify: dist\DoubaoSessionTool.exe --version ^&^& dist\DoubaoSessionTool.exe --selftest
endlocal

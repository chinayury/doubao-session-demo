' 豆包会话工作台 —— 无控制台窗口启动器(双击即开,无黑框)
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Run "pyw -X utf8 doubao_gui.py", 0, False

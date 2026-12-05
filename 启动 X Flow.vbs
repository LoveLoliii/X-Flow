Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = dir & "\node_modules\electron\dist\electron.exe"
cmd = """" & electronExe & """ --no-sandbox """ & dir & """"
shell.Run cmd, 1, False

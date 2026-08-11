Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

appDir = fso.GetParentFolderName(WScript.ScriptFullName)
electron = fso.BuildPath(appDir, "node_modules\electron\dist\electron.exe")

If Not fso.FileExists(electron) Then
  MsgBox "Chat Animator is not installed yet. Run npm install in the app folder first.", 16, "Chat Animator"
  WScript.Quit 1
End If

shell.CurrentDirectory = appDir
shell.Run Chr(34) & electron & Chr(34) & " " & Chr(34) & appDir & Chr(34), 1, False

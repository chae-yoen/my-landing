' Ggaebi AI Blog Mate launcher (Windows)
' - Starts the app server in the background (no black window)
' - Opens the browser when the server is ready
' - "/silent" argument: start server only (used at Windows login)
Option Explicit
Dim sh, fso, appDir, dataDir, logFile, port, url, i, http, ready, silent
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

appDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
dataDir = sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\.ggaebi-blog-mate"
If Not fso.FolderExists(dataDir) Then fso.CreateFolder dataDir
logFile = dataDir & "\server.log"
port = "5173"
url = "http://127.0.0.1:" & port
silent = (WScript.Arguments.Count > 0)

' Build the screen files once if missing
If Not fso.FolderExists(appDir & "\dist") Then
  sh.Run "cmd /s /c ""cd /d """ & appDir & """ && npm run build""", 1, True
End If

' Start server hidden (exits by itself if it is already running)
sh.Run "cmd /s /c ""cd /d """ & appDir & """ && node server\index.js >> """ & logFile & """ 2>&1""", 0, False

If Not silent Then
  ready = False
  For i = 1 To 40
    WScript.Sleep 500
    On Error Resume Next
    Set http = CreateObject("MSXML2.XMLHTTP")
    http.Open "GET", url & "/api/health", False
    http.Send
    If Err.Number = 0 Then
      If http.Status = 200 Then ready = True
    End If
    Err.Clear
    On Error GoTo 0
    If ready Then Exit For
  Next
  If ready Then
    sh.Run url
  Else
    MsgBox "Server did not start. Check the log file:" & vbCrLf & logFile, 48, "Blog Mate"
  End If
End If

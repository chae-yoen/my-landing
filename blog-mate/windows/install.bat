@echo off
cd /d "%~dp0.."
echo.
echo  Ggaebi AI Blog Mate - install
echo  ==============================
echo.
if not exist ".env" (
  echo  [!] .env file not found in this folder. Copy your .env here first.
  echo.
)
echo  [1/3] npm install ...
call npm install
if errorlevel 1 goto :fail
echo.
echo  [2/3] building screen files ...
call npm run build
if errorlevel 1 goto :fail
echo.
echo  [3/3] creating shortcuts ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0shortcuts.ps1" -Action install
if errorlevel 1 goto :fail
echo.
echo  Done! Double-click the desktop icon, or open http://127.0.0.1:5173
echo  The server will also start automatically when Windows starts.
echo.
pause
exit /b 0
:fail
echo.
echo  [ERROR] Something failed. Send a screenshot of this window.
pause
exit /b 1

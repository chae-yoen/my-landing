@echo off
echo.
echo  Ggaebi AI Blog Mate - update from GitHub
echo  =======================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1"
if errorlevel 1 (
  echo.
  echo  [ERROR] Update failed. Send a screenshot of this window.
)
echo.
pause

@echo off
call "%~dp0stop.bat"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0shortcuts.ps1" -Action remove
echo  Shortcuts and auto start removed. (Your posts in the browser are not deleted.)
pause

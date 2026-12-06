@echo off
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5173" ^| findstr "LISTENING"') do (
  taskkill /PID %%a /F >nul 2>&1 && echo  Stopped server (PID %%a)
)
echo  Done.
timeout /t 2 >nul

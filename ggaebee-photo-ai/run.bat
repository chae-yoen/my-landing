@echo off
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
chcp 65001 >nul
echo GGAEBEE PHOTO AI 0.1.1
echo.

if exist ".venv\Scripts\python.exe" goto deps

set "PY="
py -3 -c "import sys; sys.exit(sys.version_info < (3, 11))" >nul 2>nul && set "PY=py -3"
if not defined PY python -c "import sys; sys.exit(sys.version_info < (3, 11))" >nul 2>nul && set "PY=python"
if not defined PY goto nopython
echo [1/2] Preparing Python environment...
%PY% -m venv .venv || goto failed

:deps
fc /b requirements.txt ".venv\installed.txt" >nul 2>nul && goto start
echo [2/2] Installing packages. This happens only once and takes a few minutes...
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r requirements.txt || goto failed
copy /y requirements.txt ".venv\installed.txt" >nul

:start
".venv\Scripts\python.exe" -m ggaebee %*
if errorlevel 1 goto failed
exit /b 0

:nopython
echo.
echo Python 3.11 or newer is required.
echo Install it from https://www.python.org/downloads/ and check "Add python.exe to PATH".
echo Then run this file again.
pause
exit /b 1

:failed
echo.
echo Something went wrong. Please check the message above.
pause
exit /b 1

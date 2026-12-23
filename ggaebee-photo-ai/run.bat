@echo off
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
chcp 65001 >nul
echo GGAEBEE PHOTO AI 0.5.1
echo.

py -3 -c "import sys; sys.exit(sys.version_info < (3, 11))" >nul 2>nul
if not errorlevel 1 goto withpy
python -c "import sys; sys.exit(sys.version_info < (3, 11))" >nul 2>nul
if not errorlevel 1 goto withpython

echo Python 3.11 or newer is required.
echo Install it from https://www.python.org/downloads/ and check "Add python.exe to PATH".
echo Then run this file again.
goto stop

:withpy
py -3 launch.py %*
goto finished

:withpython
python launch.py %*

:finished
if not errorlevel 1 exit /b 0

:stop
echo.
pause
exit /b 1

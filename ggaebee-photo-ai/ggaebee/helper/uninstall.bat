@echo off
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
chcp 65001 >nul
echo GGAEBEE HELPER - UNINSTALL
if not exist "ggaebee_helper.py" goto unzip
py -3 -c "import sys; sys.exit(sys.version_info < (3, 11))" >nul 2>nul
if not errorlevel 1 goto withpy
python -c "import sys; sys.exit(sys.version_info < (3, 11))" >nul 2>nul
if not errorlevel 1 goto withpython
echo Python 3.11 or newer is required. https://www.python.org/downloads/
goto stop
:unzip
echo Please extract the whole ZIP file first, then run this file again.
goto stop
:withpy
py -3 ggaebee_helper.py --uninstall
goto stop
:withpython
python ggaebee_helper.py --uninstall
:stop
echo.
pause

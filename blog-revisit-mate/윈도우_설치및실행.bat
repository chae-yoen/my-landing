@echo off
chcp 65001 >nul
title 깨비의 블로그 답방 메이트
cd /d "%~dp0"

if exist ".venv\Scripts\pythonw.exe" goto run

echo.
echo  처음 실행이라 필요한 구성요소를 설치하고 있어요. (3~5분 정도 걸릴 수 있어요)
echo.
set "PY="
where py >nul 2>nul && set "PY=py -3"
if not defined PY (
  where python >nul 2>nul && set "PY=python"
)
if not defined PY goto nopython

%PY% -m venv .venv || goto nopython
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements.txt || goto fail

:run
start "" ".venv\Scripts\pythonw.exe" run_app.py
exit /b 0

:nopython
echo.
echo  [안내] 파이썬(Python)이 설치되어 있지 않아요.
echo  https://www.python.org/downloads/ 에서 설치한 뒤 이 파일을 다시 더블클릭해 주세요.
echo  설치 첫 화면에서 "Add python.exe to PATH" 를 꼭 체크해 주세요.
echo.
pause
exit /b 1

:fail
echo.
echo  [안내] 설치 중 오류가 발생했어요. 인터넷 연결을 확인한 뒤 다시 실행해 주세요.
echo  계속 실패하면 .venv 폴더를 지우고 다시 시도해 주세요.
echo.
pause
exit /b 1

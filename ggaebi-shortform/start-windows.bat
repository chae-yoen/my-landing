@echo off
chcp 65001 > nul
title 깨비의 AI 숏폼 메이커
cd /d "%~dp0"
where node > nul 2>&1
if errorlevel 1 (
  echo [안내] Node.js가 설치되어 있지 않아요. 설치 페이지를 열게요. 설치 후 이 파일을 다시 실행해 주세요.
  start https://nodejs.org/ko/download
  pause
  exit /b
)
rem 이미 켜져 있으면 브라우저만 열기
node scripts\server-ctl.cjs status
if not errorlevel 1 (
  echo 깨비 숏폼 메이커가 이미 켜져 있어요. 브라우저로 열게요.
  node scripts\server-ctl.cjs open
  node scripts\setup-launch.mjs
  timeout /t 3 > nul
  exit /b
)
node scripts\check-deps.cjs
if errorlevel 1 (
  echo [1/3] 필요한 프로그램을 설치하고 있어요. 처음이거나 업데이트 직후라면 몇 분 걸릴 수 있어요...
  call npm install
  if errorlevel 1 ( echo 설치 중 오류가 났어요. 위 메시지를 확인해 주세요. & pause & exit /b )
)
echo [2/3] 화면 파일을 최신으로 준비하고 있어요...
call npm run build > nul 2>&1 || call npm run build
echo [3/3] 깨비 숏폼 메이커를 창 없이 켜고 있어요...
set GGAEBI_BACKGROUND=1
set OPEN_BROWSER=
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath 'node' -ArgumentList 'server\index.js' -WindowStyle Hidden"
node scripts\server-ctl.cjs wait
if errorlevel 1 (
  echo 켜지지 않았어요. data\logs\server.log 파일 내용을 확인해 주세요.
  pause
  exit /b
)
node scripts\server-ctl.cjs open
echo.
echo  ✅ 켜졌어요! 이제 이 창을 닫아도 깨비 숏폼 메이커는 계속 실행돼요.
node scripts\setup-launch.mjs
echo.
echo  다음부터는 이 파일 대신:
echo     - 바탕화면의 [깨비 숏폼 메이커] 아이콘 더블클릭 (꺼져 있으면 알아서 켜고 열어요)
echo     - 또는 브라우저 즐겨찾기: http://ggaebi.localhost:5178  (http://localhost:5178 도 같아요)
echo     끄고 싶을 땐: stop-windows.bat, 또는 [⚙️ 환경 설정] - [프로그램 끄기]
echo.
echo  (이 창은 15초 뒤에 저절로 닫혀요)
timeout /t 15 > nul
exit /b

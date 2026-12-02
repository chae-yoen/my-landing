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
node scripts\check-deps.cjs
if errorlevel 1 (
  echo [1/2] 필요한 프로그램을 설치하고 있어요. 처음이거나 업데이트 직후라면 몇 분 걸릴 수 있어요...
  call npm install
  if errorlevel 1 ( echo 설치 중 오류가 났어요. 위 메시지를 확인해 주세요. & pause & exit /b )
)
echo [2/2] 화면 파일을 최신으로 준비하고 있어요...
call npm run build > nul 2>&1 || call npm run build
set OPEN_BROWSER=1
node server\index.js
pause

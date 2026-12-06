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
rem 켜져 있는 게 예전 버전이면 끄고 새 버전으로, 필요하면 부품 설치·화면 다시 만들기 후 창 없이 켜기
node scripts\server-ctl.cjs launch --open --setup
if errorlevel 1 (
  pause
  exit /b
)
echo.
echo  이제 이 창을 닫아도 깨비 숏폼 메이커는 계속 실행돼요.
echo  다음부터는 이 파일 대신:
echo     - 바탕화면의 [깨비 숏폼 메이커] 아이콘 더블클릭 (꺼져 있거나 예전 버전이면 알아서 새로 켜고 열어요)
echo     - 또는 브라우저 즐겨찾기: http://ggaebi.localhost:5178
echo     끄고 싶을 땐: stop-windows.bat, 또는 [⚙️ 환경 설정] - [프로그램 끄기]
echo.
echo  (이 창은 15초 뒤에 저절로 닫혀요)
timeout /t 15 > nul
exit /b

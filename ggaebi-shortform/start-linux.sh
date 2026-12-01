#!/bin/bash
# 깨비의 AI 숏폼 메이커 — Linux 실행 스크립트
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "[안내] Node.js가 설치되어 있지 않아요. 설치 페이지를 열게요. 설치 후 이 파일을 다시 실행해 주세요."
  xdg-open "https://nodejs.org/ko/download" 2>/dev/null
  read -r -p "엔터를 누르면 닫혀요"
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "[1/2] 처음 실행이라 필요한 프로그램을 설치하고 있어요. 몇 분 걸릴 수 있어요..."
  npm install || { echo "설치 중 오류가 났어요."; read -r; exit 1; }
fi
if [ ! -f web/dist/index.html ]; then
  echo "[2/2] 화면 파일을 만들고 있어요..."
  npm run build
fi
OPEN_BROWSER=1 node server/index.js

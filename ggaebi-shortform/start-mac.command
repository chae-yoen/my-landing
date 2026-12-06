#!/bin/bash
# 깨비의 AI 숏폼 메이커 — macOS (더블클릭) 실행 파일
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "[안내] Node.js가 설치되어 있지 않아요. 설치 페이지를 열게요. 설치 후 이 파일을 다시 실행해 주세요."
  open "https://nodejs.org/ko/download" 2>/dev/null
  read -r -p "엔터를 누르면 닫혀요"
  exit 1
fi
# 이미 켜져 있으면 브라우저만 열기
if node scripts/server-ctl.cjs status; then
  echo "깨비 숏폼 메이커가 이미 켜져 있어요. 브라우저로 열게요."
  node scripts/server-ctl.cjs open
  exit 0
fi
if ! node scripts/check-deps.cjs; then
  echo "[1/3] 필요한 프로그램을 설치하고 있어요. 처음이거나 업데이트 직후라면 몇 분 걸릴 수 있어요..."
  npm install || { echo "설치 중 오류가 났어요."; read -r; exit 1; }
fi
echo "[2/3] 화면 파일을 최신으로 준비하고 있어요..."
npm run build >/dev/null 2>&1 || npm run build
echo "[3/3] 깨비 숏폼 메이커를 창 없이 켜고 있어요..."
GGAEBI_BACKGROUND=1 nohup node server/index.js >/dev/null 2>&1 &
disown 2>/dev/null
if ! node scripts/server-ctl.cjs wait; then
  echo "켜지지 않았어요. data/logs/server.log 파일 내용을 확인해 주세요."
  read -r
  exit 1
fi
node scripts/server-ctl.cjs open
node scripts/setup-launch.mjs
echo "    다음부터는 브라우저 즐겨찾기 http://ggaebi.localhost:5178 로 바로 열 수 있어요 (PC를 켜면 자동으로 켜져 있어요)"
echo ""
echo " ✅ 켜졌어요! 이제 이 창을 닫아도 깨비 숏폼 메이커는 계속 실행돼요."
echo "    끄고 싶을 땐: stop-mac.command 실행, 또는 화면의 [⚙️ 환경 설정] - [프로그램 끄기]"
echo "    기록 파일: data/logs/server.log"

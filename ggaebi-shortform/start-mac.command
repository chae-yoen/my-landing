#!/bin/bash
# 깨비의 AI 숏폼 메이커 — macOS (더블클릭) 실행 파일
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "[안내] Node.js가 설치되어 있지 않아요. 설치 페이지를 열게요. 설치 후 이 파일을 다시 실행해 주세요."
  open "https://nodejs.org/ko/download" 2>/dev/null
  read -r -p "엔터를 누르면 닫혀요"
  exit 1
fi
# 켜져 있는 게 예전 버전이면 끄고 새 버전으로, 필요하면 부품 설치·화면 다시 만들기 후 창 없이 켜기
if ! node scripts/server-ctl.cjs launch --open --setup; then
  read -r -p "엔터를 누르면 닫혀요"
  exit 1
fi
echo ""
echo " 이제 이 창을 닫아도 깨비 숏폼 메이커는 계속 실행돼요.\n    다음부터는 브라우저 즐겨찾기 http://ggaebi.localhost:5178 로 바로 열 수 있어요"
echo "    끄고 싶을 땐: stop-mac.command 실행, 또는 화면의 [⚙️ 환경 설정] - [프로그램 끄기]"

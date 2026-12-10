#!/bin/bash
# 깨비의 블로그 답방 메이트 (macOS) - 더블클릭으로 실행
cd "$(dirname "$0")" || exit 1
if [ ! -x ".venv/bin/python" ]; then
  echo "처음 실행이라 필요한 구성요소를 설치하고 있어요. (3~5분 정도 걸릴 수 있어요)"
  if ! command -v python3 >/dev/null 2>&1; then
    echo "파이썬(Python 3)이 없어요. https://www.python.org/downloads/ 에서 설치한 뒤 다시 실행해 주세요."
    read -r -p "엔터를 누르면 닫혀요." _
    exit 1
  fi
  python3 -m venv .venv && .venv/bin/python -m pip install --upgrade pip && .venv/bin/python -m pip install -r requirements.txt || {
    echo "설치 중 오류가 발생했어요. 인터넷 연결을 확인한 뒤 다시 실행해 주세요."
    read -r -p "엔터를 누르면 닫혀요." _
    exit 1
  }
fi
exec .venv/bin/python run_app.py

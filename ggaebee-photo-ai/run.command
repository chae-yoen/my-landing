#!/bin/sh
# macOS / Linux 실행 파일
cd "$(dirname "$0")" || exit 1
if [ ! -x .venv/bin/python ]; then
  for py in python3 python3.14 python3.13 python3.12 python3.11; do
    "$py" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null && break
    py=
  done
  [ -n "$py" ] || { echo "Python 3.11 이상이 필요해요: https://www.python.org/downloads/"; exit 1; }
  "$py" -m venv .venv || exit 1
fi
if ! cmp -s requirements.txt .venv/installed.txt; then
  echo "필요한 패키지를 설치하는 중이에요. 처음 한 번만 몇 분 걸려요."
  .venv/bin/python -m pip install -q --disable-pip-version-check -r requirements.txt || exit 1
  cp requirements.txt .venv/installed.txt
fi
exec .venv/bin/python -m ggaebee "$@"

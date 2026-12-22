#!/bin/sh
# macOS / Linux 실행 파일
cd "$(dirname "$0")" || exit 1
for py in python3 python3.15 python3.14 python3.13 python3.12 python3.11; do
  if "$py" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
    exec "$py" launch.py "$@"
  fi
done
echo "Python 3.11 이상이 필요해요: https://www.python.org/downloads/"
exit 1

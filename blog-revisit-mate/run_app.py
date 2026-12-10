"""더블클릭 실행용 진입점 (PyInstaller 빌드도 이 파일을 사용)."""
import sys

from kkaebi.app import main

if __name__ == "__main__":
    sys.exit(main())

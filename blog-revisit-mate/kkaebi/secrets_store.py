"""API 키 보관.

1순위: 운영체제 보안 저장소(keyring)
  - Windows: 자격 증명 관리자 / macOS: 키체인
2순위(keyring 사용 불가 시): 사용자 데이터 폴더의 파일(소유자만 읽기 권한)
코드나 설정 JSON 에는 절대 저장하지 않는다.
"""
from __future__ import annotations

import os
import stat

from .config import APP_ID, data_dir

_USER = "anthropic_api_key"


def _fallback_file():
    return data_dir() / ".api_key"


def _keyring():
    try:
        import keyring
        from keyring.backends import fail

        kr = keyring.get_keyring()
        if isinstance(kr, fail.Keyring):
            return None
        return keyring
    except Exception:
        return None


def storage_kind() -> str:
    return "운영체제 보안 저장소" if _keyring() else "로컬 파일(보조 저장)"


def get_api_key() -> str:
    env = os.environ.get("ANTHROPIC_API_KEY")
    if env:
        return env.strip()
    kr = _keyring()
    if kr:
        try:
            v = kr.get_password(APP_ID, _USER)
            if v:
                return v.strip()
        except Exception:
            pass
    f = _fallback_file()
    if f.exists():
        return f.read_text(encoding="utf-8").strip()
    return ""


def set_api_key(value: str) -> str:
    value = value.strip()
    kr = _keyring()
    if kr:
        try:
            kr.set_password(APP_ID, _USER, value)
            if _fallback_file().exists():
                _fallback_file().unlink()
            return storage_kind()
        except Exception:
            pass
    f = _fallback_file()
    f.write_text(value, encoding="utf-8")
    try:
        os.chmod(f, stat.S_IRUSR | stat.S_IWUSR)
    except OSError:
        pass
    return "로컬 파일(보조 저장)"


def delete_api_key() -> None:
    kr = _keyring()
    if kr:
        try:
            kr.delete_password(APP_ID, _USER)
        except Exception:
            pass
    f = _fallback_file()
    if f.exists():
        f.unlink()


# ---------------- 서버판 비밀번호(노트북 자동 연동용) ----------------
_SERVER_USER = "server_password"


def _server_file():
    return data_dir() / ".server_password"


def get_server_password() -> str:
    kr = _keyring()
    if kr:
        try:
            v = kr.get_password(APP_ID, _SERVER_USER)
            if v:
                return v
        except Exception:
            pass
    f = _server_file()
    return f.read_text(encoding="utf-8") if f.exists() else ""


def set_server_password(value: str) -> None:
    kr = _keyring()
    if kr:
        try:
            kr.set_password(APP_ID, _SERVER_USER, value)
            if _server_file().exists():
                _server_file().unlink()
            return
        except Exception:
            pass
    f = _server_file()
    f.write_text(value, encoding="utf-8")
    try:
        os.chmod(f, stat.S_IRUSR | stat.S_IWUSR)
    except OSError:
        pass


def delete_server_password() -> None:
    kr = _keyring()
    if kr:
        try:
            kr.delete_password(APP_ID, _SERVER_USER)
        except Exception:
            pass
    if _server_file().exists():
        _server_file().unlink()


def mask(key: str) -> str:
    if not key:
        return "(없음)"
    if len(key) <= 12:
        return "*" * len(key)
    return key[:7] + "…" + key[-4:]

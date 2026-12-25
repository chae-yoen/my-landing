"""앱 경로와 사용자 설정(JSON)을 관리한다.

민감 정보(API 키)는 여기 저장하지 않는다 → secrets_store.py 참고.
"""
from __future__ import annotations

import json
import os
import sys
import threading
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path

from .ai.prompts import DEFAULT_EXAMPLES, DEFAULT_RULES

APP_NAME = "깨비의 블로그 답방 메이트"
APP_ID = "KkaebiBlogMate"

# 1M 토큰당 USD 가격 (2026-11 기준 공개 가격). 설정 파일에서 덮어쓸 수 있다.
DEFAULT_PRICES = {
    "claude-opus-5-5": {"input": 4.00, "output": 20.00, "cache_read": 0.20},
    # 빠른 모드(speed="fast")로 처리된 요청: 2배 가격(캐시 배율은 그 위에 적용)
    "claude-opus-5-5:fast": {"input": 8.00, "output": 40.00, "cache_read": 0.40},
    "claude-sonnet-5-5": {"input": 2.00, "output": 10.00, "cache_read": 0.10},
    "claude-haiku-5-5": {"input": 0.10, "output": 0.50, "cache_read": 0.01},
    # 서버 측 대체(fallback) 모델이 응답한 경우를 위한 가격
    "claude-opus-5": {"input": 5.00, "output": 25.00, "cache_read": 0.50},
    "claude-opus-4-8": {"input": 5.00, "output": 25.00, "cache_read": 0.50},
    "claude-sonnet-5": {"input": 2.00, "output": 10.00, "cache_read": 0.20},
}

MODEL_CHOICES = [
    ("auto", "⚡ 자동 (가장 빠른 모델을 알아서 골라 씀 · 추천)"),
    ("claude-opus-5-5", "Claude Opus 5.5 (가장 자연스러움 · 느림)"),
    ("claude-sonnet-5-5", "Claude Sonnet 5.5 (품질/비용 균형)"),
    ("claude-haiku-5-5", "Claude Haiku 5.5 (가장 저렴)"),
]


def data_dir() -> Path:
    """사용자별 데이터 폴더 (DB, 브라우저 세션, 로그)."""
    env = os.environ.get("KKAEBI_DATA_DIR")
    if env:
        p = Path(env)
    elif sys.platform == "win32":
        p = Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local"))) / APP_ID
    elif sys.platform == "darwin":
        p = Path.home() / "Library" / "Application Support" / APP_ID
    else:
        p = Path(os.environ.get("XDG_DATA_HOME", str(Path.home() / ".local" / "share"))) / APP_ID
    p.mkdir(parents=True, exist_ok=True)
    return p


def db_path() -> Path:
    return data_dir() / "kkaebi.sqlite3"


def browser_profile_dir(demo: bool = False) -> Path:
    p = data_dir() / ("browser_profile_demo" if demo else "browser_profile")
    p.mkdir(parents=True, exist_ok=True)
    return p


def logs_dir() -> Path:
    p = data_dir() / "logs"
    p.mkdir(parents=True, exist_ok=True)
    return p


def debug_dir() -> Path:
    p = data_dir() / "debug"
    p.mkdir(parents=True, exist_ok=True)
    return p


def settings_path() -> Path:
    return data_dir() / "settings.json"


@dataclass
class Settings:
    # --- AI ---
    model: str = "auto"  # 자동: 쓸 수 있는 모델 중 실제로 가장 빠른 모델로
    effort: str = "low"  # 짧은 댓글이라 low 로 충분. 설정에서 변경 가능
    ai_fast_mode: bool = False  # AI 빠른 모드(Opus 5.5 전용): 글 쓰는 속도 최대 2.5배, 요금 2배
    max_body_chars: int = 1000  # 상대 글 본문은 앞에서 이만큼만 읽고 분석(긴 글을 통째로 볼 필요 없음)
    auto_regenerate_on_violation: bool = True
    like_guide: bool = True  # 댓글 등록 후 그 글 화면으로 옮겨 [공감] 버튼을 보여 주기(누르는 건 사용자가 직접)
    similarity_threshold: float = 0.55
    recent_compare_count: int = 30
    style_rules: str = DEFAULT_RULES
    style_examples: str = DEFAULT_EXAMPLES
    prices: dict = field(default_factory=lambda: json.loads(json.dumps(DEFAULT_PRICES)))
    usd_krw: float = 1400.0

    # --- 안전 / 속도 제한 ---
    min_delay_sec: float = 0.8  # 블로그와 블로그 사이 대기(최소) — 블로그를 '읽기'만 하는 간격(댓글 등록 간격은 따로)
    max_delay_sec: float = 1.6  # 블로그와 블로그 사이 대기(최대)
    nav_gap_sec: float = 1.2  # 페이지 이동 사이 최소 간격
    max_blogs_per_run: int = 200  # '작업 시작' 1회당 분석할 최대 블로그 수
    daily_comment_limit: int = 200  # 하루 최대 승인(등록) 댓글 수
    min_comment_interval_sec: int = 1  # 댓글 승인 사이 최소 간격(초). 등록은 사람이 직접 누르니 짧게
    max_consecutive_errors: int = 3  # 연속 오류 시 자동 일시정지
    max_comment_pages: int = 15  # 댓글 '더보기'/페이지 최대 확인 횟수
    settings_rev: int = 9  # 설정 형식 버전(기본값 변경 시 이전 기본값을 옮겨 주기 위함)
    max_post_age_days: int = 30  # 최신 글이 이보다 오래됐으면 답방 대상에서 제외 (0 = 제한 없음)
    min_post_comments: int = 10  # 이웃 최신 글 댓글 수가 이보다 적으면 자동으로 건너뜀 (0 = 확인 안 함)
    auto_fill_next: bool = True  # 답방 완료 후 다음 '검토 대기' 이웃 댓글 창을 열면서 후보 1을 바로 써 두기

    # --- 휴대폰 리모컨 ---
    remote_enabled: bool = False  # 휴대폰에서 검토·승인할 수 있게 PC에서 작은 화면을 열어 둘지
    remote_port: int = 8765
    remote_token: str = ""  # 휴대폰 접속 비밀 코드(처음 켤 때 자동으로 만들어짐)
    # 노트북이 꺼져 있어도 휴대폰으로 기록 보기: 이 폴더(보통 내 구글 드라이브·OneDrive)에 보기 전용 PDF 를 저장(빈칸 = 끔)
    cloud_copy_dir: str = ""
    # 서버판(노트북 없이 휴대폰으로) 주소 — 기록을 옮길 때 씀. 비밀번호는 저장하지 않는다
    server_url: str = ""
    server_sync: bool = False  # 노트북 ↔ 서버판 자동 연동(비밀번호는 보안 저장소에만)

    # --- 모드 ---
    test_mode: bool = False  # 실제 등록 없이 기록만 남김
    demo_mode: bool = False  # 네이버 대신 내장 샘플 데이터 사용

    # --- 브라우저 ---
    browser_channel: str = "auto"  # auto / msedge / chrome / chromium
    my_blog_id: str = ""

    def price_for(self, model: str) -> dict | None:
        if model == "auto":
            model = "claude-haiku-5-5"  # 자동은 보통 가장 빠른 Haiku 5.5로 만들어짐(실제 요금은 쓴 모델로 계산)
        return self.prices.get(model) or DEFAULT_PRICES.get(model)


class SettingsStore:
    """스레드 안전한 설정 저장소."""

    def __init__(self, path: Path | None = None):
        self.path = path or settings_path()
        self._lock = threading.Lock()
        self._settings = self._load()

    def _load(self) -> Settings:
        s = Settings()
        raw_rev = Settings.settings_rev
        if self.path.exists():
            try:
                raw = json.loads(self.path.read_text(encoding="utf-8"))
                raw_rev = int(raw.get("settings_rev", 1))
                known = {f.name for f in fields(Settings)}
                for k, v in raw.items():
                    if k in known:
                        setattr(s, k, v)
            except Exception:
                # 설정 파일이 깨졌으면 백업 후 기본값 사용
                try:
                    self.path.replace(self.path.with_suffix(".broken.json"))
                except OSError:
                    pass
        # 1.0 의 느린 기본 대기값을 그대로 쓰고 있었다면 새 기본값으로 한 번만 바꿔 준다
        # (사용자가 직접 바꾼 값은 건드리지 않음)
        if raw_rev < 2:
            for k, old in (("min_delay_sec", 4.0), ("max_delay_sec", 9.0), ("nav_gap_sec", 2.5),
                           ("min_comment_interval_sec", 40)):
                if getattr(s, k) == old:
                    setattr(s, k, getattr(Settings, k))
        # 작업 1회당 블로그 수·하루 댓글 한도 기본값 → 200 (예전 기본값을 그대로 쓰던 사람만)
        if raw_rev < 5:
            if (raw_rev < 3 and s.max_blogs_per_run == 30) or s.max_blogs_per_run == 150:
                s.max_blogs_per_run = Settings.max_blogs_per_run
            if (raw_rev < 4 and s.daily_comment_limit == 40) or s.daily_comment_limit == 150:
                s.daily_comment_limit = Settings.daily_comment_limit
        # 블로그 사이 대기 기본값 2~4초 → 0.8~1.6초 (예전 기본값을 그대로 쓰던 사람만)
        if raw_rev < 6 and s.min_delay_sec == 2.0 and s.max_delay_sec == 4.0:
            s.min_delay_sec, s.max_delay_sec = Settings.min_delay_sec, Settings.max_delay_sec
        # 예전 기본 모델(Opus 5.5)을 그대로 쓰던 사람 → '⚡ 자동(가장 빠른 모델)'로 한 번만 바꿔 준다
        if raw_rev < 7 and s.model == "claude-opus-5-5":
            s.model = Settings.model
        # 본문 분석 길이 기본값 4000자 → 1000자 (예전 기본값을 그대로 쓰던 사람만)
        if raw_rev < 8 and s.max_body_chars == 4000:
            s.max_body_chars = Settings.max_body_chars
        # 승인 사이 최소 간격: 예전 기본값(20초)·예전 최소값(10초) → 1초
        if raw_rev < 9 and s.min_comment_interval_sec in (10, 20, 40):
            s.min_comment_interval_sec = Settings.min_comment_interval_sec
        s.settings_rev = Settings.settings_rev
        # 새 모델 가격이 추가된 경우 병합
        for m, p in DEFAULT_PRICES.items():
            s.prices.setdefault(m, p)
        return s

    def get(self) -> Settings:
        with self._lock:
            return Settings(**json.loads(json.dumps(asdict(self._settings))))

    def update(self, **changes) -> Settings:
        with self._lock:
            for k, v in changes.items():
                if not hasattr(self._settings, k):
                    raise AttributeError(k)
                setattr(self._settings, k, v)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(asdict(self._settings), ensure_ascii=False, indent=2), encoding="utf-8")
            tmp.replace(self.path)
            return Settings(**json.loads(json.dumps(asdict(self._settings))))

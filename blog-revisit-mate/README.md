# 깨비의 블로그 답방 메이트 (blog-revisit-mate)

네이버 블로그 **반자동 답방 도우미**. 내 글의 댓글 작성자 → 이웃 최신 글 분석 → Claude 로 댓글 후보 생성 → 사용자가 검토·수정 → **사용자가 직접 등록** → 등록 확인 후 기록.

- 사용자용 안내: [사용설명서.md](사용설명서.md)
- 실행: `python run_app.py` (또는 `윈도우_설치및실행.bat` / `맥_설치및실행.command`)
- 자가 진단: `python run_app.py --selftest`

## 1. 기능별 구현 가능성 / 정책 검토

| 기능 | 구현 | 근거·방식 |
|---|---|---|
| 네이버 로그인 | ⭕ 사용자가 직접 | 보이는 브라우저 창에서 사용자가 직접 로그인. ID/PW 는 프로그램이 다루지 않음. 세션은 로컬 브라우저 프로필에 저장 |
| 2단계 인증·보안문자 | ⭕ 사용자가 직접 | 감지 시 작업 즉시 중단·안내. **우회하지 않음** |
| 댓글 작성자 수집 | △ 조건부 | 공식 API 없음. 사용자의 로그인된 브라우저로 **내 글 1개의 댓글 목록 페이지**를 열어 읽음(사람이 보는 것과 같은 페이지, 느린 속도). 네이버 약관은 "자동화된 수단을 이용한 게시물 무단 수집"을 제한하므로 **대량·반복 수집에는 쓰지 말 것** |
| 이웃 최신 글 확인 | ⭕ | 네이버가 공식 제공하는 **블로그 RSS** 를 우선 사용 → 실패 시 모바일 화면 |
| 본문 읽기 | △ 조건부 | 사용자가 답방할 글 1개를 브라우저로 여는 것과 같은 수준, 이웃 사이 4~9초 대기, 1회 최대 30개 |
| AI 댓글 생성 | ⭕ | Anthropic Claude API (제목·본문만 전송) |
| **댓글 자동 등록** | ❌ **미구현** | 네이버 블로그 댓글 등록용 공식 API 없음(블로그 글쓰기 API 도 2020년 종료로 알려짐). 운영정책상 허락 없는 자동화 게시 제한 → **댓글창 열기 + 입력칸에 미리 써 두기(+복사) + 사용자가 직접 [등록]** 하는 반자동 방식. [등록] 버튼은 절대 누르지 않으며, 사용자가 누르면 등록 응답/목록 변화를 감지해 댓글 목록을 다시 읽어 확인 후 완료 처리 |
| 등록 성공 확인 | ⭕ | 등록 후 댓글 목록을 다시 읽어 내 댓글 존재 확인 → 그때만 '답방 완료' |
| 중복 방지·이어하기 | ⭕ | SQLite (게시글 URL 기준 중복 차단, 중단 작업 자동 복구) |
| 휴대폰에서 쓰기 | △ PC 연동 | 휴대폰만으로 동작하는 웹사이트는 불가(브라우저 보안상 다른 사이트의 네이버 데이터를 읽거나 댓글칸에 쓸 수 없고, 서버에 네이버 로그인을 맡기는 방식은 원칙 위반·계정 위험). 대신 **PC 프로그램이 같은 와이파이/Tailscale 로 휴대폰 리모컨 화면을 제공**: 휴대폰에서 검토·승인 → 복사 + 휴대폰 네이버 댓글창 열기 → 사용자가 붙여넣고 [등록] → PC 가 댓글 목록을 다시 읽어 확인. 사설망 주소만 허용, QR 안의 비밀 코드(쿠키) 필요, 네이버 세션·API 키는 휴대폰으로 보내지 않음 |

> 약관/정책은 바뀔 수 있으니 사용 전 네이버 이용약관·블로그 운영정책 원문을 직접 확인하세요. 이 프로그램은 개인이 자기 계정으로, 사람이 하는 속도로 사용하는 것을 전제로 합니다.

## 2. 기술 선택

| 영역 | 선택 | 이유 |
|---|---|---|
| 언어 | Python 3.11+ | 라이브러리 풍부, 초보자 실행 스크립트 제공 용이 |
| 브라우저 | Playwright (설치된 **Edge/Chrome** 사용) | 사용자가 보이는 창에서 직접 로그인·인증 가능, 세션 유지(persistent context), 브라우저 별도 다운로드 불필요 |
| GUI | PySide6 (Qt) | 윈도우/맥 공통, 네이티브 느낌의 대시보드, PyInstaller 패키징 안정적 |
| DB | SQLite | 설치 불필요, 단일 파일, WAL 로 안전 |
| AI | Anthropic SDK · `claude-opus-5-5`(기본) | 구조화 출력(JSON 스키마)으로 후보 2개 수신, 서버 측 거절 대체(fallbacks) 사용, 모델은 설정에서 Sonnet 5.5 / Haiku 5.5 로 변경 가능 |
| 비밀 저장 | keyring | 윈도우 자격 증명 관리자 / 맥 키체인 |
| 배포 | PyInstaller + GitHub Actions | 윈도우 exe / 맥 app 자동 빌드 + 빌드물 자가 진단 |

## 3. 구조

```
blog-revisit-mate/
├─ run_app.py                 # 진입점
├─ kkaebi/
│  ├─ app.py                  # QApplication, 단일 실행 잠금, --selftest
│  ├─ config.py               # 데이터 폴더, 설정(JSON), 모델 가격표
│  ├─ secrets_store.py        # API 키 (keyring)
│  ├─ db.py                   # SQLite: runs / visits / ai_usage
│  ├─ engine.py               # 작업 스레드(브라우저 단일 스레드) + 파이프라인 + 일시정지/재개/종료
│  ├─ export.py               # CSV / xlsx
│  ├─ selftest.py             # 데모 데이터 자가 진단
│  ├─ naver/
│  │  ├─ browser.py           # Edge/Chrome 실행, 속도 제한, 차단 감지, 진단 스냅샷
│  │  ├─ comments.py          # 댓글 목록: cbox 응답(JSON) + 화면(DOM) 병합, 더보기
│  │  ├─ posts.py             # RSS → 최신 글, 본문 추출/정리
│  │  ├─ urls.py              # 주소 해석
│  │  └─ selectors.json       # 화면 구조 선택자 (데이터 폴더에 같은 이름 파일로 덮어쓰기 가능)
│  ├─ ai/
│  │  ├─ prompts.py           # 시스템 프롬프트(규칙·예시·인젝션 방어)
│  │  ├─ generator.py         # Claude 호출, 자동 재생성, 비용 계산, 모의 생성기
│  │  └─ style_check.py       # 규칙 검사(습니다체·ㅋㅋㅋ·이모지·유사도·경험 지어내기)
│  ├─ demo/                   # 데모 모드: 네이버 요청을 가로채 샘플 페이지로 응답
│  ├─ remote/                 # 휴대폰 리모컨: 작은 웹 서버(server.py, 사설망+비밀 코드) + 휴대폰 화면(page.py)
│  └─ gui/                    # 메인 대시보드, 설정, 기록, 아이콘, 스타일
├─ tests/                     # 단위 / AI 요청형식(로컬 가짜 서버) / 데모 E2E
├─ packaging/kkaebi.spec      # PyInstaller
└─ 사용설명서.md
```

### 상태 흐름
`pending(대기) → analyzing → generating → review(검토 대기) → approved(등록 확인 대기) → done(답방 완료)`
또는 `skipped(건너뜀)` / `error(오류)`. 비정상 종료 시 analyzing/generating 은 다음 실행 때 pending 으로 복구.

## 4. 개발

```bash
python -m pip install -r requirements.txt pytest pyinstaller
python -m pytest -q tests/test_units.py tests/test_generator_http.py
KKAEBI_HEADLESS=1 KKAEBI_CHROMIUM_PATH=/path/to/chrome python -m pytest -q tests/test_e2e_demo.py
pyinstaller --noconfirm packaging/kkaebi.spec
```

환경 변수: `KKAEBI_DATA_DIR`(데이터 폴더), `KKAEBI_HEADLESS=1`, `KKAEBI_CHROMIUM_PATH`, `ANTHROPIC_API_KEY`(있으면 keyring 보다 우선).

## 5. 알려진 한계
- 네이버 화면 구조(선택자)는 예고 없이 바뀔 수 있음 → `selectors.json` 수정 또는 데이터 폴더에 덮어쓰기 파일 배치, 실패 시 `debug/` 에 HTML 저장.
- 2026-12-10 실제 네이버 공개 페이지(로그인 없이)로 확인한 것: RSS 최신 글 목록, 모바일 본문 추출(댓글 바텀시트 화면에서 본문까지 한 번에 읽기 포함), 댓글 읽기(cbox `web_naver_list_json.json` 응답 + `u_cbox_*` 화면 구조), 댓글 입력창 감지. `CommentList.naver` 는 이제 `PostView.naver?…&modal=comment`(댓글 바텀시트)로 넘어가며, 이 구조에서도 동작함.
- 로그인 상태에서만 확인 가능한 것(내 댓글 `mine` 판별, 댓글 칸 미리 써 두기, 실제 등록 후 자동 확인, 보안 확인 화면)은 개발 환경에서 검증하지 못했음. 로그아웃 상태의 실제 댓글 칸은 입력을 지워 버리며, 이때는 '미리 써 두지 못함'으로 판단해 붙여넣기 안내로 넘어가는 것까지 확인함. 첫 실사용 시 **테스트 모드**로 먼저 확인 권장.
- 맥 실행 파일은 GitHub Actions `macos-latest`(애플 실리콘)에서 빌드되어 arm64 전용임. 인텔 맥은 파이썬 실행 방식을 사용.
- 사진/영상 위주 글은 본문이 부족해 건너뜀.

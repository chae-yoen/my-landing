// 캡컷(CapCut) 공식 지원 범위 조사 결과 (2026-12-01 조사)
// 결론: 외부 프로그램이 캡컷 계정에 로그인(OAuth)하거나 편집 프로젝트를 만들어 보내는 공식 API는 확인되지 않았다.
// 따라서 "캡컷 프로젝트로 보내기"는 비활성화하고, 편집용 ZIP 패키지 + 공식 SRT 자막 가져오기 기능을 사용한다.
export const CAPCUT_SUPPORT = {
  checkedAt: '2026-12-01',
  summary: '캡컷은 외부 앱이 편집 프로젝트를 생성·전송하거나 계정에 연결하는 공개 API/OAuth를 제공하지 않아요(조사 시점 기준). 그래서 이 프로그램은 캡컷 계정에 접근하지 않고, 캡컷에서 바로 불러올 수 있는 편집용 소스 패키지(ZIP)를 만들어 드려요.',
  features: [
    { name: '캡컷 계정 OAuth 로그인', status: 'unsupported', note: '공식 개발자 문서·OAuth 엔드포인트를 찾을 수 없음. developers.capcut.com 도메인도 확인되지 않음.' },
    { name: '외부 애플리케이션 계정 연동', status: 'unsupported', note: '공개된 연동 방식 없음. 이용약관상 서비스 자동화 접근 제한.' },
    { name: '캡컷 프로젝트 생성', status: 'unsupported', note: '공식 API 없음. 비공식 오픈소스(초안 파일 생성 도구)는 존재하지만 비공식·버전 의존·암호화 이슈로 사용하지 않음.' },
    { name: '외부 프로젝트 가져오기', status: 'unsupported', note: '캡컷이 공개한 프로젝트 가져오기 파일 형식 없음 (XML/EDL 등 미지원).' },
    { name: '멀티트랙 타임라인 가져오기', status: 'unsupported', note: '공식 지원 형식 없음 → timeline.json은 기록용으로만 제공.' },
    { name: '사진 및 동영상 소스 전달', status: 'manual', note: '캡컷에서 [가져오기]로 파일을 직접 추가 (ZIP의 장면 클립을 순서대로 추가).' },
    { name: '자막 파일 가져오기', status: 'supported', note: '캡컷 데스크톱/웹 공식 도움말: 캡션 > 자막 가져오기에서 .srt(데스크톱은 .txt도) 지원. 모바일은 미지원일 수 있음.' },
    { name: '음악 파일 가져오기', status: 'manual', note: '오디오 파일을 직접 가져와 오디오 트랙에 배치 (일반 파일 가져오기).' },
    { name: '캡컷 클라우드 프로젝트 동기화', status: 'unsupported', note: '외부에서 접근 가능한 공식 API 없음. 캡컷 안에서 사용자가 직접 동기화 가능.' },
    { name: '캡컷 데스크톱 앱에서 프로젝트 열기', status: 'unsupported', note: '외부 프로젝트를 여는 공식 딥링크/URL 스킴 확인되지 않음.' },
  ],
  sources: [
    { title: 'CapCut 도움말 — 자막 가져오기 (How Do I Import Subtitles?)', url: 'https://www.capcut.com/help/how-to-import-subtitles' },
    { title: 'CapCut API: What Exists in 2026 and What to Use Instead (Wireflow)', url: 'https://www.wireflow.ai/blog/capcut-api' },
    { title: 'CapCut and AI: API, MCP servers, pricing and limits (Voyager)', url: 'https://voyager.so/resources/apps/capcut' },
    { title: 'CapCut API 2026: No Public API (samautomation)', url: 'https://samautomation.work/capcut-api/' },
  ],
  buttons: {
    download: { enabled: true, label: '완성 영상 다운로드' },
    package: { enabled: true, label: '캡컷 편집용 소스 다운로드' },
    openWeb: { enabled: true, label: '캡컷 웹 열기', url: 'https://www.capcut.com/', note: '공식 웹사이트를 새 탭으로 열어요. 프로젝트가 자동으로 넘어가지는 않으니, 다운로드한 파일을 직접 가져오세요.' },
    sendProject: { enabled: false, label: '캡컷 프로젝트로 보내기', reason: '캡컷이 공식 프로젝트 전송 API를 제공하지 않아 비활성화했어요.' },
  },
};

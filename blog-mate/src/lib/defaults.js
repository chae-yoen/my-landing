// 기본 스타일 규칙
// ⚠️ 참고 블로그(https://blog.naver.com/ggaeb_ee/224498291441)는 개발 환경에서 네이버 접속이
// 차단되어 직접 분석하지 못했음. 아래 기본값은 깨비가 요청서에 직접 적어준 규칙으로 구성한 것이고,
// '나의 블로그 스타일' 메뉴에서 실제 원고를 등록·분석하면 그 결과가 덧붙여짐.

export const REFERENCE_URL = 'https://blog.naver.com/ggaeb_ee/224498291441';

export const DEFAULT_STYLE = {
  version: 1,
  referenceUrl: REFERENCE_URL,
  referencePosts: [], // {id, title, text, source, addedAt}
  screenshots: [], // {id, name, dataUrl, addedAt}
  analysis: null, // AI 분석 결과 (사용자가 적용 승인한 것)
  localStats: null,
  greeting: '안녕하세요~!',
  preferredEndings: [
    '~했어요', '~같았어요', '~싶었어요', '~괜찮았어요', '~느낌이었어요', '~했구요', '~좋았구요',
    '~더라구요', '~랄까?', '~아쉬웠달까', '~좋을 듯해요', '뭔가 ~',
  ],
  bannedExpressions: [
    '~답니다', 'ㅎㅎ', '~했고요', '~좋았고요', '지나치게 광고성인 감탄사', '무조건 추천합니다', '완벽 그 자체',
    '인생 맛집', '오감을 사로잡는', '입안 가득 펼쳐지는 풍미', '잊지 못할 미식 경험', '단순한 식사를 넘어',
    '반말 형태의 문장 종결',
  ],
  extraRules: [
    "'~고요'보다는 '~구요'를 사용",
    "'~는데요', '~데요'가 반복되지 않도록 하고 문맥에 따라 '~는데', '~데'로 자연스럽게 연결",
    '느낌표는 필요할 때만 사용',
    '문장 끝에 마침표를 넣지 않음',
    '모든 문장을 한 줄씩 따로 떨어뜨리지 않음',
    '모든 음식과 매장을 무조건 칭찬하지 않음',
  ],
  preferredEmojis: '🏠 🚗 ✨ 📋 🍽️ 🥩 🥂 💡 🍰 ☕ 🍷 🌿 📍 🕒 🙋 ✅',
  lineMin: 10,
  lineMax: 13,
  paraMin: 2,
  paraMax: 4,
  targetMin: 3500,
  targetMax: 4000,
  keywordDefaultCount: 4,
  infoPosition: 'afterFirstSection',
  infoTemplateNote:
    '📋 기본 정보 → 🏢 장소명 → 📍 위치(도로명주소/건물명 및 층수) → 📞 연락처 → 🕒 영업시간(운영시간/브레이크타임/라스트오더/정기휴무) → 🚗 주차(1~2줄) → 🗓️ 예약 정보(1~2줄) → 대표이모지 장소 특징: 5개 (빈 줄 없이)',
  closingHeading: '📝 마무리 총평',
  closingRules: [
    '앞서 작성한 내용을 기계적으로 반복하지 않기',
    '실제 사용자 경험과 확인된 사실 중심',
    '매장의 인상적인 특징을 자연스럽게 정리',
    '아쉬운 점이 확인되면 솔직하게 표현',
    '편안한 1인칭 존댓말, 마침표 없이',
    '지정 핵심 키워드를 각각 약 1회씩 자연스럽게 포함',
  ],
  recommendCount: 5,
  recommendExample: [
    '분위기 좋은 식당을 찾는 분',
    '특별한 날 방문할 곳을 찾는 분',
    '데이트 장소를 고민하고 있는 분',
    '다양한 메뉴를 즐기고 싶은 분',
    '편안한 식사 공간을 찾는 분',
  ],
  hashtagMin: 25,
  hashtagMax: 30,
  sponsorTemplates: {
    sponsored: '본 포스팅은 업체로부터 제품 및 서비스를 무상으로 제공받아 작성되었어요',
    ad: '본 포스팅은 업체로부터 원고료를 지원받아 작성된 광고 포스팅이에요',
  },
  learnedRules: [], // {id, rule, evidence, approvedAt}
};

export const DEFAULT_SETTINGS = {
  photoMarkersInCopy: false,
  includeTitleInCopy: false,
  imageMaxSize: 1568,
  defaultMode: 'oneclick',
};

export const PHOTO_CATEGORIES = [
  '매장 외관', '간판', '입구', '주차 공간', '엘리베이터 및 건물 내부', '매장 인테리어', '카운터',
  '테이블 및 좌석', '룸과 프라이빗 공간', '메뉴판', '가격표', '기본 상차림', '메인 메뉴', '사이드 메뉴',
  '디저트', '음료', '음식 조리 과정', '음식의 세부 모습', '기타 편의시설',
];

export const STATUS_LABEL = { draft: '작성 중', review: '검토 필요', done: '작성 완료' };

export const STEPS = [
  '매장 정보 조사',
  '사진 분석',
  '제목 후보 생성',
  '소제목 구성',
  '본문 작성',
  '총평 및 해시태그',
  '최종 검토',
];

export function newPost() {
  const id = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  return {
    id,
    createdAt: now,
    updatedAt: now,
    status: 'draft',
    mode: 'oneclick',
    step: 0,
    input: {
      name: '',
      address: '',
      visitDate: '',
      menus: '',
      titleKeywords: [],
      bodyKeywords: [],
      mission: '',
      taste: '',
      pros: '',
      cons: '',
      etc: '',
      sponsored: 'none',
      targetMin: null,
      targetMax: null,
    },
    photos: [],
    research: null,
    researchMode: null, // 'web' | 'manual'
    info: null,
    titles: [],
    title: '',
    outline: [],
    suggestedOrder: null,
    sections: [],
    closing: null,
    recommend: null,
    hashtags: null,
    questions: [],
    category: '',
  };
}

export const uid = (p = 'id') => `${p}_${Math.random().toString(36).slice(2, 9)}`;

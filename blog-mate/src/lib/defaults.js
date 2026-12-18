// 기본 스타일 규칙
// 2026-12-18: 깨비 맛집 글 9개(https://blog.naver.com/ggaeb_ee)를 실제로 분석한 결과를 반영
// 자세한 분석은 style/ANALYSIS.md, 같은 내용의 설정 파일은 style/ggaeb_ee.json

export const REFERENCE_URL = 'https://blog.naver.com/ggaeb_ee/224520143168';
export const STYLE_VERSION = 2;

export const POST_TYPES = ['맛집', '카페', '제품 리뷰', '여행', '기타'];

/** 실제 글에서 가져온 짧은 문체 예시 (프롬프트 예시로 사용) */
export const BUILTIN_EXAMPLES = [
  {
    title: '피양옥 도입부',
    text: `안녕하세요~!

이번에 좋은 기회로
압구정에 위치하고 있는
피양옥에 다녀왔어요

피양옥은 평양냉면을 비롯해
다양한 이북음식을
판매하고 있는 곳이에요

평양냉면으로도 유명하지만
어복쟁반이 맛있다고
추천해 주시는 분들이
꽤 많았던 곳인데

개인적으로 다양한 부위의
소고기를 즐길 수 있는
어복쟁반을 좋아해서
더욱 기대가 됐어요`,
  },
  {
    title: '피양옥 외관 단락',
    text: `🏠 이북음식 전문점의 느낌이 묻어나는 심플한 외관

피양옥의 외관!

나무로 된 간판에
금색 글씨로 큼지막하게
피양옥이라고 적혀 있는데

간판만 보면 뭔가 딱
이북음식을 판매할 것
같은 그런 느낌이었어요

그런데 매장 전체적인
외관을 살펴보면
생각보다 굉장히
심플한 편이에요

음식점이라고 하기에는
뭔가 꾸며진 느낌이
거의 없는 외관이랄까?`,
  },
  {
    title: '피양옥 총평',
    text: `이번에 방문한 피양옥은
다양한 소고기 부위를
한 번에 맛볼 수 있어서
좋았던 곳이에요

특히 소머릿고기와
배받이살은 적당히 기름지고
부드러워서 딱 제 취향!

처음 먹어본 유통은
개인적으로 취향에
맞지는 않았지만
신기한 경험이었어요

꼬리수육과 만두는
가격 대비 양이 조금
아쉽게 느껴졌지만
맛 자체는 괜찮았구요`,
  },
];

export const DEFAULT_DESIGN = {
  align: 'center', // 실제 글: 100% 가운데 정렬
  fontFamily: 'default', // 에디터 기본 서체 (지정 없음)
  fontSize: 15, // 에디터 기본 크기
  headingSize: 15, // 소제목도 기본 크기 + 굵게
  headingBold: true,
  textColor: '#333333',
  accentColor: '', // 색 강조 안 함
  lineHeight: 1.8,
  paragraphGap: 1, // 문단 사이 빈 줄 수
  divider: true, // 큰 단락마다 구분선
  dividerStyle: 'line2',
  sticker: true, // 구분선 다음 스티커 자리
  photoLayout: 'pairs', // pairs: 2장씩 나란히(실제 글에서 자주 씀) / single: 1장씩
  photoSize: 'default', // 문서 너비
  mapAfterInfo: true, // 기본 정보 다음 단락 맨 앞에 지도
  quote: false, // 인용구 안 씀
  coverPosition: 'top', // 대표 사진은 맨 위
  sponsorPosition: 'top', // 협찬 문구 위치
};

export const DEFAULT_STYLE = {
  version: STYLE_VERSION,
  referenceUrl: REFERENCE_URL,
  referencePosts: [], // {id, title, text, source, addedAt}
  screenshots: [], // {id, name, dataUrl, addedAt}
  analysis: null, // AI 분석 결과 (사용자가 적용 승인한 것)
  localStats: null,
  builtinAnalysis: true, // style/ANALYSIS.md 내용을 프롬프트에 반영
  greeting: '안녕하세요~!',
  introHeading: false, // 실제 글: 도입부에는 소제목 없음
  preferredEndings: [
    '~했어요', '~같았어요', '~더라구요', '~괜찮겠더라구요', '~이랄까?', '살짝 아쉬웠달까', '뭔가 이런 느낌이랄까?',
    '개인적으로는', '제 취향에는', '생각보다 괜찮았어요', '~좋을 듯해요', '~좋았구요', '~주문했구요', '~잖아요',
    '꽤', '특히', '살짝', '딱', '역시', '은근',
  ],
  bannedExpressions: [
    '~답니다', 'ㅎㅎ', '~했고요', '~좋았고요', '~는데요', '~데요', '좋을 듯!', '입안 가득 풍미가 퍼졌어요', '오감을 만족시키는',
    '특별한 미식 경험', '완벽한 조화를 이루는', '잊지 못할 맛', '무조건 방문해야 하는', '인생 맛집', '완벽 그 자체',
    '오감을 사로잡는', '단순한 식사를 넘어',
  ],
  extraRules: [
    "'~고요'보다는 '~구요'를 사용",
    "'~는데요'보다는 '~는데'로 자연스럽게 연결",
    '느낌표와 물음표는 필요할 때만 (실제 글: 줄당 약 0.03개)',
    '문장 끝에 마침표를 넣지 않음',
    '좋았던 점과 아쉬웠던 점을 함께 솔직하게 (예: 취향에 맞지는 않았지만 신기한 경험이었어요)',
    '가끔만 귀여운 말투 (요기는, 요롷게, ~었슴둥, 문장 끝 :) ) - 글 전체에서 1~2번',
    '20대 여성 맛집 블로거의 친근하고 솔직한 말투',
  ],
  preferredEmojis: '📍 🏠 🏛️ 🪑 🚪 📖 🥢 🥩 🔥 🐟 🍲 ❤️ 🤤 ✨ 📋 🙋 ✅',
  lineMin: 10,
  lineMax: 13,
  lineHardMax: 15, // 실제 글 90%가 15자 이하
  paraMin: 2,
  paraMax: 4,
  targetMin: 3500,
  targetMax: 4000,
  keywordDefaultCount: 4,
  infoPosition: 'afterFirstSection',
  infoTemplateNote:
    '📋 기본 정보(굵게) → 빈 줄 → 🏢 장소명: / 📍 위치: 주소(같은 줄) + 건물·층(다음 줄) / 📞 연락처: / 🕒 영업시간: + 운영시간·브레이크타임·라스트오더 줄 / 🚗 주차: + 1~2줄 / 🗓️ 예약 정보: + 1~2줄 → 빈 줄 2개 → 대표이모지 장소 특징:(굵게) → 빈 줄 → 특징 5개 (빈 줄 없이, 길면 2줄)',
  closingHeading: '', // 실제 글: 총평 소제목 없음
  closingRules: [
    '앞서 쓴 내용을 기계적으로 반복하지 않기',
    '좋았던 메뉴 → 아쉬웠던 점 → 어떤 분께 추천하는지 → 키워드가 들어간 마무리 순서',
    '실제 경험과 확인된 사실 중심, 과도한 홍보성 표현 금지',
    '편안한 1인칭 존댓말, 마침표 없이',
    '본문 필수 키워드를 각각 약 1회씩 자연스럽게 포함',
  ],
  recommendCount: 5,
  recommendExample: [
    '다양한 소고기 부위의 어복쟁반 맛집을 찾는 분',
    '콜키지 프리 압구정역 맛집을 찾는 분',
    '개별 룸이 있는 압구정 회식장소를 찾는 분',
    '평양냉면과 이북식 요리를 좋아하는 분',
    '가족 외식이나 단체 모임 장소를 찾는 분',
  ],
  recommendKeywords: true, // 추천 대상에도 키워드 약 1회씩
  outro: '이상으로 내돈내산{sponsored}\n솔직후기였습니다\n공감&댓글 환영해요 ♡\n서이추 환영해요 ♡',
  outroSponsoredMark: ' (아니지만)',
  hashtagMin: 30,
  hashtagMax: 30, // 네이버 태그는 글당 최대 30개 (실제 글도 30개)
  hashtagsInBody: false, // 실제 글: 본문이 아니라 태그 칸에 입력
  sponsorTemplates: {
    sponsored: '본 포스팅은 업체로부터 제품 및 서비스를 무상으로 제공받아 작성되었어요',
    ad: '본 포스팅은 업체로부터 원고료를 지원받아 작성된 광고 포스팅이에요',
  },
  design: DEFAULT_DESIGN,
  byType: {
    카페: { extraRules: ['카페는 기본 정보 장소 특징 이모지를 ☕로', '음료·디저트 사진 위주 구성, 좌석·콘센트·분위기 정보 포함'] },
    '제품 리뷰': { extraRules: ['매장 기본 정보 대신 제품 정보(제품명, 용량, 가격, 구매처) 블록', '개봉 → 구성 → 사용 → 장단점 순서'] },
    여행: { extraRules: ['장소 기본 정보에 입장료·이용 시간·가는 법 포함', '동선 순서대로 구성'] },
  },
  learnedRules: [], // {id, rule, evidence, approvedAt}
};

/** 예전 버전 저장값 → 새 기본값과 합치기 (참고 원고·학습 규칙·직접 고친 값은 유지) */
export function migrateStyle(saved) {
  if (!saved) return { ...DEFAULT_STYLE };
  if ((saved.version || 1) >= STYLE_VERSION) return { ...DEFAULT_STYLE, ...saved, design: { ...DEFAULT_DESIGN, ...(saved.design || {}) } };
  const union = (a = [], b = []) => [...new Set([...(b || []), ...(a || [])])];
  return {
    ...DEFAULT_STYLE,
    referencePosts: saved.referencePosts || [],
    screenshots: saved.screenshots || [],
    analysis: saved.analysis || null,
    analysisMeta: saved.analysisMeta,
    localStats: saved.localStats || null,
    learnedRules: saved.learnedRules || [],
    preferredEndings: union(saved.preferredEndings, DEFAULT_STYLE.preferredEndings),
    bannedExpressions: union(saved.bannedExpressions, DEFAULT_STYLE.bannedExpressions),
    sponsorTemplates: saved.sponsorTemplates || DEFAULT_STYLE.sponsorTemplates,
  };
}

/** 포스팅 유형별 추가 규칙을 합친 스타일 */
export function styleFor(style, type) {
  const t = style.byType?.[type];
  if (!t) return style;
  return { ...style, extraRules: [...(style.extraRules || []), ...(t.extraRules || [])], postType: type };
}

export const DEFAULT_SETTINGS = {
  photoMarkersInCopy: false,
  includeTitleInCopy: false,
  imageMaxSize: 1568,
  defaultMode: 'oneclick',
  naverSaveDraft: true, // 자동 입력 뒤 임시저장
};

export const PHOTO_CATEGORIES = [
  '대표 이미지 후보', '매장 외관', '간판', '입구', '주차장', '매장 내부', '테이블 및 좌석', '개별 룸', '메뉴판',
  '기본 반찬', '기본 안주', '주문한 음식', '음식 전체 사진', '음식 확대 사진', '음식 단면 사진', '조리 과정',
  '소스 및 양념', '음료 및 주류', '영수증', '기타 사진',
];

export const STATUS_LABEL = { draft: '작성 중', review: '검토 필요', done: '작성 완료' };

export const STEPS = ['매장 정보 조사', '사진 분석', '제목 후보 생성', '소제목 구성', '본문 작성', '총평 및 해시태그', '최종 검수'];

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
      type: '맛집',
      name: '',
      address: '',
      visitDate: '',
      people: '',
      menus: '',
      titleKeywords: [],
      bodyKeywords: [],
      sponsored: 'none',
      mission: '',
      sponsorText: '',
      experience: '',
      experienceBlocks: [], // 문단별 경험 (순서·개수 유지)
      taste: '',
      pros: '',
      cons: '',
      etc: '',
      targetMin: null,
      targetMax: null,
    },
    photos: [],
    research: null,
    researchMode: null,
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
    versions: [],
    category: '',
  };
}

export const uid = (p = 'id') => `${p}_${Math.random().toString(36).slice(2, 9)}`;

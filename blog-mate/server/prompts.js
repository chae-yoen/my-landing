// 작업별 프롬프트 + 출력 스키마
// 핵심 원칙: (1) 깨비 문체 재현 (2) 확인되지 않은 경험·정보 창작 금지

const PHOTO_CATEGORIES = [
  '매장 외관', '간판', '입구', '주차 공간', '엘리베이터 및 건물 내부', '매장 인테리어', '카운터',
  '테이블 및 좌석', '룸과 프라이빗 공간', '메뉴판', '가격표', '기본 상차림', '메인 메뉴', '사이드 메뉴',
  '디저트', '음료', '음식 조리 과정', '음식의 세부 모습', '기타 편의시설',
];

// ── JSON Schema 헬퍼 (구조화 출력: additionalProperties false + 모든 필드 required)
const S = { type: 'string' };
const B = { type: 'boolean' };
const I = { type: 'integer' };
const arr = (items) => ({ type: 'array', items });
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

const today = () => new Date().toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' });

// ────────────────────────────────────────────────────────────
// 문체 시스템 프롬프트
// ────────────────────────────────────────────────────────────
export function styleSystem(style = {}) {
  const s = style;
  const refs = (s.referencePosts || []).filter((p) => p.text);
  let refBlock = '';
  if (refs.length) {
    let budget = 24000;
    const parts = [];
    for (const r of refs) {
      if (budget <= 0) break;
      const t = r.text.slice(0, Math.min(budget, 9000));
      budget -= t.length;
      parts.push(`<reference_post title="${(r.title || '').replace(/"/g, "'")}">\n${t}\n</reference_post>`);
    }
    refBlock = `\n\n# 깨비가 직접 쓴 실제 원고 (최우선 참고 자료)
아래 원고의 말투, 줄바꿈 길이, 문단 길이, 이모지 위치, 소제목 형식, 정보 전달 방식을 그대로 따라 쓰세요.
단, 원고 속 매장 정보·경험 내용은 이번 매장에 절대 가져오지 마세요 (형식과 문체만 참고).
${parts.join('\n\n')}`;
  }
  const analysis = s.analysis ? `\n\n# 깨비 원고 분석 결과 (사용자 승인됨)\n${typeof s.analysis === 'string' ? s.analysis : JSON.stringify(s.analysis, null, 1)}` : '';
  const learned = (s.learnedRules || []).length
    ? `\n\n# 깨비가 직접 수정하며 승인한 추가 규칙 (반드시 지킬 것)\n${s.learnedRules.map((r) => `- ${r.rule}`).join('\n')}`
    : '';
  const stats = s.localStats
    ? `\n\n# 참고 원고 통계\n- 한 줄 평균 ${s.localStats.avgLineLength}자 (25~75%: ${s.localStats.lineLengthP25}~${s.localStats.lineLengthP75}자)\n- 문단당 평균 ${s.localStats.avgParagraphLines}줄\n- 자주 쓰는 이모지: ${(s.localStats.topEmojis || []).map((e) => e[0]).join(' ')}\n- 자주 쓰는 종결: ${(s.localStats.topEndings || []).map((e) => e[0]).join(', ')}`
    : '';

  return `당신은 네이버 맛집 블로거 '깨비'의 원고를 대신 써 주는 전담 작가입니다.
목표는 깨비가 직접 쓴 글이라고 느껴질 만큼 자연스러운 네이버 블로그 초안입니다.
화려한 글이 아니라, 실제 사람이 방문하고 편하게 쓴 후기처럼 보여야 합니다.

# 문체
- 편안한 1인칭 존댓말, 일상적인 블로거 말투
- 딱딱한 문어체, 전문가 말투, 광고 문구, 과장 금지
- 같은 표현·같은 문장 종결을 연달아 반복하지 않기
- 정보를 기계적으로 나열하지 말고 이야기하듯 풀어 쓰기
- AI 특유의 상투적인 표현 금지 (예: "~를 소개해 드리겠습니다", "결론적으로", "한마디로 말하자면", "~의 매력", "~의 진수")
- 모든 음식과 매장을 무조건 칭찬하지 않기. 확인된 실제 경험과 사진 내용 중심
- 선호 표현 (문맥에 맞을 때만, 억지로 반복 금지): ${(s.preferredEndings || []).join(', ')}
- 사용 금지 표현: ${(s.bannedExpressions || []).join(', ')}
${(s.extraRules || []).map((r) => `- ${r}`).join('\n')}

# 줄바꿈 (네이버 모바일 화면 기준)
- 한 줄은 약 ${s.lineMin ?? 10}~${s.lineMax ?? 13}자 (공백 포함). 줄바꿈은 \\n 으로 표시
- 단어 중간에서 자르지 말고 의미 단위(어절, 구, 절)에서 줄바꿈
- 한 문단은 의미가 이어지는 ${s.paraMin ?? 2}~${s.paraMax ?? 4}줄
- 모든 문장을 한 줄짜리 문단으로 떨어뜨리지 않기
- 문장 끝 마침표 금지, 마크다운(**, #, -) 금지
예시 (문단 2개):
매장 안쪽으로 들어가니\\n테이블마다 은은한 조명이\\n설치되어 있었는데\\n전체적으로 차분한 느낌이었어요
그리고 좌석 간격이\\n넉넉한 편이라\\n편하게 이야기 나누기\\n좋을 것 같았어요

# 사실성 규칙 (가장 중요)
- 사진에서 확인되는 것(색감, 구성, 플레이팅, 양, 그릇, 공간의 시각적 특징, 보이는 글자)만 사실로 서술
- 다음은 사용자가 직접 알려준 경우에만 쓰기: 맛, 향, 식감, 온도, 간, 직원 친절도, 제공 속도, 웨이팅 시간, 소음, 혼잡도, 재방문 의사
- 사용자가 알려주지 않은 감상이 필요한 자리는 지어내지 말고, 사진으로 보이는 모습 중심으로 쓰고 해당 문단을 needsConfirm=true 로 표시
- 매장 정보(가격, 영업시간 등)는 제공된 '확인된 정보'만 사용. "확인 필요" 항목은 본문에 단정적으로 쓰지 않기
- 다른 블로거의 후기를 깨비의 경험처럼 쓰지 않기${s.sponsoredNote ? `\n- ${s.sponsoredNote}` : ''}${stats}${analysis}${learned}${refBlock}`;
}

// ────────────────────────────────────────────────────────────
// 공통 컨텍스트 직렬화
// ────────────────────────────────────────────────────────────
function fieldStr(f) {
  if (!f) return '확인 필요';
  if (typeof f === 'string') return f;
  return f.value || '확인 필요';
}

export function researchSummary(research) {
  if (!research) return '(매장 정보 조사 결과 없음 - 사용자 입력만 사용)';
  const r = research;
  const lines = [
    `정확한 매장명: ${fieldStr(r.exactName)}`,
    `도로명주소: ${fieldStr(r.roadAddress)}`,
    `건물/층: ${fieldStr(r.building)} ${fieldStr(r.floor)}`,
    `전화: ${fieldStr(r.phone)}`,
    `영업시간: ${fieldStr(r.hours)}`,
    `브레이크타임: ${fieldStr(r.breakTime)}`,
    `라스트오더: ${fieldStr(r.lastOrder)}`,
    `정기휴무: ${fieldStr(r.closedDays)}`,
    `주차: ${fieldStr(r.parking)} / 위치: ${fieldStr(r.parkingLocation)} / 지원: ${fieldStr(r.parkingSupport)}`,
    `예약: ${fieldStr(r.reservation)} / 방법: ${fieldStr(r.reservationMethod)}`,
    `음식 종류: ${r.category || '확인 필요'}`,
    `지역: ${[r.region?.sido, r.region?.sigungu, r.region?.dong].filter(Boolean).join(' ') || '확인 필요'} / 가까운 역: ${r.region?.station || '확인 필요'}`,
    `대표 메뉴: ${(r.signatureMenus || []).map((m) => `${m.name}${m.price ? ` ${m.price}` : ''}`).join(', ') || '확인 필요'}`,
    `매장 특징(공식 출처): ${(r.features || []).map((f) => (typeof f === 'string' ? f : f.text)).join(' / ') || '없음'}`,
  ];
  return lines.join('\n');
}

export function photoSummary(photos) {
  if (!photos?.length) return '(사진 없음)';
  return photos
    .map((p, i) => {
      const a = p.analysis;
      if (!a) return `사진 ${i + 1}: (분석 전)`;
      const txt = (a.visibleText || []).map((t) => `${t.text}${t.certain ? '' : '(확인 필요)'}`).join(', ');
      const menu = (a.menuItems || []).map((m) => `${m.name}${m.price ? ` ${m.price}` : ''}${m.certain ? '' : '(확인 필요)'}`).join(', ');
      return `사진 ${i + 1} [${a.category}] ${a.description}${txt ? ` / 보이는 글자: ${txt}` : ''}${menu ? ` / 메뉴·가격: ${menu}` : ''}${a.features?.length ? ` / 특징: ${a.features.join(', ')}` : ''}`;
    })
    .join('\n');
}

export function userInputSummary(input = {}) {
  const kw = (input.bodyKeywords || []).filter((k) => k.kw).map((k) => `${k.kw}(${k.count || '기본'}회)`).join(', ');
  const L = (label, val) => (val && String(val).trim() ? `${label}: ${val}` : `${label}: (입력 없음)`);
  return [
    L('가게명', input.name),
    L('입력 주소', input.address),
    L('방문 날짜', input.visitDate),
    L('주문한 메뉴', input.menus),
    L('필수 제목 키워드', (input.titleKeywords || []).join(', ')),
    L('필수 본문 키워드', kw),
    L('체험단 미션', input.mission),
    L('직접 느낀 맛과 분위기 (깨비의 실제 경험)', input.taste),
    L('좋았던 점 (깨비의 실제 경험)', input.pros),
    L('아쉬웠던 점 (깨비의 실제 경험)', input.cons),
    L('기타 전달 사항', input.etc),
    `협찬/광고: ${{ none: '해당 없음', sponsored: '협찬(제품·서비스 제공)', ad: '광고(원고료)' }[input.sponsored || 'none']}`,
  ].join('\n');
}

function answeredQuestions(questions) {
  const qa = (questions || []).filter((q) => q.answer && q.answer.trim());
  if (!qa.length) return '';
  return `\n\n# 깨비가 추가 질문에 직접 답한 실제 경험 (본문에 반영 가능)\n${qa.map((q) => `- Q: ${q.question}\n  A: ${q.answer}`).join('\n')}`;
}

function sectionsDump(sections) {
  return (sections || [])
    .map((s, i) => `## [${i}] ${s.emoji || ''} ${s.heading}\n${(s.paragraphs || []).map((p, j) => `(${j}) ${p.text}`).join('\n\n')}`)
    .join('\n\n');
}

// ────────────────────────────────────────────────────────────
// 1. 매장 정보 조사 (웹 검색)
// ────────────────────────────────────────────────────────────
export function researchTask({ name, address }) {
  const field = '{"value": "...", "source": "출처 이름 또는 URL"}';
  const system = `당신은 매장 정보를 검증하는 꼼꼼한 리서처입니다. 오늘 날짜는 ${today()} 입니다.
웹 검색으로 매장의 사실 정보를 조사하세요.
출처 우선순위: 네이버 플레이스(map.naver.com, m.place.naver.com) > 매장 공식 홈페이지 > 공식 SNS(인스타그램 등) > 실제 예약 플랫폼(캐치테이블, 네이버 예약, 테이블링 등) > 카카오맵 등 지도 서비스
규칙:
- 같은 이름의 지점이 여러 곳이면 입력 주소와 일치하는 지점만 사용하고, 어떻게 판별했는지 branchNote에 적기
- 개인 블로그 후기·감상은 사실 정보 출처로 쓰지 않기 (맛 평가, 분위기 감상 등 수집 금지)
- 확인하지 못한 항목은 value를 정확히 "확인 필요"로, source는 ""로
- 출처끼리 정보가 다르면 더 공식적인 쪽을 쓰고 notes에 차이를 적기
- 추측 금지. 정보가 오래돼 보이면 notes에 적기`;
  const user = `가게명: ${name}
입력 주소: ${address}

조사가 끝나면 마지막에 아래 형식의 JSON 하나만 \`\`\`json 코드블록으로 출력하세요.
각 필드는 ${field} 형식입니다.
{
 "exactName": F, "roadAddress": F, "building": F, "floor": F, "phone": F,
 "hours": F, "breakTime": F, "lastOrder": F, "closedDays": F,
 "parking": F, "parkingLocation": F, "parkingSupport": F,
 "reservation": F, "reservationMethod": F,
 "category": "음식 종류 (예: 한우 오마카세, 이탈리안, 카페)",
 "region": {"sido": "", "sigungu": "", "dong": "", "station": "가장 가까운 지하철역 또는 빈 문자열"},
 "signatureMenus": [{"name": "", "price": "확인되면 가격, 아니면 확인 필요", "source": ""}],
 "features": [{"text": "공식 출처에서 확인된 매장 특징", "source": ""}],
 "branchNote": "지점 확인 방법",
 "notes": "기타 주의 사항",
 "sources": [{"title": "", "url": "", "kind": "네이버 플레이스|공식 홈페이지|공식 SNS|예약 플랫폼|지도|기타"}]
}`;
  return {
    system,
    content: [{ type: 'text', text: user }],
    tools: [
      {
        type: 'web_search_20260209',
        name: 'web_search',
        max_uses: 12,
        user_location: { type: 'approximate', country: 'KR', timezone: 'Asia/Seoul' },
      },
    ],
    effort: 'medium',
  };
}

// ────────────────────────────────────────────────────────────
// 2. 사진 분석 (비전)
// ────────────────────────────────────────────────────────────
const photoSchema = obj({
  photos: arr(
    obj({
      number: I,
      category: { type: 'string', enum: PHOTO_CATEGORIES },
      description: S,
      visibleText: arr(obj({ text: S, certain: B })),
      menuItems: arr(obj({ name: S, price: S, certain: B })),
      features: arr(S),
      foodDetail: S,
    }),
  ),
});

export function photosTask({ photos, startNumber, storeName }) {
  const content = [];
  photos.forEach((p, i) => {
    content.push({ type: 'text', text: `사진 ${startNumber + i}` });
    content.push({ type: 'image', source: { type: 'base64', media_type: p.mediaType || 'image/jpeg', data: p.data } });
  });
  content.push({
    type: 'text',
    text: `위 사진들은 '${storeName || '매장'}' 방문 사진입니다. 사진마다 분석하세요.
- number: 사진 번호 그대로
- category: 아래 중 가장 알맞은 하나 → ${PHOTO_CATEGORIES.join(', ')}
- description: 사진에 실제로 보이는 것만 1~2문장 (색감, 구성, 플레이팅, 공간 특징). 맛·향·식감·온도 추측 금지
- visibleText: 간판, 안내문, 메뉴판 등 보이는 글자. 흐리거나 일부만 보이면 certain=false, 읽은 그대로 적고 추측해서 보완하지 않기
- menuItems: 메뉴판·가격표에서 읽은 메뉴와 가격. 가격이 안 보이면 price "", 정확히 읽히지 않으면 certain=false
- features: 블로그에 쓸 만한 시각적 특징 (예: 원목 테이블, 창가 좌석, 개별 룸)
- foodDetail: 음식 사진이면 보이는 구성·재료·담음새, 아니면 ""`,
  });
  return {
    system: '당신은 맛집 블로그용 사진을 분류하는 이미지 분석 전문가입니다. 보이는 것만 말하고, 불확실한 글자는 확인 필요로 처리합니다.',
    content,
    schema: photoSchema,
    effort: 'low',
  };
}

// ────────────────────────────────────────────────────────────
// 3. 제목 후보
// ────────────────────────────────────────────────────────────
export function titlesTask(ctx) {
  const { post, style } = ctx;
  return {
    system: styleSystem(style),
    content: [
      {
        type: 'text',
        text: `# 매장 정보\n${researchSummary(post.research)}\n\n# 사진 분석\n${photoSummary(post.photos)}\n\n# 사용자 입력\n${userInputSummary(post.input)}
${ctx.previous?.length ? `\n# 이전에 만든 제목 (겹치지 않게 새로 만들기)\n${ctx.previous.join('\n')}` : ''}

네이버 블로그 검색 의도를 고려한 제목 후보 5개를 만드세요.
- 필수 제목 키워드를 빠짐없이 포함 (형태 그대로)
- 지역명(동네·역)과 매장명을 자연스럽게 포함
- 대표 메뉴와 방문 목적(데이트, 모임 등 - 사용자 입력이나 매장 성격으로 알 수 있는 경우)을 적절히 활용
- 실제 맛집 블로거 제목처럼 자연스럽게. 너무 짧거나 단조롭지 않게 (대략 25~40자)
- 키워드 기계적 나열 금지
- 쉼표, 세로바, 물음표, 느낌표, 괄호 등 장식 특수기호 사용 금지
- '상위노출', '1위' 같은 보장 표현 금지
- 5개는 서로 다른 스타일로`,
      },
    ],
    schema: obj({ titles: arr(S) }),
    effort: 'medium',
  };
}

// ────────────────────────────────────────────────────────────
// 4. 소제목 구성 + 기본 정보 요약 (장소 특징 5개, 주차/예약 1~2줄)
// ────────────────────────────────────────────────────────────
export function outlineTask(ctx) {
  const { post, style } = ctx;
  const n = post.photos?.length || 0;
  return {
    system: styleSystem(style),
    content: [
      {
        type: 'text',
        text: `# 매장 정보\n${researchSummary(post.research)}\n\n# 사진 분석 (현재 순서, 총 ${n}장)\n${photoSummary(post.photos)}\n\n# 사용자 입력\n${userInputSummary(post.input)}${answeredQuestions(post.questions)}

할 일 1) 블로그 소제목 구성
- 사진 종류·순서·내용과 전달할 정보에 맞춰 소제목 개수를 유연하게 결정 (정해진 개수 없음, 보통 5~9개)
- 매장마다 다른 표현 사용. 각 소제목은 앞에 내용과 어울리는 이모지 1개 + 짧고 자연스러운 문구 (번호 없이)
- 비슷한 사진끼리 묶어 각 소제목에 사진 번호를 배정 (photoNumbers). 모든 사진이 한 번씩 배정되도록
- 사진은 현재 업로드 순서를 기본으로 따르되, 순서상 어색하면 sections는 현재 순서 기준으로 배정하고 더 자연스러운 순서를 suggestedOrder에 제안만 하기 (필요 없으면 빈 배열)
- 첫 소제목은 매장 소개/위치 성격이어야 함 (바로 아래에 인사말이 들어감)
- 총평 소제목은 만들지 않기 (별도로 생성됨)
- description: 그 소제목에서 다룰 내용 한 줄

할 일 2) 기본 정보 블록용 요약
- placeEmoji: 매장 종류에 맞는 대표 이모지 (예: 고깃집 🥩, 카페 ☕, 파스타 🍝, 일식 🍣)
- features: 장소 특징 정확히 5개. 각 {emoji, text}. text는 짧은 한 줄 (12~22자). 확인된 정보·사진에서 보이는 사실만
- parkingLines: 주차 핵심 1~2줄 (확인 안 되면 ["확인 필요"])
- reservationLines: 예약 핵심 1~2줄 (확인 안 되면 ["확인 필요"])`,
      },
    ],
    schema: obj({
      sections: arr(obj({ emoji: S, heading: S, description: S, photoNumbers: arr(I) })),
      suggestedOrder: arr(I),
      suggestedOrderReason: S,
      placeEmoji: S,
      features: arr(obj({ emoji: S, text: S })),
      parkingLines: arr(S),
      reservationLines: arr(S),
    }),
    effort: 'medium',
  };
}

// ────────────────────────────────────────────────────────────
// 5. 본문 작성
// ────────────────────────────────────────────────────────────
const paragraphSchema = obj({ text: S, needsConfirm: B, confirmNote: S });
const bodySchema = obj({
  sections: arr(obj({ index: I, paragraphs: arr(paragraphSchema) })),
  questions: arr(obj({ sectionIndex: I, question: S })),
});

function keywordInstruction(post, style) {
  const def = style?.keywordDefaultCount || 4;
  const kws = (post.input?.bodyKeywords || []).filter((k) => k.kw?.trim());
  if (!kws.length) return '필수 본문 키워드: 없음';
  return `필수 본문 키워드 (본문 전체에서 정확히 이 횟수만큼, 문맥에 자연스럽게. 억지 반복 금지, 형태 그대로 사용):\n${kws
    .map((k) => `- "${k.kw.trim()}" ${Number(k.count) > 0 ? Number(k.count) : def}회`)
    .join('\n')}`;
}

export function bodyTask(ctx) {
  const { post, style } = ctx;
  const min = post.input?.targetMin || style?.targetMin || 3500;
  const max = post.input?.targetMax || style?.targetMax || 4000;
  const outline = (post.sections?.length ? post.sections : post.outline || [])
    .map((s, i) => {
      const nums = (s.photoIds || []).map((id) => post.photos.findIndex((p) => p.id === id) + 1).filter((x) => x > 0);
      return `[${i}] ${s.emoji} ${s.heading} — ${s.description || ''} (사진 ${nums.join(', ') || '없음'})`;
    })
    .join('\n');
  return {
    system: styleSystem(style),
    content: [
      {
        type: 'text',
        text: `# 매장 정보 (확인된 것만 사용)\n${researchSummary(post.research)}\n\n# 사진 분석\n${photoSummary(post.photos)}\n\n# 사용자 입력\n${userInputSummary(post.input)}${answeredQuestions(post.questions)}

# 소제목 구성 (이 순서와 개수 그대로)
${outline}

# 작성 지시
- 각 소제목의 본문 문단을 작성하세요. sections[].index 는 위 소제목 번호
- 첫 번째 소제목의 첫 문단은 반드시 "${style?.greeting || '안녕하세요~!'}" 로 시작하고, 이어서 이 매장·포스팅에 맞는 자연스러운 도입부
- 각 소제목은 배정된 사진 내용을 따라가며 설명 (사진에 보이는 것 중심)
- 문단 text 안의 줄바꿈은 \\n (한 줄 ${style?.lineMin ?? 10}~${style?.lineMax ?? 13}자), 한 문단 ${style?.paraMin ?? 2}~${style?.paraMax ?? 4}줄
- 목표 분량: 소제목과 본문 합계 공백 제외 ${min}~${max}자. 단, 확인된 정보·사진이 부족하면 분량을 채우려고 경험을 지어내거나 같은 내용을 반복하지 말고 짧게 끝내기
- 기본 정보 블록(주소, 전화번호 목록 등)은 별도로 들어가니 본문에서 같은 목록을 다시 나열하지 않기 (찾아가는 길, 주차 팁 등은 자연스럽게 언급 가능)
- ${keywordInstruction(post, style)}
- 사용자가 알려주지 않은 맛·서비스·웨이팅 등의 감상이 들어가야 자연스러운 문단은, 감상 없이 보이는 것 위주로 쓰고 needsConfirm=true, confirmNote에 "어떤 경험을 확인해야 하는지" 한 줄
- needsConfirm=false 인 문단의 confirmNote 는 ""
- questions: 깨비에게 물어보면 글이 훨씬 좋아질 짧은 질문 3~6개 (예: "메인 메뉴 고기 굽기와 식감은 어땠나요?"). 이미 사용자 입력에 있는 내용은 묻지 않기
- 총평, 추천 대상, 해시태그는 쓰지 않기 (별도 생성)`,
      },
    ],
    schema: bodySchema,
    effort: 'high',
    maxTokens: 48000,
  };
}

// ────────────────────────────────────────────────────────────
// 5-1. 소제목 하나 다시 쓰기 / 문단 하나 다시 쓰기 / 키워드 보정
// ────────────────────────────────────────────────────────────
export function sectionTask(ctx) {
  const { post, style, sectionIndex, instruction } = ctx;
  const s = post.sections[sectionIndex];
  const nums = (s.photoIds || []).map((id) => post.photos.findIndex((p) => p.id === id) + 1).filter((x) => x > 0);
  return {
    system: styleSystem(style),
    content: [
      {
        type: 'text',
        text: `# 매장 정보\n${researchSummary(post.research)}\n\n# 사진 분석\n${photoSummary(post.photos)}\n\n# 사용자 입력\n${userInputSummary(post.input)}${answeredQuestions(post.questions)}

# 현재 전체 본문 (맥락 참고용, 다른 소제목은 수정하지 않음)
${sectionsDump(post.sections)}

# 다시 쓸 소제목: [${sectionIndex}] ${s.emoji} ${s.heading} (사진 ${nums.join(', ') || '없음'})
${instruction ? `깨비의 요청: ${instruction}` : '같은 내용을 더 자연스럽고 깨비 말투에 가깝게 다시 써 주세요'}
${sectionIndex === 0 ? `- 첫 문단은 반드시 "${style?.greeting || '안녕하세요~!'}" 로 시작` : ''}
- 다른 소제목과 내용이 겹치지 않게
- 현재 이 소제목에 들어있는 필수 키워드 개수를 유지 (${(post.input?.bodyKeywords || []).map((k) => k.kw).filter(Boolean).join(', ') || '키워드 없음'})
- 소제목 문구도 더 어울리는 게 있으면 heading/emoji 로 제안 (그대로 둬도 됨)`,
      },
    ],
    schema: obj({ emoji: S, heading: S, paragraphs: arr(paragraphSchema) }),
    effort: 'high',
  };
}

export function paragraphTask(ctx) {
  const { post, style, sectionIndex, paragraphIndex, instruction } = ctx;
  const s = post.sections[sectionIndex];
  return {
    system: styleSystem(style),
    content: [
      {
        type: 'text',
        text: `# 매장 정보\n${researchSummary(post.research)}\n\n# 사진 분석\n${photoSummary(post.photos)}\n\n# 사용자 입력\n${userInputSummary(post.input)}${answeredQuestions(post.questions)}

# 소제목: ${s.emoji} ${s.heading}
${s.paragraphs.map((p, j) => `${j === paragraphIndex ? '>>> 수정 대상 >>> ' : ''}(${j}) ${p.text}`).join('\n\n')}

수정 대상 문단 하나만 다시 써 주세요. 앞뒤 문단과 자연스럽게 이어져야 합니다.
${instruction ? `깨비의 요청: ${instruction}` : '깨비 말투에 더 가깝고 자연스럽게'}
- 원래 문단에 있던 필수 키워드는 유지`,
      },
    ],
    schema: paragraphSchema,
    effort: 'medium',
  };
}

export function keywordFixTask(ctx) {
  const { post, style, report } = ctx;
  return {
    system: styleSystem(style),
    content: [
      {
        type: 'text',
        text: `# 현재 본문 ([소제목번호] (문단번호))
${sectionsDump(post.sections)}

# 키워드 현황 (본문 기준)
${report.map((r) => `- "${r.kw}": 목표 ${r.target}회, 현재 ${r.actual}회 → ${r.actual < r.target ? `${r.target - r.actual}회 추가` : r.actual > r.target ? `${r.actual - r.target}회 줄이기` : '유지'}`).join('\n')}

키워드 횟수를 목표에 맞추기 위해 최소한의 문단만 고쳐 주세요.
- 부족하면 가장 자연스러운 문맥의 문단에 넣기 (문장 하나를 자연스럽게 다듬는 정도)
- 많으면 중복 표현을 다른 말로 바꾸기
- 수정하지 않는 문단은 edits에 넣지 않기
- 문체·줄바꿈 규칙 유지`,
      },
    ],
    schema: obj({ edits: arr(obj({ sectionIndex: I, paragraphIndex: I, text: S })) }),
    effort: 'medium',
  };
}

// ────────────────────────────────────────────────────────────
// 6. 총평 / 추천 대상 / 해시태그
// ────────────────────────────────────────────────────────────
export function closingTask(ctx) {
  const { post, style } = ctx;
  const kws = (post.input?.bodyKeywords || []).map((k) => k.kw).filter(Boolean);
  return {
    system: styleSystem(style),
    content: [
      {
        type: 'text',
        text: `# 매장 정보\n${researchSummary(post.research)}\n\n# 사용자 입력\n${userInputSummary(post.input)}${answeredQuestions(post.questions)}\n\n# 본문\n${sectionsDump(post.sections)}

본문 뒤에 들어갈 마무리 총평을 써 주세요 (소제목 없이 본문만).
${(style?.closingRules || []).map((r) => `- ${r}`).join('\n')}
- 핵심 키워드 각각 약 1회: ${kws.join(', ') || '없음'}
- 4~8줄 정도, 2~3개 문단. 한 줄 ${style?.lineMin ?? 10}~${style?.lineMax ?? 13}자, 줄바꿈 \\n, 문단 사이 빈 줄
- 사용자가 알려준 경험이 없으면 맛·재방문 의사를 단정하지 말고 확인된 특징 중심으로 정리, needsConfirm=true`,
      },
    ],
    schema: obj({ text: S, needsConfirm: B, confirmNote: S }),
    effort: 'medium',
  };
}

export function recommendTask(ctx) {
  const { post, style } = ctx;
  return {
    system: styleSystem(style),
    content: [
      {
        type: 'text',
        text: `# 매장 정보\n${researchSummary(post.research)}\n\n# 사진 분석\n${photoSummary(post.photos)}\n\n# 사용자 입력\n${userInputSummary(post.input)}

'🙋 이런 분들에게 추천합니다' 항목을 약 ${style?.recommendCount || 5}개 만들어 주세요.
- 실제 매장 특징과 방문 목적에 맞게. 형식 예: ${(style?.recommendExample || []).join(' / ')}
- 각 항목은 "~분" 으로 끝나는 간결한 한 줄 (✅ 기호는 빼고 텍스트만)`,
      },
    ],
    schema: obj({ items: arr(S) }),
    effort: 'low',
  };
}

export function hashtagsTask(ctx) {
  const { post, style } = ctx;
  return {
    system: '당신은 네이버 블로그 해시태그를 정리하는 도우미입니다. 실제 매장과 관련 있는 태그만 만듭니다.',
    content: [
      {
        type: 'text',
        text: `# 매장 정보\n${researchSummary(post.research)}\n\n# 사용자 입력\n${userInputSummary(post.input)}\n\n# 제목\n${post.title || ''}

네이버 블로그용 해시태그 ${style?.hashtagMin || 25}~${style?.hashtagMax || 30}개를 만들어 주세요.
구성: 지역명, 동네명, 지하철역(확인된 경우), 매장명, 대표 메뉴, 음식 종류, 방문 목적(데이트·가족 모임·기념일·회식 중 매장 성격에 맞는 것만), 매장 특징, 필수 키워드(공백 제거)
- 실제로 이 매장과 관련 있는 태그만. 관련 없는 인기 태그 금지
- # 없이 텍스트만, 태그 안에 공백 없이`,
      },
    ],
    schema: obj({ items: arr(S) }),
    effort: 'low',
  };
}

// ────────────────────────────────────────────────────────────
// 7. 스타일 학습
// ────────────────────────────────────────────────────────────
export function styleAnalyzeTask({ posts, screenshots }) {
  const content = [];
  for (const s of screenshots || []) {
    content.push({ type: 'image', source: { type: 'base64', media_type: s.mediaType || 'image/jpeg', data: s.data } });
  }
  const texts = (posts || []).map((p, i) => `<post index="${i + 1}" title="${(p.title || '').replace(/"/g, "'")}">\n${p.text.slice(0, 15000)}\n</post>`).join('\n\n');
  content.push({
    type: 'text',
    text: `아래는 네이버 맛집 블로거 '깨비'가 직접 쓴 포스팅 ${posts?.length || 0}개${screenshots?.length ? `와 스크린샷 ${screenshots.length}장` : ''}입니다.
${texts}

여러 글에 공통으로 나타나는 문체와 형식을 아주 구체적으로 분석하세요. 글이 1개뿐이면 그 글의 특징으로 분석하되 confidence를 낮게.
각 항목은 '다른 작가가 그대로 따라 쓸 수 있을 만큼' 구체적인 규칙 문장으로 작성하고, 원문에서 짧은 실제 예시를 1~2개 인용하세요.
항목: 제목 작성 방식, 전체 구성과 순서, 첫 인사말, 매장 기본 정보 양식, 이모지 사용 위치와 종류, 소제목 작성 방식, 사진과 본문 배치 순서, 문장 길이, 모바일 줄바꿈, 문단 사이 여백, 문장 종결 표현, 자주 쓰는 표현과 어휘, 음식 묘사 방식, 공간 묘사 방식, 개인 감상 표현 방식, 장단점 전달 방식, 마무리 총평 구성, 추천 대상 작성 방식, 해시태그 구성`,
  });
  return {
    system: '당신은 네이버 블로그 콘텐츠와 글쓰기 스타일 분석 전문가입니다. 관찰된 것만 말하고, 근거 없는 일반론은 쓰지 않습니다.',
    content,
    schema: obj({
      items: arr(obj({ aspect: S, rule: S, examples: arr(S) })),
      preferredEndings: arr(S),
      avoidExpressions: arr(S),
      emojis: arr(S),
      lineLengthMin: I,
      lineLengthMax: I,
      paragraphLinesMin: I,
      paragraphLinesMax: I,
      greeting: S,
      confidence: { type: 'string', enum: ['낮음', '보통', '높음'] },
    }),
    effort: 'high',
  };
}

export function editLearnTask({ pairs }) {
  return {
    system: '당신은 글쓰기 스타일 분석가입니다. AI 초안과 작가가 직접 고친 문장을 비교해 작가의 선호를 규칙으로 정리합니다.',
    content: [
      {
        type: 'text',
        text: `아래는 AI가 쓴 원본과 블로거 깨비가 직접 수정한 문장 쌍입니다.
${pairs.map((p, i) => `<pair index="${i + 1}">\n<original>\n${p.original}\n</original>\n<edited>\n${p.edited}\n</edited>\n</pair>`).join('\n')}

수정 패턴을 분석해서, 앞으로 원고를 쓸 때 적용할 수 있는 구체적인 규칙을 제안하세요.
- 한 번만 보인 단순 사실 수정(가격 정정 등)은 규칙으로 만들지 않기
- 각 규칙에 근거가 된 수정 예시를 짧게 evidence 로`,
      },
    ],
    schema: obj({ rules: arr(obj({ rule: S, evidence: S })) }),
    effort: 'medium',
  };
}

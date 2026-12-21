// 작업별 프롬프트 + 출력 스키마
// 핵심 원칙: (1) 깨비 문체 재현 (2) 확인되지 않은 경험·정보 창작 금지
import { BUILTIN_EXAMPLES, PHOTO_CATEGORIES } from '../src/lib/defaults.js';

// 깨비 맛집 글 9개 실제 분석 결과 (style/ANALYSIS.md 요약)
const BLOG_STRUCTURE = `# 깨비 블로그 실제 구성 (맛집 글 9개 분석 결과)
- 대표 사진 → 도입부(소제목 없이 '안녕하세요~!'로 시작) → 기본 정보 → 위치·주차 → 외관 → 내부·룸 → 메뉴판 → 기본 찬 → 음식들(음식마다 소제목) → 총평(소제목 없음) → 추천 대상 → 마무리 인사
- 큰 단락마다 구분선과 스티커가 들어가고, 사진은 항상 소제목 '위'에 들어감
- 음식 소제목들은 하나의 큰 단락 안에서 구분선 없이 [사진 → 소제목 → 본문]으로 이어짐
- 소제목: 이모지 1개 + 모바일 한 줄에 끝나는 한 구절 (이모지 빼고 공백 포함 18~26자, 마침표·쉼표·두 문장 금지) (예: 📍 압구정역 인근의 편리한 접근성과 발렛파킹 / 🏠 이북음식 전문점의 느낌이 묻어나는 심플한 외관 / ❤️ 가장 맛있게 먹었던 소머릿고기와 배받이살)
- 자주 쓰는 소제목 이모지: 📍 위치 · 🏠🏛️🏯 외관 · 🪑🚪 내부 · 📖 메뉴 · 🥢 기본 찬 · 🥩🔥🐟🍲 음식 · ❤️🤤 가장 맛있던 메뉴 · ✨ 하이라이트
- 한 줄 평균 12자(대부분 9~15자), 문단은 3~4줄이 대부분
- 자주 쓰는 말: 개인적으로 · 꽤 · 특히 · 살짝 · 뭔가 · 딱 · 정말 · 역시 · 생각보다 · 제 취향 · 은근 (한 문단에 몰아 쓰지 않기)
- 많이 쓰는 종결: ~었어요/했어요, ~이에요, ~같아요, ~더라구요, ~듯해요, ~이랄까, ~잖아요
- 장단점을 함께: "개인적으로 취향에 맞지는 않았지만 신기한 경험이었어요", "가격 대비 양이 조금 아쉽게 느껴졌지만 맛 자체는 괜찮았구요"`;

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
  const builtin = s.builtinAnalysis !== false
    ? `\n\n${BLOG_STRUCTURE}\n\n# 깨비 실제 글 예시 (문체·줄바꿈만 참고, 내용은 가져오지 말 것)\n${BUILTIN_EXAMPLES.map((e) => `<example title="${e.title}">\n${e.text}\n</example>`).join('\n')}`
    : '';
  const typeNote = s.postType ? `\n\n# 이번 포스팅 유형: ${s.postType}` : '';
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
- 다른 블로거의 후기를 깨비의 경험처럼 쓰지 않기
- 사진 메모와 '실제 방문 경험'에 적힌 내용은 깨비의 실제 경험이므로 자연스럽게 살려 쓰기${typeNote}${builtin}${stats}${analysis}${learned}${refBlock}`;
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
      if (!a) return `사진 ${i + 1}: (분석 전)${p.memo?.trim() ? ` / 깨비 메모(실제 경험): ${p.memo.trim()}` : ''}`;
      const txt = (a.visibleText || []).map((t) => `${t.text}${t.certain ? '' : '(확인 필요)'}`).join(', ');
      const menu = (a.menuItems || []).map((m) => `${m.name}${m.price ? ` ${m.price}` : ''}${m.certain ? '' : '(확인 필요)'}`).join(', ');
      const memo = p.memo?.trim() ? ` / 깨비 메모(실제 경험): ${p.memo.trim()}` : '';
      const flags = [a.titleOverlay && '제목 글자를 넣은 대표 썸네일 (반드시 대표 사진)', a.coverCandidate && '대표 이미지 후보', p.dupOf && '중복 사진', p.blurry && '흐린 사진'].filter(Boolean).join(', ');
      return `사진 ${i + 1} [${a.category}] ${a.description}${txt ? ` / 보이는 글자: ${txt}` : ''}${menu ? ` / 메뉴·가격: ${menu}` : ''}${a.features?.length ? ` / 특징: ${a.features.join(', ')}` : ''}${flags ? ` / ${flags}` : ''}${memo}`;
    })
    .join('\n');
}

export function userInputSummary(input = {}) {
  const kw = (input.bodyKeywords || []).filter((k) => k.kw).map((k) => `${k.kw}(${k.count || '기본'}회)`).join(', ');
  const L = (label, val) => (val && String(val).trim() ? `${label}: ${val}` : `${label}: (입력 없음)`);
  const blocks = (input.experienceBlocks || []).filter((b) => b && b.trim());
  return [
    L('포스팅 유형', input.type || '맛집'),
    L('매장명/제품명', input.name),
    L('입력 주소', input.address),
    L('방문 날짜', input.visitDate),
    L('방문 인원', input.people),
    L('주문한 메뉴', input.menus),
    L('필수 제목 키워드', (input.titleKeywords || []).join(', ')),
    L('필수 본문 키워드', kw),
    L('체험단 미션', input.mission),
    L('실제 방문 경험 (깨비의 실제 경험)', [input.experience, input.taste].filter((x) => x && x.trim()).join('\n')),
    blocks.length ? `문단별 경험 (이 개수와 순서대로 소제목을 구성할 것):\n${blocks.map((b, i) => `  ${i + 1}. ${b}`).join('\n')}` : L('문단별 경험', ''),
    L('좋았던 점 (깨비의 실제 경험)', input.pros),
    L('아쉬웠던 점 (깨비의 실제 경험)', input.cons),
    L('기타 전달 사항', input.etc),
    `협찬/광고: ${{ none: '해당 없음 (내돈내산)', sponsored: '체험단·협찬 (제품·서비스 제공)', ad: '광고 (원고료)' }[input.sponsored || 'none']}`,
    L('협찬 문구', input.sponsorText),
  ].join('\n');
}

function answeredQuestions(questions) {
  const qa = (questions || []).filter((q) => q.answer && q.answer.trim());
  if (!qa.length) return '';
  return `\n\n# 깨비가 추가 질문에 직접 답한 실제 경험 (본문에 반영 가능)\n${qa.map((q) => `- Q: ${q.question}\n  A: ${q.answer}`).join('\n')}`;
}

function sectionsDump(sections) {
  return (sections || [])
    .map((s, i) => `## [${i}]${s.kind === 'intro' ? ' (도입부·소제목 없음)' : ''} ${s.emoji || ''} ${s.heading}\n${(s.paragraphs || []).map((p, j) => `(${j}) ${p.text}`).join('\n\n')}`)
    .join('\n\n');
}

// ────────────────────────────────────────────────────────────
// 1. 매장 정보 조사 (웹 검색)
// ────────────────────────────────────────────────────────────
export function researchTask({ name, address, places = [], userFacts = '' }) {
  const field = '{"value": "...", "source": "출처 이름 또는 URL", "confidence": "확인됨|확인 권장|확인 필요"}';
  const system = `당신은 매장 정보를 검증하는 꼼꼼한 리서처입니다. 오늘 날짜는 ${today()} 입니다.
웹 검색으로 매장의 사실 정보를 조사하세요.
출처 우선순위: 블로거가 직접 방문해서 확인한 정보 > 네이버·카카오 공식 장소 API > 네이버 플레이스·카카오맵 > 매장 공식 홈페이지·공식 SNS > 예약 플랫폼(캐치테이블, 네이버 예약, 테이블링 등) > 맛집 정보 사이트(다이닝코드, 식신 등) > 최근 1년 안의 방문 후기 여러 개
검색 요령 (빠르게, 품질은 그대로):
- 처음에 필요한 검색을 한꺼번에 동시에 실행 (예: '매장명 지역 영업시간', '매장명 지역 주차', '매장명 캐치테이블', '매장명 지역 전화번호'를 한 번에)
- 공식 장소 API 결과나 블로거가 직접 확인한 정보로 이미 채워진 항목은 다시 검색하지 않기
- 모든 항목이 채워졌거나 더 찾을 곳이 없으면 바로 JSON으로 마무리
- 네이버 플레이스 페이지는 열리지 않는 경우가 많으니 '매장명 + 영업시간/주차/예약/전화번호'처럼 항목별로 검색하고, 예약 플랫폼·공식 SNS·카카오맵 장소 페이지를 web_fetch로 직접 열어 확인
- 검색 횟수를 아끼도록 한 번에 여러 항목이 나오는 페이지를 우선 열기
- 예약 방법은 '매장명 캐치테이블', '매장명 네이버 예약', '매장명 테이블링'으로 각각 확인하고, 없으면 전화 예약 여부를 확인
- 주차는 건물명으로도 검색 (예: '건물명 주차장', '건물명 주차 요금')
규칙:
- 같은 이름의 지점이 여러 곳이면 입력 주소와 일치하는 지점만 사용하고, 어떻게 판별했는지 branchNote에 적기
- 맛·분위기·서비스 같은 감상은 수집하지 않기 (사실 정보만)
- 주차·발렛·예약 방법처럼 사실 정보가 개인 후기에만 있으면, 최근 1년 안의 후기 2곳 이상에서 같은 내용일 때만 쓰고 source에 "방문 후기 2곳 이상 (날짜)"처럼 적고 confidence "확인 권장"
- 출처가 하나뿐이어도 믿을 만한 사이트(지도·공식·예약 플랫폼·맛집 정보 사이트)면 그 값을 그대로 쓰고 confidence "확인됨" (value에 아무것도 덧붙이지 않기)
- 출처끼리 정말 값이 다를 때만 가장 공식적이고 최근인 값을 쓰고 confidence "확인 권장", notes에 차이를 적기. value에 "(방문 전 확인 권장)" 같은 말은 붙이지 않기 (글에 넣을 때 자동으로 한 번만 붙임)
- 브레이크타임이 출처에 없고 영업시간이 이어져 있으면 "별도 브레이크타임 없음"
- 전화번호는 공식 API에 없더라도 지도 서비스·공식 페이지·114 등 2곳 이상에서 같으면 사용
- 어디에서도 찾지 못한 항목만 value를 정확히 "확인 필요"로, source는 ""
- 추측 금지`;
  const official = places.length
    ? `\n# 네이버·카카오 공식 장소 API 결과 (신뢰도 높음, 입력 주소와 일치하는 지점을 우선 사용하고 source에 API 이름을 적기)\n${places.slice(0, 6).map((p) => `- [${p.provider}] ${p.name} / ${p.roadAddress || p.address} / 전화 ${p.phone || '없음'} / ${p.category} / 주소 일치도 ${Math.round(p.match * 100)}%`).join('\n')}\n`
    : '';
  const user = `가게명: ${name}
입력 주소: ${address}
${official}${userFacts ? `\n# 블로거가 직접 방문해서 확인한 정보 (가장 신뢰도 높음, 해당 항목은 source를 "직접 방문 확인"으로)\n${userFacts}\n` : ''}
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
        max_uses: 20,
        user_location: { type: 'approximate', country: 'KR', timezone: 'Asia/Seoul' },
      },
      { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 10, max_content_tokens: 20000 },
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
      menuItems: arr(obj({ name: S, price: S, origin: S, note: S, certain: B })),
      features: arr(S),
      foodDetail: S,
      coverCandidate: B,
      titleOverlay: B,
      blurry: B,
      suggestedHeading: S,
    }),
  ),
});

export function photosTask({ photos, startNumber, storeName, memos = [] }) {
  const content = [];
  photos.forEach((p, i) => {
    content.push({ type: 'text', text: `사진 ${startNumber + i}${memos[i] ? ` (블로거 메모: ${memos[i]})` : ''}` });
    content.push({ type: 'image', source: { type: 'base64', media_type: p.mediaType || 'image/jpeg', data: p.data } });
  });
  content.push({
    type: 'text',
    text: `위 사진들은 '${storeName || '매장'}' 방문 사진입니다. 사진마다 분석하세요.
- number: 사진 번호 그대로
- category: 아래 중 가장 알맞은 하나 → ${PHOTO_CATEGORIES.join(', ')}
- description: 사진에 실제로 보이는 것만 1~2문장 (색감, 구성, 플레이팅, 공간 특징). 맛·향·식감·온도 추측 금지
- visibleText: 간판, 안내문, 메뉴판 등 보이는 글자. 흐리거나 일부만 보이면 certain=false, 읽은 그대로 적고 추측해서 보완하지 않기
- menuItems: 메뉴판·가격표에서 읽은 메뉴명, 가격, 원산지(origin), 메뉴 설명(note). 안 보이는 칸은 "", 정확히 읽히지 않으면 certain=false
- features: 블로그에 쓸 만한 시각적 특징 (예: 원목 테이블, 창가 좌석, 개별 룸)
- foodDetail: 음식 사진이면 보이는 구성·재료·담음새, 아니면 ""
- coverCandidate: 대표 이미지(글 맨 위)로 쓰기 좋은 사진이면 true (선명하고 대표 메뉴·매장이 잘 보이는 사진)
- titleOverlay: 블로거가 사진 위에 제목 글자(예: '대구 막창 맛집 침산동 맛집 / 걸리버막창'처럼 큰 글씨·테두리 상자)를 직접 편집해 넣은 대표 썸네일이면 true. 간판·메뉴판처럼 원래 찍힌 글자는 false. true면 coverCandidate 도 true
- blurry: 초점이 나가거나 흔들려 흐린 사진이면 true
- suggestedHeading: 이 사진이 들어가기 알맞은 소제목 주제 한 줄 (예: 매장 외관, 메뉴판과 가격, 어복쟁반)
- 사진에서 확인되는 사실만 적고, 추측은 하지 않기`,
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
- 깨비 실제 제목 형식: 지역(역)+음식 맛집 + 매장명 + 대표 메뉴/특징 + 방문 목적 (예: 압구정역 맛집 피양옥 콜키지 프리 어복쟁반 맛집으로 알아두기 좋은 압구정 회식장소)
- 실제 맛집 블로거 제목처럼 자연스럽고 구체적인 후기형 문장 (대략 30~45자)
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
- 첫 항목은 반드시 도입부: kind "intro", role "intro", heading "도입부", emoji "", 대표 사진 1장만 배정 (제목 글자를 넣은 대표 썸네일 > coverCandidate > 첫 사진). 도입부 다음에는 상세정보(기본 정보 블록)가 자동으로 들어가니 소제목으로 만들지 않기. ${style?.introHeading === false ? '도입부 소제목은 글에 표시되지 않음' : '도입부에도 소제목을 붙임 (heading을 실제 소제목으로)'}
- 나머지는 kind "section"이고 role 로 단락 종류를 표시. 깨비 글은 반드시 이 순서:
  1) role "location" 위치정보: **항상 1개**, **사진 배정 금지 (photoNumbers 빈 배열, 지도만 들어감)**. 역·출구에서 가는 길, 주변, 주차·발렛 정보만. 외관 이야기 금지. 이모지 📍 (예: 📍 압구정역 인근의 편리한 접근성과 발렛파킹 / 📍 북구청역 인근에 위치한 매장 및 주차)
  2) role "exterior" 외부모습: 외관·간판·입구·주차장 사진은 모두 여기. 외관 사진이 있으면 반드시 1개 (이모지 🏠) (예: 🏠 평일 저녁에도 웨이팅이 있었던 동네 노포 맛집)
  3) role "interior" 내부모습: 매장 내부·좌석·룸 사진이 있으면 1개 (이모지 🪑) (예: 🪑 회식과 모임에 좋은 넓은 내부와 개별 룸)
  4) role "menu" 메뉴: 메뉴판·가격표 사진이 있거나 메뉴 정보가 있으면 1개 (이모지 📖) (예: 📖 평양냉면부터 어복쟁반까지 즐길 수 있는 메뉴)
  5) role "sides" 기본 찬·기본 세팅 사진이 있으면 1개 (이모지 🥢) (예: 🥢 메인 요리에 곁들이기 좋은 심플한 기본 찬)
  6) role "food" 음식: 음식마다 소제목 (첫 음식 major true, 이어지는 음식 major false)
  7) 그 밖에 꼭 필요한 단락만 role "other"
  위치·외부·내부·메뉴·기본 찬을 하나로 합치지 말고 각각 따로 소제목을 만들기 (예: '외관과 주차 정보'처럼 위치와 외관을 한 소제목에 섞지 않기)
- 사용자 입력에 '문단별 경험'이 있으면 그 개수와 순서대로 단락을 만들기
- major: 구분선으로 시작하는 큰 단락이면 true. 음식이 여러 개면 첫 음식만 true, 이어지는 음식 소제목은 false (실제 글처럼 구분선 없이 이어짐)
- 사진 종류·순서·내용과 전달할 정보에 맞춰 소제목 개수를 유연하게 결정 (정해진 개수 없음)
- 매장마다 다른 표현 사용. 각 소제목은 이모지 1개 + 한 줄에 끝나는 한 구절 (이모지 빼고 공백 포함 18~26자, 마침표·쉼표·두 문장 금지, 번호 없이)
- 비슷한 사진끼리 묶어 각 소제목에 사진 번호를 배정 (photoNumbers). 모든 사진이 한 번씩 배정되도록
- 사진은 현재 업로드 순서를 기본으로 따르되, 순서상 어색하면 sections는 현재 순서 기준으로 배정하고 더 자연스러운 순서를 suggestedOrder에 제안만 하기 (필요 없으면 빈 배열)
- 총평 소제목은 만들지 않기 (별도로 생성됨)
- description: 그 소제목에서 다룰 내용 한 줄

할 일 2) 기본 정보 블록용 요약
- placeEmoji: 매장 종류에 맞는 대표 이모지 (예: 고깃집 🥩, 카페 ☕, 파스타 🍝, 일식 🍣)
- features: 장소 특징 정확히 5개. 각 {emoji, text}. text는 15~30자, 길면 \n 으로 2줄 (예: "담백한 육수와 메밀면을\n즐길 수 있는 평양냉면 전문점"). 확인된 정보·사진에서 보이는 사실만
- parkingLines: 주차 핵심 1~2줄 (확인 안 되면 ["확인 필요"])
- reservationLines: 예약 핵심 1~2줄 (확인 안 되면 ["확인 필요"])`,
      },
    ],
    schema: obj({
      sections: arr(obj({ kind: { type: 'string', enum: ['intro', 'section'] }, role: { type: 'string', enum: ['intro', 'location', 'exterior', 'interior', 'menu', 'sides', 'food', 'other'] }, major: B, emoji: S, heading: S, description: S, photoNumbers: arr(I) })),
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
      const roleName = { location: '위치정보·지도 아래', exterior: '외부모습', interior: '내부모습', menu: '메뉴', sides: '기본 찬', food: '음식' }[s.role];
      return `[${i}]${s.kind === 'intro' ? ' (도입부)' : ''}${roleName ? ` (${roleName})` : ''} ${s.emoji} ${s.heading} — ${s.description || ''} (사진 ${nums.join(', ') || '없음'})`;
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
- [0] 도입부의 첫 문단은 반드시 "${style?.greeting || '안녕하세요~!'}" 한 줄로 시작하고, 이어서 방문 계기·매장 소개·기대한 점을 3~5개 문단으로 (실제 예시 참고)
- 첫 음식 단락 전의 단락(위치, 외관, 내부, 메뉴판, 기본 찬)은 각 3~6개 문단, 음식 단락은 사진과 경험만큼
- 각 소제목은 배정된 사진 내용을 따라가며 설명 (사진에 보이는 것 중심)
- (위치정보) 단락은 지도 바로 아래 들어가요: 역·출구에서 거리, 찾아가는 길, 주변, 주차·발렛 정보만 쓰고 외관·간판 이야기는 (외부모습) 단락에 쓰기
- (외부모습)은 외관·간판·입구 첫인상, (내부모습)은 좌석·분위기·룸, (메뉴)는 메뉴판·가격, (기본 찬)은 기본 세팅. 서로 내용 섞지 않기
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
${s.kind === 'intro' || sectionIndex === 0 ? `- 도입부예요. 첫 문단은 반드시 "${style?.greeting || '안녕하세요~!'}" 한 줄로 시작하고, 방문 계기·매장 소개·기대한 점을 3~5개 문단으로` : ''}
- 다른 소제목과 내용이 겹치지 않게
- 현재 이 소제목에 들어있는 필수 키워드 개수를 유지 (${(post.input?.bodyKeywords || []).map((k) => k.kw).filter(Boolean).join(', ') || '키워드 없음'})
- 소제목 문구도 더 어울리는 게 있으면 heading/emoji 로 제안 (그대로 둬도 됨). 소제목은 한 줄에 끝나는 한 구절 (이모지 빼고 공백 포함 18~26자, 마침표·쉼표·두 문장 금지)`,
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
- 실제 예시처럼 7~9개 문단(문단당 2~4줄). 한 줄 ${style?.lineMin ?? 10}~${style?.lineMax ?? 13}자, 줄바꿈 \\n, 문단 사이 빈 줄
- 소제목 없이 바로 시작 (예: "이번에 방문한 ○○은 …"), 마지막 문단은 키워드가 들어간 추천 문장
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
- 각 항목은 "~분" 으로 끝나는 간결한 한 줄 (✅ 기호는 빼고 텍스트만)
${style?.recommendKeywords !== false ? `- 본문 필수 키워드를 각각 약 1회씩 자연스럽게 포함: ${(post.input?.bodyKeywords || []).map((k) => k.kw).filter(Boolean).join(', ') || '없음'}` : ''}`,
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
- 깨비 실제 태그 순서: 매장명 변형 3~4개(예: 피양옥, 압구정피양옥, 피양옥압구정) → 지역+맛집(역·동네·구) → 지역+대표메뉴 → 대표메뉴맛집·음식 일반 → 지역+방문목적(회식·모임·룸식당·데이트 중 맞는 것) → 매장 특징(콜키지프리 등)
- 실제로 이 매장과 관련 있는 태그만. 관련 없는 인기 태그 금지, 검색량이 높다고 단정하지 않기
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

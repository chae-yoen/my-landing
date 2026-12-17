// AI(Claude API)가 연결되지 않았을 때 사용하는 규칙 기반 분석.
// 블로그 본문에서 "실제로 적힌 문장"만 골라 쓰며, 내용을 지어내지 않는다. 품질은 AI보다 낮다.

const REGIONS = [
  '서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주',
  '강남', '강남역', '역삼', '선릉', '삼성동', '청담', '압구정', '신사', '가로수길', '논현', '서초', '교대', '방배', '잠실', '송파', '석촌', '문정', '천호', '성수', '성수동', '서울숲', '건대', '왕십리', '한남', '한남동', '이태원', '용산', '삼각지', '해방촌', '마포', '합정', '망원', '연남', '연남동', '홍대', '상수', '신촌', '이대', '여의도', '영등포', '문래', '목동', '을지로', '종로', '익선동', '서촌', '북촌', '삼청동', '광화문', '시청', '명동', '동대문', '혜화', '성북', '노원', '수유', '판교', '분당', '정자', '수원', '광교', '일산', '파주', '송도', '부평', '해운대', '광안리', '서면', '전포', '기장', '남포동', '동성로', '수성구', '애월', '성산', '서귀포', '제주시', '강릉', '속초', '양양', '경주', '전주', '여수', '춘천', '가평', '양평', '청주', '천안', '대전역', '둔산동',
];

const BANNED = ['무조건', '1등', '역대급', '인생 최고', '인생맛집', '웨이팅 필수', '현지인만', '숨은 맛집', '최고의', '꼭 가야', '미쳤다', '미친'];

export function containsBanned(text) {
  return BANNED.some((b) => String(text).includes(b));
}

const CAT_WORDS = {
  restaurant: ['맛집', '식당', '레스토랑', '오마카세', '코스', '메뉴', '고기', '파스타', '스테이크', '한식', '일식', '중식', '양식', '디너', '런치', '점심', '저녁', '웨이팅', '예약', '룸', '회식'],
  cafe: ['카페', '커피', '라떼', '디저트', '케이크', '베이커리', '빵', '음료', '에이드', '스콘', '휘낭시에', '크로플', '브런치'],
  hotel: ['호텔', '객실', '체크인', '체크아웃', '조식', '어메니티', '룸컨디션', '수영장', '라운지', '스위트', '리조트', '숙소', '호캉스'],
  travel: ['여행', '관광', '일정', '코스', '명소', '바다', '산', '전망', '투어', '드라이브', '공항', '렌트카'],
  product: ['제품', '리뷰', '언박싱', '구매', '사용', '배송', '패키지', '성분', '사이즈', '착용', '가성비', '기능'],
};
const CAT_LABEL = { restaurant: '맛집', cafe: '카페', hotel: '호텔', travel: '여행', product: '제품 리뷰', other: '기타' };

function sentences(text) {
  return String(text).split(/(?<=[.!?~])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length >= 6 && s.length <= 140);
}

function topCategory(text) {
  const scores = {};
  for (const [k, words] of Object.entries(CAT_WORDS)) scores[k] = words.reduce((s, w) => s + (text.split(w).length - 1), 0);
  const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : 'other';
}

export function extractMenus(text) {
  const menus = [];
  const re = /([가-힣A-Za-z][가-힣A-Za-z0-9 &()'+\-·]{1,24}?)\s*[:：\-]?\s*(\d{1,3}(?:,\d{3})+|\d{3,6})\s*원/g;
  let m;
  while ((m = re.exec(text))) {
    let name = m[1].trim();
    // "대표 메뉴인 트러플 크림 파스타" → "트러플 크림 파스타": 조사로 끝나는 앞부분 제거
    const words = name.split(/\s+/);
    let cut = 0;
    words.forEach((w, i) => { if (/(인|은|는|로|으로|를|을|이고|이며|가|이|에|와|과|도)$/.test(w) && i < words.length - 1) cut = i + 1; });
    name = words.slice(cut).join(' ').replace(/^(가격|메뉴|그리고|총|및)\s*/, '').replace(/[,·]+$/, '').trim();
    if (name.length < 2 || /가격|합계|총액|원$/.test(name)) continue;
    const price = `${m[2]}원`;
    if (!menus.some((x) => x.name === name)) menus.push({ name, price, note: '' });
    if (menus.length >= 12) break;
  }
  return menus;
}

function findRegion(text, places, title) {
  const addr = places?.find((p) => p.address)?.address;
  // 동네 이름(성수, 연남 등)이 제목/본문에 있으면 우선 사용
  const inTitle = REGIONS.filter((r) => (title || '').includes(r)).sort((a, b) => b.length - a.length)[0];
  if (addr) {
    const parts = addr.split(/\s+/);
    return { region: inTitle || parts.slice(0, 2).join(' '), address: addr };
  }
  const addrMatch = text.match(/((?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)[가-힣]*\s+[가-힣]+[시군구]\s+[^\n,]{2,30}?(?:로|길)\s?\d+[^\n,]{0,15})/);
  const counts = REGIONS.map((r) => [r, text.split(r).length - 1]).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  return { region: counts[0]?.[0] || null, address: addrMatch ? addrMatch[1].trim() : null };
}

function guessPlaceName(raw) {
  if (raw.places?.[0]?.name) return raw.places[0].name;
  const t = raw.title || '';
  const br = t.match(/\[([^\]]+)\]/);
  const cleaned = t.replace(/\[[^\]]*\]/g, ' ').replace(/(내돈내산|솔직후기|후기|리뷰|방문기|추천|맛집|카페|호텔|여행)/g, ' ').replace(/\s+/g, ' ').trim();
  const words = cleaned.split(' ').filter((w) => w.length >= 2 && !REGIONS.includes(w));
  if (words.length) return words.slice(0, 2).join(' ');
  return br ? br[1] : null;
}

function pickSentences(ss, patterns, max = 4) {
  const out = [];
  for (const s of ss) {
    if (patterns.some((p) => p.test(s)) && !out.includes(s)) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

export function ruleAnalyzeBlog(raw) {
  const text = `${raw.title}\n${raw.text}`;
  const ss = sentences(raw.text);
  const category = topCategory(text);
  const { region, address } = findRegion(text, raw.places, raw.title);
  const menus = extractMenus(raw.text);
  const sponsorPatterns = /(협찬|제공받아|제공 받아|원고료|소정의|광고|업체로부터|지원받아|체험단)/;
  const sponsorSentence = ss.find((s) => sponsorPatterns.test(s));
  const selfPaid = /(내돈내산|내 돈 내 산|직접 결제|직접 구매)/.test(text);
  const taste = pickSentences(ss, [/맛있|고소|부드럽|바삭|촉촉|진하|담백|쫄깃|달달|상큼|풍미|육즙|식감/]);
  const pros = pickSentences(ss, [/좋았|만족|친절|깔끔|추천|편했|넓|예뻤|예쁘|분위기/]);
  const cons = pickSentences(ss, [/아쉬|별로|불편|비싸|좁|시끄|오래 걸|기다려|웨이팅/], 3);
  const interior = pickSentences(ss, [/인테리어|분위기|공간|조명|좌석|창가|뷰|룸|테이블/], 3);
  const recommend = [];
  for (const s of ss) {
    const m = s.match(/(데이트|기념일|가족|부모님|친구|혼밥|모임|회식|아이|커플|생일|상견례|소개팅|비즈니스)/g);
    if (m && /추천|좋|딱|괜찮/.test(s)) for (const x of m) if (!recommend.includes(x)) recommend.push(x);
  }
  const purpose = pickSentences(ss, [/방문했|다녀왔|찾았|가봤|예약해서|기념으로|생일이라|약속이/], 1)[0] || null;
  const conclusion = ss.slice(-6).reverse().find((s) => /추천|재방문|또 가|다음에|만족|좋았/.test(s)) || null;
  const freq = {};
  for (const w of text.match(/[가-힣]{2,6}/g) || []) {
    if (/^(그리고|그래서|정말|너무|진짜|이렇게|저는|제가|있어요|있었어요|했어요|합니다|입니다|같아요|있는|하는|에서|으로|까지|이번|오늘|다시|함께|위치)$/.test(w)) continue;
    freq[w] = (freq[w] || 0) + 1;
  }
  const keywords = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([w]) => w);
  const highlights = [...menus.slice(0, 2).map((m) => `${m.name} ${m.price}`), ...interior.slice(0, 1), ...taste.slice(0, 2)].slice(0, 5);
  return {
    title: raw.title || null,
    category,
    categoryLabel: CAT_LABEL[category],
    blogCategory: raw.category || null,
    placeName: guessPlaceName(raw),
    region,
    address,
    visitPurpose: purpose,
    menus,
    features: pros.slice(0, 4),
    interior: interior.join(' ') || null,
    tasteImpressions: taste,
    pros,
    cons,
    recommendedFor: recommend.slice(0, 5),
    conclusion,
    keywords: [...new Set([...(raw.tags || []), ...keywords])].slice(0, 12),
    sponsorship: {
      status: sponsorSentence ? 'sponsored' : selfPaid ? 'self_paid' : 'unknown',
      evidence: sponsorSentence || (selfPaid ? '본문에 "내돈내산" 표현' : null),
    },
    highlights,
    evidence: [...taste, ...pros].slice(0, 6),
    analyzedBy: 'rules',
    notes: ['AI 미연결 상태의 규칙 기반 추출이라 정확도가 낮을 수 있어요. 결과를 확인하고 수정해 주세요.'],
  };
}

const CAT_NOUN = { restaurant: '맛집', cafe: '카페', hotel: '호텔', travel: '여행지', product: '아이템', other: '곳' };

/** 규칙 기반 후킹 문구 5개 — 블로그에서 확인된 사실만 조합 */
export function ruleHooks(b) {
  const noun = CAT_NOUN[b.category] || '곳';
  const region = b.region ? b.region.split(' ').slice(-1)[0] : null;
  const menu = b.menus?.[0]?.name;
  const rec = b.recommendedFor?.[0];
  const cands = [];
  // 광고 문구('~한 곳') 말고 말 걸듯 자연스럽게
  if (region) cands.push(`${region}에서 ${noun} 찾고 있다면`);
  if (rec) cands.push(`${rec}엔 여기 어때요?`);
  if (menu) cands.push(`${menu} 좋아하면 저장해요`);
  if (b.interior) cands.push('여기 분위기 좀 보세요');
  if (region) cands.push(`${region} ${noun} 다녀왔어요`);
  cands.push(`${rec || '데이트'} 장소 고민 중이죠?`);
  cands.push(`분위기 좋은 ${noun} 찾았어요`);
  const out = [];
  for (const c of cands) if (!out.includes(c) && !containsBanned(c) && c.length <= 20) out.push(c);
  return out.slice(0, 5).map((text, i) => ({ text, reason: i === 0 ? '블로그에서 확인된 지역/특징 기반' : '블로그 내용 기반 대안', basis: [b.region, menu, rec].filter(Boolean).join(', ') || '블로그 전반' }));
}

/** 문장을 자막용으로 짧게 (최대 2줄, 줄당 ~16자) */
export function shortenForCaption(s, maxLen = 30) {
  let t = String(s || '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[ㅋㅎㅠㅜ]{2,}/g, '')
    .replace(/(정말|진짜|너무너무|완전)\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  t = t.replace(/(습니다|었습니다|했습니다)\.?$/, (m) => (m.includes('었') ? '었어요' : m.includes('했') ? '했어요' : '어요'));
  t = t.replace(/[.!~]+$/, '');
  if (t.length > maxLen) {
    // 연결어미 기준으로 절을 나눠, 길이 제한 안에 들어오는 가장 짧은(8자 이상) 뒷부분 사용
    const clauses = t.split(/(?<=(?:이라|라서|해서|는데|지만|어서|아서|니까|면서))\s+/);
    for (let k = clauses.length - 1; k >= 0; k--) {
      const suf = clauses.slice(k).join(' ');
      if (suf.length > maxLen) break;
      if (suf.length >= 8) { t = suf; break; }
    }
  }
  if (t.length > maxLen) {
    const cut = t.slice(0, maxLen);
    const sp = cut.lastIndexOf(' ');
    t = sp > maxLen * 0.5 ? cut.slice(0, sp) : cut;
  }
  return t;
}

export function wrapCaption(text, perLine = 16) {
  const t = String(text || '').trim();
  if (t.includes('\n')) return t.split('\n').slice(0, 2);
  if (t.length <= perLine) return [t];
  const words = t.split(' ');
  if (words.length === 1) return [t.slice(0, perLine), t.slice(perLine, perLine * 2)].filter(Boolean);
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
    const score = Math.abs(a.length - b.length) + (Math.max(a.length, b.length) > perLine + 2 ? 50 : 0);
    if (!best || score < best.score) best = { score, lines: [a, b] };
  }
  return best.lines;
}

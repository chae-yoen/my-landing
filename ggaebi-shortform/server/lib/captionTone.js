// 자막 말투 점검: AI가 쓴 티 나는 딱딱한 자막(광고 카피·설명문·번역투)을 규칙으로 찾아내고,
// 규칙 기반 자막을 조금 더 말하듯 다듬는 도우미

// AI·광고 문구에서 자주 나오는 표현 → 사람이 쓴 숏폼 자막에는 거의 안 나옴
const AI_PHRASES = [
  [/제공(합니다|해요|하는|돼요|됩니다)/, "'~를 제공해요' 같은 안내문 말투"],
  [/(경험|체험)(할 수 있|하실 수|해 ?보세요)/, "'~를 경험할 수 있는' 같은 광고 말투"],
  [/느낄 수 있/, "'~를 느낄 수 있는' 같은 설명문 말투"],
  [/즐길 수 있/, "'~를 즐길 수 있는' 같은 설명문 말투"],
  [/선사/, "'선사하는' 같은 광고 단어"],
  [/돋보이/, "'돋보이는' 같은 광고 단어"],
  [/어우러/, "'어우러진' 같은 광고 단어"],
  [/조화/, "'~의 조화' 같은 광고 단어"],
  [/특별한 (경험|시간|순간|하루|추억)/, "'특별한 경험' 같은 상투적인 표현"],
  [/완벽한/, "'완벽한' 같은 상투적인 표현"],
  [/만끽/, "'만끽' 같은 광고 단어"],
  [/자랑하는/, "'~를 자랑하는' 같은 광고 말투"],
  [/다채로운|다양하게 구성|다양한 (메뉴|구성|종류)/, "'다채로운·다양한 구성' 같은 설명문 표현"],
  [/사로잡/, "'사로잡는' 같은 광고 단어"],
  [/(감성|매력|풍미) ?가득(한)?$/, "'~가득한' 으로 끝나는 광고 카피"],
  [/매력적인|인상적인/, "'매력적인·인상적인' 같은 평가 단어"],
  [/품격|격조|정석/, "'품격·정석' 같은 광고 단어"],
  [/오감|눈과 입이/, "'오감·눈과 입이 즐거운' 같은 상투적인 표현"],
  [/(에|을|를) 통해|에 대한|하는 것은/, '번역투'],
  [/(습니다|입니다|합니다|십시오|하세요\.)$/, '안내 방송 같은 격식체'],
];

// 문장이 끝난 걸로 볼 수 있는 어미·부호 (이걸로 끝나면 '명사로 끝나는 카피'가 아님)
const PREDICATE_END = /(요|죠|다|네|까|지|데|걸|래|군|듯|ㅋ|ㅎ|[?!~…]|\.{2,})$/;
// 꾸미는 말(~한/~운/~는/~인/~된/~적인/~스러운) 뒤에 명사 하나로 끝나는 꼴: '아늑한 공간', '고급스러운 인테리어'
const MODIFIER_NOUN_END = /(한|운|는|인|된|진|난|은|던)\s+[가-힣A-Za-z]+$/;

/** 자막 한 개(1~2줄)에서 딱딱한 말투 문제를 찾아 이유 목록으로 돌려줌 (없으면 빈 배열) */
export function captionToneIssues(lines) {
  const text = (Array.isArray(lines) ? lines : [lines]).map((l) => String(l || '').trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
  if (!text) return [];
  const issues = [];
  for (const [re, why] of AI_PHRASES) if (re.test(text)) issues.push(why);
  const last = text.split(' ').pop();
  if (MODIFIER_NOUN_END.test(text) && !PREDICATE_END.test(last)) issues.push("'~한 공간'처럼 명사로 끝나는 광고 카피");
  return [...new Set(issues)];
}

// 끝맺음 종류: 같은 종류가 줄줄이 이어지면 기계적으로 들림 (예: ~아요/~어요/~해요는 모두 '평범한 ~요')
const ENDING_KINDS = [
  [/더라고요$/, '더라고요'], [/거든요$/, '거든요'], [/잖아요$/, '잖아요'], [/네요$/, '네요'], [/[죠지]요?$/, '죠'],
  [/세요$/, '세요'], [/(는데|던데|인데)요?$/, '는데요'], [/(나|까)요?$/, '질문'], [/요$/, '요'],
  [/다$/, '다'],
];

/** 자막 끝맺음 종류 — 같은 어미가 줄줄이 반복되는지 볼 때 사용 (물음표는 '질문'으로 따로) */
export function captionEnding(lines) {
  const raw = (Array.isArray(lines) ? lines.join(' ') : String(lines || '')).trim();
  if (/\?$/.test(raw)) return '질문';
  if (/(\.{2,}|…)$/.test(raw)) return '말줄임';
  const t = raw.replace(/[\s.!~]+$/, '');
  for (const [re, kind] of ENDING_KINDS) if (re.test(t)) return kind;
  // '~라면', '~해서', '~하고' 같은 이어지는 말은 끝맺음이 아니라서 반복 검사에서 뺌
  if (/(면|서|고|며|게|듯|도|니까|지만)$/.test(t)) return '';
  return /[가-힣]$/.test(t) ? '명사' : '';
}

/** 같은 어미가 3개 이상 연속으로 나오는 자막의 위치(0부터) 목록 */
export function repeatedEndings(captionList) {
  const ends = captionList.map((c) => captionEnding(c));
  const out = new Set();
  for (let i = 2; i < ends.length; i++) {
    if (ends[i] && ends[i] === ends[i - 1] && ends[i] === ends[i - 2]) out.add(i);
  }
  return [...out];
}

function hasBatchim(ch) {
  const c = ch.charCodeAt(0);
  if (c < 0xac00 || c > 0xd7a3) return false;
  return (c - 0xac00) % 28 !== 0;
}

/** 규칙 기반 자막용: '아늑한 공간'처럼 명사로 끝나는 문구를 '아늑한 공간이에요'처럼 말하듯 바꿈 */
export function naturalizeCaption(text) {
  const t = String(text || '').trim();
  if (!t || t.includes('\n')) return t;
  const last = t.split(' ').pop();
  if (!MODIFIER_NOUN_END.test(t) || PREDICATE_END.test(last)) return t;
  const ch = last.slice(-1);
  if (!/[가-힣]/.test(ch)) return t;
  return `${t}${hasBatchim(ch) ? '이에요' : '예요'}`;
}

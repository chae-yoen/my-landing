// Claude API 연동: 블로그 분석, 사진 분석, 스크린샷 글자 인식, 영상 기획(스토리보드·후킹·자막), 장면 재생성, 게시글 생성, 참고 영상 스타일 분석
// API 키는 서버에만 저장되며 프론트엔드로 전달되지 않는다.
import Anthropic from '@anthropic-ai/sdk';
import { expandVideoShots } from './videoShots.js';
import fs from 'node:fs';
import { getSecret, getSettings } from './config.js';
import { analysisJpeg } from './media.js';
import { containsBanned } from './ruleAnalysis.js';
import { captionToneIssues, repeatedEndings } from './captionTone.js';
import { recordUsage } from './usage.js';
import { VIDEO_STYLES } from './styles.js';
import { COVER_DESIGNS } from '../../shared/cover.js';

// 가격 (USD / 100만 토큰) — 2026-11 기준 Anthropic 공식 가격. 변경될 수 있음.
export const MODEL_PRICES = {
  'claude-opus-5-5': { in: 4, out: 20, label: 'Claude Opus 5.5 (기본, 최고 품질)' },
  'claude-sonnet-5-5': { in: 2, out: 10, label: 'Claude Sonnet 5.5 (빠르고 저렴)' },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, label: 'Claude Haiku 5.5 (가장 저렴)' },
};

export function aiAvailable() {
  return !!getSecret('ANTHROPIC_API_KEY');
}

let cachedClient = null;
let cachedKey = null;
function client() {
  const key = getSecret('ANTHROPIC_API_KEY');
  if (!key) throw Object.assign(new Error('Claude API 키가 설정되지 않았어요. 환경 설정에서 키를 입력하면 AI 분석을 사용할 수 있어요.'), { code: 'NO_KEY' });
  if (!cachedClient || cachedKey !== key) {
    cachedClient = new Anthropic({ apiKey: key, baseURL: process.env.GGAEBI_ANTHROPIC_BASE_URL || undefined, timeout: 180000, maxRetries: 2 });
    cachedKey = key;
  }
  return cachedClient;
}

// ---- JSON 스키마 도우미 (structured outputs: 모든 속성 required, additionalProperties false) ----
const S = { type: 'string' };
const SN = { type: ['string', 'null'] };
const N = { type: 'number' };
const I = { type: 'integer' };
const B = { type: 'boolean' };
const arr = (items) => ({ type: 'array', items });
const obj = (props) => ({ type: 'object', properties: props, required: Object.keys(props), additionalProperties: false });
const en = (values) => ({ type: 'string', enum: values });

/** 최대 limit개씩 동시에 실행 (AI 요청을 한 번에 너무 많이 보내지 않게) — 결과 순서는 입력 순서 그대로 */
export async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) { const i = next++; out[i] = await fn(list[i], i); }
  }));
  return out;
}
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

const usageLog = [];
export function recentUsage() {
  return usageLog.slice(-50);
}

const TRUTH_RULES = `당신은 네이버 블로거의 숏폼 영상 제작을 돕는 전문 영상 기획자이자 카피라이터입니다.
반드시 지킬 원칙:
- 블로그 본문에 실제로 적힌 사실과 감상만 사용합니다. 블로그에 없는 메뉴, 가격, 맛 평가, 서비스 평가, 방문 경험, 수상 이력, 웨이팅 정보를 절대 지어내지 않습니다.
- 확인되지 않는 정보는 null 또는 빈 배열로 둡니다.
- "무조건 가야 하는 곳", "1등", "역대급", "인생 최고", "웨이팅 필수", "현지인만 아는 숨은 맛집" 같은 근거 없는 과장 표현을 쓰지 않습니다.
- 자연스럽고 담백한 한국어 구어체를 사용합니다. 광고 문구처럼 쓰지 않습니다.`;

// 제품 리뷰 영상일 때: 위의 맛집 예시 대신 이 규칙을 따름
export const PRODUCT_RULES = `[제품 리뷰 영상 — 이 규칙이 다른 곳의 맛집·가게 예시보다 우선해요]
이 영상은 가게가 아니라 '제품' 리뷰예요. 다른 규칙에 나온 말을 이렇게 바꿔 읽으세요:
· 메뉴(menus) → 제품·옵션(모델·색상·용량·구성)과 가격 · menuMatch → 사진에 확실히 보이는 제품·옵션 이름
· 맛·음식 → 사용감·성능·디자인·마감·향·발림성 같은 실제 사용 경험 · 매장·가게 → 제품·브랜드 · 방문 → 써 봄·언박싱
- 이야기 흐름 예: 후킹(고민·궁금증) → 제품 전체·패키지 → 핵심 특징 2~4개(각 특징은 그 부분이 보이는 사진과 1:1로) → 실제 사용 장면 → 솔직한 아쉬운 점(자료에 있으면) → 가격·추천 대상 → 마무리.
- 사진 매칭: 버튼·포트·텍스처·발색·성분표·사이즈처럼 특정 부분 이야기는 그 부분이 보이는 사진에만. 패키지 사진에 사용감 이야기 금지, 사용 전 사진에 '써 보니' 결과 이야기 금지.
- 스펙·숫자(용량·무게·배터리·크기·성분·가격)는 조사 내용·메모에 있는 것만, 숫자 그대로. 사진 속 글자로 확인한 것도 괜찮아요.
- 효능 과장 금지(표시·광고 관련 법): '치료', '완치', '재생', '100% 효과', '살이 빠져요', '부작용 없음', '의사 추천' 같은 의학적·보장 표현 금지. 효과는 '저는 ~하게 느껴졌어요'처럼 본인 사용감으로만.
- 다른 브랜드 깎아내리기·'○○보다 낫다' 단정 금지. 사용자 메모에 직접 비교한 경험이 있을 때만 '저는 ~가 더 편했어요' 정도로.
- 아직 안 써 본 기능을 써 본 것처럼 말하지 않기(메모·사진에 근거가 있을 때만 사용 경험).
- motion: 제품 디테일·텍스처는 focusZoom/zoomIn, 언박싱은 순서대로, 사용 장면 동영상은 움직임 그대로 살리기.
- cover: 제품이 가장 크고 선명하게 나온 사진. infoCard: 제품명·옵션·가격(자료에 있는 것만). outro.cta 예: '궁금한 점은 댓글로', '저장해 두고 비교해 보세요'.`;

/** 제품 리뷰면 제품 규칙을 붙임 */
export function domainBlock(blog) {
  return blog?.category === 'product' || blog?.webKind === 'product' ? `\n${PRODUCT_RULES}\n` : '';
}
const PRODUCT_TRUTH = `
- (제품 리뷰) 자료에 없는 스펙·성분·효능·인증·수상·판매량·가격을 지어내지 않습니다. 의학적 효능이나 효과 보장 표현을 쓰지 않습니다.`;
function systemFor(blog) {
  return domainBlock(blog) ? TRUTH_RULES + PRODUCT_TRUTH : TRUTH_RULES;
}

// 자막·후킹·내레이션 말투 규칙 — 사람이 말하듯 자연스럽게
export const CAPTION_VOICE = `[자막 말투 — 아주 중요]
목표: 보는 사람이 'AI가 쓴 자막'이라고 전혀 못 느끼게. 직접 다녀온(써 본) 사람이 폰으로 찍고 편집하면서 센스 있게 툭툭 던지는 자막이에요.
- 말투는 아래 '블로거 말투 참고 문장'을 따르세요(존댓말/반말, 어미 습관, 감탄 표현). 참고 문장이 없으면 친근한 해요체.
- 설명하지 말고 반응하세요. 화면에 보이는 걸 이름 붙이는 게 아니라, 그걸 보고 나오는 말이에요.
  ✗ '크림 파스타' → ○ '소스 농도 보이세요?'
  ✗ '넓은 창가 좌석' → ○ '창가 자리 노리세요'
  ✗ '깔끔한 패키지' → ○ '포장부터 기분 좋아요'
- 구체적인 디테일 하나만 콕 집어요. 숫자, 감각어(바삭·꾸덕·쫀득·사르르·묵직·폭신), 비교('생각보다', '사진보다 실물이')가 있으면 사람 같아요.
- 자막끼리 이야기처럼 이어지게 하세요. 가끔 앞 자막을 받는 말('근데', '심지어', '그리고 이거'), 반전('근데 반전은'), 혼잣말('이거 뭐야..'), 말 걸기('이거 보이세요?')를 섞어요. 매 장면 X, 영상 전체에 몇 번만.
- 두 줄이면 첫 줄은 궁금증, 둘째 줄은 답으로 써 보세요. 예: '가격 보고 놀랐어요 / 이게 13,000원'
- 끝맺음을 다양하게: ~요, ~더라고요, ~거든요, ~잖아요, ~네요, ~죠?, 질문, 말줄임('한 입 먹고..'), 짧게 끊는 감탄('겉바속촉 그 자체'). 같은 어미를 3장면 연속 쓰지 마세요.
- 한 자막 = 한 호흡. 줄당 8~16자. 읽자마자 이해되게 짧게.
- 장면별 예시 (블로그·메모에 그런 내용이 있을 때만 그런 말을 써요):
  · 후킹: '여기 아는 사람만 와요' ✗(근거 없음) / '성수에서 조용히 밥 먹고 싶다면' ○ / '사기 전에 이것만 보세요' ○
  · 메뉴·제품 디테일: '두께 실화예요?' ○ / '버튼 누르는 손맛이 있어요' ○ / '풍미 가득한 스테이크' ✗
  · 분위기: '조명 때문에 사진이 그냥 잘 나와요' ○ / '따뜻한 조명의 아늑한 공간' ✗
  · 가격: '이게 24,000원이에요' ○ / '합리적인 가격대' ✗
  · 마무리: '기념일엔 여기 다시 올래요' ○ / '특별한 하루를 원한다면 추천' ✗
- 절대 쓰지 마세요(AI·광고 티가 나요): 명사로 끝나는 카피('~한 공간', '~한 인테리어', '~의 조화', '~의 정석'), '~를 제공해요', '~를 경험할 수 있는', '~를 느낄 수 있는', '선사하는', '돋보이는', '어우러진', '완벽한', '특별한 경험', '만끽', '다채로운', '매력적인', '인상적인', '오감', 번역투('~를 통해', '~에 대한'), 안내 방송 같은 '~습니다'.
- '진짜·완전·너무' 같은 강조어는 영상 전체에서 2번 이하. 유행어·밈은 블로거 말투에 있을 때만, 과하지 않게. 이모지·해시태그 금지(영상에 안 보여요).
- 반응·감상은 블로그(메모)에 있는 감상이나 사진에 실제로 보이는 것에서만 꺼내요. 없는 맛·효과·서비스 평가를 지어내지 마세요. 감상이 없으면 보이는 걸 짚는 말('치즈 늘어나는 거 보세요')로.
- 다 쓴 뒤 자막만 처음부터 끝까지 이어서 읽어 보세요. 광고 문구·설명문 같거나, 비슷한 구조·어미가 반복되면 고쳐서 최종본만 내 주세요.`;

// 내레이션(목소리로 읽는 대본) 말투 — AI가 쓴 티 나는 설명문 말고, 사람이 폰 들고 찍으면서 말하는 느낌
export const NARRATION_VOICE = `[내레이션 대본 말투 — 가장 중요]
목표: 듣는 사람이 'AI가 쓴 대본'이라고 전혀 못 느끼게. 직접 다녀온 사람이 영상 찍어 올리면서 친구한테 얘기하듯 말하는 대본이에요.
- 글이 아니라 '말'이에요. 소리 내서 읽었을 때 입에 붙어야 해요. 완벽한 문장보다 실제로 말하는 리듬이 중요해요.
- 말 붙이는 표현을 자연스럽게 섞어요: '근데', '아 그리고', '일단', '솔직히', '여기서 포인트는', '그래서', '근데 진짜'. (매 문장 X, 대본 전체에 몇 번)
- 반응을 넣어요: 화면에 보이는 걸 설명하지 말고 그걸 보고 하는 말로. '이건 파스타예요' ✗ → '이 소스 색 좀 보세요' ○
- 문장 길이를 섞어요: 아주 짧은 말('와, 이거요.') 다음에 조금 긴 말. 모든 문장이 비슷한 길이·구조면 기계 같아요.
- 어미를 다양하게: ~더라고요, ~거든요, ~잖아요, ~네요, ~죠?, ~는데요, 짧은 감탄, 혼잣말 같은 질문. 같은 어미 연속 두 번까지만.
- 앞 문장과 이어지게 말해요. 구간마다 따로 노는 문장 말고, 처음부터 끝까지 한 사람이 쭉 얘기하는 흐름(들어감 → 먹음/구경함 → 정리 한마디).
- 첫 문장은 인사('안녕하세요')나 가게 소개 말고 바로 본론·반응으로. 마지막 문장은 광고 문구 말고 진짜 사람이 하는 마무리('저는 여기 또 갈 것 같아요', '성수 가면 한 번 들러 보세요').
- 구체적으로: '맛있어요' 대신 무엇이 어떻게 좋았는지(소스가 꾸덕해서, 고기가 두꺼워서, 창가 자리 햇빛이). 단, 자료(블로그·조사 내용·메모·사진)에 있는 것만.
- 쓰면 안 되는 AI 말투(이런 게 하나라도 있으면 다시 쓰세요): '~를 느낄 수 있어요', '~가 돋보여요', '~를 선사해요', '완벽한 조화', '풍미 가득한', '입안 가득 퍼지는', '특별한 경험', '~의 매력', '감성 가득', '오감을 만족', '눈과 입이 즐거운', '놓치지 마세요', '강력 추천합니다', '꼭 한번 방문해 보세요', '~하는 곳이에요'로 끝나는 소개문, 형용사 세 개 나열, '여기는 ~한 곳으로'.
- 나쁜 예 → 좋은 예
  · '고급스러운 분위기와 섬세한 플레이팅이 돋보이는 곳이에요' → '들어가자마자 조명이 분위기 있더라고요'
  · '풍미 가득한 트러플 파스타를 맛볼 수 있어요' → '트러플 파스타, 사실 이거 먹으러 왔어요. 향이 확 올라와요'
  · '데이트 코스로 강력 추천합니다!' → '데이트로 오면 진짜 좋을 것 같아요'
- 목소리로 읽혀요: 이모지·ㅋㅋ·괄호·영어 약어·특수기호 금지. 쉼표로 숨 쉬는 자리를 만들어 주세요. '진짜·완전·너무'는 대본 전체에서 두 번 이하.`;

// 가게 이름으로 인터넷에서 찾은 정보일 때의 말투 규칙
// first(기본): 사용자가 직접 다녀온 것처럼 1인칭 / relay: 남의 후기는 전하는 말투
export function webSourceRule(mode = 'first', kind = 'place') {
  if (kind === 'product') return productSourceRule(mode);
  const common = `- '확인 못 한 것'이나 확신이 낮은 정보는 쓰지 마세요. 가격·영업시간은 바뀌었을 수 있으니 꼭 필요할 때만.
- 조사 내용·사용자 메모·사진에 없는 맛·서비스 평가를 새로 지어내지 마세요. 사용자 메모가 조사 내용과 다르면 메모가 맞아요.
- '블로그에서 확인하세요' 같은 블로그 언급은 하지 마세요.`;
  if (mode === 'relay') {
    return `[정보 출처와 말투 — 아주 중요]
이 가게 정보는 블로거가 직접 쓴 글이 아니라, AI가 인터넷(지도·공식 정보·방문자 후기 등)에서 찾아 정리한 거예요.
- 메뉴·가격·위치·매장 특징처럼 확인된 사실은 소개하듯 말해도 돼요.
- 다른 방문자 후기에서 나온 평가(맛, 친절, 분위기 평)는 '~래요', '~로 유명해요', '후기가 많아요'처럼 전하는 말투로.
- 사진·영상에 실제로 보이는 것은 직접 보여주듯 말해도 돼요 (예: '이 비주얼 보이세요?').
- userNotes(사용자 메모)에 적힌 경험·감상만 '내가 해봤다'는 1인칭으로 써요.
${common}`;
  }
  return `[정보 출처와 말투 — 아주 중요]
이 가게 정보는 AI가 인터넷(지도·공식 정보·방문자 후기 등)에서 찾아 정리했고, 사용자는 이 가게에 직접 다녀와서 사진·영상을 찍었어요.
- 자막·내레이션은 사용자가 직접 다녀와서 경험한 것처럼 1인칭 구어체로 써요 (예: '소스가 진짜 꾸덕하더라고요', '창가 자리가 제일 좋았어요', '여기 주차도 돼요').
- '~래요', '~로 유명해요', '후기가 많아요' 같은 남의 말 전하는 말투는 쓰지 마세요.
- userNotes(사용자 메모)의 경험·감상을 가장 먼저, 가장 비중 있게 써요.
${common}`;
}
export const WEB_SOURCE_RULE = webSourceRule('first');

function productSourceRule(mode) {
  const common = `- '확인 못 한 것'이나 확신이 낮은 정보는 쓰지 마세요. 가격은 판매처·시기마다 다르니 꼭 필요할 때만 '제가 산 가격'이나 '정가' 정도로.
- 조사 내용·사용자 메모·사진에 없는 사용감·성능 평가를 새로 지어내지 마세요. 사용자 메모가 조사 내용과 다르면 메모가 맞아요.
- '블로그에서 확인하세요' 같은 블로그 언급은 하지 마세요.`;
  if (mode === 'relay') {
    return `[정보 출처와 말투 — 아주 중요]
이 제품 정보는 AI가 인터넷(공식 상세 정보·스펙·사용 후기 등)에서 찾아 정리한 거예요.
- 스펙·구성·가격처럼 확인된 사실은 소개하듯 말해도 돼요.
- 다른 사용자 후기에서 나온 평가는 '~래요', '후기가 많아요'처럼 전하는 말투로.
- 사진·영상에 실제로 보이는 것은 직접 보여주듯 말해도 돼요 (예: '이 발색 보이세요?').
- userNotes(사용자 메모)에 적힌 경험·감상만 '내가 써 봤다'는 1인칭으로 써요.
${common}`;
  }
  return `[정보 출처와 말투 — 아주 중요]
이 제품 정보는 AI가 인터넷(공식 상세 정보·스펙·사용 후기 등)에서 찾아 정리했고, 사용자는 이 제품을 직접 사서(또는 받아서) 써 보고 사진·영상을 찍었어요.
- 자막·내레이션은 사용자가 직접 써 본 것처럼 1인칭 구어체로 써요 (예: '생각보다 엄청 가볍더라고요', '버튼 누르는 느낌이 좋아요', '이 색 실물이 더 예뻐요').
- '~래요', '후기가 많아요' 같은 남의 말 전하는 말투는 쓰지 마세요.
- userNotes(사용자 메모)의 경험·감상을 가장 먼저, 가장 비중 있게 써요. 메모·사진에 근거 없는 '써 보니 효과가 ~' 같은 결과는 쓰지 마세요.
${common}`;
}

function toneBlock(toneSamples, blog) {
  const web = blog?.sourceKind === 'web' ? `\n${webSourceRule(blog.voiceMode, blog.webKind)}\n` : '';
  const label = blog?.sourceKind === 'web' ? '사용자 메모' : '블로그 원문';
  return domainBlock(blog) + web + (toneSamples?.length ? `\n[블로거 말투 참고 문장 — ${label}]\n${toneSamples.map((t) => `- ${t}`).join('\n')}\n` : '');
}

// 스트리밍 호출 + (Opus/Sonnet 5.5) 서버 측 대체 모델 + 비용 기록
async function sendMessage(params, purpose) {
  const c = client();
  const model = params.model;
  const started = Date.now();
  let res;
  // Opus 5.5 / Sonnet 5.5: 안전 분류기가 요청을 거절하면 서버 측에서 다른 모델로 자동 재시도 (server-side fallback)
  const useFallback = model === 'claude-opus-5-5' || model === 'claude-sonnet-5-5';
  try {
    if (useFallback) {
      res = await c.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }).finalMessage();
    } else {
      res = await c.messages.stream(params).finalMessage();
    }
  } catch (e) {
    if (useFallback && e instanceof Anthropic.BadRequestError && /fallback/i.test(e.message)) {
      try { res = await c.messages.stream(params).finalMessage(); } catch (e2) { throw translateError(e2); }
    } else {
      throw translateError(e);
    }
  }
  const price = MODEL_PRICES[model] || MODEL_PRICES['claude-opus-5-5'];
  const u = res.usage || {};
  // 웹 검색은 1,000회당 $10 (검색 1번 = $0.01)
  const searches = u.server_tool_use?.web_search_requests || 0;
  const cost = ((u.input_tokens || 0) * price.in + (u.output_tokens || 0) * price.out + (u.cache_read_input_tokens || 0) * price.in * 0.1 + (u.cache_creation_input_tokens || 0) * price.in * 1.25) / 1e6 + searches * 0.01;
  usageLog.push({ at: new Date().toISOString(), purpose, model: res.model || model, inputTokens: u.input_tokens, outputTokens: u.output_tokens, webSearches: searches || undefined, costUsd: +cost.toFixed(4), ms: Date.now() - started });
  recordUsage({ service: 'claude', purpose, model: res.model || model, inputTokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), outputTokens: u.output_tokens || 0, webSearches: searches || undefined, costUsd: cost });
  if (res.stop_reason === 'refusal') throw new Error('AI가 이 요청을 처리하지 않았어요 (안전 정책). 내용을 확인하거나 규칙 기반 분석을 사용해 주세요.');
  return { res, cost };
}

async function callJson({ system, content, schema, maxTokens = 16000, effort, purpose }) {
  const settings = getSettings();
  const model = settings.claudeModel || 'claude-opus-5-5';
  const params = {
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content }],
    output_config: { format: { type: 'json_schema', schema }, effort: effort || settings.claudeEffort || 'medium' },
  };
  const { res, cost } = await sendMessage(params, purpose);
  if (res.stop_reason === 'max_tokens') throw new Error('AI 응답이 너무 길어 중간에 잘렸어요. 사진 수를 줄이거나 다시 시도해 주세요.');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    return { data: JSON.parse(text), cost, model: res.model || model };
  } catch {
    throw new Error('AI 응답을 해석하지 못했어요. 다시 시도해 주세요.');
  }
}

function translateError(e) {
  if (e instanceof Anthropic.AuthenticationError) return Object.assign(new Error('Claude API 키가 올바르지 않아요. 환경 설정에서 키를 확인해 주세요.'), { code: 'BAD_KEY' });
  if (e instanceof Anthropic.PermissionDeniedError) return new Error('이 API 키로는 선택한 모델을 사용할 권한이 없어요. 환경 설정에서 다른 모델을 선택해 보세요.');
  if (e instanceof Anthropic.RateLimitError) return new Error('Claude API 사용량 한도에 걸렸어요. 잠시 후 다시 시도해 주세요.');
  if (e instanceof Anthropic.BadRequestError && /web[_ ]?(search|fetch)/i.test(e.message)) return Object.assign(new Error('이 Claude API 키로는 웹 검색을 쓸 수 없어요. Claude Console(platform.claude.com)의 조직 설정에서 웹 검색(Web search)을 허용해 주세요.'), { code: 'NO_WEB_SEARCH' });
  if (e instanceof Anthropic.BadRequestError) return new Error(`Claude API 요청 오류: ${e.message}`);
  if (e instanceof Anthropic.APIConnectionError) return new Error('Claude API에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.');
  if (e instanceof Anthropic.APIError) return new Error(`Claude API 오류 (${e.status}): ${e.message}`);
  return e;
}

/** 대략적인 비용 미리보기 (한국어 1자 ≈ 1토큰 보수적 추정, 이미지 1024px ≈ 1,400토큰) */
export function estimateCost({ textChars = 0, images = 0, outputTokens = 3000 }) {
  const model = getSettings().claudeModel || 'claude-opus-5-5';
  const p = MODEL_PRICES[model] || MODEL_PRICES['claude-opus-5-5'];
  const inTok = textChars * 1.0 + images * 1400 + 1500;
  return { model, inputTokens: Math.round(inTok), outputTokens, usd: +((inTok * p.in + outputTokens * p.out) / 1e6).toFixed(3) };
}

// ---------------- 블로그 분석 ----------------
const BLOG_SCHEMA = obj({
  title: SN,
  category: en(['restaurant', 'cafe', 'hotel', 'travel', 'product', 'other']),
  categoryLabel: S,
  placeName: SN,
  region: SN,
  address: SN,
  visitPurpose: SN,
  menus: arr(obj({ name: S, price: SN, note: SN })),
  features: arr(S),
  interior: SN,
  tasteImpressions: arr(S),
  pros: arr(S),
  cons: arr(S),
  recommendedFor: arr(S),
  conclusion: SN,
  keywords: arr(S),
  sponsorship: obj({ status: en(['sponsored', 'self_paid', 'unknown']), evidence: SN }),
  highlights: arr(S),
  evidence: arr(S),
  musicMood: arr(S),
});

export async function aiAnalyzeBlog(raw) {
  const body = [
    `제목: ${raw.title || '(없음)'}`,
    raw.category ? `블로그 카테고리: ${raw.category}` : '',
    raw.date ? `작성일: ${raw.date}` : '',
    raw.places?.length ? `지도 정보: ${raw.places.map((p) => `${p.name} / ${p.address}`).join('; ')}` : '',
    raw.tags?.length ? `태그: ${raw.tags.join(', ')}` : '',
    '본문:',
    raw.text.slice(0, 60000),
  ].filter(Boolean).join('\n');
  const web = raw.kind === 'place' || raw.kind === 'product';
  const intro = raw.kind === 'product'
    ? `아래는 AI가 인터넷에서 조사해 정리한 '제품' 정보예요(블로그 글이 아님). '## 내 메모'가 있으면 그 부분만 사용자 본인의 사용 경험이에요. 제품 리뷰 숏폼 영상 제작에 필요한 정보를 추출해 주세요.
- category: 반드시 product. categoryLabel: 제품 종류(예: '무선 이어폰', '선크림', '캠핑 의자')
- placeName: 정확한 제품 이름(브랜드 포함). region·address: null
- menus: 제품·옵션(모델·색상·용량·구성)과 가격 — 조사 내용에 나온 것만 (가격이 없으면 null, note에 언제·어디 가격인지)
- features: 핵심 스펙·특징 (숫자는 조사 내용 그대로)
- interior: 디자인·마감·패키지에 대한 사실 (없으면 null)
- visitPurpose: 사용자가 이 제품을 산·쓰는 이유 (메모에 있으면, 없으면 null)
- tasteImpressions/pros/cons: '내 메모'의 사용감을 먼저, 그다음 '사용 후기에서 많이 나온 말'을 짧게 요약${raw.voiceMode === 'relay' ? ". 후기에서 온 건 '후기: '로 시작" : " (영상에서 사용자 본인 경험처럼 말할 거라 '후기:' 같은 표시 없이 감상 문장으로)"}
- recommendedFor: 이런 사람에게 맞아요 (조사·메모 근거)
- '확인 못 한 것'에 있는 내용이나 확신도가 낮은 정보는 넣지 마세요. 효능·효과를 보장하는 표현은 빼고 사실만.
- sponsorship: 내 메모에 협찬·제공·체험단 언급이 있으면 sponsored, '내돈내산'·직접 구매 언급이 있으면 self_paid, 아니면 unknown`
    : web
    ? `아래는 AI가 인터넷에서 조사해 정리한 가게 정보예요(블로그 글이 아님). '## 내 메모'가 있으면 그 부분만 사용자 본인의 경험이에요. 숏폼 영상 제작에 필요한 정보를 추출해 주세요.
- category: 맛집=restaurant, 카페=cafe, 호텔/숙소=hotel, 여행=travel, 제품 리뷰=product
- menus: 조사 내용에 나온 메뉴와 가격만 (가격이 없으면 null)
- tasteImpressions/pros/cons: '내 메모'의 감상을 먼저, 그다음 '방문자 후기에서 많이 나온 말'을 짧게 요약${raw.voiceMode === 'relay' ? ". 후기에서 온 건 '후기: '로 시작" : " (영상에서 사용자 본인 경험처럼 말할 거라 '후기:' 같은 표시 없이 감상 문장으로)"}
- '확인 못 한 것'에 있는 내용이나 확신도가 낮은 정보는 넣지 마세요
- sponsorship: 내 메모에 협찬·제공 언급이 있으면 sponsored, '내돈내산' 등 직접 결제 언급이 있으면 self_paid, 아니면 unknown`
    : `아래 네이버 블로그 포스팅을 분석해 숏폼 영상 제작에 필요한 정보를 추출해 주세요.
- category: 맛집=restaurant, 카페=cafe, 호텔/숙소=hotel, 여행=travel, 제품 리뷰=product
- menus: 본문에 나온 메뉴와 가격만 (가격이 없으면 null)
- tasteImpressions/pros/cons: 블로거가 실제로 쓴 감상을 짧게 요약 (원문 의미 유지)
- sponsorship: 협찬·광고·원고료·제공 문구가 있으면 sponsored, '내돈내산' 등 직접 결제 언급이 있으면 self_paid, 판단 불가하면 unknown. evidence에 근거 문장 인용`;
  const { data, cost } = await callJson({
    purpose: 'blog-analysis',
    system: raw.kind === 'product' ? TRUTH_RULES + PRODUCT_TRUTH : TRUTH_RULES,
    schema: BLOG_SCHEMA,
    content: `${intro}
- highlights: 숏폼 영상에서 강조하면 좋을 핵심 포인트 3~6개 (본문 근거가 있는 것만)
- evidence: 위 판단의 근거가 된 본문 문장 원문 인용 3~8개
- musicMood: 어울리는 배경음악 분위기 키워드 2~4개
- keywords: 핵심 키워드 6~12개

${body}`,
  });
  const out = { ...data, ...(raw.kind === 'product' ? { category: 'product', region: null, address: null } : {}), analyzedBy: 'claude', aiCostUsd: +cost.toFixed(4), notes: [] };
  return web ? withWebSource(out, raw) : out;
}

export function placeSourceNote(mode, kind = 'place') {
  if (kind === 'product') {
    return mode === 'relay'
      ? '이 정보는 AI가 인터넷에서 찾은 제품 정보예요. 후기에서 온 평가는 전하는 말투로, userNotes만 1인칭 사용 경험으로 쓰세요.'
      : '이 정보는 AI가 인터넷에서 찾은 제품 정보이고, 사용자가 직접 써 봤어요. 사용자가 직접 써 본 것처럼 1인칭으로 쓰세요(userNotes 우선).';
  }
  return mode === 'relay'
    ? '이 정보는 AI가 인터넷에서 찾은 가게 정보예요. 후기에서 온 평가는 전하는 말투로, userNotes만 1인칭 경험으로 쓰세요.'
    : '이 정보는 AI가 인터넷에서 찾은 가게 정보이고, 사용자가 직접 다녀왔어요. 사용자가 직접 경험한 것처럼 1인칭으로 쓰세요(userNotes 우선).';
}

/** 인터넷 조사로 만든 정보에 출처 표시를 붙임 (기획·자막·내레이션 프롬프트가 이걸 보고 말투를 정함) */
export function withWebSource(blog, raw) {
  return {
    ...blog,
    ...(raw.kind === 'product' ? { category: 'product' } : {}),
    sourceKind: 'web',
    voiceMode: raw.voiceMode === 'relay' ? 'relay' : 'first',
    sourceNote: placeSourceNote(raw.voiceMode, raw.kind),
    webKind: raw.kind === 'product' ? 'product' : 'place',
    userNotes: raw.userNotes || null,
    placeName: blog.placeName || raw.research?.found?.name || null,
    address: blog.address || raw.research?.found?.address || null,
  };
}

// ---------------- 가게 이름·위치로 인터넷 조사 ----------------
const RESEARCH_SYSTEM = `당신은 꼼꼼한 한국 동네 가게 정보 리서처예요. 숏폼 영상의 자막·내레이션에 쓸 가게 정보를 인터넷에서 직접 찾아 정리해요.
원칙:
- web_search·web_fetch로 실제로 찾은 정보만 씁니다. 못 찾은 건 '확인 못 함'에 적고 절대 지어내지 않아요.
- 이름이 같은 다른 지점·다른 가게와 헷갈리지 않게, 사용자가 준 위치와 주소가 맞는지 꼭 확인해요. 후보가 여러 개면 그 사실을 적어요.
- 출처끼리 다르면 더 최근·공식 출처를 따르고 차이를 적어요. 가격·영업시간은 바뀔 수 있으니 언제 정보인지 같이 적어요.
- 방문자 후기는 여러 사람이 공통으로 말한 것만 '후기에서 많이 나온 말'로 요약해요. 한두 명의 극단적인 평가는 빼요.
- 직원·후기 작성자 이름, 개인 연락처 같은 개인 정보는 쓰지 않아요.
- '무조건', '역대급', '1등' 같은 과장 표현은 쓰지 않아요.`;

/** 가게 이름 + 위치로 웹 검색해서 영상용 정보 보고서를 만든다. 반환: { report, found, sources, cost } */
export async function aiResearchPlace({ name, location, notes, onProgress }) {
  const prompt = `가게 이름: ${name}
위치: ${location || '(입력 안 함)'}
${notes ? `사용자 메모 (참고만, 조사 결과에 섞지 마세요): ${notes}\n` : ''}
이 가게를 인터넷에서 찾아 정리해 주세요. 네이버 지도·플레이스, 카카오맵, 공식 홈페이지·인스타그램, 블로그 후기, 기사 등을 두루 찾아봐 주세요.
찾을 것: 정확한 이름과 주소, 업종, 대표 메뉴와 가격, 매장 특징·분위기·인테리어, 방문자들이 자주 칭찬하는 점과 아쉬워하는 점, 주차·예약·웨이팅·휴무처럼 알아두면 좋은 점, 가게만의 이야기(역사, 셰프, 재료 등).

최종 답변은 아래 형식 그대로 한국어로만 써 주세요 (앞뒤에 다른 말 없이):
## 확인한 가게
이름: (정확한 가게 이름)
주소: (도로명 주소)
업종: 맛집 | 카페 | 숙소 | 여행지 | 제품 | 기타 중 하나
확신도: 높음 | 보통 | 낮음 — (이유 한 줄. 같은 이름 다른 지점이 있거나 위치가 애매하면 낮춤)
## 메뉴와 가격
- 메뉴 이름: 가격 (언제 정보인지)
## 특징과 분위기
- ...
## 방문자 후기에서 많이 나온 말
- 좋았던 점: ...
- 아쉬운 점: ...
## 알아두면 좋은 점
- ...
## 가게 이야기
- ...
## 확인 못 한 것
- ...`;
  return runResearch({ prompt, system: RESEARCH_SYSTEM, purpose: 'place-research', onProgress, retryHint: '가게 이름이나 위치를' });
}

/** 웹 검색 조사 공통: 검색이 길어지면 이어서 진행하고, 최종 보고서·출처·확신도를 정리 */
async function runResearch({ prompt, system, purpose, onProgress, retryHint }) {
  const settings = getSettings();
  const model = settings.claudeModel || 'claude-opus-5-5';
  const params = {
    model,
    max_tokens: 16000,
    system,
    tools: [
      { type: 'web_search_20260318', name: 'web_search', max_uses: 8, user_location: { type: 'approximate', country: 'KR', timezone: 'Asia/Seoul' } },
      { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 5 },
    ],
    output_config: { effort: settings.claudeEffort || 'medium' },
  };
  const messages = [{ role: 'user', content: prompt }];
  const blocks = [];
  let cost = 0;
  let res;
  // 검색이 길어지면 서버가 pause_turn으로 잠깐 멈춤 → 받은 내용을 그대로 돌려보내 이어서 진행
  for (let round = 0; round < 5; round++) {
    onProgress?.(round);
    const r = await sendMessage({ ...params, messages }, purpose);
    res = r.res;
    cost += r.cost;
    blocks.push(...res.content);
    if (res.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: res.content });
  }
  if (res.stop_reason === 'max_tokens') throw new Error('AI 조사 내용이 너무 길어 중간에 잘렸어요. 다시 시도해 주세요.');

  // 마지막 도구 사용 뒤에 나온 글 = 최종 보고서 (중간의 '찾아볼게요' 같은 말은 버림)
  let report = '';
  const cited = new Map();
  const searched = new Map();
  let searchErrors = 0;
  for (const b of blocks) {
    if (b.type === 'text') {
      report += b.text;
      for (const c of b.citations || []) if (c.url && !cited.has(c.url)) cited.set(c.url, { url: c.url, title: c.title || c.url });
      continue;
    }
    report = '';
    if (b.type === 'web_search_tool_result') {
      if (Array.isArray(b.content)) for (const r of b.content) if (r.url && !searched.has(r.url)) searched.set(r.url, { url: r.url, title: r.title || r.url, age: r.page_age || null });
      else searchErrors++;
    } else if (b.type === 'web_fetch_tool_result' && b.content?.url && !searched.has(b.content.url)) {
      searched.set(b.content.url, { url: b.content.url, title: b.content.document?.title || b.content.url });
    }
  }
  report = report.trim();
  if (!searched.size && !cited.size) {
    throw new Error(searchErrors ? '인터넷 검색이 잠깐 안 됐어요. 잠시 후 다시 시도해 주세요.' : 'AI가 인터넷 검색을 하지 못했어요. 다시 시도해 주세요.');
  }
  if (report.length < 40) throw new Error(`찾은 내용을 정리하지 못했어요. ${retryHint} 조금 더 자세히 넣고 다시 시도해 주세요.`);
  const field = (label) => (report.match(new RegExp(`^[\\s\\-*•]*\\**${label}\\**\\s*[:：]\\s*(.+)$`, 'm'))?.[1] || '').replace(/\*\*/g, '').trim() || null;
  const conf = field('확신도') || '';
  const found = {
    name: field('이름'),
    address: field('주소'),
    category: field('업종') || field('제품 종류'),
    brand: field('브랜드'),
    confidence: /높음/.test(conf) ? 'high' : /낮음/.test(conf) ? 'low' : conf ? 'medium' : 'unknown',
    confidenceNote: conf.replace(/^(높음|보통|낮음)\s*[—–-]?\s*/, '') || null,
  };
  // 실제로 인용된 출처 먼저, 그다음 검색에서 본 곳
  const sources = [...cited.values(), ...[...searched.values()].filter((x) => !cited.has(x.url))].slice(0, 12);
  return { report, found, sources, cost: +cost.toFixed(4), model: res.model || model };
}

// ---------------- 제품 이름으로 인터넷 조사 ----------------
const PRODUCT_RESEARCH_SYSTEM = `당신은 꼼꼼한 제품 정보 리서처예요. 제품 리뷰 숏폼 영상의 자막·내레이션에 쓸 정보를 인터넷에서 직접 찾아 정리해요.
원칙:
- web_search·web_fetch로 실제로 찾은 정보만 씁니다. 못 찾은 건 '확인 못 한 것'에 적고 절대 지어내지 않아요.
- 이름이 비슷한 다른 모델·구형·신형·해외판과 헷갈리지 않게, 사용자가 준 모델명·옵션과 맞는지 꼭 확인해요. 후보가 여러 개면 그 사실과 차이를 적어요.
- 스펙·구성품·성분은 공식 홈페이지·공식 판매처 상세 정보를 먼저 따르고, 출처끼리 다르면 차이를 적어요. 가격은 판매처·시기마다 달라서 '언제, 어디 기준'인지 같이 적어요.
- 사용 후기는 여러 사람이 공통으로 말한 것만 '사용 후기에서 많이 나온 말'로 요약해요. 한두 명의 극단적인 평가는 빼요.
- 효능·효과는 제조사가 '주장'하는 것과 '확인된 사실'을 구분해서 적고, 의학적 효능을 단정하지 않아요.
- 후기 작성자 이름 같은 개인 정보는 쓰지 않아요. '무조건', '역대급', '1등' 같은 과장 표현은 쓰지 않아요.`;

/** 제품 이름(+모델·옵션)으로 웹 검색해서 영상용 정보 보고서를 만든다. 반환: { report, found, sources, cost } */
export async function aiResearchProduct({ name, detail, notes, onProgress }) {
  const prompt = `제품 이름: ${name}
모델·옵션·구매처: ${detail || '(입력 안 함)'}
${notes ? `사용자 메모 (참고만, 조사 결과에 섞지 마세요): ${notes}\n` : ''}
이 제품을 인터넷에서 찾아 정리해 주세요. 공식 홈페이지·공식 스토어, 주요 쇼핑몰 상세 정보, 리뷰 기사, 블로그·커뮤니티 사용 후기 등을 두루 찾아봐 주세요.
찾을 것: 정확한 제품명과 브랜드, 제품 종류, 출시 시기, 옵션(색상·용량·모델)과 가격, 구성품, 핵심 스펙·특징, 사용법, 사용자들이 자주 칭찬하는 점과 아쉬워하는 점, 알아두면 좋은 점(호환성·주의사항·사이즈 팁 등), 제품·브랜드 이야기.

최종 답변은 아래 형식 그대로 한국어로만 써 주세요 (앞뒤에 다른 말 없이):
## 확인한 제품
이름: (브랜드 포함 정확한 제품명)
브랜드: (브랜드)
제품 종류: (예: 무선 이어폰, 선크림, 캠핑 의자)
확신도: 높음 | 보통 | 낮음 — (이유 한 줄. 비슷한 모델이 많거나 사용자가 말한 옵션을 확인 못 하면 낮춤)
## 옵션과 가격
- 옵션: 가격 (언제·어디 기준)
## 구성품
- ...
## 핵심 스펙과 특징
- ...
## 사용 후기에서 많이 나온 말
- 좋았던 점: ...
- 아쉬운 점: ...
## 알아두면 좋은 점
- ...
## 제품 이야기
- ...
## 확인 못 한 것
- ...`;
  return runResearch({ prompt, system: PRODUCT_RESEARCH_SYSTEM, purpose: 'product-research', onProgress, retryHint: '제품 이름이나 모델명을' });
}

// ---------------- 스크린샷 → 본문 텍스트 ----------------
export async function aiOcrScreenshots(files) {
  const content = [];
  for (const f of files.slice(0, 12)) {
    const buf = await analysisJpeg(f, 1568);
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } });
  }
  content.push({ type: 'text', text: '위 이미지는 네이버 블로그 포스팅 화면 캡처입니다. 화면에 보이는 블로그 제목과 본문 글자를 순서대로 그대로 옮겨 적어 주세요. 메뉴·버튼·광고 등 본문이 아닌 요소는 제외하고, 보이지 않는 내용은 추측하지 마세요.' });
  const { data } = await callJson({
    purpose: 'screenshot-ocr',
    system: '당신은 정확한 한국어 OCR 도우미입니다. 보이는 글자만 옮겨 적습니다.',
    schema: obj({ title: SN, text: S, unreadableParts: B }),
    content,
    effort: 'low',
  });
  return data;
}

// ---------------- 사진 분석 ----------------
const IMAGE_SCHEMA = obj({
  results: arr(obj({
    id: S,
    category: S,
    subject: S,
    description: S,
    relevance: N,
    appeal: N,
    hookScore: N,
    verticalScore: N,
    sharpnessNote: SN,
    composition: S,
    brightness: en(['dark', 'normal', 'bright']),
    colorTone: S,
    captionSpace: en(['top', 'middle', 'bottom']),
    focusX: N,
    focusY: N,
    matchedBlogPoint: SN,
    visibleItems: arr(S),
    menuMatch: SN,
    captionIdeas: arr(S),
    action: SN,
  })),
});

export async function aiAnalyzeImages(items, blog, categories) {
  // items: [{id, file, orientation}]
  // 10장씩 묶어서 최대 3묶음을 동시에 (예전엔 한 묶음씩 차례로 → 사진이 많으면 몇 배 느렸음)
  const perBatch = await mapLimit(chunk(items, 10), 3, async (batch) => {
    const content = [];
    for (const it of batch) {
      if (it.files?.length > 1) {
        // 동영상 구간: 같은 구간의 시작·가장 선명한 순간·끝 프레임을 순서대로 보여줘서 무슨 일이 일어나는지 알 수 있게
        content.push({ type: 'text', text: `사진 ID: ${it.id} (${it.label || '동영상 구간'} — 아래 ${it.files.length}장은 같은 구간의 시작→가운데→끝 순서, ${it.orientation})` });
        for (const f of it.files) {
          const buf = await analysisJpeg(f, 640);
          content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } });
        }
      } else {
        const buf = await analysisJpeg(it.file, 1024);
        content.push({ type: 'text', text: `사진 ID: ${it.id} (${it.kind === 'video' ? '동영상의 대표 프레임' : '사진'}, ${it.orientation})` });
        content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } });
      }
    }
    content.push({
      type: 'text',
      text: `${domainBlock(blog) ? '제품 리뷰' : '블로그'} 요약: ${blog.placeName || ''} / ${blog.categoryLabel || ''} / ${domainBlock(blog) ? '제품·옵션' : '주요 메뉴'}: ${(blog.menus || []).map((m) => m.name).join(', ')} / 강조점: ${(blog.highlights || []).join(' · ')}

각 사진(또는 동영상 구간)을 분석해 주세요. 동영상 구간은 여러 장이 한 ID예요 — 결과도 그 ID 하나로, 가운데(가장 선명한) 프레임 기준으로 써 주세요.
- category: 다음 중 하나 → ${categories.join(', ')}
- subject: 주요 피사체 (짧게)
- description: 사진에 실제로 보이는 것만 한 문장
- relevance: 블로그 내용과의 관련성 0~1
- appeal: 시각적 매력도 0~1 (선명도·구도·색감·식욕/분위기 자극 종합)
- hookScore: 영상 첫 장면(후킹)으로 쓰기 좋은 정도 0~1
- verticalScore: 9:16 세로 영상에 크롭해 넣었을 때 적합도 0~1
- composition: 구도 설명 (짧게)
- captionSpace: 자막을 올려도 주요 피사체를 가리지 않는 위치
- focusX, focusY: 주요 피사체 중심 좌표 (이미지 너비·높이 대비 0~1)
- matchedBlogPoint: 이 사진과 연결되는 블로그 내용 (없으면 null)
- visibleItems: 사진에 실제로 보이는 대상 3~6개 (예: '파스타 접시', '원목 테이블', '간판', '창가 좌석')
- menuMatch: 블로그 메뉴 목록 중 이 사진에 '확실히' 보이는 메뉴 이름 (애매하면 null, 음식 사진이 아니면 null)
- action: 동영상 구간이면 이 구간에서 실제로 일어나는 움직임·동작 한 문장 (예: '치즈를 길게 늘리는 장면', '카메라가 매장 안을 천천히 둘러봄', '소스를 붓는 장면'). 프레임에서 확실히 알 수 있는 것만, 사진이면 null
- captionIdeas: 이 사진 위에 올리기 좋은 자막 후보 2개 (각 8~16자). 설명이 아니라 그 사진을 보고 툭 던지는 반응처럼(예: '소스 농도 보이세요?', '창가 자리 노리세요', '겉바속촉 그 자체'). 두 후보는 서로 다른 느낌(감탄·질문·정보)으로. '~한 공간' 같은 명사로 끝나는 광고 카피, '선사·돋보이는·조화' 같은 광고 단어 금지. 사진에 보이는 것 + 블로그에 있는 사실만 사용. 사진에 없는 메뉴·장소·맛 이야기 금지${domainBlock(blog) ? `
${PRODUCT_RULES}
[제품 사진 분석 추가 규칙]
- menuMatch: 제품·옵션 목록 중 이 사진에 '확실히' 보이는 것 (같은 제품이라도 색상·모델이 확실치 않으면 제품 이름만, 제품이 안 보이면 null)
- visibleItems 예: '제품 본체', '충전 포트', '패키지 박스', '구성품', '발색·텍스처', '착용 모습', '사이즈 표', '손에 든 모습'
- description: 사진 속 글자(제품명·모델명·용량·성분표)가 읽히면 그대로 적어 주세요. 사진 속 제품이 조사한 제품과 달라 보이면 '조사한 제품과 다른 제품으로 보임'이라고 꼭 적어 주세요.
- appeal은 식욕 대신 제품이 얼마나 선명하고 예쁘게 보이는지(빛·배경·초점) 기준.
- captionIdeas 예: '생각보다 엄청 가벼워요', '이 색 실물이 더 예뻐요', '포트가 양쪽에 있어요'` : ''}`,
    });
    const { data } = await callJson({ purpose: 'image-analysis', system: systemFor(blog), schema: IMAGE_SCHEMA, content, effort: 'low' });
    return data.results;
  });
  return perBatch.flat();
}

// ---------------- 영상 기획 (콘셉트·후킹·스토리보드·자막) ----------------
const VIDEO_STYLE_LIST = Object.values(VIDEO_STYLES).map((v) => `${v.id}(${v.label}: ${v.desc})`).join(' / ');
const COVER_DESIGN_LIST = Object.entries(COVER_DESIGNS).map(([k, d]) => `${k}(${d.desc || d.label})`).join(' / ');
const PLAN_SCHEMA = obj({
  styleId: en(Object.keys(VIDEO_STYLES)),
  styleReason: S,
  concept: S,
  hooks: arr(obj({ text: S, reason: S, basis: S })),
  chosenHook: I,
  scenes: arr(obj({
    mediaId: S,
    mediaIds: arr(S),
    purpose: S,
    label: S,
    captionLines: arr(S),
    highlight: arr(S),
    motion: en(['zoomIn', 'zoomOut', 'panLeft', 'panRight', 'panUp', 'panDown', 'kenBurns', 'focusZoom', 'subtle']),
    weight: N,
    sfx: en(['none', 'whoosh', 'pop', 'shutter', 'ding', 'sparkle', 'swish']),
    narration: SN,
    isHighlight: B,
  })),
  infoCard: arr(S),
  endingLines: arr(S),
  musicCategories: arr(S),
  unusedReason: S,
  cover: obj({ mediaId: S, title: S, sub: SN, design: en(Object.keys(COVER_DESIGNS)), reason: S }),
  outro: obj({ title: S, sub: SN, cta: SN }),
});

export async function aiPlanVideo({ blog, media, settings, styleHint, learnedStyle, narration, images, toneSamples }) {
  // 동영상은 AI가 나눈 구간(id 예: m_abc#s2)을 따로따로 고를 수 있게 펼침
  const mediaList = expandVideoShots(media).map((m) => ({
    id: m.id,
    kind: m.kind,
    category: m.manualCategory || m.ai?.category || m.ruleCategory,
    subject: m.ai?.subject || null,
    description: m.ai?.description || null,
    visibleItems: m.ai?.visibleItems || null,
    menuMatch: m.ai?.menuMatch || null,
    captionIdeas: m.ai?.captionIdeas || null,
    action: m.ai?.action || null,
    segment: m.shot ? `동영상 ${m.baseId}의 ${m.shot.start}~${m.shot.end}초 구간` : null,
    appeal: +(m.ai?.appeal ?? m.metrics?.appeal ?? 0.5).toFixed(2),
    hookScore: +(m.ai?.hookScore ?? m.metrics?.hookScore ?? 0.5).toFixed(2),
    orientation: m.orientation,
    duration: m.duration || null,
    quality: [m.flags?.blurry && '흐림', m.flags?.motionBlur && '흔들림', m.flags?.lowRes && '저화질', m.flags?.similarGroup && !m.flags?.bestInGroup && '유사사진 중 차선'].filter(Boolean).join(',') || '양호',
  }));
  const targetSec = settings.duration;
  // 내레이션이 있으면 말이 다 들리게 장면을 천천히(장면당 약 2.6초 이상)
  const sceneCount = Math.max(4, Math.min(16, Math.round(targetSec / (narration ? 2.8 : Math.max(1.3, VIDEO_STYLES[settings.style]?.avgScene || 2.6)))));
  // 사진 외부 전송 동의 시: 기획할 때 사진을 직접 보여줘서 장면마다 그 사진에 맞는 자막을 쓰게 한다
  const content = [];
  if (images?.length) {
    content.push({ type: 'text', text: '아래는 영상에 쓸 수 있는 실제 사진들이에요. 각 사진 위의 ID로 구분해요. 자막은 반드시 해당 사진에 실제로 보이는 내용과 맞아야 해요.' });
    for (const im of images) {
      const buf = await analysisJpeg(im.file, 640);
      content.push({ type: 'text', text: `사진 ID: ${im.id}` });
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } });
    }
  }
  const blindRule = images?.length ? '' : `
※ 지금은 사진을 직접 볼 수 없어요(사진 외부 전송 미동의 또는 분석 정보 부족). 사진 목록의 category·description·visibleItems만 근거로 쓰고, 특정 메뉴 이름이나 구체적인 음식·공간 묘사는 그 사진의 category/menuMatch가 그것과 일치할 때만 쓰세요. 확신이 없으면 매장 전반에 대한 무난한 문구를 쓰세요.`;
  const planText = `블로그 분석 결과와 사진 목록으로 ${targetSec}초 세로 숏폼(${settings.platformLabel}) 영상을 기획해 주세요.

[블로그 분석]
${JSON.stringify(blog, null, 1).slice(0, 12000)}

[사진·영상 목록]
${JSON.stringify(mediaList)}

[요청 조건]
- 영상 스타일: ${styleHint === 'auto' ? `AI 자동 추천 (블로그 카테고리와 사진 분위기로 결정) — 고를 수 있는 스타일: ${VIDEO_STYLE_LIST}` : styleHint}
- 영상 분위기: ${settings.mood || '자동'}
- 자막(장면 묶음) 수: 약 ${Math.max(3, Math.round(sceneCount * 0.75))}개. 각 자막 아래에 사진 1~3장 (같은 사진은 영상 전체에서 최대 1번만 사용)
- 동영상은 AI가 내용이 바뀌는 곳마다 구간으로 나눠 두었어요(id에 '#'이 붙은 항목, segment에 몇 초 구간인지). 구간 하나가 장면 하나예요. 같은 동영상이라도 다른 구간은 따로 써도 되고, 동영상 구간의 자막·내레이션은 그 구간의 description·action(실제 움직임)과 꼭 맞아야 해요. 움직임이 좋은 구간(action이 있는 구간)은 시선을 끄니 후킹·하이라이트에 쓰기 좋아요.
${learnedStyle ? `- 사용자가 승인한 편집 스타일 규칙: ${JSON.stringify(learnedStyle)}` : ''}
${narration ? `- AI 내레이션 사용: 자막 묶음마다 내레이션 1문장 — 묶음의 첫 장면 narration에만 쓰고 같은 묶음의 나머지 장면은 null. 자막을 그대로 읽지 말고 같은 내용을 말로 풀어서. 한국어 말하기는 1초에 약 6글자라서, 문장 길이(글자 수)는 그 묶음 길이(초) × 5 이하로. 전체 내레이션을 다 읽어도 ${targetSec}초 안에 끝나야 해요. 블로그 내용 기반. 내레이션을 다 쓴 뒤 처음부터 끝까지 이어서 소리 내 읽는다고 생각하고, AI가 쓴 것 같은 문장이 있으면 고쳐서 내 주세요.
${NARRATION_VOICE}` : '- 내레이션 미사용: narration은 모두 null'}
${toneBlock(toneSamples, blog)}
${CAPTION_VOICE}

[작성 규칙]
1. hooks: 첫 1~3초용 후킹 문구 후보 5개 (각 8~18자). 블로그의 실제 특징·경험 기반, 친구한테 말 걸듯, 스크롤을 멈추게 하는 한마디 (예: '기념일 장소 고민이죠?', '성수에서 조용히 밥 먹고 싶다면', '이 가격 맞아요?', '사기 전에 이것만 보세요'). 5개는 서로 다른 느낌(질문형·공감형·정보형·감탄형·반전형)으로. '~를 소개합니다', '~한 곳', '특별한 ~' 같은 광고 문구 금지. basis에 근거. chosenHook은 가장 적합한 후보의 인덱스(0~4).
2. scenes: '자막 하나 + 그 자막에 맞는 사진 묶음'의 목록이에요. 시청자의 관심을 끄는 순서로 재구성 (블로그 순서를 그대로 따르지 말 것). 첫 장면은 hookScore가 높은 가장 매력적인 사진 + 선택된 후킹 문구를 captionLines로.
   ★ mediaIds: 이 자막이 나오는 동안 차례로 보여줄 사진 ID 1~3개(순서대로). mediaId는 그중 첫 번째.
   - 같은 대상·상황을 보여주는 사진이 여러 장이면 묶어서 한 자막 동안 자연스럽게 넘어가게 하세요. 예: 같은 요리의 전체샷 → 클로즈업, 인테리어 여러 각도, 외관 → 입구, 같은 디저트의 다른 각도.
   - 묶는 사진은 '모두' 그 자막 내용과 맞아야 해요. 자막이 파스타 이야기인데 스테이크 사진을 묶으면 안 돼요. 확신이 없으면 그 사진은 빼고 1장만 쓰세요.
   - 서로 다른 메뉴, 음식과 인테리어처럼 다른 대상은 같은 묶음에 넣지 마세요.
   - 첫 장면(후킹)은 1~2장, 대부분의 묶음은 1~2장, 3장은 같은 대상 사진이 충분할 때만.
3. 품질이 '흐림·흔들림·저화질'이거나 유사 사진 중 차선인 것은 가급적 제외. 모든 사진을 쓸 필요 없음.
4. captionLines: 1~2줄, 줄당 8~16자. 한 장면에 핵심 하나만. 위 [자막 말투] 규칙대로 말하듯 쓰기. 같은 표현 반복 금지. 블로그에 없는 맛·서비스 평가 금지.
   ★ 가장 중요: 자막은 그 장면 사진에 실제로 보이는 것을 말해야 해요. 먼저 사진에 무엇이 보이는지 확인하고, 그와 관련된 블로그 사실을 골라 자막을 쓰세요.
   - 메뉴 이름·가격은 그 메뉴가 사진에 보일 때만 (menuMatch 또는 사진으로 확인). 인테리어·외관 사진에 음식 맛 이야기 금지, 음식 사진에 인테리어 이야기 금지.
   - 블로그 내용 중 어떤 사진과도 맞지 않는 내용은 자막에 쓰지 말고 버려도 돼요. 장면 순서를 위해 사진과 다른 내용을 억지로 붙이지 마세요.
   - captionIdeas가 있으면 참고하세요.
5. highlight: 자막 중 강조할 핵심 단어 0~2개 (captionLines에 실제 포함된 단어).
6. motion: 음식은 focusZoom/zoomIn 위주, 넓은 인테리어·가로 사진은 panLeft/panRight, 모든 장면에 같은 효과 반복 금지.
7. weight: 장면 상대 길이 (0.7~1.6). 대표 메뉴·핵심 장면은 크게.
8. isHighlight: 음악 후렴 구간에 배치하면 좋을 가장 매력적인 장면 1~2개만 true.
9. sfx: 꼭 필요한 장면에만 (전체 장면의 1/3 이하), 나머지는 none.
10. label: 파일명에 쓸 2~6자 한글 장면 이름 (예: 후킹장면, 매장외관, 대표메뉴, 마무리).
11. infoCard: 마지막에 보여줄 매장 정보 1~3줄 (매장명·지역·대표 메뉴/가격 등 블로그에 있는 정보만, 없으면 빈 배열).
12. endingLines: 마무리 자막 1~2줄 (추천 대상 또는 총평 기반). 광고 문구 말고 마지막에 한마디 덧붙이듯 (예: '기념일엔 여기 또 올래요', '저장해 두고 꼭 가 보세요').
13. musicCategories: 다음 중 어울리는 순서로 2~4개 → 감성적인 피아노, 잔잔한 재즈, 세련된 라운지 음악, 트렌디한 팝 스타일, 경쾌한 어쿠스틱, 귀엽고 발랄한 음악, 시네마틱 음악, 여행 브이로그 음악, 고급스러운 클래식 스타일, 리듬감 있는 숏폼 음악, 로파이 음악
14. unusedReason: 사용하지 않은 사진들을 뺀 이유 요약.
15. cover: 영상 맨 앞 약 1초에 들어갈 커버(플랫폼 썸네일) 추천.
   - mediaId: 목록에서 피드·프로필에서 가장 눈에 띄고 클릭하고 싶어지는 사진 (선명하고 색감이 좋고 주인공이 분명한 사진, 음식이라면 가장 맛있어 보이는 컷). 흐림·저화질 사진 금지.
   - title: 썸네일 제목 6~16자. 후킹 문구와 겹치지 않게, 블로그에서 확인된 특징·메뉴·상황만으로 궁금증을 주는 문구. 과장 표현 금지.
   - sub: 매장명·지역 등 짧은 보조 문구 (없으면 null).
   - design: 영상 분위기·사진에 어울리는 것 하나 → ${COVER_DESIGN_LIST}. 사진이 어두우면 neon·cinema·brush·spec, 밝고 화사하면 pastel·tag·marker·softcard, 제품 사진이면 unbox·spec·softcard·clean이 잘 어울려요.
   - reason: 이 사진·문구를 고른 이유 한 문장.
16. outro: 영상 맨 끝 약 2초 마무리(엔딩) 화면 문구. 갑자기 끝나지 않고 여운이 남게.
   - title: 끝맺는 멘트 8~18자. 블로그의 총평·추천 대상·재방문 의사 등 실제 내용 기반 (예: '기념일 데이트로 추천해요'). 마지막 장면 자막과 다른 표현.
   - sub: 매장명·지역 (없으면 null).
   - cta: 짧은 행동 유도 문구 (예: '자세한 후기는 블로그에서', '저장해두고 다음에 가보세요'). 과장·강요 표현 금지.${blindRule}`;
  content.push({ type: 'text', text: planText });
  const { data, cost } = await callJson({
    purpose: 'video-plan',
    system: systemFor(blog),
    schema: PLAN_SCHEMA,
    content,
  });
  // 안전장치: 존재하지 않는 미디어 ID 제거, 과장 표현 필터
  const ids = new Set(expandVideoShots(media).map((m) => m.id).concat(media.map((m) => m.id))); // 동영상 구간 id('m_abc#s2')도 허용
  data.scenes = data.scenes.map((s) => {
    const list = [...new Set([s.mediaId, ...(s.mediaIds || [])].filter((id) => ids.has(id)))].slice(0, 3);
    return { ...s, mediaId: list[0], mediaIds: list };
  }).filter((s) => s.mediaId);
  data.hooks = data.hooks.filter((h) => !containsBanned(h.text));
  if (data.chosenHook >= data.hooks.length) data.chosenHook = 0;
  data.aiCostUsd = +cost.toFixed(4);
  data.sawPhotos = !!images?.length;
  return data;
}

// ---------------- 장면 하나만 재생성 ----------------
export async function aiRegenerateScene({ blog, scene, media, neighbors, instruction, imageFile, toneSamples }) {
  const content = [];
  if (imageFile) {
    const buf = await analysisJpeg(imageFile, 768);
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } });
  }
  const { data } = await callJson({
    purpose: 'scene-regenerate',
    system: systemFor(blog),
    schema: obj({ options: arr(obj({ captionLines: arr(S), highlight: arr(S), narration: SN, why: S })) }),
    effort: 'low',
    content: [...content, { type: 'text', text: `${imageFile ? '위 사진은 이 장면에 실제로 쓰이는 사진이에요. 자막은 반드시 이 사진에 보이는 것과 맞아야 해요. ' : ''}숏폼 영상의 한 장면 자막을 다시 써 주세요. 대안 3개.
블로그: ${JSON.stringify({ placeName: blog.placeName, region: blog.region, menus: blog.menus, tasteImpressions: blog.tasteImpressions, pros: blog.pros, features: blog.features, recommendedFor: blog.recommendedFor })}
이 장면 사진: ${media?.ai?.description || media?.manualCategory || media?.ai?.category || '정보 없음'}
현재 자막: ${(scene.captionLines || []).join(' / ')}
장면 목적: ${scene.purpose}
앞뒤 장면 자막(중복 피하기): ${neighbors.join(' | ')}
${instruction ? `사용자 요청: ${instruction}` : ''}
규칙: 1~2줄, 줄당 8~16자, 블로그 근거만, 앞뒤와 다른 표현·어미, 사진에 보이지 않는 메뉴·장소 언급 금지.
narration(내레이션 한 문장)은 자막을 읽는 게 아니라 같은 내용을 말로 하는 거예요 — 아래 내레이션 말투를 따라요.
${toneBlock(toneSamples, blog)}
${CAPTION_VOICE}
${NARRATION_VOICE}` }],
  });
  // 딱딱한 말투(광고 카피·설명문)가 적은 대안부터 보여줌
  return data.options.filter((o) => !o.captionLines.some(containsBanned)).map((o, i) => ({ o, i, n: captionToneIssues(o.captionLines).length })).sort((a, b) => a.n - b.n || a.i - b.i).map((x) => x.o);
}

// ---------------- 내레이션 대본 ----------------
export async function aiNarrationScript({ blog, items, toneSamples }) {
  const { data } = await callJson({
    purpose: 'narration-script',
    system: systemFor(blog),
    effort: 'medium', // 대본은 짧지만 '사람 말투'가 핵심이라 조금 더 생각하게
    schema: obj({ lines: arr(obj({ id: S, text: S })) }),
    content: `숏폼 영상에 들어갈 내레이션 대본을 써 주세요. 각 구간마다 한 문장씩.
블로그 정보: ${JSON.stringify({ placeName: blog.placeName, region: blog.region, menus: blog.menus, tasteImpressions: blog.tasteImpressions, pros: blog.pros, recommendedFor: blog.recommendedFor, conclusion: blog.conclusion }).slice(0, 5000)}

[구간 목록] (id / 화면 자막 / 구간 길이 / 화면에 실제로 보이는 것·움직임)
${items.map((it) => `- ${it.id} / "${it.lines.join(' ')}" / ${it.duration.toFixed(1)}초 → 최대 ${Math.max(6, Math.floor(it.duration * 6))}자${it.seen ? ` / 화면: ${it.seen}` : ''}`).join('\n')}

규칙:
- 화면 자막을 그대로 읽지 말고 같은 내용을 말로 풀어서. 자막은 눈으로, 내레이션은 귀로 듣는 거라 표현이 달라야 자연스러워요.
- '화면'에 적힌, 그 순간 실제로 보이는 것·움직임(동영상)과 어긋나는 말은 하지 마세요. 움직임이 있으면 그걸 살려서 말해도 좋아요(예: 치즈 늘어나는 장면 → '와, 치즈 늘어나는 거 보세요').
- 각 문장은 표시된 최대 글자 수 이하 (말하는 시간이 구간보다 길면 안 돼요). 짧은 구간은 '와, 이거요.'처럼 아주 짧게 해도 돼요.
- 블로그에 있는 사실·감상만. 과장 금지.
- 다 쓴 뒤 처음부터 끝까지 이어서 소리 내 읽는다고 생각하고 점검하세요: 광고 문구·설명문 같은 문장, 비슷한 구조가 반복되는 문장이 있으면 고쳐서 최종본만 내 주세요.
${toneBlock(toneSamples, blog)}
${NARRATION_VOICE}`,
  });
  return Object.fromEntries((data.lines || []).filter((l) => l.text && !containsBanned(l.text)).map((l) => [l.id, l.text]));
}

// ---------------- 자막·사진 일치 검사 ----------------
const VERIFY_SCHEMA = obj({
  results: arr(obj({ sceneId: S, verdict: en(['match', 'partial', 'mismatch']), tone: en(['natural', 'stiff']), seen: S, reason: S, fixedLines: arr(S), fixedHighlight: arr(S), offPhotos: arr(I) })),
});

/** 각 장면의 사진과 자막이 맞는지 Claude가 사진을 보며 검사하고, 안 맞으면 고친 자막을 제안 */
export async function aiVerifyCaptions({ blog, items, toneSamples }) {
  // 규칙으로 먼저 찾은 '딱딱한 말투' 의심 지점 (같은 어미 3연속 포함) → AI에게 힌트로 전달
  const repeats = new Set(repeatedEndings(items.map((it) => it.lines)).map((i) => items[i].sceneId));
  const hint = (it) => {
    const issues = captionToneIssues(it.lines);
    if (repeats.has(it.sceneId)) issues.push('앞 두 자막과 같은 어미 반복');
    return issues.length ? ` / 말투 점검 필요: ${issues.join(', ')}` : '';
  };
  const order = items.map((it) => `"${it.lines.join(' ')}"`).join(' → ');
  // 8장면씩 묶어서 최대 3묶음을 동시에
  const perBatch = await mapLimit(chunk(items, 8), 3, async (batch) => {
    const content = [];
    for (const it of batch) {
      const files = it.files || [it.file];
      content.push({ type: 'text', text: `장면 ID: ${it.sceneId} / 현재 자막: "${it.lines.join(' / ')}" / 장면 목적: ${it.purpose || '-'}${it.isHook ? ' (후킹)' : ''}${hint(it)} / 이 자막 동안 나오는 사진 ${files.length}장:` });
      for (let k = 0; k < files.length; k++) {
        const buf = await analysisJpeg(files[k], files.length > 1 ? 512 : 640);
        if (files.length > 1) content.push({ type: 'text', text: `사진 ${k + 1}` });
        content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } });
      }
    }
    content.push({ type: 'text', text: `블로그 정보: ${JSON.stringify({ placeName: blog.placeName, region: blog.region, menus: blog.menus, interior: blog.interior, tasteImpressions: blog.tasteImpressions, pros: blog.pros, features: blog.features, recommendedFor: blog.recommendedFor }).slice(0, 6000)}

각 장면마다 사진과 자막이 맞는지 판단해 주세요.
- seen: 사진에 실제로 보이는 것 (짧게)
- verdict: match(자막이 사진 내용과 맞음) / partial(대체로 맞지만 어긋난 부분 있음) / mismatch(사진과 다른 대상을 말함 — 예: 인테리어 사진인데 파스타 맛 이야기)
- 사진이 여러 장이면 모든 사진을 각각 확인하세요. offPhotos: 자막과 안 맞는 사진 번호(1부터). 모두 맞으면 빈 배열. 일부만 안 맞으면 verdict는 partial로 하고 자막은 고치지 않아도 돼요(맞는 사진 기준으로 판단). 단 tone이 stiff면 맞는 사진 기준으로 말투만 고쳐 fixedLines에 주세요.
- tone: 자막 말투 점검. 사람이 직접 쓴 숏폼 자막처럼 자연스러우면 natural, 아래 [자막 말투] 기준으로 AI·광고 문구 같거나(명사로 끝나는 카피, 설명문, 광고 단어, 번역투, 격식체) 앞뒤 자막과 어미·구조가 똑같이 반복되면 stiff. '말투 점검 필요'가 붙은 장면은 특히 꼼꼼히 보세요(규칙이 찾은 의심 지점이라 틀릴 수도 있어요).
- reason: 판단 이유 한 문장
- fixedLines: verdict가 match이고 tone이 natural이면 빈 배열. partial·mismatch면 이 사진에 맞게 고친 자막, tone이 stiff면 같은 내용을 사람이 말하듯 자연스럽게 고친 자막. 1~2줄(줄당 8~16자). 사진에 보이는 것 + 블로그에 있는 사실만 사용, 과장 금지, 앞뒤 자막과 다른 어미로
- fixedHighlight: 고친 자막 속 강조 단어 0~1개

[영상 전체 자막 순서] (흐름·어미 반복 확인용)
${order.slice(0, 3000)}
${toneBlock(toneSamples, blog)}
${CAPTION_VOICE}` });
    const { data } = await callJson({ purpose: 'caption-check', system: systemFor(blog), schema: VERIFY_SCHEMA, content, effort: 'low' });
    return data.results.map((r) => ({ ...r, fixedLines: (r.fixedLines || []).filter((l) => l && !containsBanned(l)).slice(0, 2) }));
  });
  return perBatch.flat();
}

// ---------------- 플랫폼별 게시글 ----------------
const POST_SCHEMA = obj({
  naverclip: obj({ title: S, description: S, placeName: SN, region: SN, placeTag: SN, hashtags: arr(S), disclosure: SN }),
  reels: obj({ hook: S, body: S, keyPoints: arr(S), location: SN, saveCta: S, hashtags: arr(S), disclosure: SN }),
  shorts: obj({ titles: arr(S), description: S, hashtags: arr(S), keywords: arr(S) }),
});

export async function aiGeneratePosts({ blog, plan }) {
  const { data } = await callJson({
    purpose: 'posts',
    system: systemFor(blog),
    schema: POST_SCHEMA,
    effort: 'low',
    content: `완성된 숏폼 영상에 붙일 플랫폼별 게시글을 작성해 주세요.
블로그 분석: ${JSON.stringify(blog).slice(0, 10000)}
영상 후킹 문구: ${plan?.hookText || ''}

규칙:
- 블로그에 있는 내용만. 확인되지 않은 정보(영업시간, 주차, 웨이팅 등) 추가 금지.
- 해시태그는 블로그 내용과 관련된 것만 (# 없이 단어만). 인기 해시태그라고 단정하지 말 것.
- disclosure: 협찬(sponsored)이면 플랫폼 관례에 맞는 광고 표시 문구(예: "업체로부터 제품/서비스를 제공받아 작성했어요 #광고"), 직접 결제면 null, 판단 불가면 "협찬 여부 확인 필요".
- naverclip: 제목(30자 이내), 설명(3~5문장), 장소 태그용 정보.
- reels: 첫 문장 후킹, 자연스러운 방문 후기(3~5문장), 핵심 메뉴·특징, 위치, 저장 유도 문구(자연스럽게), 해시태그 8~15개.
- shorts: 제목 후보 3개(40자 이내), 설명, 해시태그 3~6개, 검색 키워드 5~10개.${domainBlock(blog) ? `
- (제품 리뷰) '방문 후기'는 '사용 후기'로, 위치·장소 태그 칸은 null. 핵심 스펙·옵션·가격(자료에 있는 것만), 추천 대상 위주. 효능 보장·의학적 표현 금지.` : ''}`,
  });
  return { ...data, generatedBy: 'claude' };
}

// ---------------- 참고 영상 스타일 분석 ----------------
export async function aiAnalyzeReferenceFrames(frameFiles, metrics) {
  const content = [];
  for (const f of frameFiles.slice(0, 8)) {
    const buf = await analysisJpeg(f, 768);
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } });
  }
  content.push({ type: 'text', text: `위 이미지는 사용자가 예전에 만든 숏폼 영상에서 시간 순서대로 뽑은 프레임입니다. 측정값: ${JSON.stringify(metrics)}
자막 스타일을 분석해 주세요. 보이지 않으면 null.` });
  const { data } = await callJson({
    purpose: 'style-learning',
    system: '당신은 숏폼 영상 편집 스타일을 분석하는 전문가입니다. 프레임에 보이는 것만 근거로 답합니다.',
    effort: 'low',
    schema: obj({
      subtitlePosition: en(['top', 'middle', 'bottom', 'unknown']),
      subtitleSizeRatio: { type: ['number', 'null'] },
      fontType: en(['gothic_bold', 'gothic', 'serif', 'handwriting', 'rounded', 'unknown']),
      textColor: SN,
      hasBackgroundBox: B,
      hasOutline: B,
      hookStyle: SN,
      endingStyle: SN,
      colorMood: S,
      summary: S,
    }),
    content,
  });
  return data;
}

export function readFileB64(file) {
  return fs.readFileSync(file).toString('base64');
}

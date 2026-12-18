// 추가 데이터 API (키가 있을 때만 사용)
// - 네이버 검색 API(지역): 매장명·주소·전화·카테고리 확인        네이버 클라우드 플랫폼 NAVER API HUB
// - 카카오 로컬 API(키워드 장소 검색): 매장명·주소·전화·카테고리   https://developers.kakao.com
// - 네이버 검색광고 API(키워드 도구): 키워드별 월간 검색량          https://searchad.naver.com
import crypto from 'node:crypto';

const env = (k) => (process.env[k] || '').trim();
export const providerStatus = () => ({
  naverSearch: Boolean(env('NAVER_CLIENT_ID') && env('NAVER_CLIENT_SECRET')),
  kakaoLocal: Boolean(env('KAKAO_REST_API_KEY')),
  naverAd: Boolean(env('NAVER_AD_API_KEY') && env('NAVER_AD_SECRET') && env('NAVER_AD_CUSTOMER_ID')),
});

export class ProviderError extends Error {
  constructor(provider, message, status) {
    super(`${provider}: ${message}`);
    this.provider = provider;
    this.status = status;
  }
}

const strip = (s) => (s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
const norm = (s) => (s || '').replace(/\s+/g, '').replace(/[()·,.-]/g, '');

async function getJson(provider, url, headers) {
  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw new ProviderError(provider, `연결 실패 (${e.cause?.code || e.message})`);
  }
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw new ProviderError(provider, 'API 키가 올바르지 않거나 이 API 사용 권한이 없어요', res.status);
  if (res.status === 429) throw new ProviderError(provider, '호출 한도를 넘었어요. 잠시 후 다시 시도해 주세요', 429);
  if (!res.ok) throw new ProviderError(provider, `응답 오류 HTTP ${res.status} ${text.slice(0, 120)}`, res.status);
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(provider, '응답을 해석하지 못했어요');
  }
}

/** 주소가 얼마나 일치하는지 (지점 구분용) */
export function addressScore(candidate, address) {
  const a = norm(address);
  const c = norm(candidate);
  if (!a || !c) return 0;
  if (c.includes(a) || a.includes(c)) return 1;
  const tokens = (address || '').split(/\s+/).filter((t) => t.length >= 2);
  if (!tokens.length) return 0;
  return tokens.filter((t) => c.includes(norm(t))).length / tokens.length;
}

/**
 * 네이버 지역 검색
 * - 2026년부터 네이버 클라우드 플랫폼 'NAVER API HUB'로 이전 (새 키는 여기서 발급)
 *   https://naverapihub.apigw.ntruss.com/search/v1/local  헤더: X-NCP-APIGW-API-KEY-ID / X-NCP-APIGW-API-KEY
 * - 예전 개발자센터 키(openapi.naver.com)는 2027년 6월 말까지 쓸 수 있어서, API HUB 인증이 실패하면 예전 방식으로 한 번 더 시도
 */
export async function naverLocal(query) {
  const q = `query=${encodeURIComponent(query)}&display=5&sort=random`;
  const id = env('NAVER_CLIENT_ID');
  const secret = env('NAVER_CLIENT_SECRET');
  let data;
  try {
    data = await getJson('NAVER API HUB', `https://naverapihub.apigw.ntruss.com/search/v1/local?${q}`, {
      'X-NCP-APIGW-API-KEY-ID': id,
      'X-NCP-APIGW-API-KEY': secret,
    });
  } catch (hubErr) {
    if (![401, 403, 404].includes(hubErr.status)) throw hubErr;
    try {
      data = await getJson('네이버 개발자센터 검색 API', `https://openapi.naver.com/v1/search/local.json?${q}`, { 'X-Naver-Client-Id': id, 'X-Naver-Client-Secret': secret });
    } catch {
      throw hubErr; // 두 방식 모두 실패하면 API HUB 오류를 보여줌
    }
  }
  return (data.items || []).map((it) => ({
    provider: '네이버 지역 검색',
    name: strip(it.title),
    category: strip(it.category),
    phone: strip(it.telephone),
    address: strip(it.address),
    roadAddress: strip(it.roadAddress),
    link: it.link || '',
  }));
}

/** 카카오 키워드 장소 검색 */
export async function kakaoLocal(query) {
  const url = `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(query)}&size=5`;
  const data = await getJson('카카오 로컬 API', url, { Authorization: `KakaoAK ${env('KAKAO_REST_API_KEY')}` });
  return (data.documents || []).map((d) => ({
    provider: '카카오 로컬',
    name: d.place_name,
    category: d.category_name,
    phone: d.phone,
    address: d.address_name,
    roadAddress: d.road_address_name,
    link: d.place_url || '',
  }));
}

/** 설정된 장소 API 모두 조회 → 입력 주소와 가까운 순 */
export async function findPlaces(name, address) {
  const st = providerStatus();
  const region = (address || '').split(/\s+/).slice(0, 2).join(' ');
  const query = `${region} ${name}`.trim();
  const jobs = [];
  if (st.naverSearch) jobs.push(naverLocal(query).catch((e) => ({ error: e.message })));
  if (st.kakaoLocal) jobs.push(kakaoLocal(query).catch((e) => ({ error: e.message })));
  const out = await Promise.all(jobs);
  const errors = out.filter((x) => x.error).map((x) => x.error);
  const places = out
    .filter(Array.isArray)
    .flat()
    .map((p) => ({ ...p, match: Math.max(addressScore(p.roadAddress, address), addressScore(p.address, address)) }))
    .sort((a, b) => b.match - a.match);
  return { places, errors, checkedAt: new Date().toISOString() };
}

/** 검색광고 API 서명: base64(HMAC-SHA256(secret, "timestamp.method.uri")) */
export function naverAdSignature(timestamp, method, uri, secret) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${method}.${uri}`).digest('base64');
}

const toCount = (v) => (typeof v === 'number' ? v : /</.test(String(v)) ? 5 : Number(String(v).replace(/[^\d]/g, '')) || 0);

/**
 * 키워드별 월간 검색량 (네이버 검색광고 키워드 도구)
 * 키워드는 공백 없이 비교 (네이버 키워드 도구 기준), 한 번에 5개씩
 */
export async function keywordVolumes(keywords) {
  if (!providerStatus().naverAd) throw new ProviderError('네이버 검색광고 API', '키가 설정되지 않았어요');
  const uniq = [...new Set(keywords.map((k) => (k || '').replace(/^#/, '').replace(/\s+/g, '')).filter(Boolean))].slice(0, 50);
  const result = {};
  for (let i = 0; i < uniq.length; i += 5) {
    const chunk = uniq.slice(i, i + 5);
    const ts = String(Date.now());
    const uri = '/keywordstool';
    const url = `https://api.searchad.naver.com${uri}?hintKeywords=${encodeURIComponent(chunk.join(','))}&showDetail=1`;
    const data = await getJson('네이버 검색광고 API', url, {
      'X-Timestamp': ts,
      'X-API-KEY': env('NAVER_AD_API_KEY'),
      'X-Customer': env('NAVER_AD_CUSTOMER_ID'),
      'X-Signature': naverAdSignature(ts, 'GET', uri, env('NAVER_AD_SECRET')),
    });
    for (const row of data.keywordList || []) {
      const key = (row.relKeyword || '').replace(/\s+/g, '');
      if (!chunk.includes(key)) continue;
      const pc = toCount(row.monthlyPcQcCnt);
      const mobile = toCount(row.monthlyMobileQcCnt);
      result[key] = { pc, mobile, total: pc + mobile, approx: /</.test(String(row.monthlyPcQcCnt)) || /</.test(String(row.monthlyMobileQcCnt)) };
    }
    for (const k of chunk) if (!result[k]) result[k] = { pc: 0, mobile: 0, total: 0, approx: true, notFound: true };
  }
  return { volumes: result, checkedAt: new Date().toISOString() };
}

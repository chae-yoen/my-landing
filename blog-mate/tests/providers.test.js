// 추가 API 연동 테스트 (실제 네이버·카카오 호출 대신 fetch 를 흉내 냄)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { addressScore, findPlaces, keywordVolumes, naverAdSignature, providerStatus } from '../server/providers.js';

const realFetch = globalThis.fetch;
const calls = [];
function mockFetch(routes) {
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), headers: opts.headers || {} });
    for (const [pattern, body] of routes) {
      if (String(url).includes(pattern)) {
        const status = body.__status || 200;
        return new Response(JSON.stringify(body), { status });
      }
    }
    return new Response('{}', { status: 404 });
  };
}

test('키가 없으면 비활성', () => {
  for (const k of ['NAVER_CLIENT_ID', 'NAVER_CLIENT_SECRET', 'KAKAO_REST_API_KEY', 'NAVER_AD_API_KEY', 'NAVER_AD_SECRET', 'NAVER_AD_CUSTOMER_ID']) delete process.env[k];
  assert.deepEqual(providerStatus(), { naverSearch: false, kakaoLocal: false, naverAd: false });
});

test('주소 일치도', () => {
  assert.equal(addressScore('서울 강남구 압구정로36길 7', '서울 강남구 압구정로36길 7'), 1);
  assert.ok(addressScore('서울 강남구 압구정로36길 7', '강남구 압구정로36길') >= 0.99);
  assert.ok(addressScore('부산 해운대구 우동 1', '서울 강남구 압구정로36길 7') < 0.3);
});

test('네이버·카카오 장소 검색: 태그 제거, 입력 주소와 가까운 순', async () => {
  process.env.NAVER_CLIENT_ID = 'id';
  process.env.NAVER_CLIENT_SECRET = 'secret';
  process.env.KAKAO_REST_API_KEY = 'kakao';
  calls.length = 0;
  mockFetch([
    ['naverapihub.apigw.ntruss.com/search/v1/local', { items: [
      { title: '<b>피양옥</b> 부산점', category: '한식>냉면', telephone: '', address: '부산 해운대구 우동 1', roadAddress: '부산 해운대구 해운대로 1', link: '' },
      { title: '<b>피양옥</b>', category: '한식>냉면', telephone: '02-545-9311', address: '서울 강남구 신사동 1', roadAddress: '서울 강남구 압구정로36길 7', link: 'https://example.com' },
    ] }],
    ['dapi.kakao.com/v2/local/search/keyword.json', { documents: [{ place_name: '피양옥', category_name: '음식점 > 한식', phone: '02-545-9311', address_name: '서울 강남구 신사동 1', road_address_name: '서울 강남구 압구정로36길 7', place_url: 'http://place.map.kakao.com/1' }] }],
  ]);
  const r = await findPlaces('피양옥', '서울 강남구 압구정로36길 7');
  globalThis.fetch = realFetch;
  assert.equal(r.errors.length, 0);
  assert.equal(r.places.length, 3);
  assert.equal(r.places[0].match, 1);
  assert.equal(r.places.at(-1).name, '피양옥 부산점');
  assert.ok(!r.places.some((p) => p.name.includes('<b>')));
  const naver = calls.find((c) => c.url.includes('naverapihub'));
  assert.equal(naver.headers['X-NCP-APIGW-API-KEY-ID'], 'id');
  assert.equal(naver.headers['X-NCP-APIGW-API-KEY'], 'secret');
  assert.ok(naver.url.includes(encodeURIComponent('서울 강남구 피양옥')));
  assert.equal(calls.find((c) => c.url.includes('kakao')).headers.Authorization, 'KakaoAK kakao');
});

test('API HUB 인증 실패 → 예전 개발자센터 키로 재시도', async () => {
  calls.length = 0;
  mockFetch([['naverapihub', { __status: 401 }], ['openapi.naver.com', { items: [{ title: '피양옥', category: '', telephone: '', address: '', roadAddress: '서울 강남구 압구정로36길 7', link: '' }] }], ['dapi.kakao.com', { documents: [] }]]);
  const r = await findPlaces('피양옥', '서울 강남구');
  globalThis.fetch = realFetch;
  assert.equal(r.places[0].name, '피양옥');
  assert.equal(calls.find((c) => c.url.includes('openapi.naver.com')).headers['X-Naver-Client-Id'], 'id');
});

test('장소 API 오류는 숨기지 않고 알려줌', async () => {
  mockFetch([['naverapihub', { __status: 401 }], ['openapi.naver.com', { __status: 401 }], ['dapi.kakao.com', { documents: [] }]]);
  const r = await findPlaces('피양옥', '서울');
  globalThis.fetch = realFetch;
  assert.match(r.errors[0], /NAVER API HUB: API 키가 올바르지 않거나/);
});

test('검색광고 서명 (HMAC-SHA256, base64)', () => {
  const expect = crypto.createHmac('sha256', 's3cret').update('1700000000000.GET./keywordstool').digest('base64');
  assert.equal(naverAdSignature('1700000000000', 'GET', '/keywordstool', 's3cret'), expect);
});

test('월간 검색량: 5개씩 나눠 조회, "< 10" 처리, 띄어쓰기 무시', async () => {
  process.env.NAVER_AD_API_KEY = 'lic';
  process.env.NAVER_AD_SECRET = 'sec';
  process.env.NAVER_AD_CUSTOMER_ID = '123';
  calls.length = 0;
  mockFetch([['api.searchad.naver.com/keywordstool', { keywordList: [
    { relKeyword: '압구정역맛집', monthlyPcQcCnt: 2400, monthlyMobileQcCnt: 18100 },
    { relKeyword: '피양옥', monthlyPcQcCnt: '< 10', monthlyMobileQcCnt: 40 },
    { relKeyword: '관련없는키워드', monthlyPcQcCnt: 1, monthlyMobileQcCnt: 1 },
  ] }]]);
  const r = await keywordVolumes(['압구정역 맛집', '#피양옥', 'a', 'b', 'c', 'd']);
  globalThis.fetch = realFetch;
  assert.equal(calls.length, 2, '6개 → 2번 호출');
  assert.deepEqual(r.volumes['압구정역맛집'], { pc: 2400, mobile: 18100, total: 20500, approx: false });
  assert.equal(r.volumes['피양옥'].approx, true);
  assert.equal(r.volumes['피양옥'].mobile, 40);
  assert.ok(!r.volumes['관련없는키워드']);
  assert.equal(r.volumes.a.notFound, true);
  const h = calls[0].headers;
  assert.equal(h['X-API-KEY'], 'lic');
  assert.equal(h['X-Customer'], '123');
  assert.equal(h['X-Signature'], naverAdSignature(h['X-Timestamp'], 'GET', '/keywordstool', 'sec'));
});

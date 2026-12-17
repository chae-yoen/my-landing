// 핵심 로직 단위 테스트 (npm test)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.env.GGAEBI_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ggaebi-test-'));

const { layoutScenes, viewportAt, frameStateAt, MOTIONS, captionLayout, splitHighlights } = await import('../shared/timeline.js');
const { parseNaverHtml, parseNaverUrl, fromPastedText } = await import('../server/lib/blog.js');
const { extractMenus, ruleHooks, ruleAnalyzeBlog, wrapCaption, containsBanned } = await import('../server/lib/ruleAnalysis.js');
const { buildSrt, buildAss } = await import('../server/lib/subtitles.js');
const { analyzeSamples } = await import('../server/lib/music/beats.js');
const { SUBTITLE_STYLES } = await import('../server/lib/styles.js');
const { generatePostsRules } = await import('../server/lib/posts.js');

const fixtureHtml = fs.readFileSync(new URL('./fixtures/sample-blog.html', import.meta.url), 'utf8');

test('장면 배치: 전환이 있어도 전체 길이는 장면 길이의 합', () => {
  const scenes = [
    { id: 'a', duration: 2, transitionOut: { type: 'fade', duration: 0.5 } },
    { id: 'b', duration: 3, transitionOut: { type: 'cut', duration: 0 } },
    { id: 'c', duration: 2.5, transitionOut: { type: 'slideleft', duration: 0.4 } },
  ];
  const l = layoutScenes(scenes);
  assert.equal(l.total, 7.5);
  assert.equal(l.items[1].start, 2);
  assert.equal(l.items[1].leadIn, 0.25);
  assert.equal(l.items[0].tail, 0.25);
  assert.equal(l.items[2].tail, 0); // 마지막 장면은 뒤 전환 없음
  const st = frameStateAt(scenes, l, 2.0);
  assert.equal(st.a, 0);
  assert.equal(st.b, 1);
  assert.ok(Math.abs(st.progress - 0.5) < 1e-9);
});

test('움직임: 모든 효과·사진 비율에서 뷰포트가 사진 밖으로 나가지 않음 (왜곡·빈 화면 없음)', () => {
  for (const type of Object.keys(MOTIONS)) {
    for (const aspect of [0.5625, 0.75, 1, 1.333, 1.777, 2.2]) {
      for (const focus of [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]) {
        for (const p of [0, 0.25, 0.5, 0.75, 1]) {
          const v = viewportAt({ type, intensity: 1.5 }, aspect, focus, p);
          assert.ok(v.x >= -1e-9 && v.y >= -1e-9, `${type} ${aspect} ${p} x/y`);
          assert.ok(v.x + v.w <= 1 + 1e-9 && v.y + v.h <= 1 + 1e-9, `${type} ${aspect} ${p} right/bottom`);
          // 9:16 비율 유지 (늘리거나 찌그러뜨리지 않음)
          const ratio = (v.w * aspect) / v.h;
          assert.ok(Math.abs(ratio - 9 / 16) < 1e-6, `${type} ratio ${ratio}`);
        }
      }
    }
  }
});

test('네이버 SmartEditor 본문 파싱', () => {
  const r = parseNaverHtml(fixtureHtml);
  assert.match(r.title, /테스트식당/);
  assert.equal(r.category, '맛집 기록');
  assert.ok(r.paragraphs.length >= 8);
  assert.equal(r.places[0].name, '테스트식당 성수점');
  assert.deepEqual(r.tags, ['성수맛집', '기념일레스토랑']);
});

test('네이버 URL 형식 정규화', async () => {
  assert.deepEqual((await parseNaverUrl('https://blog.naver.com/ggaeb_ee/224498291441')).logNo, '224498291441');
  assert.equal((await parseNaverUrl('blog.naver.com/PostView.naver?blogId=abc&logNo=123')).blogId, 'abc');
  assert.equal((await parseNaverUrl('https://m.blog.naver.com/abc/999')).logNo, '999');
  await assert.rejects(parseNaverUrl('https://tistory.com/abc'), /네이버 블로그/);
});

test('붙여넣은 본문: 짧은 카테고리 줄 대신 제목 줄을 사용', () => {
  const r = fromPastedText('맛집 기록\n[성수] 테스트식당 솔직 후기\n본문 내용이 여기에 있어요. 아주 맛있었어요.');
  assert.equal(r.title, '[성수] 테스트식당 솔직 후기');
});

test('규칙 기반 분석: 메뉴·가격, 협찬 여부, 과장 표현 금지', () => {
  const menus = extractMenus('대표 메뉴인 트러플 크림 파스타 24,000원, 한우 채끝 스테이크 49,000원을 주문했어요.');
  assert.deepEqual(menus.map((m) => m.name), ['트러플 크림 파스타', '한우 채끝 스테이크']);
  const b = ruleAnalyzeBlog(parseNaverHtml(fixtureHtml));
  assert.equal(b.sponsorship.status, 'self_paid');
  assert.equal(b.region, '성수');
  assert.ok(b.recommendedFor.includes('기념일'));
  const hooks = ruleHooks(b);
  assert.equal(hooks.length, 5);
  for (const h of hooks) assert.ok(!containsBanned(h.text) && h.text.length <= 20, h.text);
  assert.ok(containsBanned('역대급 맛집'));
});

test('자막 줄바꿈: 2줄 이하, 균형 있게', () => {
  assert.deepEqual(wrapCaption('기념일이나 데이트로 방문하기 좋은 곳으로 추천해요'), ['기념일이나 데이트로 방문하기', '좋은 곳으로 추천해요']);
  assert.deepEqual(wrapCaption('짧은 자막'), ['짧은 자막']);
  assert.deepEqual(splitHighlights('트러플 크림 파스타', ['트러플']), [{ text: '트러플', hl: true }, { text: ' 크림 파스타', hl: false }]);
});

test('SRT/ASS 생성', () => {
  const tl = {
    platform: 'reels', subtitlesEnabled: true, subtitleStyle: SUBTITLE_STYLES.white,
    captions: [{ id: 'c1', lines: ['첫 줄', '둘째 줄'], highlight: ['첫'], start: 0, end: 2.5, position: 'bottom', isHook: true }, { id: 'c2', lines: ['다음'], start: 61.2, end: 63.04, position: 'top' }],
    texts: [{ id: 't', lines: ['정보'], start: 1, end: 2, position: 'top', size: 50 }],
  };
  const srt = buildSrt(tl);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:02,500\n첫 줄\n둘째 줄\n/);
  assert.match(srt, /00:01:01,200 --> 00:01:03,040/);
  const ass = buildAss(tl);
  assert.match(ass, /PlayResX: 1080/);
  assert.match(ass, /PlayResY: 1920/);
  assert.match(ass, /\\fnPretendard Bold/);
  assert.ok(ass.includes('Dialogue: 2,'));
  const lay = captionLayout(tl.captions[0], SUBTITLE_STYLES.white, 'reels');
  assert.ok(lay.centers[1] < 1920 - 480, '하단 자막이 릴스 UI 영역을 피함');
});

test('비트 분석: 120 BPM 클릭 트랙', () => {
  const sr = 22050;
  const x = new Float32Array(sr * 20);
  for (let b = 0; b < 40; b++) {
    const s = Math.round(b * 0.5 * sr);
    for (let i = 0; i < 400 && s + i < x.length; i++) x[s + i] = Math.sin(i * 0.3) * Math.exp(-i / 80);
  }
  const r = analyzeSamples(x, sr);
  assert.ok(Math.abs(r.bpm - 120) < 3 || Math.abs(r.bpm - 60) < 2, `bpm ${r.bpm}`);
  assert.ok(r.beats.length >= 15);
});

test('규칙 기반 게시글: 블로그 정보만 사용, 광고 표시', () => {
  const p = generatePostsRules({ placeName: '테스트식당', region: '서울 성수', menus: [{ name: '파스타', price: '24,000원' }], keywords: ['성수맛집'], sponsorship: { status: 'sponsored' } }, '성수 맛집 찾는다면');
  assert.match(p.reels.disclosure, /광고/);
  assert.ok(p.reels.hashtags.includes('테스트식당'));
  assert.match(p.note, /검색량/);
});

test('장면 길이를 늘리면 효과음·내레이션·텍스트가 같이 따라감', async () => {
  const { remapTimedItems, makeTimeMapper } = await import('../shared/timeline.js');
  const prev = [{ id: 'a', duration: 2 }, { id: 'b', duration: 3 }, { id: 'c', duration: 2 }];
  const next = [{ id: 'a', duration: 2 }, { id: 'b', duration: 4.5 }, { id: 'c', duration: 2 }];
  const map = makeTimeMapper(prev, next);
  assert.equal(map(1), 1); // 앞 장면은 그대로
  assert.equal(map(3.5), 4.25); // 늘어난 장면 안: 비율 유지 (2 + 0.5*4.5)
  assert.equal(map(3.5, 'start'), 3.5); // 내레이션: 장면 시작으로부터 거리 유지
  assert.equal(map(6), 7.5); // 뒤 장면: 1.5초 밀림
  const tl = { scenes: next, sfx: [{ id: 'f', time: 5.75 }], narration: { segments: [{ id: 'n', start: 5.15 }] }, texts: [{ id: 't', start: 0, end: 7 }] };
  remapTimedItems(tl, prev);
  assert.equal(tl.sfx[0].time, 7.25);
  assert.equal(tl.narration.segments[0].start, 6.65);
  assert.equal(tl.texts[0].end, 8.5);
  // 장면 삭제 시 그 장면의 효과음은 빠짐
  const tl2 = { scenes: [{ id: 'a', duration: 2 }, { id: 'c', duration: 2 }], sfx: [{ id: 'x', time: 3 }], narration: { segments: [] }, texts: [] };
  remapTimedItems(tl2, prev);
  assert.equal(tl2.sfx.length, 0);
});

test('내레이션 문장 속도: 속도·맞출 길이가 바뀌면 음성을 다시 만들어야 함', async () => {
  const { narrNeedsAudio, narrSegRate } = await import('../shared/timeline.js');
  const n = { voice: 'natural-female', rate: 1.1 };
  const s = { text: '안녕', file: 'a.mp3', voiceUsed: 'natural-female', textUsed: '안녕', rateUsed: 1.1 };
  assert.equal(narrNeedsAudio(n, s), false); // 예전 문장(문장 속도 없음)은 그대로
  assert.equal(narrSegRate(n, { speed: 1.5 }), 1.65);
  assert.equal(narrNeedsAudio(n, { ...s, speed: 1.5 }), true);
  assert.equal(narrNeedsAudio(n, { ...s, speed: 1.5, rateUsed: 1.65 }), false);
  assert.equal(narrNeedsAudio(n, { ...s, targetDuration: 2.4 }), true);
  assert.equal(narrNeedsAudio(n, { ...s, targetDuration: 2.4, fitUsed: 2.4 }), false);
});

test('배경음악: 최근 영상에서 쓴 곡·장르는 피해서 고름', async () => {
  const { designTrack, recommendTracks } = await import('../server/lib/music/library.js');
  const ctx = { styleId: 'emotional', aiCategories: ['잔잔한 재즈'], moods: ['차분'] };
  const count = (avoid) => { const c = {}; for (let i = 0; i < 300; i++) { const d = designTrack({ ...ctx, avoid }); c[d.style] = (c[d.style] || 0) + 1; } return c; };
  const free = count([]), avoided = count(['gg-jazz-01']);
  assert.ok((avoided.jazz || 0) < (free.jazz || 0) / 2, `jazz ${free.jazz} → ${avoided.jazz}`);
  const d = designTrack(ctx);
  assert.match(d.id, /^gen-/);
  assert.ok(d.bpm >= 60 && d.bpm <= 140 && d.prog.length === 4);
  const first = recommendTracks('emotional', ctx)[0].id;
  assert.notEqual(recommendTracks('emotional', { ...ctx, avoid: [first] })[0].id, first);
});

test('썸네일·자막 디자인: 10가지 이상, 기울기·이중 테두리·배경 그래픽이 렌더링에 들어감', async () => {
  const { COVER_DESIGNS, overlaySvg } = await import('../shared/cover.js');
  const { captionLayout, FONT_ADV } = await import('../shared/timeline.js');
  const { fontRegistry } = await import('../server/lib/fonts.js');
  assert.ok(Object.keys(COVER_DESIGNS).length >= 10);
  assert.ok(Object.keys(SUBTITLE_STYLES).length >= 10);
  // 디자인·자막에 쓰인 폰트는 모두 실제 파일이 있고 글자 폭 정보도 있음
  const fonts = Object.fromEntries(fontRegistry().map((f) => [f.id, f]));
  for (const d of Object.values(COVER_DESIGNS)) for (const st of [d.title, d.sub]) assert.ok(fonts[st.font]?.available && FONT_ADV[st.font], st.font);
  for (const st of Object.values(SUBTITLE_STYLES)) assert.ok(fonts[st.font]?.available && FONT_ADV[st.font], st.font);
  const svg = overlaySvg(COVER_DESIGNS.magazine.overlay);
  assert.match(svg, /linearGradient/);
  assert.match(svg, /stroke-width="6"/);
  assert.equal(overlaySvg(null), null);
  // 너무 긴 큰 제목은 화면 폭에 맞게 줄어듦
  const big = captionLayout({ lines: ['아주아주긴제목이에요정말로길어요'], position: 0.5, isCover: true }, { ...COVER_DESIGNS.bold.title }, 'all');
  assert.ok(big.size < COVER_DESIGNS.bold.title.size);
  const ass = buildAss({ platform: 'all', subtitleStyle: SUBTITLE_STYLES.sticker, captions: [{ id: 'a', lines: ['스티커'], start: 0, end: 2, position: 'middle' }, { id: 'b', lines: ['다이어리'], start: 2, end: 4, position: 'middle', styleOverride: SUBTITLE_STYLES.diary }], texts: [] });
  assert.ok(ass.includes('Dialogue: 1,')); // 바깥 테두리 층
  assert.match(ass, /\\frz2\.00/); // 다이어리: 시계 방향 2도 (ASS는 반시계가 +)
});

test('어디서나 접속: 이 PC만 로그인 없이, 원격은 비밀번호·초대·공유 링크로만', async () => {
  const A = await import('../server/lib/access.js');
  const req = (host, extra = {}, addr = '127.0.0.1') => ({ headers: { host, ...extra }, socket: { remoteAddress: addr } });
  assert.equal(A.isRemote(req('localhost:5178')), false);
  assert.equal(A.isRemote(req('127.0.0.1:5178')), false);
  assert.equal(A.isRemote(req('abc.trycloudflare.com')), true); // 터널(cloudflared는 이 PC에서 접속하지만 주소가 다름)
  assert.equal(A.isRemote(req('localhost:5178', { 'x-forwarded-for': '1.2.3.4' })), true);
  assert.equal(A.isRemote(req('localhost:5178', {}, '192.168.0.5')), true); // 같은 와이파이의 다른 기기
  assert.equal(A.roleOf(req('localhost:5178')), 'owner');
  assert.equal(A.roleOf(req('abc.trycloudflare.com')), null);
  assert.throws(() => A.setPassword('short'), /8자/);
  A.setPassword('correct-horse-9');
  assert.ok(A.checkPassword('correct-horse-9') && !A.checkPassword('wrong-pass-00'));
  // 초대 링크 → 손님 세션, 초대 끝내면 바로 끊김
  const inv = A.createInvite({ label: '동생', days: 1 });
  let cookie = '';
  const res = { setHeader: (k, v) => { cookie = String(v).split(';')[0]; } };
  assert.ok(A.acceptInvite(req('abc.trycloudflare.com'), res, inv.token));
  assert.equal(A.roleOf(req('abc.trycloudflare.com', { cookie })), 'guest');
  A.deleteInvite(inv.token);
  assert.equal(A.roleOf(req('abc.trycloudflare.com', { cookie })), null);
  assert.equal(A.acceptInvite(req('abc.trycloudflare.com'), res, 'nope'), false);
  // 공유 링크
  const sh = A.createShare({ projectId: 'p_x', renderId: 'r_1', title: '테스트', days: 30 });
  assert.equal(A.getShare(sh.token, { count: true }).views, 1);
  A.deleteShare(sh.token);
  assert.equal(A.getShare(sh.token), null);
});

test('내레이션: 문장이 겹치면 말을 빠르게 하지 않고 장면을 늘려서 다 들리게', async () => {
  const { fitTimelineToNarration } = await import('../server/lib/planner.js');
  const { estimateSpeechSec } = await import('../shared/timeline.js');
  assert.ok(Math.abs(estimateSpeechSec('바삭한 치킨에 치즈가 듬뿍 올라가 있어요') - 3.3) < 0.6);
  const sc = (id, d) => ({ id, duration: d, mediaId: id, transitionOut: { type: 'cut', duration: 0 } });
  const tl = {
    scenes: [sc('a', 1.5), sc('b', 1.5), sc('c', 1.5), sc('d', 2)],
    captions: [
      { id: 'c1', sceneId: 'a', sceneIds: ['a'], lines: ['하나'], start: 0, end: 1.4 },
      { id: 'c2', sceneId: 'b', sceneIds: ['b', 'c'], lines: ['둘'], start: 1.65, end: 4.4 },
      { id: 'c3', sceneId: 'd', sceneIds: ['d'], lines: ['셋'], start: 4.65, end: 6.4 },
    ],
    texts: [], sfx: [{ id: 'f', time: 4.6 }],
    narration: { enabled: true, rate: 1, segments: [
      { id: 'n1', text: '이 집 치킨은 진짜 바삭바삭하고 맛있었어요', start: 0.15, duration: 4.2, file: 'x.mp3', textUsed: '이 집 치킨은 진짜 바삭바삭하고 맛있었어요' },
      { id: 'n2', text: '치즈 소스도 듬뿍', start: 1.65, duration: 1.4, file: 'y.mp3', textUsed: '치즈 소스도 듬뿍' },
      { id: 'n3', text: '또 갈래요', start: 4.8, duration: 1.0, file: 'z.mp3', textUsed: '또 갈래요' },
    ] },
  };
  const r = fitTimelineToNarration(tl);
  assert.ok(r.changed && r.after > r.before);
  const segs = tl.narration.segments.slice().sort((a, b) => a.start - b.start);
  for (let k = 0; k < segs.length - 1; k++) assert.ok(segs[k].start + segs[k].duration + 0.25 <= segs[k + 1].start + 1e-6, `겹침 ${segs[k].id}`);
  const last = segs[segs.length - 1];
  assert.ok(last.start + last.duration <= r.after + 1e-6);
  // 첫 장면이 늘어났고, 뒤 자막·효과음도 같이 밀림
  assert.ok(tl.scenes[0].duration > 1.5);
  assert.ok(tl.captions[1].start > 1.65 && tl.sfx[0].time > 4.6);
  // 이미 충분하면 그대로
  assert.equal(fitTimelineToNarration(tl).changed, false);
});

test('바로 열기: ggaebi.localhost는 이 PC, 바로가기·자동 실행 스크립트 내용', async () => {
  const A = await import('../server/lib/access.js');
  const L = await import('../server/lib/launcher.js');
  const req = (host, addr = '127.0.0.1') => ({ headers: { host }, socket: { remoteAddress: addr } });
  assert.equal(A.isRemote(req('ggaebi.localhost:5178')), false);
  assert.equal(A.isRemote(req('ggaebi.localhost:5178', '10.0.0.3')), true); // 다른 기기에서 온 요청은 여전히 원격
  assert.equal(A.isRemote(req('ggaebi.localhost.evil.com:5178')), true);
  const root = 'C:\\Users\\me\\바탕 화면\\ggaebi "test"';
  const vbs = L.startupVbs(root);
  assert.match(vbs, /open-ggaebi\.vbs"" \/background", 0, False/);
  assert.ok(vbs.includes('ggaebi ""test""')); // VBScript 안의 따옴표는 두 번
  const ps = L.shortcutPowerShell("C:\\it's\\깨비");
  assert.ok(ps.includes("'C:\\it''s\\깨비'")); // PowerShell 작은따옴표 이스케이프
  assert.match(ps, /깨비 숏폼 메이커\.lnk/);
  assert.match(L.macPlist('/Users/me/gg', '/usr/local/bin/node'), /<key>RunAtLoad<\/key><true\/>/);
});

test('동영상 장면 나누기: 컷 찾기·긴 구간 나누기·베스트 순간·컷 안 넘기', async () => {
  const V = await import('../server/lib/videoShots.js');
  // 0~4초 비슷한 화면 → 4초에 확 바뀜 → 4~12초 (길어서 둘로 나뉨)
  const samples = [];
  for (let t = 0.25; t < 12; t += 0.5) samples.push({ t, diff: Math.abs(t - 4.25) < 0.01 ? 90 : 3, sharpness: t === 2.25 ? 100 : t === 9.25 ? 120 : 40, brightness: 0.5 });
  const shots = V.segmentShots(samples, 12);
  assert.equal(shots[0].start, 0);
  assert.ok(Math.abs(shots[1].start - 4) < 0.01 && shots[1].cut, '4초 컷');
  assert.ok(shots.every((s) => s.end - s.start <= 5.01), '한 구간 5초 이하');
  assert.equal(shots[0].bestT, 2.25); // 가장 선명한 순간
  const m = { duration: 12, shots: shots.map((s, i) => ({ ...s, id: `s${i + 1}` })) };
  assert.equal(V.shotLimit(m, 's1'), 4); // 다음 실제 컷
  assert.equal(V.shotLimit(m, 's2'), 12); // 이어지는 구간(컷 아님)은 영상 끝까지
  // 베스트 순간이 가운데, 구간·컷 안에서
  const t = V.trimForShot(m.shots[0], 2, 1, 4);
  assert.ok(t >= 0 && t + 2 <= 4 && Math.abs(t + 1 - 2.25) < 0.01);
  // 컷까지 남은 길이보다 긴 장면은 살짝 느리게
  assert.equal(V.fitSpeedToShot(m, m.shots[0], 5, 1), 0.8);
  assert.equal(V.fitSpeedToShot(m, m.shots[0], 3, 1), 1);
  assert.deepEqual(V.parseShotRef('m_ab#s2'), { mediaId: 'm_ab', shotId: 's2' });
  const exp = V.expandVideoShots([{ id: 'm_v', kind: 'video', duration: 12, shots: m.shots }, { id: 'm_p', kind: 'image' }]);
  assert.deepEqual(exp.map((x) => x.id), [...m.shots.map((s) => `m_v#${s.id}`), 'm_p']);
});

test('가게 이름으로 찾기: 조사 결과를 본문으로, 말투는 기본 내가 다녀온 말투 + 전하는 말투 선택', async () => {
  const { fromPlaceResearch } = await import('../server/lib/blog.js');
  const { withWebSource, webSourceRule } = await import('../server/lib/ai.js');
  const { toneSamples } = await import('../server/lib/pipeline.js');
  const research = {
    report: '## 확인한 가게\n이름: 깨비네 파스타\n주소: 서울 성동구 1\n## 방문자 후기에서 많이 나온 말\n- 좋았던 점: 소스가 진하다는 후기가 많아요',
    found: { name: '깨비네 파스타', address: '서울 성동구 1', category: '맛집', confidence: 'high' },
    sources: [{ url: 'https://map.example.com/1', title: '지도' }],
    cost: 0.1,
  };
  const raw = fromPlaceResearch({ name: '깨비네', location: '성수동', notes: '기념일에 다녀왔어요. 파스타가 정말 맛있었어요!', research });
  assert.equal(raw.kind, 'place');
  assert.equal(raw.title, '깨비네 파스타');
  assert.match(raw.text, /## 내 메모/);
  assert.equal(raw.places[0].address, '서울 성동구 1');
  assert.equal(raw.research.sources.length, 1);
  // 말투 참고는 내 메모에서만 (후기 문장 '많아요'는 제외)
  const tone = toneSamples(raw);
  assert.ok(tone.length >= 1 && tone.every((t) => raw.userNotes.includes(t)));
  const blog = withWebSource(ruleAnalyzeBlog(raw), raw);
  assert.equal(blog.sourceKind, 'web');
  assert.equal(blog.placeName || blog.address, blog.placeName ? blog.placeName : '서울 성동구 1');
  assert.equal(raw.voiceMode, 'first');
  assert.equal(blog.voiceMode, 'first');
  assert.match(webSourceRule('first'), /직접 다녀와서 경험한 것처럼 1인칭/);
  assert.match(webSourceRule('relay'), /'~래요'.*전하는 말투로/);
  const relay = fromPlaceResearch({ name: '깨비네', notes: '', research, voiceMode: 'relay' });
  assert.equal(withWebSource({}, relay).voiceMode, 'relay');
});

test('속도 개선: AI 묶음 동시 요청은 결과 순서를 지키고, 동시에 최대 개수까지만', async () => {
  const { mapLimit } = await import('../server/lib/ai.js');
  let now = 0, peak = 0;
  const out = await mapLimit([30, 5, 20, 1, 10], 3, async (ms, i) => {
    now++; peak = Math.max(peak, now);
    await new Promise((r) => setTimeout(r, ms));
    now--;
    return i * 10;
  });
  assert.deepEqual(out, [0, 10, 20, 30, 40]);
  assert.equal(peak, 3);
});

test('배경음악 음량 맞추기: 1kHz 기준음으로 라우드니스(LUFS) 측정이 표준값과 맞고, -16 LUFS로 맞춰짐', async () => {
  const { integratedLoudness, normalizeLoudness } = await import('../server/lib/music/loudness.js');
  const sr = 48000, n = sr * 5;
  const sine = (amp) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * 997 * i) / sr));
  // EBU 기준: 0 dBFS 997Hz 사인파를 한 채널에 → -3.01 LUFS
  const one = integratedLoudness([sine(1), new Float32Array(n)], sr);
  assert.ok(Math.abs(one - -3.01) < 0.2, `측정값 ${one}`);
  const ch = [sine(0.5), sine(0.5)];
  const r = normalizeLoudness(ch, sr, -16);
  assert.ok(Math.abs(integratedLoudness(ch, sr) - -16) < 0.05, `맞춘 뒤 ${integratedLoudness(ch, sr)} (gain ${r.gainDb})`);
});

test('내레이션 말투 규칙: 사람 말투 지침과 AI 말투 금지 목록이 들어 있음', async () => {
  const { NARRATION_VOICE } = await import('../server/lib/ai.js');
  assert.match(NARRATION_VOICE, /AI가 쓴 대본/);
  for (const w of ['선사해요', '풍미 가득한', '강력 추천합니다', '근데', '~더라고요']) assert.ok(NARRATION_VOICE.includes(w), w);
});

test('사용량 기록: 파일에 쌓이고 프로젝트·누가 썼는지·음성 무료 한도까지 요약', async () => {
  const { recordUsage, usageSummary, withUsageContext, ttsTier } = await import('../server/lib/usage.js');
  assert.equal(ttsTier('ko-KR-Neural2-A'), 'neural2');
  assert.equal(ttsTier('ko-KR-Chirp3-HD-Aoede'), 'chirp');
  assert.equal(ttsTier('ko-KR-Wavenet-B'), 'wavenet');
  await withUsageContext({ projectId: 'p_a', role: 'owner' }, async () => {
    await Promise.resolve();
    recordUsage({ service: 'claude', purpose: 'video-plan', model: 'm', inputTokens: 1000, outputTokens: 500, costUsd: 0.02 });
    recordUsage({ service: 'tts', purpose: 'narration', tier: 'neural2', chars: 300, costUsd: 300 / 1e6 * 16 });
  });
  withUsageContext({ projectId: 'p_b', role: 'guest' }, () => recordUsage({ service: 'gemini', purpose: 'outro-bg', images: 1, costUsd: 0.039 }));
  recordUsage({ service: 'claude', purpose: 'place-research', costUsd: 0.01 }); // 프로젝트 밖
  const s = usageSummary({ projectTitle: (id) => (id === 'p_a' ? '맛집' : null) });
  assert.equal(s.totals.all, +(0.02 + 0.0048 + 0.039 + 0.01).toFixed(4));
  assert.equal(s.totals.today, s.totals.all);
  assert.equal(s.byProject.find((p) => p.projectId === 'p_a').title, '맛집');
  assert.equal(s.byProject.find((p) => p.projectId === 'p_a').calls, 2);
  assert.equal(s.byWho.find((w) => w.key === 'guest').costUsd, 0.039);
  assert.equal(s.tts[0].chars, 300);
  assert.equal(s.tts[0].overUsd, 0); // 무료 100만 자 안
  assert.equal(s.daily.length, 30);
  assert.equal(s.daily.at(-1).costUsd, s.totals.all);
  assert.equal(s.recent[0].purpose, 'place-research');
});

test('제품 리뷰: 제품 규칙·출처 말투가 붙고, 조사 내용이 제품 원문으로 바뀜', async () => {
  const { domainBlock, webSourceRule, placeSourceNote, withWebSource } = await import('../server/lib/ai.js');
  const { fromProductResearch } = await import('../server/lib/blog.js');
  assert.equal(domainBlock({ category: 'restaurant' }), '');
  assert.match(domainBlock({ category: 'product' }), /제품 리뷰 영상/);
  assert.match(domainBlock({ category: 'product' }), /효능 과장 금지/);
  assert.match(webSourceRule('first', 'product'), /직접 써 본 것처럼/);
  assert.match(webSourceRule('relay', 'product'), /전하는 말투로/);
  assert.match(webSourceRule('first'), /직접 다녀와서/); // 가게는 그대로
  assert.match(placeSourceNote('first', 'product'), /제품 정보/);
  const raw = fromProductResearch({ name: '깨비 이어폰', detail: '화이트', notes: '2주 써 봤어요', research: { report: '## 확인한 제품\n이름: 깨비 이어폰 2', found: { name: '깨비 이어폰 2', confidence: 'high' }, sources: [], cost: 0.1 } });
  assert.equal(raw.kind, 'product');
  assert.equal(raw.title, '깨비 이어폰 2');
  assert.match(raw.text, /## 내 메모 \(내가 직접 써 본 경험\)/);
  const blog = withWebSource({ category: 'other', placeName: null }, raw);
  assert.equal(blog.category, 'product');
  assert.equal(blog.webKind, 'product');
  assert.equal(blog.placeName, '깨비 이어폰 2');
});

test('스타일: 새 영상 스타일마다 음악·커버·엔딩·자막·색감이 연결돼 있고, 제품은 맞는 스타일 추천', async () => {
  const { VIDEO_STYLES, SUBTITLE_STYLES, COLOR_PRESETS, MOODS, ruleRecommendStyle } = await import('../server/lib/styles.js');
  const { coverDesignsForStyle, COVER_DESIGNS, OUTRO_PALETTES } = await import('../shared/cover.js');
  const { TRANSITIONS, MOTIONS } = await import('../shared/timeline.js');
  assert.ok(Object.keys(VIDEO_STYLES).length >= 16);
  assert.ok(MOODS.length >= 15);
  for (const v of Object.values(VIDEO_STYLES)) {
    assert.ok(SUBTITLE_STYLES[v.subtitle], `${v.id} 자막 ${v.subtitle}`);
    assert.ok(COLOR_PRESETS[v.color], `${v.id} 색감 ${v.color}`);
    assert.ok(OUTRO_PALETTES[v.id], `${v.id} 엔딩`);
    for (const d of coverDesignsForStyle(v.id)) assert.ok(COVER_DESIGNS[d], `${v.id} 커버 ${d}`);
    for (const t of v.transitions) assert.ok(TRANSITIONS[t], `${v.id} 전환 ${t}`);
    for (const m of v.motions) assert.ok(MOTIONS[m], `${v.id} 움직임 ${m}`);
  }
  assert.equal(ruleRecommendStyle({ category: 'product', features: ['노이즈 캔슬링 이어폰'] }, []).styleId, 'tech');
  assert.equal(ruleRecommendStyle({ category: 'product', placeName: '촉촉 선크림' }, []).styleId, 'beauty');
  assert.equal(ruleRecommendStyle({ category: 'product', placeName: '캠핑 의자' }, []).styleId, 'unboxing');
});

test('자막 말투 점검: AI·광고 같은 자막은 찾아내고, 사람 말투 자막은 그대로 둠', async () => {
  const { captionToneIssues, repeatedEndings, naturalizeCaption } = await import('../server/lib/captionTone.js');
  for (const stiff of [['따뜻한 조명의', '아늑한 공간'], ['차분하고 고급스러운', '인테리어'], ['특별한 경험을', '선사하는 곳'], ['다양하게 구성된', '코스 메뉴'], ['트러플 향을', '느낄 수 있는 파스타'], ['신선한 재료를', '제공합니다']]) {
    assert.ok(captionToneIssues(stiff).length > 0, `딱딱한 자막을 못 찾음: ${stiff.join(' ')}`);
  }
  for (const ok of [['소스가 꾸덕해서', '계속 손이 가요'], ['이 육즙 보이세요?'], ['트러플 크림 파스타', '24,000원이에요'], ['창가 자리 노리세요'], ['겉바속촉 그 자체'], ['한 입 먹고..'], ['생각보다 엄청 가벼워요'], ['기념일 장소 고민이죠?'], ['성수에서 조용히', '밥 먹고 싶다면']]) {
    assert.deepEqual(captionToneIssues(ok), [], `자연스러운 자막을 딱딱하다고 함: ${ok.join(' ')}`);
  }
  assert.deepEqual(repeatedEndings([['좋아요'], ['맛있어요'], ['많아요'], ['보세요?']]), [2]);
  assert.deepEqual(repeatedEndings([['좋아요'], ['맛있더라고요'], ['보세요?']]), []);
  assert.equal(naturalizeCaption('따뜻한 조명의 아늑한 공간'), '따뜻한 조명의 아늑한 공간이에요');
  assert.equal(naturalizeCaption('고급스러운 인테리어'), '고급스러운 인테리어예요');
  assert.equal(naturalizeCaption('소스가 꾸덕해요'), '소스가 꾸덕해요');
  assert.equal(naturalizeCaption('트러플 크림 파스타\n24,000원이에요'), '트러플 크림 파스타\n24,000원이에요');
  // 규칙 기반 후킹도 광고 문구('~한 곳') 대신 말 걸듯
  for (const h of ruleHooks({ category: 'restaurant', region: '서울 성수동', menus: [{ name: '파스타' }], recommendedFor: ['기념일'], interior: '원목' })) {
    assert.ok(!/곳$/.test(h.text), `후킹이 광고 문구로 끝남: ${h.text}`);
  }
});

test('영상 길이 바꾸기: 편집 그대로 장면 길이만 맞추고, 너무 짧으면 덜 중요한 장면을 뺌', async () => {
  const { retimeTimeline } = await import('../server/lib/planner.js');
  const media = [...Array(8)].map((_, i) => ({ id: `m${i}`, kind: i === 3 ? 'video' : 'image', duration: i === 3 ? 3 : undefined, ai: { hookScore: i / 10 } }));
  const mk = () => {
    const scenes = media.map((m, i) => ({ id: `s${i}`, mediaId: m.id, duration: 2.5, trimIn: 0, speed: 1, isHighlight: i === 5, transitionOut: { type: 'cut', duration: 0 } }));
    let t = 0;
    const captions = scenes.map((s, i) => { const c = { id: `c${i}`, sceneId: s.id, lines: ['자막'], start: t + 0.1, end: t + s.duration - 0.1 }; t += s.duration; return c; });
    return { styleId: 'emotional', scenes, captions, texts: [], sfx: [], music: { enabled: false }, total: 20 };
  };
  const tl = mk();
  const r = retimeTimeline({ media }, tl, 12);
  assert.equal(r.dropped.length, 0);
  assert.ok(Math.abs(tl.total - 12) < 0.05, `12초가 아님: ${tl.total}`);
  assert.equal(tl.captions.length, 8);
  assert.ok(tl.captions.every((c) => c.end <= tl.total + 0.01 && c.start < c.end));
  const long = mk();
  retimeTimeline({ media }, long, 40);
  assert.ok(Math.abs(long.total - 40) < 0.05);
  assert.ok(long.scenes[3].duration <= 3.01, '동영상은 원본(3초)보다 길게 늘리면 안 됨');
  const short = mk();
  const r2 = retimeTimeline({ media }, short, 5);
  assert.ok(r2.dropped.length > 0);
  const ids = short.scenes.map((s) => s.id);
  for (const keep of ['s0', 's5', 's7']) assert.ok(ids.includes(keep), `${keep}(첫·하이라이트·마지막 장면)이 빠짐`);
  assert.ok(short.captions.every((c) => c.sceneId && ids.includes(c.sceneId)));
});

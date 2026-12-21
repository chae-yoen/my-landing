// 깨비의 AI 블로그 메이트 - API 서버
// - Claude API 키는 서버 환경 변수(.env)에만 저장하고 브라우저로 보내지 않음
// - 사진/원고는 서버에 저장하지 않음 (요청 처리 중에만 메모리에 있다가 Claude API로 전달)
import { envInfo, describeKey } from './env.js';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AppError, callClaude, checkConnection, isConfigured, MODEL } from './claude.js';
import * as P from './prompts.js';
import { fetchNaverPost } from './naver.js';
import { getStatus, openLogin, publishDraft } from './naverPublisher.js';
import { bridgeMain } from '../src/lib/naverBridge.js';
import { findPlaces, keywordVolumes, providerStatus } from './providers.js';
import { callGpt, listGptModels, openaiConfigured } from './openai.js';
import * as store from './store.js';
import { authRequired, checkPassword, clearCookie, sessionCookie, tooManyAttempts, userFromRequest } from './auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const isDev = process.argv.includes('--dev');
const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';

// CLOUD=1: Render 같은 클라우드 서버 (네이버 자동 입력 끔, 로그인 필수, 서버에 저장)
const CLOUD = process.env.CLOUD === '1';
const REMOTE_URL = (process.env.REMOTE_URL || '').replace(/\/+$/, ''); // PC 버전이 클라우드 데이터를 쓸 때
if (CLOUD && !authRequired()) {
  console.error('클라우드 모드에서는 USERS 환경 변수(이름:비밀번호)를 꼭 설정해야 해요. 아무나 접속해서 API 비용이 나가지 않게 막기 위해서예요');
  process.exit(1);
}
if (CLOUD && !store.DATA_DIR) {
  console.error('클라우드 모드에서는 DATA_DIR(저장 디스크 경로)을 설정해야 해요');
  process.exit(1);
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '80mb' }));

// ── 로그인 확인 (USERS 가 설정된 경우만)
const PUBLIC_API = ['/api/health', '/api/login', '/api/logout'];
app.use('/api', (req, res, next) => {
  req.user = userFromRequest(req) || (authRequired() ? null : 'local');
  if (!authRequired() || req.user || PUBLIC_API.includes(req.originalUrl.split('?')[0]) || req.originalUrl.startsWith('/api/public/')) return next();
  res.status(401).json({ ok: false, error: { message: '로그인이 필요해요', code: 'login_required', retryable: false } });
});

app.post('/api/login', (req, res) => {
  const ip = req.ip || 'unknown';
  if (tooManyAttempts(ip)) return res.status(429).json({ ok: false, error: { message: '로그인 시도가 너무 많아요. 10분 뒤에 다시 해 주세요', code: 'rate_limit' } });
  const user = checkPassword((req.body?.name || '').trim(), req.body?.password || '');
  if (!user) return res.status(401).json({ ok: false, error: { message: '이름이나 비밀번호가 맞지 않아요', code: 'bad_login', retryable: false } });
  res.setHeader('Set-Cookie', sessionCookie(user, req.secure));
  res.json({ ok: true, user });
});
app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', clearCookie(req.secure));
  res.json({ ok: true });
});

const route = (fn) => async (req, res) => {
  const started = Date.now();
  try {
    const out = await fn(req.body || {}, req);
    res.json({ ok: true, ...out, elapsedMs: Date.now() - started });
  } catch (err) {
    const e = err instanceof AppError ? err : new AppError(err.message || String(err), { status: 500, code: 'error' });
    console.error(`[${req.path}]`, e.code, e.message, e.detail || '');
    res.status(e.status || 500).json({ ok: false, error: { message: e.message, code: e.code, detail: e.detail, retryable: e.retryable } });
  }
};

// 토큰 사용량 → 화면에서 비용 추정에 사용
const usageOf = (u) =>
  u
    ? {
        model: MODEL,
        input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0),
        output: u.output_tokens || 0,
        webSearches: u.server_tool_use?.web_search_requests || 0,
      }
    : null;

const need = (cond, msg) => {
  if (!cond) throw new AppError(msg, { status: 400, code: 'invalid_input', retryable: false });
};

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    configured: isConfigured(),
    model: MODEL,
    webSearch: isConfigured() && (process.env.WEB_SEARCH || 'on') !== 'off',
    storage: store.storageMode() === 'browser' ? 'browser' : 'server',
    remote: REMOTE_URL || null,
    cloud: CLOUD,
    authRequired: authRequired(),
    user: req.user && req.user !== 'local' ? req.user : null,
    naverAutomation: !CLOUD,
    naverBase: process.env.NAVER_BASE_URL || undefined,
    providers: { ...providerStatus(), openai: openaiConfigured() },
  });
});

// ── 서버 저장소 (클라우드) / 원격 저장소 연결 (PC 버전 → 클라우드)
if (REMOTE_URL) {
  // 한글 이름도 보낼 수 있게 URL 인코딩
  const remoteAuth = `Bearer ${encodeURIComponent(`${process.env.REMOTE_USER || ''}:${process.env.REMOTE_PASSWORD || ''}`)}`;
  const forward = async (req, res) => {
    try {
      const r = await fetch(`${REMOTE_URL}${req.originalUrl}`, {
        method: req.method,
        headers: { 'Content-Type': 'application/json', Authorization: remoteAuth },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(req.body || {}),
      });
      res.status(r.status).type('application/json').send(await r.text());
    } catch (e) {
      res.status(502).json({ ok: false, error: { message: `클라우드 서버(${REMOTE_URL})에 연결하지 못했어요: ${e.cause?.code || e.message}`, code: 'remote' } });
    }
  };
  app.all(['/api/store/*', '/api/share', '/api/share/*'], forward);
}
const needStore = () => {
  if (!store.DATA_DIR) throw new AppError('이 서버는 브라우저 저장 모드예요', { status: 400, code: 'no_store', retryable: false });
};
app.get('/api/store/posts', route(async (_b, req) => (needStore(), { posts: store.listPosts(req.user, { full: req.query.full === '1' }) })));
app.get('/api/store/posts/:id', route(async (_b, req) => (needStore(), { post: store.getPost(req.user, req.params.id) })));
app.put('/api/store/posts/:id', route(async (body, req) => (needStore(), store.savePost(req.user, { ...body.post, id: req.params.id }), {})));
app.delete('/api/store/posts/:id', route(async (_b, req) => (needStore(), store.deletePost(req.user, req.params.id), {})));
app.delete('/api/store/posts', route(async (_b, req) => (needStore(), store.clearPosts(req.user), {})));
app.get('/api/store/kv/:key', route(async (_b, req) => (needStore(), { value: store.kvGet(req.user, req.params.key) ?? null })));
app.put('/api/store/kv/:key', route(async (body, req) => (needStore(), store.kvSet(req.user, req.params.key, body.value), {})));
app.delete('/api/store/kv/:key', route(async (_b, req) => (needStore(), store.kvDel(req.user, req.params.key), {})));
app.get('/api/store/usage', route(async (_b, req) => (needStore(), { bytes: store.usageBytes(req.user) })));

// ── 공유 링크 (미리보기 전용)
app.post('/api/share', route(async ({ postId }, req) => {
  needStore();
  need(postId && store.getPost(req.user, postId), '공유할 글을 찾지 못했어요');
  return { token: store.createShare(req.user, postId) };
}));
app.get('/api/share/:postId', route(async (_b, req) => (needStore(), { token: store.findShareToken(req.user, req.params.postId) })));
app.delete('/api/share/:postId', route(async (_b, req) => (needStore(), store.revokeShare(req.user, req.params.postId), {})));
// 네이버 자동입력 북마크가 불러가는 코드 (로그인 불필요: 원고는 들어있지 않고, 원고는 깨비 브라우저의 블로그 메이트 탭에서 받아요)
app.get('/api/public/naver-bridge.js', (req, res) => {
  let app = '';
  try {
    app = new URL(String(req.query.app || '')).origin;
  } catch {
    /* 잘못된 주소 */
  }
  res.type('application/javascript').set('Cache-Control', 'no-store').set('Access-Control-Allow-Origin', '*');
  if (!app || app === 'null') return res.send("alert('깨비 자동입력 북마크 주소가 올바르지 않아요. 블로그 메이트에서 다시 설치해 주세요')");
  res.send(`(${bridgeMain.toString()})(${JSON.stringify(app)});`);
});
app.get('/api/public/share/:token', route(async (_b, req) => {
  needStore();
  const data = store.getShared(req.params.token);
  if (!data) throw new AppError('공유가 취소됐거나 없는 링크예요', { status: 404, code: 'not_found', retryable: false });
  return data;
}));

// 연결 진단: 실제로 API에 키 확인 요청 (비용 없음)
app.get(
  '/api/check',
  route(async () => {
    const info = { key: describeKey(), keySource: envInfo.keySource, envFileFound: envInfo.envFileFound, baseUrl: process.env.ANTHROPIC_BASE_URL || '', model: MODEL };
    try {
      await checkConnection();
      return { info, connected: true };
    } catch (e) {
      return { info, connected: false, error: { message: e.message, detail: e.detail, code: e.code } };
    }
  }),
);

// 1. 매장 정보 조사
app.post(
  '/api/research',
  route(async ({ name, address, userFacts, jobId }) => {
    need(name && address, '가게명과 주소를 입력해 주세요');
    const progress = (m) => jobId && setProgress(jobId, m);
    progress('📍 네이버·카카오 공식 장소 정보 확인 중');
    if ((process.env.WEB_SEARCH || 'on') === 'off')
      throw new AppError('웹 검색이 꺼져 있어요 (WEB_SEARCH=off). 매장 정보를 직접 입력해 주세요', { status: 503, code: 'search_off', retryable: false });
    // 네이버·카카오 장소 API 키가 있으면 먼저 공식 데이터 조회 → Claude 조사에 근거로 제공
    const st = providerStatus();
    const official = st.naverSearch || st.kakaoLocal ? await findPlaces(name, address) : null;
    progress('🌐 웹에서 영업시간·주차·예약 정보 찾는 중');
    const { data, searchResults, usage } = await callClaude({ ...P.researchTask({ name, address, places: official?.places || [], userFacts: (userFacts || '').slice(0, 3000) }), onProgress: progress });
    progress('✅ 정리 중');
    // 검색 도구가 실제로 반환한 URL만 출처 목록에 남김 (모델이 만든 URL 검증)
    const seen = new Set(searchResults.map((r) => r.url));
    const sources = (data.sources || []).map((s) => ({ ...s, verifiedBySearch: seen.has(s.url) }));
    return {
      research: { ...data, sources, searchResults: searchResults.slice(0, 30), officialPlaces: official, checkedAt: new Date().toISOString() },
      usage: usageOf(usage),
    };
  }),
);

// 오래 걸리는 작업의 진행 상황 (화면에서 1.5초마다 확인)
const progressMap = new Map();
function setProgress(jobId, message) {
  const cur = progressMap.get(jobId) || { steps: [] };
  cur.message = message;
  cur.steps = [...cur.steps, message].slice(-8);
  cur.at = Date.now();
  progressMap.set(jobId, cur);
  for (const [k, v] of progressMap) if (Date.now() - v.at > 30 * 60 * 1000) progressMap.delete(k);
}
app.get('/api/progress/:jobId', (req, res) => res.json({ ok: true, ...(progressMap.get(req.params.jobId) || { message: '', steps: [] }) }));

// 1-1. 네이버·카카오 장소 API만으로 조회 (Claude 없이도 동작)
app.post(
  '/api/places',
  route(async ({ name, address }) => {
    need(name, '매장명을 입력해 주세요');
    const st = providerStatus();
    if (!st.naverSearch && !st.kakaoLocal) throw new AppError('네이버 검색 API나 카카오 로컬 API 키가 설정되지 않았어요 (환경 설정 참고)', { status: 503, code: 'no_provider', retryable: false });
    return await findPlaces(name, address || '');
  }),
);

// 1-2. 키워드 월간 검색량 (네이버 검색광고 API)
app.post(
  '/api/keywords/volume',
  route(async ({ keywords }) => {
    need(Array.isArray(keywords) && keywords.length, '검색량을 볼 키워드가 없어요');
    try {
      return await keywordVolumes(keywords);
    } catch (e) {
      throw new AppError(e.message, { status: e.status === 401 || e.status === 403 ? 401 : 502, code: 'keyword_volume', retryable: e.status !== 401 && e.status !== 403 });
    }
  }),
);

// 2. 사진 분석
app.post(
  '/api/photos/analyze',
  route(async ({ photos, startNumber = 1, storeName, memos }) => {
    need(Array.isArray(photos) && photos.length, '분석할 사진이 없어요');
    need(photos.length <= 10, '사진은 한 번에 10장까지 분석할 수 있어요');
    const { data, usage } = await callClaude(P.photosTask({ photos, startNumber, storeName, memos }));
    return { photos: data.photos, usage: usageOf(usage) };
  }),
);

// 글쓰기 작업: writer 가 'gpt' 면 GPT, 아니면 Claude (같은 프롬프트·스키마 사용)
const ctxTask = (builder) =>
  route(async (body) => {
    need(body.post, '포스팅 데이터가 없어요');
    const task = builder(body);
    if (body.writer === 'gpt') {
      const { data, usage } = await callGpt(task, body.gptModel);
      return { result: data, usage, writer: 'gpt' };
    }
    const { data, usage } = await callClaude(task);
    return { result: data, usage: usageOf(usage), writer: 'claude' };
  });

app.get('/api/openai/models', route(async () => ({ models: await listGptModels() })));

app.post('/api/titles', ctxTask(P.titlesTask));
app.post('/api/outline', ctxTask(P.outlineTask));
app.post('/api/body', ctxTask(P.bodyTask));
app.post('/api/section', ctxTask(P.sectionTask));
app.post('/api/paragraph', ctxTask(P.paragraphTask));
app.post('/api/keyword-fix', ctxTask(P.keywordFixTask));
app.post('/api/closing', ctxTask(P.closingTask));
app.post('/api/recommend', ctxTask(P.recommendTask));
app.post('/api/hashtags', ctxTask(P.hashtagsTask));

// 스타일 학습
app.post(
  '/api/style/analyze',
  route(async ({ posts, screenshots }) => {
    need((posts && posts.length) || (screenshots && screenshots.length), '분석할 원고나 스크린샷을 등록해 주세요');
    const { data, usage } = await callClaude(P.styleAnalyzeTask({ posts: posts || [], screenshots: screenshots || [] }));
    return { result: data, usage: usageOf(usage) };
  }),
);
app.post(
  '/api/style/learn-edits',
  route(async ({ pairs }) => {
    need(Array.isArray(pairs) && pairs.length, '비교할 수정 내역이 없어요');
    const { data, usage } = await callClaude(P.editLearnTask({ pairs: pairs.slice(0, 40) }));
    return { result: data, usage: usageOf(usage) };
  }),
);
app.post(
  '/api/style/fetch-url',
  route(async ({ url }) => {
    need(url, '블로그 주소를 입력해 주세요');
    try {
      return { post: await fetchNaverPost(url) };
    } catch (e) {
      throw new AppError(e.message, { status: 502, code: 'fetch_failed' });
    }
  }),
);

// 네이버 블로그로 보내기 (이 PC에서 브라우저를 띄워 글쓰기 화면에 넣음, 발행은 사용자가 직접)
app.post(
  '/api/naver/publish',
  route(async ({ blogId, title, blocks, withPhotos, saveAsDraft }) => {
    if (CLOUD) throw new AppError('네이버 자동 입력은 깨비 PC에서 켠 버전에서만 할 수 있어요 (클라우드 서버에는 크롬 창이 없어요)', { status: 400, code: 'cloud', retryable: false });
    need(blogId && /^[\w-]+$/.test(blogId), '네이버 블로그 아이디를 확인해 주세요');
    need(Array.isArray(blocks) && blocks.length, '올릴 내용이 없어요');
    try {
      return await publishDraft({ root, blogId, title, blocks, withPhotos: withPhotos !== false, saveAsDraft: saveAsDraft !== false });
    } catch (e) {
      throw new AppError(e.message, { status: 502, code: `naver_${e.step || 'error'}`, detail: e.screenshot ? `화면 캡처: ${e.screenshot}` : undefined });
    }
  }),
);
app.post(
  '/api/naver/login',
  route(async () => {
    try {
      return await openLogin(root);
    } catch (e) {
      throw new AppError(e.message, { status: 502, code: 'naver_browser' });
    }
  }),
);
app.get('/api/naver/status', (_req, res) => res.json({ ok: true, ...getStatus() }));

app.use('/api', (_req, res) => res.status(404).json({ ok: false, error: { message: '없는 API 경로예요', code: 'not_found' } }));

// 예상 못 한 오류가 나도 서버가 꺼지지 않게 기록만 남김
process.on('unhandledRejection', (e) => console.error('[처리 안 된 오류]', e?.stack || e));
process.on('uncaughtException', (e) => console.error('[예상 못 한 오류]', e?.stack || e));

async function start() {
  if (isDev) {
    const { createServer } = await import('vite');
    const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const dist = path.join(root, 'dist');
    if (!fs.existsSync(dist)) {
      console.error('dist 폴더가 없어요. 먼저 npm run build 를 실행해 주세요');
      process.exit(1);
    }
    app.use(express.static(dist));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  const server = app.listen(PORT, HOST, () => {
    console.log(`\n🌿 깨비의 AI 블로그 메이트 → http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`   Claude API: ${isConfigured() ? `키 있음 (${MODEL}) · 키가 맞는지는 환경 설정 → 연결 테스트로 확인` : '키 없음 - .env 에 ANTHROPIC_API_KEY 를 넣어 주세요'}`);
    console.log(`   키: ${describeKey()} · 출처: ${{ system: '컴퓨터 환경 변수 (.env 보다 우선!)', '.env': '.env 파일', none: '없음' }[envInfo.keySource]}${envInfo.envFileFound ? '' : ' · .env 파일을 찾지 못함'}`);
    if (process.env.ANTHROPIC_BASE_URL && !/^https:\/\/api\.anthropic\.com\/?$/.test(process.env.ANTHROPIC_BASE_URL)) console.log(`   ⚠️ ANTHROPIC_BASE_URL 이 설정돼 있어요: ${process.env.ANTHROPIC_BASE_URL}`);
    console.log('');
  });
  // 본문 생성·네이버 업로드는 5분 넘게 걸릴 수 있어서 요청 시간 제한 해제
  server.requestTimeout = 0;
  // 이미 켜져 있으면(자동 실행 + 아이콘 더블클릭 등) 조용히 종료
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.log(`이미 ${PORT}번 포트에서 서버가 실행 중이에요. 브라우저에서 http://127.0.0.1:${PORT} 을 열어 주세요`);
      process.exit(0);
    }
    console.error('[서버 시작 오류]', e);
    process.exit(1);
  });
}
start();

// 클라우드 버전 통합 테스트: 실제 서버를 CLOUD 모드로 띄워서 로그인·저장·공유·PC 연결 확인
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cloud-'));
const CLOUD_PORT = 5311;
const PC_PORT = 5312;
const C = `http://127.0.0.1:${CLOUD_PORT}`;
const PC = `http://127.0.0.1:${PC_PORT}`;
const procs = [];
const PIXEL = 'data:image/jpeg;base64,' + fs.readFileSync(new URL('./fixtures/pixel.jpg', import.meta.url)).toString('base64');

function start(env, port) {
  return new Promise((resolve, reject) => {
    const p = spawn('node', ['server/index.js'], { env: { ...process.env, ANTHROPIC_API_KEY: '', PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    procs.push(p);
    let log = '';
    const on = (d) => {
      log += d;
      if (log.includes('블로그 메이트')) resolve(p);
    };
    p.stdout.on('data', on);
    p.stderr.on('data', on);
    p.on('exit', (code) => reject(new Error(`서버 종료 ${code}: ${log}`)));
  });
}

before(async () => {
  if (!fs.existsSync('dist')) throw new Error('npm run build 를 먼저 실행해 주세요');
  await start({ CLOUD: '1', DATA_DIR: DATA, USERS: '깨비:pw-ggaebi,친구:pw-friend', SESSION_SECRET: 'test-secret' }, CLOUD_PORT);
  await start({ REMOTE_URL: C, REMOTE_USER: '깨비', REMOTE_PASSWORD: 'pw-ggaebi' }, PC_PORT);
});
after(() => procs.forEach((p) => p.kill()));

const j = (r) => r.json();
const login = async (name, password) => {
  const r = await fetch(`${C}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, password }) });
  return { status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0], body: await j(r) };
};

test('USERS 없이 클라우드 모드면 서버가 켜지지 않음 (아무나 접속 방지)', async () => {
  await assert.rejects(start({ CLOUD: '1', DATA_DIR: DATA, USERS: '' }, 5313), /USERS/);
});

test('로그인 전에는 API 막힘, 상태 확인은 열림', async () => {
  const h = await j(await fetch(`${C}/api/health`));
  assert.equal(h.cloud, true);
  assert.equal(h.authRequired, true);
  assert.equal(h.user, null);
  assert.equal(h.naverAutomation, false);
  assert.equal(h.storage, 'server');
  assert.equal((await fetch(`${C}/api/store/posts`)).status, 401);
  assert.equal((await fetch(`${C}/api/titles`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
});

test('비밀번호 틀리면 거절, 맞으면 쿠키 로그인 (비밀번호만 넣어도 됨)', async () => {
  assert.equal((await login('깨비', 'wrong')).status, 401);
  const ok = await login('', 'pw-ggaebi');
  assert.equal(ok.body.user, '깨비');
  assert.match(ok.cookie, /^bm_session=/);
  const h = await j(await fetch(`${C}/api/health`, { headers: { cookie: ok.cookie } }));
  assert.equal(h.user, '깨비');
  const forged = ok.cookie.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
  assert.equal((await fetch(`${C}/api/store/posts`, { headers: { cookie: forged } })).status, 401, '위조 쿠키 거절');
});

test('글·사진 저장 → 다른 기기에서 그대로, 사용자끼리 분리', async () => {
  const { cookie } = await login('깨비', 'pw-ggaebi');
  const H = { cookie, 'Content-Type': 'application/json' };
  const post = { id: 'p1', status: 'draft', input: { name: '골드참치' }, title: '길동 참치 맛집', photos: [{ id: 'ph1', name: 'a.jpg', dataUrl: PIXEL }], sections: [{ id: 's0', kind: 'intro', heading: '도입부', photoIds: ['ph1'], paragraphs: [{ id: 'x', text: '안녕하세요~!' }] }] };
  assert.equal((await fetch(`${C}/api/store/posts/p1`, { method: 'PUT', headers: H, body: JSON.stringify({ post }) })).status, 200);
  // 사진 없이 다시 저장해도 (자동 저장) 사진은 유지
  await fetch(`${C}/api/store/posts/p1`, { method: 'PUT', headers: H, body: JSON.stringify({ post: { ...post, title: '수정한 제목', photos: [{ id: 'ph1', name: 'a.jpg' }] } }) });
  const got = (await j(await fetch(`${C}/api/store/posts/p1`, { headers: H }))).post;
  assert.equal(got.title, '수정한 제목');
  assert.ok(got.photos[0].dataUrl.startsWith('data:image/jpeg;base64,'));
  const list = (await j(await fetch(`${C}/api/store/posts`, { headers: H }))).posts;
  assert.equal(list.length, 1);
  assert.ok(fs.existsSync(path.join(DATA, 'users', '깨비', 'photos', 'ph1.jpg')));
  await fetch(`${C}/api/store/kv/style`, { method: 'PUT', headers: H, body: JSON.stringify({ value: { version: 2, greeting: '안녕하세요~!' } }) });
  assert.equal((await j(await fetch(`${C}/api/store/kv/style`, { headers: H }))).value.greeting, '안녕하세요~!');
  const friend = await login('친구', 'pw-friend');
  const fl = (await j(await fetch(`${C}/api/store/posts`, { headers: { cookie: friend.cookie } }))).posts;
  assert.equal(fl.length, 0, '친구에게는 깨비 글이 안 보임');
});

test('공유 링크: 로그인 없이 미리보기, 취소하면 막힘', async () => {
  const { cookie } = await login('깨비', 'pw-ggaebi');
  const H = { cookie, 'Content-Type': 'application/json' };
  const { token } = await j(await fetch(`${C}/api/share`, { method: 'POST', headers: H, body: JSON.stringify({ postId: 'p1' }) }));
  assert.ok(token && token.length >= 12);
  const pub = await j(await fetch(`${C}/api/public/share/${token}`));
  assert.equal(pub.post.title, '수정한 제목');
  assert.ok(pub.post.photos[0].dataUrl);
  assert.equal(pub.post.versions, undefined);
  const page = await fetch(`${C}/share/${token}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<div id="root">/);
  await fetch(`${C}/api/share/p1`, { method: 'DELETE', headers: H });
  assert.equal((await fetch(`${C}/api/public/share/${token}`)).status, 404);
});

test('PC 버전이 클라우드 글을 그대로 사용 (REMOTE_URL)', async () => {
  const h = await j(await fetch(`${PC}/api/health`));
  assert.equal(h.storage, 'server');
  assert.equal(h.naverAutomation, true, 'PC에서는 네이버 자동 입력 가능');
  const list = (await j(await fetch(`${PC}/api/store/posts`))).posts;
  assert.equal(list[0].title, '수정한 제목');
  await fetch(`${PC}/api/store/posts/p2`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ post: { id: 'p2', title: 'PC에서 쓴 글', photos: [] } }) });
  const { cookie } = await login('깨비', 'pw-ggaebi');
  const cl = (await j(await fetch(`${C}/api/store/posts`, { headers: { cookie } }))).posts;
  assert.ok(cl.some((p) => p.title === 'PC에서 쓴 글'));
});

test('클라우드에서는 네이버 자동 입력 대신 안내', async () => {
  const { cookie } = await login('깨비', 'pw-ggaebi');
  const r = await fetch(`${C}/api/naver/publish`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ blogId: 'ggaeb_ee', blocks: [{ type: 'text', text: 'a' }] }) });
  assert.equal(r.status, 400);
  assert.match((await j(r)).error.message, /PC에서 켠 버전/);
});

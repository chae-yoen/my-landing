// 깨비 숏폼 메이커 실행 도우미 (start 파일·바탕화면 아이콘·자동 실행에서 사용)
//   node scripts/server-ctl.cjs launch [--open] [--setup]
//        → 켜져 있는데 예전 버전이면 끄고, 필요하면 부품 설치·화면 다시 만들기 후 창 없이 켜기 (--open: 브라우저 열기)
//   node scripts/server-ctl.cjs status   → 실행 중이면 0, 아니면 1
//   node scripts/server-ctl.cjs wait     → 켜질 때까지 기다림(최대 120초)
//   node scripts/server-ctl.cjs open     → 브라우저로 열기
//   node scripts/server-ctl.cjs stop     → 끄기
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { codeFingerprint, needsBuild } = require('./fingerprint.cjs');

const root = path.join(__dirname, '..');
const dataDir = process.env.GGAEBI_DATA_DIR || path.join(root, 'data');
let port = Number(process.env.PORT) || 0;
if (!port) {
  try { port = Number(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).port) || 0; } catch { /* 기본값 */ }
}
port = port || 5178;
const url = `http://localhost:${port}`;
const say = (m) => console.log(m);

function req(method, p, body) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, timeout: 2500, headers: { 'Content-Type': 'application/json', 'X-GG-Local': '1' } }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: s }));
    });
    r.on('error', () => resolve(null));
    r.on('timeout', () => { r.destroy(); resolve(null); });
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}
const running = async () => {
  const r = await req('GET', '/api/auth/me');
  return !!r && r.status === 200 && /"role"/.test(r.body);
};
const runningVersion = async () => {
  const r = await req('GET', '/api/version');
  try { return JSON.parse(r.body).fingerprint || null; } catch { return null; }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp(sec = 120) {
  for (let i = 0; i < sec * 2; i++) { if (await running()) return true; await sleep(500); }
  return false;
}
async function stop(keepTunnel = false) {
  if (!(await running())) return true;
  await req('POST', '/api/system/shutdown', { keepTunnel });
  for (let i = 0; i < 40; i++) { await sleep(300); if (!(await running())) return true; }
  return false;
}
function openBrowser() {
  const c = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(c[0], c[1], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* */ }
}
function npm(args) {
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  return r.status === 0;
}
function depsMissing() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) => !fs.existsSync(path.join(root, 'node_modules', n, 'package.json')));
}
function startServer() {
  const env = { ...process.env, GGAEBI_BACKGROUND: '1' };
  delete env.OPEN_BROWSER;
  // 이 도우미가 끝나도, 창을 닫아도 계속 돌도록 분리해서 창 없이 실행
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], { cwd: root, env, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

async function launch({ open, setup }) {
  const want = codeFingerprint();
  if (await running()) {
    const have = await runningVersion();
    if (have === want) {
      say('  깨비 숏폼 메이커가 이미 켜져 있어요.');
      if (open) openBrowser();
      return 0;
    }
    say('  🔄 새 버전으로 업데이트됐네요! 켜져 있던 예전 버전을 끄고 새 버전으로 다시 켤게요...');
    if (!(await stop(true))) { say('  예전 버전을 끄지 못했어요. 작업 관리자에서 node.exe를 끈 뒤 다시 실행해 주세요.'); return 1; }
  }
  const missing = depsMissing();
  if (missing.length) {
    say(`  [1/3] 필요한 프로그램을 설치하고 있어요 (${missing.join(', ')}). 처음이거나 업데이트 직후라면 몇 분 걸릴 수 있어요...`);
    if (!npm(['install'])) { say('  설치 중 오류가 났어요. 위 메시지를 확인해 주세요.'); return 1; }
  }
  if (needsBuild()) {
    say('  [2/3] 화면 파일을 새 버전으로 만들고 있어요...');
    if (!npm(['run', 'build'])) { say('  화면 파일을 만들지 못했어요. 위 메시지를 확인해 주세요.'); return 1; }
  }
  say('  [3/3] 깨비 숏폼 메이커를 창 없이 켜고 있어요...');
  startServer();
  if (!(await waitUp())) { say('  켜지지 않았어요. data/logs/server.log 파일 내용을 확인해 주세요.'); return 1; }
  if (setup) spawnSync(process.execPath, [path.join(root, 'scripts', 'setup-launch.mjs')], { cwd: root, stdio: 'inherit' });
  if (open) openBrowser();
  say(`  ✅ 켜졌어요! 👉 ${url}`);
  return 0;
}

(async () => {
  const cmd = process.argv[2];
  const flags = new Set(process.argv.slice(3));
  if (cmd === 'launch') {
    // 다시 시작 요청: 이전 서버(pid)가 완전히 꺼질 때까지 기다린 뒤 실행
    const after = process.argv.find((a) => a.startsWith('--after='));
    if (after) for (let i = 0; i < 40 && (await running()); i++) await sleep(300);
    process.exit(await launch({ open: flags.has('--open'), setup: flags.has('--setup') }));
  }
  if (cmd === 'status') process.exit((await running()) ? 0 : 1);
  if (cmd === 'wait') process.exit((await waitUp()) ? 0 : 1);
  if (cmd === 'open') { openBrowser(); say(`  👉 ${url}`); process.exit(0); }
  if (cmd === 'stop') {
    if (!(await running())) { say('  깨비 숏폼 메이커가 이미 꺼져 있어요.'); process.exit(0); }
    if (await stop()) { say('  깨비 숏폼 메이커를 껐어요. 👋'); process.exit(0); }
    say('  끄지 못했어요. 작업 관리자에서 node.exe를 종료해 주세요.');
    process.exit(1);
  }
  if (cmd === 'url') { say(url); process.exit(0); }
  say('사용법: node scripts/server-ctl.cjs launch [--open] [--setup] | status | wait | open | stop | url');
  process.exit(2);
})();

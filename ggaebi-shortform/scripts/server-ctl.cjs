// 깨비 숏폼 메이커 백그라운드 실행 도우미 (start/stop 파일에서 사용)
//   node scripts/server-ctl.cjs status   → 실행 중이면 0, 아니면 1
//   node scripts/server-ctl.cjs wait     → 켜질 때까지 기다림(최대 120초), 켜지면 0
//   node scripts/server-ctl.cjs open     → 브라우저로 열기
//   node scripts/server-ctl.cjs stop     → 끄기
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const dataDir = process.env.GGAEBI_DATA_DIR || path.join(root, 'data');
let port = Number(process.env.PORT) || 0;
if (!port) {
  try { port = Number(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).port) || 0; } catch { /* 기본값 */ }
}
port = port || 5178;
const url = `http://localhost:${port}`;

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const cmd = process.argv[2];
  if (cmd === 'status') process.exit((await running()) ? 0 : 1);
  if (cmd === 'wait') {
    for (let i = 0; i < 240; i++) {
      if (await running()) process.exit(0);
      await sleep(500);
    }
    process.exit(1);
  }
  if (cmd === 'open') {
    const c = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    try { spawn(c[0], c[1], { detached: true, stdio: 'ignore' }).unref(); } catch { /* */ }
    console.log(`  👉 ${url}`);
    process.exit(0);
  }
  if (cmd === 'stop') {
    if (!(await running())) { console.log('  깨비 숏폼 메이커가 이미 꺼져 있어요.'); process.exit(0); }
    await req('POST', '/api/system/shutdown', {});
    for (let i = 0; i < 20; i++) { await sleep(300); if (!(await running())) { console.log('  깨비 숏폼 메이커를 껐어요. 👋'); process.exit(0); } }
    console.log('  끄지 못했어요. 작업 관리자에서 node.exe를 종료해 주세요.');
    process.exit(1);
  }
  if (cmd === 'url') { console.log(url); process.exit(0); }
  console.log('사용법: node scripts/server-ctl.cjs status|wait|open|stop|url');
  process.exit(2);
})();

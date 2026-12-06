// 어디서나 접속: Cloudflare 무료 빠른 터널(cloudflared)로 이 PC의 깨비 숏폼 메이커에 인터넷 주소를 붙인다.
// - 계정·카드 없이 무료. 켤 때마다 https://xxxx.trycloudflare.com 주소가 새로 생긴다.
// - 이 PC와 프로그램이 켜져 있는 동안만 열린다. 사진·영상·API 키는 계속 이 PC에만 있다.
// - cloudflared는 Cloudflare 공식 GitHub 릴리스에서만 받는다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { DATA_DIR } from './config.js';

const BIN_DIR = path.join(DATA_DIR, 'bin');
const EXE = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
const RELEASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download/';

const state = { status: 'stopped', url: null, error: null, startedAt: null, log: [] };
let child = null;

/** 이 PC에 맞는 공식 배포 파일 이름 */
export function assetName() {
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? '386' : 'amd64';
  if (process.platform === 'win32') return `cloudflared-windows-${arch === 'arm64' ? 'amd64' : arch}.exe`;
  if (process.platform === 'darwin') return `cloudflared-darwin-${arch === 'arm64' ? 'arm64' : 'amd64'}.tgz`;
  return `cloudflared-linux-${arch}`;
}

export function findCloudflared() {
  if (process.env.GGAEBI_CLOUDFLARED) return fs.existsSync(process.env.GGAEBI_CLOUDFLARED) ? process.env.GGAEBI_CLOUDFLARED : null;
  const local = path.join(BIN_DIR, EXE);
  if (fs.existsSync(local)) return local;
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['cloudflared'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const p = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (p && fs.existsSync(p)) return p;
  } catch { /* 없음 */ }
  // 맥 Homebrew 기본 위치
  for (const p of ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared']) if (fs.existsSync(p)) return p;
  return null;
}

export function tunnelStatus() {
  return { ...state, log: (state.log || []).slice(-12), installed: !!findCloudflared(), asset: assetName(), mode: tunnelMode(), tailscaleInstalled: !!findTailscale(), urlChanged: urlChangeInfo() };
}

let installing = null;
/** Cloudflare 공식 GitHub 릴리스에서 cloudflared 내려받기 (사용자가 버튼을 눌렀을 때만) */
export function installCloudflared() {
  if (installing) return installing;
  installing = (async () => {
    fs.mkdirSync(BIN_DIR, { recursive: true });
    const name = assetName();
    const r = await fetch(RELEASE + name, { redirect: 'follow' });
    if (!r.ok) throw new Error(`cloudflared 내려받기 실패 (HTTP ${r.status})`);
    const finalHost = new URL(r.url).hostname;
    if (!/(^|\.)github\.com$|(^|\.)githubusercontent\.com$/.test(finalHost)) throw new Error(`예상하지 못한 다운로드 주소라 중단했어요: ${finalHost}`);
    const buf = Buffer.from(await r.arrayBuffer());
    const target = path.join(BIN_DIR, EXE);
    if (name.endsWith('.tgz')) {
      const tgz = path.join(BIN_DIR, name);
      fs.writeFileSync(tgz, buf);
      execFileSync('tar', ['-xzf', tgz, '-C', BIN_DIR], { windowsHide: true });
      fs.unlinkSync(tgz);
    } else {
      fs.writeFileSync(target, buf);
    }
    if (process.platform !== 'win32') fs.chmodSync(target, 0o755);
    execFileSync(target, ['--version'], { stdio: 'ignore', timeout: 20000, windowsHide: true });
    return target;
  })().finally(() => { installing = null; });
  return installing;
}

// ───────────────── 연결 유지 ─────────────────
// cloudflared를 프로그램과 따로(분리해서) 실행하고 주소를 data/tunnel.json에 기억해 둔다.
// → 업데이트·다시 시작으로 깨비 서버가 껐다 켜져도 같은 주소가 그대로 유지된다.
// (PC를 껐다 켜면 무료 주소는 새로 생겨요 — 바뀌면 화면에 알려 주고, 고정 주소(Tailscale)도 고를 수 있어요)
const STATE_FILE = path.join(DATA_DIR, 'tunnel.json');
const LOG_FILE = path.join(DATA_DIR, 'logs', 'cloudflared.log');
let watchdog = null;

function readSaved() { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } }
function writeSaved(x) { try { fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify({ ...readSaved(), ...x }, null, 2)); } catch { /* */ } }

function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); } catch { return false; }
  // 같은 번호의 다른 프로그램이 아닌지 확인
  try {
    const out = process.platform === 'win32'
      ? execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
      : execFileSync('ps', ['-p', String(pid), '-o', 'stat=,comm='], { encoding: 'utf8', timeout: 5000 });
    if (/^\s*Z/.test(out)) return false; // 꺼지는 중(좀비)인 프로세스는 죽은 것으로
    return /cloudflared|node/i.test(out);
  } catch { return true; }
}

/** 주소가 바뀌었는지 기록 (화면에 '주소가 바뀌었어요' 안내) */
function noteUrl(url) {
  const saved = readSaved();
  if (saved.url && saved.url !== url) writeSaved({ previousUrl: saved.url, changedAt: Date.now() });
  writeSaved({ url });
}

export function tunnelMode() {
  return readSaved().mode === 'tailscale' ? 'tailscale' : 'quick';
}

/** 서버가 켜질 때: 이미 돌고 있는 연결이 있으면 그대로 이어받기 */
export function resumeTunnel(port) {
  const saved = readSaved();
  if (saved.mode === 'tailscale') return startTunnel(port).catch(() => null);
  if (saved.pid && saved.port === port && saved.url && alive(saved.pid)) {
    Object.assign(state, { status: 'running', url: saved.url, error: null, startedAt: saved.startedAt || Date.now(), pid: saved.pid, mode: 'quick' });
    startWatchdog(port);
    return Promise.resolve(tunnelStatus());
  }
  return null;
}

/** 인터넷 주소 켜기 → 주소가 나오면 resolve */
export function startTunnel(port) {
  if (tunnelMode() === 'tailscale') return startTailscale(port);
  if (state.status === 'running' && state.pid && alive(state.pid)) return Promise.resolve(tunnelStatus());
  const resumed = resumeTunnel(port);
  if (resumed) return resumed;
  const bin = findCloudflared();
  if (!bin) return Promise.reject(Object.assign(new Error('cloudflared가 아직 없어요. [자동 설치]를 누르거나 직접 설치해 주세요.'), { code: 'NO_CLOUDFLARED' }));
  Object.assign(state, { status: 'starting', url: null, error: null, startedAt: Date.now(), log: [], mode: 'quick' });
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  const fd = fs.openSync(LOG_FILE, 'w');
  // 프로그램과 분리해서 실행 → 깨비 서버가 다시 시작해도 연결(주소)이 유지됨
  const proc = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', fd, fd], windowsHide: true, detached: true });
  proc.unref();
  fs.closeSync(fd);
  state.pid = proc.pid;
  writeSaved({ pid: proc.pid, port, startedAt: state.startedAt, mode: 'quick' });
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      let text = '';
      try { text = fs.readFileSync(LOG_FILE, 'utf8'); } catch { /* 아직 */ }
      state.log = text.split(/\r?\n/).filter(Boolean).map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300)).slice(-60);
      const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m) {
        Object.assign(state, { status: 'running', url: m[0] });
        noteUrl(m[0]);
        startWatchdog(port);
        return resolve(tunnelStatus());
      }
      if (!alive(proc.pid)) { Object.assign(state, { status: 'error', error: 'cloudflared가 바로 꺼졌어요. 연결 기록을 확인해 주세요.' }); return reject(new Error(state.error)); }
      if (Date.now() - t0 > 40000) { Object.assign(state, { status: 'error', error: '40초 안에 주소를 받지 못했어요. 인터넷 연결이나 방화벽을 확인해 주세요.' }); stopTunnel(); state.status = 'error'; return reject(new Error(state.error)); }
      setTimeout(tick, 400);
    };
    tick();
  });
}

/** 1분마다 연결이 살아 있는지 확인하고, 끊겼으면 자동으로 다시 연결 (무료 주소는 이때 바뀜) */
function startWatchdog(port) {
  if (watchdog) return;
  watchdog = setInterval(() => {
    if (state.mode !== 'quick' || state.status !== 'running') return;
    if (alive(state.pid)) return;
    state.status = 'stopped';
    startTunnel(port).catch(() => {});
  }, 60000);
  watchdog.unref?.();
}

/** 끄기. keepRunning: 업데이트·다시 시작 때는 연결을 유지해 주소가 바뀌지 않게 */
export function stopTunnel({ keepRunning = false } = {}) {
  if (keepRunning) return;
  if (watchdog) { clearInterval(watchdog); watchdog = null; }
  if (state.mode === 'tailscale') stopTailscale();
  const pid = state.pid || readSaved().pid;
  if (pid && alive(pid)) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else process.kill(pid);
    } catch { /* */ }
  }
  writeSaved({ pid: null });
  Object.assign(state, { status: 'stopped', url: null, error: null, pid: null });
}

/** 바뀐 주소 안내를 닫음 */
export function ackUrlChange() { writeSaved({ previousUrl: null, changedAt: null }); }
export function urlChangeInfo() { const s = readSaved(); return s.previousUrl ? { previousUrl: s.previousUrl, changedAt: s.changedAt } : null; }

// ───────────────── 고정 주소: Tailscale Funnel (무료, 도메인 필요 없음) ─────────────────
// https://<PC이름>.<tailnet>.ts.net 주소가 PC를 껐다 켜도 그대로. Tailscale 앱 설치·로그인 + Funnel 허용 한 번 필요.
export function findTailscale() {
  const cands = process.platform === 'win32'
    ? ['C:\\Program Files\\Tailscale\\tailscale.exe', 'C:\\Program Files (x86)\\Tailscale\\tailscale.exe']
    : ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/usr/bin/tailscale'];
  if (process.env.GGAEBI_TAILSCALE) cands.unshift(process.env.GGAEBI_TAILSCALE);
  for (const c of cands) if (fs.existsSync(c)) return c;
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['tailscale'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return out.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || null;
  } catch { return null; }
}

function ts(bin, args, timeout = 20000) {
  try {
    return { ok: true, out: execFileSync(bin, args, { encoding: 'utf8', windowsHide: true, timeout, stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) {
    return { ok: false, out: `${e.stdout || ''}\n${e.stderr || ''}\n${e.message}` };
  }
}

export async function startTailscale(port) {
  const bin = findTailscale();
  Object.assign(state, { mode: 'tailscale', status: 'starting', error: null, log: [] });
  if (!bin) { Object.assign(state, { status: 'error', error: 'Tailscale이 설치되어 있지 않아요.' }); throw Object.assign(new Error(state.error), { code: 'TS_MISSING' }); }
  const st = ts(bin, ['status', '--json']);
  let j = null;
  try { j = JSON.parse(st.out); } catch { /* */ }
  if (!j || j.BackendState !== 'Running' || !j.Self?.DNSName) {
    Object.assign(state, { status: 'error', error: 'Tailscale 앱에서 로그인해 주세요 (구글 계정으로 가입 가능).' });
    throw Object.assign(new Error(state.error), { code: 'TS_LOGIN' });
  }
  const url = `https://${j.Self.DNSName.replace(/\.$/, '')}`;
  const r = ts(bin, ['funnel', '--bg', String(port)], 25000);
  state.log = r.out.split(/\r?\n/).filter(Boolean).slice(-20);
  const enable = r.out.match(/https:\/\/login\.tailscale\.com\/[^\s"']+/);
  if (enable) {
    Object.assign(state, { status: 'error', error: 'Tailscale에서 Funnel(인터넷 공개)을 한 번 허용해야 해요. 아래 링크를 열어 허용한 뒤 다시 눌러 주세요.', enableUrl: enable[0] });
    throw Object.assign(new Error(state.error), { code: 'TS_FUNNEL_DISABLED', enableUrl: enable[0] });
  }
  if (!r.ok && !/Available on the internet|funnel on|serving/i.test(r.out)) {
    Object.assign(state, { status: 'error', error: `Tailscale Funnel을 켜지 못했어요: ${r.out.split('\n').filter(Boolean).slice(-2).join(' ')}` });
    throw new Error(state.error);
  }
  Object.assign(state, { status: 'running', url, startedAt: Date.now(), enableUrl: null });
  noteUrl(url);
  writeSaved({ mode: 'tailscale', port });
  return tunnelStatus();
}

function stopTailscale() {
  const bin = findTailscale();
  if (bin) ts(bin, ['funnel', 'reset'], 15000);
}

/** 연결 방식 바꾸기: quick(무료, 주소가 가끔 바뀜) | tailscale(무료 고정 주소) */
export async function setTunnelMode(mode, port) {
  const was = state.status === 'running';
  stopTunnel();
  writeSaved({ mode: mode === 'tailscale' ? 'tailscale' : 'quick', url: null, previousUrl: null });
  return was || mode === 'tailscale' ? startTunnel(port) : tunnelStatus();
}

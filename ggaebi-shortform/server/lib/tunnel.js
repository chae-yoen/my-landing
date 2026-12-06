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
  return { ...state, log: state.log.slice(-12), installed: !!findCloudflared(), asset: assetName() };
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

/** 터널 켜기 → 주소가 나오면 resolve */
export function startTunnel(port) {
  if (child && state.status !== 'stopped' && state.status !== 'error') return Promise.resolve(tunnelStatus());
  const bin = findCloudflared();
  if (!bin) return Promise.reject(Object.assign(new Error('cloudflared가 아직 없어요. [자동 설치]를 누르거나 직접 설치해 주세요.'), { code: 'NO_CLOUDFLARED' }));
  Object.assign(state, { status: 'starting', url: null, error: null, startedAt: Date.now(), log: [] });
  child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (state.status === 'starting') { state.status = 'error'; state.error = '30초 안에 주소를 받지 못했어요. 인터넷 연결이나 방화벽을 확인해 주세요.'; stopTunnel(true); reject(new Error(state.error)); }
    }, 30000);
    const onData = (d) => {
      for (const line of String(d).split(/\r?\n/)) {
        if (!line.trim()) continue;
        state.log.push(line.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300));
        if (state.log.length > 60) state.log.shift();
        const m = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (m && !state.url) {
          state.url = m[0];
          state.status = 'running';
          clearTimeout(timer);
          resolve(tunnelStatus());
        }
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { clearTimeout(timer); state.status = 'error'; state.error = e.message; reject(e); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (state.status === 'starting') { state.status = 'error'; state.error = `cloudflared가 바로 꺼졌어요 (코드 ${code})`; reject(new Error(state.error)); }
      else if (state.status === 'running') { state.status = 'error'; state.error = '터널이 끊겼어요. 다시 켜 주세요.'; state.url = null; }
      child = null;
    });
  });
}

export function stopTunnel(keepError = false) {
  if (child) { try { child.kill(); } catch { /* */ } child = null; }
  if (!keepError) Object.assign(state, { status: 'stopped', url: null, error: null });
}

process.on('exit', () => { if (child) try { child.kill(); } catch { /* */ } });

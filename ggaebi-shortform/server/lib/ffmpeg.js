// FFmpeg/FFprobe 실행 도우미. 시스템에 설치된 FFmpeg가 있으면 우선 사용하고,
// 없으면 npm으로 함께 설치되는 ffmpeg-static 바이너리를 사용한다.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function hasLibass(bin) {
  try {
    const r = spawnSync(bin, ['-hide_banner', '-filters'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    return r.status === 0 && / ass /.test(r.stdout) && / xfade /.test(r.stdout);
  } catch {
    return false;
  }
}

function resolveBinary(kind) {
  const envName = kind === 'ffmpeg' ? 'FFMPEG_PATH' : 'FFPROBE_PATH';
  const candidates = [];
  if (process.env[envName]) candidates.push(process.env[envName]);
  try {
    if (kind === 'ffmpeg') {
      const p = require('ffmpeg-static');
      if (p) candidates.push(p);
    } else {
      const p = require('ffprobe-static')?.path;
      if (p) candidates.push(p);
    }
  } catch { /* 선택 의존성 */ }
  candidates.push(kind);
  for (const c of candidates) {
    if (c !== kind && !fs.existsSync(c)) continue;
    const r = spawnSync(c, ['-version'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    if (r.status === 0) {
      if (kind === 'ffmpeg' && !hasLibass(c)) continue;
      return { path: c, version: (r.stdout.split('\n')[0] || '').trim() };
    }
  }
  return null;
}

export const FFMPEG = resolveBinary('ffmpeg');
export const FFPROBE = resolveBinary('ffprobe');

export function ffmpegStatus() {
  return {
    ffmpeg: FFMPEG ? FFMPEG.version : null,
    ffprobe: FFPROBE ? FFPROBE.version : null,
    ok: !!(FFMPEG && FFPROBE),
  };
}

/**
 * FFmpeg 실행. onProgress(seconds)로 진행률 보고, signal로 취소.
 */
// 윈도우에서 FFmpeg가 강제로 꺼졌을 때(창 닫힘·Ctrl+C 신호)의 종료 코드
const WIN_FORCE_CLOSED = new Set([3221225786, -1073741510, 3221225477]);

export function runFfmpeg(args, opts = {}) {
  if (!FFMPEG) return Promise.reject(new Error('FFmpeg를 찾을 수 없습니다. README의 설치 안내를 확인해 주세요.'));
  // 강제로 꺼진 경우는 한 번 더 자동으로 시도 (렌더링이 통째로 실패하지 않게)
  return runOnce(args, opts).catch((e) => {
    if (opts.signal?.aborted) throw e;
    if (e.forceClosed) return runOnce(args, opts);
    // 서버 메모리가 모자라 강제 종료된 경우: 인코더 스레드를 줄여(메모리를 덜 쓰게) 한 번 더 시도
    if (e.killed) return runOnce([...args.slice(0, -1), '-threads', '2', args[args.length - 1]], opts);
    throw e;
  });
}

function runOnce(args, { cwd, onProgress, signal, input } = {}) {
  return new Promise((resolve, reject) => {
    const full = ['-hide_banner', '-y', '-nostdin', ...(onProgress ? ['-progress', 'pipe:1', '-nostats'] : []), ...args];
    if (input) full.splice(full.indexOf('-nostdin'), 1);
    // windowsHide: 창 없이 실행 (안 하면 백그라운드 실행 중 FFmpeg마다 검은 창이 뜨고, 그 창이 닫히면 FFmpeg가 강제 종료됨)
    if (process.env.GGAEBI_FF_LOG) { try { fs.appendFileSync(process.env.GGAEBI_FF_LOG, `${JSON.stringify({ cwd, args: full })}\n`); } catch { /* 디버그 기록 실패는 무시 */ } }
    const p = spawn(FFMPEG.path, full, { cwd, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    let buf = '';
    p.stdout.on('data', (d) => {
      if (!onProgress) return;
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const l of lines) {
        const m = l.match(/^out_time_(?:us|ms)=(\d+)/);
        if (m) onProgress(Number(m[1]) / 1e6);
      }
    });
    p.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 200000) stderr = stderr.slice(-100000);
    });
    const abort = () => { try { p.kill('SIGKILL'); } catch { /* */ } };
    if (signal) {
      if (signal.aborted) abort();
      signal.addEventListener('abort', abort, { once: true });
    }
    p.on('error', reject);
    p.on('close', (code, sig) => {
      if (signal) signal.removeEventListener('abort', abort);
      if (signal?.aborted) return reject(Object.assign(new Error('취소되었습니다'), { cancelled: true }));
      if (code === 0) return resolve({ stderr });
      const detail = stderr.split('\n').map((l) => l.trim()).filter((l) => l && !/^(frame=|size=|Stream #|Metadata:|encoder|Side data|cpb:)/.test(l)).slice(-4).join(' | ');
      if (code === null && sig) {
        // 리눅스 서버(Railway 등)에서 신호로 강제 종료 = 거의 항상 메모리 부족(OOM)
        return reject(Object.assign(new Error(`서버 메모리가 부족해서 영상 변환이 강제로 멈췄어요 (${sig}). 다시 렌더링해 보고, 계속 그러면 서버 메모리를 늘리거나 영상 길이·장면 수를 줄여 주세요.`), { killed: true, detail }));
      }
      if (WIN_FORCE_CLOSED.has(code)) {
        return reject(Object.assign(new Error('영상 변환 프로그램(FFmpeg)이 중간에 강제로 꺼졌어요. 자동으로 한 번 더 시도했는데도 안 되면, PC에서 깨비 숏폼 메이커를 다시 켠 뒤(바탕화면 아이콘) 다시 렌더링해 주세요.'), { forceClosed: true, detail }));
      }
      reject(Object.assign(new Error(`영상 변환 중 오류가 났어요 (FFmpeg 코드 ${code})${detail ? `: ${detail}` : ''}`), { detail }));
    });
    if (input) input(p.stdin, p);
  });
}

export function ffprobe(file) {
  if (!FFPROBE) throw new Error('FFprobe를 찾을 수 없습니다.');
  const r = spawnSync(FFPROBE.path, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { encoding: 'utf8', windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`파일을 읽을 수 없습니다: ${r.stderr?.slice(0, 300)}`);
  const j = JSON.parse(r.stdout);
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  let width = v?.width, height = v?.height;
  const rot = Number(v?.tags?.rotate || v?.side_data_list?.find((s) => s.rotation !== undefined)?.rotation || 0);
  if (Math.abs(rot) === 90 || Math.abs(rot) === 270) [width, height] = [height, width];
  let fps = 30;
  if (v?.avg_frame_rate && v.avg_frame_rate !== '0/0') {
    const [n, d] = v.avg_frame_rate.split('/').map(Number);
    if (d) fps = n / d;
  }
  return {
    duration: Number(j.format?.duration || v?.duration || a?.duration || 0),
    width, height, fps,
    // HDR(HLG·PQ) 영상: 휴대폰이 많이 찍음. 그대로 8비트로 바꾸면 색이 바래 보여서 톤매핑이 필요
    hdr: /arib-std-b67|smpte2084/.test(v?.color_transfer || ''),
    videoCodec: v?.codec_name || null,
    audioCodec: a?.codec_name || null,
    hasAudio: !!a,
    hasVideo: !!v && !(v.disposition?.attached_pic),
  };
}

/** 오디오를 mono float32 PCM으로 디코드 (비트 분석용) */
export function decodeAudioMono(file, sampleRate = 22050, maxSeconds = 600) {
  return new Promise((resolve, reject) => {
    if (!FFMPEG) return reject(new Error('FFmpeg 없음'));
    const p = spawn(FFMPEG.path, ['-hide_banner', '-v', 'error', '-i', file, '-t', String(maxSeconds), '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1'], { windowsHide: true });
    const chunks = [];
    let err = '';
    p.stdout.on('data', (d) => chunks.push(d));
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code, sig) => {
      if (code !== 0) return reject(new Error(`오디오 디코드 실패: ${err.slice(0, 300)}`));
      const b = Buffer.concat(chunks);
      const arr = new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4));
      resolve(Float32Array.from(arr));
    });
  });
}

const filterCache = {};
/** 이 FFmpeg에 필터가 있는지 (톤매핑 등 선택 기능용) */
export function hasFilter(name) {
  if (!FFMPEG) return false;
  if (!('list' in filterCache)) {
    const r = spawnSync(FFMPEG.path, ['-hide_banner', '-filters'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    filterCache.list = r.stdout || '';
  }
  return new RegExp(`\\s${name}\\s`).test(filterCache.list);
}

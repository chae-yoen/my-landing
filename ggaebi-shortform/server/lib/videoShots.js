// 동영상 장면 나누기: 영상 안에서 내용이 바뀌는 지점(컷·카메라가 다른 대상으로 이동)을 찾아 구간으로 나누고,
// 구간마다 가장 선명하고 덜 흔들린 순간과 AI가 볼 프레임(시작·베스트·끝)을 뽑아 둔다.
// 이 PC에서만 계산 (외부 전송 없음). 결과는 media.shots에 저장되어 기획·자막·편집에 쓰인다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { FFMPEG, runFfmpeg } from './ffmpeg.js';

export const SHOTS_VERSION = 1;
const S = 128; // 분석용 작은 회색 프레임 크기
const MAX_SHOT = 5; // 한 구간 최대 길이(초) — 더 길면 나눠서 장면 하나로 쓰기 좋게
const MIN_SHOT = 1.2;
const MAX_SHOTS = 8;

/** ffmpeg로 일정 간격 회색 프레임을 받아 온다 → [{t, px(Uint8Array S*S)}] */
function sampleFrames(file, duration, step) {
  return new Promise((resolve, reject) => {
    if (!FFMPEG) return reject(new Error('FFmpeg 없음'));
    const args = ['-hide_banner', '-nostdin', '-i', file, '-vf', `fps=1/${step.toFixed(4)},scale=${S}:${S},format=gray`, '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'];
    const p = spawn(FFMPEG.path, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const chunks = [];
    p.stdout.on('data', (d) => chunks.push(d));
    p.on('error', reject);
    p.on('close', () => {
      const buf = Buffer.concat(chunks);
      const n = Math.floor(buf.length / (S * S));
      const frames = [];
      // fps 필터는 각 간격의 가운데 프레임을 내보냄
      for (let i = 0; i < n; i++) frames.push({ t: Math.min(duration - 0.05, (i + 0.5) * step), px: buf.subarray(i * S * S, (i + 1) * S * S) });
      resolve(frames);
    });
  });
}

function stats(px) {
  let sum = 0;
  for (let i = 0; i < px.length; i++) sum += px[i];
  const mean = sum / px.length;
  // 라플라시안 분산 = 선명도
  let lsum = 0, lsq = 0, cnt = 0;
  for (let y = 1; y < S - 1; y++) {
    for (let x = 1; x < S - 1; x++) {
      const i = y * S + x;
      const l = 4 * px[i] - px[i - 1] - px[i + 1] - px[i - S] - px[i + S];
      lsum += l; lsq += l * l; cnt++;
    }
  }
  const lm = lsum / cnt;
  return { brightness: mean / 255, sharpness: lsq / cnt - lm * lm };
}
function diff(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i += 2) d += Math.abs(a[i] - b[i]);
  return d / (a.length / 2);
}

/** 순수 계산: 샘플 통계 → 구간 목록 (테스트 가능하게 분리) */
export function segmentShots(samples, duration) {
  if (!samples.length) return [{ start: 0, end: duration, bestT: duration / 2 }];
  const diffs = samples.map((s, i) => (i ? diff(samples[i - 1].px || [], s.px || []) : 0));
  const sampleDiffs = samples.map((s, i) => s.diff ?? diffs[i]);
  const vals = sampleDiffs.slice(1);
  const mean = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, vals.length));
  const thr = Math.max(22, mean + 2.2 * sd);
  // 1) 내용이 크게 바뀌는 지점 = 컷
  const cuts = [0];
  for (let i = 1; i < samples.length; i++) {
    const t = (samples[i - 1].t + samples[i].t) / 2;
    if (sampleDiffs[i] > thr && t - cuts[cuts.length - 1] >= MIN_SHOT && duration - t >= MIN_SHOT * 0.8) cuts.push(t);
  }
  cuts.push(duration);
  // 2) 긴 구간은 고르게 나눔 (한 장면에 쓰기 좋은 길이)
  let segs = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const a = cuts[i], b = cuts[i + 1];
    const parts = Math.max(1, Math.ceil((b - a) / MAX_SHOT));
    for (let k = 0; k < parts; k++) segs.push({ start: a + ((b - a) * k) / parts, end: a + ((b - a) * (k + 1)) / parts, cut: k === 0 && i > 0 });
  }
  // 3) 너무 짧은 구간은 옆 구간에 붙임
  segs = segs.reduce((acc, s) => {
    if (acc.length && s.end - s.start < MIN_SHOT * 0.75) { acc[acc.length - 1].end = s.end; return acc; }
    acc.push(s);
    return acc;
  }, []);
  // 4) 구간마다 가장 선명하고 덜 흔들린 순간
  const maxSharp = Math.max(1e-6, ...samples.map((s) => s.sharpness || 0));
  const maxDiff = Math.max(1e-6, ...sampleDiffs);
  return segs.map((s) => {
    const inside = samples.map((x, i) => ({ ...x, d: sampleDiffs[i] })).filter((x) => x.t >= s.start + 0.2 && x.t <= s.end - 0.2);
    const pool = inside.length ? inside : samples.map((x, i) => ({ ...x, d: sampleDiffs[i] })).filter((x) => x.t >= s.start && x.t <= s.end);
    let best = pool[0];
    let bestScore = -1;
    for (const x of pool) {
      const bright = x.brightness == null ? 1 : x.brightness < 0.12 ? 0.4 : x.brightness > 0.93 ? 0.6 : 1;
      const score = ((x.sharpness || 0) / maxSharp) * (1 - 0.5 * (x.d / maxDiff)) * bright;
      if (score > bestScore) { bestScore = score; best = x; }
    }
    const motion = pool.length ? pool.reduce((a, x) => a + x.d, 0) / pool.length / maxDiff : 0;
    return {
      start: +s.start.toFixed(2), end: +s.end.toFixed(2),
      bestT: +(best ? best.t : (s.start + s.end) / 2).toFixed(2),
      sharpness: +((best?.sharpness || 0) / maxSharp).toFixed(3),
      motion: +motion.toFixed(3),
      brightness: +(best?.brightness ?? 0.5).toFixed(3),
      score: +Math.max(0, bestScore).toFixed(3),
      cut: !!s.cut,
    };
  });
}

/** 동영상 하나를 구간으로 나누고 프레임 파일을 만든다 */
export async function analyzeVideoShots(projectDir, m) {
  const src = path.join(projectDir, m.proxyFile || m.workFile);
  const duration = m.duration || 0;
  if (!duration) return [];
  const step = Math.max(0.25, Math.min(1, duration / 60));
  const raw = await sampleFrames(src, duration, step);
  const samples = raw.map((f) => ({ t: f.t, px: f.px, ...stats(f.px) }));
  let shots = segmentShots(samples, duration);
  // 너무 많으면 점수 높은 구간 위주로 (시간 순서는 유지)
  if (shots.length > MAX_SHOTS) {
    const keep = new Set(shots.slice().sort((a, b) => b.score - a.score).slice(0, MAX_SHOTS));
    shots = shots.filter((s) => keep.has(s));
  }
  const dir = path.join(projectDir, 'work', 'shots');
  fs.mkdirSync(dir, { recursive: true });
  const grab = async (t, file, size) => {
    await runFfmpeg(['-ss', Math.max(0, t).toFixed(2), '-i', src, '-frames:v', '1', '-vf', `scale=${size}:${size}:force_original_aspect_ratio=decrease`, '-q:v', '3', file]);
    return path.relative(projectDir, file).split(path.sep).join('/');
  };
  const out = [];
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const id = `s${i + 1}`;
    const base = path.join(dir, `${m.id}_${id}`);
    const keyFile = await grab(s.bestT, `${base}_key.jpg`, 1024);
    const startFile = await grab(Math.min(s.bestT, s.start + 0.25), `${base}_a.jpg`, 512);
    const endFile = await grab(Math.max(s.bestT, s.end - 0.3), `${base}_b.jpg`, 512);
    out.push({ id, ...s, keyFile, frames: [startFile, keyFile, endFile] });
  }
  return out;
}

/** 장면 길이(dur)만큼 쓸 시작 지점: 구간의 베스트 순간이 가운데 오도록, 구간·영상 범위 안에서 */
export function trimForShot(shot, dur, speed = 1, videoDuration = Infinity) {
  const need = dur * speed;
  let t = shot.bestT - need / 2;
  t = Math.min(t, shot.end - need);
  t = Math.max(t, shot.start);
  t = Math.min(t, Math.max(0, videoDuration - need));
  return +Math.max(0, t).toFixed(3);
}

/** 'mediaId#s2' 같은 동영상 구간 참조 풀기 */
export function parseShotRef(id) {
  const s = String(id || '');
  const i = s.indexOf('#');
  return i < 0 ? { mediaId: s, shotId: null } : { mediaId: s.slice(0, i), shotId: s.slice(i + 1) };
}

/**
 * 기획용 목록: 구간이 있는 동영상은 구간마다 하나씩(id 'm_abc#s2') 펼친다.
 * 각 항목은 원래 미디어 정보 + baseId(원본 id) + shot(구간) + 구간의 AI 분석.
 */
export function expandVideoShots(media) {
  const out = [];
  for (const m of media) {
    if (m.kind !== 'video' || !m.shots?.length) { out.push(m); continue; }
    for (const s of m.shots) {
      out.push({
        ...m,
        id: `${m.id}#${s.id}`,
        baseId: m.id,
        shot: s,
        ai: s.ai ? { ...m.ai, ...s.ai } : m.ai,
        duration: +(s.end - s.start).toFixed(2),
        metrics: { ...(m.metrics || {}), sharpness: s.sharpness, appeal: Math.max(0.2, Math.min(1, 0.4 + s.score * 0.6)), hookScore: Math.max(0.2, Math.min(1, 0.35 + s.score * 0.5 + (s.motion > 0.15 && s.motion < 0.6 ? 0.1 : 0))) },
      });
    }
  }
  return out;
}

/** 이 구간에서 넘어가면 안 되는 끝 시각: 다음 '실제 컷'(다른 장면이 시작)까지, 없으면 영상 끝 */
export function shotLimit(m, shotId) {
  const shots = m?.shots || [];
  const i = shots.findIndex((s) => s.id === shotId);
  if (i < 0) return m?.duration || Infinity;
  for (let k = i + 1; k < shots.length; k++) if (shots[k].cut) return shots[k].start;
  return m.duration || shots[shots.length - 1].end;
}

/** 장면 길이가 컷 전까지 남은 길이보다 길면 살짝 느리게(최대 0.5배) 해서 다른 장면이 섞이지 않게 */
export function fitSpeedToShot(m, shot, dur, speed = 1) {
  const room = shotLimit(m, shot.id) - shot.start;
  return dur * speed > room ? +Math.max(0.5, room / dur).toFixed(3) : speed;
}

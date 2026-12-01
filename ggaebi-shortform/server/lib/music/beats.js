// 음악 BPM·비트·분위기 변화 구간 분석 (외부 라이브러리 없이 구현)
// 1) STFT 기반 스펙트럴 플럭스로 온셋 강도 곡선 생성
// 2) 자기상관으로 템포(BPM) 추정 (120BPM 부근 선호 가중)
// 3) Ellis(2007) 동적 계획법으로 실제 비트 위치 추적
// 4) 에너지 곡선으로 인트로/후렴(가장 에너지가 높아지는 구간) 감지
import { decodeAudioMono } from '../ffmpeg.js';

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

export function analyzeSamples(x, sr) {
  const N = 1024, hop = 256;
  const frames = Math.max(0, Math.floor((x.length - N) / hop));
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
  const nb = 24;
  const edges = [];
  for (let b = 0; b <= nb; b++) {
    const f = 40 * Math.pow(8000 / 40, b / nb);
    edges.push(Math.min(N / 2, Math.round(f / sr * N)));
  }
  let prev = new Float32Array(nb);
  const onset = new Float32Array(frames);
  const rms = new Float32Array(frames);
  const re = new Float32Array(N), im = new Float32Array(N);
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = 0; i < N; i++) { const v = x[f * hop + i]; re[i] = v * win[i]; im[i] = 0; e += v * v; }
    rms[f] = Math.sqrt(e / N);
    fft(re, im);
    const cur = new Float32Array(nb);
    for (let b = 0; b < nb; b++) {
      let s = 0;
      for (let k = edges[b]; k < Math.max(edges[b] + 1, edges[b + 1]); k++) s += Math.hypot(re[k], im[k]);
      cur[b] = Math.log1p(10 * s);
    }
    let flux = 0;
    for (let b = 0; b < nb; b++) flux += Math.max(0, cur[b] - prev[b]);
    onset[f] = flux;
    prev = cur;
  }
  const fps = sr / hop;
  // 국소 평균 제거 + 정규화
  const W = Math.round(fps * 0.5);
  const o = new Float32Array(frames);
  let acc = 0;
  const pre = new Float64Array(frames + 1);
  for (let i = 0; i < frames; i++) { acc += onset[i]; pre[i + 1] = acc; }
  for (let i = 0; i < frames; i++) {
    const a = Math.max(0, i - W), b = Math.min(frames, i + W);
    o[i] = Math.max(0, onset[i] - (pre[b] - pre[a]) / (b - a));
  }
  let sd = 0;
  for (const v of o) sd += v * v;
  sd = Math.sqrt(sd / Math.max(1, frames)) || 1;
  for (let i = 0; i < frames; i++) o[i] /= sd;

  // ---- 템포 추정 ----
  const minLag = Math.floor(fps * 60 / 200), maxLag = Math.ceil(fps * 60 / 60);
  const ac = new Float32Array(maxLag + 2);
  const L = Math.min(frames, Math.floor(fps * 90));
  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = lag; i < L; i++) s += o[i] * o[i - lag];
    ac[lag] = s / (L - lag);
  }
  let bestLag = minLag, best = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = 60 * fps / lag;
    const w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 115) / 0.9, 2));
    // 배수 템포 성분도 함께 고려
    const s = (ac[lag] + 0.5 * (ac[lag * 2] || 0)) * w;
    if (s > best) { best = s; bestLag = lag; }
  }
  // 포물선 보간
  let lagF = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const a = ac[bestLag - 1], b = ac[bestLag], c = ac[bestLag + 1];
    const d = a - 2 * b + c;
    if (d < 0) lagF = bestLag + 0.5 * (a - c) / d;
  }
  let bpm = 60 * fps / lagF;

  // ---- 비트 추적 (동적 계획법) ----
  const P = lagF;
  const alpha = 100;
  const C = new Float32Array(frames);
  const back = new Int32Array(frames).fill(-1);
  for (let t = 0; t < frames; t++) {
    let bestS = -Infinity, bi = -1;
    const lo = Math.max(0, Math.floor(t - 2 * P)), hi = Math.floor(t - P / 2);
    for (let tau = lo; tau <= hi; tau++) {
      const lg = Math.log((t - tau) / P);
      const s = C[tau] - alpha * lg * lg;
      if (s > bestS) { bestS = s; bi = tau; }
    }
    C[t] = o[t] + (bi >= 0 ? bestS : 0);
    back[t] = bi;
  }
  let end = 0, endS = -Infinity;
  for (let t = Math.max(0, frames - Math.ceil(P * 2)); t < frames; t++) if (C[t] > endS) { endS = C[t]; end = t; }
  const beatsF = [];
  for (let t = end; t >= 0; t = back[t]) { beatsF.push(t); if (back[t] < 0) break; }
  beatsF.reverse();
  const beats = beatsF.map((f) => +((f * hop + N / 2) / sr).toFixed(3));
  if (beats.length > 4) {
    const iv = [];
    for (let i = 1; i < beats.length; i++) iv.push(beats[i] - beats[i - 1]);
    iv.sort((a, b) => a - b);
    const med = iv[Math.floor(iv.length / 2)];
    if (med > 0) bpm = 60 / med;
  }

  // ---- 에너지 곡선 & 구간 ----
  const secFrames = Math.max(1, Math.round(fps));
  const energy = [];
  for (let i = 0; i < frames; i += secFrames) {
    let s = 0, n = 0;
    for (let j = i; j < Math.min(frames, i + secFrames); j++) { s += rms[j]; n++; }
    energy.push(s / n);
  }
  const maxE = Math.max(...energy, 1e-9);
  const energyNorm = energy.map((e) => +(e / maxE).toFixed(3));
  // 후렴(분위기 상승) 감지: 앞 6초 대비 뒤 8초 평균 에너지가 가장 크게 증가하는 지점
  let drop = 0, dropScore = -Infinity;
  for (let i = 4; i < energyNorm.length - 6; i++) {
    const before = avg(energyNorm.slice(Math.max(0, i - 6), i));
    const after = avg(energyNorm.slice(i, i + 8));
    const s = after - before + 0.3 * after;
    if (s > dropScore) { dropScore = s; drop = i; }
  }
  const dropTime = snapTo(beats, drop);
  const sections = [];
  if (energyNorm.length) {
    sections.push({ name: 'intro', start: 0, end: dropTime, energy: +avg(energyNorm.slice(0, Math.max(1, drop))).toFixed(2) });
    sections.push({ name: 'chorus', start: dropTime, end: Math.min(energyNorm.length, dropTime + 16), energy: +avg(energyNorm.slice(drop, drop + 16)).toFixed(2) });
  }
  return {
    bpm: +bpm.toFixed(1),
    beats,
    beatInterval: +(60 / bpm).toFixed(4),
    energy: energyNorm,
    sections,
    duration: +(x.length / sr).toFixed(2),
    method: 'onset-flux + autocorrelation + DP beat tracking',
  };
}

function avg(a) {
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
}

function snapTo(beats, t) {
  if (!beats.length) return t;
  let best = beats[0];
  for (const b of beats) if (Math.abs(b - t) < Math.abs(best - t)) best = b;
  return best;
}

export async function analyzeAudioFile(file) {
  const sr = 22050;
  const x = await decodeAudioMono(file, sr, 420);
  return analyzeSamples(x, sr);
}

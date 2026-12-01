// Web Audio 미리듣기 엔진 — 서버 믹싱과 같은 규칙(음악 시작 위치·페이드·볼륨·덕킹·효과음 시간)으로 재생
import { duckGainAt } from '@shared/timeline.js';
import { fileUrl } from '../api.js';

const bufferCache = new Map();

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.sources = [];
    this.master = null;
    this.volume = 1;
  }

  ensure() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  setVolume(v) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  async load(url) {
    if (!url) return null;
    if (bufferCache.has(url)) return bufferCache.get(url);
    const ctx = this.ensure();
    const pr = fetch(url).then((r) => {
      if (!r.ok) throw new Error('audio');
      return r.arrayBuffer();
    }).then((ab) => ctx.decodeAudioData(ab)).catch(() => null);
    bufferCache.set(url, pr);
    return pr;
  }

  /** 필요한 오디오 미리 불러오기 */
  async prepare(project, tl, tracks, sfxList) {
    const urls = [];
    const track = tracks?.find((x) => x.id === tl.music?.trackId);
    if (track) urls.push(track.url);
    for (const fx of tl.sfx || []) {
      const s = sfxList?.find((x) => x.id === fx.type);
      if (s) urls.push(s.url);
    }
    for (const n of tl.narration?.segments || []) if (n.file) urls.push(fileUrl(project.id, n.file));
    await Promise.all(urls.map((u) => this.load(u)));
  }

  stop() {
    for (const s of this.sources) {
      try { s.stop(); } catch { /* */ }
    }
    this.sources = [];
  }

  /**
   * from초부터 재생 시작. 반환: AudioContext 기준 시작 시각
   */
  async play(project, tl, from, { tracks, sfxList, music = true, sfx = true, narration = true } = {}) {
    const ctx = this.ensure();
    if (ctx.state === 'suspended') await ctx.resume();
    this.stop();
    const total = tl.total;
    const t0 = ctx.currentTime + 0.06;
    const narrSegs = narration && tl.narration?.enabled ? (tl.narration.segments || []).filter((s) => s.file && s.duration) : [];
    // 배경음악
    const track = tracks?.find((x) => x.id === tl.music?.trackId);
    if (music && tl.music?.enabled && track) {
      const buf = await this.load(track.url);
      if (buf) {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const g = ctx.createGain();
        src.connect(g).connect(this.master);
        const off = (tl.music.offset || 0) + from;
        if ((tl.music.offset || 0) + total > buf.duration - 0.2) {
          src.loop = true;
          src.loopStart = 0;
          src.loopEnd = buf.duration;
        }
        // 게인 자동화 곡선 (페이드·볼륨·덕킹)
        const fi = tl.music.fadeIn ?? 0.8, fo = tl.music.fadeOut ?? 1.5, vol = tl.music.volume ?? 0.8;
        const duck = tl.narration?.duckLevel ?? 0.3;
        const steps = Math.max(2, Math.ceil((total - from) * 30));
        const curve = new Float32Array(steps);
        for (let i = 0; i < steps; i++) {
          const t = from + ((total - from) * i) / (steps - 1);
          let gv = vol;
          if (fi > 0) gv *= Math.min(1, t / fi);
          if (fo > 0) gv *= Math.min(1, Math.max(0, (total - t) / fo));
          if (narrSegs.length) gv *= duckGainAt(t, narrSegs, duck);
          curve[i] = Math.max(0, gv);
        }
        g.gain.setValueCurveAtTime(curve, t0, Math.max(0.05, total - from));
        src.start(t0, off % buf.duration);
        src.stop(t0 + (total - from));
        this.sources.push(src);
      }
    }
    // 효과음
    if (sfx && tl.sfxEnabled !== false) {
      for (const fx of tl.sfx || []) {
        if (fx.time < from - 0.05) continue;
        const s = sfxList?.find((x) => x.id === fx.type);
        const buf = s && (await this.load(s.url));
        if (!buf) continue;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const g = ctx.createGain();
        g.gain.value = (fx.volume ?? 0.5) * (tl.sfxVolume ?? 1);
        src.connect(g).connect(this.master);
        src.start(t0 + Math.max(0, fx.time - from));
        this.sources.push(src);
      }
    }
    // 내레이션
    for (const n of narrSegs) {
      if (n.start + n.duration < from) continue;
      const buf = await this.load(fileUrl(project.id, n.file));
      if (!buf) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = tl.narration.volume ?? 1;
      src.connect(g).connect(this.master);
      const startAt = n.start - from;
      if (startAt >= 0) src.start(t0 + startAt);
      else src.start(t0, -startAt);
      this.sources.push(src);
    }
    return t0;
  }

  now() {
    return this.ctx ? this.ctx.currentTime : performance.now() / 1000;
  }
}

/** 단일 음원 미리 듣기 (음악 라이브러리) */
let previewAudio = null;
export function previewTrack(url, start = 0) {
  if (previewAudio) { previewAudio.pause(); previewAudio = null; }
  if (!url) return null;
  previewAudio = new Audio(url);
  previewAudio.currentTime = start;
  previewAudio.play().catch(() => {});
  return previewAudio;
}
export function stopPreview() {
  if (previewAudio) { previewAudio.pause(); previewAudio = null; }
}

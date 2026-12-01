// 깨비 오리지널 배경음악 합성기
// 외부 음원을 다운로드하지 않고, 프로그램이 직접 악기 소리를 합성해 만든 오리지널 곡이다.
// → 저작권/라이선스 분쟁이 없는 "프로그램 생성 음원" (사용자가 상업적 사용 가능, 출처 표기 불필요).
// 각 곡은 BPM, 박자 위치, 섹션(인트로/벌스/후렴/아웃트로) 정보를 정확히 알고 있어 비트 싱크 편집에 사용된다.

const SR = 44100;

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

const NOTE = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
};

function chordTones(rootMidi, scale, degree, size = 3, ext = 0) {
  const sc = SCALES[scale];
  const tones = [];
  for (let i = 0; i < size + ext; i++) {
    const d = degree + i * 2;
    const oct = Math.floor(d / 7);
    tones.push(rootMidi + sc[((d % 7) + 7) % 7] + 12 * oct);
  }
  return tones;
}

class Mix {
  constructor(seconds) {
    this.n = Math.ceil(seconds * SR);
    this.L = new Float32Array(this.n);
    this.R = new Float32Array(this.n);
    this.revL = new Float32Array(this.n);
    this.revR = new Float32Array(this.n);
  }
  add(buf, t, gain = 1, pan = 0, rev = 0.15) {
    const start = Math.floor(t * SR);
    const gl = gain * Math.cos((pan + 1) * Math.PI / 4);
    const gr = gain * Math.sin((pan + 1) * Math.PI / 4);
    for (let i = 0; i < buf.length; i++) {
      const j = start + i;
      if (j < 0) continue;
      if (j >= this.n) break;
      const v = buf[i];
      this.L[j] += v * gl;
      this.R[j] += v * gr;
      if (rev) { this.revL[j] += v * gl * rev; this.revR[j] += v * gr * rev; }
    }
  }
}

// ---------- 악기 ----------
function env(i, n, a, r) {
  const ta = Math.max(1, a * SR), tr = Math.max(1, r * SR);
  if (i < ta) return i / ta;
  if (i > n - tr) return Math.max(0, (n - i) / tr);
  return 1;
}

function piano(freq, dur, vel = 0.8, bright = 1) {
  const n = Math.floor((dur + 1.2) * SR);
  const out = new Float32Array(n);
  const partials = [1, 2, 3, 4, 5, 6];
  const amps = [1, 0.45 * bright, 0.25 * bright, 0.12 * bright, 0.06 * bright, 0.03 * bright];
  const B = 0.0004; // 비조화성
  for (let k = 0; k < partials.length; k++) {
    const p = partials[k];
    const f = freq * p * Math.sqrt(1 + B * p * p);
    if (f > 16000) continue;
    const decay = 1.2 + 2.4 * p + freq / 400;
    const w = 2 * Math.PI * f / SR;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let e = Math.exp(-decay * t * 0.35) * (t < dur ? 1 : Math.exp(-(t - dur) * 9));
      if (i < 0.004 * SR) e *= i / (0.004 * SR);
      out[i] += amps[k] * e * Math.sin(w * i);
    }
  }
  for (let i = 0; i < n; i++) out[i] *= vel * 0.22;
  return out;
}

function epiano(freq, dur, vel = 0.8) {
  const n = Math.floor((dur + 0.8) * SR);
  const out = new Float32Array(n);
  const w = 2 * Math.PI * freq / SR;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const e = Math.exp(-t * 1.6) * (t < dur ? 1 : Math.exp(-(t - dur) * 8)) * Math.min(1, i / (0.003 * SR));
    const mod = Math.sin(w * 14 * i) * 0.6 * Math.exp(-t * 12);
    const trem = 1 + 0.12 * Math.sin(2 * Math.PI * 4.5 * t);
    out[i] = (Math.sin(w * i + mod) + 0.25 * Math.sin(2 * w * i)) * e * trem * vel * 0.2;
  }
  return out;
}

function pad(freqs, dur, vel = 0.5, cutoff = 1800, attack = 0.6) {
  const n = Math.floor((dur + 0.8) * SR);
  const out = new Float32Array(n);
  for (const f0 of freqs) {
    for (const det of [-0.12, 0, 0.12]) {
      const f = f0 * Math.pow(2, det / 12);
      let ph = Math.random();
      const inc = f / SR;
      for (let i = 0; i < n; i++) {
        ph += inc; if (ph >= 1) ph -= 1;
        out[i] += (2 * ph - 1) * 0.33;
      }
    }
  }
  // one-pole 로우패스 2단
  const a = Math.exp(-2 * Math.PI * cutoff / SR);
  let y1 = 0, y2 = 0;
  for (let i = 0; i < n; i++) {
    y1 = (1 - a) * out[i] + a * y1;
    y2 = (1 - a) * y1 + a * y2;
    out[i] = y2 * env(i, n, attack, 0.8) * vel * 0.12 / Math.max(1, freqs.length * 0.6);
  }
  return out;
}

function strings(freqs, dur, vel = 0.5) {
  const n = Math.floor((dur + 1.0) * SR);
  const out = new Float32Array(n);
  for (const f0 of freqs) {
    for (const det of [-0.08, 0.05, 0.11]) {
      const f = f0 * Math.pow(2, det / 12);
      let ph = Math.random();
      for (let i = 0; i < n; i++) {
        const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * i / SR);
        ph += (f * vib) / SR; if (ph >= 1) ph -= 1;
        out[i] += (2 * ph - 1) * 0.3;
      }
    }
  }
  const a = Math.exp(-2 * Math.PI * 2400 / SR);
  let y = 0, y2 = 0;
  for (let i = 0; i < n; i++) {
    y = (1 - a) * out[i] + a * y; y2 = (1 - a) * y + a * y2;
    out[i] = y2 * env(i, n, 0.9, 1.0) * vel * 0.1 / Math.max(1, freqs.length * 0.6);
  }
  return out;
}

function pluck(freq, dur, vel = 0.7, damp = 0.996, r = Math.random) {
  // Karplus-Strong (어쿠스틱 기타 느낌)
  const n = Math.floor((dur + 1.5) * SR);
  const out = new Float32Array(n);
  const p = Math.max(2, Math.round(SR / freq));
  const buf = new Float32Array(p);
  for (let i = 0; i < p; i++) buf[i] = r() * 2 - 1;
  let idx = 0, last = 0;
  for (let i = 0; i < n; i++) {
    const cur = buf[idx];
    const nv = damp * 0.5 * (cur + last);
    last = cur;
    buf[idx] = nv;
    idx = (idx + 1) % p;
    const t = i / SR;
    out[i] = cur * vel * 0.35 * (t < dur ? 1 : Math.exp(-(t - dur) * 6));
  }
  return out;
}

function bell(freq, dur, vel = 0.6) {
  const n = Math.floor((dur + 1.5) * SR);
  const out = new Float32Array(n);
  const parts = [[1, 1, 2.2], [2.76, 0.5, 4], [5.4, 0.25, 7], [8.93, 0.12, 10]];
  for (const [m, a, d] of parts) {
    const w = 2 * Math.PI * freq * m / SR;
    if (freq * m > 15000) continue;
    for (let i = 0; i < n; i++) out[i] += a * Math.sin(w * i) * Math.exp(-d * i / SR);
  }
  for (let i = 0; i < n; i++) out[i] *= vel * 0.16 * Math.min(1, i / 40);
  return out;
}

function bass(freq, dur, vel = 0.8, drive = 1.5) {
  const n = Math.floor((dur + 0.15) * SR);
  const out = new Float32Array(n);
  const w = 2 * Math.PI * freq / SR;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const e = Math.min(1, i / (0.006 * SR)) * Math.exp(-t * 1.2) * (t < dur ? 1 : Math.exp(-(t - dur) * 30));
    const v = Math.sin(w * i) + 0.3 * Math.sin(2 * w * i);
    out[i] = Math.tanh(v * drive) * e * vel * 0.32;
  }
  return out;
}

function kick(vel = 1) {
  const n = Math.floor(0.4 * SR);
  const out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = 45 + 85 * Math.exp(-t * 28);
    ph += 2 * Math.PI * f / SR;
    out[i] = Math.sin(ph) * Math.exp(-t * 7.5) * vel * 0.9 + (i < 60 ? (Math.random() * 2 - 1) * 0.3 * (1 - i / 60) : 0);
  }
  return out;
}

function snare(vel = 1, r = Math.random) {
  const n = Math.floor(0.25 * SR);
  const out = new Float32Array(n);
  let lp = 0, prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const noise = r() * 2 - 1;
    const hp = noise - prev; prev = noise;
    lp = 0.6 * lp + 0.4 * hp;
    out[i] = (lp * Math.exp(-t * 18) * 0.8 + Math.sin(2 * Math.PI * 185 * t) * Math.exp(-t * 25) * 0.5) * vel * 0.55;
  }
  return out;
}

function clap(vel = 1, r = Math.random) {
  const n = Math.floor(0.3 * SR);
  const out = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const noise = r() * 2 - 1;
    const hp = noise - prev; prev = noise;
    const burst = (t % 0.011) < 0.004 && t < 0.035 ? 1 : 0;
    out[i] = hp * (burst * 0.8 + Math.exp(-t * 14) * (t > 0.03 ? 1 : 0.4)) * vel * 0.4;
  }
  return out;
}

function hat(vel = 1, open = false, r = Math.random) {
  const n = Math.floor((open ? 0.25 : 0.06) * SR);
  const out = new Float32Array(n);
  let p1 = 0, p2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const x = r() * 2 - 1;
    const hp = x - 2 * p1 + p2; // 2차 차분 = 고역 강조
    p2 = p1; p1 = x;
    out[i] = hp * Math.exp(-t * (open ? 14 : 70)) * vel * 0.09;
  }
  return out;
}

function shaker(vel = 1, r = Math.random) {
  const n = Math.floor(0.09 * SR);
  const out = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const x = r() * 2 - 1;
    const hp = x - prev; prev = x;
    const e = Math.sin(Math.PI * Math.min(1, t / 0.09));
    out[i] = hp * e * vel * 0.06;
  }
  return out;
}

function vinyl(seconds, r) {
  const n = Math.floor(seconds * SR);
  const out = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    lp = 0.97 * lp + 0.03 * (r() * 2 - 1);
    out[i] = lp * 0.05 + (r() < 0.0004 ? (r() * 2 - 1) * 0.25 : 0);
  }
  return out;
}

// ---------- 곡 정의 ----------
// sections: 각 섹션의 마디 수와 에너지 (0~1). 'chorus'는 비트 싱크 편집에서 "가장 매력적인 장면" 배치에 쓰인다.
export const TRACKS = [
  { id: 'gg-piano-01', title: '따스한 오후의 피아노', category: '감성적인 피아노', mood: ['감성', '따뜻함', '잔잔함'], bpm: 76, key: 60, scale: 'major', prog: [0, 4, 5, 3], style: 'piano', seed: 11 },
  { id: 'gg-jazz-01', title: '저녁 테이블 재즈', category: '잔잔한 재즈', mood: ['고급', '차분', '저녁'], bpm: 92, key: 57, scale: 'dorian', prog: [1, 4, 0, 5], style: 'jazz', seed: 21 },
  { id: 'gg-lounge-01', title: '라운지 바 무드', category: '세련된 라운지 음악', mood: ['세련', '고급', '호텔'], bpm: 100, key: 55, scale: 'minor', prog: [0, 5, 3, 4], style: 'lounge', seed: 31 },
  { id: 'gg-pop-01', title: '오늘의 핫플', category: '트렌디한 팝 스타일', mood: ['트렌디', '경쾌', '리듬'], bpm: 118, key: 62, scale: 'major', prog: [0, 4, 5, 3], style: 'pop', seed: 41 },
  { id: 'gg-pop-02', title: '저장해둘 맛집', category: '트렌디한 팝 스타일', mood: ['트렌디', '밝음'], bpm: 124, key: 64, scale: 'minor', prog: [5, 3, 0, 4], style: 'pop', seed: 42 },
  { id: 'gg-acoustic-01', title: '햇살 테라스', category: '경쾌한 어쿠스틱', mood: ['경쾌', '산뜻', '카페'], bpm: 108, key: 62, scale: 'major', prog: [0, 3, 4, 0], style: 'acoustic', seed: 51 },
  { id: 'gg-cute-01', title: '딸기 크림 한 스푼', category: '귀엽고 발랄한 음악', mood: ['귀여움', '발랄', '디저트'], bpm: 120, key: 67, scale: 'major', prog: [0, 5, 3, 4], style: 'cute', seed: 61 },
  { id: 'gg-cinema-01', title: '창가의 빛', category: '시네마틱 음악', mood: ['시네마틱', '몰입', '분위기'], bpm: 70, key: 50, scale: 'minor', prog: [0, 5, 2, 6], style: 'cinematic', seed: 71 },
  { id: 'gg-travel-01', title: '주말 여행 브이로그', category: '여행 브이로그 음악', mood: ['여행', '설렘', '브이로그'], bpm: 112, key: 60, scale: 'major', prog: [0, 4, 5, 3], style: 'travel', seed: 81 },
  { id: 'gg-classic-01', title: '실버 커틀러리', category: '고급스러운 클래식 스타일', mood: ['고급', '클래식', '파인다이닝'], bpm: 84, key: 58, scale: 'major', prog: [0, 3, 4, 0], style: 'classical', seed: 91 },
  { id: 'gg-rhythm-01', title: '숏폼 비트', category: '리듬감 있는 숏폼 음악', mood: ['리듬', '빠름', '임팩트'], bpm: 128, key: 57, scale: 'minor', prog: [0, 5, 6, 4], style: 'rhythm', seed: 101 },
  { id: 'gg-lofi-01', title: '비 오는 날 카페', category: '로파이 음악', mood: ['로파이', '편안', '카페'], bpm: 82, key: 62, scale: 'dorian', prog: [1, 4, 0, 5], style: 'lofi', seed: 111 },
  { id: 'gg-lofi-02', title: '책 읽는 오후', category: '로파이 음악', mood: ['로파이', '잔잔'], bpm: 74, key: 60, scale: 'major', prog: [3, 4, 2, 5], style: 'lofi', seed: 112 },
  { id: 'gg-acoustic-02', title: '골목 산책', category: '경쾌한 어쿠스틱', mood: ['산뜻', '브이로그'], bpm: 96, key: 65, scale: 'major', prog: [0, 5, 3, 4], style: 'acoustic', seed: 52 },
];

const SECTIONS = [
  { name: 'intro', bars: 4, energy: 0.45 },
  { name: 'verse', bars: 8, energy: 0.65 },
  { name: 'chorus', bars: 8, energy: 1.0 },
  { name: 'verse', bars: 4, energy: 0.6 },
  { name: 'chorus', bars: 8, energy: 1.0 },
  { name: 'outro', bars: 4, energy: 0.4 },
];

export function trackStructure(def) {
  const beat = 60 / def.bpm;
  const bar = beat * 4;
  let t = 0;
  const sections = SECTIONS.map((s) => {
    const sec = { name: s.name, start: +t.toFixed(3), end: +(t + s.bars * bar).toFixed(3), energy: s.energy, bars: s.bars };
    t += s.bars * bar;
    return sec;
  });
  const total = t + 1.5; // 잔향 꼬리
  const beats = [];
  for (let b = 0; b * beat < t - 1e-6; b++) beats.push(+(b * beat).toFixed(3));
  return { sections, total, beats, beatInterval: beat, barInterval: bar };
}

function reverb(mix) {
  // Schroeder 리버브 (콤 4개 + 올패스 2개)
  const combs = [1557, 1617, 1491, 1422];
  const aps = [225, 556];
  for (const [src, dst] of [[mix.revL, mix.L], [mix.revR, mix.R]]) {
    const out = new Float32Array(src.length);
    for (const d0 of combs) {
      const d = dst === mix.L ? d0 : d0 + 23;
      const buf = new Float32Array(d);
      let idx = 0, filt = 0;
      for (let i = 0; i < src.length; i++) {
        const y = buf[idx];
        filt = y * 0.8 + filt * 0.2;
        buf[idx] = src[i] + filt * 0.82;
        idx = (idx + 1) % d;
        out[i] += y * 0.25;
      }
    }
    for (const d of aps) {
      const buf = new Float32Array(d);
      let idx = 0;
      for (let i = 0; i < out.length; i++) {
        const bo = buf[idx];
        const y = -out[i] * 0.5 + bo;
        buf[idx] = out[i] + bo * 0.5;
        idx = (idx + 1) % d;
        out[i] = y;
      }
    }
    for (let i = 0; i < dst.length; i++) dst[i] += out[i];
  }
}

export function synthesizeTrack(def) {
  const r = rng(def.seed);
  const st = trackStructure(def);
  const { sections, beatInterval: beat, barInterval: bar } = st;
  const mix = new Mix(st.total);
  const swing = def.style === 'jazz' || def.style === 'lofi' ? 0.16 : 0;
  const sw = (i8) => (i8 % 2 === 1 ? swing * beat : 0); // 8분음표 스윙

  // 곡마다 다른 짧은 멜로디 동기(모티프): 후렴에서 코드에 맞춰 반복된다
  const motif = [];
  { const mr = rng(def.seed * 7919 + 3); let at = mr() < 0.5 ? 0 : 0.5; while (at < 3.6 && motif.length < 6) { const len = [0.5, 0.5, 1, 1, 1.5][Math.floor(mr() * 5)]; motif.push({ at, len, tone: Math.floor(mr() * 3), oct: mr() < 0.3 ? 0 : 1 }); at += len + (mr() < 0.25 ? 0.5 : 0); } }
  let barIndex = 0;
  for (const sec of sections) {
    for (let b = 0; b < sec.bars; b++, barIndex++) {
      const t0 = sec.start + b * bar;
      const degree = def.prog[barIndex % def.prog.length];
      const E = sec.energy;
      const chorus = sec.name === 'chorus';
      const outroFade = sec.name === 'outro' ? 1 - b / sec.bars * 0.6 : 1;
      const triad = chordTones(def.key, def.scale, degree, 3, def.style === 'jazz' || def.style === 'lofi' || def.style === 'lounge' ? 1 : 0);
      const bassNote = def.key - 24 + SCALES[def.scale][degree % 7];
      const g = outroFade;

      switch (def.style) {
        case 'piano':
        case 'classical': {
          // 왼손 아르페지오 + 오른손 멜로디
          const arp = [triad[0] - 12, triad[1] - 12, triad[2] - 12, triad[1]];
          for (let i = 0; i < 8; i++) mix.add(piano(NOTE(arp[i % 4]), beat * 0.9, 0.45 * g, 0.8), t0 + i * beat / 2, 1, -0.2, 0.3);
          if (sec.name !== 'intro') {
            const pat = chorus ? [0, 1.5, 2, 3] : [0, 2, 3];
            for (const pb of pat) {
              const tone = triad[Math.floor(r() * triad.length)] + 12;
              mix.add(piano(NOTE(tone), beat * 1.2, (chorus ? 0.75 : 0.6) * g, 1.1), t0 + pb * beat, 1, 0.15, 0.35);
            }
          }
          if (def.style === 'classical' && sec.name !== 'intro') mix.add(strings(triad.map((m) => NOTE(m)), bar, 0.45 * E * g), t0, 1, 0, 0.4);
          if (chorus) mix.add(bass(NOTE(bassNote), bar * 0.95, 0.35 * g, 1), t0, 1, 0, 0.1);
          break;
        }
        case 'jazz':
        case 'lounge': {
          // 로즈 컴핑 + 워킹/패턴 베이스 + 브러시
          const comp = def.style === 'jazz' ? [0, 1.5, 2.5, 3.5] : [0, 2];
          for (const cb of comp) for (const m of triad) mix.add(epiano(NOTE(m), beat * 0.7, 0.42 * g), t0 + cb * beat + sw(Math.round(cb * 2)), 0.8, 0.1, 0.3);
          for (let i = 0; i < 4; i++) {
            const walk = [0, 2, 4, 5][i];
            const bn = def.key - 24 + SCALES[def.scale][(degree + walk) % 7];
            mix.add(bass(NOTE(bn), beat * 0.85, 0.6 * g, 1.2), t0 + i * beat, 1, 0, 0.05);
          }
          if (sec.name !== 'intro') {
            for (let i = 0; i < 8; i++) mix.add(hat(0.5 * E * g, false, r), t0 + i * beat / 2 + sw(i), 1, 0.3, 0.1);
            if (def.style === 'lounge') {
              mix.add(kick(0.7 * g), t0, 1, 0, 0); mix.add(kick(0.6 * g), t0 + 2.5 * beat, 1, 0, 0);
              mix.add(snare(0.35 * g, r), t0 + beat, 1, 0, 0.2); mix.add(snare(0.35 * g, r), t0 + 3 * beat, 1, 0, 0.2);
              mix.add(pad(triad.map((m) => NOTE(m + 12)), bar, 0.35 * E * g, 1400), t0, 1, 0, 0.4);
            } else {
              mix.add(snare(0.18 * g, r), t0 + beat, 1, -0.2, 0.2); mix.add(snare(0.18 * g, r), t0 + 3 * beat, 1, -0.2, 0.2);
            }
          }
          if (chorus) {
            const mel = [triad[2] + 12, triad[1] + 12, triad[0] + 12];
            mix.add(epiano(NOTE(mel[barIndex % 3]), beat * 1.5, 0.5 * g), t0 + 0.5 * beat, 1, 0.3, 0.4);
          }
          break;
        }
        case 'pop':
        case 'rhythm':
        case 'travel': {
          const four = def.style !== 'travel' || chorus;
          for (let i = 0; i < 4; i++) {
            if (four || i % 2 === 0) mix.add(kick((sec.name === 'intro' ? 0.5 : 0.95) * g), t0 + i * beat, 1, 0, 0);
          }
          if (sec.name !== 'intro') {
            mix.add(clap(0.8 * g, r), t0 + beat, 1, 0, 0.2); mix.add(clap(0.8 * g, r), t0 + 3 * beat, 1, 0, 0.2);
            for (let i = 0; i < 8; i++) mix.add(hat((i % 2 ? 0.8 : 0.5) * E * g, i === 7 && chorus, r), t0 + i * beat / 2, 1, 0.25, 0.05);
          }
          // 신스 베이스 8분음
          for (let i = 0; i < 8; i++) mix.add(bass(NOTE(bassNote + (i === 7 ? 7 : 0)), beat * 0.42, (0.5 + 0.3 * E) * g, 2.2), t0 + i * beat / 2, 1, 0, 0);
          mix.add(pad(triad.map((m) => NOTE(m)), bar, (0.35 + 0.35 * E) * g, chorus ? 3200 : 1600, 0.05), t0, 1, 0, 0.3);
          if (chorus || def.style === 'travel') {
            const lead = def.style === 'travel' ? pluck : (f, d, v) => bell(f, d, v);
            const steps = [0, 0.75, 1.5, 2, 3];
            for (const s of steps) {
              const tone = triad[Math.floor(r() * 3)] + 12;
              mix.add(lead(NOTE(tone), beat * 0.5, 0.55 * g, 0.995, r), t0 + s * beat, 0.9, 0.2, 0.35);
            }
          }
          break;
        }
        case 'acoustic': {
          // 기타 스트럼 + 쉐이커 + 가벼운 킥
          const strum = [0, 1, 1.5, 2.5, 3];
          for (const s of strum) {
            triad.concat([triad[0] + 12]).forEach((m, k) => mix.add(pluck(NOTE(m - 12), beat * 0.9, 0.38 * g, 0.997, r), t0 + s * beat + k * 0.012, 0.9, -0.15 + k * 0.1, 0.25));
          }
          mix.add(bass(NOTE(bassNote), beat * 1.8, 0.45 * g, 1.1), t0, 1, 0, 0.05);
          mix.add(bass(NOTE(bassNote + 7), beat * 1.8, 0.4 * g, 1.1), t0 + 2 * beat, 1, 0, 0.05);
          if (sec.name !== 'intro') {
            for (let i = 0; i < 8; i++) mix.add(shaker(E * g, r), t0 + i * beat / 2, 1, 0.4, 0.1);
            mix.add(kick(0.55 * g), t0, 1, 0, 0); mix.add(kick(0.5 * g), t0 + 2 * beat, 1, 0, 0);
            mix.add(snare(0.25 * g, r), t0 + beat, 1, 0, 0.2); mix.add(snare(0.25 * g, r), t0 + 3 * beat, 1, 0, 0.2);
          }
          if (chorus) for (const s of [0.5, 1.5, 2.5]) mix.add(bell(NOTE(triad[Math.floor(r() * 3)] + 12), beat, 0.4 * g), t0 + s * beat, 1, 0.3, 0.4);
          break;
        }
        case 'cute': {
          for (let i = 0; i < 8; i++) {
            const m = triad[[0, 1, 2, 1, 2, 0, 1, 2][i]] + 12;
            mix.add(bell(NOTE(m), beat * 0.4, 0.45 * g), t0 + i * beat / 2, 1, i % 2 ? 0.3 : -0.3, 0.3);
          }
          for (let i = 0; i < 4; i++) mix.add(bass(NOTE(bassNote + (i % 2 ? 7 : 0)), beat * 0.5, 0.5 * g, 1.3), t0 + i * beat, 1, 0, 0);
          if (sec.name !== 'intro') {
            mix.add(kick(0.75 * g), t0, 1, 0, 0); mix.add(kick(0.7 * g), t0 + 2 * beat, 1, 0, 0);
            mix.add(clap(0.6 * g, r), t0 + beat, 1, 0, 0.2); mix.add(clap(0.6 * g, r), t0 + 3 * beat, 1, 0, 0.2);
            for (let i = 0; i < 8; i++) mix.add(shaker(0.8 * E * g, r), t0 + i * beat / 2, 1, 0.3, 0.05);
          }
          if (chorus) mix.add(pluck(NOTE(triad[2] + 24), beat * 2, 0.4 * g, 0.995, r), t0 + 1.5 * beat, 1, 0.1, 0.4);
          break;
        }
        case 'cinematic': {
          mix.add(strings(triad.map((m) => NOTE(m)).concat([NOTE(triad[0] - 12)]), bar, (0.5 + 0.4 * E) * g), t0, 1, 0, 0.5);
          mix.add(piano(NOTE(triad[b % 3] + 12), beat * 2, 0.5 * g, 0.7), t0, 1, 0.2, 0.5);
          mix.add(piano(NOTE(triad[(b + 1) % 3] + 12), beat * 2, 0.45 * g, 0.7), t0 + 2 * beat, 1, 0.2, 0.5);
          if (chorus) {
            mix.add(kick(0.9 * g), t0, 1, 0, 0.3); mix.add(kick(0.7 * g), t0 + 2 * beat, 1, 0, 0.3);
            mix.add(bass(NOTE(bassNote), bar, 0.5 * g, 1), t0, 1, 0, 0.2);
            for (let i = 0; i < 4; i++) mix.add(hat(0.6 * g, false, r), t0 + i * beat + beat / 2, 1, 0.3, 0.2);
          } else if (sec.name !== 'intro') {
            mix.add(bass(NOTE(bassNote), bar, 0.35 * g, 1), t0, 1, 0, 0.2);
          }
          break;
        }
        case 'lofi': {
          for (const cb of [0, 2.5]) for (const m of triad) mix.add(epiano(NOTE(m), beat * 1.6, 0.38 * g), t0 + cb * beat + 0.02, 0.9, 0, 0.3);
          mix.add(bass(NOTE(bassNote), beat * 1.5, 0.5 * g, 1), t0, 1, 0, 0.05);
          mix.add(bass(NOTE(bassNote + 5), beat * 1.0, 0.4 * g, 1), t0 + 2.5 * beat, 1, 0, 0.05);
          if (sec.name !== 'intro') {
            mix.add(kick(0.7 * g), t0, 1, 0, 0); mix.add(kick(0.6 * g), t0 + 2.5 * beat, 1, 0, 0);
            mix.add(snare(0.45 * g, r), t0 + beat + 0.015, 1, 0, 0.3); mix.add(snare(0.45 * g, r), t0 + 3 * beat + 0.015, 1, 0, 0.3);
            for (let i = 0; i < 8; i++) mix.add(hat(0.5 * g, false, r), t0 + i * beat / 2 + sw(i), 1, 0.3, 0.1);
          }
          if (chorus) mix.add(bell(NOTE(triad[(barIndex) % 3] + 12), beat * 1.5, 0.3 * g), t0 + 1.5 * beat, 1, 0.2, 0.5);
          break;
        }
        case 'bossa': {
          // 보사노바: 나일론 기타 싱코페이션 컴핑 + 루트·5도 베이스 + 림샷·쉐이커
          for (const cb of [0, 1.5, 2.5, 3.5]) triad.forEach((m, k) => mix.add(pluck(NOTE(m - 12), beat * 0.8, 0.32 * g, 0.996, r), t0 + cb * beat + k * 0.01, 0.9, -0.2 + k * 0.08, 0.25));
          mix.add(bass(NOTE(bassNote), beat * 1.4, 0.5 * g, 1), t0, 1, 0, 0.05);
          mix.add(bass(NOTE(bassNote + 7), beat * 0.9, 0.42 * g, 1), t0 + 1.5 * beat, 1, 0, 0.05);
          mix.add(bass(NOTE(bassNote), beat * 1.4, 0.48 * g, 1), t0 + 2 * beat, 1, 0, 0.05);
          mix.add(bass(NOTE(bassNote + 7), beat * 0.9, 0.42 * g, 1), t0 + 3.5 * beat, 1, 0, 0.05);
          if (sec.name !== 'intro') {
            for (const rb of [0.75, 2, 3.25]) mix.add(snare(0.16 * g, r), t0 + rb * beat, 1, 0.25, 0.15);
            for (let i = 0; i < 8; i++) mix.add(shaker(0.7 * E * g, r), t0 + i * beat / 2, 1, 0.35, 0.05);
            mix.add(kick(0.45 * g), t0, 1, 0, 0); mix.add(kick(0.4 * g), t0 + 2 * beat, 1, 0, 0);
          }
          if (chorus || sec.name === 'verse') for (const mo of motif) mix.add(epiano(NOTE(triad[mo.tone % 3] + 12 * mo.oct), beat * mo.len, (chorus ? 0.5 : 0.32) * g), t0 + mo.at * beat, 1, 0.25, 0.4);
          break;
        }
        case 'citypop': {
          // 시티팝: 오프비트 로즈 코드 + 펑키 옥타브 베이스 + 16비트 하이햇 + 벨 리드
          for (const cb of [0.5, 1.5, 2.5, 3.5]) for (const m of triad) mix.add(epiano(NOTE(m), beat * 0.45, 0.38 * g), t0 + cb * beat, 0.85, -0.1, 0.25);
          for (let i = 0; i < 8; i++) mix.add(bass(NOTE(bassNote + (i % 2 ? 12 : 0) + (i === 6 ? 7 : 0)), beat * 0.4, (0.55 + 0.2 * E) * g, 1.8), t0 + i * beat / 2, 1, 0, 0);
          if (sec.name !== 'intro') {
            mix.add(kick(0.85 * g), t0, 1, 0, 0); mix.add(kick(0.75 * g), t0 + 2.5 * beat, 1, 0, 0);
            mix.add(snare(0.55 * g, r), t0 + beat, 1, 0, 0.25); mix.add(snare(0.55 * g, r), t0 + 3 * beat, 1, 0, 0.25);
            for (let i = 0; i < 16; i++) mix.add(hat((i % 4 === 2 ? 0.7 : 0.4) * E * g, false, r), t0 + i * beat / 4, 1, 0.3, 0.05);
            mix.add(pad(triad.map((m) => NOTE(m + 12)), bar, 0.25 * E * g, 2400), t0, 1, 0, 0.35);
          }
          if (chorus) for (const mo of motif) mix.add(bell(NOTE(triad[mo.tone % 3] + 12 * (mo.oct + 1)), beat * mo.len, 0.45 * g), t0 + mo.at * beat, 1, 0.2, 0.4);
          break;
        }
        case 'house': {
          // 칠 하우스: 4온더플로어 킥 + 오프비트 오픈햇 + 코드 스탭 + 오프비트 베이스
          for (let i = 0; i < 4; i++) mix.add(kick((sec.name === 'intro' ? 0.55 : 0.9) * g), t0 + i * beat, 1, 0, 0);
          for (let i = 0; i < 4; i++) mix.add(hat(0.55 * E * g, true, r), t0 + i * beat + beat / 2, 1, 0.2, 0.1);
          if (sec.name !== 'intro') {
            mix.add(clap(0.65 * g, r), t0 + beat, 1, 0, 0.3); mix.add(clap(0.65 * g, r), t0 + 3 * beat, 1, 0, 0.3);
            for (let i = 0; i < 4; i++) mix.add(bass(NOTE(bassNote), beat * 0.35, 0.6 * g, 2), t0 + i * beat + beat / 2, 1, 0, 0);
          }
          for (const cb of [0.5, 1.75, 3]) for (const m of triad) mix.add(pluck(NOTE(m), beat * 0.4, 0.3 * g, 0.993, r), t0 + cb * beat, 0.9, 0.1, 0.45);
          mix.add(pad(triad.map((m) => NOTE(m)), bar, (0.2 + 0.25 * E) * g, chorus ? 2800 : 1400, 0.3), t0, 1, 0, 0.4);
          if (chorus) for (const mo of motif) mix.add(bell(NOTE(triad[mo.tone % 3] + 12 * (mo.oct + 1)), beat * mo.len, 0.4 * g), t0 + mo.at * beat, 1, -0.2, 0.45);
          break;
        }
        default:
          break;
      }
    }
  }
  reverb(mix);
  if (def.style === 'lofi') {
    const v = vinyl(st.total, r);
    mix.add(v, 0, 1, 0, 0);
    // 로파이: 전체 로우패스
    for (const ch of [mix.L, mix.R]) {
      const a = Math.exp(-2 * Math.PI * 5500 / SR);
      let y = 0;
      for (let i = 0; i < ch.length; i++) { y = (1 - a) * ch[i] + a * y; ch[i] = y; }
    }
  }
  // 마스터: 소프트 클리핑 + 피크 정규화(-1dBFS)
  let peak = 0;
  for (const ch of [mix.L, mix.R]) for (let i = 0; i < ch.length; i++) { ch[i] = Math.tanh(ch[i] * 1.1); peak = Math.max(peak, Math.abs(ch[i])); }
  const norm = peak > 0 ? 0.89 / peak : 1;
  // 시작 20ms / 끝 1.2초 페이드
  const n = mix.n;
  for (const ch of [mix.L, mix.R]) for (let i = 0; i < n; i++) {
    let f = norm;
    if (i < 0.02 * SR) f *= i / (0.02 * SR);
    if (i > n - 1.2 * SR) f *= Math.max(0, (n - i) / (1.2 * SR));
    ch[i] *= f;
  }
  return { left: mix.L, right: mix.R, sampleRate: SR, structure: st };
}

export function encodeWav(channels, sampleRate) {
  const nCh = channels.length;
  const len = channels[0].length;
  const buf = Buffer.alloc(44 + len * nCh * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + len * nCh * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(nCh, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * nCh * 2, 28); buf.writeUInt16LE(nCh * 2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(len * nCh * 2, 40);
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < nCh; c++) {
    const v = Math.max(-1, Math.min(1, channels[c][i]));
    buf.writeInt16LE(Math.round(v * 32767), o); o += 2;
  }
  return buf;
}

// ---------- 효과음 (직접 합성, 상업적 사용 가능) ----------
export const SFX = [
  { id: 'whoosh', title: '부드러운 스우시', use: '화면 전환' },
  { id: 'pop', title: '가벼운 팝', use: '자막 등장' },
  { id: 'shutter', title: '카메라 셔터', use: '사진 강조' },
  { id: 'ding', title: '띵 (메뉴 등장)', use: '핵심 메뉴 등장' },
  { id: 'sparkle', title: '반짝임', use: '디저트·귀여운 장면' },
  { id: 'swish', title: '짧은 스윽', use: '빠른 컷 전환' },
];

export function synthesizeSfx(id) {
  const r = rng(id.length * 7919 + id.charCodeAt(0));
  let out;
  if (id === 'whoosh' || id === 'swish') {
    const d = id === 'whoosh' ? 0.6 : 0.28;
    const n = Math.floor(d * SR);
    out = new Float32Array(n);
    let lp = 0, bp = 0;
    for (let i = 0; i < n; i++) {
      const p = i / n;
      const fc = 300 + 4200 * Math.sin(Math.PI * p);
      const f = 2 * Math.sin(Math.PI * fc / SR);
      const x = r() * 2 - 1;
      // 상태변수 필터 (밴드패스)
      lp += f * bp; const hp = x - lp - 0.5 * bp; bp += f * hp;
      out[i] = bp * Math.sin(Math.PI * p) * 0.5;
    }
  } else if (id === 'pop') {
    const n = Math.floor(0.14 * SR);
    out = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      ph += 2 * Math.PI * (380 + 900 * Math.exp(-t * 60)) / SR;
      out[i] = Math.sin(ph) * Math.exp(-t * 32) * 0.7;
    }
  } else if (id === 'shutter') {
    const n = Math.floor(0.22 * SR);
    out = new Float32Array(n);
    let prev = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const x = r() * 2 - 1; const hp = x - prev; prev = x;
      const c1 = Math.exp(-t * 140), c2 = t > 0.09 ? Math.exp(-(t - 0.09) * 110) : 0;
      out[i] = hp * (c1 + 0.8 * c2) * 0.8 + Math.sin(2 * Math.PI * 2200 * t) * c1 * 0.15;
    }
  } else if (id === 'ding') {
    out = bell(NOTE(84), 0.6, 1.6);
  } else if (id === 'sparkle') {
    const n = Math.floor(1.0 * SR);
    out = new Float32Array(n);
    [88, 91, 95, 100].forEach((m, k) => {
      const b = bell(NOTE(m), 0.25, 0.9);
      const off = Math.floor(k * 0.07 * SR);
      for (let i = 0; i < b.length && off + i < n; i++) out[off + i] += b[i];
    });
  } else {
    out = new Float32Array(SR / 10);
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  if (peak > 0) for (let i = 0; i < out.length; i++) out[i] *= 0.8 / peak;
  return { left: out, right: out, sampleRate: SR };
}

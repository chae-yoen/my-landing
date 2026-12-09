// 음량 맞추기 (ITU-R BS.1770 / EBU R128 통합 라우드니스)
// 예전엔 ffmpeg loudnorm 필터(실시간 동적 조절, 약 4초)를 썼는데,
// 합성한 곡은 처음부터 끝까지 다 알고 있으니 한 번 재서 '고정 음량'으로 맞추는 게 더 빠르고 곡의 강약도 그대로 남는다.

function biquad(x, b, a) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

/** K-가중 필터 (libebur128과 같은 계수식) */
function kWeight(x, rate) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan(Math.PI * f0 / rate);
  const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const s1 = biquad(x, [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0], [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]);
  f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / rate);
  a0 = 1 + K / Q + K * K;
  return biquad(s1, [1, -2, 1], [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]);
}

/** 통합 라우드니스(LUFS): 400ms 블록, 75% 겹침, 절대(-70) + 상대(-10 LU) 게이트 */
export function integratedLoudness(channels, rate) {
  const w = channels.map((c) => kWeight(c, rate));
  const block = Math.round(rate * 0.4), hop = Math.round(rate * 0.1);
  const z = [];
  for (let s = 0; s + block <= w[0].length; s += hop) {
    let sum = 0;
    for (const c of w) { let acc = 0; for (let i = s; i < s + block; i++) acc += c[i] * c[i]; sum += acc / block; }
    z.push(sum);
  }
  const L = (v) => -0.691 + 10 * Math.log10(v);
  const abs = z.filter((v) => L(v) > -70);
  if (!abs.length) return -70;
  const rel = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((v) => L(v) > rel);
  return L(gated.reduce((a, b) => a + b, 0) / gated.length);
}

/** 목표 음량(LUFS)이 되도록 곡 전체에 같은 배율을 곱함. 돌려주는 값: 적용한 dB */
export function normalizeLoudness(channels, rate, target = -16) {
  const lufs = integratedLoudness(channels, rate);
  const gainDb = Math.max(-30, Math.min(30, target - lufs));
  const g = 10 ** (gainDb / 20);
  for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= g;
  return { lufs, gainDb };
}

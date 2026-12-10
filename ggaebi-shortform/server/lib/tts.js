// 선택형 AI 내레이션 — Google Cloud Text-to-Speech (한국어 여성·남성 음성)
// 키가 있으면 Google의 실제 음성 목록을 조회해, 계정에서 쓸 수 있는 한국어 음성만 고를 수 있게 한다 (가짜 음성 선택지 없음).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getSecret, DATA_DIR } from './config.js';
import { ffprobe, runFfmpeg } from './ffmpeg.js';
import { recordUsage, ttsTier, TTS_TIERS } from './usage.js';

// 분위기 프리셋 — 같은 음성이라도 속도·높낮이로 느낌을 바꾼다 (Chirp HD 음성은 높낮이 조절이 안 돼서 원래 목소리 그대로)
export const VOICE_STYLES = [
  { id: 'natural-female', label: '자연스러운 20대 여성 (기본)', voice: 'ko-KR-Neural2-A', gender: 'FEMALE', rate: 1.05, pitch: 1.0 },
  { id: 'bright-female', label: '밝고 발랄한 여성', voice: 'ko-KR-Neural2-A', gender: 'FEMALE', rate: 1.1, pitch: 2.5 },
  { id: 'calm-female', label: '차분하고 다정한 여성', voice: 'ko-KR-Neural2-B', gender: 'FEMALE', rate: 0.97, pitch: -0.5 },
  { id: 'vlog', label: '감성 브이로그 여성', voice: 'ko-KR-Wavenet-B', gender: 'FEMALE', rate: 0.96, pitch: 0.5 },
  { id: 'info', label: '또박또박 정보 전달 여성', voice: 'ko-KR-Wavenet-A', gender: 'FEMALE', rate: 1.06, pitch: 0 },
  { id: 'soft-female', label: '부드럽고 잔잔한 여성', voice: 'ko-KR-Wavenet-B', gender: 'FEMALE', rate: 0.92, pitch: -1.5 },
  // ---- 남성 목소리 10가지 ----
  { id: 'natural-male', label: '자연스러운 20대 남성', voice: 'ko-KR-Neural2-C', gender: 'MALE', rate: 1.05, pitch: 0 },
  { id: 'bright-male', label: '밝고 친근한 남성', voice: 'ko-KR-Neural2-C', gender: 'MALE', rate: 1.1, pitch: 2 },
  { id: 'calm-male', label: '차분하고 듬직한 남성', voice: 'ko-KR-Wavenet-D', gender: 'MALE', rate: 0.96, pitch: -1.5 },
  { id: 'info-male', label: '또박또박 정보 전달 남성', voice: 'ko-KR-Wavenet-C', gender: 'MALE', rate: 1.05, pitch: 0 },
  { id: 'vlog-male', label: '감성 브이로그 남성', voice: 'ko-KR-Wavenet-C', gender: 'MALE', rate: 0.96, pitch: -0.5 },
  { id: 'deep-male', label: '낮고 깊은 내레이터 남성', voice: 'ko-KR-Neural2-C', gender: 'MALE', rate: 0.92, pitch: -4 },
  { id: 'hype-male', label: '신나는 리뷰어 남성', voice: 'ko-KR-Wavenet-D', gender: 'MALE', rate: 1.15, pitch: 1.5 },
  { id: 'hd-charon', label: '생생한 실제 사람 같은 남성 (Chirp HD)', voice: 'ko-KR-Chirp3-HD-Charon', gender: 'MALE', rate: 1, pitch: null },
  { id: 'hd-puck', label: '발랄한 청년 남성 (Chirp HD)', voice: 'ko-KR-Chirp3-HD-Puck', gender: 'MALE', rate: 1, pitch: null },
  { id: 'hd-orus', label: '묵직하고 신뢰감 있는 남성 (Chirp HD)', voice: 'ko-KR-Chirp3-HD-Orus', gender: 'MALE', rate: 1, pitch: null },
];
export const DEFAULT_VOICE = 'natural-female';
export const SAMPLE_TEXT = '여기 진짜 분위기 좋더라고요. 다음에 데이트할 때 또 오려고요!';

let voiceCache = null;
const TTS_BASE = process.env.GGAEBI_TTS_BASE_URL || 'https://texttospeech.googleapis.com'; // 테스트용 주소 변경 가능

export function ttsAvailable() {
  return !!getSecret('GOOGLE_TTS_API_KEY');
}

function typeLabel(name) {
  if (/Chirp3-HD|Chirp-HD/.test(name)) return 'Chirp HD (가장 자연스러움)';
  if (/Neural2/.test(name)) return 'Neural2';
  if (/Wavenet/.test(name)) return 'WaveNet';
  if (/Studio/.test(name)) return 'Studio';
  return 'Standard';
}

async function fetchVoices() {
  const key = getSecret('GOOGLE_TTS_API_KEY');
  if (!voiceCache) {
    const r = await fetch(`${TTS_BASE}/v1/voices?languageCode=ko-KR&key=${encodeURIComponent(key)}`);
    if (!r.ok) throw new Error(`Google TTS 음성 목록 조회 실패 (HTTP ${r.status}). API 키와 Text-to-Speech API 사용 설정을 확인해 주세요.`);
    const j = await r.json();
    voiceCache = (j.voices || []).filter((v) => (v.languageCodes || []).includes('ko-KR'));
  }
  return voiceCache;
}

/** 선택지: 분위기 프리셋 + 계정에서 쓸 수 있는 모든 한국어 음성 (여성·남성) */
export async function listAvailableVoices() {
  const key = getSecret('GOOGLE_TTS_API_KEY');
  if (!key) return { configured: false, styles: VOICE_STYLES.map((v) => ({ ...v, available: false, group: 'preset' })) };
  const voices = await fetchVoices();
  const names = new Set(voices.map((v) => v.name));
  const all = voices.filter((v) => v.ssmlGender === 'FEMALE' || v.ssmlGender === 'MALE').sort((a, b) => typeLabel(a.name).localeCompare(typeLabel(b.name)) || a.name.localeCompare(b.name));
  return {
    configured: true,
    styles: [
      ...VOICE_STYLES.map((v) => ({ ...v, available: names.has(v.voice), group: 'preset' })),
      ...all.map((v) => ({ id: `g:${v.name}`, label: `${v.name.replace('ko-KR-', '')} · ${typeLabel(v.name)}`, voice: v.name, gender: v.ssmlGender, rate: 1, pitch: 0, available: true, group: 'google' })),
    ],
  };
}

function resolveStyle(styleId) {
  if (String(styleId || '').startsWith('g:')) return { id: styleId, voice: styleId.slice(2), rate: 1, pitch: null };
  return VOICE_STYLES.find((v) => v.id === styleId) || VOICE_STYLES[0]; // 모르는 설정은 기본 목소리로
}

async function callSynthesize(text, st, rate) {
  const key = getSecret('GOOGLE_TTS_API_KEY');
  const audioConfig = { audioEncoding: 'MP3', speakingRate: Math.max(0.5, Math.min(2, (st.rate || 1) * rate)), sampleRateHertz: 48000 };
  if (st.pitch != null && !/Chirp/.test(st.voice)) audioConfig.pitch = st.pitch;
  const send = (cfg) => fetch(`${TTS_BASE}/v1/text:synthesize?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: { text }, voice: { languageCode: 'ko-KR', name: st.voice }, audioConfig: cfg }),
  });
  let r = await send(audioConfig);
  if (r.status === 400) {
    // 일부 음성(Chirp HD 등)은 속도·높낮이 설정을 지원하지 않을 수 있어 기본값으로 재시도
    r = await send({ audioEncoding: 'MP3', sampleRateHertz: 48000 });
  }
  if (!r.ok) throw new Error(`Google TTS 오류 (HTTP ${r.status}): ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const tier = ttsTier(st.voice);
  recordUsage({ service: 'tts', purpose: 'narration', model: st.voice, tier, chars: text.length, costUsd: (text.length / 1e6) * TTS_TIERS[tier].perMillion });
  return Buffer.from(j.audioContent, 'base64');
}

export async function synthesize(text, styleId, { rate = 1, outFile }) {
  if (!getSecret('GOOGLE_TTS_API_KEY')) throw new Error('Google TTS API 키가 없어 내레이션을 만들 수 없어요. 환경 설정에서 키를 입력해 주세요.');
  const buf = await callSynthesize(text, resolveStyle(styleId), rate);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, buf);
  return { file: outFile, duration: ffprobe(outFile).duration };
}

/** 목소리 미리 듣기 샘플 (한 번 만들면 저장해 두고 재사용) */
export async function voiceSample(styleId) {
  const st = resolveStyle(styleId);
  const dir = path.join(DATA_DIR, 'tts-samples');
  const name = `${crypto.createHash('sha1').update(JSON.stringify([st.voice, st.rate, st.pitch, SAMPLE_TEXT])).digest('hex').slice(0, 12)}.mp3`;
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) await synthesize(SAMPLE_TEXT, styleId, { outFile: file });
  return { file, url: `/media/tts-samples/${name}` };
}

/**
 * 장면 내레이션 생성.
 * - 문장마다 속도(speed)를 따로 줄 수 있다: 실제 속도 = 전체 속도(rate) × 문장 속도
 * - targetDuration(타임라인에서 길이를 직접 늘이거나 줄인 경우)이 있으면 그 길이에 맞게 속도를 다시 정해
 *   음성을 만들고, 남은 미세한 차이는 음높이를 유지하는 시간 늘이기(atempo)로 정확히 맞춘다.
 * - 다음 문장과 겹칠 만큼 길어도 빠르게 만들지 않는다: 장면 길이를 늘려서 맞춘다(planner.fitTimelineToNarration).
 * segments: [{id, text, start, speed?, targetDuration?}] → { [id]: {file, duration, rate, tempo, speed, rateUsed, fitUsed, tooLong} }
 */
export async function generateNarration(segments, { voice, rate = 1, dir, total, onProgress, all }) {
  const sorted = segments.slice().sort((a, b) => a.start - b.start);
  const everyone = (all || segments).slice().sort((a, b) => a.start - b.start);
  const out = {};
  // 문장끼리는 서로 상관없으니 4문장씩 동시에 요청 (한 문장씩 기다리던 것보다 훨씬 빠름)
  let nextIdx = 0, done = 0;
  const one = async (i) => {
    const s = sorted[i];
    const next = everyone.find((x) => x.start > s.start + 0.01 && x.id !== s.id);
    const avail = Math.max(0.8, (next ? next.start : total - 0.3) - s.start - 0.1);
    const rel = `narration/${s.id}_${Date.now()}.mp3`;
    const abs = path.join(dir, rel);
    let speed = s.speed || 1;
    let r = await synthesize(s.text, voice, { rate: rate * speed, outFile: abs });
    let used = rate * speed;
    let tempo = 1;
    const target = s.targetDuration > 0.2 ? s.targetDuration : null;
    if (target) {
      // 길이에 맞추기: 차이가 크면 말하기 속도를 바꿔 자연스럽게 다시 만들고, 남은 차이는 atempo로 정확히
      const ratio = r.duration / target;
      if (Math.abs(ratio - 1) > 0.06) {
        speed = Math.max(0.5, Math.min(2, speed * ratio));
        used = rate * speed;
        r = await synthesize(s.text, voice, { rate: used, outFile: abs });
      }
      tempo = Math.max(0.5, Math.min(2, r.duration / target));
      if (Math.abs(tempo - 1) > 0.01) {
        const tmp = abs.replace(/\.mp3$/, '_fit.mp3');
        await runFfmpeg(['-i', abs, '-filter:a', `atempo=${tempo.toFixed(4)}`, '-t', target.toFixed(3), '-ar', '48000', '-c:a', 'libmp3lame', '-b:a', '160k', tmp]);
        fs.renameSync(tmp, abs);
        r = { file: abs, duration: ffprobe(abs).duration };
      } else tempo = 1;
    }
    // 다음 문장과 겹칠 만큼 길어도 말을 빠르게 만들지 않아요 — 장면 길이를 늘려서 맞춰요(fitTimelineToNarration)
    out[s.id] = {
      file: rel, duration: +r.duration.toFixed(3), rate: +used.toFixed(3), tempo: +tempo.toFixed(4),
      speed: +speed.toFixed(3), rateUsed: +(rate * speed).toFixed(3), fitUsed: target || null,
      tooLong: r.duration > avail + 0.05,
      fitShort: target ? Math.abs(r.duration - target) > 0.1 : false, // 속도 한계(0.5~2배)로 길이를 다 못 맞춤
    };
    done++;
    onProgress?.(done / sorted.length, `음성 생성 ${done}/${sorted.length}`);
  };
  const worker = async () => { while (nextIdx < sorted.length) await one(nextIdx++); };
  onProgress?.(0, `음성 생성 0/${sorted.length}`);
  await Promise.all(Array.from({ length: Math.min(4, sorted.length) }, worker));
  return out;
}

/** 글자 수 기준 예상 비용 (Neural2/WaveNet: 100만 자당 약 $16, 월 100만 자 무료 구간 존재 — Google 가격표 기준, 변경 가능) */
export function estimateTtsCost(chars) {
  return { chars, usd: +((chars / 1e6) * 16).toFixed(4), note: 'Google Cloud 월 무료 사용량(WaveNet/Neural2 100만 자) 안에서는 무료일 수 있어요.' };
}

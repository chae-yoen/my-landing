// 선택형 AI 내레이션 — Google Cloud Text-to-Speech (한국어 여성 음성만 제공)
// 키가 있으면 Google의 실제 음성 목록을 조회해, 계정에서 쓸 수 있는 한국어 여성 음성만 보여준다 (가짜 음성 선택지 없음).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getSecret, DATA_DIR } from './config.js';
import { ffprobe } from './ffmpeg.js';

// 분위기 프리셋 (모두 여성 음성) — 같은 음성이라도 속도·높낮이로 느낌을 바꾼다
export const VOICE_STYLES = [
  { id: 'natural-female', label: '자연스러운 20대 여성 (기본)', voice: 'ko-KR-Neural2-A', gender: 'FEMALE', rate: 1.05, pitch: 1.0 },
  { id: 'bright-female', label: '밝고 발랄한 여성', voice: 'ko-KR-Neural2-A', gender: 'FEMALE', rate: 1.1, pitch: 2.5 },
  { id: 'calm-female', label: '차분하고 다정한 여성', voice: 'ko-KR-Neural2-B', gender: 'FEMALE', rate: 0.97, pitch: -0.5 },
  { id: 'vlog', label: '감성 브이로그 여성', voice: 'ko-KR-Wavenet-B', gender: 'FEMALE', rate: 0.96, pitch: 0.5 },
  { id: 'info', label: '또박또박 정보 전달 여성', voice: 'ko-KR-Wavenet-A', gender: 'FEMALE', rate: 1.06, pitch: 0 },
  { id: 'soft-female', label: '부드럽고 잔잔한 여성', voice: 'ko-KR-Wavenet-B', gender: 'FEMALE', rate: 0.92, pitch: -1.5 },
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

/** 선택지: 분위기 프리셋 + 계정에서 쓸 수 있는 모든 한국어 '여성' 음성 (남성 음성은 제외) */
export async function listAvailableVoices() {
  const key = getSecret('GOOGLE_TTS_API_KEY');
  if (!key) return { configured: false, styles: VOICE_STYLES.map((v) => ({ ...v, available: false, group: 'preset' })) };
  const voices = await fetchVoices();
  const names = new Set(voices.map((v) => v.name));
  const female = voices.filter((v) => v.ssmlGender === 'FEMALE').sort((a, b) => typeLabel(a.name).localeCompare(typeLabel(b.name)) || a.name.localeCompare(b.name));
  return {
    configured: true,
    styles: [
      ...VOICE_STYLES.map((v) => ({ ...v, available: names.has(v.voice), group: 'preset' })),
      ...female.map((v) => ({ id: `g:${v.name}`, label: `${v.name.replace('ko-KR-', '')} · ${typeLabel(v.name)}`, voice: v.name, gender: 'FEMALE', rate: 1, pitch: 0, available: true, group: 'google' })),
    ],
  };
}

function resolveStyle(styleId) {
  if (String(styleId || '').startsWith('g:')) return { id: styleId, voice: styleId.slice(2), rate: 1, pitch: null };
  return VOICE_STYLES.find((v) => v.id === styleId) || VOICE_STYLES[0]; // 예전 남성 음성 설정은 기본 여성 음성으로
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
 * 장면 내레이션 생성. 음성이 다음 문장과 겹칠 만큼 길면 조금 빠르게 다시 만들어 겹치지 않게 한다.
 * segments: [{id, text, start}], total: 영상 길이 → { [id]: {file, duration, rate} }
 */
export async function generateNarration(segments, { voice, rate = 1, dir, total, onProgress, all }) {
  const sorted = segments.slice().sort((a, b) => a.start - b.start);
  const everyone = (all || segments).slice().sort((a, b) => a.start - b.start);
  const out = {};
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    onProgress?.(i / sorted.length, `음성 생성 ${i + 1}/${sorted.length}`);
    const next = everyone.find((x) => x.start > s.start + 0.01);
    const avail = Math.max(0.8, (next ? next.start : total - 0.3) - s.start - 0.1);
    const rel = `narration/${s.id}_${Date.now()}.mp3`;
    let r = await synthesize(s.text, voice, { rate, outFile: path.join(dir, rel) });
    let used = rate;
    if (r.duration > avail) {
      used = Math.min(rate * 1.3, rate * (r.duration / avail) * 1.04);
      r = await synthesize(s.text, voice, { rate: used, outFile: path.join(dir, rel) });
    }
    out[s.id] = { file: rel, duration: +r.duration.toFixed(3), rate: +used.toFixed(2), tooLong: r.duration > avail + 0.05 };
  }
  return out;
}

/** 글자 수 기준 예상 비용 (Neural2/WaveNet: 100만 자당 약 $16, 월 100만 자 무료 구간 존재 — Google 가격표 기준, 변경 가능) */
export function estimateTtsCost(chars) {
  return { chars, usd: +((chars / 1e6) * 16).toFixed(4), note: 'Google Cloud 월 무료 사용량(WaveNet/Neural2 100만 자) 안에서는 무료일 수 있어요.' };
}

// 선택형 AI 내레이션 — Google Cloud Text-to-Speech (한국어 Neural2/WaveNet 음성)
// 키가 있으면 Google의 실제 음성 목록을 조회해 존재하는 음성만 사용한다 (가짜 음성 선택지 없음).
import fs from 'node:fs';
import path from 'node:path';
import { getSecret } from './config.js';
import { ffprobe } from './ffmpeg.js';

// 스타일 → Google 한국어 음성 (속도·피치로 분위기 조절). 실제 존재 여부는 voices API로 확인한다.
export const VOICE_STYLES = [
  { id: 'natural-female', label: '자연스러운 20대 여성 목소리', voice: 'ko-KR-Neural2-A', gender: 'FEMALE', rate: 1.05, pitch: 1.0 },
  { id: 'calm-female', label: '차분한 여성 목소리', voice: 'ko-KR-Neural2-B', gender: 'FEMALE', rate: 0.95, pitch: -1.0 },
  { id: 'bright-female', label: '밝고 발랄한 여성 목소리', voice: 'ko-KR-Neural2-A', gender: 'FEMALE', rate: 1.1, pitch: 2.5 },
  { id: 'vlog', label: '감성적인 브이로그 목소리', voice: 'ko-KR-Wavenet-B', gender: 'FEMALE', rate: 0.95, pitch: 0 },
  { id: 'info', label: '정보 전달형 목소리', voice: 'ko-KR-Wavenet-A', gender: 'FEMALE', rate: 1.08, pitch: 0 },
  { id: 'natural-male', label: '자연스러운 남성 목소리', voice: 'ko-KR-Neural2-C', gender: 'MALE', rate: 1.0, pitch: 0 },
];

let voiceCache = null;

export function ttsAvailable() {
  return !!getSecret('GOOGLE_TTS_API_KEY');
}

export async function listAvailableVoices() {
  const key = getSecret('GOOGLE_TTS_API_KEY');
  if (!key) return { configured: false, styles: VOICE_STYLES.map((v) => ({ ...v, available: false })) };
  if (!voiceCache) {
    const r = await fetch(`https://texttospeech.googleapis.com/v1/voices?languageCode=ko-KR&key=${encodeURIComponent(key)}`);
    if (!r.ok) throw new Error(`Google TTS 음성 목록 조회 실패 (HTTP ${r.status}). API 키와 Text-to-Speech API 사용 설정을 확인해 주세요.`);
    const j = await r.json();
    voiceCache = new Set((j.voices || []).map((v) => v.name));
  }
  return { configured: true, styles: VOICE_STYLES.map((v) => ({ ...v, available: voiceCache.has(v.voice) })) };
}

export async function synthesize(text, styleId, { rate = 1, outFile }) {
  const key = getSecret('GOOGLE_TTS_API_KEY');
  if (!key) throw new Error('Google TTS API 키가 없어 내레이션을 만들 수 없어요. 환경 설정에서 키를 입력해 주세요.');
  const st = VOICE_STYLES.find((v) => v.id === styleId) || VOICE_STYLES[0];
  const r = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: 'ko-KR', name: st.voice },
      audioConfig: { audioEncoding: 'MP3', speakingRate: Math.max(0.5, Math.min(2, st.rate * rate)), pitch: st.pitch, sampleRateHertz: 48000 },
    }),
  });
  if (!r.ok) {
    const t = await r.text();
    throw new Error(`Google TTS 오류 (HTTP ${r.status}): ${t.slice(0, 200)}`);
  }
  const j = await r.json();
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, Buffer.from(j.audioContent, 'base64'));
  return { file: outFile, duration: ffprobe(outFile).duration };
}

/** 글자 수 기준 예상 비용 (Neural2/WaveNet: 100만 자당 약 $16, 월 100만 자 무료 구간 존재 — Google 가격표 기준, 변경 가능) */
export function estimateTtsCost(chars) {
  return { chars, usd: +((chars / 1e6) * 16).toFixed(4), note: 'Google Cloud 월 무료 사용량(WaveNet/Neural2 100만 자) 안에서는 무료일 수 있어요.' };
}

// 마무리(엔딩) 장면 배경 이미지 만들기
// - color: 영상 스타일 색상 그라데이션 (무료, 기본값)
// - blur: 영상에 쓴 사진을 크게 흐리고 어둡게 한 배경 (무료)
// - ai: Gemini API 이미지 생성 (선택, 유료) — 실제 음식·사람·사물은 만들지 않는 추상 배경만 요청
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { getSecret, getSettings } from './config.js';
import { projectDir } from './store.js';
import { outroPalette } from '../../shared/cover.js';
import { recordUsage, GEMINI_IMAGE_USD } from './usage.js';

const W = 1080, H = 1920;
const GEMINI_BASE = process.env.GGAEBI_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com'; // 테스트용 주소 변경 가능

function hexToRgb(h) {
  const s = String(h || '#000000').replace('#', '');
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

async function toneOf(buf) {
  const st = await sharp(buf).resize(64, 114).stats();
  const [r, g, b] = st.channels.map((c) => c.mean);
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? 'dark' : 'light'; // 배경이 밝으면 어두운 글씨
}

export async function colorBackground(c1, c2) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs>
    <linearGradient id="g" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2 || c1}"/></linearGradient>
    <radialGradient id="v" cx="0.5" cy="0.42" r="0.75"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.14"/></radialGradient>
  </defs><rect width="100%" height="100%" fill="url(#g)"/><rect width="100%" height="100%" fill="url(#v)"/></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
}

export async function blurBackground(photoFile, tint) {
  const [r, g, b] = hexToRgb(tint || '#000000');
  const base = await sharp(photoFile).resize(W, H, { fit: 'cover', position: 'attention' }).blur(45).modulate({ brightness: 0.62, saturation: 0.85 }).toBuffer();
  const overlay = await sharp({ create: { width: W, height: H, channels: 4, background: { r, g, b, alpha: 0.28 } } }).png().toBuffer();
  return sharp(base).composite([{ input: overlay }]).jpeg({ quality: 92 }).toBuffer();
}

// ---- Gemini 이미지 생성 (모델 이름은 계정에서 사용 가능한 모델을 조회해 선택) ----
export function aiImageAvailable() {
  return !!getSecret('GEMINI_API_KEY');
}

export const AI_IMAGE_COST = { usd: 0.04, note: 'Google Gemini 이미지 생성 1장 기준 대략 $0.02~0.04 (모델·시점에 따라 달라요. Google AI Studio 가격표에서 확인하세요).' };

let modelCache = null;
export async function findImageModel() {
  const key = getSecret('GEMINI_API_KEY');
  if (!key) throw new Error('Gemini API 키가 없어요. 환경 설정에서 입력해 주세요.');
  const preferred = getSettings().geminiImageModel;
  if (preferred) return preferred;
  if (modelCache) return modelCache;
  const r = await fetch(`${GEMINI_BASE}/v1beta/models?pageSize=200&key=${encodeURIComponent(key)}`);
  if (!r.ok) throw new Error(`Gemini 모델 목록 조회 실패 (HTTP ${r.status}). 키와 'Generative Language API' 사용 설정을 확인해 주세요.`);
  const j = await r.json();
  const cands = (j.models || []).filter((m) => /image/i.test(m.name) && (m.supportedGenerationMethods || []).includes('generateContent'));
  if (!cands.length) throw new Error('이 키로 사용할 수 있는 Gemini 이미지 생성 모델을 찾지 못했어요.');
  cands.sort((a, b) => (/preview|exp/.test(a.name) ? 1 : 0) - (/preview|exp/.test(b.name) ? 1 : 0) || b.name.localeCompare(a.name));
  modelCache = cands[0].name.replace(/^models\//, '');
  return modelCache;
}

export async function aiBackground({ styleLabel, mood, category, palette }) {
  const key = getSecret('GEMINI_API_KEY');
  const model = await findImageModel();
  const prompt = `A soft, abstract, out-of-focus vertical background image (9:16) for the closing card of a short-form video. Mood: ${mood || styleLabel || 'warm and calm'}. Theme hint: ${category || 'restaurant review'}. Use a gentle color palette around ${palette.join(' and ')}, with subtle bokeh light and smooth gradients, plenty of empty space in the center for text. Strictly no food, no people, no hands, no objects, no buildings, no text, no letters, no logos, no watermark.`;
  const r = await fetch(`${GEMINI_BASE}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '9:16' } } }),
  });
  if (!r.ok) throw new Error(`Gemini 이미지 생성 실패 (HTTP ${r.status}): ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data || p.inline_data?.data);
  const data = part?.inlineData?.data || part?.inline_data?.data;
  recordUsage({ service: 'gemini', purpose: 'outro-bg', model, images: data ? 1 : 0, costUsd: data ? GEMINI_IMAGE_USD : 0 });
  if (!data) throw new Error('Gemini가 이미지를 돌려주지 않았어요 (안전 정책 또는 모델 제한). 스타일 색상 배경을 사용해 주세요.');
  const buf = await sharp(Buffer.from(data, 'base64')).resize(W, H, { fit: 'cover' }).jpeg({ quality: 92 }).toBuffer();
  return { buf, model };
}

/**
 * 엔딩 배경 생성 → 프로젝트에 저장. 반환: { bgFile, textTone, bgType, model? }
 */
export async function makeOutroBackground(project, tl, { type = 'color', colors, mediaId } = {}) {
  const pal = outroPalette(tl.styleId);
  const dir = projectDir(project.id);
  let buf, model = null;
  if (type === 'ai') {
    const out = await aiBackground({ styleLabel: tl.styleId, mood: project.settings?.mood, category: project.blog?.categoryLabel, palette: colors || pal.colors });
    buf = out.buf;
    model = out.model;
  } else if (type === 'blur') {
    const m = project.media.find((x) => x.id === mediaId) || project.media.find((x) => x.id === tl.cover?.mediaId) || project.media.find((x) => x.used && x.kind === 'image') || project.media[0];
    if (!m) throw new Error('블러 배경에 쓸 사진이 없어요');
    buf = await blurBackground(path.join(dir, m.kind === 'video' ? m.frameFile : m.workFile), colors?.[0] || pal.colors[1]);
    mediaId = m.id;
  } else {
    const c = colors?.length ? colors : pal.colors;
    buf = await colorBackground(c[0], c[1] || c[0]);
  }
  const rel = `media/generated/outro_${type}_${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10)}.jpg`;
  fs.mkdirSync(path.join(dir, 'media', 'generated'), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), buf);
  return { bgFile: rel, textTone: type === 'blur' ? 'light' : await toneOf(buf), bgType: type, mediaId: type === 'blur' ? mediaId : null, model };
}

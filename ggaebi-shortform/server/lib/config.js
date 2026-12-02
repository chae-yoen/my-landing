// 경로·설정·비밀키 관리. API 키는 서버 측 파일(data/secrets.json) 또는 환경 변수에만 저장되고
// 프론트엔드에는 "설정됨/안 됨" 상태와 마스킹된 값만 전달된다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..', '..');
export const DATA_DIR = process.env.GGAEBI_DATA_DIR || path.join(ROOT, 'data');
export const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
export const MUSIC_DIR = path.join(DATA_DIR, 'music');
export const SFX_DIR = path.join(DATA_DIR, 'sfx');
export const STYLES_FILE = path.join(DATA_DIR, 'styles.json');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
export const SECRETS_FILE = path.join(DATA_DIR, 'secrets.json');
export const FONTS_DIR = path.join(ROOT, 'server', 'assets', 'fonts');
export const WEB_DIST = path.join(ROOT, 'web', 'dist');
export const SHARED_DIR = path.join(ROOT, 'shared');

for (const d of [DATA_DIR, PROJECTS_DIR, MUSIC_DIR, path.join(MUSIC_DIR, 'builtin'), path.join(MUSIC_DIR, 'user'), SFX_DIR]) {
  fs.mkdirSync(d, { recursive: true });
}

// .env 파일 간단 로더 (외부 의존성 없이)
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export const DEFAULT_SETTINGS = {
  claudeModel: 'claude-opus-5-5',
  claudeEffort: 'medium',
  allowPhotoUpload: false, // 사진을 외부 AI(Claude)로 보내는 것에 대한 동의 (기본: 동의 안 함)
  defaultPlatform: 'all',
  defaultDuration: 30,
  defaultStyle: 'auto',
  defaultMode: 'oneclick',
  defaultSubtitleStyle: 'auto',
  renderQuality: 'standard',
  sfxEnabled: true,
  autoCover: true, // 영상 첫 장면에 후킹 커버(썸네일) 자동 삽입
  defaultNarration: 'auto',
  defaultVoice: 'natural-female', // 'auto' = Google TTS 키가 있으면 내레이션 기본으로 켜기
  reviewHookCover: true, // 원클릭 제작 시 렌더링 전에 후킹 문구·썸네일을 직접 고르기
  autoOutro: true, // 영상 끝에 마무리(엔딩) 장면 자동 삽입
  outroBg: 'color', // 엔딩 배경: color(스타일 색상) | blur(사진 블러) | ai(Gemini 이미지, 유료)
  remoteAutoStart: false, // 프로그램을 켤 때 '어디서나 접속'(Cloudflare 무료 터널)도 같이 켜기
  musicMode: 'fresh', // 배경음악: fresh(영상마다 새 곡 만들기) | library(라이브러리에서 최근에 안 쓴 곡 고르기)
  geminiImageModel: '', // 비워두면 계정에서 사용 가능한 이미지 모델 자동 선택
  port: 5178,
};

export function getSettings() {
  return { ...DEFAULT_SETTINGS, ...readJson(SETTINGS_FILE, {}) };
}

export function saveSettings(patch) {
  const next = { ...getSettings(), ...patch };
  writeJsonAtomic(SETTINGS_FILE, next);
  return next;
}

const SECRET_KEYS = {
  ANTHROPIC_API_KEY: 'Claude API (블로그·사진 분석, 기획, 자막, 게시글)',
  GOOGLE_TTS_API_KEY: 'Google Cloud Text-to-Speech (AI 내레이션)',
  RUNWAY_API_KEY: 'Runway (AI 이미지 투 비디오)',
  GEMINI_API_KEY: 'Google Gemini API (AI 엔딩 배경 이미지)',
};

export function getSecret(name) {
  const stored = readJson(SECRETS_FILE, {});
  return process.env[name] || stored[name] || '';
}

export function setSecret(name, value) {
  if (!SECRET_KEYS[name]) throw new Error('알 수 없는 키 이름');
  const stored = readJson(SECRETS_FILE, {});
  if (value) stored[name] = String(value).trim();
  else delete stored[name];
  writeJsonAtomic(SECRETS_FILE, stored);
  try { fs.chmodSync(SECRETS_FILE, 0o600); } catch { /* windows */ }
}

export function secretStatus() {
  const stored = readJson(SECRETS_FILE, {});
  return Object.entries(SECRET_KEYS).map(([name, label]) => {
    const v = process.env[name] || stored[name] || '';
    return {
      name,
      label,
      configured: !!v,
      source: process.env[name] ? '환경 변수(.env)' : stored[name] ? '설정 화면에서 저장' : null,
      masked: v ? `${v.slice(0, 6)}…${v.slice(-4)}` : '',
    };
  });
}

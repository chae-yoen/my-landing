// API 사용량·비용 기록: Claude(글·사진 분석, 가게 검색) / Google 음성(TTS) / Gemini 이미지
// - 호출할 때마다 data/usage.jsonl에 한 줄씩 쌓음 (서버를 껐다 켜도 남아요)
// - 어느 프로젝트에서 누가(나/초대한 친구) 썼는지도 같이 기록 (AsyncLocalStorage로 요청·작업마다 따라다님)
// - 비용은 '공개 가격표 기준 예상치'예요. 실제 청구액은 Anthropic 콘솔·Google Cloud 결제 화면이 정답
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DATA_DIR } from './config.js';

const FILE = path.join(DATA_DIR, 'usage.jsonl');
export const usageCtx = new AsyncLocalStorage();

/** 이 안에서 일어나는 API 호출은 이 프로젝트·사용자 것으로 기록 */
export function withUsageContext(ctx, fn) {
  return usageCtx.run({ ...(usageCtx.getStore() || {}), ...ctx }, fn);
}

// Google Cloud Text-to-Speech 공개 가격 (1백만 글자당 USD, 매달 무료 글자 수)
// https://cloud.google.com/text-to-speech/pricing
export const TTS_TIERS = {
  standard: { label: 'Standard', perMillion: 4, freeChars: 4e6 },
  wavenet: { label: 'WaveNet', perMillion: 4, freeChars: 4e6 },
  neural2: { label: 'Neural2', perMillion: 16, freeChars: 1e6 },
  chirp: { label: 'Chirp 3: HD', perMillion: 30, freeChars: 1e6 },
  studio: { label: 'Studio', perMillion: 160, freeChars: 1e6 },
};
export function ttsTier(voice) {
  const v = String(voice || '');
  if (/Chirp/i.test(v)) return 'chirp';
  if (/Neural2/i.test(v)) return 'neural2';
  if (/Wavenet/i.test(v)) return 'wavenet';
  if (/Studio/i.test(v)) return 'studio';
  return 'standard';
}
// Gemini 이미지 생성: 이미지 1장당 약 $0.039 (gemini-2.5-flash-image 기준, 모델마다 다를 수 있음)
export const GEMINI_IMAGE_USD = 0.039;

/** 사용 1건 기록. rec: { service: 'claude'|'tts'|'gemini', purpose, model, costUsd, ...세부 } */
export function recordUsage(rec) {
  const ctx = usageCtx.getStore() || {};
  const line = { at: new Date().toISOString(), projectId: ctx.projectId || null, by: ctx.role === 'guest' ? 'guest' : 'owner', ...rec, costUsd: +(Number(rec.costUsd) || 0).toFixed(5) };
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.appendFileSync(FILE, JSON.stringify(line) + '\n');
  } catch (e) { console.error('[usage] 기록 실패', e.message); }
  cache = null;
  return line;
}

let cache = null; // { size, rows }
export function readUsage() {
  let size = 0;
  try { size = fs.statSync(FILE).size; } catch { return []; }
  if (cache?.size === size) return cache.rows;
  const rows = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  cache = { size, rows };
  return rows;
}

// 한국 시간 기준 날짜·달 (클라우드 서버는 UTC라서)
const kst = (iso) => new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString();
const dayOf = (iso) => kst(iso).slice(0, 10);
const monthOf = (iso) => kst(iso).slice(0, 7);

/** 화면용 요약: 오늘·이번 달·전체, 서비스별·용도별·프로젝트별·날짜별, 음성 무료 한도 */
export function usageSummary({ projectTitle = () => null, days = 30 } = {}) {
  const rows = readUsage();
  const now = new Date().toISOString();
  const today = dayOf(now), month = monthOf(now);
  const sum = (list) => +list.reduce((a, r) => a + (r.costUsd || 0), 0).toFixed(4);
  const group = (list, key) => {
    const m = new Map();
    for (const r of list) {
      const k = key(r) ?? '(없음)';
      const g = m.get(k) || { key: k, costUsd: 0, calls: 0, last: null };
      g.costUsd += r.costUsd || 0; g.calls++; g.last = r.at;
      m.set(k, g);
    }
    return [...m.values()].map((g) => ({ ...g, costUsd: +g.costUsd.toFixed(4) })).sort((a, b) => b.costUsd - a.costUsd);
  };
  const thisMonth = rows.filter((r) => monthOf(r.at) === month);
  // 최근 N일 날짜별 (빈 날도 0으로)
  const daily = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = dayOf(new Date(Date.now() - i * 86400e3).toISOString());
    const list = rows.filter((r) => dayOf(r.at) === d);
    daily.push({ day: d, costUsd: sum(list), claude: sum(list.filter((r) => r.service === 'claude')), tts: sum(list.filter((r) => r.service === 'tts')), gemini: sum(list.filter((r) => r.service === 'gemini')) });
  }
  // 음성: 이번 달 글자 수 vs 무료 한도 (무료 한도 안이면 실제로는 0원)
  const tts = Object.entries(TTS_TIERS).map(([id, t]) => {
    const chars = thisMonth.filter((r) => r.service === 'tts' && r.tier === id).reduce((a, r) => a + (r.chars || 0), 0);
    return { id, label: t.label, chars, freeChars: t.freeChars, perMillion: t.perMillion, overUsd: +((Math.max(0, chars - t.freeChars) / 1e6) * t.perMillion).toFixed(4) };
  }).filter((t) => t.chars > 0);
  const claude = rows.filter((r) => r.service === 'claude');
  return {
    since: rows[0]?.at || null,
    totals: { today: sum(rows.filter((r) => dayOf(r.at) === today)), month: sum(thisMonth), all: sum(rows) },
    month,
    byService: group(thisMonth, (r) => r.service),
    byServiceAll: group(rows, (r) => r.service),
    byPurpose: group(thisMonth, (r) => `${r.service}:${r.purpose || ''}`),
    byProject: group(rows.filter((r) => r.projectId), (r) => r.projectId).map((g) => ({ ...g, projectId: g.key, title: projectTitle(g.key) })),
    byWho: group(thisMonth, (r) => r.by || 'owner'),
    daily,
    tts,
    tokens: { input: claude.reduce((a, r) => a + (r.inputTokens || 0), 0), output: claude.reduce((a, r) => a + (r.outputTokens || 0), 0), webSearches: claude.reduce((a, r) => a + (r.webSearches || 0), 0) },
    recent: rows.slice(-60).reverse().map((r) => ({ ...r, title: r.projectId ? projectTitle(r.projectId) : null })),
  };
}

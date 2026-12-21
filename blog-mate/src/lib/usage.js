// API 사용량·비용 추정 (브라우저에 저장)
// 가격은 USD 기준 추정치예요 (100만 토큰당). 정확한 청구 금액은 console.anthropic.com 에서 확인해 주세요
import { kvGet, kvSet } from './db.js';

export const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-fable-5-2': { input: 8, output: 40 },
};
export const WEB_SEARCH_PER_1000 = 10;

export function estimateCost(u) {
  if (!u) return 0;
  // GPT 는 모델마다 가격이 달라서 여기서는 계산하지 않음 (OpenAI 콘솔에서 확인)
  if (u.model && !String(u.model).startsWith('claude')) return 0;
  const p = PRICES[u.model] || PRICES['claude-opus-5-5'];
  return (u.input * p.input + u.output * p.output) / 1e6 + ((u.webSearches || 0) * WEB_SEARCH_PER_1000) / 1000;
}

let queue = Promise.resolve();
export function recordUsage(u, task) {
  if (!u) return;
  queue = queue.then(async () => {
    try {
      const s = (await kvGet('usage')) || { totalCost: 0, calls: 0, input: 0, output: 0, webSearches: 0, byTask: {}, byMonth: {} };
      const cost = estimateCost(u);
      const month = new Date().toISOString().slice(0, 7);
      s.totalCost += cost;
      s.calls += 1;
      s.input += u.input;
      s.output += u.output;
      s.webSearches += u.webSearches || 0;
      s.byTask[task] = (s.byTask[task] || 0) + cost;
      s.byMonth[month] = (s.byMonth[month] || 0) + cost;
      s.last = { task, cost, at: new Date().toISOString() };
      await kvSet('usage', s);
      window.dispatchEvent(new CustomEvent('usage-updated', { detail: s }));
    } catch {
      /* 사용량 기록 실패는 무시 */
    }
  });
}
export const getUsage = () => kvGet('usage');
export const resetUsage = () => kvSet('usage', null);
export const formatUSD = (n) => `$${(n || 0).toFixed(n < 1 ? 3 : 2)}`;

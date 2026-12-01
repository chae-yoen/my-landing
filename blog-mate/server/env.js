// .env 로딩 + 키가 어디서 왔는지 기록 (윈도우/맥 시스템 환경 변수가 .env보다 우선 적용되는 문제 진단용)
import dotenv from 'dotenv';

const presetKey = process.env.ANTHROPIC_API_KEY;
const presetBase = process.env.ANTHROPIC_BASE_URL;
const loaded = dotenv.config();

export const envInfo = {
  envFileFound: !loaded.error,
  keySource: presetKey ? 'system' : process.env.ANTHROPIC_API_KEY ? '.env' : 'none',
  baseUrlSource: presetBase ? 'system' : process.env.ANTHROPIC_BASE_URL ? '.env' : 'none',
};

// 앞뒤 공백·따옴표 정리 (복사할 때 딸려온 경우)
if (process.env.ANTHROPIC_API_KEY) {
  process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY.trim().replace(/^["']|["']$/g, '').trim();
}

/** 키를 노출하지 않고 형태만 설명 */
export function describeKey() {
  const k = process.env.ANTHROPIC_API_KEY || '';
  if (!k) return '없음';
  const kind = (k.match(/^sk-ant-[a-z]+/) || ['알 수 없는 형식'])[0];
  return `${kind}… (${k.length}자)`;
}

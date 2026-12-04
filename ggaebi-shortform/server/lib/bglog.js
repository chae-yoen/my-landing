// 백그라운드(창 없이) 실행 중이면 화면 대신 data/logs/server.log 에 기록을 남긴다.
// index.js에서 가장 먼저 불러와야 다른 모듈의 시작 메시지도 기록된다.
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = process.env.GGAEBI_DATA_DIR || path.join(ROOT, 'data');
export const LOG_FILE = path.join(DATA, 'logs', 'server.log');
export const BACKGROUND = process.env.GGAEBI_BACKGROUND === '1';

if (BACKGROUND) {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  // 5MB가 넘으면 이전 기록은 server.old.log로
  try { if (fs.statSync(LOG_FILE).size > 5 * 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE.replace(/\.log$/, '.old.log')); } catch { /* 처음 */ }
  const write = (level, args) => {
    try { fs.appendFileSync(LOG_FILE, `[${new Date().toLocaleString('ko-KR')}] ${level}${util.format(...args)}\n`); } catch { /* 디스크 문제는 무시 */ }
  };
  console.log = (...a) => write('', a);
  console.info = (...a) => write('', a);
  console.warn = (...a) => write('⚠️ ', a);
  console.error = (...a) => write('❌ ', a);
  // 창이 없으니, 예상 못 한 오류 하나로 프로그램이 조용히 꺼지지 않게 기록만 하고 계속 실행
  process.on('uncaughtException', (e) => write('❌ 처리되지 않은 오류: ', [e?.stack || e]));
  process.on('unhandledRejection', (e) => write('❌ 처리되지 않은 오류: ', [e?.stack || e]));
  write('', ['──────── 깨비의 AI 숏폼 메이커 시작 (백그라운드) ────────']);
}

// start 파일에서 실행: 바탕화면·시작 메뉴 바로가기와 'PC를 켤 때 자동 실행'을 준비 (실패해도 실행은 계속)
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launcherSupport, createShortcuts, setAutoLaunch } from '../server/lib/launcher.js';

const dataDir = process.env.GGAEBI_DATA_DIR || path.join(ROOT, 'data');
let settings = {};
try { settings = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')); } catch { /* 처음 */ }
const sup = launcherSupport();
if (sup.shortcut) {
  try { const r = createShortcuts(); console.log(`  🖱️  바탕화면·시작 메뉴에 '깨비 숏폼 메이커' 아이콘을 만들었어요 (${r.desktop})`); } catch (e) { console.log(`  (바로가기 아이콘을 만들지 못했어요: ${e.message.split('\n')[0]})`); }
}
if (sup.autoLaunch) {
  if (settings.autoLaunchOptOut) console.log('  ⏸  PC를 켤 때 자동 실행은 꺼 두셨어요 (환경 설정에서 다시 켤 수 있어요)');
  else {
    try { setAutoLaunch(true); console.log('  🔁 이제 PC를 켜면 깨비 숏폼 메이커가 창 없이 자동으로 켜져요 (환경 설정에서 끌 수 있어요)'); } catch (e) { console.log(`  (자동 실행을 설정하지 못했어요: ${e.message})`); }
  }
}

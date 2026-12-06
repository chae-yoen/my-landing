// 프로그램 파일 지문: 업데이트(ZIP 덮어쓰기 등)로 코드가 바뀌었는지 알아내는 데 사용
// 서버는 켜질 때 지문을 기억하고, 실행 파일·바로가기는 디스크의 지문과 비교해서 다르면 새 버전으로 다시 켠다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DIRS = ['server', 'shared', path.join('web', 'src'), path.join('web', 'public'), 'scripts'];
const FILES = ['package.json', path.join('web', 'index.html')];

function walk(dir, out) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(m?js|cjs|jsx|json|html|css|svg|png|ico|webmanifest|vbs|ttf|otf)$/.test(e.name)) out.push(p);
  }
}

/** 코드 파일들의 크기·수정 시각으로 만든 짧은 지문 */
function codeFingerprint(root = ROOT) {
  const files = [];
  for (const d of DIRS) walk(path.join(root, d), files);
  for (const f of FILES) files.push(path.join(root, f));
  files.sort();
  const h = crypto.createHash('sha1');
  for (const f of files) {
    try { const st = fs.statSync(f); h.update(`${path.relative(root, f)}|${st.size}|${Math.round(st.mtimeMs)}\n`); } catch { /* 없음 */ }
  }
  return h.digest('hex').slice(0, 16);
}

/** 화면 소스 지문 (빌드할 때 web/dist/.source-fingerprint에 기록) */
function webFingerprint(root = ROOT) {
  const files = [];
  for (const d of [path.join('web', 'src'), path.join('web', 'public'), 'shared']) walk(path.join(root, d), files);
  files.push(path.join(root, 'web', 'index.html'), path.join(root, 'web', 'vite.config.js'), path.join(root, 'package.json'));
  files.sort();
  const h = crypto.createHash('sha1');
  for (const f of files) { try { const st = fs.statSync(f); h.update(`${path.relative(root, f)}|${st.size}|${Math.round(st.mtimeMs)}\n`); } catch { /* */ } }
  return h.digest('hex').slice(0, 16);
}
const STAMP = (root) => path.join(root, 'web', 'dist', '.source-fingerprint');

/** 화면 파일(web/dist)을 다시 만들어야 하는지: 없거나, 마지막 빌드 뒤로 화면 소스가 조금이라도 바뀌었으면 true
 *  (ZIP으로 덮어쓰면 파일 시각이 예전 날짜일 수 있어서, 시각 비교가 아니라 지문 비교) */
function needsBuild(root = ROOT) {
  if (!fs.existsSync(path.join(root, 'web', 'dist', 'index.html'))) return true;
  let stamp = '';
  try { stamp = fs.readFileSync(STAMP(root), 'utf8').trim(); } catch { return true; }
  return stamp !== webFingerprint(root);
}
function markBuilt(root = ROOT) {
  try { fs.writeFileSync(STAMP(root), webFingerprint(root)); } catch { /* */ }
}

module.exports = { codeFingerprint, webFingerprint, needsBuild, markBuilt, ROOT };

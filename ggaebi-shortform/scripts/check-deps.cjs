// 실행 전에 package.json에 있는 패키지가 모두 설치돼 있는지 확인 (업데이트로 새 패키지가 생기면 npm install 필요)
// 모두 있으면 0, 하나라도 없으면 1로 끝남
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const need = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
const missing = need.filter((n) => !fs.existsSync(path.join(root, 'node_modules', n, 'package.json')));
if (missing.length) {
  console.log(`[안내] 새로 필요한 프로그램이 있어요: ${missing.join(', ')}`);
  process.exit(1);
}

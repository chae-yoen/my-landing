// 앱 아이콘 만들기 (오리지널 디자인: 초록 둥근 사각형 + 흰 클래퍼보드) → web/public/
// 실행: node scripts/make-icons.mjs  (만든 파일은 저장소에 포함되어 있어 평소엔 실행할 필요 없음)
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const out = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'web', 'public');
fs.mkdirSync(out, { recursive: true });
const svg = (pad = 0) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect x="${pad}" y="${pad}" width="${512 - 2 * pad}" height="${512 - 2 * pad}" rx="${112 - pad / 2}" fill="#4c9a6a"/>
  <g transform="translate(256 270) scale(${(512 - 2 * pad) / 512}) translate(-256 -270)">
    <rect x="116" y="214" width="280" height="176" rx="22" fill="#ffffff"/>
    <g transform="rotate(-14 116 196)">
      <rect x="112" y="146" width="284" height="56" rx="14" fill="#ffffff"/>
      <path d="M150 146 l34 56 h34 l-34 -56z M222 146 l34 56 h34 l-34 -56z M294 146 l34 56 h34 l-34 -56z" fill="#4c9a6a"/>
    </g>
    <path d="M226 260 v84 l74 -42z" fill="#ffd84d"/>
  </g>
</svg>`;
const png = (size, pad) => sharp(Buffer.from(svg(pad))).resize(size, size).png().toBuffer();
fs.writeFileSync(path.join(out, 'icon.svg'), svg(0));
fs.writeFileSync(path.join(out, 'icon-192.png'), await png(192, 0));
fs.writeFileSync(path.join(out, 'icon-512.png'), await png(512, 0));
fs.writeFileSync(path.join(out, 'icon-maskable-512.png'), await png(512, 40));
fs.writeFileSync(path.join(out, 'apple-touch-icon.png'), await png(180, 0));
// 윈도우 바로가기용 .ico (PNG를 그대로 담는 형식: 16·32·48·256)
const sizes = [16, 32, 48, 256];
const imgs = await Promise.all(sizes.map((s) => png(s, 0)));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let off = head.length;
sizes.forEach((s, i) => {
  const e = 6 + i * 16;
  head.writeUInt8(s >= 256 ? 0 : s, e); head.writeUInt8(s >= 256 ? 0 : s, e + 1);
  head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3);
  head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(imgs[i].length, e + 8); head.writeUInt32LE(off, e + 12);
  off += imgs[i].length;
});
fs.writeFileSync(path.join(out, 'ggaebi.ico'), Buffer.concat([head, ...imgs]));
fs.writeFileSync(path.join(out, 'manifest.webmanifest'), JSON.stringify({
  name: '깨비의 AI 숏폼 메이커',
  short_name: '깨비 숏폼',
  description: '블로그 URL과 사진으로 숏폼 영상을 자동으로 만들어요',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#f6f1e7',
  theme_color: '#4c9a6a',
  lang: 'ko',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
}, null, 2));
console.log('icons written to', out);

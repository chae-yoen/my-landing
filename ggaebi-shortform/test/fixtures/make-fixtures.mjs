// 테스트용 합성 사진/영상 생성 (실제 블로그 사진 아님)
import sharp from 'sharp';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const out = process.argv[2] || 'test/tmp/fixtures';
fs.mkdirSync(out, { recursive: true });
const scenes = [
  ['food1.jpg', 3024, 4032, '#f3e2c7', [['#c0392b', 0.5, 0.55, 0.28], ['#f1c40f', 0.45, 0.5, 0.12], ['#27ae60', 0.6, 0.62, 0.08]]],
  ['food2.jpg', 3024, 4032, '#efe6da', [['#8e5b3a', 0.55, 0.45, 0.3], ['#e67e22', 0.5, 0.42, 0.15]]],
  ['interior.jpg', 4032, 3024, '#5d4a3a', [['#d9b88f', 0.2, 0.4, 0.12], ['#d9b88f', 0.5, 0.4, 0.12], ['#d9b88f', 0.8, 0.4, 0.12], ['#2c2c2c', 0.5, 0.8, 0.2]]],
  ['outside.jpg', 3024, 4032, '#87b5d8', [['#7f6a55', 0.5, 0.7, 0.35], ['#ffffff', 0.5, 0.45, 0.08]]],
  ['menu.png', 1500, 2000, '#fdfdfd', []],
  ['dessert.webp', 3000, 3000, '#fbe9ef', [['#ff8fab', 0.5, 0.5, 0.25], ['#ffffff', 0.5, 0.45, 0.1]]],
  ['blurry.jpg', 3024, 4032, '#f3e2c7', [['#c0392b', 0.5, 0.55, 0.28]]],
  ['lowres.jpg', 600, 800, '#ddd', [['#3498db', 0.5, 0.5, 0.3]]],
];
for (const [name, w, h, bg, circles] of scenes) {
  let svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="g"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#000" stop-opacity=".25"/></radialGradient></defs><rect width="100%" height="100%" fill="${bg}"/>`;
  for (let i = 0; i < 40; i++) svg += `<rect x="${(i * 97) % w}" y="${(i * 211) % h}" width="${w / 30}" height="${h / 60}" fill="#000" opacity="0.06"/>`;
  for (const [c, x, y, r] of circles) svg += `<circle cx="${x * w}" cy="${y * h}" r="${r * Math.min(w, h)}" fill="${c}"/><circle cx="${x * w}" cy="${y * h}" r="${r * Math.min(w, h) * 0.6}" fill="url(#g)"/>`;
  if (name === 'menu.png') for (let i = 0; i < 14; i++) svg += `<rect x="150" y="${200 + i * 120}" width="${600 + (i % 3) * 150}" height="40" fill="#222"/><rect x="1100" y="${200 + i * 120}" width="250" height="40" fill="#222"/>`;
  svg += '</svg>';
  let img = sharp(Buffer.from(svg));
  if (name === 'blurry.jpg') img = sharp(await img.png().toBuffer()).blur(40);
  const file = `${out}/${name}`;
  if (name.endsWith('.png')) await img.png().toFile(file);
  else if (name.endsWith('.webp')) await img.webp().toFile(file);
  else await img.jpeg({ quality: 90 }).toFile(file);
}
// 동영상 (세로 1080x1920, 6초, 소리 포함)
execFileSync(process.env.FFMPEG_BIN || 'ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', `${out}/cooking.mov`]);
console.log('fixtures ok', fs.readdirSync(out));

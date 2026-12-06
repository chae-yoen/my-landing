// 사진·동영상 업로드 처리와 로컬(무료) 이미지 분석
// - HEIC 자동 변환, EXIF 회전 보정, 원본 파일 보존
// - 선명도(라플라시안 분산), 흔들림(방향성 그라디언트), 밝기, 대비, 색감, 저화질, 중복(dHash) 감지
// - 피사체 중심(attention) 추정, 자막 배치 여백 분석, 세로 영상 적합도
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { runFfmpeg, ffprobe, hasFilter } from './ffmpeg.js';

export const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif'];
export const VIDEO_EXT = ['.mp4', '.mov', '.m4v', '.webm'];

export function kindOf(name) {
  const ext = path.extname(name).toLowerCase();
  if (IMAGE_EXT.includes(ext)) return 'image';
  if (VIDEO_EXT.includes(ext)) return 'video';
  return null;
}

async function heicToJpeg(srcPath) {
  const { default: convert } = await import('heic-convert');
  const out = await convert({ buffer: fs.readFileSync(srcPath), format: 'JPEG', quality: 0.93 });
  return Buffer.from(out);
}

/**
 * 업로드된 파일 1개를 프로젝트 미디어로 등록
 */
export async function ingestFile(tmpPath, originalName, projectDir) {
  const kind = kindOf(originalName);
  if (!kind) {
    const ext = path.extname(originalName).toLowerCase() || '(확장자 없음)';
    throw Object.assign(new Error(`${originalName}: 지원하지 않는 형식(${ext})입니다. 사진은 JPG·PNG·WEBP·HEIC, 동영상은 MP4·MOV·M4V·WEBM을 올려 주세요.`), { code: 'UNSUPPORTED' });
  }
  const id = `m_${crypto.randomBytes(5).toString('hex')}`;
  const ext = path.extname(originalName).toLowerCase();
  const dirs = {
    original: path.join(projectDir, 'media', 'original'),
    work: path.join(projectDir, 'media', 'work'),
    thumb: path.join(projectDir, 'media', 'thumb'),
  };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const originalFile = path.join(dirs.original, `${id}${ext}`);
  fs.copyFileSync(tmpPath, originalFile); // 원본 보존
  const sha1 = crypto.createHash('sha1').update(fs.readFileSync(originalFile)).digest('hex');
  const base = { id, kind, originalName, originalFile: rel(projectDir, originalFile), sha1, addedAt: new Date().toISOString(), notes: [] };

  if (kind === 'image') {
    let input = originalFile;
    if (ext === '.heic' || ext === '.heif') {
      try {
        const jpg = await heicToJpeg(originalFile);
        input = path.join(dirs.work, `${id}_heic.jpg`);
        fs.writeFileSync(input, jpg);
        base.notes.push('HEIC → JPG 자동 변환');
      } catch (e) {
        fs.unlinkSync(originalFile);
        throw Object.assign(new Error(`${originalName}: HEIC 변환에 실패했어요 (${e.message}). 아이폰 설정 > 카메라 > 포맷 > '높은 호환성'으로 찍거나 JPG로 내보내 올려 주세요.`), { code: 'HEIC_FAIL' });
      }
    }
    const workFile = path.join(dirs.work, `${id}.jpg`);
    const img = sharp(input, { failOn: 'none' }).rotate(); // EXIF 회전 보정
    const meta = await sharp(input).metadata();
    await img.clone().resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 93, mozjpeg: true }).toFile(workFile);
    const wm = await sharp(workFile).metadata();
    const thumbFile = path.join(dirs.thumb, `${id}.jpg`);
    await sharp(workFile).resize({ width: 480, height: 480, fit: 'inside' }).jpeg({ quality: 82 }).toFile(thumbFile);
    const origW = (meta.orientation || 1) >= 5 ? meta.height : meta.width;
    const origH = (meta.orientation || 1) >= 5 ? meta.width : meta.height;
    const metrics = await analyzeImage(workFile);
    return {
      ...base,
      workFile: rel(projectDir, workFile),
      thumbFile: rel(projectDir, thumbFile),
      width: wm.width, height: wm.height,
      originalWidth: origW, originalHeight: origH,
      orientation: orientationOf(wm.width, wm.height),
      fileSize: fs.statSync(originalFile).size,
      metrics,
    };
  }

  // 동영상
  const info = ffprobe(originalFile);
  if (!info.hasVideo) throw Object.assign(new Error(`${originalName}: 영상 트랙을 찾을 수 없어요.`), { code: 'NO_VIDEO' });
  const proxyFile = path.join(dirs.work, `${id}_proxy.mp4`);
  // 브라우저 미리보기 + 렌더링 소스로 쓰는 H.264 변환본 (HEVC·WEBM도 재생 가능하도록)
  // 60fps로 찍은 영상은 60fps 그대로 (슬로모션 때 진짜 프레임을 써서 부드럽게), 그 외 30fps
  const fpsOut = info.fps > 40 ? 60 : 30;
  // HDR 영상은 일반(SDR) 색으로 톤매핑 — 안 하면 색이 바래 보임 (FFmpeg에 필터가 있을 때만)
  const tonemap = info.hdr && hasFilter('zscale') && hasFilter('tonemap')
    ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,'
    : '';
  await runFfmpeg(['-i', originalFile, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `${tonemap}scale='if(gt(iw,ih),min(1920,iw),-2)':'if(gt(iw,ih),-2,min(1920,ih))',fps=${fpsOut},format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', proxyFile]);
  const pinfo = ffprobe(proxyFile);
  const thumbFile = path.join(dirs.thumb, `${id}.jpg`);
  const mid = Math.min(pinfo.duration / 2, 1.5);
  await runFfmpeg(['-ss', String(mid), '-i', proxyFile, '-frames:v', '1', '-vf', 'scale=480:480:force_original_aspect_ratio=decrease', '-q:v', '3', thumbFile]);
  const frameFile = path.join(dirs.work, `${id}_frame.jpg`);
  await runFfmpeg(['-ss', String(mid), '-i', proxyFile, '-frames:v', '1', '-q:v', '2', frameFile]);
  const metrics = await analyzeImage(frameFile);
  return {
    ...base,
    workFile: rel(projectDir, proxyFile),
    proxyFile: rel(projectDir, proxyFile),
    frameFile: rel(projectDir, frameFile),
    thumbFile: rel(projectDir, thumbFile),
    width: pinfo.width, height: pinfo.height,
    originalWidth: info.width, originalHeight: info.height,
    duration: +pinfo.duration.toFixed(2),
    fps: fpsOut,
    hdr: !!info.hdr,
    hasAudio: pinfo.hasAudio,
    originalCodec: info.videoCodec,
    orientation: orientationOf(pinfo.width, pinfo.height),
    fileSize: fs.statSync(originalFile).size,
    metrics,
  };
}

function rel(projectDir, p) {
  return path.relative(projectDir, p).split(path.sep).join('/');
}

function orientationOf(w, h) {
  const r = w / h;
  if (r > 1.1) return 'landscape';
  if (r < 0.9) return 'portrait';
  return 'square';
}

/** 로컬 이미지 분석 (무료, 오프라인) */
export async function analyzeImage(file) {
  const S = 512;
  const { data, info } = await sharp(file).resize(S, S, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width, h = info.height, n = w * h;
  const gray = new Float32Array(n);
  let sumR = 0, sumG = 0, sumB = 0, sumY = 0;
  let rgS = 0, rgS2 = 0, ybS = 0, ybS2 = 0, satS = 0;
  for (let i = 0; i < n; i++) {
    const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = y;
    sumR += r; sumG += g; sumB += b; sumY += y;
    const rg = r - g, yb = 0.5 * (r + g) - b;
    rgS += rg; rgS2 += rg * rg; ybS += yb; ybS2 += yb * yb;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    satS += mx === 0 ? 0 : (mx - mn) / mx;
  }
  const meanY = sumY / n;
  let varY = 0;
  for (let i = 0; i < n; i++) varY += (gray[i] - meanY) ** 2;
  const contrast = Math.sqrt(varY / n);
  const rgM = rgS / n, ybM = ybS / n;
  const colorfulness = Math.sqrt(Math.max(0, rgS2 / n - rgM * rgM) + Math.max(0, ybS2 / n - ybM * ybM)) + 0.3 * Math.sqrt(rgM * rgM + ybM * ybM);

  // 라플라시안 분산(선명도) + 방향성 그라디언트(흔들림)
  let lapS = 0, lapS2 = 0, gx2 = 0, gy2 = 0;
  const lap = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w] - 4 * gray[i];
      lap[i] = Math.abs(l);
      lapS += l; lapS2 += l * l;
      const dx = gray[i + 1] - gray[i - 1];
      const dy = gray[i + w] - gray[i - w];
      gx2 += dx * dx; gy2 += dy * dy;
    }
  }
  const m = (w - 2) * (h - 2);
  const lapVar = lapS2 / m - (lapS / m) ** 2;
  const dirRatio = Math.max(gx2, gy2) / Math.max(1, Math.min(gx2, gy2));

  // 9:16 세로 크롭 기준 상·중·하 영역의 복잡도 (자막 여백 판단)
  const band = (y0, y1, arr) => {
    let s = 0, c = 0;
    for (let y = Math.floor(y0 * h); y < Math.floor(y1 * h); y++) for (let x = 0; x < w; x++) { s += arr[y * w + x]; c++; }
    return c ? s / c : 0;
  };
  const bands = { top: band(0.05, 0.3, lap), middle: band(0.38, 0.62, lap), bottom: band(0.68, 0.95, lap) };
  const bandBrightness = { top: +(band(0.05, 0.3, gray) / 255).toFixed(3), middle: +(band(0.38, 0.62, gray) / 255).toFixed(3), bottom: +(band(0.68, 0.95, gray) / 255).toFixed(3) };
  const quietest = Object.entries(bands).sort((a, b) => a[1] - b[1])[0][0];

  // dHash (중복 감지)
  const { data: d9 } = await sharp(file).resize(9, 8, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  let hash = '';
  for (let y = 0; y < 8; y++) {
    let byte = 0;
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (d9[y * 9 + x] > d9[y * 9 + x + 1] ? 1 : 0);
    hash += byte.toString(16).padStart(2, '0');
  }

  // 피사체 중심 (sharp attention: 엔트로피/채도/피부톤 기반 주목 영역)
  const meta = await sharp(file).metadata();
  const tw = 120, th = 120;
  const sc = Math.max(tw / meta.width, th / meta.height);
  const { info: ai } = await sharp(file).resize(tw, th, { fit: 'cover', position: 'attention' }).toBuffer({ resolveWithObject: true });
  const focus = {
    x: clamp01((ai.attentionX ?? (meta.width * sc) / 2) / (meta.width * sc)),
    y: clamp01((ai.attentionY ?? (meta.height * sc) / 2) / (meta.height * sc)),
  };

  const sharpness = lapVar;
  const blurry = sharpness < 45;
  const motionBlur = !blurry && dirRatio > 3.2 && sharpness < 160;
  const brightness = meanY / 255;
  const warmth = (sumR - sumB) / n / 255;
  const sat = satS / n;
  const sharpScore = clamp01(Math.log10(Math.max(1, sharpness)) / 3);
  const exposureScore = 1 - Math.min(1, Math.abs(brightness - 0.52) / 0.42);
  const colorScore = clamp01(colorfulness / 90);
  const contrastScore = clamp01(contrast / 70);
  const appeal = +(0.36 * sharpScore + 0.22 * exposureScore + 0.27 * colorScore + 0.15 * contrastScore).toFixed(3);
  return {
    brightness: +brightness.toFixed(3),
    contrast: +contrast.toFixed(1),
    colorfulness: +colorfulness.toFixed(1),
    saturation: +sat.toFixed(3),
    warmth: +warmth.toFixed(3),
    sharpness: +sharpness.toFixed(1),
    directionalRatio: +dirRatio.toFixed(2),
    blurry,
    motionBlur,
    dark: brightness < 0.22,
    overexposed: brightness > 0.86,
    dhash: hash,
    focus,
    copySpace: { bands: Object.fromEntries(Object.entries(bands).map(([k, v]) => [k, +v.toFixed(2)])), best: quietest, brightness: bandBrightness },
    appeal,
    hookScore: +(0.5 * appeal + 0.3 * colorScore + 0.2 * sharpScore).toFixed(3),
  };
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

export function hamming(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i += 2) {
    let x = parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

/** 중복·유사 사진 그룹화 + 품질 플래그 계산 */
export function computeQualityFlags(media) {
  const items = media.filter((m) => m.metrics);
  for (const m of items) {
    const minSide = Math.min(m.originalWidth || m.width, m.originalHeight || m.height);
    m.flags = {
      lowRes: minSide < 900,
      blurry: !!m.metrics.blurry,
      motionBlur: !!m.metrics.motionBlur,
      dark: !!m.metrics.dark,
      overexposed: !!m.metrics.overexposed,
      exactDuplicateOf: null,
      similarGroup: null,
      bestInGroup: true,
    };
  }
  // 완전 동일 파일
  const seen = new Map();
  for (const m of items) {
    if (seen.has(m.sha1)) m.flags.exactDuplicateOf = seen.get(m.sha1);
    else seen.set(m.sha1, m.id);
  }
  // 유사 사진 그룹 (dHash 해밍 거리 ≤ 10)
  let g = 0;
  for (let i = 0; i < items.length; i++) {
    if (items[i].flags.similarGroup) continue;
    const group = [items[i]];
    for (let j = i + 1; j < items.length; j++) {
      if (items[j].flags.similarGroup || items[j].kind !== items[i].kind) continue;
      if (hamming(items[i].metrics.dhash, items[j].metrics.dhash) <= 10) group.push(items[j]);
    }
    if (group.length > 1) {
      g++;
      const best = group.slice().sort((a, b) => qualityScore(b) - qualityScore(a))[0];
      for (const x of group) {
        x.flags.similarGroup = `g${g}`;
        x.flags.bestInGroup = x === best;
      }
    }
  }
  return media;
}

export function qualityScore(m) {
  const f = m.flags || {};
  let s = (m.ai?.appeal ?? m.metrics?.appeal ?? 0.5);
  if (f.blurry) s -= 0.35;
  if (f.motionBlur) s -= 0.2;
  if (f.lowRes) s -= 0.15;
  if (f.dark) s -= 0.1;
  if (f.exactDuplicateOf) s -= 1;
  return s;
}

/** 분석용 축소 이미지 (Claude 전송용, 긴 변 1024px) */
export async function analysisJpeg(file, longSide = 1024) {
  return sharp(file).resize(longSide, longSide, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
}

// ---------- 규칙 기반 사진 분류 (AI 미연결 시) ----------
export const CATEGORY_SETS = {
  restaurant: ['매장 외관', '간판', '입구', '인테리어', '테이블 및 좌석', '프라이빗 룸', '메뉴판', '기본 상차림', '메인 메뉴', '사이드 메뉴', '음식 클로즈업', '조리 과정', '음료', '디저트', '기타 시설'],
  cafe: ['카페 외관', '간판·입구', '인테리어', '좌석·창가 뷰', '메뉴판', '시그니처 음료', '커피', '디저트', '베이커리', '음료 클로즈업', '소품·포토존', '기타'],
  hotel: ['호텔 외관', '로비', '객실 전경', '침구·침대', '욕실·어메니티', '창밖 뷰', '수영장·부대시설', '조식·다이닝', '라운지·바', '기타'],
  travel: ['랜드마크·풍경', '거리·골목', '액티비티', '현지 음식', '숙소', '이동·교통', '야경', '기타'],
  product: ['패키지·박스', '제품 전체', '디테일 클로즈업', '사용 장면', '구성품', '착용·적용 샷', '비교 사진', '기타'],
};

export function categorySetFor(blogCategory) {
  return CATEGORY_SETS[blogCategory] || CATEGORY_SETS.restaurant;
}

export function ruleClassify(m, blogCategory) {
  const mt = m.metrics || {};
  const set = categorySetFor(blogCategory);
  const pick = (...names) => names.find((n) => set.includes(n)) || set[set.length - 1];
  const centered = Math.abs((mt.focus?.x ?? 0.5) - 0.5) < 0.22 && Math.abs((mt.focus?.y ?? 0.5) - 0.5) < 0.25;
  const textLike = mt.colorfulness < 25 && mt.contrast > 55 && mt.sharpness > 400;
  const foodLike = mt.warmth > 0.04 && mt.colorfulness > 35 && centered;
  const wide = m.orientation === 'landscape';
  let label;
  if (m.kind === 'video') label = pick('조리 과정', '사용 장면', '액티비티', '인테리어');
  else if (textLike) label = pick('메뉴판', '구성품', '기타');
  else if (foodLike && mt.sharpness > 150) label = pick('음식 클로즈업', '음료 클로즈업', '디테일 클로즈업', '현지 음식', '조식·다이닝');
  else if (foodLike) label = pick('메인 메뉴', '시그니처 음료', '제품 전체', '현지 음식', '조식·다이닝');
  else if (wide && mt.saturation < 0.35) label = pick('인테리어', '객실 전경', '거리·골목', '제품 전체');
  else if (mt.brightness > 0.6 && !centered) label = pick('매장 외관', '카페 외관', '호텔 외관', '랜드마크·풍경', '패키지·박스');
  else label = pick('인테리어', '로비', '랜드마크·풍경', '제품 전체');
  return { category: label, confidence: 'low', method: 'rules' };
}

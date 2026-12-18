// 사진 파일 처리: HEIC 변환, 리사이즈(JPEG), 썸네일
export const ACCEPT = '.jpg,.jpeg,.png,.webp,.heic,.heif,.gif,.bmp,image/*';

function isHeic(file) {
  return /\.(heic|heif)$/i.test(file.name) || /image\/hei[cf]/i.test(file.type);
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('이미지를 읽지 못했어요'));
    img.src = src;
  });
}

async function toBlob(file) {
  if (!isHeic(file)) return file;
  // 사파리 등 HEIC를 직접 읽을 수 있는 브라우저는 그대로 시도
  try {
    const url = URL.createObjectURL(file);
    await loadImage(url);
    URL.revokeObjectURL(url);
    return file;
  } catch {
    /* 변환 필요 */
  }
  const { default: heic2any } = await import('heic2any');
  const out = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.9 });
  return Array.isArray(out) ? out[0] : out;
}

/** 파일 → {dataUrl, width, height} (긴 변 maxSize 이하 JPEG) */
export async function processImage(file, maxSize = 1568) {
  let blob;
  try {
    blob = await toBlob(file);
  } catch (e) {
    throw new Error(`${file.name}: HEIC 변환에 실패했어요 (${e.message || e}). JPG로 변환해서 올려 주세요`);
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url).catch(() => {
      throw new Error(`${file.name}: 지원하지 않거나 손상된 이미지예요`);
    });
    const scale = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.85), width: w, height: h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function dataUrlToPayload(dataUrl) {
  const m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl);
  return { mediaType: m ? m[1] : 'image/jpeg', data: m ? m[2] : '' };
}

/** 사진 내용 해시 (같은 사진 재분석 방지용 캐시 키) */
export async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 사진 품질 점검 (AI 없이 계산)
 * - dhash: 64비트 지각 해시 (비슷한 사진 찾기)
 * - sharpness: 라플라시안 분산 (낮을수록 흐림)
 */
export async function imageFingerprint(dataUrl) {
  const img = await loadImage(dataUrl);
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true });
  // dHash: 9x8 회색조
  c.width = 9;
  c.height = 8;
  ctx.drawImage(img, 0, 0, 9, 8);
  const d = ctx.getImageData(0, 0, 9, 8).data;
  const g = (x, y) => {
    const i = (y * 9 + x) * 4;
    return d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
  };
  let bits = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += g(x, y) < g(x + 1, y) ? '1' : '0';
  // 선명도: 256px 회색조 라플라시안 분산
  const W = 256;
  const H = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * W));
  c.width = W;
  c.height = H;
  ctx.drawImage(img, 0, 0, W, H);
  const p = ctx.getImageData(0, 0, W, H).data;
  const gray = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) gray[i] = p[i * 4] * 0.299 + p[i * 4 + 1] * 0.587 + p[i * 4 + 2] * 0.114;
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const lap = gray[i - 1] + gray[i + 1] + gray[i - W] + gray[i + W] - 4 * gray[i];
      sum += lap;
      sum2 += lap * lap;
      n++;
    }
  }
  const sharpness = n ? sum2 / n - (sum / n) ** 2 : 0;
  return { dhash: bits, sharpness: Math.round(sharpness) };
}

export const hamming = (a, b) => {
  if (!a || !b || a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
};

/** 중복(비슷한 사진)·흐린 사진 표시 갱신 */
export function markPhotoQuality(photos, { dupThreshold = 5, blurThreshold = 60 } = {}) {
  return photos.map((p, i) => {
    let dupOf = null;
    for (let j = 0; j < i; j++) {
      if (hamming(p.dhash, photos[j].dhash) <= dupThreshold) {
        dupOf = photos[j].id;
        break;
      }
    }
    const blurry = p.sharpness != null ? p.sharpness < blurThreshold : false;
    return { ...p, dupOf, blurry };
  });
}

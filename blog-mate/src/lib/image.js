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

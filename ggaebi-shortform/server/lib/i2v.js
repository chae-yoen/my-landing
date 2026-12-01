// 선택형 AI 이미지 투 비디오 — Runway API (gen4_turbo)
// 사용자가 예상 비용을 확인하고 승인한 경우에만 실행한다. 기본값은 원본 사진 기반 움직임 편집.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { getSecret } from './config.js';

export const I2V_PRESETS = {
  approach: { label: '음식에 천천히 다가가는 카메라', prompt: 'Slow, smooth dolly-in camera move toward the main subject. Static scene, no new objects.' },
  tableSlide: { label: '테이블 위를 자연스럽게 이동하는 카메라', prompt: 'Gentle lateral camera slide across the table. Static scene, no new objects.' },
  interiorReveal: { label: '인테리어를 부드럽게 보여주는 카메라', prompt: 'Slow cinematic pan revealing the interior space. Static scene, no people added.' },
  productOrbit: { label: '제품을 중심으로 움직이는 카메라', prompt: 'Subtle orbit camera move around the product. Static product, no new objects.' },
  parallax: { label: '자연스러운 입체감 효과', prompt: 'Subtle parallax depth camera move. Static scene, nothing changes in the scene.' },
};

const GUARD = ' Keep the photo exactly as it is: do not add or remove food, people, hands, steam, text, or objects. Only the camera moves. Photorealistic, no distortion.';

// Runway 공개 가격 기준: gen4_turbo 초당 5크레딧, 1크레딧 = $0.01 (2026년 확인, 변경 가능)
export function estimateI2vCost(seconds = 5) {
  return { model: 'Runway gen4_turbo', seconds, usd: +(seconds * 5 * 0.01).toFixed(2), note: 'Runway 공개 가격(초당 5크레딧, 크레딧당 $0.01) 기준 예상치예요. 실제 청구액은 Runway 계정에서 확인하세요.' };
}

export function i2vAvailable() {
  return !!getSecret('RUNWAY_API_KEY');
}

export async function generateI2v(imageFile, presetId, outFile, { seconds = 5, signal } = {}) {
  const key = getSecret('RUNWAY_API_KEY');
  if (!key) throw new Error('Runway API 키가 없어요. 환경 설정에서 키를 입력해 주세요.');
  const preset = I2V_PRESETS[presetId] || I2V_PRESETS.approach;
  const jpg = await sharp(imageFile).resize(1080, 1920, { fit: 'cover', position: 'attention' }).jpeg({ quality: 90 }).toBuffer();
  const headers = { Authorization: `Bearer ${key}`, 'X-Runway-Version': '2024-11-06', 'Content-Type': 'application/json' };
  const r = await fetch('https://api.dev.runwayml.com/v1/image_to_video', {
    method: 'POST', headers, signal,
    body: JSON.stringify({ model: 'gen4_turbo', promptImage: `data:image/jpeg;base64,${jpg.toString('base64')}`, promptText: preset.prompt + GUARD, ratio: '720:1280', duration: seconds }),
  });
  if (!r.ok) throw new Error(`Runway 요청 실패 (HTTP ${r.status}): ${(await r.text()).slice(0, 200)}`);
  const { id } = await r.json();
  const started = Date.now();
  while (Date.now() - started < 10 * 60 * 1000) {
    if (signal?.aborted) throw Object.assign(new Error('취소되었습니다'), { cancelled: true });
    await new Promise((res) => setTimeout(res, 5000));
    const t = await fetch(`https://api.dev.runwayml.com/v1/tasks/${id}`, { headers, signal });
    const j = await t.json();
    if (j.status === 'SUCCEEDED') {
      const url = j.output?.[0];
      const v = await fetch(url, { signal });
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, Buffer.from(await v.arrayBuffer()));
      return { file: outFile, taskId: id };
    }
    if (j.status === 'FAILED' || j.status === 'CANCELLED') throw new Error(`Runway 생성 실패: ${j.failure || j.status}`);
  }
  throw new Error('Runway 생성 시간이 너무 오래 걸려 중단했어요.');
}

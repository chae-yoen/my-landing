import React, { useEffect, useRef } from 'react';
import { COVER_DESIGNS, applyCover } from '@shared/cover.js';
import { OUT_W, OUT_H } from '@shared/timeline.js';
import { PreviewRenderer, ensureFonts } from '../player/renderer.js';

// 썸네일용 공용 큰 캔버스 (1080x1920 하나만 만들어 돌려 씀)
let bigCanvas = null;
export function sampleCanvas() {
  return big();
}
function big() {
  if (!bigCanvas) {
    bigCanvas = document.createElement('canvas');
    bigCanvas.width = OUT_W;
    bigCanvas.height = OUT_H;
  }
  return bigCanvas;
}

/**
 * 커버(썸네일) 디자인 고르기 — 실제 미리보기 렌더러로 지금 고른 사진·문구를 디자인마다 그려서 보여준다.
 * 렌더링 결과와 같은 그리기 코드라 보이는 그대로 영상에 들어가요.
 */
export function CoverDesignGallery({ project, tl, catalog, onPick, fallbackTitle }) {
  const refs = useRef({});
  const keys = Object.keys(COVER_DESIGNS);
  const c = tl.cover?.mediaId ? tl.cover : null;
  const mediaId = c?.mediaId || project.media.find((m) => !m.excluded)?.id;
  const media = project.media.find((m) => m.id === mediaId);
  const sig = JSON.stringify([mediaId, c?.title, c?.sub, c?.trimIn, c?.highlight, c?.design, fallbackTitle]);

  useEffect(() => {
    if (!media || !catalog?.fonts) return undefined;
    let alive = true;
    const r = new PreviewRenderer(big());
    r.setFonts(catalog.fonts);
    let raf = 0;
    const drawAll = () => {
      if (!alive) return;
      for (const k of keys) {
        const out = refs.current[k];
        if (!out) continue;
        const x = JSON.parse(JSON.stringify(tl));
        x.cover = { ...(c || { title: fallbackTitle || '여기 진짜 맛집이에요', sub: null, duration: 1 }), mediaId, enabled: true, design: k, position: undefined };
        applyCover(x, media);
        x.scenes = x.scenes.slice(0, 1);
        x.captions = x.captions.filter((cap) => cap.isCover);
        x.texts = [];
        x.endFade = 0;
        r.setData(project, x);
        const t = Math.min(0.3, (x.cover.duration || 1) / 2);
        r.syncVideos(t, false);
        r.render(t, { subtitles: true });
        const ctx = out.getContext('2d');
        ctx.drawImage(big(), 0, 0, out.width, out.height);
      }
    };
    r.onNeedRedraw = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(drawAll); };
    ensureFonts(catalog.fonts).then(drawAll);
    return () => { alive = false; cancelAnimationFrame(raf); r.pauseAllVideos(); };
  }, [sig, catalog]); // eslint-disable-line

  if (!media) return null;
  return (
    <div className="design-gallery">
      {keys.map((k) => (
        <button key={k} type="button" className={`design-card ${c?.design === k ? 'on' : ''}`} onClick={() => onPick(k)} title={COVER_DESIGNS[k].desc || COVER_DESIGNS[k].label}>
          <canvas ref={(el) => { refs.current[k] = el; }} width={216} height={384} />
          <span>{COVER_DESIGNS[k].label}</span>
        </button>
      ))}
    </div>
  );
}

/** 자막 스타일 고르기 — 스타일마다 실제 그리기 코드로 그린 작은 미리보기 */
export function SubtitleStyleGallery({ styles, value, onPick, catalog, text = ['분위기 좋은 맛집', '데이트로도 괜찮았어요'] }) {
  const refs = useRef({});
  const sig = JSON.stringify(styles.map((s) => s.id + s.label));
  useEffect(() => {
    if (!catalog?.fonts) return;
    const r = new PreviewRenderer(big());
    r.setFonts(catalog.fonts);
    ensureFonts(catalog.fonts).then(() => {
      for (const st of styles) {
        const out = refs.current[st.id];
        if (!out) continue;
        drawStyleSample(r, st, text);
        // 자막이 있는 가운데 부분만 잘라서 크게 보여줌
        out.getContext('2d').drawImage(big(), 0, OUT_H / 2 - 330, OUT_W, 660, 0, 0, out.width, out.height);
      }
    });
  }, [sig, catalog]); // eslint-disable-line
  return (
    <div className="design-gallery subs">
      {styles.map((st) => (
        <button key={st.id} type="button" className={`design-card ${value === st.id ? 'on' : ''}`} onClick={() => onPick(st)} title={st.label}>
          <canvas ref={(el) => { refs.current[st.id] = el; }} width={360} height={220} />
          <span>{st.label}</span>
        </button>
      ))}
    </div>
  );
}

/** 자막 스타일 견본: 음식 사진 느낌의 따뜻한 배경 위에 자막 두 줄 */
export function drawStyleSample(r, style, text) {
  const ctx = big().getContext('2d');
  ctx.save();
  const g = ctx.createLinearGradient(0, 0, OUT_W, OUT_H);
  g.addColorStop(0, '#c9a27a');
  g.addColorStop(0.55, '#7d6a55');
  g.addColorStop(1, '#3f4a42');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, OUT_W, OUT_H);
  const rg = ctx.createRadialGradient(OUT_W * 0.5, OUT_H * 0.42, 60, OUT_W * 0.5, OUT_H * 0.42, 520);
  rg.addColorStop(0, 'rgba(255,236,200,0.75)');
  rg.addColorStop(1, 'rgba(255,236,200,0)');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, OUT_W, OUT_H);
  ctx.restore();
  r.tl = { subtitleStyle: style, platform: 'all' };
  r.drawCaption(ctx, { lines: text, highlight: [text[0].split(' ').slice(-1)[0]], start: -10, end: 10, position: 'middle' }, 0, 'all');
}

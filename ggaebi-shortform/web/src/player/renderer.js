// 브라우저 미리보기 렌더러 — 서버 렌더러와 같은 shared/timeline.js 수학으로 프레임을 그린다.
import {
  OUT_W, OUT_H, layoutScenes, frameStateAt, viewportAt, captionAnimState, splitHighlights, safeAreaFor, captionLayout, textLayout,
} from '@shared/timeline.js';
import { fileUrl } from '../api.js';
import { overlaySvg } from '@shared/cover.js';

const fontLoads = new Map();
export function ensureFonts(fonts) {
  return Promise.all((fonts || []).filter((f) => f.available !== false).map((f) => {
    if (!fontLoads.has(f.id)) {
      const ff = new FontFace(`gg-${f.id}`, `url(${f.url})`);
      fontLoads.set(f.id, ff.load().then((x) => { document.fonts.add(x); return x; }).catch(() => null));
    }
    return fontLoads.get(f.id);
  }));
}

function cssFilter(c) {
  if (!c) return 'none';
  const parts = [];
  const b = Number(c.brightness) || 0, ct = Number(c.contrast) || 1, s = Number(c.saturation) || 1;
  if (b) parts.push(`brightness(${(1 + b * 1.6).toFixed(3)})`);
  if (ct !== 1) parts.push(`contrast(${ct.toFixed(3)})`);
  if (s !== 1) parts.push(`saturate(${s.toFixed(3)})`);
  const hs = (Number(c.shadows) || 0) - (Number(c.highlights) || 0);
  if (hs) parts.push(`brightness(${(1 + hs * 0.35).toFixed(3)})`);
  return parts.join(' ') || 'none';
}

export class PreviewRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.images = new Map(); // key -> HTMLImageElement
    this.videos = new Map(); // mediaId -> HTMLVideoElement
    this.project = null;
    this.tl = null;
    this.fonts = {};
    this.onNeedRedraw = null;
  }

  setFonts(list) {
    this.fonts = Object.fromEntries((list || []).map((f) => [f.id, f]));
  }

  setData(project, tl) {
    this.project = project;
    this.tl = tl;
    this.layout = layoutScenes(tl.scenes);
    for (const s of tl.scenes) {
      if (s.bgFile) {
        const src = fileUrl(project.id, s.bgFile);
        if (!this.images.has(src)) {
          const img = new Image();
          img.onload = () => this.onNeedRedraw?.();
          img.src = src;
          this.images.set(src, img);
        }
        continue;
      }
      const m = project.media.find((x) => x.id === s.mediaId);
      if (!m) continue;
      if (m.kind === 'image') {
        const src = s.fit === 'blurFill' ? `/api/projects/${project.id}/canvas/${m.id}` : fileUrl(project.id, m.workFile);
        if (!this.images.has(src)) {
          const img = new Image();
          img.decoding = 'async';
          img.onload = () => this.onNeedRedraw?.();
          img.src = src;
          this.images.set(src, img);
        }
      } else if (!this.videos.has(m.id)) {
        const v = document.createElement('video');
        v.src = fileUrl(project.id, m.proxyFile || m.workFile);
        v.muted = true;
        v.playsInline = true;
        v.preload = 'auto';
        v.crossOrigin = 'anonymous';
        v.addEventListener('seeked', () => this.onNeedRedraw?.());
        v.addEventListener('loadeddata', () => this.onNeedRedraw?.());
        this.videos.set(m.id, v);
      }
    }
  }

  sceneSource(scene) {
    if (scene.bgFile) return { kind: 'image', el: this.images.get(fileUrl(this.project.id, scene.bgFile)), m: null };
    const m = this.project.media.find((x) => x.id === scene.mediaId);
    if (!m) return null;
    if (m.kind === 'image') {
      const src = scene.fit === 'blurFill' ? `/api/projects/${this.project.id}/canvas/${m.id}` : fileUrl(this.project.id, m.workFile);
      return { kind: 'image', el: this.images.get(src), m };
    }
    return { kind: 'video', el: this.videos.get(m.id), m };
  }

  /** 재생 중 동영상 장면 동기화 */
  syncVideos(t, playing) {
    if (!this.tl) return;
    const st = frameStateAt(this.tl.scenes, this.layout, t);
    const active = new Set([st.a, st.b].filter((x) => x != null));
    this.tl.scenes.forEach((s, i) => {
      const src = this.sceneSource(s);
      if (!src || src.kind !== 'video' || !src.el) return;
      const v = src.el;
      if (!active.has(i)) {
        if (!v.paused) v.pause();
        return;
      }
      const it = this.layout.items[i];
      const speed = s.speed || 1;
      const want = Math.max(0, (s.trimIn || 0) + (t - it.clipStart - it.leadIn) * speed);
      v.playbackRate = speed;
      if (playing) {
        if (Math.abs(v.currentTime - want) > 0.25) v.currentTime = Math.min(want, (v.duration || want) - 0.05);
        if (v.paused) v.play().catch(() => {});
      } else {
        if (!v.paused) v.pause();
        if (Math.abs(v.currentTime - want) > 0.03) v.currentTime = Math.min(want, Math.max(0, (v.duration || want) - 0.05));
      }
    });
  }

  pauseAllVideos() {
    for (const v of this.videos.values()) if (!v.paused) v.pause();
  }

  drawScene(ctx, i, t) {
    const scene = this.tl.scenes[i];
    const it = this.layout.items[i];
    const src = this.sceneSource(scene);
    const color = scene.bgFile ? {} : { ...(this.tl.color || {}), ...(scene.color || {}) };
    ctx.save();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, OUT_W, OUT_H);
    ctx.filter = cssFilter(color);
    if (src?.kind === 'image' && src.el?.complete && src.el.naturalWidth) {
      const img = src.el;
      const aspect = img.naturalWidth / img.naturalHeight;
      const p = Math.max(0, Math.min(1, (t - it.clipStart) / it.clipDuration));
      const v = viewportAt(scene.motion, aspect, scene.focus, p);
      ctx.drawImage(img, v.x * img.naturalWidth, v.y * img.naturalHeight, v.w * img.naturalWidth, v.h * img.naturalHeight, 0, 0, OUT_W, OUT_H);
    } else if (src?.kind === 'video' && src.el && src.el.readyState >= 2) {
      const vid = src.el;
      const vw = vid.videoWidth, vh = vid.videoHeight;
      if (scene.fit === 'blurFill' || scene.fit === 'contain') {
        const sc = Math.max(OUT_W / vw, OUT_H / vh);
        ctx.filter = `${cssFilter(color) === 'none' ? '' : cssFilter(color)} blur(24px) brightness(0.8)`;
        ctx.drawImage(vid, (OUT_W - vw * sc) / 2, (OUT_H - vh * sc) / 2, vw * sc, vh * sc);
        ctx.filter = cssFilter(color);
        const s2 = Math.min(OUT_W / vw, OUT_H / vh);
        ctx.drawImage(vid, (OUT_W - vw * s2) / 2, (OUT_H - vh * s2) / 2, vw * s2, vh * s2);
      } else {
        const z = scene.motion?.type === 'subtle' ? 1.04 : 1;
        const sc = Math.max(OUT_W / vw, OUT_H / vh) * z;
        const sw = OUT_W / sc, sh = OUT_H / sc;
        const fx = scene.focus?.x ?? 0.5, fy = scene.focus?.y ?? 0.5;
        ctx.drawImage(vid, (vw - sw) * fx, (vh - sh) * fy, sw, sh, 0, 0, OUT_W, OUT_H);
      }
    } else {
      ctx.fillStyle = '#2a302d';
      ctx.fillRect(0, 0, OUT_W, OUT_H);
      ctx.fillStyle = '#9fb3a6';
      ctx.font = '48px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('불러오는 중…', OUT_W / 2, OUT_H / 2);
    }
    // 색온도 근사 (미리보기 전용; 정확한 비교는 "보정 비교" 정지 화면 사용)
    const temp = Number(color.temperature) || 0;
    if (temp) {
      // FFmpeg colortemperature(mix 0.55) 실측값에 맞춘 채널별 곱셈 근사
      const r = temp < 0 ? 1 - -temp * 0.0001 : 1;
      const g = temp > 0 ? 1 - temp * 0.000095 : 1 - -temp * 0.000068;
      const b = temp > 0 ? 1 - temp * 0.000165 : 1;
      ctx.filter = 'none';
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = `rgb(${Math.round(255 * r)},${Math.round(255 * g)},${Math.round(255 * b)})`;
      ctx.fillRect(0, 0, OUT_W, OUT_H);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.restore();
  }

  render(t, { subtitles = true, safeArea = false, platform } = {}) {
    if (!this.tl || !this.tl.scenes.length) return;
    const ctx = this.ctx;
    if (!this.off) {
      this.off = document.createElement('canvas');
      this.off.width = OUT_W;
      this.off.height = OUT_H;
    }
    const st = frameStateAt(this.tl.scenes, this.layout, t);
    if (st.b == null) {
      this.drawScene(ctx, st.a, t);
    } else {
      const q = Math.max(0, Math.min(1, st.progress));
      const octx = this.off.getContext('2d');
      this.drawScene(octx, st.b, t);
      const B = this.off;
      ctx.save();
      switch (st.type) {
        case 'slideleft':
          this.withShift(ctx, -q * OUT_W, 0, () => this.drawScene(ctx, st.a, t));
          ctx.drawImage(B, OUT_W - q * OUT_W, 0);
          break;
        case 'slideright':
          this.withShift(ctx, q * OUT_W, 0, () => this.drawScene(ctx, st.a, t));
          ctx.drawImage(B, -OUT_W + q * OUT_W, 0);
          break;
        case 'slideup':
          this.withShift(ctx, 0, -q * OUT_H, () => this.drawScene(ctx, st.a, t));
          ctx.drawImage(B, 0, OUT_H - q * OUT_H);
          break;
        case 'slidedown':
          this.withShift(ctx, 0, q * OUT_H, () => this.drawScene(ctx, st.a, t));
          ctx.drawImage(B, 0, -OUT_H + q * OUT_H);
          break;
        case 'wipeleft':
          this.drawScene(ctx, st.a, t);
          ctx.drawImage(B, OUT_W * (1 - q), 0, OUT_W * q, OUT_H, OUT_W * (1 - q), 0, OUT_W * q, OUT_H);
          break;
        case 'wiperight':
          this.drawScene(ctx, st.a, t);
          if (q > 0) ctx.drawImage(B, 0, 0, OUT_W * q, OUT_H, 0, 0, OUT_W * q, OUT_H);
          break;
        case 'fadeblack':
        case 'fadewhite': {
          const col = st.type === 'fadeblack' ? '0,0,0' : '255,255,255';
          if (q < 0.5) { this.drawScene(ctx, st.a, t); ctx.fillStyle = `rgba(${col},${q * 2})`; }
          else { ctx.drawImage(B, 0, 0); ctx.fillStyle = `rgba(${col},${(1 - q) * 2})`; }
          ctx.fillRect(0, 0, OUT_W, OUT_H);
          break;
        }
        default:
          this.drawScene(ctx, st.a, t);
          ctx.globalAlpha = q;
          ctx.drawImage(B, 0, 0);
          ctx.globalAlpha = 1;
      }
      ctx.restore();
    }
    this.drawOverlays(ctx, t);
    const platformId = platform || this.tl.platform;
    if (subtitles) {
      for (const tx of this.tl.texts || []) if (t >= tx.start && t < tx.end) this.drawText(ctx, tx, t, platformId);
      if (this.tl.subtitlesEnabled !== false) {
        for (const c of this.tl.captions) if (t >= c.start && t < c.end && c.lines?.length) this.drawCaption(ctx, c, t, platformId);
      }
    }
    // 엔딩: 영상 끝으로 갈수록 검게 (FFmpeg fade out과 같은 선형 페이드)
    const ef = Number(this.tl.endFade) || 0;
    if (ef > 0 && t > this.layout.total - ef) {
      ctx.fillStyle = `rgba(0,0,0,${Math.min(1, (t - (this.layout.total - ef)) / ef)})`;
      ctx.fillRect(0, 0, OUT_W, OUT_H);
    }
    if (safeArea) this.drawSafeArea(ctx, platformId);
  }

  withShift(ctx, dx, dy, fn) {
    ctx.save();
    ctx.translate(dx, dy);
    fn();
    ctx.restore();
  }

  fontFor(id) {
    return this.fonts[id] || Object.values(this.fonts)[0] || { id: 'x', emRatio: 0.85, ascentRatio: 0.8 };
  }

  /** 커버 장면 위 그래픽(어둡게·그라데이션·띠·프레임) — 렌더링과 같은 SVG */
  drawOverlays(ctx, t) {
    this.tl.scenes.forEach((s, i) => {
      if (!s.overlay?.length) return;
      const it = this.layout.items[i];
      if (t < it.start || t >= it.end) return;
      const svg = overlaySvg(s.overlay);
      this.svgCache = this.svgCache || new Map();
      let img = this.svgCache.get(svg);
      if (!img) {
        img = new Image();
        img.onload = () => this.onNeedRedraw?.();
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        this.svgCache.set(svg, img);
      }
      if (img.complete && img.naturalWidth) ctx.drawImage(img, 0, 0, OUT_W, OUT_H);
    });
  }

  drawCaption(ctx, cap, t, platform) {
    const style = { ...this.tl.subtitleStyle, ...(cap.styleOverride || {}) };
    const lay = captionLayout(cap, style, platform);
    const f = this.fontFor(style.font);
    const anim = captionAnimState(cap, t, style);
    const px = lay.size * f.emRatio;
    ctx.save();
    ctx.font = `${px}px "gg-${f.id}", sans-serif`;
    ctx.textBaseline = 'alphabetic';
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${style.letterSpacing || 0}px`;
    // 기울기: 자막 덩어리 가운데를 중심으로 회전 (ASS \\frz + \\org 와 같은 기준)
    const rot = Number(style.rotate) || 0;
    if (rot) {
      const bc = lay.centers.reduce((a, b) => a + b, 0) / lay.centers.length + anim.dy;
      ctx.translate(OUT_W / 2, bc);
      ctx.rotate((rot * Math.PI) / 180);
      ctx.translate(-OUT_W / 2, -bc);
    }
    let charBudget = anim.chars;
    lay.lines.forEach((line, li) => {
      const cy = lay.centers[li] + anim.dy;
      const baseline = cy - lay.size / 2 + lay.size * f.ascentRatio;
      const parts = splitHighlights(line, cap.highlight);
      const widths = parts.map((p) => ctx.measureText(p.text).width);
      const total = widths.reduce((a, b) => a + b, 0);
      ctx.save();
      ctx.translate(OUT_W / 2, cy);
      ctx.scale(anim.scale, anim.scale);
      ctx.translate(-OUT_W / 2, -cy);
      ctx.globalAlpha = anim.alpha * (style.opacity ?? 1);
      if (style.boxEnabled) {
        const pad = style.boxPadding || 16;
        ctx.fillStyle = hexA(style.boxColor, (style.boxOpacity ?? 0.6));
        ctx.fillRect(OUT_W / 2 - total / 2 - pad, cy - lay.size / 2 - pad, total + pad * 2, lay.size + pad * 2);
      }
      // 타자기 효과: 앞에서부터 보이는 글자 수 제한
      let visible = parts.map((p) => p.text);
      if (Number.isFinite(charBudget)) {
        visible = parts.map((p) => {
          const n = Math.max(0, Math.min(p.text.length, charBudget));
          charBudget -= n;
          return p.text.slice(0, n);
        });
      }
      const drawRun = (fill, stroke, dx, dy) => {
        let x = OUT_W / 2 - total / 2;
        parts.forEach((p, k) => {
          const txt = visible[k];
          if (txt) {
            if (stroke) ctx.strokeText(txt, x + dx, baseline + dy);
            if (fill) { ctx.fillStyle = typeof fill === 'function' ? fill(p) : fill; ctx.fillText(txt, x + dx, baseline + dy); }
          }
          x += widths[k];
        });
      };
      ctx.textAlign = 'left';
      ctx.lineJoin = 'round';
      const bord = style.outlineWidth || 0;
      const bord2 = style.outline2Width > 0 ? bord + style.outline2Width : 0; // 바깥 두 번째 테두리(스티커·네온)
      if (style.shadowDepth > 0) {
        ctx.save();
        ctx.globalAlpha *= style.shadowOpacity ?? 0.5;
        ctx.fillStyle = style.shadowColor || '#000';
        ctx.strokeStyle = style.shadowColor || '#000';
        ctx.lineWidth = (bord2 || bord) * 2;
        drawRun(style.shadowColor || '#000', (bord2 || bord) > 0, style.shadowDepth, style.shadowDepth);
        ctx.restore();
      }
      if (bord2) {
        ctx.strokeStyle = style.outline2Color || '#FFFFFF';
        ctx.lineWidth = bord2 * 2;
        drawRun(style.outline2Color || '#FFFFFF', true, 0, 0);
      }
      if (bord > 0) {
        ctx.strokeStyle = style.outlineColor || '#000';
        ctx.lineWidth = bord * 2;
        drawRun(null, true, 0, 0);
      }
      drawRun((p) => (p.hl ? style.highlightColor || style.color : style.color), false, 0, 0);
      ctx.restore();
    });
    ctx.restore();
  }

  drawText(ctx, tx, t, platform) {
    const lay = textLayout(tx, platform);
    const f = this.fontFor(tx.font || 'pretendard-bold');
    const fadeIn = Math.min(1, (t - tx.start) / 0.3), fadeOut = Math.min(1, (tx.end - t) / 0.2);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(fadeIn, fadeOut));
    ctx.font = `${lay.size * f.emRatio}px "gg-${f.id}", sans-serif`;
    ctx.textBaseline = 'alphabetic';
    const pad = Math.round(lay.size * 0.4);
    lay.lines.forEach((line, i) => {
      const cy = lay.centers[i];
      const w = ctx.measureText(line).width;
      const x0 = lay.align === 'left' ? lay.x : lay.x - w / 2;
      ctx.fillStyle = hexA(tx.boxColor || '#000000', tx.boxOpacity ?? 0.6);
      ctx.fillRect(x0 - pad, cy - lay.size / 2 - pad, w + pad * 2, lay.size + pad * 2);
      ctx.fillStyle = tx.color || '#fff';
      ctx.textAlign = 'left';
      ctx.fillText(line, x0, cy - lay.size / 2 + lay.size * f.ascentRatio);
    });
    ctx.restore();
  }

  drawSafeArea(ctx, platform) {
    const sa = safeAreaFor(platform);
    ctx.save();
    ctx.fillStyle = 'rgba(255,70,70,0.22)';
    ctx.fillRect(0, 0, OUT_W, sa.top);
    ctx.fillRect(0, OUT_H - sa.bottom, OUT_W, sa.bottom);
    ctx.fillRect(OUT_W - sa.right, sa.top, sa.right, OUT_H - sa.top - sa.bottom);
    ctx.fillRect(0, sa.top, sa.left, OUT_H - sa.top - sa.bottom);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.setLineDash([18, 12]);
    ctx.lineWidth = 4;
    ctx.strokeRect(sa.left, sa.top, OUT_W - sa.left - sa.right, OUT_H - sa.top - sa.bottom);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.font = '34px sans-serif';
    ctx.fillText(`${sa.label} 안전 영역`, sa.left + 10, sa.top + 44);
    ctx.restore();
  }
}

export function hexA(hex, a) {
  const h = String(hex || '#000000').replace('#', '');
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}

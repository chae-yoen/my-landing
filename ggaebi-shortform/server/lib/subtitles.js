// 자막 파일 생성: ASS(영상 번인 + 내보내기용), SRT(캡컷 가져오기용)
// 브라우저 미리보기(web/src/player/renderer.js)와 같은 좌표·크기·애니메이션 규칙을 사용한다.
import { OUT_W, OUT_H, splitHighlights, ANIM_MS, captionLayout, textLayout } from '../../shared/timeline.js';
import { fontById } from './fonts.js';

function assColor(hex, opacity = 1) {
  const h = String(hex || '#FFFFFF').replace('#', '').padEnd(6, 'F');
  const r = h.slice(0, 2), g = h.slice(2, 4), b = h.slice(4, 6);
  const a = Math.round((1 - Math.max(0, Math.min(1, opacity))) * 255).toString(16).padStart(2, '0');
  return { c: `&H${b}${g}${r}&`.toUpperCase(), a: `&H${a}&`.toUpperCase() };
}

function ts(sec) {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

function srtTs(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000), r = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
}

function esc(t) {
  return String(t).replace(/\\/g, '＼').replace(/\{/g, '｛').replace(/\}/g, '｝').replace(/\n/g, ' ');
}

const OUT_MS = { fade: ANIM_MS.out, slideDown: ANIM_MS.slide, popOut: ANIM_MS.pop };

function animTags(type, phase, x, y) {
  if (phase === 'in') {
    if (type === 'fade') return `\\fad(${ANIM_MS.in},0)`;
    if (type === 'pop') return `\\fad(150,0)\\fscx80\\fscy80\\t(0,${ANIM_MS.pop},\\fscx100\\fscy100)`;
    if (type === 'slideUp') return `\\fad(150,0)\\move(${x},${(y + 40).toFixed(1)},${x},${y.toFixed(1)},0,${ANIM_MS.slide})`;
    return '';
  }
  if (type === 'fade') return `\\fad(0,${ANIM_MS.out})`;
  if (type === 'popOut') return `\\fad(0,150)\\t(0,${ANIM_MS.pop},\\fscx80\\fscy80)`;
  if (type === 'slideDown') return `\\fad(0,150)\\move(${x},${y.toFixed(1)},${x},${(y + 40).toFixed(1)},0,${ANIM_MS.slide})`;
  return '';
}

function textBody(line, highlight, style, typewriter, charOffset) {
  const prim = assColor(style.color, 1).c;
  const hl = assColor(style.highlightColor || style.color, 1).c;
  let out = '';
  let k = charOffset;
  for (const part of splitHighlights(line, highlight)) {
    out += part.hl ? `{\\c${hl}}` : '';
    if (typewriter) {
      for (const ch of part.text) {
        out += `{\\alpha&HFF&\\t(${k * 55},${k * 55 + 1},\\alpha&H00&)}${esc(ch)}`;
        k++;
      }
    } else {
      out += esc(part.text);
      k += part.text.length;
    }
    out += part.hl ? `{\\c${prim}}` : '';
  }
  return { out, next: k };
}

function baseOverride(style, size, f) {
  const p = assColor(style.color, style.opacity ?? 1);
  const o = assColor(style.outlineColor, style.opacity ?? 1);
  const sh = assColor(style.shadowColor, (style.shadowOpacity ?? 0.5) * (style.opacity ?? 1));
  return `\\fn${f.assName}\\fs${size}\\fsp${style.letterSpacing || 0}\\1c${p.c}\\1a${p.a}\\3c${o.c}\\3a${o.a}\\4c${sh.c}\\4a${sh.a}\\bord${style.outlineWidth || 0}\\shad${style.shadowDepth || 0}\\b0\\i0`;
}

function boxOverride(style, size, f) {
  const b = assColor(style.boxColor, (style.boxOpacity ?? 0.6) * (style.opacity ?? 1));
  return `\\fn${f.assName}\\fs${size}\\fsp${style.letterSpacing || 0}\\1a&HFF&\\3c${b.c}\\3a${b.a}\\bord${style.boxPadding || 16}\\shad0\\b0`;
}

export function buildAss(tl, { includeCaptions = true, includeTexts = true } = {}) {
  const baseStyle = tl.subtitleStyle;
  const style = baseStyle;
  const f = fontById(style.font);
  const lines = [];
  lines.push('[Script Info]', '; 깨비의 AI 숏폼 메이커에서 생성', 'ScriptType: v4.00+', `PlayResX: ${OUT_W}`, `PlayResY: ${OUT_H}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', 'YCbCr Matrix: TV.709', '');
  lines.push('[V4+ Styles]');
  lines.push('Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding');
  lines.push(`Style: T,${f.assName},${style.size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,${style.outlineWidth || 0},${style.shadowDepth || 0},5,0,0,0,1`);
  lines.push(`Style: B,${f.assName},${style.size},&HFF000000,&HFF000000,&H80000000,&H00000000,0,0,0,0,100,100,0,0,3,${style.boxPadding || 16},0,5,0,0,0,1`);
  lines.push('', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text');

  const X = OUT_W / 2;
  if (includeCaptions && tl.subtitlesEnabled !== false) {
    for (const cap of tl.captions) {
      if (!cap.lines?.length || cap.end <= cap.start) continue;
      const style = { ...baseStyle, ...(cap.styleOverride || {}) };
      const cf = fontById(style.font); // 자막별 폰트 (커버 제목 등 개별 디자인)
      const lay = captionLayout(cap, style, tl.platform);
      const inType = cap.animIn || style.animIn || 'fade';
      const outType = cap.animOut || style.animOut || 'fade';
      const outMs = OUT_MS[outType] || 0;
      const dur = cap.end - cap.start;
      const splitAt = outMs && dur * 1000 > outMs + 120 ? cap.end - outMs / 1000 : null;
      let charOffset = 0;
      // 기울기(rotate, 시계 방향 +): 자막 덩어리 가운데를 회전 중심으로
      const rot = Number(style.rotate) || 0;
      const bcY = lay.centers.reduce((a, b) => a + b, 0) / lay.centers.length;
      const rotTag = rot ? `\\org(${X},${bcY.toFixed(1)})\\frz${(-rot).toFixed(2)}` : '';
      const glow = style.outline2Width > 0;
      lay.lines.forEach((line, li) => {
        const y = lay.centers[li];
        const segs = splitAt ? [[cap.start, splitAt, 'in'], [splitAt, cap.end, 'out']] : [[cap.start, cap.end, 'in']];
        let nextOffset = charOffset;
        for (const [s, e, phase] of segs) {
          const type = phase === 'in' ? inType : outType;
          const typewriter = phase === 'in' && type === 'typewriter';
          const anim = animTags(type, phase, X, y);
          const pos = /\\move/.test(anim) ? '' : `\\pos(${X},${y.toFixed(1)})`;
          if (style.boxEnabled) {
            const boxAnim = typewriter ? `\\fad(${ANIM_MS.in},0)` : anim;
            const bpos = /\\move/.test(boxAnim) ? '' : `\\pos(${X},${y.toFixed(1)})`;
            lines.push(`Dialogue: 0,${ts(s)},${ts(e)},B,,0,0,0,,{\\an5${bpos}${boxAnim}${rotTag}${boxOverride(style, lay.size, cf)}}${esc(line)}`);
          }
          if (glow) {
            // 바깥 두 번째 테두리: 같은 글자를 두 번째 테두리 색으로, 더 두꺼운 테두리로 아래 층에 (그림자도 이 층에서)
            const g = { ...style, color: style.outline2Color || '#FFFFFF', highlightColor: style.outline2Color || '#FFFFFF', outlineColor: style.outline2Color || '#FFFFFF', outlineWidth: (style.outlineWidth || 0) + style.outline2Width };
            const gb = textBody(line, cap.highlight, g, typewriter, charOffset);
            lines.push(`Dialogue: 1,${ts(s)},${ts(e)},T,,0,0,0,,{\\an5${pos}${anim}${rotTag}${baseOverride(g, lay.size, cf)}}${gb.out}`);
          }
          const body = textBody(line, cap.highlight, style, typewriter, charOffset);
          nextOffset = body.next;
          const top = glow ? { ...style, shadowDepth: 0 } : style;
          lines.push(`Dialogue: 2,${ts(s)},${ts(e)},T,,0,0,0,,{\\an5${pos}${anim}${rotTag}${baseOverride(top, lay.size, cf)}}${body.out}`);
        }
        charOffset = nextOffset;
      });
    }
  }

  if (includeTexts) {
    for (const tx of tl.texts || []) {
      const lay = textLayout(tx, tl.platform);
      const tf = fontById(tx.font || 'pretendard-bold');
      const st = { color: tx.color || '#FFFFFF', outlineColor: '#000000', outlineWidth: 0, shadowDepth: 0, shadowOpacity: 0, boxColor: tx.boxColor || '#000000', boxOpacity: tx.boxOpacity ?? 0.6, boxPadding: Math.round(tx.size * 0.4), opacity: 1, letterSpacing: 0 };
      lay.lines.forEach((line, i) => {
        const an = lay.align === 'left' ? 4 : 5;
        const x = lay.x;
        const y = lay.centers[i];
        lines.push(`Dialogue: 3,${ts(tx.start)},${ts(tx.end)},B,,0,0,0,,{\\an${an}\\pos(${x},${y.toFixed(1)})\\fad(300,200)${boxOverride(st, tx.size, tf)}}${esc(line)}`);
        lines.push(`Dialogue: 4,${ts(tx.start)},${ts(tx.end)},T,,0,0,0,,{\\an${an}\\pos(${x},${y.toFixed(1)})\\fad(300,200)${baseOverride(st, tx.size, tf)}}${esc(line)}`);
      });
    }
  }
  return `﻿${lines.join('\n')}\n`;
}

export function buildSrt(tl) {
  let i = 0;
  return `${tl.captions
    .filter((c) => c.lines?.length && c.end > c.start)
    .map((c) => `${++i}\n${srtTs(c.start)} --> ${srtTs(c.end)}\n${c.lines.join('\n')}\n`)
    .join('\n')}`;
}

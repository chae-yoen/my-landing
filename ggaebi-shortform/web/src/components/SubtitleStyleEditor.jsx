import React, { useEffect, useRef } from 'react';
import { CAPTION_IN, CAPTION_OUT } from '@shared/timeline.js';
import { Slider, ColorInput } from './common.jsx';
import { PreviewRenderer, ensureFonts } from '../player/renderer.js';
import { SubtitleStyleGallery, drawStyleSample, sampleCanvas } from './DesignGallery.jsx';

/** 자막 스타일 편집기 (프리셋 + 세부 항목) + 미니 미리보기 */
export default function SubtitleStyleEditor({ value, onChange, catalog, showPresets = true }) {
  const s = value;
  const set = (k, v) => onChange({ ...s, [k]: v });
  return (
    <div className="sub-editor">
      <StylePreview style={s} catalog={catalog} />
      {showPresets && (
        <SubtitleStyleGallery styles={catalog?.subtitleStyles || []} value={s.id} catalog={catalog} onPick={(p) => onChange({ ...p })} />
      )}
      <div className="grid2">
        <label className="field">
          <span className="field-label">폰트 (모두 상업용 무료 OFL)</span>
          <select value={s.font} onChange={(e) => set('font', e.target.value)}>
            {(catalog?.fonts || []).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>
        <Slider label="글자 크기" value={s.size} min={36} max={140} step={1} onChange={(v) => set('size', v)} />
        <Slider label="후킹 문구 크기" value={s.hookSize || s.size} min={40} max={160} step={1} onChange={(v) => set('hookSize', v)} />
        <label className="field"><span className="field-label">글자 색상</span><ColorInput value={s.color} onChange={(v) => set('color', v)} /></label>
        <label className="field"><span className="field-label">핵심 단어 강조 색상</span><ColorInput value={s.highlightColor} onChange={(v) => set('highlightColor', v)} /></label>
        <label className="field"><span className="field-label">외곽선 색상</span><ColorInput value={s.outlineColor} onChange={(v) => set('outlineColor', v)} /></label>
        <Slider label="외곽선 두께" value={s.outlineWidth} min={0} max={12} step={0.5} onChange={(v) => set('outlineWidth', v)} />
        <label className="field"><span className="field-label">그림자 색상</span><ColorInput value={s.shadowColor} onChange={(v) => set('shadowColor', v)} /></label>
        <label className="field"><span className="field-label">바깥 테두리 색상 (스티커·네온)</span><ColorInput value={s.outline2Color || '#FFFFFF'} onChange={(v) => set('outline2Color', v)} /></label>
        <Slider label="바깥 테두리 두께" value={s.outline2Width || 0} min={0} max={14} step={0.5} onChange={(v) => set('outline2Width', v)} />
        <Slider label="기울기" value={s.rotate || 0} min={-10} max={10} step={0.5} fmt={(v) => `${v > 0 ? '+' : ''}${v}°`} onChange={(v) => set('rotate', v)} />
        <Slider label="그림자 거리" value={s.shadowDepth} min={0} max={10} step={0.5} onChange={(v) => set('shadowDepth', v)} />
        <Slider label="그림자 진하기" value={s.shadowOpacity ?? 0.5} min={0} max={1} onChange={(v) => set('shadowOpacity', v)} fmt={(v) => `${Math.round(v * 100)}%`} />
        <label className="check"><input type="checkbox" checked={!!s.boxEnabled} onChange={(e) => set('boxEnabled', e.target.checked)} /> 자막 배경 상자</label>
        <label className="field"><span className="field-label">자막 배경색</span><ColorInput value={s.boxColor} onChange={(v) => set('boxColor', v)} /></label>
        <Slider label="배경 투명도" value={s.boxOpacity ?? 0.6} min={0} max={1} onChange={(v) => set('boxOpacity', v)} fmt={(v) => `${Math.round(v * 100)}%`} />
        <Slider label="배경 여백" value={s.boxPadding ?? 16} min={4} max={40} step={1} onChange={(v) => set('boxPadding', v)} />
        <Slider label="전체 투명도" value={s.opacity ?? 1} min={0.2} max={1} onChange={(v) => set('opacity', v)} fmt={(v) => `${Math.round(v * 100)}%`} />
        <Slider label="줄 간격" value={s.lineSpacing ?? 1.25} min={1} max={2} step={0.05} onChange={(v) => set('lineSpacing', v)} />
        <Slider label="자간" value={s.letterSpacing ?? 0} min={-2} max={10} step={0.5} onChange={(v) => set('letterSpacing', v)} />
        <label className="field">
          <span className="field-label">기본 자막 위치</span>
          <select value={s.position} onChange={(e) => set('position', e.target.value)}><option value="top">상단</option><option value="middle">중앙</option><option value="bottom">하단</option></select>
        </label>
        <label className="field">
          <span className="field-label">자막 등장 효과</span>
          <select value={s.animIn} onChange={(e) => set('animIn', e.target.value)}>{Object.entries(CAPTION_IN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="field">
          <span className="field-label">자막 퇴장 효과</span>
          <select value={s.animOut} onChange={(e) => set('animOut', e.target.value)}>{Object.entries(CAPTION_OUT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
      </div>
    </div>
  );
}

/** 자막 스타일 단독 미리보기 (실제 렌더러와 같은 그리기 코드) */
export function StylePreview({ style, catalog, text = ['분위기 좋은 서울 맛집', '기념일에 방문하기 좋은 곳'] }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!catalog?.fonts || !ref.current) return;
    ensureFonts(catalog.fonts).then(() => {
      if (!ref.current) return;
      const r = new PreviewRenderer(sampleCanvas());
      r.setFonts(catalog.fonts);
      drawStyleSample(r, style, text);
      ref.current.getContext('2d').drawImage(sampleCanvas(), 0, 0, ref.current.width, ref.current.height);
    });
  }, [style, catalog]); // eslint-disable-line
  return <canvas ref={ref} width={540} height={960} className="style-preview" />;
}

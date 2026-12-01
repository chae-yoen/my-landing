import React from 'react';
import { fmtTime } from '../api.js';
import { CAPTION_IN, CAPTION_OUT } from '@shared/timeline.js';
import SubtitleStyleEditor from './SubtitleStyleEditor.jsx';
import CaptionCheck from './CaptionCheck.jsx';

export function wrapLines(text, per = 16) {
  const t = String(text || '').trim();
  if (t.includes('\n')) return t.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 2);
  if (t.length <= per) return [t];
  const w = t.split(' ');
  let best = [t];
  let score = Infinity;
  for (let i = 1; i < w.length; i++) {
    const a = w.slice(0, i).join(' '), b = w.slice(i).join(' ');
    const s = Math.abs(a.length - b.length);
    if (s < score) { score = s; best = [a, b]; }
  }
  return best;
}

export function readingWarning(c) {
  const chars = c.lines.join('').replace(/\s/g, '').length;
  const dur = c.end - c.start;
  if (dur <= 0) return '길이 0';
  const cps = chars / dur;
  if (cps > 9) return `읽기 속도가 빨라요 (${cps.toFixed(1)}자/초) — 자막을 줄이거나 장면을 늘려 주세요`;
  if (c.lines.some((l) => l.length > 18)) return '한 줄이 길어요 (16자 내외 권장)';
  return null;
}

export default function CaptionList({ project, tl, updateTl, catalog, seek, toast }) {
  const addCaption = () => updateTl((x) => {
    const t = 0;
    x.captions.push({ id: `cap_${Math.random().toString(36).slice(2, 9)}`, sceneId: null, lines: ['새 자막'], highlight: [], start: t, end: Math.min(x.total, t + 2), position: 'bottom' });
    x.captions.sort((a, b) => a.start - b.start);
  });
  const upd = (id, fn) => updateTl((x) => { fn(x.captions.find((c) => c.id === id)); x.captions.sort((a, b) => a.start - b.start); });
  return (
    <div className="stack">
    <CaptionCheck project={project} tl={tl} updateTl={updateTl} toast={toast} />
    <div className="grid-side">
      <section className="card">
        <div className="row space-between wrap gap-s">
          <h2>장면별 자막</h2>
          <div className="row gap-xs wrap">
            <label className="check"><input type="checkbox" checked={tl.subtitlesEnabled !== false} onChange={(e) => updateTl((x) => { x.subtitlesEnabled = e.target.checked; })} /> 영상에 자막 넣기</label>
            <button className="btn small" onClick={addCaption}>＋ 자막 추가</button>
            <a className="btn small" href={`/api/projects/${project.id}/subtitles.srt`}>SRT 내보내기</a>
            <a className="btn small" href={`/api/projects/${project.id}/subtitles.ass`}>ASS 내보내기</a>
          </div>
        </div>
        <p className="small muted">한 화면에 핵심 하나, 한 줄 8~16자 기준. 블로그에 없는 감상은 넣지 마세요.</p>
        <div className="cap-list">
          {tl.captions.map((c) => {
            const warn = readingWarning(c);
            return (
              <div key={c.id} className="cap-item">
                <div className="row gap-xs wrap">
                  <button className="btn tiny" onClick={() => seek(c.start + 0.3)}>▶ {fmtTime(c.start)}</button>
                  <label className="small">시작 <input type="number" step={0.1} value={c.start} onChange={(e) => upd(c.id, (k) => { k.start = Math.max(0, Number(e.target.value)); })} style={{ width: 70 }} /></label>
                  <label className="small">끝 <input type="number" step={0.1} value={c.end} onChange={(e) => upd(c.id, (k) => { k.end = Math.min(tl.total, Number(e.target.value)); })} style={{ width: 70 }} /></label>
                  <select value={typeof c.position === 'number' ? 'custom' : c.position} onChange={(e) => upd(c.id, (k) => { k.position = e.target.value; })}>
                    <option value="top">상단</option><option value="middle">중앙</option><option value="bottom">하단</option>{typeof c.position === 'number' && <option value="custom">직접</option>}
                  </select>
                  <select value={c.animIn || ''} onChange={(e) => upd(c.id, (k) => { k.animIn = e.target.value || null; })} title="등장 효과">
                    <option value="">등장: 스타일 기본</option>{Object.entries(CAPTION_IN).map(([k, v]) => <option key={k} value={k}>등장: {v}</option>)}
                  </select>
                  <select value={c.animOut || ''} onChange={(e) => upd(c.id, (k) => { k.animOut = e.target.value || null; })} title="퇴장 효과">
                    <option value="">퇴장: 스타일 기본</option>{Object.entries(CAPTION_OUT).map(([k, v]) => <option key={k} value={k}>퇴장: {v}</option>)}
                  </select>
                  {c.isHook && <span className="badge ai">후킹</span>}
                  <button className="btn tiny ghost danger" onClick={() => updateTl((x) => { x.captions = x.captions.filter((k) => k.id !== c.id); })}>삭제</button>
                </div>
                <textarea rows={2} value={c.lines.join('\n')} onChange={(e) => upd(c.id, (k) => { k.lines = e.target.value.split('\n').slice(0, 2); })} />
                <input className="small" placeholder="강조할 단어 (쉼표로 구분)" value={(c.highlight || []).join(', ')} onChange={(e) => upd(c.id, (k) => { k.highlight = e.target.value.split(',').map((s) => s.trim()).filter(Boolean); })} />
                {c.styleOverride?.auto && <div className="hint">자동 보정: {c.styleOverride.auto} <button className="btn tiny ghost" onClick={() => upd(c.id, (k) => { k.styleOverride = null; })}>해제</button></div>}
                {warn && <div className="hint warn">⚠️ {warn}</div>}
              </div>
            );
          })}
        </div>
      </section>
      <section className="card">
        <h2>자막 디자인</h2>
        <SubtitleStyleEditor value={tl.subtitleStyle} catalog={catalog} onChange={(s) => updateTl((x) => { x.subtitleStyle = s; })} />
      </section>
    </div>
    </div>
  );
}

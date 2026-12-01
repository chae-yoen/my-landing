import React, { useEffect, useRef, useState } from 'react';
import { fileUrl, fmtTime } from '../api.js';
import { layoutScenes, MOTIONS, TRANSITIONS } from '@shared/timeline.js';
import { reflowAfterReorder } from './Storyboard.jsx';

const LANES = [
  { id: 'scenes', label: '🎞 사진·영상', h: 64 },
  { id: 'fx', label: '✨ 효과·전환', h: 30 },
  { id: 'captions', label: '💬 자막', h: 38 },
  { id: 'texts', label: '🔤 텍스트', h: 30 },
  { id: 'music', label: '🎵 배경음악', h: 34 },
  { id: 'sfx', label: '🔔 효과음', h: 28 },
  { id: 'narration', label: '🎙 내레이션', h: 28 },
];

export default function Timeline({ project, tl, updateTl, selection, setSelection, time, seek, tracks }) {
  const wrap = useRef(null);
  const [pps, setPps] = useState(60);
  const [drag, setDrag] = useState(null);
  const [snap, setSnap] = useState(true);
  const layout = layoutScenes(tl.scenes);
  const total = layout.total;
  const track = tracks.find((t) => t.id === tl.music?.trackId);
  const beatsV = track?.beats ? track.beats.map((b) => b - (tl.music.offset || 0)).filter((b) => b > 0 && b < total) : [];

  useEffect(() => {
    const w = wrap.current?.clientWidth || 800;
    setPps(Math.max(20, Math.min(160, (w - 130) / Math.max(5, total))));
  }, [tl.scenes.length]); // eslint-disable-line

  const snapT = (t) => {
    if (!snap || !beatsV.length) return t;
    let best = t;
    for (const b of beatsV) if (Math.abs(b - t) < Math.abs(best - t)) best = b;
    return Math.abs(best - t) < 8 / pps + 0.05 ? best : t;
  };

  const startDrag = (e, info) => {
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX;
    setDrag({ ...info, x0, dx: 0 });
    const move = (ev) => setDrag((d) => d && { ...d, dx: ev.clientX - x0 });
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      commit({ ...info, dx: ev.clientX - x0 });
      setDrag(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const commit = (d) => {
    const dt = d.dx / pps;
    if (Math.abs(d.dx) < 3) return; // 클릭으로 간주
    if (d.kind === 'scene-move') {
      const i = tl.scenes.findIndex((s) => s.id === d.id);
      const center = layout.items[i].start + layout.items[i].duration / 2 + dt;
      let j = layout.items.findIndex((it) => center < it.end);
      if (j < 0) j = tl.scenes.length - 1;
      if (j === i) return;
      updateTl((x) => {
        const prev = JSON.parse(JSON.stringify(x.scenes));
        const [s] = x.scenes.splice(i, 1);
        x.scenes.splice(j, 0, s);
        return reflowAfterReorder(x, prev);
      });
    } else if (d.kind === 'scene-resize') {
      updateTl((x) => {
        const prev = JSON.parse(JSON.stringify(x.scenes));
        const i = x.scenes.findIndex((s) => s.id === d.id);
        const it = layout.items[i];
        const end = snapT(it.end + dt);
        x.scenes[i].duration = +Math.max(0.5, end - it.start).toFixed(3);
        const m = project.media.find((mm) => mm.id === x.scenes[i].mediaId);
        if (m?.kind === 'video') x.scenes[i].duration = Math.min(x.scenes[i].duration, Math.max(0.5, (m.duration - (x.scenes[i].trimIn || 0)) / (x.scenes[i].speed || 1)));
        return reflowAfterReorder(x, prev);
      });
    } else if (d.kind === 'cap-move' || d.kind === 'cap-l' || d.kind === 'cap-r') {
      updateTl((x) => {
        const list = d.list === 'texts' ? x.texts : x.captions;
        const c = list.find((k) => k.id === d.id);
        const len = c.end - c.start;
        if (d.kind === 'cap-move') { c.start = Math.max(0, Math.min(total - len, snapT(c.start + dt))); c.end = c.start + len; }
        if (d.kind === 'cap-l') c.start = Math.max(0, Math.min(c.end - 0.3, snapT(c.start + dt)));
        if (d.kind === 'cap-r') c.end = Math.min(total, Math.max(c.start + 0.3, snapT(c.end + dt)));
        c.start = +c.start.toFixed(3); c.end = +c.end.toFixed(3);
        if (d.list !== 'texts') x.captions.sort((a, b) => a.start - b.start);
      });
    } else if (d.kind === 'music') {
      updateTl((x) => { x.music.offset = +Math.max(0, (x.music.offset || 0) - dt).toFixed(3); });
    } else if (d.kind === 'sfx') {
      updateTl((x) => { const f = x.sfx.find((k) => k.id === d.id); f.time = +Math.max(0, Math.min(total - 0.1, snapT(f.time + dt))).toFixed(3); });
    } else if (d.kind === 'narr') {
      updateTl((x) => { const s = x.narration.segments.find((k) => k.id === d.id); s.start = +Math.max(0, Math.min(total - 0.2, s.start + dt)).toFixed(3); });
    }
  };

  const dxFor = (kind, id) => (drag && drag.id === id && drag.kind.startsWith(kind) ? drag.dx : 0);
  const sel = (type, id) => selection?.type === type && selection?.id === id;
  // 장면 길이를 끄는 동안: 뒤 장면·자막·내레이션·효과음이 같이 밀리고, 그 장면의 자막은 같이 늘어나는 모습을 바로 보여줌
  const rsIdx = drag?.kind === 'scene-resize' ? tl.scenes.findIndex((s) => s.id === drag.id) : -1;
  const rsScene = rsIdx >= 0 ? layout.items[rsIdx] : null;
  const rsDt = rsScene ? Math.max(0.5 - rsScene.duration, drag.dx / pps) : 0;
  const D = (t, anchor = 'scale') => {
    if (!rsScene || !rsDt || t <= rsScene.start + 1e-6) return t;
    if (t >= rsScene.end - 1e-6) return t + rsDt;
    if (anchor === 'start') return t;
    return rsScene.start + ((t - rsScene.start) * (rsScene.duration + rsDt)) / rsScene.duration;
  };
  const W = (total + rsDt) * pps;

  return (
    <div className="timeline" ref={wrap}>
      <div className="tl-toolbar">
        <span className="small">타임라인</span>
        <button className="btn tiny" onClick={() => setPps((p) => Math.max(10, p / 1.3))}>－</button>
        <button className="btn tiny" onClick={() => setPps((p) => Math.min(300, p * 1.3))}>＋</button>
        <label className="small check"><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> 비트에 붙이기</label>
        <span className="small muted">장면은 끌어서 순서 변경, 오른쪽 끝을 끌어 길이 조절 · 빈 효과음 줄을 더블클릭하면 효과음 추가</span>
        <button className="btn tiny" onClick={() => setSelection({ type: 'global' })}>⚙ 전체 설정</button>
      </div>
      <div className="tl-scroll">
        <div className="tl-inner" style={{ width: W + 140 }}>
          <div className="tl-row ruler" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); seek((e.clientX - r.left - 120) / pps); }}>
            <div className="tl-label" />
            <div className="tl-lane" style={{ width: W }}>
              {Array.from({ length: Math.ceil(total) + 1 }, (_, s) => (
                <div key={s} className="tick" style={{ left: s * pps }}>{s % (pps < 30 ? 5 : pps < 60 ? 2 : 1) === 0 ? `${s}s` : ''}</div>
              ))}
              {beatsV.map((b, i) => <div key={i} className="beat-tick" style={{ left: b * pps }} />)}
            </div>
          </div>
          {LANES.map((lane) => (
            <div key={lane.id} className="tl-row" style={{ height: lane.h }}>
              <div className="tl-label">{lane.label}</div>
              <div className="tl-lane" style={{ width: W }}
                onDoubleClick={(e) => {
                  if (lane.id !== 'sfx') return;
                  const r = e.currentTarget.getBoundingClientRect();
                  const t = (e.clientX - r.left) / pps;
                  const id = `fx_${Math.random().toString(36).slice(2, 8)}`;
                  updateTl((x) => { x.sfx = [...(x.sfx || []), { id, type: 'pop', time: +t.toFixed(3), volume: 0.45 }]; });
                  setSelection({ type: 'sfx', id });
                }}>
                {lane.id === 'scenes' && tl.scenes.map((s, i) => {
                  const it = layout.items[i];
                  const m = project.media.find((x) => x.id === s.mediaId);
                  const mv = dxFor('scene-move', s.id);
                  return (
                    <div key={s.id} className={`clip ${sel('scene', s.id) ? 'sel' : ''} ${s.isHighlight ? 'hl' : ''}`}
                      style={{ left: D(it.start) * pps + mv, width: Math.max(14, (D(it.end) - D(it.start)) * pps), zIndex: mv ? 5 : 1 }}
                      onPointerDown={(e) => { setSelection({ type: 'scene', id: s.id }); startDrag(e, { kind: 'scene-move', id: s.id }); }}>
                      {(m || s.bgFile) && <img src={s.bgFile ? fileUrl(project.id, s.bgFile) : fileUrl(project.id, m.thumbFile)} alt="" draggable={false} />}
                      <span className="clip-label">{i + 1}. {s.label}{s.aiVideo ? ' 🤖' : ''}</span>
                      <span className="clip-dur">{(D(it.end) - D(it.start)).toFixed(1)}s</span>
                      <div className="handle r" onPointerDown={(e) => { setSelection({ type: 'scene', id: s.id }); startDrag(e, { kind: 'scene-resize', id: s.id }); }} />
                    </div>
                  );
                })}
                {lane.id === 'fx' && tl.scenes.map((s, i) => {
                  const it = layout.items[i];
                  return (
                    <React.Fragment key={s.id}>
                      <div className="fx-label" style={{ left: D(it.start) * pps + 4, width: (D(it.end) - D(it.start)) * pps - 8 }} onClick={() => setSelection({ type: 'scene', id: s.id })}>{MOTIONS[s.motion?.type] || ''}</div>
                      {i < tl.scenes.length - 1 && (
                        <div className={`trans ${sel('transition', s.id) ? 'sel' : ''} ${s.transitionOut?.type === 'cut' ? 'cut' : ''}`} style={{ left: D(it.end) * pps - 9 }} title={TRANSITIONS[s.transitionOut?.type]?.label} onClick={() => setSelection({ type: 'transition', id: s.id })}>◆</div>
                      )}
                    </React.Fragment>
                  );
                })}
                {(lane.id === 'captions' || lane.id === 'texts') && (lane.id === 'captions' ? tl.captions : tl.texts || []).map((c) => {
                  const k = lane.id === 'captions' ? 'caption' : 'text';
                  const mv = dxFor('cap-move', c.id), l = dxFor('cap-l', c.id), r = dxFor('cap-r', c.id);
                  return (
                    <div key={c.id} className={`cap-block ${k} ${sel(k, c.id) ? 'sel' : ''}`}
                      style={{ left: D(c.start) * pps + mv + l, width: Math.max(10, (D(c.end) - D(c.start)) * pps - l + r) }}
                      onPointerDown={(e) => { setSelection({ type: k, id: c.id }); startDrag(e, { kind: 'cap-move', id: c.id, list: lane.id }); }}>
                      <div className="handle l" onPointerDown={(e) => { setSelection({ type: k, id: c.id }); startDrag(e, { kind: 'cap-l', id: c.id, list: lane.id }); }} />
                      <span>{c.lines.join(' ')}</span>
                      <div className="handle r" onPointerDown={(e) => { setSelection({ type: k, id: c.id }); startDrag(e, { kind: 'cap-r', id: c.id, list: lane.id }); }} />
                    </div>
                  );
                })}
                {lane.id === 'music' && tl.music?.trackId && (
                  <div className={`music-bar ${tl.music.enabled ? '' : 'off'} ${sel('music', 'music') ? 'sel' : ''}`} style={{ left: 0, width: W }}
                    onPointerDown={(e) => { setSelection({ type: 'music', id: 'music' }); startDrag(e, { kind: 'music', id: 'music' }); }}>
                    <span>{track?.title || '음악'} · 시작 {fmtTime((tl.music.offset || 0) - (drag?.kind === 'music' ? drag.dx / pps : 0))}{tl.music.enabled ? '' : ' (꺼짐)'}</span>
                    {track?.sections?.filter((s2) => s2.name === 'chorus').map((c, i) => {
                      const off = (tl.music.offset || 0) - (drag?.kind === 'music' ? drag.dx / pps : 0);
                      return <div key={i} className="chorus" style={{ left: (c.start - off) * pps, width: (c.end - c.start) * pps }} />;
                    })}
                  </div>
                )}
                {lane.id === 'sfx' && (tl.sfx || []).map((f) => (
                  <div key={f.id} className={`sfx-mark ${sel('sfx', f.id) ? 'sel' : ''}`} style={{ left: D(f.time) * pps + dxFor('sfx', f.id) - 6 }}
                    onPointerDown={(e) => { setSelection({ type: 'sfx', id: f.id }); startDrag(e, { kind: 'sfx', id: f.id }); }} title={f.type}>🔔<span>{f.type}</span></div>
                ))}
                {lane.id === 'narration' && tl.narration?.enabled && tl.narration.segments.map((s) => (
                  <div key={s.id} className={`narr-block ${sel('narration', s.id) ? 'sel' : ''} ${s.file ? '' : 'nofile'}`} style={{ left: D(s.start, 'start') * pps + dxFor('narr', s.id), width: Math.max(16, (s.duration || 2) * pps) }}
                    onPointerDown={(e) => { setSelection({ type: 'narration', id: s.id }); startDrag(e, { kind: 'narr', id: s.id }); }}>{s.text}</div>
                ))}
              </div>
            </div>
          ))}
          <div className="playhead" style={{ left: 120 + time * pps }} />
        </div>
      </div>
    </div>
  );
}

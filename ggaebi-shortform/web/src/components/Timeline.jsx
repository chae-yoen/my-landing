import React, { useEffect, useRef, useState } from 'react';
import { fileUrl, fmtTime } from '../api.js';
import { layoutScenes, MOTIONS, TRANSITIONS, narrShownDuration } from '@shared/timeline.js';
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
  const [magnet, setMagnet] = useState(true); // 장면·항목 경계에 자석처럼 붙기
  const [snap, setSnap] = useState(true); // 음악 비트에도 붙기
  const layout = layoutScenes(tl.scenes);
  const total = layout.total;
  const track = tracks.find((t) => t.id === tl.music?.trackId);
  const beatsV = track?.beats ? track.beats.map((b) => b - (tl.music.offset || 0)).filter((b) => b > 0 && b < total) : [];

  useEffect(() => {
    const w = wrap.current?.clientWidth || 800;
    setPps(Math.max(20, Math.min(160, (w - 130) / Math.max(5, total))));
  }, [tl.scenes.length]); // eslint-disable-line

  // ---------------- 맞춤(스냅) ----------------
  // 끌고 있는 항목의 가장자리(시작·끝)가 사진·영상 장면 경계, 다른 자막·텍스트·내레이션·효과음, 재생 위치, 비트에
  // 가까워지면 자석처럼 붙고, 노란 위치선으로 어디에 맞았는지 보여준다. (Alt 키를 누르고 끌면 맞춤 없이 자유롭게)
  const edgesOf = (d) => {
    if (d.kind === 'cap-move' || d.kind === 'cap-l' || d.kind === 'cap-r') {
      const c = (d.list === 'texts' ? tl.texts || [] : tl.captions).find((k) => k.id === d.id);
      if (!c) return [];
      return d.kind === 'cap-move' ? [c.start, c.end] : d.kind === 'cap-l' ? [c.start] : [c.end];
    }
    if (d.kind === 'sfx') { const f = (tl.sfx || []).find((k) => k.id === d.id); return f ? [f.time] : []; }
    if (d.kind === 'narr') { const n = tl.narration?.segments?.find((k) => k.id === d.id); return n ? [n.start, n.start + narrShownDuration(n)] : []; }
    if (d.kind === 'narr-r') { const n = tl.narration?.segments?.find((k) => k.id === d.id); return n ? [n.start + narrShownDuration(n)] : []; }
    if (d.kind === 'scene-resize') { const i = tl.scenes.findIndex((x) => x.id === d.id); return i >= 0 ? [layout.items[i].end] : []; }
    return [];
  };
  const targetsFor = (d) => {
    const pts = [];
    const add = (t, label, weak) => { if (Number.isFinite(t)) pts.push({ t, label, weak }); };
    if (d.kind === 'scene-resize') {
      // 길이 조절: 이 장면에서 시작하는 내레이션이 끝나는 곳, 재생 위치, 비트에 맞춤
      const i = tl.scenes.findIndex((x) => x.id === d.id);
      const it = layout.items[i];
      for (const n of tl.narration?.enabled ? tl.narration.segments : []) if (n.start >= it.start && n.start < it.end && n.duration) add(n.start + n.duration + 0.2, '내레이션 끝');
      add(time, '재생 위치');
      if (snap) beatsV.forEach((b) => b > it.start + 0.4 && add(b, '비트', true));
      return pts;
    }
    if (magnet) {
      layout.items.forEach((it, i) => {
        add(it.start, i === 0 ? '영상 시작' : `${i + 1}번 장면 시작`);
        if (i === layout.items.length - 1) add(it.end, '영상 끝');
      });
      for (const c of tl.captions) if (c.id !== d.id) { add(c.start, '자막 시작'); add(c.end, '자막 끝'); }
      for (const x of tl.texts || []) if (x.id !== d.id) { add(x.start, '텍스트 시작'); add(x.end, '텍스트 끝'); }
      for (const n of tl.narration?.enabled ? tl.narration.segments : []) if (n.id !== d.id) { add(n.start, '내레이션 시작'); if (n.duration || n.targetDuration) add(n.start + narrShownDuration(n), '내레이션 끝'); }
      for (const f of tl.sfx || []) if (f.id !== d.id) add(f.time, '효과음');
      add(time, '재생 위치');
    }
    if (snap) beatsV.forEach((b) => add(b, '비트', true));
    return pts;
  };
  const resolve = (d) => {
    const dt0 = d.dx / pps;
    if (d.noSnap || d.kind === 'scene-move' || d.kind === 'music') return { dt: dt0, guide: null };
    const thr = 10 / pps;
    let best = null;
    const targets = targetsFor(d);
    for (const e of edgesOf(d)) {
      for (const p of targets) {
        const diff = p.t - (e + dt0);
        const score = Math.abs(diff) * (p.weak ? 1.6 : 1); // 장면·항목 경계를 비트보다 우선
        if (Math.abs(diff) <= thr && (!best || score < best.score)) best = { diff, score, p };
      }
    }
    return best ? { dt: dt0 + best.diff, guide: best.p.t, label: best.p.label } : { dt: dt0, guide: null };
  };

  const startDrag = (e, info) => {
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX;
    setDrag({ ...info, x0, dx: 0 });
    const move = (ev) => setDrag((d) => d && { ...d, dx: ev.clientX - x0, noSnap: ev.altKey });
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      commit({ ...info, dx: ev.clientX - x0, noSnap: ev.altKey });
      setDrag(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const commit = (d) => {
    if (Math.abs(d.dx) < 3) return; // 클릭으로 간주
    const dt = resolve(d).dt;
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
        const end = it.end + dt;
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
        if (d.kind === 'cap-move') { c.start = Math.max(0, Math.min(total - len, c.start + dt)); c.end = c.start + len; }
        if (d.kind === 'cap-l') c.start = Math.max(0, Math.min(c.end - 0.3, c.start + dt));
        if (d.kind === 'cap-r') c.end = Math.min(total, Math.max(c.start + 0.3, c.end + dt));
        c.start = +c.start.toFixed(3); c.end = +c.end.toFixed(3);
        if (d.list !== 'texts') x.captions.sort((a, b) => a.start - b.start);
      });
    } else if (d.kind === 'music') {
      updateTl((x) => { x.music.offset = +Math.max(0, (x.music.offset || 0) - dt).toFixed(3); });
    } else if (d.kind === 'sfx') {
      updateTl((x) => { const f = x.sfx.find((k) => k.id === d.id); f.time = +Math.max(0, Math.min(total - 0.1, f.time + dt)).toFixed(3); });
    } else if (d.kind === 'narr-r') {
      // 내레이션 길이 조절 → 그 길이에 맞게 말하기 속도를 다시 정하고, 음성은 자동으로 다시 만든다
      updateTl((x) => {
        const n = x.narration;
        const s = n.segments.find((k) => k.id === d.id);
        const cur = narrShownDuration(s);
        const next = +Math.max(0.4, Math.min(total - s.start, cur + dt)).toFixed(3);
        s.targetDuration = next;
        s.speed = +narrSpeedFor(n, s, next).toFixed(2);
        s.speedSet = true;
        s.autoRegen = true;
      });
    } else if (d.kind === 'narr') {
      updateTl((x) => { const s = x.narration.segments.find((k) => k.id === d.id); s.start = +Math.max(0, Math.min(total - 0.2, s.start + dt)).toFixed(3); });
    }
  };

  const R = drag ? resolve(drag) : null;
  const narrR = drag?.kind === 'narr-r' ? tl.narration?.segments?.find((k) => k.id === drag.id) : null;
  const narrRDur = narrR ? Math.max(0.4, narrShownDuration(narrR) + R.dt) : 0;
  const dxFor = (kind, id) => (drag && drag.id === id && drag.kind.startsWith(kind) ? R.dt * pps : 0);
  const sel = (type, id) => selection?.type === type && selection?.id === id;
  // 장면 길이를 끄는 동안: 뒤 장면·자막·내레이션·효과음이 같이 밀리고, 그 장면의 자막은 같이 늘어나는 모습을 바로 보여줌
  const rsIdx = drag?.kind === 'scene-resize' ? tl.scenes.findIndex((s) => s.id === drag.id) : -1;
  const rsScene = rsIdx >= 0 ? layout.items[rsIdx] : null;
  const rsDt = rsScene ? Math.max(0.5 - rsScene.duration, R.dt) : 0;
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
        <label className="small check" title="자막·텍스트·내레이션·효과음을 끌 때 사진·영상 장면 경계와 다른 항목에 자석처럼 맞춰요"><input type="checkbox" checked={magnet} onChange={(e) => setMagnet(e.target.checked)} /> 🧲 장면에 맞추기</label>
        <label className="small check"><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> 🥁 비트에도 맞추기</label>
        <span className="small muted">끌면 노란 위치선에 딱 붙어요 · Alt 누르고 끌면 자유롭게 · 장면 끌어서 순서 변경, 오른쪽 끝으로 길이 조절 · 효과음 줄 더블클릭으로 추가</span>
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
                {lane.id === 'narration' && tl.narration?.enabled && tl.narration.segments.map((s) => {
                  const resizing = narrR?.id === s.id;
                  const dur = resizing ? narrRDur : narrShownDuration(s);
                  const sp = resizing ? narrSpeedFor(tl.narration, s, narrRDur) : s.speed || 1;
                  return (
                    <div key={s.id} className={`narr-block ${sel('narration', s.id) ? 'sel' : ''} ${s.file ? '' : 'nofile'} ${resizing ? 'resizing' : ''}`} style={{ left: D(s.start, 'start') * pps + (drag?.kind === 'narr' ? dxFor('narr', s.id) : 0), width: Math.max(16, dur * pps) }}
                      title="끌어서 위치 이동 · 오른쪽 끝을 끌면 길이에 맞춰 말하기 속도가 바뀌어요"
                      onPointerDown={(e) => { setSelection({ type: 'narration', id: s.id }); startDrag(e, { kind: 'narr', id: s.id }); }}>
                      {(resizing || Math.abs(sp - 1) > 0.01) && <b className="narr-speed">{resizing ? `${dur.toFixed(1)}초 · ` : ''}{sp.toFixed(2)}x</b>}
                      {s.text}
                      <div className="handle r" onPointerDown={(e) => { setSelection({ type: 'narration', id: s.id }); startDrag(e, { kind: 'narr-r', id: s.id }); }} />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {/* 사진·영상 장면 경계선: 모든 트랙을 가로질러 표시 */}
          {layout.items.map((it, i) => (i > 0 ? <div key={`g${i}`} className="scene-guide" style={{ left: 120 + D(it.start) * pps }} /> : null))}
          <div className="scene-guide" style={{ left: 120 + D(total) * pps }} />
          {R?.guide != null && (
            <div className="snap-guide" style={{ left: 120 + R.guide * pps }}>
              <span className="snap-label">{R.label} · {fmtTime(R.guide)}</span>
            </div>
          )}
          <div className="playhead" style={{ left: 120 + time * pps }} />
        </div>
      </div>
    </div>
  );
}

/** 내레이션 문장을 newDur초 길이로 만들려면 필요한 문장 속도(전체 속도 대비 배수, 0.5~2) */
export function narrSpeedFor(n, s, newDur) {
  const global = n?.rate || 1;
  // 지금 음성이 실제로 어떤 속도로 만들어졌는지 (TTS 속도 × 시간 늘이기 보정)
  const eff = s.file && s.duration ? ((s.rate || global * (s.speed || 1)) / global) * (s.tempo || 1) : s.speed || 1;
  const natural = s.file && s.duration ? s.duration * eff : narrShownDuration(s) * (s.speed || 1); // 속도 1x일 때 길이
  return Math.max(0.5, Math.min(2, natural / newDur));
}

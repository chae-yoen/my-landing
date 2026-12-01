import React, { useState } from 'react';
import { api, fileUrl, fmtTime } from '../api.js';
import { layoutScenes, MOTIONS, TRANSITIONS, captionForScene, captionScenes, captionSpan, remapTimedItems } from '@shared/timeline.js';
import { DataSourceTag, Badge, Modal } from './common.jsx';
import { wrapLines } from './CaptionList.jsx';

export function ConceptPanel({ project, tl, catalog, runPlan, updateTl }) {
  const plan = project.plan || {};
  const st = catalog?.videoStyles?.find((s) => s.id === tl.styleId);
  return (
    <section className="card">
      <h2>영상 콘셉트 <DataSourceTag by={plan.generatedBy} /></h2>
      <div className="grid2">
        <div>
          <div className="opt-label">선택된 영상 스타일</div>
          <p><b>{st?.label}</b><br /><span className="small muted">{st?.desc}</span></p>
          {plan.styleReason && <p className="small">💡 추천 이유: {plan.styleReason}</p>}
          {plan.concept && <p className="small">🎯 콘셉트: {plan.concept}</p>}
          {plan.unusedReason && <p className="small muted">제외한 사진: {plan.unusedReason}</p>}
          {plan.aiCostUsd != null && <p className="small muted">이번 기획 AI 비용 약 ${plan.aiCostUsd}</p>}
        </div>
        <div>
          <div className="opt-label">다른 스타일로 다시 기획하기</div>
          <div className="chips">
            {(catalog?.videoStyles || []).map((s) => (
              <button key={s.id} className={`btn chip ${tl.styleId === s.id ? 'on' : ''}`} title={s.desc}
                onClick={async () => {
                  if (!confirm(`'${s.label}'로 스토리보드를 다시 만들까요? 지금까지 편집한 내용은 새 기획으로 바뀌어요 (실행 취소 불가).`)) return;
                  await api.patch(`/api/projects/${project.id}`, { settings: { ...project.settings, style: s.id } });
                  runPlan();
                }}>{s.label}</button>
            ))}
          </div>
          <div className="row gap-xs" style={{ marginTop: 12 }}>
            <button className="btn" onClick={() => confirm('AI 자동 추천 스타일로 다시 기획할까요?') && api.patch(`/api/projects/${project.id}`, { settings: { ...project.settings, style: 'auto' } }).then(() => runPlan())}>AI 자동 추천으로 다시 기획</button>
            <button className="btn ghost" onClick={() => confirm('AI 없이 규칙 기반으로 다시 기획할까요?') && runPlan({ forceRules: true })}>규칙 기반으로 다시 기획</button>
          </div>
        </div>
      </div>
    </section>
  );
}

export function HookPicker({ project, tl, updateTl }) {
  const hooks = project.plan?.hooks || [];
  const [custom, setCustom] = useState('');
  const first = tl.captions.find((c) => c.isHook) || tl.captions[0];
  const apply = (text, idx) => updateTl((d) => {
    let c = d.captions.find((x) => x.isHook);
    if (!c) {
      const fs = d.scenes.find((s) => !s.isCover) || d.scenes[0];
      const st = d.scenes[0].isCover && fs !== d.scenes[0] ? d.scenes[0].duration : 0;
      c = { id: `cap_h${Date.now()}`, sceneId: fs.id, lines: [], highlight: [], start: st, end: st + Math.max(0.6, fs.duration - 0.12), position: 'middle', isHook: true };
      d.captions.unshift(c);
    }
    c.lines = wrapLines(text);
    c.highlight = [];
    if (idx != null) d.hookIndex = idx;
  });
  return (
    <section className="card">
      <h2>첫 3초 후킹 문구 <span className="small muted">— 후보 {hooks.length}개 중 선택</span></h2>
      <div className="hook-list">
        {hooks.map((h, i) => (
          <label key={i} className={`hook ${first && first.lines.join(' ') === wrapLines(h.text).join(' ') ? 'on' : ''}`}>
            <input type="radio" name="hook" checked={first ? first.lines.join(' ') === wrapLines(h.text).join(' ') : false} onChange={() => apply(h.text, i)} />
            <div>
              <b>{h.text}</b> {i === (project.plan?.chosenHook ?? 0) && <Badge kind="ai">AI 선택</Badge>}
              <div className="small muted">{h.reason}{h.basis ? ` · 근거: ${h.basis}` : ''}</div>
            </div>
          </label>
        ))}
      </div>
      <div className="row gap-s">
        <input className="grow" placeholder="직접 후킹 문구 입력 (8~18자 권장)" value={custom} onChange={(e) => setCustom(e.target.value)} />
        <button className="btn" disabled={!custom.trim()} onClick={() => apply(custom.trim(), null)}>이 문구로 변경</button>
      </div>
    </section>
  );
}

function musicSectionAt(track, offset, t) {
  if (!track?.sections) return '';
  const mt = offset + t;
  const s = track.sections.find((x) => mt >= x.start && mt < x.end);
  return s ? { intro: '인트로', verse: '벌스', chorus: '후렴🔥', outro: '아웃트로' }[s.name] || s.name : '';
}

export default function Storyboard({ project, tl, updateTl, tracks, toast, setSelection }) {
  const layout = layoutScenes(tl.scenes);
  const track = tracks.find((t) => t.id === tl.music?.trackId);
  const [regen, setRegen] = useState(null);
  const move = (i, d) => updateTl((x) => {
    const j = i + d;
    if (j < 0 || j >= x.scenes.length) return x;
    const prev = JSON.parse(JSON.stringify(x.scenes));
    [x.scenes[i], x.scenes[j]] = [x.scenes[j], x.scenes[i]];
    return reflowAfterReorder(x, prev);
  });
  const doRegen = async (s) => {
    setRegen({ scene: s, loading: true, options: [] });
    try {
      const r = await api.post(`/api/projects/${project.id}/scenes/${s.id}/regenerate`, {});
      setRegen({ scene: s, loading: false, options: r.options, by: r.by });
    } catch (e) { toast(e.message, 'err'); setRegen(null); }
  };
  return (
    <section className="card">
      <h2>스토리보드 <DataSourceTag by={project.plan?.generatedBy} /></h2>
      <p className="small muted">블로그 순서가 아니라 시청자 관심을 끄는 순서로 재구성했어요. 순서를 바꾸면 자막도 함께 이동해요.</p>
      <div className="table-wrap">
        <table className="sb-table">
          <thead><tr><th>#</th><th>시간</th><th>사진</th><th>장면 목적</th><th>자막</th><th>자막 위치</th><th>화면 움직임</th><th>전환</th><th>음악 구간</th><th>효과음</th><th></th></tr></thead>
          <tbody>
            {tl.scenes.map((s, i) => {
              const m = project.media.find((x) => x.id === s.mediaId);
              const cap0 = captionForScene(tl, s.id);
              const members = cap0 ? captionScenes(cap0) : [];
              const isCont = cap0 && members[0] !== s.id; // 앞 장면 자막이 이어지는 장면
              const cap = isCont ? null : cap0;
              const next = tl.scenes[i + 1];
              const canJoin = cap0 && !isCont && next && !next.isOutro && !next.isCover && members.length < 3 && !members.includes(next.id);
              const it = layout.items[i];
              const fx = (tl.sfx || []).filter((f) => f.time >= it.start - 0.3 && f.time < it.end - 0.3);
              return (
                <tr key={s.id} className={s.isHighlight ? 'hl-row' : ''}>
                  <td>{i + 1}{s.isHighlight && <div title="음악 후렴에 맞춘 하이라이트">⭐</div>}</td>
                  <td className="mono small">{fmtTime(it.start)}<br />~{fmtTime(it.end)}</td>
                  <td><img className="sb-thumb" src={s.bgFile ? fileUrl(project.id, s.bgFile) : m ? fileUrl(project.id, m.thumbFile) : ''} alt="" onClick={() => setSelection({ type: 'scene', id: s.id })} /></td>
                  <td><input value={s.label} onChange={(e) => updateTl((x) => { x.scenes[i].label = e.target.value.replace(/[\\/:*?"<>|\s]/g, ''); })} /><div className="small muted">{s.purpose}</div></td>
                  <td>
                    {s.isCover || s.isOutro ? (
                      <span className="small muted">{s.isCover ? '썸네일 커버' : '엔딩'} 문구는 <a href={`#/p/${project.id}/${s.isCover ? 'pick' : 'cover'}`}>{s.isCover ? '후킹·썸네일' : '커버·엔딩'} 탭</a>에서 바꿔요</span>
                    ) : isCont ? (
                      <div className="cont-cap">
                        <span className="small">↳ 위 자막이 이어서 나와요 <b>"{cap0.lines.join(' ')}"</b></span>
                        <button className="btn tiny ghost" onClick={() => updateTl((x) => splitFromCaption(x, s.id))}>이 사진부터 자막 분리</button>
                      </div>
                    ) : (
                      <>
                        <textarea rows={2} value={cap ? cap.lines.join('\n') : ''} placeholder="(자막 없음)" onChange={(e) => updateTl((x) => setSceneCaption(x, s, e.target.value))} />
                        {members.length > 1 && <div className="small muted">📷 사진 {members.length}장에 걸쳐 나와요</div>}
                        <div className="row gap-xs wrap">
                          <button className="btn tiny ghost" onClick={() => doRegen(s)}>↻ 자막 다시 쓰기</button>
                          {canJoin && <button className="btn tiny ghost" onClick={() => updateTl((x) => joinNextScene(x, s.id))}>＋ 다음 사진도 이 자막으로</button>}
                        </div>
                      </>
                    )}
                  </td>
                  <td>
                    {cap && (
                      <select value={typeof cap.position === 'number' ? 'custom' : cap.position} onChange={(e) => updateTl((x) => { x.captions.find((c) => c.id === cap.id).position = e.target.value; })}>
                        <option value="top">상단</option><option value="middle">중앙</option><option value="bottom">하단</option>{typeof cap.position === 'number' && <option value="custom">직접 지정</option>}
                      </select>
                    )}
                  </td>
                  <td>
                    <select value={s.motion?.type} onChange={(e) => updateTl((x) => { x.scenes[i].motion = { ...x.scenes[i].motion, type: e.target.value }; })}>
                      {Object.entries(MOTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </td>
                  <td>
                    {i < tl.scenes.length - 1 ? (
                      <select value={s.transitionOut?.type || 'cut'} onChange={(e) => updateTl((x) => { x.scenes[i].transitionOut = { type: e.target.value, duration: e.target.value === 'cut' ? 0 : (x.scenes[i].transitionOut?.duration || 0.4) }; })}>
                        {Object.entries(TRANSITIONS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                      </select>
                    ) : <span className="muted small">끝</span>}
                  </td>
                  <td className="small">{musicSectionAt(track, tl.music?.offset || 0, it.start)}</td>
                  <td className="small">{fx.map((f) => f.type).join(', ') || '-'}</td>
                  <td>
                    <div className="col gap-xs">
                      <button className="btn tiny" onClick={() => move(i, -1)} disabled={i === 0}>▲</button>
                      <button className="btn tiny" onClick={() => move(i, 1)} disabled={i === tl.scenes.length - 1}>▼</button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Modal open={!!regen} onClose={() => setRegen(null)} title="이 장면 자막 다시 쓰기">
        {regen?.loading && <p>새 자막 후보를 만드는 중…</p>}
        {regen && !regen.loading && (
          <div className="stack">
            <DataSourceTag by={regen.by} />
            {!regen.options.length && <p className="muted">블로그에서 더 쓸 수 있는 문장이 없어요. 직접 입력해 주세요.</p>}
            {regen.options.map((o, k) => (
              <button key={k} className="btn option" onClick={() => { updateTl((x) => { setSceneCaption(x, regen.scene, o.captionLines.join('\n'), o.highlight); }); setRegen(null); }}>
                <b>{o.captionLines.join(' / ')}</b><div className="small muted">{o.why}</div>
              </button>
            ))}
          </div>
        )}
      </Modal>
    </section>
  );
}

export function setSceneCaption(x, scene, text, highlight) {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2);
  const layout = layoutScenes(x.scenes);
  const idx = x.scenes.findIndex((s) => s.id === scene.id);
  const it = layout.items[idx];
  let cap = captionForScene(x, scene.id);
  if (!lines.length) {
    x.captions = x.captions.filter((c) => c !== cap);
    return x;
  }
  if (!cap) {
    cap = { id: `cap_${Math.random().toString(36).slice(2, 9)}`, sceneId: scene.id, lines, highlight: [], start: +(it.start + 0.15).toFixed(3), end: +(it.end - 0.12).toFixed(3), position: 'bottom', isHook: idx === 0 };
    x.captions.push(cap);
    x.captions.sort((a, b) => a.start - b.start);
  }
  cap.lines = lines;
  if (highlight) cap.highlight = highlight;
  cap.highlight = (cap.highlight || []).filter((w) => lines.join(' ').includes(w));
  return x;
}

/** 장면 순서·길이 변경 후 자막을 장면에 맞춰 재배치 */
export function reflowAfterReorder(x, prevScenes) {
  const layout = layoutScenes(x.scenes);
  // 효과음·내레이션·텍스트도 자기 장면을 따라 이동/늘어남
  if (prevScenes) remapTimedItems(x, prevScenes);
  const prevLayout = prevScenes ? layoutScenes(prevScenes) : null;
  x.captions.forEach((c) => {
    // 자막이 걸친 장면들 중 지금 순서에서 첫 장면과 이어진 장면만 유지
    if (c.sceneIds?.length > 1) {
      const idx = c.sceneIds.map((id) => x.scenes.findIndex((s) => s.id === id)).filter((k) => k >= 0).sort((a, b) => a - b);
      const run = [idx[0]];
      for (let k = 1; k < idx.length; k++) if (idx[k] === run[run.length - 1] + 1) run.push(idx[k]);
      c.sceneIds = run.map((k) => x.scenes[k].id);
      c.sceneId = c.sceneIds[0];
    }
    const span = captionSpan(layout, x.scenes, c);
    if (!span) return;
    const dur = span.end - span.start;
    if (c.isCover) { c.start = span.start; c.end = span.end; return; }
    if (c.isOutro) { const delay = c.id === 'cap_outro_title' ? 0.25 : c.id === 'cap_outro_sub' ? 0.5 : 0.8; c.start = +(span.start + Math.min(delay, dur - 0.4)).toFixed(3); c.end = span.end; return; }
    let rel0 = 0.15, rel1 = dur - 0.12;
    if (prevLayout) {
      const ps = captionSpan(prevLayout, prevScenes, c);
      if (ps) {
        rel0 = Math.max(0, c.start - ps.start);
        rel1 = Math.min(ps.end - ps.start, c.end - ps.start);
        // 길이가 바뀌면 비율 유지
        const k = dur / Math.max(0.01, ps.end - ps.start);
        rel0 *= k; rel1 *= k;
      }
    }
    c.start = +(span.start + rel0).toFixed(3);
    c.end = +(span.start + Math.max(rel0 + 0.3, Math.min(dur, rel1))).toFixed(3);
  });
  x.captions.sort((a, b) => a.start - b.start);
  const firstScene = x.scenes.find((s) => !s.isCover);
  const hookCap = firstScene ? captionForScene(x, firstScene.id) : null;
  x.captions.forEach((c) => { if (!c.isCover && !c.isOutro) c.isHook = c === hookCap; });
  x.total = layout.total;
  // 텍스트·효과음이 영상 길이를 넘지 않도록
  (x.texts || []).forEach((t) => { t.end = Math.min(t.end, layout.total); t.start = Math.min(t.start, Math.max(0, layout.total - 0.5)); if (t.kind === 'infoCard') { const last = layout.items[layout.items.length - 1]; t.start = +(last.start + 0.3).toFixed(3); t.end = +(layout.total - 0.05).toFixed(3); } });
  x.sfx = (x.sfx || []).filter((f) => f.time < layout.total);
  return x;
}

/** 다음 장면(사진)도 같은 자막 아래로 묶기 — 다음 장면의 원래 자막은 없어짐 */
export function joinNextScene(x, sceneId) {
  const cap = captionForScene(x, sceneId);
  const idx = x.scenes.findIndex((s) => s.id === sceneId);
  const next = x.scenes[idx + 1];
  if (!cap || !next) return x;
  const nextCap = captionForScene(x, next.id);
  if (nextCap && nextCap !== cap) {
    const rest = captionScenes(nextCap).filter((id) => id !== next.id);
    if (rest.length) { nextCap.sceneIds = rest; nextCap.sceneId = rest[0]; } else x.captions = x.captions.filter((c) => c !== nextCap);
  }
  cap.sceneIds = [...captionScenes(cap), next.id];
  const cur = x.scenes[idx];
  if (cur.transitionOut?.type === 'cut' || !cur.transitionOut) cur.transitionOut = { type: 'fade', duration: 0.35 };
  const layout = layoutScenes(x.scenes);
  const span = captionSpan(layout, x.scenes, cap);
  cap.end = +(span.end - 0.12).toFixed(3);
  return x;
}

/** 이 장면부터 자막 묶음에서 떼어내 새 자막으로 */
export function splitFromCaption(x, sceneId) {
  const cap = captionForScene(x, sceneId);
  if (!cap) return x;
  const ids = captionScenes(cap);
  const k = ids.indexOf(sceneId);
  if (k <= 0) return x;
  cap.sceneIds = ids.slice(0, k);
  cap.sceneId = cap.sceneIds[0];
  const layout = layoutScenes(x.scenes);
  const span = captionSpan(layout, x.scenes, cap);
  cap.end = +(span.end - 0.12).toFixed(3);
  const tail = ids.slice(k);
  const nc = { ...JSON.parse(JSON.stringify(cap)), id: `cap_${Math.random().toString(36).slice(2, 9)}`, sceneId: tail[0], sceneIds: tail, isHook: false, animIn: null };
  const ns = captionSpan(layout, x.scenes, nc);
  nc.start = +(ns.start + 0.15).toFixed(3);
  nc.end = +(ns.end - 0.12).toFixed(3);
  x.captions.push(nc);
  x.captions.sort((a, b) => a.start - b.start);
  return x;
}

import React, { useState } from 'react';
import { api, fileUrl, fmtTime, waitJob } from '../api.js';
import { layoutScenes, MOTIONS, TRANSITIONS, FITS, CAPTION_IN, CAPTION_OUT } from '@shared/timeline.js';
import { Slider, Modal, ColorInput, JobProgress, Badge } from './common.jsx';
import MediaGrid from './MediaGrid.jsx';
import SubtitleStyleEditor from './SubtitleStyleEditor.jsx';
import ColorPanel from './ColorPanel.jsx';
import { reflowAfterReorder, setSceneCaption } from './Storyboard.jsx';
import { useApp } from '../App.jsx';
import { removeCover, removeOutro } from '@shared/cover.js';
import { captionForScene, captionScenes, narrNeedsAudio, narrShownDuration } from '@shared/timeline.js';
import { SegSpeed } from './NarrationPanel.jsx';
import { narrSpeedFor } from './Timeline.jsx';

export default function Inspector(props) {
  const { selection, tl } = props;
  if (!selection || selection.type === 'global') return <GlobalInspector {...props} />;
  if (selection.type === 'scene') return <SceneInspector key={selection.id} {...props} />;
  if (selection.type === 'transition') return <TransitionInspector {...props} />;
  if (selection.type === 'caption') return <CaptionInspector key={selection.id} {...props} />;
  if (selection.type === 'text') return <TextInspector key={selection.id} {...props} />;
  if (selection.type === 'sfx') return <SfxInspector {...props} />;
  if (selection.type === 'music') return <MusicInspector {...props} />;
  if (selection.type === 'narration') return <NarrInspector {...props} />;
  return <GlobalInspector {...props} />;
}

function Head({ title, onBack }) {
  return (
    <div className="insp-head">
      <h3>{title}</h3>
      {onBack && <button className="btn tiny ghost" onClick={onBack}>⚙ 전체 설정</button>}
    </div>
  );
}

function GlobalInspector({ tl, updateTl, catalog, project }) {
  const [tab, setTab] = useState('sub');
  return (
    <div className="inspector">
      <Head title="전체 설정" />
      <div className="tabs small-tabs">
        <button className={`tab ${tab === 'sub' ? 'active' : ''}`} onClick={() => setTab('sub')}>자막 디자인</button>
        <button className={`tab ${tab === 'color' ? 'active' : ''}`} onClick={() => setTab('color')}>색감 보정</button>
        <button className={`tab ${tab === 'etc' ? 'active' : ''}`} onClick={() => setTab('etc')}>플랫폼·기타</button>
      </div>
      {tab === 'sub' && <SubtitleStyleEditor value={tl.subtitleStyle} catalog={catalog} onChange={(s) => updateTl((x) => { x.subtitleStyle = s; })} />}
      {tab === 'color' && <ColorPanel project={project} tl={tl} value={tl.color} catalog={catalog} onChange={(c) => updateTl((x) => { x.color = c; })} />}
      {tab === 'etc' && (
        <div className="stack">
          <label className="field">
            <span className="field-label">업로드 플랫폼 (자막 안전 영역 기준)</span>
            <select value={tl.platform} onChange={(e) => updateTl((x) => { x.platform = e.target.value; x.platformLabel = catalog.platforms[e.target.value]; })}>
              {Object.entries(catalog?.platforms || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <span className="hint">{catalog?.safeAreas?.[tl.platform]?.note}</span>
          </label>
          <p className="small">영상 규격: 1080×1920 (9:16) · 30fps · MP4(H.264/AAC) · 워터마크 없음</p>
          <p className="small">전체 길이 {tl.total.toFixed(2)}초 · 장면 {tl.scenes.length}개 · 자막 {tl.captions.length}개</p>
        </div>
      )}
    </div>
  );
}

function SceneInspector({ project, tl, updateTl, selection, setSelection, toast, catalog }) {
  const { status } = useApp();
  const idx = tl.scenes.findIndex((s) => s.id === selection.id);
  const s = tl.scenes[idx];
  const [pick, setPick] = useState(null); // 'replace' | 'add'
  const [regen, setRegen] = useState(null);
  const [i2v, setI2v] = useState(null);
  const [i2vJob, setI2vJob] = useState(null);
  if (!s) return <div className="inspector"><p className="muted">장면이 삭제됐어요.</p></div>;
  const m = project.media.find((x) => x.id === s.mediaId);
  const layout = layoutScenes(tl.scenes);
  const cap = captionForScene(tl, s.id);
  const capCount = cap ? captionScenes(cap).length : 0;
  const set = (fn) => updateTl((x) => { const prev = JSON.parse(JSON.stringify(x.scenes)); fn(x.scenes[idx], x); return reflowAfterReorder(x, prev); });

  const pickMedia = (mm) => {
    if (pick === 'replace') {
      set((sc) => {
        sc.mediaId = mm.id;
        sc.kind = mm.kind;
        sc.fit = mm.orientation === 'landscape' ? 'blurFill' : 'cover';
        sc.focus = mm.ai?.focusX != null ? { x: mm.ai.focusX, y: mm.ai.focusY } : mm.metrics?.focus || { x: 0.5, y: 0.5 };
        sc.trimIn = 0;
        sc.shotId = null;
        sc.aiVideo = null;
        if (mm.kind === 'video') sc.duration = Math.min(sc.duration, mm.duration || sc.duration);
        // 동영상으로 바꾸면 AI가 고른 가장 좋은 구간부터
        const best = mm.kind === 'video' && (mm.shots || []).find((x) => x.id === mm.ai?.bestShot);
        if (best) { sc.shotId = best.id; sc.trimIn = trimForShot(best, sc.duration, sc.speed || 1, mm.duration); }
      });
    } else {
      updateTl((x) => {
        const ns = { ...JSON.parse(JSON.stringify(s)), id: `sc_${Math.random().toString(36).slice(2, 10)}`, mediaId: mm.id, kind: mm.kind, label: '추가장면', purpose: '추가 장면', isHighlight: false, aiVideo: null, trimIn: 0, fit: mm.orientation === 'landscape' ? 'blurFill' : 'cover', focus: mm.ai?.focusX != null ? { x: mm.ai.focusX, y: mm.ai.focusY } : mm.metrics?.focus || { x: 0.5, y: 0.5 }, duration: 2.2 };
        if (mm.kind === 'video') ns.duration = Math.min(2.5, mm.duration || 2.5);
        const prev = JSON.parse(JSON.stringify(x.scenes));
        x.scenes.splice(idx + 1, 0, ns);
        return reflowAfterReorder(x, prev);
      });
    }
    setPick(null);
  };

  const doRegen = async () => {
    setRegen({ loading: true });
    try {
      const r = await api.post(`/api/projects/${project.id}/scenes/${s.id}/regenerate`, {});
      setRegen({ loading: false, options: r.options, by: r.by });
    } catch (e) { toast(e.message, 'err'); setRegen(null); }
  };

  const runI2v = async () => {
    try {
      await api.put(`/api/projects/${project.id}/timeline`, { timeline: tl });
      const j = await api.post(`/api/projects/${project.id}/i2v`, { sceneId: s.id, preset: i2v.preset, approved: true, seconds: 5 });
      setI2vJob(j);
      await waitJob(j.id, setI2vJob);
      const p = await api.get(`/api/projects/${project.id}`);
      updateTl(() => p.timeline);
      toast('AI 영상을 만들었어요. 이 장면은 이제 AI 영상을 사용해요.');
      setI2v(null);
    } catch (e) { toast(e.message, 'err'); }
  };

  const focusClick = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    set((sc) => { sc.focus = { x: +x.toFixed(3), y: +y.toFixed(3) }; });
  };

  return (
    <div className="inspector">
      <Head title={`장면 ${idx + 1} · ${s.label}`} onBack={() => setSelection({ type: 'global' })} />
      {s.isOutro && <div className="alert small">🎬 마무리(엔딩) 장면이에요. 배경·멘트는 <a href={`#/p/${project.id}/cover`}>커버·엔딩 탭</a>에서 바꿀 수 있어요.</div>}
      {s.isCover && <div className="alert small">🖼️ 영상 첫 장면 커버(썸네일)예요. 사진·문구·디자인은 <a href={`#/p/${project.id}/cover`}>커버 탭</a>에서 바꾸는 게 편해요.</div>}
      <div className="focus-pick" onClick={focusClick} title="클릭해서 피사체 중심(자동 크롭·확대 기준점)을 지정">
        {m && <img src={fileUrl(project.id, m.thumbFile)} alt="" />}
        <div className="focus-dot" style={{ left: `${(s.focus?.x ?? 0.5) * 100}%`, top: `${(s.focus?.y ?? 0.5) * 100}%` }} />
      </div>
      <p className="hint">사진을 클릭하면 피사체 중심(자동 크롭·확대 기준)이 바뀌어요. {fmtTime(layout.items[idx].start)} ~ {fmtTime(layout.items[idx].end)}</p>
      <div className="row gap-xs wrap">
        <button className="btn small" onClick={() => setPick('replace')}>🔄 사진 교체</button>
        <button className="btn small" onClick={() => setPick('add')}>＋ 뒤에 장면 추가</button>
        <button className="btn small" onClick={() => updateTl((x) => { const prev = JSON.parse(JSON.stringify(x.scenes)); x.scenes.splice(idx + 1, 0, { ...JSON.parse(JSON.stringify(s)), id: `sc_${Math.random().toString(36).slice(2, 10)}`, isHighlight: false }); return reflowAfterReorder(x, prev); })}>복제</button>
        <button className="btn small ghost danger" disabled={tl.scenes.length <= 1} onClick={() => { updateTl((x) => { if (s.isCover) { x.cover = { ...(x.cover || {}), enabled: false }; return removeCover(x); } if (s.isOutro) { x.outro = { ...(x.outro || {}), enabled: false }; return removeOutro(x); } const prevSc = JSON.parse(JSON.stringify(x.scenes)); x.scenes.splice(idx, 1); x.captions = x.captions.filter((c) => { const ids = captionScenes(c).filter((id) => id !== s.id); if (!ids.length && captionScenes(c).length) return false; if (c.sceneIds) { c.sceneIds = ids; c.sceneId = ids[0]; } return true; }); return reflowAfterReorder(x, prevSc); }); setSelection({ type: 'global' }); }}>장면 삭제</button>
      </div>
      <label className="field"><span className="field-label">장면 이름 (내보내기 파일명)</span><input value={s.label} onChange={(e) => set((sc) => { sc.label = e.target.value.replace(/[\\/:*?"<>|\s]/g, ''); })} /></label>
      <Slider label="장면 길이" value={s.duration} min={0.5} max={m?.kind === 'video' ? Math.max(0.5, ((m.duration || 10) - (s.trimIn || 0)) / (s.speed || 1)) : 12} step={0.05} fmt={(v) => `${v.toFixed(2)}초`} onChange={(v) => set((sc) => { sc.duration = v; })} />
      <label className="field">
        <span className="field-label">화면 움직임</span>
        <select value={s.motion?.type} onChange={(e) => set((sc) => { sc.motion = { ...sc.motion, type: e.target.value }; })}>{Object.entries(MOTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      </label>
      {m?.kind !== 'video' && <Slider label="움직임 세기" value={s.motion?.intensity ?? 1} min={0.2} max={2.5} step={0.1} fmt={(v) => `${v.toFixed(1)}x`} onChange={(v) => set((sc) => { sc.motion = { ...sc.motion, intensity: v }; })} />}
      <label className="field">
        <span className="field-label">세로 화면 맞춤</span>
        <select value={s.fit} onChange={(e) => set((sc) => { sc.fit = e.target.value; })}>{Object.entries(FITS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <span className="hint">가로 사진은 '배경 블러 + 원본 전체'를 쓰면 음식·매장이 잘리지 않아요. 원본은 늘리거나 왜곡하지 않아요.</span>
      </label>
      {m?.kind === 'video' && (
        <>
          {m.shots?.length > 0 && (
            <div className="field">
              <span className="field-label">🎞️ 이 동영상에서 찾은 장면 ({m.shots.length}개) — 누르면 그 구간으로</span>
              <div className="shot-list">
                {m.shots.map((sh) => (
                  <button key={sh.id} type="button" className={`shot ${s.shotId === sh.id ? 'on' : ''}`} title={[sh.ai?.description, sh.ai?.action].filter(Boolean).join(' / ')}
                    onClick={() => set((sc) => { sc.shotId = sh.id; sc.speed = fitSpeedToShot(m, sh, sc.duration, sc.speed || 1); sc.trimIn = trimForShot(sh, sc.duration, sc.speed, shotLimit(m, sh.id)); })}>
                    <img src={fileUrl(project.id, sh.keyFile)} alt="" />
                    <span className="small"><b>{fmtTime(sh.start)}~{fmtTime(sh.end)}</b>{sh.ai?.action ? ` · ${sh.ai.action}` : sh.ai?.description ? ` · ${sh.ai.description}` : sh.cut ? ' · 화면 전환' : ''}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <Slider label="동영상 시작 지점 (자르기)" value={s.trimIn || 0} min={0} max={Math.max(0, (m.duration || 1) - 0.5)} step={0.05} fmt={fmtTime} onChange={(v) => set((sc) => { sc.trimIn = v; sc.duration = Math.min(sc.duration, Math.max(0.5, ((m.duration || 10) - v) / (sc.speed || 1))); })} />
          <label className="field">
            <span className="field-label">재생 속도</span>
            <select value={s.speed || 1} onChange={(e) => set((sc) => { sc.speed = Number(e.target.value); })}>
              <option value={0.5}>0.5x 슬로모션</option><option value={0.75}>0.75x</option><option value={1}>1x 원래 속도</option><option value={1.5}>1.5x</option><option value={2}>2x</option>
            </select>
          </label>
          {m.hasAudio && <label className="check"><input type="checkbox" checked={!!s.keepAudio} onChange={(e) => set((sc) => { sc.keepAudio = e.target.checked; })} /> 동영상 원본 소리 넣기 (렌더링 시 반영)</label>}
        </>
      )}
      {idx < tl.scenes.length - 1 && (
        <TransitionFields s={s} set={set} />
      )}
      <label className="check"><input type="checkbox" checked={!!s.isHighlight} onChange={(e) => set((sc) => { sc.isHighlight = e.target.checked; })} /> ⭐ 하이라이트 장면 (음악 후렴에 맞춤)</label>
      <details>
        <summary>이 장면만 색감 따로 보정</summary>
        <label className="check"><input type="checkbox" checked={!!s.color} onChange={(e) => set((sc) => { sc.color = e.target.checked ? { ...(tl.color || {}) } : null; })} /> 전체 색감 대신 이 장면 전용 보정 사용</label>
        {s.color && <ColorPanel project={project} tl={tl} sceneId={s.id} value={s.color} catalog={catalog} onChange={(c) => set((sc) => { sc.color = c; })} />}
      </details>
      <div className="insp-section">
        <div className="field-label">이 장면 자막 {capCount > 1 && <span className="hint">— 사진 {capCount}장에 걸쳐 나오는 자막이에요</span>}</div>
        <textarea rows={2} value={cap ? cap.lines.join('\n') : ''} placeholder="(자막 없음)" onChange={(e) => updateTl((x) => setSceneCaption(x, s, e.target.value))} />
        <button className="btn small" onClick={doRegen}>↻ 이 장면 자막만 재생성</button>
        {regen?.loading && <p className="small muted">생성 중…</p>}
        {regen?.options?.map((o, k) => (
          <button key={k} className="btn option" onClick={() => { updateTl((x) => setSceneCaption(x, s, o.captionLines.join('\n'), o.highlight)); setRegen(null); }}>
            <b>{o.captionLines.join(' / ')}</b><div className="small muted">{o.why}</div>
          </button>
        ))}
        {regen && !regen.loading && !regen.options?.length && <p className="small muted">더 쓸 수 있는 블로그 문장이 없어요.</p>}
      </div>
      {m?.kind === 'image' && (
        <div className="insp-section">
          <div className="field-label">AI 이미지 투 비디오 (선택 · 유료)</div>
          {s.aiVideo ? (
            <div className="small">🤖 AI 영상 사용 중 ({catalog?.i2vPresets?.[s.aiVideo.preset]?.label}) <button className="btn tiny ghost" onClick={() => set((sc) => { sc.aiVideo = null; })}>원본 사진 움직임으로 되돌리기</button></div>
          ) : (
            <button className="btn small" onClick={() => setI2v({ preset: 'approach' })}>🤖 AI 카메라 움직임 만들기</button>
          )}
        </div>
      )}
      <Modal open={!!pick} onClose={() => setPick(null)} title={pick === 'replace' ? '교체할 사진 선택' : '추가할 사진 선택'} wide>
        <p className="small muted">'미사용' 표시는 아직 영상에 쓰지 않은 사진이에요.</p>
        <MediaGrid project={project} onProject={() => {}} selectable showUsage onSelect={pickMedia} selectedId={pick === 'replace' ? s.mediaId : null} />
      </Modal>
      <Modal open={!!i2v} onClose={() => setI2v(null)} title="AI 이미지 투 비디오">
        {i2v && (
          <div className="stack">
            {!status?.ai?.i2v && <div className="alert err small">Runway API 키가 없어요. 환경 설정에서 키를 입력해야 사용할 수 있어요.</div>}
            {!status?.settings?.allowPhotoUpload && <div className="alert err small">사진을 외부 AI 서비스(Runway)로 보내려면 환경 설정에서 동의가 필요해요.</div>}
            <label className="field">
              <span className="field-label">카메라 움직임</span>
              <select value={i2v.preset} onChange={(e) => setI2v({ ...i2v, preset: e.target.value })}>
                {Object.entries(catalog?.i2vPresets || {}).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </label>
            <div className="alert small">
              <b>예상 비용: 약 ${catalog?.i2vCost?.usd} (5초, {catalog?.i2vCost?.model})</b><br />{catalog?.i2vCost?.note}<br />
              사진이 Runway 서버로 전송돼요. 실제 사진에 없는 음식·사람·사물을 만들지 않도록 '카메라만 움직이고 장면은 그대로'라는 조건을 함께 보내지만, AI 특성상 결과를 꼭 확인해 주세요.
            </div>
            <label className="check"><input type="checkbox" checked={!!i2v.ok} onChange={(e) => setI2v({ ...i2v, ok: e.target.checked })} /> 예상 비용과 사진 전송에 동의하고 실행할게요</label>
            <button className="btn primary" disabled={!i2v.ok || !status?.ai?.i2v || !status?.settings?.allowPhotoUpload} onClick={runI2v}>승인하고 생성</button>
            <JobProgress job={i2vJob} />
          </div>
        )}
      </Modal>
    </div>
  );
}

function TransitionFields({ s, set }) {
  return (
    <>
      <label className="field">
        <span className="field-label">다음 장면으로 전환</span>
        <select value={s.transitionOut?.type || 'cut'} onChange={(e) => set((sc) => { sc.transitionOut = { type: e.target.value, duration: e.target.value === 'cut' ? 0 : (sc.transitionOut?.duration || 0.4) }; })}>
          {Object.entries(TRANSITIONS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      </label>
      {s.transitionOut?.type !== 'cut' && <Slider label="전환 길이" value={s.transitionOut?.duration || 0.4} min={0.15} max={1.5} step={0.05} fmt={(v) => `${v.toFixed(2)}초`} onChange={(v) => set((sc) => { sc.transitionOut = { ...sc.transitionOut, duration: v }; })} />}
    </>
  );
}

function TransitionInspector({ tl, updateTl, selection, setSelection }) {
  const idx = tl.scenes.findIndex((x) => x.id === selection.id);
  const s = tl.scenes[idx];
  if (!s) return null;
  const set = (fn) => updateTl((x) => { fn(x.scenes[idx]); });
  return (
    <div className="inspector">
      <Head title={`전환: 장면 ${idx + 1} → ${idx + 2}`} onBack={() => setSelection({ type: 'global' })} />
      <TransitionFields s={s} set={set} />
      <button className="btn small" onClick={() => updateTl((x) => { x.scenes.forEach((sc, i) => { if (i < x.scenes.length - 1) sc.transitionOut = { ...s.transitionOut }; }); })}>모든 장면에 같은 전환 적용</button>
    </div>
  );
}

function CaptionInspector({ tl, updateTl, selection, setSelection, seek, catalog }) {
  const c = tl.captions.find((x) => x.id === selection.id);
  if (!c) return <div className="inspector"><p className="muted">자막이 삭제됐어요.</p></div>;
  const set = (fn) => updateTl((x) => { fn(x.captions.find((k) => k.id === c.id)); x.captions.sort((a, b) => a.start - b.start); });
  const ov = c.styleOverride || {};
  return (
    <div className="inspector">
      <Head title="자막" onBack={() => setSelection({ type: 'global' })} />
      <textarea rows={2} value={c.lines.join('\n')} onChange={(e) => set((k) => { k.lines = e.target.value.split('\n').slice(0, 2); })} />
      <input placeholder="강조 단어 (쉼표 구분)" value={(c.highlight || []).join(', ')} onChange={(e) => set((k) => { k.highlight = e.target.value.split(',').map((x) => x.trim()).filter(Boolean); })} />
      <div className="grid2">
        <label className="field"><span className="field-label">시작(초)</span><input type="number" step={0.05} value={c.start} onChange={(e) => set((k) => { k.start = Math.max(0, Number(e.target.value)); })} /></label>
        <label className="field"><span className="field-label">끝(초)</span><input type="number" step={0.05} value={c.end} onChange={(e) => set((k) => { k.end = Math.min(tl.total, Number(e.target.value)); })} /></label>
      </div>
      <button className="btn tiny" onClick={() => seek(c.start + 0.3)}>▶ 이 자막 위치로 이동</button>
      <label className="field">
        <span className="field-label">자막 위치</span>
        <select value={typeof c.position === 'number' ? 'custom' : c.position} onChange={(e) => set((k) => { k.position = e.target.value === 'custom' ? 0.6 : e.target.value; })}>
          <option value="top">상단</option><option value="middle">중앙</option><option value="bottom">하단</option><option value="custom">직접 지정</option>
        </select>
      </label>
      {typeof c.position === 'number' && <Slider label="세로 위치" value={c.position} min={0.1} max={0.9} step={0.005} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set((k) => { k.position = v; })} />}
      <div className="grid2">
        <label className="field"><span className="field-label">등장 효과</span><select value={c.animIn || ''} onChange={(e) => set((k) => { k.animIn = e.target.value || null; })}><option value="">스타일 기본</option>{Object.entries(CAPTION_IN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field"><span className="field-label">퇴장 효과</span><select value={c.animOut || ''} onChange={(e) => set((k) => { k.animOut = e.target.value || null; })}><option value="">스타일 기본</option>{Object.entries(CAPTION_OUT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      <details>
        <summary>이 자막만 디자인 바꾸기</summary>
        <Slider label="글자 크기" value={ov.size ?? (c.isHook ? tl.subtitleStyle.hookSize : tl.subtitleStyle.size)} min={36} max={160} step={1} onChange={(v) => set((k) => { k.styleOverride = { ...(k.styleOverride || {}), [c.isHook ? 'hookSize' : 'size']: v, size: c.isHook ? (k.styleOverride?.size ?? tl.subtitleStyle.size) : v }; })} />
        <label className="field"><span className="field-label">글자 색</span><ColorInput value={ov.color ?? tl.subtitleStyle.color} onChange={(v) => set((k) => { k.styleOverride = { ...(k.styleOverride || {}), color: v }; })} /></label>
        <Slider label="외곽선" value={ov.outlineWidth ?? tl.subtitleStyle.outlineWidth} min={0} max={12} step={0.5} onChange={(v) => set((k) => { k.styleOverride = { ...(k.styleOverride || {}), outlineWidth: v }; })} />
        <button className="btn tiny ghost" onClick={() => set((k) => { k.styleOverride = null; })}>기본 디자인으로</button>
      </details>
      <button className="btn small ghost danger" onClick={() => { updateTl((x) => { x.captions = x.captions.filter((k) => k.id !== c.id); }); setSelection({ type: 'global' }); }}>자막 삭제</button>
    </div>
  );
}

function TextInspector({ tl, updateTl, selection, setSelection, catalog }) {
  const t = (tl.texts || []).find((x) => x.id === selection.id);
  if (!t) return null;
  const set = (fn) => updateTl((x) => { fn(x.texts.find((k) => k.id === t.id)); });
  return (
    <div className="inspector">
      <Head title={t.kind === 'infoCard' ? '매장 정보 카드' : t.kind === 'disclosure' ? '광고 표시' : '텍스트'} onBack={() => setSelection({ type: 'global' })} />
      <textarea rows={3} value={t.lines.join('\n')} onChange={(e) => set((k) => { k.lines = e.target.value.split('\n').slice(0, 4); })} />
      <div className="grid2">
        <label className="field"><span className="field-label">시작</span><input type="number" step={0.1} value={t.start} onChange={(e) => set((k) => { k.start = Number(e.target.value); })} /></label>
        <label className="field"><span className="field-label">끝</span><input type="number" step={0.1} value={t.end} onChange={(e) => set((k) => { k.end = Number(e.target.value); })} /></label>
      </div>
      <label className="field"><span className="field-label">위치</span><select value={t.position} onChange={(e) => set((k) => { k.position = e.target.value; })}><option value="top">상단 중앙</option><option value="topLeft">왼쪽 위</option><option value="middle">중앙</option><option value="bottom">하단</option></select></label>
      <Slider label="글자 크기" value={t.size} min={24} max={100} step={1} onChange={(v) => set((k) => { k.size = v; })} />
      <label className="field"><span className="field-label">폰트</span><select value={t.font || 'pretendard-bold'} onChange={(e) => set((k) => { k.font = e.target.value; })}>{(catalog?.fonts || []).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select></label>
      <div className="grid2">
        <label className="field"><span className="field-label">글자 색</span><ColorInput value={t.color} onChange={(v) => set((k) => { k.color = v; })} /></label>
        <label className="field"><span className="field-label">배경 색</span><ColorInput value={t.boxColor} onChange={(v) => set((k) => { k.boxColor = v; })} /></label>
      </div>
      <Slider label="배경 투명도" value={t.boxOpacity ?? 0.6} min={0} max={1} onChange={(v) => set((k) => { k.boxOpacity = v; })} fmt={(v) => `${Math.round(v * 100)}%`} />
      <button className="btn small ghost danger" onClick={() => { updateTl((x) => { x.texts = x.texts.filter((k) => k.id !== t.id); }); setSelection({ type: 'global' }); }}>텍스트 삭제</button>
    </div>
  );
}

function SfxInspector({ tl, updateTl, selection, setSelection, sfxList }) {
  const f = (tl.sfx || []).find((x) => x.id === selection.id);
  if (!f) return null;
  const set = (fn) => updateTl((x) => { fn(x.sfx.find((k) => k.id === f.id)); });
  return (
    <div className="inspector">
      <Head title="효과음" onBack={() => setSelection({ type: 'global' })} />
      <label className="field"><span className="field-label">종류</span><select value={f.type} onChange={(e) => set((k) => { k.type = e.target.value; })}>{(sfxList || []).map((s) => <option key={s.id} value={s.id}>{s.title} ({s.use})</option>)}</select></label>
      <label className="field"><span className="field-label">시간(초)</span><input type="number" step={0.05} value={f.time} onChange={(e) => set((k) => { k.time = Number(e.target.value); })} /></label>
      <Slider label="음량" value={f.volume ?? 0.5} min={0} max={1.5} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set((k) => { k.volume = v; })} />
      <button className="btn small ghost danger" onClick={() => { updateTl((x) => { x.sfx = x.sfx.filter((k) => k.id !== f.id); }); setSelection({ type: 'global' }); }}>효과음 삭제</button>
    </div>
  );
}

function MusicInspector({ tl, updateTl, tracks, setSelection }) {
  const m = tl.music || {};
  const t = tracks.find((x) => x.id === m.trackId);
  return (
    <div className="inspector">
      <Head title="배경음악" onBack={() => setSelection({ type: 'global' })} />
      <p className="small"><b>{t?.title}</b> · {t?.category} · {Math.round(t?.bpm || 0)} BPM</p>
      <label className="check"><input type="checkbox" checked={!!m.enabled} onChange={(e) => updateTl((x) => { x.music.enabled = e.target.checked; })} /> 사용</label>
      <Slider label="음악 시작 구간" value={m.offset || 0} min={0} max={Math.max(0, (t?.duration || 60) - 3)} step={0.05} fmt={fmtTime} onChange={(v) => updateTl((x) => { x.music.offset = v; })} />
      <Slider label="음량" value={m.volume ?? 0.8} min={0} max={1.5} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateTl((x) => { x.music.volume = v; })} />
      <Slider label="페이드인" value={m.fadeIn ?? 0.8} min={0} max={4} step={0.1} fmt={(v) => `${v.toFixed(1)}초`} onChange={(v) => updateTl((x) => { x.music.fadeIn = v; })} />
      <Slider label="페이드아웃" value={m.fadeOut ?? 1.5} min={0} max={5} step={0.1} fmt={(v) => `${v.toFixed(1)}초`} onChange={(v) => updateTl((x) => { x.music.fadeOut = v; })} />
      <a className="btn small" href={window.location.hash.replace(/\/edit$/, '/music')}>음악 교체·비트 재정렬 →</a>
    </div>
  );
}

function NarrInspector({ tl, updateTl, selection, setSelection }) {
  const i = tl.narration?.segments?.findIndex((x) => x.id === selection.id);
  const s = tl.narration?.segments?.[i];
  if (!s) return null;
  return (
    <div className="inspector">
      <Head title="내레이션" onBack={() => setSelection({ type: 'global' })} />
      <textarea rows={3} value={s.text} onChange={(e) => updateTl((x) => { x.narration.segments[i].text = e.target.value; })} />
      <div className="grid2">
        <label className="field"><span className="field-label">시작(초)</span><input type="number" step={0.1} value={s.start} onChange={(e) => updateTl((x) => { x.narration.segments[i].start = Number(e.target.value); })} /></label>
        <label className="field"><span className="field-label">길이(초) → 속도 자동</span><input type="number" step={0.1} min={0.4} value={+narrShownDuration(s).toFixed(2)} onChange={(e) => { const v = Number(e.target.value); if (!(v >= 0.4)) return; updateTl((x) => { const g = x.narration.segments[i]; g.speed = +narrSpeedFor(x.narration, g, v).toFixed(2); g.targetDuration = v; g.speedSet = true; g.autoRegen = true; }); }} /></label>
      </div>
      <SegSpeed s={s} i={i} updateTl={updateTl} />
      <p className="small muted">{s.file && !narrNeedsAudio(tl.narration, s) ? `${s.duration?.toFixed(1)}초 음성 생성됨` : s.autoRegen ? '바뀐 속도·길이로 음성을 자동으로 다시 만들어요 (Google TTS 키 필요)' : '음성 미생성 — 🎙️ 내레이션 탭에서 생성'}</p>
      <p className="hint">타임라인에서 내레이션 오른쪽 끝을 끌어도 길이에 맞춰 속도가 바뀌어요.</p>
    </div>
  );
}

/** 장면 길이만큼 쓸 시작 지점: 구간의 가장 선명한 순간이 가운데 오게 (서버 videoShots.trimForShot과 같은 계산) */
function trimForShot(shot, dur, speed = 1, videoDuration = Infinity) {
  const need = dur * speed;
  let t = shot.bestT - need / 2;
  t = Math.min(t, shot.end - need);
  t = Math.max(t, shot.start);
  t = Math.min(t, Math.max(0, videoDuration - need));
  return +Math.max(0, t).toFixed(3);
}

/** 다음 실제 컷(다른 장면) 시작 시각 — 그 전까지만 써야 다른 장면이 안 섞임 (서버 videoShots.shotLimit과 같은 계산) */
function shotLimit(m, shotId) {
  const shots = m?.shots || [];
  const i = shots.findIndex((x) => x.id === shotId);
  if (i < 0) return m?.duration || Infinity;
  for (let k = i + 1; k < shots.length; k++) if (shots[k].cut) return shots[k].start;
  return m.duration || shots[shots.length - 1].end;
}
/** 장면이 컷까지 남은 길이보다 길면 살짝 느리게(최대 0.5배) */
function fitSpeedToShot(m, shot, dur, speed = 1) {
  const room = shotLimit(m, shot.id) - shot.start;
  return dur * speed > room ? +Math.max(0.5, room / dur).toFixed(3) : speed;
}

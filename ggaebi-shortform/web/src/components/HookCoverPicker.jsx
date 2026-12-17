import React, { useEffect, useRef, useState } from 'react';
import { api, fileUrl } from '../api.js';
import { CoverDesignGallery } from './DesignGallery.jsx';
import { COVER_DESIGNS, coverDesignForStyle, applyCover } from '@shared/cover.js';
import { Badge, JobProgress, useJob, Slider } from './common.jsx';
import Player from '../player/Player.jsx';
import { wrapLines } from './CaptionList.jsx';
import { go } from '../App.jsx';
import VoicePicker from './VoicePicker.jsx';
import BackgroundNotice from './BackgroundNotice.jsx';
import { notifyWhenDone } from '../push.js';

/** 렌더링 전에 후킹 문구(= 썸네일 커버 문구)와 썸네일 사진을 직접 고르는 화면 */
export default function HookCoverPicker({ project, tl, updateTl, catalog, tracks, sfxList, toast, reload }) {
  const playerRef = useRef(null);
  const { job, run, cancel } = useJob();
  const [custom, setCustom] = useState('');
  const c = tl.cover || { enabled: false };
  const hooks = project.plan?.hooks || [];
  const aiHookIdx = project.plan?.chosenHook ?? 0;
  const aiCoverId = project.plan?.cover?.mediaId;
  const hookCap = tl.captions.find((x) => x.isHook);
  const b = project.blog || {};
  const regionShort = b.region ? String(b.region).split(' ').slice(-1)[0] : null;

  // 썸네일 후보: AI 추천 → 후킹 점수 높은 순
  const score = (m) => (m.ai?.hookScore ?? m.metrics?.hookScore ?? 0.5) * 0.7 + (m.ai?.appeal ?? m.metrics?.appeal ?? 0.5) * 0.3;
  const candidates = project.media
    .filter((m) => !m.excluded && !m.flags?.blurry && !m.flags?.exactDuplicateOf)
    .sort((a, b2) => (b2.id === aiCoverId) - (a.id === aiCoverId) || score(b2) - score(a))
    .slice(0, 10);

  useEffect(() => { playerRef.current?.seek(Math.min(0.3, (c.duration || 1) / 2)); }, [c.mediaId, c.title, c.design, c.trimIn]); // eslint-disable-line

  const setCover = (patch) => updateTl((x) => {
    const base = x.cover?.mediaId ? x.cover : {
      mediaId: candidates[0]?.id, title: hooks[aiHookIdx]?.text || b.placeName || '', sub: [b.placeName, regionShort].filter(Boolean).join(' · ') || null,
      design: coverDesignForStyle(x.styleId), duration: 1, reason: 'AI 추천', by: 'user',
    };
    x.cover = { ...base, enabled: true, ...patch };
    // 첫 장면 후킹 자막이 커버 문구와 같아지면 다른 후보로 바꿔 반복 방지
    const hc = x.captions.find((k) => k.isHook);
    const norm = (t) => String(t || '').replace(/\s/g, '');
    if (hc && patch.title && norm(hc.lines.join('')) === norm(patch.title)) {
      const alt = hooks.map((h) => h.text).find((t) => norm(t) !== norm(patch.title));
      if (alt) hc.lines = wrapLines(alt);
    }
    return applyCover(x, project.media.find((m) => m.id === x.cover.mediaId));
  });
  const setHookCaption = (text) => updateTl((x) => {
    const hc = x.captions.find((k) => k.isHook);
    if (hc) hc.lines = wrapLines(text);
  });

  const writeScript = async () => {
    try {
      const p = await api.post(`/api/projects/${project.id}/narration/script`, { timeline: tl });
      updateTl(() => p.timeline);
      toast('AI가 내레이션 대본을 썼어요');
    } catch (e) { toast(e.message, 'err'); }
  };
  const finish = async (startPromise) => {
    try {
      await run(startPromise);
      await reload();
      toast('영상이 완성됐어요! 🎉');
      go(`p/${project.id}/result`);
    } catch (e) { if (!e.cancelled) toast(e.message, 'err'); }
  };
  const render = async () => {
    // 알림 허용 창은 버튼을 누른 바로 그 순간에 띄워야 해요 (아이폰)
    const pushP = notifyWhenDone(project.id);
    try {
      await api.put(`/api/projects/${project.id}/timeline`, { timeline: tl });
    } catch (e) { toast(e.message, 'err'); return; }
    pushP.then((ok) => ok && toast('🔔 다 되면 알림 보내 드릴게요. 다른 앱 써도 돼요!'));
    await finish(api.post(`/api/projects/${project.id}/render`, { variant: 'full' }));
  };
  // 앱을 다시 열었을 때 렌더링이 아직 진행 중이면 진행 상황을 이어서 보여줌
  useEffect(() => {
    let off = false;
    api.get(`/api/projects/${project.id}/jobs`).then((jobs) => {
      const j = jobs.filter((x) => x.type === 'render' && x.status === 'running').sort((a, b) => b.startedAt - a.startedAt)[0];
      if (j && !off) finish(Promise.resolve(j));
    }).catch(() => {});
    return () => { off = true; };
  }, [project.id]); // eslint-disable-line

  const selected = project.media.find((m) => m.id === c.mediaId);
  return (
    <div className="pick-layout">
      <div className="pick-player">
        <Player ref={playerRef} project={project} timeline={tl} catalog={catalog} tracks={tracks} sfxList={sfxList} compact />
        <p className="hint center">영상 첫 화면 = 썸네일이에요. 바꾸면 바로 반영돼요.</p>
      </div>
      <div className="stack">
        <section className="card">
          <h2>① 후킹 문구 고르기 <span className="small muted">— 썸네일(커버)에 크게 들어가요</span></h2>
          <div className="hook-list">
            {hooks.map((h, i) => (
              <label key={i} className={`hook ${c.enabled && c.title === h.text ? 'on' : ''}`}>
                <input type="radio" name="pickhook" checked={!!c.enabled && c.title === h.text} onChange={() => setCover({ title: h.text })} />
                <div>
                  <b>{h.text}</b> {i === aiHookIdx && <Badge kind="ai">AI 추천</Badge>}
                  <div className="small muted">{h.reason}{h.basis ? ` · 근거: ${h.basis}` : ''}</div>
                </div>
              </label>
            ))}
          </div>
          <div className="row gap-s">
            <input className="grow" placeholder="직접 쓰기 (6~16자 권장)" value={custom} onChange={(e) => setCustom(e.target.value)} />
            <button className="btn" disabled={!custom.trim()} onClick={() => setCover({ title: custom.trim() })}>이 문구로</button>
          </div>
          <label className="field">
            <span className="field-label">썸네일 보조 문구 (매장명·지역)</span>
            <input value={c.sub || ''} onChange={(e) => setCover({ sub: e.target.value || null })} />
          </label>
          <div className="field-label">썸네일 디자인 ({Object.keys(COVER_DESIGNS).length}가지 · 지금 고른 사진·문구로 미리 그려져요)</div>
          <CoverDesignGallery project={project} tl={tl} catalog={catalog} onPick={(k) => setCover({ design: k, position: undefined })} />
        </section>

        <section className="card">
          <h2>② 썸네일 사진·영상 고르기</h2>
          <div className="pick-grid">
            {candidates.map((m) => (
              <button key={m.id} className={`pick-card ${c.mediaId === m.id ? 'on' : ''}`} onClick={() => setCover({ mediaId: m.id, focus: undefined, trimIn: 0, reason: m.id === aiCoverId ? project.plan?.cover?.reason : '직접 고른 사진', by: m.id === aiCoverId ? 'claude' : 'user' })}>
                <img src={fileUrl(project.id, m.thumbFile)} alt="" />
                {m.kind === 'video' && <span className="vid-badge">▶ 영상</span>}
                {m.id === aiCoverId && <span className="ai-pick">AI 추천</span>}
                <span className="small">{m.ai?.description || m.manualCategory || m.ai?.category || m.ruleCategory || ''}</span>
              </button>
            ))}
          </div>
          {selected?.kind === 'video' && (
            <Slider label="썸네일로 쓸 영상 구간 (시작 지점)" value={c.trimIn || 0} min={0} max={Math.max(0, (selected.duration || 1) - (c.duration || 1))} step={0.05} fmt={(v) => `${v.toFixed(2)}초`} onChange={(v) => setCover({ trimIn: v })} />
          )}
          {c.reason && <p className="small">💡 {c.reason}</p>}
          <Slider label="썸네일(커버) 길이" value={c.duration || 1} min={0.5} max={3} step={0.05} fmt={(v) => `${v.toFixed(2)}초`} onChange={(v) => setCover({ duration: v })} />
          <label className="check small"><input type="checkbox" checked={!!c.enabled} onChange={(e) => (e.target.checked ? setCover({}) : updateTl((x) => { x.cover = { ...x.cover, enabled: false }; return applyCover(x, null); }))} /> 영상 첫 장면에 썸네일 커버 넣기</label>
        </section>

        {hookCap && (
          <section className="card">
            <h2>③ 커버 다음 첫 장면 자막</h2>
            <p className="small muted">썸네일 문구와 겹치지 않게 다른 문구를 쓰는 게 좋아요.</p>
            <div className="chips">
              {hooks.filter((h) => h.text !== c.title).map((h) => <button key={h.text} className={`btn chip ${hookCap.lines.join(' ') === wrapLines(h.text).join(' ') ? 'on' : ''}`} onClick={() => setHookCaption(h.text)}>{h.text}</button>)}
            </div>
            <textarea rows={2} value={hookCap.lines.join('\n')} onChange={(e) => updateTl((x) => { const hc = x.captions.find((k) => k.isHook); hc.lines = e.target.value.split('\n').slice(0, 2); })} />
          </section>
        )}

        <section className="card">
          <div className="row space-between wrap gap-s">
            <h2>④ 🎙️ 내레이션</h2>
            <label className="switch"><input type="checkbox" checked={!!tl.narration?.enabled} onChange={(e) => (e.target.checked && !tl.narration?.segments?.length ? writeScript() : updateTl((x) => { x.narration = { ...(x.narration || {}), enabled: e.target.checked }; }))} /><span>{tl.narration?.enabled ? '켜짐' : '꺼짐'}</span></label>
          </div>
          {tl.narration?.enabled && (
            <>
              <VoicePicker value={tl.narration.voice || 'natural-female'} onChange={(v) => updateTl((x) => { x.narration.voice = v; })} catalog={catalog} compact />
              <p className="hint">대본 {tl.narration.segments?.length || 0}문장 — 고치려면 <a href={`#/p/${project.id}/narration`}>🎙️ 내레이션 탭</a>. 음성은 [이대로 영상 만들기]를 누르면 고른 목소리로 자동으로 만들어져요.</p>
            </>
          )}
        </section>

        <section className="card generate">
          <button className="btn primary huge" disabled={job?.status === 'running'} onClick={render}>✅ 이대로 영상 만들기</button>
          <p className="hint">장면·자막을 더 고치고 싶으면 <a href={`#/p/${project.id}/captions`}>자막</a> · <a href={`#/p/${project.id}/edit`}>영상 편집</a> 탭에서 바꾼 뒤 렌더링해도 돼요.</p>
          <JobProgress job={job} onCancel={cancel} />
          <BackgroundNotice what="영상 만들기" />
        </section>
      </div>
    </div>
  );
}

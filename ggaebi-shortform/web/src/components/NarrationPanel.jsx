import React, { useState } from 'react';
import { api, waitJob, fileUrl, fmtTime } from '../api.js';
import { useApp } from '../App.jsx';
import { Slider, JobProgress, Badge } from './common.jsx';
import VoicePicker from './VoicePicker.jsx';
import { narrNeedsAudio, narrShownDuration } from '@shared/timeline.js';

/** 문장 속도를 직접 바꿈 (길이 맞춤은 해제) → 음성은 자동으로 다시 만들어짐 */
export function setNarrSpeed(x, i, v) {
  const s = x.narration.segments[i];
  s.speed = v; s.speedSet = true; s.autoRegen = true;
  delete s.targetDuration;
}

/** 문장 속도 조절 줄 (내레이션 탭·인스펙터에서 같이 씀) */
export function SegSpeed({ s, i, updateTl }) {
  return (
    <div className="seg-speed">
      <Slider label="이 문장 속도" value={s.speed || 1} min={0.5} max={2} step={0.05} fmt={(v) => `${v.toFixed(2)}x`} onChange={(v) => updateTl((x) => setNarrSpeed(x, i, v))} />
      {s.targetDuration && s.fitShort && s.fitUsed === s.targetDuration ? <div className="hint warn">말하기 속도를 최대로 바꿔도 {s.duration?.toFixed(1)}초까지만 맞출 수 있었어요. 문장을 늘리거나 줄여 보세요.</div> : null}
      {s.targetDuration ? (
        <div className="small">⏱ 길이 맞춤 {s.targetDuration.toFixed(1)}초 (타임라인에서 정한 길이에 속도를 자동으로 맞춰요) <button className="btn tiny ghost" onClick={() => updateTl((x) => { const g = x.narration.segments[i]; delete g.targetDuration; g.speed = 1; g.speedSet = false; g.autoRegen = true; })}>해제</button></div>
      ) : null}
    </div>
  );
}

/** AI 내레이션: 켜기 → AI가 대본 작성 → 여성 목소리 선택 → 음성 생성 (렌더링할 때 안 만든 문장은 자동 생성) */
export default function NarrationPanel({ project, tl, updateTl, catalog, toast, seek }) {
  const { status } = useApp();
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const n = tl.narration || { enabled: false, segments: [] };
  const segs = n.segments || [];
  const chars = segs.reduce((a, s) => a + (s.text || '').length, 0);
  const configured = status?.ai?.tts;
  const stale = segs.filter((s) => narrNeedsAudio(n, s)).length;

  const writeScript = async () => {
    setBusy(true);
    try {
      const p = await api.post(`/api/projects/${project.id}/narration/script`, { timeline: tl, voice: n.voice });
      updateTl(() => p.timeline);
      toast(p.timeline.narration.scriptBy === 'claude' ? 'AI가 내레이션 대본을 썼어요' : '자막 문장으로 대본을 만들었어요 (AI 미연결)');
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const toggle = async (on) => {
    if (!on) return updateTl((x) => { x.narration = { ...(x.narration || {}), enabled: false }; });
    if (segs.length) return updateTl((x) => { x.narration = { ...x.narration, enabled: true }; });
    await writeScript();
  };
  const generate = async (segmentIds) => {
    try {
      await api.put(`/api/projects/${project.id}/timeline`, { timeline: tl });
      const j = await api.post(`/api/projects/${project.id}/narration/generate`, { segmentIds });
      setJob(j);
      const done = await waitJob(j.id, setJob);
      const p = await api.get(`/api/projects/${project.id}`);
      updateTl(() => p.timeline, { history: false });
      toast(done?.result?.retimed ? `내레이션이 겹치지 않게 영상 길이를 ${done.result.before.toFixed(1)}초 → ${done.result.after.toFixed(1)}초로 맞췄어요 🎙️` : '내레이션 음성을 만들었어요 🎙️ 미리보기에서 들어보세요');
    } catch (e) { toast(e.message, 'err'); }
  };

  return (
    <section className="card">
      <div className="row space-between wrap gap-s">
        <h2>🎙️ AI 내레이션 {n.enabled && n.scriptBy && <Badge kind={n.scriptBy === 'claude' ? 'ai' : 'rule'}>{n.scriptBy === 'claude' ? 'AI 대본' : '자막 문장'}</Badge>}</h2>
        <label className="switch"><input type="checkbox" checked={!!n.enabled} disabled={busy} onChange={(e) => toggle(e.target.checked)} /><span>{n.enabled ? '켜짐' : '꺼짐'}</span></label>
      </div>
      <p className="small muted">켜면 AI가 장면마다 말하듯 자연스러운 대본을 쓰고, 고른 여성 목소리로 읽어 영상에 넣어요. 내레이션이 나오는 동안 배경음악은 자동으로 작아져요.</p>
      {!configured && (
        <div className="alert small">음성을 만들려면 <b>Google Cloud Text-to-Speech API 키</b>가 필요해요 → <a href="#/settings">⚙️ 환경 설정</a>에서 입력. 대본은 키 없이도 미리 써 둘 수 있어요.</div>
      )}
      {busy && <p className="small">대본 쓰는 중…</p>}
      {n.enabled && (
        <>
          <div className="field">
            <span className="field-label">목소리 (여성)</span>
            <VoicePicker value={n.voice} onChange={(v) => updateTl((x) => { x.narration.voice = v; })} catalog={catalog} />
          </div>
          <div className="grid2">
            <Slider label="전체 말하기 속도" value={n.rate ?? 1} min={0.7} max={1.4} step={0.05} fmt={(v) => `${v.toFixed(2)}x`} onChange={(v) => updateTl((x) => { x.narration.rate = v; })} />
            <Slider label="내레이션 음량" value={n.volume ?? 1} min={0} max={2} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateTl((x) => { x.narration.volume = v; })} />
            <Slider label="내레이션 중 배경음악 음량" value={n.duckLevel ?? 0.3} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateTl((x) => { x.narration.duckLevel = v; })} />
          </div>
          {segs.length > 0 && !segs.some((x) => x.captionId) && segs.length > tl.captions.filter((c) => !c.isCover && !c.isOutro).length + 1 && (
            <div className="alert small">예전 방식(사진마다 한 문장) 대본이라 문장이 많아서 겹치거나 영상이 길어질 수 있어요. <b>[✍️ AI로 대본 다시 쓰기]</b>를 누르면 자막 묶음마다 한 문장으로 바뀌어요.</div>
          )}
          <div className="row space-between wrap gap-s">
            <div className="field-label">대본 ({segs.length}문장 · {chars}자)</div>
            <button className="btn small" disabled={busy} onClick={writeScript}>✍️ AI로 대본 다시 쓰기</button>
          </div>
          {segs.map((s, i) => (
            <div key={s.id} className="cap-item">
              <div className="row gap-xs small wrap">
                <span>#{i + 1}</span>
                {seek && <button className="btn tiny" onClick={() => seek(s.start)}>▶ {fmtTime(s.start)}</button>}
                <label>시작 <input type="number" step={0.1} value={s.start} style={{ width: 70 }} onChange={(e) => updateTl((x) => { x.narration.segments[i].start = Number(e.target.value); })} /></label>
                {s.file && !narrNeedsAudio(n, s) ? <span className="muted">{s.duration?.toFixed(1)}초 ✓</span> : s.autoRegen && configured ? <span className="muted">🔄 바뀐 속도로 다시 만드는 중…</span> : <span className="muted">{s.file ? '바뀜 — 다시 만들기 필요' : '음성 만들기 전'}</span>}
                {s.file && <audio src={fileUrl(project.id, s.file)} controls style={{ height: 28 }} />}
                <button className="btn tiny" disabled={!configured} onClick={() => generate([s.id])}>이 문장만 다시 만들기</button>
                <button className="btn tiny ghost danger" onClick={() => updateTl((x) => { x.narration.segments.splice(i, 1); })}>삭제</button>
              </div>
              <textarea rows={2} value={s.text} onChange={(e) => updateTl((x) => { x.narration.segments[i].text = e.target.value; })} />
              <SegSpeed s={s} i={i} updateTl={updateTl} />
              {s.tooLong && <div className="hint">이 문장이 길어서 음성을 만들 때 장면을 조금 늘려 다 들리게 맞춰요.</div>}
            </div>
          ))}
          <div className="small muted">예상 비용 약 ${((chars / 1e6) * 16).toFixed(4)} (Google 월 무료 사용량 안이면 무료)</div>
          <div className="row gap-s wrap">
            <button className="btn primary" disabled={!configured || !segs.length} onClick={() => generate(null)}>🎙️ 음성 만들기{stale ? ` (${stale}문장)` : ''}</button>
            <span className="hint">음성을 안 만들어도, 렌더링할 때 아직 안 만든 문장은 자동으로 만들어져요.</span>
          </div>
          <JobProgress job={job} />
        </>
      )}
    </section>
  );
}

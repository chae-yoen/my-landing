import React, { useState } from 'react';
import { api, waitJob, fileUrl, fmtTime } from '../api.js';
import { useApp } from '../App.jsx';
import { Slider, JobProgress, Badge } from './common.jsx';
import VoicePicker from './VoicePicker.jsx';

/** AI 내레이션: 켜기 → AI가 대본 작성 → 여성 목소리 선택 → 음성 생성 (렌더링할 때 안 만든 문장은 자동 생성) */
export default function NarrationPanel({ project, tl, updateTl, catalog, toast, seek }) {
  const { status } = useApp();
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const n = tl.narration || { enabled: false, segments: [] };
  const segs = n.segments || [];
  const chars = segs.reduce((a, s) => a + (s.text || '').length, 0);
  const configured = status?.ai?.tts;
  const stale = segs.filter((s) => !s.file || s.voiceUsed !== n.voice || s.textUsed !== s.text || (s.rateUsed ?? 1) !== (n.rate || 1)).length;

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
      await waitJob(j.id, setJob);
      const p = await api.get(`/api/projects/${project.id}`);
      updateTl(() => p.timeline, { history: false });
      toast('내레이션 음성을 만들었어요 🎙️ 미리보기에서 들어보세요');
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
            <Slider label="말하기 속도" value={n.rate ?? 1} min={0.7} max={1.4} step={0.05} fmt={(v) => `${v.toFixed(2)}x`} onChange={(v) => updateTl((x) => { x.narration.rate = v; })} />
            <Slider label="내레이션 음량" value={n.volume ?? 1} min={0} max={2} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateTl((x) => { x.narration.volume = v; })} />
            <Slider label="내레이션 중 배경음악 음량" value={n.duckLevel ?? 0.3} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateTl((x) => { x.narration.duckLevel = v; })} />
          </div>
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
                {s.file && s.textUsed === s.text && s.voiceUsed === n.voice ? <span className="muted">{s.duration?.toFixed(1)}초 ✓</span> : <span className="muted">음성 만들기 전</span>}
                {s.file && <audio src={fileUrl(project.id, s.file)} controls style={{ height: 28 }} />}
                <button className="btn tiny" disabled={!configured} onClick={() => generate([s.id])}>이 문장만 다시 만들기</button>
                <button className="btn tiny ghost danger" onClick={() => updateTl((x) => { x.narration.segments.splice(i, 1); })}>삭제</button>
              </div>
              <textarea rows={2} value={s.text} onChange={(e) => updateTl((x) => { x.narration.segments[i].text = e.target.value; })} />
              {s.tooLong && <div className="hint warn">말이 조금 길어서 다음 문장과 겹칠 수 있어요. 문장을 줄여 주세요.</div>}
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

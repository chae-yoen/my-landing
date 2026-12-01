import React, { useState } from 'react';
import { api, waitJob, fileUrl } from '../api.js';
import { useApp } from '../App.jsx';
import { Slider, JobProgress } from './common.jsx';
import { layoutScenes } from '@shared/timeline.js';

export default function NarrationPanel({ project, tl, updateTl, catalog, toast }) {
  const { status } = useApp();
  const [job, setJob] = useState(null);
  const n = tl.narration || { enabled: false, segments: [] };
  const chars = n.segments.reduce((a, s) => a + (s.text || '').length, 0);
  const configured = status?.ai?.tts;

  const generate = async (segmentIds) => {
    try {
      await api.put(`/api/projects/${project.id}/timeline`, { timeline: tl });
      const j = await api.post(`/api/projects/${project.id}/narration/generate`, { segmentIds });
      setJob(j);
      await waitJob(j.id, setJob);
      const p = await api.get(`/api/projects/${project.id}`);
      updateTl(() => p.timeline, { history: false });
      toast('내레이션을 만들었어요');
    } catch (e) { toast(e.message, 'err'); }
  };
  const addForScenes = () => updateTl((x) => {
    const layout = layoutScenes(x.scenes);
    x.narration = { ...(x.narration || {}), enabled: true, voice: x.narration?.voice || 'natural-female', rate: 1, volume: 1, duckLevel: 0.3, segments: x.narration?.segments?.length ? x.narration.segments : [] };
    if (!x.narration.segments.length) {
      x.scenes.forEach((s, i) => {
        const cap = x.captions.find((c) => c.sceneId === s.id && !c.isCover && !c.isOutro);
        if (cap) x.narration.segments.push({ id: `nr_${Math.random().toString(36).slice(2, 8)}`, sceneId: s.id, text: cap.lines.join(' '), start: +(layout.items[i].start + 0.2).toFixed(3), duration: 0, file: null });
      });
    }
  });

  return (
    <section className="card">
      <h2>AI 내레이션 <span className="small muted">(선택)</span></h2>
      {!configured && <div className="alert small">Google Cloud Text-to-Speech API 키가 필요해요 (환경 설정). 키가 없으면 내레이션 없이 제작돼요.</div>}
      <label className="check"><input type="checkbox" checked={!!n.enabled} onChange={(e) => (e.target.checked ? addForScenes() : updateTl((x) => { x.narration = { ...x.narration, enabled: false }; }))} /> 내레이션 사용</label>
      {n.enabled && (
        <>
          <label className="field">
            <span className="field-label">목소리</span>
            <select value={n.voice} onChange={(e) => updateTl((x) => { x.narration.voice = e.target.value; })}>
              {(catalog?.voices?.styles || []).map((v) => <option key={v.id} value={v.id} disabled={catalog?.voices?.configured && !v.available}>{v.label} — {v.voice}{catalog?.voices?.configured && !v.available ? ' (계정에서 사용 불가)' : ''}</option>)}
            </select>
            <span className="hint">Google의 실제 한국어 음성(Neural2/WaveNet)만 제공해요. 키가 있으면 계정에서 사용 가능한지 확인해요.</span>
          </label>
          <Slider label="말하기 속도" value={n.rate ?? 1} min={0.7} max={1.4} step={0.05} fmt={(v) => `${v.toFixed(2)}x`} onChange={(v) => updateTl((x) => { x.narration.rate = v; })} />
          <Slider label="내레이션 음량" value={n.volume ?? 1} min={0} max={2} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateTl((x) => { x.narration.volume = v; })} />
          <Slider label="내레이션 중 배경음악 음량" value={n.duckLevel ?? 0.3} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateTl((x) => { x.narration.duckLevel = v; })} />
          {n.segments.map((s, i) => (
            <div key={s.id} className="cap-item">
              <div className="row gap-xs small">
                <span>#{i + 1}</span>
                <label>시작 <input type="number" step={0.1} value={s.start} style={{ width: 70 }} onChange={(e) => updateTl((x) => { x.narration.segments[i].start = Number(e.target.value); })} /></label>
                {s.file ? <span className="muted">{s.duration?.toFixed(1)}초 생성됨</span> : <span className="muted">음성 없음</span>}
                {s.file && <audio src={fileUrl(project.id, s.file)} controls style={{ height: 28 }} />}
                <button className="btn tiny" disabled={!configured} onClick={() => generate([s.id])}>이 문장만 다시 생성</button>
                <button className="btn tiny ghost danger" onClick={() => updateTl((x) => { x.narration.segments.splice(i, 1); })}>삭제</button>
              </div>
              <textarea rows={2} value={s.text} onChange={(e) => updateTl((x) => { x.narration.segments[i].text = e.target.value; x.narration.segments[i].file = null; })} />
            </div>
          ))}
          <div className="small muted">총 {chars}자 · 예상 비용 약 ${((chars / 1e6) * 16).toFixed(4)} (Google 월 무료 사용량 안이면 무료)</div>
          <button className="btn primary small" disabled={!configured || !n.segments.length} onClick={() => generate(null)}>🎙️ 전체 내레이션 생성</button>
          <JobProgress job={job} />
        </>
      )}
    </section>
  );
}

import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Modal, Slider } from './common.jsx';
import { useApp } from '../App.jsx';
import { estimateSpeechSec } from '@shared/timeline.js';

const QUICK = [15, 20, 30, 45, 60];

/**
 * ⏱️ 영상 전체 길이 바꾸기
 * - 편집 그대로 길이만: 자막·음악·효과는 두고 장면 길이만 비율대로 (실행 취소 가능)
 * - 이 길이로 다시 만들기: 이 길이에 맞춰 AI가 장면·자막을 처음부터 다시 기획
 */
export default function DurationModal({ open, onClose, project, tl, updateTl, runPlan, toast }) {
  const [target, setTarget] = useState(30);
  const [busy, setBusy] = useState(false);
  const { catalog } = useApp();
  useEffect(() => { if (open && tl) setTarget(Math.round(tl.total)); }, [open]); // eslint-disable-line
  if (!open || !tl) return null;

  const body = tl.scenes.filter((s) => !s.isCover && !s.isOutro);
  const fixed = tl.scenes.filter((s) => s.isCover || s.isOutro).reduce((a, s) => a + s.duration, 0);
  const avg = (target - fixed) / Math.max(1, body.length);
  // 서버(retimeTimeline)와 같은 최소 장면 길이
  const minScene = catalog?.videoStyles?.find((v) => v.id === tl.styleId)?.minScene || 1.2;
  const willDrop = avg < Math.max(0.8, minScene * 0.75);
  const n = tl.narration;
  const narrMin = n?.enabled ? fixed + (n.segments || []).filter((s) => s.text).reduce((a, s) => a + (s.file && s.textUsed === s.text ? s.duration : estimateSpeechSec(s.text, (n.rate || 1) * (s.speed || 1))) + 0.3, 0) : 0;
  const diff = target - tl.total;

  const fit = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/api/projects/${project.id}/timeline/retime`, { timeline: tl, total: target });
      updateTl(() => r.timeline);
      const x = r.report;
      const extra = [
        x.dropped.length ? `덜 중요한 장면 ${x.dropped.length}개를 뺐어요` : null,
        x.narrationMin ? `내레이션이 다 들리게 ${x.after.toFixed(1)}초로 맞췄어요` : null,
        x.short && !x.narrationMin ? '동영상은 원본보다 길게 못 늘려서 조금 짧아요' : null,
      ].filter(Boolean).join(', ');
      toast(`⏱️ ${x.before.toFixed(1)}초 → ${x.after.toFixed(1)}초${extra ? ` (${extra})` : ''}. 마음에 안 들면 ↶ 실행 취소!`);
      onClose();
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const replan = async () => {
    if (!confirm(`${target}초에 맞춰 장면·자막을 처음부터 다시 만들까요?\n지금까지 직접 고친 자막·편집은 새 기획으로 바뀌어요.`)) return;
    setBusy(true);
    try {
      await api.patch(`/api/projects/${project.id}`, { settings: { ...project.settings, duration: target } });
      onClose();
      await runPlan();
      toast(`${target}초로 다시 기획했어요! 확인하고 렌더링해 주세요 🎬`);
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={busy ? undefined : onClose} title="⏱️ 영상 전체 길이 바꾸기">
      <p className="small muted">지금 <b>{tl.total.toFixed(1)}초</b> · 장면 {body.length}개{fixed ? ` (커버·엔딩 ${fixed.toFixed(1)}초 포함)` : ''}</p>
      <div className="chips">
        {QUICK.map((v) => <button key={v} className={`btn chip ${target === v ? 'on' : ''}`} onClick={() => setTarget(v)}>{v}초</button>)}
      </div>
      <Slider label="원하는 길이" value={target} min={5} max={90} step={1} onChange={setTarget} fmt={(v) => `${v}초 (${diff >= 0 ? '+' : ''}${diff.toFixed(1)}초)`} />
      <div className="small">
        {willDrop ? <p>⚠️ 장면이 많아서 이 길이에 다 넣기엔 짧아요. <b>덜 중요한 장면부터 몇 개 빼서</b> 맞춰요(첫 장면·하이라이트·마지막 장면은 지켜요).</p>
          : <p>장면 하나당 평균 약 <b>{avg.toFixed(1)}초</b>가 돼요.</p>}
        {narrMin > target + 0.5 && <p>🎙️ 내레이션이 다 들리려면 최소 약 <b>{Math.ceil(narrMin)}초</b>가 필요해요. 더 짧게 하려면 '다시 만들기'를 쓰거나, 🎙️ 내레이션 탭에서 말하기 속도를 올리거나 문장을 줄여 주세요.</p>}
      </div>
      <div className="stack gap-s">
        <button className="btn primary" disabled={busy || Math.abs(diff) < 0.3} onClick={fit}>✂️ 편집 그대로 길이만 바꾸기</button>
        <p className="hint">자막·음악·효과·내레이션은 그대로 두고, 장면 길이를 비율대로 줄이거나 늘려요. 컷은 음악 박자에 다시 맞춰요. 바로 되고, ↶ 실행 취소도 돼요.</p>
        <button className="btn" disabled={busy || !project.blogRaw} onClick={replan}>🧠 이 길이로 처음부터 다시 만들기</button>
        <p className="hint">이 길이에 맞게 장면 수·사진 선택·자막을 AI가 새로 짜요(AI 비용이 조금 들어요). 많이 줄이거나 늘릴 때 더 자연스러워요.</p>
      </div>
    </Modal>
  );
}

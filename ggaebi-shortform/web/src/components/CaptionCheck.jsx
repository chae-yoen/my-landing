import React, { useState } from 'react';
import { api, fileUrl } from '../api.js';
import { useApp } from '../App.jsx';
import { Badge } from './common.jsx';

const VERDICT = { match: ['ok', '잘 맞아요'], partial: ['warn', '조금 어긋나요'], mismatch: ['bad', '사진과 안 맞아요'] };

/** 장면 사진과 자막이 맞는지 AI가 사진을 직접 보고 점검 → 고친 자막 제안 */
export default function CaptionCheck({ project, tl, updateTl, toast }) {
  const { status, reloadStatus } = useApp();
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(project.captionCheck?.results ? { results: project.captionCheck.results, fromPlan: true, applied: project.captionCheck.applied } : null);
  const consent = status?.settings?.allowPhotoUpload;
  const claude = status?.ai?.claude;
  const blind = project.plan?.generatedBy === 'claude' && project.plan?.sawPhotos === false;

  const enableConsent = async () => {
    if (!confirm('사진(긴 변 1024px 이하로 줄인 사본)을 Claude로 보내 AI가 사진 내용을 보고 자막을 맞추게 할까요?')) return false;
    await api.put('/api/settings', { allowPhotoUpload: true });
    await reloadStatus();
    toast('사진 외부 전송에 동의했어요');
    return true;
  };
  const check = async () => {
    if (!consent && !(await enableConsent())) return;
    setBusy(true);
    try {
      const r = await api.post(`/api/projects/${project.id}/captions/verify`, { timeline: tl });
      setRes(r);
      const bad = r.results.filter((x) => x.verdict !== 'match').length;
      toast(bad ? `${bad}개 장면의 자막이 사진과 어긋나요. 아래에서 고쳐 보세요.` : '모든 자막이 사진과 잘 맞아요 👍');
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const applyOne = (r) => updateTl((x) => {
    const cap = x.captions.find((c) => c.sceneId === r.sceneId && !c.isCover && !c.isOutro);
    if (!cap) return;
    cap.lines = r.fixedLines;
    cap.highlight = (r.fixedHighlight || []).filter((w) => r.fixedLines.join(' ').includes(w));
  });
  const applyAll = () => {
    const list = (res?.results || []).filter((r) => r.verdict !== 'match' && r.fixedLines?.length);
    updateTl((x) => {
      for (const r of list) {
        const cap = x.captions.find((c) => c.sceneId === r.sceneId && !c.isCover && !c.isOutro);
        if (cap) { cap.lines = r.fixedLines; cap.highlight = (r.fixedHighlight || []).filter((w) => r.fixedLines.join(' ').includes(w)); }
      }
    });
    toast(`${list.length}개 자막을 사진에 맞게 바꿨어요`);
  };

  return (
    <section className="card">
      <div className="row space-between wrap gap-s">
        <h2>🔍 자막·사진 맞춤 점검</h2>
        <div className="row gap-xs">
          <button className="btn primary small" disabled={busy || !claude} onClick={check}>{busy ? 'AI가 사진 보는 중…' : 'AI로 점검하기'}</button>
          {res?.results?.some((r) => r.verdict !== 'match' && r.fixedLines?.length) && <button className="btn small" onClick={applyAll}>안 맞는 자막 모두 고치기</button>}
        </div>
      </div>
      {!claude && <div className="alert small">Claude API 키가 없으면 AI가 사진을 볼 수 없어서, 자막이 사진과 안 맞을 수 있어요. [사진 분석] 탭에서 사진 분류를 직접 고치면 규칙 기반 자막도 더 잘 맞아요.</div>}
      {claude && !consent && (
        <div className="alert small">
          지금은 <b>'사진 외부 전송 동의'가 꺼져 있어서 AI가 사진을 못 보고</b> 자막을 썼어요. 자막이 사진과 안 맞는 가장 큰 원인이에요.
          <button className="btn tiny" onClick={enableConsent}>동의하고 AI가 사진 보게 하기</button>
        </div>
      )}
      {blind && consent && <div className="alert small">이 기획은 동의 전에 만들어져서 AI가 사진을 보지 못했어요. [영상 콘셉트] 탭에서 다시 기획하거나, 위 점검으로 고쳐 주세요.</div>}
      {res?.fromPlan && <p className="small muted">기획할 때 자동 점검 결과예요 — 어긋난 자막 {res.applied || 0}개는 이미 사진에 맞게 고쳤어요(후킹 문구는 그대로 둬요).</p>}
      {res?.results?.length > 0 && (
        <div className="check-list">
          {res.results.map((r) => {
            const s = tl.scenes.find((x) => x.id === r.sceneId);
            const m = project.media.find((x) => x.id === s?.mediaId);
            const cap = tl.captions.find((c) => c.sceneId === r.sceneId && !c.isCover && !c.isOutro);
            if (!s) return null;
            return (
              <div key={r.sceneId} className={`check-item ${r.verdict}`}>
                {m && <img src={fileUrl(project.id, m.thumbFile)} alt="" />}
                <div className="grow">
                  <div className="row gap-xs wrap"><b>{s.label}</b><Badge kind={VERDICT[r.verdict][0]}>{VERDICT[r.verdict][1]}</Badge>{r.applied && <Badge kind="ai">자동으로 고침</Badge>}</div>
                  <div className="small">📷 사진: {r.seen}</div>
                  <div className="small">💬 지금 자막: "{cap?.lines.join(' ')}"</div>
                  {r.verdict !== 'match' && <div className="small muted">{r.reason}</div>}
                  {r.verdict !== 'match' && r.fixedLines?.length > 0 && cap?.lines.join(' ') !== r.fixedLines.join(' ') && (
                    <button className="btn tiny" onClick={() => applyOne(r)}>→ "{r.fixedLines.join(' ')}"(으)로 바꾸기</button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

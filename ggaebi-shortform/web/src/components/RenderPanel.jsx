import React, { useEffect, useState } from 'react';
import { api, fileUrl, fmtBytes, fmtDate, fmtTime, useAsync } from '../api.js';
import { JobProgress, useJob, Badge } from './common.jsx';
import { go } from '../App.jsx';
import ShareRender from './ShareRender.jsx';
import BackgroundNotice from './BackgroundNotice.jsx';
import { notifyWhenDone } from '../push.js';

export function CapcutButtons({ project, onPackage, latest }) {
  const support = useAsync(() => api.get('/api/capcut/support'), []);
  const b = support.data?.buttons;
  return (
    <div className="capcut-buttons">
      <a className={`btn primary ${latest ? '' : 'disabled'}`} href={latest ? fileUrl(project.id, latest.file, true) : undefined} onClick={(e) => !latest && e.preventDefault()}>⬇️ 완성 영상 다운로드</a>
      <button className="btn" onClick={onPackage}>📦 캡컷 편집용 소스 다운로드</button>
      <a className="btn" href={b?.openWeb?.url || 'https://www.capcut.com/'} target="_blank" rel="noreferrer" title={b?.openWeb?.note}>✂️ 캡컷에서 열기 (웹)</a>
      <button className="btn" disabled title={b?.sendProject?.reason}>🚫 캡컷 프로젝트로 보내기</button>
      <p className="hint">{b?.openWeb?.note} '캡컷 프로젝트로 보내기'는 {b?.sendProject?.reason || '공식 API가 없어 비활성화했어요.'}</p>
    </div>
  );
}

export default function RenderPanel({ project, tl, catalog, toast, reload, result, openDuration }) {
  const [variant, setVariant] = useState('full');
  const [quality, setQuality] = useState('standard');
  const { job, run, cancel } = useJob();
  const [renders, setRenders] = useState(project.renders || []);
  useEffect(() => setRenders(project.renders || []), [project.renders]);
  const latest = renders.find((r) => r.variant === 'full' || r.variant === 'hq') || renders[0];

  const finish = async (startPromise) => {
    try {
      await run(startPromise);
      const p = await api.get(`/api/projects/${project.id}`);
      setRenders(p.renders);
      reload();
      toast('렌더링이 끝났어요 🎉');
    } catch (e) { if (!e.cancelled) toast(e.message, 'err'); }
  };
  const render = async () => {
    // 알림 허용 창은 버튼을 누른 바로 그 순간에 띄워야 해요 (아이폰)
    const pushP = notifyWhenDone(project.id);
    try {
      await api.put(`/api/projects/${project.id}/timeline`, { timeline: tl });
    } catch (e) { toast(e.message, 'err'); return; }
    pushP.then((ok) => ok && toast('🔔 다 되면 알림 보내 드릴게요. 다른 앱 써도 돼요!'));
    await finish(api.post(`/api/projects/${project.id}/render`, { variant, quality: variant === 'hq' ? 'high' : quality }));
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
  const del = async (r) => {
    if (!confirm('이 렌더링 파일을 삭제할까요?')) return;
    const p = await api.del(`/api/projects/${project.id}/renders/${r.id}`);
    setRenders(p.renders);
  };
  const markCapcut = async () => { await api.patch(`/api/projects/${project.id}`, { status: 'capcut' }); reload(); toast("상태를 '캡컷 추가 편집 예정'으로 바꿨어요"); };

  return (
    <div className="grid-side">
      <section className="card">
        {result && latest && <div className="done-banner">🎉 영상이 완성됐어요! 아래에서 확인하고 다운로드하세요.</div>}
        <h2>최종 렌더링</h2>
        <div className="chips">
          {Object.entries(catalog?.variants || {}).map(([k, v]) => <button key={k} className={`btn chip ${variant === k ? 'on' : ''}`} onClick={() => setVariant(k)}>{v}</button>)}
        </div>
        {variant !== 'hq' && (
          <div className="chips">
            <button className={`btn chip ${quality === 'draft' ? 'on' : ''}`} onClick={() => setQuality('draft')}>빠른 확인용</button>
            <button className={`btn chip ${quality === 'standard' ? 'on' : ''}`} onClick={() => setQuality('standard')}>표준 (업로드용)</button>
            <button className={`btn chip ${quality === 'high' ? 'on' : ''}`} onClick={() => setQuality('high')}>고화질 (느림)</button>
          </div>
        )}
        {openDuration && <p className="small">지금 영상 길이 <b>{tl.total.toFixed(1)}초</b> <button className="btn tiny" onClick={openDuration}>⏱️ 길이 바꾸기</button> <span className="muted">— 너무 길거나 짧으면 바꾸고 다시 렌더링하면 돼요</span></p>}
        <p className="small muted">1080×1920 · 30fps · H.264 + AAC · MP4 · 워터마크 없음. 바뀌지 않은 장면은 이전 결과를 재사용해서 더 빨라요.</p>
        <button className="btn primary big" disabled={job?.status === 'running'} onClick={render}>🎬 MP4 렌더링</button>
        <JobProgress job={job} onCancel={cancel} />
        <BackgroundNotice />
        <h3>렌더링 결과</h3>
        {!renders.length && <p className="muted small">아직 렌더링한 영상이 없어요.</p>}
        {renders.map((r) => (
          <div key={r.id} className="render-item">
            <video src={fileUrl(project.id, r.file)} controls playsInline preload="metadata" />
            <div className="grow">
              <b>{r.label}</b> {r === latest && <Badge kind="ok">최신</Badge>}
              <div className="small muted">{fmtDate(r.createdAt)} · {fmtTime(r.duration)} · {fmtBytes(r.size)} · {r.quality}</div>
              {r.coverPng && (
                <div className="row gap-xs cover-dl">
                  <img src={fileUrl(project.id, r.coverJpg || r.coverPng)} alt="커버" />
                  <span className="small">썸네일용 커버</span>
                  <a className="btn tiny" href={fileUrl(project.id, r.coverPng, true)}>PNG</a>
                  <a className="btn tiny" href={fileUrl(project.id, r.coverJpg, true)}>JPG</a>
                </div>
              )}
              <div className="row gap-xs">
                <a className="btn tiny" href={fileUrl(project.id, r.file, true)}>다운로드</a>
                <button className="btn tiny ghost danger" onClick={() => del(r)}>삭제</button>
              </div>
              <ShareRender project={project} render={r} />
            </div>
          </div>
        ))}
      </section>
      <div className="stack">
        <section className="card">
          <h2>캡컷에서 이어서 편집</h2>
          <CapcutButtons project={project} latest={latest} onPackage={() => go(`p/${project.id}/export`)} />
          <button className="btn small ghost" onClick={markCapcut}>상태: 캡컷 추가 편집 예정으로 표시</button>
        </section>
        <section className="card">
          <h2>다음 할 일</h2>
          <div className="stack">
            <a className="btn" href={`#/p/${project.id}/posts`}>📝 플랫폼별 게시글 보기</a>
            <a className="btn" href={`#/p/${project.id}/cover`}>🖼️ 커버 이미지 만들기</a>
            <a className="btn" href={`#/p/${project.id}/edit`}>✂️ 타임라인에서 수정하기</a>
            <LearnEdits project={project} toast={toast} />
          </div>
        </section>
      </div>
    </div>
  );
}

function LearnEdits({ project, toast }) {
  const [res, setRes] = useState(null);
  const learn = async () => {
    const r = await api.post(`/api/projects/${project.id}/learn-edits`, {});
    setRes(r);
  };
  return (
    <div>
      <button className="btn ghost" onClick={learn}>🧠 내가 수정한 편집 습관 분석하기</button>
      {res && (
        <div className="alert small">
          {res.proposal.reasons.map((r) => <div key={r}>• {r}</div>)}
          {res.saved ? <div>제안을 저장했어요. <a href="#/styles">영상 스타일 관리</a>에서 승인하면 다음 영상부터 적용돼요.</div> : <div>저장할 규칙이 없어요.</div>}
        </div>
      )}
    </div>
  );
}

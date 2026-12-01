import React, { useState } from 'react';
import { api, upload, waitJob, useAsync, fmtDate } from '../api.js';
import { useApp } from '../App.jsx';
import { JobProgress, Badge, Dropzone } from '../components/common.jsx';

export default function StyleManager() {
  const { catalog, toast, status } = useApp();
  const styles = useAsync(() => api.get('/api/styles'), []);
  const [job, setJob] = useState(null);
  const [name, setName] = useState('');

  const onRef = async (files) => {
    try {
      const j = await upload('/api/styles/reference', files.slice(0, 1), { name }, null, 'file');
      setJob(j);
      await waitJob(j.id, setJob);
      styles.reload();
      toast('참고 영상 분석이 끝났어요. 아래에서 확인하고 승인해 주세요.');
    } catch (e) { toast(e.message, 'err'); }
  };
  const approve = async (l) => { await api.post(`/api/styles/learned/${l.id}/approve`, { activate: true }); styles.reload(); toast('스타일 규칙을 승인했어요. 다음 영상부터 적용돼요.'); };
  const remove = async (l) => { if (!confirm('이 스타일을 삭제할까요?')) return; await api.del(`/api/styles/learned/${l.id}`); styles.reload(); };
  const activate = async (id) => { await api.post('/api/styles/active', { id }); styles.reload(); };
  const d = styles.data;

  return (
    <div className="page">
      <div className="hero"><h1>영상 스타일 관리</h1><p>기본 영상 스타일과, 내 영상에서 배운 편집 스타일을 관리해요.</p></div>
      <section className="card">
        <h2>기본 영상 스타일</h2>
        <div className="style-grid">
          {(catalog?.videoStyles || []).map((s, i) => (
            <div key={s.id} className="style-card">
              <b>{'①②③④⑤⑥⑦'[i]} {s.label}</b>
              <p className="small">{s.desc}</p>
              <div className="small muted">평균 장면 {s.avgScene}초 · 자막 {d?.videoStyles?.[s.id] ? catalog.subtitleStyles.find((x) => x.id === d.videoStyles[s.id].subtitle)?.label : ''} · 색감 {d?.videoStyles?.[s.id] ? catalog.colorPresets[d.videoStyles[s.id].color]?.label : ''}</div>
            </div>
          ))}
          <div className="style-card"><b>⑧ AI 자동 추천</b><p className="small">블로그 카테고리와 사진 분위기를 분석해 가장 어울리는 스타일을 자동으로 선택해요 (기본값).</p></div>
        </div>
      </section>
      <section className="card">
        <h2>내 영상으로 스타일 학습하기</h2>
        <p className="small">예전에 만든 네이버 클립·릴스·쇼츠 <b>영상 파일</b>을 올리면 길이, 장면 길이, 컷 속도, 색감, 음악 템포를 측정해요. {status?.ai?.claude && status?.settings?.allowPhotoUpload ? 'Claude가 프레임을 보고 자막 위치·크기·폰트 느낌·후킹/마무리 방식도 분석해요.' : '자막 스타일·후킹 방식까지 분석하려면 Claude API 키와 사진 외부 전송 동의가 필요해요.'}</p>
        <div className="alert small">인스타그램·유튜브·네이버 클립 URL은 플랫폼 정책상 프로그램이 영상을 내려받을 수 없어요. 휴대폰이나 PC에 저장된 원본 영상 파일을 올려 주세요.</div>
        <input placeholder="스타일 이름 (예: 내 감성 릴스)" value={name} onChange={(e) => setName(e.target.value)} />
        <Dropzone accept="video/*,.mp4,.mov,.m4v,.webm" multiple={false} onFiles={onRef}><div className="dz-inner">🎞️ 참고 영상 파일을 끌어다 놓기</div></Dropzone>
        <JobProgress job={job} />
      </section>
      <section className="card">
        <h2>학습된 스타일 규칙</h2>
        <p className="small muted">분석 결과는 '제안'으로만 저장돼요. 승인한 규칙만 다음 영상 기획·편집에 적용돼요.</p>
        <label className="check"><input type="radio" checked={!d?.activeLearnedId} onChange={() => activate(null)} /> 학습 스타일 사용 안 함</label>
        {(d?.learned || []).map((l) => (
          <div key={l.id} className="learned">
            <div className="row space-between wrap">
              <label className="check">
                <input type="radio" disabled={!l.approved} checked={d.activeLearnedId === l.id} onChange={() => activate(l.id)} />
                <b>{l.name}</b> {l.approved ? <Badge kind="ok">승인됨</Badge> : <Badge kind="warn">승인 대기</Badge>} <span className="small muted">{l.source?.type === 'edits' ? '내 편집 분석' : '참고 영상'} · {fmtDate(l.createdAt)}</span>
              </label>
              <div className="row gap-xs">
                {!l.approved && <button className="btn small primary" onClick={() => approve(l)}>승인</button>}
                <button className="btn small ghost danger" onClick={() => remove(l)}>삭제</button>
              </div>
            </div>
            <ul className="small">{l.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
            <details><summary className="small">적용될 규칙 보기</summary><pre className="pre small">{JSON.stringify(l.rules, null, 2)}</pre></details>
          </div>
        ))}
        {!d?.learned?.length && <p className="muted small">아직 없어요. 참고 영상을 올리거나, 완성된 프로젝트의 렌더링 화면에서 '내가 수정한 편집 습관 분석하기'를 눌러 보세요.</p>}
      </section>
    </div>
  );
}

import React, { useState } from 'react';
import { api, useAsync, fmtDate, fmtTime } from '../api.js';
import { useApp, go } from '../App.jsx';
import { Badge } from '../components/common.jsx';

const IN_PROGRESS = ['draft', 'analyzing', 'producing', 'review', 'rendering', 'error'];
const DONE = ['done', 'capcut'];

export default function ProjectList({ filter }) {
  const { catalog, toast } = useApp();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('updated');
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [platform, setPlatform] = useState('');
  const list = useAsync(() => api.get(`/api/projects?${new URLSearchParams({ q, sort, status, category, platform })}`), [q, sort, status, category, platform]);
  const items = (list.data || []).filter((p) => (filter === 'done' ? DONE : IN_PROGRESS).includes(p.status) || status);

  const del = async (p) => {
    if (!confirm(`"${p.title}" 프로젝트를 삭제할까요?\n원본 사진·영상, 렌더링 결과가 모두 삭제되고 되돌릴 수 없어요.`)) return;
    await api.del(`/api/projects/${p.id}`);
    toast('프로젝트를 삭제했어요');
    list.reload();
  };

  return (
    <div className="page">
      <div className="hero">
        <h1>{filter === 'done' ? '완성된 영상' : '제작 중인 영상'}</h1>
        <p>{filter === 'done' ? '렌더링이 끝난 영상이에요. 다시 열어서 수정하거나 캡컷용으로 내보낼 수 있어요.' : '자동 저장된 작업이에요. 이어서 편집할 수 있어요.'}</p>
      </div>
      <div className="card row gap-s wrap filters">
        <input className="grow" placeholder="매장명·블로그 제목 검색" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="updated">최근 수정순</option>
          <option value="created">제작 날짜순</option>
          <option value="title">블로그 제목순</option>
          <option value="place">매장명순</option>
          <option value="duration">영상 길이순</option>
          <option value="status">제작 상태순</option>
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">모든 상태</option>
          {Object.entries(catalog?.statuses || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">모든 카테고리</option>
          <option value="restaurant">맛집</option><option value="cafe">카페</option><option value="hotel">호텔</option><option value="travel">여행</option><option value="product">제품 리뷰</option><option value="other">기타</option>
        </select>
        <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
          <option value="">모든 플랫폼</option>
          {Object.entries(catalog?.platforms || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      {list.loading && <p className="muted">불러오는 중…</p>}
      {!list.loading && !items.length && (
        <div className="empty card">
          <p>{filter === 'done' ? '아직 완성된 영상이 없어요.' : '제작 중인 영상이 없어요.'}</p>
          <button className="btn primary" onClick={() => go('new')}>✨ 새 영상 만들기</button>
        </div>
      )}
      <div className="project-grid">
        {items.map((p) => (
          <div key={p.id} className="project-card" onClick={() => go(`p/${p.id}/${DONE.includes(p.status) ? 'result' : ''}`)}>
            <div className="pthumb">{p.thumb ? <img src={p.thumb} alt="" /> : <span>🎬</span>}{p.duration && <span className="dur">{fmtTime(p.duration)}</span>}</div>
            <div className="pbody">
              <div className="row space-between"><Badge kind={DONE.includes(p.status) ? 'ok' : p.status === 'error' ? 'bad' : 'neutral'}>{p.statusLabel}</Badge><span className="small muted">{catalog?.platforms?.[p.platform]}</span></div>
              <b className="ptitle">{p.title}</b>
              {p.placeName && <div className="small">📍 {p.placeName} {p.categoryLabel && `· ${p.categoryLabel}`}</div>}
              <div className="small muted">만든 날 {fmtDate(p.createdAt)} · 수정 {fmtDate(p.updatedAt)}</div>
              <div className="small muted">사진·영상 {p.mediaCount}개 · 렌더링 {p.renderCount}회</div>
              <button className="btn tiny ghost danger" onClick={(e) => { e.stopPropagation(); del(p); }}>삭제</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

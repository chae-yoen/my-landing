import React, { useEffect, useMemo, useState } from 'react';
import { useApp, downloadText } from '../components/common.jsx';
import { deletePost, listPosts } from '../lib/db.js';
import { STATUS_LABEL } from '../lib/defaults.js';
import { buildFullText, sponsorNoticeFor } from '../lib/compose.js';

export default function PostList({ kind }) {
  const { go, refreshCounts, style } = useApp();
  const [posts, setPosts] = useState(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('all');
  const [category, setCategory] = useState('all');
  const [sort, setSort] = useState('updated');

  const load = () => listPosts().then(setPosts);
  useEffect(() => {
    load();
  }, [kind]);

  const filtered = useMemo(() => {
    if (!posts) return [];
    let list = posts.filter((p) => (kind === 'done' ? p.status === 'done' : p.status !== 'done'));
    list = list.filter((p) => p.input?.name || p.photos?.length || p.sections?.length);
    if (status !== 'all') list = list.filter((p) => p.status === status);
    if (category !== 'all') list = list.filter((p) => (p.category || '미분류') === category);
    if (q.trim()) {
      const s = q.trim().toLowerCase();
      list = list.filter((p) => [p.input?.name, p.title, p.input?.address, p.category, p.createdAt?.slice(0, 10)].some((x) => (x || '').toLowerCase().includes(s)));
    }
    const by = {
      updated: (a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''),
      created: (a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''),
      name: (a, b) => (a.input?.name || '').localeCompare(b.input?.name || '', 'ko'),
      category: (a, b) => (a.category || '').localeCompare(b.category || '', 'ko'),
      status: (a, b) => (a.status || '').localeCompare(b.status || ''),
    }[sort];
    return [...list].sort(by);
  }, [posts, kind, q, status, category, sort]);

  const categories = useMemo(() => [...new Set((posts || []).map((p) => p.category || '미분류'))], [posts]);

  return (
    <div>
      <h1>{kind === 'done' ? '✅ 작성 완료 포스팅' : '📝 작성 중인 포스팅'}</h1>
      <p className="sub">모든 포스팅은 이 브라우저에만 저장돼요</p>
      <div className="card">
        <div className="row" style={{ marginBottom: 10 }}>
          <input className="input grow" placeholder="매장명, 제목, 주소, 날짜(2026-11-30)로 검색" value={q} onChange={(e) => setQ(e.target.value)} />
          {kind !== 'done' && (
            <select className="input" style={{ width: 'auto' }} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">전체 상태</option>
              <option value="draft">작성 중</option>
              <option value="review">검토 필요</option>
            </select>
          )}
          <select className="input" style={{ width: 'auto' }} value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="all">전체 카테고리</option>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <select className="input" style={{ width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="updated">최근 수정순</option>
            <option value="created">작성 날짜순</option>
            <option value="name">매장명순</option>
            <option value="category">카테고리순</option>
            <option value="status">상태순</option>
          </select>
        </div>
        {posts && !filtered.length && <div className="empty">포스팅이 없어요</div>}
        {filtered.map((p) => (
          <div key={p.id} className="list-item" onClick={() => go(`/edit/${p.id}`)} data-testid="post-row">
            {p.photos?.[0] ? <img src={p.photos[0].dataUrl} alt="" /> : <img alt="" />}
            <div className="grow">
              <b>{p.input?.name || '(이름 없음)'}</b> <span className="badge">{STATUS_LABEL[p.status]}</span> {p.category && <span className="badge ok">{p.category}</span>}
              <div className="small">{p.title || '제목 미정'}</div>
              <div className="small">
                작성 {new Date(p.createdAt).toLocaleDateString('ko-KR')} · 수정 {new Date(p.updatedAt).toLocaleString('ko-KR')} · 사진 {p.photos?.length || 0}장
              </div>
            </div>
            <button
              className="btn sm"
              onClick={(e) => {
                e.stopPropagation();
                downloadText(`${p.input?.name || '포스팅'}.txt`, `${p.title}\n\n${buildFullText(p, { infoPosition: style.infoPosition, sponsorNotice: sponsorNoticeFor(p.input, style.sponsorTemplates) })}`);
              }}
            >
              💾 txt
            </button>
            <button
              className="btn sm danger"
              onClick={async (e) => {
                e.stopPropagation();
                if (!confirm(`'${p.input?.name || '포스팅'}'을(를) 삭제할까요?`)) return;
                await deletePost(p.id);
                refreshCounts();
                load();
              }}
            >
              삭제
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

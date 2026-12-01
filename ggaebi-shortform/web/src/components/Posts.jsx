import React, { useEffect, useState } from 'react';
import { api, copyText } from '../api.js';
import { DataSourceTag, useDebounced } from './common.jsx';

const tags = (a) => (a || []).map((t) => `#${String(t).replace(/^#/, '')}`).join(' ');

function compose(platform, p) {
  if (!p) return '';
  if (platform === 'naverclip') return [p.title, '', p.description, p.placeName && `📍 ${p.placeName}${p.region ? ` (${p.region})` : ''}`, p.disclosure, '', tags(p.hashtags)].filter((x) => x !== null && x !== undefined && x !== false).join('\n');
  if (platform === 'reels') return [p.hook, '', p.body, '', ...(p.keyPoints || []).map((k) => `✔️ ${k}`), p.location && `📍 ${p.location}`, '', p.saveCta, p.disclosure, '', tags(p.hashtags)].filter((x) => x !== null && x !== undefined && x !== false).join('\n');
  if (platform === 'shorts') return [p.titles?.[0], '', p.description, '', tags(p.hashtags)].filter(Boolean).join('\n');
  return '';
}

function CopyBtn({ text, toast }) {
  return <button className="btn tiny" onClick={async () => { await copyText(text); toast('복사했어요'); }}>복사</button>;
}

export default function Posts({ project, toast, setProject }) {
  const [posts, setPosts] = useState(project.posts);
  const [busy, setBusy] = useState(false);
  useEffect(() => setPosts(project.posts), [project.posts]);
  const save = useDebounced((p) => api.put(`/api/projects/${project.id}/posts`, p), 600);
  const gen = async () => {
    setBusy(true);
    try { const p = await api.post(`/api/projects/${project.id}/posts`); setProject(p); toast('게시글을 만들었어요'); } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const upd = (plat, k, v) => { const n = { ...posts, [plat]: { ...posts[plat], [k]: v } }; setPosts(n); save(n); };
  const F = ({ plat, k, label, rows = 2, list }) => (
    <label className="field">
      <span className="field-label row space-between"><span>{label}</span><CopyBtn toast={toast} text={list ? (k === 'hashtags' ? tags(posts[plat][k]) : (posts[plat][k] || []).join('\n')) : posts[plat][k] || ''} /></span>
      <textarea rows={rows} value={list ? (k === 'hashtags' ? tags(posts[plat][k]) : (posts[plat][k] || []).join('\n')) : posts[plat][k] || ''}
        onChange={(e) => upd(plat, k, list ? (k === 'hashtags' ? e.target.value.split(/[\s,]+/).map((x) => x.replace(/^#/, '')).filter(Boolean) : e.target.value.split('\n')) : e.target.value)} />
    </label>
  );
  return (
    <section className="card">
      <div className="row space-between wrap gap-s">
        <h2>플랫폼별 게시글 {posts && <DataSourceTag by={posts.generatedBy} />}</h2>
        <button className="btn primary" disabled={busy || !project.blog} onClick={gen}>{posts ? '다시 만들기' : '게시글 만들기'}</button>
      </div>
      {!project.blog && <p className="muted">블로그 분석이 먼저 필요해요.</p>}
      <p className="small muted">블로그에 있는 내용만 사용해요. 해시태그의 실제 검색량·인기도는 확인하지 않았어요 — '인기 해시태그'가 아니라 '관련 해시태그'예요.</p>
      {posts && (
        <div className="posts-grid">
          <div className="post-card">
            <div className="row space-between"><h3>네이버 클립</h3><CopyBtn toast={toast} text={compose('naverclip', posts.naverclip)} /></div>
            {F({ plat: "naverclip", k: "title", label: "클립 제목", rows: 1 })}
            {F({ plat: "naverclip", k: "description", label: "영상 설명", rows: 5 })}
            {F({ plat: "naverclip", k: "placeName", label: "매장명", rows: 1 })}
            {F({ plat: "naverclip", k: "region", label: "지역명", rows: 1 })}
            {F({ plat: "naverclip", k: "placeTag", label: "장소 태그용 정보", rows: 1 })}
            {F({ plat: "naverclip", k: "hashtags", label: "관련 해시태그", list: true })}
            {F({ plat: "naverclip", k: "disclosure", label: "광고·협찬 표시", rows: 2 })}
          </div>
          <div className="post-card">
            <div className="row space-between"><h3>인스타그램 릴스</h3><CopyBtn toast={toast} text={compose('reels', posts.reels)} /></div>
            {F({ plat: "reels", k: "hook", label: "첫 문장 후킹", rows: 1 })}
            {F({ plat: "reels", k: "body", label: "방문 후기", rows: 5 })}
            {F({ plat: "reels", k: "keyPoints", label: "핵심 메뉴·특징", list: true, rows: 3 })}
            {F({ plat: "reels", k: "location", label: "매장 위치", rows: 1 })}
            {F({ plat: "reels", k: "saveCta", label: "저장 유도 문구", rows: 1 })}
            {F({ plat: "reels", k: "hashtags", label: "관련 해시태그", list: true, rows: 3 })}
            {F({ plat: "reels", k: "disclosure", label: "광고·협찬 표시", rows: 2 })}
          </div>
          <div className="post-card">
            <div className="row space-between"><h3>유튜브 쇼츠</h3><CopyBtn toast={toast} text={compose('shorts', posts.shorts)} /></div>
            {F({ plat: "shorts", k: "titles", label: "영상 제목 후보", list: true, rows: 3 })}
            {F({ plat: "shorts", k: "description", label: "영상 설명", rows: 5 })}
            {F({ plat: "shorts", k: "hashtags", label: "관련 해시태그", list: true })}
            {F({ plat: "shorts", k: "keywords", label: "핵심 검색 키워드", list: true, rows: 3 })}
          </div>
        </div>
      )}
    </section>
  );
}

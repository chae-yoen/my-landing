import React, { useEffect, useState } from 'react';
import { Card, useApp } from '../components/common.jsx';
import { listPosts } from '../lib/db.js';
import { getUsage, formatUSD } from '../lib/usage.js';
import { STATUS_LABEL } from '../lib/defaults.js';
import { runQA } from '../components/QAPanel.jsx';

export default function Dashboard({ startNew }) {
  const { go, style, health } = useApp();
  const [posts, setPosts] = useState([]);
  const [usage, setUsage] = useState(null);
  useEffect(() => {
    listPosts().then((ps) => setPosts(ps.filter((p) => p.input?.name || p.photos?.length || p.sections?.length).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))));
    getUsage().then(setUsage);
    const on = (e) => setUsage(e.detail);
    window.addEventListener('usage-updated', on);
    return () => window.removeEventListener('usage-updated', on);
  }, []);
  const month = new Date().toISOString().slice(0, 7);
  const drafts = posts.filter((p) => p.status !== 'done');
  const done = posts.filter((p) => p.status === 'done');
  return (
    <div>
      <h1>🏡 대시보드</h1>
      <p className="sub">오늘도 맛있는 하루 기록해 볼까요?</p>
      <div className="stat-grid" style={{ marginBottom: 16 }}>
        <div className="stat"><span className="small">작성 중·검토 필요</span><b>{drafts.length}</b></div>
        <div className="stat"><span className="small">작성 완료</span><b>{done.length}</b></div>
        <div className="stat"><span className="small">이번 달 API 비용(추정)</span><b>{formatUSD(usage?.byMonth?.[month] || 0)}</b></div>
        <div className="stat"><span className="small">전체 API 비용(추정)</span><b>{formatUSD(usage?.totalCost || 0)}</b><span className="small">{usage?.calls || 0}번 호출</span></div>
      </div>
      <Card title="✨ 빠른 시작">
        <div className="row">
          <button className="btn primary big" onClick={startNew} data-testid="dash-new">✏️ 새 포스팅 작성</button>
          <button className="btn" onClick={() => go('/style')}>🎨 블로그 스타일 관리</button>
          <button className="btn" onClick={() => go('/settings')}>⚙️ 환경 설정</button>
        </div>
        <p className="small" style={{ marginTop: 10 }}>
          AI 연결: {health?.configured ? `✅ ${health.model}` : '❌ API 키 필요 (환경 설정 참고)'} · 스타일: 깨비 맛집 글 9개 분석 반영
          {style.referencePosts?.length ? ` + 등록한 참고 원고 ${style.referencePosts.length}개` : ''}
          {style.learnedRules?.length ? ` + 승인한 규칙 ${style.learnedRules.length}개` : ''}
        </p>
      </Card>
      <Card title="🗂️ 최근 포스팅">
        {!posts.length && <div className="empty">아직 작성한 포스팅이 없어요</div>}
        {posts.slice(0, 8).map((p) => {
          const qa = p.sections?.length ? runQA(p, style).filter((x) => !x.ok).length : null;
          return (
            <div key={p.id} className="list-item" onClick={() => go(`/edit/${p.id}/${p.sections?.length ? 'preview' : 'input'}`)}>
              {p.photos?.[0]?.dataUrl ? <img src={p.photos[0].dataUrl} alt="" /> : <img alt="" />}
              <div className="grow">
                <b>{p.input?.name || '(이름 없음)'}</b> <span className="badge">{STATUS_LABEL[p.status]}</span> <span className="badge">{p.input?.type || '맛집'}</span>
                <div className="small">{p.title || '제목 미정'}</div>
                <div className="small">수정 {new Date(p.updatedAt).toLocaleString('ko-KR')}{qa != null && ` · 검수 ${qa ? `확인 ${qa}개` : '모두 통과'}`}</div>
              </div>
            </div>
          );
        })}
      </Card>
    </div>
  );
}

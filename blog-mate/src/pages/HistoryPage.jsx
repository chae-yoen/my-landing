import React, { useEffect, useState } from 'react';
import { Card, useApp } from '../components/common.jsx';
import { listPosts } from '../lib/db.js';
import PostList from './PostList.jsx';

/** 작성 이력: 완료한 글 목록 + 글마다 저장된 원고 이력 */
export default function HistoryPage() {
  const { go } = useApp();
  const [versions, setVersions] = useState([]);
  useEffect(() => {
    listPosts().then((ps) =>
      setVersions(
        ps
          .flatMap((p) => (p.versions || []).map((v) => ({ ...v, postId: p.id, name: p.input?.name })))
          .sort((a, b) => b.at.localeCompare(a.at))
          .slice(0, 30),
      ),
    );
  }, []);
  return (
    <div>
      <PostList kind="done" />
      <Card title="🕘 최근 원고 이력" hint="글을 열고 원고 편집 탭 맨 아래에서 되돌릴 수 있어요">
        {!versions.length && <p className="small">아직 저장된 이력이 없어요</p>}
        {versions.map((v) => (
          <div key={v.id} className="list-item" onClick={() => go(`/edit/${v.postId}/edit`)}>
            <div className="grow">
              <b>{v.name || '(이름 없음)'}</b> <span className="badge">{v.label}</span>
              <div className="small">{new Date(v.at).toLocaleString('ko-KR')} · {v.title || '제목 없음'}</div>
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
}

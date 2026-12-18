import React, { useEffect, useState } from 'react';
import { Busy, Card, CopyButton, ErrorBox, useApp, useTask } from './common.jsx';

/** 글 공유 링크 (보기 전용, 클라우드 저장일 때만) */
export default function ShareCard({ post }) {
  const { health } = useApp();
  const t = useTask();
  const [token, setToken] = useState(null);
  const on = health?.storage === 'server';
  useEffect(() => {
    if (!on) return;
    fetch(`/api/share/${encodeURIComponent(post.id)}`)
      .then((r) => r.json())
      .then((j) => setToken(j.token || null))
      .catch(() => {});
  }, [on, post.id]);
  const base = health?.remote || window.location.origin;
  const url = token ? `${base}/share/${token}` : '';
  const call = async (method, path, body) => {
    const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.ok === false) throw new Error(j.error?.message || '실패했어요');
    return j;
  };
  return (
    <Card title="🔗 글 공유 링크" id="share" hint="받은 사람은 로그인 없이 미리보기만 볼 수 있어요">
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onClose={t.clearError} />
      {!on ? (
        <p className="small">공유 링크는 클라우드 버전(또는 클라우드에 연결한 PC 버전)에서 쓸 수 있어요</p>
      ) : token ? (
        <div className="col">
          <input className="input" readOnly value={url} onFocus={(e) => e.target.select()} data-testid="share-url" />
          <div className="row">
            <CopyButton className="btn primary" text={url} label="링크 복사" />
            <a className="btn" href={url} target="_blank" rel="noreferrer">
              열어보기
            </a>
            <button className="btn danger" onClick={() => t.run('공유 취소 중', async () => (await call('DELETE', `/api/share/${encodeURIComponent(post.id)}`), setToken(null)))}>
              공유 취소
            </button>
          </div>
          <p className="small">링크를 받은 사람은 지금 원고를 보기만 할 수 있어요. 글을 고치면 링크에도 바로 반영돼요. 공유를 취소하면 링크가 더 이상 열리지 않아요</p>
        </div>
      ) : (
        <button className="btn primary" onClick={() => t.run('링크 만드는 중', async () => setToken((await call('POST', '/api/share', { postId: post.id })).token))} data-testid="share-create">
          🔗 공유 링크 만들기
        </button>
      )}
    </Card>
  );
}

import React, { useEffect, useState } from 'react';
import PhonePreview from '../components/PhonePreview.jsx';
import { migrateStyle } from '../lib/defaults.js';

/** 공유 링크: 로그인 없이 글 미리보기만 */
export default function SharePage({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [mode, setMode] = useState(window.innerWidth < 820 ? 'mobile' : 'pc');
  useEffect(() => {
    fetch(`/api/public/share/${encodeURIComponent(token)}`)
      .then((r) => r.json())
      .then((j) => (j.ok ? setData(j) : setError(j.error?.message || '글을 불러오지 못했어요')))
      .catch(() => setError('글을 불러오지 못했어요'));
  }, [token]);
  if (error) return <div className="empty">😢 {error}</div>;
  if (!data) return <div className="empty">불러오는 중…</div>;
  const style = migrateStyle(data.style);
  return (
    <div style={{ maxWidth: 900, margin: '0 auto', padding: '16px 12px 60px' }}>
      <div className="row" style={{ marginBottom: 10 }}>
        <b className="grow">🌿 깨비의 블로그 원고 미리보기</b>
        {['mobile', 'pc'].map((m) => (
          <button key={m} className={`btn sm ${mode === m ? 'soft' : ''}`} onClick={() => setMode(m)}>
            {m === 'mobile' ? '📱 모바일' : '🖥️ PC'}
          </button>
        ))}
      </div>
      <PhonePreview post={data.post} style={style} mode={mode} />
      <p className="small" style={{ textAlign: 'center', marginTop: 10 }}>보기 전용 링크예요 · 발행 전 원고라 내용이 바뀔 수 있어요</p>
    </div>
  );
}

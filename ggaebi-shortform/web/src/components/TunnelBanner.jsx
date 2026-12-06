import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

/** 무료 자동 주소가 바뀌었을 때(PC 재시작·연결 끊김) 알려 주기: 예전에 보낸 링크는 이제 안 열림 */
export default function TunnelBanner({ me, onSend }) {
  const [t, setT] = useState(null);
  useEffect(() => {
    if (me?.role !== 'owner' || me?.remote) return undefined;
    const check = () => api.get('/api/access').then((a) => setT(a.tunnel)).catch(() => {});
    check();
    const iv = setInterval(check, 60000);
    return () => clearInterval(iv);
  }, [me?.role, me?.remote]);
  if (!t?.urlChanged || t.status !== 'running') return null;
  const dismiss = () => api.post('/api/access/tunnel/ack-change').then((x) => setT(x)).catch(() => {});
  return (
    <div className="update-banner">
      <span>🌍 <b>인터넷 주소가 바뀌었어요</b> (PC를 다시 켰거나 연결이 끊겼다 이어져서). 예전에 보낸 링크는 이제 안 열려요 — 휴대폰엔 새 주소를 다시 보내 주세요. 안 바뀌게 하려면 <a href="#/remote">📌 고정 주소</a>를 써 보세요.</span>
      <button className="btn small primary" onClick={() => { onSend(); dismiss(); }}>📱 새 주소 보내기</button>
      <button className="btn small ghost" onClick={dismiss}>닫기</button>
    </div>
  );
}

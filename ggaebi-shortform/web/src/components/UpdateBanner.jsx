import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

/** 켜져 있는 동안 프로그램 파일이 업데이트되면(ZIP 덮어쓰기) 알려주고, 버튼 한 번으로 새 버전으로 다시 시작 */
export default function UpdateBanner({ me }) {
  const [ver, setVer] = useState(null);
  const [restarting, setRestarting] = useState(false);
  useEffect(() => {
    if (me?.role !== 'owner' || me?.remote) return undefined;
    const check = () => api.get('/api/version').then(setVer).catch(() => {});
    check();
    const iv = setInterval(check, 60000);
    return () => clearInterval(iv);
  }, [me?.role, me?.remote]);
  if (!ver?.updateAvailable && !restarting) return null;
  const restart = async () => {
    setRestarting(true);
    const before = ver.fingerprint;
    try {
      await fetch('/api/system/restart', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GG-Local': '1' }, body: '{}' });
    } catch { /* 서버가 바로 꺼지면서 끊길 수 있음 */ }
    // 새 버전이 켜질 때까지 기다렸다가 새로고침 (화면을 다시 만들면 1분 넘게 걸릴 수 있음)
    for (let i = 0; i < 300; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const v = await (await fetch('/api/version')).json();
        if (v.fingerprint && v.fingerprint !== before) { window.location.reload(); return; }
      } catch { /* 아직 꺼져 있음 */ }
    }
    setRestarting(false);
  };
  return (
    <div className="update-banner">
      {restarting ? (
        <span>🔄 새 버전으로 다시 켜는 중이에요… 화면을 새로 만드느라 1~2분 걸릴 수 있어요. 끝나면 자동으로 새로고침돼요.</span>
      ) : (
        <>
          <span>✨ 깨비 숏폼 메이커가 <b>업데이트</b>됐어요! 다시 시작해야 새 기능이 보여요.</span>
          <button className="btn small primary" onClick={restart}>새 버전으로 다시 시작</button>
        </>
      )}
    </div>
  );
}

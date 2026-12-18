import React, { useState } from 'react';

/** 클라우드 버전 로그인 */
export default function LoginPage({ onLogin }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, password }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error?.message || '로그인하지 못했어요');
      onLogin(j.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <form className="card" style={{ width: 360, maxWidth: '100%' }} onSubmit={submit}>
        <h1 style={{ marginBottom: 6 }}>🌿 깨비의 AI 블로그 메이트</h1>
        <p className="sub">비밀번호를 아는 사람만 들어올 수 있어요</p>
        <div className="col">
          <label className="field">
            <span>이름 (비워도 돼요)</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" data-testid="login-name" />
          </label>
          <label className="field">
            <span>비밀번호</span>
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" data-testid="login-password" />
          </label>
          {error && <div className="alert error">{error}</div>}
          <button className="btn primary big" disabled={!password || busy} data-testid="login-submit">
            {busy ? '확인 중…' : '들어가기'}
          </button>
          <p className="small">한 번 로그인하면 이 기기에서는 30일 동안 유지돼요</p>
        </div>
      </form>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { useApp } from '../App.jsx';
import { Badge } from '../components/common.jsx';
import { LinkBox } from '../components/ShareRender.jsx';

/** 🌍 어디서나 접속·공유: 비밀번호 → Cloudflare 무료 터널 켜기 → 주소·QR, 초대 링크, 공유 중인 영상 */
export default function RemoteAccess() {
  const { toast, me } = useApp();
  const cloud = !!me?.cloud;
  const [a, setA] = useState(null);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [cur, setCur] = useState('');
  const [busy, setBusy] = useState(null);
  const [invLabel, setInvLabel] = useState('');
  const [invDays, setInvDays] = useState(7);

  const load = () => api.get('/api/access').then(setA).catch((e) => toast(e.message, 'err'));
  useEffect(() => { load(); }, []); // eslint-disable-line
  useEffect(() => {
    if (a?.tunnel?.status !== 'starting') return undefined;
    const t = setTimeout(load, 1500);
    return () => clearTimeout(t);
  }, [a]); // eslint-disable-line

  const run = async (key, fn, ok) => {
    setBusy(key);
    try { await fn(); if (ok) toast(ok); } catch (e) { toast(e.message, 'err'); } finally { setBusy(null); load(); }
  };
  if (!a) return <div className="page"><p className="muted">불러오는 중…</p></div>;
  const t = a.tunnel;
  const savePw = () => {
    if (pw.length < 8) return toast('비밀번호는 8자 이상으로 정해 주세요', 'err');
    if (pw !== pw2) return toast('두 비밀번호가 달라요', 'err');
    run('pw', () => api.put('/api/access/password', { password: pw, current: cur }).then(() => { setPw(''); setPw2(''); setCur(''); }), a.passwordSet ? '비밀번호를 바꿨어요. 다른 기기는 다시 로그인해야 해요' : '원격 접속 비밀번호를 정했어요 🔒');
  };

  return (
    <div className="page">
      <div className="hero">
        <h1>🌍 어디서나 접속·공유</h1>
        <p>휴대폰·회사 PC·친구 폰 어디서든 인터넷 주소로 깨비 숏폼 메이커를 열 수 있게 해요. 만든 영상은 링크 하나로 공유할 수 있어요.</p>
      </div>
      {!cloud && <div className="alert small">
        <b>어떻게 동작하나요?</b> 이 PC에서 돌아가는 깨비 숏폼 메이커에 Cloudflare의 <b>무료 터널</b>로 https 인터넷 주소를 붙여요. 계정·카드 없이 무료예요.
        사진·영상·API 키는 계속 <b>이 PC에만</b> 있고, 렌더링도 이 PC가 해요. 그래서 <b>이 PC와 프로그램이 켜져 있어야</b> 다른 곳에서 열려요.
        무료 터널 주소는 <b>켤 때마다 바뀌어요</b>(고정 주소는 Cloudflare 계정으로 따로 설정해야 해요).
      </div>}

      <div className="grid-side">
        <div className="stack">
          <section className="card">
            <h2>① 원격 접속 비밀번호 {a.passwordSet ? <Badge kind="ok">설정됨</Badge> : <Badge kind="warn">필요</Badge>}</h2>
            <p className="small muted">인터넷 주소로 들어오는 사람은 이 비밀번호로 로그인해요. 이 PC에서 열 때는 지금처럼 로그인 없이 써요. 비밀번호가 없으면 원격 접속은 아예 막혀 있어요.</p>
            {a.passwordSet && a.remote && <input type="password" placeholder="지금 비밀번호" value={cur} onChange={(e) => setCur(e.target.value)} />}
            <div className="row gap-xs wrap">
              <input className="grow" type="password" autoComplete="new-password" placeholder={a.passwordSet ? '새 비밀번호 (8자 이상)' : '비밀번호 (8자 이상)'} value={pw} onChange={(e) => setPw(e.target.value)} />
              <input className="grow" type="password" autoComplete="new-password" placeholder="한 번 더" value={pw2} onChange={(e) => setPw2(e.target.value)} />
              <button className="btn primary" disabled={busy === 'pw'} onClick={savePw}>{a.passwordSet ? '바꾸기' : '정하기'}</button>
            </div>
          </section>

          {cloud ? (
            <section className="card">
              <h2>② 인터넷 주소 <Badge kind="ok">클라우드 · 항상 켜짐</Badge></h2>
              <p className="small">클라우드 서버에서 실행 중이라 PC를 꺼도 이 주소가 <b>24시간 그대로</b> 열려요. 휴대폰·친구에게 이 주소를 보내면 돼요.</p>
              <LinkBox url={window.location.origin} title="깨비의 AI 숏폼 메이커" />
            </section>
          ) : (
          <section className="card">
            <h2>② 인터넷 주소 켜기 {t.status === 'running' ? <Badge kind="ok">켜짐</Badge> : t.status === 'starting' ? <Badge kind="warn">켜는 중…</Badge> : <Badge kind="neutral">꺼짐</Badge>}</h2>
            <div className="mode-pick">
              <label className={`mode ${t.mode !== 'tailscale' ? 'on' : ''}`}>
                <input type="radio" name="tmode" checked={t.mode !== 'tailscale'} disabled={!!busy || a.remote} onChange={() => run('mode', () => api.put('/api/access/tunnel/mode', { mode: 'quick' }), '무료 자동 주소로 바꿨어요')} />
                <span><b>⚡ 무료 자동 주소</b> (설치만 하면 바로)<br /><span className="small muted">업데이트·프로그램 재시작 때는 주소가 그대로지만, <b>PC를 껐다 켜면 주소가 바뀌어요</b> — 그땐 새 주소를 다시 보내야 해요.</span></span>
              </label>
              <label className={`mode ${t.mode === 'tailscale' ? 'on' : ''}`}>
                <input type="radio" name="tmode" checked={t.mode === 'tailscale'} disabled={!!busy || a.remote} onChange={() => run('mode', () => api.put('/api/access/tunnel/mode', { mode: 'tailscale' }), '고정 주소(Tailscale)로 바꿨어요 📌')} />
                <span><b>📌 고정 주소</b> (Tailscale Funnel · 무료 · 도메인 필요 없음)<br /><span className="small muted"><b>PC를 껐다 켜도 주소가 절대 안 바뀌어서</b> 한 번 보낸 링크가 계속 열려요. 처음 한 번 Tailscale 설치·가입이 필요해요.</span></span>
              </label>
            </div>
            {t.mode === 'tailscale' && t.status !== 'running' && (
              <div className="alert small ts-steps">
                <b>고정 주소 준비 (처음 한 번, 5분쯤)</b>
                <ol>
                  <li><a href="https://tailscale.com/download" target="_blank" rel="noreferrer">tailscale.com/download</a>에서 이 PC용 Tailscale을 설치해요 {t.tailscaleInstalled ? <Badge kind="ok">설치됨</Badge> : <Badge kind="warn">아직 없음</Badge>}</li>
                  <li>Tailscale을 열고 구글 계정 등으로 가입·로그인해요 (무료).</li>
                  <li>아래 <b>[🌍 인터넷 주소 켜기]</b>를 눌러요. 처음엔 'Funnel 허용' 링크가 나오면 그 링크를 열어 허용하고 다시 눌러요.</li>
                </ol>
                <span className="muted">휴대폰·친구는 Tailscale을 설치할 필요 없어요. 주소 예: https://내PC이름.tail1234.ts.net</span>
              </div>
            )}
            {t.enableUrl && t.status === 'error' && <div className="hint warn">👉 <a href={t.enableUrl} target="_blank" rel="noreferrer">Funnel 허용하러 가기</a> (허용한 뒤 다시 켜기를 눌러 주세요)</div>}
            {t.mode !== 'tailscale' && !t.installed ? (
              <>
                <p className="small">먼저 Cloudflare의 무료 연결 프로그램(<b>cloudflared</b>)이 필요해요. 버튼을 누르면 Cloudflare 공식 GitHub에서 이 PC에 맞는 파일({t.asset})을 받아 깨비 폴더 안(data/bin)에 넣어요.</p>
                <button className="btn primary" disabled={busy === 'install'} onClick={() => run('install', () => api.post('/api/access/tunnel/install'), 'cloudflared를 설치했어요')}>{busy === 'install' ? '받는 중…' : '⬇️ cloudflared 자동 설치'}</button>
                <details className="small"><summary>직접 설치하고 싶다면</summary>
                  <div>윈도우: 명령 프롬프트에서 <code>winget install --id Cloudflare.cloudflared</code></div>
                  <div>맥: 터미널에서 <code>brew install cloudflared</code></div>
                  <div>설치 후 이 화면을 새로고침하면 자동으로 찾아요.</div>
                </details>
              </>
            ) : t.status === 'running' ? (
              <>
                <p className="small">이 주소를 휴대폰이나 다른 컴퓨터에서 열고, ①의 비밀번호로 로그인하면 돼요. {t.mode === 'tailscale' ? '📌 고정 주소라 PC를 다시 켜도 그대로예요.' : '⚡ PC를 다시 켜면 주소가 바뀌어요.'}</p>
                <LinkBox url={t.url} title="깨비의 AI 숏폼 메이커" />
                {!a.remote && <button className="btn small ghost danger" onClick={() => run('stop', () => api.post('/api/access/tunnel/stop'), '인터넷 주소를 껐어요')}>인터넷 주소 끄기</button>}
              </>
            ) : (
              <>
                {t.status === 'error' && <div className="hint warn">{t.error}</div>}
                <button className="btn primary big" disabled={busy === 'start' || t.status === 'starting'} onClick={() => run('start', () => api.post('/api/access/tunnel/start'), '인터넷 주소를 켰어요 🌍')}>
                  {t.status === 'starting' || busy === 'start' ? '주소 만드는 중… (10초쯤)' : '🌍 인터넷 주소 켜기'}
                </button>
                {!a.passwordSet && <div className="hint">비밀번호가 없으면 <b>완성 영상 공유 링크만</b> 열리고, 사이트(편집 화면)는 잠겨 있어요. 휴대폰에서 사이트를 쓰려면 ①에서 비밀번호를 정해 주세요.</div>}
              </>
            )}
            <label className="check small"><input type="checkbox" checked={a.autoStart} onChange={(e) => run('auto', () => api.put('/api/access/autostart', { on: e.target.checked }))} /> PC·프로그램을 켤 때 인터넷 주소도 자동으로 다시 연결 (한 번 켜면 자동으로 체크돼요)</label>
            {t.log?.length > 0 && <details className="small"><summary>연결 기록</summary><pre className="log">{t.log.join('\n')}</pre></details>}
          </section>
          )}
        </div>

        <div className="stack">
          <section className="card">
            <h2>③ 친구 초대 링크</h2>
            <p className="small muted">비밀번호를 알려주지 않고도 들어올 수 있는 링크예요. 초대받은 사람은 영상을 만들고 볼 수 있지만, <b>API 키·환경 설정·접속 설정은 못 보고 못 바꿔요.</b> 친구가 만드는 영상도 <b>내 API 키(내 비용)</b>로 만들어지고, 같은 작업 목록을 같이 봐요. 언제든 링크를 끝내면 그 사람은 바로 못 들어와요.</p>
            <p className="small">📲 친구가 링크를 열면 <b>홈 화면에 앱처럼 설치하는 방법</b>이 바로 나와요. 카톡으로 보내면 돼요!</p>
            <div className="row gap-xs wrap">
              <input className="grow" placeholder="누구에게 줄 건지 (예: 동생)" value={invLabel} onChange={(e) => setInvLabel(e.target.value)} />
              <select value={invDays} onChange={(e) => setInvDays(Number(e.target.value))}><option value={1}>1일</option><option value={7}>7일</option><option value={30}>30일</option></select>
              <button className="btn" disabled={!a.passwordSet} onClick={() => run('inv', () => api.post('/api/access/invites', { label: invLabel || '초대', days: invDays }).then(() => setInvLabel('')), '초대 링크를 만들었어요')}>➕ 만들기</button>
            </div>
            {t.status !== 'running' && a.invites.length > 0 && !a.remote && <div className="hint warn">인터넷 주소가 꺼져 있어서 지금 링크는 이 PC 주소예요. ②에서 켜면 인터넷 주소로 바뀌어요.</div>}
            {a.invites.map((v) => (
              <div key={v.token} className="invite">
                <b className="small">{v.label}</b> <span className="small muted">· {fmtDate(v.expiresAt)}까지 · 사용 {v.uses}번</span>
                <LinkBox url={v.link} title="깨비 숏폼 메이커 초대" revokeLabel="초대 끝내기" onRevoke={() => run('del', () => api.del(`/api/access/invites/${v.token}`), '초대를 끝냈어요')} />
              </div>
            ))}
          </section>

          <section className="card">
            <h2>🔗 공유 중인 영상</h2>
            <p className="small muted">완성 화면의 렌더링 결과마다 [🔗 공유 링크 만들기]를 누르면, 로그인 없이 보기·저장만 되는 영상 페이지 링크가 생겨요.</p>
            {!a.shares.length && <p className="small muted">아직 공유한 영상이 없어요.</p>}
            {a.shares.map((s) => (
              <div key={s.token} className="invite">
                <b className="small">{s.title}</b> <span className="small muted">· 조회 {s.views}회</span>
                <LinkBox url={s.link} title={s.title} onRevoke={() => run('sdel', () => api.del(`/api/shares/${s.token}`), '공유를 끝냈어요')} />
              </div>
            ))}
          </section>

          <section className="card">
            <h2>🔐 로그인된 기기</h2>
            {!a.sessions.length && <p className="small muted">원격으로 로그인한 기기가 없어요.</p>}
            {a.sessions.map((s) => (
              <div key={s.id} className="row gap-xs wrap small session-row">
                <span className="grow">{s.role === 'owner' ? '👑' : '🙋'} {s.label} · {fmtDate(s.createdAt)} {s.current && <Badge kind="ok">지금 이 기기</Badge>}<br /><span className="muted">{deviceName(s.ua)}</span></span>
                {!s.current && <button className="btn tiny ghost danger" onClick={() => run('ses', () => api.del(`/api/access/sessions/${s.id}`), '로그아웃시켰어요')}>로그아웃시키기</button>}
              </div>
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}

function deviceName(ua = '') {
  const os = /iPhone/.test(ua) ? '아이폰' : /iPad/.test(ua) ? '아이패드' : /Android/.test(ua) ? '안드로이드' : /Windows/.test(ua) ? '윈도우 PC' : /Mac OS X|Macintosh/.test(ua) ? '맥' : /curl|node/i.test(ua) ? '프로그램' : '기기';
  const br = /SamsungBrowser/.test(ua) ? '삼성 인터넷' : /NAVER/.test(ua) ? '네이버 앱' : /KAKAOTALK/.test(ua) ? '카카오톡' : /Edg\//.test(ua) ? '엣지' : /Chrome\//.test(ua) ? '크롬' : /Safari\//.test(ua) ? '사파리' : /Firefox/.test(ua) ? '파이어폭스' : '';
  return [os, br].filter(Boolean).join(' · ');
}

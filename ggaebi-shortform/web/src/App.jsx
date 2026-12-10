import React, { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import NewVideo from './pages/NewVideo.jsx';
import ProjectList from './pages/ProjectList.jsx';
import Editor from './pages/Editor.jsx';
import StyleManager from './pages/StyleManager.jsx';
import SubtitleStyles from './pages/SubtitleStyles.jsx';
import MusicLibrary from './pages/MusicLibrary.jsx';
import CapcutPage from './pages/CapcutPage.jsx';
import Settings from './pages/Settings.jsx';
import RemoteAccess from './pages/RemoteAccess.jsx';
import Usage from './pages/Usage.jsx';
import PhoneShare from './components/PhoneShare.jsx';
import UpdateBanner from './components/UpdateBanner.jsx';
import TunnelBanner from './components/TunnelBanner.jsx';

export const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

const MENU = [
  { id: 'new', icon: '✨', label: '새 영상 만들기' },
  { id: 'inprogress', icon: '🛠️', label: '제작 중인 영상' },
  { id: 'done', icon: '🎞️', label: '완성된 영상' },
  { id: 'styles', icon: '🎨', label: '영상 스타일 관리' },
  { id: 'subtitles', icon: '🔤', label: '자막 스타일 관리' },
  { id: 'music', icon: '🎵', label: '배경음악 라이브러리' },
  { id: 'capcut', icon: '✂️', label: '캡컷 연동' },
  { id: 'remote', icon: '🌍', label: '어디서나 접속·공유', owner: true },
  { id: 'usage', icon: '💰', label: '사용량·비용', owner: true },
  { id: 'settings', icon: '⚙️', label: '환경 설정', owner: true },
];

function parseHash() {
  const h = window.location.hash.replace(/^#\/?/, '');
  const [path, query] = h.split('?');
  const parts = path.split('/').filter(Boolean);
  return { parts, query: new URLSearchParams(query || '') };
}

export function go(path) {
  window.location.hash = `#/${path}`;
}

export function Toasts() {
  const { toasts } = useApp();
  return (
    <div className="toasts">
      {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
    </div>
  );
}

export default function App() {
  const [route, setRoute] = useState(parseHash());
  const [catalog, setCatalog] = useState(null);
  const [status, setStatus] = useState(null);
  const [music, setMusic] = useState({ tracks: [], status: {} });
  const [toasts, setToasts] = useState([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [me, setMe] = useState({ role: null, remote: false });
  const [phone, setPhone] = useState(false);

  const toast = (text, kind = 'ok') => {
    const id = Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'err' ? 6000 : 3200);
  };
  const reloadCatalog = () => api.get('/api/catalog').then(setCatalog).catch(() => {});
  const reloadStatus = () => api.get('/api/status').then(setStatus).catch(() => {});
  const reloadMusic = () => api.get('/api/music').then(setMusic).catch(() => {});

  useEffect(() => {
    const on = () => { setRoute(parseHash()); setMenuOpen(false); };
    window.addEventListener('hashchange', on);
    api.get('/api/auth/me').then(setMe).catch(() => {});
    reloadCatalog();
    reloadStatus();
    reloadMusic();
    const iv = setInterval(() => {
      api.get('/api/music').then((m) => { setMusic(m); if (!m.status.building) clearInterval(iv); }).catch(() => {});
    }, 4000);
    return () => { window.removeEventListener('hashchange', on); clearInterval(iv); };
  }, []);

  const page = route.parts[0] || 'new';
  const ctx = { me, catalog, status, music, toast, reloadCatalog, reloadStatus, reloadMusic, toasts, sfxList: catalog?.sfx?.map((s) => ({ ...s, url: s.url })) || [] };

  let content;
  if (page === 'p' && route.parts[1]) content = <Editor key={route.parts[1]} id={route.parts[1]} tab={route.parts[2] || null} />;
  else if (page === 'inprogress') content = <ProjectList key="ip" filter="inprogress" />;
  else if (page === 'done') content = <ProjectList key="dn" filter="done" />;
  else if (page === 'styles') content = <StyleManager />;
  else if (page === 'subtitles') content = <SubtitleStyles />;
  else if (page === 'music') content = <MusicLibrary />;
  else if (page === 'capcut') content = <CapcutPage />;
  else if (page === 'settings' && me.role === 'owner') content = <Settings />;
  else if (page === 'remote' && me.role === 'owner') content = <RemoteAccess />;
  else if (page === 'usage' && me.role === 'owner') content = <Usage />;
  else content = <NewVideo key={route.query.get('k') || 'new'} />;

  const active = page === 'p' ? null : page;
  return (
    <AppCtx.Provider value={ctx}>
      <div className="app">
        <header className="topbar">
          <button className="btn icon menu-btn" onClick={() => setMenuOpen(!menuOpen)} aria-label="메뉴">☰</button>
          <a className="brand" href="#/new">🎬 깨비의 AI 숏폼 메이커</a>
          {me.role === 'owner' && <button className="btn icon phone-btn" onClick={() => setPhone(true)} aria-label="휴대폰으로 열기·공유">📱</button>}
        </header>
        <aside className={`sidebar ${menuOpen ? 'open' : ''}`}>
          <a className="brand side-brand" href="#/new"><span className="logo">🎬</span><span>깨비의<br /><b>AI 숏폼 메이커</b></span></a>
          <nav>
            {MENU.filter((m) => !m.owner || me.role === 'owner').map((m) => (
              <a key={m.id} href={`#/${m.id}`} className={`nav-item ${active === m.id ? 'active' : ''}`}>
                <span className="nav-icon">{m.icon}</span>{m.label}
              </a>
            ))}
          </nav>
          {me.role === 'owner' && <button className="btn phone-side" onClick={() => setPhone(true)}>📱 휴대폰으로 열기·공유</button>}
          <div className="side-status">
            <StatusDot ok={status?.ffmpeg?.ok} label="영상 렌더러(FFmpeg)" />
            <StatusDot ok={status?.ai?.claude} label="Claude AI" warn />
            <StatusDot ok={music?.status && !music.status.building && music.status.done > 0} label={music?.status?.building ? `음악 준비 중 ${music.status.done}/${music.status.total}` : '내장 음악'} />
            {me.remote && (
              <div className="remote-who small">
                {me.role === 'guest' ? '🙋 초대받은 손님으로 접속 중' : '🌍 인터넷 주소로 접속 중'}
                <button className="btn tiny ghost" onClick={() => api.post('/api/auth/logout').then(() => { window.location.href = '/login'; })}>로그아웃</button>
              </div>
            )}
          </div>
        </aside>
        {menuOpen && <div className="scrim" onClick={() => setMenuOpen(false)} />}
        <main className="main"><UpdateBanner me={me} /><TunnelBanner me={me} onSend={() => setPhone(true)} />{content}</main>
        <PhoneShare open={phone} onClose={() => setPhone(false)} />
        <Toasts />
      </div>
    </AppCtx.Provider>
  );
}

function StatusDot({ ok, label, warn }) {
  return (
    <div className="status-dot">
      <span className={`dot ${ok ? 'ok' : warn ? 'warn' : 'bad'}`} />
      {label}{!ok && warn ? ' (미연결)' : ''}
    </div>
  );
}

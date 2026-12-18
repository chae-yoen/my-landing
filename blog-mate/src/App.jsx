import React, { useCallback, useEffect, useState } from 'react';
import { AppCtx } from './components/common.jsx';
import { DEFAULT_SETTINGS, migrateStyle, newPost } from './lib/defaults.js';
import { kvGet, kvSet, listPosts, savePost } from './lib/db.js';
import { api } from './lib/api.js';
import Editor from './pages/Editor.jsx';
import PostList from './pages/PostList.jsx';
import StylePage from './pages/StylePage.jsx';
import KeywordPage from './pages/KeywordPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import Dashboard from './pages/Dashboard.jsx';
import HistoryPage from './pages/HistoryPage.jsx';

const NAV = [
  { key: 'dashboard', icon: '🏡', label: '대시보드' },
  { key: 'new', icon: '✏️', label: '새 포스팅 작성' },
  { key: 'tab:photos', icon: '🖼️', label: '사진 분석' },
  { key: 'tab:research', icon: '🔎', label: '매장 정보 조사' },
  { key: 'tab:edit', icon: '📝', label: '블로그 원고 편집' },
  { key: 'tab:preview', icon: '📱', label: '포스팅 미리보기' },
  { key: 'drafts', icon: '🗂️', label: '임시 저장 글' },
  { key: 'history', icon: '🕘', label: '작성 이력' },
  { key: 'style', icon: '🎨', label: '블로그 스타일 관리' },
  { key: 'keywords', icon: '🔑', label: '키워드 검사' },
  { key: 'settings', icon: '⚙️', label: '환경 설정' },
];

function parseHash() {
  const h = window.location.hash.replace(/^#\/?/, '');
  const [page, id, tab] = h.split('/');
  return { page: page || 'dashboard', id, tab };
}

export default function App() {
  const [route, setRoute] = useState(parseHash());
  const [style, setStyleState] = useState(null);
  const [settings, setSettingsState] = useState(null);
  const [health, setHealth] = useState(null);
  const [counts, setCounts] = useState({ drafts: 0, done: 0 });
  const [toastMsg, setToastMsg] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  useEffect(() => {
    (async () => {
      const [s, st] = await Promise.all([kvGet('style'), kvGet('settings')]);
      const migrated = migrateStyle(s);
      setStyleState(migrated);
      if (!s || (s.version || 1) < migrated.version) kvSet('style', migrated).catch(() => {});
      setSettingsState({ ...DEFAULT_SETTINGS, ...(st || {}) });
    })();
    api('health')
      .then(setHealth)
      .catch((e) => setHealth({ ok: false, configured: false, error: e.message }));
  }, []);

  const refreshCounts = useCallback(async () => {
    const all = await listPosts();
    setCounts({ drafts: all.filter((p) => p.status !== 'done').length, done: all.filter((p) => p.status === 'done').length });
  }, []);
  useEffect(() => {
    refreshCounts();
  }, [route, refreshCounts]);

  const setStyle = useCallback(async (next) => {
    setStyleState(next);
    await kvSet('style', next);
  }, []);
  const setSettings = useCallback(async (next) => {
    setSettingsState(next);
    await kvSet('settings', next);
  }, []);

  const toast = useCallback((m) => {
    setToastMsg(m);
    clearTimeout(window.__toastT);
    window.__toastT = setTimeout(() => setToastMsg(''), 2200);
  }, []);

  const go = (hash) => {
    window.location.hash = hash;
    setMenuOpen(false);
  };

  const startNew = async () => {
    // 비어 있는 초안이 있으면 재사용 (빈 포스팅이 쌓이지 않게)
    const empty = (await listPosts()).find((x) => !x.input?.name && !x.input?.address && !x.photos?.length && !x.sections?.length);
    if (empty) return go(`/edit/${empty.id}`);
    const p = newPost();
    p.mode = settings?.defaultMode || 'oneclick';
    await savePost(p);
    go(`/edit/${p.id}`);
  };

  // 첫 화면(#/new)이면 새 포스팅 자동 생성
  useEffect(() => {
    if (route.page === 'new' && settings) startNew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.page, settings]);

  if (!style || !settings) return <div className="empty">불러오는 중…</div>;

  const activeKey = route.page === 'edit' ? (route.tab && route.tab !== 'input' ? `tab:${route.tab}` : 'new') : route.page;

  // 사진 분석·매장 정보·원고 편집·미리보기 메뉴 → 지금 작업 중인 포스팅의 해당 탭
  const openTab = async (tab) => {
    let id = route.page === 'edit' ? route.id : await kvGet('currentPost');
    const all = await listPosts();
    if (!id || !all.some((p) => p.id === id)) id = all.filter((p) => p.status !== 'done').sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))[0]?.id;
    if (!id) return startNew();
    go(`/edit/${id}/${tab}`);
  };
  const ctx = { style, setStyle, settings, setSettings, health, toast, refreshCounts, go };

  let page = null;
  if (route.page === 'edit' && route.id) page = <Editor key={route.id} postId={route.id} tab={route.tab || 'input'} />;
  else if (route.page === 'dashboard') page = <Dashboard startNew={startNew} />;
  else if (route.page === 'history') page = <HistoryPage />;
  else if (route.page === 'drafts') page = <PostList kind="drafts" />;
  else if (route.page === 'done') page = <PostList kind="done" />;
  else if (route.page === 'style') page = <StylePage />;
  else if (route.page === 'keywords') page = <KeywordPage />;
  else if (route.page === 'settings') page = <SettingsPage />;
  else page = <div className="empty">새 포스팅 준비 중…</div>;

  return (
    <AppCtx.Provider value={ctx}>
      <div className="app">
        <div className="topbar">
          <button aria-label="메뉴 열기" onClick={() => setMenuOpen(true)}>
            ☰
          </button>
          <b>🌿 깨비의 AI 블로그 메이트</b>
        </div>
        {menuOpen && <div className="scrim" onClick={() => setMenuOpen(false)} />}
        <aside className={`sidebar ${menuOpen ? 'open' : ''}`}>
          <div className="brand">
            <b>🌿 깨비의 AI 블로그 메이트</b>
            <small>나만을 위한 블로그 원고 작업실</small>
          </div>
          {NAV.map((n) => (
            <button
              key={n.key}
              className={`nav-item ${activeKey === n.key ? 'active' : ''}`}
              onClick={() => (n.key === 'new' ? startNew() : n.key.startsWith('tab:') ? (setMenuOpen(false), openTab(n.key.slice(4))) : go(`/${n.key}`))}
            >
              <span>{n.icon}</span>
              {n.label}
              {n.key === 'drafts' && <span className="count">{counts.drafts}</span>}
              {n.key === 'history' && <span className="count">{counts.done}</span>}
            </button>
          ))}
          <div className="api-state">
            <span className={`dot ${health?.configured ? 'on' : ''}`} />
            {health == null
              ? '서버 확인 중'
              : health.configured
                ? `AI 연결됨 · ${health.model}`
                : health.error
                  ? '앱 서버 연결 안 됨'
                  : 'AI 미연결 (API 키 필요)'}
          </div>
        </aside>
        <main className="main">{page}</main>
        {toastMsg && <div className="toast">{toastMsg}</div>}
      </div>
    </AppCtx.Provider>
  );
}

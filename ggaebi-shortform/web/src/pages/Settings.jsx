import React, { useState } from 'react';
import { api, useAsync, fmtBytes } from '../api.js';
import { useApp } from '../App.jsx';
import { Badge } from '../components/common.jsx';

const KEY_GUIDE = {
  ANTHROPIC_API_KEY: { url: 'https://console.anthropic.com/settings/keys', what: '블로그 분석, 사진 분석, 영상 기획, 후킹 문구·자막·게시글 작성', free: '없으면 규칙 기반 분석으로 대체 (품질 낮음)' },
  GOOGLE_TTS_API_KEY: { url: 'https://console.cloud.google.com/apis/library/texttospeech.googleapis.com', what: 'AI 내레이션 (한국어 Neural2/WaveNet 음성)', free: '내레이션 없이 제작 (기본값)' },
  RUNWAY_API_KEY: { url: 'https://dev.runwayml.com/', what: 'AI 이미지 투 비디오 (선택, 유료)', free: '원본 사진 기반 움직임 편집 (기본값, 무료)' },
  GEMINI_API_KEY: { url: 'https://aistudio.google.com/apikey', what: 'AI 엔딩 배경 이미지 생성 (선택, 유료 — 음식·사람·글자 없는 추상 배경만)', free: '스타일 색상·사진 블러 배경 (무료)' },
};

export default function Settings() {
  const { status, catalog, reloadStatus, reloadCatalog, toast } = useApp();
  const secrets = useAsync(() => api.get('/api/secrets'), []);
  const usage = useAsync(() => api.get('/api/usage'), []);
  const [vals, setVals] = useState({});
  const [test, setTest] = useState({});
  const s = status?.settings;

  const saveSetting = async (patch) => { await api.put('/api/settings', patch); reloadStatus(); toast('저장했어요'); };
  const saveKey = async (name) => {
    await api.put('/api/secrets', { name, value: vals[name] || '' });
    setVals({ ...vals, [name]: '' });
    secrets.reload();
    reloadStatus();
    reloadCatalog();
    toast(vals[name] ? '키를 저장했어요 (이 PC의 서버에만 저장)' : '키를 삭제했어요');
  };
  const testKey = async (name) => {
    setTest({ ...test, [name]: '확인 중…' });
    const r = await api.post('/api/secrets/test', { name });
    setTest({ ...test, [name]: r.message });
  };

  if (!s) return <div className="page"><p className="muted">불러오는 중…</p></div>;
  return (
    <div className="page">
      <div className="hero"><h1>환경 설정</h1><p>API 키, AI 모델, 기본값, 개인정보 동의를 설정해요.</p></div>
      <AppPower />
      <section className="card">
        <h2>API 키</h2>
        <p className="small muted">키는 이 PC에서 실행 중인 서버(data/secrets.json 또는 .env)에만 저장되고 화면(브라우저) 코드에는 전달되지 않아요. 저장 후에는 앞뒤 몇 글자만 보여요.</p>
        {(secrets.data || []).map((k) => (
          <div key={k.name} className="key-row">
            <div className="row space-between wrap">
              <div><b>{k.label}</b> {k.configured ? <Badge kind="ok">설정됨 {k.masked}</Badge> : <Badge kind="warn">미설정</Badge>} {k.source && <span className="small muted">({k.source})</span>}</div>
              <a className="small" href={KEY_GUIDE[k.name].url} target="_blank" rel="noreferrer">키 발급 페이지 ↗</a>
            </div>
            <div className="small muted">용도: {KEY_GUIDE[k.name].what} · 키가 없으면: {KEY_GUIDE[k.name].free}</div>
            <div className="row gap-xs">
              <input type="password" className="grow" placeholder={k.configured ? '새 키로 바꾸려면 입력' : '키 붙여넣기'} value={vals[k.name] || ''} onChange={(e) => setVals({ ...vals, [k.name]: e.target.value })} autoComplete="off" />
              <button className="btn small" disabled={!vals[k.name]} onClick={() => saveKey(k.name)}>저장</button>
              {k.configured && <button className="btn small" onClick={() => testKey(k.name)}>연결 확인</button>}
              {k.configured && k.source !== '환경 변수(.env)' && <button className="btn small ghost danger" onClick={() => { setVals({ ...vals, [k.name]: '' }); api.put('/api/secrets', { name: k.name, value: '' }).then(() => { secrets.reload(); reloadStatus(); }); }}>삭제</button>}
            </div>
            {test[k.name] && <div className="small">{test[k.name]}</div>}
          </div>
        ))}
      </section>
      <section className="card">
        <h2>AI 설정</h2>
        <label className="field">
          <span className="field-label">Claude 모델</span>
          <select value={s.claudeModel} onChange={(e) => saveSetting({ claudeModel: e.target.value })}>
            {Object.entries(catalog?.models || {}).map(([k, v]) => <option key={k} value={k}>{v.label} — 입력 ${v.in}/출력 ${v.out} (100만 토큰당)</option>)}
          </select>
        </label>
        <label className="field">
          <span className="field-label">AI 사고 깊이 (effort)</span>
          <select value={s.claudeEffort} onChange={(e) => saveSetting({ claudeEffort: e.target.value })}>
            <option value="low">낮음 (빠르고 저렴)</option><option value="medium">보통 (기본)</option><option value="high">높음 (느리고 비쌈)</option>
          </select>
        </label>
        <label className="check consent">
          <input type="checkbox" checked={!!s.allowPhotoUpload} onChange={(e) => saveSetting({ allowPhotoUpload: e.target.checked })} />
          <span><b>사진·영상 프레임을 외부 AI 서비스로 보내는 것에 동의해요.</b><br /><span className="small muted">켜면 사진 분류·피사체·자막 여백 분석을 위해 축소한 사진(긴 변 1024px)이 Anthropic(Claude)로, AI 이미지 투 비디오 사용 시 Runway로 전송돼요. 끄면 사진은 이 PC 안에서만 분석해요(선명도·밝기·중복·흔들림·피사체 위치). 블로그 글은 키가 있으면 Claude로 전송돼요.</span></span>
        </label>
      </section>
      <section className="card">
        <h2>기본값</h2>
        <div className="grid2">
          <label className="field"><span className="field-label">기본 플랫폼</span><select value={s.defaultPlatform} onChange={(e) => saveSetting({ defaultPlatform: e.target.value })}>{Object.entries(catalog?.platforms || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="field"><span className="field-label">기본 영상 길이</span><select value={String(s.defaultDuration)} onChange={(e) => saveSetting({ defaultDuration: e.target.value === 'auto' ? 'auto' : Number(e.target.value) })}>{[15, 20, 30, 45, 60].map((v) => <option key={v} value={v}>{v}초</option>)}<option value="auto">AI 자동 추천</option></select></label>
          <label className="field"><span className="field-label">기본 제작 모드</span><select value={s.defaultMode} onChange={(e) => saveSetting({ defaultMode: e.target.value })}><option value="oneclick">원클릭 자동 제작</option><option value="step">단계별 제작</option></select></label>
          <label className="field"><span className="field-label">렌더링 품질</span><select value={s.renderQuality} onChange={(e) => saveSetting({ renderQuality: e.target.value })}><option value="draft">빠른 확인용</option><option value="standard">표준</option><option value="high">고화질</option></select></label>
          <label className="check"><input type="checkbox" checked={s.sfxEnabled !== false} onChange={(e) => saveSetting({ sfxEnabled: e.target.checked })} /> 효과음 자동 삽입</label>
          <label className="check"><input type="checkbox" checked={s.autoCover !== false} onChange={(e) => saveSetting({ autoCover: e.target.checked })} /> 첫 장면에 후킹 커버 자동 넣기</label>
          <label className="field"><span className="field-label">AI 내레이션 기본값</span><select value={String(s.defaultNarration ?? 'auto')} onChange={(e) => saveSetting({ defaultNarration: e.target.value === 'auto' ? 'auto' : e.target.value === 'true' })}><option value="auto">Google TTS 키가 있으면 켜기 (추천)</option><option value="true">항상 켜기</option><option value="false">항상 끄기</option></select></label>
          <label className="check"><input type="checkbox" checked={s.reviewHookCover !== false} onChange={(e) => saveSetting({ reviewHookCover: e.target.checked })} /> 원클릭 제작 시 렌더링 전에 후킹 문구·썸네일 직접 고르기</label>
          <label className="check"><input type="checkbox" checked={s.autoOutro !== false} onChange={(e) => saveSetting({ autoOutro: e.target.checked })} /> 마무리(엔딩) 장면 자동 넣기</label>
          <label className="field"><span className="field-label">배경음악 기본값</span><select value={s.musicMode || 'fresh'} onChange={(e) => saveSetting({ musicMode: e.target.value })}><option value="fresh">영상마다 분위기에 맞는 새 곡 만들기 (추천 · 매번 다른 곡)</option><option value="library">라이브러리에서 고르기 (최근에 쓴 곡은 빼고)</option></select></label>
          <label className="field"><span className="field-label">엔딩 배경 기본값</span><select value={s.outroBg || 'color'} onChange={(e) => saveSetting({ outroBg: e.target.value })}><option value="color">스타일 색상 (무료)</option><option value="blur">사진 블러 (무료)</option><option value="ai">AI 생성 이미지 (Gemini, 영상당 약 $0.04 — 선택하면 비용 발생에 동의하는 거예요)</option></select></label>
        </div>
      </section>
      <section className="card">
        <h2>기능별 사용 가능 여부</h2>
        <table className="mini-table full">
          <tbody>
            <tr><td>영상 렌더링 (FFmpeg)</td><td>{status.ffmpeg.ok ? <Badge kind="ok">사용 가능</Badge> : <Badge kind="bad">불가</Badge>}</td><td className="small muted">{status.ffmpeg.ffmpeg}</td></tr>
            <tr><td>AI 블로그·사진 분석, 기획, 자막, 게시글</td><td>{status.ai.claude ? <Badge kind="ok">사용 가능</Badge> : <Badge kind="warn">규칙 기반으로 대체</Badge>}</td><td className="small muted">Claude API</td></tr>
            <tr><td>스크린샷 본문 인식</td><td>{status.ai.claude ? <Badge kind="ok">사용 가능</Badge> : <Badge kind="bad">불가</Badge>}</td><td className="small muted">Claude API 필요 — 대신 본문 붙여넣기 사용</td></tr>
            <tr><td>AI 내레이션</td><td>{status.ai.tts ? <Badge kind="ok">사용 가능</Badge> : <Badge kind="bad">불가</Badge>}</td><td className="small muted">Google Cloud TTS</td></tr>
            <tr><td>AI 이미지 투 비디오</td><td>{status.ai.i2v ? <Badge kind="ok">사용 가능</Badge> : <Badge kind="bad">불가</Badge>}</td><td className="small muted">Runway API</td></tr>
            <tr><td>AI 엔딩 배경 이미지</td><td>{status.ai.image ? <Badge kind="ok">사용 가능</Badge> : <Badge kind="warn">색상·블러 배경으로 대체</Badge>}</td><td className="small muted">Google Gemini API</td></tr>
            <tr><td>배경음악·효과음 (내장 합성)</td><td><Badge kind="ok">사용 가능</Badge></td><td className="small muted">외부 연결 불필요</td></tr>
          </tbody>
        </table>
      </section>
      <section className="card">
        <h2>최근 AI 사용량</h2>
        <p className="small">날짜별·영상별 비용 합계는 <a href="#/usage">💰 사용량·비용</a> 메뉴에서 볼 수 있어요.</p>
        {!usage.data?.length && <p className="small muted">이번 실행 중 AI 호출이 없어요.</p>}
        {usage.data?.length > 0 && (
          <table className="mini-table full">
            <thead><tr><th>시각</th><th>용도</th><th>모델</th><th>입력/출력 토큰</th><th>예상 비용</th></tr></thead>
            <tbody>{usage.data.slice().reverse().map((u, i) => <tr key={i}><td className="small">{new Date(u.at).toLocaleTimeString()}</td><td>{u.purpose}</td><td className="small">{u.model}</td><td className="small">{u.inputTokens}/{u.outputTokens}</td><td>${u.costUsd}</td></tr>)}</tbody>
          </table>
        )}
        <p className="small muted">데이터 폴더: {status.dataDir} · 프로젝트 용량 {fmtBytes(status.dataSize)}</p>
        {status.disk && (
          <p className="small" data-testid="disk-info">
            💾 남은 저장공간 <b>{fmtBytes(status.disk.free)}</b> / 전체 {fmtBytes(status.disk.total)}
            {status.disk.free < 1024 * 1024 * 1024 && <span className="muted"> — 1GB 아래면 렌더링이 실패할 수 있어요</span>}{' '}
            <button
              className="btn small"
              data-testid="storage-cleanup"
              onClick={async () => {
                const r = await api.post('/api/storage/cleanup', {});
                reloadStatus();
                toast(r.freed > 0 ? `렌더링 임시 파일 ${r.freedText} 정리했어요` : '정리할 임시 파일이 없어요');
              }}
            >
              🧹 임시 파일 정리
            </button>
          </p>
        )}
      </section>
    </div>
  );
}

/** 🖥️ 프로그램 실행·바로 열기: 주소, 바탕화면 아이콘, PC 켤 때 자동 실행, 끄기 */
function AppPower() {
  const { toast, me } = useApp();
  const sys = useAsync(() => api.get('/api/system'), []);
  const [busy, setBusy] = useState(false);
  if (me?.remote || !sys.data) return null;
  const local = (url, method, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-GG-Local': '1' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || '실패'); return j; });
  const d = sys.data;
  const addrs = [`http://ggaebi.localhost:${d.port}`, `http://localhost:${d.port}`];
  const copy = async (u) => { try { await navigator.clipboard.writeText(u); toast('주소를 복사했어요 📋 브라우저 즐겨찾기에 추가해 두세요'); } catch { window.prompt('이 주소를 복사해 주세요', u); } };
  const shutdown = async () => {
    if (!confirm('깨비 숏폼 메이커를 끌까요? 진행 중인 렌더링이 있으면 멈춰요. 다시 켜려면 바탕화면 아이콘이나 start 파일을 실행하면 돼요.')) return;
    try { await local('/api/system/shutdown', 'POST', {}); } catch (e) { return toast(e.message, 'err'); }
    document.body.innerHTML = '<div style="font-family:sans-serif;padding:40px;text-align:center"><h2>👋 깨비 숏폼 메이커를 껐어요</h2><p>다시 켜려면 바탕화면의 깨비 숏폼 메이커 아이콘이나 start 파일을 실행해 주세요. 이 탭은 닫아도 돼요.</p></div>';
  };
  const run = async (fn, ok) => { setBusy(true); try { await fn(); await sys.reload(); if (ok) toast(ok); } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); } };
  return (
    <section className="card">
      <h2>🖥️ 바로 열기·프로그램 실행 {d.background ? <Badge kind="ok">창 없이 실행 중</Badge> : <Badge kind="neutral">창에서 실행 중</Badge>}</h2>
      <p className="small">이 주소를 <b>브라우저 즐겨찾기</b>에 추가해 두면 폴더를 열 필요 없이 바로 들어올 수 있어요. 두 주소는 같은 곳이에요(이 PC에서만 열려요).</p>
      {addrs.map((u) => (
        <div key={u} className="row gap-xs wrap" style={{ marginBottom: 6 }}>
          <input className="grow mono" readOnly value={u} onFocus={(e) => e.target.select()} />
          <button className="btn small" onClick={() => copy(u)}>📋 복사</button>
        </div>
      ))}
      <div className="stack" style={{ marginTop: 8 }}>
        {d.support?.autoLaunch && (
          <label className="check small"><input type="checkbox" checked={!!d.autoLaunch} disabled={busy} onChange={(e) => run(() => local('/api/system/autolaunch', 'PUT', { on: e.target.checked }), e.target.checked ? 'PC를 켜면 깨비 숏폼 메이커가 창 없이 자동으로 켜져요' : '자동 실행을 껐어요')} /> <b>PC를 켤 때 자동으로 실행</b> (창 없이) — 켜 두면 즐겨찾기 주소가 언제나 바로 열려요</label>
        )}
        {d.support?.shortcut && (
          <div className="row gap-s wrap small">
            <span>{d.shortcut ? '✅ 바탕화면·시작 메뉴에 [깨비 숏폼 메이커] 아이콘이 있어요. 더블클릭하면 꺼져 있어도 켜고 열어요.' : '바탕화면·시작 메뉴 아이콘이 아직 없어요.'}</span>
            <button className="btn small" disabled={busy} onClick={() => run(() => local('/api/system/shortcut', 'POST', {}), '바탕화면·시작 메뉴에 아이콘을 만들었어요 🖱️')}>{d.shortcut ? '아이콘 다시 만들기' : '🖱️ 바탕화면 아이콘 만들기'}</button>
          </div>
        )}
        <p className="small muted">{d.background ? '지금은 창 없이 실행 중이라 검은 창을 닫아도 계속 실행돼요.' : '지금은 명령 창에서 직접 실행 중이라 그 창을 닫으면 꺼져요. start 파일이나 바탕화면 아이콘으로 켜면 창 없이 실행돼요.'}{d.background ? ` 기록 파일: ${d.logFile}` : ''}</p>
        <div><button className="btn ghost danger" onClick={shutdown}>⏻ 프로그램 끄기</button></div>
      </div>
    </section>
  );
}

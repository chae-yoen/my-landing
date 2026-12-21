import React, { useEffect, useState } from 'react';
import { Card, downloadText, useApp } from '../components/common.jsx';
import { clearPosts, listPosts, savePost, storageEstimate, kvDel, browserPostCount, migrateBrowserToServer, getStorageMode } from '../lib/db.js';
import { api } from '../lib/api.js';
import WriterCard from '../components/WriterCard.jsx';
import { formatUSD, getUsage, resetUsage, PRICES, WEB_SEARCH_PER_1000 } from '../lib/usage.js';

export default function SettingsPage() {
  const { settings, setSettings, health, toast, refreshCounts, style, setStyle } = useApp();
  const [h, setH] = useState(health);
  const [est, setEst] = useState(null);
  const [check, setCheck] = useState(null);
  const [usage, setUsage] = useState(null);
  useEffect(() => {
    getUsage().then(setUsage);
  }, []);
  const runCheck = async () => {
    setCheck({ loading: true });
    try {
      setCheck(await api('check'));
    } catch (e) {
      setCheck({ connected: false, error: { message: e.message } });
    }
  };
  const refresh = async () => {
    try {
      setH(await api('health'));
    } catch (e) {
      setH({ configured: false, error: e.message });
    }
    setEst(await storageEstimate());
  };
  useEffect(() => {
    refresh();
  }, []);

  const exportAll = async () => {
    const posts = await listPosts({ full: true });
    downloadText(`blog-mate-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), style, settings, posts }));
  };
  const importAll = async (file) => {
    try {
      const data = JSON.parse(await file.text());
      for (const p of data.posts || []) await savePost(p);
      if (data.style && confirm('백업에 들어있는 스타일 설정도 불러올까요?')) await setStyle(data.style);
      toast(`포스팅 ${data.posts?.length || 0}개를 불러왔어요`);
      refreshCounts();
    } catch (e) {
      toast(`백업 파일을 읽지 못했어요: ${e.message}`);
    }
  };
  const mb = (n) => (n / 1024 / 1024).toFixed(1);

  return (
    <div>
      <h1>⚙️ 환경 설정</h1>
      <p className="sub">AI 연결 상태, 데이터 저장·삭제, 개인정보 안내</p>

      <Card title="🤖 AI 연결 상태" actions={<><button className="btn sm primary" onClick={runCheck} disabled={check?.loading}>🔌 연결 테스트</button><button className="btn sm" onClick={refresh}>새로고침</button></>}>
        {check?.loading && <div className="progress"><span className="spinner" />Claude API에 키 확인 중</div>}
        {check && !check.loading && (
          <div className={`alert ${check.connected ? 'info' : 'error'}`} data-testid="check-result">
            <b>{check.connected ? '✅ 연결 성공! AI 기능을 쓸 수 있어요' : `❌ ${check.error?.message || '연결 실패'}`}</b>
            {check.info && (
              <div className="small" style={{ marginTop: 6 }}>
                키: {check.info.key} · 출처: {{ system: '컴퓨터 환경 변수 (.env 보다 우선 적용돼요)', '.env': '.env 파일', none: '없음' }[check.info.keySource]}
                {!check.info.envFileFound && ' · .env 파일을 찾지 못했어요 (blog-mate 폴더 안에 있어야 해요)'}
                {check.info.baseUrl && !/^https:\/\/api\.anthropic\.com\/?$/.test(check.info.baseUrl) && ` · API 주소가 ${check.info.baseUrl} 로 바뀌어 있어요`}
              </div>
            )}
            {!check.connected && check.info?.keySource === 'system' && (
              <div className="small">컴퓨터에 ANTHROPIC_API_KEY 환경 변수가 따로 있어서 .env 키 대신 그 키가 쓰이고 있어요. 윈도우 '시스템 환경 변수 편집'에서 지우거나 새 키로 바꿔 주세요</div>
            )}
            {check.error?.detail && <pre>{String(check.error.detail).slice(0, 300)}</pre>}
          </div>
        )}
        <table className="tbl">
          <tbody>
            <tr><td>앱 서버</td><td>{h?.error ? <span className="badge danger">연결 안 됨</span> : <span className="badge ok">연결됨</span>}</td></tr>
            <tr><td>Claude API 키</td><td>{h?.configured ? <span className="badge ok">설정됨</span> : <span className="badge danger">없음</span>}</td></tr>
            <tr><td>모델</td><td>{h?.model || '-'}</td></tr>
            <tr><td>OpenAI API 키 (GPT 글쓰기)</td><td>{h?.providers?.openai ? <span className="badge ok">연결됨</span> : <span className="badge">키 없음 (선택)</span>}</td></tr>
            <tr><td>네이버 검색 API · API HUB (장소 확인)</td><td>{h?.providers?.naverSearch ? <span className="badge ok">연결됨</span> : <span className="badge">키 없음 (선택)</span>}</td></tr>
            <tr><td>카카오 로컬 API (장소 확인)</td><td>{h?.providers?.kakaoLocal ? <span className="badge ok">연결됨</span> : <span className="badge">키 없음 (선택)</span>}</td></tr>
            <tr><td>네이버 검색광고 API (검색량)</td><td>{h?.providers?.naverAd ? <span className="badge ok">연결됨</span> : <span className="badge">키 없음 (선택)</span>}</td></tr>
            <tr><td>매장 정보 웹 검색</td><td>{h?.webSearch ? <span className="badge ok">사용</span> : <span className="badge warn">사용 안 함 → 매장 정보 직접 입력</span>}</td></tr>
          </tbody>
        </table>
        {!h?.configured && (
          <div className="alert info" style={{ marginTop: 12 }}>
            <b>API 키 설정 방법</b>
            <ol style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              <li>console.anthropic.com 에서 API 키를 만들어요</li>
              <li>blog-mate 폴더의 <code>.env.example</code>을 복사해 <code>.env</code>를 만들고 <code>ANTHROPIC_API_KEY=</code> 뒤에 키를 붙여넣어요</li>
              <li>터미널에서 서버를 껐다가 <code>npm run dev</code>로 다시 실행해요</li>
            </ol>
            API 키는 서버(.env)에만 있고 브라우저에는 전달되지 않아요. 웹 검색은 Claude 콘솔에서 웹 검색 사용이 허용된 키여야 해요
          </div>
        )}
      </Card>

      <Card title="💰 API 사용량 (추정)" actions={<button className="btn sm" onClick={async () => { if (confirm('사용량 기록을 지울까요?')) { await resetUsage(); setUsage(null); } }}>기록 지우기</button>}>
        <div className="stat-grid">
          <div className="stat"><span className="small">전체 비용</span><b>{formatUSD(usage?.totalCost || 0)}</b></div>
          <div className="stat"><span className="small">호출 수</span><b>{usage?.calls || 0}</b></div>
          <div className="stat"><span className="small">입력/출력 토큰</span><b style={{ fontSize: 16 }}>{(usage?.input || 0).toLocaleString()} / {(usage?.output || 0).toLocaleString()}</b></div>
          <div className="stat"><span className="small">웹 검색</span><b>{usage?.webSearches || 0}회</b></div>
        </div>
        {usage?.byTask && (
          <p className="small">
            작업별: {Object.entries(usage.byTask).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${formatUSD(v)}`).join(' · ')}
          </p>
        )}
        <p className="small">
          토큰 수 × 모델 가격(100만 토큰당 입력 ${PRICES['claude-opus-5-5'].input}·출력 ${PRICES['claude-opus-5-5'].output}달러, claude-opus-5-5 기준) + 웹 검색 1,000회당 ${WEB_SEARCH_PER_1000}달러로 계산한 추정치예요.
          정확한 청구 금액은 console.anthropic.com 에서 확인해 주세요. 같은 사진은 다시 분석하지 않아서 비용이 중복으로 나가지 않아요
        </p>
      </Card>

      <Card title="🔌 추가 API 키 발급 방법 (모두 선택)">
        <ol style={{ paddingLeft: 18, margin: 0, lineHeight: 1.8 }} className="small">
          <li><b>네이버 검색 API</b> (2026년부터 네이버 클라우드 플랫폼으로 이전): ncloud.com 가입·로그인 → 콘솔에서 <b>NAVER API HUB</b> 이용 신청 → Application 등록(검색 API 선택) → 인증 정보의 Client ID, Client Secret 을 .env 의 NAVER_CLIENT_ID, NAVER_CLIENT_SECRET 에 넣기 (예전 개발자센터 키도 2027년 6월까지는 그대로 돼요)</li>
          <li><b>카카오 로컬 API</b>: developers.kakao.com → 내 애플리케이션 → 애플리케이션 추가 → <b>REST API 키</b>를 KAKAO_REST_API_KEY 에 넣기 (카카오맵 사용 설정이 필요할 수 있어요)</li>
          <li><b>네이버 검색광고 API</b>: searchad.naver.com 가입(광고비 없이 가능) → 도구 → <b>API 사용 관리</b> → 엑세스라이선스, 비밀키, CUSTOMER_ID 를 NAVER_AD_API_KEY, NAVER_AD_SECRET, NAVER_AD_CUSTOMER_ID 에 넣기</li>
        </ol>
        <p className="small">키를 넣은 뒤에는 서버를 껐다 켜 주세요 (stop.bat → 바탕화면 아이콘). 키는 서버 .env 에만 있고 브라우저로 전달되지 않아요</p>
      </Card>

      <WriterCard />

      <Card title="🛠️ 작업 기본값">
        <div className="grid2">
          <label className="field">
            <span>기본 생성 모드</span>
            <select className="input" value={settings.defaultMode} onChange={(e) => setSettings({ ...settings, defaultMode: e.target.value })}>
              <option value="oneclick">원클릭 자동 생성</option>
              <option value="step">단계별 생성</option>
            </select>
          </label>
          <label className="field">
            <span>사진 저장·분석 크기 (긴 변, px)</span>
            <select className="input" value={settings.imageMaxSize} onChange={(e) => setSettings({ ...settings, imageMaxSize: Number(e.target.value) })}>
              <option value={1024}>1024 (가볍게)</option>
              <option value={1568}>1568 (권장)</option>
              <option value={2000}>2000 (메뉴판 글자가 작을 때)</option>
            </select>
          </label>
        </div>
      </Card>

      <CloudCard health={h} toast={toast} refreshCounts={refreshCounts} />

      <Card title="🔒 데이터 저장과 개인정보 안내">
        <ul style={{ paddingLeft: 18, margin: 0, lineHeight: 1.8 }}>
          <li><b>저장 위치</b>: {getStorageMode() === 'server' ? <>포스팅·사진·스타일은 <b>클라우드 서버 디스크</b>에 사용자별로 저장돼요 (비밀번호로 로그인한 사람만 볼 수 있어요)</> : <>포스팅·사진·스타일은 <b>지금 쓰는 브라우저(IndexedDB)</b>에만 저장돼요</>}</li>
          <li><b>외부 전송</b>: AI 기능을 쓸 때만 해당 작업에 필요한 데이터가 Anthropic의 Claude API로 전송돼요
            <ul style={{ paddingLeft: 18 }}>
              <li>사진 분석: 사진 (축소된 JPEG)</li>
              <li>매장 조사: 가게명, 주소 (Claude가 웹 검색 수행)</li>
              <li>원고 생성: 입력한 정보, 사진 분석 결과(사진 자체는 아님), 스타일 규칙과 참고 원고</li>
              <li>스타일 분석: 등록한 참고 원고와 스크린샷</li>
            </ul>
          </li>
          <li>Anthropic API로 보낸 데이터의 보관 정책은 Anthropic 상업 약관·개인정보 처리방침을 따라요 (API 데이터는 기본적으로 모델 학습에 쓰이지 않아요)</li>
          <li>사진 속 다른 손님 얼굴, 차량 번호판 등 개인정보는 올리기 전에 가려 주세요</li>
          <li>브라우저 데이터를 지우면 저장된 포스팅도 지워져요. 중요한 글은 백업해 두세요</li>
        </ul>
        {est && <p className="small">현재 사용량: 약 {mb(est.usage)}MB{est.quota ? ` / 가능 ${mb(est.quota)}MB` : ' (서버 디스크)'}</p>}
      </Card>

      <Card title="💾 백업 · 삭제">
        <div className="row">
          <button className="btn" onClick={exportAll}>전체 백업 (JSON)</button>
          <label className="btn">
            백업 불러오기
            <input type="file" accept=".json" hidden onChange={(e) => e.target.files[0] && importAll(e.target.files[0])} />
          </label>
          <button
            className="btn danger"
            onClick={async () => {
              if (!confirm('작성 완료된 포스팅의 사진을 모두 지울까요? 원고 텍스트는 남아요')) return;
              const posts = await listPosts();
              let n = 0;
              for (const p of posts) if (p.status === 'done' && p.photos?.length) { n += p.photos.length; await savePost({ ...p, photos: p.photos.map((ph) => ({ ...ph, dataUrl: '' })) }); }
              toast(`사진 ${n}장을 지웠어요`);
              refresh();
            }}
          >
            완료 포스팅 사진만 삭제
          </button>
          <button
            className="btn danger"
            onClick={async () => {
              if (!confirm('모든 포스팅과 사진을 삭제할까요? 되돌릴 수 없어요')) return;
              await clearPosts();
              refreshCounts();
              toast('모든 포스팅을 삭제했어요');
              refresh();
            }}
          >
            모든 포스팅 삭제
          </button>
          <button
            className="btn danger"
            onClick={async () => {
              if (!confirm('스타일 설정(참고 원고, 스크린샷, 학습 규칙 포함)을 모두 지우고 기본값으로 돌릴까요?')) return;
              await kvDel('style');
              location.reload();
            }}
          >
            스타일 설정 초기화
          </button>
        </div>
      </Card>
    </div>
  );
}

function CloudCard({ health, toast, refreshCounts }) {
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState('');
  const server = health?.storage === 'server';
  useEffect(() => {
    if (server) browserPostCount().then(setCount).catch(() => setCount(0));
  }, [server]);
  return (
    <Card title="☁️ 클라우드 · 여러 기기에서 쓰기">
      {health?.cloud ? (
        <p className="small">지금 <b>클라우드 버전</b>이에요. 폰·노트북 어디서든 이 주소로 열 수 있고, GitHub에 새 버전이 올라가면 자동으로 업데이트돼요. 네이버 자동 입력은 PC 버전에서만 돼요</p>
      ) : health?.remote ? (
        <p className="small">이 PC 버전은 <b>클라우드({health.remote})</b>의 글을 그대로 불러와서 쓰고 있어요. 여기서 네이버 자동 입력을 하면 돼요</p>
      ) : (
        <p className="small">
          지금은 <b>PC 버전</b>이라 글이 이 브라우저에만 있어요. Render에 클라우드 버전을 올리면 폰에서도 쓰고 공유 링크도 만들 수 있어요 (README의 '클라우드 버전' 참고).
          클라우드를 만든 뒤 이 PC의 .env 에 REMOTE_URL, REMOTE_USER, REMOTE_PASSWORD 를 넣으면 PC 버전도 클라우드 글을 같이 써요
        </p>
      )}
      {server && count > 0 && (
        <div className="alert info">
          이 브라우저에 예전 PC 버전으로 쓴 글이 {count}개 있어요.
          <button
            className="btn sm primary"
            style={{ marginLeft: 8 }}
            disabled={!!busy}
            onClick={async () => {
              if (!confirm(`이 브라우저의 글 ${count}개와 스타일 설정을 클라우드로 복사할까요? (같은 글은 덮어써요)`)) return;
              setBusy('옮기는 중');
              try {
                const n = await migrateBrowserToServer((i, total) => setBusy(`옮기는 중 ${i}/${total}`));
                toast(`글 ${n}개를 클라우드로 옮겼어요`);
                refreshCounts();
              } catch (e) {
                toast(`옮기지 못했어요: ${e.message}`);
              } finally {
                setBusy('');
              }
            }}
          >
            {busy || '클라우드로 옮기기'}
          </button>
        </div>
      )}
    </Card>
  );
}

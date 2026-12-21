import React, { useEffect, useRef, useState } from 'react';
import { Busy, Card, CopyButton, ErrorBox, useApp, useTask } from './common.jsx';
import { api } from '../lib/api.js';
import { buildHashtagLine, buildNaverBlocks } from '../lib/compose.js';
import { bookmarkletFullHref, bookmarkletHref, bridgeClipboardText, buildBridgePayload, NAVER_BASE, naverWriteUrl, practicePayload, setBridgeStatusHandler, startNaverBridge } from '../lib/naverBridge.js';

/** 네이버 블로그로 보내기: 깨비 PC에서 브라우저를 띄워 글쓰기 화면에 자동 입력 → 임시저장 (발행은 직접) */
export default function NaverPublish({ post, setPost, style }) {
  const { settings, setSettings, toast, health } = useApp();
  const t = useTask();
  const [live, setLive] = useState('');
  const [report, setReport] = useState(post.naverReport || null);
  const timer = useRef(null);
  const blogId = settings.naverBlogId || 'ggaeb_ee';
  const withPhotos = settings.naverWithPhotos !== false;
  const saveAsDraft = settings.naverSaveDraft !== false;

  useEffect(() => () => clearInterval(timer.current), []);
  const poll = (on) => {
    clearInterval(timer.current);
    if (!on) return setLive('');
    timer.current = setInterval(() => api('naver/status').then((s) => setLive(s.message)).catch(() => {}), 1500);
  };

  const send = () =>
    t.run('네이버 글쓰기 창 여는 중', async () => {
      const blocks = buildNaverBlocks(post, style);
      const byId = new Map(post.photos.map((p) => [p.id, p]));
      const payload = blocks.map((b) =>
        b.type === 'photos'
          ? { type: 'photos', rows: b.rows, files: b.ids.map((id) => byId.get(id)).filter((p) => p?.dataUrl).map((p) => ({ name: p.name || 'photo', dataUrl: p.dataUrl })) }
          : b,
      );
      poll(true);
      try {
        const r = await api('naver/publish', { blogId, title: post.title, blocks: payload, withPhotos, saveAsDraft });
        setReport(r.report);
        setPost((p) => ({ ...p, naverSentAt: new Date().toISOString(), naverReport: r.report }));
        toast(r.report?.saved ? '네이버에 넣고 임시저장했어요! 확인하고 직접 발행해 주세요' : '네이버 글쓰기 창에 다 넣었어요! 확인해 주세요');
      } finally {
        poll(false);
      }
    });

  const login = () => t.run('로그인 창 여는 중', async () => {
    await api('naver/login', {});
    toast('열린 창에서 네이버에 로그인해 주세요. 다음부터는 로그인이 기억돼요');
  });

  if (health && health.naverAutomation === false) return <BridgePublish post={post} setPost={setPost} style={style} />;
  return (
    <Card title="🟢 네이버 블로그로 보내기" id="naver" hint="이 PC에서 크롬 창을 열어 글쓰기 화면에 자동으로 넣어요 · 발행은 직접">
      <Busy label={t.busy && (live || t.busy)} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      <div className="row">
        <label className="field" style={{ width: 200 }}>
          <span>네이버 블로그 아이디</span>
          <input className="input" value={blogId} onChange={(ev) => setSettings({ ...settings, naverBlogId: ev.target.value.trim() })} />
        </label>
        <div className="col" style={{ marginTop: 14 }}>
          <label className="row small">
            <input type="checkbox" checked={withPhotos} onChange={(ev) => setSettings({ ...settings, naverWithPhotos: ev.target.checked })} />
            사진도 순서대로 넣기
          </label>
          <label className="row small">
            <input type="checkbox" checked={saveAsDraft} onChange={(ev) => setSettings({ ...settings, naverSaveDraft: ev.target.checked })} />
            다 넣은 뒤 임시저장 (공개 발행은 하지 않아요)
          </label>
        </div>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary big" onClick={send} disabled={!!t.busy || !post.sections.length || !post.title || !blogId} data-testid="naver-send">
          🟢 네이버 글쓰기에 넣기
        </button>
        <button className="btn" onClick={login} disabled={!!t.busy}>
          🔑 네이버 로그인 창 열기
        </button>
        <CopyButton className="btn" text={buildHashtagLine(post)} label="태그 복사" />
      </div>
      {!post.title && <p className="small">제목을 먼저 정해 주세요</p>}

      {report && <NaverReport report={report} post={post} style={style} />}
      <ul className="small" style={{ paddingLeft: 18, margin: '10px 0 0' }}>
        <li>처음 한 번은 열린 창에서 직접 로그인해 주세요. 비밀번호는 저장하지 않아요 (로그인 상태만 사용자 폴더의 .ggaebi-blog-mate 에 남아요)</li>
        <li>네이버 공식 글쓰기 API는 2020년에 종료돼서, 깨비가 로그인한 브라우저 화면에 대신 입력하는 방식이에요. 캡차·보안 인증은 우회하지 않아요</li>
        <li>네이버 화면이 바뀌면 실패할 수 있어요. 그때는 사용자 폴더의 .ggaebi-blog-mate/naver-debug.png 화면을 보내 주세요</li>
        <li>자동 입력은 네이버 이용약관상 제한될 수 있어요. 짧은 시간에 여러 글을 연달아 올리지 마세요</li>
      </ul>
    </Card>
  );
}

function NaverReport({ report, post, style }) {
  const a = report?.after;
  const e = report?.expected;
  return (
        <div className="alert info" style={{ marginTop: 12 }} data-testid="naver-report">
          <b>마지막으로 넣은 결과 {post.naverSentAt && `(${new Date(post.naverSentAt).toLocaleString('ko-KR')})`}</b>
          {a ? (
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              <li>가운데 정렬: 문단 {a.paragraphs}개 중 {a.centered}개 {a.centered < a.paragraphs * 0.9 && style.design?.align !== 'left' ? '→ ⚠️ 본문 전체 선택(Ctrl+A) 후 가운데 정렬을 한 번 눌러 주세요' : '✅'}</li>
              <li>굵은 소제목: {a.bold}개 (넣은 소제목·제목 줄 {e?.headings}개) {a.bold < (e?.headings || 0) ? '→ ⚠️ 굵게가 빠진 소제목은 직접 굵게 해 주세요' : '✅'}</li>
              <li>구분선: {a.dividers}개 / {e?.dividers}개 {report.manual?.dividersFailed ? `→ ⚠️ ${report.manual.dividersFailed}개는 직접 넣어 주세요` : '✅'}</li>
              <li>사진: {a.images}장 / {e?.images}장 {a.images < (e?.images || 0) ? '→ ⚠️ 빠진 사진이 있어요' : '✅'}</li>
            </ul>
          ) : (
            <p className="small">에디터 내용을 다시 읽지 못했어요. 창에서 직접 확인해 주세요</p>
          )}
          <div className="small" style={{ marginTop: 6 }}>
            직접 해야 하는 것: 스티커 {report.manual?.stickers || 0}개 · 지도 {report.manual?.maps || 0}개
            {report.manual?.pairs ? ` · 사진 2장 묶기 ${report.manual.pairs}곳` : ''}
            {report.manual?.photosFailed ? ` · 빠진 사진 ${report.manual.photosFailed}장` : ''} · 발행 화면에서 태그 붙여넣기 · {report.saved ? '임시저장 완료 ✅' : '임시저장은 직접 눌러 주세요'}
          </div>
        </div>
  );
}

// 서식 없는 그대로 복사 (북마크 주소·자동입력 데이터용)
const copyRaw = (t) => (navigator.clipboard?.writeText ? navigator.clipboard.writeText(t).then(() => true, () => false) : Promise.resolve(false));

/** 클라우드 버전: 북마크 버튼(깨비 브라우저 안에서 실행)으로 네이버 글쓰기 화면에 넣기 */
function BridgePublish({ post, setPost, style }) {
  const { settings, setSettings, toast, health } = useApp();
  const [live, setLive] = useState(null);
  const [report, setReport] = useState(post.naverReport || null);
  const [showGuide, setShowGuide] = useState(false);
  const [diag, setDiag] = useState(null);
  const linkRef = useRef(null);
  const waitTimer = useRef(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const blogId = settings.naverBlogId || 'ggaeb_ee';
  const withPhotos = settings.naverWithPhotos !== false;
  const saveAsDraft = settings.naverSaveDraft !== false;
  const origin = window.location.origin;
  const href = bookmarkletHref(origin);
  const installed = !!settings.naverBookmarkletOk;
  const standalone = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;

  // React 가 javascript: 주소를 막으므로 직접 넣음
  useEffect(() => {
    linkRef.current?.setAttribute('href', href);
  }, [href, installed, showGuide]);

  // 이 화면에서 북마크를 눌러보면 설치 확인
  useEffect(() => {
    const on = (ev) => {
      if (ev.source !== window || ev.origin !== origin || ev.data?.ggaebi !== 'installed') return;
      setSettings({ ...settingsRef.current, naverBookmarkletOk: new Date().toISOString() });
      setShowGuide(false);
      toast('북마크 설치 완료! 이제 [네이버 자동입력 시작]을 눌러 주세요');
    };
    window.addEventListener('message', on);
    return () => {
      window.removeEventListener('message', on);
      clearTimeout(waitTimer.current);
    };
  }, []);

  const onStatus = (d) => {
    clearTimeout(waitTimer.current);
    setLive(d);
    if (d.diag || d.report?.diag) setDiag(d.diag || d.report.diag);
    if ((d.state === 'done' || d.state === 'partial') && d.report) {
      if (!d.report.practice) {
        setReport(d.report);
        setPost((p) => ({ ...p, naverSentAt: new Date().toISOString(), naverReport: d.report }));
      } else setReport({ ...d.report, practice: true });
      toast(d.report.practice ? '연습 성공! 네이버 탭의 연습 글은 저장하지 말고 닫아 주세요' : '네이버 글쓰기 창에 다 넣었어요! 확인하고 직접 발행해 주세요');
    }
  };
  useEffect(() => {
    setBridgeStatusHandler(onStatus);
  });

  const open = (payload) => {
    // 블로그 메이트 탭과 연결이 끊겨도 북마크가 읽을 수 있게 클립보드에도 넣어둠
    copyRaw(bridgeClipboardText(payload)).catch(() => {});
    try {
      startNaverBridge({ url: naverWriteUrl(blogId, health?.naverBase || NAVER_BASE), payload, onStatus });
    } catch (e) {
      toast(e.message);
      setLive({ state: 'error', message: e.message });
      return;
    }
    setLive({ state: 'waiting', message: '네이버 탭이 열렸어요! 글쓰기 화면이 다 뜨면 북마크바의 [🐰 깨비 자동입력]을 눌러 주세요' });
    clearTimeout(waitTimer.current);
    waitTimer.current = setTimeout(
      () =>
        setLive({
          state: 'error',
          message: installed
            ? '아직 북마크 신호가 없어요. 네이버 탭에서 글쓰기 화면이 뜬 다음 북마크바의 [🐰 깨비 자동입력]을 눌러 주세요 (로그인 화면이면 먼저 로그인)'
            : '북마크가 아직 설치 안 된 것 같아요. 아래 [북마크 설치 방법]대로 먼저 설치해 주세요',
        }),
      40000,
    );
  };
  const start = () => open(buildBridgePayload(post, style, { withPhotos, saveAsDraft }));
  const practice = () => open(practicePayload());
  const copyData = async () => {
    const ok = await copyRaw(bridgeClipboardText(buildBridgePayload(post, style, { withPhotos, saveAsDraft })));
    toast(ok ? '복사했어요! 열어둔 네이버 글쓰기 탭에서 북마크를 눌러 주세요 (클립보드 허용 → 허용)' : '복사에 실패했어요');
  };
  const why = !blogId ? '네이버 블로그 아이디를 넣어 주세요' : !post.title ? '제목을 먼저 정해 주세요 (편집 탭 → 제목)' : !post.sections.length ? '본문을 먼저 만들어 주세요 (편집 탭)' : '';
  const guide = !installed || showGuide;

  return (
    <Card title="🟢 네이버 블로그로 보내기" id="naver" hint="깨비 크롬(엣지)에서 북마크 버튼 한 번으로 글쓰기 화면에 넣어요 · 발행은 직접">
      <div className="row">
        <label className="field" style={{ width: 200 }}>
          <span>네이버 블로그 아이디</span>
          <input className="input" value={blogId} onChange={(ev) => setSettings({ ...settings, naverBlogId: ev.target.value.trim() })} />
        </label>
        <div className="col" style={{ marginTop: 14 }}>
          <label className="row small">
            <input type="checkbox" checked={withPhotos} onChange={(ev) => setSettings({ ...settings, naverWithPhotos: ev.target.checked })} />
            사진도 순서대로 넣기
          </label>
          <label className="row small">
            <input type="checkbox" checked={saveAsDraft} onChange={(ev) => setSettings({ ...settings, naverSaveDraft: ev.target.checked })} />
            다 넣은 뒤 임시저장 (공개 발행은 하지 않아요)
          </label>
        </div>
      </div>

      {guide ? (
        <div className="alert warn" style={{ marginTop: 10 }} data-testid="naver-install-guide">
          <b>🔖 북마크 설치 방법 (처음 한 번만, PC 크롬·엣지)</b>
          <ol style={{ margin: '6px 0 0', paddingLeft: 20, lineHeight: 1.7 }}>
            <li>
              북마크바 켜기: 키보드 <b>Ctrl + Shift + B</b> (주소창 바로 아래에 회색 줄이 생겨요)
            </li>
            <li>
              아래 분홍 버튼을 마우스로 <b>꾹 누른 채</b> 그 북마크바로 끌어다 놓기
              <div className="row" style={{ margin: '6px 0', alignItems: 'center' }}>
                <a
                  ref={linkRef}
                  className="btn primary"
                  data-testid="naver-bookmarklet"
                  style={{ textDecoration: 'none', cursor: 'grab' }}
                  draggable
                  onClick={(ev) => {
                    ev.preventDefault();
                    toast('여기서 누르는 게 아니라, 꾹 눌러서 북마크바로 끌어다 놓아 주세요');
                  }}
                >
                  🐰 깨비 자동입력
                </a>
              </div>
            </li>
            <li>
              북마크바에 생긴 <b>🐰 깨비 자동입력</b>을 <b>지금 이 화면에서</b> 한 번 눌러보기 → "설치 완료" 창이 뜨면 성공!
            </li>
          </ol>
          <details style={{ marginTop: 6 }}>
            <summary className="small" style={{ cursor: 'pointer' }}>
              끌어다 놓기가 안 되면 (바탕화면·홈 앱 창으로 열었을 때 포함)
            </summary>
            <ol className="small" style={{ margin: '6px 0 0', paddingLeft: 20, lineHeight: 1.7 }}>
              <li>
                <button
                  className="btn sm"
                  onClick={async () => toast((await copyRaw(href)) ? '북마크 주소를 복사했어요' : '복사에 실패했어요')}
                  data-testid="naver-bookmarklet-copy"
                >
                  📋 북마크 주소 복사
                </button>
              </li>
              <li>크롬 북마크바 빈 곳에서 마우스 오른쪽 클릭 → <b>페이지 추가</b> (엣지는 "즐겨찾기 추가")</li>
              <li>이름: <b>깨비 자동입력</b> / URL: 칸을 비우고 <b>Ctrl + V</b> 붙여넣기 → 저장</li>
              <li>이 화면에서 그 북마크를 한 번 눌러서 "설치 완료"가 뜨는지 확인</li>
            </ol>
            <p className="small" style={{ margin: '6px 0 0' }}>
              네이버 탭에서 "불러오지 못했어요"가 뜨면 예비용으로 바꿔 주세요:{' '}
              <button className="btn sm" onClick={async () => toast((await copyRaw(bookmarkletFullHref(origin))) ? '예비용 북마크 주소를 복사했어요. 위 방법으로 URL을 바꿔 주세요' : '복사에 실패했어요')}>
                📋 예비용 북마크 주소 복사
              </button>
            </p>
          </details>
          {standalone && <p className="small" style={{ margin: '6px 0 0' }}>⚠️ 지금은 앱 창이라 북마크바가 없어요. 크롬 브라우저에서 블로그 메이트 주소를 열고 설치하거나 위의 "끌어다 놓기가 안 되면" 방법을 써 주세요</p>}
          {installed && (
            <button className="btn sm" style={{ marginTop: 6 }} onClick={() => setShowGuide(false)}>
              닫기
            </button>
          )}
        </div>
      ) : (
        <div className="row small" style={{ marginTop: 10 }}>
          ✅ 북마크 설치 확인됨
          <button className="btn sm" onClick={() => setShowGuide(true)}>
            설치 방법 다시 보기
          </button>
        </div>
      )}

      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary big" onClick={start} disabled={!!why} data-testid="naver-bridge-start">
          🟢 네이버 자동입력 시작
        </button>
        <button className="btn" onClick={practice} disabled={!blogId} data-testid="naver-practice" title="짧은 연습 글로 자동입력이 되는지 먼저 확인 (임시저장 안 함)">
          🧪 연습으로 먼저 해보기
        </button>
        <CopyButton className="btn" text={buildHashtagLine(post)} label="태그 복사" />
      </div>
      {why && <p className="small" style={{ color: 'var(--danger, #b3261e)' }}>⚠️ {why}</p>}
      {live && (
        <div className={`alert ${live.state === 'error' ? 'error' : live.state === 'partial' ? 'warn' : 'info'}`} style={{ marginTop: 10 }} data-testid="naver-bridge-status">
          {live.state === 'working' ? '⏳ ' : live.state === 'done' ? '✅ ' : live.state === 'error' || live.state === 'partial' ? '⚠️ ' : '👉 '}
          {live.message}
        </div>
      )}
      {diag && (
        <div className="row small" style={{ marginTop: 6 }}>
          고치는 데 필요한 정보예요 (글 내용은 안 들어가요)
          <button className="btn sm" data-testid="naver-diag-copy" onClick={async () => toast((await copyRaw('GGAEBI-DIAG ' + JSON.stringify(diag))) ? '진단 정보를 복사했어요! 채팅에 붙여넣어 주세요' : '복사에 실패했어요')}>
            🔍 진단 정보 복사
          </button>
        </div>
      )}
      {report && (report.practice ? <PracticeReport report={report} /> : <NaverReport report={report} post={post} style={style} />)}
      <ol className="small" style={{ paddingLeft: 18, margin: '10px 0 0' }}>
        <li>처음이면 <b>🧪 연습으로 먼저 해보기</b> → 열린 네이버 탭에서 북마크 클릭 → 연습 글·구분선·분홍 사진이 들어가면 성공 (연습 글은 저장하지 말고 닫기)</li>
        <li>
          진짜 글은 <b>🟢 네이버 자동입력 시작</b> → 네이버 글쓰기 탭이 열리면 (로그인 안 돼 있으면 직접 로그인) 북마크바의 <b>🐰 깨비 자동입력</b> 클릭
        </li>
        <li>다 들어가면 확인하고, [태그 복사] → 발행 화면 태그 칸에 붙여넣기 → 직접 발행</li>
      </ol>
      <ul className="small" style={{ paddingLeft: 18, margin: '6px 0 0' }}>
        <li>블로그 메이트 탭은 다 들어갈 때까지 닫지 마세요. 연결이 끊기면 클립보드에 넣어둔 원고를 읽어요 (클립보드 허용 창이 뜨면 허용)</li>
        <li>
          네이버 탭을 이미 열어뒀다면{' '}
          <button className="btn sm" onClick={copyData} disabled={!!why}>
            📋 자동입력 데이터 복사
          </button>{' '}
          후 그 탭에서 북마크 클릭
        </li>
        <li>폰에서는 [전체 원고 복사] → 네이버 블로그 앱에 붙여넣기로 옮겨 주세요</li>
        <li>비밀번호는 다루지 않고, 캡차·보안 인증도 건드리지 않아요. 네이버 화면이 바뀌면 일부가 안 들어갈 수 있어요 (결과를 다시 읽어서 알려줘요)</li>
      </ul>
    </Card>
  );
}

function PracticeReport({ report }) {
  const a = report.after || {};
  const ok = (a.images || 0) >= 1 && (a.dividers || 0) >= 1 && !report.methods?.typing && !report.methods?.textFailed && !report.manual?.title;
  return (
    <div className={`alert ${ok ? 'info' : 'warn'}`} style={{ marginTop: 10 }} data-testid="naver-practice-report">
      <b>{ok ? '🎉 연습 성공! 진짜 글도 자동입력할 수 있어요' : '연습 결과: 일부만 들어갔어요'}</b>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
        <li>제목: {report.manual?.title ? '⚠️ 안 들어감' : '✅'}</li>
        <li>글: {report.methods?.textFailed ? '⚠️ 안 들어감' : report.methods?.typing ? '⚠️ 서식 없이 들어감 (가운데 정렬·굵게는 직접)' : '✅ 서식 그대로'}</li>
        <li>구분선: {a.dividers >= 1 ? '✅' : '⚠️ 안 들어감'}</li>
        <li>사진: {a.images >= 1 ? '✅' : '⚠️ 안 들어감 → 사진은 직접 넣어야 해요'}</li>
      </ul>
      {!ok && <p className="small" style={{ margin: '6px 0 0' }}>아래 [🔍 진단 정보 복사]를 눌러서 채팅에 붙여넣어 주면 고쳐볼게요</p>}
    </div>
  );
}

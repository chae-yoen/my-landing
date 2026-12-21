import React, { useEffect, useRef, useState } from 'react';
import { Busy, Card, CopyButton, copyText, ErrorBox, useApp, useTask } from './common.jsx';
import { api } from '../lib/api.js';
import { buildHashtagLine, buildNaverBlocks } from '../lib/compose.js';
import { bookmarkletHref, bridgeClipboardText, buildBridgePayload, NAVER_BASE, naverWriteUrl, setBridgeStatusHandler, startNaverBridge } from '../lib/naverBridge.js';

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

/** 클라우드 버전: 북마크 버튼(깨비 브라우저 안에서 실행)으로 네이버 글쓰기 화면에 넣기 */
function BridgePublish({ post, setPost, style }) {
  const { settings, setSettings, toast, health } = useApp();
  const [live, setLive] = useState(null);
  const [report, setReport] = useState(post.naverReport || null);
  const linkRef = useRef(null);
  const blogId = settings.naverBlogId || 'ggaeb_ee';
  const withPhotos = settings.naverWithPhotos !== false;
  const saveAsDraft = settings.naverSaveDraft !== false;
  const href = bookmarkletHref(window.location.origin);
  const installed = !!settings.naverBookmarkletAt;

  // React 가 javascript: 주소를 막으므로 직접 넣음
  useEffect(() => {
    linkRef.current?.setAttribute('href', href);
  }, [href]);

  const onStatus = (d) => {
    setLive(d);
    if (d.state === 'done' && d.report) {
      setReport(d.report);
      setPost((p) => ({ ...p, naverSentAt: new Date().toISOString(), naverReport: d.report }));
      toast('네이버 글쓰기 창에 다 넣었어요! 확인하고 직접 발행해 주세요');
    }
  };
  useEffect(() => {
    setBridgeStatusHandler(onStatus);
  });

  const payload = () => buildBridgePayload(post, style, { withPhotos, saveAsDraft });
  const start = () => {
    try {
      startNaverBridge({ url: naverWriteUrl(blogId, health?.naverBase || NAVER_BASE), payload: payload(), onStatus });
      setLive({ state: 'waiting', message: '네이버 탭에서 글쓰기 화면이 뜨면 북마크바의 [🐰 깨비 자동입력]을 눌러 주세요' });
    } catch (e) {
      toast(e.message);
    }
  };
  const copyData = async () => {
    const ok = await copyText(bridgeClipboardText(payload()));
    toast(ok ? '복사했어요! 열어둔 네이버 글쓰기 탭에서 북마크를 눌러 주세요 (클립보드 허용 → 허용)' : '복사에 실패했어요');
  };
  const disabled = !post.sections.length || !post.title || !blogId;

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

      <div className={`alert ${installed ? 'info' : 'warn'}`} style={{ marginTop: 10 }}>
        <b>{installed ? '✅ 북마크 버튼 설치함' : '① 처음 한 번만: 아래 분홍 버튼을 북마크바로 끌어다 놓기'}</b>
        <div className="row" style={{ marginTop: 6, alignItems: 'center' }}>
          <a
            ref={linkRef}
            className="btn primary"
            data-testid="naver-bookmarklet"
            style={{ textDecoration: 'none', cursor: 'grab' }}
            draggable
            onDragEnd={() => setSettings({ ...settings, naverBookmarkletAt: new Date().toISOString() })}
            onClick={(ev) => {
              ev.preventDefault();
              toast('여기서 누르는 게 아니라, 북마크바로 끌어다 놓아 주세요 (북마크바가 안 보이면 Ctrl+Shift+B)');
            }}
          >
            🐰 깨비 자동입력
          </a>
          <button
            className="btn sm"
            onClick={async () => {
              const ok = await copyText(href);
              toast(ok ? '복사했어요! 크롬 북마크 추가(Ctrl+D) → 수정 → URL 칸에 붙여넣기' : '복사에 실패했어요');
              if (ok) setSettings({ ...settings, naverBookmarkletAt: new Date().toISOString() });
            }}
          >
            📋 북마크 주소 복사
          </button>
          {installed && (
            <button className="btn sm" onClick={() => setSettings({ ...settings, naverBookmarkletAt: '' })}>
              다시 설치 안내 보기
            </button>
          )}
        </div>
        {!installed && <p className="small" style={{ margin: '6px 0 0' }}>북마크바가 안 보이면 크롬에서 Ctrl+Shift+B. 끌어다 놓기가 안 되면 [북마크 주소 복사] → Ctrl+D → 수정 → URL 칸에 붙여넣기</p>}
      </div>

      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary big" onClick={start} disabled={disabled} data-testid="naver-bridge-start">
          🟢 네이버 자동입력 시작
        </button>
        <CopyButton className="btn" text={buildHashtagLine(post)} label="태그 복사" />
        <button className="btn sm" onClick={copyData} disabled={disabled} title="네이버 글쓰기 탭을 이미 열어뒀을 때">
          📋 자동입력 데이터 복사
        </button>
      </div>
      {!post.title && <p className="small">제목을 먼저 정해 주세요</p>}
      {live && (
        <div className={`alert ${live.state === 'error' ? 'error' : 'info'}`} style={{ marginTop: 10 }} data-testid="naver-bridge-status">
          {live.state === 'working' ? '⏳ ' : live.state === 'done' ? '✅ ' : live.state === 'error' ? '⚠️ ' : '👉 '}
          {live.message}
        </div>
      )}
      {report && <NaverReport report={report} post={post} style={style} />}
      <ol className="small" style={{ paddingLeft: 18, margin: '10px 0 0' }}>
        <li>[🟢 네이버 자동입력 시작] → 네이버 글쓰기가 새 탭으로 열려요 (로그인 안 돼 있으면 직접 로그인)</li>
        <li>글쓰기 화면이 뜨면 북마크바의 <b>🐰 깨비 자동입력</b> 클릭 → 제목·본문·구분선·사진이 들어가요</li>
        <li>다 들어가면 확인하고, [태그 복사] → 발행 화면 태그 칸에 붙여넣기 → 직접 발행</li>
      </ol>
      <ul className="small" style={{ paddingLeft: 18, margin: '6px 0 0' }}>
        <li>블로그 메이트 탭은 다 들어갈 때까지 닫지 마세요 (원고를 여기서 넘겨줘요)</li>
        <li>PC 크롬·엣지용이에요. 폰에서는 [전체 원고 복사] → 네이버 블로그 앱에 붙여넣기로 옮겨 주세요</li>
        <li>비밀번호는 다루지 않고, 캡차·보안 인증도 건드리지 않아요. 네이버 화면이 바뀌면 일부가 안 들어갈 수 있어요 (결과를 다시 읽어서 알려줘요)</li>
      </ul>
    </Card>
  );
}

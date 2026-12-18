import React, { useEffect, useRef, useState } from 'react';
import { Busy, Card, CopyButton, ErrorBox, useApp, useTask } from './common.jsx';
import { api } from '../lib/api.js';
import { buildHashtagLine, buildNaverBlocks } from '../lib/compose.js';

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

  if (health && health.naverAutomation === false) {
    return (
      <Card title="🟢 네이버 블로그로 보내기" id="naver">
        <p className="small">
          네이버 자동 입력은 크롬 창을 띄워야 해서 <b>깨비 PC에서 켠 버전</b>에서만 돼요. PC 버전에서도 클라우드에 쓴 글을 그대로 불러올 수 있어요 (환경 설정 → 클라우드 연결).
          폰에서는 위의 <b>전체 원고 복사</b> → 네이버 블로그 앱에 붙여넣기로 옮겨 주세요
        </p>
        <CopyButton className="btn" text={buildHashtagLine(post)} label="태그 복사" />
      </Card>
    );
  }
  const a = report?.after;
  const e = report?.expected;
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

      {report && (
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
            {report.manual?.pairs ? ` · 사진 2장 묶기 ${report.manual.pairs}곳` : ''} · 발행 화면에서 태그 붙여넣기 · {report.saved ? '임시저장 완료 ✅' : '임시저장은 직접 눌러 주세요'}
          </div>
        </div>
      )}
      <ul className="small" style={{ paddingLeft: 18, margin: '10px 0 0' }}>
        <li>처음 한 번은 열린 창에서 직접 로그인해 주세요. 비밀번호는 저장하지 않아요 (로그인 상태만 사용자 폴더의 .ggaebi-blog-mate 에 남아요)</li>
        <li>네이버 공식 글쓰기 API는 2020년에 종료돼서, 깨비가 로그인한 브라우저 화면에 대신 입력하는 방식이에요. 캡차·보안 인증은 우회하지 않아요</li>
        <li>네이버 화면이 바뀌면 실패할 수 있어요. 그때는 사용자 폴더의 .ggaebi-blog-mate/naver-debug.png 화면을 보내 주세요</li>
        <li>자동 입력은 네이버 이용약관상 제한될 수 있어요. 짧은 시간에 여러 글을 연달아 올리지 마세요</li>
      </ul>
    </Card>
  );
}

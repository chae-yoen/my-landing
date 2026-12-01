import React, { useEffect, useRef, useState } from 'react';
import { Busy, Card, ErrorBox, useApp, useTask } from './common.jsx';
import { api } from '../lib/api.js';
import { buildNaverBlocks, sponsorNoticeFor } from '../lib/compose.js';

/** 네이버 블로그로 보내기: 깨비 PC에서 브라우저를 띄워 글쓰기 화면에 자동 입력 (발행은 직접) */
export default function NaverPublish({ post, setPost }) {
  const { settings, setSettings, style, toast } = useApp();
  const t = useTask();
  const [live, setLive] = useState('');
  const timer = useRef(null);
  const blogId = settings.naverBlogId ?? 'ggaeb_ee';
  const withPhotos = settings.naverWithPhotos !== false;

  useEffect(() => () => clearInterval(timer.current), []);
  const poll = (on) => {
    clearInterval(timer.current);
    if (!on) return setLive('');
    timer.current = setInterval(() => api('naver/status').then((s) => setLive(s.message)).catch(() => {}), 1500);
  };

  const send = () =>
    t.run('네이버 글쓰기 창 여는 중', async () => {
      const blocks = buildNaverBlocks(post, { infoPosition: style.infoPosition, sponsorNotice: sponsorNoticeFor(post.input, style.sponsorTemplates) });
      const byId = new Map(post.photos.map((p) => [p.id, p]));
      const payload = blocks.map((b) =>
        b.type === 'photos'
          ? { type: 'photos', files: b.ids.map((id) => byId.get(id)).filter((p) => p?.dataUrl).map((p) => ({ name: p.name || 'photo', dataUrl: p.dataUrl })) }
          : b,
      );
      poll(true);
      try {
        await api('naver/publish', { blogId, title: post.title, blocks: payload, withPhotos });
        setPost((p) => ({ ...p, naverSentAt: new Date().toISOString() }));
        toast('네이버 글쓰기 창에 다 넣었어요! 확인하고 발행해 주세요');
      } finally {
        poll(false);
      }
    });

  const login = () => t.run('로그인 창 여는 중', async () => {
    await api('naver/login', {});
    toast('열린 창에서 네이버에 로그인해 주세요. 다음부터는 로그인이 기억돼요');
  });

  return (
    <Card title="🟢 네이버 블로그로 보내기" id="naver" hint="이 PC에서 크롬 창을 열어 글쓰기 화면에 자동으로 넣어요. 발행은 직접 확인하고 눌러 주세요">
      <Busy label={t.busy && (live || t.busy)} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      <div className="row">
        <label className="field" style={{ width: 200 }}>
          <span>네이버 블로그 아이디</span>
          <input className="input" value={blogId} onChange={(e) => setSettings({ ...settings, naverBlogId: e.target.value.trim() })} />
        </label>
        <label className="row small" style={{ marginTop: 18 }}>
          <input type="checkbox" checked={withPhotos} onChange={(e) => setSettings({ ...settings, naverWithPhotos: e.target.checked })} />
          사진도 순서대로 넣기
        </label>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary big" onClick={send} disabled={!!t.busy || !post.sections.length || !post.title || !blogId} data-testid="naver-send">
          🟢 네이버 글쓰기에 넣기
        </button>
        <button className="btn" onClick={login} disabled={!!t.busy}>
          🔑 네이버 로그인 창 열기
        </button>
      </div>
      {!post.title && <p className="small">제목을 먼저 정해 주세요</p>}
      {post.naverSentAt && <p className="small">마지막으로 보낸 시간: {new Date(post.naverSentAt).toLocaleString('ko-KR')}</p>}
      <ul className="small" style={{ paddingLeft: 18, margin: '10px 0 0' }}>
        <li>처음 한 번은 열린 창에서 직접 로그인해 주세요. 비밀번호는 저장하지 않고, 로그인 상태만 이 PC의 사용자 폴더 안 .ggaebi-blog-mate 폴더에 남아요</li>
        <li>네이버 화면이 바뀌면 자동 입력이 실패할 수 있어요. 그때는 사용자 폴더의 .ggaebi-blog-mate/naver-debug.png 화면을 보내 주세요</li>
        <li>자동 입력은 네이버 이용약관상 제한될 수 있어요. 짧은 시간에 여러 글을 연달아 올리지 마세요</li>
      </ul>
    </Card>
  );
}

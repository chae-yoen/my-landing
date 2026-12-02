import React, { useEffect, useState } from 'react';
import { api, shareOrCopy, fmtDate } from '../api.js';
import { useApp } from '../App.jsx';

/** QR 코드 (휴대폰으로 찍어서 바로 열기) */
export function QrCode({ text, size = 150 }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    if (!text) return;
    api.get(`/api/qr?text=${encodeURIComponent(text)}`).then((r) => setSrc(r.dataUrl)).catch(() => setSrc(null));
  }, [text]);
  return src ? <img className="qr" src={src} width={size} height={size} alt="QR 코드" /> : null;
}

/** 주소 한 줄 + 복사/공유 + QR */
export function LinkBox({ url, title, onRevoke, revokeLabel = '공유 끝내기', note }) {
  const { toast } = useApp();
  const [qr, setQr] = useState(false);
  return (
    <div className="link-box">
      <div className="row gap-xs wrap">
        <input className="grow mono" readOnly value={url} onFocus={(e) => e.target.select()} />
        <button className="btn small primary" onClick={async () => { const r = await shareOrCopy(url, title); if (r === 'copied') toast('주소를 복사했어요 📋'); }}>📋 복사·공유</button>
        <button className="btn small" onClick={() => setQr(!qr)}>{qr ? 'QR 닫기' : '📱 QR'}</button>
        {onRevoke && <button className="btn small ghost danger" onClick={onRevoke}>{revokeLabel}</button>}
      </div>
      {note && <div className="small muted">{note}</div>}
      {qr && <QrCode text={url} />}
    </div>
  );
}

/** 완성 영상 공유 링크: 로그인 없이 보기·저장만 가능한 페이지 */
export default function ShareRender({ project, render }) {
  const { toast } = useApp();
  const [info, setInfo] = useState(null);
  const load = () => api.get(`/api/projects/${project.id}/shares`).then(setInfo).catch(() => {});
  useEffect(() => { load(); }, [project.id]); // eslint-disable-line
  const mine = (info?.shares || []).filter((s) => s.renderId === render.id);
  const local = info && info.tunnel !== 'running' && /localhost|127\.0\.0\.1/.test(info.publicBase);

  const create = async () => {
    try {
      const s = await api.post(`/api/projects/${project.id}/shares`, { renderId: render.id, days: 30 });
      await load();
      const r = await shareOrCopy(s.link, s.title);
      if (r === 'copied') toast('공유 링크를 만들고 복사했어요 🔗');
    } catch (e) { toast(e.message, 'err'); }
  };
  const revoke = async (s) => {
    if (!confirm('이 공유 링크를 끝낼까요? 링크를 받은 사람은 더 이상 못 봐요.')) return;
    await api.del(`/api/shares/${s.token}`);
    load();
  };
  return (
    <div className="share-render">
      {!mine.length && <button className="btn tiny" onClick={create}>🔗 공유 링크 만들기</button>}
      {mine.map((s) => (
        <LinkBox key={s.token} url={s.link} title={s.title} onRevoke={() => revoke(s)}
          note={`로그인 없이 보기·저장만 돼요 · 조회 ${s.views}회 · ${s.expiresAt ? `${fmtDate(s.expiresAt)}까지` : '기한 없음'}`} />
      ))}
      {mine.length > 0 && local && (
        <div className="hint warn">지금은 이 PC 주소라 다른 사람은 못 열어요. <a href="#/remote">🌍 어디서나 접속</a>을 켜면 인터넷 주소로 바뀌어요.</div>
      )}
    </div>
  );
}

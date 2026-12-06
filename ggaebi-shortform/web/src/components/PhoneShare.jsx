import React, { useEffect, useState } from 'react';
import { api, ensurePublic, isRemoteView, shareOrCopy } from '../api.js';
import { useApp } from '../App.jsx';
import { Modal } from './common.jsx';
import { QrCode } from './ShareRender.jsx';

/** 📱 휴대폰으로 열기·공유: 인터넷 주소를 준비해서 QR·공유하기로 바로 보내기 */
export default function PhoneShare({ open, onClose }) {
  const { toast } = useApp();
  const [state, setState] = useState({ loading: false, url: null, passwordSet: true, error: null });
  const [pw, setPw] = useState('');
  const load = async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try { const r = await ensurePublic(); setState({ loading: false, url: r.url, passwordSet: r.passwordSet, error: null }); } catch (e) { setState({ loading: false, url: null, passwordSet: true, error: e.message }); }
  };
  useEffect(() => { if (open) load(); }, [open]); // eslint-disable-line
  const savePw = async () => {
    if (pw.length < 8) return toast('비밀번호는 8자 이상으로 정해 주세요', 'err');
    try { await api.put('/api/access/password', { password: pw }); setPw(''); toast('비밀번호를 정했어요 🔒 이제 휴대폰에서 이 비밀번호로 들어오면 돼요'); load(); } catch (e) { toast(e.message, 'err'); }
  };
  return (
    <Modal open={open} onClose={onClose} title="📱 휴대폰으로 열기·공유">
      {state.loading && <p>인터넷 주소를 준비하고 있어요… <span className="muted small">(처음 한 번은 연결 프로그램을 받느라 30초쯤 걸려요)</span></p>}
      {state.error && <div className="alert small">주소를 만들지 못했어요: {state.error} <button className="btn tiny" onClick={load}>다시 시도</button></div>}
      {state.url && (
        <div className="phone-share">
          <QrCode text={state.url} size={220} />
          <div className="stack">
            <p className="small">휴대폰 카메라로 QR을 찍거나, 이 주소를 카톡 등으로 보내서 열어요.</p>
            <input className="mono" readOnly value={state.url} onFocus={(e) => e.target.select()} />
            <button className="btn primary" onClick={async () => { const r = await shareOrCopy(state.url, '깨비의 AI 숏폼 메이커'); if (r === 'copied') toast('주소를 복사했어요 📋'); }}>📋 주소 복사·공유하기</button>
            {state.passwordSet ? (
              <p className="small muted">휴대폰에서는 <b>원격 접속 비밀번호</b>로 로그인해요. 친구에게 줄 땐 비밀번호 대신 <a href="#/remote" onClick={onClose}>🌍 초대 링크</a>를 보내 주세요.</p>
            ) : (
              <div className="alert small">
                <b>휴대폰에서 사이트를 쓰려면 비밀번호를 하나 정해 주세요</b> (다른 사람이 함부로 못 들어오게). 완성 영상 공유 링크는 비밀번호 없이도 열려요.
                <div className="row gap-xs" style={{ marginTop: 6 }}>
                  <input className="grow" type="password" autoComplete="new-password" placeholder="비밀번호 (8자 이상)" value={pw} onChange={(e) => setPw(e.target.value)} />
                  <button className="btn small primary" onClick={savePw}>정하기</button>
                </div>
              </div>
            )}
            {!isRemoteView() && <p className="small muted">⚠️ 이 PC와 깨비 숏폼 메이커가 켜져 있어야 열려요. ⚡ 무료 자동 주소는 PC를 껐다 켜면 바뀌어요(업데이트 땐 그대로) — 절대 안 바뀌게 하려면 🌍 화면에서 📌 고정 주소를 골라 주세요.</p>}
          </div>
        </div>
      )}
    </Modal>
  );
}

import React, { useState } from 'react';
import { api, upload, fmtTime } from '../api.js';
import { useApp } from '../App.jsx';
import { previewTrack, stopPreview } from '../player/audio.js';
import { LicenseInfo } from '../components/MusicPanel.jsx';
import { Badge, Dropzone } from '../components/common.jsx';

export default function MusicLibrary() {
  const { music, reloadMusic, toast, sfxList } = useApp();
  const [playing, setPlaying] = useState(null);
  const [form, setForm] = useState({ title: '', source: '', license: '', commercial: '', attribution: false, platforms: '' });
  const [busy, setBusy] = useState(false);
  const [cat, setCat] = useState('');
  const tracks = (music?.tracks || []).filter((t) => !cat || t.category === cat);
  const cats = [...new Set((music?.tracks || []).map((t) => t.category))];

  const listen = (t) => {
    if (playing === t.id) { stopPreview(); setPlaying(null); return; }
    previewTrack(t.url, 0);
    setPlaying(t.id);
  };
  const onUpload = async (files) => {
    setBusy(true);
    try {
      await upload('/api/music/upload', files.slice(0, 1), form, null, 'file');
      await reloadMusic();
      toast('음원을 추가하고 BPM·비트를 분석했어요');
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const del = async (t) => { if (!confirm(`${t.title}을(를) 삭제할까요?`)) return; await api.del(`/api/music/${t.id}`); reloadMusic(); };

  return (
    <div className="page">
      <div className="hero"><h1>배경음악 라이브러리</h1><p>모든 내장 음악은 이 프로그램이 직접 합성한 오리지널 곡이라 저작권 걱정 없이 협찬 영상에도 쓸 수 있어요.</p></div>
      {music?.status?.building && <div className="alert">내장 음악을 처음 만드는 중이에요 ({music.status.done}/{music.status.total}). 처음 한 번만 1~2분 걸려요.</div>}
      <section className="card">
        <div className="row gap-s wrap">
          <select value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">모든 카테고리</option>
            {cats.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <span className="small muted">{tracks.length}곡</span>
        </div>
        <div className="track-list">
          {tracks.map((t) => (
            <div key={t.id} className="track">
              <button className="btn icon" disabled={t.ready === false} onClick={() => listen(t)}>{playing === t.id ? '⏹' : '▶'}</button>
              <div className="grow">
                <b>{t.title}</b> {t.kind === 'user' ? <Badge kind="neutral">내 음원</Badge> : t.kind === 'generated' ? <Badge kind="ok">🎼 영상용으로 새로 만든 곡 · 상업적 이용 가능</Badge> : <Badge kind="ok">내장 · 상업적 이용 가능</Badge>}
                <div className="small muted">{t.category} · {Math.round(t.bpm)} BPM{t.kind === 'user' ? ' (자동 분석)' : ''} · {fmtTime(t.duration)} · {(t.mood || []).join(', ')}</div>
                <details><summary className="small">출처·라이선스</summary><LicenseInfo info={t.licenseInfo} /></details>
              </div>
              <a className="btn tiny" href={`${t.url}?download=1`}>다운로드</a>
              {(t.kind === 'user' || t.kind === 'generated') && <button className="btn tiny ghost danger" onClick={() => del(t)}>삭제</button>}
            </div>
          ))}
        </div>
      </section>
      <section className="card">
        <h2>내 음원 업로드</h2>
        <div className="alert small">
          무료 음원이라고 해서 모두 상업적·협찬 콘텐츠에 쓸 수 있는 건 아니에요. 라이선스를 꼭 확인하고 아래에 적어 두세요. (예: YouTube 오디오 보관함, 직접 구매한 라이선스 음원) 인스타그램·캡컷 앱 안의 인기 음원은 추출해서 쓰면 안 되고, 해당 앱에서 직접 추가해야 해요.
        </div>
        <div className="grid2">
          <label className="field"><span className="field-label">곡 이름</span><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
          <label className="field"><span className="field-label">출처 (사이트·작곡가)</span><input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} /></label>
          <label className="field"><span className="field-label">라이선스 종류</span><input placeholder="예: CC BY 4.0, 구매 라이선스" value={form.license} onChange={(e) => setForm({ ...form, license: e.target.value })} /></label>
          <label className="field"><span className="field-label">상업적 이용</span><select value={form.commercial} onChange={(e) => setForm({ ...form, commercial: e.target.value })}><option value="">확인 필요</option><option value="true">가능</option><option value="false">불가</option></select></label>
          <label className="check"><input type="checkbox" checked={form.attribution} onChange={(e) => setForm({ ...form, attribution: e.target.checked })} /> 출처 표기 필요</label>
          <label className="field"><span className="field-label">플랫폼 사용 제한</span><input value={form.platforms} onChange={(e) => setForm({ ...form, platforms: e.target.value })} /></label>
        </div>
        <Dropzone accept="audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac" multiple={false} onFiles={onUpload}><div className="dz-inner">{busy ? '업로드·BPM 분석 중…' : '🎵 음원 파일을 끌어다 놓기 (MP3·M4A·WAV 등)'}</div></Dropzone>
      </section>
      <section className="card">
        <h2>효과음</h2>
        <div className="chips">{sfxList.map((s) => <button key={s.id} className="btn chip" onClick={() => previewTrack(s.url)}>▶ {s.title} <span className="muted small">({s.use})</span></button>)}</div>
        <p className="small muted">모든 효과음도 프로그램이 직접 합성했어요 — 상업적 이용 가능, 출처 표기 불필요.</p>
      </section>
    </div>
  );
}

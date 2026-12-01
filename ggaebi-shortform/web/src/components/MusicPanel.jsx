import React, { useState } from 'react';
import { api, fmtTime } from '../api.js';
import { useApp } from '../App.jsx';
import { previewTrack, stopPreview } from '../player/audio.js';
import { Slider, Badge } from './common.jsx';

export function LicenseInfo({ info }) {
  if (!info) return null;
  return (
    <div className="license small">
      <div><b>출처</b> {info.source}</div>
      <div><b>라이선스</b> {info.license}</div>
      <div><b>상업적 이용</b> {info.commercial === true ? '가능' : info.commercial === false ? '불가' : '확인 필요'} · <b>협찬 콘텐츠</b> {info.sponsored === true ? '가능' : info.sponsored === false ? '불가' : '확인 필요'} · <b>출처 표기</b> {info.attribution ? '필요' : '불필요'}</div>
      <div><b>플랫폼</b> {info.platforms}</div>
      {info.note && <div className="muted">{info.note}</div>}
    </div>
  );
}

export function BeatBar({ track, offset, total }) {
  if (!track?.beats) return null;
  const beats = track.beats.filter((b) => b >= offset && b <= offset + total);
  const chorus = track.sections?.filter((s) => s.name === 'chorus') || [];
  return (
    <div className="beatbar" title="영상 구간의 음악 비트(세로선)와 후렴(초록)">
      {chorus.map((c, i) => {
        const a = Math.max(0, c.start - offset), b = Math.min(total, c.end - offset);
        if (b <= 0 || a >= total) return null;
        return <div key={i} className="chorus" style={{ left: `${(a / total) * 100}%`, width: `${((b - a) / total) * 100}%` }} />;
      })}
      {beats.map((b, i) => <div key={i} className="beat" style={{ left: `${((b - offset) / total) * 100}%` }} />)}
    </div>
  );
}

export default function MusicPanel({ project, tl, updateTl, tracks, setProject, toast, catalog, sfxList }) {
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState(false);
  const [playing, setPlaying] = useState(null);
  const { reloadMusic } = useApp();
  const makeNew = async () => {
    setMaking(true);
    try {
      await api.put(`/api/projects/${project.id}/timeline`, { timeline: tl });
      const p = await api.post(`/api/projects/${project.id}/music/generate`, {});
      await reloadMusic();
      updateTl(() => p.timeline);
      toast('이 영상 분위기에 맞춰 새 곡을 만들고 컷을 비트에 맞췄어요 🎼');
    } catch (e) { toast(e.message, 'err'); } finally { setMaking(false); }
  };
  const recIds = (tl.musicRecommendations || []).map((r) => r.id);
  const recs = recIds.map((id) => tracks.find((t) => t.id === id)).filter(Boolean);
  const current = tracks.find((t) => t.id === tl.music?.trackId);
  const m = tl.music || {};

  const choose = async (trackId, resnap = true) => {
    setBusy(true);
    try {
      // 현재 편집 내용을 먼저 저장한 뒤 서버에서 비트 재정렬
      await api.put(`/api/projects/${project.id}/timeline`, { timeline: tl });
      const p = await api.post(`/api/projects/${project.id}/music/realign`, { trackId, resnap });
      updateTl(() => p.timeline);
      toast(resnap ? '음악을 바꾸고 컷 지점을 비트에 다시 맞췄어요' : '음악을 바꿨어요');
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const listen = (t, start = 0) => {
    if (playing === t.id) { stopPreview(); setPlaying(null); return; }
    previewTrack(t.url, start);
    setPlaying(t.id);
  };
  const others = tracks.filter((t) => !recIds.includes(t.id) && t.ready !== false && (t.kind !== 'generated' || t.id === tl.music?.trackId || t.projectId === project.id));

  const TrackRow = ({ t, rank }) => (
    <div className={`track ${tl.music?.trackId === t.id ? 'on' : ''}`}>
      <button className="btn icon" onClick={() => listen(t, t.sections?.find((s) => s.name === 'chorus')?.start || 0)} title="미리 듣기(후렴부터)">{playing === t.id ? '⏹' : '▶'}</button>
      <div className="grow">
        <b>{t.title}</b> {rank && <Badge kind="ai">추천 {rank}</Badge>} {t.kind === 'user' && <Badge kind="neutral">내 음원</Badge>} {t.kind === 'generated' && <Badge kind="ok">🎼 새로 만든 곡</Badge>}
        <div className="small muted">{t.category} · {Math.round(t.bpm)} BPM · {fmtTime(t.duration)} {t.licenseInfo?.commercial === true ? '· 상업적 이용 가능' : t.licenseInfo?.commercial === false ? '· ⚠️ 상업적 이용 불가' : '· ⚠️ 라이선스 확인 필요'}</div>
      </div>
      <button className="btn small" disabled={busy || tl.music?.trackId === t.id} onClick={() => choose(t.id)}>{tl.music?.trackId === t.id ? '사용 중' : '이 음악 사용'}</button>
    </div>
  );

  return (
    <div className="grid-side">
      <section className="card">
        <h2>배경음악</h2>
        <div className="row gap-s wrap">
          <label className="check"><input type="checkbox" checked={!!m.enabled} onChange={(e) => updateTl((x) => { x.music = { ...x.music, enabled: e.target.checked }; })} /> 배경음악 사용</label>
          {current && <span className="small">현재: <b>{current.title}</b> ({Math.round(current.bpm)} BPM)</span>}
          <a className="btn small ghost" href="#/music">음악 라이브러리 / 내 음원 업로드 →</a>
        </div>
        {current && (
          <>
            <BeatBar track={current} offset={m.offset || 0} total={tl.total} />
            <div className="grid2">
              <Slider label="음악 시작 구간" value={m.offset || 0} min={0} max={Math.max(0, current.duration - 3)} step={0.05} fmt={fmtTime} onChange={(v) => updateTl((x) => { x.music.offset = v; })} />
              <Slider label="음량" value={m.volume ?? 0.8} min={0} max={1.5} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateTl((x) => { x.music.volume = v; })} />
              <Slider label="페이드인" value={m.fadeIn ?? 0.8} min={0} max={4} step={0.1} fmt={(v) => `${v.toFixed(1)}초`} onChange={(v) => updateTl((x) => { x.music.fadeIn = v; })} />
              <Slider label="페이드아웃" value={m.fadeOut ?? 1.5} min={0} max={5} step={0.1} fmt={(v) => `${v.toFixed(1)}초`} onChange={(v) => updateTl((x) => { x.music.fadeOut = v; })} />
            </div>
            <div className="row gap-xs wrap">
              <button className="btn small" disabled={busy} onClick={() => choose(current.id, true)}>🥁 컷 지점을 비트에 다시 맞추기</button>
              <button className="btn small ghost" disabled={busy} onClick={() => choose(current.id, false)}>⭐ 하이라이트 장면에 후렴 맞추기(컷 유지)</button>
              <button className="btn small ghost danger" onClick={() => updateTl((x) => { x.music = { ...x.music, enabled: false }; })}>배경음악 제거</button>
            </div>
            <p className="hint">영상 길이에 맞게 자동으로 잘리고, 음악이 짧으면 반복돼요. 박자(세로선)에 맞춰 장면이 바뀌고, 하이라이트 장면은 후렴(초록 구간)에 오도록 정렬돼요.</p>
            <LicenseInfo info={current.licenseInfo} />
          </>
        )}
        <div className="music-new">
          <div className="grow">
            <b>🎼 이 영상만을 위한 새 곡 만들기</b>
            <div className="small muted">영상 분위기에 맞춰 장르·빠르기·조성·멜로디를 새로 정해 프로그램이 직접 작곡·합성해요. 최근 영상에서 쓴 장르와 빠르기는 피해서 매번 다른 곡이 나와요. 외부 음원을 안 써서 상업적으로 써도 괜찮아요. (3~6초)</div>
          </div>
          <button className="btn primary small" disabled={making || busy} onClick={makeNew}>{making ? '작곡하는 중…' : '🎼 새 곡 만들기'}</button>
        </div>
        <h3>AI 추천 음악</h3>
        {recs.map((t, i) => <TrackRow key={t.id} t={t} rank={i + 1} />)}
        <details>
          <summary>전체 음악 ({others.length})</summary>
          {others.map((t) => <TrackRow key={t.id} t={t} />)}
        </details>
        <div className="alert small">
          인스타그램·캡컷의 인기 음원은 플랫폼 밖으로 추출할 수 없어요. 그런 음악을 쓰고 싶다면 <b>음악 없는 버전</b>을 내보낸 뒤 해당 앱에서 직접 음원을 추가해 주세요.
        </div>
      </section>
      <div className="stack">
        <section className="card">
          <h2>효과음</h2>
          <label className="check"><input type="checkbox" checked={tl.sfxEnabled !== false} onChange={(e) => updateTl((x) => { x.sfxEnabled = e.target.checked; })} /> 효과음 사용</label>
          <Slider label="효과음 전체 음량" value={tl.sfxVolume ?? 1} min={0} max={2} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateTl((x) => { x.sfxVolume = v; })} />
          <div className="small muted">배치된 효과음 {(tl.sfx || []).length}개 — 타임라인의 효과음 트랙에서 위치를 옮기거나 추가할 수 있어요. 모든 효과음은 프로그램이 직접 합성한 상업용 무료 소리예요.</div>
          <div className="chips">{(sfxList || []).map((s) => <button key={s.id} className="btn chip" onClick={() => previewTrack(s.url)}>▶ {s.title}</button>)}</div>
          <button className="btn small ghost danger" onClick={() => updateTl((x) => { x.sfx = []; })}>효과음 모두 제거</button>
        </section>
        <section className="card">
          <h2>🎙️ AI 내레이션</h2>
          <p className="small">내레이션 {tl.narration?.enabled ? `켜짐 · ${tl.narration.segments?.length || 0}문장` : '꺼짐'} — 목소리·대본은 <a href={`#/p/${project.id}/narration`}>🎙️ 내레이션 탭</a>에서 바꿔요.</p>
        </section>
      </div>
    </div>
  );
}

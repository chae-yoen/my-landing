import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

let audio = null;

/** 내레이션 목소리 선택 (여성·남성 탭) + 미리 듣기 */
export default function VoicePicker({ value, onChange, catalog, compact }) {
  const [playing, setPlaying] = useState(null);
  const [err, setErr] = useState(null);
  const voices = catalog?.voices;
  const configured = voices?.configured;
  const all = voices?.styles || [];
  const current = all.find((v) => v.id === value);
  const [tab, setTab] = useState(current?.gender === 'MALE' ? 'MALE' : 'FEMALE');
  useEffect(() => { if (current?.gender) setTab(current.gender === 'MALE' ? 'MALE' : 'FEMALE'); }, [current?.gender]);
  const list = all.filter((v) => (tab === 'MALE' ? v.gender === 'MALE' : v.gender !== 'MALE'));
  const presets = list.filter((v) => v.group !== 'google');
  const google = list.filter((v) => v.group === 'google');
  const count = (g) => all.filter((v) => v.group !== 'google' && (g === 'MALE' ? v.gender === 'MALE' : v.gender !== 'MALE')).length;
  const who = tab === 'MALE' ? '남성' : '여성';

  const listen = async (v) => {
    setErr(null);
    if (audio) { audio.pause(); audio = null; }
    if (playing === v.id) { setPlaying(null); return; }
    setPlaying(v.id);
    try {
      const r = await api.post('/api/tts/sample', { voice: v.id });
      audio = new Audio(r.url);
      audio.onended = () => setPlaying(null);
      await audio.play();
    } catch (e) { setErr(e.message); setPlaying(null); }
  };

  const Item = (v) => (
    <label key={v.id} className={`voice ${value === v.id ? 'on' : ''} ${configured && !v.available ? 'disabled' : ''}`}>
      <input type="radio" name={`voice${compact ? 'c' : ''}`} checked={value === v.id} disabled={configured && !v.available} onChange={() => onChange(v.id)} />
      <span className="grow"><b>{v.label}</b><span className="small muted"> {v.group === 'google' ? '' : `· ${v.voice.replace('ko-KR-', '')}`}{configured && !v.available ? ' (계정에서 사용 불가)' : ''}</span></span>
      <button type="button" className="btn tiny" disabled={!configured || (configured && !v.available)} onClick={(e) => { e.preventDefault(); listen(v); }}>{playing === v.id ? '⏹' : '▶ 미리 듣기'}</button>
    </label>
  );

  return (
    <div className="voice-picker">
      {!configured && <div className="hint">Google TTS 키를 넣으면 목소리를 미리 들어보고 고를 수 있어요.</div>}
      <div className="chips voice-tabs">
        <button type="button" className={`btn chip ${tab === 'FEMALE' ? 'on' : ''}`} onClick={() => setTab('FEMALE')}>👩 여성 목소리 ({count('FEMALE')})</button>
        <button type="button" className={`btn chip ${tab === 'MALE' ? 'on' : ''}`} onClick={() => setTab('MALE')}>👨 남성 목소리 ({count('MALE')})</button>
        {current && <span className="small muted">지금: <b>{current.label}</b></span>}
      </div>
      <div className="field-label">분위기별 {who} 목소리</div>
      {presets.map(Item)}
      {google.length > 0 && (
        <details open={!compact && String(value || '').startsWith('g:') && current?.gender === tab}>
          <summary className="small">Google 한국어 {who} 음성 전체 ({google.length}개) — 더 고르고 싶을 때</summary>
          {google.map(Item)}
        </details>
      )}
      {err && <div className="hint warn">{err}</div>}
      <div className="hint">미리 듣기 샘플은 한 번 만들면 저장돼서 다시 들을 땐 비용이 들지 않아요 (처음 1회 아주 소액). Chirp HD 목소리는 가장 자연스럽지만 높낮이는 조절되지 않아요.</div>
    </div>
  );
}

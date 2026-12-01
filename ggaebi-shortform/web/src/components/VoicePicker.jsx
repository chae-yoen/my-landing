import React, { useState } from 'react';
import { api } from '../api.js';

let audio = null;

/** 내레이션 목소리 선택 (여성 음성만) + 미리 듣기 */
export default function VoicePicker({ value, onChange, catalog, compact }) {
  const [playing, setPlaying] = useState(null);
  const [err, setErr] = useState(null);
  const voices = catalog?.voices;
  const configured = voices?.configured;
  const list = (voices?.styles || []).filter((v) => v.gender !== 'MALE');
  const presets = list.filter((v) => v.group !== 'google');
  const google = list.filter((v) => v.group === 'google');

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
      <span className="grow"><b>{v.label}</b><span className="small muted"> {v.group === 'google' ? '' : `· ${v.voice}`}{configured && !v.available ? ' (계정에서 사용 불가)' : ''}</span></span>
      <button type="button" className="btn tiny" disabled={!configured || (configured && !v.available)} onClick={(e) => { e.preventDefault(); listen(v); }}>{playing === v.id ? '⏹' : '▶ 미리 듣기'}</button>
    </label>
  );

  return (
    <div className="voice-picker">
      {!configured && <div className="hint">Google TTS 키를 넣으면 목소리를 미리 들어보고 고를 수 있어요.</div>}
      <div className="field-label">분위기별 여성 목소리</div>
      {presets.map(Item)}
      {google.length > 0 && (
        <details open={!compact && String(value || '').startsWith('g:')}>
          <summary className="small">Google 한국어 여성 음성 전체 ({google.length}개) — 더 고르고 싶을 때</summary>
          {google.map(Item)}
        </details>
      )}
      {err && <div className="hint warn">{err}</div>}
      <div className="hint">미리 듣기 샘플은 한 번 만들면 저장돼서 다시 들을 땐 비용이 들지 않아요 (처음 1회 아주 소액).</div>
    </div>
  );
}

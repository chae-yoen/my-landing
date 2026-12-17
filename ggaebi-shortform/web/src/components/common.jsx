import React, { useEffect, useRef, useState } from 'react';
import { api, waitJob } from '../api.js';

export function JobProgress({ job, onCancel, title }) {
  if (!job) return null;
  const pct = Math.round((job.progress || 0) * 100);
  return (
    <div className="job-card">
      <div className="row space-between">
        <b>{title || job.label}</b>
        <span className="mono small">{pct}%</span>
      </div>
      <div className="progress"><div style={{ width: `${pct}%` }} /></div>
      <div className="row space-between small muted">
        <span>{job.stage}</span>
        <span>경과 {job.elapsedSec ?? 0}초{job.etaSec != null && job.status === 'running' ? ` · 남은 시간 약 ${job.etaSec}초` : ''}</span>
      </div>
      {job.status === 'running' && onCancel && <button className="btn ghost small" onClick={onCancel}>작업 취소</button>}
      {job.status === 'error' && <div className="alert err">{job.error}</div>}
      {job.status === 'cancelled' && <div className="alert">취소되었어요.</div>}
    </div>
  );
}

/** 작업 실행 + 진행률 표시 훅 */
export function useJob() {
  const [job, setJob] = useState(null);
  const run = async (startPromise) => {
    const j = await startPromise;
    setJob(j);
    try {
      const done = await waitJob(j.id, setJob);
      return done;
    } finally {
      // 완료 후에도 카드 잠시 유지
    }
  };
  const cancel = () => job && api.post(`/api/jobs/${job.id}/cancel`);
  return { job, run, cancel, clear: () => setJob(null) };
}

export function Modal({ open, onClose, title, children, wide }) {
  if (!open) return null;
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          {onClose && <button className="btn icon" onClick={onClose} aria-label="닫기">✕</button>}
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Badge({ kind = 'neutral', children, title }) {
  return <span className={`badge ${kind}`} title={title}>{children}</span>;
}

export function DataSourceTag({ by }) {
  if (by === 'claude' || by === 'claude+local') return <Badge kind="ai" title="Claude API 실제 분석 결과">AI 분석</Badge>;
  if (by === 'rules' || by === 'local') return <Badge kind="rule" title="AI 미연결: 규칙 기반 추출 (정확도 낮음)">규칙 기반</Badge>;
  if (by === 'sample') return <Badge kind="warn">샘플 데이터</Badge>;
  return null;
}

export function Field({ label, children, hint }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Slider({ label, value, min, max, step = 0.01, onChange, fmt }) {
  return (
    <label className="field slider">
      <span className="field-label row space-between"><span>{label}</span><span className="mono">{fmt ? fmt(value) : value}</span></span>
      <input type="range" min={min} max={max} step={step} value={value ?? 0} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

export function Dropzone({ onFiles, accept, children, multiple = true }) {
  const [over, setOver] = useState(false);
  const inp = useRef(null);
  return (
    <div
      className={`dropzone ${over ? 'over' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files?.length) onFiles([...e.dataTransfer.files]); }}
      onClick={() => inp.current?.click()}
      role="button"
      tabIndex={0}
    >
      <input ref={inp} type="file" accept={accept} multiple={multiple} hidden onChange={(e) => { if (e.target.files?.length) onFiles([...e.target.files]); e.target.value = ''; }} />
      {children}
    </div>
  );
}

export function useDebounced(fn, ms) {
  const t = useRef(null);
  const f = useRef(fn);
  const pending = useRef(null);
  f.current = fn;
  useEffect(() => () => clearTimeout(t.current), []);
  const call = (...args) => {
    clearTimeout(t.current);
    pending.current = args;
    t.current = setTimeout(() => { pending.current = null; f.current(...args); }, ms);
  };
  /** 기다리는 중인 호출이 있으면 지금 바로 실행 (예: 다른 앱으로 넘어갈 때 저장) */
  call.flush = () => {
    if (!pending.current) return;
    clearTimeout(t.current);
    const args = pending.current;
    pending.current = null;
    f.current(...args);
  };
  return call;
}

export function ColorInput({ value, onChange }) {
  return <input type="color" value={value || '#ffffff'} onChange={(e) => onChange(e.target.value)} className="color-input" />;
}

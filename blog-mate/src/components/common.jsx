import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { textToClipboardHtml } from '../lib/compose.js';

export const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

/** 클립보드 복사: text/plain + text/html (네이버 에디터 붙여넣기 시 줄/빈 줄 유지) */
export async function copyText(text) {
  const plain = text.replace(/\r/g, '');
  try {
    if (window.ClipboardItem && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([plain], { type: 'text/plain' }),
          'text/html': new Blob([textToClipboardHtml(plain)], { type: 'text/html' }),
        }),
      ]);
      return true;
    }
  } catch {
    /* 아래 방식으로 재시도 */
  }
  try {
    await navigator.clipboard.writeText(plain);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = plain;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function CopyButton({ text, label = '복사', className = 'btn sm', disabled }) {
  const { toast } = useApp();
  return (
    <button
      className={className}
      disabled={disabled || !text}
      onClick={async () => {
        const ok = await copyText(typeof text === 'function' ? text() : text);
        toast(ok ? '복사했어요' : '복사에 실패했어요. 직접 선택해서 복사해 주세요');
      }}
    >
      📋 {label}
    </button>
  );
}

export function ErrorBox({ error, onRetry, onClose }) {
  if (!error) return null;
  return (
    <div className="alert error" role="alert">
      <div className="row">
        <b className="grow">⚠️ {error.message}</b>
        {onRetry && error.retryable !== false && (
          <button className="btn sm" onClick={onRetry}>
            🔄 다시 시도
          </button>
        )}
        {onClose && (
          <button className="btn sm" onClick={onClose}>
            닫기
          </button>
        )}
      </div>
      {error.detail && <pre>{String(error.detail).slice(0, 400)}</pre>}
    </div>
  );
}

export function AutoTextarea({ value, onChange, className = 'input', minRows = 2, ...rest }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  return <textarea ref={ref} className={className} rows={minRows} value={value} onChange={(e) => onChange(e.target.value)} {...rest} />;
}

export function Card({ title, hint, actions, children, id, badge }) {
  return (
    <section className="card" id={id}>
      <div className="card-head">
        <h2>{title}</h2>
        {badge}
        {hint && <span className="hint">{hint}</span>}
        <span className="spacer" />
        {actions}
      </div>
      {children}
    </section>
  );
}

/** 엔터/쉼표로 추가하는 태그 입력 */
export function TagInput({ values, onChange, placeholder }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const parts = draft.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) onChange([...values, ...parts.filter((p) => !values.includes(p))]);
    setDraft('');
  };
  return (
    <div>
      <div>
        {values.map((v) => (
          <span key={v} className="chip on">
            {v}
            <button aria-label={`${v} 삭제`} onClick={() => onChange(values.filter((x) => x !== v))}>
              ✕
            </button>
          </span>
        ))}
      </div>
      <input
        className="input"
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            add();
          }
        }}
        onBlur={add}
      />
    </div>
  );
}

/** 작업 실행 + 로딩/오류 상태 관리 */
export function useTask() {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const lastRef = useRef(null);
  const run = async (label, fn) => {
    lastRef.current = { label, fn };
    setBusy(label);
    setError(null);
    try {
      return await fn((msg) => setBusy(msg));
    } catch (e) {
      console.error(e);
      setError({ message: e.message || String(e), detail: e.detail, retryable: e.retryable, code: e.code });
      return undefined;
    } finally {
      setBusy(null);
    }
  };
  const retry = () => lastRef.current && run(lastRef.current.label, lastRef.current.fn);
  return { busy, error, run, retry, clearError: () => setError(null) };
}

export function Busy({ label }) {
  if (!label) return null;
  return (
    <div className="progress" role="status">
      <span className="spinner" />
      {label}
    </div>
  );
}

export function downloadText(filename, text) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

/** 🔄 미리보기에 반영: (필요하면 onSync 로 값을 정리하고) 미리보기를 그 부분으로 스크롤해서 반짝 표시 */
export function PreviewSyncButton({ sec, onSync, label = '미리보기에 반영' }) {
  return (
    <button
      className="btn sm soft"
      onClick={() => {
        onSync?.();
        setTimeout(() => window.dispatchEvent(new CustomEvent('preview-focus', { detail: sec })), 60);
      }}
      data-testid={`sync-${sec}`}
    >
      🔄 {label}
    </button>
  );
}

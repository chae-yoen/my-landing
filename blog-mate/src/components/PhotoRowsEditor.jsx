import React, { useRef, useState } from 'react';
import { ACCEPT } from '../lib/image.js';
import { photoNumberMap, sectionPhotoRows } from '../lib/compose.js';

/**
 * 단락 사진 자리 편집: 한 줄에 사진 합치기(나란히) / 나누기 / 줄 순서 바꾸기 / 단락에서 빼기
 * onChange(rows) → section.photoRows 와 photoIds 를 함께 바꿈
 */
export default function PhotoRowsEditor({ section, photos, layout, cover = false, onChange, testid }) {
  const rows = sectionPhotoRows(section, photos, layout, { cover });
  if (!rows.length) return null;
  const byId = new Map(photos.map((p) => [p.id, p]));
  const num = photoNumberMap(photos);
  const set = (next) => onChange(next.filter((r) => r.length));
  const moveRow = (i, d) => {
    const n = rows.map((r) => [...r]);
    if (i + d < 0 || i + d >= n.length) return;
    [n[i], n[i + d]] = [n[i + d], n[i]];
    set(n);
  };
  const mergeUp = (i) => {
    const n = rows.map((r) => [...r]);
    n[i - 1] = [...n[i - 1], ...n[i]];
    n.splice(i, 1);
    set(n);
  };
  const split = (i) => {
    const n = rows.map((r) => [...r]);
    n.splice(i, 1, ...n[i].map((id) => [id]));
    set(n);
  };
  const swapInRow = (i) => {
    const n = rows.map((r) => [...r]);
    n[i].reverse();
    set(n);
  };
  const remove = (id) => set(rows.map((r) => r.filter((x) => x !== id)));
  const auto = (size) => {
    const ids = rows.flat();
    const n = [];
    for (let k = 0; k < ids.length; k += size) n.push(ids.slice(k, k + size));
    set(n);
  };
  return (
    <div className="photo-rows" data-testid={testid}>
      <div className="row small" style={{ marginBottom: 6 }}>
        <span className="grow">📷 사진 자리 (한 줄 = 블로그에서 나란히 들어가는 사진)</span>
        <button className="btn sm" onClick={() => auto(2)}>2장씩 묶기</button>
        <button className="btn sm" onClick={() => auto(1)}>1장씩</button>
      </div>
      {rows.map((row, i) => (
        <div key={row.join('-')} className="photo-row" data-testid={`${testid}-row`}>
          <div className="photo-row-imgs">
            {row.map((id) => (
              <div key={id} className="photo-row-img">
                {byId.get(id)?.dataUrl ? <img src={byId.get(id).dataUrl} alt="" /> : <div className="ph" />}
                <span className="num">{num.get(id)}</span>
                <button className="x" title="이 단락에서 빼기" aria-label={`사진 ${num.get(id)} 빼기`} onClick={() => remove(id)}>
                  ✕
                </button>
              </div>
            ))}
          </div>
          <div className="photo-row-tools">
            {i > 0 && rows[i - 1].length + row.length <= 3 && (
              <button className="btn sm soft" onClick={() => mergeUp(i)} data-testid={`${testid}-merge-${i}`} title="윗줄 사진 옆에 나란히 넣기">
                ⤴ 윗줄과 합치기
              </button>
            )}
            {row.length > 1 && (
              <>
                <button className="btn sm" onClick={() => split(i)} data-testid={`${testid}-split-${i}`}>
                  나누기
                </button>
                <button className="btn sm" onClick={() => swapInRow(i)} title="좌우 바꾸기">
                  ⇄
                </button>
              </>
            )}
            <button className="btn sm" onClick={() => moveRow(i, -1)} disabled={i === 0} aria-label="위로">
              ▲
            </button>
            <button className="btn sm" onClick={() => moveRow(i, 1)} disabled={i === rows.length - 1} aria-label="아래로">
              ▼
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * 소제목에 사진 더 넣기: 올려둔 사진 중에서 고르기(다른 소제목에 있던 사진은 이쪽으로 옮겨짐) / 새 사진 바로 올리기
 */
export function SectionPhotoAdder({ section, sections, photos, coverId, onAdd, onUpload, testid }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const fileRef = useRef(null);
  const num = photoNumberMap(photos);
  const where = new Map();
  sections.forEach((s) => (s.photoIds || []).forEach((id) => where.set(id, s)));
  const candidates = photos
    .filter((p) => !(section.photoIds || []).includes(p.id))
    .sort((a, b) => (where.has(a.id) ? 1 : 0) - (where.has(b.id) ? 1 : 0) || num.get(a.id) - num.get(b.id));
  const label = (s) => (s.kind === 'intro' ? '도입부' : `${s.emoji || ''} ${s.heading || ''}`.trim().slice(0, 14));
  return (
    <div className="photo-adder" data-testid={testid}>
      <div className="row small">
        <button className="btn sm soft" onClick={() => setOpen((o) => !o)} data-testid={`${testid}-toggle`}>
          {open ? '닫기' : '＋ 사진 넣기'}
        </button>
        <button className="btn sm" onClick={() => fileRef.current?.click()} disabled={!!busy}>
          📤 새 사진 올려서 넣기
        </button>
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          data-testid={`${testid}-file`}
          onChange={async (e) => {
            const files = [...e.target.files];
            e.target.value = '';
            if (!files.length) return;
            setBusy('사진 처리 중…');
            try {
              await onUpload(files, setBusy);
            } finally {
              setBusy('');
            }
          }}
        />
        {busy && <span className="small">⏳ {busy}</span>}
        {!(section.photoIds || []).length && !open && <span className="small">이 소제목엔 아직 사진이 없어요</span>}
      </div>
      {open && (
        <div style={{ marginTop: 8 }}>
          <p className="small" style={{ margin: '0 0 6px' }}>누르면 이 소제목 맨 뒤에 들어가요. 다른 소제목에 있던 사진은 이쪽으로 옮겨져요 (빼기는 위 사진의 ✕)</p>
          {candidates.length ? (
            <div className="photo-pick">
              {candidates.map((p) => {
                const at = where.get(p.id);
                const isCover = p.id === coverId;
                return (
                  <button key={p.id} className={`photo-pick-item ${at ? 'used' : ''}`} onClick={() => onAdd([p.id])} title={isCover ? '대표 사진은 글 맨 위에 들어가요' : at ? `${label(at)}에서 옮겨오기` : '아직 안 들어간 사진'} data-testid={`${testid}-pick`}>
                    {p.dataUrl ? <img src={p.dataUrl} alt="" /> : <div className="ph" />}
                    <span className="num">{num.get(p.id)}</span>
                    <span className="where">{isCover ? '대표' : at ? label(at) : '안 들어감'}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="small">넣을 수 있는 사진이 없어요. 새 사진을 올려 주세요</p>
          )}
        </div>
      )}
    </div>
  );
}

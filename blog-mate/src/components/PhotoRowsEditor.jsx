import React from 'react';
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

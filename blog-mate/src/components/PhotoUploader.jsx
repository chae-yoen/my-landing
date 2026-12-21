import React, { useRef, useState } from 'react';
import { ACCEPT, imageFingerprint, markPhotoQuality, processImage, sha256 } from '../lib/image.js';
import { uid } from '../lib/defaults.js';

/** 고른 파일 → 앱 사진 목록 항목 (크기 줄이기, HEIC 변환, 중복·흐림 판별용 지문) */
export async function filesToPhotos(fileList, maxSize = 1568, onProgress) {
  const files = [...fileList].filter((f) => /^image\//.test(f.type) || /\.(heic|heif|jpe?g|png|webp|gif|bmp)$/i.test(f.name));
  if (!files.length) return { added: [], errors: ['사진 파일(JPG, PNG, WEBP, HEIC)만 올릴 수 있어요'] };
  const added = [];
  const errors = [];
  for (let i = 0; i < files.length; i++) {
    onProgress?.(`사진 처리 중 ${i + 1}/${files.length}`);
    try {
      const r = await processImage(files[i], maxSize);
      const fp = await imageFingerprint(r.dataUrl).catch(() => ({}));
      const hash = await sha256(r.dataUrl).catch(() => null);
      added.push({ id: uid('ph'), name: files[i].name, ...r, ...fp, hash, memo: '', analysis: null, addedAt: new Date().toISOString() });
    } catch (e) {
      errors.push(e.message);
    }
  }
  return { added, errors };
}

/**
 * 사진 업로드 / 순서 변경 / 삭제
 * - 업로드 순서대로 번호 부여, 사용자가 직접 바꾸기 전에는 순서를 바꾸지 않음
 */
export default function PhotoUploader({ photos, onChange: rawChange, maxSize = 1568, onError, coverId, coverAuto, onSetCover }) {
  // 순서가 바뀌거나 사진이 추가·삭제될 때마다 중복·흐림 표시 다시 계산
  const onChange = (next) => rawChange(markPhotoQuality(next));
  const setMemo = (id, memo) => rawChange(photos.map((p) => (p.id === id ? { ...p, memo } : p)));
  const inputRef = useRef(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState('');
  const [dragIdx, setDragIdx] = useState(null);
  const [dropIdx, setDropIdx] = useState(null);

  const addFiles = async (fileList) => {
    const { added, errors } = await filesToPhotos(fileList, maxSize, setBusy);
    setBusy('');
    if (added.length) onChange([...photos, ...added]);
    if (errors.length) onError?.(errors.join('\n'));
  };

  const move = (from, to) => {
    if (to < 0 || to >= photos.length || from === to) return;
    const next = [...photos];
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it);
    onChange(next);
  };

  return (
    <div>
      <div
        className={`dropzone ${over ? 'over' : ''}`}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          if (dragIdx !== null) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          if (dragIdx !== null) return;
          e.preventDefault();
          setOver(false);
          addFiles(e.dataTransfer.files);
        }}
        role="button"
        tabIndex={0}
      >
        📷 사진을 여기로 끌어다 놓거나 <b>클릭해서 선택</b>하세요
        <div className="small">여러 장 한 번에 가능 · JPG, JPEG, PNG, WEBP, HEIC · 올린 순서대로 번호가 붙어요</div>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT}
          hidden
          data-testid="photo-input"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {busy && <div className="small" style={{ marginTop: 8 }}>⏳ {busy}</div>}
      {photos.length > 0 && (
        <>
          <div className="row" style={{ marginTop: 10 }}>
            <span className="small grow">총 {photos.length}장 · 사진을 끌어서 순서를 바꾸거나 ◀ ▶ 버튼을 눌러 주세요</span>
            <button className="btn sm danger" onClick={() => confirm('사진을 모두 삭제할까요?') && onChange([])}>
              전체 삭제
            </button>
          </div>
          <div className="photo-grid">
            {photos.map((p, i) => (
              <div
                key={p.id}
                className={`photo ${dragIdx === i ? 'dragging' : ''} ${dropIdx === i && dragIdx !== i ? 'drop-target' : ''}`}
                draggable
                onDragStart={(e) => {
                  setDragIdx(i);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(i));
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDropIdx(i);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const from = dragIdx ?? Number(e.dataTransfer.getData('text/plain'));
                  move(from, i);
                  setDragIdx(null);
                  setDropIdx(null);
                }}
                onDragEnd={() => {
                  setDragIdx(null);
                  setDropIdx(null);
                }}
                data-testid="photo-tile"
              >
                <img src={p.dataUrl} alt={`사진 ${i + 1}`} />
                <span className="num">{i + 1}</span>
                <div className="flags">
                  {coverId === p.id && (
                    <span className="badge pink" data-testid="cover-badge" title={coverAuto ? '자동으로 고른 대표 사진이에요. ★로 바꿀 수 있어요' : '깨비가 고른 대표 사진'}>
                      {coverAuto ? '대표(자동)' : '★ 대표'}
                    </span>
                  )}
                  {p.dupOf && <span className="badge warn" title={`사진 ${photos.findIndex((x) => x.id === p.dupOf) + 1}번과 비슷해요`}>중복?</span>}
                  {p.blurry && <span className="badge warn">흐림</span>}
                </div>
                <div className="tools">
                  <button title="앞으로" aria-label={`사진 ${i + 1} 앞으로`} onClick={() => move(i, i - 1)}>
                    ◀
                  </button>
                  <button title="뒤로" aria-label={`사진 ${i + 1} 뒤로`} onClick={() => move(i, i + 1)}>
                    ▶
                  </button>
                  {onSetCover && (
                    <button title={coverId === p.id && !coverAuto ? '대표 사진 고르기 취소 (자동으로)' : '대표 사진으로'} aria-label={`사진 ${i + 1} 대표 사진`} onClick={() => onSetCover(p.id)}>
                      ★
                    </button>
                  )}
                  <button title="삭제" aria-label={`사진 ${i + 1} 삭제`} onClick={() => onChange(photos.filter((x) => x.id !== p.id))}>
                    ✕
                  </button>
                </div>
                {p.analysis && <span className="cat">{p.analysis.category}</span>}
                <input
                  className="memo"
                  value={p.memo || ''}
                  placeholder="메모 (예: 제일 맛있었음)"
                  onChange={(e) => setMemo(p.id, e.target.value)}
                  onMouseDown={(e) => e.stopPropagation()}
                  draggable={false}
                  data-testid={`memo-${i}`}
                />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

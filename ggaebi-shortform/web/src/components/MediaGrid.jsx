import React, { useState } from 'react';
import { api, upload, fileUrl, isRemoteView } from '../api.js';
import { uploadChunked } from '../upload.js';
import { Badge, Dropzone } from './common.jsx';
import { useApp } from '../App.jsx';

export const ACCEPT_MEDIA = '.jpg,.jpeg,.png,.webp,.heic,.heif,.mp4,.mov,.m4v,.webm,image/*,video/*';

export function flagBadges(m) {
  const f = m.flags || {};
  const out = [];
  if (f.exactDuplicateOf) out.push(<Badge key="dup" kind="bad" title="완전히 같은 파일이 이미 있어요">중복</Badge>);
  else if (f.similarGroup && !f.bestInGroup) out.push(<Badge key="sim" kind="warn" title="비슷한 사진 중 더 선명한 사진이 있어요">유사(차선)</Badge>);
  else if (f.similarGroup) out.push(<Badge key="simb" kind="ok" title="비슷한 사진 중 가장 좋은 컷">유사중 베스트</Badge>);
  if (f.blurry) out.push(<Badge key="bl" kind="bad" title="초점이 흐린 사진">흐림</Badge>);
  if (f.motionBlur) out.push(<Badge key="mb" kind="warn" title="흔들린 것 같아요">흔들림</Badge>);
  if (f.lowRes) out.push(<Badge key="lr" kind="warn" title="해상도가 낮아 영상에서 깨져 보일 수 있어요">저화질</Badge>);
  if (f.dark) out.push(<Badge key="dk" kind="neutral">어두움</Badge>);
  return out;
}

export async function uploadMedia(projectId, files, setProgress) {
  // 이 PC에서는 한 번에 바로, 휴대폰·인터넷 주소에서는 사진 줄이기 + 조각 동시 업로드 + 재시도
  if (!isRemoteView()) return upload(`/api/projects/${projectId}/media`, files, {}, (p) => setProgress?.(p));
  return uploadChunked(projectId, files, uploadProgress(setProgress));
}

/** 업로드 진행 상황 → 화면 문구 */
export function uploadProgress(setProgress) {
  const mb = (b) => (b / 1024 / 1024).toFixed(1);
  return (s) => {
    if (s.phase === 'shrink') setProgress?.({ pct: 0, text: `사진 크기 줄이는 중 ${s.done + 1}/${s.total} (화질은 그대로)` });
    else if (s.phase === 'upload') {
      const pct = s.done / s.total;
      const eta = s.etaSec != null ? (s.etaSec > 90 ? ` · 약 ${Math.ceil(s.etaSec / 60)}분 남음` : ` · 약 ${Math.ceil(s.etaSec)}초 남음`) : '';
      setProgress?.({ pct, text: `올리는 중 ${Math.round(pct * 100)}% (${mb(s.done)}/${mb(s.total)}MB${s.bytesPerSec ? ` · ${mb(s.bytesPerSec)}MB/s` : ''}${eta})${s.saved > 1e6 ? ` · 사진 줄여서 ${mb(s.saved)}MB 아낌` : ''}${s.background ? ' · 다른 앱 써도 계속 올라가요' : ''}` });
    } else if (s.phase === 'upload-bg') setProgress?.({ pct: 1 - s.left / s.total, text: `올리는 중 (${s.total - s.left}/${s.total}개 완료) · 다른 앱 써도 계속 올라가요` });
    else if (s.phase === 'process') setProgress?.({ pct: 1, text: `서버에서 처리 중 ${s.done}/${s.total} (동영상은 변환에 시간이 조금 걸려요)` });
  };
}

/** 업로드 진행 표시 문구 (숫자 또는 {pct, text}) */
export function uploadText(u, prefix = '업로드 중') {
  if (u == null) return '';
  return typeof u === 'number' ? `${prefix} ${Math.round(u * 100)}%` : u.text;
}

export default function MediaGrid({ project, onProject, categories, showCategory, showUsage, selectable, onSelect, selectedId }) {
  const { toast } = useApp();
  const [dragId, setDragId] = useState(null);
  const [uploading, setUploading] = useState(null);

  const onFiles = async (files) => {
    setUploading(0);
    try {
      const res = await uploadMedia(project.id, files, setUploading);
      onProject(res.project);
      if (res.errors?.length) res.errors.forEach((e) => toast(e.error, 'err'));
      if (res.added?.length) toast(`${res.added.length}개 파일을 추가했어요`);
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      setUploading(null);
    }
  };

  const del = async (m) => {
    if (!confirm(`${m.originalName} 파일을 삭제할까요? (원본 사본도 함께 삭제돼요)`)) return;
    try { onProject(await api.del(`/api/projects/${project.id}/media/${m.id}`)); } catch (e) { toast(e.message, 'err'); }
  };
  const patch = async (m, body) => {
    try { onProject(await api.patch(`/api/projects/${project.id}/media/${m.id}`, body)); } catch (e) { toast(e.message, 'err'); }
  };
  const drop = async (target) => {
    if (!dragId || dragId === target.id) return;
    const ids = project.media.map((m) => m.id).filter((id) => id !== dragId);
    ids.splice(ids.indexOf(target.id), 0, dragId);
    setDragId(null);
    onProject(await api.post(`/api/projects/${project.id}/media/reorder`, { ids }));
  };

  return (
    <div>
      <div className="media-grid">
        {project.media.map((m) => (
          <div
            key={m.id}
            className={`media-card ${m.excluded ? 'excluded' : ''} ${selectable ? 'selectable' : ''} ${selectedId === m.id ? 'selected' : ''}`}
            draggable={!selectable}
            onDragStart={() => setDragId(m.id)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => drop(m)}
            onClick={() => selectable && onSelect?.(m)}
          >
            <div className="thumb">
              <img src={fileUrl(project.id, m.thumbFile)} alt={m.originalName} loading="lazy" />
              {m.kind === 'video' && <span className="vid-badge">▶ {m.duration?.toFixed(1)}s</span>}
              <span className="orient">{m.orientation === 'landscape' ? '가로' : m.orientation === 'portrait' ? '세로' : '정사각'}</span>
              {showUsage && <span className={`use-badge ${m.used ? 'used' : ''}`}>{m.used ? '사용 중' : '미사용'}</span>}
            </div>
            <div className="media-meta">
              <div className="name" title={m.originalName}>{m.originalName}</div>
              <div className="badges">{flagBadges(m)}{m.notes?.map((n) => <Badge key={n} kind="neutral">{n}</Badge>)}</div>
              {showCategory && (
                <select value={m.manualCategory || m.ai?.category || m.ruleCategory || ''} onChange={(e) => patch(m, { manualCategory: e.target.value })} onClick={(e) => e.stopPropagation()}>
                  {(categories || []).map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              )}
              {showCategory && m.ai?.description && <div className="small muted">{m.ai.description}</div>}
              {showCategory && (
                <div className="small muted">
                  매력도 {Math.round((m.ai?.appeal ?? m.metrics?.appeal ?? 0) * 100)} · 후킹 {Math.round((m.ai?.hookScore ?? m.metrics?.hookScore ?? 0) * 100)}
                  {m.ai ? ' (AI)' : ' (로컬)'} · 선명도 {Math.round(m.metrics?.sharpness || 0)}
                </div>
              )}
              {!selectable && (
                <div className="row gap-xs">
                  <button className="btn tiny ghost" onClick={(e) => { e.stopPropagation(); patch(m, { excluded: !m.excluded }); }}>{m.excluded ? '다시 포함' : '영상에서 제외'}</button>
                  <button className="btn tiny ghost danger" onClick={(e) => { e.stopPropagation(); del(m); }}>삭제</button>
                </div>
              )}
            </div>
          </div>
        ))}
        {!selectable && (
          <Dropzone onFiles={onFiles} accept={ACCEPT_MEDIA}>
            <div className="add-more">{uploading != null ? uploadText(uploading) : '＋ 파일 추가'}</div>
          </Dropzone>
        )}
      </div>
      {!selectable && project.media.length > 1 && <p className="hint">카드를 끌어서 순서를 바꿀 수 있어요. 원본 파일은 그대로 보존돼요.</p>}
    </div>
  );
}

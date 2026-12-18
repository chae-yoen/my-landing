import React from 'react';
import { buildDocument, buildHashtagLine } from '../lib/compose.js';
import { DEFAULT_DESIGN } from '../lib/defaults.js';

function Lines({ text, align, bold, style }) {
  return (text || '').split('\n').map((l, i) => (
    <div key={i} className="p-line" style={{ textAlign: align, fontWeight: bold ? 700 : undefined, ...style }}>
      {l || '\u00a0'}
    </div>
  ));
}

const Blank = () => <div className="p-line">{'\u00a0'}</div>;

/**
 * 네이버 블로그처럼 보이는 미리보기 (mode: mobile | pc)
 * 디자인 프리셋(정렬·글자 크기·색·구분선·스티커·사진 배치)을 그대로 반영
 */
export default function PhonePreview({ post, style, mode = 'mobile', align: alignOverride }) {
  const design = { ...DEFAULT_DESIGN, ...(style.design || {}) };
  const align = alignOverride || design.align || 'center';
  const photoById = new Map((post.photos || []).map((p) => [p.id, p]));
  const confirmIds = new Set((post.sections || []).filter((s) => s.paragraphs?.some((p) => p.needsConfirm)).map((s) => s.id));
  const text = { fontSize: design.fontSize, color: design.textColor || '#333', lineHeight: design.lineHeight };
  const doc = buildDocument(post, style);
  const width = { small: '70%', default: '100%', large: '100%' }[design.photoSize] || '100%';

  const body = doc.map((b, i) => {
    switch (b.type) {
      case 'photos':
        return (
          <div key={i} style={{ margin: '14px auto', width }}>
            {b.rows.map((row, r) => (
              <div key={r} className="p-row">
                {row.map((id) => photoById.get(id)).filter((p) => p?.dataUrl).map((p) => (
                  <img key={p.id} src={p.dataUrl} alt="" style={{ aspectRatio: row.length > 1 ? '1' : undefined }} />
                ))}
              </div>
            ))}
          </div>
        );
      case 'divider':
        return <hr key={i} className="p-divider" />;
      case 'sticker':
        return (
          <div key={i} className="p-sticker" title="스티커 자리 (네이버에서 직접 넣어요)">
            🌸
          </div>
        );
      case 'map':
        return (
          <div key={i} className="p-map">
            🗺️ <b>{b.name}</b>
            <div className="small">지도 자리 (네이버 글쓰기에서 장소 추가로 넣어요)</div>
          </div>
        );
      case 'heading':
        return (
          <div key={i} className={confirmIds.has(b.sectionId) ? 'confirm-flag' : ''}>
            <Lines text={b.text} align={align} bold={design.headingBold !== false} style={{ ...text, fontSize: design.headingSize || design.fontSize }} />
            <Blank />
          </div>
        );
      case 'text': {
        const paras = b.text.split(/\n\s*\n/);
        return (
          <div key={i} className={b.sectionId && confirmIds.has(b.sectionId) ? 'confirm-flag' : ''} style={{ marginBottom: 8 }}>
            {paras.map((p, j) => (
              <React.Fragment key={j}>
                <Lines text={p} align={align} style={text} />
                {j < paras.length - 1 && Array.from({ length: design.paragraphGap || 1 }, (_, k) => <Blank key={k} />)}
              </React.Fragment>
            ))}
          </div>
        );
      }
      case 'info':
        return (
          <div key={i} style={{ margin: '12px 0' }}>
            {b.lines.map((l, j) => (
              <div key={j} className="p-line" style={{ ...text, textAlign: align, fontWeight: l.bold ? 700 : undefined }}>
                {l.text || '\u00a0'}
              </div>
            ))}
          </div>
        );
      case 'recommend':
        return (
          <div key={i} style={{ margin: '12px 0' }}>
            <Lines text={b.title} align={align} bold style={text} />
            <Blank />
            <Lines text={b.items.map((x) => `✅ ${x}`).join('\n')} align={align} style={text} />
          </div>
        );
      default:
        return (
          <div key={i} style={{ margin: '12px 0' }}>
            <Lines text={b.text} align={align} style={text} />
          </div>
        );
    }
  });

  const title = <div className="p-title">{post.title || <span style={{ color: '#bbb' }}>제목이 여기에 표시돼요</span>}</div>;
  const tags = !style.hashtagsInBody && post.hashtags?.include !== false && post.hashtags?.items?.length > 0 && (
    <div className="p-tags" title="네이버 태그 칸">
      {buildHashtagLine(post)}
    </div>
  );

  if (mode === 'pc') {
    return (
      <div className="pc-frame" data-testid="pc-preview">
        <div className="pc-inner">
          {title}
          {body}
          {tags}
        </div>
      </div>
    );
  }
  return (
    <div className="phone" data-testid="phone-preview">
      <div className="status-bar" />
      <div className="blog-head">blog · 깨비</div>
      <div className="scroll">
        {title}
        {body}
        {tags}
      </div>
    </div>
  );
}

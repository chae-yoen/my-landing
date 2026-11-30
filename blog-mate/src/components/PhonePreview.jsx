import React from 'react';
import { buildInfoBlock, buildRecommendBlock, buildHashtagLine, sponsorNoticeFor } from '../lib/compose.js';

function Lines({ text, align }) {
  return (text || '').split('\n').map((l, i) => (
    <div key={i} className="p-line" style={{ textAlign: align }}>
      {l || ' '}
    </div>
  ));
}

/** 네이버 모바일 블로그처럼 보이는 미리보기 */
export default function PhonePreview({ post, style, align = 'center' }) {
  const photoById = new Map((post.photos || []).map((p) => [p.id, p]));
  const order = new Map((post.photos || []).map((p, i) => [p.id, i]));
  const hasInfo = post.research || post.info;
  const info = hasInfo ? buildInfoBlock(post) : '';
  const infoPos = style.infoPosition || 'afterFirstSection';
  const infoEl = hasInfo && (
    <div className="p-info" style={{ margin: '18px 0' }}>
      <Lines text={info} align="left" />
    </div>
  );
  const sections = post.sections?.length ? post.sections : post.outline || [];
  const sponsor = sponsorNoticeFor(post.input, style.sponsorTemplates);
  return (
    <div className="phone" data-testid="phone-preview">
      <div className="status-bar" />
      <div className="blog-head">blog · 깨비</div>
      <div className="scroll">
        <div className="p-title">{post.title || <span style={{ color: '#bbb' }}>제목이 여기에 표시돼요</span>}</div>
        {infoPos === 'top' && infoEl}
        {sections.map((s, i) => (
          <React.Fragment key={s.id}>
            {(s.photoIds || []).length > 0 && (
              <div className="p-imgs">
                {[...s.photoIds].sort((a, b) => order.get(a) - order.get(b)).map((id) => photoById.get(id)).filter((p) => p && p.dataUrl).map((p) => (
                  <img key={p.id} className="p-img" src={p.dataUrl} alt="" />
                ))}
              </div>
            )}
            <div className="p-heading">
              {s.emoji} {s.heading}
            </div>
            <div className="p-line">{' '}</div>
            {(s.paragraphs || []).map((p, j) => (
              <div key={p.id} className={p.needsConfirm ? 'confirm-flag' : ''} title={p.needsConfirm ? `확인 필요: ${p.confirmNote}` : ''}>
                <Lines text={p.text} align={align} />
                {j < s.paragraphs.length - 1 && <div className="p-line">{' '}</div>}
              </div>
            ))}
            <div className="p-line">{' '}</div>
            {i === 0 && infoPos === 'afterFirstSection' && infoEl}
          </React.Fragment>
        ))}
        {infoPos === 'bottom' && infoEl}
        {post.closing?.include !== false && post.closing?.text && (
          <>
            <div className="p-heading">{post.closing.heading || style.closingHeading}</div>
            <div className="p-line">{' '}</div>
            <Lines text={post.closing.text} align={align} />
            <div className="p-line">{' '}</div>
          </>
        )}
        {post.recommend?.include !== false && post.recommend?.items?.length > 0 && (
          <div style={{ margin: '12px 0' }}>
            <Lines text={buildRecommendBlock(post)} align="left" />
          </div>
        )}
        {sponsor && <div className="small" style={{ margin: '12px 0' }}>{sponsor}</div>}
        {post.hashtags?.include !== false && post.hashtags?.items?.length > 0 && <div className="p-tags">{buildHashtagLine(post)}</div>}
      </div>
    </div>
  );
}

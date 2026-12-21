import React, { useState } from 'react';
import { AutoTextarea, Busy, Card, CopyButton, ErrorBox, PreviewSyncButton, TagInput, useApp, useTask } from './common.jsx';
import PhotoUploader from './PhotoUploader.jsx';
import PhotoRowsEditor, { SectionPhotoAdder } from './PhotoRowsEditor.jsx';
import { filesToPhotos } from './PhotoUploader.jsx';
import { markPhotoQuality } from '../lib/image.js';
import { PHOTO_CATEGORIES, POST_TYPES, uid } from '../lib/defaults.js';
import {
  bodyCharCount, buildBodyText, buildHashtagLine, coverPhotoId, buildInfoBlock, buildRecommendBlock, keywordReport, photoMarker, sectionText, UNKNOWN,
} from '../lib/compose.js';
import { cleanTitle, countChars, countKeyword, headingLength, HEADING_MAX, lintText, normalizeHashtags, polishParagraph } from '../lib/text.js';
import * as PL from '../lib/pipeline.js';

const polishOpts = (style) => ({ min: style.lineMin, max: style.lineMax, paraMax: style.paraMax });
/** 소제목 글자 수 (모바일 한 줄 기준) */
const HeadingCount = ({ text }) => {
  const n = headingLength(text);
  return (
    <span className={`badge ${n > HEADING_MAX ? 'danger' : ''}`} title="이모지 빼고 공백 포함 · 넘으면 모바일에서 두 줄로 넘어가요" data-testid="heading-count">
      {n}/{HEADING_MAX}
    </span>
  );
};
const RegenBtn = ({ onClick, disabled, label = '다시 생성' }) => (
  <button className="btn sm" onClick={onClick} disabled={disabled}>
    🔄 {label}
  </button>
);

// ─────────────────────────────── 입력 폼
export function InputForm({ post, setPost, onError }) {
  const { settings, style } = useApp();
  const inp = post.input;
  const set = (k, v) => setPost((p) => ({ ...p, input: { ...p.input, [k]: v } }));
  const kws = inp.bodyKeywords || [];
  return (
    <>
      <Card title="🏠 기본 입력 정보" id="input" hint="필수는 매장명·주소·사진 3가지뿐이에요">
        <div className="row" style={{ marginBottom: 10 }}>
          <span className="small">포스팅 유형</span>
          {POST_TYPES.map((t) => (
            <span key={t} className={`chip ${(inp.type || '맛집') === t ? 'on' : ''}`} onClick={() => set('type', t)}>
              {t}
            </span>
          ))}
        </div>
        <div className="grid2">
          <label className="field">
            <span>
              {inp.type === '제품 리뷰' ? '제품명' : '매장명'} <b>*</b>
            </span>
            <input className="input" value={inp.name} onChange={(e) => set('name', e.target.value)} placeholder="예: 깨비식당 강남점" data-testid="input-name" />
          </label>
          <label className="field">
            <span>
              {inp.type === '제품 리뷰' ? '구매처·브랜드' : '주소'} <b>*</b>
            </span>
            <input className="input" value={inp.address} onChange={(e) => set('address', e.target.value)} placeholder="예: 서울 강남구 테헤란로 123" data-testid="input-address" />
          </label>
        </div>
        <details className="optional" style={{ marginTop: 12 }}>
          <summary>선택 입력 (안 써도 초안 생성 가능 · 실제 경험을 적을수록 글이 자연스러워져요)</summary>
          <div className="col" style={{ marginTop: 8 }}>
            <div className="grid2">
              <label className="field">
                <span>방문 날짜</span>
                <input className="input" type="date" value={inp.visitDate} onChange={(e) => set('visitDate', e.target.value)} />
              </label>
              <label className="field">
                <span>방문 인원</span>
                <input className="input" value={inp.people || ''} onChange={(e) => set('people', e.target.value)} placeholder="예: 3명 (친구들과)" />
              </label>
            </div>
            <div className="grid2">
              <label className="field">
                <span>체험단·협찬 여부</span>
                <select className="input" value={inp.sponsored} onChange={(e) => set('sponsored', e.target.value)} data-testid="sponsored">
                  <option value="none">해당 없음 (내돈내산)</option>
                  <option value="sponsored">체험단·협찬 (제품·서비스 제공)</option>
                  <option value="ad">광고 (원고료 지원)</option>
                </select>
              </label>
              {inp.sponsored !== 'none' && (
                <label className="field">
                  <span>협찬 문구 (비우면 기본 문구)</span>
                  <input className="input" value={inp.sponsorText || ''} onChange={(e) => set('sponsorText', e.target.value)} placeholder="예: 업체로부터 식사를 제공받아 작성한 솔직 후기예요" />
                </label>
              )}
            </div>
            <label className="field">
              <span>주문한 메뉴</span>
              <input className="input" value={inp.menus} onChange={(e) => set('menus', e.target.value)} placeholder="예: 한우 모둠 2인, 된장찌개, 하이볼" />
            </label>
            <label className="field">
              <span>필수 제목 키워드 (엔터로 추가)</span>
              <TagInput values={inp.titleKeywords || []} onChange={(v) => set('titleKeywords', v)} placeholder="예: 강남역 맛집" />
            </label>
            <div className="field">
              <span className="small">필수 본문 키워드 · 키워드별 사용 횟수 (비우면 기본 {style.keywordDefaultCount}회)</span>
              {kws.map((k, i) => (
                <div className="row" key={i}>
                  <input
                    className="input grow"
                    value={k.kw}
                    placeholder="키워드"
                    data-testid={`kw-${i}`}
                    onChange={(e) => set('bodyKeywords', kws.map((x, j) => (j === i ? { ...x, kw: e.target.value } : x)))}
                  />
                  <input
                    className="input"
                    style={{ width: 80 }}
                    type="number"
                    min="0"
                    placeholder="횟수"
                    value={k.count ?? ''}
                    onChange={(e) => set('bodyKeywords', kws.map((x, j) => (j === i ? { ...x, count: e.target.value } : x)))}
                  />
                  <button className="btn sm" onClick={() => set('bodyKeywords', kws.filter((_, j) => j !== i))}>
                    ✕
                  </button>
                </div>
              ))}
              <div>
                <button className="btn sm" onClick={() => set('bodyKeywords', [...kws, { kw: '', count: '' }])} data-testid="add-kw">
                  ＋ 본문 키워드 추가
                </button>
              </div>
            </div>
            <label className="field">
              <span>체험단 미션</span>
              <AutoTextarea value={inp.mission} onChange={(v) => set('mission', v)} placeholder="예: 대표 메뉴 사진 3장 이상, 지도 첨부" />
            </label>
            <label className="field">
              <span>실제 방문 경험 (맛·분위기·서비스 등 내가 느낀 것)</span>
              <AutoTextarea value={inp.experience || inp.taste || ''} onChange={(v) => set('experience', v)} placeholder="예: 꼬리수육이 쫄깃했고 유통은 취향에 안 맞았음, 룸이 넓어서 회식하기 좋았음" data-testid="experience" />
            </label>
            <div className="field">
              <span className="small">문단별 경험 (적으면 이 개수와 순서대로 소제목을 만들어요)</span>
              {(inp.experienceBlocks || []).map((b, i) => (
                <div className="row" key={i}>
                  <span className="small">{i + 1}.</span>
                  <input className="input grow" value={b} onChange={(e) => set('experienceBlocks', inp.experienceBlocks.map((x, j) => (j === i ? e.target.value : x)))} placeholder="예: 압구정역 2번 출구 근처, 발렛 4,000원" />
                  <button className="btn sm" onClick={() => set('experienceBlocks', inp.experienceBlocks.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
              <div>
                <button className="btn sm" onClick={() => set('experienceBlocks', [...(inp.experienceBlocks || []), ''])}>＋ 문단 경험 추가</button>
              </div>
            </div>
            <div className="grid2">
              <label className="field">
                <span>좋았던 점</span>
                <AutoTextarea value={inp.pros} onChange={(v) => set('pros', v)} />
              </label>
              <label className="field">
                <span>아쉬웠던 점</span>
                <AutoTextarea value={inp.cons} onChange={(v) => set('cons', v)} />
              </label>
            </div>
            <label className="field">
              <span>추가 요청 사항</span>
              <AutoTextarea value={inp.etc} onChange={(v) => set('etc', v)} />
            </label>
            <div className="grid2">
              <label className="field">
                <span>이 글의 목표 분량 (공백 제외, 최소)</span>
                <input className="input" type="number" value={inp.targetMin ?? ''} placeholder="기본값 사용" onChange={(e) => set('targetMin', e.target.value ? Number(e.target.value) : null)} />
              </label>
              <label className="field">
                <span>최대</span>
                <input className="input" type="number" value={inp.targetMax ?? ''} placeholder="기본값 사용" onChange={(e) => set('targetMax', e.target.value ? Number(e.target.value) : null)} />
              </label>
            </div>
          </div>
        </details>
      </Card>
      <Card title="📷 방문 사진" id="photos-upload" hint="필수 · 업로드 순서가 기본 순서예요 · ★ 대표 사진 고르기 (안 고르면 제목 글자 넣은 썸네일을 AI가 찾아요) · 아래 칸에 사진별 메모" badge={<span className="badge">{post.photos.length}장</span>}>
        <PhotoUploader
          photos={post.photos}
          maxSize={settings.imageMaxSize}
          coverId={coverPhotoId(post)}
          coverAuto={!post.coverPhotoId}
          onSetCover={(id) => setPost((p) => ({ ...p, coverPhotoId: p.coverPhotoId === id ? null : id }))}
          onChange={(photos) => setPost((p) => ({ ...p, photos }))}
          onError={onError}
        />
      </Card>
    </>
  );
}

// ─────────────────────────────── 매장 정보 조사
const RESEARCH_FIELDS = [
  ['exactName', '정확한 매장명'], ['roadAddress', '도로명주소'], ['building', '건물명'], ['floor', '층수'], ['phone', '전화번호'],
  ['hours', '영업시간'], ['breakTime', '브레이크타임'], ['lastOrder', '라스트오더'], ['closedDays', '정기휴무'],
  ['parking', '주차 가능 여부'], ['parkingLocation', '주차장 위치'], ['parkingSupport', '주차 지원 시간'],
  ['reservation', '예약 가능 여부'], ['reservationMethod', '실제 예약 방법'],
];

export function ResearchPanel({ post, setPost }) {
  const t = useTask();
  const r = post.research;
  const setField = (k, value) =>
    setPost((p) => {
      // 주차·예약을 직접 고치면 미리보기에서도 바로 그 값이 보이게 요약 문장을 지움 (기본 정보 카드에서 다시 쓸 수 있어요)
      const info = p.info
        ? {
            ...p.info,
            ...(['parking', 'parkingLocation', 'parkingSupport'].includes(k) ? { parkingLines: [] } : {}),
            ...(['reservation', 'reservationMethod'].includes(k) ? { reservationLines: [] } : {}),
          }
        : p.info;
      return { ...p, info, research: { ...p.research, [k]: { value, source: p.research[k]?.source === '사용자 직접 입력' || !p.research[k]?.source ? '사용자 직접 입력' : `${p.research[k].source} (사용자 수정)` } } };
    });
  const run = () => t.run('매장 정보 조사 중 (웹 검색)', async (progress) => {
    const next = await PL.runResearch(post, { force: true, onProgress: progress });
    setPost((p) => ({ ...p, research: next.research, researchMode: 'web', category: next.category, researchError: null }));
  });
  return (
    <Card
      title="🔎 매장 기본 정보 조사"
      id="research"
      badge={r ? <span className={`badge ${post.researchMode === 'web' ? 'ok' : 'warn'}`}>{post.researchMode === 'web' ? '웹 검색 결과' : '직접 입력'}</span> : null}
      actions={
        <>
          <button className="btn sm primary" onClick={run} disabled={!post.input.name || !post.input.address || !!t.busy}>
            🌐 {r && post.researchMode === 'web' ? '다시 조사' : '웹에서 조사'}
          </button>
          {!r && (
            <button className="btn sm" onClick={() => setPost((p) => ({ ...p, research: PL.emptyResearch(p), researchMode: 'manual' }))}>
              ✍️ 직접 입력할게요
            </button>
          )}
          {r && <PreviewSyncButton sec="info" onSync={() => setPost((p) => ({ ...p, info: p.info ? { ...p.info, parkingLines: [], reservationLines: [] } : p.info }))} />}
        </>
      }
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {post.researchError && (
        <div className="alert warn">
          웹 검색으로 매장 정보를 가져오지 못했어요: {post.researchError}
          <br />
          아래 표에 직접 입력하거나 '웹에서 조사'를 다시 눌러 주세요. 확인되지 않은 항목은 '확인 필요'로 표시돼요
        </div>
      )}
      {!r && <p className="small">가게명과 주소로 네이버 플레이스·공식 홈페이지·공식 SNS·예약 플랫폼을 우선 검색해요. 다른 블로거 후기는 사실 정보로 쓰지 않아요</p>}
      {r && (
        <>
          <table className="tbl">
            <thead>
              <tr>
                <th style={{ width: 120 }}>항목</th>
                <th>내용 (수정 가능)</th>
                <th style={{ width: '28%' }}>출처</th>
              </tr>
            </thead>
            <tbody>
              {RESEARCH_FIELDS.map(([k, label]) => {
                const f = r[k] || {};
                const unknown = !f.value || f.value === UNKNOWN;
                // 세부 항목은 못 찾아도 글에 문제 없어서 경고 대신 '정보 없음'
                const optional = ['parkingLocation', 'parkingSupport', 'reservationMethod', 'building', 'floor', 'closedDays'].includes(k);
                return (
                  <tr key={k}>
                    <td>{label}</td>
                    <td>
                      <input className="input" value={f.value || ''} onChange={(e) => setField(k, e.target.value)} style={unknown && !optional ? { borderColor: 'var(--warn)' } : null} />
                    </td>
                    <td className="small" style={{ wordBreak: 'break-all' }}>
                      {unknown ? <span className={`badge ${optional ? '' : 'warn'}`}>{optional ? '정보 없음 (선택 항목)' : '확인 필요'}</span> : (
                        <>
                          {f.source}
                          {f.confidence === '확인 권장' && <span className="badge" style={{ marginLeft: 4 }} title="출처끼리 값이 달라요">출처마다 다름</span>}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
              <tr>
                <td>음식 종류</td>
                <td colSpan={2}>
                  <input className="input" value={r.category || ''} onChange={(e) => setPost((p) => ({ ...p, category: e.target.value, research: { ...p.research, category: e.target.value } }))} />
                </td>
              </tr>
              <tr>
                <td>지역 / 역</td>
                <td colSpan={2}>
                  <div className="grid3">
                    {['sigungu', 'dong', 'station'].map((k) => (
                      <input
                        key={k}
                        className="input"
                        placeholder={{ sigungu: '구', dong: '동네', station: '지하철역' }[k]}
                        value={r.region?.[k] || ''}
                        onChange={(e) => setPost((p) => ({ ...p, research: { ...p.research, region: { ...(p.research.region || {}), [k]: e.target.value } } }))}
                      />
                    ))}
                  </div>
                </td>
              </tr>
              <tr>
                <td>대표 메뉴</td>
                <td colSpan={2}>
                  <AutoTextarea
                    value={(r.signatureMenus || []).map((m) => `${m.name}${m.price ? ` / ${m.price}` : ''}`).join('\n')}
                    onChange={(v) =>
                      setPost((p) => ({
                        ...p,
                        research: {
                          ...p.research,
                          signatureMenus: v.split('\n').filter(Boolean).map((line) => {
                            const [name, price] = line.split('/').map((s) => s.trim());
                            return { name, price: price || '', source: '사용자 직접 입력' };
                          }),
                        },
                      }))
                    }
                    placeholder="메뉴명 / 가격 (한 줄에 하나)"
                  />
                </td>
              </tr>
            </tbody>
          </table>
          {r.branchNote && <p className="small">📍 지점 확인: {r.branchNote}</p>}
          {r.notes && <p className="small">📝 참고: {r.notes}</p>}
        </>
      )}
    </Card>
  );
}

// ─────────────────────────────── 사진 분석 결과
export function PhotoAnalysisPanel({ post, setPost }) {
  const t = useTask();
  const run = (force) =>
    t.run('사진 분석 중', async (progress) => {
      const next = await PL.runPhotos(post, { force, onProgress: progress });
      const byId = new Map(next.photos.map((p) => [p.id, p.analysis]));
      setPost((p) => ({ ...p, photos: p.photos.map((ph) => (byId.get(ph.id) ? { ...ph, analysis: byId.get(ph.id) } : ph)) }));
    });
  const setA = (id, patch) => setPost((p) => ({ ...p, photos: p.photos.map((ph) => (ph.id === id ? { ...ph, analysis: { ...ph.analysis, ...patch } } : ph)) }));
  const analyzed = post.photos.filter((p) => p.analysis).length;
  return (
    <Card
      title="🖼️ 사진별 AI 분석 결과"
      id="photos"
      badge={<span className="badge">{analyzed}/{post.photos.length}</span>}
      actions={
        <>
          {analyzed < post.photos.length && (
            <button className="btn sm primary" onClick={() => run(false)} disabled={!!t.busy || !post.photos.length}>
              🔍 {analyzed ? '남은 사진 분석' : '사진 분석'}
            </button>
          )}
          {analyzed > 0 && <RegenBtn onClick={() => run(true)} disabled={!!t.busy} label="전체 다시 분석" />}
        </>
      }
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {post.photos.map((p, i) => (
        <div key={p.id} className="row" style={{ alignItems: 'flex-start', padding: '10px 0', borderBottom: '1px solid var(--line)' }}>
          <div style={{ position: 'relative', width: 76, flexShrink: 0 }}>
            <img src={p.dataUrl} alt="" style={{ width: 76, height: 76, objectFit: 'cover', borderRadius: 10 }} />
            <span className="badge" style={{ position: 'absolute', top: 4, left: 4 }}>
              {i + 1}
            </span>
          </div>
          <div className="grow col" style={{ gap: 4 }}>
            {p.analysis ? (
              <>
                <select className="input" style={{ maxWidth: 220, padding: '4px 8px' }} value={p.analysis.category} onChange={(e) => setA(p.id, { category: e.target.value })}>
                  {PHOTO_CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
                <AutoTextarea value={p.analysis.description || ''} onChange={(v) => setA(p.id, { description: v })} minRows={1} />
                {(p.analysis.visibleText || []).length > 0 && (
                  <div className="small">
                    보이는 글자:{' '}
                    {p.analysis.visibleText.map((v, j) => (
                      <span key={j} className={`badge ${v.certain ? '' : 'warn'}`} style={{ margin: 2 }}>
                        {v.text}
                        {v.certain ? '' : ' · 확인 필요'}
                      </span>
                    ))}
                  </div>
                )}
                {(p.analysis.menuItems || []).length > 0 && (
                  <div className="small">
                    메뉴·가격:{' '}
                    {p.analysis.menuItems.map((m, j) => (
                      <span key={j} className={`badge ${m.certain ? 'ok' : 'warn'}`} style={{ margin: 2 }}>
                        {m.name} {m.price}
                        {m.certain ? '' : ' · 확인 필요'}
                      </span>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <span className="small">아직 분석하지 않았어요</span>
            )}
          </div>
        </div>
      ))}
    </Card>
  );
}

// ─────────────────────────────── 제목
export function TitlePanel({ post, setPost, style }) {
  const t = useTask();
  const run = () => t.run('제목 후보 만드는 중', async () => {
    const next = await PL.runTitles(post, style);
    setPost((p) => ({ ...p, titles: next.titles, title: next.title }));
  });
  const missing = (post.input.titleKeywords || []).filter((k) => countKeyword(post.title, k) === 0);
  const hasSymbols = /[,|?]/.test(post.title || '');
  return (
    <Card
      title="✍️ 제목"
      id="title"
      actions={
        <>
          <PreviewSyncButton sec="title" />
          <RegenBtn onClick={run} disabled={!!t.busy} label={post.titles.length ? '제목 다시 생성' : '제목 생성'} />
          <CopyButton text={post.title} label="제목 복사" />
        </>
      }
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {post.titles.length > 0 && (
        <div className="col" style={{ marginBottom: 10 }}>
          <span className="small">제목 후보 (하나를 고르거나 아래에서 직접 수정)</span>
          {post.titles.map((tt, i) => (
            <label key={i} className="row" style={{ cursor: 'pointer' }}>
              <input type="radio" name="title" checked={post.title === tt} onChange={() => setPost((p) => ({ ...p, title: tt }))} />
              <span className="grow">{tt}</span>
              <span className="small">{[...tt.replace(/\s/g, '')].length}자</span>
            </label>
          ))}
        </div>
      )}
      <label className="field">
        <span>선택한 최종 제목</span>
        <input className="input" value={post.title} onChange={(e) => setPost((p) => ({ ...p, title: e.target.value }))} data-testid="final-title" />
      </label>
      <div className="row" style={{ marginTop: 6 }}>
        {missing.length > 0 && <span className="badge danger">제목 키워드 누락: {missing.join(', ')}</span>}
        {hasSymbols && (
          <button className="btn sm" onClick={() => setPost((p) => ({ ...p, title: cleanTitle(p.title) }))}>
            특수기호 제거
          </button>
        )}
        {post.title && !missing.length && <span className="badge ok">필수 제목 키워드 모두 포함</span>}
      </div>
    </Card>
  );
}

// ─────────────────────────────── 기본 정보 + 장소 특징
export function InfoPanel({ post, setPost }) {
  const info = post.info || { placeEmoji: '🍽️', features: [], parkingLines: [], reservationLines: [] };
  const setInfo = (patch) => setPost((p) => ({ ...p, info: { ...(p.info || info), ...patch } }));
  const feats = [...(info.features || [])];
  while (feats.length < 5) feats.push({ emoji: '✨', text: '' });
  return (
    <Card title="📋 매장 기본 정보 · 장소 특징" id="info" actions={<><PreviewSyncButton sec="info" /><CopyButton text={() => buildInfoBlock(post)} label="기본 정보 복사" /></>}>
      <div className="grid2">
        <div className="col">
          <label className="field">
            <span>장소 특징 대표 이모지</span>
            <input className="input" style={{ width: 80 }} value={info.placeEmoji} onChange={(e) => setInfo({ placeEmoji: e.target.value })} />
          </label>
          <span className="small">장소 특징 5개</span>
          {feats.slice(0, 5).map((f, i) => (
            <div className="row" key={i}>
              <input className="input" style={{ width: 56 }} value={f.emoji} onChange={(e) => setInfo({ features: feats.map((x, j) => (j === i ? { ...x, emoji: e.target.value } : x)) })} />
              <input className="input grow" value={f.text} onChange={(e) => setInfo({ features: feats.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
            </div>
          ))}
          <label className="field">
            <span>🚗 주차 (1~2줄)</span>
            <AutoTextarea value={(info.parkingLines || []).join('\n')} onChange={(v) => setInfo({ parkingLines: v.split('\n').slice(0, 2) })} minRows={2} />
          </label>
          <label className="field">
            <span>🗓️ 예약 정보 (1~2줄)</span>
            <AutoTextarea value={(info.reservationLines || []).join('\n')} onChange={(v) => setInfo({ reservationLines: v.split('\n').slice(0, 2) })} minRows={2} />
          </label>
        </div>
        <div className="pre" data-testid="info-block">{buildInfoBlock(post)}</div>
      </div>
    </Card>
  );
}

// ─────────────────────────────── 소제목 구성
/** 새 사진을 올려서 바로 그 소제목에 넣기 (사진 목록 맨 뒤에도 추가) */
function useUploadInto(setPost) {
  const { settings, toast } = useApp();
  return async (key, secId, files, progress) => {
    const { added, errors } = await filesToPhotos(files, settings.imageMaxSize, progress);
    if (added.length)
      setPost((cur) => ({ ...cur, photos: markPhotoQuality([...cur.photos, ...added]), [key]: PL.addPhotosToSection(cur[key] || [], secId, added.map((p) => p.id)) }));
    if (errors.length) toast(errors.join(' / '));
    else if (added.length) toast(`사진 ${added.length}장을 넣었어요`);
  };
}

export function OutlinePanel({ post, setPost, style }) {
  const t = useTask();
  const uploadInto = useUploadInto(setPost);
  const useSections = post.sections?.length > 0;
  const list = useSections ? post.sections : post.outline || [];
  const key = useSections ? 'sections' : 'outline';
  const setList = (fn) => setPost((p) => ({ ...p, [key]: fn(p[key] || []) }));
  const run = () => t.run('소제목 구성 중', async () => {
    const next = await PL.runOutline(post, style);
    setPost((p) => ({ ...p, outline: next.outline, info: next.info, suggestedOrder: next.suggestedOrder }));
  });
  const move = (i, d) =>
    setList((l) => {
      const n = [...l];
      if (i + d < 0 || i + d >= n.length) return n;
      [n[i], n[i + d]] = [n[i + d], n[i]];
      return n;
    });
  const togglePhoto = (secId, photoId) =>
    setList((l) =>
      l.map((s) => {
        if (s.id === secId) return { ...s, photoIds: s.photoIds.includes(photoId) ? s.photoIds.filter((x) => x !== photoId) : [...s.photoIds, photoId].sort((a, b) => post.photos.findIndex((p) => p.id === a) - post.photos.findIndex((p) => p.id === b)) };
        return { ...s, photoIds: s.photoIds.filter((x) => x !== photoId) };
      }),
    );
  const applyOrder = () =>
    setPost((p) => {
      const byId = new Map(p.photos.map((x) => [x.id, x]));
      const photos = p.suggestedOrder.ids.map((id) => byId.get(id)).filter(Boolean);
      return { ...p, photos: photos.length === p.photos.length ? photos : p.photos, suggestedOrder: null };
    });
  const num = (id) => post.photos.findIndex((p) => p.id === id) + 1;
  const issues = PL.sectionOrderIssues(list, post.photos);
  const fixOrder = () => setList((l) => PL.orderSections(l.map((x) => ({ ...x })), post.photos));
  return (
    <Card
      title="🧩 소제목 구성"
      id="outline"
      hint={useSections ? '본문과 연결된 소제목이에요 (최종 본문에서는 번호 없이 들어가요)' : '번호는 확인용이에요. 최종 본문에는 번호가 빠져요'}
      actions={
        <>
          {list.length > 0 && (
            <button className="btn sm" onClick={fixOrder} data-testid="outline-fix-order" title="도입 → 📍위치(지도만) → 🏠외부 → 🪑내부 → 📖메뉴 → 🥢기본 찬 → 음식">
              🔧 깨비 순서로 정리
            </button>
          )}
          {!useSections && <RegenBtn onClick={run} disabled={!!t.busy} label={list.length ? '구성 다시 만들기' : '소제목 구성'} />}
        </>
      }
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {issues.length > 0 && (
        <div className="alert warn" data-testid="outline-order-issues">
          <b>깨비 글 순서와 달라요</b>
          <ul style={{ margin: '4px 0 6px', paddingLeft: 18 }}>
            {issues.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <button className="btn sm primary" onClick={fixOrder}>
            🔧 깨비 순서로 정리
          </button>
          {useSections && <span className="small"> 사진이 옮겨진 소제목은 본문에서 '이 소제목만 다시 쓰기'로 글을 채워 주세요</span>}
        </div>
      )}
      {post.suggestedOrder && (
        <div className="alert info">
          💡 AI 추천 사진 순서: {post.suggestedOrder.ids.map(num).join(' → ')}
          <div className="small">{post.suggestedOrder.reason}</div>
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn sm primary" onClick={applyOrder}>
              이 순서로 바꾸기
            </button>
            <button className="btn sm" onClick={() => setPost((p) => ({ ...p, suggestedOrder: null }))}>
              지금 순서 유지
            </button>
          </div>
        </div>
      )}
      {list.map((s, i) => (
        <div key={s.id} className="section-box">
          <div className="row">
            <b>{i + 1}.</b>
            <input className="input" style={{ width: 56 }} value={s.emoji} onChange={(e) => setList((l) => l.map((x) => (x.id === s.id ? { ...x, emoji: e.target.value } : x)))} />
            <input className="input grow" value={s.heading} onChange={(e) => setList((l) => l.map((x) => (x.id === s.id ? { ...x, heading: e.target.value } : x)))} />
            {s.kind !== 'intro' && <HeadingCount text={s.heading} />}
            <button className="btn sm" onClick={() => move(i, -1)} aria-label="위로">
              ▲
            </button>
            <button className="btn sm" onClick={() => move(i, 1)} aria-label="아래로">
              ▼
            </button>
            {s.kind !== 'intro' && (
              <label className="row small" title="큰 단락이면 구분선·스티커로 시작해요 (음식 소제목끼리는 보통 이어짐)">
                <input type="checkbox" checked={s.major !== false} onChange={(e) => setList((l) => l.map((x) => (x.id === s.id ? { ...x, major: e.target.checked } : x)))} />
                구분선
              </label>
            )}
            {i > 0 && s.kind !== 'intro' && list[i - 1]?.kind !== 'intro' && (
              <button
                className="btn sm soft"
                title="이 소제목을 바로 위 소제목과 하나로 합쳐요 (사진·글 모두)"
                onClick={() => {
                  if (!confirm(`'${s.heading}'을(를) 위의 '${list[i - 1].heading}'과(와) 하나의 소제목으로 합칠까요?`)) return;
                  setList((l) => PL.mergeSectionUp(l, i));
                }}
                data-testid={`merge-up-${i}`}
              >
                ⤴ 위 소제목과 합치기
              </button>
            )}
            <button className="btn sm danger" onClick={() => confirm('이 소제목을 삭제할까요?') && setList((l) => l.filter((x) => x.id !== s.id))}>
              삭제
            </button>
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <span className="small">└</span>
            <input className="input grow" value={s.description || ''} placeholder="이 소제목에서 다룰 내용" onChange={(e) => setList((l) => l.map((x) => (x.id === s.id ? { ...x, description: e.target.value } : x)))} />
          </div>
          <div style={{ marginTop: 6 }}>
            <span className="small">사진 배치: </span>
            {post.photos.map((p, n) => (
              <span key={p.id} className={`chip ${s.photoIds.includes(p.id) ? 'on' : ''}`} onClick={() => togglePhoto(s.id, p.id)}>
                {n + 1}
              </span>
            ))}
            <span className="small"> {photoMarker(s.photoIds, post.photos)}</span>
          </div>
          <PhotoRowsEditor
            section={s}
            photos={post.photos}
            layout={style.design?.photoLayout}
            cover={i === 0 && s.kind === 'intro'}
            testid={`orows-${i}`}
            onChange={(rows) => setList((l) => l.map((x) => (x.id === s.id ? { ...x, photoRows: rows, photoIds: rows.flat() } : x)))}
          />
          <SectionPhotoAdder
            section={s}
            sections={list}
            photos={post.photos}
            coverId={coverPhotoId(post)}
            testid={`oadd-${i}`}
            onAdd={(ids) => setList((l) => PL.addPhotosToSection(l, s.id, ids))}
            onUpload={(files, progress) => uploadInto(key, s.id, files, progress)}
          />
        </div>
      ))}
      {(list.length > 0 || useSections) && (
        <button
          className="btn sm"
          onClick={() => setList((l) => [...l, { id: uid('sec'), emoji: '✨', heading: '새 소제목', description: '', photoIds: [], ...(useSections ? { paragraphs: [] } : {}) }])}
        >
          ＋ 소제목 추가
        </button>
      )}
    </Card>
  );
}

// ─────────────────────────────── 본문
function ParagraphEditor({ p, sIdx, pIdx, post, setPost, style, onRegen, busy }) {
  const issues = lintText(p.text, { banned: style.bannedExpressions.map((b) => b.replace(/^~/, '')).filter((b) => b.length > 1 && !/(형태|감탄사)/.test(b)) });
  const set = (text) =>
    setPost((cur) => ({ ...cur, sections: cur.sections.map((s, i) => (i !== sIdx ? s : { ...s, paragraphs: s.paragraphs.map((x, j) => (j === pIdx ? { ...x, text } : x)) })) }));
  const remove = () => setPost((cur) => ({ ...cur, sections: cur.sections.map((s, i) => (i !== sIdx ? s : { ...s, paragraphs: s.paragraphs.filter((_, j) => j !== pIdx) })) }));
  const edited = p.original && p.text !== p.original;
  return (
    <div className={`para ${p.needsConfirm ? 'confirm' : ''}`}>
      <AutoTextarea className="input mobile" value={p.text} onChange={set} data-testid={`para-${sIdx}-${pIdx}`} />
      <div className="para-tools">
        {p.needsConfirm && (
          <span className="badge warn" title={p.confirmNote}>
            확인 필요 · {p.confirmNote || '실제 경험 확인'}
          </span>
        )}
        {p.needsConfirm && (
          <button className="btn sm" onClick={() => setPost((cur) => ({ ...cur, sections: cur.sections.map((s, i) => (i !== sIdx ? s : { ...s, paragraphs: s.paragraphs.map((x, j) => (j === pIdx ? { ...x, needsConfirm: false } : x)) })) }))}>
            ✔ 확인 완료
          </button>
        )}
        {edited && <span className="badge ok">직접 수정함</span>}
        <button className="btn sm" disabled={busy} onClick={() => onRegen(sIdx, pIdx)}>
          🔄 이 문단만 다시
        </button>
        <button className="btn sm" onClick={() => set(polishParagraph(p.text, polishOpts(style)))}>
          ↩️ 줄바꿈 정리
        </button>
        {sIdx > 0 && (
          <button className="btn sm" title="위 소제목 맨 끝으로 옮기기" onClick={() => setPost((cur) => ({ ...cur, sections: PL.moveParagraph(cur.sections, sIdx, pIdx, -1) }))}>
            ⤴ 위 소제목으로
          </button>
        )}
        {sIdx < post.sections.length - 1 && (
          <button className="btn sm" title="아래 소제목 맨 앞으로 옮기기" onClick={() => setPost((cur) => ({ ...cur, sections: PL.moveParagraph(cur.sections, sIdx, pIdx, 1) }))}>
            ⤵ 아래 소제목으로
          </button>
        )}
        <button className="btn sm danger" onClick={remove}>
          삭제
        </button>
        {issues.length > 0 && <span className="lint">⚠️ {issues.map((x) => `${x.type}: ${x.text}`).join(' · ')}</span>}
      </div>
    </div>
  );
}

export function BodyPanel({ post, setPost, style }) {
  const t = useTask();
  const uploadInto = useUploadInto(setPost);
  const { health, settings } = useApp();
  const [compare, setCompare] = useState(null); // {sIdx, claude, gpt}
  const canCompare = health?.configured && health?.providers?.openai && settings.gptModel;
  const runCompare = (sIdx) =>
    t.run('Claude와 GPT가 같은 단락을 각각 쓰는 중', async () => {
      const job = (writer) =>
        PL.regenerateSection(post, style, sIdx, '같은 내용을 깨비 말투로 다시 써 주세요', { writer, gptModel: settings.gptModel })
          .then((next) => ({ section: next.sections[sIdx] }))
          .catch((e) => ({ error: e.message }));
      const [claude, gpt] = await Promise.all([job('claude'), job('gpt')]);
      setCompare({ sIdx, claude, gpt });
    });
  const pick = (sec) => {
    setPost((cur) => ({ ...cur, sections: cur.sections.map((s, i) => (i === compare.sIdx ? { ...sec, id: s.id, photoIds: s.photoIds, kind: s.kind, major: s.major } : s)) }));
    setCompare(null);
  };
  const mergeUp = (sIdx) => {
    const top = post.sections[sIdx - 1];
    if (!confirm(`'${post.sections[sIdx].heading}'을(를) 위의 '${top.heading}'과(와) 하나의 소제목으로 합칠까요? (사진·글 모두)`)) return;
    const merged = PL.mergeSectionUp(post.sections, sIdx);
    setPost((cur) => ({ ...cur, sections: PL.mergeSectionUp(cur.sections, sIdx) }));
    if (health?.configured && confirm('합친 글을 AI가 하나의 단락으로 자연스럽게 다시 쓸까요? (취소하면 문단을 그대로 이어 붙인 상태로 둬요)')) {
      const next = { ...post, sections: merged };
      t.run('합친 소제목을 자연스럽게 다시 쓰는 중', async () => {
        const r = await PL.regenerateSection(next, style, sIdx - 1, '앞뒤 두 단락이 하나의 소제목으로 합쳐졌어요. 같은 내용을 빠짐없이 담아 하나의 흐름으로 자연스럽게 다시 쓰고, 소제목도 합쳐진 내용에 맞게 바꿔 주세요');
        const target = r.sections[sIdx - 1];
        setPost((cur) => ({ ...cur, sections: cur.sections.map((x) => (x.id === target.id ? { ...target, photoIds: x.photoIds, photoRows: x.photoRows, role: x.role, kind: x.kind, major: x.major } : x)) }));
      });
    }
  };
  const regenSection = (sIdx) => {
    const instruction = prompt('어떻게 바꿀까요? (비워두면 자연스럽게 다시 써요)\n예: 더 짧게 / 인테리어 설명을 더 자세히', '');
    if (instruction === null) return;
    t.run(`'${post.sections[sIdx].heading}' 다시 쓰는 중`, async () => {
      const next = await PL.regenerateSection(post, style, sIdx, instruction);
      const target = next.sections[sIdx];
      setPost((cur) => ({ ...cur, sections: cur.sections.map((s) => (s.id === target.id ? { ...target, photoIds: s.photoIds } : s)) }));
    });
  };
  const regenPara = (sIdx, pIdx) => {
    const instruction = prompt('어떻게 바꿀까요? (비워두면 자연스럽게 다시 써요)', '');
    if (instruction === null) return;
    t.run('문단 다시 쓰는 중', async () => {
      const next = await PL.regenerateParagraph(post, style, sIdx, pIdx, instruction);
      const para = next.sections[sIdx].paragraphs[pIdx];
      setPost((cur) => ({ ...cur, sections: cur.sections.map((s, i) => (i !== sIdx ? s : { ...s, paragraphs: s.paragraphs.map((x, j) => (j === pIdx ? para : x)) })) }));
    });
  };
  const writeAll = () => t.run('본문 작성 중 (1~3분 정도 걸려요)', async () => {
    const next = await PL.runBody(post, style);
    setPost((cur) => ({ ...cur, sections: next.sections, questions: next.questions }));
  });
  const counts = bodyCharCount(post, style);
  return (
    <Card
      title="📝 블로그 본문"
      id="body"
      badge={<><span className="badge">공백 제외 {counts.withoutSpaces.toLocaleString()}자</span>{post.writtenBy && <span className="badge" style={{ marginLeft: 4 }}>✍️ {post.writtenBy}</span>}</>}
      actions={
        <>
          <RegenBtn onClick={writeAll} disabled={!!t.busy || !(post.outline?.length || post.sections?.length)} label={post.sections.length ? '본문 전체 다시 쓰기' : '본문 작성'} />
          <CopyButton text={() => buildBodyText(post, { style })} label="본문 복사" />
        </>
      }
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {post.sections.map((s, i) => (
        <div key={s.id} className="section-box" data-testid="section">
          {photoMarker(s.photoIds, post.photos) && <span className="marker">{photoMarker(s.photoIds, post.photos)}</span>}
          <PhotoRowsEditor
            section={s}
            photos={post.photos}
            layout={style.design?.photoLayout}
            cover={i === 0 && s.kind === 'intro'}
            testid={`rows-${i}`}
            onChange={(rows) => setPost((cur) => ({ ...cur, sections: cur.sections.map((x) => (x.id === s.id ? { ...x, photoRows: rows, photoIds: rows.flat() } : x)) }))}
          />
          <SectionPhotoAdder
            section={s}
            sections={post.sections}
            photos={post.photos}
            coverId={coverPhotoId(post)}
            testid={`add-${i}`}
            onAdd={(ids) => setPost((cur) => ({ ...cur, sections: PL.addPhotosToSection(cur.sections, s.id, ids) }))}
            onUpload={(files, progress) => uploadInto('sections', s.id, files, progress)}
          />
          {s.kind === 'intro' && style.introHeading === false ? (
            <div className="small" style={{ marginBottom: 4 }}>📝 도입부 (실제 글처럼 소제목 없이 시작해요)</div>
          ) : (
          <div className="row">
            {s.major === false && <span className="badge" title="구분선 없이 앞 단락에 이어짐">이어짐</span>}
            <input className="input" style={{ width: 56 }} value={s.emoji} onChange={(e) => setPost((cur) => ({ ...cur, sections: cur.sections.map((x) => (x.id === s.id ? { ...x, emoji: e.target.value } : x)) }))} />
            <input className="input grow" style={{ fontWeight: 700 }} value={s.heading} onChange={(e) => setPost((cur) => ({ ...cur, sections: cur.sections.map((x) => (x.id === s.id ? { ...x, heading: e.target.value } : x)) }))} />
            <HeadingCount text={s.heading} />
          </div>
          )}
          {s.paragraphs.map((p, j) => (
            <ParagraphEditor key={p.id} p={p} sIdx={i} pIdx={j} post={post} setPost={setPost} style={style} onRegen={regenPara} busy={!!t.busy} />
          ))}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn sm soft" disabled={!!t.busy} onClick={() => regenSection(i)}>
              🔄 이 소제목만 다시 쓰기
            </button>
            {i > 0 && s.kind !== 'intro' && post.sections[i - 1]?.kind !== 'intro' && (
              <button className="btn sm" disabled={!!t.busy} onClick={() => mergeUp(i)} data-testid={`body-merge-${i}`} title="바로 위 소제목과 하나로 합치기 (사진·글 모두)">
                ⤴ 위 소제목과 합치기
              </button>
            )}
            {canCompare && (
              <button className="btn sm" disabled={!!t.busy} onClick={() => runCompare(i)} data-testid={`compare-${i}`}>
                ⚖️ Claude·GPT 비교
              </button>
            )}
            <button className="btn sm" onClick={() => setPost((cur) => ({ ...cur, sections: cur.sections.map((x) => (x.id === s.id ? { ...x, paragraphs: [...x.paragraphs, { id: uid('para'), text: '', original: '', needsConfirm: false, confirmNote: '' }] } : x)) }))}>
              ＋ 문단 추가
            </button>
            <CopyButton text={() => `${s.emoji} ${s.heading}\n\n${sectionText(s)}`} label="소제목 복사" />
            <PreviewSyncButton sec={s.kind === 'intro' && style.introHeading === false ? `${s.id}-text` : s.id} />
            <span className="small">{countChars(sectionText(s)).withoutSpaces}자</span>
          </div>
          {compare?.sIdx === i && (
            <div className="diff" style={{ marginTop: 10 }} data-testid="compare-box">
              {[
                ['claude', 'Claude'],
                ['gpt', `GPT (${settings.gptModel})`],
              ].map(([k, label]) => (
                <div key={k}>
                  <b>{label}</b>
                  {compare[k].error ? (
                    <p className="small" style={{ color: 'var(--danger)' }}>{compare[k].error}</p>
                  ) : (
                    <>
                      <div className="pre" style={{ margin: '6px 0', fontSize: 13.5 }}>{sectionText(compare[k].section)}</div>
                      <button className="btn sm primary" onClick={() => pick(compare[k].section)} data-testid={`pick-${k}`}>
                        이걸로 쓰기
                      </button>
                    </>
                  )}
                </div>
              ))}
              <div style={{ gridColumn: '1 / -1' }}>
                <button className="btn sm" onClick={() => setCompare(null)}>지금 글 유지</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </Card>
  );
}

// ─────────────────────────────── 추가 질문 (실제 경험 확인)
export function QuestionsPanel({ post, setPost, style }) {
  const t = useTask();
  const qs = post.questions || [];
  if (!qs.length) return null;
  const apply = () =>
    t.run('답변을 반영해서 다시 쓰는 중', async (progress) => {
      let cur = post;
      const answered = qs.filter((q) => q.answer?.trim());
      const secIds = [...new Set(answered.map((q) => q.sectionId).filter(Boolean))];
      for (let k = 0; k < secIds.length; k++) {
        const idx = cur.sections.findIndex((s) => s.id === secIds[k]);
        if (idx < 0) continue;
        progress(`답변 반영 중 (${k + 1}/${secIds.length})`);
        const relevant = answered.filter((q) => q.sectionId === secIds[k]).map((q) => `${q.question} → ${q.answer}`).join(' / ');
        cur = await PL.regenerateSection(cur, style, idx, `깨비의 실제 경험을 반영해 주세요: ${relevant}. 이미 반영된 확인 필요 문단은 경험을 넣어 자연스럽게 완성`);
      }
      const updated = new Map(cur.sections.map((s) => [s.id, s]));
      setPost((p) => ({ ...p, sections: p.sections.map((s) => (secIds.includes(s.id) && updated.get(s.id) ? { ...updated.get(s.id), photoIds: s.photoIds } : s)), questions: p.questions.map((q) => (q.answer ? { ...q, applied: true } : q)) }));
    });
  return (
    <Card title="🙋 깨비에게 확인하고 싶은 것" id="questions" hint="실제 경험을 짧게 답하면 해당 소제목에 반영해요" actions={<button className="btn sm primary" onClick={apply} disabled={!!t.busy || !qs.some((q) => q.answer?.trim() && !q.applied)}>답변 반영하기</button>}>
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {qs.map((q) => (
        <label key={q.id} className="field" style={{ marginBottom: 8 }}>
          <span>
            Q. {q.question} {q.applied && <span className="badge ok">반영됨</span>}
          </span>
          <input className="input" value={q.answer || ''} onChange={(e) => setPost((p) => ({ ...p, questions: p.questions.map((x) => (x.id === q.id ? { ...x, answer: e.target.value, applied: false } : x)) }))} placeholder="모르면 비워 두세요" />
        </label>
      ))}
    </Card>
  );
}

// ─────────────────────────────── 총평 / 추천 / 해시태그
const IncludeToggle = ({ checked, onChange }) => (
  <label className="row small" style={{ gap: 4 }}>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> 포함
  </label>
);

export function ClosingPanel({ post, setPost, style }) {
  const t = useTask();
  const c = post.closing;
  const run = () => t.run('총평 작성 중', async () => {
    const next = await PL.runClosing(post, style);
    setPost((p) => ({ ...p, closing: next.closing }));
  });
  return (
    <Card
      title="💬 마무리 총평"
      id="closing"
      actions={
        <>
          {c && <IncludeToggle checked={c.include !== false} onChange={(v) => setPost((p) => ({ ...p, closing: { ...p.closing, include: v } }))} />}
          {c && <PreviewSyncButton sec="closing" />}
          <RegenBtn onClick={run} disabled={!!t.busy || !post.sections.length} label={c ? '다시 생성' : '총평 생성'} />
          <CopyButton text={c?.text} />
        </>
      }
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {c && (
        <>
          <input className="input" style={{ marginBottom: 8, fontWeight: 700 }} value={c.heading || ''} onChange={(e) => setPost((p) => ({ ...p, closing: { ...p.closing, heading: e.target.value } }))} />
          <AutoTextarea className="input mobile" value={c.text} onChange={(v) => setPost((p) => ({ ...p, closing: { ...p.closing, text: v } }))} />
          {c.needsConfirm && <span className="badge warn">확인 필요 · {c.confirmNote}</span>}
        </>
      )}
    </Card>
  );
}

export function RecommendPanel({ post, setPost, style }) {
  const t = useTask();
  const r = post.recommend;
  const run = () => t.run('추천 대상 작성 중', async () => {
    const next = await PL.runRecommend(post, style);
    setPost((p) => ({ ...p, recommend: next.recommend }));
  });
  return (
    <Card
      title="🙋 이런 분들에게 추천합니다"
      id="recommend"
      actions={
        <>
          {r && <IncludeToggle checked={r.include !== false} onChange={(v) => setPost((p) => ({ ...p, recommend: { ...p.recommend, include: v } }))} />}
          {r && <PreviewSyncButton sec="recommend" />}
          <RegenBtn onClick={run} disabled={!!t.busy} label={r ? '다시 생성' : '생성'} />
          <CopyButton text={() => buildRecommendBlock(post)} />
        </>
      }
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {r && (
        <AutoTextarea
          value={(r.items || []).map((x) => `✅ ${x}`).join('\n')}
          onChange={(v) => setPost((p) => ({ ...p, recommend: { ...p.recommend, items: v.split('\n').map((s) => s.replace(/^✅\s*/, '')).filter((s, i, a) => s || i === a.length - 1) } }))}
        />
      )}
    </Card>
  );
}

export function HashtagPanel({ post, setPost, style }) {
  const t = useTask();
  const h = post.hashtags;
  const [draft, setDraft] = useState(null);
  const run = () => t.run('해시태그 만드는 중', async () => {
    const next = await PL.runHashtags(post, style);
    setPost((p) => ({ ...p, hashtags: next.hashtags }));
    setDraft(null);
  });
  const line = buildHashtagLine(post);
  return (
    <Card
      title="#️⃣ 해시태그"
      id="hashtags"
      badge={h ? <span className={`badge ${h.items.length >= style.hashtagMin && h.items.length <= style.hashtagMax ? 'ok' : 'warn'}`}>{h.items.length}개</span> : null}
      actions={
        <>
          {h && <IncludeToggle checked={h.include !== false} onChange={(v) => setPost((p) => ({ ...p, hashtags: { ...p.hashtags, include: v } }))} />}
          <RegenBtn onClick={run} disabled={!!t.busy} label={h ? '다시 생성' : '생성'} />
          {h && <PreviewSyncButton sec="tags" />}
          <CopyButton text={line} label="태그 복사" />
        </>
      }
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {h && (
        <>
          <AutoTextarea
            value={draft ?? line}
            onChange={(v) => {
              setDraft(v);
              setPost((p) => ({ ...p, hashtags: { ...p.hashtags, items: normalizeHashtags(v.split(/\s+/)) } }));
            }}
            onBlur={() => setDraft(null)}
          />
          <p className="small">{style.hashtagsInBody ? '본문 맨 끝에 들어가요' : '실제 글처럼 네이버 발행 화면의 태그 칸에 붙여넣어요 (태그는 글당 최대 30개)'} · 검색량 데이터는 연결되어 있지 않아서 태그별 유입 효과는 알 수 없어요</p>
        </>
      )}
    </Card>
  );
}

// ─────────────────────────────── 키워드 현황
export function KeywordPanel({ post, setPost, style }) {
  const t = useTask();
  const { rows, titleRows } = keywordReport(post, style.keywordDefaultCount, style);
  const fix = () => t.run('키워드 횟수 맞추는 중', async () => {
    const next = await PL.runKeywordFix(post, style);
    const byId = new Map(next.sections.map((s) => [s.id, s]));
    setPost((cur) => ({ ...cur, sections: cur.sections.map((s) => (byId.get(s.id) ? { ...byId.get(s.id), photoIds: s.photoIds, heading: s.heading, emoji: s.emoji } : s)) }));
  });
  if (!rows.length && !titleRows.length) return (
    <Card title="🔑 키워드 사용 현황" id="keywords">
      <p className="small">지정한 필수 키워드가 없어요. 입력 폼의 '선택 입력'에서 추가할 수 있어요</p>
    </Card>
  );
  return (
    <Card
      title="🔑 키워드 사용 현황"
      id="keywords"
      hint="본문 기준으로 충족 여부를 판단해요"
      actions={rows.some((r) => r.status !== '충족') && post.sections.length > 0 && (
        <button className="btn sm primary" onClick={fix} disabled={!!t.busy}>
          🪄 자연스럽게 횟수 맞추기
        </button>
      )}
    >
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      {rows.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl" data-testid="kw-table">
            <thead>
              <tr>
                <th>지정 키워드</th>
                <th>목표</th>
                <th>본문</th>
                <th>충족</th>
                <th>제목</th>
                <th>기본정보</th>
                <th>총평</th>
                <th>추천</th>
                <th>태그</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.kw}>
                  <td>{r.kw}</td>
                  <td className="num">{r.target}</td>
                  <td className="num">
                    <b>{r.counts.body}</b>
                  </td>
                  <td className="num">
                    <span className={`badge ${r.status === '충족' ? 'ok' : r.status === '부족' ? 'warn' : 'danger'}`}>{r.status}</span>
                  </td>
                  <td className="num">{r.counts.title}</td>
                  <td className="num">{r.counts.info}</td>
                  <td className="num">{r.counts.closing}</td>
                  <td className="num">{r.counts.recommend}</td>
                  <td className="num">{r.counts.hashtags}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {titleRows.length > 0 && (
        <p className="small">
          제목 키워드:{' '}
          {titleRows.map((r) => (
            <span key={r.kw} className={`badge ${r.inTitle ? 'ok' : 'danger'}`} style={{ margin: 2 }}>
              {r.kw} {r.inTitle ? '포함' : '누락'}
            </span>
          ))}
        </p>
      )}
    </Card>
  );
}

// ─────────────────────────────── 글자 수
export function CountPanel({ post, style }) {
  const body = bodyCharCount(post, style);
  const min = post.input.targetMin || style.targetMin;
  const max = post.input.targetMax || style.targetMax;
  const status = body.withoutSpaces < min ? '부족' : body.withoutSpaces > max ? '초과' : '목표 범위';
  return (
    <Card title="🔢 글자 수" id="count">
      <table className="tbl" data-testid="count-table">
        <tbody>
          <tr>
            <td>본문 공백 포함</td>
            <td>
              <b>{body.withSpaces.toLocaleString()}</b>자
            </td>
          </tr>
          <tr>
            <td>본문 공백 제외</td>
            <td>
              <b>{body.withoutSpaces.toLocaleString()}</b>자 <span className={`badge ${status === '목표 범위' ? 'ok' : 'warn'}`}>{status} (목표 {min.toLocaleString()}~{max.toLocaleString()})</span>
            </td>
          </tr>
          <tr>
            <td>총평 (별도)</td>
            <td>{countChars(post.closing?.text || '').withoutSpaces}자</td>
          </tr>
        </tbody>
      </table>
      <p className="small">제목, 기본 정보, 총평, 추천 대상, 해시태그는 본문 글자 수에서 빠져요. 정보가 부족하면 분량을 억지로 채우지 않아요</p>
    </Card>
  );
}

// ─────────────────────────────── 정보 출처
export function SourcesPanel({ post }) {
  const r = post.research;
  if (!r) return null;
  return (
    <Card title="🔗 정보 출처" id="sources" hint={r.checkedAt ? `확인 날짜 ${new Date(r.checkedAt).toLocaleString('ko-KR')}` : ''}>
      {post.researchMode !== 'web' && <p className="small">웹 검색 없이 직접 입력한 정보예요</p>}
      {(r.sources || []).length === 0 && post.researchMode === 'web' && <p className="small">출처 목록이 비어 있어요</p>}
      <ul style={{ paddingLeft: 18, margin: 0 }}>
        {(r.sources || []).map((s, i) => (
          <li key={i} className="small" style={{ marginBottom: 4 }}>
            <span className="badge">{s.kind || '출처'}</span>{' '}
            <a href={s.url} target="_blank" rel="noreferrer">
              {s.title || s.url}
            </a>{' '}
            {s.verifiedBySearch === false && <span className="badge warn">검색 결과에서 확인 안 된 URL</span>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ─────────────────────────────── 사용자 확인 필요 항목
export function collectConfirmItems(post, style) {
  const items = [];
  const r = post.research;
  if (r) {
    for (const [k, label] of RESEARCH_FIELDS) if (!r[k]?.value || r[k].value === UNKNOWN) items.push({ where: '기본 정보', text: `${label}: 확인 필요`, anchor: 'research' });
  } else items.push({ where: '기본 정보', text: '매장 정보 조사를 아직 안 했어요', anchor: 'research' });
  post.photos.forEach((p, i) => {
    for (const v of p.analysis?.visibleText || []) if (!v.certain) items.push({ where: `사진 ${i + 1}`, text: `글자 '${v.text}' 판독 불확실`, anchor: 'photos' });
    for (const m of p.analysis?.menuItems || []) if (!m.certain) items.push({ where: `사진 ${i + 1}`, text: `메뉴/가격 '${m.name} ${m.price}' 판독 불확실`, anchor: 'photos' });
  });
  post.sections.forEach((s) =>
    s.paragraphs.forEach((p) => {
      if (p.needsConfirm) items.push({ where: s.heading, text: p.confirmNote || '실제 경험 확인 필요', anchor: 'body' });
      for (const is of lintText(p.text, { banned: [] })) items.push({ where: s.heading, text: `문체 ${is.type}: ${is.text}`, anchor: 'body' });
    }),
  );
  if (post.closing?.needsConfirm) items.push({ where: '총평', text: post.closing.confirmNote || '실제 경험 확인 필요', anchor: 'closing' });
  for (const k of post.input.titleKeywords || []) if (post.title && countKeyword(post.title, k) === 0) items.push({ where: '제목', text: `제목 키워드 '${k}' 누락`, anchor: 'title' });
  for (const row of keywordReport(post, style.keywordDefaultCount).rows) if (row.status !== '충족' && post.sections.length) items.push({ where: '키워드', text: `'${row.kw}' 본문 ${row.actual}/${row.target}회 (${row.status})`, anchor: 'keywords' });
  if (post.input.sponsored !== 'none') items.push({ where: '협찬 표기', text: '협찬/광고 문구가 원고에 포함됐는지 확인', anchor: 'export' });
  return items;
}

export function ConfirmPanel({ post, style }) {
  const items = collectConfirmItems(post, style);
  return (
    <Card title="⚠️ 사용자 확인 필요 항목" id="confirm" badge={<span className={`badge ${items.length ? 'warn' : 'ok'}`}>{items.length}개</span>}>
      {!items.length && <p className="small">확인이 필요한 항목이 없어요</p>}
      <ul style={{ paddingLeft: 18, margin: 0 }}>
        {items.map((it, i) => (
          <li key={i} className="small" style={{ marginBottom: 3 }}>
            <a href={`#${it.anchor}`} onClick={(e) => { e.preventDefault(); document.getElementById(it.anchor)?.scrollIntoView({ behavior: 'smooth' }); }}>
              [{it.where}]
            </a>{' '}
            {it.text}
          </li>
        ))}
      </ul>
    </Card>
  );
}

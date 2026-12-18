import React, { useEffect, useState } from 'react';
import { AutoTextarea, Busy, Card, ErrorBox, useApp, useTask } from '../components/common.jsx';
import { api } from '../lib/api.js';
import { listPosts } from '../lib/db.js';
import { DEFAULT_DESIGN, DEFAULT_STYLE, POST_TYPES, REFERENCE_URL, uid } from '../lib/defaults.js';
import { analyzeReferenceLocally } from '../lib/text.js';
import { dataUrlToPayload, processImage } from '../lib/image.js';

/** 단어 단위 diff (LCS) */
function wordDiff(a, b) {
  const A = a.split(/(\s+)/);
  const B = b.split(/(\s+)/);
  if (A.length * B.length > 400000) return [{ t: 'del', s: a }, { t: 'ins', s: b }];
  const dp = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) out.push({ t: 'eq', s: A[i++] }), j++;
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: 'del', s: A[i++] });
    else out.push({ t: 'ins', s: B[j++] });
  }
  while (i < A.length) out.push({ t: 'del', s: A[i++] });
  while (j < B.length) out.push({ t: 'ins', s: B[j++] });
  return out;
}

export async function collectEditPairs() {
  const posts = await listPosts();
  const pairs = [];
  for (const p of posts) {
    for (const s of p.sections || [])
      for (const para of s.paragraphs || [])
        if (para.original && para.text.trim() && para.text.trim() !== para.original.trim()) pairs.push({ post: p.input?.name, where: s.heading, original: para.original, edited: para.text });
    if (p.closing?.original && p.closing.text.trim() !== p.closing.original.trim()) pairs.push({ post: p.input?.name, where: '총평', original: p.closing.original, edited: p.closing.text });
  }
  return pairs;
}

const lines = (arr) => (arr || []).join('\n');
const unlines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);

export default function StylePage() {
  const { style, setStyle, toast, settings } = useApp();
  const [draft, setDraft] = useState({ title: '', text: '' });
  const [url, setUrl] = useState(style.referenceUrl || REFERENCE_URL);
  const [analysisDraft, setAnalysisDraft] = useState(null);
  const [pairs, setPairs] = useState([]);
  const [proposals, setProposals] = useState([]);
  const fetchT = useTask();
  const analyzeT = useTask();
  const learnT = useTask();
  const shotT = useTask();

  useEffect(() => {
    collectEditPairs().then(setPairs);
  }, []);

  const update = (patch) => setStyle({ ...style, ...patch });
  const withStats = (posts) => ({ referencePosts: posts, localStats: analyzeReferenceLocally(posts.map((p) => p.text)) });

  const addPost = (p) => {
    const posts = [...style.referencePosts, { id: uid('ref'), addedAt: new Date().toISOString(), ...p }];
    update(withStats(posts));
  };

  const fetchUrl = () =>
    fetchT.run('네이버 블로그 글 불러오는 중', async () => {
      const { post } = await api('style/fetch-url', { url });
      addPost({ title: post.title, text: post.text, source: url });
      toast(`'${post.title}' 원고를 등록했어요`);
    });

  const addShots = (files) =>
    shotT.run('스크린샷 처리 중', async () => {
      const added = [];
      for (const f of files) {
        const r = await processImage(f, 1568);
        added.push({ id: uid('shot'), name: f.name, dataUrl: r.dataUrl, addedAt: new Date().toISOString() });
      }
      update({ screenshots: [...style.screenshots, ...added] });
    });

  const analyze = () =>
    analyzeT.run('원고 스타일 분석 중 (1~2분)', async () => {
      const { result } = await api('style/analyze', {
        posts: style.referencePosts.map((p) => ({ title: p.title, text: p.text })),
        screenshots: style.screenshots.slice(0, 10).map((s) => dataUrlToPayload(s.dataUrl)),
      });
      setAnalysisDraft(result);
    });

  const applyAnalysis = (withSettings) => {
    const a = analysisDraft;
    const text = a.items.map((it) => `- ${it.aspect}: ${it.rule}${it.examples?.length ? ` (예: ${it.examples.join(' / ')})` : ''}`).join('\n');
    const patch = { analysis: text, analysisMeta: { confidence: a.confidence, appliedAt: new Date().toISOString(), postCount: style.referencePosts.length } };
    if (withSettings) {
      Object.assign(patch, {
        preferredEndings: [...new Set([...(style.preferredEndings || []), ...(a.preferredEndings || [])])],
        bannedExpressions: [...new Set([...(style.bannedExpressions || []), ...(a.avoidExpressions || [])])],
        preferredEmojis: [...new Set([...(style.preferredEmojis || '').split(/\s+/), ...(a.emojis || [])])].filter(Boolean).join(' '),
        ...(a.lineLengthMin > 0 && a.lineLengthMax >= a.lineLengthMin ? { lineMin: a.lineLengthMin, lineMax: a.lineLengthMax } : {}),
        ...(a.paragraphLinesMin > 0 && a.paragraphLinesMax >= a.paragraphLinesMin ? { paraMin: a.paragraphLinesMin, paraMax: a.paragraphLinesMax } : {}),
        ...(a.greeting ? { greeting: a.greeting } : {}),
      });
    }
    update(patch);
    setAnalysisDraft(null);
    toast('분석 결과를 스타일 규칙에 반영했어요');
  };

  const learn = () =>
    learnT.run('수정 패턴 분석 중', async () => {
      const { result } = await api('style/learn-edits', { pairs: pairs.map(({ original, edited }) => ({ original, edited })) });
      setProposals(result.rules || []);
    });

  const field = (label, key, type = 'number', props = {}) => (
    <label className="field">
      <span>{label}</span>
      <input className="input" type={type} value={style[key] ?? ''} onChange={(e) => update({ [key]: type === 'number' ? Number(e.target.value) : e.target.value })} {...props} />
    </label>
  );

  const st = style.localStats;
  return (
    <div>
      <h1>🎨 블로그 스타일 관리</h1>
      <p className="sub">여기 저장된 규칙과 디자인 프리셋이 모든 원고 생성·미리보기·네이버 입력에 적용돼요</p>

      <div className="alert info">
        📌 깨비 맛집 글 9개(최우선: {REFERENCE_URL})를 실제로 열어서 분석한 결과가 기본 스타일에 들어가 있어요 (2026-12-18).
        구성 순서, 가운데 정렬, 구분선·스티커 위치, 사진 2장 묶기, 굵은 소제목, 한 줄 평균 12자, 마무리 인사, 태그 30개 패턴까지 반영했어요.
        글을 더 등록하면 그 글들의 공통점도 함께 반영돼요
        <label className="row small" style={{ marginTop: 6 }}>
          <input type="checkbox" checked={style.builtinAnalysis !== false} onChange={(e) => update({ builtinAnalysis: e.target.checked })} /> 기본 분석 결과(구성·문체 예시)를 원고 생성에 사용
        </label>
      </div>

      <DesignCard style={style} update={update} />
      <TypeRulesCard style={style} update={update} />

      <Card title="1. 참고 원고 등록" badge={<span className="badge">{style.referencePosts.length}개</span>}>
        <Busy label={fetchT.busy} />
        <ErrorBox error={fetchT.error} onRetry={fetchT.retry} onClose={fetchT.clearError} />
        <div className="row">
          <input className="input grow" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://blog.naver.com/아이디/글번호" />
          <button className="btn primary" onClick={fetchUrl} disabled={!url || !!fetchT.busy}>
            🔗 URL에서 불러오기
          </button>
        </div>
        <p className="small">네이버 접속이 되는 PC에서 실행하면 본문과 줄바꿈을 그대로 가져와요. 안 되면 아래에 직접 붙여넣어 주세요</p>
        <div className="col" style={{ marginTop: 10 }}>
          <input className="input" placeholder="글 제목 (선택)" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          <AutoTextarea minRows={5} value={draft.text} onChange={(v) => setDraft({ ...draft, text: v })} placeholder="블로그 글 전문을 그대로 붙여넣어 주세요 (줄바꿈·빈 줄 유지)" data-testid="ref-text" />
          <div>
            <button className="btn soft" disabled={!draft.text.trim()} onClick={() => { addPost({ title: draft.title, text: draft.text, source: '직접 입력' }); setDraft({ title: '', text: '' }); }}>
              ＋ 원고 등록
            </button>
          </div>
        </div>
        {style.referencePosts.map((p) => (
          <details key={p.id} style={{ borderTop: '1px solid var(--line)', padding: '8px 0' }}>
            <summary className="row" style={{ cursor: 'pointer' }}>
              <b className="grow">{p.title || '(제목 없음)'}</b>
              <span className="small">{p.source} · {p.text.length.toLocaleString()}자</span>
              <button className="btn sm danger" onClick={(e) => { e.preventDefault(); update(withStats(style.referencePosts.filter((x) => x.id !== p.id))); }}>
                삭제
              </button>
            </summary>
            <div className="pre" style={{ maxHeight: 300, overflow: 'auto' }}>{p.text}</div>
          </details>
        ))}
      </Card>

      <Card title="2. 참고용 스크린샷" badge={<span className="badge">{style.screenshots.length}장</span>}>
        <Busy label={shotT.busy} />
        <ErrorBox error={shotT.error} onClose={shotT.clearError} />
        <input type="file" accept="image/*,.heic" multiple onChange={(e) => { addShots([...e.target.files]); e.target.value = ''; }} />
        <div className="photo-grid">
          {style.screenshots.map((s) => (
            <div key={s.id} className="photo" style={{ cursor: 'default' }}>
              <img src={s.dataUrl} alt="" />
              <div className="tools">
                <button onClick={() => update({ screenshots: style.screenshots.filter((x) => x.id !== s.id) })}>✕</button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card title="3. 스타일 분석" actions={<button className="btn primary" onClick={analyze} disabled={!!analyzeT.busy || (!style.referencePosts.length && !style.screenshots.length)}>🤖 AI로 스타일 분석</button>}>
        <Busy label={analyzeT.busy} />
        <ErrorBox error={analyzeT.error} onRetry={analyzeT.retry} onClose={analyzeT.clearError} />
        {st ? (
          <table className="tbl">
            <tbody>
              <tr><td>분석한 원고</td><td>{st.postCount}개 · {st.totalLines}줄</td></tr>
              <tr><td>한 줄 길이</td><td>평균 {st.avgLineLength}자 (중간 50%: {st.lineLengthP25}~{st.lineLengthP75}자)</td></tr>
              <tr><td>문단 길이</td><td>평균 {st.avgParagraphLines}줄</td></tr>
              <tr><td>자주 쓴 이모지</td><td>{st.topEmojis.map(([e, n]) => `${e}×${n}`).join('  ')}</td></tr>
              <tr><td>자주 쓴 종결</td><td>{st.topEndings.map(([e, n]) => `${e}(${n})`).join(', ')}</td></tr>
              <tr><td>느낌표</td><td>줄당 {st.exclaimPerLine}개</td></tr>
              <tr><td>원고당 글자 수</td><td>공백 제외 약 {Math.round(st.charCount).toLocaleString()}자</td></tr>
            </tbody>
          </table>
        ) : (
          <p className="small">원고를 등록하면 줄 길이·문단 길이·이모지·종결 표현 통계를 바로 계산해요 (AI 없이)</p>
        )}
        {analysisDraft && (
          <div style={{ marginTop: 12 }}>
            <div className="alert info">AI 분석 결과 (신뢰도: {analysisDraft.confidence}) · 확인 후 적용 여부를 골라 주세요</div>
            <table className="tbl">
              <tbody>
                {analysisDraft.items.map((it, i) => (
                  <tr key={i}>
                    <td style={{ width: 140 }}>{it.aspect}</td>
                    <td>
                      {it.rule}
                      {it.examples?.length > 0 && <div className="small">예: {it.examples.join(' / ')}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn primary" onClick={() => applyAnalysis(true)}>분석 + 추천 설정값 모두 적용</button>
              <button className="btn" onClick={() => applyAnalysis(false)}>분석 내용만 적용</button>
              <button className="btn" onClick={() => setAnalysisDraft(null)}>적용 안 함</button>
            </div>
          </div>
        )}
        {style.analysis && !analysisDraft && (
          <details style={{ marginTop: 10 }}>
            <summary className="small" style={{ cursor: 'pointer' }}>현재 적용된 분석 규칙 보기 ({style.analysisMeta?.appliedAt?.slice(0, 10)})</summary>
            <div className="pre">{style.analysis}</div>
            <button className="btn sm danger" onClick={() => update({ analysis: null, analysisMeta: null })}>분석 규칙 해제</button>
          </details>
        )}
      </Card>

      <Card title="4. 직접 설정">
        <div className="grid3">
          {field('첫 인사말', 'greeting', 'text')}
          {field('한 줄 최소 글자 수', 'lineMin')}
          {field('한 줄 최대 글자 수', 'lineMax')}
          {field('문단 최소 줄 수', 'paraMin')}
          {field('문단 최대 줄 수', 'paraMax')}
          {field('키워드 기본 사용 횟수', 'keywordDefaultCount')}
          {field('본문 목표 분량 최소 (공백 제외)', 'targetMin')}
          {field('본문 목표 분량 최대', 'targetMax')}
          {field('추천 대상 개수', 'recommendCount')}
          {field('해시태그 최소 개수', 'hashtagMin')}
          {field('해시태그 최대 개수', 'hashtagMax')}
          {field('총평 소제목', 'closingHeading', 'text')}
        </div>
        <div className="grid2" style={{ marginTop: 12 }}>
          <label className="field">
            <span>선호하는 말투 (한 줄에 하나)</span>
            <AutoTextarea value={lines(style.preferredEndings)} onChange={(v) => update({ preferredEndings: unlines(v) })} />
          </label>
          <label className="field">
            <span>사용하지 않는 표현 (한 줄에 하나)</span>
            <AutoTextarea value={lines(style.bannedExpressions)} onChange={(v) => update({ bannedExpressions: unlines(v) })} />
          </label>
          <label className="field">
            <span>추가 문체 규칙</span>
            <AutoTextarea value={lines(style.extraRules)} onChange={(v) => update({ extraRules: unlines(v) })} />
          </label>
          <label className="field">
            <span>총평 작성 규칙</span>
            <AutoTextarea value={lines(style.closingRules)} onChange={(v) => update({ closingRules: unlines(v) })} />
          </label>
          <label className="field">
            <span>추천 대상 양식 예시</span>
            <AutoTextarea value={lines(style.recommendExample)} onChange={(v) => update({ recommendExample: unlines(v) })} />
          </label>
          <label className="field">
            <span>선호하는 이모지</span>
            <AutoTextarea value={style.preferredEmojis} onChange={(v) => update({ preferredEmojis: v })} />
          </label>
          <label className="field">
            <span>매장 기본 정보 위치</span>
            <select className="input" value={style.infoPosition} onChange={(e) => update({ infoPosition: e.target.value })}>
              <option value="top">맨 위 (첫 소제목 앞)</option>
              <option value="afterFirstSection">첫 번째 소제목 뒤</option>
              <option value="bottom">본문 끝 (총평 앞)</option>
            </select>
          </label>
          <label className="field">
            <span>매장 기본 정보 양식 (고정 양식 · 참고용 메모)</span>
            <AutoTextarea value={style.infoTemplateNote} onChange={(v) => update({ infoTemplateNote: v })} />
          </label>
          <label className="field">
            <span>협찬 표기 문구</span>
            <AutoTextarea value={style.sponsorTemplates.sponsored} onChange={(v) => update({ sponsorTemplates: { ...style.sponsorTemplates, sponsored: v } })} />
          </label>
          <label className="field">
            <span>광고 표기 문구</span>
            <AutoTextarea value={style.sponsorTemplates.ad} onChange={(v) => update({ sponsorTemplates: { ...style.sponsorTemplates, ad: v } })} />
          </label>
        </div>
        <div style={{ marginTop: 12 }}>
          <button className="btn sm danger" onClick={() => confirm('직접 설정한 값을 기본값으로 되돌릴까요? (등록한 원고와 학습 규칙은 유지)') && setStyle({ ...DEFAULT_STYLE, referencePosts: style.referencePosts, screenshots: style.screenshots, localStats: style.localStats, analysis: style.analysis, learnedRules: style.learnedRules })}>
            기본값으로 되돌리기
          </button>
        </div>
      </Card>

      <Card
        title="5. 내가 고친 문장으로 배우기"
        badge={<span className="badge">{pairs.length}건</span>}
        hint="승인한 규칙만 이후 포스팅에 적용돼요"
        actions={<button className="btn primary" onClick={learn} disabled={!pairs.length || !!learnT.busy}>🤖 수정 패턴 분석</button>}
      >
        <Busy label={learnT.busy} />
        <ErrorBox error={learnT.error} onRetry={learnT.retry} onClose={learnT.clearError} />
        {!pairs.length && <p className="small">AI 초안의 문단을 직접 고치면 여기에 원본과 비교해서 보여줘요</p>}
        {pairs.slice(0, 20).map((p, i) => (
          <div key={i} style={{ marginBottom: 10 }}>
            <div className="small">{p.post} · {p.where}</div>
            <div className="diff">
              <div>{wordDiff(p.original, p.edited).map((d, j) => (d.t === 'ins' ? null : d.t === 'del' ? <del key={j}>{d.s}</del> : <span key={j}>{d.s}</span>))}</div>
              <div>{wordDiff(p.original, p.edited).map((d, j) => (d.t === 'del' ? null : d.t === 'ins' ? <ins key={j}>{d.s}</ins> : <span key={j}>{d.s}</span>))}</div>
            </div>
          </div>
        ))}
        {proposals.length > 0 && (
          <div className="col">
            <b>제안된 규칙</b>
            {proposals.map((r, i) => (
              <div key={i} className="row section-box" style={{ margin: 0 }}>
                <div className="grow">
                  {r.rule}
                  <div className="small">근거: {r.evidence}</div>
                </div>
                <button className="btn sm primary" onClick={() => { update({ learnedRules: [...style.learnedRules, { id: uid('rule'), rule: r.rule, evidence: r.evidence, approvedAt: new Date().toISOString() }] }); setProposals(proposals.filter((_, j) => j !== i)); }}>
                  승인
                </button>
                <button className="btn sm" onClick={() => setProposals(proposals.filter((_, j) => j !== i))}>거절</button>
              </div>
            ))}
          </div>
        )}
        {style.learnedRules.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <b>승인된 학습 규칙</b>
            {style.learnedRules.map((r) => (
              <div key={r.id} className="row" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
                <span className="grow">{r.rule}</span>
                <span className="small">{r.approvedAt.slice(0, 10)}</span>
                <button className="btn sm danger" onClick={() => update({ learnedRules: style.learnedRules.filter((x) => x.id !== r.id) })}>삭제</button>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function DesignCard({ style, update }) {
  const d = { ...DEFAULT_DESIGN, ...(style.design || {}) };
  const setD = (patch) => update({ design: { ...d, ...patch } });
  const sel = (label, key, options) => (
    <label className="field">
      <span>{label}</span>
      <select className="input" value={String(d[key])} onChange={(e) => setD({ [key]: e.target.value === 'true' ? true : e.target.value === 'false' ? false : isNaN(Number(e.target.value)) ? e.target.value : Number(e.target.value) })}>
        {options.map(([v, t]) => (
          <option key={String(v)} value={String(v)}>{t}</option>
        ))}
      </select>
    </label>
  );
  return (
    <Card title="🖌️ 디자인 프리셋" hint="실제 글 분석값이 기본이에요 · 미리보기와 네이버 입력에 적용" actions={<button className="btn sm" onClick={() => update({ design: DEFAULT_DESIGN })}>분석값으로 되돌리기</button>}>
      <div className="grid3">
        {sel('글자 정렬', 'align', [['center', '가운데 (실제 글)'], ['left', '왼쪽'], ['justify', '양쪽']])}
        {sel('본문 글자 크기', 'fontSize', [[13, '13'], [15, '15 (기본·실제 글)'], [16, '16'], [19, '19']])}
        {sel('소제목 글자 크기', 'headingSize', [[15, '15 (실제 글)'], [16, '16'], [19, '19'], [24, '24']])}
        {sel('소제목 굵게', 'headingBold', [[true, '굵게 (실제 글)'], [false, '보통']])}
        {sel('줄 간격', 'lineHeight', [[1.6, '1.6'], [1.8, '1.8 (기본)'], [2, '2.0']])}
        {sel('문단 사이 빈 줄', 'paragraphGap', [[1, '1줄 (실제 글)'], [2, '2줄']])}
        {sel('구분선', 'divider', [[true, '큰 단락마다 (실제 글)'], [false, '안 씀']])}
        {sel('스티커 자리', 'sticker', [[true, '구분선 다음 (실제 글)'], [false, '안 씀']])}
        {sel('사진 배치', 'photoLayout', [['pairs', '2장씩 나란히 (실제 글에 자주)'], ['single', '1장씩']])}
        {sel('사진 크기', 'photoSize', [['default', '문서 너비 (실제 글)'], ['small', '작게']])}
        {sel('지도', 'mapAfterInfo', [[true, '기본 정보 다음 단락 맨 앞 (실제 글)'], [false, '안 넣음']])}
        {sel('협찬 문구 위치', 'sponsorPosition', [['top', '맨 위'], ['bottom', '추천 대상 아래']])}
      </div>
      <div className="grid3" style={{ marginTop: 10 }}>
        <label className="field">
          <span>글자 색</span>
          <input className="input" type="color" value={d.textColor} onChange={(e) => setD({ textColor: e.target.value })} />
        </label>
        <label className="field">
          <span>도입부 소제목</span>
          <select className="input" value={String(style.introHeading !== false)} onChange={(e) => update({ introHeading: e.target.value === 'true' })}>
            <option value="false">없음 (실제 글)</option>
            <option value="true">첫 소제목 아래에 인사말 (요청서 방식)</option>
          </select>
        </label>
        <label className="field">
          <span>해시태그 위치</span>
          <select className="input" value={String(!!style.hashtagsInBody)} onChange={(e) => update({ hashtagsInBody: e.target.value === 'true' })}>
            <option value="false">네이버 태그 칸 (실제 글)</option>
            <option value="true">본문 맨 끝</option>
          </select>
        </label>
      </div>
      <label className="field" style={{ marginTop: 10 }}>
        <span>마무리 인사 ({'{sponsored}'} 자리에 체험단·협찬일 때 “{style.outroSponsoredMark}”가 들어가요)</span>
        <AutoTextarea value={style.outro ?? ''} onChange={(v) => update({ outro: v })} />
      </label>
      <p className="small">글꼴은 네이버 기본 서체를 그대로 써요 (실제 글도 서체 지정 없음). 스티커와 지도는 네이버에서 직접 넣어야 해서 미리보기에는 자리만 보여요</p>
    </Card>
  );
}

function TypeRulesCard({ style, update }) {
  const [type, setType] = useState('카페');
  const rules = style.byType?.[type]?.extraRules || [];
  return (
    <Card title="🗂️ 포스팅 유형별 추가 규칙" hint="맛집은 기본 규칙 그대로, 다른 유형은 여기 규칙이 더해져요">
      <div className="row" style={{ marginBottom: 8 }}>
        {POST_TYPES.filter((t) => t !== '맛집').map((t) => (
          <span key={t} className={`chip ${type === t ? 'on' : ''}`} onClick={() => setType(t)}>{t}</span>
        ))}
      </div>
      <AutoTextarea
        value={rules.join('\n')}
        onChange={(v) => update({ byType: { ...(style.byType || {}), [type]: { ...(style.byType?.[type] || {}), extraRules: v.split('\n').map((x) => x.trim()).filter(Boolean) } } })}
        placeholder="한 줄에 규칙 하나"
      />
    </Card>
  );
}

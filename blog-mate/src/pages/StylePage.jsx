import React, { useEffect, useState } from 'react';
import { AutoTextarea, Busy, Card, ErrorBox, useApp, useTask } from '../components/common.jsx';
import { api } from '../lib/api.js';
import { listPosts } from '../lib/db.js';
import { DEFAULT_STYLE, REFERENCE_URL, uid } from '../lib/defaults.js';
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
      <h1>🎨 나의 블로그 스타일</h1>
      <p className="sub">여기 저장된 규칙이 모든 원고 생성에 적용돼요. 참고 글이 많을수록 공통 문체를 더 정확히 찾아요</p>

      <div className="alert warn">
        📌 기본 참고 글({REFERENCE_URL})은 개발 환경에서 네이버 접속이 차단돼 <b>아직 분석되지 않았어요</b>. 현재 기본 규칙은 깨비가 요청서에 직접 적어준 규칙이에요.
        깨비 PC에서 아래 '불러오기'를 누르거나 원고 전문·스크린샷을 등록한 뒤 'AI로 스타일 분석'을 눌러 주세요
      </div>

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

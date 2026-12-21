import React, { useEffect, useRef, useState } from 'react';
import { Busy, Card, CopyButton, ErrorBox, downloadText, useApp, useTask } from '../components/common.jsx';
import PhonePreview from '../components/PhonePreview.jsx';
import NaverPublish from '../components/NaverPublish.jsx';
import QAPanel from '../components/QAPanel.jsx';
import { PlacesCard, VolumeCard } from '../components/DataPanels.jsx';
import ShareCard from '../components/ShareCard.jsx';
import * as P from '../components/Panels.jsx';
import { getPost, savePost, deletePost, kvSet } from '../lib/db.js';
import { STATUS_LABEL, STEPS, styleFor } from '../lib/defaults.js';
import { buildFullText, buildHashtagLine } from '../lib/compose.js';
import * as PL from '../lib/pipeline.js';

export const EDITOR_TABS = [
  { key: 'input', label: '✏️ 입력·사진' },
  { key: 'photos', label: '🖼️ 사진 분석' },
  { key: 'research', label: '🔎 매장 정보 조사' },
  { key: 'edit', label: '📝 원고 편집' },
  { key: 'preview', label: '📱 미리보기·검수' },
];
// 단계별 모드에서 단계마다 보여줄 탭
const STEP_TAB = ['research', 'photos', 'edit', 'edit', 'edit', 'edit', 'preview'];

export default function Editor({ postId, tab = 'input' }) {
  const { style: baseStyle, settings, setSettings, health, toast, go, refreshCounts } = useApp();
  const [post, setPost] = useState(null);
  const [savedAt, setSavedAt] = useState(null);
  const [view, setView] = useState('edit');
  const [previewMode, setPreviewMode] = useState('mobile');
  const [previewKey, setPreviewKey] = useState(0);
  const [uploadError, setUploadError] = useState(null);
  const loaded = useRef(false);
  const gen = useTask();

  useEffect(() => {
    getPost(postId).then((p) => {
      if (!p) {
        toast('포스팅을 찾지 못했어요');
        go('/drafts');
        return;
      }
      setPost(p);
      kvSet('currentPost', postId).catch(() => {});
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId]);

  // 좁은 화면(폰)에서는 '미리보기에 반영'을 누르면 미리보기 화면으로 전환
  useEffect(() => {
    const on = () => {
      if (window.innerWidth <= 1180) {
        setView('preview');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    };
    window.addEventListener('preview-focus', on);
    return () => window.removeEventListener('preview-focus', on);
  }, []);

  // 자동 저장: 입력이 멈추고 0.6초 뒤 + 계속 입력 중이어도 3초마다 + 화면을 떠날 때 바로
  const latest = useRef(null);
  const dirty = useRef(false);
  const lastSaved = useRef(Date.now());
  const flush = async () => {
    if (!dirty.current || !latest.current) return;
    dirty.current = false;
    lastSaved.current = Date.now();
    try {
      await savePost({ ...latest.current, updatedAt: new Date().toISOString() });
      setSavedAt(new Date());
      refreshCounts();
    } catch (e) {
      dirty.current = true;
      setUploadError({ message: `자동 저장 실패: ${e.message || e}` });
    }
  };
  useEffect(() => {
    if (!post) return;
    latest.current = post;
    if (!loaded.current) {
      loaded.current = true;
      return;
    }
    dirty.current = true;
    if (Date.now() - lastSaved.current > 3000) {
      flush();
      return;
    }
    const t = setTimeout(flush, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post]);
  // 다른 메뉴로 가거나(화면 닫힘) 탭을 닫을 때 남은 수정 내용 바로 저장
  useEffect(() => {
    const onHide = () => flush();
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onHide);
      flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!post) return <div className="empty">불러오는 중…</div>;

  const style = styleFor(baseStyle, post.input.type);
  const setTab = (t) => go(`/edit/${post.id}/${t}`);
  const jump = (t, anchor) => {
    setTab(t);
    setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
  };
  const ready = post.input.name.trim() && post.input.address.trim() && post.photos.length > 0;
  const missing = [!post.input.name.trim() && '매장명', !post.input.address.trim() && '주소', !post.photos.length && '방문 사진'].filter(Boolean);
  const generated = post.sections.length > 0;
  const stepwise = post.mode === 'step';
  const step = post.step || 0;
  const show = (n) => (stepwise ? step >= n : true);

  const oneClick = () =>
    gen.run('생성 준비 중', async (progress) => {
      const result = await PL.runAll(post, style, {
        onProgress: progress,
        onStep: (p) => setPost((cur) => ({ ...p, input: cur.input })),
      });
      setPost((cur) => ({ ...result, input: cur.input }));
      toast('초안이 완성됐어요! 미리보기·검수 탭에서 확인해 주세요');
      setTab('preview');
    });

  const canApprove = [
    !!post.research,
    post.photos.length > 0 && post.photos.every((p) => p.analysis),
    !!post.title,
    (post.outline?.length || 0) > 0 || post.sections.length > 0,
    post.sections.length > 0,
    !!post.closing && !!post.recommend && !!post.hashtags,
    true,
  ][step];

  const fullText = () => buildFullText(post, { includeTitle: settings.includeTitleInCopy, photoMarkers: settings.photoMarkersInCopy, style });
  const fileName = `${(post.input.name || '포스팅').replace(/[\\/:*?"<>|]/g, '')}_${new Date().toISOString().slice(0, 10)}.txt`;

  const runFinishingStep = () =>
    gen.run('총평·추천·해시태그 작성 중', async () => {
      const next = await PL.runFinishing(post, style);
      setPost((cur) => ({ ...cur, closing: next.closing, recommend: next.recommend, hashtags: next.hashtags }));
    });

  const stepCard = stepwise && (
    <Card title={`🪜 ${step + 1}단계 · ${STEPS[step]}`} hint="결과를 고치고 승인하면 다음 단계로 넘어가요">
      <Busy label={gen.busy} />
      <ErrorBox error={gen.error} onRetry={gen.retry} onClose={gen.clearError} />
      {step === 5 && !post.closing && (
        <button className="btn primary" onClick={runFinishingStep} disabled={!!gen.busy}>
          총평·추천·해시태그 한 번에 만들기
        </button>
      )}
      <div className="row" style={{ marginTop: 8 }}>
        {tab !== STEP_TAB[step] && (
          <button className="btn soft" onClick={() => setTab(STEP_TAB[step])}>
            이 단계 화면으로 가기
          </button>
        )}
        {step < 6 ? (
          <button
            className="btn primary"
            disabled={!canApprove}
            onClick={() => {
              const next = Math.min(6, step + 1);
              setPost((p) => ({ ...(next === 6 ? PL.snapshot(p, '단계별 생성 완료') : p), step: next, status: next >= 6 ? 'review' : p.status }));
              setTab(STEP_TAB[next]);
            }}
            data-testid="approve"
          >
            ✔ 승인하고 다음 단계로
          </button>
        ) : (
          <span className="small">마지막 단계예요. 검수 결과를 확인하고 '작성 완료'로 바꿔 주세요</span>
        )}
        {!canApprove && step < 6 && <span className="small">이 단계 결과를 먼저 만들어 주세요</span>}
      </div>
    </Card>
  );

  const previewSide = (
    <div className="preview-col">
      <div className="preview-toggle">
        {['mobile', 'pc'].map((m) => (
          <button key={m} className={`btn sm ${previewMode === m ? 'soft' : ''}`} onClick={() => setPreviewMode(m)}>
            {m === 'mobile' ? '📱 모바일' : '🖥️ PC'}
          </button>
        ))}
        <button
          className="btn sm"
          title="지금 편집한 내용으로 미리보기를 다시 그려요"
          onClick={() => {
            // 주차·예약 요약 문장을 조사 표 값으로 맞추고 미리보기를 새로 그림
            setPost((p) => ({ ...p, info: p.info ? { ...p.info, parkingLines: (p.info.parkingLines || []).filter((l) => !/확인 필요/.test(l)), reservationLines: (p.info.reservationLines || []).filter((l) => !/확인 필요/.test(l)) } : p.info }));
            setPreviewKey((k) => k + 1);
            toast('미리보기를 지금 내용으로 새로 그렸어요');
          }}
          data-testid="preview-refresh"
        >
          🔄 새로고침
        </button>
      </div>
      <PhonePreview key={previewKey} post={post} style={style} mode={previewMode} />
    </div>
  );

  return (
    <div>
      <div className="row" style={{ marginBottom: 10 }}>
        <div className="grow">
          <h1>
            {post.input.name || '새 포스팅'} <span className="badge">{post.input.type || '맛집'}</span>
          </h1>
          <div className="small">
            {savedAt ? `자동 저장됨 ${savedAt.toLocaleTimeString('ko-KR')}` : '입력하면 자동으로 저장돼요'} · {STATUS_LABEL[post.status]}
          </div>
        </div>
        <div className="mode-toggle" role="tablist">
          <button className={!stepwise ? 'on' : ''} onClick={() => setPost((p) => ({ ...p, mode: 'oneclick' }))}>
            ⚡ 전체 자동 생성
          </button>
          <button className={stepwise ? 'on' : ''} onClick={() => setPost((p) => ({ ...p, mode: 'step' }))}>
            🪜 단계별 확인
          </button>
        </div>
      </div>

      {health && !health.configured && (
        <div className="alert warn">
          {health.error ? (
            <>앱 서버에 연결되지 않았어요. 바탕화면 아이콘이나 npm run dev 로 서버를 켜 주세요</>
          ) : (
            <>Claude API 키가 없어서 AI 분석·생성을 할 수 없어요. .env 에 ANTHROPIC_API_KEY 를 넣고 서버를 다시 켜 주세요. 입력·편집·글자 수·키워드 집계·복사는 지금도 쓸 수 있어요</>
          )}
        </div>
      )}
      <ErrorBox error={uploadError} onClose={() => setUploadError(null)} />

      {stepwise && (
        <div className="stepper">
          {STEPS.map((s, i) => (
            <span key={s} className={`s ${i < step ? 'done' : ''} ${i === step ? 'cur' : ''}`} onClick={() => i < step && (setPost((p) => ({ ...p, step: i })), setTab(STEP_TAB[i]))} style={{ cursor: i < step ? 'pointer' : 'default' }}>
              {i < step ? '✔' : i + 1} {s}
            </span>
          ))}
        </div>
      )}

      <div className="tabs" role="tablist">
        {EDITOR_TABS.map((t) => (
          <button key={t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)} data-testid={`tab-${t.key}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'preview' ? (
        <div className="workspace">
          <div className="edit-col">
            {stepCard}
            <QAPanel post={post} setPost={setPost} style={style} onJump={jump} />
            <Card title="📤 복사·내보내기" id="export">
              <div className="col">
                <label className="row small">
                  <input type="checkbox" checked={settings.photoMarkersInCopy} onChange={(e) => setSettings({ ...settings, photoMarkersInCopy: e.target.checked })} />
                  [사진 삽입]·[구분선]·[스티커]·[지도] 자리 안내도 같이 복사 (편집용)
                </label>
                <label className="row small">
                  <input type="checkbox" checked={settings.includeTitleInCopy} onChange={(e) => setSettings({ ...settings, includeTitleInCopy: e.target.checked })} />
                  제목도 같이 복사 (네이버는 제목 칸이 따로 있어서 기본은 제외)
                </label>
                <div className="row">
                  <CopyButton className="btn primary big" text={fullText} label="전체 원고 복사" />
                  <CopyButton className="btn" text={post.title} label="제목 복사" />
                  <CopyButton className="btn" text={buildHashtagLine(post)} label="태그 복사" />
                  <button className="btn" onClick={() => downloadText(fileName, `${post.title}\n\n${fullText()}\n\n${buildHashtagLine(post)}`)}>
                    💾 텍스트 파일
                  </button>
                  <select className="input" style={{ width: 'auto' }} value={post.status} onChange={(e) => setPost((p) => ({ ...p, status: e.target.value }))} data-testid="status">
                    {Object.entries(STATUS_LABEL).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <p className="small">AI 분석 결과, 확인 필요 표시, 마크다운 기호는 복사되지 않아요. 줄바꿈과 빈 줄은 그대로 유지돼요</p>
              </div>
            </Card>
            <NaverPublish post={post} setPost={setPost} style={style} />
            <ShareCard post={post} />
          </div>
          {previewSide}
        </div>
      ) : (
        <div className={`workspace show-${view}`}>
          <div className="edit-col">
            <div className="mobile-tabs">
              <button className={`btn ${view === 'edit' ? 'primary' : ''}`} onClick={() => setView('edit')}>
                ✏️ 편집
              </button>
              <button className={`btn ${view === 'preview' ? 'primary' : ''}`} onClick={() => setView('preview')}>
                📱 미리보기
              </button>
            </div>
            {stepCard}

            {tab === 'input' && (
              <>
                <P.InputForm post={post} setPost={setPost} onError={(m) => setUploadError({ message: m })} />
                {!stepwise && (
                  <Card title="✨ AI 블로그 원고 만들기" hint="매장 정보 조사 → 사진 분석 → 제목 → 소제목 → 본문 → 키워드 검사 → 총평·추천·해시태그">
                    <Busy label={gen.busy} />
                    <ErrorBox error={gen.error} onRetry={gen.retry} onClose={gen.clearError} />
                    <div className="row">
                      <button className="btn primary big" disabled={!ready || !!gen.busy || !health?.configured} onClick={oneClick} data-testid="oneclick">
                        ✨ {generated ? '처음부터 다시 생성' : '전체 자동 생성'}
                      </button>
                      {!ready && <span className="small">필수 입력: {missing.join(', ')}</span>}
                    </div>
                    <p className="small">확인되지 않은 맛·서비스 같은 경험은 지어내지 않고 '확인 필요'로 표시해요. 이미 조사한 매장 정보와 분석한 사진은 다시 쓰고, 같은 사진은 다시 분석하지 않아요</p>
                  </Card>
                )}
              </>
            )}

            {tab === 'photos' && show(1) && <P.PhotoAnalysisPanel post={post} setPost={setPost} />}
            {tab === 'photos' && !show(1) && <div className="empty">이전 단계를 먼저 승인해 주세요</div>}

            {tab === 'research' && (
              <>
                <PlacesCard post={post} setPost={setPost} />
                <P.ResearchPanel post={post} setPost={setPost} />
                {post.research && <P.SourcesPanel post={post} />}
              </>
            )}

            {tab === 'edit' && (
              <>
                {show(2) && <P.TitlePanel post={post} setPost={setPost} style={style} />}
                {show(3) && <P.OutlinePanel post={post} setPost={setPost} style={style} />}
                {show(3) && post.info && <P.InfoPanel post={post} setPost={setPost} />}
                {show(4) && <P.BodyPanel post={post} setPost={setPost} style={style} />}
                {show(4) && <P.QuestionsPanel post={post} setPost={setPost} style={style} />}
                {show(5) && <P.ClosingPanel post={post} setPost={setPost} style={style} />}
                {show(5) && <P.RecommendPanel post={post} setPost={setPost} style={style} />}
                {show(5) && <P.HashtagPanel post={post} setPost={setPost} style={style} />}
                {show(2) && <VolumeCard post={post} setPost={setPost} />}
                {show(4) && <P.KeywordPanel post={post} setPost={setPost} style={style} />}
                {show(4) && <P.CountPanel post={post} style={style} />}
                <VersionsCard post={post} setPost={setPost} toast={toast} />
                {!show(2) && <div className="empty">이전 단계를 먼저 승인해 주세요</div>}
              </>
            )}

            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn sm danger"
                onClick={async () => {
                  if (!confirm('이 포스팅과 사진을 이 브라우저에서 완전히 삭제할까요?')) return;
                  await deletePost(post.id);
                  refreshCounts();
                  go('/drafts');
                }}
              >
                🗑️ 이 포스팅 삭제
              </button>
            </div>
          </div>
          {previewSide}
        </div>
      )}
    </div>
  );
}

function VersionsCard({ post, setPost, toast }) {
  const versions = post.versions || [];
  return (
    <Card
      title="🕘 작성 이력"
      id="versions"
      badge={<span className="badge">{versions.length}개</span>}
      actions={
        <button className="btn sm" disabled={!post.sections.length} onClick={() => (setPost((p) => PL.snapshot(p, '직접 임시 저장')), toast('지금 원고를 이력에 저장했어요'))}>
          💾 지금 상태 임시 저장
        </button>
      }
    >
      {!versions.length && <p className="small">자동 생성이 끝나거나 직접 임시 저장하면 원고 상태가 여기에 쌓여요 (최근 20개)</p>}
      {versions.map((v) => (
        <div key={v.id} className="row" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
          <span className="grow small">
            {new Date(v.at).toLocaleString('ko-KR')} · {v.label} · {v.title || '제목 없음'}
          </span>
          <button className="btn sm" onClick={() => confirm('이 시점의 원고로 되돌릴까요? 지금 상태는 이력에 저장돼요') && setPost((p) => PL.restoreVersion(p, v.id))}>
            되돌리기
          </button>
        </div>
      ))}
    </Card>
  );
}

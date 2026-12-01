import React, { useEffect, useRef, useState } from 'react';
import { Busy, Card, CopyButton, ErrorBox, downloadText, useApp, useTask } from '../components/common.jsx';
import PhonePreview from '../components/PhonePreview.jsx';
import NaverPublish from '../components/NaverPublish.jsx';
import * as P from '../components/Panels.jsx';
import { getPost, savePost, deletePost } from '../lib/db.js';
import { STATUS_LABEL, STEPS } from '../lib/defaults.js';
import { buildFullText, sponsorNoticeFor } from '../lib/compose.js';
import * as PL from '../lib/pipeline.js';

export default function Editor({ postId }) {
  const { style, settings, setSettings, health, toast, go, refreshCounts } = useApp();
  const [post, setPost] = useState(null);
  const [savedAt, setSavedAt] = useState(null);
  const [view, setView] = useState('edit');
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
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId]);

  // 자동 저장 (입력 후 0.6초)
  useEffect(() => {
    if (!post) return;
    if (!loaded.current) {
      loaded.current = true;
      return;
    }
    const t = setTimeout(async () => {
      try {
        await savePost({ ...post, updatedAt: new Date().toISOString() });
        setSavedAt(new Date());
        refreshCounts();
      } catch (e) {
        setUploadError({ message: `자동 저장 실패: ${e.message || e}` });
      }
    }, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post]);

  if (!post) return <div className="empty">불러오는 중…</div>;

  const ready = post.input.name.trim() && post.input.address.trim() && post.photos.length > 0;
  const missing = [!post.input.name.trim() && '가게명', !post.input.address.trim() && '가게 주소', !post.photos.length && '방문 사진'].filter(Boolean);
  const generated = post.sections.length > 0;
  const stepwise = post.mode === 'step';
  const step = post.step || 0;
  const show = (n) => (stepwise ? step >= n : generated);

  const oneClick = () =>
    gen.run('생성 준비 중', async (progress) => {
      const result = await PL.runAll(post, style, {
        onProgress: progress,
        // 단계가 끝날 때마다 중간 결과를 화면·자동 저장에 반영
        onStep: (p) => setPost((cur) => ({ ...p, input: cur.input })),
      });
      setPost((cur) => ({ ...result, input: cur.input }));
      toast('초안이 완성됐어요! 확인 필요 항목을 살펴봐 주세요');
    });

  const canApprove = [
    !!post.research,
    post.photos.length > 0 && post.photos.every((p) => p.analysis),
    !!post.title,
    (post.outline?.length || 0) > 0,
    post.sections.length > 0,
    !!post.closing && !!post.recommend && !!post.hashtags,
    true,
  ][step];

  const sponsor = sponsorNoticeFor(post.input, style.sponsorTemplates);
  const fullText = () =>
    buildFullText(post, { includeTitle: settings.includeTitleInCopy, photoMarkers: settings.photoMarkersInCopy, infoPosition: style.infoPosition, sponsorNotice: sponsor });
  const fileName = `${(post.input.name || '포스팅').replace(/[\\/:*?"<>|]/g, '')}_${new Date().toISOString().slice(0, 10)}.txt`;

  const runFinishingStep = () =>
    gen.run('총평·추천·해시태그 작성 중', async () => {
      const next = await PL.runFinishing(post, style);
      setPost((cur) => ({ ...cur, closing: next.closing, recommend: next.recommend, hashtags: next.hashtags }));
    });

  return (
    <div>
      <div className="row" style={{ marginBottom: 14 }}>
        <div className="grow">
          <h1>{post.input.name || '새 포스팅'}</h1>
          <div className="small">
            {savedAt ? `자동 저장됨 ${savedAt.toLocaleTimeString('ko-KR')}` : '입력하면 자동으로 저장돼요'} · {STATUS_LABEL[post.status]}
          </div>
        </div>
        <div className="mode-toggle" role="tablist">
          <button className={!stepwise ? 'on' : ''} onClick={() => setPost((p) => ({ ...p, mode: 'oneclick' }))}>
            ⚡ 원클릭 자동 생성
          </button>
          <button className={stepwise ? 'on' : ''} onClick={() => setPost((p) => ({ ...p, mode: 'step' }))}>
            🪜 단계별 생성
          </button>
        </div>
      </div>

      {health && !health.configured && (
        <div className="alert warn">
          {health.error ? (
            <>앱 서버에 연결되지 않았어요. 터미널에서 <code>npm run dev</code> 가 실행 중인지 확인해 주세요</>
          ) : (
            <>
              Claude API 키가 설정되지 않아 AI 분석·생성을 할 수 없어요. <code>.env</code> 파일에 <code>ANTHROPIC_API_KEY</code>를 넣고 서버를 다시 실행해 주세요 (환경 설정 메뉴 참고).
              입력, 사진 정리, 직접 작성, 글자 수·키워드 집계, 복사 기능은 지금도 사용할 수 있어요
            </>
          )}
        </div>
      )}
      <ErrorBox error={uploadError} onClose={() => setUploadError(null)} />

      {stepwise && (
        <div className="stepper">
          {STEPS.map((s, i) => (
            <span key={s} className={`s ${i < step ? 'done' : ''} ${i === step ? 'cur' : ''}`} onClick={() => i < step && setPost((p) => ({ ...p, step: i }))} style={{ cursor: i < step ? 'pointer' : 'default' }}>
              {i < step ? '✔' : i + 1} {s}
            </span>
          ))}
        </div>
      )}

      <div className={`workspace show-${view}`}>
        <div className="edit-col">
          <div className="mobile-tabs">
            <button className={`btn ${view === 'edit' ? 'primary' : ''}`} onClick={() => setView('edit')}>
              ✏️ 원고 편집
            </button>
            <button className={`btn ${view === 'preview' ? 'primary' : ''}`} onClick={() => setView('preview')}>
              📱 모바일 미리보기
            </button>
          </div>

          <P.InputForm post={post} setPost={setPost} onError={(m) => setUploadError({ message: m })} />

          {!stepwise && (
            <Card title="✨ AI 블로그 원고 만들기" hint="매장 정보 조사 → 사진 분석 → 제목 → 소제목 → 본문 → 총평·추천·해시태그">
              <Busy label={gen.busy} />
              <ErrorBox error={gen.error} onRetry={gen.retry} onClose={gen.clearError} />
              <div className="row">
                <button className="btn primary big" disabled={!ready || !!gen.busy || !health?.configured} onClick={oneClick} data-testid="oneclick">
                  ✨ {generated ? '처음부터 다시 생성' : '원클릭 자동 생성'}
                </button>
                {!ready && <span className="small">필수 입력: {missing.join(', ')}</span>}
              </div>
              <p className="small">확인되지 않은 맛·서비스 같은 실제 경험은 지어내지 않고 '확인 필요'로 표시해요. 이미 조사한 매장 정보와 분석한 사진은 다시 쓰여요</p>
            </Card>
          )}

          {stepwise && (
            <Card title={`🪜 ${step + 1}단계 · ${STEPS[step]}`} hint="각 단계 결과를 수정하고 승인하면 다음 단계로 넘어가요">
              <Busy label={gen.busy} />
              <ErrorBox error={gen.error} onRetry={gen.retry} onClose={gen.clearError} />
              {step === 5 && !post.closing && (
                <button className="btn primary" onClick={runFinishingStep} disabled={!!gen.busy}>
                  총평·추천·해시태그 한 번에 만들기
                </button>
              )}
              <div className="row" style={{ marginTop: 8 }}>
                {step < 6 ? (
                  <button className="btn primary" disabled={!canApprove} onClick={() => setPost((p) => ({ ...p, step: Math.min(6, step + 1), status: step + 1 >= 6 ? 'review' : p.status }))} data-testid="approve">
                    ✔ 승인하고 다음 단계로
                  </button>
                ) : (
                  <span className="small">마지막 단계예요. 아래에서 최종 검토 후 '작성 완료'로 바꿔 주세요</span>
                )}
                {!canApprove && step < 6 && <span className="small">이 단계 결과를 먼저 만들어 주세요 (아래 카드의 버튼)</span>}
              </div>
            </Card>
          )}

          {show(0) && (stepwise || post.research) && <P.ResearchPanel post={post} setPost={setPost} />}
          {show(1) && <P.PhotoAnalysisPanel post={post} setPost={setPost} />}
          {show(2) && <P.TitlePanel post={post} setPost={setPost} style={style} />}
          {show(3) && <P.OutlinePanel post={post} setPost={setPost} style={style} />}
          {show(3) && post.info && <P.InfoPanel post={post} setPost={setPost} />}
          {show(4) && <P.BodyPanel post={post} setPost={setPost} style={style} />}
          {show(4) && <P.QuestionsPanel post={post} setPost={setPost} style={style} />}
          {show(5) && <P.ClosingPanel post={post} setPost={setPost} style={style} />}
          {show(5) && <P.RecommendPanel post={post} setPost={setPost} style={style} />}
          {show(5) && <P.HashtagPanel post={post} setPost={setPost} style={style} />}
          {(show(4) || post.sections.length > 0) && <P.KeywordPanel post={post} setPost={setPost} style={style} />}
          {(show(4) || post.sections.length > 0) && <P.CountPanel post={post} style={style} />}
          {show(0) && post.research && <P.SourcesPanel post={post} />}
          {(show(1) || generated) && <P.ConfirmPanel post={post} style={style} />}

          {(generated || (stepwise && step >= 4)) && (
            <Card title="📤 내보내기" id="export">
              <div className="col">
                <label className="row small">
                  <input type="checkbox" checked={settings.photoMarkersInCopy} onChange={(e) => setSettings({ ...settings, photoMarkersInCopy: e.target.checked })} />
                  [사진 N~M 삽입] 안내도 같이 복사 (편집용)
                </label>
                <label className="row small">
                  <input type="checkbox" checked={settings.includeTitleInCopy} onChange={(e) => setSettings({ ...settings, includeTitleInCopy: e.target.checked })} />
                  제목도 같이 복사 (네이버는 제목 칸이 따로 있어서 기본은 제외)
                </label>
                {sponsor && <div className="small">협찬 표기 포함: “{sponsor}”</div>}
                <div className="row">
                  <CopyButton className="btn primary big" text={fullText} label="전체 복사 (네이버 블로그용)" />
                  <button className="btn" onClick={() => downloadText(fileName, `${post.title}\n\n${fullText()}`)}>
                    💾 텍스트 파일로 내보내기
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
          )}
          {(generated || (stepwise && step >= 4)) && <NaverPublish post={post} setPost={setPost} />}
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
        <div className="preview-col">
          <div className="preview-align">
            <span className="small">본문 정렬</span>
            {['center', 'left'].map((a) => (
              <button key={a} className={`btn sm ${(settings.previewAlign || 'center') === a ? 'soft' : ''}`} onClick={() => setSettings({ ...settings, previewAlign: a })}>
                {a === 'center' ? '가운데' : '왼쪽'}
              </button>
            ))}
          </div>
          <PhonePreview post={post} style={style} align={settings.previewAlign || 'center'} />
        </div>
      </div>
    </div>
  );
}

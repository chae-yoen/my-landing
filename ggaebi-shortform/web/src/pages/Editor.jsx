import React, { useEffect, useRef, useState } from 'react';
import { api, waitJob } from '../api.js';
import { useApp, go } from '../App.jsx';
import { JobProgress, useJob, Badge, DataSourceTag, useDebounced } from '../components/common.jsx';
import { BlogInput, OptionsPanel } from './NewVideo.jsx';
import BlogAnalysis from '../components/BlogAnalysis.jsx';
import MediaGrid from '../components/MediaGrid.jsx';
import Storyboard, { ConceptPanel, HookPicker } from '../components/Storyboard.jsx';
import CaptionList from '../components/CaptionList.jsx';
import MusicPanel from '../components/MusicPanel.jsx';
import Timeline from '../components/Timeline.jsx';
import Inspector from '../components/Inspector.jsx';
import Player from '../player/Player.jsx';
import RenderPanel from '../components/RenderPanel.jsx';
import CapcutExport from '../components/CapcutExport.jsx';
import Posts from '../components/Posts.jsx';
import CoverMaker from '../components/CoverMaker.jsx';
import HookCoverPicker from '../components/HookCoverPicker.jsx';
import NarrationPanel from '../components/NarrationPanel.jsx';
import DurationModal from '../components/DurationModal.jsx';
import { watchIfAllowed } from '../push.js';
import { layoutScenes, narrNeedsAudio } from '@shared/timeline.js';

export const TABS = [
  { id: 'blog', n: 1, label: '블로그 분석' },
  { id: 'media', n: 2, label: '사진 분석' },
  { id: 'concept', n: 3, label: '영상 콘셉트' },
  { id: 'pick', n: null, label: '⭐ 후킹·썸네일' },
  { id: 'storyboard', n: 4, label: '스토리보드' },
  { id: 'captions', n: 5, label: '자막' },
  { id: 'music', n: 6, label: '배경음악' },
  { id: 'narration', n: null, label: '🎙️ 내레이션' },
  { id: 'edit', n: 7, label: '영상 편집' },
  { id: 'preview', n: 8, label: '미리보기' },
  { id: 'render', n: 9, label: '최종 렌더링' },
  { id: 'export', n: 10, label: '캡컷 내보내기' },
  { id: 'posts', n: null, label: '게시글' },
  { id: 'cover', n: null, label: '커버·엔딩' },
];

export default function Editor({ id, tab }) {
  const { catalog, music, toast, sfxList, status: appStatus } = useApp();
  const [project, setProject] = useState(null);
  const [tl, setTl] = useState(null);
  const [error, setError] = useState(null);
  const [selection, setSelection] = useState(null); // {type:'scene'|'caption'|'text'|'sfx'|'music'|'narration'|'transition'|'global', id}
  const [time, setTime] = useState(0);
  const [saveState, setSaveState] = useState('saved');
  const [durOpen, setDurOpen] = useState(false);
  const hist = useRef({ past: [], future: [] });
  const playerRef = useRef(null);
  const { job, run, cancel } = useJob();
  const current = tab === 'result' ? 'render' : tab || (project?.timeline ? 'edit' : 'blog');

  const load = async () => {
    try {
      const p = await api.get(`/api/projects/${id}`);
      setProject(p);
      setTl(p.timeline);
    } catch (e) { setError(e.message); }
  };
  useEffect(() => { load(); }, [id]); // eslint-disable-line

  const save = useDebounced(async (next) => {
    try {
      await api.put(`/api/projects/${id}/timeline`, { timeline: next });
      setSaveState('saved');
    } catch (e) {
      setSaveState('error');
      toast(`자동 저장 실패: ${e.message}`, 'err');
    }
  }, 700);

  /** 타임라인 수정 (실행 취소 기록 + 자동 저장) */
  const updateTl = (fn, { history = true } = {}) => {
    setTl((prev) => {
      const draft = JSON.parse(JSON.stringify(prev));
      const out = (typeof fn === 'function' ? fn(draft) : fn) || draft;
      out.total = +out.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
      if (history) {
        hist.current.past.push(prev);
        if (hist.current.past.length > 80) hist.current.past.shift();
        hist.current.future = [];
      }
      setSaveState('saving');
      save(out);
      return out;
    });
  };
  const undo = () => {
    const prev = hist.current.past.pop();
    if (!prev) return;
    hist.current.future.push(tl);
    setTl(prev);
    setSaveState('saving');
    save(prev);
  };
  const redo = () => {
    const next = hist.current.future.pop();
    if (!next) return;
    hist.current.past.push(tl);
    setTl(next);
    setSaveState('saving');
    save(next);
  };
  useEffect(() => {
    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
      if (e.code === 'Space' && playerRef.current) { e.preventDefault(); /* 재생 토글 */ const p = playerRef.current; p.isPlaying() ? p.pause() : p.play(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // 다른 앱으로 넘어가거나 화면이 꺼지기 직전: 저장 안 된 편집을 바로 저장하고, 기다리던 내레이션 다시 만들기도 바로 시작
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState !== 'hidden') return;
      save.flush();
      regen.current.fire?.();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    return () => { document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', onHide); };
  });

  // 앱을 다시 열었거나 돌아왔을 때: 이 프로젝트에서 서버가 하고 있는 작업(기획·분석·내레이션·내보내기 등)이 있으면 진행 상황을 이어서 보여줌
  // (렌더링은 렌더링 화면이 직접 이어 받아요)
  const attachRunning = async () => {
    if (job?.status === 'running') return;
    const jobs = await api.get(`/api/projects/${id}/jobs`).catch(() => []);
    const j = jobs.filter((x) => x.status === 'running' && x.type !== 'render').sort((a, b) => b.startedAt - a.startedAt)[0];
    if (!j) return;
    try {
      await run(Promise.resolve(j));
      await load();
      toast(`'${j.label}' 작업이 끝났어요 🎉`);
    } catch (e) { if (!e.cancelled) toast(e.message, 'err'); }
  };
  useEffect(() => {
    attachRunning();
    const onVis = () => { if (document.visibilityState === 'visible') attachRunning(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [id, job?.status]); // eslint-disable-line

  // 알림을 이미 허용했으면, 이 프로젝트의 오래 걸리는 작업이 끝날 때도 알림이 오도록 등록 (허용 창은 띄우지 않음)
  useEffect(() => { watchIfAllowed(id); }, [id]);

  const setProjectAndTl = (p) => { setProject(p); if (p.timeline) setTl(p.timeline); };

  // 내레이션 문장의 속도·길이를 바꾸면(문장 속도 슬라이더, 타임라인에서 길이 끌기) 잠시 뒤 그 문장 음성만 자동으로 다시 만든다
  const regen = useRef({ busy: false, timer: null });
  const ttsReady = !!appStatus?.ai?.tts;
  useEffect(() => {
    if (!tl?.narration?.enabled || !ttsReady || regen.current.busy) return undefined;
    const todo = (tl.narration.segments || []).filter((s) => s.autoRegen && narrNeedsAudio(tl.narration, s));
    if (!todo.length) return undefined;
    clearTimeout(regen.current.timer);
    const work = async () => {
      regen.current.busy = true;
      const sent = Object.fromEntries(todo.map((s) => [s.id, { speed: s.speed, targetDuration: s.targetDuration, text: s.text }]));
      try {
        await api.put(`/api/projects/${id}/timeline`, { timeline: tl });
        const j = await api.post(`/api/projects/${id}/narration/generate`, { segmentIds: todo.map((s) => s.id) });
        const done = await waitJob(j.id);
        const p = await api.get(`/api/projects/${id}`);
        if (done?.result?.retimed) {
          // 문장이 겹쳐서 서버가 장면 길이를 늘렸으면 새 타임라인을 그대로 받음
          updateTl(() => p.timeline, { history: false });
          toast(`내레이션이 겹치지 않게 영상 길이를 ${done.result.before.toFixed(1)}초 → ${done.result.after.toFixed(1)}초로 맞췄어요`);
          return;
        }
        const fresh = Object.fromEntries(p.timeline.narration.segments.map((s) => [s.id, s]));
        updateTl((x) => {
          for (const s of x.narration?.segments || []) {
            const f = fresh[s.id];
            if (!f || !sent[s.id]) continue;
            const same = s.speed === sent[s.id].speed && s.targetDuration === sent[s.id].targetDuration && s.text === sent[s.id].text;
            const { file, duration, rate, tempo, rateUsed, fitUsed, tooLong, fitShort, voiceUsed, textUsed, speed } = f;
            Object.assign(s, { file, duration, rate, tempo, rateUsed, fitUsed, tooLong, fitShort, voiceUsed, textUsed });
            if (same) { s.speed = speed; s.autoRegen = false; } // 그 사이 또 바꿨으면 다시 만들기 대상으로 남겨둠
          }
        }, { history: false });
      } catch (e) {
        toast(`내레이션 다시 만들기 실패: ${e.message}`, 'err');
        updateTl((x) => { for (const s of x.narration?.segments || []) if (sent[s.id]) s.autoRegen = false; }, { history: false });
      } finally { regen.current.busy = false; }
    };
    // 다른 앱으로 넘어가면 기다리지 않고 바로 시작 (서버가 음성을 만드는 동안 앱을 떠나 있어도 돼요)
    const fire = () => { clearTimeout(regen.current.timer); if (regen.current.fire === fire) regen.current.fire = null; work(); };
    regen.current.fire = fire;
    regen.current.timer = setTimeout(fire, 1200);
    return () => { clearTimeout(regen.current.timer); if (regen.current.fire === fire) regen.current.fire = null; };
  }, [tl, ttsReady]); // eslint-disable-line

  const runPlan = async (opts = {}) => {
    try {
      await run(api.post(`/api/projects/${id}/plan`, opts));
      hist.current = { past: [], future: [] };
      await load();
      toast('스토리보드와 편집 타임라인을 만들었어요');
    } catch (e) { if (!e.cancelled) toast(e.message, 'err'); }
  };

  const approve = async (tabId) => {
    const idx = TABS.findIndex((t) => t.id === tabId);
    const np = await api.patch(`/api/projects/${id}`, { approveStep: tabId });
    setProject((p) => ({ ...p, steps: np.steps, status: np.status }));
    const next = TABS[idx + 1];
    if (tabId === 'media' && !project.timeline) await runPlan();
    if (next) go(`p/${id}/${next.id}`);
  };

  if (error) return <div className="page"><div className="alert err">{error}</div></div>;
  if (!project) return <div className="page"><p className="muted">불러오는 중…</p></div>;

  const needPlan = !tl && !['blog', 'media', 'posts', 'cover'].includes(current);
  const tracks = music?.tracks || [];
  const editorProps = { project, tl, updateTl, selection, setSelection, catalog, tracks, sfxList, time, seek: (t) => playerRef.current?.seek(t), toast, reload: load, setProject: setProjectAndTl, openDuration: () => setDurOpen(true) };

  return (
    <div className="page editor-page">
      <div className="editor-head">
        <div className="grow">
          <input className="title-input" value={project.title || ''} placeholder="프로젝트 이름" onChange={(e) => setProject({ ...project, title: e.target.value })} onBlur={(e) => api.patch(`/api/projects/${id}`, { title: e.target.value })} />
          <div className="row gap-s small muted wrap">
            <Badge kind="neutral">{catalog?.statuses?.[project.status] || project.status}</Badge>
            <span>{project.mode === 'step' ? '🪜 단계별 제작' : '⚡ 원클릭 제작'}</span>
            {tl && <span>· {tl.total.toFixed(1)}초 · 장면 {tl.scenes.length}개 <button className="btn tiny" onClick={() => setDurOpen(true)} title="영상 전체 길이 바꾸기">⏱️ 길이 바꾸기</button></span>}
            <span>· {saveState === 'saving' ? '저장 중…' : saveState === 'error' ? '⚠️ 저장 실패' : '✓ 자동 저장됨'}</span>
            <select className="small" value={project.status} onChange={async (e) => setProject(await api.patch(`/api/projects/${id}`, { status: e.target.value }))}>
              {Object.entries(catalog?.statuses || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
        </div>
        {tl && (
          <div className="row gap-xs">
            <button className="btn small" onClick={undo} disabled={!hist.current.past.length} title="실행 취소 (Ctrl+Z)">↶ 실행 취소</button>
            <button className="btn small" onClick={redo} disabled={!hist.current.future.length} title="다시 실행 (Ctrl+Shift+Z)">↷ 다시 실행</button>
          </div>
        )}
      </div>

      <div className="stepper">
        {TABS.map((t) => (
          <a key={t.id} href={`#/p/${id}/${t.id}`} className={`step ${current === t.id ? 'active' : ''} ${project.steps?.approved?.[t.id] ? 'approved' : ''}`}>
            {t.n && <span className="step-n">{project.steps?.approved?.[t.id] ? '✓' : t.n}</span>}{t.label}
          </a>
        ))}
      </div>

      <JobProgress job={job} onCancel={cancel} />
      <DurationModal open={durOpen} onClose={() => setDurOpen(false)} project={project} tl={tl} updateTl={updateTl} runPlan={runPlan} toast={toast} />

      {current === 'blog' && (
        <>
          <BlogInput project={project} onProject={setProjectAndTl} compact />
          <BlogAnalysis project={project} setProject={setProjectAndTl} toast={toast} run={run} />
        </>
      )}
      {current === 'media' && (
        <MediaStep project={project} setProject={setProjectAndTl} run={run} toast={toast} reload={load} />
      )}
      {needPlan && (
        <div className="card center-card">
          <p>아직 영상 기획이 없어요. 블로그 분석과 사진 분석 결과로 콘셉트·후킹 문구·스토리보드·자막을 만들어요.</p>
          <OptionsPanel settings={project.settings} onChange={async (s) => setProject(await api.patch(`/api/projects/${id}`, { settings: s }))} catalog={catalog} status={null} />
          <button className="btn primary big" disabled={!project.blogRaw || !project.media.length} onClick={() => runPlan()}>🧠 영상 기획 만들기</button>
          {(!project.blogRaw || !project.media.length) && <p className="hint">가게 정보(블로그 URL 또는 가게 이름으로 찾기)와 사진이 필요해요.</p>}
        </div>
      )}
      {tl && current === 'concept' && <ConceptPanel {...editorProps} runPlan={runPlan} />}
      {tl && current === 'pick' && <HookCoverPicker {...editorProps} />}
      {tl && current === 'storyboard' && <><HookPicker {...editorProps} /><Storyboard {...editorProps} /></>}
      {tl && current === 'captions' && <CaptionList {...editorProps} />}
      {tl && current === 'music' && <MusicPanel {...editorProps} />}
      {tl && current === 'narration' && (
        <div className="pick-layout">
          <div className="pick-player"><Player ref={playerRef} project={project} timeline={tl} catalog={catalog} tracks={tracks} sfxList={sfxList} onTime={setTime} compact /></div>
          <NarrationPanel {...editorProps} />
        </div>
      )}
      {tl && (current === 'edit' || current === 'preview') && (
        <div className={`edit-layout ${current === 'preview' ? 'preview-mode' : ''}`}>
          <div className="edit-player">
            <Player ref={playerRef} project={project} timeline={tl} catalog={catalog} tracks={tracks} sfxList={sfxList} onTime={setTime} />
          </div>
          {current === 'edit' && (
            <div className="edit-inspector">
              <Inspector {...editorProps} />
            </div>
          )}
          {current === 'edit' && (
            <div className="edit-timeline">
              <Timeline {...editorProps} />
            </div>
          )}
          {current === 'preview' && (
            <div className="card">
              <h3>미리보기 확인 포인트</h3>
              <ul className="small">
                <li>미리보기는 렌더링과 같은 장면 길이·움직임·전환·자막 위치 계산을 사용해요.</li>
                <li>색감 보정은 브라우저 근사치예요. 정확한 결과는 [영상 편집 → 전체 설정 → 색감 비교]의 정지 화면이나 렌더링 결과로 확인하세요.</li>
                <li>'안전영역'을 켜면 플랫폼 버튼·설명 영역에 자막이 가려지는지 확인할 수 있어요.</li>
              </ul>
            </div>
          )}
        </div>
      )}
      {tl && current === 'render' && <RenderPanel {...editorProps} run={run} result={tab === 'result'} />}
      {tl && current === 'export' && <CapcutExport {...editorProps} run={run} />}
      {current === 'posts' && <Posts {...editorProps} />}
      {current === 'cover' && <CoverMaker {...editorProps} />}

      {project.mode === 'step' && TABS.find((t) => t.id === current)?.n && (tl || ['blog', 'media'].includes(current)) && (
        <div className="approve-bar">
          <span className="small muted">이 단계 내용을 확인하고 수정했다면 승인하고 다음 단계로 넘어가세요.</span>
          <button className="btn primary" onClick={() => approve(current)}>✓ 승인하고 다음 단계</button>
        </div>
      )}
    </div>
  );
}

function MediaStep({ project, setProject, run, toast, reload }) {
  const cats = categoriesFor(project.blog?.category);
  const analyze = async () => {
    try {
      await run(api.post(`/api/projects/${project.id}/analyze/media`));
      await reload();
      toast('사진 분석을 마쳤어요');
    } catch (e) { toast(e.message, 'err'); }
  };
  const unused = project.timeline ? project.media.filter((m) => !m.used) : [];
  return (
    <section className="card">
      <div className="row space-between wrap gap-s">
        <h2>사진·동영상 분석 <DataSourceTag by={project.steps?.media?.by} /></h2>
        <button className="btn primary" onClick={analyze}>{project.steps?.media ? '다시 분석' : '사진 분석 시작'}</button>
      </div>
      {project.steps?.media?.reason && <div className="alert small">AI 사진 분석 미사용: {project.steps.media.reason}. 선명도·밝기·중복·흔들림·피사체 위치는 이 PC에서 분석했고, 분류는 규칙 기반 추정(정확도 낮음)이에요. 분류를 직접 고쳐 주세요.</div>}
      <p className="small muted">분류를 바꾸거나 '영상에서 제외'를 누르면 다음 기획에 반영돼요. {project.timeline && `사용 안 한 사진 ${unused.length}개는 [영상 편집]에서 장면에 추가하거나 사진을 교체할 수 있어요.`}</p>
      <MediaGrid project={project} onProject={setProject} categories={cats} showCategory showUsage={!!project.timeline} />
    </section>
  );
}

const CATS = {
  restaurant: ['매장 외관', '간판', '입구', '인테리어', '테이블 및 좌석', '프라이빗 룸', '메뉴판', '기본 상차림', '메인 메뉴', '사이드 메뉴', '음식 클로즈업', '조리 과정', '음료', '디저트', '기타 시설'],
  cafe: ['카페 외관', '간판·입구', '인테리어', '좌석·창가 뷰', '메뉴판', '시그니처 음료', '커피', '디저트', '베이커리', '음료 클로즈업', '소품·포토존', '기타'],
  hotel: ['호텔 외관', '로비', '객실 전경', '침구·침대', '욕실·어메니티', '창밖 뷰', '수영장·부대시설', '조식·다이닝', '라운지·바', '기타'],
  travel: ['랜드마크·풍경', '거리·골목', '액티비티', '현지 음식', '숙소', '이동·교통', '야경', '기타'],
  product: ['패키지·박스', '제품 전체', '디테일 클로즈업', '사용 장면', '구성품', '착용·적용 샷', '비교 사진', '기타'],
};
export function categoriesFor(c) {
  return CATS[c] || CATS.restaurant;
}

export function sceneStarts(tl) {
  return layoutScenes(tl.scenes);
}

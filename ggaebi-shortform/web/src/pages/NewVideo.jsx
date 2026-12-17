import React, { useEffect, useState } from 'react';
import { api, upload } from '../api.js';
import { useApp, go } from '../App.jsx';
import MediaGrid, { ACCEPT_MEDIA, uploadMedia, uploadText, uploadProgress } from '../components/MediaGrid.jsx';
import { pendingBackgroundUploads, watchBackgroundUploads } from '../upload.js';
import { pushSupported, enablePush, watchProjectPush, isIos, isStandalone, canAskPush, getNotifyPref, setNotifyPref as saveNotifyPref } from '../push.js';
import { Dropzone, JobProgress, useJob, Badge } from '../components/common.jsx';
import VoicePicker from '../components/VoicePicker.jsx';

const DURATIONS = [
  { v: 15, l: '15초' }, { v: 20, l: '20초' }, { v: 30, l: '30초' }, { v: 45, l: '45초' }, { v: 60, l: '60초' }, { v: 'custom', l: '직접 설정' }, { v: 'auto', l: 'AI 자동 추천' },
];

export function BlogInput({ project, onProject, compact }) {
  const { toast, status } = useApp();
  const [url, setUrl] = useState(project?.source?.url || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [alt, setAlt] = useState(null); // 'text' | 'shot' | 'file'
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [src, setSrc] = useState(['place', 'product'].includes(project?.source?.type) ? project.source.type : 'url');
  const [place, setPlace] = useState({ name: project?.source?.type === 'place' ? project.source.name || '' : '', location: project?.source?.location || '', notes: project?.blogRaw?.kind === 'place' ? project.blogRaw.userNotes || '' : '', voiceMode: project?.blogRaw?.voiceMode || 'first' });
  const [product, setProduct] = useState({ name: project?.source?.type === 'product' ? project.source.name || '' : '', detail: project?.source?.detail || '', notes: project?.blogRaw?.kind === 'product' ? project.blogRaw.userNotes || '' : '' });
  const setVoiceMode = async (voiceMode) => {
    setPlace({ ...place, voiceMode });
    if (project?.blogRaw?.kind === 'place' || project?.blogRaw?.kind === 'product') {
      try {
        onProject(await api.put(`/api/projects/${project.id}/place-voice`, { voiceMode }));
        toast(project.timeline ? '말투를 바꿨어요. 이미 만든 기획은 기획 다시 만들기를 해야 바뀌어요' : '말투를 바꿨어요');
      } catch (e) { toast(e.message, 'err'); }
    }
  };
  const VoiceModePick = ({ kind }) => (
    <div className="chips voice-mode">
      <span className="small muted">자막·나레이션 말투</span>
      <button className={`btn chip ${place.voiceMode !== 'relay' ? 'on' : ''}`} onClick={() => setVoiceMode('first')}>{kind === 'product' ? '🙋 내가 직접 써 본 말투' : '🙋 내가 직접 다녀온 말투'}</button>
      <button className={`btn chip ${place.voiceMode === 'relay' ? 'on' : ''}`} onClick={() => setVoiceMode('relay')}>💬 후기 전하는 말투</button>
    </div>
  );
  const { job: placeJob, run: runPlaceJob, clear: clearPlaceJob } = useJob();

  const ensure = async () => project || onProject(await api.post('/api/projects', {}), true);

  // 앱을 다시 열었을 때 가게·제품 정보 찾기가 아직 진행 중이면 이어서 보여줌
  useEffect(() => {
    if (!project?.id || placeJob?.status === 'running') return undefined;
    let off = false;
    api.get(`/api/projects/${project.id}/jobs`).then(async (jobs) => {
      const j = jobs.filter((x) => x.type === 'research' && x.status === 'running').sort((a, b) => b.startedAt - a.startedAt)[0];
      if (!j || off) return;
      setBusy(true);
      try {
        await runPlaceJob(Promise.resolve(j));
        onProject(await api.get(`/api/projects/${project.id}`));
        clearPlaceJob();
        toast('정보 찾기가 끝났어요! 아래에서 찾은 내용을 확인해 주세요');
      } catch (e) { if (!e.cancelled) toast(e.message, 'err'); } finally { setBusy(false); }
    }).catch(() => {});
    return () => { off = true; };
  }, [project?.id]); // eslint-disable-line

  const findPlace = async (kind = 'place') => {
    setBusy(true);
    setErr(null);
    try {
      const p = await ensure();
      const body = kind === 'product' ? { ...product, voiceMode: place.voiceMode } : place;
      await runPlaceJob(api.post(`/api/projects/${p.id}/blog/${kind}`, body));
      onProject(await api.get(`/api/projects/${p.id}`));
      clearPlaceJob();
      toast(kind === 'product' ? '제품 정보를 찾았어요! 아래에서 찾은 내용을 확인해 주세요' : '가게 정보를 찾았어요! 아래에서 찾은 내용을 확인해 주세요');
    } catch (e) {
      if (!e.cancelled) toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const fetchUrl = async () => {
    setBusy(true);
    setErr(null);
    try {
      const p = await ensure();
      const np = await api.post(`/api/projects/${p.id}/blog/url`, { url });
      onProject(np);
      toast('블로그 본문을 불러왔어요');
    } catch (e) {
      setErr(e);
      setAlt('text');
    } finally {
      setBusy(false);
    }
  };
  const sendText = async () => {
    setBusy(true);
    try {
      const p = await ensure();
      onProject(await api.post(`/api/projects/${p.id}/blog/text`, { text, title, url }));
      setErr(null);
      toast('붙여넣은 본문을 저장했어요');
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const sendFiles = async (files, kind) => {
    setBusy(true);
    try {
      const p = await ensure();
      const np = kind === 'shot'
        ? await upload(`/api/projects/${p.id}/blog/screenshots`, files)
        : await upload(`/api/projects/${p.id}/blog/file`, files.slice(0, 1), {}, null, 'file');
      onProject(np);
      setErr(null);
      toast(kind === 'shot' ? '스크린샷에서 본문을 읽었어요' : '파일에서 본문을 읽었어요');
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };

  const raw = project?.blogRaw;
  const research = raw?.kind === 'place' || raw?.kind === 'product' ? raw.research : null;
  const isProduct = raw?.kind === 'product';
  const CONF = { high: ['ok', '확신 높음'], medium: ['neutral', '확신 보통'], low: ['warn', '확신 낮음 — 꼭 확인해 주세요'], unknown: ['neutral', '확신도 모름'] };
  return (
    <section className="card">
      <h2>① 가게·제품 정보 <Badge kind="neutral">필수</Badge></h2>
      <div className="tabs small-tabs src-tabs">
        <button className={`tab ${src === 'url' ? 'active' : ''}`} onClick={() => setSrc('url')}>📝 네이버 블로그 URL</button>
        <button className={`tab ${src === 'place' ? 'active' : ''}`} onClick={() => setSrc('place')}>🔎 가게 이름으로 찾기</button>
        <button className={`tab ${src === 'product' ? 'active' : ''}`} onClick={() => setSrc('product')}>🛍️ 제품 이름으로 찾기</button>
      </div>
      {src === 'url' && (
        <div className="row gap-s wrap">
          <input className="grow" placeholder="https://blog.naver.com/아이디/글번호" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && url && fetchUrl()} />
          <button className="btn primary" disabled={!url || busy} onClick={fetchUrl}>{busy ? '불러오는 중…' : '블로그 분석'}</button>
        </div>
      )}
      {src === 'place' && (
        <div className="stack place-form">
          <p className="small muted">블로그 글이 없어도 돼요. 가게 이름이랑 위치만 넣으면 AI가 지도·공식 정보·후기를 인터넷에서 찾아서, 올린 사진·영상에 맞게 자막이랑 나레이션을 써요.</p>
          <div className="grid2">
            <label className="field">가게 이름 <input placeholder="예: 깨비네 파스타" value={place.name} onChange={(e) => setPlace({ ...place, name: e.target.value })} /></label>
            <label className="field">위치 <input placeholder="예: 서울 성수동 / 부산 해운대구 우동" value={place.location} onChange={(e) => setPlace({ ...place, location: e.target.value })} /></label>
          </div>
          <label className="field">내 메모 <span className="muted small">(선택)</span>
            <textarea rows={3} placeholder="내가 먹은 메뉴, 좋았던 점, 협찬 여부 등. 적은 내용이 자막·나레이션에 제일 먼저 들어가요" value={place.notes} onChange={(e) => setPlace({ ...place, notes: e.target.value })} />
          </label>
          {!research && <VoiceModePick kind="place" />}
          {!status?.ai?.claude && <div className="alert small">가게 찾기는 <b>Claude API 키</b>가 필요해요. <a href="#/settings">⚙️ 환경 설정</a>에서 넣어 주세요.</div>}
          <div className="row gap-s wrap">
            <button className="btn primary" disabled={place.name.trim().length < 2 || busy || !status?.ai?.claude} onClick={() => findPlace('place')}>{busy ? '찾는 중…' : '🔎 인터넷에서 찾기'}</button>
            <span className="small muted">1~2분 걸려요 · 예상 비용 약 $0.1~0.3 (검색 + AI)</span>
          </div>
          <JobProgress job={placeJob} />
        </div>
      )}
      {src === 'product' && (
        <div className="stack place-form">
          <p className="small muted">제품 이름만 넣으면 AI가 공식 정보·스펙·사용 후기를 인터넷에서 찾고, 올린 사진·영상에서 패키지·디테일·사용 장면을 알아봐서 제품 리뷰 숏폼으로 만들어요.</p>
          <div className="grid2">
            <label className="field">제품 이름 <input placeholder="예: 깨비 무선 이어폰 2" value={product.name} onChange={(e) => setProduct({ ...product, name: e.target.value })} /></label>
            <label className="field">모델·옵션·구매처 (선택) <input placeholder="예: 화이트 / 256GB / 공식몰에서 구매" value={product.detail} onChange={(e) => setProduct({ ...product, detail: e.target.value })} /></label>
          </div>
          <label className="field">내 사용 후기 메모 <span className="muted small">(선택이지만 추천!)</span>
            <textarea rows={3} placeholder="써 보니 좋았던 점·아쉬운 점, 얼마나 썼는지, 내돈내산/협찬 여부 등. 적은 내용이 자막·나레이션에 제일 먼저 들어가요" value={product.notes} onChange={(e) => setProduct({ ...product, notes: e.target.value })} />
          </label>
          {!research && <VoiceModePick kind="product" />}
          {!status?.ai?.claude && <div className="alert small">제품 찾기는 <b>Claude API 키</b>가 필요해요. <a href="#/settings">⚙️ 환경 설정</a>에서 넣어 주세요.</div>}
          <div className="row gap-s wrap">
            <button className="btn primary" disabled={product.name.trim().length < 2 || busy || !status?.ai?.claude} onClick={() => findPlace('product')}>{busy ? '찾는 중…' : '🛍️ 인터넷에서 찾기'}</button>
            <span className="small muted">1~2분 걸려요 · 예상 비용 약 $0.1~0.3 (검색 + AI)</span>
          </div>
          <p className="small muted">💡 사진 팁: 패키지 → 제품 전체 → 디테일(버튼·포트·텍스처) → 손에 든 모습·사용 장면 순으로 찍으면 영상이 훨씬 자연스러워요. 모델명이 보이는 박스 사진이 있으면 더 정확해요.</p>
          <JobProgress job={placeJob} />
        </div>
      )}
      {err && (
        <div className="alert err">
          <b>URL 분석에 실패했어요.</b> {err.message}
          {err.detail && Array.isArray(err.detail) && <details><summary className="small">자세한 원인</summary><ul className="small">{err.detail.map((d) => <li key={d}>{d}</li>)}</ul></details>}
          <div className="small">아래 대체 방법 중 하나로 본문을 넣어 주세요. (임의로 내용을 만들어내지 않아요)</div>
        </div>
      )}
      {research && (
        <div className={`alert ${research.found?.confidence === 'low' ? 'warn' : 'ok'} research-card`}>
          <div className="row space-between wrap gap-s">
            <b>✓ 인터넷에서 찾은 {isProduct ? '제품' : '가게'}: {research.found?.name || raw.title}</b>
            <Badge kind={(CONF[research.found?.confidence] || CONF.unknown)[0]}>{(CONF[research.found?.confidence] || CONF.unknown)[1]}</Badge>
          </div>
          {!isProduct && research.found?.address && <div>📍 {research.found.address}</div>}
          {isProduct && (research.found?.brand || research.found?.category) && <div>🏷️ {[research.found.brand, research.found.category].filter(Boolean).join(' · ')}</div>}
          {research.found?.confidenceNote && <div className="small muted">{research.found.confidenceNote}</div>}
          {research.found?.confidence === 'low' && (isProduct
            ? <div className="small"><b>다른 모델일 수도 있어요.</b> 모델명·옵션을 더 자세히(박스에 적힌 대로) 넣고 다시 찾거나, 아래 '본문 직접 붙여넣기'로 고쳐 주세요.</div>
            : <div className="small"><b>다른 가게일 수도 있어요.</b> 위치를 더 자세히(동·도로명) 넣고 다시 찾거나, 아래 '본문 직접 붙여넣기'로 고쳐 주세요.</div>)}
          <div className="small">인터넷 정보라 <b>{isProduct ? '가격·구성이 판매처마다 다를 수 있어요.' : '가격·영업시간이 바뀌었을 수 있어요.'}</b> {raw.voiceMode === 'relay' ? "남의 후기는 '~래요'처럼 전하는 말투로, 내 메모만 내 경험으로 써요." : `내가 직접 ${isProduct ? '써 본' : '다녀온'} 말투로 쓰니까, 내 경험이랑 다른 내용은 자막 편집에서 고쳐 주세요.`}</div>
          <VoiceModePick kind={raw.kind} />
          <details><summary className="small">찾은 내용 보기</summary><pre className="pre small">{raw.text?.slice(0, 4000)}</pre></details>
          {research.sources?.length > 0 && (
            <details><summary className="small">출처 {research.sources.length}곳</summary>
              <ul className="small source-list">{research.sources.map((s) => <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer noopener">{s.title || s.url}</a>{s.age ? <span className="muted"> · {s.age}</span> : null}</li>)}</ul>
            </details>
          )}
        </div>
      )}
      {raw && !research && (
        <div className="alert ok">
          <b>✓ {project.source?.type === 'url' ? 'URL에서 불러온 실제 본문' : project.source?.type === 'screenshot' ? '스크린샷에서 읽은 본문' : project.source?.type === 'file' ? '파일에서 읽은 본문' : '직접 입력한 본문'}</b>
          <div>제목: {raw.title || '(없음)'} · 문단 {raw.paragraphs?.length || 0}개 · {raw.text?.length || 0}자{raw.places?.length ? ` · 지도: ${raw.places.map((x) => x.name).join(', ')}` : ''}</div>
          {!compact && <details><summary className="small">본문 미리보기</summary><pre className="pre small">{raw.text?.slice(0, 1500)}</pre></details>}
        </div>
      )}
      <div className="tabs small-tabs">
        <button className={`tab ${alt === 'text' ? 'active' : ''}`} onClick={() => setAlt(alt === 'text' ? null : 'text')}>본문 직접 붙여넣기</button>
        <button className={`tab ${alt === 'shot' ? 'active' : ''}`} onClick={() => setAlt(alt === 'shot' ? null : 'shot')}>스크린샷 업로드</button>
        <button className={`tab ${alt === 'file' ? 'active' : ''}`} onClick={() => setAlt(alt === 'file' ? null : 'file')}>PDF·텍스트 파일</button>
      </div>
      {alt === 'text' && (
        <div className="stack">
          <input placeholder="블로그 제목 (선택)" value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea rows={7} placeholder="네이버 블로그 글 본문을 복사해서 붙여넣어 주세요" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn" disabled={text.trim().length < 30 || busy} onClick={sendText}>본문 저장</button>
        </div>
      )}
      {alt === 'shot' && (
        <div>
          {!status?.ai?.claude && <div className="alert">스크린샷 글자 인식은 Claude API 키가 필요해요 (환경 설정). 키가 없으면 본문 붙여넣기를 이용해 주세요.</div>}
          <Dropzone accept="image/*" onFiles={(f) => sendFiles(f, 'shot')}><div className="dz-inner">📷 블로그 화면 캡처 이미지를 끌어다 놓기 (최대 12장)</div></Dropzone>
        </div>
      )}
      {alt === 'file' && <Dropzone accept=".pdf,.txt,.md" multiple={false} onFiles={(f) => sendFiles(f, 'file')}><div className="dz-inner">📄 PDF 또는 TXT 파일을 끌어다 놓기</div></Dropzone>}
    </section>
  );
}

export function OptionsPanel({ settings, onChange, catalog, status, hideDuration }) {
  const set = (k, v) => onChange({ ...settings, [k]: v });
  const [custom, setCustom] = useState(typeof settings.duration === 'number' && ![15, 20, 30, 45, 60].includes(settings.duration));
  return (
    <div className="options">
      <div className="opt">
        <div className="opt-label">업로드 플랫폼</div>
        <div className="chips">
          {Object.entries(catalog?.platforms || {}).map(([k, v]) => <button key={k} className={`btn chip ${settings.platform === k ? 'on' : ''}`} onClick={() => set('platform', k)}>{v}</button>)}
        </div>
      </div>
      {!hideDuration && <div className="opt">
        <div className="opt-label">영상 길이</div>
        <div className="chips">
          {DURATIONS.map((d) => (
            <button key={d.v} className={`btn chip ${(d.v === 'custom' ? custom : !custom && settings.duration === d.v) ? 'on' : ''}`}
              onClick={() => { if (d.v === 'custom') { setCustom(true); set('duration', 25); } else { setCustom(false); set('duration', d.v); } }}>{d.l}</button>
          ))}
          {custom && <input type="number" min={5} max={180} value={settings.duration} onChange={(e) => set('duration', Number(e.target.value))} style={{ width: 80 }} />}
        </div>
      </div>}
      <div className="opt">
        <div className="opt-label">영상 분위기</div>
        <div className="chips">{(catalog?.moods || []).map((m) => <button key={m} className={`btn chip ${settings.mood === m ? 'on' : ''}`} onClick={() => set('mood', m)}>{m}</button>)}</div>
      </div>
      <div className="opt">
        <div className="opt-label">영상 스타일</div>
        <div className="chips">
          <button className={`btn chip ${settings.style === 'auto' ? 'on' : ''}`} onClick={() => set('style', 'auto')}>⑧ AI 자동 추천</button>
          {(catalog?.videoStyles || []).map((s, i) => <button key={s.id} title={s.desc} className={`btn chip ${settings.style === s.id ? 'on' : ''}`} onClick={() => set('style', s.id)}>{'①②③④⑤⑥⑦'[i]} {s.label}</button>)}
        </div>
      </div>
      <div className="opt">
        <div className="opt-label">자막 스타일</div>
        <select value={settings.subtitleStyle || 'auto'} onChange={(e) => set('subtitleStyle', e.target.value)}>
          <option value="auto">영상 스타일에 맞게 자동</option>
          {(catalog?.subtitleStyles || []).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </div>
      <div className="opt row gap-m wrap">
        <label className="check" title="AI가 가장 눈에 띄는 사진과 후킹 문구를 골라 영상 맨 앞 약 1초에 커버를 넣어요. 플랫폼 썸네일로 쓰기 좋아요."><input type="checkbox" checked={settings.cover !== false} onChange={(e) => set('cover', e.target.checked)} /> 🖼️ 첫 장면에 후킹 커버 자동 넣기</label>
        <label className="check" title="영상 끝에 배경 + 끝맺는 멘트로 부드럽게 마무리해요"><input type="checkbox" checked={settings.outro !== false} onChange={(e) => set('outro', e.target.checked)} /> 🎬 마무리(엔딩) 장면 자동 넣기</label>
        {settings.outro !== false && (
          <select value={settings.outroBg || 'color'} onChange={(e) => set('outroBg', e.target.value)} title="엔딩 배경">
            <option value="color">엔딩 배경: 스타일 색상 (무료)</option>
            <option value="blur">엔딩 배경: 사진 블러 (무료)</option>
            <option value="ai" disabled={!status?.ai?.image}>엔딩 배경: AI 생성 이미지 (약 $0.04, Gemini 키 필요)</option>
          </select>
        )}
        <label className="check"><input type="checkbox" checked={settings.sfxEnabled !== false} onChange={(e) => set('sfxEnabled', e.target.checked)} /> 효과음 자동 삽입</label>
        <select value={settings.musicMode || 'fresh'} onChange={(e) => set('musicMode', e.target.value)} title="배경음악">
          <option value="fresh">🎼 배경음악: 이 영상만을 위한 새 곡 만들기 (매번 다른 곡)</option>
          <option value="library">🎵 배경음악: 라이브러리에서 고르기 (최근에 쓴 곡 빼고)</option>
        </select>
      </div>
      <div className="narration-box">
        <div className="row space-between wrap gap-s">
          <div className="opt-label">🎙️ AI 내레이션 (여성·남성 목소리)</div>
          <label className="switch"><input type="checkbox" checked={!!settings.narration} onChange={(e) => set('narration', e.target.checked)} /><span>{settings.narration ? '켜짐' : '꺼짐'}</span></label>
        </div>
        <p className="small muted">켜면 AI가 장면마다 말하듯 자연스러운 내레이션 대본을 쓰고, 고른 목소리로 읽어서 영상에 넣어요. 내레이션이 나올 때 배경음악은 자동으로 작아져요.</p>
        {settings.narration && !status?.ai?.tts && (
          <div className="alert small">
            내레이션 음성을 만들려면 <b>Google Cloud Text-to-Speech API 키</b>가 필요해요. <a href="#/settings">⚙️ 환경 설정</a> → 'Google Cloud Text-to-Speech' 칸에 키를 넣어 주세요. 키가 없으면 내레이션 없이 영상이 만들어져요.
          </div>
        )}
        {settings.narration && <VoicePicker value={settings.voice || 'natural-female'} onChange={(v) => set('voice', v)} catalog={catalog} compact />}
      </div>
    </div>
  );
}

// 만들던 프로젝트 기억: 휴대폰이 앱을 정리해서 다시 열려도 이어서 (업로드·제작 진행 상황 그대로)
const DRAFT = 'gg_draft_project';
const draft = {
  get: () => { try { return localStorage.getItem(DRAFT); } catch { return null; } },
  set: (id) => { try { localStorage.setItem(DRAFT, id); } catch { /* */ } },
  clear: () => { try { localStorage.removeItem(DRAFT); } catch { /* */ } },
};

export default function NewVideo() {
  const { catalog, status, toast, reloadStatus } = useApp();
  const [project, setProject] = useState(null);
  const [settings, setSettings] = useState(null);
  const [mode, setMode] = useState('oneclick');
  const [review, setReview] = useState(true);
  const [estimate, setEstimate] = useState(null);
  const [uploading, setUploading] = useState(null);
  const { job, run, cancel } = useJob();
  const canPush = canAskPush();
  const [notify, setNotify] = useState(getNotifyPref);
  const setNotifyPref = (v) => { setNotify(v); saveNotifyPref(v); };

  useEffect(() => {
    if (status && !settings) {
      setSettings({ platform: status.settings.defaultPlatform, duration: status.settings.defaultDuration, style: status.settings.defaultStyle, mood: '자동', subtitleStyle: status.settings.defaultSubtitleStyle, sfxEnabled: status.settings.sfxEnabled, cover: status.settings.autoCover !== false, outro: status.settings.autoOutro !== false, outroBg: status.settings.outroBg || 'color', musicMode: status.settings.musicMode || 'fresh', narration: status.settings.defaultNarration === true || (status.settings.defaultNarration !== false && !!status.ai?.tts), voice: status.settings.defaultVoice || 'natural-female' });
      setMode(status.settings.defaultMode || 'oneclick');
      setReview(status.settings.reviewHookCover !== false);
    }
  }, [status]); // eslint-disable-line

  const onProject = (p) => { setProject(p); if (p?.id) draft.set(p.id); return p; };
  const ensure = async () => project || onProject(await api.post('/api/projects', { ...settings, mode }));

  const finishOneclick = async (startPromise, pid) => {
    const done = await run(startPromise);
    reloadStatus();
    draft.clear();
    if (done?.result?.needsReview) {
      toast('기획 완료! 후킹 문구랑 썸네일을 골라 주세요 ⭐');
      go(`p/${pid}/pick`);
      return;
    }
    toast('영상이 완성됐어요! 🎉');
    go(`p/${pid}/result`);
  };

  // 앱을 다시 열었을 때: 만들던 프로젝트·올리던 사진·만드는 중인 영상을 그대로 이어서 보여줌
  useEffect(() => {
    if (!settings || project) return;
    const id = draft.get();
    if (!id) return;
    (async () => {
      let p;
      try { p = await api.get(`/api/projects/${id}`); } catch { draft.clear(); return; }
      const jobs = await api.get(`/api/projects/${id}/jobs`).catch(() => []);
      const oc = jobs.filter((j) => j.type === 'oneclick').sort((a, b) => b.startedAt - a.startedAt)[0];
      if (oc?.status === 'done' || (!oc && (p.status === 'done' || p.status === 'review'))) {
        draft.clear();
        const review = oc ? oc.result?.needsReview : p.status === 'review';
        toast(review ? '기획이 끝나 있어요! 후킹 문구랑 썸네일을 골라 주세요 ⭐' : '영상이 완성돼 있어요! 🎉');
        go(`p/${id}/${review ? 'pick' : 'result'}`);
        return;
      }
      setProject(p);
      if (p.settings) setSettings((s) => ({ ...s, ...p.settings }));
      if (p.mode) setMode(p.mode);
      if (oc?.status === 'running') finishOneclick(Promise.resolve(oc), id).catch((e) => { if (!e.cancelled) toast(e.message, 'err'); });
      const left = await pendingBackgroundUploads(id);
      if (left.length) {
        setUploading({ pct: 0, text: '올리던 사진·영상을 이어서 올려요…' });
        try {
          const r = await watchBackgroundUploads(id, uploadProgress(setUploading));
          r.errors?.forEach((e) => toast(`${e.name}: ${e.error}`, 'err'));
          setProject(await api.get(`/api/projects/${id}`));
        } finally { setUploading(null); }
      }
    })();
  }, [!!settings]); // eslint-disable-line

  useEffect(() => {
    if (project && status?.ai?.claude) api.get(`/api/projects/${project.id}/estimate`).then(setEstimate).catch(() => {});
  }, [project?.media?.length, project?.blogRaw]); // eslint-disable-line

  const onFiles = async (files) => {
    setUploading(0);
    try {
      const p = await ensure();
      const res = await uploadMedia(p.id, files, setUploading);
      setProject(res.project);
      res.errors?.forEach((e) => toast(e.error, 'err'));
    } catch (e) { toast(e.message, 'err'); } finally { setUploading(null); }
  };

  const start = async () => {
    // 알림 허용 창은 버튼을 누른 바로 그 순간에 띄워야 해요 (아이폰)
    const subP = mode === 'oneclick' && canPush && notify ? enablePush().catch(() => null) : null;
    try {
      const p = await ensure();
      if (mode === 'step') { await api.patch(`/api/projects/${p.id}`, { settings, mode }); go(`p/${p.id}/blog`); return; }
      // 설정 저장과 시작을 한 요청으로 (중간에 다른 앱으로 가도 서버에서 시작되도록)
      const startP = api.post(`/api/projects/${p.id}/oneclick`, { reviewBeforeRender: review, waitUploads: uploading != null, settings, mode });
      if (subP) watchProjectPush(subP, p.id).then((ok) => ok && toast('🔔 다 되면 알림 보내 드릴게요. 다른 앱 써도 돼요!')).catch(() => {});
      await finishOneclick(startP, p.id);
    } catch (e) {
      if (!e.cancelled) toast(e.message, 'err');
    }
  };

  // 사진이 아직 올라가는 중이어도 시작 가능: 서버가 다 올라올 때까지 기다렸다가 이어서 만들어요
  const ready = project?.blogRaw && (project?.media?.length || uploading != null);
  return (
    <div className="page">
      <div className="hero">
        <h1>새 영상 만들기</h1>
        <p>블로그 URL과 직접 찍은 사진만 넣으면, 기획부터 자막·음악·렌더링까지 자동으로 만들어 드려요.</p>
      </div>
      {!status?.ffmpeg?.ok && status && <div className="alert err">영상 렌더러(FFmpeg)를 찾지 못했어요. README의 설치 안내를 확인해 주세요.</div>}
      {status && !status.ai.claude && (
        <div className="alert">
          <b>Claude API 미연결 상태예요.</b> 지금은 <b>규칙 기반</b>으로 블로그에서 문장을 골라 자막을 만들어요(사진 내용은 이해하지 못함). 더 자연스러운 기획·자막을 원하면 <a href="#/settings">환경 설정</a>에서 API 키를 입력하세요.
        </div>
      )}
      <BlogInput project={project} onProject={(p, created) => { setProject(p); return p; }} />

      <section className="card">
        <h2>② 직접 촬영한 사진·동영상 <Badge kind="neutral">필수</Badge></h2>
        {!project?.media?.length ? (
          <Dropzone onFiles={onFiles} accept={ACCEPT_MEDIA}>
            <div className="dz-inner big">
              {uploading != null ? uploadText(uploading, '업로드·분석 중…') : <>📸 사진·동영상을 여기로 끌어다 놓거나 클릭해서 선택<br /><span className="small muted">사진 JPG·PNG·WEBP·HEIC / 동영상 MP4·MOV·M4V·WEBM · 여러 개 한 번에 가능</span></>}
            </div>
          </Dropzone>
        ) : (
          <MediaGrid project={project} onProject={setProject} />
        )}
      </section>

      {settings && <DurationPicker settings={settings} onChange={setSettings} media={project?.media || []} />}

      {settings && (
        <section className="card">
          <h2>④ 영상 설정</h2>
          <OptionsPanel settings={settings} onChange={setSettings} catalog={catalog} status={status} hideDuration />
          <div className="opt">
            <div className="opt-label">제작 모드</div>
            <div className="chips">
              <button className={`btn chip ${mode === 'oneclick' ? 'on' : ''}`} onClick={() => setMode('oneclick')}>⚡ 원클릭 자동 제작</button>
              <button className={`btn chip ${mode === 'step' ? 'on' : ''}`} onClick={() => setMode('step')}>🪜 단계별 제작 (단계마다 확인·수정)</button>
            </div>
            {mode === 'oneclick' && <label className="check small" style={{ marginTop: 8 }}><input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} /> ⭐ 렌더링 전에 후킹 문구·썸네일을 내가 직접 고를게요</label>}
          </div>
        </section>
      )}

      <section className="card generate">
        {status?.ai?.claude && !status?.settings?.allowPhotoUpload && (
          <div className="alert small" style={{ textAlign: 'left' }}>
            <b>지금은 AI가 사진을 보지 못해요.</b> '사진 외부 전송 동의'가 꺼져 있으면 Claude가 사진 내용을 모른 채 자막을 써서 <b>사진과 안 맞는 자막</b>이 나올 수 있어요.{' '}
            <button className="btn tiny" onClick={async () => { if (!confirm('사진(줄인 사본)을 Claude로 보내 AI가 사진을 보고 자막을 맞추게 할까요?')) return; await api.put('/api/settings', { allowPhotoUpload: true }); reloadStatus(); toast('동의했어요. 이제 AI가 사진을 보고 자막을 써요'); }}>동의하고 AI가 사진 보게 하기</button>
          </div>
        )}
        {estimate?.available && (
          <div className="small muted">
            예상 AI 비용 약 ${estimate.totalUsd} ({status?.settings?.claudeModel}) · 사진 외부 전송: {estimate.photoConsent ? '동의함(사진도 Claude가 분석)' : '동의 안 함(사진은 이 PC에서만 분석)'}
          </div>
        )}
        <button className="btn primary huge" disabled={!ready || job?.status === 'running'} onClick={start}>
          {mode === 'step' ? '🪜 단계별 제작 시작' : '🎬 AI 영상 자동 생성'}
        </button>
        {!ready && <div className="hint">블로그 본문과 사진(또는 동영상)을 넣으면 버튼이 활성화돼요.</div>}
        {mode === 'oneclick' && canPush && <label className="check small"><input type="checkbox" checked={notify} onChange={(e) => setNotifyPref(e.target.checked)} /> 🔔 다 되면 휴대폰 알림 받기</label>}
        {mode === 'oneclick' && !pushSupported() && isIos() && !isStandalone() && <div className="hint">🔔 아이폰은 <b>홈 화면에 추가한 앱</b>으로 열면 완성 알림을 받을 수 있어요.</div>}
        {mode === 'oneclick' && <div className="hint">📱 만드는 동안 다른 앱을 써도 돼요. 영상은 서버에서 계속 만들어지고, 앱을 다시 열면 진행 상황이 그대로 보여요.{uploading != null ? ' 사진이 아직 올라가는 중이면 다 올라온 뒤에 이어서 만들어요.' : ''}</div>}
        <JobProgress job={job} onCancel={cancel} />
      </section>
    </div>
  );
}

/** ③ 영상 길이: 만들기 전에 전체 길이를 정함 (사진 수·내레이션에 맞춘 추천과 장면 속도 미리보기) */
export function DurationPicker({ settings, onChange, media }) {
  const { catalog } = useApp();
  const set = (v) => onChange({ ...settings, duration: v });
  const usable = media.filter((m) => !m.excluded && !m.flags?.exactDuplicateOf && !(m.flags?.similarGroup && !m.flags?.bestInGroup) && !m.flags?.blurry).length;
  const narr = !!settings.narration;
  const stylePace = catalog?.videoStyles?.find((v) => v.id === settings.style)?.avgScene;
  const pace = narr ? 2.6 : stylePace ? Math.max(1.3, Math.min(3, stylePace - 0.3)) : 2.2;
  const round5 = (x) => Math.round(x / 5) * 5;
  const rec = usable ? Math.max(narr ? 25 : 15, Math.min(60, round5(usable * pace + 3))) : narr ? 30 : 20;
  const auto = settings.duration === 'auto';
  const sec = auto ? rec : Number(settings.duration) || 30;
  // 커버(약 1초)·엔딩(약 2초)을 뺀 본편에 들어갈 장면 수와 장면 길이
  const body = Math.max(3, sec - (settings.cover !== false ? 1 : 0) - (settings.outro !== false ? 2 : 0));
  const minScene = narr ? 1.8 : 1.2;
  const scenes = usable ? Math.max(1, Math.min(usable, Math.floor(body / minScene), Math.round(body / pace) + 2)) : Math.round(body / pace);
  const per = body / Math.max(1, scenes);
  const speed = per < 1.4 ? ['빠름', 'warn'] : per < 2.2 ? ['보통', 'ok'] : per < 3.5 ? ['여유 있게', 'ok'] : ['느긋하게', 'ok'];
  return (
    <section className="card">
      <h2>③ ⏱ 영상 길이</h2>
      <p className="small muted">완성 영상 전체 길이예요(첫 화면 커버·마지막 엔딩 포함).{usable ? ` 지금 사진·영상 ${usable}장이면 ` : ' '}<b>{rec}초</b>를 추천해요{narr ? ' (내레이션이 다 들리는 속도 기준)' : ''}.</p>
      <div className="chips">
        {[15, 20, 30, 45, 60].map((v) => <button key={v} className={`btn chip ${!auto && Number(settings.duration) === v ? 'on' : ''}`} onClick={() => set(v)}>{v}초{v === rec ? ' ⭐' : ''}</button>)}
        <button className={`btn chip ${auto ? 'on' : ''}`} onClick={() => set('auto')}>🤖 AI가 알아서 ({rec}초쯤)</button>
      </div>
      <div className="duration-slider">
        <input type="range" min={10} max={120} step={1} value={sec} onChange={(e) => set(Number(e.target.value))} aria-label="영상 길이(초)" />
        <b>{sec}초</b>
      </div>
      <div className="small">
        → 장면 약 <b>{scenes}개</b>, 장면당 약 <b>{per.toFixed(1)}초</b> <span className={`badge ${speed[1]}`}>{speed[0]}</span>
        {usable > 0 && usable > scenes && <span className="muted"> · 사진 {usable}장 중 좋은 {scenes}장 정도를 골라 써요</span>}
      </div>
      {narr && sec < 25 && <div className="hint warn">🎙️ 내레이션을 켰는데 영상이 짧아요. 말이 다 들어가도록 25초 이상을 추천해요.</div>}
      {narr && <div className="hint">🎙️ 내레이션이 다 들리도록, 말이 길면 장면을 조금 늘려 영상이 몇 초 길어질 수 있어요(문장끼리 겹치거나 말을 빠르게 하지 않아요).</div>}
    </section>
  );
}

import React, { useEffect, useRef, useState } from 'react';
import { fileUrl, upload } from '../api.js';
import { ensureFonts, hexA } from '../player/renderer.js';
import { Slider, ColorInput, Modal } from './common.jsx';
import MediaGrid from './MediaGrid.jsx';
import { CoverDesignGallery } from './DesignGallery.jsx';
import { COVER_DESIGNS, coverDesignForStyle, applyCover, applyOutro, outroPalette } from '@shared/cover.js';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { Badge, DataSourceTag } from './common.jsx';

const W = 1080, H = 1920;

const DESIGNS = [
  { id: 'clean', label: '① 클린 하단형', font: 'pretendard-extrabold', pos: 0.74, color: '#FFFFFF', accent: '#FFE08A', size: 104 },
  { id: 'box', label: '② 감성 박스형', font: 'nanummyeongjo-bold', pos: 0.5, color: '#3B2F25', accent: '#8A6A44', size: 88 },
  { id: 'bold', label: '③ 트렌디 볼드형', font: 'blackhansans', pos: 0.3, color: '#FFE600', accent: '#FFFFFF', size: 120 },
];

function bestCover(project) {
  const used = new Set(project.timeline?.scenes?.map((s) => s.mediaId) || []);
  const pool = project.media.filter((m) => (used.size ? used.has(m.id) : true));
  return pool.slice().sort((a, b) => (b.ai?.hookScore ?? b.metrics?.hookScore ?? 0) - (a.ai?.hookScore ?? a.metrics?.hookScore ?? 0))[0];
}

function wrapText(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const t = line ? `${line} ${word}` : word;
      if (ctx.measureText(t).width > maxW && line) { out.push(line); line = word; } else line = t;
    }
    if (line) out.push(line);
  }
  return out.slice(0, 4);
}

export function drawCover(ctx, img, focus, d, fonts, safe) {
  ctx.clearRect(0, 0, W, H);
  if (img?.naturalWidth) {
    const sc = Math.max(W / img.naturalWidth, H / img.naturalHeight);
    const sw = W / sc, sh = H / sc;
    const sx = Math.max(0, Math.min(img.naturalWidth - sw, (focus?.x ?? 0.5) * img.naturalWidth - sw / 2));
    const sy = Math.max(0, Math.min(img.naturalHeight - sh, (focus?.y ?? 0.5) * img.naturalHeight - sh / 2));
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
  } else { ctx.fillStyle = '#ccc'; ctx.fillRect(0, 0, W, H); }
  const f = fonts[d.font] || Object.values(fonts)[0];
  const px = d.size * (f?.emRatio || 0.85);
  ctx.font = `${px}px "gg-${f?.id}", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lines = wrapText(ctx, d.title, W - 160);
  const lh = d.size * 1.25;
  const cy = d.pos * H;
  const top = cy - ((lines.length - 1) * lh) / 2;
  if (d.id === 'clean') {
    const g = ctx.createLinearGradient(0, cy - lh * 3, 0, H);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.6, 'rgba(0,0,0,0.55)');
    g.addColorStop(1, 'rgba(0,0,0,0.75)');
    ctx.fillStyle = g;
    ctx.fillRect(0, cy - lh * 3, W, H);
  }
  if (d.id === 'box') {
    const maxW = Math.max(...lines.map((l) => ctx.measureText(l).width));
    ctx.fillStyle = hexA('#FBF6EC', 0.9);
    ctx.fillRect(W / 2 - maxW / 2 - 60, top - lh / 2 - 50, maxW + 120, lines.length * lh + 100 + (d.sub ? 90 : 0));
  }
  lines.forEach((l, i) => {
    const y = top + i * lh;
    if (d.id === 'bold') { ctx.lineWidth = 14; ctx.strokeStyle = '#111'; ctx.lineJoin = 'round'; ctx.strokeText(l, W / 2, y); }
    if (d.id === 'clean') { ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 16; }
    ctx.fillStyle = d.color;
    ctx.fillText(l, W / 2, y);
    ctx.shadowBlur = 0;
  });
  if (d.sub) {
    const f2 = fonts['pretendard-bold'] || f;
    ctx.font = `${44 * (f2?.emRatio || 0.85)}px "gg-${f2?.id}", sans-serif`;
    const y = top + lines.length * lh + 10;
    if (d.id === 'bold') {
      const w = ctx.measureText(d.sub).width + 60;
      ctx.fillStyle = '#111'; ctx.fillRect(W / 2 - w / 2, y - 36, w, 72);
    }
    ctx.fillStyle = d.id === 'box' ? d.accent : d.accent;
    ctx.fillText(d.sub, W / 2, y);
  }
  if (safe) {
    ctx.save();
    // 인스타그램 프로필 그리드: 세로 영상의 중앙 3:4 (1080x1440)만 보임
    ctx.fillStyle = 'rgba(255,60,60,0.25)';
    ctx.fillRect(0, 0, W, 240); ctx.fillRect(0, H - 240, W, 240);
    ctx.setLineDash([16, 10]); ctx.lineWidth = 5; ctx.strokeStyle = '#ff5a5a';
    ctx.strokeRect(4, 240, W - 8, 1440);
    ctx.strokeStyle = '#4cc3ff';
    ctx.strokeRect(0, (H - W) / 2, W, W);
    ctx.font = '36px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillStyle = '#ff8a8a'; ctx.fillText('빨강: 인스타 프로필 그리드(3:4)에 보이는 영역', 24, 250);
    ctx.fillStyle = '#8fd8ff'; ctx.fillText('파랑: 1:1로 잘릴 때 보이는 영역 (목록형 썸네일 대비)', 24, (H - W) / 2 + 10);
    ctx.restore();
  }
}

/** 영상 첫 장면에 들어가는 커버(썸네일) — 타임라인의 커버 장면을 편집 */
function VideoCoverPanel({ project, tl, updateTl, catalog }) {
  const [pick, setPick] = useState(false);
  const c = tl.cover || { enabled: false };
  const media = project.media.find((m) => m.id === c.mediaId);
  const hooks = (project.plan?.hooks || []).map((h) => h.text).filter(Boolean);
  const regionShort = project.blog?.region ? String(project.blog.region).split(' ').slice(-1)[0] : null;
  const latest = (project.renders || []).find((r) => r.coverPng);
  const apply = (patch) => updateTl((x) => {
    const base = x.cover?.mediaId ? x.cover : {
      mediaId: bestCover(project)?.id, title: hooks[0] || project.blog?.placeName || '', sub: [project.blog?.placeName, regionShort].filter(Boolean).join(' · ') || null,
      design: coverDesignForStyle(x.styleId), duration: 1, reason: '후킹 점수가 가장 높은 사진이에요', by: 'rules',
    };
    x.cover = { ...base, ...patch };
    return applyCover(x, project.media.find((m) => m.id === x.cover.mediaId));
  });
  const design = COVER_DESIGNS[c.design] || COVER_DESIGNS.clean;
  return (
    <section className="card">
      <div className="row space-between wrap gap-s">
        <h2>🖼️ 영상 첫 장면 커버 (썸네일) {c.enabled && <DataSourceTag by={c.by} />}</h2>
        <label className="check"><input type="checkbox" checked={!!c.enabled} onChange={(e) => apply({ enabled: e.target.checked })} /> 커버 넣기</label>
      </div>
      <p className="small muted">영상 맨 앞 {c.enabled ? `${(c.duration || 1).toFixed(2)}초` : '약 1초'}에 커버가 들어가요. 릴스·쇼츠·클립에서 첫 화면을 썸네일로 고르면 그대로 커버가 돼요. 렌더링하면 커버 이미지(PNG/JPG)도 따로 만들어져요.</p>
      {c.enabled && media && (
        <div className="cover-pick-row">
          <div>
            <img className="cover-thumb" src={fileUrl(project.id, media.thumbFile)} alt="커버 사진" />
            <button className="btn tiny" onClick={() => setPick(true)}>🔄 사진 교체</button>
          </div>
          <div className="stack">
            {c.reason && <div className="small">💡 추천 이유: {c.reason}</div>}
            <label className="field">
              <span className="field-label">커버 문구 (줄바꿈 가능, 6~16자 권장)</span>
              <textarea rows={2} value={c.title || ''} onChange={(e) => apply({ title: e.target.value })} />
            </label>
            {hooks.length > 0 && (
              <div className="chips">{hooks.map((h) => <button key={h} className={`btn chip ${h === c.title ? 'on' : ''}`} onClick={() => apply({ title: h })}>{h}</button>)}</div>
            )}
            <label className="field"><span className="field-label">보조 문구 (매장명·지역)</span><input value={c.sub || ''} onChange={(e) => apply({ sub: e.target.value || null })} /></label>
            <div className="field-label">썸네일 디자인 ({Object.keys(COVER_DESIGNS).length}가지 · 지금 고른 사진·문구로 미리 그려져요)</div>
          <CoverDesignGallery project={project} tl={tl} catalog={catalog} onPick={(k) => apply({ design: k, position: undefined })} />
            <Slider label="커버 길이" value={c.duration || 1} min={0.5} max={3} step={0.05} fmt={(v) => `${v.toFixed(2)}초`} onChange={(v) => apply({ duration: v })} />
            <Slider label="문구 위치 (위 ↔ 아래)" value={typeof c.position === 'number' ? c.position : design.position} min={0.2} max={0.8} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => apply({ position: v })} />
            <a className="btn small" href={`#/p/${project.id}/edit`}>▶ 편집 화면 미리보기에서 확인</a>
          </div>
        </div>
      )}
      {latest && (
        <div className="cover-auto">
          <img src={fileUrl(project.id, latest.coverJpg || latest.coverPng)} alt="렌더링된 커버" />
          <div className="stack">
            <b className="small">최근 렌더링에서 만든 커버 이미지 <Badge kind="ok">실제 영상 프레임</Badge></b>
            <div className="row gap-xs"><a className="btn small" href={fileUrl(project.id, latest.coverPng, true)}>PNG 다운로드</a><a className="btn small" href={fileUrl(project.id, latest.coverJpg, true)}>JPG 다운로드</a></div>
            <span className="hint">커버를 바꿨다면 다시 렌더링해야 이 이미지도 바뀌어요.</span>
          </div>
        </div>
      )}
      <Modal open={pick} onClose={() => setPick(false)} title="커버 사진 선택" wide>
        <MediaGrid project={project} onProject={() => {}} selectable showUsage selectedId={c.mediaId} onSelect={(mm) => { apply({ mediaId: mm.id, focus: undefined, reason: '직접 고른 사진', by: 'user' }); setPick(false); }} />
      </Modal>
    </section>
  );
}

/** 영상 끝 마무리(엔딩) 장면 — 배경(스타일 색상 / 사진 블러 / AI 생성 이미지) + 끝맺는 멘트 */
function OutroPanel({ project, tl, updateTl }) {
  const { status, catalog, toast } = useApp();
  const o = tl.outro || { enabled: false };
  const pal = outroPalette(tl.styleId);
  const [busy, setBusy] = useState(false);
  const [colors, setColors] = useState(o.bgType === 'color' && o.colors ? o.colors : pal.colors);
  const [approve, setApprove] = useState(false);
  const [pick, setPick] = useState(false);
  const b = project.blog || {};
  const regionShort = b.region ? String(b.region).split(' ').slice(-1)[0] : null;
  const defaults = () => ({
    title: b.recommendedFor?.length ? `${b.recommendedFor.slice(0, 2).join('·')}에 추천해요` : '오늘의 기록은 여기까지',
    sub: [b.placeName, regionShort].filter(Boolean).join(' · ') || null,
    cta: '자세한 후기는 블로그에서', duration: 2, endFade: 0.6, bgType: 'color', by: 'rules',
  });
  const apply = (patch) => updateTl((x) => {
    x.outro = { ...(x.outro?.title ? x.outro : { ...defaults(), ...(x.outro || {}) }), ...patch };
    return applyOutro(x);
  });
  const makeBg = async (type, extra = {}) => {
    setBusy(true);
    try {
      const r = await api.post(`/api/projects/${project.id}/outro/background`, { type, colors: type === 'color' ? colors : extra.colors, mediaId: extra.mediaId, approved: type === 'ai' ? approve : undefined, timeline: tl });
      apply({ enabled: true, ...r, colors: type === 'color' ? colors : undefined, fallbackReason: null });
      toast(type === 'ai' ? `AI 배경을 만들었어요 (${r.model})` : '엔딩 배경을 바꿨어요');
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const toggle = async (on) => {
    if (!on) return apply({ enabled: false });
    if (o.bgFile) return apply({ enabled: true });
    await makeBg('color');
  };
  return (
    <section className="card">
      <div className="row space-between wrap gap-s">
        <h2>🎬 마무리(엔딩) 장면 {o.enabled && <DataSourceTag by={o.by} />}</h2>
        <label className="check"><input type="checkbox" checked={!!o.enabled} disabled={busy} onChange={(e) => toggle(e.target.checked)} /> 엔딩 넣기</label>
      </div>
      <p className="small muted">영상이 갑자기 끝나지 않도록 마지막 {o.enabled ? `${(o.duration || 2).toFixed(2)}초` : '약 2초'}에 배경 + 끝맺는 멘트를 넣고, 화면이 부드럽게 어두워지며 끝나요. 전체 영상 길이는 처음 정한 길이 안에서 맞춰져요(새로 기획할 때).</p>
      {o.fallbackReason && <div className="alert small">AI 배경 대신 스타일 색상 배경을 썼어요: {o.fallbackReason}</div>}
      {o.enabled && (
        <div className="cover-pick-row">
          <div>{o.bgFile && <img className="cover-thumb" src={fileUrl(project.id, o.bgFile)} alt="엔딩 배경" />}</div>
          <div className="stack">
            <label className="field"><span className="field-label">끝맺는 멘트</span><textarea rows={2} value={o.title || ''} onChange={(e) => apply({ title: e.target.value })} /></label>
            <label className="field"><span className="field-label">매장명·지역</span><input value={o.sub || ''} onChange={(e) => apply({ sub: e.target.value || null })} /></label>
            <label className="field"><span className="field-label">행동 유도 문구 (비우면 생략)</span><input value={o.cta || ''} onChange={(e) => apply({ cta: e.target.value || null })} /></label>
            <div className="field-label">배경</div>
            <div className="chips">
              <button className={`btn chip ${o.bgType === 'color' ? 'on' : ''}`} disabled={busy} onClick={() => makeBg('color')}>🎨 스타일 색상</button>
              <button className={`btn chip ${o.bgType === 'blur' ? 'on' : ''}`} disabled={busy} onClick={() => setPick(true)}>📷 사진 블러</button>
              <button className={`btn chip ${o.bgType === 'ai' ? 'on' : ''}`} disabled={busy || !status?.ai?.image || !approve} onClick={() => makeBg('ai')}>✨ AI 생성 이미지</button>
            </div>
            <div className="row gap-xs wrap">
              <span className="small">색상</span>
              <ColorInput value={colors[0]} onChange={(v) => setColors([v, colors[1]])} />
              <ColorInput value={colors[1]} onChange={(v) => setColors([colors[0], v])} />
              <button className="btn tiny" disabled={busy} onClick={() => makeBg('color')}>이 색으로 적용</button>
              <button className="btn tiny ghost" onClick={() => setColors(pal.colors)}>스타일 기본색</button>
            </div>
            {status?.ai?.image ? (
              <label className="check small"><input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} /> AI 이미지 1장 생성 비용(약 ${catalog?.aiImageCost?.usd}, Gemini)에 동의해요 — 음식·사람·글자 없는 추상 배경만 만들어요</label>
            ) : (
              <span className="hint">AI 생성 이미지는 환경 설정에서 Google Gemini API 키를 넣으면 쓸 수 있어요.</span>
            )}
            {busy && <span className="small muted">배경 만드는 중…</span>}
            <Slider label="엔딩 길이" value={o.duration || 2} min={1} max={4} step={0.05} fmt={(v) => `${v.toFixed(2)}초`} onChange={(v) => apply({ duration: v })} />
            <Slider label="마지막 어두워지기" value={o.endFade ?? 0.6} min={0} max={1.5} step={0.05} fmt={(v) => `${v.toFixed(2)}초`} onChange={(v) => apply({ endFade: v })} />
            <Slider label="문구 위치 (위 ↔ 아래)" value={typeof o.position === 'number' ? o.position : 0.43} min={0.25} max={0.7} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => apply({ position: v })} />
          </div>
        </div>
      )}
      <Modal open={pick} onClose={() => setPick(false)} title="블러 배경에 쓸 사진 선택" wide>
        <MediaGrid project={project} onProject={() => {}} selectable showUsage onSelect={(mm) => { setPick(false); makeBg('blur', { mediaId: mm.id, colors: [pal.colors[1]] }); }} />
      </Modal>
    </section>
  );
}

export default function CoverMaker({ project, catalog, toast, setProject, tl, updateTl }) {
  const auto = bestCover(project);
  const hook = project.plan?.hooks?.[project.timeline?.hookIndex || 0]?.text || project.blog?.placeName || project.title || '';
  const sub = [project.blog?.placeName, project.blog?.region].filter(Boolean).join(' · ');
  const [mediaId, setMediaId] = useState(project.cover?.design?.mediaId || auto?.id);
  const [designs, setDesigns] = useState(project.cover?.design?.designs || DESIGNS.map((d) => ({ ...d, title: hook, sub })));
  const [active, setActive] = useState(project.cover?.design?.active || 0);
  const [safe, setSafe] = useState(true);
  const [pick, setPick] = useState(false);
  const [img, setImg] = useState(null);
  const [fontsReady, setFontsReady] = useState(false);
  const canvases = useRef([]);
  const fonts = Object.fromEntries((catalog?.fonts || []).map((f) => [f.id, f]));
  const m = project.media.find((x) => x.id === mediaId);

  useEffect(() => { ensureFonts(catalog?.fonts).then(() => setFontsReady(true)); }, [catalog]);
  useEffect(() => {
    if (!m) return;
    const i = new Image();
    i.onload = () => setImg(i);
    i.src = fileUrl(project.id, m.kind === 'video' ? m.frameFile : m.workFile);
  }, [mediaId]); // eslint-disable-line
  useEffect(() => {
    designs.forEach((d, i) => {
      const c = canvases.current[i];
      if (c) drawCover(c.getContext('2d'), img, m?.ai?.focusX != null ? { x: m.ai.focusX, y: m.ai.focusY } : m?.metrics?.focus, d, fonts, i === active && safe);
    });
  });

  const d = designs[active];
  const set = (k, v) => setDesigns(designs.map((x, i) => (i === active ? { ...x, [k]: v } : x)));

  const exportImg = (type) => {
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    drawCover(c.getContext('2d'), img, m?.ai?.focusX != null ? { x: m.ai.focusX, y: m.ai.focusY } : m?.metrics?.focus, d, fonts, false);
    c.toBlob(async (blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${project.title || 'cover'}_커버.${type === 'image/png' ? 'png' : 'jpg'}`;
      a.click();
      try {
        const file = new File([blob], a.download, { type });
        const p = await upload(`/api/projects/${project.id}/cover`, [file], { design: JSON.stringify({ mediaId, designs, active }) }, null, 'file');
        setProject(p);
        toast('커버를 저장하고 다운로드했어요');
      } catch (e) { toast(e.message, 'err'); }
    }, type, 0.93);
  };

  return (
    <div className="stack">
    {tl && <VideoCoverPanel project={project} tl={tl} updateTl={updateTl} catalog={catalog} />}
    {tl && <OutroPanel project={project} tl={tl} updateTl={updateTl} />}
    <div className="grid-side">
      <section className="card">
        <h2>별도 커버 이미지 직접 꾸미기</h2>
        <p className="small muted">영상과 따로 올릴 커버 이미지를 자유롭게 꾸미고 싶을 때 써요. 디자인 후보 3개 중 하나를 고르고 다듬어 보세요.</p>
        <div className="cover-row">
          {designs.map((x, i) => (
            <div key={x.id} className={`cover-cand ${i === active ? 'on' : ''}`} onClick={() => setActive(i)}>
              <canvas ref={(el) => { canvases.current[i] = el; }} width={W} height={H} />
              <div className="small center">{x.label}</div>
            </div>
          ))}
        </div>
        {!fontsReady && <p className="small muted">폰트 불러오는 중…</p>}
      </section>
      <section className="card">
        <h3>{d.label} 편집</h3>
        <label className="field"><span className="field-label">커버 문구</span><textarea rows={2} value={d.title} onChange={(e) => set('title', e.target.value)} /></label>
        <label className="field"><span className="field-label">매장명·지역</span><input value={d.sub} onChange={(e) => set('sub', e.target.value)} /></label>
        <label className="field"><span className="field-label">폰트</span><select value={d.font} onChange={(e) => set('font', e.target.value)}>{(catalog?.fonts || []).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select></label>
        <Slider label="글자 크기" value={d.size} min={50} max={180} step={1} onChange={(v) => set('size', v)} />
        <Slider label="텍스트 위치 (위 ↔ 아래)" value={d.pos} min={0.15} max={0.85} step={0.01} onChange={(v) => set('pos', v)} fmt={(v) => `${Math.round(v * 100)}%`} />
        <div className="grid2">
          <label className="field"><span className="field-label">글자 색</span><ColorInput value={d.color} onChange={(v) => set('color', v)} /></label>
          <label className="field"><span className="field-label">보조 색</span><ColorInput value={d.accent} onChange={(v) => set('accent', v)} /></label>
        </div>
        <div className="row gap-xs wrap">
          <button className="btn small" onClick={() => setPick(true)}>🔄 사진 교체</button>
          <label className="check"><input type="checkbox" checked={safe} onChange={(e) => setSafe(e.target.checked)} /> 잘림 영역 표시</label>
        </div>
        <p className="hint">인스타그램 프로필 그리드는 세로 영상의 중앙 3:4 영역만 보여요(2025년 그리드 변경 이후). 네이버 클립 목록 썸네일의 정확한 크롭 규격은 공식 공개되지 않아, 중요한 문구는 중앙에 두는 걸 권장해요.</p>
        <div className="row gap-xs">
          <button className="btn primary" disabled={!img} onClick={() => exportImg('image/png')}>PNG 다운로드</button>
          <button className="btn" disabled={!img} onClick={() => exportImg('image/jpeg')}>JPG 다운로드</button>
        </div>
      </section>
      <Modal open={pick} onClose={() => setPick(false)} title="커버 사진 선택" wide>
        <MediaGrid project={project} onProject={() => {}} selectable showUsage selectedId={mediaId} onSelect={(mm) => { setMediaId(mm.id); setPick(false); }} />
      </Modal>
    </div>
    </div>
  );
}

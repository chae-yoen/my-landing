import React, { useEffect, useRef, useState } from 'react';
import { fileUrl, upload } from '../api.js';
import { ensureFonts, hexA } from '../player/renderer.js';
import { Slider, ColorInput, Modal } from './common.jsx';
import MediaGrid from './MediaGrid.jsx';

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

export default function CoverMaker({ project, catalog, toast, setProject }) {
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
    <div className="grid-side">
      <section className="card">
        <h2>숏폼 커버 이미지</h2>
        <p className="small muted">영상에 쓴 사진 중 후킹 점수가 가장 높은 사진을 자동으로 골랐어요. 디자인 후보 3개 중 하나를 고르고 다듬어 보세요.</p>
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
  );
}

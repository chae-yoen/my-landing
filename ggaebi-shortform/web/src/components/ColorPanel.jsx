import React, { useState } from 'react';
import { Slider } from './common.jsx';

const FIELDS = [
  ['brightness', '밝기', -0.2, 0.2, 0.005],
  ['contrast', '대비', 0.7, 1.3, 0.01],
  ['saturation', '채도', 0.6, 1.4, 0.01],
  ['temperature', '색온도 (따뜻함 +)', -1000, 1000, 10],
  ['highlights', '하이라이트', -0.15, 0.15, 0.005],
  ['shadows', '그림자', -0.15, 0.15, 0.005],
  ['sharpen', '선명도', 0, 1.2, 0.05],
];

async function still(projectId, sceneId, timeline, graded) {
  const r = await fetch(`/api/projects/${projectId}/still/${sceneId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ timeline, graded, p: 0.5 }) });
  if (!r.ok) throw new Error('정지 화면 생성 실패');
  return URL.createObjectURL(await r.blob());
}

export default function ColorPanel({ project, tl, value, onChange, catalog, sceneId }) {
  const c = value || {};
  const [cmp, setCmp] = useState(null);
  const [sid, setSid] = useState(sceneId || tl.scenes[0]?.id);
  const [split, setSplit] = useState(50);
  const [busy, setBusy] = useState(false);
  const compare = async () => {
    setBusy(true);
    try {
      const [o, g] = await Promise.all([still(project.id, sid, tl, false), still(project.id, sid, tl, true)]);
      setCmp({ o, g });
    } catch (e) { alert(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="stack">
      <div className="chips">
        {Object.entries(catalog?.colorPresets || {}).map(([k, p]) => (
          <button key={k} className={`btn chip ${c.preset === k ? 'on' : ''}`} onClick={() => onChange({ preset: k, ...p })}>{p.label}</button>
        ))}
      </div>
      {FIELDS.map(([k, l, mn, mx, st]) => (
        <Slider key={k} label={l} value={c[k] ?? (k === 'contrast' || k === 'saturation' ? 1 : 0)} min={mn} max={mx} step={st} onChange={(v) => onChange({ ...c, [k]: v, preset: c.preset ? `${c.preset}` : 'custom' })} fmt={(v) => (k === 'temperature' ? `${v > 0 ? '+' : ''}${v}` : v.toFixed(2))} />
      ))}
      <p className="hint">실제 음식·매장 색이 왜곡되지 않도록 보정 폭을 작게 제한했어요. 미리보기 색감은 근사치라, 아래 비교로 실제 렌더링 결과를 확인하세요.</p>
      <div className="row gap-xs wrap">
        {!sceneId && (
          <select value={sid} onChange={(e) => setSid(e.target.value)}>
            {tl.scenes.map((s, i) => <option key={s.id} value={s.id}>장면 {i + 1} · {s.label}</option>)}
          </select>
        )}
        <button className="btn small" disabled={busy} onClick={compare}>{busy ? '만드는 중…' : '🔍 원본 vs 보정 비교 (실제 렌더러)'}</button>
      </div>
      {cmp && (
        <div className="compare">
          <div className="compare-box">
            <img src={cmp.o} alt="원본" />
            <div className="compare-top" style={{ clipPath: `inset(0 0 0 ${split}%)` }}><img src={cmp.g} alt="보정" /></div>
            <span className="cmp-l">원본</span><span className="cmp-r">보정</span>
          </div>
          <input type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} />
        </div>
      )}
    </div>
  );
}

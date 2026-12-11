import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, useAsync } from '../api.js';
import { useApp, go } from '../App.jsx';

// 서비스 색 (고정 순서 — 화면 어디서나 같은 서비스는 같은 색)
const SERVICES = {
  claude: { label: 'Claude (글·사진 AI)', short: 'Claude', color: '#257de0' },
  tts: { label: 'Google 음성 (내레이션)', short: '음성', color: '#f47230' },
  gemini: { label: 'Gemini (엔딩 배경 그림)', short: '그림', color: '#00b894' },
};
const SERVICE_ORDER = ['claude', 'tts', 'gemini'];
const PURPOSE = {
  'blog-analysis': '블로그 글 분석',
  'image-analysis': '사진 분석',
  'video-plan': '영상 기획',
  'caption-check': '자막 다듬기',
  'narration-script': '내레이션 대본',
  'scene-regenerate': '장면 다시 만들기',
  posts: '게시글·해시태그',
  'screenshot-ocr': '스크린샷 글자 읽기',
  'style-learning': '스타일 배우기',
  'place-research': '가게 정보 검색',
  'product-research': '제품 정보 검색',
  narration: '내레이션 목소리',
  'outro-bg': '엔딩 배경 그림',
};
const purposeLabel = (key) => {
  const [svc, p] = String(key).split(':');
  return PURPOSE[p] || p || SERVICES[svc]?.short || key;
};

export default function Usage() {
  const { toast } = useApp();
  const sum = useAsync(() => api.get('/api/usage/summary'), []);
  const [rateEdit, setRateEdit] = useState(null);
  const [budgetEdit, setBudgetEdit] = useState(null);
  const d = sum.data;
  if (sum.error) return <div className="page"><p className="muted">사용량을 불러오지 못했어요: {sum.error.message}</p></div>;
  if (!d) return <div className="page"><p className="muted">불러오는 중…</p></div>;

  const rate = d.krwPerUsd || 1400;
  const won = (usd) => { const v = (usd || 0) * rate; return v > 0 && v < 1 ? '1원 미만' : `${Math.round(v).toLocaleString()}원`; };
  const usd = (v) => `$${(v || 0) < 0.01 && v > 0 ? v.toFixed(4) : (v || 0).toFixed(2)}`;
  const save = async (patch) => { await api.put('/api/settings', patch); toast('저장했어요'); setRateEdit(null); setBudgetEdit(null); sum.reload(); };
  const budget = d.monthlyBudgetUsd || 0;
  const budgetPct = budget ? Math.min(100, (d.totals.month / budget) * 100) : 0;
  // 음성은 매달 무료 글자 수 안이면 실제 청구 0원 → 이번 달 '무료분 빼고' 예상
  const ttsMonth = d.byService.find((s) => s.key === 'tts')?.costUsd || 0;
  const ttsOver = d.tts.reduce((a, t) => a + t.overUsd, 0);
  const monthAfterFree = Math.max(0, d.totals.month - ttsMonth + ttsOver);

  return (
    <div className="page usage-page">
      <div className="hero"><h1>💰 사용량·비용</h1><p>AI를 쓸 때마다 기록해서, 지금까지 돈이 얼마나 나갔는지 보여줘요.</p></div>

      <div className="usage-tiles">
        <Tile label="오늘" value={won(d.totals.today)} sub={usd(d.totals.today)} />
        <Tile label={`이번 달 (${d.month.slice(5)}월)`} value={won(d.totals.month)} sub={`${usd(d.totals.month)}${ttsMonth ? ` · 음성 무료분 빼면 ${won(monthAfterFree)}` : ''}`} />
        <Tile label="기록 시작 후 전체" value={won(d.totals.all)} sub={d.since ? `${new Date(d.since).toLocaleDateString()}부터` : '아직 기록 없음'} />
      </div>

      <section className="card">
        <div className="row wrap" style={{ gap: 10, justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>이번 달 예산</h2>
          {budgetEdit == null
            ? <button className="btn small" onClick={() => setBudgetEdit(String(Math.round(budget * rate) || ''))}>{budget ? '예산 바꾸기' : '예산 정하기'}</button>
            : <span className="row" style={{ gap: 6 }}><input type="number" min="0" step="1000" placeholder="예: 30000" value={budgetEdit} onChange={(e) => setBudgetEdit(e.target.value)} style={{ width: 120 }} />원
              <button className="btn small primary" onClick={() => save({ monthlyBudgetUsd: (Number(budgetEdit) || 0) / rate })}>저장</button>
              <button className="btn small ghost" onClick={() => setBudgetEdit(null)}>취소</button></span>}
        </div>
        {budget > 0 ? (
          <>
            <div className={`usage-meter ${budgetPct >= 100 ? 'over' : budgetPct >= 80 ? 'near' : ''}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(budgetPct)} aria-label="이번 달 예산 사용률">
              <div style={{ width: `${budgetPct}%` }} />
            </div>
            <p className="small">
              {won(budget)} 중 <b>{won(d.totals.month)}</b> 사용 ({Math.round((d.totals.month / budget) * 100)}%)
              {budgetPct >= 100 ? ' · ⚠️ 예산을 넘었어요!' : budgetPct >= 80 ? ' · ⚠️ 예산의 80%를 넘었어요' : ''}
            </p>
          </>
        ) : <p className="small muted">한 달 예산을 정해두면 얼마나 썼는지 막대로 보여주고, 80%를 넘으면 알려줘요.</p>}
      </section>

      <section className="card">
        <h2>최근 30일 날짜별 비용</h2>
        <DailyChart daily={d.daily} won={won} />
        <div className="usage-legend">
          {SERVICE_ORDER.map((k) => <span key={k}><i style={{ background: SERVICES[k].color }} />{SERVICES[k].label}</span>)}
        </div>
      </section>

      <div className="grid-side">
        <section className="card">
          <h2>이번 달 어디에 썼나</h2>
          {!d.byPurpose.length ? <p className="small muted">이번 달 기록이 없어요.</p> : (
            <table className="mini-table full">
              <thead><tr><th>서비스</th><th>용도</th><th className="num">횟수</th><th className="num">비용</th></tr></thead>
              <tbody>
                {d.byPurpose.map((g) => {
                  const svc = String(g.key).split(':')[0];
                  return <tr key={g.key}><td><span className="usage-dot" style={{ background: SERVICES[svc]?.color }} />{SERVICES[svc]?.short || svc}</td><td>{purposeLabel(g.key)}</td><td className="num">{g.calls}</td><td className="num">{won(g.costUsd)}</td></tr>;
                })}
              </tbody>
            </table>
          )}
          {d.byWho.some((w) => w.key === 'guest') && (
            <p className="small muted">이 중 초대한 친구가 쓴 것: <b>{won(d.byWho.find((w) => w.key === 'guest').costUsd)}</b></p>
          )}
        </section>

        <section className="card">
          <h2>서비스별</h2>
          <table className="mini-table full">
            <thead><tr><th>서비스</th><th className="num">이번 달</th><th className="num">전체</th></tr></thead>
            <tbody>
              {SERVICE_ORDER.map((k) => (
                <tr key={k}><td><span className="usage-dot" style={{ background: SERVICES[k].color }} />{SERVICES[k].label}</td>
                  <td className="num">{won(d.byService.find((s) => s.key === k)?.costUsd)}</td>
                  <td className="num">{won(d.byServiceAll.find((s) => s.key === k)?.costUsd)}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="small muted" style={{ marginTop: 8 }}>
            Claude 전체 토큰: 입력 {d.tokens.input.toLocaleString()} · 출력 {d.tokens.output.toLocaleString()}{d.tokens.webSearches ? ` · 웹 검색 ${d.tokens.webSearches}번` : ''}
          </p>
          {d.tts.length > 0 && (
            <>
              <h3 style={{ marginTop: 14 }}>음성 무료 한도 (이번 달)</h3>
              {d.tts.map((t) => {
                const pct = Math.min(100, (t.chars / t.freeChars) * 100);
                return (
                  <div key={t.id} style={{ marginBottom: 8 }}>
                    <div className="small">{t.label}: {t.chars.toLocaleString()} / {(t.freeChars / 1e4).toLocaleString()}만 글자 {t.overUsd > 0 ? `· 초과분 ${won(t.overUsd)}` : '· 무료 범위 안 ✅'}</div>
                    <div className={`usage-meter thin ${pct >= 100 ? 'over' : ''}`}><div style={{ width: `${pct}%` }} /></div>
                  </div>
                );
              })}
            </>
          )}
        </section>
      </div>

      <section className="card">
        <h2>영상별 비용</h2>
        {!d.byProject.length ? <p className="small muted">아직 기록이 없어요.</p> : (
          <div className="table-wrap">
            <table className="mini-table full">
              <thead><tr><th>영상</th><th className="num">AI 호출</th><th className="num">비용</th><th>마지막 사용</th></tr></thead>
              <tbody>
                {d.byProject.map((p) => (
                  <tr key={p.projectId}>
                    <td>{p.title ? <a href={`#/p/${p.projectId}`} onClick={(e) => { e.preventDefault(); go(`p/${p.projectId}`); }}>{p.title}</a> : <span className="muted">(지운 영상)</span>}</td>
                    <td className="num">{p.calls}</td><td className="num">{won(p.costUsd)}</td>
                    <td className="small muted">{new Date(p.last).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>최근 기록</h2>
        {!d.recent.length ? <p className="small muted">아직 기록이 없어요. 영상을 하나 만들면 여기에 쌓여요.</p> : (
          <div className="table-wrap">
            <table className="mini-table full nowrap">
              <thead><tr><th>시각</th><th>서비스</th><th>용도</th><th>양</th><th className="num">비용</th><th>영상</th></tr></thead>
              <tbody>
                {d.recent.map((r, i) => (
                  <tr key={i}>
                    <td className="small">{new Date(r.at).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                    <td><span className="usage-dot" style={{ background: SERVICES[r.service]?.color }} />{SERVICES[r.service]?.short || r.service}{r.by === 'guest' ? ' 👥' : ''}</td>
                    <td>{purposeLabel(`${r.service}:${r.purpose}`)}</td>
                    <td className="small muted">{amount(r)}</td>
                    <td className="num">{won(r.costUsd)}</td>
                    <td className="small">{r.title || (r.projectId ? <span className="muted">(지운 영상)</span> : '')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card usage-note">
        <h2>꼭 알아두기</h2>
        <ul className="small">
          <li>여기 금액은 <b>공개 가격표로 계산한 예상치</b>예요. 진짜 청구액은 <a href="https://console.anthropic.com/settings/billing" target="_blank" rel="noreferrer">Anthropic 콘솔</a>과 <a href="https://console.cloud.google.com/billing" target="_blank" rel="noreferrer">Google Cloud 결제</a> 화면에서 확인해 주세요.</li>
          <li>이 기능을 넣은 뒤부터 기록돼요. 그 전에 쓴 건 여기 안 나와요.</li>
          <li>Google 음성은 매달 무료 글자 수가 있어서, 한도 안이면 실제로는 0원이에요. (Neural2·Chirp 100만 자, WaveNet 400만 자)</li>
          <li>엔딩 배경 그림은 장당 약 $0.039로 어림잡았어요 (모델마다 조금 달라요).</li>
          <li>
            원화 환율: 1달러 = {rateEdit == null
              ? <>{rate.toLocaleString()}원 <button className="btn tiny" onClick={() => setRateEdit(String(rate))}>바꾸기</button></>
              : <><input type="number" min="100" max="5000" value={rateEdit} onChange={(e) => setRateEdit(e.target.value)} style={{ width: 80 }} />원 <button className="btn tiny primary" onClick={() => save({ krwPerUsd: Number(rateEdit) })}>저장</button></>}
          </li>
        </ul>
      </section>
    </div>
  );
}

function amount(r) {
  if (r.service === 'claude') return `토큰 ${(r.inputTokens || 0).toLocaleString()}→${(r.outputTokens || 0).toLocaleString()}${r.webSearches ? ` · 검색 ${r.webSearches}` : ''}`;
  if (r.service === 'tts') return `${(r.chars || 0).toLocaleString()}자`;
  if (r.service === 'gemini') return `그림 ${r.images || 0}장`;
  return '';
}

function Tile({ label, value, sub }) {
  return (
    <div className="card usage-tile">
      <div className="small muted">{label}</div>
      <div className="usage-big">{value}</div>
      <div className="small muted">{sub}</div>
    </div>
  );
}

/** 날짜별 비용 막대 (서비스별로 쌓음). 막대에 손가락·마우스를 대면 그날 내역이 보여요 */
function DailyChart({ daily, won }) {
  const [hover, setHover] = useState(null);
  // 화면 폭에 맞춰 그려서 휴대폰에서도 글씨가 작아지지 않게
  const box = useRef(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = box.current; if (!el) return undefined;
    const ro = new ResizeObserver(() => setW(Math.max(260, Math.round(el.clientWidth))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = W < 500 ? 180 : 220, padL = 52, padR = 8, padT = 10, padB = 24;
  const max = useMemo(() => Math.max(...daily.map((x) => x.costUsd), 0), [daily]);
  if (!max) return <p className="small muted" ref={box}>최근 30일 동안 기록된 비용이 없어요.</p>;
  const nice = niceMax(max);
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const slot = plotW / daily.length, bw = Math.max(3, Math.min(18, slot - 4));
  const y = (v) => (v / nice) * plotH;
  const ticks = [0, nice / 2, nice];
  const hd = hover != null ? daily[hover] : null;
  return (
    <div className="usage-chart" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label="최근 30일 날짜별 API 비용 막대그래프" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={padT + plotH - y(t)} y2={padT + plotH - y(t)} stroke="#ece6db" strokeWidth="1" />
            <text x={padL - 6} y={padT + plotH - y(t) + 4} textAnchor="end" fontSize="11" fill="#7d766c">{won(t)}</text>
          </g>
        ))}
        {daily.map((dd, i) => {
          const x = padL + i * slot + (slot - bw) / 2;
          let base = padT + plotH;
          const segs = SERVICE_ORDER.filter((k) => dd[k] > 0).map((k) => {
            const h = Math.max(1, y(dd[k]));
            base -= h;
            return { k, top: base, h };
          });
          return (
            <g key={dd.day} opacity={hover == null || hover === i ? 1 : 0.45}>
              {segs.map((s, j) => {
                const last = j === segs.length - 1;
                const r = last ? Math.min(4, bw / 2, s.h) : 0;
                // 맨 위 조각만 위쪽 모서리를 둥글게, 조각 사이엔 2px 틈
                const gap = last ? 0 : Math.min(2, s.h / 2);
                return <path key={s.k} d={roundTop(x, s.top + gap, bw, s.h - gap, r)} fill={SERVICES[s.k].color} />;
              })}
              <rect x={padL + i * slot} y={padT} width={slot} height={plotH} fill="transparent"
                onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} onTouchStart={() => setHover(i)} />
            </g>
          );
        })}
        {[0, Math.floor(daily.length / 2), daily.length - 1].map((i) => (
          <text key={i} x={padL + i * slot + slot / 2} y={H - 6} textAnchor={i === 0 ? 'start' : i === daily.length - 1 ? 'end' : 'middle'} fontSize="11" fill="#7d766c">{shortDay(daily[i].day)}</text>
        ))}
      </svg>
      <div className="usage-tip small" aria-live="polite">
        {hd ? (
          <>
            <b>{shortDay(hd.day)}</b> 합계 <b>{won(hd.costUsd)}</b>
            {SERVICE_ORDER.filter((k) => hd[k] > 0).map((k) => <span key={k}> · <span className="usage-dot" style={{ background: SERVICES[k].color }} />{SERVICES[k].short} {won(hd[k])}</span>)}
          </>
        ) : <span className="muted">막대를 누르거나 마우스를 올리면 그날 내역이 보여요</span>}
      </div>
    </div>
  );
}

function roundTop(x, top, w, h, r) {
  if (h <= 0) return '';
  r = Math.min(r, h);
  const b = top + h;
  return `M${x},${b} L${x},${top + r} Q${x},${top} ${x + r},${top} L${x + w - r},${top} Q${x + w},${top} ${x + w},${top + r} L${x + w},${b} Z`;
}
function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const shortDay = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

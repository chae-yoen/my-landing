import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { DataSourceTag, Badge } from './common.jsx';

const LIST_FIELDS = [
  ['features', '매장의 특징'], ['tasteImpressions', '음식에 대한 실제 감상'], ['pros', '좋았던 점'], ['cons', '아쉬웠던 점'],
  ['recommendedFor', '추천 대상'], ['keywords', '핵심 키워드'], ['highlights', '영상에서 강조하면 좋을 내용'], ['evidence', '근거 문장 (본문 인용)'],
];
const TEXT_FIELDS = [
  ['title', '블로그 제목'], ['placeName', '매장명 / 제품명'], ['region', '지역'], ['address', '위치·주소'], ['visitPurpose', '방문 목적'], ['interior', '인테리어와 분위기'], ['conclusion', '마무리 총평'],
];

export default function BlogAnalysis({ project, setProject, toast, run }) {
  const [b, setB] = useState(project.blog);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setB(project.blog); setDirty(false); }, [project.blog]);

  const analyze = async () => {
    try {
      await run(api.post(`/api/projects/${project.id}/analyze/blog`));
      setProject(await api.get(`/api/projects/${project.id}`));
      toast('블로그 분석을 마쳤어요');
    } catch (e) { toast(e.message, 'err'); }
  };
  const save = async () => {
    const clean = { ...b };
    for (const [k] of LIST_FIELDS) clean[k] = (clean[k] || []).map((x) => String(x).trim()).filter(Boolean);
    clean.menus = (clean.menus || []).filter((m) => m.name?.trim());
    setProject(await api.put(`/api/projects/${project.id}/blog`, clean));
    setDirty(false);
    toast('분석 결과를 저장했어요');
  };
  const set = (k, v) => { setB({ ...b, [k]: v }); setDirty(true); };

  return (
    <section className="card">
      <div className="row space-between wrap gap-s">
        <h2>블로그 분석 결과 {b && <DataSourceTag by={b.analyzedBy} />} {b?.editedByUser && <Badge kind="neutral">직접 수정함</Badge>}</h2>
        <div className="row gap-xs">
          <button className="btn" disabled={!project.blogRaw} onClick={analyze}>{b ? '다시 분석' : '블로그 분석 실행'}</button>
          {dirty && <button className="btn primary" onClick={save}>수정 내용 저장</button>}
        </div>
      </div>
      {!project.blogRaw && <p className="muted">먼저 위에서 블로그 본문을 불러오거나 붙여넣어 주세요.</p>}
      {b?.notes?.map((n) => <div key={n} className="alert small">{n}</div>)}
      {b && (
        <div className="grid2">
          <label className="field">
            <span className="field-label">포스팅 카테고리</span>
            <select value={b.category} onChange={(e) => set('category', e.target.value)}>
              <option value="restaurant">맛집</option><option value="cafe">카페</option><option value="hotel">호텔</option><option value="travel">여행</option><option value="product">제품 리뷰</option><option value="other">기타</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">광고·협찬 여부</span>
            <select value={b.sponsorship?.status || 'unknown'} onChange={(e) => set('sponsorship', { ...(b.sponsorship || {}), status: e.target.value })}>
              <option value="sponsored">협찬·광고</option><option value="self_paid">내돈내산 (직접 결제)</option><option value="unknown">판단 불가 (확인 필요)</option>
            </select>
            {b.sponsorship?.evidence && <span className="hint">근거: {b.sponsorship.evidence}</span>}
          </label>
          {TEXT_FIELDS.map(([k, l]) => (
            <label className="field" key={k}>
              <span className="field-label">{l}</span>
              <input value={b[k] || ''} onChange={(e) => set(k, e.target.value)} placeholder="블로그에서 확인되지 않음" />
            </label>
          ))}
          <div className="field span2">
            <span className="field-label">주요 메뉴 · 가격</span>
            <table className="mini-table">
              <tbody>
                {(b.menus || []).map((m, i) => (
                  <tr key={i}>
                    <td><input value={m.name} onChange={(e) => set('menus', b.menus.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></td>
                    <td><input value={m.price || ''} placeholder="가격 없음" onChange={(e) => set('menus', b.menus.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} /></td>
                    <td><button className="btn tiny ghost danger" onClick={() => set('menus', b.menus.filter((_, j) => j !== i))}>삭제</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button className="btn tiny" onClick={() => set('menus', [...(b.menus || []), { name: '', price: '' }])}>＋ 메뉴 추가</button>
          </div>
          {LIST_FIELDS.map(([k, l]) => (
            <label className="field span2" key={k}>
              <span className="field-label">{l} <span className="hint">(한 줄에 하나)</span></span>
              <textarea rows={Math.min(6, Math.max(2, (b[k] || []).length))} value={(b[k] || []).join('\n')} onChange={(e) => set(k, e.target.value.split('\n'))} />
            </label>
          ))}
        </div>
      )}
    </section>
  );
}

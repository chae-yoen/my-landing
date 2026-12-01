import React, { useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import SubtitleStyleEditor, { StylePreview } from '../components/SubtitleStyleEditor.jsx';
import { Badge } from '../components/common.jsx';

export default function SubtitleStyles() {
  const { catalog, reloadCatalog, toast } = useApp();
  const [edit, setEdit] = useState(null);
  const list = catalog?.subtitleStyles || [];
  const save = async () => {
    const s = await api.post('/api/styles/subtitle', { ...edit, label: edit.label || '내 자막 스타일' });
    await reloadCatalog();
    setEdit(s);
    toast('자막 스타일을 저장했어요');
  };
  const del = async (s) => { if (!confirm('삭제할까요?')) return; await api.del(`/api/styles/subtitle/${s.id}`); reloadCatalog(); setEdit(null); };
  return (
    <div className="page">
      <div className="hero"><h1>자막 스타일 관리</h1><p>기본 8가지 자막 스타일을 보고, 내 스타일을 만들어 저장할 수 있어요. 저장한 스타일은 새 영상의 자막 스타일 목록에 나타나요.</p></div>
      <div className="grid-side">
        <section className="card">
          <div className="style-grid">
            {list.map((s) => (
              <div key={s.id} className={`style-card clickable ${edit?.id === s.id ? 'on' : ''}`} onClick={() => setEdit({ ...s })}>
                <StylePreview style={s} catalog={catalog} text={['분위기 좋은 맛집', '데이트로도 괜찮았어요']} />
                <b>{s.label}</b> {s.builtin ? <Badge kind="neutral">기본</Badge> : <Badge kind="ok">내 스타일</Badge>}
              </div>
            ))}
          </div>
        </section>
        <section className="card">
          {edit ? (
            <>
              <input value={edit.label} onChange={(e) => setEdit({ ...edit, label: e.target.value })} />
              <SubtitleStyleEditor value={edit} catalog={catalog} showPresets={false} onChange={(s) => setEdit({ ...s, label: edit.label, id: edit.id, builtin: edit.builtin })} />
              <div className="row gap-xs">
                <button className="btn primary" onClick={() => (edit.builtin ? api.post('/api/styles/subtitle', { ...edit, id: undefined, label: `${edit.label} (내 버전)` }).then(async (s) => { await reloadCatalog(); setEdit(s); toast('복사본으로 저장했어요'); }) : save())}>{edit.builtin ? '내 스타일로 복사 저장' : '저장'}</button>
                {!edit.builtin && <button className="btn ghost danger" onClick={() => del(edit)}>삭제</button>}
              </div>
            </>
          ) : <p className="muted">왼쪽에서 스타일을 선택하세요.</p>}
          <h3>폰트 라이선스</h3>
          <ul className="small">
            {(catalog?.fonts || []).map((f) => <li key={f.id}><b>{f.label}</b> — {f.author} · SIL Open Font License 1.1 (상업적 사용·영상 삽입 허용)</li>)}
          </ul>
        </section>
      </div>
    </div>
  );
}

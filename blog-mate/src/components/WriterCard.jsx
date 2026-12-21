import React, { useState } from 'react';
import { Busy, Card, ErrorBox, useApp, useTask } from './common.jsx';
import { api } from '../lib/api.js';

/** 글쓰기 AI 선택 (사진 분석·매장 조사는 항상 Claude) */
export default function WriterCard() {
  const { settings, setSettings, health, toast } = useApp();
  const t = useTask();
  const [models, setModels] = useState(settings.gptModels || []);
  const gptOn = !!health?.providers?.openai;
  const writer = settings.writer === 'gpt' ? 'gpt' : 'claude';
  const load = () =>
    t.run('GPT 모델 목록 불러오는 중', async () => {
      const r = await api('openai/models');
      const ids = r.models.map((m) => m.id);
      setModels(ids);
      setSettings({ ...settings, gptModels: ids, gptModel: settings.gptModel && ids.includes(settings.gptModel) ? settings.gptModel : ids[0] || '' });
      toast(`쓸 수 있는 GPT 모델 ${ids.length}개를 불러왔어요`);
    });
  return (
    <Card title="✍️ 글쓰기 AI" hint="제목·소제목·본문·총평·추천·해시태그를 쓰는 AI · 사진 분석과 매장 조사는 항상 Claude">
      <Busy label={t.busy} />
      <ErrorBox error={t.error} onRetry={t.retry} onClose={t.clearError} />
      <div className="row">
        {[
          ['claude', `Claude (${health?.model || 'claude-opus-5-5'})`],
          ['gpt', `GPT${settings.gptModel ? ` (${settings.gptModel})` : ''}`],
        ].map(([k, label]) => (
          <label key={k} className={`chip ${writer === k ? 'on' : ''}`} style={{ padding: '6px 12px', opacity: k === 'gpt' && !gptOn ? 0.5 : 1 }}>
            <input type="radio" name="writer" checked={writer === k} disabled={k === 'gpt' && (!gptOn || !settings.gptModel)} onChange={() => setSettings({ ...settings, writer: k })} style={{ marginRight: 6 }} data-testid={`writer-${k}`} />
            {label}
          </label>
        ))}
      </div>
      {!gptOn ? (
        <p className="small" style={{ marginTop: 8 }}>
          GPT를 쓰려면 platform.openai.com → API keys 에서 키를 받아 서버 환경 변수 <b>OPENAI_API_KEY</b> 에 넣어 주세요 (클라우드는 Render → Environment, PC는 .env). ChatGPT 구독과는 별개로 따로 결제돼요
        </p>
      ) : (
        <div className="row" style={{ marginTop: 10 }}>
          <select className="input" style={{ width: 'auto', minWidth: 220 }} value={settings.gptModel || ''} onChange={(e) => setSettings({ ...settings, gptModel: e.target.value })} data-testid="gpt-model">
            <option value="">GPT 모델 선택</option>
            {models.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <button className="btn sm" onClick={load} disabled={!!t.busy} data-testid="gpt-models-load">
            🔄 모델 목록 불러오기
          </button>
        </div>
      )}
      <p className="small" style={{ marginTop: 8 }}>
        어떤 AI로 쓰든 깨비 문체 규칙·실제 글 예시·줄바꿈·키워드 검사는 똑같이 적용돼요. 원고 편집에서 단락마다 <b>⚖️ Claude·GPT 비교</b>로 두 AI 글을 나란히 보고 고를 수 있어요. GPT 비용은 앱에서 계산하지 않으니 OpenAI 콘솔에서 확인해 주세요
      </p>
    </Card>
  );
}

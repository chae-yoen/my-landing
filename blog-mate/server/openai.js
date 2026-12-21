// GPT(OpenAI) 글쓰기 연결 - 글쓰기 작업(제목·소제목·본문·총평·추천·해시태그)만 사용
// 사진 분석·매장 웹 검색·스타일 분석은 계속 Claude 가 해요
import OpenAI from 'openai';
import { AppError, parseJsonLoose } from './claude.js';

let client = null;
export const openaiConfigured = () => Boolean((process.env.OPENAI_API_KEY || '').trim());
const getClient = () => (client ||= new OpenAI({ maxRetries: 2, timeout: 10 * 60 * 1000 }));

function translate(err) {
  if (err instanceof AppError) return err;
  const st = err?.status;
  if (st === 401) return new AppError('OpenAI API 키가 올바르지 않아요. OPENAI_API_KEY 값을 확인해 주세요', { status: 401, code: 'openai_auth', retryable: false });
  if (st === 403) return new AppError('이 OpenAI 키로는 선택한 GPT 모델을 쓸 수 없어요. 환경 설정에서 다른 모델을 골라 주세요', { status: 403, code: 'openai_permission', retryable: false, detail: err.message });
  if (st === 404) return new AppError('선택한 GPT 모델을 찾지 못했어요. 환경 설정에서 모델을 다시 골라 주세요', { status: 404, code: 'openai_model', retryable: false, detail: err.message });
  if (st === 429) return new AppError('OpenAI 사용 한도나 크레딧이 부족해요. 잠시 뒤에 다시 하거나 OpenAI 결제 상태를 확인해 주세요', { status: 429, code: 'openai_rate', detail: err.message });
  if (st >= 500) return new AppError('OpenAI 서버에 일시적인 오류가 있어요. 잠시 후 다시 시도해 주세요', { status: 502, code: 'openai_upstream', detail: err.message });
  if (err instanceof OpenAI.APIConnectionError) return new AppError('OpenAI 서버에 연결하지 못했어요', { status: 502, code: 'openai_connection' });
  return new AppError(`GPT 처리 중 오류가 났어요: ${err?.message || err}`, { status: st || 500, code: 'openai_error', detail: err?.message });
}

/** 이 키로 쓸 수 있는 GPT 모델 목록 (모델 이름을 코드에 고정하지 않으려고 직접 조회) */
export async function listGptModels() {
  if (!openaiConfigured()) throw new AppError('OPENAI_API_KEY 가 설정되지 않았어요', { status: 503, code: 'openai_not_configured', retryable: false });
  try {
    const out = [];
    for await (const m of getClient().models.list()) out.push(m);
    return out
      .map((m) => ({ id: m.id, created: m.created }))
      // 글쓰기에 쓰는 대화형 모델만 (음성·이미지·임베딩 등 제외)
      .filter((m) => /^(gpt|o\d|chatgpt)/i.test(m.id) && !/(audio|realtime|transcribe|tts|image|embedding|search|instruct|moderation|live|whisper|dall)/i.test(m.id))
      .sort((a, b) => (b.created || 0) - (a.created || 0));
  } catch (e) {
    throw translate(e);
  }
}

/**
 * Claude 용으로 만든 작업({system, content, schema})을 그대로 GPT 로 실행
 * - 구조화 출력(json_schema strict) → 모델이 지원 안 하면 JSON 모드로 한 번 더
 */
export async function callGpt({ system, content, schema, maxTokens = 32000 }, model) {
  if (!openaiConfigured()) throw new AppError('GPT를 쓰려면 서버에 OPENAI_API_KEY 를 넣어 주세요', { status: 503, code: 'openai_not_configured', retryable: false });
  if (!model) throw new AppError('환경 설정에서 글쓰기에 쓸 GPT 모델을 골라 주세요', { status: 400, code: 'openai_no_model', retryable: false });
  const sys = Array.isArray(system) ? system.map((b) => b.text || '').join('\n') : system || '';
  const user = (Array.isArray(content) ? content : [{ type: 'text', text: String(content) }]).filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');
  const base = { model, max_completion_tokens: maxTokens, messages: [{ role: 'system', content: sys }, { role: 'user', content: user }] };
  let res;
  try {
    res = await getClient().chat.completions.create({ ...base, response_format: { type: 'json_schema', json_schema: { name: 'blog_output', schema, strict: true } } });
  } catch (e) {
    // 구조화 출력을 지원하지 않는 모델이면 JSON 모드 + 스키마 안내로 다시
    if (e?.status === 400 && /response_format|json_schema|strict|schema/i.test(e.message || '')) {
      try {
        res = await getClient().chat.completions.create({
          ...base,
          messages: [base.messages[0], { role: 'user', content: `${user}\n\n아래 JSON 스키마에 맞는 JSON 하나만 출력하세요:\n${JSON.stringify(schema)}` }],
          response_format: { type: 'json_object' },
        });
      } catch (e2) {
        throw translate(e2);
      }
    } else throw translate(e);
  }
  const choice = res.choices?.[0];
  if (choice?.message?.refusal) throw new AppError(`GPT가 이 요청을 처리하지 않았어요: ${choice.message.refusal}`, { status: 422, code: 'openai_refusal' });
  if (choice?.finish_reason === 'length') throw new AppError('GPT 결과가 너무 길어서 중간에 끊겼어요. 목표 분량을 줄이거나 다시 시도해 주세요', { status: 422, code: 'openai_length' });
  const text = choice?.message?.content || '';
  const data = parseJsonLoose(text);
  if (data === undefined) throw new AppError('GPT 응답을 해석하지 못했어요. 다시 시도해 주세요', { status: 502, code: 'openai_parse', detail: text.slice(0, 300) });
  return { data, usage: { model, input: res.usage?.prompt_tokens || 0, output: res.usage?.completion_tokens || 0, webSearches: 0 } };
}

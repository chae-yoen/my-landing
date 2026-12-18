// Claude API 호출 래퍼 (서버 전용 - API 키는 서버 환경 변수에만 존재)
import Anthropic from '@anthropic-ai/sdk';

export const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const FALLBACKS = (process.env.CLAUDE_FALLBACKS || 'on') !== 'off';

let client = null;
export function isConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}
function getClient() {
  if (!client) client = new Anthropic({ maxRetries: 2, timeout: 15 * 60 * 1000 });
  return client;
}

export class AppError extends Error {
  constructor(message, { status = 500, code = 'error', detail, retryable = true } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.retryable = retryable;
  }
}

function translateApiError(err) {
  if (err instanceof AppError) return err;
  const status = err?.status;
  if (err instanceof Anthropic.AuthenticationError || status === 401)
    return new AppError('Claude API 키가 올바르지 않아요. 서버의 ANTHROPIC_API_KEY 값을 확인해 주세요', { status: 401, code: 'auth', retryable: false });
  if (err instanceof Anthropic.PermissionDeniedError || status === 403)
    return new AppError('이 API 키로는 요청한 기능(모델 또는 웹 검색)을 사용할 수 없어요. 콘솔에서 권한과 웹 검색 사용 설정을 확인해 주세요', { status: 403, code: 'permission', retryable: false, detail: err.message });
  if (err instanceof Anthropic.RateLimitError || status === 429)
    return new AppError('요청이 너무 많아 잠시 제한됐어요. 1분 정도 뒤에 다시 시도해 주세요', { status: 429, code: 'rate_limit' });
  if (err instanceof Anthropic.BadRequestError || status === 400)
    return new AppError('요청 형식에 문제가 있어 처리하지 못했어요 (사진 용량이 너무 크거나 형식이 지원되지 않을 수 있어요)', { status: 400, code: 'bad_request', detail: err.message, retryable: false });
  if (err instanceof Anthropic.APIConnectionError)
    return new AppError('Claude API 서버에 연결하지 못했어요. 인터넷 연결이나 방화벽 설정을 확인해 주세요', { status: 502, code: 'connection' });
  if (status >= 500)
    return new AppError('Claude API 서버에 일시적인 오류가 있어요. 잠시 후 다시 시도해 주세요', { status: 502, code: 'upstream', detail: err.message });
  return new AppError(`처리 중 오류가 발생했어요: ${err?.message || err}`, { status: 500, code: 'unknown' });
}

/**
 * Claude 호출
 * @param {object} o
 * @param {string|Array} o.system
 * @param {Array} o.content  user 메시지 content 블록
 * @param {object} [o.schema] JSON Schema (구조화 출력)
 * @param {Array} [o.tools]
 * @param {string} [o.effort]
 * @param {number} [o.maxTokens]
 */
export async function callClaude({ system, content, schema, tools, effort = 'medium', maxTokens = 32000, onProgress }) {
  if (!isConfigured()) {
    throw new AppError('Claude API 키가 설정되지 않았어요. 서버 .env 파일에 ANTHROPIC_API_KEY를 넣고 서버를 다시 실행해 주세요', {
      status: 503,
      code: 'not_configured',
      retryable: false,
    });
  }
  const messages = [{ role: 'user', content }];
  const params = {
    model: MODEL,
    max_tokens: maxTokens,
    system,
    messages,
    output_config: { effort, ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
  };
  if (tools) params.tools = tools;
  if (FALLBACKS) {
    params.betas = ['server-side-fallback-2026-07-01'];
    params.fallbacks = 'default';
  }
  let msg;
  const searchResults = [];
  try {
    for (let i = 0; i < 6; i++) {
      const stream = getClient().beta.messages.stream(params);
      // 검색어·여는 페이지를 화면에 보여주기 위한 진행 상황
      if (onProgress) {
        stream.on('contentBlock', (b) => {
          if (b.type === 'server_tool_use' && b.name === 'web_search' && b.input?.query) onProgress(`🔍 검색: ${b.input.query}`);
          if (b.type === 'server_tool_use' && b.name === 'web_fetch' && b.input?.url) onProgress(`📄 페이지 확인: ${String(b.input.url).replace(/^https?:\/\//, '').slice(0, 60)}`);
        });
      }
      msg = await stream.finalMessage();
      for (const b of msg.content) {
        if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
          for (const r of b.content) if (r.url) searchResults.push({ title: r.title, url: r.url });
        }
        // web_fetch 로 직접 연 페이지도 실제로 확인한 출처로 인정
        if (b.type === 'web_fetch_tool_result' && b.content?.url) searchResults.push({ title: b.content.document?.title || b.content.url, url: b.content.url });
      }
      if (msg.stop_reason === 'pause_turn') {
        messages.push({ role: 'assistant', content: msg.content });
        continue;
      }
      break;
    }
  } catch (err) {
    throw translateApiError(err);
  }
  if (msg.stop_reason === 'refusal') {
    throw new AppError('AI가 이 요청을 처리하지 않았어요. 입력 내용이나 사진을 확인한 뒤 다시 시도해 주세요', {
      status: 422,
      code: 'refusal',
      detail: msg.stop_details?.explanation,
    });
  }
  if (msg.stop_reason === 'max_tokens') {
    throw new AppError('결과가 너무 길어서 중간에 끊겼어요. 사진 수를 줄이거나 목표 분량을 낮춰 다시 시도해 주세요', { status: 422, code: 'max_tokens' });
  }
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const usage = msg.usage;
  if (!schema && !tools) return { text, usage };
  const data = parseJsonLoose(text);
  if (data === undefined) {
    throw new AppError('AI 응답을 해석하지 못했어요. 다시 시도해 주세요', { status: 502, code: 'parse', detail: text.slice(0, 500) });
  }
  return { data, text, usage, searchResults };
}

/** 키 확인 (모델 목록 조회, 토큰 비용 없음) */
export async function checkConnection() {
  if (!isConfigured()) throw new AppError('API 키가 설정되지 않았어요', { code: 'not_configured' });
  try {
    await getClient().models.retrieve(MODEL);
  } catch (err) {
    const e = translateApiError(err);
    if (err?.status === 404) e.message = `이 키로는 ${MODEL} 모델을 쓸 수 없어요. 콘솔에서 사용 가능한 모델을 확인해 주세요`;
    e.detail = err?.message || e.detail;
    throw e;
  }
}

/** 텍스트에서 JSON 추출 (```json 블록 또는 가장 바깥 {...}) */
export function parseJsonLoose(text) {
  if (!text) return undefined;
  const tryParse = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  let r = tryParse(text.trim());
  if (r !== undefined) return r;
  const fences = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  for (let i = fences.length - 1; i >= 0; i--) {
    r = tryParse(fences[i][1].trim());
    if (r !== undefined) return r;
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) return tryParse(text.slice(start, end + 1));
  return undefined;
}

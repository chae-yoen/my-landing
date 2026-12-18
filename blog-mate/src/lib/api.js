// 서버 API 호출 (오류 메시지를 사용자용 문구로 통일)
import { recordUsage } from './usage.js';
export class ApiError extends Error {
  constructor(message, { code, detail, retryable = true, status } = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
    this.retryable = retryable;
    this.status = status;
  }
}

export async function api(path, body, { signal } = {}) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError('앱 서버에 연결하지 못했어요. 터미널에서 npm run dev 가 실행 중인지 확인해 주세요', { code: 'network' });
  }
  let json;
  try {
    json = await res.json();
  } catch {
    throw new ApiError(`서버 응답을 읽지 못했어요 (HTTP ${res.status})`, { code: 'bad_response', status: res.status });
  }
  if (!res.ok || !json.ok) {
    const e = json.error || {};
    throw new ApiError(e.message || `오류가 발생했어요 (HTTP ${res.status})`, { ...e, status: res.status });
  }
  if (json.usage) recordUsage(json.usage, path);
  return json;
}

/** 서버로 보낼 포스팅: 사진 원본 데이터는 빼고 분석 결과만 */
export function slimPost(post) {
  return {
    ...post,
    photos: (post.photos || []).map((p) => ({ id: p.id, name: p.name, analysis: p.analysis, memo: p.memo, dupOf: p.dupOf, blurry: p.blurry })),
    versions: undefined,
  };
}

export function slimStyle(style) {
  if (!style) return style;
  const { screenshots, ...rest } = style;
  return rest;
}

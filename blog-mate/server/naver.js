// 네이버 블로그 포스팅 본문 가져오기 (스타일 학습용)
// 깨비 PC처럼 네이버 접속이 되는 환경에서 동작. 차단된 환경이면 명확한 오류를 돌려줌.

const decode = (s) =>
  s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&')
    .replace(/​/g, '');

export function parseNaverUrl(url) {
  const u = new URL(url);
  if (!/(^|\.)blog\.naver\.com$/.test(u.hostname)) throw new Error('네이버 블로그 주소(blog.naver.com)만 지원해요');
  let blogId = u.searchParams.get('blogId');
  let logNo = u.searchParams.get('logNo');
  if (!blogId || !logNo) {
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length >= 2 && /^\d+$/.test(parts[1])) [blogId, logNo] = parts;
  }
  if (!blogId || !logNo) throw new Error('포스팅 주소에서 블로그 ID와 글 번호를 찾지 못했어요');
  return { blogId, logNo };
}

/** 스마트에디터 ONE HTML → 줄바꿈 보존 텍스트 */
export function extractSmartEditorText(html) {
  const titleMatch = html.match(/<meta property="og:title" content="([^"]*)"/);
  const title = titleMatch ? decode(titleMatch[1]) : '';
  const start = html.indexOf('se-main-container');
  if (start < 0) return { title, text: '', imageCount: 0 };
  const body = html.slice(start);
  const out = [];
  let imageCount = 0;
  // 텍스트 문단 / 이미지 / 소제목 / 인용구를 문서 순서대로
  const re = /<p class="se-text-paragraph[^"]*"[^>]*>([\s\S]*?)<\/p>|class="se-component se-image|class="se-component se-imageStrip|<div class="se-module se-module-map-text"[\s\S]*?<\/div>/g;
  let m;
  while ((m = re.exec(body))) {
    if (m[1] !== undefined) {
      const line = decode(m[1]).replace(/\s+$/g, '');
      out.push(line.trim() ? line : '');
    } else if (m[0].includes('se-image')) {
      imageCount++;
      out.push(`[사진]`);
    }
  }
  const text = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title, text, imageCount };
}

export async function fetchNaverPost(url) {
  const { blogId, logNo } = parseNaverUrl(url);
  const target = `https://m.blog.naver.com/PostView.naver?blogId=${encodeURIComponent(blogId)}&logNo=${encodeURIComponent(logNo)}`;
  let res;
  try {
    res = await fetch(target, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        'Accept-Language': 'ko-KR,ko;q=0.9',
      },
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new Error(`네이버 블로그에 접속하지 못했어요 (${e.cause?.code || e.message}). 이 서버가 네이버에 접속할 수 없는 환경일 수 있어요. 글 전문을 복사해서 붙여넣거나 스크린샷을 등록해 주세요`);
  }
  if (!res.ok) throw new Error(`네이버 블로그 응답 오류 (HTTP ${res.status}). 비공개 글이거나 접속이 제한됐을 수 있어요`);
  const html = await res.text();
  const parsed = extractSmartEditorText(html);
  if (!parsed.text) throw new Error('본문을 찾지 못했어요. 비공개 글이거나 구형 에디터로 작성된 글일 수 있어요. 전문을 직접 붙여넣어 주세요');
  return { ...parsed, url, blogId, logNo };
}

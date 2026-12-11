// 네이버 블로그 본문 불러오기 + 대체 입력(직접 붙여넣기, PDF/TXT, 스크린샷)
// 실패하면 절대 성공한 것처럼 꾸미지 않고, 이유와 함께 BlogFetchError를 던진다.
import * as cheerio from 'cheerio';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export class BlogFetchError extends Error {
  constructor(message, code, detail) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const UA_M = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

async function fetchText(url, ua = UA, timeoutMs = 15000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': ua, 'Accept-Language': 'ko-KR,ko;q=0.9', Accept: 'text/html,application/xhtml+xml' }, redirect: 'follow', signal: ctl.signal });
    const text = await res.text();
    return { status: res.status, url: res.url, text };
  } catch (e) {
    throw new BlogFetchError(`블로그에 접속하지 못했어요 (${e.name === 'AbortError' ? '시간 초과' : e.message}). 인터넷 연결을 확인하거나 본문을 직접 붙여넣어 주세요.`, 'NETWORK', e.message);
  } finally {
    clearTimeout(timer);
  }
}

/** 다양한 네이버 블로그 URL 형식을 blogId/logNo로 정규화 */
export async function parseNaverUrl(input) {
  let raw = String(input || '').trim();
  if (!raw) throw new BlogFetchError('블로그 URL을 입력해 주세요.', 'EMPTY');
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let u;
  try { u = new URL(raw); } catch { throw new BlogFetchError('올바른 URL 형식이 아니에요.', 'BAD_URL'); }
  if (u.hostname === 'naver.me') {
    const r = await fetchText(u.href);
    u = new URL(r.url);
  }
  if (!/(^|\.)blog\.naver\.com$/.test(u.hostname)) {
    throw new BlogFetchError('네이버 블로그 주소(blog.naver.com)만 자동 분석할 수 있어요. 다른 블로그는 본문을 직접 붙여넣어 주세요.', 'NOT_NAVER');
  }
  let blogId = u.searchParams.get('blogId');
  let logNo = u.searchParams.get('logNo');
  if (!blogId || !logNo) {
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length >= 2 && /^\d+$/.test(parts[1])) { blogId = parts[0]; logNo = parts[1]; }
  }
  if (!blogId || !logNo) throw new BlogFetchError('포스팅 주소에서 글 번호를 찾지 못했어요. 글 하나의 주소(예: blog.naver.com/아이디/글번호)를 넣어 주세요.', 'NO_LOGNO');
  return { blogId, logNo, canonical: `https://blog.naver.com/${blogId}/${logNo}` };
}

function cleanText(s) {
  return String(s || '').replace(/​/g, '').replace(/ /g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/** SmartEditor ONE / 구 에디터 HTML 파싱 */
export function parseNaverHtml(html) {
  const $ = cheerio.load(html);
  const title = cleanText(
    $('.se-title-text').first().text() || $('.pcol1').first().text() || $('h3.se_textarea').first().text() ||
    $('meta[property="og:title"]').attr('content') || $('title').text().replace(/: 네이버 블로그$/, ''),
  );
  const category = cleanText($('.blog2_series a').first().text() || $('.blog_category').first().text() || $('a.pcol2').first().text() || '');
  const date = cleanText($('.se_publishDate').first().text() || $('.blog_date').first().text() || $('.date').first().text() || '');
  const author = cleanText($('.nick').first().text() || $('.blog_author').first().text() || '');

  const paragraphs = [];
  const images = [];
  const places = [];
  const container = $('.se-main-container').first();
  if (container.length) {
    container.find('.se-component').each((_, el) => {
      const c = $(el);
      const cls = c.attr('class') || '';
      if (/se-text|se-sectionTitle|se-quotation/.test(cls)) {
        c.find('.se-text-paragraph, .se-quote, .se-quotation-line').each((__, p) => {
          const t = cleanText($(p).text());
          if (t) paragraphs.push(t);
        });
      } else if (/se-image|se-imageStrip|se-imageGroup/.test(cls)) {
        c.find('img').each((__, im) => {
          const src = $(im).attr('data-lazy-src') || $(im).attr('src');
          if (src && /pstatic|blogfiles|postfiles/.test(src)) images.push(src.replace(/\?type=.*$/, '?type=w966'));
        });
        const cap = cleanText(c.find('.se-caption').text());
        if (cap) paragraphs.push(`[사진 설명] ${cap}`);
      } else if (/se-placesMap|se-map/.test(cls)) {
        const name = cleanText(c.find('.se-map-title').text());
        const address = cleanText(c.find('.se-map-address').text());
        if (name || address) places.push({ name, address });
      } else if (/se-oglink/.test(cls)) {
        const t = cleanText(c.find('.se-oglink-title').text());
        if (t) paragraphs.push(`[링크] ${t}`);
      }
    });
  } else {
    const old = $('#postViewArea, .post-view, #viewTypeSelector').first();
    if (old.length) {
      old.find('br').replaceWith('\n');
      old.find('p, div').each((_, p) => {
        const t = cleanText($(p).clone().children('p,div').remove().end().text());
        if (t) paragraphs.push(t);
      });
      old.find('img').each((_, im) => {
        const src = $(im).attr('data-lazy-src') || $(im).attr('src');
        if (src && /pstatic|blogfiles|postfiles/.test(src)) images.push(src);
      });
    }
  }
  // 중복 문단 제거
  const seen = new Set();
  const uniq = paragraphs.filter((p) => (seen.has(p) ? false : (seen.add(p), true)));
  const tags = [];
  $('.post_tag a, .tag_area a, .wrap_tag a').each((_, a) => {
    const t = cleanText($(a).text()).replace(/^#/, '');
    if (t) tags.push(t);
  });
  const bodyText = uniq.join('\n');
  const privateMsg = /비공개|권한이 없|존재하지 않는 게시물|삭제되었거나/.test($('body').text()) && bodyText.length < 50;
  return { title, category, date, author, paragraphs: uniq, text: bodyText, images, places, tags, privateMsg };
}

export async function fetchNaverPost(url) {
  const { blogId, logNo, canonical } = await parseNaverUrl(url);
  const attempts = [
    { url: `https://blog.naver.com/PostView.naver?blogId=${encodeURIComponent(blogId)}&logNo=${logNo}&redirect=Dlog&widgetTypeCall=true&directAccess=false`, ua: UA },
    { url: `https://m.blog.naver.com/PostView.naver?blogId=${encodeURIComponent(blogId)}&logNo=${logNo}`, ua: UA_M },
    { url: `https://m.blog.naver.com/${encodeURIComponent(blogId)}/${logNo}`, ua: UA_M },
  ];
  const errors = [];
  for (const a of attempts) {
    try {
      const r = await fetchText(a.url, a.ua);
      if (r.status >= 400) { errors.push(`${a.url} → HTTP ${r.status}`); continue; }
      const parsed = parseNaverHtml(r.text);
      if (parsed.privateMsg) throw new BlogFetchError('비공개 글이거나 삭제된 글이라 본문을 불러올 수 없어요. 글을 공개로 바꾸거나 본문을 직접 붙여넣어 주세요.', 'PRIVATE');
      if (parsed.text.length >= 80) {
        return { ...parsed, url: canonical, blogId, logNo, fetchedFrom: a.url, fetchedAt: new Date().toISOString() };
      }
      errors.push(`${a.url} → 본문이 비어 있음(${parsed.text.length}자)`);
    } catch (e) {
      if (e instanceof BlogFetchError && e.code === 'PRIVATE') throw e;
      errors.push(`${a.url} → ${e.message}`);
    }
  }
  throw new BlogFetchError('네이버 블로그 본문을 불러오지 못했어요. 네이버 접근 제한이나 네트워크 문제일 수 있어요. 아래 대체 방법(본문 붙여넣기·스크린샷·PDF/텍스트 파일)을 이용해 주세요.', 'FETCH_FAILED', errors);
}

/** 사용자가 붙여넣은 본문 정리 */
export function fromPastedText(text, title) {
  const t = cleanText(text);
  if (t.length < 30) throw new BlogFetchError('붙여넣은 본문이 너무 짧아요 (30자 이상 필요).', 'TOO_SHORT');
  const lines = t.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  // 제목이 없으면 앞쪽 3줄 중 8자 이상인 첫 줄을 제목으로 (카테고리명 같은 짧은 줄 건너뛰기)
  const guess = lines.slice(0, 3).find((l) => l.length >= 8 && l.length <= 80) || lines[0];
  return { title: cleanText(title) || guess.slice(0, 80), category: '', date: '', author: '', paragraphs: lines, text: lines.join('\n'), images: [], places: [], tags: [] };
}

/** 가게 이름으로 인터넷 조사한 결과 → 블로그 본문과 같은 모양 (이후 분석·기획 단계를 그대로 씀) */
export function fromPlaceResearch({ name, location, notes, research, voiceMode }) {
  const memo = cleanText(notes || '');
  const body = research.report + (memo ? `\n\n## 내 메모 (내가 직접 쓴 경험)\n${memo}` : '');
  const lines = body.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const placeName = research.found?.name || name;
  return {
    kind: 'place',
    title: placeName,
    category: research.found?.category || '',
    date: '',
    author: '',
    paragraphs: lines,
    text: lines.join('\n'),
    images: [],
    places: [{ name: placeName, address: research.found?.address || location || '' }],
    tags: [],
    userNotes: memo || null,
    voiceMode: voiceMode === 'relay' ? 'relay' : 'first',
    research: { query: { name, location: location || null }, found: research.found, sources: research.sources, costUsd: research.cost, at: new Date().toISOString() },
  };
}

/** 제품 이름으로 인터넷에서 찾은 정보 → 블로그 본문처럼 (+ 사용자 메모) */
export function fromProductResearch({ name, detail, notes, research, voiceMode }) {
  const memo = cleanText(notes || '');
  const body = research.report + (memo ? `\n\n## 내 메모 (내가 직접 써 본 경험)\n${memo}` : '');
  const lines = body.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const productName = research.found?.name || name;
  return {
    kind: 'product',
    title: productName,
    category: research.found?.category || '',
    date: '',
    author: '',
    paragraphs: lines,
    text: lines.join('\n'),
    images: [],
    places: [],
    tags: [],
    userNotes: memo || null,
    voiceMode: voiceMode === 'relay' ? 'relay' : 'first',
    research: { query: { name, detail: detail || null }, found: research.found, sources: research.sources, costUsd: research.cost, at: new Date().toISOString() },
  };
}

export async function fromDocumentFile(filePath, originalName) {
  const lower = originalName.toLowerCase();
  if (lower.endsWith('.txt') || lower.endsWith('.md')) {
    let buf = fs.readFileSync(filePath);
    let text = buf.toString('utf8');
    if (text.includes('�')) {
      try { text = new TextDecoder('euc-kr').decode(buf); } catch { /* */ }
    }
    return fromPastedText(text);
  }
  if (lower.endsWith('.pdf')) {
    const pdfParse = require('pdf-parse');
    const out = await pdfParse(fs.readFileSync(filePath));
    if (!out.text || out.text.trim().length < 30) {
      throw new BlogFetchError('PDF에서 글자를 추출하지 못했어요 (이미지로만 된 PDF일 수 있어요). 스크린샷 업로드나 본문 붙여넣기를 이용해 주세요.', 'PDF_EMPTY');
    }
    return fromPastedText(out.text);
  }
  throw new BlogFetchError('PDF 또는 TXT 파일만 올릴 수 있어요.', 'BAD_DOC');
}

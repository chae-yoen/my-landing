// 깨비의 AI 블로그 메이트 - 원고 텍스트 처리 엔진
// AI 없이도 동작하는 결정적(deterministic) 로직만 모아둔 파일
// (모바일 줄바꿈, 문체 후처리, 글자 수, 키워드 집계, 금지 표현 검사)

export const DEFAULT_LINE = { min: 10, max: 13 };

// 줄 끝에서 끊어주기 좋은 어절 (의미 단위 경계)
const CLAUSE_END = /(,|는데|은데|인데|던데|는데도|지만|면서|어서|아서|해서|라서|니까|으니|하니|더니|고|며|면|서|데|게|도록|라|구요|어요|아요|에요|예요|네요|죠|요|~|!|\?)$/;

// 앞 단어와 붙여 읽는 의존명사·보조 표현 (이 단어 앞에서는 줄을 끊지 않음)
const BOUND = /^(듯|것|수|때|거|만큼|정도|편|중|뿐|대로|적|척|줄)/;

/** 문자열 길이 (공백 포함, 줄바꿈 제외) */
export function lineLength(s) {
  return [...s.replace(/\n/g, '')].length;
}

/**
 * 한 문단을 모바일용 10~13자 기준으로 줄바꿈
 * - 어절(띄어쓰기) 단위로만 끊어서 단어 중간을 자르지 않음
 * - 최소 글자 수를 넘긴 상태에서 연결어미/종결어미로 끝나는 어절이면 거기서 끊음
 */
export function wrapParagraph(text, { min = DEFAULT_LINE.min, max = DEFAULT_LINE.max } = {}) {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const candidate = cur ? `${cur} ${w}` : w;
    if (cur && lineLength(candidate) > max) {
      // '좋을 듯했어요', '먹을 수', '할 때' 처럼 의존명사 앞에서는 끊지 않고 앞 단어를 함께 넘김
      const parts = cur.split(' ');
      if (BOUND.test(w) && parts.length > 1) {
        lines.push(parts.slice(0, -1).join(' '));
        cur = `${parts[parts.length - 1]} ${w}`;
      } else {
        lines.push(cur);
        cur = w;
      }
    } else {
      cur = candidate;
    }
    const rest = words.slice(i + 1).join(' ');
    const restLen = lineLength(rest);
    // 의미 단위 경계에서 끊기 (단, 남은 내용이 너무 짧게 혼자 남지 않도록)
    if (lineLength(cur) >= min - 2 && CLAUSE_END.test(cur) && (restLen === 0 || restLen >= 4) && !BOUND.test(words[i + 1] || '')) {
      lines.push(cur);
      cur = '';
    }
  }
  if (cur) {
    // 마지막 줄이 너무 짧으면(3자 이하) 앞줄에 붙일 수 있으면 붙임
    if (lines.length && lineLength(cur) <= 3 && lineLength(`${lines[lines.length - 1]} ${cur}`) <= max + 2) {
      lines[lines.length - 1] = `${lines[lines.length - 1]} ${cur}`;
    } else {
      lines.push(cur);
    }
  }
  return lines;
}

/**
 * 문단의 기존 줄바꿈을 존중하되, 기준을 크게 벗어난 줄만 다시 줄바꿈
 * 그리고 한 문단이 너무 길면(줄 수 초과) 2~4줄 단위 문단으로 나눔
 */
export function reflowParagraph(text, opts = {}) {
  const min = opts.min ?? DEFAULT_LINE.min;
  const max = opts.max ?? DEFAULT_LINE.max;
  const paraMax = opts.paraMax ?? 4;
  const tolerance = Math.max(2, (opts.hardMax ?? max + 2) - max);
  const rawLines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  let lines = [];
  for (const l of rawLines) {
    if (lineLength(l) > max + tolerance) lines.push(...wrapParagraph(l, { min, max }));
    else lines.push(l);
  }
  // 너무 짧은 줄이 연속되면(한 줄씩 떨어뜨린 형태) 합쳐서 다시 감싸기
  const shortCount = lines.filter((l) => lineLength(l) < min - 4).length;
  if (lines.length >= 3 && shortCount >= Math.ceil(lines.length / 2)) {
    lines = wrapParagraph(lines.join(' '), { min, max });
  }
  // 줄 수가 너무 많으면 문단 분할 (빈 줄로 구분)
  if (lines.length <= paraMax + 1) return lines.join('\n');
  const chunks = [];
  const size = Math.max(2, Math.min(paraMax, 3));
  for (let i = 0; i < lines.length; i += size) chunks.push(lines.slice(i, i + size));
  // 마지막 조각이 한 줄이면 앞 조각에 붙임
  if (chunks.length > 1 && chunks[chunks.length - 1].length === 1) {
    chunks[chunks.length - 2].push(...chunks.pop());
  }
  return chunks.map((c) => c.join('\n')).join('\n\n');
}

/** 문장 끝 마침표 제거 + 문장 중간 마침표는 줄바꿈으로 */
export function stripPeriods(text) {
  return text
    .replace(/([가-힣ㄱ-ㅎA-Za-z0-9)\]~!?'"])\.(?!\.)[ \t]+(?=\S)/g, '$1\n')
    .replace(/([가-힣ㄱ-ㅎA-Za-z0-9)\]~!?'"])\.(?!\.)[ \t]*$/gm, '$1')
    .replace(/。/g, '');
}

/** '~고요' → '~구요', 'ㅎㅎ/ㅋㅋ' 제거 */
export function fixEndings(text) {
  return text
    .replace(/고요(?=[\s!~?,.]|$)/gm, '구요')
    .replace(/(는|던|은|인|ㄴ)데요(?=[\s!~?,.]|$)/gm, '$1데')
    .replace(/\s*[ㅎㅋ]{2,}/g, '');
}

/** AI가 만든 문단 텍스트에 문체 후처리를 모두 적용 */
const KW_JOIN = '\uE000'; // 키워드 안 띄어쓰기를 잠시 바꿔 두는 문자 (줄바꿈으로 키워드가 쪼개지지 않게)

/** 필수 키워드가 줄바꿈으로 나뉘어 있으면 한 줄로 붙이고, 키워드 안 띄어쓰기를 보호 */
export function protectKeywords(text, keywords = []) {
  let t = text;
  for (const kw of keywords.map((k) => (k || '').trim()).filter((k) => /\s/.test(k))) {
    const parts = kw.split(/\s+/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    t = t.replace(new RegExp(parts.join('\\s*\\n?\\s*'), 'g'), kw.split(/\s+/).join(KW_JOIN));
  }
  return t;
}
const unprotect = (t) => t.split(KW_JOIN).join(' ');

/** AI가 만든 문단 텍스트에 문체 후처리를 모두 적용 */
export function polishParagraph(text, opts = {}) {
  let t = (text || '').replace(/\r/g, '');
  t = t.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/^#+\s*/gm, '');
  t = stripPeriods(fixEndings(t));
  t = protectKeywords(t, opts.keywords || []);
  // 이미 빈 줄로 나뉜 하위 문단은 각각 처리
  return unprotect(
    t
      .split(/\n\s*\n/)
      .map((p) => reflowParagraph(p, opts))
      .filter(Boolean)
      .join('\n\n'),
  );
}

/** 필수 키워드가 줄바꿈으로 쪼개진 곳 */
export function findSplitKeywords(text, keywords = []) {
  const out = [];
  for (const kw of keywords.map((k) => (k || '').trim()).filter((k) => /\s/.test(k))) {
    const parts = kw.split(/\s+/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const m = (text || '').match(new RegExp(parts.join('\\s*\\n\\s*'), 'g'));
    if (m) out.push({ kw, count: m.length });
  }
  return out;
}

/** 여러 글 조각에서 반복되는 문장(줄 기준, 8자 이상) 찾기 */
export function findRepeatedLines(texts) {
  const seen = new Map();
  for (const t of texts) {
    for (const raw of (t || '').split('\n')) {
      const l = raw.trim().replace(/\s+/g, ' ');
      if ([...l.replace(/\s/g, '')].length < 8) continue;
      seen.set(l, (seen.get(l) || 0) + 1);
    }
  }
  return [...seen.entries()].filter(([, n]) => n > 1).map(([line, count]) => ({ line, count }));
}

/** 줄 길이 점검: 너무 길거나(단어가 넘침) 너무 짧게 혼자 떨어진 줄 */
export function findOddLines(text, { max = 15 } = {}) {
  const out = [];
  for (const raw of (text || '').split('\n')) {
    const l = raw.trim();
    if (!l || /^[\p{Extended_Pictographic}✅]/u.test(l)) continue;
    if (lineLength(l) > max + 3) out.push({ line: l, why: `한 줄이 ${lineLength(l)}자로 길어요` });
  }
  return out;
}

/** 공백 포함(줄바꿈 제외) / 공백 제외 글자 수 */
export function countChars(text) {
  const t = text || '';
  return {
    withSpaces: [...t.replace(/\n/g, '')].length,
    withoutSpaces: [...t.replace(/\s/g, '')].length,
  };
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 키워드 등장 횟수 (키워드 안의 띄어쓰기는 있어도/없어도 인정) */
export function countKeyword(text, keyword) {
  const kw = (keyword || '').trim();
  if (!kw || !text) return 0;
  const pattern = kw.split(/\s+/).map(escapeRegex).join('\\s*');
  const m = text.match(new RegExp(pattern, 'g'));
  return m ? m.length : 0;
}

/** 해시태그 정리: # 붙이기, 공백 제거, 중복 제거 */
export function normalizeHashtags(items) {
  const seen = new Set();
  const out = [];
  for (const raw of items || []) {
    const t = String(raw).replace(/^#+/, '').replace(/[\s#,]+/g, '').trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(`#${t}`);
  }
  return out;
}

/** 제목 정리: 장식 특수기호 제거 */
export function cleanTitle(title) {
  return (title || '')
    .replace(/[,|?!·•★☆♥♡【】\[\]「」『』<>《》"“”'‘’~:;/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const DEFAULT_BANNED = [
  '답니다', 'ㅎㅎ', '했고요', '좋았고요', '무조건 추천', '완벽 그 자체', '인생 맛집', '인생맛집',
  '오감을 사로잡', '입안 가득 펼쳐지는', '잊지 못할 미식', '단순한 식사를 넘어',
];

/** 반말 종결 탐지 (줄 끝 기준) */
const BANMAL_END = /(었다|았다|했다|였다|이었다|이다|한다|된다|있다|없다|좋다|같다|했어|좋아|있어|먹었음|했음|좋음|맛있음|있음|없음|함|임)$/;

/**
 * 문체 규칙 검사 → 경고 목록
 * @returns {{type:string, text:string, line?:string}[]}
 */
export function lintText(text, { banned = DEFAULT_BANNED } = {}) {
  const issues = [];
  const t = text || '';
  for (const b of banned) {
    if (b && countKeyword(t, b) > 0) issues.push({ type: '사용하지 않는 표현', text: b });
  }
  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
  for (const l of lines) {
    if (/[가-힣)]\.$/.test(l)) issues.push({ type: '마침표', text: '문장 끝 마침표', line: l });
    if (BANMAL_END.test(l)) issues.push({ type: '반말 종결', text: l.slice(-6), line: l });
  }
  const deyo = (t.match(/데요/g) || []).length;
  if (deyo >= 3) issues.push({ type: '반복 종결', text: `'~데요'가 ${deyo}번 사용됨` });
  if (/\*\*|__|^#+\s/m.test(t)) issues.push({ type: '서식 문자', text: '마크다운 기호' });
  // 인사말(안녕하세요~!)의 느낌표는 제외하고 계산
  const bang = (t.replace(/안녕하세요~?!/g, '').match(/!/g) || []).length;
  if (bang >= 2 && lines.length && bang / lines.length > 0.15) issues.push({ type: '느낌표 과다', text: `느낌표 ${bang}개` });
  // 같은 종결 표현 3번 연속
  const endings = lines.map((l) => (l.match(/([가-힣]{2})$/) || [])[1]).filter(Boolean);
  for (let i = 2; i < endings.length; i++) {
    if (endings[i] === endings[i - 1] && endings[i] === endings[i - 2] && /요$/.test(endings[i])) {
      issues.push({ type: '반복 종결', text: `'${endings[i]}' 3번 연속`, line: lines[i] });
      break;
    }
  }
  return issues;
}

/** 사진 번호 목록 → "사진 1~3" / "사진 1, 4, 6~7" */
export function formatPhotoRange(numbers) {
  const nums = [...new Set(numbers)].filter((n) => n > 0).sort((a, b) => a - b);
  if (!nums.length) return '';
  const parts = [];
  let start = nums[0];
  let prev = nums[0];
  for (let i = 1; i <= nums.length; i++) {
    const n = nums[i];
    if (n === prev + 1) {
      prev = n;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}~${prev}`);
    start = n;
    prev = n;
  }
  return `사진 ${parts.join(', ')}`;
}

/**
 * 참고 원고 로컬 통계 분석 (AI 없이 계산 가능한 부분)
 */
export function analyzeReferenceLocally(texts) {
  const all = texts.filter(Boolean);
  if (!all.length) return null;
  const lines = [];
  const paragraphs = [];
  const emojiCount = {};
  const endingCount = {};
  let exclaim = 0;
  let periods = 0;
  for (const t of all) {
    const paras = t.replace(/\r/g, '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    for (const p of paras) {
      const ls = p.split('\n').map((l) => l.trim()).filter(Boolean);
      paragraphs.push(ls.length);
      lines.push(...ls);
    }
    for (const e of t.match(/\p{Extended_Pictographic}/gu) || []) emojiCount[e] = (emojiCount[e] || 0) + 1;
    exclaim += (t.match(/!/g) || []).length;
    periods += (t.match(/[가-힣]\.(\s|$)/g) || []).length;
  }
  for (const l of lines) {
    const m = l.match(/([가-힣~]{2,4})[!~?]*$/);
    if (m && /(요|까|듯)$/.test(m[1])) {
      const key = m[1].slice(-3);
      endingCount[key] = (endingCount[key] || 0) + 1;
    }
  }
  const textLines = lines.filter((l) => !/^#/.test(l) && !/^\p{Extended_Pictographic}/u.test(l));
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const lens = textLines.map(lineLength).sort((a, b) => a - b);
  const pct = (p) => (lens.length ? lens[Math.floor((lens.length - 1) * p)] : 0);
  const top = (obj, n) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n);
  return {
    postCount: all.length,
    totalLines: lines.length,
    avgLineLength: Math.round(avg(lens) * 10) / 10,
    lineLengthP25: pct(0.25),
    lineLengthP75: pct(0.75),
    avgParagraphLines: Math.round(avg(paragraphs) * 10) / 10,
    topEmojis: top(emojiCount, 15),
    topEndings: top(endingCount, 15),
    exclaimPerLine: lines.length ? Math.round((exclaim / lines.length) * 100) / 100 : 0,
    periodCount: periods,
    charCount: all.reduce((s, t) => s + countChars(t).withoutSpaces, 0) / all.length,
  };
}

export const HEADING_MAX = 26; // 깨비 실제 소제목 길이(17~27자) 기준 · 이모지 빼고 공백 포함

/** 소제목 길이 (앞의 이모지 제외) */
export function headingLength(text) {
  return lineLength((text || '').replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, '').trim());
}

/** AI가 만든 소제목 정리: 줄바꿈·마침표 제거, 두 문장이면 첫 구절만 */
export function cleanHeading(text) {
  let t = (text || '').replace(/[\r\n]+/g, ' ').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  const firstSentence = t.split(/(?<=[가-힣a-zA-Z0-9)])[.!?]\s+/)[0];
  t = firstSentence.replace(/[.。]+$/, '').trim();
  return t;
}

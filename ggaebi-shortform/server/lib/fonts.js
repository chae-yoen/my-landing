// 영상 자막용 한글 폰트 레지스트리 + 메트릭 파싱
// 모든 폰트는 SIL Open Font License 1.1 — 상업적 사용, 영상 삽입(번인), 재배포 허용.
// libass(FFmpeg 자막 렌더러)는 OS/2 winAscent+winDescent 높이를 글자 크기로 쓰므로
// 브라우저 미리보기에서도 같은 비율로 변환해 자막 크기·위치를 일치시킨다.
import fs from 'node:fs';
import path from 'node:path';
import { FONTS_DIR } from './config.js';

export const FONT_LIST = [
  { id: 'pretendard-bold', file: 'Pretendard-Bold.otf', label: '프리텐다드 Bold (깔끔한 고딕)', license: 'OFL-pretendard.txt', author: 'Kil Hyung-jin (orioncactus)', kind: 'gothic' },
  { id: 'pretendard-extrabold', file: 'Pretendard-ExtraBold.otf', label: '프리텐다드 ExtraBold (굵은 고딕)', license: 'OFL-pretendard.txt', author: 'Kil Hyung-jin (orioncactus)', kind: 'gothic_bold' },
  { id: 'pretendard-regular', file: 'Pretendard-Regular.otf', label: '프리텐다드 Regular (미니멀)', license: 'OFL-pretendard.txt', author: 'Kil Hyung-jin (orioncactus)', kind: 'gothic' },
  { id: 'blackhansans', file: 'BlackHanSans-Regular.ttf', label: '검은고딕 (트렌디 볼드)', license: 'OFL-blackhansans.txt', author: 'Zess Type', kind: 'gothic_bold' },
  { id: 'dohyeon', file: 'DoHyeon-Regular.ttf', label: '도현체 (또박또박)', license: 'OFL-dohyeon.txt', author: 'Woowa Brothers', kind: 'gothic_bold' },
  { id: 'jua', file: 'Jua-Regular.ttf', label: '주아체 (귀여운 둥근체)', license: 'OFL-jua.txt', author: 'Woowa Brothers', kind: 'rounded' },
  { id: 'nanummyeongjo-bold', file: 'NanumMyeongjo-Bold.ttf', label: '나눔명조 Bold (고급 명조)', license: 'OFL-nanummyeongjo.txt', author: 'Sandoll / NAVER', kind: 'serif' },
  { id: 'nanumpen', file: 'NanumPenScript-Regular.ttf', label: '나눔손글씨 펜 (브이로그 손글씨)', license: 'OFL-nanumpenscript.txt', author: 'Sandoll / NAVER', kind: 'handwriting' },
  { id: 'gothica1-black', file: 'GothicA1-Black.ttf', label: '고딕 A1 Black (아주 굵은 임팩트)', license: 'OFL-gothica1.txt', author: 'HanYang I&C', kind: 'gothic_bold' },
  { id: 'sunflower', file: 'Sunflower-Bold.ttf', label: '해바라기 Bold (깔끔 모던)', license: 'OFL-sunflower.txt', author: 'JIKJI SOFT', kind: 'gothic' },
  { id: 'dongle', file: 'Dongle-Bold.ttf', label: '동글 Bold (요즘 감성 둥근체)', license: 'OFL-dongle.txt', author: 'Yanghee Ryu', kind: 'rounded' },
  { id: 'gaegu', file: 'Gaegu-Bold.ttf', label: '개구 Bold (귀여운 손글씨)', license: 'OFL-gaegu.txt', author: 'JIKJI SOFT', kind: 'handwriting' },
  { id: 'gugi', file: 'Gugi-Regular.ttf', label: '구기 (레트로 간판체)', license: 'OFL-gugi.txt', author: 'TAE System & Typefaces', kind: 'display' },
  { id: 'singleday', file: 'SingleDay-Regular.ttf', label: '싱글데이 (데코 손글씨)', license: 'OFL-singleday.txt', author: 'DXKorea', kind: 'display' },
  { id: 'eastseadokdo', file: 'EastSeaDokdo-Regular.ttf', label: '동해독도 (붓 손글씨)', license: 'OFL-eastseadokdo.txt', author: 'YoonDesign', kind: 'handwriting' },
  { id: 'songmyung', file: 'SongMyung-Regular.ttf', label: '송명 (클래식 명조)', license: 'OFL-songmyung.txt', author: 'JIKJI SOFT', kind: 'serif' },
  { id: 'gowundodum', file: 'GowunDodum-Regular.ttf', label: '고운돋움 (부드러운 감성 고딕)', license: 'OFL-gowundodum.txt', author: 'Yanghee Ryu', kind: 'gothic' },
  { id: 'bagelfatone', file: 'BagelFatOne-Regular.ttf', label: '베이글팻 (통통 귀여운 굵은체)', license: 'OFL-bagelfatone.txt', author: 'JAMO', kind: 'display' },
  { id: 'gasoekone', file: 'GasoekOne-Regular.ttf', label: '가석 (아주 굵은 임팩트)', license: 'OFL-gasoekone.txt', author: 'JAMO', kind: 'gothic_bold' },
  { id: 'orbit', file: 'Orbit-Regular.ttf', label: '오르빗 (테크 느낌 고딕)', license: 'OFL-orbit.txt', author: 'JAMO', kind: 'gothic' },
  { id: 'nanumbrush', file: 'NanumBrushScript-Regular.ttf', label: '나눔손글씨 붓 (힘 있는 붓펜)', license: 'OFL-nanumbrushscript.txt', author: 'Sandoll / NAVER', kind: 'handwriting' },
  { id: 'yeonsung', file: 'YeonSung-Regular.ttf', label: '연성체 (레트로 손글씨)', license: 'OFL-yeonsung.txt', author: 'Woowa Brothers', kind: 'display' },
];

function readTables(buf) {
  const numTables = buf.readUInt16BE(4);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const o = 12 + i * 16;
    tables[buf.toString('latin1', o, o + 4)] = { offset: buf.readUInt32BE(o + 8), length: buf.readUInt32BE(o + 12) };
  }
  return tables;
}

function readNames(buf, t) {
  const base = t.offset;
  const count = buf.readUInt16BE(base + 2);
  const strOff = base + buf.readUInt16BE(base + 4);
  const names = {};
  for (let i = 0; i < count; i++) {
    const r = base + 6 + i * 12;
    const platform = buf.readUInt16BE(r), encoding = buf.readUInt16BE(r + 2), lang = buf.readUInt16BE(r + 4), nameId = buf.readUInt16BE(r + 6);
    const len = buf.readUInt16BE(r + 8), off = buf.readUInt16BE(r + 10);
    if (platform === 3 && (encoding === 1 || encoding === 10)) {
      const raw = buf.subarray(strOff + off, strOff + off + len);
      let s = '';
      for (let k = 0; k + 1 < raw.length; k += 2) s += String.fromCharCode(raw.readUInt16BE(k));
      if (lang === 0x0409 || !names[nameId]) names[nameId] = s;
    }
  }
  return names;
}

let cache = null;

export function fontRegistry() {
  if (cache) return cache;
  cache = FONT_LIST.map((f) => {
    const file = path.join(FONTS_DIR, f.file);
    if (!fs.existsSync(file)) return { ...f, available: false };
    const buf = fs.readFileSync(file);
    const tables = readTables(buf);
    const head = tables.head.offset;
    const upem = buf.readUInt16BE(head + 18);
    const os2 = tables['OS/2'].offset;
    const winAscent = buf.readUInt16BE(os2 + 74);
    const winDescent = buf.readUInt16BE(os2 + 76);
    const names = readNames(buf, tables.name);
    return {
      ...f,
      available: true,
      path: file,
      url: `/fonts/${f.file}`,
      family: names[1],
      fullName: names[4],
      // ASS에서 사용할 이름: 굵기 변형이 있는 폰트는 전체 이름 사용
      assName: names[4] && names[4] !== names[1] && !/Regular$/.test(names[4]) ? names[4] : names[1],
      upem,
      winAscent,
      winDescent,
      // ASS Fontsize → CSS px 변환 비율
      emRatio: upem / (winAscent + winDescent),
      ascentRatio: winAscent / (winAscent + winDescent),
    };
  });
  return cache;
}

export function fontById(id) {
  return fontRegistry().find((f) => f.id === id) || fontRegistry()[0];
}

export function fontLicenseText(f) {
  try {
    return fs.readFileSync(path.join(FONTS_DIR, 'licenses', f.license), 'utf8');
  } catch {
    return 'SIL Open Font License 1.1';
  }
}

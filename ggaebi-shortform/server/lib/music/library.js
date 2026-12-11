// 배경음악 라이브러리: 내장 합성 음원 + 사용자 업로드 음원 관리, 라이선스 정보, 추천
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MUSIC_DIR, SFX_DIR, readJson, writeJsonAtomic } from '../config.js';
import { runFfmpeg, ffprobe } from '../ffmpeg.js';
import { TRACKS, encodeWav, trackStructure, SFX, synthesizeSfx } from './synth.js';
import { analyzeAudioFile } from './beats.js';
import { Worker } from 'node:worker_threads';

const BUILTIN = path.join(MUSIC_DIR, 'builtin');
const USER = path.join(MUSIC_DIR, 'user');
const USER_INDEX = path.join(USER, 'index.json');
const GEN = path.join(MUSIC_DIR, 'generated');

export const BUILTIN_LICENSE = {
  source: '깨비의 AI 숏폼 메이커 내장 음원 (프로그램이 직접 합성한 오리지널 곡)',
  license: '자체 생성 음원 — 외부 저작물 미포함',
  commercial: true,
  sponsored: true,
  attribution: false,
  platforms: '네이버 클립·인스타그램 릴스·유튜브 쇼츠·틱톡 모두 사용 가능 (외부 저작권자가 없으므로 Content ID 분쟁 대상 아님)',
  note: '이 PC에서 알고리즘으로 생성된 곡입니다. 출처 표기는 필요 없지만, 동일 프로그램 사용자가 같은 곡을 만들 수 있어 독점 사용권은 없습니다.',
};

let buildPromise = null;
const status = { building: false, done: 0, total: TRACKS.length + SFX.length, error: null };

export function libraryStatus() {
  return { ...status };
}

/** 합성(별도 스레드) → 음량 -16 LUFS로 고정 맞춤 → 봉우리만 살짝 눌러서(-1.5dB) mp3로. 돌려주는 값: 곡 구조(박자·구간) */
function synthInWorker(def) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./synthWorker.js', import.meta.url), { workerData: { def } });
    w.once('message', resolve);
    w.once('error', reject);
    w.once('exit', (code) => { if (code) reject(new Error(`곡 합성 스레드가 멈췄어요 (${code})`)); });
  });
}
async function renderTrackMp3(def, mp3Path) {
  const out = await synthInWorker(def);
  const wav = mp3Path.replace(/\.mp3$/, '.wav');
  fs.writeFileSync(wav, encodeWav([out.left, out.right], out.sampleRate));
  try {
    await runFfmpeg(['-i', wav, '-af', 'alimiter=limit=0.84:level=0:attack=5:release=50', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '192k', mp3Path]);
  } finally { try { fs.unlinkSync(wav); } catch { /* */ } }
  return out.structure;
}

export function ensureBuiltinLibrary() {
  if (buildPromise) return buildPromise;
  buildPromise = (async () => {
    status.building = true;
    try {
      for (const def of TRACKS) {
        const mp3 = path.join(BUILTIN, `${def.id}.mp3`);
        const meta = path.join(BUILTIN, `${def.id}.json`);
        if (!fs.existsSync(mp3) || !fs.existsSync(meta)) {
          const st = await renderTrackMp3(def, mp3);
          writeJsonAtomic(meta, {
            bpm: def.bpm, beats: st.beats, sections: st.sections, beatInterval: st.beatInterval,
            duration: +ffprobe(mp3).duration.toFixed(2), analysis: 'generator-exact',
          });
        }
        status.done++;
        await new Promise((r) => setImmediate(r));
      }
      for (const s of SFX) {
        const wav = path.join(SFX_DIR, `${s.id}.wav`);
        if (!fs.existsSync(wav)) {
          const out = synthesizeSfx(s.id);
          fs.writeFileSync(wav, encodeWav([out.left, out.right], out.sampleRate));
        }
        status.done++;
      }
    } catch (e) {
      status.error = e.message;
      buildPromise = null;
      throw e;
    } finally {
      status.building = false;
    }
  })();
  return buildPromise;
}

export function listBuiltin() {
  return TRACKS.map((def) => {
    const meta = readJson(path.join(BUILTIN, `${def.id}.json`), null);
    const st = trackStructure(def);
    return {
      id: def.id,
      kind: 'builtin',
      title: def.title,
      style: def.style,
      key: def.key,
      category: def.category,
      mood: def.mood,
      bpm: def.bpm,
      duration: meta?.duration || +(st.total).toFixed(2),
      sections: st.sections,
      beats: st.beats,
      ready: !!meta && fs.existsSync(path.join(BUILTIN, `${def.id}.mp3`)),
      file: path.join(BUILTIN, `${def.id}.mp3`),
      url: `/media/music/builtin/${def.id}.mp3`,
      licenseInfo: BUILTIN_LICENSE,
    };
  });
}

export function listUserTracks() {
  return readJson(USER_INDEX, []).map((t) => ({ ...t, file: path.join(USER, t.fileName), url: `/media/music/user/${encodeURIComponent(t.fileName)}`, ready: true }));
}

export function allTracks() {
  return [...listGenerated(), ...listBuiltin(), ...listUserTracks()];
}

export function getTrack(id) {
  return allTracks().find((t) => t.id === id) || null;
}

export async function addUserTrack(tmpPath, originalName, licenseInfo) {
  const id = `user-${Date.now().toString(36)}`;
  const ext = (path.extname(originalName) || '.mp3').toLowerCase();
  const fileName = `${id}${ext === '.mp3' ? '.mp3' : '.m4a'}`;
  const dest = path.join(USER, fileName);
  if (ext === '.mp3') fs.copyFileSync(tmpPath, dest);
  else await runFfmpeg(['-i', tmpPath, '-vn', '-c:a', 'aac', '-b:a', '192k', dest]);
  const probe = ffprobe(dest);
  const analysis = await analyzeAudioFile(dest);
  const rec = {
    id,
    kind: 'user',
    title: licenseInfo?.title || path.basename(originalName, ext),
    category: licenseInfo?.category || '사용자 업로드',
    mood: [],
    bpm: analysis.bpm,
    beats: analysis.beats,
    sections: analysis.sections,
    energy: analysis.energy,
    duration: +probe.duration.toFixed(2),
    fileName,
    licenseInfo: {
      source: licenseInfo?.source || '사용자 업로드 (출처 미입력)',
      license: licenseInfo?.license || '미확인',
      commercial: licenseInfo?.commercial === true || licenseInfo?.commercial === 'true' ? true : licenseInfo?.commercial === 'false' ? false : null,
      sponsored: null,
      attribution: licenseInfo?.attribution === true || licenseInfo?.attribution === 'true',
      platforms: licenseInfo?.platforms || '확인 필요',
      note: '사용자가 업로드한 음원입니다. 라이선스는 프로그램이 확인할 수 없으므로 직접 확인해 주세요. (무료 음원이라도 상업적·협찬 사용이 제한될 수 있습니다)',
    },
    analysis: analysis.method,
  };
  const idx = readJson(USER_INDEX, []);
  idx.push(rec);
  writeJsonAtomic(USER_INDEX, idx);
  return rec;
}

export function updateUserTrack(id, patch) {
  const idx = readJson(USER_INDEX, []);
  const t = idx.find((x) => x.id === id);
  if (!t) throw new Error('음원을 찾을 수 없습니다');
  if (patch.title) t.title = patch.title;
  if (patch.licenseInfo) t.licenseInfo = { ...t.licenseInfo, ...patch.licenseInfo };
  writeJsonAtomic(USER_INDEX, idx);
  return t;
}

export function deleteUserTrack(id) {
  const idx = readJson(USER_INDEX, []);
  const t = idx.find((x) => x.id === id);
  if (!t) return false;
  try { fs.unlinkSync(path.join(USER, t.fileName)); } catch { /* */ }
  writeJsonAtomic(USER_INDEX, idx.filter((x) => x.id !== id));
  return true;
}

export function listSfx() {
  return SFX.map((s) => ({ ...s, url: `/media/sfx/${s.id}.wav`, file: path.join(SFX_DIR, `${s.id}.wav`), license: BUILTIN_LICENSE.license }));
}

// 영상 스타일 → 어울리는 음악 카테고리 (우선순위 순)
const STYLE_MUSIC = {
  emotional: ['감성적인 피아노', '잔잔한 재즈', '로파이 음악', '경쾌한 어쿠스틱'],
  trendy: ['트렌디한 팝 스타일', '리듬감 있는 숏폼 음악', '여행 브이로그 음악'],
  premium: ['세련된 라운지 음악', '잔잔한 재즈', '고급스러운 클래식 스타일', '감성적인 피아노'],
  cute: ['귀엽고 발랄한 음악', '경쾌한 어쿠스틱', '트렌디한 팝 스타일'],
  cinematic: ['시네마틱 음악', '감성적인 피아노', '세련된 라운지 음악'],
  info: ['로파이 음악', '경쾌한 어쿠스틱', '트렌디한 팝 스타일'],
  vlog: ['여행 브이로그 음악', '경쾌한 어쿠스틱', '로파이 음악'],
  unboxing: ['리듬감 있는 숏폼 음악', '트렌디한 팝 스타일', '로파이 음악'],
  tech: ['리듬감 있는 숏폼 음악', '세련된 라운지 음악', '트렌디한 팝 스타일'],
  beauty: ['세련된 라운지 음악', '감성적인 피아노', '트렌디한 팝 스타일'],
  calm: ['로파이 음악', '감성적인 피아노', '잔잔한 재즈'],
  retro: ['잔잔한 재즈', '로파이 음악', '세련된 라운지 음악'],
  editorial: ['세련된 라운지 음악', '고급스러운 클래식 스타일', '감성적인 피아노'],
  popart: ['리듬감 있는 숏폼 음악', '트렌디한 팝 스타일', '귀엽고 발랄한 음악'],
  cozy: ['경쾌한 어쿠스틱', '로파이 음악', '감성적인 피아노'],
  night: ['세련된 라운지 음악', '시네마틱 음악', '리듬감 있는 숏폼 음악'],
};

export function recommendTracks(styleId, { category, moods = [], aiCategories = [], avoid = [] } = {}, count = 5) {
  const prefs = [...aiCategories, ...(STYLE_MUSIC[styleId] || STYLE_MUSIC.emotional)];
  if (category === 'cafe') prefs.push('경쾌한 어쿠스틱', '로파이 음악');
  if (category === 'hotel') prefs.unshift('세련된 라운지 음악');
  if (category === 'travel') prefs.unshift('여행 브이로그 음악');
  if (category === 'product') prefs.push('리듬감 있는 숏폼 음악', '로파이 음악');
  const tracks = allTracks().filter((t) => t.kind === 'builtin');
  const scored = tracks.map((t) => {
    let s = 0;
    const i = prefs.indexOf(t.category);
    if (i >= 0) s += 10 - i;
    for (const m of moods) if (t.mood?.some((x) => m.includes(x) || x.includes(m))) s += 1.5;
    const ri = avoid.indexOf(t.id);
    if (ri >= 0) s -= ri === 0 ? 30 : ri < 3 ? 14 : 6; // 최근 영상에 쓴 곡은 뒤로
    return { t, s };
  }).sort((a, b) => b.s - a.s);
  const out = [];
  const usedCat = new Set();
  for (const { t } of scored) {
    if (out.length >= count) break;
    if (usedCat.has(t.category) && out.length < 3) continue;
    usedCat.add(t.category);
    out.push(t);
  }
  for (const { t } of scored) if (out.length < count && !out.includes(t)) out.push(t);
  return out.map((t, i) => ({ id: t.id, rank: i + 1, reason: i === 0 ? '영상 스타일과 가장 잘 어울리는 분위기' : `${t.category} 계열 대안` }));
}

// ---------------- 영상마다 새로 만드는 배경음악 ----------------
// 외부 AI 음악 서비스가 아니라, 이 프로그램의 합성기로 장르·빠르기·조성·코드 진행·멜로디 동기를
// 영상 분위기(AI 분석 결과의 음악 분위기·카테고리·영상 스타일)에 맞게 새로 정해 매번 다른 곡을 만든다.
export const GENERATED_LICENSE = {
  ...BUILTIN_LICENSE,
  source: '깨비의 AI 숏폼 메이커가 이 영상을 위해 새로 만든 곡 (프로그램 합성)',
  note: '영상 분위기에 맞춰 장르·빠르기·조성·코드 진행·멜로디를 새로 정해 이 PC에서 합성한 곡이에요. 외부 음원은 전혀 쓰지 않았어요.',
};

const CATEGORY_STYLES = {
  '감성적인 피아노': ['piano'],
  '잔잔한 재즈': ['jazz', 'bossa'],
  '세련된 라운지 음악': ['lounge', 'house', 'citypop'],
  '트렌디한 팝 스타일': ['pop', 'citypop', 'house'],
  '경쾌한 어쿠스틱': ['acoustic', 'bossa'],
  '귀엽고 발랄한 음악': ['cute'],
  '시네마틱 음악': ['cinematic'],
  '여행 브이로그 음악': ['travel', 'citypop', 'acoustic'],
  '고급스러운 클래식 스타일': ['classical', 'piano'],
  '리듬감 있는 숏폼 음악': ['rhythm', 'house', 'pop'],
  '로파이 음악': ['lofi'],
};
const STYLE_INFO = {
  piano: { bpm: [68, 84], cat: '감성적인 피아노', scales: ['major', 'major', 'minor'] },
  classical: { bpm: [78, 92], cat: '고급스러운 클래식 스타일', scales: ['major', 'minor'] },
  jazz: { bpm: [84, 100], cat: '잔잔한 재즈', scales: ['dorian', 'minor', 'major'] },
  bossa: { bpm: [92, 110], cat: '보사노바', scales: ['major', 'dorian'] },
  lounge: { bpm: [94, 108], cat: '세련된 라운지 음악', scales: ['minor', 'dorian'] },
  citypop: { bpm: [100, 116], cat: '시티팝', scales: ['major', 'dorian'] },
  house: { bpm: [116, 124], cat: '칠 하우스', scales: ['minor', 'dorian', 'major'] },
  pop: { bpm: [112, 126], cat: '트렌디한 팝 스타일', scales: ['major', 'minor'] },
  rhythm: { bpm: [120, 132], cat: '리듬감 있는 숏폼 음악', scales: ['minor', 'major'] },
  travel: { bpm: [104, 118], cat: '여행 브이로그 음악', scales: ['major'] },
  acoustic: { bpm: [92, 112], cat: '경쾌한 어쿠스틱', scales: ['major', 'major', 'dorian'] },
  cute: { bpm: [112, 126], cat: '귀엽고 발랄한 음악', scales: ['major'] },
  cinematic: { bpm: [64, 78], cat: '시네마틱 음악', scales: ['minor', 'major'] },
  lofi: { bpm: [70, 86], cat: '로파이 음악', scales: ['dorian', 'major', 'minor'] },
};
const PROGS = [[0, 4, 5, 3], [0, 5, 3, 4], [5, 3, 0, 4], [0, 3, 4, 0], [1, 4, 0, 5], [3, 4, 2, 5], [0, 5, 2, 6], [0, 2, 3, 4], [3, 0, 4, 5], [0, 4, 3, 4]];
const WORD_A = ['노을빛', '포근한', '반짝이는', '달콤한', '느긋한', '설레는', '보랏빛', '말랑한', '햇살 가득', '한밤의', '초록빛', '살랑이는', '은은한', '경쾌한', '몽글몽글'];
const WORD_B = ['테라스', '골목길', '창가', '디저트 타임', '주말 오후', '산책', '저녁 식탁', '여행 가방', '커피 한 잔', '라운지', '바닷바람', '도시의 밤', '브런치', '숲속 카페', '기념일'];
const BRIGHT = /밝|경쾌|발랄|귀여|설렘|신나|트렌디|활기|산뜻|여행/;
const CALM = /잔잔|차분|감성|고급|편안|분위기|저녁|몽환|시네마/;

export function listGenerated() {
  if (!fs.existsSync(GEN)) return [];
  return fs.readdirSync(GEN).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(GEN, f), null)).filter((m) => m && fs.existsSync(path.join(GEN, `${m.id}.mp3`)))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map((m) => ({ ...m, kind: 'generated', ready: true, file: path.join(GEN, `${m.id}.mp3`), url: `/media/music/generated/${m.id}.mp3`, licenseInfo: GENERATED_LICENSE }));
}

export function deleteGeneratedTrack(id) {
  if (!/^gen-[a-z0-9]+$/.test(id)) return false;
  let ok = false;
  for (const ext of ['mp3', 'json']) { try { fs.unlinkSync(path.join(GEN, `${id}.${ext}`)); ok = true; } catch { /* */ } }
  return ok;
}

/** 영상 분위기에 맞는 새 곡의 설계도(장르·빠르기·조성·코드 진행·씨앗)를 정한다. avoid: 최근에 쓴 곡 id */
export function designTrack({ styleId, category, moods = [], aiCategories = [], avoid = [] } = {}) {
  const prefs = [...aiCategories, ...(STYLE_MUSIC[styleId] || STYLE_MUSIC.emotional)];
  if (category === 'cafe') prefs.push('경쾌한 어쿠스틱', '로파이 음악');
  if (category === 'hotel') prefs.unshift('세련된 라운지 음악');
  if (category === 'travel') prefs.unshift('여행 브이로그 음악');
  if (category === 'product') prefs.push('리듬감 있는 숏폼 음악', '로파이 음악');
  const recent = avoid.map((id) => getTrack(id)).filter(Boolean);
  const recentStyles = recent.map((t) => t.style || STYLE_FROM_BUILTIN[t.id]).filter(Boolean);
  // 앞 순위 카테고리의 장르일수록 가중치↑, 최근 영상에서 쓴 장르는 가중치↓ (바로 직전 장르는 거의 안 나옴)
  const weights = {};
  prefs.forEach((cat, i) => (CATEGORY_STYLES[cat] || []).forEach((st, k) => { weights[st] = (weights[st] || 0) + Math.max(0.5, 6 - i) / (k + 1); }));
  recentStyles.forEach((st, i) => { if (weights[st]) weights[st] *= i === 0 ? 0.08 : i < 3 ? 0.35 : 0.7; });
  const entries = Object.entries(weights);
  const seed = crypto.randomBytes(4).readUInt32BE(0) || 7;
  let pick = Math.random() * entries.reduce((a, [, w]) => a + w, 0);
  let style = entries[0]?.[0] || 'piano';
  for (const [st, w] of entries) { pick -= w; if (pick <= 0) { style = st; break; } }
  const info = STYLE_INFO[style];
  const moodText = moods.join(' ');
  let scales = info.scales;
  if (BRIGHT.test(moodText)) scales = scales.filter((x) => x !== 'minor').concat(['major']);
  else if (CALM.test(moodText) && style !== 'cute' && style !== 'travel') scales = scales.concat(['dorian']);
  const rnd = (a) => a[Math.floor(Math.random() * a.length)];
  const recentKeys = recent.map((t) => t.key).filter(Boolean);
  let key = 50 + Math.floor(Math.random() * 18);
  if (recentKeys.includes(key)) key = 50 + ((key - 50 + 5) % 18);
  const recentBpm = recent.map((t) => t.bpm);
  let bpm = info.bpm[0] + Math.round(Math.random() * (info.bpm[1] - info.bpm[0]));
  if (recentBpm.some((b) => Math.abs(b - bpm) < 3)) bpm = Math.min(info.bpm[1] + 4, bpm + 5);
  const id = `gen-${Date.now().toString(36)}${seed.toString(36).slice(0, 4)}`;
  return {
    id, title: `${rnd(WORD_A)} ${rnd(WORD_B)}`, category: info.cat, style,
    mood: [...new Set([...(moods || []).slice(0, 3), '새로 만든 곡'])], bpm, key, scale: rnd(scales), prog: rnd(PROGS), seed,
  };
}
const STYLE_FROM_BUILTIN = Object.fromEntries(TRACKS.map((t) => [t.id, t.style]));

/** 설계도대로 곡을 합성해 저장하고 트랙 정보를 돌려준다 (약 2~4초) */
export async function generateTrack(opts = {}) {
  const def = designTrack(opts);
  fs.mkdirSync(GEN, { recursive: true });
  const mp3 = path.join(GEN, `${def.id}.mp3`);
  const st = await renderTrackMp3(def, mp3);
  writeJsonAtomic(path.join(GEN, `${def.id}.json`), {
    ...def, projectId: opts.projectId || null, createdAt: new Date().toISOString(),
    beats: st.beats, sections: st.sections, beatInterval: st.beatInterval,
    duration: +ffprobe(mp3).duration.toFixed(2), analysis: 'generator-exact',
  });
  return getTrack(def.id);
}

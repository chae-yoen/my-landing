// 배경음악 라이브러리: 내장 합성 음원 + 사용자 업로드 음원 관리, 라이선스 정보, 추천
import fs from 'node:fs';
import path from 'node:path';
import { MUSIC_DIR, SFX_DIR, readJson, writeJsonAtomic } from '../config.js';
import { runFfmpeg, ffprobe } from '../ffmpeg.js';
import { TRACKS, synthesizeTrack, encodeWav, trackStructure, SFX, synthesizeSfx } from './synth.js';
import { analyzeAudioFile } from './beats.js';

const BUILTIN = path.join(MUSIC_DIR, 'builtin');
const USER = path.join(MUSIC_DIR, 'user');
const USER_INDEX = path.join(USER, 'index.json');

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

async function encodeMp3(wavPath, mp3Path) {
  await runFfmpeg(['-i', wavPath, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '192k', mp3Path]);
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
          const out = synthesizeTrack(def);
          const wav = path.join(BUILTIN, `${def.id}.wav`);
          fs.writeFileSync(wav, encodeWav([out.left, out.right], out.sampleRate));
          await encodeMp3(wav, mp3);
          fs.unlinkSync(wav);
          const st = out.structure;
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
  return [...listBuiltin(), ...listUserTracks()];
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
};

export function recommendTracks(styleId, { category, moods = [], aiCategories = [] } = {}, count = 5) {
  const prefs = [...aiCategories, ...(STYLE_MUSIC[styleId] || STYLE_MUSIC.emotional)];
  if (category === 'cafe') prefs.push('경쾌한 어쿠스틱', '로파이 음악');
  if (category === 'hotel') prefs.unshift('세련된 라운지 음악');
  if (category === 'travel') prefs.unshift('여행 브이로그 음악');
  const tracks = allTracks().filter((t) => t.kind === 'builtin');
  const scored = tracks.map((t) => {
    let s = 0;
    const i = prefs.indexOf(t.category);
    if (i >= 0) s += 10 - i;
    for (const m of moods) if (t.mood?.some((x) => m.includes(x) || x.includes(m))) s += 1.5;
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

// 캡컷 편집용 소스 패키지(ZIP) 생성
// 캡컷은 외부 프로젝트를 만드는 공식 API가 없어(2026-12 확인), 캡컷에서 바로 가져다 쓸 수 있는
// 개별 파일(장면 클립·자막 SRT·음악·효과음·내레이션)과 편집 정보를 한 ZIP으로 제공한다.
import fs from 'node:fs';
import path from 'node:path';
import { ZipArchive } from 'archiver';
import { projectDir } from './store.js';
import { prepareClips, composeFinal, exportSceneClips, writeSubtitleFiles, VARIANTS } from './render.js';
import { layoutScenes, TRANSITIONS, MOTIONS, captionForScene, captionScenes } from '../../shared/timeline.js';
import { getTrack, listSfx } from './music/library.js';
import { fontById, fontLicenseText } from './fonts.js';
import { runFfmpeg } from './ffmpeg.js';

function safe(s) {
  return String(s || '').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'untitled';
}

export function timelineJson(p, tl) {
  const layout = layoutScenes(tl.scenes);
  const mediaById = Object.fromEntries(p.media.map((m) => [m.id, m]));
  return {
    generator: '깨비의 AI 숏폼 메이커',
    notice: '이 JSON은 편집 정보 기록용입니다. 캡컷(CapCut) 프로젝트 파일이 아니며 캡컷에서 직접 열 수 없습니다. README의 가져오기 방법을 참고하세요.',
    createdAt: new Date().toISOString(),
    video: { width: tl.width, height: tl.height, fps: tl.fps, duration: layout.total, aspect: '9:16', codec: 'H.264', audio: 'AAC', platform: tl.platformLabel },
    style: tl.styleId,
    scenes: tl.scenes.map((s, i) => {
      const m = mediaById[s.mediaId];
      return {
        index: i + 1,
        file: `02_장면클립/${String(i + 1).padStart(2, '0')}_${s.label}.mp4`,
        source: m ? `03_원본소스/${m.id}_${safe(m.originalName)}` : null,
        purpose: s.purpose,
        start: layout.items[i].start,
        end: layout.items[i].end,
        duration: s.duration,
        motion: { type: s.motion?.type, label: MOTIONS[s.motion?.type], intensity: s.motion?.intensity },
        fit: s.fit,
        focus: s.focus,
        speed: s.speed,
        trimIn: s.trimIn,
        transitionOut: { type: s.transitionOut?.type, label: TRANSITIONS[s.transitionOut?.type]?.label, duration: s.transitionOut?.duration },
        color: s.color || tl.color,
      };
    }),
    captions: tl.captions.map((c) => ({ start: c.start, end: c.end, text: c.lines.join('\n'), highlight: c.highlight, position: c.position, isHook: !!c.isHook, scenes: captionScenes(c).map((id) => tl.scenes.findIndex((s) => s.id === id) + 1).filter((n) => n > 0) })),
    texts: (tl.texts || []).map((t) => ({ kind: t.kind, text: t.lines.join('\n'), start: t.start, end: t.end, position: t.position })),
    subtitleStyle: { ...tl.subtitleStyle, fontName: fontById(tl.subtitleStyle.font).family, fontFile: `07_폰트/${fontById(tl.subtitleStyle.font).file}` },
    music: tl.music?.enabled ? { ...tl.music, file: '04_오디오/background_music.mp3', title: getTrack(tl.music.trackId)?.title } : null,
    sfx: (tl.sfx || []).map((f) => ({ ...f, file: `04_오디오/sfx/${f.type}.wav` })),
    narration: tl.narration?.enabled ? tl.narration.segments.map((s, i) => ({ start: s.start, duration: s.duration, text: s.text, file: s.file ? `04_오디오/narration/${String(i + 1).padStart(2, '0')}.mp3` : null })) : [],
  };
}

function guideText(p, tl, files) {
  const total = layoutScenes(tl.scenes).total;
  const lines = [];
  lines.push('깨비의 AI 숏폼 메이커 — 캡컷(CapCut) 편집 이어하기 안내', '='.repeat(48), '');
  lines.push(`영상: ${p.title || ''}  (${total.toFixed(1)}초, 1080x1920, 30fps)`, '');
  lines.push('■ 먼저 알아두기');
  lines.push('- 2026년 12월 기준, 캡컷은 외부 프로그램이 편집 프로젝트를 만들거나 계정에 보내는 공식 API를 제공하지 않아요.');
  lines.push('- 그래서 이 ZIP에는 캡컷에서 바로 불러올 수 있는 "개별 파일"을 장면 순서대로 담았어요.');
  lines.push('- timeline.json은 편집 정보 기록용이며 캡컷 프로젝트 파일이 아니에요.', '');
  lines.push('■ 방법 A — 완성 영상에 살짝만 손보기 (가장 쉬움)');
  lines.push('1. 캡컷 실행 → [새 프로젝트] → 01_완성영상/ 의 "완성영상.mp4" 추가');
  lines.push('2. 원하는 부분만 자르기·텍스트 추가 후 내보내기', '');
  lines.push('■ 방법 B — 장면·자막·음악을 따로 편집하기 (추천)');
  lines.push('1. 캡컷 데스크톱(PC) 실행 → [새 프로젝트]');
  lines.push('2. 02_장면클립/ 폴더의 파일을 이름 순서(01, 02, 03…)대로 모두 선택해 타임라인에 끌어다 놓기');
  lines.push('   → 각 클립은 정확한 장면 길이로 잘려 있어 이어 붙이면 원래 영상과 같은 타이밍이 돼요.');
  lines.push('3. 화면 비율을 9:16으로 설정 (캔버스 → 9:16)');
  lines.push('4. 자막: [캡션(텍스트)] → [자막 가져오기/Import captions] → 05_자막/subtitles.srt 선택');
  lines.push('   → 장면별 자막이 시간에 맞춰 들어와요. 폰트·색은 캡컷에서 원하는 대로 바꿀 수 있어요.');
  lines.push('   (캡컷 모바일 앱은 SRT 가져오기를 지원하지 않을 수 있어요. PC/웹에서 가져온 뒤 클라우드로 동기화하세요.)');
  lines.push('5. 배경음악: 04_오디오/background_music.mp3 를 오디오 트랙 0초 위치에 추가');
  lines.push('   → 이미 영상 길이에 맞춰 잘리고 페이드 인/아웃이 적용되어 있어요.');
  lines.push('6. 효과음: 04_오디오/sfx_timeline.txt 에 적힌 시간에 04_오디오/sfx/ 파일을 배치 (선택)');
  if (tl.narration?.enabled) lines.push('7. 내레이션: 04_오디오/narration/ 의 파일을 narration_timeline.txt 시간에 배치');
  lines.push('8. 화면 전환: 아래 "장면 구성표"를 참고해 캡컷 [전환] 메뉴에서 비슷한 효과를 넣어 주세요.');
  if (tl.scenes[0]?.isCover) lines.push(`9. 커버: 첫 장면(01_커버.mp4, ${tl.scenes[0].duration.toFixed(2)}초)이 썸네일용 커버예요. 08_커버/커버.png는 릴스·쇼츠 커버(썸네일) 업로드용 이미지예요.`);
  lines.push('');
  lines.push('■ 캡컷 휴대폰 앱에서 편집하고 싶다면');
  lines.push('- ZIP을 PC에서 풀고 파일을 휴대폰(사진첩/파일 앱)으로 옮긴 뒤 캡컷 앱 [새 프로젝트]에서 장면 클립을 순서대로 선택하세요.', '');
  lines.push('■ 장면 구성표');
  const layout = layoutScenes(tl.scenes);
  tl.scenes.forEach((s, i) => {
    const it = layout.items[i];
    const cap0 = captionForScene(tl, s.id);
    const cap = cap0 && captionScenes(cap0)[0] === s.id ? cap0 : null; // 묶음 자막은 첫 장면에만 표시
    lines.push(`${String(i + 1).padStart(2, '0')}. ${it.start.toFixed(2)}s ~ ${it.end.toFixed(2)}s  [${s.label}] 움직임: ${MOTIONS[s.motion?.type] || s.motion?.type} / 다음 전환: ${TRANSITIONS[s.transitionOut?.type]?.label || '컷'}${s.transitionOut?.duration ? ` ${s.transitionOut.duration}초` : ''}${cap ? ` / 자막: "${cap.lines.join(' ')}"` : ''}`);
  });
  lines.push('', '■ 폴더 안내');
  for (const f of files) lines.push(`- ${f}`);
  lines.push('', '■ 라이선스');
  lines.push('- 음악·효과음·폰트 라이선스는 06_라이선스/ 폴더를 확인하세요.');
  lines.push('- 사용자가 직접 업로드한 음악은 프로그램이 라이선스를 확인할 수 없으니 직접 확인해 주세요.');
  return lines.join('\n');
}

/**
 * 캡컷 편집용 ZIP 생성
 */
export async function buildCapcutPackage(p, { signal, onProgress } = {}) {
  const tl = p.timeline;
  const dir = projectDir(p.id);
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const work = path.join(dir, 'exports', `pkg_${stamp}`);
  fs.mkdirSync(work, { recursive: true });
  const step = (f, s) => onProgress?.(f, s);

  step(0.02, '장면 클립 준비 중');
  const clipsInfo = await prepareClips(p, tl, { signal, onProgress: (f) => step(0.02 + f * 0.35, '장면 클립 준비 중') });
  const d1 = path.join(work, '01_완성영상');
  fs.mkdirSync(d1, { recursive: true });
  const variantsToMake = [['full', '완성영상.mp4'], ['nosubs', '자막없는영상.mp4'], ['nomusic', '음악없는영상.mp4']];
  if (tl.narration?.enabled && tl.narration.segments.some((s) => s.file)) variantsToMake.push(['nonarration', '내레이션없는영상.mp4']);
  for (let i = 0; i < variantsToMake.length; i++) {
    const [v, name] = variantsToMake[i];
    const base = 0.37 + (i / variantsToMake.length) * 0.4;
    await composeFinal(p, tl, clipsInfo, v, path.join(d1, name), { signal, onProgress: (f) => step(base + f * (0.4 / variantsToMake.length), `${VARIANTS[v].label} 만드는 중`) });
  }
  try {
    const { extractCoverImages } = await import('./pipeline.js');
    await extractCoverImages(tl, path.join(d1, '완성영상.mp4'), path.join(work, '08_커버'), '커버');
  } catch { /* 커버 추출 실패는 패키지 생성을 막지 않음 */ }
  step(0.78, '장면별 클립 내보내는 중');
  await exportSceneClips(p, tl, clipsInfo, path.join(work, '02_장면클립'), { signal, onProgress: (f) => step(0.78 + f * 0.1, '장면별 클립 내보내는 중') });

  // 원본 소스
  const d3 = path.join(work, '03_원본소스');
  fs.mkdirSync(d3, { recursive: true });
  const usedIds = new Set(tl.scenes.map((s) => s.mediaId));
  for (const m of p.media.filter((x) => usedIds.has(x.id))) {
    fs.copyFileSync(path.join(dir, m.originalFile), path.join(d3, `${m.id}_${safe(m.originalName)}`));
  }

  // 오디오
  step(0.9, '오디오·자막 정리 중');
  const d4 = path.join(work, '04_오디오');
  fs.mkdirSync(path.join(d4, 'sfx'), { recursive: true });
  const total = clipsInfo.layout.total;
  if (tl.music?.enabled && tl.music.trackId) {
    const track = getTrack(tl.music.trackId);
    if (track) {
      const loop = tl.music.offset + total > track.duration - 0.2;
      await runFfmpeg([...(loop ? ['-stream_loop', '-1'] : []), '-ss', String(tl.music.offset || 0), '-i', track.file, '-t', total.toFixed(3),
        '-af', `afade=t=in:st=0:d=${tl.music.fadeIn ?? 0.8},afade=t=out:st=${Math.max(0, total - (tl.music.fadeOut ?? 1.5)).toFixed(3)}:d=${tl.music.fadeOut ?? 1.5},volume=${tl.music.volume ?? 0.8}`,
        '-c:a', 'libmp3lame', '-b:a', '192k', path.join(d4, 'background_music.mp3')], { signal });
      fs.copyFileSync(track.file, path.join(d4, `원곡_${safe(track.title)}${path.extname(track.file)}`));
    }
  }
  const sfxLib = Object.fromEntries(listSfx().map((s) => [s.id, s]));
  const sfxLines = ['효과음 배치표 (영상 시작 기준 초)'];
  for (const fx of tl.sfx || []) {
    const s = sfxLib[fx.type];
    if (!s) continue;
    const dest = path.join(d4, 'sfx', `${fx.type}.wav`);
    if (!fs.existsSync(dest)) fs.copyFileSync(s.file, dest);
    sfxLines.push(`${fx.time.toFixed(2)}s  ${s.title} (sfx/${fx.type}.wav)  볼륨 ${Math.round((fx.volume ?? 0.5) * 100)}%`);
  }
  fs.writeFileSync(path.join(d4, 'sfx_timeline.txt'), sfxLines.join('\n'));
  if (tl.narration?.enabled) {
    const nd = path.join(d4, 'narration');
    fs.mkdirSync(nd, { recursive: true });
    const nl = ['내레이션 배치표'];
    tl.narration.segments.forEach((s, i) => {
      if (!s.file) return;
      const name = `${String(i + 1).padStart(2, '0')}.mp3`;
      fs.copyFileSync(path.join(dir, s.file), path.join(nd, name));
      nl.push(`${s.start.toFixed(2)}s  ${name}  "${s.text}"`);
    });
    fs.writeFileSync(path.join(d4, 'narration_timeline.txt'), nl.join('\n'));
  }

  // 자막
  writeSubtitleFiles(tl, path.join(work, '05_자막'));

  // 라이선스
  const d6 = path.join(work, '06_라이선스');
  fs.mkdirSync(d6, { recursive: true });
  const lic = [];
  if (tl.music?.enabled) {
    const t = getTrack(tl.music.trackId);
    if (t) lic.push(`[배경음악] ${t.title}\n출처: ${t.licenseInfo.source}\n라이선스: ${t.licenseInfo.license}\n상업적 이용: ${t.licenseInfo.commercial === true ? '가능' : t.licenseInfo.commercial === false ? '불가' : '확인 필요'}\n출처 표기: ${t.licenseInfo.attribution ? '필요' : '불필요'}\n플랫폼: ${t.licenseInfo.platforms}\n비고: ${t.licenseInfo.note}\n`);
  }
  lic.push('[효과음] 깨비의 AI 숏폼 메이커가 직접 합성한 효과음 — 상업적 이용 가능, 출처 표기 불필요\n');
  const fontsUsed = new Set([tl.subtitleStyle.font, ...(tl.texts || []).map((t) => t.font || 'pretendard-bold')]);
  const d7 = path.join(work, '07_폰트');
  fs.mkdirSync(d7, { recursive: true });
  for (const fid of fontsUsed) {
    const f = fontById(fid);
    lic.push(`[폰트] ${f.label} (${f.family}) — ${f.author}\n라이선스: SIL Open Font License 1.1 (상업적 사용·영상 삽입 허용, 폰트 파일 단독 판매 금지)\n`);
    fs.copyFileSync(f.path, path.join(d7, f.file));
    fs.writeFileSync(path.join(d6, `폰트_${f.license}`), fontLicenseText(f));
  }
  fs.writeFileSync(path.join(d6, '라이선스_정보.txt'), lic.join('\n'));

  // 타임라인 정보
  fs.writeFileSync(path.join(work, 'timeline.json'), JSON.stringify(timelineJson(p, tl), null, 2));
  const files = listFiles(work).map((f) => path.relative(work, f).split(path.sep).join('/'));
  fs.writeFileSync(path.join(work, '00_캡컷_편집_안내.txt'), `﻿${guideText(p, tl, files)}`);

  step(0.95, 'ZIP 압축 중');
  const zipName = `${safe(p.title || 'shortform').slice(0, 30)}_캡컷편집용_${stamp}.zip`;
  const zipPath = path.join(dir, 'exports', zipName);
  await zipDir(work, zipPath);
  fs.rmSync(work, { recursive: true, force: true });
  const rec = { id: `x_${stamp}`, kind: 'capcut-package', file: path.relative(dir, zipPath).split(path.sep).join('/'), name: zipName, size: fs.statSync(zipPath).size, createdAt: new Date().toISOString(), files };
  return rec;
}

function listFiles(d) {
  const out = [];
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) out.push(...listFiles(f));
    else out.push(f);
  }
  return out.sort();
}

function zipDir(src, dest) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest);
    const zip = new ZipArchive({ zlib: { level: 6 } });
    out.on('close', resolve);
    zip.on('error', reject);
    zip.pipe(out);
    zip.directory(src, false);
    zip.finalize();
  });
}

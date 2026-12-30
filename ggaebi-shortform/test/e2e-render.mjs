// 실제 영상 제작 전 과정 점검 (npm run test:e2e)
// 테스트용 합성 사진·동영상 + 샘플 블로그 HTML로: 분석 → 기획 → MP4 렌더링 → 캡컷 ZIP 생성까지 실행하고 결과 파일을 검사한다.
// ※ 샘플 데이터이며 실제 블로그·사진 분석 결과가 아님
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ggaebi-e2e-'));
process.env.GGAEBI_DATA_DIR = dataDir;
const fixDir = path.join(dataDir, 'fixtures');

const { FFMPEG, ffprobe } = await import('../server/lib/ffmpeg.js');
if (!FFMPEG) { console.error('FFmpeg 없음'); process.exit(1); }
process.env.PATH = `${path.dirname(FFMPEG.path)}${path.delimiter}${process.env.PATH}`;
execFileSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'make-fixtures.mjs'), fixDir], { stdio: 'inherit', env: { ...process.env, FFMPEG_BIN: FFMPEG.path } });

const { parseNaverHtml } = await import('../server/lib/blog.js');
const { createProject, projectDir, saveProject } = await import('../server/lib/store.js');
const { ingestFile } = await import('../server/lib/media.js');
const { analyzeBlogStep, analyzeMediaStep, planStep, renderStep, postsStep } = await import('../server/lib/pipeline.js');
const { ensureBuiltinLibrary } = await import('../server/lib/music/library.js');
const { buildCapcutPackage } = await import('../server/lib/exporter.js');

const ok = (cond, msg) => { console.log(`${cond ? '✅' : '❌'} ${msg}`); if (!cond) process.exitCode = 1; };
const t0 = Date.now();
console.log('🎵 내장 음악 준비 (처음 1회 1~2분)…');
await ensureBuiltinLibrary();

const p = createProject({ duration: 20, platform: 'reels' });
p.blogRaw = parseNaverHtml(fs.readFileSync(new URL('./fixtures/sample-blog.html', import.meta.url), 'utf8'));
for (const f of fs.readdirSync(fixDir)) p.media.push(await ingestFile(path.join(fixDir, f), f, projectDir(p.id)));
ok(p.media.length === 9, `사진·동영상 업로드 ${p.media.length}개 (HEIC 외 JPG/PNG/WEBP/MOV)`);
await analyzeBlogStep(p);
ok(!!p.blog.placeName && p.blog.menus.length >= 3, `블로그 분석 (${p.blog.analyzedBy}): ${p.blog.placeName}, 메뉴 ${p.blog.menus.length}개`);
await analyzeMediaStep(p);
ok(p.media.find((m) => m.originalName === 'blurry.jpg').flags.blurry, '흐린 사진 감지');
ok(p.media.find((m) => m.originalName === 'lowres.jpg').flags.lowRes, '저화질 사진 감지');
await planStep(p);
ok(p.timeline.scenes.length >= 4, `스토리보드 ${p.timeline.scenes.length}장면, 후킹 후보 ${p.plan.hooks.length}개`);
ok(Math.abs(p.timeline.total - 20) < 0.01, `영상 길이 ${p.timeline.total}초`);
ok(p.timeline.scenes[0].isCover && p.timeline.captions.some((c) => c.isCover), `첫 장면 커버 ${p.timeline.scenes[0].duration}초: "${p.timeline.cover.title}" (${p.timeline.cover.reason})`);
const outro = p.timeline.scenes[p.timeline.scenes.length - 1];
ok(outro.isOutro && outro.bgFile && fs.existsSync(path.join(projectDir(p.id), outro.bgFile)) && p.timeline.captions.some((c) => c.isOutro), `마무리 엔딩 ${outro.duration}초: "${p.timeline.outro.title}" / ${p.timeline.outro.sub} / ${p.timeline.outro.cta} (배경 ${p.timeline.outro.bgType})`);
ok(!p.timeline.scenes.some((s) => s.mediaId && p.media.find((m) => m.id === s.mediaId)?.flags.blurry), '흐린 사진은 장면에서 제외');
saveProject(p);
const { rec } = await renderStep(p, 'full');
const out = path.join(projectDir(p.id), rec.file);
const info = ffprobe(out);
ok(info.width === 1080 && info.height === 1920 && info.videoCodec === 'h264' && info.audioCodec === 'aac' && Math.abs(info.duration - 20) < 0.1, `MP4 렌더링 ${info.width}x${info.height} ${info.videoCodec}/${info.audioCodec} ${info.duration}s`);
ok(rec.coverPng && fs.existsSync(path.join(projectDir(p.id), rec.coverPng)), `썸네일용 커버 이미지 ${rec.coverPng}`);
p.renders.push(rec);
{
  // 저장공간: 예전 장면 클립(10분 넘은 것)은 정리되고 지금 쓰는 클립은 남음, 공간이 모자라면 알기 쉬운 오류
  const { pruneProjectClips, pruneCaches, ensureSpace, isNoSpaceError } = await import('../server/lib/diskspace.js');
  const { plannedClips } = await import('../server/lib/render.js');
  const clipDir = path.join(projectDir(p.id), 'cache', 'clips');
  const stale = path.join(clipDir, 'old_unused.mp4');
  fs.writeFileSync(stale, Buffer.alloc(1024));
  const old = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(stale, old, old);
  const cur = plannedClips(p, p.timeline, 'standard');
  pruneProjectClips(projectDir(p.id), cur.map((c) => c.file));
  ok(!fs.existsSync(stale) && cur.every((c) => fs.existsSync(c.file)), `안 쓰는 장면 클립 정리, 지금 클립 ${cur.length}개 유지`);
  fs.writeFileSync(stale, Buffer.alloc(1024));
  fs.utimesSync(stale, old, old);
  pruneCaches({ busyProjects: [] });
  ok(!fs.existsSync(stale), '서버 전체 임시 파일 정리');
  let err = null;
  try { ensureSpace(Number.MAX_SAFE_INTEGER, { busyProjects: [p.id] }); } catch (e) { err = e; }
  ok(err && isNoSpaceError(err) && /저장공간이 부족해요/.test(err.message), `공간 부족 안내: ${err?.message.slice(0, 40)}…`);
  ok(isNoSpaceError(new Error('영상 변환 중 오류가 났어요 (FFmpeg 코드 228): x')), 'FFmpeg 코드 228 = 저장공간 부족으로 인식');
}
const pkg = await buildCapcutPackage(p);
ok(pkg.files.some((f) => /^02_장면클립\/01_/.test(f)) && pkg.files.includes('05_자막/subtitles.srt') && pkg.files.includes('timeline.json') && pkg.files.includes('04_오디오/background_music.mp3') && pkg.files.includes('08_커버/커버.png') && pkg.files.some((f) => f === '02_장면클립/01_커버.mp4') && pkg.files.some((f) => /_엔딩\.mp4$/.test(f)), `캡컷 ZIP ${pkg.name} (${(pkg.size / 1e6).toFixed(1)}MB, 파일 ${pkg.files.length}개)`);
await postsStep(p);
ok(!!p.posts?.reels?.hook, `게시글 생성 (${p.posts.generatedBy})`);
saveProject(p);
console.log(`\n완성 영상: ${out}\nZIP: ${path.join(projectDir(p.id), pkg.file)}\n총 ${(Date.now() - t0) / 1000}초`);

// 영상 렌더링 엔진
// 1단계: 장면별 클립 렌더링 — 사진은 sharp로 프레임마다 서브픽셀 정밀도로 잘라(켄 번즈/줌/패닝) FFmpeg로 인코딩,
//        동영상은 FFmpeg로 자르기·속도·크롭. 결과는 캐시되어 바뀐 장면만 다시 렌더링한다.
// 2단계: 최종 합성 — 화면 전환(xfade), 자막(ASS, libass), 배경음악(비트 정렬·페이드·덕킹), 효과음, 내레이션 믹싱 → MP4(H.264/AAC)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { runFfmpeg, ffprobe } from './ffmpeg.js';
import { OUT_W, OUT_H, FPS, layoutScenes, framesOf, viewportAt, transitionDuration, TRANSITIONS, DUCK_RAMP } from '../../shared/timeline.js';
import { buildAss, buildSrt } from './subtitles.js';
import { FONTS_DIR } from './config.js';
import { projectDir } from './store.js';
import { getTrack, listSfx } from './music/library.js';
import { COLOR_PRESETS } from './styles.js';
import { overlaySvg } from '../../shared/cover.js';

const CPUS = Number(process.env.GGAEBI_CPUS) || await detectCpus(); // 이 서버가 실제로 쓸 수 있는 CPU 수

/** 클라우드(도커)에서는 os.cpus()가 서버 전체 CPU를 알려줘서, 실제 할당량(cgroup)을 먼저 읽는다 */
async function detectCpus() {
  const os = await import('node:os');
  const host = os.availableParallelism?.() || os.cpus().length || 2;
  let quota = 0;
  try {
    const [q, period] = fs.readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/); // cgroup v2: "200000 100000"
    if (q !== 'max') quota = Number(q) / Number(period);
  } catch {
    try {
      const q = Number(fs.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us', 'utf8')); // cgroup v1
      const period = Number(fs.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us', 'utf8'));
      if (q > 0 && period > 0) quota = q / period;
    } catch { /* 제한 정보 없음 */ }
  }
  const n = quota > 0 ? Math.min(host, Math.max(1, Math.floor(quota))) : host;
  // 클라우드인데 제한 정보를 못 찾으면 서버 전체 CPU를 다 쓰려 하지 않게 8개까지만
  return Math.max(1, Math.min(n, process.env.GGAEBI_CLOUD === '1' ? 8 : 16));
}
export const RENDER_CPUS = CPUS;
sharp.concurrency(Math.max(2, Math.min(8, CPUS)));
sharp.cache({ memory: 512, items: 50 });

// ---------- 캔버스 준비 (미리보기와 공유) ----------
const canvasCache = new Map(); // key -> {raw, width, height}
const CANVAS_CACHE_MAX = 3;

export function sceneCanvasKind(scene) {
  return scene.fit === 'blurFill' ? 'blurFill' : 'plain';
}

/** 배경 블러 캔버스(9:16) 이미지 생성: 흐린 배경 + 원본 전체(왜곡 없음) */
export async function blurFillCanvas(srcFile, width = 1080) {
  const height = Math.round((width * 16) / 9);
  const bg = await sharp(srcFile).resize(width, height, { fit: 'cover' }).blur(Math.max(12, width / 30)).modulate({ brightness: 0.72, saturation: 0.9 }).toBuffer();
  const fg = await sharp(srcFile).resize(width, height, { fit: 'inside' }).toBuffer({ resolveWithObject: true });
  return sharp(bg).composite([{ input: fg.data, left: Math.round((width - fg.info.width) / 2), top: Math.round((height - fg.info.height) / 2) }]).jpeg({ quality: 92 }).toBuffer();
}

async function loadCanvas(file, scene, motionZoomMid) {
  const meta = await sharp(file).metadata();
  const kind = sceneCanvasKind(scene);
  const aspect = kind === 'blurFill' ? OUT_W / OUT_H : meta.width / meta.height;
  const vw = aspect >= OUT_W / OUT_H ? (OUT_W / OUT_H) / aspect : 1;
  let cw = Math.round((OUT_W * motionZoomMid) / vw);
  if (kind !== 'blurFill') cw = Math.min(cw, meta.width, 6000);
  cw = Math.max(cw, 400);
  const key = `${file}|${kind}|${cw}`;
  if (canvasCache.has(key)) return canvasCache.get(key);
  let img;
  if (kind === 'blurFill') img = sharp(await blurFillCanvas(file, cw));
  else img = sharp(file).resize({ width: cw });
  const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const c = { raw: data, width: info.width, height: info.height, aspect: info.width / info.height };
  canvasCache.set(key, c);
  if (canvasCache.size > CANVAS_CACHE_MAX) canvasCache.delete(canvasCache.keys().next().value);
  return c;
}

/** 진행률 p에서의 1080x1920 RGB 프레임 */
async function renderFrame(canvas, scene, p) {
  const v = viewportAt(scene.motion, canvas.aspect, scene.focus, p);
  const cw = canvas.width, ch = canvas.height;
  const x0 = v.x * cw, y0 = v.y * ch, sw = v.w * cw;
  const scale = OUT_W / sw;
  const rx = Math.max(0, Math.floor(x0) - 1), ry = Math.max(0, Math.floor(y0) - 1);
  const rw = Math.min(cw - rx, Math.ceil(sw) + 4);
  const rh = Math.min(ch - ry, Math.ceil(v.h * ch) + 4);
  const { data, info } = await sharp(canvas.raw, { raw: { width: cw, height: ch, channels: 3 } })
    .extract({ left: rx, top: ry, width: rw, height: rh })
    .affine([[scale, 0], [0, scale]], { odx: -(x0 - rx) * scale, ody: -(y0 - ry) * scale, interpolator: scale > 1.05 ? 'bicubic' : 'bilinear', background: '#000000' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width === OUT_W && info.height === OUT_H) return data;
  const out = Buffer.alloc(OUT_W * OUT_H * 3);
  const rowBytes = Math.min(OUT_W, info.width) * 3;
  for (let y = 0; y < Math.min(OUT_H, info.height); y++) data.copy(out, y * OUT_W * 3, y * info.width * 3, y * info.width * 3 + rowBytes);
  // 경계 바깥(아주 드물게 1px 부족)은 마지막 행/열 복제
  if (info.width < OUT_W || info.height < OUT_H) {
    for (let y = 0; y < OUT_H; y++) {
      const sy = Math.min(y, info.height - 1);
      for (let x = Math.min(OUT_W, info.width); x < OUT_W; x++) out.copy(out, (y * OUT_W + x) * 3, (sy * OUT_W + info.width - 1) * 3, (sy * OUT_W + info.width) * 3);
      if (y >= info.height) out.copy(out, y * OUT_W * 3, sy * OUT_W * 3, (sy + 1) * OUT_W * 3);
    }
  }
  return out;
}

// ---------- 색감 필터 ----------
export function colorSettings(tl, scene) {
  if (scene?.bgFile) return { ...COLOR_PRESETS.natural };
  return { ...(COLOR_PRESETS[tl.color?.preset] || COLOR_PRESETS.natural), ...(tl.color || {}), ...(scene?.color || {}) };
}

/**
 * 사진 장면용 색감 보정 나누기: 밝기·대비·채도·색온도·톤 곡선은 픽셀마다 따로 계산되는 보정이라
 * 프레임마다(초당 30번) 하지 않고 사진(캔버스)에 한 번만 해 두면 결과는 같고 훨씬 빠름. 선명하게(unsharp)만 프레임마다.
 */
function splitColorFilter(c) {
  const all = colorFilter(c);
  return { point: all.filter((f) => !f.startsWith('unsharp')), perFrame: all.filter((f) => f.startsWith('unsharp')) };
}
const gradedCache = new Map();
async function gradeCanvas(canvas, point, tmpDir) {
  const key = `${canvas.width}x${canvas.height}|${point.join(',')}`;
  const hit = gradedCache.get(canvas);
  if (hit?.key === key) return hit.c;
  fs.mkdirSync(tmpDir, { recursive: true });
  const tmp = path.join(tmpDir, `grade_${process.pid}_${Math.random().toString(36).slice(2)}.rgb`);
  try {
    await runFfmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${canvas.width}x${canvas.height}`, '-i', 'pipe:0', '-vf', `${point.join(',')},format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-y', tmp], {
      input: async (stdin) => { stdin.on('error', () => {}); stdin.end(canvas.raw); },
    });
    const raw = fs.readFileSync(tmp);
    if (raw.length !== canvas.raw.length) throw new Error('색 보정 결과 크기가 달라요');
    const c = { ...canvas, raw };
    gradedCache.set(canvas, { key, c });
    if (gradedCache.size > CANVAS_CACHE_MAX) gradedCache.delete(gradedCache.keys().next().value);
    return c;
  } finally { fs.rm(tmp, { force: true }, () => {}); }
}

export function colorFilter(c) {
  const f = [];
  const b = Number(c.brightness) || 0, ct = Number(c.contrast) || 1, s = Number(c.saturation) || 1;
  if (b || ct !== 1 || s !== 1) f.push(`eq=brightness=${b.toFixed(3)}:contrast=${ct.toFixed(3)}:saturation=${s.toFixed(3)}`);
  const temp = Number(c.temperature) || 0;
  if (temp) f.push(`colortemperature=temperature=${Math.round(6500 - temp * 2.2)}:mix=0.55`);
  const hi = Number(c.highlights) || 0, sh = Number(c.shadows) || 0;
  if (hi || sh) f.push(`curves=all='0/0 0.25/${(0.25 + sh).toFixed(3)} 0.75/${(0.75 + hi).toFixed(3)} 1/1'`);
  const sp = Number(c.sharpen) || 0;
  if (sp > 0) f.push(`unsharp=5:5:${Math.min(1.5, sp).toFixed(2)}:5:5:0`);
  return f;
}

// ---------- 장면 클립 ----------
function clipSpec(project, tl, scene, layoutItem, quality) {
  if (scene.isOutro || scene.bgFile) {
    // 엔딩 배경: 생성된 배경 이미지 (색 보정 없이 그대로)
    if (!scene.bgFile) throw new Error('마무리 장면 배경이 아직 없어요. 커버·엔딩 탭에서 배경을 만들어 주세요.');
    return { v: 3, media: 'bg', sha1: scene.bgFile, kind: 'image', bgFile: scene.bgFile, fit: 'cover', motion: scene.motion, focus: scene.focus, trimIn: 0, speed: 1, leadIn: layoutItem.leadIn, clipDuration: layoutItem.clipDuration, color: COLOR_PRESETS.natural, quality, ai: null };
  }
  const m = project.media.find((x) => x.id === scene.mediaId);
  if (!m) throw new Error(`장면 ${scene.label}의 사진/영상을 찾을 수 없어요 (삭제되었을 수 있어요)`);
  return {
    v: 3,
    media: m.id,
    sha1: m.sha1,
    kind: m.kind,
    fit: scene.fit,
    motion: scene.motion,
    focus: scene.focus,
    trimIn: scene.trimIn || 0,
    speed: scene.speed || 1,
    leadIn: layoutItem.leadIn,
    clipDuration: layoutItem.clipDuration,
    color: colorSettings(tl, scene),
    quality,
    ai: scene.aiVideo?.file || null,
    // 동영상: 이 장면이 넘어가면 안 되는 범위(앞뒤 실제 컷) — 전환 구간에서 멈춘 화면 대신 진짜 움직임을 쓰되 다른 장면은 안 섞이게
    window: m.kind === 'video' && !scene.aiVideo?.file ? shotWindow(m, scene) : null,
    srcFps: m.kind === 'video' ? m.fps || null : null,
  };
}

function specHash(spec) {
  return crypto.createHash('sha1').update(JSON.stringify(spec)).digest('hex').slice(0, 16);
}

// 장면 클립을 동시에 몇 개 만들지: CPU 코어 수에 맞춰 (4코어 3개 · 8코어 4개 · 12코어 이상 6개)
const CLIP_WORKERS = Math.max(2, Math.min(6, Math.round(CPUS / 2) + 1));

/**
 * x264 설정 (실측: 22초 영상, 4코어 — 예전 30.0초 → 23.6초, 화질 SSIM 0.9983 → 0.9985로 오히려 조금 좋아짐)
 * - 장면 클립(중간 파일): 가장 빠른 ultrafast + 더 높은 화질값(crf 12/10). 파일은 커지지만 최종본 화질엔 손해 없음
 * - 최종 표준: veryfast crf 16 — 예전 medium crf 19와 같은 화질(오히려 약간 높음)인데 인코딩이 약 1.5배 빠름, 용량은 약 25% 큼
 */
function x264Args(quality, intermediate) {
  if (intermediate) return ['-c:v', 'libx264', '-preset', quality === 'high' ? 'veryfast' : 'ultrafast', '-crf', quality === 'high' ? '10' : '12', '-pix_fmt', 'yuv420p', '-g', '30'];
  if (quality === 'high') return ['-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-maxrate', '20M', '-bufsize', '40M', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p'];
  if (quality === 'draft') return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p'];
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-maxrate', '14M', '-bufsize', '28M', '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p'];
}

async function renderImageClip(project, scene, spec, outFile, { signal, onFrame }) {
  const m = project.media.find((x) => x.id === scene.mediaId);
  const dir = projectDir(project.id);
  const src = spec.bgFile ? path.join(dir, spec.bgFile) : path.join(dir, m.workFile);
  const zMid = (() => {
    const a = viewportAt(scene.motion, 1, scene.focus, 0).z, b = viewportAt(scene.motion, 1, scene.focus, 1).z;
    return (a + b) / 2;
  })();
  const canvas0 = await loadCanvas(src, scene, zMid);
  const n = framesOf(spec.clipDuration);
  const { point, perFrame } = splitColorFilter(spec.color);
  let canvas = canvas0, frameFilters = [...point, ...perFrame];
  if (point.length) {
    try { canvas = await gradeCanvas(canvas0, point, path.join(dir, 'cache', 'tmp')); frameFilters = perFrame; } catch { /* 실패하면 예전처럼 프레임마다 */ }
  }
  const vf = [...frameFilters, 'format=yuv420p'].join(',');
  await runFfmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${OUT_W}x${OUT_H}`, '-r', String(FPS), '-i', 'pipe:0', '-vf', vf, ...x264Args(spec.quality, true), '-r', String(FPS), '-an', outFile], {
    signal,
    input: async (stdin, proc) => {
      let failed = false;
      stdin.on('error', () => { failed = true; });
      try {
        // 다음 프레임을 미리 계산해 두어 인코딩과 병렬 처리
        let next = renderFrame(canvas, scene, 0);
        for (let f = 0; f < n; f++) {
          if (signal?.aborted || failed) break;
          const buf = await next;
          if (f + 1 < n) next = renderFrame(canvas, scene, (f + 1) / n);
          if (!stdin.write(buf)) await new Promise((r) => stdin.once('drain', r));
          onFrame?.(f + 1, n);
        }
      } catch (e) {
        console.error('frame error', e);
        try { proc.kill('SIGKILL'); } catch { /* */ }
      } finally {
        try { stdin.end(); } catch { /* */ }
      }
    },
  });
}

async function renderVideoClip(project, scene, spec, outFile, { signal, onProgress }) {
  const m = project.media.find((x) => x.id === scene.mediaId);
  const dir = projectDir(project.id);
  const src = spec.ai || path.join(dir, m.proxyFile || m.workFile);
  const probe = !m.duration || !spec.srcFps ? ffprobe(src) : null;
  const srcDur = m.duration || probe.duration;
  const srcFps = spec.ai ? (probe?.fps || ffprobe(src).fps) : (spec.srcFps || probe?.fps || 30);
  const speed = Math.max(0.25, Math.min(2, spec.speed || 1));
  const need = spec.clipDuration * speed;
  let ss = (spec.trimIn || 0) - spec.leadIn * speed;
  // 전환(앞 장면과 겹치는 구간) 때문에 영상 시작 전/끝 뒤가 필요하면, 멈춘 화면 대신 창을 살짝 옮겨 진짜 움직임을 씀
  // (이 장면이 넘으면 안 되는 앞뒤 컷 범위 안에서만)
  const lo = spec.window ? Math.max(0, spec.window[0]) : 0;
  const hi = spec.window ? Math.min(srcDur, spec.window[1]) : srcDur;
  if (ss < lo && hi - lo >= need) ss = lo;
  if (ss + need > hi && hi - lo >= need) ss = hi - need;
  let padStart = 0;
  if (ss < 0) { padStart = -ss / speed; ss = 0; }
  const avail = Math.max(0, srcDur - ss);
  const take = Math.min(need - padStart * speed, avail);
  const padEnd = Math.max(0, spec.clipDuration - padStart - take / speed);
  const fx = Math.max(0, Math.min(1, spec.focus?.x ?? 0.5)), fy = Math.max(0, Math.min(1, spec.focus?.y ?? 0.5));
  // 느리게 재생할 때 원본 프레임이 30fps보다 모자라면, 같은 프레임을 불규칙하게 반복(버벅임)하지 않고 프레임을 섞어 부드럽게
  const chain = [`setpts=(PTS-STARTPTS)/${speed}`, srcFps * speed < FPS - 0.5 ? `framerate=fps=${FPS}:interp_start=15:interp_end=240:scene=8.2` : `fps=${FPS}`];
  let filter;
  if (spec.fit === 'blurFill' || spec.fit === 'contain') {
    filter = `[0:v]${chain.join(',')},split[a][b];[a]scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=increase,crop=${OUT_W}:${OUT_H},boxblur=30:2,eq=brightness=-0.12[bg];[b]scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`;
  } else {
    const z = spec.motion?.type === 'subtle' ? 1.04 : 1;
    filter = `[0:v]${chain.join(',')},scale=${Math.round(OUT_W * z)}:${Math.round(OUT_H * z)}:force_original_aspect_ratio=increase,crop=${OUT_W}:${OUT_H}:(iw-${OUT_W})*${fx.toFixed(3)}:(ih-${OUT_H})*${fy.toFixed(3)}`;
  }
  const tail = [];
  if (padStart > 0.001 || padEnd > 0.001) tail.push(`tpad=start_mode=clone:start_duration=${padStart.toFixed(3)}:stop_mode=clone:stop_duration=${padEnd.toFixed(3)}`);
  tail.push(...colorFilter(spec.color), 'setsar=1', 'format=yuv420p');
  filter += `,${tail.join(',')}[v]`;
  await runFfmpeg(['-ss', ss.toFixed(3), '-t', (take + 0.05).toFixed(3), '-i', src, '-filter_complex', filter, '-map', '[v]', '-t', spec.clipDuration.toFixed(3), '-r', String(FPS), ...x264Args(spec.quality, true), '-an', outFile], {
    signal,
    onProgress: (s) => onProgress?.(Math.min(1, s / spec.clipDuration)),
  });
}

/** 모든 장면 클립 준비 (캐시 활용). 반환: [{file, item}] */
export async function prepareClips(project, tl, { quality = 'standard', signal, onProgress } = {}) {
  const dir = projectDir(project.id);
  const cacheDir = path.join(dir, 'cache', 'clips');
  fs.mkdirSync(cacheDir, { recursive: true });
  const layout = layoutScenes(tl.scenes);
  const tasks = tl.scenes.map((scene, i) => {
    const item = layout.items[i];
    const spec = clipSpec(project, tl, scene, item, quality === 'high' ? 'high' : 'standard');
    const file = path.join(cacheDir, `${specHash(spec)}.mp4`);
    return { scene, item, spec, file, weight: item.clipDuration, done: fs.existsSync(file) ? 1 : 0 };
  });
  const totalW = tasks.reduce((a, t) => a + t.weight, 0) || 1;
  const report = () => onProgress?.(tasks.reduce((a, t) => a + t.weight * t.done, 0) / totalW, tasks.filter((t) => t.done >= 1).length, tasks.length);
  report();
  const pending = tasks.filter((t) => !t.done);
  let idx = 0;
  const worker = async () => {
    while (idx < pending.length) {
      const t = pending[idx++];
      if (signal?.aborted) throw Object.assign(new Error('취소되었습니다'), { cancelled: true });
      // 같은 클립을 미리 만들고 있는 중이면(후킹 문구 고르는 동안 미리 렌더링) 그걸 기다려서 그대로 씀
      const running = inflight.get(t.file);
      if (running) { await running.catch(() => {}); if (fs.existsSync(t.file)) { t.done = 1; report(); continue; } }
      if (fs.existsSync(t.file)) { t.done = 1; report(); continue; }
      const job = (async () => {
        const tmp = `${t.file}.${process.pid}${Math.random().toString(36).slice(2, 6)}.tmp.mp4`;
        try {
          if (t.spec.kind === 'image' && !t.spec.ai) {
            await renderImageClip(project, t.scene, t.spec, tmp, { signal, onFrame: (f, n) => { t.done = f / n; report(); } });
          } else {
            await renderVideoClip(project, t.scene, t.spec, tmp, { signal, onProgress: (p) => { t.done = p; report(); } });
          }
          fs.renameSync(tmp, t.file);
        } catch (e) { fs.rm(tmp, { force: true }, () => {}); throw e; }
      })();
      inflight.set(t.file, job);
      try { await job; } finally { inflight.delete(t.file); }
      t.done = 1;
      report();
    }
  };
  await Promise.all(Array.from({ length: Math.min(CLIP_WORKERS, Math.max(1, pending.length)) }, () => worker()));
  return { clips: tasks.map((t) => ({ file: t.file, item: t.item, scene: t.scene })), layout };
}

const inflight = new Map(); // 지금 만들고 있는 클립 파일 → promise (같은 클립을 두 번 만들지 않게)
const prewarming = new Map(); // projectId → AbortController

/**
 * 미리 렌더링: 후킹 문구·썸네일을 고르는 동안 장면 클립을 미리 만들어 둠 (캐시에 저장).
 * [렌더링]을 누르면 이미 만든 클립은 건너뛰고 합성만 → 훨씬 빨리 끝남.
 * 그 사이 타임라인을 고쳐도 바뀐 장면만 새로 만들어요.
 */
export function prewarmClips(project, tl, { quality = 'standard' } = {}) {
  prewarming.get(project.id)?.abort();
  const ac = new AbortController();
  prewarming.set(project.id, ac);
  prepareClips(project, tl, { quality, signal: ac.signal }).catch(() => {}).finally(() => { if (prewarming.get(project.id) === ac) prewarming.delete(project.id); });
}

// ---------- 최종 합성 ----------
export const VARIANTS = {
  full: { label: '완성 영상 (자막+음악+효과음)', captions: true, texts: true, music: true, sfx: true, narration: true },
  nosubs: { label: '자막 없는 영상', captions: false, texts: false, music: true, sfx: true, narration: true },
  nomusic: { label: '배경음악 없는 영상', captions: true, texts: true, music: false, sfx: true, narration: true },
  nonarration: { label: '내레이션 없는 영상', captions: true, texts: true, music: true, sfx: true, narration: false },
  effectsonly: { label: '사진·영상 효과만 (자막·소리 없음)', captions: false, texts: false, music: false, sfx: false, narration: false },
  hq: { label: '고화질 원본 영상', captions: true, texts: true, music: true, sfx: true, narration: true, quality: 'high' },
};

function relForFfmpeg(from, to) {
  return path.relative(from, to).split(path.sep).join('/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

/** 영상 끝 부드럽게 어두워지기 (엔딩 장면) — 미리보기와 같은 길이 */
function endFadeFilter(tl, total) {
  const d = Math.max(0, Math.min(1.5, Number(tl.endFade) || 0));
  return d > 0 ? `,fade=t=out:st=${Math.max(0, total - d).toFixed(3)}:d=${d.toFixed(3)}` : '';
}

export async function composeFinal(project, tl, clipsInfo, variantId, outFile, { signal, onProgress, quality } = {}) {
  const variant = VARIANTS[variantId] || VARIANTS.full;
  const dir = projectDir(project.id);
  const workDir = path.join(dir, 'cache', 'compose');
  fs.mkdirSync(workDir, { recursive: true });
  const { clips, layout } = clipsInfo;
  const total = layout.total;
  const args = [];
  const fc = [];
  clips.forEach((c) => args.push('-i', c.file));
  let nIn = clips.length;

  // 비디오: 전환 체인
  // 모든 입력의 시간 단위를 통일 (concat 뒤에 xfade가 오면 timebase 불일치로 실패하는 문제 방지)
  clips.forEach((_, k) => fc.push(`[${k}:v]setpts=PTS-STARTPTS,fps=${FPS}[in${k}]`));
  let acc = '[in0]';
  for (let k = 1; k < clips.length; k++) {
    const prevScene = tl.scenes[k - 1];
    const T = transitionDuration(prevScene);
    const out = `[v${k}]`;
    if (T > 0) {
      const type = TRANSITIONS[prevScene.transitionOut.type]?.ffmpeg || 'fade';
      const offset = layout.items[k - 1].end - T / 2;
      fc.push(`${acc}[in${k}]xfade=transition=${type}:duration=${T.toFixed(3)}:offset=${offset.toFixed(3)},fps=${FPS}${out}`);
    } else {
      fc.push(`${acc}[in${k}]concat=n=2:v=1:a=0,fps=${FPS}${out}`);
    }
    acc = out;
  }
  // 커버 장면 위 그래픽(어둡게·그라데이션·띠·프레임): 미리보기와 같은 SVG를 PNG로 만들어 그 장면 시간에만 겹침
  for (let k = 0; k < tl.scenes.length; k++) {
    const svg = overlaySvg(tl.scenes[k].overlay);
    if (!svg) continue;
    const png = path.join(workDir, `overlay_${crypto.createHash('sha1').update(svg).digest('hex').slice(0, 12)}.png`);
    if (!fs.existsSync(png)) await sharp(Buffer.from(svg)).png().toFile(png);
    args.push('-i', png);
    const it = layout.items[k];
    fc.push(`${acc}[${nIn}:v]overlay=0:0:eof_action=repeat:enable='between(t,${it.start.toFixed(3)},${(it.end - 0.001).toFixed(3)})',fps=${FPS}[ov${k}]`);
    acc = `[ov${k}]`;
    nIn++;
  }
  const assFile = path.join(workDir, `subs_${variantId}.ass`);
  const wantSubs = (variant.captions && tl.subtitlesEnabled !== false && tl.captions.length) || (variant.texts && (tl.texts || []).length);
  if (wantSubs) {
    fs.writeFileSync(assFile, buildAss({ ...tl, subtitlesEnabled: variant.captions && tl.subtitlesEnabled !== false }, { includeCaptions: variant.captions, includeTexts: variant.texts }));
    fc.push(`${acc}ass=${relForFfmpeg(workDir, assFile)}:fontsdir=${relForFfmpeg(workDir, FONTS_DIR)}${endFadeFilter(tl, total)},format=yuv420p[vout]`);
  } else {
    fc.push(`${acc}${endFadeFilter(tl, total).replace(/^,/, '')}${tl.endFade > 0 ? ',' : ''}format=yuv420p[vout]`);
  }

  // 오디오
  const amixIn = [];
  const narrSegs = variant.narration && tl.narration?.enabled ? (tl.narration.segments || []).filter((s) => s.file && fs.existsSync(path.join(dir, s.file))) : [];
  const music = tl.music;
  if (variant.music && music?.enabled && music.trackId) {
    const track = getTrack(music.trackId);
    if (track && fs.existsSync(track.file)) {
      const loop = music.offset + total > track.duration - 0.2;
      if (loop) args.push('-stream_loop', '-1');
      args.push('-ss', String(Math.max(0, music.offset || 0)), '-i', track.file);
      const fi = Math.max(0, music.fadeIn ?? 0.5), fo = Math.max(0, music.fadeOut ?? 1.5);
      let chain = `[${nIn}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS`;
      if (fi > 0) chain += `,afade=t=in:st=0:d=${fi.toFixed(2)}`;
      if (fo > 0) chain += `,afade=t=out:st=${Math.max(0, total - fo).toFixed(3)}:d=${fo.toFixed(2)}`;
      chain += `,volume=${(music.volume ?? 0.8).toFixed(3)}`;
      if (narrSegs.length) {
        const duck = tl.narration.duckLevel ?? 0.3;
        const terms = narrSegs.map((s) => `min(clip((t-${(s.start - DUCK_RAMP).toFixed(3)})/${DUCK_RAMP},0,1),clip((${(s.start + s.duration + DUCK_RAMP).toFixed(3)}-t)/${DUCK_RAMP},0,1))`);
        const env = terms.reduce((a, b) => `max(${a},${b})`);
        chain += `,volume='1-${(1 - duck).toFixed(3)}*${env}':eval=frame`;
      }
      fc.push(`${chain}[mus]`);
      amixIn.push('[mus]');
      nIn++;
    }
  }
  if (variant.sfx && tl.sfxEnabled !== false) {
    const lib = Object.fromEntries(listSfx().map((s) => [s.id, s]));
    for (const fx of tl.sfx || []) {
      const s = lib[fx.type];
      if (!s || !fs.existsSync(s.file) || fx.time >= total) continue;
      args.push('-i', s.file);
      const ms = Math.round(fx.time * 1000);
      fc.push(`[${nIn}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms},volume=${((fx.volume ?? 0.5) * (tl.sfxVolume ?? 1)).toFixed(3)}[fx${nIn}]`);
      amixIn.push(`[fx${nIn}]`);
      nIn++;
    }
  }
  for (const s of narrSegs) {
    args.push('-i', path.join(dir, s.file));
    const ms = Math.round(s.start * 1000);
    fc.push(`[${nIn}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms},volume=${(tl.narration.volume ?? 1).toFixed(3)}[nr${nIn}]`);
    amixIn.push(`[nr${nIn}]`);
    nIn++;
  }
  // 동영상 원본 소리 유지 장면
  if (variant.music || variant.sfx) {
    tl.scenes.forEach((sc, i) => {
      if (!sc.keepAudio) return;
      const m = project.media.find((x) => x.id === sc.mediaId);
      if (!m || m.kind !== 'video' || !m.hasAudio) return;
      const speed = sc.speed || 1;
      args.push('-ss', String(sc.trimIn || 0), '-t', String(layout.items[i].duration * speed), '-i', path.join(dir, m.proxyFile));
      const ms = Math.round(layout.items[i].start * 1000);
      const tempo = speed === 1 ? '' : `,atempo=${Math.max(0.5, Math.min(2, speed))}`;
      fc.push(`[${nIn}:a]aresample=48000,aformat=channel_layouts=stereo${tempo},afade=t=in:d=0.15,adelay=${ms}|${ms},volume=${(sc.audioVolume ?? 0.8).toFixed(2)}[va${nIn}]`);
      amixIn.push(`[va${nIn}]`);
      nIn++;
    });
  }
  if (amixIn.length) {
    fc.push(`${amixIn.join('')}amix=inputs=${amixIn.length}:normalize=0:duration=longest,apad,atrim=0:${total.toFixed(3)},alimiter=limit=0.95:level=false[aout]`);
  } else {
    args.push('-f', 'lavfi', '-t', total.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
    fc.push(`[${nIn}:a]anull[aout]`);
    nIn++;
  }
  const fcFile = path.join(workDir, `graph_${variantId}.txt`);
  fs.writeFileSync(fcFile, fc.join(';\n'));
  const q = quality || variant.quality || 'standard';
  const tmp = `${outFile}.tmp.mp4`;
  await runFfmpeg([
    ...args,
    '-filter_complex_script', path.basename(fcFile),
    '-map', '[vout]', '-map', '[aout]',
    ...x264Args(q, false),
    '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-t', total.toFixed(3),
    '-movflags', '+faststart',
    '-metadata', 'comment=깨비의 AI 숏폼 메이커',
    tmp,
  ], { cwd: workDir, signal, onProgress: (s) => onProgress?.(Math.min(1, s / total)) });
  fs.renameSync(tmp, outFile);
  return { file: outFile, duration: total };
}

/** 장면별 개별 MP4 (전환 여유분을 잘라낸 정확한 장면 길이, 자막·소리 없음) */
export async function exportSceneClips(project, tl, clipsInfo, outDir, { signal, onProgress } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = [];
  for (let i = 0; i < clipsInfo.clips.length; i++) {
    const c = clipsInfo.clips[i];
    const name = `${String(i + 1).padStart(2, '0')}_${c.scene.label || `장면${i + 1}`}.mp4`;
    const out = path.join(outDir, name);
    await runFfmpeg(['-ss', c.item.leadIn.toFixed(3), '-i', c.file, '-t', c.item.duration.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-an', '-movflags', '+faststart', out], { signal });
    files.push(out);
    onProgress?.((i + 1) / clipsInfo.clips.length);
  }
  return files;
}

/** 색감 비교용 정지 화면 (보정 전/후) — 렌더러와 같은 필터 사용 */
export async function renderStill(project, tl, sceneId, { graded = true, p = 0.5 } = {}) {
  const scene = tl.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new Error('장면 없음');
  const m = scene.bgFile ? { kind: 'image', workFile: scene.bgFile } : project.media.find((x) => x.id === scene.mediaId);
  const dir = projectDir(project.id);
  let frame;
  if (m.kind === 'image') {
    const canvas = await loadCanvas(path.join(dir, m.workFile), scene, 1.1);
    frame = await renderFrame(canvas, scene, p);
  } else {
    const tmp = path.join(dir, 'cache', `still_${scene.id}.png`);
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    await runFfmpeg(['-ss', String((scene.trimIn || 0) + 0.3), '-i', path.join(dir, m.proxyFile), '-frames:v', '1', '-vf', `scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=increase,crop=${OUT_W}:${OUT_H}`, tmp]);
    const r = await sharp(tmp).removeAlpha().raw().toBuffer();
    frame = r;
  }
  const vf = graded ? colorFilter(colorSettings(tl, scene)) : [];
  const out = path.join(dir, 'cache', `still_${scene.id}_${graded ? 'g' : 'o'}.jpg`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await runFfmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${OUT_W}x${OUT_H}`, '-i', 'pipe:0', ...(vf.length ? ['-vf', vf.join(',')] : []), '-frames:v', '1', '-q:v', '3', out], {
    input: (stdin) => { stdin.on('error', () => {}); stdin.end(frame); },
  });
  return out;
}

export function writeSubtitleFiles(tl, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const srt = path.join(outDir, 'subtitles.srt');
  const ass = path.join(outDir, 'subtitles.ass');
  fs.writeFileSync(srt, `\ufeff${buildSrt(tl)}`);
  fs.writeFileSync(ass, buildAss(tl));
  return { srt, ass };
}

/** 동영상 장면이 쓸 수 있는 원본 시간 범위: 장면 구간을 포함하는 '실제 컷' 사이 (구간 정보가 없으면 전체) */
function shotWindow(m, scene) {
  const shots = m.shots || [];
  if (!shots.length) return null;
  const t = scene.trimIn || 0;
  let i = shots.findIndex((x) => x.id === scene.shotId);
  if (i < 0) i = Math.max(0, shots.findIndex((x) => t >= x.start - 0.01 && t < x.end));
  let a = i;
  while (a > 0 && !shots[a].cut) a--;
  let b = i + 1;
  while (b < shots.length && !shots[b].cut) b++;
  return [shots[a].start, b < shots.length ? shots[b].start : m.duration || shots[shots.length - 1].end];
}

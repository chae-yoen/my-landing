// 제작 파이프라인: 블로그 분석 → 사진 분석 → 기획(콘셉트·후킹·스토리보드·자막) → 타임라인 → 렌더링
import fs from 'node:fs';
import path from 'node:path';
import { aiAvailable, aiAnalyzeBlog, withWebSource, aiAnalyzeImages, mapLimit, aiPlanVideo, aiGeneratePosts, aiVerifyCaptions, aiNarrationScript } from './ai.js';
import { ttsAvailable, generateNarration } from './tts.js';
import { ruleAnalyzeBlog, ruleHooks } from './ruleAnalysis.js';
import { captionToneIssues } from './captionTone.js';
import { computeQualityFlags, ruleClassify, categorySetFor } from './media.js';
import { rulePlan, buildTimeline, resolveDuration, fitTimelineToNarration } from './planner.js';
import { ruleRecommendStyle, VIDEO_STYLES, PLATFORMS, activeLearnedStyle } from './styles.js';
import { getSettings } from './config.js';
import { projectDir, addLog, recentMusicIds } from './store.js';
import { analyzeVideoShots, expandVideoShots, SHOTS_VERSION } from './videoShots.js';
import { generateTrack, recommendTracks, getTrack } from './music/library.js';
import { prepareClips, composeFinal, VARIANTS, plannedClips } from './render.js';
import { ensureSpace, pruneProjectClips } from './diskspace.js';
import { runningProjectIds } from './jobs.js';
import { generatePostsRules } from './posts.js';
import { runFfmpeg } from './ffmpeg.js';
import { makeOutroBackground, aiImageAvailable } from './outroBg.js';
import { applyOutro } from '../../shared/cover.js';
import { captionScenes, captionSpan, layoutScenes, narrNeedsAudio } from '../../shared/timeline.js';

export async function analyzeBlogStep(p) {
  if (!p.blogRaw) throw new Error('가게 정보가 아직 없어요. 블로그 URL을 넣거나 가게 이름으로 찾아 주세요.');
  if (aiAvailable()) {
    try {
      p.blog = await aiAnalyzeBlog(p.blogRaw);
      addLog(p, `AI 블로그 분석 완료 (예상 비용 $${p.blog.aiCostUsd})`);
    } catch (e) {
      p.blog = ruleAnalyzeBlog(p.blogRaw);
      p.blog.notes.unshift(`AI 분석 실패로 규칙 기반 분석을 사용했어요: ${e.message}`);
      addLog(p, `AI 블로그 분석 실패 → 규칙 기반: ${e.message}`, 'warn');
    }
  } else {
    p.blog = ruleAnalyzeBlog(p.blogRaw);
    addLog(p, '규칙 기반 블로그 분석 (Claude API 미연결)');
  }
  if ((p.blogRaw.kind === 'place' || p.blogRaw.kind === 'product') && p.blog.sourceKind !== 'web') p.blog = withWebSource(p.blog, p.blogRaw);
  if (!p.title) p.title = p.blog.placeName || p.blog.title || p.blogRaw.title || '';
  p.steps.blog = { done: true, by: p.blog.analyzedBy, at: new Date().toISOString() };
}

export async function analyzeMediaStep(p, { signal, force = false } = {}) {
  computeQualityFlags(p.media);
  // 동영상: 내용이 바뀌는 곳마다 구간으로 나누고 구간별 베스트 순간 찾기 (이 PC에서 계산, 2개씩 동시에)
  const dir0 = projectDir(p.id);
  const vids = p.media.filter((m) => !(m.kind !== 'video' || m.excluded || (m.shots?.length && m.shotsVersion === SHOTS_VERSION)));
  await mapLimit(vids, 2, async (m) => {
    if (signal?.aborted) throw new Error('취소됨');
    try {
      m.shots = await analyzeVideoShots(dir0, m);
      m.shotsVersion = SHOTS_VERSION;
      addLog(p, `동영상 ${m.originalName}: 장면 ${m.shots.length}개로 나눔 (${m.shots.map((s) => `${s.start}~${s.end}초`).join(', ')})`);
    } catch (e) {
      addLog(p, `동영상 장면 나누기 실패(${m.originalName}): ${e.message}`, 'warn');
    }
  });
  const cats = categorySetFor(p.blog?.category);
  for (const m of p.media) {
    const rc = ruleClassify(m, p.blog?.category);
    m.ruleCategory = rc.category;
  }
  const settings = getSettings();
  let aiDone = false;
  if (aiAvailable() && settings.allowPhotoUpload) {
    try {
      const dir = projectDir(p.id);
      // 사진은 한 장씩, 동영상은 구간마다 (시작·베스트·끝 프레임 3장)
      // 이미 같은 가게 정보 기준으로 분석한 사진은 건너뜀 (미리 분석해 둔 것 재사용 → 바로 다음 단계로)
      const blogAt = p.steps.blog?.at || null;
      const fresh = (a) => !force && a?.by === 'claude' && a.blogAt === blogAt;
      const items = [];
      for (const m of p.media) {
        if (m.kind === 'video' && m.shots?.length) {
          for (const s of m.shots) if (!fresh(s.ai)) items.push({ id: `${m.id}#${s.id}`, kind: 'video', orientation: m.orientation, file: path.join(dir, s.keyFile), files: s.frames.map((f) => path.join(dir, f)), label: `동영상 ${m.originalName || ''}의 ${s.start}~${s.end}초 구간` });
        } else if (!fresh(m.ai)) {
          items.push({ id: m.id, kind: m.kind, orientation: m.orientation, file: path.join(dir, m.kind === 'video' ? m.frameFile : m.workFile) });
        }
      }
      if (signal?.aborted) throw new Error('취소됨');
      const res = items.length ? await aiAnalyzeImages(items, p.blog || {}, cats) : [];
      const toAi = (r, fallbackCat) => ({
        category: cats.includes(r.category) ? r.category : fallbackCat,
        subject: r.subject, description: r.description,
        relevance: clamp01(r.relevance), appeal: clamp01(r.appeal), hookScore: clamp01(r.hookScore), verticalScore: clamp01(r.verticalScore),
        composition: r.composition, brightness: r.brightness, colorTone: r.colorTone, sharpnessNote: r.sharpnessNote,
        captionSpace: r.captionSpace, focusX: clamp01(r.focusX), focusY: clamp01(r.focusY), matchedBlogPoint: r.matchedBlogPoint,
        visibleItems: r.visibleItems || [], menuMatch: r.menuMatch || null, captionIdeas: r.captionIdeas || [], action: r.action || null,
        by: 'claude', blogAt,
      });
      for (const r of res) {
        // 동영상 구간 결과는 구간에 저장
        if (String(r.id).includes('#')) {
          const [mid, sid] = String(r.id).split('#');
          const m = p.media.find((x) => x.id === mid);
          const s = m?.shots?.find((x) => x.id === sid);
          if (s) s.ai = toAi(r, m.ruleCategory);
          continue;
        }
        const m = p.media.find((x) => x.id === r.id);
        if (!m) continue;
        m.ai = {
          category: cats.includes(r.category) ? r.category : m.ruleCategory,
          subject: r.subject, description: r.description,
          relevance: clamp01(r.relevance), appeal: clamp01(r.appeal), hookScore: clamp01(r.hookScore), verticalScore: clamp01(r.verticalScore),
          composition: r.composition, brightness: r.brightness, colorTone: r.colorTone, sharpnessNote: r.sharpnessNote,
          captionSpace: r.captionSpace, focusX: clamp01(r.focusX), focusY: clamp01(r.focusY), matchedBlogPoint: r.matchedBlogPoint,
          visibleItems: r.visibleItems || [], menuMatch: r.menuMatch || null, captionIdeas: r.captionIdeas || [],
          by: 'claude', blogAt,
        };
      }
      // 동영상 전체의 대표 분석 = 가장 매력적인 구간 (썸네일·커버 후보 등에 사용)
      for (const m of p.media) {
        const best = (m.shots || []).filter((s) => s.ai).sort((a, b) => (b.ai.appeal + b.ai.hookScore) - (a.ai.appeal + a.ai.hookScore))[0];
        if (best) m.ai = { ...best.ai, bestShot: best.id, shotCount: m.shots.length };
      }
      computeQualityFlags(p.media);
      aiDone = true;
      addLog(p, items.length ? `AI 사진 분석 완료 (${res.length}장)` : 'AI 사진 분석: 미리 분석해 둔 결과를 그대로 써요');
    } catch (e) {
      addLog(p, `AI 사진 분석 실패 → 로컬 분석만 사용: ${e.message}`, 'warn');
      p.steps.mediaError = e.message;
    }
  }
  p.steps.media = { done: true, by: aiDone ? 'claude+local' : 'local', at: new Date().toISOString(), reason: aiDone ? null : (!aiAvailable() ? 'Claude API 키 없음' : !settings.allowPhotoUpload ? '사진 외부 전송 동의 안 함' : 'AI 오류') };
}

function clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5;
}

export async function planStep(p, opts = {}) {
  const styleSetting = p.settings.style || 'auto';
  const rec = ruleRecommendStyle(p.blog || {}, p.media);
  let styleId = styleSetting !== 'auto' ? styleSetting : rec.styleId;
  const total = resolveDuration(p.settings.duration, p.media.filter((m) => !m.excluded), styleId, !!p.settings.narration);
  let plan = null;
  if (aiAvailable() && !opts.forceRules) {
    try {
      const learned = activeLearnedStyle();
      // 사진 외부 전송에 동의했다면, 기획할 때 사진을 직접 보여줘서 사진에 맞는 자막을 쓰게 함
      const dir = projectDir(p.id);
      const images = getSettings().allowPhotoUpload
        ? expandVideoShots(p.media.filter((m) => !m.excluded && !m.flags?.exactDuplicateOf)).slice(0, 30).map((m) => ({ id: m.id, file: path.join(dir, m.shot ? m.shot.keyFile : m.kind === 'video' ? m.frameFile : m.workFile) }))
        : null;
      plan = await aiPlanVideo({
        images,
        toneSamples: toneSamples(p.blogRaw),
        blog: p.blog,
        media: p.media.filter((m) => !m.excluded),
        settings: { duration: total, style: styleId, mood: p.settings.mood, platformLabel: PLATFORMS[p.settings.platform] || '전체 플랫폼' },
        styleHint: styleSetting === 'auto' ? 'auto' : `${styleSetting} (${VIDEO_STYLES[styleSetting]?.label})`,
        learnedStyle: learned?.rules || null,
        narration: !!p.settings.narration,
      });
      plan.generatedBy = 'claude';
      if (styleSetting !== 'auto') plan.styleId = styleSetting;
      addLog(p, `AI 영상 기획 완료 (예상 비용 $${plan.aiCostUsd})`);
    } catch (e) {
      addLog(p, `AI 기획 실패 → 규칙 기반 기획: ${e.message}`, 'warn');
      plan = null;
      p.steps.planError = e.message;
    }
  }
  if (!plan || !plan.scenes?.length) {
    plan = rulePlan(p, styleId, total);
    plan.styleReason = styleSetting === 'auto' ? rec.reason : '사용자가 선택한 스타일';
  }
  if (!plan.hooks?.length) plan.hooks = ruleHooks(p.blog || {});
  styleId = plan.styleId;
  const finalTotal = resolveDuration(p.settings.duration, p.media.filter((m) => !m.excluded), styleId, !!p.settings.narration);
  p.plan = plan;
  const trackId = opts.trackId || await chooseMusicForProject(p, plan);
  p.timeline = buildTimeline(p, plan, { total: finalTotal, trackId });
  // 엔딩 배경 만들기와 자막·사진 일치 검사는 서로 상관없어서 동시에
  await Promise.all([
    p.timeline.outro?.enabled ? ensureOutroBackground(p, p.timeline) : null,
    (async () => {
      if (plan.generatedBy !== 'claude' || !getSettings().allowPhotoUpload) return;
      try {
        const r = await verifyCaptionsStep(p, p.timeline, { apply: true });
        const tone = r.results.filter((x) => x.toneFixed).length;
        addLog(p, `자막 점검: ${r.results.length}장면 중 ${r.applied - tone}개는 사진에 맞게, ${tone}개는 말투를 자연스럽게 고침`);
      } catch (e) {
        addLog(p, `자막·사진 일치 검사 실패: ${e.message}`, 'warn');
      }
    })(),
  ]);
  // 내레이션이 겹치지 않고 다 들리도록, 예상 말하기 시간에 맞춰 장면 길이를 미리 늘려 둠
  const fit = fitTimelineToNarration(p.timeline, p);
  if (fit.changed) addLog(p, `내레이션이 다 들리도록 영상 길이를 ${fit.before.toFixed(1)}초 → ${fit.after.toFixed(1)}초로 맞췄어요`);
  p.timelineOriginal = JSON.parse(JSON.stringify(p.timeline));
  p.steps.plan = { done: true, by: plan.generatedBy, at: new Date().toISOString() };
  const used = new Set(p.timeline.scenes.map((s) => s.mediaId));
  for (const m of p.media) m.used = used.has(m.id);
}

export async function renderStep(p, variantId = 'full', { signal, onProgress, quality } = {}) {
  if (!p.timeline?.scenes?.length) throw new Error('타임라인이 없어요. 먼저 영상 기획을 진행해 주세요.');
  const dir = projectDir(p.id);
  const variant = VARIANTS[variantId] || VARIANTS.full;
  const q = quality || variant.quality || getSettings().renderQuality || 'standard';
  // 저장공간 확보: 새로 만들 장면 클립(초당 약 5MB) + 묶음·완성 영상 + 여유분. 모자라면 중간 파일부터 정리
  const planned = plannedClips(p, p.timeline, q);
  const newSec = planned.filter((c) => !c.cached).reduce((a, c) => a + c.seconds, 0);
  const totalSec = p.timeline.total || planned.reduce((a, c) => a + c.seconds, 0);
  const needed = (newSec * 5.5 + totalSec * 4 + 150) * 1024 * 1024;
  const space = ensureSpace(needed, { busyProjects: [...runningProjectIds(), p.id], current: { dir, keep: planned.map((c) => c.file) } });
  if (space.cleaned > 0) addLog(p, `저장공간 확보: 예전 임시 파일 ${Math.round(space.cleaned / 1048576)}MB 정리`);
  const clipsInfo = await prepareClips(p, p.timeline, { quality: q, signal, onProgress: (f) => onProgress?.(f * 0.65, '장면 클립 만드는 중') });
  const rendersDir = path.join(dir, 'renders');
  fs.mkdirSync(rendersDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const name = `${(p.title || 'shortform').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 30)}_${variantId}_${stamp}.mp4`;
  const out = path.join(rendersDir, name);
  await composeFinal(p, p.timeline, clipsInfo, variantId, out, { signal, quality: q, onProgress: (f) => onProgress?.(0.65 + f * 0.35, '전환·자막·음악 합성 중') });
  const size = fs.statSync(out).size;
  // 지금 영상에 안 쓰는 예전 장면 클립 정리 (편집·렌더링할 때마다 쌓여서 볼륨이 꽉 차던 문제)
  try { pruneProjectClips(dir, clipsInfo.clips.map((c) => c.file)); } catch { /* 정리 실패는 렌더링 결과와 무관 */ }
  const rec = { id: `r_${stamp}_${variantId}`, variant: variantId, label: variant.label, file: path.relative(dir, out).split(path.sep).join('/'), createdAt: new Date().toISOString(), duration: p.timeline.total, size, quality: q };
  if (variant.captions) {
    // 썸네일·커버 업로드용 이미지: 커버 장면(없으면 첫 화면)을 실제 영상에서 그대로 추출
    try {
      const files = await extractCoverImages(p.timeline, out, path.join(dir, 'covers'), `auto_${stamp}`);
      rec.coverPng = path.relative(dir, files.png).split(path.sep).join('/');
      rec.coverJpg = path.relative(dir, files.jpg).split(path.sep).join('/');
    } catch (e) {
      addLog(p, `커버 이미지 추출 실패: ${e.message}`, 'warn');
    }
  }
  return { rec, clipsInfo };
}

export async function extractCoverImages(tl, videoFile, outDir, base) {
  fs.mkdirSync(outDir, { recursive: true });
  const cov = tl.scenes?.[0]?.isCover ? tl.scenes[0] : null;
  const t = cov ? Math.min(cov.duration * 0.5, Math.max(0, cov.duration - 0.3)) : 0.1;
  const png = path.join(outDir, `${base}.png`);
  const jpg = path.join(outDir, `${base}.jpg`);
  await runFfmpeg(['-ss', t.toFixed(3), '-i', videoFile, '-frames:v', '1', png]);
  await runFfmpeg(['-i', png, '-q:v', '2', jpg]);
  return { png, jpg };
}

/** 엔딩 배경 이미지 생성 (AI 배경이 실패하면 스타일 색상 배경으로 대체) */
export async function ensureOutroBackground(p, tl) {
  const want = tl.outro.bgType || 'color';
  let r;
  try {
    if (want === 'ai' && !aiImageAvailable()) throw new Error('Gemini API 키 없음');
    r = await makeOutroBackground(p, tl, { type: want, mediaId: tl.outro.mediaId });
  } catch (e) {
    addLog(p, `엔딩 배경(${want}) 생성 실패 → 스타일 색상 배경 사용: ${e.message}`, 'warn');
    r = await makeOutroBackground(p, tl, { type: 'color' });
    r.fallbackReason = e.message;
  }
  Object.assign(tl.outro, r);
  applyOutro(tl);
  return r;
}

/** 장면 사진과 자막이 맞는지 AI가 사진을 보며 검사 (apply=true면 안 맞는 자막을 바로 고침) */
/** 장면에 실제로 나오는 화면: 사진은 그 사진, 동영상은 장면에서 쓰는 구간의 가운데 프레임 (자막 점검·대본용) */
export async function sceneFrameFile(p, scene, m) {
  const dir = projectDir(p.id);
  if (m.kind !== 'video') return path.join(dir, m.workFile);
  const t = Math.max(0, (scene.trimIn || 0) + (scene.duration * (scene.speed || 1)) / 2);
  const shot = m.shots?.find((x) => x.id === scene.shotId);
  if (shot && Math.abs(shot.bestT - t) < 0.4) return path.join(dir, shot.keyFile);
  const out = path.join(dir, 'cache', 'frames', `${m.id}_${t.toFixed(2)}.jpg`);
  if (!fs.existsSync(out)) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await runFfmpeg(['-ss', t.toFixed(2), '-i', path.join(dir, m.proxyFile || m.workFile), '-frames:v', '1', '-vf', 'scale=1024:1024:force_original_aspect_ratio=decrease', '-q:v', '3', out]);
  }
  return out;
}

export async function verifyCaptionsStep(p, tl, { apply = false, sceneIds = null } = {}) {
  const dir = projectDir(p.id);
  const items = [];
  for (const cap of tl.captions) {
    if (cap.isCover || cap.isOutro) continue;
    const ids = captionScenes(cap);
    if (sceneIds && !ids.some((id) => sceneIds.includes(id))) continue;
    const scenes = ids.map((id) => tl.scenes.find((s) => s.id === id)).filter((s) => s && !s.isCover && !s.isOutro);
    const medias = scenes.map((s) => p.media.find((m) => m.id === s.mediaId));
    if (!scenes.length || medias.some((m) => !m)) continue;
    // AI에게는 자막 ID를 '장면 ID'로 전달
    const files = [];
    for (let k = 0; k < scenes.length; k++) files.push(await sceneFrameFile(p, scenes[k], medias[k]));
    items.push({ sceneId: cap.id, captionId: cap.id, sceneIds: scenes.map((s) => s.id), files, lines: cap.lines, purpose: scenes[0].purpose, isHook: !!cap.isHook });
  }
  if (!items.length) return { results: [], applied: 0 };
  const raw = await aiVerifyCaptions({ blog: p.blog || {}, items, toneSamples: toneSamples(p.blogRaw) });
  const results = raw.map((r) => {
    const it = items.find((x) => x.captionId === r.sceneId);
    return it ? { ...r, captionId: it.captionId, sceneIds: it.sceneIds, offSceneIds: (r.offPhotos || []).map((k) => it.sceneIds[k - 1]).filter(Boolean) } : null;
  }).filter(Boolean);
  let applied = 0;
  if (apply) {
    for (const r of results) {
      const it = items.find((x) => x.captionId === r.captionId);
      const cap = tl.captions.find((c) => c.id === r.captionId);
      if (!it || !cap) continue;
      // 묶음 중 자막과 안 맞는 사진은 자막에서 분리 (남는 사진이 있을 때만)
      if (r.offSceneIds.length && r.offSceneIds.length < it.sceneIds.length) {
        detachScenesFromCaption(tl, cap, r.offSceneIds);
        r.detached = true;
        applied++;
      }
      // 후킹 문구는 사용자가 고른 문구일 수 있어 자동으로 바꾸지 않음 (결과만 보고)
      if (it.isHook || !r.fixedLines?.length) continue;
      // 일부 사진만 어긋난 경우는 사진만 떼어내고 자막은 그대로 — 단, 말투가 딱딱하면 말투만 고침
      const offOnly = r.verdict === 'partial' && r.offSceneIds.length;
      if (offOnly && r.tone !== 'stiff') continue;
      const toneFix = r.verdict === 'match' || offOnly;
      if (toneFix) {
        // 사진과는 맞는데 말투만 딱딱한 경우: 고친 자막이 원래보다 덜 딱딱할 때만 바꿈
        if (r.tone !== 'stiff' || captionToneIssues(r.fixedLines).length > captionToneIssues(cap.lines).length) continue;
        r.toneFixed = true;
      }
      cap.lines = r.fixedLines;
      cap.highlight = (r.fixedHighlight || []).filter((w) => r.fixedLines.join(' ').includes(w));
      r.applied = true;
      applied++;
    }
  }
  p.captionCheck = { at: new Date().toISOString(), results, applied };
  return { results, applied };
}

/** 자막에서 일부 장면을 떼어냄 → 자막 구간을 남은 장면에 맞춰 줄임 (떼어낸 장면은 자막 없이 사진만) */
export function detachScenesFromCaption(tl, cap, offIds) {
  const keep = captionScenes(cap).filter((id) => !offIds.includes(id));
  if (!keep.length) return;
  const layout = layoutScenes(tl.scenes);
  cap.sceneIds = keep;
  cap.sceneId = keep[0];
  const span = captionSpan(layout, tl.scenes, cap);
  const first = tl.scenes.findIndex((s) => s.id === keep[0]);
  cap.start = +(span.start + (cap.isHook && first === 0 ? 0 : 0.15)).toFixed(3);
  cap.end = +(span.end - 0.12).toFixed(3);
}

/** 내레이션 대본 만들기: 자막(묶음)마다 1문장 + 엔딩 한마디. AI가 있으면 말하듯 다시 쓰고, 없으면 자막 문장 사용 */
/** 장면들에 실제로 보이는 것 (AI 사진·동영상 분석 결과) — 대본이 화면과 맞도록 */
function seenOn(p, tl, sceneIds) {
  const parts = [];
  for (const id of sceneIds) {
    const sc = tl.scenes.find((x) => x.id === id);
    const m = sc && p.media.find((x) => x.id === sc.mediaId);
    if (!m) continue;
    const a = (sc.shotId && m.shots?.find((x) => x.id === sc.shotId)?.ai) || m.ai;
    if (a) parts.push([a.description, a.action].filter(Boolean).join(' / '));
  }
  return parts.join(' → ') || null;
}

export async function buildNarrationScript(p, tl) {
  const layout = layoutScenes(tl.scenes);
  const items = [];
  for (const c of tl.captions) {
    if (c.isCover || c.isOutro || !c.lines?.length) continue;
    const span = captionSpan(layout, tl.scenes, c);
    if (span) items.push({ id: c.id, sceneId: captionScenes(c)[0], lines: c.lines, start: span.start, duration: span.end - span.start, seen: seenOn(p, tl, captionScenes(c)) });
  }
  const oi = tl.scenes.findIndex((s) => s.isOutro);
  if (oi >= 0 && tl.outro?.title) items.push({ id: 'outro', sceneId: tl.scenes[oi].id, lines: [tl.outro.title], start: layout.items[oi].start, duration: layout.items[oi].duration });
  let texts = {};
  if (aiAvailable()) {
    try { texts = await aiNarrationScript({ blog: p.blog || {}, items, toneSamples: toneSamples(p.blogRaw) }); } catch (e) { addLog(p, `AI 내레이션 대본 실패 → 자막 문장 사용: ${e.message}`, 'warn'); }
  }
  tl.narration = {
    voice: 'natural-female', rate: 1, volume: 1, duckLevel: 0.3, ...(tl.narration || {}), enabled: true,
    segments: items.map((it, k) => ({ id: `nr_${Date.now().toString(36)}${k}`, sceneId: it.sceneId, captionId: it.id, text: texts[it.id] || it.lines.join(' '), start: +(it.start + (it.id === 'outro' ? 0.25 : 0.15)).toFixed(3), duration: 0, file: null })),
    scriptBy: Object.keys(texts).length ? 'claude' : 'captions',
  };
  return tl.narration;
}

/** 렌더링 전에 내레이션 음성 준비: 대본이 없으면 만들고, 음성이 없거나 목소리·문장이 바뀐 문장만 새로 만든다 */
export async function ensureNarrationAudio(p, tl, { onProgress } = {}) {
  const n = tl.narration;
  if (!n?.enabled) return { made: 0 };
  if (!ttsAvailable()) { addLog(p, '내레이션이 켜져 있지만 Google TTS 키가 없어 내레이션 없이 만들어요', 'warn'); return { made: 0, reason: 'NO_KEY' }; }
  if (!n.segments?.length) await buildNarrationScript(p, tl);
  const dir = projectDir(p.id);
  const need = tl.narration.segments.filter((s) => s.text && (narrNeedsAudio(tl.narration, s) || !fs.existsSync(path.join(dir, s.file))));
  if (!need.length) {
    // 새로 만들 음성이 없어도, 예전에 겹치게 만들어진 내레이션이 있으면 장면을 늘려서 바로잡음
    const fit = fitTimelineToNarration(tl, p);
    if (fit.changed) addLog(p, `내레이션이 겹치지 않게 영상 길이를 ${fit.before.toFixed(1)}초 → ${fit.after.toFixed(1)}초로 맞췄어요`);
    return { made: 0, retimed: fit.changed, fit };
  }
  const res = await generateNarration(need, { voice: tl.narration.voice, rate: tl.narration.rate || 1, dir, total: tl.total, onProgress, all: tl.narration.segments });
  for (const s of tl.narration.segments) if (res[s.id]) Object.assign(s, res[s.id], { voiceUsed: tl.narration.voice, textUsed: s.text });
  addLog(p, `내레이션 음성 ${need.length}문장 생성`);
  // 실제 음성 길이로 다시 맞춤: 문장이 겹치면 장면을 늘림 (말을 빠르게 하지 않음)
  const fit = fitTimelineToNarration(tl, p);
  if (fit.changed) addLog(p, `내레이션이 겹치지 않게 영상 길이를 ${fit.before.toFixed(1)}초 → ${fit.after.toFixed(1)}초로 맞췄어요`);
  return { made: need.length, retimed: fit.changed, fit };
}

/**
 * 새 영상의 배경음악 정하기. 이전 영상들과 겹치지 않게:
 *  - fresh(기본): 영상 분위기(AI 분석 음악 분위기·추천 카테고리·영상 스타일)에 맞춰 새 곡을 만든다
 *  - library: 라이브러리에서 고르되 최근 영상에 쓴 곡은 뒤로 미룬다
 */
export async function chooseMusicForProject(p, plan, { forceNew = false } = {}) {
  const avoid = recentMusicIds(p.id);
  const current = p.timeline?.music?.trackId;
  if (!forceNew && current && getTrack(current)) return current; // 다시 기획할 때는 쓰던 곡 유지
  const ctx = { styleId: plan?.styleId, category: p.blog?.category, moods: p.blog?.musicMood || [], aiCategories: plan?.musicCategories || [], avoid };
  const mode = p.settings?.musicMode || getSettings().musicMode || 'fresh';
  if (mode === 'fresh' || forceNew) {
    try {
      const t = await generateTrack({ ...ctx, projectId: p.id });
      addLog(p, `이 영상만을 위한 새 배경음악을 만들었어요: ${t.title} (${t.category}, ${t.bpm} BPM)`);
      return t.id;
    } catch (e) {
      addLog(p, `새 배경음악 만들기 실패 → 라이브러리에서 선택: ${e.message}`, 'warn');
    }
  }
  return recommendTracks(ctx.styleId, ctx)[0]?.id || null;
}

/** 블로그 원문에서 블로거 말투가 드러나는 문장 몇 개 (자막을 사람 말투로 쓰게 하는 참고용) */
export function toneSamples(raw) {
  // 인터넷에서 찾은 가게 정보는 블로거 말투가 아니니, 사용자가 직접 쓴 메모에서만 말투를 따옴
  const src = raw?.kind === 'place' || raw?.kind === 'product' ? raw.userNotes : raw?.text;
  const sents = String(src || '').split(/(?<=[.!?~ㅎㅋ])\s+|\n+/).map((x) => x.trim())
    .filter((x) => x.length >= 8 && x.length <= 45 && /[요다죠네음함ㅎㅋ!~]$|[요다죠네]\W*$/.test(x) && !/^\[/.test(x));
  if (sents.length <= 8) return sents;
  const step = sents.length / 8;
  return Array.from({ length: 8 }, (_, i) => sents[Math.floor(i * step)]);
}

export async function postsStep(p) {
  if (aiAvailable()) {
    try {
      p.posts = await aiGeneratePosts({ blog: p.blog, plan: { hookText: p.plan?.hooks?.[p.timeline?.hookIndex || 0]?.text } });
      return;
    } catch (e) {
      addLog(p, `AI 게시글 생성 실패 → 규칙 기반: ${e.message}`, 'warn');
    }
  }
  p.posts = generatePostsRules(p.blog || {}, p.plan?.hooks?.[p.timeline?.hookIndex || 0]?.text);
}

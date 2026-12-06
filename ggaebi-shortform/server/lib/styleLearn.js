// 영상 스타일 학습: 참고 영상 분석 + 사용자가 직접 수정한 편집 내용 분석
// 분석 결과는 "제안"으로만 만들어지고, 사용자가 승인한 경우에만 스타일 규칙으로 저장된다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { FFMPEG, ffprobe, runFfmpeg } from './ffmpeg.js';
import { analyzeAudioFile } from './music/beats.js';
import { aiAvailable, aiAnalyzeReferenceFrames } from './ai.js';
import { getSettings, DATA_DIR } from './config.js';
import { userStyles, saveUserStyles, SUBTITLE_STYLES } from './styles.js';

function runCapture(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG.path, ['-hide_banner', '-nostdin', ...args], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', () => resolve(err));
  });
}

export async function analyzeReferenceVideo(file, originalName) {
  const info = ffprobe(file);
  const dur = info.duration;
  // 장면 전환(컷) 감지
  const sceneLog = await runCapture(['-i', file, '-vf', "scale=320:-2,select='gt(scene,0.32)',showinfo", '-an', '-f', 'null', '-']);
  const cuts = [...sceneLog.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1])).filter((t) => t > 0.2 && t < dur - 0.2);
  const shots = [0, ...cuts, dur];
  const shotLens = [];
  for (let i = 1; i < shots.length; i++) if (shots[i] - shots[i - 1] > 0.15) shotLens.push(shots[i] - shots[i - 1]);
  const avgShot = shotLens.length ? shotLens.reduce((a, b) => a + b, 0) / shotLens.length : dur;
  // 색감 통계
  const statLog = await runCapture(['-i', file, '-vf', 'fps=2,scale=320:-2,signalstats,metadata=print', '-an', '-f', 'null', '-']);
  const y = [...statLog.matchAll(/signalstats\.YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
  const sat = [...statLog.matchAll(/signalstats\.SATAVG=([\d.]+)/g)].map((m) => Number(m[1]));
  const avg = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  const brightness = avg(y) / 255;
  const saturation = avg(sat) / 128;
  let bpm = null;
  if (info.hasAudio) {
    try { bpm = (await analyzeAudioFile(file)).bpm; } catch { /* */ }
  }
  // 프레임 추출 (자막 스타일 분석용)
  const tmp = path.join(DATA_DIR, 'tmp', `ref_${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(tmp, { recursive: true });
  const frames = [];
  const times = [0.6, ...[0.2, 0.4, 0.6, 0.8].map((f) => dur * f), Math.max(0, dur - 1)];
  for (let i = 0; i < times.length; i++) {
    const out = path.join(tmp, `f${i}.jpg`);
    try {
      await runFfmpeg(['-ss', times[i].toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=540:-2', out]);
      frames.push(out);
    } catch { /* */ }
  }
  const metrics = {
    file: originalName,
    duration: +dur.toFixed(2),
    shotCount: shotLens.length,
    avgShot: +avgShot.toFixed(2),
    cutsPerSec: +(cuts.length / Math.max(1, dur)).toFixed(2),
    brightness: +brightness.toFixed(3),
    saturation: +saturation.toFixed(3),
    bpm,
    pace: avgShot < 1.4 ? '빠름' : avgShot < 2.6 ? '보통' : '느림',
  };
  let visual = null;
  let visualNote = null;
  if (aiAvailable() && getSettings().allowPhotoUpload) {
    try { visual = await aiAnalyzeReferenceFrames(frames, metrics); } catch (e) { visualNote = `AI 프레임 분석 실패: ${e.message}`; }
  } else {
    visualNote = '자막 스타일·폰트·후킹/마무리 방식 분석은 Claude API 키 + 사진 외부 전송 동의가 필요해요. 지금은 길이·컷 속도·색감·음악 템포만 측정했어요.';
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  return { metrics, visual, visualNote, proposal: proposeFromReference(metrics, visual) };
}

function proposeFromReference(m, v) {
  const rules = {};
  const reasons = [];
  rules.avgScene = Math.max(0.9, Math.min(4, +m.avgShot.toFixed(1)));
  reasons.push(`장면 평균 길이 ${m.avgShot}초 (${m.pace})`);
  rules.transitions = m.avgShot < 1.6 ? ['cut', 'cut', 'slideleft'] : m.avgShot > 2.8 ? ['fade', 'fade', 'fadeblack'] : ['fade', 'cut', 'slideleft'];
  rules.colorPreset = m.saturation > 0.42 ? 'vivid' : m.brightness < 0.38 ? 'cinematic' : m.brightness > 0.6 ? 'bright' : 'warm';
  reasons.push(`색감: 밝기 ${Math.round(m.brightness * 100)}%, 채도 ${Math.round(m.saturation * 100)}% → ${rules.colorPreset}`);
  if (m.bpm) { rules.musicEnergy = m.bpm >= 110 ? 'high' : 'calm'; reasons.push(`음악 템포 약 ${m.bpm} BPM`); }
  if (v) {
    const sub = {};
    if (v.subtitlePosition && v.subtitlePosition !== 'unknown') sub.position = v.subtitlePosition;
    const fontMap = { gothic_bold: 'pretendard-extrabold', gothic: 'pretendard-bold', serif: 'nanummyeongjo-bold', handwriting: 'nanumpen', rounded: 'jua' };
    if (fontMap[v.fontType]) sub.font = fontMap[v.fontType];
    if (v.subtitleSizeRatio) sub.size = Math.round(Math.max(48, Math.min(110, v.subtitleSizeRatio * 1920)));
    if (v.textColor && /^#?[0-9a-f]{6}$/i.test(v.textColor)) sub.color = v.textColor.startsWith('#') ? v.textColor : `#${v.textColor}`;
    sub.boxEnabled = !!v.hasBackgroundBox;
    if (v.hasOutline === false) sub.outlineWidth = 0;
    rules.subtitle = sub;
    rules.hookStyle = v.hookStyle;
    rules.endingStyle = v.endingStyle;
    reasons.push(`자막: ${v.summary}`);
  }
  return { rules, reasons };
}

/** 사용자가 직접 수정한 편집 내용 분석 → 규칙 제안 */
export function proposeFromEdits(project) {
  const a = project.timelineOriginal, b = project.timeline;
  if (!a || !b) return { rules: {}, reasons: ['비교할 AI 원본 편집본이 없어요.'] };
  const rules = {};
  const reasons = [];
  const avgA = a.total / Math.max(1, a.scenes.length), avgB = b.total / Math.max(1, b.scenes.length);
  if (Math.abs(avgA - avgB) > 0.3) { rules.avgScene = +avgB.toFixed(1); reasons.push(`장면 평균 길이를 ${avgA.toFixed(1)}초 → ${avgB.toFixed(1)}초로 바꿨어요`); }
  const sa = a.subtitleStyle, sb = b.subtitleStyle;
  const subDiff = {};
  for (const k of ['font', 'size', 'color', 'highlightColor', 'outlineWidth', 'boxEnabled', 'boxColor', 'position', 'animIn', 'animOut', 'lineSpacing']) {
    if (JSON.stringify(sa[k]) !== JSON.stringify(sb[k])) { subDiff[k] = sb[k]; reasons.push(`자막 ${k}: ${sa[k]} → ${sb[k]}`); }
  }
  if (Object.keys(subDiff).length) rules.subtitle = subDiff;
  const ta = a.scenes.map((s) => s.transitionOut.type).join(), tb = b.scenes.map((s) => s.transitionOut.type);
  if (ta !== tb.join()) { rules.transitions = [...new Set(tb.filter((t) => t))].slice(0, 4); reasons.push(`화면 전환을 ${rules.transitions.join(', ')} 위주로 바꿨어요`); }
  if (a.color?.preset !== b.color?.preset) { rules.colorPreset = b.color.preset; reasons.push(`색감 프리셋: ${a.color?.preset} → ${b.color?.preset}`); }
  if (Math.abs((a.music?.volume ?? 0.8) - (b.music?.volume ?? 0.8)) > 0.1) { rules.musicVolume = b.music.volume; reasons.push(`배경음악 볼륨 ${Math.round((b.music.volume) * 100)}%`); }
  if (!reasons.length) reasons.push('AI 원본과 비교해 눈에 띄는 편집 습관 변화가 없어요.');
  return { rules, reasons };
}

export function saveLearnedProposal(name, source, proposal) {
  const u = userStyles();
  const rec = { id: `ls_${Date.now().toString(36)}`, name: name || '내 편집 스타일', source, rules: proposal.rules, reasons: proposal.reasons, approved: false, createdAt: new Date().toISOString() };
  u.learned.push(rec);
  saveUserStyles(u);
  return rec;
}

export function approveLearned(id, { activate = true, rules } = {}) {
  const u = userStyles();
  const rec = u.learned.find((l) => l.id === id);
  if (!rec) throw new Error('스타일을 찾을 수 없어요');
  if (rules) rec.rules = rules;
  rec.approved = true;
  rec.approvedAt = new Date().toISOString();
  if (activate) u.activeLearnedId = id;
  saveUserStyles(u);
  return rec;
}

/** 승인된 학습 스타일을 영상 스타일/자막 스타일에 적용 */
export function applyLearnedRules(rules, videoStyle, subStyle) {
  const vs = { ...videoStyle };
  const ss = { ...subStyle };
  if (!rules) return { vs, ss };
  if (rules.avgScene) { vs.avgScene = rules.avgScene; vs.minScene = Math.min(vs.minScene, Math.max(0.8, rules.avgScene * 0.65)); }
  if (rules.transitions?.length) vs.transitions = rules.transitions;
  if (rules.colorPreset) vs.color = rules.colorPreset;
  if (rules.subtitle) Object.assign(ss, rules.subtitle);
  return { vs, ss };
}

export { SUBTITLE_STYLES };

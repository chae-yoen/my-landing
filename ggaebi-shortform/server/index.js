// 깨비의 AI 숏폼 메이커 — 로컬 서버
import { BACKGROUND, LOG_FILE } from './lib/bglog.js'; // 가장 먼저: 백그라운드 실행 기록
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  DATA_DIR, WEB_DIST, FONTS_DIR, MUSIC_DIR, SFX_DIR, getSettings, saveSettings, secretStatus, setSecret, getSecret,
} from './lib/config.js';
import { ffmpegStatus, FFMPEG } from './lib/ffmpeg.js';
import {
  createProject, loadProject, saveProject, withProject, listProjects, deleteProject, projectDir, summary, addLog, STATUSES, dirSize,
} from './lib/store.js';
import { fetchNaverPost, fromPastedText, fromDocumentFile, fromPlaceResearch, fromProductResearch, BlogFetchError } from './lib/blog.js';
import { ingestFile, computeQualityFlags, categorySetFor, kindOf } from './lib/media.js';
import { withUsageContext, usageSummary } from './lib/usage.js';
import { prefetchBlog, scheduleMediaPrefetch, settlePrefetch } from './lib/prefetch.js';
import { pushPublicKey, subscribePush, unsubscribePush, notifyProject } from './lib/push.js';
import { analyzeBlogStep, analyzeMediaStep, planStep, renderStep, postsStep, verifyCaptionsStep, toneSamples, ensureNarrationAudio, buildNarrationScript, chooseMusicForProject, sceneFrameFile } from './lib/pipeline.js';
import { runJob, getJob, cancelJob, jobsForProject, updateJob, onJobEnd, runningProjectIds } from './lib/jobs.js';
import { diskInfo, pruneCaches, fmtMB } from './lib/diskspace.js';
import { aiAvailable, aiOcrScreenshots, aiResearchPlace, aiResearchProduct, placeSourceNote, aiRegenerateScene, estimateCost, recentUsage, MODEL_PRICES } from './lib/ai.js';
import {
  ensureBuiltinLibrary, libraryStatus, allTracks, getTrack, addUserTrack, updateUserTrack, deleteUserTrack, deleteGeneratedTrack, listSfx, recommendTracks,
} from './lib/music/library.js';
import { VIDEO_STYLES, SUBTITLE_STYLES, COLOR_PRESETS, MOODS, PLATFORMS, userStyles, saveUserStyles, allSubtitleStyles } from './lib/styles.js';
import { TRANSITIONS, MOTIONS, FITS, SAFE_AREAS, CAPTION_IN, CAPTION_OUT, layoutScenes } from '../shared/timeline.js';
import { fontRegistry } from './lib/fonts.js';
import { realignToMusic, reflowTimeline, buildTimeline, fitTimelineToNarration, retimeTimeline } from './lib/planner.js';
import { renderStill, blurFillCanvas, VARIANTS, prewarmClips, RENDER_CPUS } from './lib/render.js';
import { buildCapcutPackage } from './lib/exporter.js';
import { buildSrt, buildAss } from './lib/subtitles.js';
import { VOICE_STYLES, listAvailableVoices, synthesize, ttsAvailable, estimateTtsCost, generateNarration, voiceSample } from './lib/tts.js';
import { I2V_PRESETS, estimateI2vCost, i2vAvailable, generateI2v } from './lib/i2v.js';
import { analyzeReferenceVideo, proposeFromEdits, saveLearnedProposal, approveLearned } from './lib/styleLearn.js';
import { wrapCaption, shortenForCaption, containsBanned } from './lib/ruleAnalysis.js';
import { CAPCUT_SUPPORT } from './lib/capcut.js';
import { makeOutroBackground, aiImageAvailable, findImageModel, AI_IMAGE_COST } from './lib/outroBg.js';
import { OUTRO_PALETTES } from '../shared/cover.js';
import { captionForScene } from '../shared/timeline.js';
import {
  accessMiddleware, isRemote, roleOf, sessionKey, passwordSet, checkPassword, setPassword, login, logout, listSessions, revokeSession,
  createInvite, listInvites, deleteInvite, acceptInvite, createShare, listShares, getShare, deleteShare, loginPage, sharePage, pageShell, welcomePage,
} from './lib/access.js';
import { bgRequestMiddleware, bgResult } from './lib/bgRequests.js';
import { tunnelStatus, startTunnel, stopTunnel, installCloudflared, resumeTunnel, setTunnelMode, ackUrlChange } from './lib/tunnel.js';
import { launcherSupport, autoLaunchOn, setAutoLaunch, createShortcuts, shortcutExists } from './lib/launcher.js';
import { createRequire } from 'node:module';
const { codeFingerprint } = createRequire(import.meta.url)('../scripts/fingerprint.cjs');
const STARTED_FINGERPRINT = codeFingerprint(); // 켜질 때의 프로그램 버전

const app = express();
app.use(express.json({ limit: '20mb' }));
app.disable('x-powered-by');
// 클라우드 서버는 'PC에서 직접 열기'가 없으니, 처음 비밀번호는 서버 설정의 GGAEBI_ADMIN_PASSWORD로 정함 (이미 있으면 건드리지 않음)
if (process.env.GGAEBI_ADMIN_PASSWORD && !passwordSet()) {
  try { setPassword(process.env.GGAEBI_ADMIN_PASSWORD); console.log('  🔒 서버 설정의 비밀번호로 로그인 비밀번호를 정했어요'); } catch (e) { console.error('  비밀번호 설정 실패:', e.message); }
}
const wrap = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((e) => {
    const status = e.status || (e instanceof BlogFetchError ? 422 : 400);
    if (status >= 500 || !(e instanceof BlogFetchError)) console.error(e?.stack || e);
    res.status(status).json({ error: e.message, code: e.code || null, detail: e.detail || null });
  });
};

// 어디서나 접속: 이 PC가 아닌 곳에서 들어오면 로그인(비밀번호·초대 링크) 필요
app.use(accessMiddleware);
// 휴대폰이 다른 앱으로 넘어가 응답을 못 받아도, 서버는 끝까지 처리하고 결과를 보관해 둠 (앱으로 돌아오면 받아 감)
app.use(bgRequestMiddleware((req) => sessionKey(req)));
app.get('/api/bg/:id', (req, res) => {
  const r = bgResult(req.params.id, sessionKey(req));
  if (!r) return res.status(404).json({ error: '보관된 결과가 없어요', code: 'BG_NOT_FOUND' });
  res.json(r);
});
// API 사용량 기록용: 이 요청(과 여기서 시작된 작업)이 어느 프로젝트·누구 것인지
app.use((req, res, next) => {
  const m = req.path.match(/^\/api\/projects\/(p_[\w-]+)/);
  withUsageContext({ projectId: m ? m[1] : null, role: roleOf(req) || 'owner' }, next);
});

// ---- 로그인 · 초대 · 공유 (공개 경로) ----
app.get('/login', (req, res) => {
  if (roleOf(req)) return res.redirect(302, '/');
  res.type('html').send(loginPage(String(req.query.next || '/')));
});
app.post('/api/auth/login', wrap(async (req, res) => {
  if (!passwordSet()) throw Object.assign(new Error('아직 원격 접속 비밀번호가 없어요'), { status: 403 });
  login(req, res, req.body?.password);
  res.json({ ok: true });
}));
app.post('/api/auth/logout', (req, res) => { logout(req, res); res.json({ ok: true }); });
const CLOUD = process.env.GGAEBI_CLOUD === '1'; // 클라우드 서버에서 실행 중 (PC 전용 기능 숨김)
app.get('/api/auth/me', (req, res) => res.json({ role: roleOf(req), remote: isRemote(req), passwordSet: passwordSet(), cloud: CLOUD }));
app.get('/welcome', (req, res) => res.type('html').send(welcomePage(String(req.query.for || '').slice(0, 40))));
app.get('/i/:token', (req, res) => {
  if (!passwordSet()) return res.status(403).type('html').send(pageShell('초대 링크', '<div class="card"><h1>원격 접속이 꺼져 있어요</h1></div>'));
  const inv = acceptInvite(req, res, req.params.token);
  if (inv) return res.redirect(302, `/welcome?for=${encodeURIComponent(inv.label || '')}`);
  res.status(404).type('html').send(pageShell('초대 링크', '<div class="card"><div class="logo">🔒</div><h1>만료되었거나 취소된 초대 링크예요</h1><p>초대해 준 사람에게 새 링크를 받아 주세요.</p></div>'));
});
function shareTarget(token, count) {
  const sh = getShare(token, { count });
  if (!sh) return null;
  let p;
  try { p = loadProject(sh.projectId); } catch { return null; }
  const r = (p.renders || []).find((x) => x.id === sh.renderId);
  if (!r?.file) return null;
  const dir = projectDir(p.id);
  const file = path.join(dir, r.file);
  if (!fs.existsSync(file)) return null;
  const cover = r.coverJpg && fs.existsSync(path.join(dir, r.coverJpg)) ? path.join(dir, r.coverJpg) : null;
  return { sh, p, r, file, cover };
}
const goneShare = (res) => res.status(404).type('html').send(pageShell('공유 영상', '<div class="card"><div class="logo">🎬</div><h1>볼 수 없는 영상이에요</h1><p>공유가 끝났거나 링크가 잘못됐어요.</p></div>'));
app.get('/s/:token', (req, res) => {
  const t = shareTarget(req.params.token, true);
  if (!t) return goneShare(res);
  res.type('html').send(sharePage(req.params.token, t.sh, { hasCover: !!t.cover, origin: publicBase(req) }));
});
app.get('/s/:token/video', (req, res) => {
  const t = shareTarget(req.params.token);
  if (!t) return res.status(404).end();
  res.sendFile(t.file, { headers: { 'Cache-Control': 'private, max-age=300' } });
});
app.get('/s/:token/cover', (req, res) => {
  const t = shareTarget(req.params.token);
  if (!t?.cover) return res.status(404).end();
  res.sendFile(t.cover);
});
app.get('/s/:token/download', (req, res) => {
  const t = shareTarget(req.params.token);
  if (!t) return goneShare(res);
  res.download(t.file, `${(t.sh.title || 'ggaebi-shortform').replace(/[\\/:*?"<>|]/g, '_')}.mp4`);
});

/** 다른 사람에게 줄 주소의 앞부분: 터널이 켜져 있으면 인터넷 주소, 아니면 지금 연 주소 */
function publicBase(req) {
  const t = tunnelStatus();
  if (t.status === 'running' && t.url) return t.url;
  const proto = req.headers['x-forwarded-proto'] || 'http';
  return `${proto}://${req.headers.host}`;
}

// ---- 어디서나 접속 설정 (이 PC 또는 비밀번호로 로그인한 주인만) ----
app.get('/api/access', (req, res) => {
  const base = publicBase(req);
  res.json({
    passwordSet: passwordSet(),
    remote: isRemote(req),
    tunnel: tunnelStatus(),
    autoStart: !!getSettings().remoteAutoStart,
    publicBase: base,
    invites: listInvites().map((v) => ({ ...v, link: `${base}/i/${v.token}` })),
    sessions: listSessions(req),
    shares: listShares().map((v) => ({ ...v, link: `${base}/s/${v.token}` })),
  });
});
app.put('/api/access/password', wrap(async (req, res) => {
  if (passwordSet() && isRemote(req) && !checkPassword(req.body?.current)) throw Object.assign(new Error('지금 비밀번호가 맞지 않아요'), { status: 401 });
  const cur = String(req.headers.cookie || '').match(/gg_session=([^;]+)/)?.[1];
  setPassword(req.body?.password, isRemote(req) ? cur : null);
  res.json({ ok: true });
}));
app.post('/api/access/tunnel/install', wrap(async (req, res) => {
  const p = await installCloudflared();
  res.json({ ok: true, path: p, tunnel: tunnelStatus() });
}));
// 비밀번호가 없어도 켤 수 있음: 그때는 완성 영상 공유 페이지만 열리고, 사이트(편집 화면)는 비밀번호를 정하기 전까지 잠겨 있음
app.post('/api/access/tunnel/start', wrap(async (req, res) => {
  const t = await startTunnel(PORT);
  saveSettings({ remoteAutoStart: true }); // 한 번 켜면 PC·프로그램을 다시 켤 때도 자동으로 다시 연결
  res.json(t);
}));
app.put('/api/access/tunnel/mode', wrap(async (req, res) => {
  const t = await setTunnelMode(req.body?.mode, PORT);
  if (t.status === 'running') saveSettings({ remoteAutoStart: true });
  res.json(t);
}));
app.post('/api/access/tunnel/ack-change', (req, res) => { ackUrlChange(); res.json(tunnelStatus()); });
/** 휴대폰으로 열기·공유: 인터넷 주소가 없으면 (cloudflared 설치 →) 켜서 주소를 돌려줌 */
app.post('/api/access/public', wrap(async (req, res) => {
  let t = tunnelStatus();
  if (t.status !== 'running') {
    if (!t.installed && t.mode !== 'tailscale') await installCloudflared();
    t = await startTunnel(PORT);
    saveSettings({ remoteAutoStart: true });
  }
  res.json({ url: t.url, passwordSet: passwordSet() });
}));
app.post('/api/access/tunnel/stop', (req, res) => {
  if (isRemote(req)) return res.status(400).json({ error: '원격으로 접속한 상태에서 끄면 다시 켤 수 없어서, 끄기는 이 PC에서만 할 수 있어요' });
  stopTunnel();
  saveSettings({ remoteAutoStart: false });
  res.json(tunnelStatus());
});
app.put('/api/access/autostart', (req, res) => res.json(saveSettings({ remoteAutoStart: !!req.body?.on })));
app.post('/api/access/invites', wrap(async (req, res) => {
  if (!passwordSet()) throw Object.assign(new Error('먼저 원격 접속 비밀번호를 정해 주세요'), { status: 400 });
  const v = createInvite(req.body || {});
  res.json({ ...v, link: `${publicBase(req)}/i/${v.token}` });
}));
app.delete('/api/access/invites/:token', (req, res) => { deleteInvite(req.params.token); res.json({ ok: true }); });
app.delete('/api/access/sessions/:id', (req, res) => { revokeSession(req.params.id); res.json({ ok: true }); });
app.get('/api/qr', wrap(async (req, res) => {
  const text = String(req.query.text || '').slice(0, 500);
  if (!/^https?:\/\//.test(text)) throw Object.assign(new Error('주소만 QR로 만들 수 있어요'), { status: 400 });
  let QRCode;
  try { QRCode = (await import('qrcode')).default; } catch { throw Object.assign(new Error('QR 코드 프로그램이 아직 설치되지 않았어요. 프로그램을 껐다가 start 파일로 다시 켜 주세요.'), { status: 503 }); }
  res.json({ dataUrl: await QRCode.toDataURL(text, { margin: 1, width: 360 }) });
}));

// ---- 프로그램 켜고 끄기·바로 열기 (이 PC에서만) ----
const localOnly = (req, res) => {
  // 이 PC 브라우저·실행 파일에서 보낸 요청만 (다른 사이트가 몰래 보내는 요청은 이 머리글을 붙일 수 없음)
  if (isRemote(req) || req.headers['x-gg-local'] !== '1') { res.status(403).json({ error: '이 PC에서만 할 수 있어요' }); return false; }
  return true;
};
app.get('/api/system', (req, res) => res.json({
  background: BACKGROUND, logFile: LOG_FILE, platform: process.platform, pid: process.pid, port: PORT,
  support: launcherSupport(), autoLaunch: autoLaunchOn(), shortcut: shortcutExists(), uptimeSec: Math.round(process.uptime()),
}));
app.post('/api/system/shutdown', (req, res) => {
  if (!localOnly(req, res)) return;
  res.json({ ok: true });
  const keep = !!req.body?.keepTunnel; // 새 버전으로 바꿀 때는 인터넷 주소 유지
  console.log(keep ? '새 버전으로 바꾸려고 꺼요 (인터넷 주소는 유지)' : '사용자가 프로그램을 껐어요');
  setTimeout(() => { try { stopTunnel({ keepRunning: keep }); } catch { /* */ } process.exit(0); }, 300);
});
app.put('/api/system/autolaunch', wrap(async (req, res) => {
  if (!localOnly(req, res)) return;
  const on = !!req.body?.on;
  const state = setAutoLaunch(on);
  saveSettings({ autoLaunchOptOut: !on }); // 끄면 start 파일이 다시 켜지 않게 기억
  res.json({ autoLaunch: state });
}));
app.post('/api/system/shortcut', wrap(async (req, res) => {
  if (!localOnly(req, res)) return;
  res.json(createShortcuts());
}));

// ---- 버전 확인·다시 시작 (업데이트 파일을 덮어쓴 뒤 새 버전으로) ----
app.get('/api/version', (req, res) => {
  let onDisk = STARTED_FINGERPRINT;
  try { onDisk = codeFingerprint(); } catch { /* */ }
  res.json({ fingerprint: STARTED_FINGERPRINT, onDisk, updateAvailable: onDisk !== STARTED_FINGERPRINT, pid: process.pid });
});
app.post('/api/system/restart', (req, res) => {
  if (!localOnly(req, res)) return;
  // 새 실행 도우미를 따로 띄워 두고(이 서버가 꺼지길 기다렸다가 필요하면 화면을 다시 만들고 켬) 이 서버는 종료
  const child = spawn(process.execPath, [path.join(fileURLToPath(new URL('..', import.meta.url)), 'scripts', 'server-ctl.cjs'), 'launch', `--after=${process.pid}`], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, GGAEBI_BACKGROUND: '1' },
  });
  child.unref();
  res.json({ ok: true });
  console.log('새 버전으로 다시 시작해요 (인터넷 주소는 유지)');
  setTimeout(() => { try { stopTunnel({ keepRunning: true }); } catch { /* */ } process.exit(0); }, 300);
});

// ---- 완성 영상 공유 링크 ----
app.get('/api/projects/:id/shares', (req, res) => {
  const base = publicBase(req);
  res.json({ publicBase: base, tunnel: tunnelStatus().status, shares: listShares(req.params.id).map((v) => ({ ...v, link: `${base}/s/${v.token}` })) });
});
app.post('/api/projects/:id/shares', wrap(async (req, res) => {
  const p = loadProject(req.params.id);
  const r = (p.renders || []).find((x) => x.id === req.body?.renderId);
  if (!r) throw Object.assign(new Error('공유할 영상을 찾을 수 없어요'), { status: 404 });
  const v = createShare({ projectId: p.id, renderId: r.id, title: `${p.title || '깨비 숏폼'}${r.label ? ` · ${r.label}` : ''}`, days: req.body?.days ?? 30 });
  res.json({ ...v, link: `${publicBase(req)}/s/${v.token}` });
}));
app.delete('/api/shares/:token', (req, res) => { deleteShare(req.params.token); res.json({ ok: true }); });

const TMP = path.join(DATA_DIR, 'tmp');
fs.mkdirSync(TMP, { recursive: true });
const upload = multer({ dest: TMP, limits: { fileSize: 4 * 1024 * 1024 * 1024, files: 300 } });
// multer는 파일명을 latin1로 해석하므로 한글 파일명 복원
const fixName = (n) => {
  try { return Buffer.from(n, 'latin1').toString('utf8'); } catch { return n; }
};


function cleanupFiles(files) {
  for (const f of files || []) fs.rm(f.path, { force: true }, () => {});
}

// ---------------- 상태·설정 ----------------
// 렌더링 중간 파일 정리 (완성 영상·사진·캡컷 ZIP은 그대로)
app.post('/api/storage/cleanup', wrap(async (req, res) => {
  const freed = pruneCaches({ busyProjects: runningProjectIds() });
  res.json({ freed, freedText: fmtMB(freed), disk: diskInfo() });
}));
app.get('/api/status', wrap(async (req, res) => {
  res.json({
    app: '깨비의 AI 숏폼 메이커',
    version: '1.0.0',
    ffmpeg: ffmpegStatus(),
    ai: { claude: aiAvailable(), tts: ttsAvailable(), i2v: i2vAvailable(), image: aiImageAvailable() },
    music: libraryStatus(),
    settings: getSettings(),
    dataDir: DATA_DIR,
    dataSize: dirSize(path.join(DATA_DIR, 'projects')),
    disk: diskInfo(),
  });
}));

app.get('/api/settings', (req, res) => res.json(getSettings()));
app.put('/api/settings', wrap(async (req, res) => {
  const allowed = ['claudeModel', 'claudeEffort', 'allowPhotoUpload', 'defaultPlatform', 'defaultDuration', 'defaultStyle', 'defaultMode', 'defaultSubtitleStyle', 'renderQuality', 'sfxEnabled', 'autoCover', 'autoOutro', 'outroBg', 'geminiImageModel', 'reviewHookCover', 'defaultNarration', 'krwPerUsd', 'monthlyBudgetUsd'];
  const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
  if (patch.claudeModel && !MODEL_PRICES[patch.claudeModel]) throw new Error('지원하지 않는 모델');
  if ('krwPerUsd' in patch) patch.krwPerUsd = Math.min(5000, Math.max(100, Number(patch.krwPerUsd) || 1400));
  if ('monthlyBudgetUsd' in patch) patch.monthlyBudgetUsd = Math.min(100000, Math.max(0, Number(patch.monthlyBudgetUsd) || 0));
  res.json(saveSettings(patch));
}));
app.get('/api/secrets', (req, res) => res.json(secretStatus()));
app.put('/api/secrets', wrap(async (req, res) => {
  setSecret(req.body.name, req.body.value || '');
  res.json(secretStatus());
}));
app.post('/api/secrets/test', wrap(async (req, res) => {
  const name = req.body.name;
  if (name === 'ANTHROPIC_API_KEY') {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const c = new Anthropic({ apiKey: getSecret(name), baseURL: process.env.GGAEBI_ANTHROPIC_BASE_URL || undefined });
    try {
      const m = await c.models.retrieve(getSettings().claudeModel);
      return res.json({ ok: true, message: `연결 성공: ${m.display_name || m.id} 사용 가능 (이 확인에는 비용이 들지 않아요)` });
    } catch (e) {
      return res.json({ ok: false, message: `연결 실패: ${e.message}` });
    }
  }
  if (name === 'GOOGLE_TTS_API_KEY') {
    try {
      const v = await listAvailableVoices();
      return res.json({ ok: true, message: `연결 성공: 사용 가능한 한국어 음성 ${v.styles.filter((s) => s.available).length}개` });
    } catch (e) {
      return res.json({ ok: false, message: e.message });
    }
  }
  if (name === 'GEMINI_API_KEY') {
    try {
      const model = await findImageModel();
      return res.json({ ok: true, message: `연결 성공: 이미지 생성 모델 '${model}' 사용 가능 (확인에는 비용이 들지 않아요)` });
    } catch (e) {
      return res.json({ ok: false, message: e.message });
    }
  }
  if (name === 'RUNWAY_API_KEY') {
    return res.json({ ok: !!getSecret(name), message: getSecret(name) ? '키가 저장되어 있어요. Runway는 무료 확인 API가 없어 실제 생성 시 검증돼요.' : '키 없음' });
  }
  throw new Error('알 수 없는 키');
}));
app.get('/api/usage', (req, res) => res.json(recentUsage()));
// 사용량·비용 화면 (주인만): 서버를 껐다 켜도 남는 기록 기준
app.get('/api/usage/summary', wrap(async (req, res) => {
  const titles = new Map(listProjects().map((p) => [p.id, p.placeName || p.title || null]));
  res.json({ ...usageSummary({ projectTitle: (id) => titles.get(id) ?? null }), krwPerUsd: Number(getSettings().krwPerUsd) || 1400, monthlyBudgetUsd: Number(getSettings().monthlyBudgetUsd) || 0 });
}));

app.get('/api/catalog', wrap(async (req, res) => {
  let voices = { configured: false, styles: VOICE_STYLES.map((v) => ({ ...v, available: false })) };
  try { voices = await listAvailableVoices(); } catch (e) { voices.error = e.message; }
  res.json({
    videoStyles: Object.values(VIDEO_STYLES).map(({ id, label, desc, avgScene, minScene }) => ({ id, label, desc, avgScene, minScene })),
    subtitleStyles: allSubtitleStyles(),
    colorPresets: COLOR_PRESETS,
    transitions: TRANSITIONS,
    motions: MOTIONS,
    fits: FITS,
    captionIn: CAPTION_IN,
    captionOut: CAPTION_OUT,
    platforms: PLATFORMS,
    moods: MOODS,
    safeAreas: SAFE_AREAS,
    statuses: STATUSES,
    variants: Object.fromEntries(Object.entries(VARIANTS).map(([k, v]) => [k, v.label])),
    fonts: fontRegistry().map(({ path: _p, ...f }) => f),
    voices,
    i2vPresets: I2V_PRESETS,
    i2vCost: estimateI2vCost(5),
    aiImageCost: AI_IMAGE_COST,
    outroPalettes: OUTRO_PALETTES,
    models: MODEL_PRICES,
    sfx: listSfx().map(({ file, ...s }) => s),
  });
}));

// ---------------- 프로젝트 ----------------
app.get('/api/projects', wrap(async (req, res) => {
  let list = listProjects();
  const { q, status, category, platform, sort = 'updated' } = req.query;
  if (q) {
    const k = String(q).toLowerCase();
    list = list.filter((p) => [p.title, p.placeName, p.blogTitle].filter(Boolean).some((s) => s.toLowerCase().includes(k)));
  }
  if (status) list = list.filter((p) => p.status === status);
  if (category) list = list.filter((p) => p.category === category);
  if (platform) list = list.filter((p) => p.platform === platform);
  const sorters = {
    updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
    created: (a, b) => b.createdAt.localeCompare(a.createdAt),
    title: (a, b) => (a.title || '').localeCompare(b.title || '', 'ko'),
    place: (a, b) => (a.placeName || '').localeCompare(b.placeName || '', 'ko'),
    duration: (a, b) => (b.duration || 0) - (a.duration || 0),
    status: (a, b) => a.status.localeCompare(b.status),
  };
  list.sort(sorters[sort] || sorters.updated);
  res.json(list);
}));

app.post('/api/projects', wrap(async (req, res) => {
  const s = getSettings();
  const p = createProject({ platform: s.defaultPlatform, duration: s.defaultDuration, style: s.defaultStyle, mode: s.defaultMode, subtitleStyle: s.defaultSubtitleStyle, sfxEnabled: s.sfxEnabled, cover: s.autoCover !== false, outro: s.autoOutro !== false, outroBg: s.outroBg, ...(req.body || {}) });
  res.json(p);
}));

app.get('/api/projects/:id', wrap(async (req, res) => res.json(loadProject(req.params.id))));

app.patch('/api/projects/:id', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => {
    const b = req.body || {};
    if (b.title !== undefined) p.title = String(b.title).slice(0, 100);
    if (b.status && STATUSES[b.status]) p.status = b.status;
    if (b.mode) p.mode = b.mode === 'step' ? 'step' : 'oneclick';
    if (b.settings) p.settings = { ...p.settings, ...b.settings };
    if (b.approveStep) p.steps.approved = { ...(p.steps.approved || {}), [b.approveStep]: new Date().toISOString() };
  });
  res.json(p);
}));

app.delete('/api/projects/:id', wrap(async (req, res) => {
  loadProject(req.params.id);
  deleteProject(req.params.id);
  res.json({ ok: true });
}));

app.delete('/api/projects/:id/originals', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => {
    const dir = projectDir(p.id);
    let n = 0;
    for (const m of p.media) {
      const f = path.join(dir, m.originalFile);
      if (fs.existsSync(f) && m.originalFile !== m.workFile) { fs.rmSync(f); n++; }
      m.originalDeleted = true;
    }
    addLog(p, `원본 파일 ${n}개 삭제 (편집용 사본은 유지)`);
  });
  res.json(p);
}));

// ---- 블로그 입력 ----
function setBlogRaw(p, raw, source) {
  p.blogRaw = raw;
  p.source = source;
  p.blog = null;
  p.steps.blog = null;
  if (!p.title) p.title = raw.title || '';
  // 사진을 올리는 동안 가게 정보 분석을 미리 해 둠 (저장이 끝난 뒤 시작)
  queueMicrotask(() => prefetchBlog(p.id));
}

app.post('/api/projects/:id/blog/url', wrap(async (req, res) => {
  const url = req.body.url;
  let raw;
  try {
    raw = await fetchNaverPost(url);
  } catch (e) {
    await withProject(req.params.id, (p) => {
      p.source = { type: 'url', url, error: e.message, code: e.code, at: new Date().toISOString() };
      addLog(p, `블로그 URL 분석 실패: ${e.message}`, 'warn');
    });
    throw e;
  }
  const p = await withProject(req.params.id, (p) => setBlogRaw(p, raw, { type: 'url', url, fetchedFrom: raw.fetchedFrom, at: raw.fetchedAt }));
  res.json(p);
}));

app.post('/api/projects/:id/blog/text', wrap(async (req, res) => {
  const raw = fromPastedText(req.body.text, req.body.title);
  const p = await withProject(req.params.id, (p) => setBlogRaw(p, raw, { type: 'text', url: req.body.url || null, at: new Date().toISOString() }));
  res.json(p);
}));

// 가게 이름 + 위치만으로: Claude가 웹 검색으로 가게 정보를 찾아 본문처럼 정리 (1~2분 걸려서 작업으로 실행)
app.post('/api/projects/:id/blog/place', wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const location = String(req.body?.location || '').trim().slice(0, 120);
  const notes = String(req.body?.notes || '').trim().slice(0, 2000);
  if (name.length < 2) throw Object.assign(new Error('가게 이름을 넣어 주세요.'), { status: 400 });
  if (!aiAvailable()) throw Object.assign(new Error('가게 정보를 인터넷에서 찾으려면 Claude API 키가 필요해요. ⚙️ 환경 설정에서 키를 넣어 주세요.'), { code: 'NO_KEY', status: 400 });
  loadProject(req.params.id);
  const job = runJob('research', req.params.id, '가게 정보 찾기', async (job) => {
    updateJob(job, 0.05, `인터넷에서 '${name}' 찾는 중`);
    const started = Date.now();
    // 검색 중엔 진행 상황을 알 수 없어서, 보통 걸리는 시간(약 70초) 기준으로 천천히 채움
    const tick = setInterval(() => updateJob(job, Math.min(0.85, 0.05 + (Date.now() - started) / 85000), null), 1500);
    let research;
    try {
      research = await aiResearchPlace({ name, location, notes, onProgress: (round) => round && updateJob(job, null, '찾은 내용을 더 확인하는 중') });
    } finally {
      clearInterval(tick);
    }
    updateJob(job, 0.92, '찾은 내용 정리하는 중');
    const raw = fromPlaceResearch({ name, location, notes, research, voiceMode: req.body?.voiceMode });
    await withProject(req.params.id, (p) => {
      setBlogRaw(p, raw, { type: 'place', name, location: location || null, at: new Date().toISOString() });
      p.title = raw.title;
      addLog(p, `가게 정보 인터넷 조사 완료: ${raw.title} (출처 ${research.sources.length}곳, 확신도 ${research.found.confidence}, 예상 비용 $${research.cost})`);
    });
    return { found: research.found, sources: research.sources.length };
  });
  res.json(job);
}));

// 제품 이름(+모델·옵션)만으로: Claude가 웹 검색으로 제품 정보를 찾아 본문처럼 정리
app.post('/api/projects/:id/blog/product', wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 100);
  const detail = String(req.body?.detail || '').trim().slice(0, 160);
  const notes = String(req.body?.notes || '').trim().slice(0, 2000);
  if (name.length < 2) throw Object.assign(new Error('제품 이름을 넣어 주세요.'), { status: 400 });
  if (!aiAvailable()) throw Object.assign(new Error('제품 정보를 인터넷에서 찾으려면 Claude API 키가 필요해요. ⚙️ 환경 설정에서 키를 넣어 주세요.'), { code: 'NO_KEY', status: 400 });
  loadProject(req.params.id);
  const job = runJob('research', req.params.id, '제품 정보 찾기', async (job) => {
    updateJob(job, 0.05, `인터넷에서 '${name}' 찾는 중`);
    const started = Date.now();
    const tick = setInterval(() => updateJob(job, Math.min(0.85, 0.05 + (Date.now() - started) / 85000), null), 1500);
    let research;
    try {
      research = await aiResearchProduct({ name, detail, notes, onProgress: (round) => round && updateJob(job, null, '찾은 내용을 더 확인하는 중') });
    } finally {
      clearInterval(tick);
    }
    updateJob(job, 0.92, '찾은 내용 정리하는 중');
    const raw = fromProductResearch({ name, detail, notes, research, voiceMode: req.body?.voiceMode });
    await withProject(req.params.id, (p) => {
      setBlogRaw(p, raw, { type: 'product', name, detail: detail || null, at: new Date().toISOString() });
      p.title = raw.title;
      addLog(p, `제품 정보 인터넷 조사 완료: ${raw.title} (출처 ${research.sources.length}곳, 확신도 ${research.found.confidence}, 예상 비용 $${research.cost})`);
    });
    return { found: research.found, sources: research.sources.length };
  });
  res.json(job);
}));

// 가게 이름으로 찾은 정보의 자막·내레이션 말투: first(내가 직접 다녀온 말투) / relay(후기 전하는 말투)
app.put('/api/projects/:id/place-voice', wrap(async (req, res) => {
  const mode = req.body?.voiceMode === 'relay' ? 'relay' : 'first';
  const p = await withProject(req.params.id, (p) => {
    if (p.blogRaw?.kind !== 'place' && p.blogRaw?.kind !== 'product') throw Object.assign(new Error('이름으로 찾은 정보에서만 바꿀 수 있어요.'), { status: 400 });
    p.blogRaw.voiceMode = mode;
    if (p.blog?.sourceKind === 'web') {
      p.blog.voiceMode = mode;
      p.blog.sourceNote = placeSourceNote(mode, p.blogRaw.kind);
    }
    addLog(p, `자막·내레이션 말투: ${mode === 'relay' ? '후기 전하는 말투' : '내가 직접 경험한 말투'}`);
  });
  res.json(p);
}));

app.post('/api/projects/:id/blog/file', upload.single('file'), wrap(async (req, res) => {
  try {
    const raw = await fromDocumentFile(req.file.path, fixName(req.file.originalname));
    const p = await withProject(req.params.id, (p) => setBlogRaw(p, raw, { type: 'file', name: fixName(req.file.originalname), at: new Date().toISOString() }));
    res.json(p);
  } finally {
    cleanupFiles([req.file]);
  }
}));

app.post('/api/projects/:id/blog/screenshots', upload.array('files', 12), wrap(async (req, res) => {
  try {
    if (!aiAvailable()) throw Object.assign(new Error('스크린샷에서 글자를 읽으려면 Claude API 키가 필요해요. 키가 없다면 본문을 복사해 붙여넣어 주세요.'), { code: 'NO_KEY' });
    if (!getSettings().allowPhotoUpload) throw Object.assign(new Error('스크린샷을 Claude로 보내려면 환경 설정에서 "사진을 외부 AI로 보내는 것에 동의"를 켜 주세요.'), { code: 'NO_CONSENT' });
    const out = await aiOcrScreenshots(req.files.map((f) => f.path));
    const raw = fromPastedText(out.text, out.title);
    const p = await withProject(req.params.id, (p) => setBlogRaw(p, raw, { type: 'screenshot', count: req.files.length, unreadable: out.unreadableParts, at: new Date().toISOString() }));
    res.json(p);
  } finally {
    cleanupFiles(req.files);
  }
}));

app.put('/api/projects/:id/blog', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => {
    p.blog = { ...(p.blog || {}), ...req.body, editedByUser: true };
    addLog(p, '블로그 분석 결과를 직접 수정');
  });
  res.json(p);
}));

app.post('/api/projects/:id/analyze/blog', wrap(async (req, res) => {
  const job = runJob('blog', req.params.id, '블로그 분석', async (job) => {
    updateJob(job, 0.2, aiAvailable() ? 'Claude가 블로그 글을 읽는 중' : '규칙 기반으로 블로그 분석 중');
    await withProject(req.params.id, async (p) => {
      p.status = 'analyzing';
      await analyzeBlogStep(p);
      p.status = 'producing';
    });
  });
  res.json(job);
}));

// ---- 미디어 ----
app.post('/api/projects/:id/media', upload.array('files', 300), wrap(async (req, res) => {
  const id = req.params.id;
  loadProject(id);
  const results = [];
  const errors = [];
  for (const f of req.files || []) {
    const name = fixName(f.originalname);
    try {
      results.push(await ingestFile(f.path, name, projectDir(id)));
    } catch (e) {
      errors.push({ name, error: e.message, code: e.code || null });
    } finally {
      fs.rm(f.path, { force: true }, () => {});
    }
  }
  const p = await withProject(id, (p) => {
    for (const m of results) {
      m.order = p.media.length;
      p.media.push(m);
    }
    computeQualityFlags(p.media);
    if (p.steps.media) p.steps.media = null;
  });
  if (results.length) scheduleMediaPrefetch(id);
  res.json({ project: p, added: results.map((m) => m.id), errors });
}));

// ---- 나눠 올리기 (휴대폰·인터넷 주소용): 큰 파일도 조각으로 여러 개 동시에, 실패한 조각만 다시 ----
// 1) init → uploadId  2) 조각 PUT (순서 상관없음, 같은 조각 다시 보내도 됨)  3) finish → 합쳐서 처리(백그라운드 작업)
const CHUNK_DIR = path.join(TMP, 'chunks');
const CHUNK_SIZE = 8 * 1024 * 1024;
const MAX_UPLOAD = 4 * 1024 * 1024 * 1024;
fs.mkdirSync(CHUNK_DIR, { recursive: true });
// 하루 넘게 끝나지 않은 조각은 정리
for (const d of fs.readdirSync(CHUNK_DIR)) {
  try { if (Date.now() - fs.statSync(path.join(CHUNK_DIR, d)).mtimeMs > 86400e3) fs.rmSync(path.join(CHUNK_DIR, d), { recursive: true, force: true }); } catch { /* */ }
}
// 동시에 처리(변환·분석)하는 파일 수 제한: PC가 버벅이지 않게
let ingesting = 0;
const ingestWait = [];
async function withIngestSlot(fn) {
  if (ingesting >= 2) await new Promise((r) => ingestWait.push(r));
  ingesting++;
  try { return await fn(); } finally { ingesting--; ingestWait.shift()?.(); }
}

// 올릴 예정인 파일: 휴대폰이 사진을 줄이는 중이라 아직 업로드를 시작 못 했어도 서버가 '더 올 게 있다'는 걸 알게
// (그래야 [영상 만들기]를 먼저 눌렀을 때 사진이 다 올라올 때까지 기다림)
const expected = new Map(); // projectId → Map(expectId → 등록 시각)
app.post('/api/projects/:id/upload/expect', wrap(async (req, res) => {
  loadProject(req.params.id);
  const m = expected.get(req.params.id) || new Map();
  for (const e of [].concat(req.body?.ids || []).slice(0, 500)) m.set(String(e).slice(0, 64), Date.now());
  for (const e of [].concat(req.body?.cancel || [])) m.delete(String(e));
  expected.set(req.params.id, m);
  res.json({ ok: true, expected: m.size });
}));

app.post('/api/projects/:id/upload/init', wrap(async (req, res) => {
  loadProject(req.params.id);
  if (req.body?.expectId) expected.get(req.params.id)?.delete(String(req.body.expectId));
  const size = Number(req.body?.size) || 0;
  if (!size || size > MAX_UPLOAD) throw Object.assign(new Error('파일 크기를 확인해 주세요 (최대 4GB)'), { status: 400 });
  const name = String(req.body?.name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
  const uploadId = `up_${crypto.randomBytes(8).toString('hex')}`;
  fs.mkdirSync(path.join(CHUNK_DIR, uploadId));
  fs.writeFileSync(path.join(CHUNK_DIR, uploadId, 'meta.json'), JSON.stringify({ projectId: req.params.id, name, size, chunks: Math.ceil(size / CHUNK_SIZE) }));
  res.json({ uploadId, chunkSize: CHUNK_SIZE, chunks: Math.ceil(size / CHUNK_SIZE) });
}));
// 다 올라온 파일 → 합쳐서 처리하는 작업 (uploadId당 한 번만). 마지막 조각이 오면 서버가 알아서 시작해요
// (휴대폰이 다른 앱으로 넘어가서 '마무리' 요청을 못 보내도 처리되게)
const finishing = new Map(); // uploadId → { jobId, projectId, at }
const cleanUid = (u) => String(u).replace(/[^\w]/g, '');
function chunkMissing(dir, meta) {
  const missing = [];
  for (let i = 0; i < meta.chunks; i++) if (!fs.existsSync(path.join(dir, `${i}.part`))) missing.push(i);
  return missing;
}
function startFinish(projectId, uid, meta) {
  const had = finishing.get(uid);
  if (had) return getJob(had.jobId);
  const dir = path.join(CHUNK_DIR, uid);
  // 큰 동영상은 변환에 시간이 걸려서(인터넷 주소는 100초 넘게 기다리면 끊김) 백그라운드 작업으로
  const job = runJob('upload', projectId, `파일 처리: ${meta.name}`, async (job) => {
    const ext = path.extname(meta.name);
    const whole = path.join(TMP, `${uid}${ext}`);
    const out = fs.openSync(whole, 'w');
    try {
      for (let i = 0; i < meta.chunks; i++) fs.writeSync(out, fs.readFileSync(path.join(dir, `${i}.part`)));
    } finally { fs.closeSync(out); }
    fs.rmSync(dir, { recursive: true, force: true });
    if (fs.statSync(whole).size !== meta.size) throw new Error('파일이 덜 올라왔어요. 다시 올려 주세요.');
    updateJob(job, 0.2, '사진·동영상 변환 중');
    try {
      const m = await withIngestSlot(() => ingestFile(whole, meta.name, projectDir(projectId)));
      const p = await withProject(projectId, (p) => {
        m.order = p.media.length;
        p.media.push(m);
        computeQualityFlags(p.media);
        if (p.steps.media) p.steps.media = null;
      });
      scheduleMediaPrefetch(projectId);
      return { added: [m.id], mediaCount: p.media.length };
    } finally { fs.rm(whole, { force: true }, () => {}); }
  });
  finishing.set(uid, { jobId: job.id, projectId, at: Date.now() });
  // 오래된 기록 정리
  for (const [k, v] of finishing) if (Date.now() - v.at > 6 * 3600e3) finishing.delete(k);
  return job;
}

/** 아직 다 안 올라왔거나 처리 중인 파일 수 (최근 15분 안에 조각이 온 것만 — 중간에 포기한 업로드는 무시) */
function pendingUploads(projectId) {
  let n = 0;
  for (const d of fs.readdirSync(CHUNK_DIR)) {
    if (finishing.has(d)) continue;
    try {
      const dir = path.join(CHUNK_DIR, d);
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
      if (meta.projectId !== projectId) continue;
      const last = Math.max(...fs.readdirSync(dir).map((f) => fs.statSync(path.join(dir, f)).mtimeMs));
      if (Date.now() - last < 15 * 60e3) n++;
    } catch { /* */ }
  }
  for (const v of finishing.values()) if (v.projectId === projectId && getJob(v.jobId)?.status === 'running') n++;
  const ex = expected.get(projectId);
  if (ex) for (const [k, at] of ex) { if (Date.now() - at < 15 * 60e3) n++; else ex.delete(k); }
  return n;
}

app.put('/api/projects/:id/upload/:uid/:index', express.raw({ type: '*/*', limit: CHUNK_SIZE + 1024 }), wrap(async (req, res) => {
  const uid = cleanUid(req.params.uid);
  const dir = path.join(CHUNK_DIR, uid);
  if (!fs.existsSync(dir) && finishing.has(uid)) return res.json({ ok: true, jobId: finishing.get(uid).jobId }); // 이미 다 받아서 처리 중 (다시 보낸 조각)
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const i = Number(req.params.index);
  if (meta.projectId !== req.params.id || !(i >= 0 && i < meta.chunks)) throw Object.assign(new Error('잘못된 조각'), { status: 400 });
  const expect = i === meta.chunks - 1 ? meta.size - i * CHUNK_SIZE : CHUNK_SIZE;
  if (!Buffer.isBuffer(req.body) || req.body.length !== expect) throw Object.assign(new Error(`조각 크기가 달라요 (${req.body?.length}/${expect})`), { status: 400 });
  fs.writeFileSync(path.join(dir, `${i}.part`), req.body);
  const job = chunkMissing(dir, meta).length ? null : startFinish(req.params.id, uid, meta);
  res.json({ ok: true, jobId: job?.id || null });
}));
/** 이어 올리기용: 서버가 받은 조각 목록 */
app.get('/api/projects/:id/upload/:uid', wrap(async (req, res) => {
  const uid = cleanUid(req.params.uid);
  const f = finishing.get(uid);
  if (f) return res.json({ done: true, jobId: f.jobId, job: getJob(f.jobId) });
  const dir = path.join(CHUNK_DIR, uid);
  if (!fs.existsSync(dir)) return res.status(404).json({ error: '업로드 기록이 없어요. 다시 올려 주세요.', code: 'UPLOAD_GONE' });
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const missing = chunkMissing(dir, meta);
  res.json({ done: false, chunks: meta.chunks, missing });
}));
app.post('/api/projects/:id/upload/:uid/finish', wrap(async (req, res) => {
  const uid = cleanUid(req.params.uid);
  if (finishing.has(uid)) return res.json(getJob(finishing.get(uid).jobId));
  const dir = path.join(CHUNK_DIR, uid);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const missing = chunkMissing(dir, meta);
  if (missing.length) return res.status(409).json({ error: '아직 안 올라간 조각이 있어요', missing });
  res.json(startFinish(req.params.id, uid, meta));
}));

app.patch('/api/projects/:id/media/:mid', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => {
    const m = p.media.find((x) => x.id === req.params.mid);
    if (!m) throw Object.assign(new Error('파일을 찾을 수 없어요'), { status: 404 });
    const b = req.body || {};
    if (b.manualCategory !== undefined) m.manualCategory = b.manualCategory || null;
    if (b.excluded !== undefined) m.excluded = !!b.excluded;
    if (b.focus) m.manualFocus = b.focus;
  });
  res.json(p);
}));

app.delete('/api/projects/:id/media/:mid', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => {
    const m = p.media.find((x) => x.id === req.params.mid);
    if (!m) return;
    if (p.timeline?.scenes?.some((s) => s.mediaId === m.id)) {
      throw new Error('타임라인에서 사용 중인 파일이에요. 먼저 타임라인에서 해당 장면을 삭제하거나 사진을 교체해 주세요.');
    }
    const dir = projectDir(p.id);
    for (const k of ['originalFile', 'workFile', 'thumbFile', 'proxyFile', 'frameFile']) {
      if (m[k]) fs.rmSync(path.join(dir, m[k]), { force: true });
    }
    p.media = p.media.filter((x) => x.id !== m.id);
    computeQualityFlags(p.media);
  });
  res.json(p);
}));

app.post('/api/projects/:id/media/reorder', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => {
    const order = req.body.ids || [];
    p.media.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    p.media.forEach((m, i) => { m.order = i; });
  });
  res.json(p);
}));

app.post('/api/projects/:id/analyze/media', wrap(async (req, res) => {
  const job = runJob('media', req.params.id, '사진·영상 분석', async (job, signal) => {
    updateJob(job, 0.1, aiAvailable() && getSettings().allowPhotoUpload ? 'Claude가 사진을 보는 중' : '사진 품질 분석 중');
    await settlePrefetch(req.params.id);
    await withProject(req.params.id, (p) => analyzeMediaStep(p, { signal, force: !!req.body?.force }));
  });
  res.json(job);
}));

app.get('/api/projects/:id/estimate', wrap(async (req, res) => {
  const p = loadProject(req.params.id);
  const textChars = (p.blogRaw?.text || '').length;
  const imgs = getSettings().allowPhotoUpload ? p.media.length : 0;
  const parts = {
    blog: estimateCost({ textChars, outputTokens: 2500 }),
    media: estimateCost({ textChars: 600, images: imgs, outputTokens: 400 * Math.max(1, imgs) }),
    plan: estimateCost({ textChars: 6000 + p.media.length * 250, outputTokens: 4000 }),
    posts: estimateCost({ textChars: 4000, outputTokens: 1500 }),
  };
  const usd = Object.values(parts).reduce((a, b) => a + b.usd, 0);
  res.json({ available: aiAvailable(), photoConsent: getSettings().allowPhotoUpload, parts, totalUsd: +usd.toFixed(3), note: '토큰 수를 보수적으로 추정한 값이에요. 실제 비용은 Anthropic 콘솔 사용량에서 확인할 수 있어요.' });
}));

// ---- 기획·타임라인 ----
app.post('/api/projects/:id/plan', wrap(async (req, res) => {
  const job = runJob('plan', req.params.id, '영상 기획', async (job) => {
    updateJob(job, 0.15, aiAvailable() ? 'Claude가 스토리보드를 짜는 중' : '규칙 기반 스토리보드 구성 중');
    await settlePrefetch(req.params.id);
    await withProject(req.params.id, async (p) => {
      if (!p.blog) await analyzeBlogStep(p);
      if (!p.steps.media) await analyzeMediaStep(p);
      await planStep(p, { forceRules: !!req.body?.forceRules, trackId: req.body?.trackId });
      p.status = 'review';
    });
  });
  res.json(job);
}));

function validateTimeline(tl) {
  if (!tl || !Array.isArray(tl.scenes) || !Array.isArray(tl.captions)) throw new Error('타임라인 형식이 올바르지 않아요');
  for (const s of tl.scenes) {
    s.duration = Math.max(0.3, Math.min(60, Number(s.duration) || 2));
    if (s.transitionOut && !TRANSITIONS[s.transitionOut.type]) s.transitionOut = { type: 'cut', duration: 0 };
  }
  tl.total = +tl.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
  for (const c of tl.captions) {
    c.lines = (c.lines || []).map((l) => String(l).slice(0, 60)).filter(Boolean).slice(0, 3);
    c.start = Math.max(0, Number(c.start) || 0);
    c.end = Math.max(c.start + 0.2, Number(c.end) || c.start + 1);
  }
  return tl;
}

app.put('/api/projects/:id/timeline', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => {
    p.timeline = validateTimeline(req.body.timeline);
    const used = new Set(p.timeline.scenes.map((s) => s.mediaId));
    for (const m of p.media) m.used = used.has(m.id);
  });
  res.json({ ok: true, updatedAt: p.updatedAt, total: p.timeline.total });
}));

// 영상 전체 길이 바꾸기: 편집한 내용(자막·음악·효과)은 그대로 두고 장면 길이만 맞춤
app.post('/api/projects/:id/timeline/retime', wrap(async (req, res) => {
  let report;
  const p = await withProject(req.params.id, (p) => {
    const tl = validateTimeline(req.body?.timeline || p.timeline);
    report = retimeTimeline(p, tl, Number(req.body?.total));
    p.timeline = tl;
    p.settings.duration = Math.round(report.target);
    const used = new Set(tl.scenes.map((s) => s.mediaId));
    for (const m of p.media) m.used = used.has(m.id);
    addLog(p, `영상 길이 변경: ${report.before.toFixed(1)}초 → ${report.after.toFixed(1)}초${report.dropped.length ? ` (장면 ${report.dropped.length}개 뺌)` : ''}`);
  });
  res.json({ timeline: p.timeline, report });
}));

app.post('/api/projects/:id/timeline/reset', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => {
    if (!p.timelineOriginal) throw new Error('되돌릴 AI 원본이 없어요');
    p.timeline = JSON.parse(JSON.stringify(p.timelineOriginal));
  });
  res.json(p);
}));

app.post('/api/projects/:id/music/realign', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => {
    p.timeline = realignToMusic(p, p.timeline, req.body.trackId || p.timeline.music?.trackId, { resnap: req.body.resnap !== false });
  });
  res.json(p);
}));

// 이 영상 분위기에 맞는 새 배경음악을 하나 더 만들어서 바로 적용 (최근 영상에 쓴 장르·빠르기는 피함)
app.post('/api/projects/:id/music/generate', wrap(async (req, res) => {
  const p0 = loadProject(req.params.id);
  if (req.body?.timeline) p0.timeline = req.body.timeline;
  const trackId = await chooseMusicForProject(p0, p0.plan, { forceNew: true });
  const p = await withProject(req.params.id, (p) => {
    if (req.body?.timeline) p.timeline = req.body.timeline;
    p.timeline = realignToMusic(p, p.timeline, trackId, { resnap: req.body?.resnap !== false });
    const t = getTrack(trackId);
    p.timeline.musicRecommendations = [{ id: trackId, rank: 1, reason: '이 영상을 위해 새로 만든 곡' }, ...(p.timeline.musicRecommendations || []).filter((r) => r.id !== trackId).slice(0, 5).map((r, i) => ({ ...r, rank: i + 2 }))];
    addLog(p, `새 배경음악 적용: ${t?.title}`);
  });
  res.json(p);
}));

app.post('/api/projects/:id/scenes/:sid/regenerate', wrap(async (req, res) => {
  const p = loadProject(req.params.id);
  const tl = p.timeline;
  const idx = tl.scenes.findIndex((s) => s.id === req.params.sid);
  if (idx < 0) throw new Error('장면을 찾을 수 없어요');
  const scene = tl.scenes[idx];
  const cap = captionForScene(tl, scene.id);
  const neighbors = tl.captions.filter((c) => c !== cap).map((c) => c.lines.join(' ')).slice(0, 12);
  const media = p.media.find((m) => m.id === scene.mediaId);
  let options;
  let by = 'rules';
  if (aiAvailable()) {
    // 동영상이면 이 장면에서 실제로 쓰는 구간의 프레임과 구간 분석(움직임)을 보여줌
    const imageFile = getSettings().allowPhotoUpload && media ? await sceneFrameFile(p, scene, media) : null;
    const shotAi = scene.shotId ? media?.shots?.find((x) => x.id === scene.shotId)?.ai : null;
    options = await aiRegenerateScene({ blog: p.blog || {}, scene: { ...scene, captionLines: cap?.lines || [] }, media: shotAi ? { ...media, ai: { ...media.ai, ...shotAi } } : media, neighbors, instruction: req.body?.instruction, imageFile, toneSamples: toneSamples(p.blogRaw) });
    by = 'claude';
  } else {
    // 규칙 기반: 블로그에서 아직 쓰지 않은 문장들로 대안 생성
    const used = new Set(tl.captions.map((c) => c.lines.join(' ')));
    const pool = [...(p.blog?.tasteImpressions || []), ...(p.blog?.pros || []), ...(p.blog?.features || []), ...(p.blog?.highlights || [])]
      .map((s) => shortenForCaption(s)).filter((s) => s && s.length >= 4 && !used.has(s) && !containsBanned(s));
    options = [...new Set(pool)].slice(0, 3).map((s) => ({ captionLines: wrapCaption(s), highlight: [], narration: null, why: '블로그 본문에서 아직 쓰지 않은 문장' }));
  }
  res.json({ by, options, sawPhoto: by === 'claude' && getSettings().allowPhotoUpload });
}));

app.get('/api/projects/:id/still/:sid', wrap(async (req, res) => {
  const p = loadProject(req.params.id);
  const tl = req.query.tl ? JSON.parse(req.query.tl) : p.timeline;
  const out = await renderStill(p, tl, req.params.sid, { graded: req.query.graded !== '0', p: Number(req.query.p ?? 0.5) });
  res.set('Cache-Control', 'no-store');
  res.sendFile(out);
}));

app.post('/api/projects/:id/still/:sid', wrap(async (req, res) => {
  const p = loadProject(req.params.id);
  const out = await renderStill(p, req.body.timeline || p.timeline, req.params.sid, { graded: req.body.graded !== false, p: Number(req.body.p ?? 0.5) });
  res.set('Cache-Control', 'no-store');
  res.sendFile(out);
}));

// 미리보기용 배경 블러 캔버스
app.get('/api/projects/:id/canvas/:mid', wrap(async (req, res) => {
  const p = loadProject(req.params.id);
  const m = p.media.find((x) => x.id === req.params.mid);
  if (!m) throw Object.assign(new Error('없음'), { status: 404 });
  const dir = projectDir(p.id);
  const cache = path.join(dir, 'cache', `canvas_${m.id}_blur.jpg`);
  if (!fs.existsSync(cache)) {
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    fs.writeFileSync(cache, await blurFillCanvas(path.join(dir, m.workFile), 1080));
  }
  res.sendFile(cache);
}));

// ---- 렌더링·내보내기 ----
app.post('/api/projects/:id/render', wrap(async (req, res) => {
  const variant = req.body.variant || 'full';
  if (!VARIANTS[variant]) throw new Error('알 수 없는 버전');
  // 이미 렌더링 중이면 새로 시작하지 않고 진행 중인 작업을 돌려줌 (버튼을 다시 눌렀거나 앱을 다시 열었을 때)
  const running = jobsForProject(req.params.id).find((j) => j.type === 'render' && j.status === 'running');
  if (running) return res.json(running);
  // 편집한 타임라인을 같은 요청에 실어 보내면 저장과 렌더링 시작을 한 번에 처리
  // (휴대폰에서 '저장 → 렌더링 시작' 두 번 요청하다가 그 사이에 다른 앱으로 가면 시작이 안 되던 문제)
  if (req.body.timeline) {
    await withProject(req.params.id, (p) => {
      p.timeline = validateTimeline(req.body.timeline);
      const used = new Set(p.timeline.scenes.map((s) => s.mediaId));
      for (const m of p.media) m.used = used.has(m.id);
    });
  }
  const job = runJob('render', req.params.id, `렌더링: ${VARIANTS[variant].label}`, async (job, signal) => {
    let p = loadProject(req.params.id);
    const prevStatus = p.status;
    await withProject(p.id, (pp) => { pp.status = 'rendering'; });
    try {
      if (VARIANTS[variant].narration) {
        await withProject(p.id, (pp) => ensureNarrationAudio(pp, pp.timeline, { onProgress: (f, s) => updateJob(job, f * 0.08, `내레이션 ${s}`) }).catch((e) => addLog(pp, `내레이션 생성 실패: ${e.message}`, 'warn')));
      }
      p = loadProject(req.params.id);
      const { rec } = await renderStep(p, variant, { signal, quality: req.body.quality, onProgress: (f, s) => updateJob(job, f, s) });
      await withProject(p.id, (pp) => {
        pp.renders.unshift(rec);
        pp.status = pp.status === 'capcut' ? 'capcut' : 'done';
        addLog(pp, `렌더링 완료: ${rec.label}`);
      });
      return rec;
    } catch (e) {
      await withProject(p.id, (pp) => { pp.status = prevStatus === 'rendering' ? 'review' : prevStatus; addLog(pp, `렌더링 실패/취소: ${e.message}`, 'warn'); });
      throw e;
    }
  });
  res.json(job);
}));

app.delete('/api/projects/:id/renders/:rid', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => {
    const r = p.renders.find((x) => x.id === req.params.rid);
    if (r) fs.rmSync(path.join(projectDir(p.id), r.file), { force: true });
    p.renders = p.renders.filter((x) => x.id !== req.params.rid);
  });
  res.json(p);
}));

app.post('/api/projects/:id/export/capcut', wrap(async (req, res) => {
  const job = runJob('capcut', req.params.id, '캡컷 편집용 패키지 만들기', async (job, signal) => {
    const p = loadProject(req.params.id);
    const rec = await buildCapcutPackage(p, { signal, onProgress: (f, s) => updateJob(job, f, s) });
    await withProject(p.id, (pp) => {
      pp.exports.unshift(rec);
      addLog(pp, `캡컷 편집용 ZIP 생성: ${rec.name}`);
    });
    return rec;
  });
  res.json(job);
}));

app.get('/api/projects/:id/subtitles.:ext', wrap(async (req, res) => {
  const p = loadProject(req.params.id);
  if (!p.timeline) throw new Error('타임라인이 없어요');
  const name = encodeURIComponent(`${p.title || 'subtitles'}.${req.params.ext}`);
  res.set('Content-Disposition', `attachment; filename*=UTF-8''${name}`);
  if (req.params.ext === 'srt') return res.type('application/x-subrip').send(`﻿${buildSrt(p.timeline)}`);
  if (req.params.ext === 'ass') return res.type('text/plain').send(buildAss(p.timeline));
  throw new Error('srt 또는 ass만 지원해요');
}));

app.post('/api/projects/:id/posts', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => postsStep(p));
  res.json(p);
}));
app.put('/api/projects/:id/posts', wrap(async (req, res) => {
  const p = await withProject(req.params.id, (p) => { p.posts = { ...(p.posts || {}), ...req.body }; });
  res.json(p);
}));

app.post('/api/projects/:id/cover', upload.single('file'), wrap(async (req, res) => {
  try {
    const p = await withProject(req.params.id, (p) => {
      const dir = path.join(projectDir(p.id), 'covers');
      fs.mkdirSync(dir, { recursive: true });
      const ext = req.file.mimetype === 'image/png' ? 'png' : 'jpg';
      const name = `cover_${Date.now()}.${ext}`;
      fs.copyFileSync(req.file.path, path.join(dir, name));
      p.cover = { ...(p.cover || {}), file: `covers/${name}`, design: req.body.design ? JSON.parse(req.body.design) : null, savedAt: new Date().toISOString() };
    });
    res.json(p);
  } finally {
    cleanupFiles([req.file]);
  }
}));

// ---- 자막·사진 일치 검사 ----
app.post('/api/projects/:id/captions/verify', wrap(async (req, res) => {
  if (!aiAvailable()) throw Object.assign(new Error('자막·사진 맞춤 검사는 Claude API 키가 필요해요.'), { code: 'NO_KEY' });
  if (!getSettings().allowPhotoUpload) throw Object.assign(new Error('AI가 사진을 보려면 환경 설정에서 "사진 외부 전송 동의"를 켜야 해요.'), { code: 'NO_CONSENT' });
  const p = loadProject(req.params.id);
  const tl = req.body?.timeline || p.timeline;
  const r = await verifyCaptionsStep(p, tl, { apply: false, sceneIds: req.body?.sceneIds || null });
  res.json(r);
}));

// ---- 마무리(엔딩) 배경 ----
app.post('/api/projects/:id/outro/background', wrap(async (req, res) => {
  const { type = 'color', colors, mediaId, approved, timeline } = req.body || {};
  if (type === 'ai') {
    if (!aiImageAvailable()) throw Object.assign(new Error('Gemini API 키가 없어요. 환경 설정에서 입력해 주세요.'), { code: 'NO_KEY' });
    if (!approved) throw new Error('AI 이미지 생성은 예상 비용을 확인하고 승인해야 실행돼요.');
  }
  const p = loadProject(req.params.id);
  const tl = timeline || p.timeline;
  const r = await makeOutroBackground(p, tl, { type, colors, mediaId });
  if (r.model) await withProject(p.id, (pp) => addLog(pp, `AI 엔딩 배경 생성 (${r.model})`));
  res.json(r);
}));

// ---- 내레이션 (TTS) ----
app.post('/api/projects/:id/narration/generate', wrap(async (req, res) => {
  if (!ttsAvailable()) throw Object.assign(new Error('Google TTS API 키가 없어 내레이션을 만들 수 없어요. 환경 설정에서 키를 입력해 주세요.'), { code: 'NO_KEY' });
  const job = runJob('narration', req.params.id, 'AI 내레이션 생성', async (job) => {
    const p0 = loadProject(req.params.id);
    const tl = p0.timeline;
    const ids = req.body.segmentIds;
    const segs = tl.narration.segments.filter((s) => !ids || ids.includes(s.id));
    const dir = projectDir(p0.id);
    // 겹침 판단은 전체 문장 기준으로 하되, 요청한 문장만 다시 만든다
    const all = await generateNarration(segs, { voice: tl.narration.voice, rate: tl.narration.rate || 1, dir, total: tl.total, onProgress: (f, st) => updateJob(job, f, st), all: tl.narration.segments });
    const results = all;
    let fit = null;
    await withProject(p0.id, (p) => {
      // 생성하는 동안 사용자가 대본을 또 고쳤을 수 있으니, 그때 쓴 대본을 기록해 둔다(바뀌었으면 다시 만들기 대상으로 남음)
      for (const s of p.timeline.narration.segments) if (results[s.id]) Object.assign(s, results[s.id], { voiceUsed: tl.narration.voice, textUsed: segs.find((x) => x.id === s.id)?.text ?? s.text });
      // 문장이 겹치면 장면을 늘려서 다 들리게
      fit = fitTimelineToNarration(p.timeline, p);
      if (fit.changed) addLog(p, `내레이션이 겹치지 않게 영상 길이를 ${fit.before.toFixed(1)}초 → ${fit.after.toFixed(1)}초로 맞췄어요`);
    });
    return { count: segs.length, retimed: !!fit?.changed, before: fit?.before, after: fit?.after };
  });
  res.json(job);
}));
app.post('/api/projects/:id/narration/script', wrap(async (req, res) => {
  const p = await withProject(req.params.id, async (pp) => {
    if (req.body?.timeline) pp.timeline = req.body.timeline;
    pp.timeline.narration = { ...(pp.timeline.narration || {}), voice: req.body?.voice || pp.timeline.narration?.voice || 'natural-female' };
    await buildNarrationScript(pp, pp.timeline);
    const fit = fitTimelineToNarration(pp.timeline, pp);
    if (fit.changed) addLog(pp, `내레이션이 다 들리도록 영상 길이를 ${fit.before.toFixed(1)}초 → ${fit.after.toFixed(1)}초로 맞췄어요`);
  });
  res.json(p);
}));
app.post('/api/tts/sample', wrap(async (req, res) => {
  if (!ttsAvailable()) throw Object.assign(new Error('Google TTS API 키가 필요해요. 환경 설정에서 입력해 주세요.'), { code: 'NO_KEY' });
  const r = await voiceSample(req.body?.voice);
  res.json({ url: r.url });
}));
app.get('/api/narration/estimate', (req, res) => res.json(estimateTtsCost(Number(req.query.chars) || 0)));

// ---- AI 이미지 투 비디오 ----
app.post('/api/projects/:id/i2v', wrap(async (req, res) => {
  const { sceneId, preset, approved, seconds = 5 } = req.body || {};
  if (!approved) throw new Error('예상 비용을 확인하고 승인해야 실행할 수 있어요.');
  if (!i2vAvailable()) throw Object.assign(new Error('Runway API 키가 없어요.'), { code: 'NO_KEY' });
  if (!getSettings().allowPhotoUpload) throw Object.assign(new Error('사진을 외부 AI 서비스로 보내려면 환경 설정에서 동의를 켜 주세요.'), { code: 'NO_CONSENT' });
  const job = runJob('i2v', req.params.id, 'AI 이미지 투 비디오', async (job, signal) => {
    const p = loadProject(req.params.id);
    const sc = p.timeline.scenes.find((s) => s.id === sceneId);
    const m = p.media.find((x) => x.id === sc?.mediaId);
    if (!m || m.kind !== 'image') throw new Error('사진 장면에서만 사용할 수 있어요');
    updateJob(job, 0.1, 'Runway에서 영상 생성 중 (수 분 걸릴 수 있어요)');
    const rel = `ai_video/${sceneId}_${Date.now()}.mp4`;
    await generateI2v(path.join(projectDir(p.id), m.workFile), preset, path.join(projectDir(p.id), rel), { seconds, signal });
    await withProject(p.id, (pp) => {
      const s = pp.timeline.scenes.find((x) => x.id === sceneId);
      if (s) s.aiVideo = { file: path.join(projectDir(pp.id), rel), rel, preset, cost: estimateI2vCost(seconds) };
      addLog(pp, `AI 이미지 투 비디오 생성 (${I2V_PRESETS[preset]?.label})`);
    });
    return { file: rel };
  });
  res.json(job);
}));

// ---- 휴대폰 알림 (영상 완성되면 앱을 닫아 둬도 알림) ----
app.get('/api/push/key', (req, res) => res.json({ publicKey: pushPublicKey() }));
app.post('/api/push/subscribe', wrap(async (req, res) => {
  const pid = req.body?.projectId ? String(req.body.projectId) : null;
  if (pid) loadProject(pid);
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  res.json(subscribePush(req.body?.subscription, pid, `${proto}://${req.headers.host}`));
}));
app.post('/api/push/unsubscribe', (req, res) => { unsubscribePush(String(req.body?.endpoint || '')); res.json({ ok: true }); });
// 영상 만들기·렌더링 말고도, 오래 걸린(20초 넘게) 작업은 끝나면 알림 (앱을 떠나 있었을 수 있으니)
const JOB_DONE_MSG = {
  plan: ['영상 기획이 끝났어요! 스토리보드·자막을 확인해 보세요 ✨', 'storyboard'],
  media: ['사진·영상 분석이 끝났어요 📸', 'media'],
  blog: ['블로그 분석이 끝났어요 📝', 'blog'],
  research: ['정보 찾기가 끝났어요 🔎', 'blog'],
  narration: ['내레이션 음성이 다 만들어졌어요 🎙️', 'narration'],
  capcut: ['캡컷 편집용 파일이 준비됐어요 📦', 'export'],
  i2v: ['AI 움직이는 영상이 만들어졌어요 🎞️', 'edit'],
};
onJobEnd((j) => {
  if (!j.projectId) return;
  const long = ((j.finishedAt || Date.now()) - j.startedAt) >= 20000;
  if (JOB_DONE_MSG[j.type] && long && j.status !== 'cancelled') {
    let t = '깨비 숏폼';
    try { t = loadProject(j.projectId).title || t; } catch { return; }
    const [body, tab] = JOB_DONE_MSG[j.type];
    const msg = j.status === 'done' ? { body, url: `/#/p/${j.projectId}/${tab}` } : { body: `'${j.label}' 작업이 멈췄어요: ${String(j.error || '').slice(0, 80)}`, url: `/#/p/${j.projectId}/${tab}` };
    notifyProject(j.projectId, { title: `🎬 ${t}`, ...msg, tag: `gg-${j.projectId}-${j.type}` }).catch(() => {});
    return;
  }
  if (!['oneclick', 'render'].includes(j.type)) return;
  let title = '깨비 숏폼';
  try { title = loadProject(j.projectId).title || title; } catch { /* 삭제된 프로젝트 */ }
  const p = `#/p/${j.projectId}`;
  const msg = j.status === 'done'
    ? (j.result?.needsReview ? { body: '기획 끝! 후킹 문구랑 썸네일을 골라 주세요 ⭐', url: `/${p}/pick` }
      : j.type === 'render' ? { body: `MP4 렌더링 끝! 🎉 ${j.result?.label ? `(${j.result.label}) ` : ''}눌러서 확인하고 다운로드하세요`, url: `/${p}/result` }
      : { body: '영상이 완성됐어요! 🎉 눌러서 확인해 보세요', url: `/${p}/result` })
    : j.status === 'cancelled' ? null : { body: `${j.type === 'render' ? '렌더링이' : '영상 만들기가'} 멈췄어요: ${String(j.error || '').slice(0, 80)}`, url: `/${p}` };
  if (msg) notifyProject(j.projectId, { title: `🎬 ${title}`, ...msg, tag: `gg-${j.projectId}` }).catch(() => {});
});

// ---- 원클릭 자동 제작 ----
app.post('/api/projects/:id/oneclick', wrap(async (req, res) => {
  const id = req.params.id;
  const p0 = loadProject(id);
  if (!p0.blogRaw) throw new Error('가게 정보가 없어요. 블로그 URL을 넣거나 가게 이름으로 찾아 주세요.');
  const waitUploads = !!req.body?.waitUploads;
  if (!p0.media.length && !waitUploads) throw new Error('사진 또는 동영상을 1개 이상 올려 주세요.');
  const running = jobsForProject(id).find((j) => j.type === 'oneclick' && j.status === 'running');
  if (running) return res.json(running); // 이미 만드는 중 (다시 눌렀거나 앱을 다시 열었을 때)
  // 설정을 같은 요청에 실어 보내면 저장과 시작을 한 번에 (두 번 나눠 보내다 다른 앱으로 가면 시작이 안 되던 문제)
  if (req.body?.settings || req.body?.mode) {
    await withProject(id, (p) => {
      if (req.body.mode) p.mode = req.body.mode === 'step' ? 'step' : 'oneclick';
      if (req.body.settings && typeof req.body.settings === 'object') p.settings = { ...p.settings, ...req.body.settings };
    });
  }
  const job = runJob('oneclick', id, '원클릭 자동 제작', async (job, signal) => {
    const check = () => { if (signal.aborted) throw Object.assign(new Error('취소'), { cancelled: true }); };
    // 휴대폰에서 사진이 아직 올라가는 중이면 다 올라올 때까지 기다렸다가 이어서 (그동안 다른 앱을 써도 돼요)
    for (let idle = 0, last = -1, waited = 0; waitUploads; waited += 2) {
      const n = pendingUploads(id);
      // 휴대폰이 사진을 줄이는 중이라 아직 업로드가 시작 안 됐을 수 있어서 처음 1분 30초는 기다려 줌
      if (!n && (loadProject(id).media.length || waited > 90)) break;
      if (n !== last) { idle = 0; last = n; } else idle += 2;
      if (idle > 20 * 60) throw new Error('사진 업로드가 20분 동안 멈춰 있어서 영상 만들기를 멈췄어요. 앱을 다시 열면 이어서 올라가요.');
      updateJob(job, 0.01, n ? `0/6 사진·영상 올라오는 중 (${n}개 남음)` : "0/6 사진·영상 올라오길 기다리는 중");
      await new Promise((r) => setTimeout(r, 2000));
      check();
    }
    if (!loadProject(id).media.length) throw new Error('사진 또는 동영상을 1개 이상 올려 주세요.');
    updateJob(job, 0.03, '1/6 가게 정보 분석');
    await settlePrefetch(id); // 미리 분석 중이면 그걸 기다림 (같은 분석을 두 번 하지 않게)
    await withProject(id, async (p) => { p.status = 'analyzing'; if (!p.blog) await analyzeBlogStep(p); });
    check();
    updateJob(job, 0.1, '2/6 사진·영상 분석');
    await withProject(id, (p) => analyzeMediaStep(p, { signal }));
    check();
    updateJob(job, 0.18, '3/6 콘셉트·후킹 문구·스토리보드·자막 구성');
    await withProject(id, async (p) => { p.status = 'producing'; await planStep(p); });
    check();
    if (loadProject(id).timeline.narration?.enabled) {
      updateJob(job, 0.25, '4/6 AI 내레이션 생성');
      await withProject(id, (p) => ensureNarrationAudio(p, p.timeline, { onProgress: (f, st) => updateJob(job, 0.25 + f * 0.03, `4/6 ${st}`) }).catch((e) => { job.log.push({ at: Date.now(), stage: `내레이션 실패: ${e.message}` }); }));
    }
    check();
    if (req.body?.reviewBeforeRender) {
      // 렌더링 전에 사용자가 후킹 문구·썸네일(커버)을 직접 고르도록 여기서 멈춤
      const pr = await withProject(id, (p) => { p.status = 'review'; addLog(p, '기획 완료 — 후킹 문구·썸네일 선택 대기'); });
      // 고르는 동안 장면 클립을 미리 렌더링 → [렌더링]을 누르면 합성만 하면 돼서 금방 끝남
      prewarmClips(pr, pr.timeline);
      return { needsReview: true };
    }
    updateJob(job, 0.28, '5/6 영상 렌더링');
    await withProject(id, (p) => { p.status = 'rendering'; });
    const p2 = loadProject(id);
    // 게시글(캡션·해시태그)은 렌더링과 동시에 써 둠 (렌더링 끝나고 따로 기다리지 않게)
    const postsTmp = loadProject(id);
    const postsRun = postsStep(postsTmp).then(() => null, (e) => e);
    const { rec } = await renderStep(p2, 'full', { signal, onProgress: (f, s) => updateJob(job, 0.28 + f * 0.65, `5/6 ${s}`) });
    updateJob(job, 0.95, '6/6 플랫폼별 게시글 작성');
    const postsErr = await postsRun;
    await withProject(id, async (p) => {
      p.renders.unshift(rec);
      if (postsErr) addLog(p, `게시글 생성 실패: ${postsErr.message}`, 'warn');
      else { p.posts = postsTmp.posts; for (const l of (postsTmp.log || []).slice((p2.log || []).length)) addLog(p, l.message, l.level); }
      p.status = 'done';
      addLog(p, '원클릭 자동 제작 완료');
    });
    return rec;
  });
  res.json(job);
}));

// ---- 스타일 학습 ----
app.post('/api/projects/:id/learn-edits', wrap(async (req, res) => {
  const p = loadProject(req.params.id);
  const proposal = proposeFromEdits(p);
  const rec = Object.keys(proposal.rules).length ? saveLearnedProposal(req.body?.name || `${p.title || '프로젝트'} 편집 습관`, { type: 'edits', projectId: p.id }, proposal) : null;
  res.json({ proposal, saved: rec });
}));

// ---- 작업 ----
app.get('/api/jobs/:id', (req, res) => {
  const j = getJob(req.params.id);
  if (!j) return res.status(404).json({ error: '작업을 찾을 수 없어요 (서버가 다시 시작되었을 수 있어요)' });
  res.json(j);
});
app.post('/api/jobs/:id/cancel', (req, res) => res.json({ ok: cancelJob(req.params.id) }));
app.get('/api/projects/:id/jobs', (req, res) => res.json(jobsForProject(req.params.id)));

// ---------------- 음악 ----------------
app.get('/api/music', (req, res) => res.json({ status: libraryStatus(), tracks: allTracks().map(({ file, beats, ...t }) => ({ ...t, beatCount: beats?.length || 0 })) }));
app.get('/api/music/:id/beats', (req, res) => {
  const t = getTrack(req.params.id);
  if (!t) return res.status(404).json({ error: '없음' });
  res.json({ bpm: t.bpm, beats: t.beats, sections: t.sections, energy: t.energy || null });
});
app.post('/api/music/upload', upload.single('file'), wrap(async (req, res) => {
  try {
    const name = fixName(req.file.originalname);
    if (!/\.(mp3|m4a|aac|wav|ogg|flac)$/i.test(name)) throw new Error('MP3·M4A·AAC·WAV·OGG·FLAC 음원만 올릴 수 있어요');
    const rec = await addUserTrack(req.file.path, name, { title: req.body.title, source: req.body.source, license: req.body.license, commercial: req.body.commercial, attribution: req.body.attribution, platforms: req.body.platforms });
    res.json(rec);
  } finally {
    cleanupFiles([req.file]);
  }
}));
app.patch('/api/music/:id', wrap(async (req, res) => res.json(updateUserTrack(req.params.id, req.body))));
app.delete('/api/music/:id', wrap(async (req, res) => res.json({ ok: req.params.id.startsWith('gen-') ? deleteGeneratedTrack(req.params.id) : deleteUserTrack(req.params.id) })));
app.post('/api/music/recommend', wrap(async (req, res) => res.json(recommendTracks(req.body.styleId, { category: req.body.category, moods: req.body.moods || [] }))));
app.get('/api/sfx', (req, res) => res.json(listSfx().map(({ file, ...s }) => s)));

// ---------------- 스타일 ----------------
app.get('/api/styles', (req, res) => res.json({ ...userStyles(), builtinSubtitle: Object.values(SUBTITLE_STYLES), videoStyles: VIDEO_STYLES }));
app.post('/api/styles/subtitle', wrap(async (req, res) => {
  const u = userStyles();
  const s = { ...req.body, id: req.body.id && !SUBTITLE_STYLES[req.body.id] ? req.body.id : `us_${Date.now().toString(36)}`, builtin: false };
  u.subtitle = [...u.subtitle.filter((x) => x.id !== s.id), s];
  saveUserStyles(u);
  res.json(s);
}));
app.delete('/api/styles/subtitle/:sid', wrap(async (req, res) => {
  const u = userStyles();
  u.subtitle = u.subtitle.filter((x) => x.id !== req.params.sid);
  saveUserStyles(u);
  res.json({ ok: true });
}));
app.post('/api/styles/reference', upload.single('file'), wrap(async (req, res) => {
  const name = fixName(req.file.originalname);
  if (kindOf(name) !== 'video') { cleanupFiles([req.file]); throw new Error('참고 영상은 MP4·MOV·M4V·WEBM 파일로 올려 주세요.'); }
  const keep = `${req.file.path}${path.extname(name)}`;
  fs.renameSync(req.file.path, keep);
  const job = runJob('reference', null, '참고 영상 분석', async (job) => {
    try {
      updateJob(job, 0.2, '컷 속도·색감·음악 템포 측정 중');
      const r = await analyzeReferenceVideo(keep, name);
      const rec = saveLearnedProposal(req.body.name || `참고 영상: ${name}`, { type: 'reference', file: name }, r.proposal);
      return { ...r, saved: rec };
    } finally {
      fs.rm(keep, { force: true }, () => {});
    }
  });
  res.json(job);
}));
app.post('/api/styles/learned/:lid/approve', wrap(async (req, res) => res.json(approveLearned(req.params.lid, req.body || {}))));
app.delete('/api/styles/learned/:lid', wrap(async (req, res) => {
  const u = userStyles();
  u.learned = u.learned.filter((l) => l.id !== req.params.lid);
  if (u.activeLearnedId === req.params.lid) u.activeLearnedId = null;
  saveUserStyles(u);
  res.json({ ok: true });
}));
app.post('/api/styles/active', wrap(async (req, res) => {
  const u = userStyles();
  u.activeLearnedId = req.body.id || null;
  saveUserStyles(u);
  res.json(u);
}));

// ---------------- 캡컷 ----------------
app.get('/api/capcut/support', (req, res) => res.json(CAPCUT_SUPPORT));

// ---------------- 파일 제공 ----------------
function sendSafe(base, rel, res, download) {
  const full = path.resolve(base, rel);
  if (!full.startsWith(path.resolve(base) + path.sep)) return res.status(403).end();
  if (!fs.existsSync(full)) return res.status(404).end();
  if (download) res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(full))}`);
  res.sendFile(full);
}
app.get('/files/:pid/*', (req, res) => {
  try { sendSafe(projectDir(req.params.pid), req.params[0], res, req.query.download === '1'); } catch { res.status(400).end(); }
});
app.get('/media/music/:kind/:file', (req, res) => sendSafe(path.join(MUSIC_DIR, ['user', 'generated'].includes(req.params.kind) ? req.params.kind : 'builtin'), req.params.file, res, req.query.download === '1'));
app.get('/media/sfx/:file', (req, res) => sendSafe(SFX_DIR, req.params.file, res));
app.get('/media/tts-samples/:file', (req, res) => sendSafe(path.join(DATA_DIR, 'tts-samples'), req.params.file, res));
app.use('/fonts', express.static(FONTS_DIR, { maxAge: '7d' }));

if (fs.existsSync(WEB_DIST)) {
  // 서비스 워커(백그라운드 업로드·알림)는 늘 최신으로
  app.get('/sw.js', (req, res) => res.set({ 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' }).sendFile(path.join(WEB_DIST, 'sw.js')));
  app.use(express.static(WEB_DIST));
  app.get(/^\/(?!api|files|media|fonts).*/, (req, res) => res.sendFile(path.join(WEB_DIST, 'index.html')));
} else {
  app.get('/', (req, res) => res.send('<meta charset="utf-8"><p>화면 파일이 아직 빌드되지 않았어요. <code>npm run build</code>를 실행해 주세요.</p>'));
}

// 켤 때와 6시간마다 렌더링 중간 파일 정리 (볼륨이 꽉 차서 렌더링이 실패하지 않게)
const autoPrune = () => {
  try {
    const freed = pruneCaches({ busyProjects: runningProjectIds() });
    if (freed > 0) console.log(`  🧹 렌더링 임시 파일 ${fmtMB(freed)} 정리`);
  } catch (e) { console.error('[prune]', e.message); }
};
setTimeout(autoPrune, 30 * 1000).unref();
setInterval(autoPrune, 6 * 60 * 60 * 1000).unref();

const PORT = Number(process.env.PORT) || getSettings().port || 5178;
const HOST = process.env.HOST || '127.0.0.1';
const server = app.listen(PORT, HOST, () => {
  const url = `http://localhost:${PORT}`;
  console.log('\n  🎬 깨비의 AI 숏폼 메이커가 실행 중이에요!');
  console.log(`  👉 브라우저에서 열기: ${url}\n`);
  console.log(`  ⚙️  렌더링에 쓰는 CPU: ${RENDER_CPUS}개\n`);
  if (!FFMPEG) console.log('  ⚠️  FFmpeg를 찾지 못했어요. 영상 렌더링이 불가능해요. README를 확인해 주세요.\n');
  ensureBuiltinLibrary().then(() => console.log('  🎵 내장 배경음악 준비 완료')).catch((e) => console.error('  음악 생성 실패:', e.message));
  // 이미 돌고 있는 인터넷 연결(업데이트 전부터 켜져 있던 것)은 같은 주소로 이어받고, 없으면 자동으로 켜기
  const resumed = process.env.GGAEBI_CLOUD === '1' ? null : resumeTunnel(PORT);
  if (resumed) resumed.then((t) => t && console.log(`  🌍 인터넷 주소 그대로 유지: ${t.url}\n`));
  else if (getSettings().remoteAutoStart && process.env.GGAEBI_CLOUD !== '1') {
    startTunnel(PORT).then((t) => console.log(`  🌍 어디서나 접속 주소: ${t.url}\n`)).catch((e) => console.error('  🌍 원격 접속 켜기 실패:', e.message));
  }
  if (process.env.OPEN_BROWSER === '1') {
    const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    try { spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* */ }
  }
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`  이미 깨비 숏폼 메이커가 켜져 있거나 ${PORT}번 포트를 다른 프로그램이 쓰고 있어요. 브라우저에서 http://localhost:${PORT} 를 열어 보세요.`);
    process.exit(1);
  }
  throw e;
});

export { app, buildTimeline, reflowTimeline, layoutScenes, categorySetFor, summary, saveProject };

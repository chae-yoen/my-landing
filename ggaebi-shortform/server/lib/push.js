// 휴대폰 알림(웹 푸시): 영상이 다 만들어지면 앱을 닫아 둬도 알림이 와요
// - 알림 서버 열쇠(VAPID)는 처음에 한 번 만들어 데이터 폴더에 저장 (API 키처럼 외부에 보내지 않음)
// - 구독은 '프로젝트별'로: 친구(초대 손님)가 만든 영상 알림이 나한테 오지 않게
// - 안드로이드 크롬·삼성 인터넷: 그냥 됨 / 아이폰: iOS 16.4 이상 + 홈 화면에 추가한 앱에서만 됨
import path from 'node:path';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { DATA_DIR, readJson, writeJsonAtomic } from './config.js';

const FILE = path.join(DATA_DIR, 'push.json');
const MAX_SUBS = 200;

function load() {
  const d = readJson(FILE, null);
  if (d?.publicKey && d?.privateKey) return { subs: {}, ...d };
  const k = generateVAPIDKeys();
  const fresh = { publicKey: k.publicKey, privateKey: k.privateKey, subs: {} };
  writeJsonAtomic(FILE, fresh);
  return fresh;
}

export function pushPublicKey() {
  return load().publicKey;
}

/** 이 기기(구독)가 이 프로젝트의 알림을 받게 */
export function subscribePush(sub, projectId, origin) {
  if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw Object.assign(new Error('알림 구독 정보가 올바르지 않아요'), { status: 400 });
  const d = load();
  const cur = d.subs[sub.endpoint] || { sub, projects: [], createdAt: Date.now() };
  cur.sub = { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } };
  if (projectId && !cur.projects.includes(projectId)) cur.projects = [...cur.projects, projectId].slice(-30);
  if (/^https:\/\//.test(origin || '')) cur.origin = origin;
  cur.updatedAt = Date.now();
  d.subs[sub.endpoint] = cur;
  const keys = Object.keys(d.subs);
  if (keys.length > MAX_SUBS) for (const k of keys.sort((a, b) => (d.subs[a].updatedAt || 0) - (d.subs[b].updatedAt || 0)).slice(0, keys.length - MAX_SUBS)) delete d.subs[k];
  writeJsonAtomic(FILE, d);
  return { ok: true };
}

export function unsubscribePush(endpoint) {
  const d = load();
  delete d.subs[endpoint];
  writeJsonAtomic(FILE, d);
}

/** 프로젝트를 구독한 기기 모두에 알림. payload: { title, body, url, tag } */
export async function notifyProject(projectId, payload) {
  const d = load();
  const targets = Object.values(d.subs).filter((s) => s.projects?.includes(projectId));
  if (!targets.length) return 0;
  let sent = 0;
  const gone = [];
  await Promise.all(targets.map(async (t) => {
    try {
      await sendNotification(t.sub, JSON.stringify(payload), {
        TTL: 3600,
        urgency: 'high',
        vapidDetails: { subject: t.origin || 'https://ggaebi-shortform.invalid', publicKey: d.publicKey, privateKey: d.privateKey },
      });
      sent++;
    } catch (e) {
      if (e?.statusCode === 404 || e?.statusCode === 410) gone.push(t.sub.endpoint); // 앱 삭제·알림 끔 → 정리
      else console.error('[push]', e?.statusCode || '', e?.body || e?.message);
    }
  }));
  if (gone.length) {
    const d2 = load();
    for (const k of gone) delete d2.subs[k];
    writeJsonAtomic(FILE, d2);
  }
  return sent;
}

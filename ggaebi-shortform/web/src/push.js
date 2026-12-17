// 휴대폰 알림 켜기: 영상이 다 만들어지면 앱을 닫아 둬도 알림이 와요
// - 안드로이드 크롬·삼성 인터넷: 바로 됨
// - 아이폰: iOS 16.4 이상, '홈 화면에 추가'한 앱으로 열었을 때만 됨 (사파리 탭에서는 안 돼요)
import { api } from './api.js';
import { registerServiceWorker } from './upload.js';

export function pushSupported() {
  return typeof window !== 'undefined' && window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Mac') && 'ontouchend' in document);
export const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

function b64ToU8(b64) {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** 꼭 버튼을 누른 순간에 불러야 해요(아이폰은 그래야 알림 허용 창이 떠요). 성공하면 구독 정보, 아니면 null */
export async function enablePush() {
  if (!pushSupported()) return null;
  const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (perm !== 'granted') return null;
  const reg = await registerServiceWorker();
  if (!reg?.pushManager) return null;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const { publicKey } = await api.get('/api/push/key');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(publicKey) });
  }
  return sub.toJSON();
}

/** 이 프로젝트가 끝나면 이 기기로 알림 */
export async function watchProjectPush(subPromise, projectId) {
  const sub = await subPromise;
  if (sub) await api.post('/api/push/subscribe', { subscription: sub, projectId });
  return !!sub;
}

// '다 되면 알림 받기' 선택은 기기마다 기억 (새 영상 만들기·렌더링 버튼이 같이 씀)
const NOTIFY = 'gg_notify';
export const canAskPush = () => pushSupported() && Notification.permission !== 'denied';
export function getNotifyPref() { try { return localStorage.getItem(NOTIFY) !== '0'; } catch { return true; } }
export function setNotifyPref(v) { try { localStorage.setItem(NOTIFY, v ? '1' : '0'); } catch { /* */ } }

/**
 * 버튼을 누른 바로 그 순간에 부르세요(아이폰은 그래야 알림 허용 창이 떠요).
 * 알림을 켜 두었으면 이 프로젝트 작업이 끝날 때 이 기기로 알림이 오도록 등록. 등록되면 true
 */
export function notifyWhenDone(projectId) {
  if (!canAskPush() || !getNotifyPref()) return Promise.resolve(false);
  return watchProjectPush(enablePush().catch(() => null), projectId).catch(() => false);
}

/** 알림을 이미 허용한 기기면(허용 창 없이) 이 프로젝트 작업이 끝날 때 알림 받도록 등록 */
export async function watchIfAllowed(projectId) {
  try {
    if (!pushSupported() || Notification.permission !== 'granted' || !getNotifyPref()) return false;
    return await watchProjectPush(enablePush(), projectId);
  } catch { return false; }
}

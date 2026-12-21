/*
 * Live updates for the Android app — web changes reach the phones without a new APK.
 *
 * Every Netlify deploy publishes the built app as ota/<id>.zip plus ota/manifest.json
 * (scripts/ota-bundle.mjs). The app compares that id with its own build-id.json and,
 * when they differ, downloads the zip (checked against its SHA-256) and switches to it:
 *   • straight away if the app was opened in the last few seconds,
 *   • otherwise when the app comes back after being away for a while, or when the
 *     "New version ready" bar is tapped — never in the middle of someone's work.
 * The bundled code stays inside the APK, so the app still opens offline, and a bad
 * update is rolled back automatically (notifyAppReady below).
 *
 * What it is doing is shown in the menu (otaState / subscribeOta), with "Check now".
 */
import { Capacitor } from '@capacitor/core';

const SITE = 'https://inventoryhss.netlify.app';
const OPEN_WINDOW_MS = 30_000;     // a download that finishes this soon after opening is applied at once
const AWAY_MS = 5 * 60_000;        // back after this long → safe to switch
const CHECK_EVERY_MS = 10 * 60_000;

type Updater = typeof import('@capgo/capacitor-updater').CapacitorUpdater;
export type OtaPhase = 'idle' | 'checking' | 'latest' | 'downloading' | 'ready' | 'applying' | 'error' | 'offline';
export interface OtaState { phase: OtaPhase; build: string | null; latest: string | null; message: string; at: number }

let state: OtaState = { phase: 'idle', build: null, latest: null, message: '', at: 0 };
const subs = new Set<(s: OtaState) => void>();
const setState = (p: Partial<OtaState>) => {
  state = { ...state, ...p, at: Date.now() };
  try { localStorage.setItem('erp_ota_state', JSON.stringify(state)); } catch { /* ignore */ }
  subs.forEach(f => f(state));
};
export const otaState = () => state;
export function subscribeOta(f: (s: OtaState) => void) { subs.add(f); return () => { subs.delete(f); }; }

let U: Updater | null = null;
let ready: { id: string; version: string } | null = null;
let checkNowImpl: ((manual: boolean) => Promise<void>) | null = null;
/** "Check now" in the menu: looks for a new version and applies it at once. */
export const checkForUpdate = () => checkNowImpl?.(true) ?? Promise.resolve();

async function ownId(): Promise<string | null> {
  try { return (await (await fetch('/build-id.json', { cache: 'no-store' })).json()).id ?? null; } catch { return null; }
}

function showBar(onTap: () => void) {
  if (document.getElementById('ota-bar')) return;
  const bar = document.createElement('button');
  bar.id = 'ota-bar';
  bar.type = 'button';
  bar.textContent = '✨ New version ready — tap to update';
  Object.assign(bar.style, {
    position: 'fixed', left: '50%', transform: 'translateX(-50%)', bottom: 'calc(16px + env(safe-area-inset-bottom))', zIndex: '99999',
    padding: '11px 18px', borderRadius: '999px', border: '0', background: '#1e293b', color: '#fff', fontWeight: '700', fontSize: '14px',
    boxShadow: '0 8px 24px rgba(15,23,42,.35)', maxWidth: 'calc(100vw - 32px)', whiteSpace: 'nowrap',
  } as CSSStyleDeclaration);
  bar.onclick = () => { bar.textContent = 'Updating…'; onTap(); };
  document.body.appendChild(bar);
}

export async function initLiveUpdate(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try { U = (await import('@capgo/capacitor-updater')).CapacitorUpdater; } catch { return; }
  // Tells the plugin this bundle started fine; without it a broken update is rolled back.
  try { await U.notifyAppReady(); } catch { /* older APK without the plugin */ }
  setState({ build: await ownId() });

  const startedAt = Date.now();
  const apply = async () => {
    if (!ready || !U) return;
    setState({ phase: 'applying', message: 'Switching to the new version…' });
    try { await U.set({ id: ready.id }); } catch (e: any) { setState({ phase: 'error', message: `Could not switch: ${e?.message || e}` }); }
  };

  let busy = false;
  const check = async (manual = false) => {
    if (busy || !U) return;
    if (ready) { if (manual) await apply(); return; }
    if (!navigator.onLine) { setState({ phase: 'offline', message: 'No internet — will check when back online' }); return; }
    busy = true;
    setState({ phase: 'checking', message: 'Checking for a new version…' });
    try {
      const res = await fetch(`${SITE}/ota/manifest.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`update server answered ${res.status}`);
      const remote: { id?: string; url?: string; checksum?: string } = await res.json();
      setState({ latest: remote.id ?? null });
      if (!remote.id || !remote.url) throw new Error('update info is incomplete');
      if (remote.id === state.build) { setState({ phase: 'latest', message: 'Up to date' }); return; }
      const { bundles } = await U.list();
      if (bundles.some(b => b.version === remote.id && b.status === 'error') && !manual) {
        setState({ phase: 'error', message: 'The last download of this version failed — tap “Check now” to try again' });
        return;
      }
      let b = bundles.find(x => x.version === remote.id && (x.status === 'pending' || x.status === 'success'));
      if (!b) {
        setState({ phase: 'downloading', message: 'Downloading the new version…' });
        b = await U.download({ url: `${SITE}/${remote.url}`, version: remote.id, checksum: remote.checksum });
      }
      ready = { id: b.id, version: remote.id };
      setState({ phase: 'ready', message: 'New version ready' });
      if (manual || (Date.now() - startedAt < OPEN_WINDOW_MS && !document.hidden)) await apply();
      else showBar(apply);
    } catch (e: any) {
      setState({ phase: 'error', message: `Update failed: ${e?.message || e}` });
    } finally { busy = false; }
  };
  checkNowImpl = check;

  void check();
  setInterval(() => { if (!document.hidden) void check(); }, CHECK_EVERY_MS);
  window.addEventListener('online', () => { void check(); });
  try {
    const { App } = await import('@capacitor/app');
    let pausedAt = 0;
    await App.addListener('pause', () => { pausedAt = Date.now(); });
    await App.addListener('resume', () => {
      const away = pausedAt && Date.now() - pausedAt > AWAY_MS;
      pausedAt = 0;
      // Short trips (the camera scanner, a share sheet) never reload the app.
      if (away && ready) void apply(); else void check();
    });
  } catch { /* no App plugin — the timer still checks */ }
}

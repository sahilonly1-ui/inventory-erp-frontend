/*
 * Live updates for the Android app — web changes reach the phones without a new APK.
 *
 * Every Netlify deploy publishes the built app as ota/<id>.zip plus ota/manifest.json
 * (scripts/ota-bundle.mjs). The app compares that id with its own build-id.json and,
 * when they differ, downloads the zip in the background and switches to it:
 *   • straight away if the app was opened in the last few seconds,
 *   • otherwise when the app comes back after being away for a while, or when the
 *     "New version ready" bar is tapped — never in the middle of someone's work.
 * The bundled code stays inside the APK, so the app still opens offline, and a bad
 * update is rolled back automatically (notifyAppReady below).
 */
import { Capacitor } from '@capacitor/core';

const SITE = 'https://inventoryhss.netlify.app';
const OPEN_WINDOW_MS = 20_000;     // a download that finishes this soon after opening is applied at once
const AWAY_MS = 5 * 60_000;        // back after this long → safe to switch
const CHECK_EVERY_MS = 10 * 60_000;

type Updater = typeof import('@capgo/capacitor-updater').CapacitorUpdater;
let ready: { id: string; version: string } | null = null;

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
  let U: Updater;
  try { U = (await import('@capgo/capacitor-updater')).CapacitorUpdater; } catch { return; }
  // Tells the plugin this bundle started fine; without it a broken update is rolled back.
  try { await U.notifyAppReady(); } catch { /* older APK without the plugin */ }

  const startedAt = Date.now();
  const apply = async () => { if (ready) { try { await U.set({ id: ready.id }); } catch (e) { console.warn('[ota] set failed', e); } } };

  let busy = false;
  const check = async () => {
    if (busy || ready || !navigator.onLine) return;
    busy = true;
    try {
      const res = await fetch(`${SITE}/ota/manifest.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const remote: { id?: string; url?: string } = await res.json();
      if (!remote.id || !remote.url || remote.id === await ownId()) return;
      const { bundles } = await U.list();
      if (bundles.some(b => b.version === remote.id && b.status === 'error')) return;   // this one failed before
      let b = bundles.find(x => x.version === remote.id && (x.status === 'pending' || x.status === 'success'));
      if (!b) b = await U.download({ url: `${SITE}/${remote.url}`, version: remote.id });
      ready = { id: b.id, version: remote.id };
      if (Date.now() - startedAt < OPEN_WINDOW_MS && !document.hidden) await apply();
      else showBar(apply);
    } catch (e) {
      console.warn('[ota] check failed', e);
    } finally { busy = false; }
  };

  void check();
  setInterval(() => { if (!document.hidden) void check(); }, CHECK_EVERY_MS);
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

// Tiny fetch wrapper that adds the bearer token, transparently refreshes it on
// 401 (rotation-aware), and unwraps the backend's { success, data } envelope.
const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? 'https://inventory-erp-backend-iplr.onrender.com/api/v1';

/**
 * The request never reached the server — no signal, DNS failure, or timeout.
 *
 * Distinct from an ordinary Error because callers must treat it differently:
 * a network failure is worth queueing and retrying, whereas a rejection the
 * server issued (duplicate IMEI, validation) will fail identically forever.
 */
/**
 * The server answered and refused.
 *
 * Carries the status so callers can tell apart cases that look identical in
 * the message alone — a missing product (404) and a missing permission (403)
 * both surfaced as "not found" before this existed.
 */
export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkError';
  }
}

// The access token is persisted too, not just held in memory. Without this,
// every page reload started with no token, forced a refresh round-trip before
// the first real request, and on a cold Render instance that round-trip alone
// could take 20-30s — the slow-login complaint. A still-valid token now lets
// the very first request go out immediately.
const ACCESS_KEY = 'erp_access_token';
let accessToken: string | null = localStorage.getItem(ACCESS_KEY);
export const setAccessToken = (t: string | null) => {
  accessToken = t;
  if (t) localStorage.setItem(ACCESS_KEY, t);
  else localStorage.removeItem(ACCESS_KEY);
};
export const getAccessToken = () => accessToken;

const REFRESH_KEY = 'erp_refresh_token';
export const setRefreshToken = (t: string | null) => {
  if (t) localStorage.setItem(REFRESH_KEY, t);
  else localStorage.removeItem(REFRESH_KEY);
};
export const getRefreshToken = () => localStorage.getItem(REFRESH_KEY);

// When the app signs someone out without them asking, the reason is kept so the
// sign-in screen can say what happened. Without it a surprise sign-out leaves
// nothing to go on — the server's answer is gone by the time anyone looks.
const REASON_KEY = 'erp_session_end_reason';
export const getSessionEndReason = () => localStorage.getItem(REASON_KEY);
export const clearSessionEndReason = () => localStorage.removeItem(REASON_KEY);
function recordSessionEnd(why: string) {
  try { localStorage.setItem(REASON_KEY, `${new Date().toLocaleString('en-IN')} — ${why}`); } catch { /* storage blocked */ }
}

/** Expiry (ms since epoch) of any access token, or null if it cannot be read. */
function expiryOf(token: string | null): number | null {
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch { return null; }
}
const hasLife = (token: string | null) => {
  const exp = expiryOf(token);
  return exp !== null && exp > Date.now() + 15_000;
};

// Several windows can be open on the same login and they share these two
// storage keys. Without listening, each window kept its own stale copy of the
// token: they all went to refresh independently around the same moments, and a
// sign-out in one left the others looking signed in until their next failed
// request. Browsers fire this event in every OTHER window when storage
// changes, so it never loops back on the window that made the change.
window.addEventListener('storage', (e) => {
  if (e.key === ACCESS_KEY) {
    accessToken = e.newValue;                       // adopt the token another window obtained
    if (e.newValue) scheduleProactiveRefresh();
  } else if (e.key === REFRESH_KEY && e.newValue === null) {
    accessToken = null;                             // signed out (or session ended) elsewhere
    cancelProactiveRefresh();
    window.dispatchEvent(new Event('erp-session-ended'));
  }
});

/** Seconds-since-epoch the current access token expires at, or null if it
 *  cannot be read (missing, malformed — never worth failing over). */
function accessTokenExpiry(): number | null {
  if (!accessToken) return null;
  try {
    const payload = JSON.parse(atob(accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch { return null; }
}

/** True while the token still has enough life left to skip a refresh. */
export function accessTokenLooksValid(): boolean {
  const exp = accessTokenExpiry();
  return exp !== null && exp * 1000 > Date.now() + 15_000; // 15s safety margin
}

// Default timeout — 45s is long enough for Render free-tier cold start (~30s).
const DEFAULT_TIMEOUT_MS = 45_000;

function rawFetch(path: string, init: RequestInit, withAuth: boolean, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (withAuth && accessToken) headers.set('Authorization', `Bearer ${accessToken}`);

  // AbortController gives us a proper timeout instead of hanging forever.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  return fetch(`${BASE}${path}`, { ...init, headers, signal: ctrl.signal })
    .finally(() => clearTimeout(timer));
}

// Several requests can hit a 401 at once mid-scan; without this they would
// each fire their own refresh and the later ones would present a token the
// server has already rotated away, ending the session.
let refreshInFlight: Promise<boolean> | null = null;

async function tryRefresh(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async (): Promise<boolean> => {
    // Another window may have just refreshed. Its token is already in shared
    // storage, so use it rather than asking the server again.
    const shared = localStorage.getItem(ACCESS_KEY);
    if (shared && shared !== accessToken && hasLife(shared)) {
      accessToken = shared;
      return true;
    }

    let rt = getRefreshToken();
    if (!rt) return false;

    // Render's free tier sleeps, so the first call after an idle spell can come
    // back 502/503 while the service wakes. Give it a couple of tries before
    // concluding anything about the session.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await rawFetch('/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: rt }) }, false);

        if (res.ok) {
          const json = await res.json();
          setAccessToken(json.data.accessToken);
          setRefreshToken(json.data.refreshToken);
          return true;
        }

        // Only an explicit rejection means the session is genuinely over.
        // Treating any failure as "logged out" was ending scan sessions
        // whenever the backend hiccuped.
        if (res.status === 401 || res.status === 403) {
          // If another window has signed in again since this one read the
          // token, that newer login is the one to use — rejecting the old one
          // must not wipe it.
          const latest = getRefreshToken();
          if (latest && latest !== rt) { rt = latest; continue; }

          let serverSaid = '';
          try { serverSaid = (await res.clone().json())?.error?.message ?? ''; } catch { /* no body */ }
          recordSessionEnd(`the server rejected the saved login (${res.status}${serverSaid ? ': ' + serverSaid : ''})`);

          setAccessToken(null);
          setRefreshToken(null);
          // Tell the app the server itself ended the session, so it can go to
          // the sign-in screen cleanly instead of leaving pages half-broken.
          window.dispatchEvent(new Event('erp-session-ended'));
          return false;
        }

        // 5xx or anything else: server-side trouble, not an auth decision.
        await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
      } catch {
        // Network failure — keep the tokens; the user is offline, not signed out.
        await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
      }
    }
    return false;
  })();

  try { return await refreshInFlight; }
  finally { refreshInFlight = null; }
}

/**
 * Refreshes the access token shortly before it expires, while the app is open.
 *
 * Without this, every renewal happened reactively — a request would hit a 401
 * first, then wait for the refresh round-trip before retrying. That's the
 * visible stall this replaces: with a 12h access token there is ample time to
 * renew quietly in the background, so a request in progress almost never has
 * to wait on it.
 */
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
export function cancelProactiveRefresh(): void {
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
}
export function scheduleProactiveRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  const exp = (() => {
    if (!accessToken) return null;
    try {
      const payload = JSON.parse(atob(accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
    } catch { return null; }
  })();
  if (!exp) return;

  // Refresh at 80% of the remaining life, floored at 10s so a very short-lived
  // token (tests, misconfiguration) cannot spin the timer continuously.
  const delay = Math.max(10_000, (exp - Date.now()) * 0.8);
  refreshTimer = setTimeout(async () => {
    if (getRefreshToken()) {
      await tryRefresh();
      scheduleProactiveRefresh(); // chain: each refresh schedules the next
    }
  }, delay);
}

export async function api<T = unknown>(path: string, init: RequestInit = {}, withAuth = true, timeoutMs?: number): Promise<T> {
  let res: Response;
  try {
    res = await rawFetch(path, init, withAuth, timeoutMs);
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new NetworkError('Request timed out — the server may be starting up, please try again in a moment.');
    }
    // fetch() rejects with a TypeError when the request could not be sent.
    if (err instanceof TypeError) {
      // The same error comes from a phone without internet and from a server that is switched off
      // (Dec 2026: the host stopped the server and this screen blamed the shop's internet).
      throw new NetworkError(navigator.onLine
        ? 'The ERP server is not answering. If other websites open on this device, the problem is the server, not your internet.'
        : 'No internet — check your network and try again.');
    }
    throw err;
  }

  if (res.status === 401 && withAuth && (await tryRefresh())) {
    res = await rawFetch(path, init, withAuth, timeoutMs);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) {
    if (json?.error?.code === 'SETUP_NEEDED') window.dispatchEvent(new Event('erp-setup-needed'));
    throw new ApiError(json?.error?.message || res.statusText || 'Request failed', res.status, json?.error?.code);
  }
  return json.data as T;
}

/**
 * Wakes the Render server without waiting for it.
 *
 * The free tier sleeps after ~15 minutes idle and takes 20-40s to wake. On a
 * phone the app is opened and closed many times a day, so almost every open
 * used to land on a sleeping server. Firing this the moment the app opens or
 * comes back to the foreground means the server is usually awake by the time
 * the first real request (or the password) is sent. Throttled so switching
 * apps back and forth does not spam it.
 */
let lastWarm = 0;
export function warmUpServer(): void {
  if (Date.now() - lastWarm < 60_000) return;
  lastWarm = Date.now();
  fetch(`${BASE}/health`, { method: 'GET', cache: 'no-store' }).catch(() => { /* best effort */ });
}

/**
 * Called when the app returns to the foreground.
 *
 * Android freezes timers while an app is in the background, so the proactive
 * refresh timer cannot be trusted after a long break: the token may have
 * expired while the app slept. Renew now if it is gone or close to going, and
 * restart the timer from the real remaining life.
 */
export async function onAppResume(): Promise<void> {
  warmUpServer();
  if (!getRefreshToken()) return;
  const exp = accessTokenExpiry();
  if (exp === null || exp * 1000 < Date.now() + 60 * 60_000) await tryRefresh();
  scheduleProactiveRefresh();
}

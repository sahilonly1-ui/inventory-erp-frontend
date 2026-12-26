/**
 * A small key-value store on this device (IndexedDB), for large screen data that should show
 * at once on the next visit — on the web and in the app — while a fresh copy loads behind it.
 * localStorage is too small (about 5 MB) and slow for big lists; IndexedDB keeps objects as they
 * are. Every call fails quietly (private mode, storage full): the screen then just loads as before.
 */
const DB = 'erp-device-cache', STORE = 'kv';
let dbp: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}
export async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    const db = await open();
    return await new Promise<T | null>(res => {
      const q = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      q.onsuccess = () => res((q.result as T) ?? null);
      q.onerror = () => res(null);
    });
  } catch { return null; }
}
export async function cacheSet(key: string, value: unknown): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>(res => {
      const t = db.transaction(STORE, 'readwrite');
      t.objectStore(STORE).put(value, key);
      t.oncomplete = () => res(); t.onerror = () => res(); t.onabort = () => res();
    });
  } catch { /* ignore */ }
}
/** Everything this store holds is removed on sign-out (another person may sign in on this device). */
export async function cacheClear(): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>(res => { const t = db.transaction(STORE, 'readwrite'); t.objectStore(STORE).clear(); t.oncomplete = () => res(); t.onerror = () => res(); });
  } catch { /* ignore */ }
}

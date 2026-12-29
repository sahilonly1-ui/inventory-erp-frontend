import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { cacheGet, cacheSet } from '../lib/deviceCache';
import { useIsPhone, M, MCard, MPill, MEmpty, mInput } from '../mobile/ui';
import { ourPriceOf } from './ourPrice';
import AmazonOffers from './AmazonOffers';
import { FilterPill, FilterRow, SearchBox, TogglePill, ClearPill, FilterIcon, type FilterOption } from '../components/Filters';
import { addsModelNumber } from '../lib/titleMatch';

// ── Types (mirror /price-watch/items) ──────────────────────────────────────
type StoreKey = 'amazon' | 'flipkart' | 'reliance' | 'croma' | 'official';
const STORES: { key: StoreKey; label: string; color: string }[] = [
  { key: 'amazon', label: 'Amazon', color: '#ff9900' },
  { key: 'flipkart', label: 'Flipkart', color: '#2874f0' },
  { key: 'reliance', label: 'Reliance Digital', color: '#e42529' },
  { key: 'croma', label: 'Croma', color: '#12a29b' },
  { key: 'official', label: 'Brand site', color: '#475569' },
];
interface Offer { bank: string | null; cardType: string | null; offerType: string; mode: string | null; amount: number | null; percent: number | null; maxDiscount: number | null; minTxn: number | null; summary: string; evidence: string; value: number }
interface Snap { status: 'ok' | 'suspect' | 'unverified' | 'not_found' | 'not_listed' | 'blocked' | 'error'; price: number | null; mrp: number | null; inStock: boolean | null; title: string | null; offers: Offer[]; effectivePrice: number | null; bestOffer: string | null; priceText: string | null; notes: string | null; method: string | null; url: string; fetchedAt: string; stockVia?: StoreKey }
interface Link { url: string | null; lockedByUser: boolean; notListed: boolean; discoveredAt: string | null }
interface StoreState { link: Link | null; latest: Snap | null; lastGood: Snap | null }
interface Item { id: string; productId: string | null; name: string; brand: string | null; variant: string | null; source: 'auto' | 'manual'; active: boolean; priority: boolean; lastRefreshedAt: string | null; ean: string | null; ourPrice: number | null; specPrice: number | null; category: string | null; stock: number; colours?: number; requested: boolean; stores: Record<StoreKey, StoreState>;
  /** What itecharena.com shows now (lowest price of the linked colours), null when not on the website. */
  website?: { price: number | null; maxPrice: number | null; compareAt: number | null; linked: number; inStock: boolean; active: boolean; websiteUrl: string | null; adminUrl: string | null } | null }
interface Status { offersToOk?: number; lastAgentRun: string | null; requested: number; instantRun?: boolean; localOnline?: boolean; localSeen?: string | null; notWatchedBrands?: { brand: string; products: number }[]; notWatchedCategories?: { category: string; products: number; examples: string[] }[] }
interface RunStatus { configured: boolean; error?: string; run?: { number: number; status: string; conclusion: string | null; startedAt: string; updatedAt: string; url: string } | null }
interface Settings { autoSyncInStock: boolean; autoSyncCategories: string[]; autoSyncBrands: string[]; includeOutOfStock: boolean; recentDays?: number; options?: { brands: string[]; categories: string[] }; defaultIntervalMins: number; priorityIntervalMins: number; stores: StoreKey[]; batchSize: number }

// ── Helpers ─────────────────────────────────────────────────────────────────
const inr = (n: number | null | undefined) => (n == null ? '—' : '₹' + Math.round(n).toLocaleString('en-IN'));
function ago(s: string | null | undefined): string {
  if (!s) return 'never';
  const m = Math.round((Date.now() - new Date(s).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
const fmtStamp = (s: string) => new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

/** What a store cell should show: the latest result if usable, else the last good one. */
function view(st: StoreState | undefined) {
  if (!st) return { kind: 'none' as const };
  const l = st.latest;
  if (l && (l.status === 'ok' || l.status === 'suspect')) return { kind: 'price' as const, snap: l, stale: false };
  // Not sold there / no price on the page now: never show an older price.
  if (l?.status === 'not_listed' || (!l && st.link?.notListed)) return { kind: 'notListed' as const };
  if (l?.status === 'not_found' || l?.status === 'unverified') return { kind: 'failed' as const, snap: l };
  // Only a temporary failure (blocked / error) falls back to the last good price.
  if (st.lastGood) return { kind: 'price' as const, snap: st.lastGood, stale: true, latest: l };
  if (l) return { kind: 'failed' as const, snap: l };
  return { kind: 'none' as const };
}
/** Why a store reading may be another product, or null: the page title names another model of the
 *  line ("Tune Buds 2" for our "Tune Buds"), or the scraper flagged the link. */
function titleDoubt(it: Item, v: ReturnType<typeof view>): string | null {
  if (v.kind !== 'price') return null;
  const s = v.snap;
  if (s.status === 'suspect' && /title doesn't match/i.test(s.notes ?? '')) return s.notes;
  if (addsModelNumber(it.name, s.title)) return `Page title "${s.title}" looks like another model than "${it.name}". Check the link (Re-find pages or Set URL).`;
  return null;
}
const doubtStores = (it: Item) => STORES.filter(s => !!titleDoubt(it, view(it.stores[s.key])));
// Only a verified, in-stock, current price of the right product can be the "best deal".
const trusted = (v: ReturnType<typeof view>, it?: Item) => v.kind === 'price' && v.snap.status === 'ok' && !v.stale && v.snap.inStock !== false && !(it && titleDoubt(it, v));

function lowest(it: Item) {
  let best: { store: StoreKey; price: number; eff: number } | null = null;
  for (const s of STORES) {
    const v = view(it.stores[s.key]);
    if (!trusted(v, it) || v.kind !== 'price' || v.snap.price == null) continue;
    const eff = v.snap.effectivePrice ?? v.snap.price;
    if (!best || eff < best.eff) best = { store: s.key, price: v.snap.price, eff };
  }
  return best;
}

/** Our own selling price (not MRP) below the cheapest store's listed price: we may be selling too cheap. */
function underpriced(it: Item) {
  const our = ourPriceOf(it);
  if (!our.value || our.isMrp) return null;
  let low: { store: StoreKey; price: number } | null = null;
  for (const s of STORES) {
    const v = view(it.stores[s.key]);
    if (!trusted(v, it) || v.kind !== 'price' || v.snap.price == null) continue;
    if (!low || v.snap.price < low.price) low = { store: s.key, price: v.snap.price };
  }
  if (!low || our.value >= low.price) return null;
  return { ...low, gap: low.price - our.value };
}

const btn = (primary = false): React.CSSProperties => ({
  height: 38, padding: '0 14px', borderRadius: 9, fontSize: 13, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
  border: primary ? 'none' : `1px solid ${M.color.line}`, background: primary ? M.color.brand : '#fff', color: primary ? '#fff' : M.color.ink,
});

// Last list seen: opening the tab again shows it at once while a fresh copy loads behind it.
// Kept in memory for this session and on the device (IndexedDB) for the next visit, so the
// screen paints instantly on the web and in the app instead of waiting for the server.
let memo: { items: Item[]; status: Status; run: RunStatus | null; version?: string | null } | null = null;
const DEVICE_KEY = (uid: string) => `market-prices:${uid}`;
interface ListAnswer { items?: Item[]; changed?: Item[]; order?: string[]; version?: string | null; status: Status; builtAt?: string }
/** The list this screen has, with the changed products put in. Null when a product is missing. */
function merge(have: Item[], d: ListAnswer): Item[] | null {
  const by = new Map(have.map(i => [i.id, i]));
  for (const i of d.changed ?? []) by.set(i.id, i);
  if (!d.order) return have.map(i => by.get(i.id)!);
  const out = d.order.map(id => by.get(id));
  return out.every(Boolean) ? out as Item[] : null;
}

// ── Page ────────────────────────────────────────────────────────────────────
export default function MarketPrices() {
  const { user } = useAuth();
  const isAdmin = (user?.permissions ?? []).includes('*');
  const isPhone = useIsPhone();
  const [items, setItems] = useState<Item[]>(() => memo?.items ?? []);
  const [status, setStatus] = useState<Status | null>(() => memo?.status ?? null);
  const [loading, setLoading] = useState(() => !memo);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'stock' | 'nostock' | 'starred' | 'custom' | 'paused' | 'check'>('all');
  // Only what is on itecharena.com — to compare the website's prices with every store.
  const [onWebsite, setOnWebsite] = useState(false);
  // Price drops live on their own page: Analytics → Price Drops.
  const [params, setParams] = useSearchParams();
  const [cat, setCat] = useState('Smartphone');
  const [onlyCheap, setOnlyCheap] = useState(false);
  const [brand, setBrand] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  // Opened from Price Drops (?open=<item>): show that product expanded in its own category.
  useEffect(() => {
    const id = params.get('open');
    if (!id || !items.length) return;
    const it = items.find(x => x.id === id);
    setQ(''); setFilter('all'); setOnWebsite(false); setOnlyCheap(false);
    setCat(it?.category ?? ''); setBrand(it?.brand ?? '');
    setOpen(id);
    setParams({}, { replace: true });
    setTimeout(() => document.getElementById(`mp-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
  }, [items, params, setParams]);
  const [showAdd, setShowAdd] = useState(false);
  const [showOffers, setShowOffers] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [run, setRun] = useState<RunStatus | null>(() => memo?.run ?? null);
  const running = !!run?.run && run.run.status !== 'completed';
  const busy = (status?.requested ?? 0) + (running ? 1 : 0);

  const uid = user?.id ?? '';
  const recheck = useRef<ReturnType<typeof setTimeout> | null>(null);
  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    // The scraper's status comes from GitHub: shown when it arrives, never holding up the list.
    api<RunStatus>('/price-watch/run-status').then(r => { setRun(r); if (memo) memo.run = r; }).catch(() => undefined);
    try {
      // Says which build of the list it has: the server then sends only the products that changed.
      const had = memo;
      let d = await api<ListAnswer>(`/price-watch/items${had?.version ? `?since=${encodeURIComponent(had.version)}` : ''}`);
      let next = d.items ?? merge(had?.items ?? [], d);
      if (!next) { d = await api<ListAnswer>('/price-watch/items'); next = d.items ?? []; }   // can't be put together: ask for all
      if (!d.changed || d.changed.length || d.order) setItems(next);
      setStatus(d.status); setErr('');
      memo = { items: next, status: d.status, run: memo?.run ?? null, version: d.version };
      if (uid && (!d.changed || d.changed.length || d.order)) cacheSet(DEVICE_KEY(uid), { items: next, status: d.status, version: d.version, at: Date.now() });
      // The server answered with an older copy while it makes a new one: ask again shortly.
      const age = d.builtAt ? Date.now() - new Date(d.builtAt).getTime() : 0;
      if (recheck.current) clearTimeout(recheck.current);
      if (age > 60_000) recheck.current = setTimeout(() => { if (!document.hidden) load(true); }, 8000);
    } catch (e: any) { if (!silent) setErr(e?.message || 'Could not load'); }
    finally { setLoading(false); }
  }, [uid]);

  useEffect(() => {
    if (!isAdmin) return;
    let gone = false;
    (async () => {
      // Nothing in memory yet (first open since the app started): paint the device copy at once.
      if (!memo && uid) {
        const saved = await cacheGet<{ items: Item[]; status: Status; version?: string | null }>(DEVICE_KEY(uid));
        if (!gone && saved?.items?.length && !memo) {
          setItems(saved.items); setStatus(saved.status); setLoading(false);
          memo = { items: saved.items, status: saved.status, run: null, version: saved.version };
        }
      }
      if (!gone) load(!!memo);
    })();
    return () => { gone = true; if (recheck.current) clearTimeout(recheck.current); };
  }, [isAdmin, load, uid]);

  // The agent saves in another tab — poll so results appear here as they land.
  const busyRef = useRef(busy); busyRef.current = busy;
  useEffect(() => {
    if (!isAdmin) return;
    let t: ReturnType<typeof setTimeout>;
    // Not while the tab is in the background; every 15 s while a check runs, else every minute.
    const loop = () => { t = setTimeout(async () => { if (!document.hidden) await load(true); loop(); }, busyRef.current ? 15000 : 60000); };
    loop();
    return () => clearTimeout(t);
  }, [isAdmin, load]);

  const act = async (path: string, init: RequestInit = { method: 'POST', body: '{}' }) => {
    try { await api(path, init); await load(true); } catch (e: any) { alert(e?.message || 'Failed'); }
  };

  // Add categories to the auto-sync list (keeps the rest of the settings as saved).
  const watchCats = async (names: string[]) => {
    try {
      const cur = await api<Settings>('/price-watch/settings');
      const have = new Set(cur.autoSyncCategories.map(c => c.toLowerCase()));
      const next = [...cur.autoSyncCategories, ...names.filter(n => !have.has(n.toLowerCase()))];
      await act('/price-watch/settings', { method: 'PUT', body: JSON.stringify({ autoSyncCategories: next }) });
    } catch (e: any) { alert(e?.message || 'Failed'); }
  };

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return items.filter(i => {
      if (filter === 'paused' ? i.active : !i.active) return false;
      if (filter === 'stock' && i.stock <= 0) return false;
      if (filter === 'nostock' && (!i.productId || i.stock > 0)) return false;
      if (filter === 'starred' && !i.priority) return false;
      if (filter === 'custom' && i.productId) return false;
      if (filter === 'check' && !doubtStores(i).length) return false;
      if (cat && (i.category ?? 'Not stocked') !== cat) return false;
      if (onlyCheap && !underpriced(i)) return false;
      if (onWebsite && !i.website) return false;
      if (brand && (i.brand ?? '').toLowerCase() !== brand.toLowerCase()) return false;
      return !t || `${i.name} ${i.brand ?? ''} ${i.ean ?? ''} ${i.category ?? ''}`.toLowerCase().includes(t);
    })
    // Brand A→Z, then our price low → high (no price last), then name.
    .sort((a, b) => (a.brand ?? '').localeCompare(b.brand ?? '')
      || (ourPriceOf(a).value ?? Infinity) - (ourPriceOf(b).value ?? Infinity)
      || a.name.localeCompare(b.name));
  }, [items, q, filter, cat, brand, onlyCheap, onWebsite]);
  // Default "Smartphone" only when that category exists.
  useEffect(() => { if (cat === 'Smartphone' && items.length && !items.some(i => i.category === 'Smartphone')) setCat(''); }, [items, cat]);
  const checkCount = useMemo(() => items.filter(i => i.active && (!cat || (i.category ?? 'Not stocked') === cat) && doubtStores(i).length).length, [items, cat]);
  const cheapCount = useMemo(() => items.filter(i => i.active && (!cat || (i.category ?? 'Not stocked') === cat) && underpriced(i)).length, [items, cat]);

  // Dropdown options come from what is actually being watched.
  // Categories follow the chosen brand, and brands the chosen category; what is picked stays listed.
  const catOptions = useMemo(() => [...new Set(items.filter(i => !brand || (i.brand ?? '').toLowerCase() === brand.toLowerCase() || (i.category ?? 'Not stocked') === cat).map(i => i.category ?? 'Not stocked'))].sort(), [items, brand, cat]);
  // Brands follow the chosen category: with "Smartphone" picked, only phone brands are listed.
  const brandOptions = useMemo(() => {
    const m = new Map<string, string>();
    items.forEach(i => { if (i.brand && (!cat || (i.category ?? 'Not stocked') === cat)) m.set(i.brand.toLowerCase(), i.brand); });
    return [...m.values()].sort((a, b) => a.localeCompare(b));
  }, [items, cat]);
  // A brand picked earlier that the new category doesn't have is cleared.
  useEffect(() => { if (brand && items.length && !brandOptions.some(b => b.toLowerCase() === brand.toLowerCase())) setBrand(''); }, [brandOptions, brand, items.length]);
  const checkable = shown.filter(i => i.active);
  // Consecutive runs of the same brand (the list is already sorted by brand).
  const brandGroups = useMemo(() => {
    const out: { brand: string; items: Item[] }[] = [];
    for (const it of shown) {
      const b = it.brand || 'No brand';
      const last = out[out.length - 1];
      if (last && last.brand.toLowerCase() === b.toLowerCase()) last.items.push(it); else out.push({ brand: b, items: [it] });
    }
    return out;
  }, [shown]);

  const [notice, setNotice] = useState('');
  /** Refresh prices for exactly the products on screen (or one product). */
  const refresh = async (ids: string[], replace: boolean) => {
    if (!ids.length) return;
    try {
      const r = await api<{ queued: number; dispatched: boolean; via?: string }>('/price-watch/agent/request', { method: 'POST', body: JSON.stringify({ ids, replace }) });
      const mins = Math.max(2, Math.ceil(r.queued / 12) + 1);
      const secs = Math.max(15, r.queued * 8);
      setNotice(r.via === 'local'
        ? `Refreshing ${r.queued} product(s) on the showroom PC — prices update here in about ${secs < 90 ? `${secs} seconds` : `${Math.ceil(secs / 60)} minutes`}.`
        : r.dispatched
        ? `Refreshing ${r.queued} product(s) in the cloud (showroom PC scraper is offline) — prices update in about ${mins} minutes.`
        : `${r.queued} product(s) queued for the next automatic run. To refresh instantly from here, the GitHub token still needs to be added on Render (GITHUB_DISPATCH_TOKEN).`);
      await load(true);
    } catch (e: any) { alert(e?.message || 'Could not start the refresh'); }
  };
  const runCheck = () => refresh(checkable.map(i => i.id), true);


  if (!isAdmin) return <MEmpty icon="🔒" title="Admins only" hint="Market prices are visible to administrators only." />;

  return (
    <div style={{ padding: isPhone ? 12 : '20px 24px', maxWidth: 1500, margin: '0 auto' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: isPhone ? 10 : 14 }}>
        <div className="dup-title" style={{ flex: '1 1 260px' }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: M.color.ink }}>Market Prices</div>
          <div style={{ fontSize: 13, color: M.color.muted, marginTop: 2 }}>
            Live prices & bank offers on Amazon, Flipkart, Reliance Digital, Croma and brand sites
          </div>
        </div>
        <div style={isPhone ? { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 8, width: '100%' } : { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {running && <span style={isPhone ? { gridColumn: '1 / -1' } : undefined}><MPill tone="brand">⟳ Scraper running…</MPill></span>}
          <button style={btn()} disabled={!checkable.length} title="Check prices for the products currently shown"
            onClick={runCheck}>⟳ Refresh prices{checkable.length ? ` (${checkable.length})` : ''}</button>
          <button style={btn()} title="Bank and card offers on Amazon, worked out on every Amazon price" onClick={() => setShowOffers(true)}>🏦 Amazon offers{status?.offersToOk ? ` (${status.offersToOk} to OK)` : ''}</button>
          <button style={btn()} onClick={() => setShowSettings(true)}>⚙ Settings</button>
          <button style={btn(true)} onClick={() => setShowAdd(true)}>+ Add product</button>
        </div>
      </div>

      {status && (
        <div style={{ fontSize: 12.5, color: M.color.muted, marginBottom: 12 }}>
          {status.lastAgentRun
            ? <>Last price update: <b>{ago(status.lastAgentRun)}</b> ({fmtStamp(status.lastAgentRun)}) · automatic 5× a day, Amazon 6×</>
            : <>No prices collected yet — the scraper runs automatically 5× a day, or press “Refresh prices”.</>}
          {run?.run && <> · Scraper run #{run.run.number}: <b style={{ color: running ? M.color.brand : run.run.conclusion === 'success' ? M.color.good : M.color.bad }}>
            {running ? `running (started ${ago(run.run.startedAt)})` : run.run.conclusion === 'success' ? `finished ${ago(run.run.updatedAt)}` : `${run.run.conclusion || run.run.status} ${ago(run.run.updatedAt)}`}</b>
            {' '}<a href={run.run.url} target="_blank" rel="noreferrer" style={{ color: M.color.brand }}>details ↗</a></>}
          {run && !run.configured && <> · <span style={{ color: M.color.warn }}>instant refresh not set up</span></>}
          {status.localOnline !== undefined && <> · Showroom PC scraper: {status.localOnline
            ? <b style={{ color: M.color.good }}>● online</b>
            : <span style={{ color: M.color.faint }}>○ offline{status.localSeen ? ` (last seen ${ago(status.localSeen)})` : ''}</span>}</>}
        </div>
      )}
      {notice && <div style={{ padding: '10px 14px', borderRadius: 10, background: M.color.brandBg, border: '1px solid #bfdbfe', color: '#1e40af', fontSize: 13, marginBottom: 12, display: 'flex', gap: 10, alignItems: 'flex-start' }}>
        <span style={{ flex: 1 }}>{notice}</span>
        <button onClick={() => setNotice('')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#1e40af', fontSize: 16 }}>×</button>
      </div>}
      {err && <Banner tone="bad">{err}</Banner>}
      {(cheapCount > 0 || onlyCheap) && (
        <div style={{ padding: '10px 14px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: 13, fontWeight: 700, marginBottom: 12, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1 }}>⚠ {cheapCount} product{cheapCount === 1 ? ' is' : 's are'} priced below every website{cat ? ` in ${cat}` : ''} — you may be selling too cheap. Check and raise our price.</span>
          <button onClick={() => setOnlyCheap(v => !v)} style={{ ...btn(), height: 30, borderColor: '#fca5a5', background: onlyCheap ? '#dc2626' : '#fff', color: onlyCheap ? '#fff' : '#991b1b' }}>
            {onlyCheap ? 'Show all' : 'Show only these'}
          </button>
        </div>
      )}
      {/* A brand left off the brand list in Settings is simply absent from this page —
          say so, with how many in-stock products it has, instead of letting it look as if
          those phones were not in stock. */}
      {!!status?.notWatchedBrands?.length && (
        <Banner tone="warn">
          <b>In stock but not watched here:</b>{' '}
          {status.notWatchedBrands.map(b => `${b.brand} (${b.products})`).join(', ')}.
          {' '}The brand list in Settings leaves these out.
          <button style={{ ...btn(true), height: 30, marginLeft: 10 }}
            onClick={() => act('/price-watch/settings', { method: 'PUT', body: JSON.stringify({ autoSyncBrands: [] }) })}>
            Watch all brands
          </button>
        </Banner>
      )}

      {/* A category left off the category list in Settings (Air Purifier, Trimmer …) is just as
          absent: name it, with its in-stock products, and add it in one tap. */}
      {!!status?.notWatchedCategories?.length && (
        <Banner tone="warn">
          <b>In stock but not on this page</b> (category not watched in Settings):
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
            {status.notWatchedCategories.map(c => (
              <button key={c.category} title={`${c.examples.join('\n')}${c.products > c.examples.length ? '\n…' : ''}\n\nTap to watch this category`}
                disabled={c.category === 'No category'}
                onClick={() => watchCats([c.category])}
                style={{ ...btn(), height: 30, borderColor: '#fcd34d', background: '#fff', color: '#92400e', fontWeight: 700 }}>
                {c.category === 'No category' ? `No category (${c.products})` : `+ ${c.category} (${c.products})`}
              </button>
            ))}
            {status.notWatchedCategories.filter(c => c.category !== 'No category').length > 1 && (
              <button style={{ ...btn(true), height: 30 }} onClick={() => watchCats(status.notWatchedCategories!.map(c => c.category).filter(c => c !== 'No category'))}>Watch all</button>
            )}
          </div>
        </Banner>
      )}

      {/* Filters */}
      <div className="filter-bar">
        <SearchBox value={q} onChange={setQ} placeholder="Search product, brand, EAN…" />
        <FilterRow>
          <FilterPill label="Category" value={cat} icon={FilterIcon.category} onChange={setCat} options={[['', 'All Categories'], ...catOptions.map(c => [c, c] as FilterOption)]} />
          <FilterPill label="Brand" value={brand} icon={FilterIcon.brand} onChange={setBrand} options={[['', 'All Brands'], ...brandOptions.map(b => [b, b] as FilterOption)]} />
          <FilterPill label="Show" value={filter === 'check' ? 'all' : filter} defaultValue="all" icon={FilterIcon.show} onChange={v => setFilter(v as typeof filter)}
            options={[['all', 'All products'], ['stock', 'In stock'], ['nostock', 'No stock'], ['starred', '★ Starred'], ['custom', 'Not stocked'], ['paused', 'Paused']]} />
          <TogglePill on={onWebsite} tone="green" onClick={() => setOnWebsite(v => !v)} title="Only products on itecharena.com — compare the website's price with every store">
            🛒 On itecharena.com{onWebsite ? ' ✓' : ''} ({items.filter(i => i.website).length})</TogglePill>
          <TogglePill on={filter === 'check'} tone="amber" onClick={() => setFilter(f => (f === 'check' ? 'all' : 'check'))} title="Products where a store page may be another model (e.g. Tune Buds 2 for Tune Buds) — check and fix these links">
            ⚠ Check links ({checkCount})</TogglePill>
          {(cat || brand || q || filter !== 'all' || onWebsite) && <ClearPill onClick={() => { setCat(''); setBrand(''); setQ(''); setFilter('all'); setOnWebsite(false); }} />}
        </FilterRow>
      </div>

      {!loading && items.length > 0 && (
        <div style={{ fontSize: 12.5, color: M.color.muted, margin: '-4px 0 10px' }}>
          Showing {shown.length} of {items.length} products
          {checkable.length > 0 && <> · “Refresh prices” refreshes these {checkable.length}</>}
        </div>
      )}

      {loading ? <MEmpty icon="⏳" title="Loading…" /> : !shown.length ? (
        <MEmpty icon="🏷️" title={items.length ? 'Nothing matches' : 'No products being watched yet'}
          hint={items.length ? undefined : 'In-stock products are added automatically within the hour — or add one now.'} />
      ) : isPhone ? (
        <div style={{ display: 'grid', gap: M.gap }}>
          {brandGroups.map(g => [
            <div key={`b-${g.brand}`} style={{ background: '#1e293b', color: '#fff', fontWeight: 800, fontSize: 15, padding: '9px 14px', borderRadius: 10, marginTop: 6 }}>
              {g.brand} <span style={{ fontWeight: 500, fontSize: 12, color: '#cbd5e1', marginLeft: 6 }}>{g.items.length}</span>
            </div>,
            ...g.items.map(it => <ItemCard key={it.id} it={it} open={open === it.id} onToggle={() => setOpen(open === it.id ? null : it.id)} act={act} />),
          ])}
        </div>
      ) : (
        <div style={{ background: '#fff', border: `1px solid ${M.color.line}`, borderRadius: 12, overflow: 'auto', maxHeight: 'calc(100vh / var(--fit-z, 1) - 210px)' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 1220 }}>
            <thead>
              <tr style={{ background: '#f8fafc' }}>
                {['Product', 'Our price', 'iTechArena.com', ...STORES.map(s => s.label), 'Best deal', ''].map(h => (
                  <th key={h} style={{ position: 'sticky', top: 0, zIndex: 2, background: '#f8fafc', boxShadow: `inset 0 -1px 0 ${M.color.line}`, padding: '10px 12px', textAlign: 'left', fontSize: 11, fontWeight: 700, color: M.color.muted, textTransform: 'uppercase', letterSpacing: '.04em', borderBottom: `1px solid ${M.color.line}`, whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {brandGroups.map(g => [
                <tr key={`b-${g.brand}`}>
                  <td colSpan={STORES.length + 5} style={{ background: '#1e293b', color: '#fff', fontWeight: 800, fontSize: 14.5, padding: '9px 14px', borderTop: '6px solid #fff' }}>
                    {g.brand} <span style={{ fontWeight: 500, fontSize: 12, color: '#cbd5e1', marginLeft: 6 }}>{g.items.length}</span>
                  </td>
                </tr>,
                ...g.items.map(it => <ItemRow key={it.id} it={it} open={open === it.id} onToggle={() => setOpen(open === it.id ? null : it.id)} act={act} />),
              ])}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ fontSize: 11.5, color: M.color.faint, marginTop: 12, lineHeight: 1.6 }}>
        Prices are read from the live store pages by the price scraper (Amazon: from Amazon’s own API, with offers from the banks’ websites; they can exclude some products and cards), then sanity-checked before they are shown. Green price under each store = best <b>full-swipe bank-card discount</b> (wallet cashback like Amazon Pay ICICI only when no bank discount is shown). <b style={{ color: M.color.good }}>Green</b> = cheapest verified.
        <span style={{ color: M.color.warn }}> ⚠</span> = check it (possible wrong variant or unusual price). Effective price = price minus the best full-swipe (non-EMI) bank discount/cashback.
        Offers can depend on card type, EMI tenure and cart value — confirm on the store before quoting a customer.
      </div>

      {showAdd && <AddDialog onClose={() => setShowAdd(false)} onAdded={() => { setShowAdd(false); load(true); }} />}
      {showOffers && <AmazonOffers onClose={() => setShowOffers(false)} onChanged={() => load(true)} />}
      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} onSaved={() => { setShowSettings(false); load(true); }} />}
    </div>
  );
}

function Banner({ tone, children }: { tone: 'warn' | 'bad'; children: React.ReactNode }) {
  const c = tone === 'bad' ? { bg: M.color.badBg, bd: '#fecaca', fg: M.color.bad } : { bg: M.color.warnBg, bd: '#fde68a', fg: '#92400e' };
  return <div style={{ padding: '10px 14px', borderRadius: 10, background: c.bg, border: `1px solid ${c.bd}`, color: c.fg, fontSize: 13, marginBottom: 12, lineHeight: 1.5 }}>{children}</div>;
}

// ── Cells ──────────────────────────────────────────────────────────────────
function PriceCell({ st, cheapest, running, it }: { st: StoreState; cheapest: boolean; running: boolean; it?: Item }) {
  const v = view(st);
  const doubt = it ? titleDoubt(it, v) : null;
  if (v.kind === 'none') return <span style={{ color: M.color.faint, fontSize: 12 }}>{running ? 'Queued' : '—'}</span>;
  if (v.kind === 'notListed') return <span style={{ color: M.color.faint, fontSize: 12 }}>Not listed</span>;
  if (v.kind === 'failed') return <span style={{ color: v.snap.inStock === false ? M.color.faint : M.color.warn, fontSize: 12 }} title={v.snap.notes ?? ''}>{v.snap.inStock === false ? 'Out of stock' : v.snap.status === 'blocked' ? 'Blocked' : v.snap.status === 'not_found' ? 'No price' : v.snap.status === 'unverified' ? 'Unverified' : 'Error'}</span>;
  const s = v.snap;
  const warn = s.status === 'suspect' || v.stale;
  return (
    <div style={{ lineHeight: 1.35, opacity: v.stale ? 0.7 : 1, ...(doubt ? { background: '#fffbeb', outline: '2px solid #fcd34d', borderRadius: 8, padding: '4px 6px', margin: '-4px -6px' } : {}) }}
      title={[doubt, s.notes, v.stale ? `Latest attempt: ${v.latest?.status} — showing result from ${ago(s.fetchedAt)}` : ''].filter(Boolean).join('\n')}>
      {doubt && <div style={{ fontSize: 10.5, fontWeight: 800, color: '#b45309', whiteSpace: 'normal', maxWidth: 170 }}>⚠ Different model? {s.title ? `"${String(s.title).slice(0, 40)}${String(s.title).length > 40 ? '…' : ''}"` : ''}</div>}
      <div style={{ fontWeight: 800, fontSize: 14.5, color: cheapest ? M.color.good : s.inStock === false ? M.color.faint : M.color.ink }}>
        {inr(s.price)}{warn && <span style={{ color: M.color.warn, fontSize: 12 }}> ⚠</span>}
        {s.inStock === false && <span style={{ fontSize: 10.5, color: M.color.bad, fontWeight: 700 }}> OOS</span>}
      </div>
      {s.stockVia && <div style={{ fontSize: 10.5, color: M.color.muted }}>sold via {STORES.find(x => x.key === s.stockVia)?.label}</div>}
      {s.mrp && s.mrp > (s.price ?? 0) && <div style={{ fontSize: 11, color: M.color.faint, textDecoration: 'line-through' }}>{inr(s.mrp)}</div>}
      {s.effectivePrice != null && (
        <div title={`Best bank / payment offer: ${s.bestOffer}${/ · EMI$/.test(s.bestOffer ?? '') ? ' (only on EMI — no full-payment offer on this page)' : ''}\nOpen the row for every offer.`}>
          <div style={{ fontSize: 11.5, color: M.color.good, fontWeight: 700 }}>{inr(s.effectivePrice)} <span style={{ fontWeight: 500, fontSize: 10.5 }}>with offer</span></div>
          <div style={{ fontSize: 10.5, color: M.color.muted, maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{offerLabel(s.bestOffer)}</div>
        </div>
      )}
      <div style={{ fontSize: 10.5, color: M.color.faint }}>{s.offers.length ? `${s.offers.length} offer${s.offers.length > 1 ? 's' : ''} · ` : ''}{ago(s.fetchedAt)}</div>
    </div>
  );
}

type Act = (path: string, init?: RequestInit) => Promise<void>;

function ItemTitle({ it }: { it: Item }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontWeight: 700, color: M.color.ink, display: 'flex', gap: 6, alignItems: 'center' }}>
        {it.priority && <span style={{ color: '#f59e0b' }}>★</span>}
        <span>{it.name}</span>
        {it.requested && <span title="Waiting for the next agent run" style={{ fontSize: 11, color: M.color.brand }}>⏳</span>}
      </div>
      <div style={{ fontSize: 11.5, color: M.color.faint, marginTop: 2 }}>
        {[it.variant, it.category, (it.colours ?? 0) > 1 ? `${it.colours} colours` : null].filter(Boolean).join(' · ')}
        {!it.productId && <span style={{ color: '#7c3aed', fontWeight: 600 }}> · not stocked</span>}
      </div>
    </div>
  );
}

function RowRefresh({ it, act }: { it: Item; act: Act }) {
  return (
    <button title={it.requested ? 'Refreshing — prices update in a minute or two' : 'Refresh this product on all sites now'}
      disabled={it.requested}
      style={{ ...btn(), height: 32, padding: '0 10px', opacity: it.requested ? 0.6 : 1 }}
      onClick={() => checkNow(it.id, act)}>{it.requested ? '⏳' : '⟳'}</button>
  );
}

function ItemRow({ it, open, onToggle, act }: { it: Item; open: boolean; onToggle: () => void; act: Act }) {
  const low = lowest(it);
  const doubts = doubtStores(it);
  const our = ourPriceOf(it);
  const td: React.CSSProperties = { padding: '11px 12px', verticalAlign: 'top', borderBottom: open ? 'none' : '1px solid #f1f5f9' };
  return (
    <>
      <tr id={`mp-${it.id}`} onClick={onToggle} style={{ cursor: 'pointer', background: open ? '#f8fafc' : undefined, boxShadow: doubts.length ? 'inset 4px 0 0 #f59e0b' : undefined }}>
        <td style={{ ...td, maxWidth: 280 }}><ItemTitle it={it} />
          {doubts.length > 0 && <div style={{ fontSize: 11, fontWeight: 700, color: '#b45309', marginTop: 3 }} title="A store page may be another model — open the row and fix the link">⚠ Check {doubts.map(d => d.label).join(', ')} link</div>}
        </td>
        <td style={{ ...td, whiteSpace: 'nowrap' }}>
          <OurPrice it={it} act={act} />
          {it.productId && (it.stock > 0
            ? <div style={{ fontSize: 11, color: M.color.good, fontWeight: 700 }}>Stock {it.stock}</div>
            : <div style={{ fontSize: 11, color: M.color.bad, fontWeight: 700 }} title="No stock with us — check where it can be bought">No stock</div>)}
        </td>
        <td style={{ ...td, whiteSpace: 'nowrap', background: open ? undefined : '#f7fdf9' }} onClick={e => e.stopPropagation()}><WebsiteCell it={it} low={low} /></td>
        {STORES.map(s => <td key={s.key} style={{ ...td, whiteSpace: 'nowrap' }}><PriceCell st={it.stores[s.key]} cheapest={low?.store === s.key} running={it.requested} it={it} /></td>)}
        <td style={{ ...td, whiteSpace: 'nowrap' }}>
          {low ? (
            <>
              <div style={{ fontWeight: 800, color: M.color.good }}>{inr(low.eff)}</div>
              <div style={{ fontSize: 11, color: M.color.muted }}>{STORES.find(s => s.key === low.store)?.label}</div>
              {our.value ? <Diff ours={our.value} market={low.eff} isMrp={our.isMrp} /> : null}
            </>
          ) : <span style={{ color: M.color.faint }}>—</span>}
        </td>
        <td style={{ ...td, whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
          <RowRefresh it={it} act={act} />
        </td>
      </tr>
      {open && (
        <tr><td colSpan={STORES.length + 5} style={{ padding: '4px 12px 16px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}><Detail it={it} act={act} /></td></tr>
      )}
    </>
  );
}

/** The price on itecharena.com now, compared with the cheapest verified store. */
function WebsiteCell({ it, low }: { it: Item; low: ReturnType<typeof lowest> }) {
  const w = it.website;
  if (!w) return <span style={{ color: M.color.faint, fontSize: 12 }}>Not on website</span>;
  const gap = w.price != null && low ? w.price - low.price : null;
  const store = low ? STORES.find(s => s.key === low.store)?.label : '';
  return (
    <div style={{ lineHeight: 1.35 }}>
      <div style={{ fontWeight: 800, fontSize: 14.5, color: w.inStock ? M.color.ink : M.color.faint }}>
        {w.price != null ? inr(w.price) : '—'}{w.maxPrice != null && w.price != null && w.maxPrice > w.price && <span style={{ fontSize: 11, fontWeight: 600, color: M.color.muted }}>–{inr(w.maxPrice).slice(1)}</span>}
        {!w.inStock && <span style={{ fontSize: 10.5, color: M.color.bad, fontWeight: 700 }}> OOS</span>}
        {!w.active && <span style={{ fontSize: 10.5, color: M.color.warn, fontWeight: 700 }}> draft</span>}
      </div>
      {w.compareAt != null && w.price != null && w.compareAt > w.price && <div style={{ fontSize: 11, color: M.color.faint, textDecoration: 'line-through' }}>{inr(w.compareAt)}</div>}
      {gap != null && <div className="dw-plain" style={{ fontSize: 11, fontWeight: 700 }}>
        {Math.abs(gap) < 1 ? <span style={{ color: M.color.muted }}>same as {store}</span>
          : gap > 0 ? <span className="chg-down">₹{Math.round(gap).toLocaleString('en-IN')} above {store}</span>
          : <span className="chg-up">₹{Math.round(-gap).toLocaleString('en-IN')} below {store}</span>}
      </div>}
      <div style={{ fontSize: 10.5, display: 'flex', gap: 8 }}>
        {w.websiteUrl && <a href={w.websiteUrl} target="_blank" rel="noreferrer" style={{ color: M.color.brand }}>Open ↗</a>}
        {w.adminUrl && <a href={w.adminUrl} target="_blank" rel="noreferrer" style={{ color: M.color.muted }}>Shopify ↗</a>}
      </div>
    </div>
  );
}

/** Our price, editable here — the same price as on the Specifications tab. */
function OurPrice({ it, act }: { it: Item; act: Act }) {
  const our = ourPriceOf(it);
  const [ed, setEd] = useState(false);
  const [v, setV] = useState('');
  const cheap = underpriced(it);
  const save = async (raw: string) => {
    const n = raw.trim() === '' ? null : Number(raw);
    if (n !== null && !(n > 0)) { alert('Enter a price above 0, or leave it empty to clear it'); return; }
    await act(`/price-watch/items/${it.id}/our-price`, { method: 'PUT', body: JSON.stringify({ price: n }) });
    setEd(false);
  };
  if (!it.productId) return <div style={{ fontWeight: 700 }}>—</div>;
  if (ed) return (
    <div onClick={e => e.stopPropagation()}>
      <input autoFocus type="number" min="1" value={v} onChange={e => setV(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') save(v); if (e.key === 'Escape') setEd(false); }}
        style={{ width: 96, height: 30, padding: '0 6px', border: `1.5px solid ${M.color.brand}`, borderRadius: 7, fontSize: 13, color: '#0f172a', background: '#fff' }} />
      <div style={{ display: 'flex', gap: 5, marginTop: 4 }}>
        <button onClick={() => save(v)} style={{ fontSize: 11, fontWeight: 700, color: '#fff', background: M.color.brand, border: 'none', borderRadius: 5, padding: '3px 8px', cursor: 'pointer' }}>Save</button>
        <button onClick={() => setEd(false)} style={{ fontSize: 11, fontWeight: 700, border: '1px solid #cbd5e1', background: '#f1f5f9', color: '#334155', borderRadius: 5, padding: '3px 8px', cursor: 'pointer' }}>Cancel</button>
      </div>
    </div>
  );
  return (
    <div onClick={e => { e.stopPropagation(); setV(our.value && !our.isMrp ? String(Math.round(our.value)) : ''); setEd(true); }} style={{ cursor: 'pointer' }}
      title="Click to change our selling price (also changes it on the Specifications tab)">
      <div style={{ fontWeight: 700, borderBottom: '1px dashed #94a3b8', display: 'inline-block', color: cheap ? '#dc2626' : undefined }}>{our.value ? inr(our.value) : 'Set price'}</div>
      {our.value && our.isMrp && <div style={{ fontSize: 10, color: M.color.faint }}>MRP · click to set our price</div>}
      {cheap && <div style={{ marginTop: 3, fontSize: 10, fontWeight: 800, color: '#fff', background: '#dc2626', borderRadius: 4, padding: '1px 5px', width: 'fit-content' }}>
        ⚠ ₹{Math.round(cheap.gap).toLocaleString('en-IN')} below {STORES.find(s => s.key === cheap.store)?.label}</div>}
    </div>
  );
}

function Diff({ ours, market, isMrp }: { ours: number; market: number; isMrp: boolean }) {
  // "ours" is the price set on the Specifications tab, or the MRP when none is set:
  // show how far the market sells below (or above) that.
  const pct = Math.round(((ours - market) / ours) * 100);
  const base = isMrp ? 'MRP' : 'our price';
  if (Math.abs(pct) < 1) return <div style={{ fontSize: 11, color: M.color.muted }}>at {base}</div>;
  return <div style={{ fontSize: 11, fontWeight: 700, color: pct > 0 ? M.color.good : M.color.bad }}>
    {pct > 0 ? `${pct}% below ${base}` : `${-pct}% above ${base}`}
  </div>;
}

function ItemCard({ it, open, onToggle, act }: { it: Item; open: boolean; onToggle: () => void; act: Act }) {
  const low = lowest(it);
  const our = ourPriceOf(it);
  const doubts = doubtStores(it);
  return (
    <MCard>
      <div id={`mp-${it.id}`} onClick={onToggle} style={{ cursor: 'pointer', ...(doubts.length ? { borderLeft: '4px solid #f59e0b', paddingLeft: 8, marginLeft: -4 } : {}) }}>
        {doubts.length > 0 && <div style={{ fontSize: 11.5, fontWeight: 800, color: '#b45309', marginBottom: 4 }}>⚠ Check {doubts.map(d => d.label).join(', ')} link — may be another model</div>}
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <ItemTitle it={it} />
          <div style={{ textAlign: 'right', flexShrink: 0 }}>
            <div style={{ fontSize: 11, color: M.color.faint }}>Best</div>
            <div style={{ fontWeight: 800, color: M.color.good }}>{low ? inr(low.eff) : '—'}</div>
          </div>
        </div>
        {/* minmax(0,1fr): long offer text wraps inside its tile instead of widening the
            column (plain 1fr grew the card past the right edge of the phone). */}
        <div className="mp-tiles" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 8, marginTop: 10 }}>
          {it.website && <div style={{ padding: 8, borderRadius: 9, border: '1px solid #86efac', background: '#f7fdf9' }} onClick={e => e.stopPropagation()}>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: '#15803d', marginBottom: 2 }}>iTechArena.com</div>
            <WebsiteCell it={it} low={low} />
          </div>}
          {STORES.map(s => (
            <div key={s.key} style={{ padding: 8, borderRadius: 9, border: `1px solid ${M.color.line}` }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: s.color, marginBottom: 2 }}>{s.label}</div>
              <PriceCell st={it.stores[s.key]} cheapest={low?.store === s.key} running={it.requested} it={it} />
            </div>
          ))}
          <div style={{ padding: 8, borderRadius: 9, background: '#f8fafc' }}>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: M.color.muted }}>Our price</div>
            <OurPrice it={it} act={act} />
            {it.productId && <div style={{ fontSize: 11, fontWeight: 700, color: it.stock > 0 ? M.color.good : M.color.bad }}>{it.stock > 0 ? `Stock ${it.stock}` : 'No stock'}</div>}
            {our.value && low ? <Diff ours={our.value} market={low.eff} isMrp={our.isMrp} /> : null}
          </div>
        </div>
      </div>
      <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}><RowRefresh it={it} act={act} /></div>
      {open && <div style={{ marginTop: 12 }}><Detail it={it} act={act} /></div>}
    </MCard>
  );
}

/** "₹1,500 off · HDFC Bank · Credit Card · Full swipe" → "₹1,500 off · HDFC Bank CC". */
function offerLabel(b: string | null): string {
  if (!b) return '';
  const parts = b.split(' · ');
  const short = (t: string) => t.replace(/^Credit Card$/, 'CC').replace(/^Debit Card$/, 'DC').replace(/^Credit & Debit$/, 'CC/DC');
  const saving = /^₹/.test(parts[0]) ? parts.shift()! : '';
  const bank = parts[0] || '';
  const card = parts[1] && !/swipe|emi/i.test(parts[1]) ? short(parts[1]) : '';
  const emi = /^emi$/i.test(parts[parts.length - 1] || '') ? ' (EMI)' : '';
  return [saving, [bank, card].filter(Boolean).join(' ') + emi].filter(Boolean).join(' · ');
}

// ── Expanded detail: per-store offers, links, controls ─────────────────────
function Detail({ it, act }: { it: Item; act: Act }) {
  const isPhone = useIsPhone();
  const [variant, setVariant] = useState(it.variant ?? '');
  const patch = (b: object) => act(`/price-watch/items/${it.id}`, { method: 'PATCH', body: JSON.stringify(b) });
  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '8px 0 12px' }}>
        <button style={btn()} onClick={() => patch({ priority: !it.priority })}>{it.priority ? '☆ Unstar' : '★ Star (checked first)'}</button>
        <button style={btn()} onClick={() => checkNow(it.id, act)} disabled={it.requested}>{it.requested ? '⏳ Refreshing…' : '⟳ Refresh now'}</button>
        <button style={btn()} onClick={() => act(`/price-watch/items/${it.id}/request`, { method: 'POST', body: JSON.stringify({ rediscover: true }) })}>🔎 Re-find pages</button>
        <button style={btn()} onClick={() => patch({ active: !it.active })}>{it.active ? '⏸ Pause' : '▶ Resume'}</button>
        <button style={{ ...btn(), color: M.color.bad }} onClick={() => { if (confirm('Stop watching this product?')) act(`/price-watch/items/${it.id}`, { method: 'DELETE' }); }}>Remove</button>
        <div style={{ display: 'flex', gap: 6, flex: '1 1 260px' }}>
          <input value={variant} onChange={e => setVariant(e.target.value)} placeholder="Variant (e.g. Black, 8GB/256GB)" style={{ ...mInput, height: 38, flex: 1 }} />
          {variant !== (it.variant ?? '') && <button style={btn(true)} onClick={() => patch({ variant })}>Save</button>}
        </div>
        <span style={{ fontSize: 11.5, color: M.color.faint }}>Updated {ago(it.lastRefreshedAt)}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: isPhone ? '1fr' : 'repeat(auto-fill, minmax(280px, 1fr))', gap: 10 }}>
        {STORES.map(s => <StoreDetail key={s.key} itemId={it.id} itemName={it.name} store={s} st={it.stores[s.key]} act={act} />)}
      </div>
    </div>
  );
}

function StoreDetail({ itemId, itemName, store, st, act }: { itemId: string; itemName: string; store: typeof STORES[number]; st: StoreState; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [addOffer, setAddOffer] = useState(false);
  const [url, setUrl] = useState(st.link?.url ?? '');
  const v = view(st);
  const snap = v.kind === 'price' ? v.snap : v.kind === 'failed' ? v.snap : null;
  const save = (body: object) => { setEditing(false); act(`/price-watch/items/${itemId}/links/${store.key}`, { method: 'PUT', body: JSON.stringify(body) }); };

  return (
    <div style={{ background: '#fff', border: `1px solid ${M.color.line}`, borderTop: `3px solid ${store.color}`, borderRadius: 10, padding: 12, fontSize: 12.5 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <b style={{ color: M.color.ink }}>{store.label}</b>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {(st.link?.url || snap?.url) && <a href={st.link?.url || snap?.url} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: M.color.brand, fontWeight: 600 }}>Open ↗</a>}
          {(st.link?.url || snap?.url) && (
            <button title="This page is the wrong product: forget it and its prices, never use it again, search once more"
              onClick={() => { if (confirm(`Remove this ${store.label} link as wrong?\n\nIts prices are deleted, it is never picked again for this product, and ${store.label} is searched once more. If nothing right is found, ${store.label} stays empty.`)) act(`/price-watch/items/${itemId}/links/${store.key}`, { method: 'DELETE' }); }}
              style={{ background: 'none', border: 'none', padding: 0, color: M.color.bad, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>✕ Remove link</button>
          )}
        </span>
      </div>

      {snap && v.kind === 'price' && (
        <>
          <div style={{ fontSize: 18, fontWeight: 800 }}>{inr(snap.price)} {snap.mrp && snap.mrp > (snap.price ?? 0) && <span style={{ fontSize: 12, color: M.color.faint, textDecoration: 'line-through', fontWeight: 500 }}>{inr(snap.mrp)}</span>}</div>
          {snap.title && <div style={{ color: M.color.muted, fontSize: 11.5, marginTop: 2 }}>{snap.title}</div>}
          {snap.offers.length > 0 ? (
            <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
              {[...snap.offers].sort((a, b) => (b.value || 0) - (a.value || 0)).map((o, i) => (
                <div key={i} style={{ padding: '7px 9px', borderRadius: 8, background: o.value > 0 ? M.color.goodBg : '#f8fafc', border: `1px solid ${o.value > 0 ? '#bbf7d0' : M.color.line}` }}>
                  <div style={{ fontWeight: 700, color: M.color.ink }}>
                    {o.bank ?? 'Offer'}{o.value > 0 && <span style={{ color: M.color.good }}> · save {inr(o.value)}</span>}
                  </div>
                  <div style={{ color: M.color.muted, marginTop: 1 }}>{o.summary}</div>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                    {[o.cardType, o.mode, o.offerType.replace(/_/g, ' '),
                      o.percent ? `${o.percent}%` : null,
                      o.maxDiscount ? (o.value > 0 ? `max ${inr(o.maxDiscount)}` : `limit ${inr(o.maxDiscount)} — exact saving at checkout`) : null,
                      o.minTxn ? `min order ${inr(o.minTxn)}` : null].filter(Boolean).map(t => (
                      <span key={t!} style={{ fontSize: 10.5, padding: '1px 6px', borderRadius: 5, background: '#eef2f7', color: '#475569' }}>{t}</span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : <div style={{ color: M.color.faint, marginTop: 6 }}>{store.key === 'amazon' ? 'No bank offer for this product now.' : 'No bank offers shown on the page.'}</div>}
          {store.key === 'amazon' && <button onClick={() => setAddOffer(true)} style={{ background: 'none', border: 'none', padding: 0, marginTop: 6, color: M.color.brand, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>🏦 Add a bank offer</button>}
          {addOffer && <AmazonOffers item={{ id: itemId, name: itemName }} onClose={() => setAddOffer(false)} onChanged={() => act('/price-watch/amazon-offers')} />}
        </>
      )}
      {v.kind === 'notListed' && <div style={{ color: M.color.faint }}>Not found on this store.</div>}
      {v.kind === 'none' && <div style={{ color: M.color.faint }}>No data yet.</div>}
      {snap && (snap.notes || v.kind === 'failed' || (v.kind === 'price' && v.stale)) && (
        <div style={{ marginTop: 8, fontSize: 11.5, color: snap.status === 'ok' && !(v.kind === 'price' && v.stale) ? M.color.muted : M.color.warn, lineHeight: 1.45 }}>
          {v.kind === 'price' && v.stale && <div>Latest attempt: {v.latest?.status}. Showing result from {fmtStamp(snap.fetchedAt)}.</div>}
          {v.kind === 'failed' && <div>Status: {snap.status}</div>}
          {snap.notes}
        </div>
      )}
      {snap && <div style={{ marginTop: 6, fontSize: 10.5, color: M.color.faint }}>Fetched {fmtStamp(snap.fetchedAt)} · {snap.method}</div>}

      <div style={{ marginTop: 10, borderTop: '1px dashed #e2e8f0', paddingTop: 8 }}>
        {editing ? (
          <div style={{ display: 'grid', gap: 6 }}>
            <input value={url} onChange={e => setUrl(e.target.value)} placeholder={`Paste the ${store.label} product URL`} style={{ ...mInput, height: 36, fontSize: 12 }} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button style={{ ...btn(true), height: 32 }} onClick={() => save({ url })} disabled={!url.trim()}>Save URL</button>
              <button style={{ ...btn(), height: 32 }} onClick={() => save({ notListed: true })}>Not sold here</button>
              <button style={{ ...btn(), height: 32 }} onClick={() => save({ url: null })}>Auto-find</button>
              <button style={{ ...btn(), height: 32 }} onClick={() => setEditing(false)}>Cancel</button>
            </div>
          </div>
        ) : (
          <button onClick={() => setEditing(true)} style={{ background: 'none', border: 'none', padding: 0, color: M.color.brand, fontSize: 11.5, cursor: 'pointer', fontWeight: 600 }}>
            {st.link?.lockedByUser ? '🔒 URL set by you · change' : 'Wrong product? Set URL'}
          </button>
        )}
      </div>
    </div>
  );
}

// ── Dialogs ────────────────────────────────────────────────────────────────
function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 14 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, width: 'min(560px, 100%)', maxHeight: '90vh', overflow: 'auto', padding: 18 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <b style={{ fontSize: 17 }}>{title}</b>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: M.color.muted }}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function AddDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [tab, setTab] = useState<'erp' | 'custom'>('erp');
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<{ id: string; model: string; brand: string; ean: string }[]>([]);
  const [name, setName] = useState(''); const [brand, setBrand] = useState(''); const [variant, setVariant] = useState('');
  const [priority, setPriority] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (tab !== 'erp' || term.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(async () => {
      try {
        const r = await api<any>(`/products?search=${encodeURIComponent(term.trim())}&limit=10`);
        setResults(Array.isArray(r) ? r : r?.items ?? r?.data ?? []);
      } catch { setResults([]); }
    }, 300);
    return () => clearTimeout(t);
  }, [term, tab]);

  const add = async (body: object) => {
    setSaving(true);
    try { await api('/price-watch/items', { method: 'POST', body: JSON.stringify({ ...body, priority }) }); onAdded(); }
    catch (e: any) { alert(e?.message || 'Failed'); }
    finally { setSaving(false); }
  };

  return (
    <Dialog title="Watch a product" onClose={onClose}>
      <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
        <button style={{ ...btn(tab === 'erp'), flex: 1 }} onClick={() => setTab('erp')}>From Product Master</button>
        <button style={{ ...btn(tab === 'custom'), flex: 1 }} onClick={() => setTab('custom')}>Not in my stock</button>
      </div>
      {tab === 'erp' ? (
        <>
          <input autoFocus value={term} onChange={e => setTerm(e.target.value)} placeholder="Model name or EAN" style={{ ...mInput, width: '100%' }} />
          <div style={{ display: 'grid', gap: 6, marginTop: 10 }}>
            {results.map(p => (
              <button key={p.id} disabled={saving} onClick={() => add({ productId: p.id })}
                style={{ textAlign: 'left', padding: '10px 12px', borderRadius: 9, border: `1px solid ${M.color.line}`, background: '#fff', cursor: 'pointer' }}>
                <div style={{ fontWeight: 600 }}>{p.model}</div>
                <div style={{ fontSize: 11.5, color: M.color.faint }}>{p.brand} · {p.ean}</div>
              </button>
            ))}
          </div>
        </>
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          <input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="Product name, e.g. JBL PartyBox 320" style={mInput} />
          <input value={brand} onChange={e => setBrand(e.target.value)} placeholder="Brand, e.g. JBL" style={mInput} />
          <input value={variant} onChange={e => setVariant(e.target.value)} placeholder="Variant (optional) — colour, RAM/storage" style={mInput} />
          <button style={{ ...btn(true), height: 44 }} disabled={!name.trim() || saving} onClick={() => add({ name, brand, variant })}>{saving ? 'Adding…' : 'Add to watch list'}</button>
        </div>
      )}
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12, fontSize: 13 }}>
        <input type="checkbox" checked={priority} onChange={e => setPriority(e.target.checked)} /> Star it — checked first on every run
      </label>
    </Dialog>
  );
}

function SettingsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [s, setS] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [extraB, setExtraB] = useState(''); const [extraC, setExtraC] = useState('');
  useEffect(() => { api<Settings>('/price-watch/settings').then(setS).catch(() => {}); }, []);
  if (!s) return <Dialog title="Settings" onClose={onClose}><MEmpty icon="⏳" title="Loading…" /></Dialog>;
  const set = (p: Partial<Settings>) => setS({ ...s, ...p });
  const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 0', borderBottom: '1px solid #f1f5f9', fontSize: 13.5 };
  const num = (v: number, k: keyof Settings) => <input type="number" value={v} onChange={e => set({ [k]: Number(e.target.value) } as any)} style={{ ...mInput, width: 90, height: 36 }} />;
  const has = (list: string[], v: string) => list.some(x => x.toLowerCase() === v.toLowerCase());
  const toggle = (list: string[], v: string) => has(list, v) ? list.filter(x => x.toLowerCase() !== v.toLowerCase()) : [...list, v];
  const chips = (all: string[], picked: string[], key: 'autoSyncBrands' | 'autoSyncCategories') => {
    const shown = [...new Map([...picked, ...all].map(v => [v.toLowerCase(), v])).values()].sort((a, b) => a.localeCompare(b));
    return <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 170, overflow: 'auto' }}>
      {shown.map(v => { const on = has(picked, v); return <button key={v} onClick={() => set({ [key]: toggle(picked, v) } as any)} style={{ ...btn(on), height: 30, fontSize: 12 }}>{on ? '✓ ' : ''}{v}</button>; })}
    </div>;
  };
  const save = async () => {
    setSaving(true);
    try { await api('/price-watch/settings', { method: 'PUT', body: JSON.stringify(s) }); onSaved(); }
    catch (e: any) { alert(e?.message || 'Failed'); }
    finally { setSaving(false); }
  };
  const opts = s.options ?? { brands: [], categories: [] };
  return (
    <Dialog title="Price watch settings" onClose={onClose}>
      <div style={row}><span>Automatically watch products from Product Master</span><input type="checkbox" checked={s.autoSyncInStock} onChange={e => set({ autoSyncInStock: e.target.checked })} /></div>
      {s.autoSyncInStock && <>
        <div style={{ padding: '10px 0', borderBottom: '1px solid #f1f5f9' }}>
          <div style={{ fontSize: 13, marginBottom: 6 }}><b>Brands</b> <span style={{ color: M.color.faint }}>({s.autoSyncBrands.length} selected · none = all brands)</span></div>
          {chips(opts.brands, s.autoSyncBrands, 'autoSyncBrands')}
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            <input value={extraB} onChange={e => setExtraB(e.target.value)} placeholder="Add a brand" style={{ ...mInput, height: 32, flex: 1 }} />
            <button style={{ ...btn(), height: 32 }} onClick={() => { if (extraB.trim()) { set({ autoSyncBrands: toggle(s.autoSyncBrands.filter(x => x.toLowerCase() !== extraB.trim().toLowerCase()), extraB.trim()) }); setExtraB(''); } }}>Add</button>
          </div>
        </div>
        <div style={{ padding: '10px 0', borderBottom: '1px solid #f1f5f9' }}>
          <div style={{ fontSize: 13, marginBottom: 6 }}><b>Categories</b> <span style={{ color: M.color.faint }}>({s.autoSyncCategories.length} selected · none = all)</span></div>
          {chips(opts.categories, s.autoSyncCategories, 'autoSyncCategories')}
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            <input value={extraC} onChange={e => setExtraC(e.target.value)} placeholder="Add a category" style={{ ...mInput, height: 32, flex: 1 }} />
            <button style={{ ...btn(), height: 32 }} onClick={() => { if (extraC.trim()) { set({ autoSyncCategories: toggle(s.autoSyncCategories.filter(x => x.toLowerCase() !== extraC.trim().toLowerCase()), extraC.trim()) }); setExtraC(''); } }}>Add</button>
          </div>
        </div>
        <div style={row}><span>Also watch products with <b>no stock</b></span><input type="checkbox" checked={s.includeOutOfStock} onChange={e => set({ includeOutOfStock: e.target.checked })} /></div>
        <div style={row}><span>Also watch products <b>added or changed</b> in Product Master in the last … days, even with no stock (0 = off)</span>{num(s.recentDays ?? 90, 'recentDays')}</div>
      </>}
      <div style={row}><span>Re-check normal items after (minutes)</span>{num(s.defaultIntervalMins, 'defaultIntervalMins')}</div>
      <div style={row}><span>Re-check ★ starred items after (minutes)</span>{num(s.priorityIntervalMins, 'priorityIntervalMins')}</div>
      <div style={{ padding: '10px 0' }}>
        <div style={{ fontSize: 13, marginBottom: 6 }}>Stores to compare</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {STORES.map(st => { const on = s.stores.includes(st.key); return <button key={st.key} onClick={() => set({ stores: on ? s.stores.filter(x => x !== st.key) : [...s.stores, st.key] })} style={{ ...btn(on), height: 32 }}>{st.label}</button>; })}
        </div>
      </div>
      <div style={{ fontSize: 12, color: M.color.muted, marginBottom: 8 }}>Products outside these brands/categories are paused (not deleted) and come back if you add them again. Products you added by hand or starred are never paused.</div>
      <button style={{ ...btn(true), width: '100%', height: 44 }} onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
    </Dialog>
  );
}

/** Refresh one product on every site now (keeps anything already queued). */
async function checkNow(id: string, act: Act) {
  await act('/price-watch/agent/request', { method: 'POST', body: JSON.stringify({ ids: [id], replace: false }) });
}

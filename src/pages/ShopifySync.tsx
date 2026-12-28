import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { M, MEmpty, MPill, useIsPhone } from '../mobile/ui';
import { FilterPill, FilterRow, SearchBox, TogglePill, DatePill, ClearPill, FilterIcon, type FilterOption } from '../components/Filters';

// ERP → Shopify sync (admin only). Nothing reaches the website until:
//   1. the store is chosen and its location set,
//   2. products are linked one by one (or exact matches confirmed),
//   3. a dry run has been checked, and
//   4. the switch is set to Live.

type Tab = 'setup' | 'link' | 'site' | 'rules' | 'run' | 'holds' | 'new' | 'mismatch' | 'history';
const STORE_LABEL: Record<string, string> = { amazon: 'Amazon', flipkart: 'Flipkart', reliance: 'Reliance Digital', croma: 'Croma', official: 'Brand site' };

interface Settings { shop: string | null; locationId: string | null; mode: 'off' | 'live'; stock: boolean; price: boolean; maxAgeHours: number; followOutOfStock?: boolean }
interface RunSummary { runId: string; dry: boolean; trigger: string; at: string; linked: number; stockChanges: number; priceChanges: number; held: number; failed: number; skipped: number; ms: number }
interface Status { settings: Settings; shops: { shop: string; scope: string; updatedAt: string }[]; missingScopes: string[]; optionalMissingScopes?: string[]; linked: number; pendingHolds: number; belowCost?: number; lastRun: RunSummary | null; lastLiveRun: RunSummary | null; running: boolean; installUrl: string | null }
interface Sug { variantId: string; score: number; why: string; name: string; sku: string | null; status: string }
interface Cand { productId: string; model: string; brand: string; ean: string; category: string | null; stock: number; linked: null | { variantId: string; name: string; missing: boolean; check?: boolean; syncStock: boolean; syncPrice: boolean; adminUrl?: string | null; websiteUrl?: string | null; sku?: string | null; barcode?: string | null;
    /** Other ERP products (same phone, other EAN) whose stock is added here, and the total the website gets. */
    extras?: { productId: string; model: string; stock: number }[]; totalStock?: number }; suggestions: Sug[];
  /** Its stock is added to another product's website item (same phone, other EAN). */
  alsoIn?: { variantId: string; name: string; main: { productId: string; model: string } | null } | null;
  /** The website product of this model, which doesn't have this size / colour yet. */
  addTo?: { shopifyProductId: string; title: string } | null;
  /** Its best website match is already linked to another ERP product. */
  takenMatch?: { variantId: string; name: string; why: string; score: number; linkedTo: { productId: string; model: string } } | null }
interface LogRow { id: string; runId: string; kind: string; productId: string; name: string; oldValue: string; newValue: string; status: string; reason: string; dry: boolean; createdAt: string }
interface Hold { productId: string; model: string; brand: string; currentPrice: number | null; proposedPrice: number; store: string; reason: string; mrp: number | null; cost: number | null; createdAt: string; sourceUrl?: string | null; websiteUrl?: string | null; storeMrp?: number | null; storeTitle?: string | null;
  firstAt?: string; storeFetchedAt?: string | null; storePriceNow?: number | null; storeInStock?: boolean | null }

const rs = (n: number | null | undefined) => (n === null || n === undefined || n === ('' as any) ? '—' : `₹${Number(n).toLocaleString('en-IN')}`);
const when = (s: string) => new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
// One button look for the whole page: same height, never wraps onto two lines, links look the same as buttons.
const btn = (primary = false, danger = false): React.CSSProperties => ({
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, whiteSpace: 'nowrap', lineHeight: 1.2,
  padding: '8px 14px', borderRadius: 9, fontSize: 13, fontWeight: 700, cursor: 'pointer', textDecoration: 'none', boxSizing: 'border-box',
  border: `1px solid ${danger ? '#fca5a5' : primary ? M.color.brand : M.color.line}`,
  background: danger ? '#fef2f2' : primary ? M.color.brand : '#fff', color: danger ? M.color.bad : primary ? '#fff' : M.color.ink,
});
/** Small buttons inside tables and toolbars. */
const sm: React.CSSProperties = { padding: '5px 11px', fontSize: 12, borderRadius: 8 };
/** Green "do it" button (accept, create). */
const ok: React.CSSProperties = { background: '#15803d', borderColor: '#15803d', color: '#fff' };
const card: React.CSSProperties = { background: '#fff', border: `1px solid ${M.color.line}`, borderRadius: 12, padding: 16, marginBottom: 14 };
/** Every tab's table sits in the same scrolling card. */
const tableBox: React.CSSProperties = { ...card, padding: 0, overflow: 'auto', maxHeight: '70vh' };
/** Toolbars: a row of buttons / filters. */
const bar: React.CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' };
const hint: React.CSSProperties = { fontSize: 12.5, color: M.color.muted };
/** Filter dropdowns and boxes: one size everywhere (the app's forms are otherwise full-width). */
const field: React.CSSProperties = { width: 'auto', minWidth: 170, maxWidth: 240, flex: '0 0 auto', padding: '7px 10px', border: `1px solid ${M.color.line}`, borderRadius: 8, fontSize: 13, background: '#fff', boxSizing: 'border-box' };
const th: React.CSSProperties = { textAlign: 'left', padding: '8px 10px', fontSize: 12, color: M.color.muted, borderBottom: `1px solid ${M.color.line}`, position: 'sticky', top: 0, background: '#f8fafc', zIndex: 1 };
// The app's global form styles make inputs full-width; ticks and radios here stay small.
const tickBox: React.CSSProperties = { width: 16, height: 16, minWidth: 16, margin: 0, padding: 0, flex: 'none', accentColor: M.color.brand, cursor: 'pointer' };
const flagLabel: React.CSSProperties = { display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 5, fontSize: 12 };
const td: React.CSSProperties = { padding: '8px 10px', fontSize: 13, borderBottom: `1px solid ${M.color.line}`, verticalAlign: 'top' };

let statusCache: Status | null = null;

const TAB_INFO: Record<Tab, [string, string]> = {
  setup: ['Store & sync', 'Connect the store, choose the stock location, set the safety limits and switch the sync on.'],
  link: ['Link products', 'Each ERP product is tied to its website variant. Only linked products are ever changed on the website. ⛓ Chain on a row shows the whole path its stock and price follow, and lets you fix any step.'],
  site: ['Website products', 'Every product and variant on itecharena.com, and the ERP product each one is linked to. Items not linked are never changed by the sync — link them here.'],
  rules: ['Price rules', 'Which store’s price the website follows, brand by brand.'],
  run: ['Dry run & log', 'See what the sync would change before it does, and what it changed last time.'],
  holds: ['Price approvals', 'Price drops that need your OK before they reach the website.'],
  new: ['New listings', 'Products not on the website yet: read from a store page and created on Shopify with photos, variants, prices and stock.'],
  mismatch: ['Mismatches', 'Everywhere the website and the inventory disagree, with a fix next to each.'],
  history: ['History', 'Every change made on the website — by the ERP, by hand on Shopify, or by an order.'],
};

export default function ShopifySync() {
  const { user } = useAuth();
  const isAdmin = (user?.permissions ?? []).includes('*');
  const isPhone = useIsPhone();
  const [tab, setTabRaw] = useState<Tab>('link');
  const [lastMain, setLastMain] = useState<Tab>('link');   // where ← Back from Settings goes
  const setTab = (t: Tab) => { if (!['setup', 'rules', 'run'].includes(t)) setLastMain(t); setTabRaw(t); };
  const [st, setStRaw] = useState<Status | null>(statusCache);
  const setSt = (x: Status) => { statusCache = x; setStRaw(x); };
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');

  const load = () => api<Status>('/shopify/status').then(s => { setSt(s); setErr(''); }).catch(e => setErr(e?.message || 'Could not load'));
  useEffect(() => { if (isAdmin) load(); }, [isAdmin]);
  // Nothing set up yet: open Settings first.
  useEffect(() => { if (st && !(st.settings.shop && st.settings.locationId)) setTabRaw('setup'); }, [!!st]);

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try { await fn(); await load(); }
    catch (e: any) { alert(e?.message || 'Failed'); }
    finally { setBusy(''); }
  };
  const saveSettings = (patch: Partial<Settings>) => act('settings', () => api('/shopify/settings', { method: 'PUT', body: JSON.stringify(patch) }));

  if (!isAdmin) return <MEmpty icon="🔒" title="Admins only" hint="The Shopify sync is visible to administrators only." />;

  const s = st?.settings;
  const ready = !!(s?.shop && s.locationId && !st?.missingScopes.length);
  const tabs: [Tab, string][] = [['link', `Link products${st ? ` (${st.linked})` : ''}`], ['site', 'Website products'], ['holds', `Price approvals${(st?.pendingHolds ?? 0) + (st?.belowCost ?? 0) ? ` (${(st?.pendingHolds ?? 0) + (st?.belowCost ?? 0)})` : ''}`], ['new', 'New listings'], ['mismatch', '⚠ Mismatches'], ['history', '🕘 History']];
  const settingsTabs: [Tab, string][] = [['setup', 'Store & sync'], ['rules', 'Price rules'], ['run', 'Dry run & log']];
  const inSettings = settingsTabs.some(([k]) => k === tab);

  return (
    <div style={{ padding: isPhone ? 12 : '20px 24px', maxWidth: 1400, width: '100%', boxSizing: 'border-box', margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ flex: '1 1 260px' }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: M.color.ink }}>Shopify Sync</div>
          <div style={{ fontSize: 13, color: M.color.muted, marginTop: 2 }}>ERP stock and market prices → itecharena.com. Only linked products are ever changed.</div>
        </div>
        {s && (s.mode === 'live'
          ? <MPill tone="good">● LIVE — syncing automatically</MPill>
          : <MPill tone="muted">○ OFF — nothing changes on the website</MPill>)}
        <button title="Settings: store, location, safety limits, price rules, dry run" aria-label="Settings" onClick={() => setTab(inSettings ? lastMain : 'setup')}
          style={{ ...btn(inSettings), width: 40, height: 40, padding: 0, fontSize: 19, borderRadius: 10, flex: '0 0 auto' }}>⚙</button>
      </div>
      {err && <div style={{ ...card, background: M.color.badBg, color: M.color.bad }}>{err}</div>}

      {inSettings && <div style={{ ...bar, marginBottom: 10 }}>
        <button style={{ ...btn(), ...sm }} onClick={() => setTab(lastMain)}>← Back</button>
        <span style={{ fontSize: 15, fontWeight: 800, color: M.color.ink }}>⚙ Settings</span>
      </div>}
      <div role="tablist" style={{ display: 'flex', gap: 2, flexWrap: 'wrap', marginBottom: 16, borderBottom: `1px solid ${M.color.line}` }}>
        {(inSettings ? settingsTabs : tabs).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} style={{
            padding: '10px 14px', fontSize: 13.5, fontWeight: tab === k ? 800 : 600, cursor: 'pointer', whiteSpace: 'nowrap',
            background: 'transparent', border: 'none', borderBottom: `3px solid ${tab === k ? M.color.brand : 'transparent'}`, marginBottom: -1,
            color: tab === k ? M.color.brand : M.color.muted, borderRadius: 0, width: 'auto',
          }}>{l}</button>))}
      </div>
      <div style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 17, fontWeight: 800, color: M.color.ink }}>{TAB_INFO[tab][0]}</div>
        <div style={{ ...hint, marginTop: 2 }}>{TAB_INFO[tab][1]}</div>
      </div>

      {st && tab === 'setup' && <Setup st={st} busy={busy} saveSettings={saveSettings} ready={ready} />}
      {st && tab === 'link' && <LinkTab enabled={!!s?.shop} onChange={load} />}
      {st && tab === 'site' && <WebsiteTab enabled={!!s?.shop} onChange={load} />}
      {st && tab === 'rules' && <RulesTab />}
      {st && tab === 'run' && <RunTab st={st} ready={ready} reload={load} />}
      {st && tab === 'holds' && <><BelowCost reload={load} /><HoldsTab reload={load} /></>}
      {st && tab === 'new' && <NewListingsTab shop={st.settings.shop} />}
      {st && tab === 'history' && <HistoryTab />}
      {st && tab === 'mismatch' && <MismatchTab shop={st.settings.shop} mode={st.settings.mode} reload={load} goSetup={() => setTab('setup')} />}
    </div>
  );
}

// ── Setup ─────────────────────────────────────────────────────────────────
function Setup({ st, busy, saveSettings, ready }: { st: Status; busy: string; saveSettings: (p: Partial<Settings>) => void; ready: boolean }) {
  const s = st.settings;
  const [shopInput, setShopInput] = useState('itecharena-com.myshopify.com');
  const [locs, setLocs] = useState<{ id: string; name: string; isActive: boolean }[] | null>(null);
  const [age, setAge] = useState(String(s.maxAgeHours));
  useEffect(() => { if (s.shop) api<any[]>('/shopify/locations').then(setLocs).catch(() => setLocs(null)); }, [s.shop]);
  const backend = 'https://inventory-erp-backend-iplr.onrender.com';
  const dryDone = !!st.lastRun?.dry;

  return (
    <>
      <div style={card}>
        <div style={{ fontWeight: 800, marginBottom: 8 }}>Connect the store</div>
        {st.shops.length === 0
          ? <div style={{ fontSize: 13, color: M.color.muted, marginBottom: 10 }}>The app is not installed on any store yet.</div>
          : <div style={{ fontSize: 13, marginBottom: 10 }}>Installed on: {st.shops.map(x => <b key={x.shop} style={{ marginRight: 10 }}>{x.shop}</b>)}</div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input value={shopInput} onChange={e => setShopInput(e.target.value.trim())} style={{ width: 320, padding: '8px 10px', border: `1px solid ${M.color.line}`, borderRadius: 8, minWidth: 280 }} />
          <a href={`${backend}/auth?shop=${encodeURIComponent(shopInput)}`} target="_blank" rel="noreferrer" style={{ ...btn(true), textDecoration: 'none' }}>
            {st.shops.some(x => x.shop === shopInput) ? 'Re-install / update permissions' : 'Install app on this store'}
          </a>
        </div>
        {st.shops.length > 0 && (
          <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13 }}>Sync writes to:</span>
            <select value={s.shop ?? ''} onChange={e => saveSettings({ shop: e.target.value || null })} disabled={busy === 'settings'} style={{ ...field, maxWidth: 320 }}>
              <option value="">— choose —</option>
              {st.shops.map(x => <option key={x.shop} value={x.shop}>{x.shop}</option>)}
            </select>
          </div>
        )}
        {s.shop && !st.missingScopes.length && (st.optionalMissingScopes?.length ?? 0) > 0 && (
          <div style={{ marginTop: 10, fontSize: 13, color: M.color.warn }}>
            Optional: add <b>{st.optionalMissingScopes!.join(', ')}</b> to the app (Dev Dashboard → new version → Release) and press “Re-install” — then new listings get their Showcase pictures stored on Shopify and their Shopify category fields (Colour, OS, Network, SIM…) filled.
          </div>
        )}
        {s.shop && st.missingScopes.length > 0 && (
          <div style={{ marginTop: 10, fontSize: 13, color: M.color.bad }}>
            Missing permissions: <b>{st.missingScopes.join(', ')}</b> — add them to the app in the Shopify Dev Dashboard, release a new version, then press “Re-install”.
          </div>
        )}
      </div>

      {s.shop && (
        <div style={card}>
          <div style={{ fontWeight: 800, marginBottom: 8 }}>Stock location on Shopify</div>
          {locs === null ? <span style={{ fontSize: 13, color: M.color.muted }}>Loading locations…</span> : (
            <select value={s.locationId ?? ''} onChange={e => saveSettings({ locationId: e.target.value || null })} style={{ ...field, maxWidth: 320 }}>
              <option value="">— choose —</option>
              {locs.filter(l => l.isActive).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          )}
        </div>
      )}

      <div style={card}>
        <div style={{ fontWeight: 800, marginBottom: 8 }}>Safety limits</div>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
          <label style={{ ...flagLabel, fontSize: 13, fontWeight: 400 }}>Ignore store prices older than <input value={age} onChange={e => setAge(e.target.value)} style={{ width: 56, padding: 5, height: 30 }} /> hours</label>
          <button style={btn()} onClick={() => saveSettings({ maxAgeHours: Number(age) })}>Save</button>
        </div>
        <div style={{ fontSize: 12.5, color: M.color.muted, marginTop: 8 }}>Price rises are applied without approval (above the ERP MRP, the website MRP follows the store page). Every price drop, however small, waits for your OK on Price approvals; so does a product with no website price yet. A missing, unclear or old store price never changes the website. {s.followOutOfStock !== false ? 'A store showing the product out of stock: its price rises are followed, its lower prices never (not even for approval).' : 'A store showing the product out of stock is not followed — the website keeps its price (switch below).'}</div>
        <div style={{ display: 'flex', gap: 16, marginTop: 10, fontSize: 13 }}>
          <label style={flagLabel}><input type="checkbox" style={tickBox} checked={s.stock} onChange={e => saveSettings({ stock: e.target.checked })} /> Sync stock</label>
          <label style={flagLabel}><input type="checkbox" style={tickBox} checked={s.price} onChange={e => saveSettings({ price: e.target.checked })} /> Sync prices</label>
          <label style={flagLabel} title="On: when the store shows the product out of stock, a HIGHER price there is still followed; a lower one never is (nobody can buy it there). Off: the website keeps its own price while the store is out of stock.">
            <input type="checkbox" style={tickBox} checked={s.followOutOfStock !== false} onChange={e => saveSettings({ followOutOfStock: e.target.checked })} /> Follow price rises even when the store is out of stock</label>
        </div>
      </div>

      <div style={{ ...card, borderColor: s.mode === 'live' ? '#86efac' : M.color.line }}>
        <div style={{ fontWeight: 800, marginBottom: 8 }}>Automatic sync</div>
        <div style={{ fontSize: 13, color: M.color.muted, marginBottom: 10 }}>
          When Live: a stock change in the ERP reaches the website in about 15 seconds, every linked product is re-checked every 3 minutes, and prices every 30 minutes.
        </div>
        {s.mode === 'live'
          ? <button style={btn(false, true)} onClick={() => { if (confirm('Stop the automatic sync? The website keeps its current stock and prices.')) saveSettings({ mode: 'off' }); }}>Switch OFF</button>
          : <button style={btn(true)} disabled={!ready || !dryDone}
              title={!ready ? 'Finish the setup first' : !dryDone ? 'Run a dry run and check it first' : ''}
              onClick={() => { if (confirm(`Go LIVE? Stock${s.price ? ' and prices' : ''} of ${st.linked} linked products will be changed on ${s.shop} automatically.`)) saveSettings({ mode: 'live' }); }}>
              Go LIVE
            </button>}
        {s.mode !== 'live' && (!ready || !dryDone) && <div style={{ fontSize: 12.5, color: M.color.warn, marginTop: 8 }}>{!ready ? 'Store, location and permissions are needed first.' : 'Run a dry run (tab 4) and check it before going live.'}</div>}
      </div>
    </>
  );
}

// ── Linking ───────────────────────────────────────────────────────────────
interface SiteVariant { variantId: string; name: string; sku: string | null; vendor: string | null; status: string; barcode?: string | null; linkedTo?: { productId: string; model: string } | null;
  productId?: string; product?: string; price?: number | null; available?: number | null; adminUrl?: string; extras?: { productId: string; model: string }[] }
type LinkData = { products: Cand[]; variants: SiteVariant[]; shopifyReadAt?: number };
// Kept while the page is open, so switching tabs shows the list at once (refreshed quietly behind).
let linkCache: LinkData | null = null;

function LinkTab({ enabled, onChange }: { enabled: boolean; onChange: () => void }) {
  const [data, setDataRaw] = useState<LinkData | null>(linkCache);
  const setData = (d: LinkData | null | ((x: LinkData | null) => LinkData | null)) => setDataRaw(prev => { const n = typeof d === 'function' ? d(prev) : d; linkCache = n; return n; });
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState<'todo' | 'exact' | 'linked' | 'check' | 'all'>('todo');
  const [adding, setAdding] = useState<string | null>(null);   // product being added to a website product as a new variant
  const [chainOf, setChainOf] = useState<string | null>(null);  // product whose chain is open
  const [cat, setCat] = useState('');
  const [brand, setBrand] = useState('');
  const [qtext, setQtext] = useState('');
  const [picking, setPicking] = useState<string | null>(null);
  const [pickQ, setPickQ] = useState('');
  // Ticked rows: ERP product → the website variant it will be linked to.
  const [chosen, setChosen] = useState<Record<string, string>>({});
  // Ticked rows that have no website product: new listings to create.
  const [createSel, setCreateSel] = useState<Record<string, true>>({});
  const [saving, setSaving] = useState(false);
  // Reads every website product from Shopify and compares it with the ERP: allow up to 2 minutes.
  // The list stays on screen while it reloads; only a failure with nothing to show replaces it.
  const load = (fresh = false) => {
    setRefreshing(true);
    return api<LinkData>(`/shopify/candidates${fresh ? '?fresh=1' : ''}`, {}, true, 120_000)
      .then(d => { setData(d); setErr(''); })
      .catch(e => { if (!linkCache) setErr(e?.message || 'Could not load'); else alert(e?.message || 'Could not refresh'); })
      .finally(() => setRefreshing(false));
  };
  useEffect(() => { if (enabled) load(); }, [enabled]);
  if (!enabled) return <div style={card}>Choose the store in Setup first.</div>;
  if (err) return <div style={{ ...card, color: M.color.bad }}>{err} <button style={{ ...btn(), marginLeft: 10 }} onClick={() => { setData(null); load(); }}>⟳ Try again</button></div>;
  if (!data) return <div style={card}>Reading products from Shopify…</div>;

  const exact = (p: Cand) => !p.linked && p.suggestions[0]?.score >= 99;
  // Categories follow the chosen brand, and brands the chosen category; what is picked stays listed.
  const categories = [...new Set(data.products.filter(p => !brand || p.brand === brand || (p.category || '(no category)') === cat).map(p => p.category || '(no category)'))].sort();
  const brands = [...new Set(data.products.filter(p => !cat || (p.category || '(no category)') === cat).map(p => p.brand))].sort();
  const rows = data.products.filter(p => {
    if (filter === 'todo' && (p.linked || p.alsoIn || p.stock <= 0)) return false;
    if (filter === 'exact' && !exact(p)) return false;
    if (filter === 'linked' && !p.linked && !p.alsoIn) return false;
    if (filter === 'check' && !(p.linked?.check || p.linked?.missing)) return false;
    if (cat && (p.category || '(no category)') !== cat) return false;
    if (brand && p.brand !== brand) return false;
    const t = qtext.toLowerCase();
    return !t || p.model.toLowerCase().includes(t) || p.brand.toLowerCase().includes(t) || String(p.ean).includes(t);
  });
  const selectable = rows.slice(0, 1500).filter(p => !p.linked && p.suggestions.length);
  const creatableRows = rows.slice(0, 1500).filter(p => !p.linked && !p.suggestions.length && !/deleted in ERP/.test(p.model));
  // One tick column for every row: rows with a website match get linked, rows without one get a new listing.
  const actionable = selectable.length + creatableRows.length;
  const tickedShown = selectable.filter(p => chosen[p.productId]).length + creatableRows.filter(p => createSel[p.productId]).length;
  const allTicked = actionable > 0 && tickedShown === actionable;
  const nChosen = Object.keys(chosen).length;
  const sugOf = (p: Cand, v: string) => p.suggestions.find(g => g.variantId === v);

  const tick = (p: Cand, on: boolean, variantId = chosen[p.productId] ?? p.suggestions[0]?.variantId) => setChosen(c => {
    const n = { ...c };
    if (on && variantId) n[p.productId] = variantId; else delete n[p.productId];
    return n;
  });
  const tickAll = (on: boolean, onlyExact = false) => {
    setChosen(c => {
      const n = { ...c };
      for (const p of selectable) {
        if (on && (!onlyExact || exact(p))) n[p.productId] = n[p.productId] ?? p.suggestions[0].variantId;
        if (!on) delete n[p.productId];
      }
      return n;
    });
    if (onlyExact) return; // "exact matches" never includes new listings
    setCreateSel(c => {
      const n = { ...c };
      for (const p of creatableRows) { if (on) n[p.productId] = true; else delete n[p.productId]; }
      return n;
    });
  };
  const linkSelected = async (noConfirm = false) => {
    const pairs = Object.entries(chosen).map(([productId, variantId]) => ({ productId, variantId }));
    const byId = new Map(data.products.map(p => [p.productId, p]));
    const notExact = pairs.filter(x => (sugOf(byId.get(x.productId)!, x.variantId)?.score ?? 0) < 99).length;
    const dupes = pairs.length - new Set(pairs.map(x => x.variantId)).size;
    if (notExact && noConfirm && !confirm(`⚠ ${notExact} of the products to link are NOT exact matches (only similar names) — make sure you checked them. Link anyway?`)) return;
    if (!noConfirm && !confirm(`Link ${pairs.length} selected products?` + (notExact ? `\n\n⚠ ${notExact} of them are NOT exact matches (only similar names) — make sure you checked them.` : '') + (dupes ? `\n\n⚠ ${dupes} website products are chosen twice — those will be skipped.` : ''))) return;
    setSaving(true);
    try {
      const r: any = await api('/shopify/links/bulk', { method: 'POST', body: JSON.stringify({ pairs }) }, true, 120_000);
      const names = new Map(data.products.map(p => [p.productId, p.model]));
      const failed = new Set((r.problems ?? []).map((x: any) => x.productId));
      markLinked(pairs.filter(x => !failed.has(x.productId)).map(x => ({ ...x, name: nameOf(x.productId, x.variantId) })));
      setChosen({}); onChange(); load();
      alert(`Linked ${r.linked}.` + (r.skipped ? `\nSkipped ${r.skipped}:\n` + r.problems.slice(0, 15).map((x: any) => `• ${names.get(x.productId) ?? x.productId}: ${x.reason}`).join('\n') : ''));
    } catch (e: any) { alert(e?.message || 'Could not link'); }
    finally { setSaving(false); }
  };
  // Shown as linked at once; the server's answer then confirms it (or the row is put back).
  const markLinked = (pairs: { productId: string; variantId: string; name: string }[]) => setData(d => d && ({
    ...d,
    products: d.products.map(p => {
      const x = pairs.find(y => y.productId === p.productId);
      if (x) return { ...p, linked: { variantId: x.variantId, name: x.name, missing: false, check: false, syncStock: true, syncPrice: true }, suggestions: [], takenMatch: null };
      // a link moved away from this product
      if (p.linked && pairs.some(y => y.variantId === p.linked!.variantId)) return { ...p, linked: null };
      return p;
    }),
    variants: d.variants.map(v => { const x = pairs.find(y => y.variantId === v.variantId); return x ? { ...v, linkedTo: { productId: x.productId, model: d.products.find(p => p.productId === x.productId)?.model ?? '' } } : v; }),
  }));
  const nameOf = (productId: string, variantId: string) => {
    const p = data.products.find(x => x.productId === productId);
    return p?.suggestions.find(g => g.variantId === variantId)?.name ?? data.variants.find(v => v.variantId === variantId)?.name ?? '…';
  };
  const link = async (productId: string, variantId: string) => {
    const before = data;
    const holder = data.variants.find(v => v.variantId === variantId)?.linkedTo;
    const me = data.products.find(p => p.productId === productId);
    const move = !!holder && holder.productId !== productId;
    if (move && !confirm(`This website item is linked to "${holder!.model}".\n\nMove the link to "${me?.model}"? "${holder!.model}" will stop syncing until it is linked again.`)) return;
    if (!move && me?.linked && me.linked.variantId !== variantId && !confirm(`Change the link of "${me.model}"\nfrom: ${me.linked.name}\nto: ${nameOf(productId, variantId)}?`)) return;
    markLinked([{ productId, variantId, name: nameOf(productId, variantId) }]);
    setPicking(null); setChosen(c => { const n = { ...c }; delete n[productId]; return n; });
    try { await api(`/shopify/links/${productId}`, { method: 'PUT', body: JSON.stringify({ variantId, move }) }); onChange(); load(); }
    catch (e: any) { setData(before); alert(e?.message || 'Could not link'); }
  };
  // Same phone under another EAN: its stock is added to the website item another product is linked to.
  const addStock = async (productId: string, variantId: string, mainModel: string) => {
    const me = data.products.find(p => p.productId === productId);
    if (!confirm(`"${me?.model}" is the same phone as "${mainModel}" (another EAN)?\n\nIts stock will be added to that website item — the website shows both together. The price keeps following "${mainModel}".`)) return;
    setPicking(null);
    try { await api(`/shopify/links/${productId}/extra`, { method: 'POST', body: JSON.stringify({ variantId }) }); onChange(); load(); }
    catch (e: any) { alert(e?.message || 'Could not add'); }
  };
  const removeStock = async (productId: string) => {
    if (!confirm('Stop adding this product’s stock to that website item?')) return;
    try { await api(`/shopify/links/${productId}/extra`, { method: 'DELETE' }); onChange(); load(); }
    catch (e: any) { alert(e?.message || 'Could not remove'); }
  };
  // A size / colour the website product doesn't have yet: added there as a new variant, then linked.
  const addVariant = async (p: Cand) => {
    if (!p.addTo) return;
    if (!confirm(`Add "${p.model}" to the website product "${p.addTo.title}" as a new variant?\n\nIt gets the website's own size/colour wording and that colour's photo, its EAN, SKU and MRP, its stock (${p.stock}), and the store price when there is a safe one (else its MRP). It is linked straight away and goes live on the website.`)) return;
    setAdding(p.productId);
    try {
      const r = await api<{ name: string; price: number; priceFrom: string; qty: number; photo: boolean }>(`/shopify/links/${p.productId}/add-variant`, { method: 'POST', body: JSON.stringify({ shopifyProductId: p.addTo.shopifyProductId }) });
      alert(`Added on the website: ${r.name}\nPrice ₹${r.price} (${r.priceFrom === 'MRP' ? 'its MRP — no safe store price yet' : `from ${STORE_LABEL[r.priceFrom] ?? r.priceFrom}`}) · stock ${r.qty}${r.photo ? '' : ' · no photo of this colour on that product — add one on Shopify'}`);
      onChange(); load();
    } catch (e: any) { alert(e?.message || 'Could not add'); }
    finally { setAdding(null); }
  };
  // The admin looked: the link is right (website colour name differs, etc.) — not flagged again for this website item.
  const verify = async (p: Cand) => {
    if (!p.linked) return;
    if (!confirm(`"${p.model}" ↔ website "${p.linked.name}" is the same product?\n\nIt won't be flagged again (unless it is linked to another website item).`)) return;
    const before = data;
    setData(d => d && ({ ...d, products: d.products.map(x => x.productId === p.productId && x.linked ? { ...x, linked: { ...x.linked, check: false } } : x) }));
    try { await api(`/shopify/links/${p.productId}/verify`, { method: 'POST', body: JSON.stringify({ ok: true }) }); onChange(); }
    catch (e: any) { setData(before); alert(e?.message || 'Could not save'); }
  };
  const unlink = async (productId: string) => {
    if (!confirm('Unlink? The sync will stop changing this product on the website.')) return;
    try { await api(`/shopify/links/${productId}`, { method: 'DELETE' }); onChange(); load(); }
    catch (e: any) { alert(e?.message || 'Could not unlink'); }
  };
  const flag = async (productId: string, f: Record<string, boolean>) => {
    const before = data;
    setData(d => d && ({ ...d, products: d.products.map(p => p.productId === productId && p.linked ? { ...p, linked: { ...p.linked, ...f } } : p) }));
    try { await api(`/shopify/links/${productId}`, { method: 'PATCH', body: JSON.stringify(f) }); }
    catch (e: any) { setData(before); alert(e?.message || 'Could not save'); }
  };
  const exactCount = data.products.filter(exact).length;
  const checkCount = data.products.filter(p => p.linked?.check || p.linked?.missing).length;
  // Website products for "Choose…": every typed word must match; opens on the product's brand.
  const pickList = (() => {
    const words = pickQ.toLowerCase().split(/\s+/).filter(Boolean);
    // Every website item (also linked ones — they can be moved); words may match name, SKU, brand or barcode.
    // "II" and "2" are the same model number ("Emberton II" = "Emberton 2").
    const roman: Record<string, string> = { ii: '2', iii: '3', iv: '4', v: '5' };
    const norm = (t: string) => t.toLowerCase().replace(/\b(ii|iii|iv|v)\b/g, m => roman[m]);
    return data.variants.filter(v => { const t = norm(`${v.name} ${v.sku ?? ''} ${v.vendor ?? ''} ${v.barcode ?? ''}`); return words.every(w => t.includes(norm(w))); })
      .sort((a, b) => Number(!!a.linkedTo) - Number(!!b.linkedTo)).slice(0, 60);
  })();
  // Rows with no website product at all: these can get a new listing.
  const nCreate = Object.keys(createSel).length;
  // One button for the whole selection: link the matched ones, then start listings for the rest.
  const applySelected = async () => {
    const parts = [nChosen ? `link ${nChosen} product(s) to their website product` : '', nCreate ? `create new website listings for ${nCreate} product(s)` : ''].filter(Boolean).join(' and ');
    if (!confirm(`This will ${parts}.\n\nNew listings: all colours/variants from the store in the brand's price rule, price from that store, stock from the ERP — published straight away. Nothing is created without a safe price and at least one photo.\n\nContinue?`)) return;
    if (nChosen) await linkSelected(true);
    if (nCreate) await createListings(Object.keys(createSel), true);
  };
  const createListings = async (ids: string[], noConfirm = false) => {
    if (!ids.length) return;
    if (!noConfirm && !confirm(`Create ${ids.length === 1 ? 'a new website listing' : `website listings for ${ids.length} products`}?\n\nOne listing per model + variant with every colour as an option. Photos and highlights are read from the store in that brand's price rule; price (same for all colours), MRP, stock and specs come from the ERP. It is published straight away and linked. Nothing is created without a safe price and at least one photo.`)) return;
    setSaving(true);
    try {
      const r: any = await api('/shopify/listings', { method: 'POST', body: JSON.stringify({ productIds: ids }) }, true, 60_000);
      setCreateSel({}); onChange();
      alert(`${r.queued} listing(s) started — follow them in the "New listings" tab (usually a few minutes).` + (r.problems?.length ? `\n\nNot started:\n` + r.problems.slice(0, 15).map((x: any) => `• ${x.name}: ${x.reason}`).join('\n') : ''));
    } catch (e: any) { alert(e?.message || 'Could not start'); }
    finally { setSaving(false); }
  };
  const sel = field;

  return (
    <>
    <div style={card}>
      <SearchBox value={qtext} onChange={setQtext} placeholder="Search name, brand, EAN…" />
      <FilterRow style={{ marginBottom: 10 }}>
        {([['todo', 'In stock, not linked'], ['exact', `Exact matches (${exactCount})`], ['linked', 'Linked'], ['check', `⚠ Check links (${checkCount})`], ['all', 'All']] as const).map(([k, l]) =>
          <TogglePill key={k} on={filter === k} tone={k === 'check' ? 'amber' : undefined} onClick={() => setFilter(k)}>{l}</TogglePill>)}
      </FilterRow>
      <FilterRow style={{ marginBottom: 10 }}>
        <FilterPill label="Category" value={cat} icon={FilterIcon.category} onChange={setCat} options={[['', 'All Categories'], ...categories.map(c => [c, c] as FilterOption)]} />
        <FilterPill label="Brand" value={brand} icon={FilterIcon.brand} onChange={setBrand} options={[['', 'All Brands'], ...brands.map(b => [b, b] as FilterOption)]} />
        {(cat || brand || qtext) && <ClearPill onClick={() => { setCat(''); setBrand(''); setQtext(''); }} />}
        <button style={{ ...btn(), ...sm }} disabled={refreshing} title="Read the website products again (after adding or changing products on Shopify)" onClick={() => load(true)}>
          {refreshing ? '⟳ Updating…' : '⟳ Refresh from Shopify'}
        </button>
        {data.shopifyReadAt && <span style={{ fontSize: 11.5, color: M.color.faint }}>website read {Math.max(0, Math.round((Date.now() - data.shopifyReadAt) / 60000))} min ago</span>}
        {exactCount > 0 && !cat && !brand && <button style={btn()} onClick={async () => {
          if (!confirm(`Link all ${exactCount} exact matches (every category)? Check a few in "Exact matches" first.`)) return;
          try { const r: any = await api('/shopify/links/confirm-exact', { method: 'POST' }, true, 120_000); await load(); onChange(); alert(`Linked ${r.linked}. Left for you to check: ${r.skipped}.`); }
          catch (e: any) { alert(e?.message || 'Failed'); }
        }}>✓ Link all exact matches</button>}
      </FilterRow>

      {actionable > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '8px 10px', marginBottom: 8, background: nChosen || nCreate ? M.color.brandBg : '#f8fafc', borderRadius: 8, position: 'sticky', top: 0, zIndex: 2 }}>
          <span style={{ fontSize: 13 }}>
            <b>{nChosen + nCreate}</b> selected
            {(nChosen > 0 || nCreate > 0) && <span style={{ color: M.color.muted }}> — {nChosen} to link with a website product, {nCreate} need a new listing</span>}
          </span>
          {selectable.length > 0 && <button style={{ ...btn(), ...sm }} onClick={() => tickAll(true, true)}>Select exact matches shown</button>}
          <button style={{ ...btn(), ...sm }} onClick={() => tickAll(true)}>Select all shown ({actionable})</button>
          {(nChosen > 0 || nCreate > 0) && <button style={{ ...btn(), ...sm }} onClick={() => { setChosen({}); setCreateSel({}); }}>Clear selection</button>}
          <button style={{ ...btn(true), marginLeft: 'auto' }} disabled={!(nChosen + nCreate) || saving} onClick={applySelected}>
            {saving ? 'Working…' : `✓ Apply to selected (${nChosen + nCreate})`}
          </button>
        </div>
      )}
      <div style={hint}>{rows.length} shown · tick a row to select its top match, or click a different match to choose it · Shopify products not linked here are never changed.</div>
    </div>
      <div style={tableBox}>
        <table className="m-cards" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr>
            <th style={{ ...th, width: 34 }}> <input type="checkbox" style={tickBox} title="Select all shown" checked={allTicked} disabled={!actionable} onChange={e => tickAll(e.target.checked)} /></th>
            <th style={th}>ERP product</th><th style={th}>Stock</th><th style={th}>Website product</th><th style={th}></th></tr></thead>
          <tbody>
            {rows.slice(0, 1500).map(p => {
              const pick = chosen[p.productId];
              return (
              <Fragment key={p.productId}>
              <tr style={{ background: pick ? '#f5f9ff' : undefined }}>
                <td style={td}>
                  {!p.linked && p.suggestions.length > 0 && <input type="checkbox" style={tickBox} checked={!!pick} onChange={e => tick(p, e.target.checked)} />}
                  {!p.linked && !p.alsoIn && !p.suggestions.length && !/deleted in ERP/.test(p.model) && <input type="checkbox" style={tickBox} title="Select for a new website listing" checked={!!createSel[p.productId]}
                    onChange={e => setCreateSel(c => { const n = { ...c }; if (e.target.checked) n[p.productId] = true; else delete n[p.productId]; return n; })} />}
                </td>
                <td style={td}><b>{p.model}</b><div style={{ fontSize: 11.5, color: M.color.muted }}>{p.brand} · {p.category ?? ''} · {p.ean}</div></td>
                <td style={td}>{p.stock}</td>
                <td style={td}>
                  {p.linked ? (
                    <>
                      <div style={{ color: p.linked.missing || p.linked.check ? M.color.bad : M.color.ink }}>🔗 {p.linked.adminUrl
                        ? <a href={p.linked.adminUrl} target="_blank" rel="noreferrer" title="Open this variant in Shopify admin" style={{ color: 'inherit' }}>{p.linked.name}</a> : p.linked.name}</div>
                      {(p.linked.sku || p.linked.barcode) && <div style={{ fontSize: 11.5, color: M.color.muted }}>{[p.linked.sku && `SKU ${p.linked.sku}`, p.linked.barcode && `EAN ${p.linked.barcode}`].filter(Boolean).join(' · ')}</div>}
                      {(p.linked.adminUrl || p.linked.websiteUrl) && <div style={{ fontSize: 12, marginTop: 3, display: 'flex', gap: 12 }}>
                        {p.linked.adminUrl && <a href={p.linked.adminUrl} target="_blank" rel="noreferrer">Open in Shopify ↗</a>}
                        {p.linked.websiteUrl && <a href={p.linked.websiteUrl} target="_blank" rel="noreferrer">View on website ↗</a>}</div>}
                      {p.linked.check && <div style={{ fontSize: 11.5, color: M.color.bad }}>⚠ colour/variant in the ERP name is not in the website name — check: if it is the same phone press ✓ Link is correct, else Unlink / Change…</div>}
                      {!!p.linked.extras?.length && <div style={{ fontSize: 12, marginTop: 4, padding: '4px 8px', background: '#f0fdf4', borderRadius: 6, color: M.color.ink }}>
                        ➕ Stock also counted from: {p.linked.extras.map(e => `${e.model} (${e.stock})`).join(', ')} · website gets <b>{p.linked.totalStock}</b></div>}
                      <div style={{ fontSize: 12, marginTop: 4, display: 'flex', gap: 12 }}>
                        <label style={flagLabel}><input type="checkbox" style={tickBox} checked={p.linked.syncStock} onChange={e => flag(p.productId, { syncStock: e.target.checked })} /> stock</label>
                        <label style={flagLabel}><input type="checkbox" style={tickBox} checked={p.linked.syncPrice} onChange={e => flag(p.productId, { syncPrice: e.target.checked })} /> price</label>
                      </div>
                    </>
                  ) : p.suggestions.length ? p.suggestions.map(g => (
                    <label key={g.variantId} style={{ display: 'flex', flexDirection: 'row', gap: 8, alignItems: 'center', marginBottom: 4, cursor: 'pointer', textAlign: 'left', fontSize: 13 }}>
                      <input type="radio" style={tickBox} name={`pick-${p.productId}`} checked={pick === g.variantId} onChange={() => tick(p, true, g.variantId)} />
                      <span style={{ fontWeight: pick === g.variantId ? 700 : 400 }}>{g.name}</span>
                      <span style={{ fontSize: 11, color: g.score >= 99 ? M.color.good : M.color.warn, whiteSpace: 'nowrap' }}>{g.why}{g.status !== 'ACTIVE' ? ` · ${g.status.toLowerCase()}` : ''}</span>
                      <button style={{ ...btn(g.score >= 99), ...sm, marginLeft: 'auto' }} onClick={e => { e.preventDefault(); link(p.productId, g.variantId); }}>Link</button>
                    </label>
                  )) : p.alsoIn ? <div style={{ fontSize: 12.5 }}>
                    <div>➕ Stock added to <b>{p.alsoIn.name}</b></div>
                    {p.alsoIn.main && <div style={{ fontSize: 11.5, color: M.color.muted, marginTop: 2 }}>same phone as {p.alsoIn.main.model} (linked there; the price follows it)</div>}
                  </div> : p.takenMatch ? <div style={{ fontSize: 12.5 }}>
                    <div>On the website as <b>{p.takenMatch.name}</b> <span style={{ fontSize: 11, color: M.color.muted }}>({p.takenMatch.why})</span></div>
                    <div style={{ color: M.color.warn, marginTop: 2 }}>🔗 already linked to <b>{p.takenMatch.linkedTo.model}</b></div>
                    <div style={{ ...bar, marginTop: 6 }}>
                      <button style={{ ...btn(true), ...sm }} title="Same phone, another EAN: the website shows both products' stock together" onClick={() => addStock(p.productId, p.takenMatch!.variantId, p.takenMatch!.linkedTo.model)}>➕ Same phone — add its stock here</button>
                      <button style={{ ...btn(), ...sm }} onClick={() => link(p.productId, p.takenMatch!.variantId)}>Move link here</button>
                    </div>
                  </div> : <div style={{ color: M.color.faint }}>Not on the website yet
                    {!/deleted in ERP/.test(p.model) && <div style={{ ...bar, marginTop: 6 }}>
                      {p.addTo && <button style={{ ...btn(true), ...sm, ...ok }} disabled={adding === p.productId} title={`Add this size / colour to “${p.addTo.title}” on the website`} onClick={() => addVariant(p)}>{adding === p.productId ? 'Adding…' : `➕ Add to “${p.addTo.title}”`}</button>}
                      <button style={{ ...btn(), ...sm, color: M.color.good, borderColor: '#86efac' }} disabled={saving} onClick={() => createListings([p.productId])}>🆕 Create listing</button>
                    </div>}</div>}
                  {picking === p.productId && (
                    <div style={{ marginTop: 6, padding: 8, background: '#f8fafc', borderRadius: 8 }}>
                      <input autoFocus placeholder="Search website products" value={pickQ} onChange={e => setPickQ(e.target.value)} style={{ padding: 6, width: '100%', marginBottom: 6 }} />
                      {!pickList.length && <div style={{ fontSize: 12.5, color: M.color.muted, padding: '4px 2px' }}>No website product matches “{pickQ}”. {pickQ.toLowerCase() === p.brand.toLowerCase() ? `${p.brand} has no products on the website yet — use 🆕 Create listing.` : 'Try fewer words.'}</div>}
                      {pickList.map(v => { const mine = v.linkedTo?.productId === p.productId; return <div key={v.variantId} style={{ display: 'flex', gap: 8, marginBottom: 4, alignItems: 'center' }}>
                        <button style={{ ...btn(), ...sm }} disabled={mine} onClick={() => link(p.productId, v.variantId)}>{mine ? 'Linked' : v.linkedTo ? 'Move here' : 'Link'}</button>
                        {v.linkedTo && !mine && !p.linked && <button style={{ ...btn(), ...sm }} title="Same phone, another EAN: add its stock to this website item" onClick={() => addStock(p.productId, v.variantId, v.linkedTo!.model)}>➕ Add stock here</button>}
                        <span style={{ fontSize: 12.5 }}>{v.name} <span style={{ color: M.color.faint }}>{[v.sku, v.barcode && `EAN ${v.barcode}`].filter(Boolean).join(' · ')}</span>
                          {v.linkedTo && !mine && <div style={{ fontSize: 11.5, color: M.color.warn }}>🔗 linked to {v.linkedTo.model}</div>}</span></div>; })}
                    </div>
                  )}
                </td>
                <td style={td}>
                  <button style={{ ...btn(chainOf === p.productId), ...sm, marginBottom: 6 }} title="See the whole chain: ERP → website → Market Prices → store page → price" onClick={() => setChainOf(chainOf === p.productId ? null : p.productId)}>⛓ Chain</button>
                  {p.linked ? <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {p.linked.check && <button style={{ ...btn(true), ...sm, ...ok }} title="Same product — don't flag this link again" onClick={() => verify(p)}>✓ Link is correct</button>}
                      <button style={{ ...btn(), ...sm }} title="Link this ERP product to a different website item" onClick={() => { setPicking(picking === p.productId ? null : p.productId); setPickQ(p.brand); }}>Change…</button>
                      <button style={{ ...btn(false, true), ...sm }} onClick={() => unlink(p.productId)}>Unlink</button></div>
                    : p.alsoIn ? <button style={{ ...btn(false, true), ...sm }} onClick={() => removeStock(p.productId)}>Remove</button>
                    : <button style={{ ...btn(), ...sm }} onClick={() => { setPicking(picking === p.productId ? null : p.productId); setPickQ(p.brand); }}>Choose…</button>}
                </td>
              </tr>
              {chainOf === p.productId && <tr><td colSpan={5} style={{ ...td, background: '#f8fafc', padding: 12 }}>
                <ChainPanel productId={p.productId} onChanged={() => { onChange(); load(); }} onClose={() => setChainOf(null)}
                  onChangeLink={() => { setPicking(p.productId); setPickQ(p.brand); }} onRemoveExtra={() => removeStock(p.productId)} />
              </td></tr>}
              </Fragment>
            ); })}
          </tbody>
        </table>
        {rows.length > 1500 && <div style={{ padding: 10, fontSize: 12.5, color: M.color.muted }}>Showing first 1500 — use the category / brand filters to narrow down.</div>}
      </div>
    </>
  );
}

// ── Price rules ───────────────────────────────────────────────────────────
function RulesTab() {
  const [d, setD] = useState<{ rules: { brand: string; store: string }[]; brands: string[]; stores: string[] } | null>(null);
  const load = () => api<any>('/shopify/rules').then(setD).catch(e => alert(e?.message));
  useEffect(() => { load(); }, []);
  const ruleOf = useMemo(() => new Map((d?.rules ?? []).map(r => [r.brand.trim().toLowerCase(), r.store])), [d]);
  if (!d) return <div style={card}>Loading…</div>;
  const set = async (brand: string, store: string) => {
    try { setD(await api<any>('/shopify/rules', { method: 'PUT', body: JSON.stringify({ brand, store: store || null }) })); }
    catch (e: any) { alert(e?.message || 'Could not save'); }
  };
  return (
    <div style={card}>
      <div style={{ fontSize: 13, color: M.color.muted, marginBottom: 10 }}>
        Choose whose price the website follows for each brand. “Don’t change” leaves that brand’s website prices as they are. Prices come from Market Prices (selling price on the page, bank offers not deducted).
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 8 }}>
        {d.brands.map(b => {
          const cur = ruleOf.get(b.trim().toLowerCase()) ?? '';
          return (
            <div key={b} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', border: `1px solid ${cur ? '#93c5fd' : M.color.line}`, borderRadius: 8, background: cur ? M.color.brandBg : '#fff' }}>
              <span style={{ flex: 1, fontWeight: 700, fontSize: 13 }}>{b}</span>
              <select value={cur} onChange={e => set(b, e.target.value)} style={{ padding: 5, borderRadius: 6 }}>
                <option value="">Don’t change</option>
                {d.stores.map(s => <option key={s} value={s}>{STORE_LABEL[s] ?? s}</option>)}
              </select>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Dry run & log ─────────────────────────────────────────────────────────
function RunTab({ st, ready, reload }: { st: Status; ready: boolean; reload: () => void }) {
  const [summary, setSummary] = useState<RunSummary | null>(st.lastRun);
  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [running, setRunning] = useState(false);
  const [show, setShow] = useState<'changes' | 'all'>('changes');
  const loadRun = (id: string) => api<LogRow[]>(`/shopify/log?runId=${encodeURIComponent(id)}&limit=2000`).then(setRows);
  useEffect(() => { if (st.lastRun) loadRun(st.lastRun.runId); else api<LogRow[]>('/shopify/log').then(setRows); }, []);
  const go = async (dry: boolean) => {
    if (!dry && !confirm('Apply these changes to the website now?')) return;
    setRunning(true);
    try { const r = await api<RunSummary>('/shopify/run', { method: 'POST', body: JSON.stringify({ dry }) }, true, 180_000); setSummary(r); await loadRun(r.runId); reload(); }
    catch (e: any) { alert(e?.message || 'Run failed'); }
    finally { setRunning(false); }
  };
  const shown = (rows ?? []).filter(r => show === 'all' || r.status !== 'skipped');
  const tone = (s: string) => (s === 'applied' ? M.color.good : s === 'failed' ? M.color.bad : s === 'held' ? M.color.warn : s === 'planned' ? M.color.brand : M.color.muted);

  return (
    <>
      <div style={card}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button style={btn(true)} disabled={!ready || running} onClick={() => go(true)}>{running ? 'Working…' : '▶ Dry run (changes nothing)'}</button>
          <button style={btn()} disabled={!ready || running || !summary?.dry} title="Only after a dry run" onClick={() => go(false)}>Apply now</button>
          {!ready && <span style={{ fontSize: 12.5, color: M.color.warn }}>Finish Setup first.</span>}
        </div>
        {summary && (
          <div style={{ marginTop: 12, fontSize: 13 }}>
            <b>{summary.dry ? 'Dry run' : 'Live run'}</b> · {when(summary.at)} · {summary.linked} linked ·{' '}
            <span style={{ color: M.color.brand }}>{summary.stockChanges} stock</span> ·{' '}
            <span style={{ color: M.color.brand }}>{summary.priceChanges} price</span> ·{' '}
            <span style={{ color: M.color.warn }}>{summary.held} held</span> ·{' '}
            <span style={{ color: summary.failed ? M.color.bad : M.color.muted }}>{summary.failed} failed</span> · {summary.skipped} skipped
          </div>
        )}
        {st.lastLiveRun && <div style={{ fontSize: 12, color: M.color.muted, marginTop: 4 }}>Last change made on the website: {when(st.lastLiveRun.at)} ({st.lastLiveRun.trigger})</div>}
      </div>
      <div style={card}>
        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
          <button style={{ ...btn(show === 'changes'), ...sm }} onClick={() => setShow('changes')}>Changes</button>
          <button style={{ ...btn(show === 'all'), ...sm }} onClick={() => setShow('all')}>Include skipped</button>
        </div>
        {!rows ? 'Loading…' : !shown.length ? <span style={{ color: M.color.muted }}>Nothing to change — website already matches.</span> : (
          <div style={{ ...tableBox, marginBottom: 0, maxHeight: '60vh' }}>
            <table className="m-cards" style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr><th style={th}>Product</th><th style={th}>What</th><th style={th}>Website now</th><th style={th}>New</th><th style={th}>Status</th><th style={th}>Why</th></tr></thead>
              <tbody>{shown.map(r => (
                <tr key={r.id}>
                  <td style={td}>{r.name}</td>
                  <td style={td}>{r.kind}</td>
                  <td style={td}>{r.kind === 'price' ? rs(r.oldValue as any) : r.oldValue}</td>
                  <td style={td}><b>{r.kind === 'price' ? rs(r.newValue as any) : r.newValue}</b></td>
                  <td style={{ ...td, color: tone(r.status), fontWeight: 700 }}>{r.status}</td>
                  <td style={{ ...td, fontSize: 12, color: M.color.muted }}>{r.reason}</td>
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

// ── Holds ─────────────────────────────────────────────────────────────────
/** Same rule as the server: ERP MRP if above the price, else the store page's MRP if believable. */
const newMrpOf = (h: Hold): { mrp: number | null; fromStore: boolean } => {
  if (h.mrp && Math.round(h.mrp) > h.proposedPrice) return { mrp: Math.round(h.mrp), fromStore: false };
  if (h.storeMrp && Math.round(h.storeMrp) > h.proposedPrice && h.storeMrp <= h.proposedPrice * 1.6) return { mrp: Math.round(h.storeMrp), fromStore: true };
  return { mrp: null, fromStore: false };
};
interface Below { productId: string; model: string; brand: string; price: number; cost: number; mrp: number | null; qty: number; store: string | null; storePrice: number | null; storeUrl: string | null; suggest: number; websiteUrl: string | null }
/** On sale on the website below cost: Approve = the price is fine (not asked again for it), Reject = put another price. */
function BelowCost({ reload }: { reload: () => void }) {
  const [rows, setRows] = useState<Below[] | null>(null);
  const [err, setErr] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [price, setPrice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const load = () => api<Below[]>('/shopify/below-cost', {}, true, 120_000).then(r => { setRows(r); setErr(''); setSel(p => new Set([...p].filter(id => r.some(x => x.productId === id)))); }).catch(e => setErr(e?.message || 'Could not load'));
  useEffect(() => { load(); }, []);
  if (err) return <div style={{ ...card, color: M.color.bad }}>Below cost: {err} <button style={{ ...btn(), ...sm, marginLeft: 8 }} onClick={load}>Try again</button></div>;
  if (!rows?.length) return null;
  const newPrice = (r: Below) => Number(price[r.productId] ?? r.suggest);
  const go = async (what: 'keep' | 'set', list: Below[]) => {
    const lines = list.slice(0, 15).map(r => what === 'keep' ? `• ${r.model}: stays ${rs(r.price)} (cost ${rs(r.cost)})` : `• ${r.model}: ${rs(r.price)} → ${rs(newPrice(r))}`).join('\n') + (list.length > 15 ? `\n…and ${list.length - 15} more` : '');
    if (!confirm(what === 'keep' ? `Keep selling below cost?\n\n${lines}\n\nNot asked again unless the price goes lower or the cost goes up.` : `Change the website price?\n\n${lines}`)) return;
    setBusy(what === 'keep' ? 'Saving…' : 'Changing the website price…');
    try {
      const r = await api<{ done: number; failed: { productId: string; reason: string }[] }>(`/shopify/below-cost/${what}`, { method: 'POST', body: JSON.stringify({ items: list.map(x => ({ productId: x.productId, price: what === 'keep' ? x.price : newPrice(x) })) }) }, true, 180_000);
      if (r.failed.length) alert(`${r.done} done, ${r.failed.length} not done:\n${r.failed.slice(0, 10).map(f => `• ${rows.find(x => x.productId === f.productId)?.model ?? f.productId}: ${f.reason}`).join('\n')}`);
      setSel(new Set()); await load(); reload();
    } catch (e: any) { alert(e?.message || 'Failed'); } finally { setBusy(''); }
  };
  const all = rows.every(r => sel.has(r.productId));
  const picked = rows.filter(r => sel.has(r.productId));
  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ ...card, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', borderColor: '#fca5a5' }}>
        <div style={{ flex: '1 1 260px', fontSize: 13, color: M.color.muted }}><b style={{ color: M.color.bad }}>{rows.length} product(s) on sale below cost.</b> Approve = this price is fine. Reject = put the new price shown (you can change it). They stay on sale until you decide.</div>
        <button style={btn()} disabled={!!busy} onClick={() => setSel(all ? new Set() : new Set(rows.map(r => r.productId)))}>{all ? 'Clear selection' : `Select all (${rows.length})`}</button>
        <button style={btn(true)} disabled={!!busy || !picked.length} onClick={() => go('keep', picked)}>Approve selected ({picked.length})</button>
        <button style={btn(false, true)} disabled={!!busy || !picked.length} onClick={() => go('set', picked)}>Reject selected ({picked.length})</button>
        {busy && <div style={{ width: '100%', fontSize: 13, color: M.color.brand, fontWeight: 700 }}>{busy}</div>}
      </div>
      <div style={{ ...tableBox, maxHeight: '55vh' }}>
        <table className="m-cards" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr><th style={{ ...th, width: 34 }}><input type="checkbox" style={tickBox} aria-label="Select all" checked={all} onChange={() => setSel(all ? new Set() : new Set(rows.map(r => r.productId)))} /></th>
            {['Product', 'Website price', 'Cost', 'Loss', 'Brand’s price store', 'New price if rejected', ''].map((h, i) => <th key={i} style={th}>{h}</th>)}</tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.productId} style={sel.has(r.productId) ? { background: '#fff7ed' } : undefined}>
              <td style={td}><input type="checkbox" style={tickBox} aria-label={`Select ${r.model}`} checked={sel.has(r.productId)} onChange={() => setSel(p => { const n = new Set(p); n.has(r.productId) ? n.delete(r.productId) : n.add(r.productId); return n; })} /></td>
              <td style={td} data-label="Product"><b>{r.model}</b><div style={{ fontSize: 11.5, color: M.color.muted }}>{r.brand} · {r.qty} on the website</div>
                {r.websiteUrl && <div style={{ fontSize: 12, marginTop: 2 }}><a href={r.websiteUrl} target="_blank" rel="noreferrer">View on website ↗</a></div>}</td>
              <td style={td} data-label="Website price" data-short=""><b>{rs(r.price)}</b></td>
              <td style={td} data-label="Cost" data-short="">{rs(Math.round(r.cost))}</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }} data-label="Loss" data-short=""><b className="chg-down">−{rs(Math.round(r.cost - r.price))}</b>{r.qty > 1 && <div style={{ fontSize: 11.5, color: M.color.muted }}>each</div>}</td>
              <td style={td} data-label="Brand’s price store">{r.storePrice ? <>{r.storeUrl ? <a href={r.storeUrl} target="_blank" rel="noreferrer">{STORE_LABEL[r.store!] ?? r.store} ↗</a> : STORE_LABEL[r.store!] ?? r.store} {rs(r.storePrice)}</> : <span style={{ color: M.color.muted }}>{r.store ? `${STORE_LABEL[r.store] ?? r.store}: no current price` : 'No price rule'}</span>}</td>
              <td style={td} data-label="New price if rejected"><input type="number" inputMode="numeric" aria-label={`New price of ${r.model}`} value={price[r.productId] ?? String(r.suggest)} onChange={e => setPrice(p => ({ ...p, [r.productId]: e.target.value }))} style={{ ...field, minWidth: 100, width: 110 }} /></td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>
                <button style={{ ...btn(true), ...sm, marginRight: 6 }} disabled={!!busy} onClick={() => go('keep', [r])}>Approve</button>
                <button style={{ ...btn(false, true), ...sm }} disabled={!!busy} onClick={() => go('set', [r])}>Reject</button>
              </td>
            </tr>))}</tbody>
        </table>
      </div>
    </div>
  );
}

function HoldsTab({ reload }: { reload: () => void }) {
  const [rows, setRows] = useState<Hold[] | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => api<Hold[]>('/shopify/holds').then(r => { setRows(r); setSel(prev => new Set([...prev].filter(id => r.some(h => h.productId === id)))); }).catch(e => alert(e?.message));
  useEffect(() => { load(); }, []);
  const act = async (id: string, what: 'approve' | 'reject') => {
    setBusy(what === 'approve' ? 'Changing the website price…' : 'Rejecting…');
    try { await api(`/shopify/holds/${id}/${what}`, { method: 'POST' }); await load(); reload(); }
    catch (e: any) { alert(e?.message || 'Failed'); } finally { setBusy(null); }
  };
  const bulk = async (what: 'approve' | 'reject') => {
    const ids = [...sel];
    const list = (rows ?? []).filter(h => sel.has(h.productId));
    const msg = what === 'approve'
      ? `Set the website price of ${ids.length} product(s)?\n\n${list.slice(0, 15).map(h => { const m = newMrpOf(h); return `• ${h.model}: ${rs(h.currentPrice)} → ${rs(h.proposedPrice)}${m.fromStore ? ` (MRP → ${rs(m.mrp)})` : ''}`; }).join('\n')}${list.length > 15 ? `\n…and ${list.length - 15} more` : ''}`
      : `Reject ${ids.length} price change(s)? The website keeps its current prices, and these exact prices won't be proposed again.`;
    if (!confirm(msg)) return;
    setBusy(what === 'approve' ? `Changing ${ids.length} website price(s)…` : `Rejecting ${ids.length}…`);
    try {
      const r = await api<{ done: number; failed: { productId: string; reason: string }[] }>('/shopify/holds/bulk', { method: 'POST', body: JSON.stringify({ productIds: ids, action: what }) }, true, 180_000);
      if (r.failed.length) alert(`${r.done} done, ${r.failed.length} failed:\n${r.failed.slice(0, 10).map(f => `• ${(rows ?? []).find(h => h.productId === f.productId)?.model ?? f.productId}: ${f.reason}`).join('\n')}`);
      setSel(new Set()); await load(); reload();
    } catch (e: any) { alert(e?.message || 'Failed'); } finally { setBusy(null); }
  };
  // Refresh: read the stores again and re-check every waiting price (changed ones are replaced, gone ones disappear).
  const refresh = async () => {
    setBusy('Checking the waiting prices again…');
    try {
      const r = await api<{ products: number; requested: number }>('/shopify/holds/refresh', { method: 'POST' }, true, 180_000);
      await load(); reload();
      if (r.requested) { setBusy(`Re-checked. The stores are being read again for ${r.requested} product(s) — this list updates by itself in a few minutes.`); setTimeout(() => { setBusy(null); load(); }, 90_000); return; }
    } catch (e: any) { alert(e?.message || 'Could not refresh'); }
    setBusy(null);
  };
  const ago = (iso?: string | null) => { if (!iso) return '—'; const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000); return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
  const when = (iso?: string | null) => iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
  if (!rows) return <div style={card}>Loading…</div>;
  if (!rows.length) return <div style={{ ...card, display: 'flex', gap: 10, alignItems: 'center' }}><div style={{ flex: 1 }}>No price changes waiting. Every price drop comes here for your OK first.</div><button style={btn()} disabled={!!busy} onClick={refresh}>⟳ Refresh</button></div>;
  const all = rows.length > 0 && rows.every(h => sel.has(h.productId));
  const toggle = (id: string) => setSel(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  return (
    <div>
      <div style={{ ...card, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 260px', fontSize: 13, color: M.color.muted }}>{rows.length} price change(s) waiting. Tick some or all, then approve or reject them together. Check the store page (link in each row) before approving big changes.</div>
        <button style={btn()} disabled={!!busy} onClick={refresh} title="Read the stores again and re-check every waiting price">⟳ Refresh</button>
        <button style={btn()} disabled={!!busy} onClick={() => setSel(all ? new Set() : new Set(rows.map(h => h.productId)))}>{all ? 'Clear selection' : `Select all (${rows.length})`}</button>
        <button style={btn(true)} disabled={!!busy || !sel.size} onClick={() => bulk('approve')}>Approve selected ({sel.size})</button>
        <button style={btn(false, true)} disabled={!!busy || !sel.size} onClick={() => bulk('reject')}>Reject selected ({sel.size})</button>
        {busy && <div style={{ width: '100%', fontSize: 13, color: M.color.brand, fontWeight: 700 }}>{busy}</div>}
      </div>
      <div style={tableBox}>
        <table className="m-cards" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={{ ...th, width: 34 }}><input type="checkbox" checked={all} onChange={() => setSel(all ? new Set() : new Set(rows.map(h => h.productId)))} /></th>
            <th style={th}>Product</th><th style={th}>Change</th><th style={th}>MRP / Cost</th><th style={th}>Why held</th><th style={th}>When</th><th style={th}></th></tr></thead>
          <tbody>{rows.map(h => {
            const up = h.currentPrice != null && h.proposedPrice > h.currentPrice, down = h.currentPrice != null && h.proposedPrice < h.currentPrice;
            const cls = up ? 'chg-up' : down ? 'chg-down' : '';
            return (
            <tr key={h.productId} style={sel.has(h.productId) ? { background: '#fff7ed' } : undefined}>
              <td style={td}><input type="checkbox" checked={sel.has(h.productId)} onChange={() => toggle(h.productId)} /></td>
              <td style={td}><b>{h.model}</b><div style={{ fontSize: 11.5, color: M.color.muted }}>{h.brand}</div>
                {h.websiteUrl && <div style={{ fontSize: 12, marginTop: 2 }}><a href={h.websiteUrl} target="_blank" rel="noreferrer">View on website ↗</a></div>}</td>
              <td style={td}><div className="dw-plain" style={{ display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
                <span className={cls} style={{ fontSize: 22, lineHeight: 1, fontWeight: 900, width: 18, textAlign: 'center' }}>{up ? '↑' : down ? '↓' : '•'}</span>
                <div><span style={{ color: M.color.muted }}>{rs(h.currentPrice)}</span> → <b className={cls}>{rs(h.proposedPrice)}</b>
                  {h.currentPrice != null && (up || down) && <span className={cls} style={{ fontSize: 11.5, marginLeft: 6 }}>({up ? '+' : '−'}{rs(Math.abs(h.proposedPrice - h.currentPrice))})</span>}
                  <div style={{ fontSize: 12, marginTop: 2 }}>Price from {h.sourceUrl ? <a href={h.sourceUrl} target="_blank" rel="noreferrer">{STORE_LABEL[h.store] ?? h.store} ↗</a> : (STORE_LABEL[h.store] ?? h.store)}</div>
                  {h.storeTitle && <div style={{ fontSize: 11, color: M.color.muted, maxWidth: 300, whiteSpace: 'normal' }} title="The product name on the store page that was read">page: {h.storeTitle}</div>}</div>
              </div></td>
              <td style={td}>{rs(h.mrp)} / {rs(h.cost)}
                {(() => { const m = newMrpOf(h); return m.fromStore
                  ? <div style={{ fontSize: 12, marginTop: 3 }}><b className="chg-up">New website MRP {rs(m.mrp)}</b><div style={{ color: M.color.muted }}>from {STORE_LABEL[h.store] ?? h.store}</div></div>
                  : h.mrp && h.proposedPrice > h.mrp ? <div style={{ fontSize: 12, marginTop: 3, color: M.color.muted }}>Store MRP not found — website MRP left empty</div> : null; })()}</td>
              <td style={{ ...td, color: M.color.warn }}>{h.reason}</td>
              <td style={{ ...td, fontSize: 12, whiteSpace: 'nowrap' }}>
                {(() => {
                  const old = !h.storeFetchedAt || Date.now() - new Date(h.storeFetchedAt).getTime() > 36 * 3_600_000;
                  const moved = h.storePriceNow != null && Math.round(h.storePriceNow) !== Math.round(h.proposedPrice);
                  return <>
                    <div title="When this price was first proposed">Proposed {when(h.firstAt ?? h.createdAt)}</div>
                    <div className={old ? 'chg-down' : ''} style={{ color: old ? undefined : M.color.muted }} title="When the store page was last read">Store read {ago(h.storeFetchedAt)}{old ? ' — old, Refresh' : ''}</div>
                    {moved && <div className="chg-down" style={{ fontWeight: 700 }}>Store now {rs(h.storePriceNow)} — Refresh</div>}
                    {h.storeInStock === false && <div className="chg-down" style={{ fontWeight: 700 }}>Store: out of stock — Refresh</div>}
                  </>;
                })()}
              </td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>
                <button style={{ ...btn(true), ...sm, marginRight: 6 }} disabled={!!busy} onClick={() => { const m = newMrpOf(h); if (confirm(`Set the website price to ${rs(h.proposedPrice)}${m.fromStore ? ` and the website MRP to ${rs(m.mrp)} (from ${STORE_LABEL[h.store] ?? h.store})` : ''}?`)) act(h.productId, 'approve'); }}>Approve</button>
                <button style={{ ...btn(false, true), ...sm }} disabled={!!busy} onClick={() => act(h.productId, 'reject')}>Reject</button>
              </td>
            </tr>); })}</tbody>
        </table>
      </div>
    </div>
  );
}

// ── New listings ──────────────────────────────────────────────────────────
interface ListingJob { id: string; name: string; brand: string; store: string; url: string; status: string; attempts: number; error: string | null; shopifyProductId: string | null; colours: number; photos: number; updatedAt: string;
  /** Store pages tried before this one and why each gave no listing ("Flipkart: blocked · Amazon: no photos"). */
  history?: string | null;
  /** Prices that need the admin's OK (below cost / above MRP) before the listing is made. */
  approval?: { codes: string[]; items: string[] } | null }
const APPROVAL_LABEL: Record<string, string> = { below_cost: 'below your cost price', above_mrp: 'above the MRP', no_price: 'missing or not clean (those variants go up at their MRP; with no MRP they are left out)' };
// Older failed rows have no warning list yet; a missing/unclear store price can still be accepted.
const codesOf = (r: { approval?: { codes: string[]; items: string[] } | null; error: string | null; status: string }) =>
  r.approval?.codes.length ? r.approval
    : r.status === 'failed' && /store price not clean|no price on the store page|store price older than/i.test(r.error ?? '')
      ? { codes: ['no_price'], items: [(r.error ?? '').replace(/^Not created — /, '')] } : null;
function NewListingsTab({ shop }: { shop: string | null }) {
  const [rows, setRows] = useState<ListingJob[] | null>(null);
  const [view, setView] = useState<'all' | 'attention' | 'working' | 'done'>('all');
  const load = () => api<ListingJob[]>('/shopify/listings').then(setRows).catch(() => undefined);
  useEffect(() => { load(); }, []);
  // While anything is still being made, check again every 10 seconds.
  useEffect(() => {
    if (!rows?.some(r => ['queued', 'scraping', 'creating'].includes(r.status))) return;
    const t = setTimeout(load, 10_000);
    return () => clearTimeout(t);
  }, [rows]);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await load(); } catch (e: any) { alert(e?.message || 'Failed'); } };
  // A listing stopped by its price: show the warning; OK creates it with those prices, Cancel leaves it.
  const review = (r: ListingJob) => {
    const ap = codesOf(r);
    if (!ap) return;
    const what = ap.codes.map(c => APPROVAL_LABEL[c] ?? c).join(' and ');
    const msg = `"${r.name}" — the ${STORE_LABEL[r.store] ?? r.store} price is ${what}:\n\n${ap.items.map(i => '• ' + i).join('\n')}\n\nAccept and create the listing on the website anyway?`;
    if (!confirm(msg)) return;
    act(async () => {
      const res = await api<{ status: string; error?: string; approval?: { codes: string[]; items: string[] } | null }>(`/shopify/listings/${r.id}/approve`, { method: 'POST', body: JSON.stringify({ codes: ap.codes }) });
      // A further warning (another variant) is asked right away; what was accepted before stays accepted.
      if (res?.status === 'failed' && res.approval?.codes?.length) { setTimeout(() => review({ ...r, status: 'failed', error: res.error ?? null, approval: res.approval }), 0); return; }
      if (res?.status === 'failed') alert(`Still not created: ${res.error ?? 'see the row'}`);
    });
  };
  // Ask once when such a listing shows up (the button stays for later).
  const asked = useRef(new Set<string>());
  useEffect(() => {
    const r = rows?.find(x => x.status === 'failed' && x.approval?.codes.length && !asked.current.has(x.id + x.updatedAt));
    if (!r) return;
    asked.current.add(r.id + r.updatedAt);
    const t = setTimeout(() => review(r), 300);
    return () => clearTimeout(t);
  }, [rows]);
  if (!rows) return <div style={card}>Loading…</div>;
  if (!rows.length) return <div style={card}>No new listings yet. In “Link products”, products that aren’t on the website have a 🆕 Create listing button (or tick several and press “Create listings”).</div>;
  const admin = shop ? `https://admin.shopify.com/store/${shop.replace('.myshopify.com', '')}/products/` : '';
  const working = (r: ListingJob) => ['queued', 'scraping', 'creating'].includes(r.status) && !(r.status === 'creating' && stuck(r));
  const stuck = (r: ListingJob) => Date.now() - new Date(r.updatedAt).getTime() > 15 * 60_000;
  const needsMe = (r: ListingJob) => r.status === 'failed' || (r.status === 'creating' && stuck(r));
  const counts = { all: rows.length, working: rows.filter(working).length, attention: rows.filter(needsMe).length, done: rows.filter(r => r.status === 'done').length };
  const shown = rows.filter(r => view === 'all' || (view === 'working' ? working(r) : view === 'attention' ? needsMe(r) : r.status === 'done'));
  const status = (r: ListingJob): [string, 'good' | 'warn' | 'bad' | 'brand' | 'muted'] =>
    r.status === 'done' ? ['Live on website', 'good']
    : r.status === 'failed' && codesOf(r) ? ['Needs your OK', 'warn']
    : r.status === 'failed' ? ['Not created', 'bad']
    : r.status === 'creating' && stuck(r) ? ['Stuck', 'bad']
    : r.status === 'queued' ? [r.history ? 'Trying next store' : 'Waiting', 'brand']
    : r.status === 'scraping' ? [`Reading page${r.attempts > 1 ? ` (try ${r.attempts})` : ''}`, 'brand']
    : ['Creating on Shopify', 'brand'];
  const VIEWS: [typeof view, string][] = [['all', `All (${counts.all})`], ['attention', `Needs attention (${counts.attention})`], ['working', `Being made (${counts.working})`], ['done', `Live (${counts.done})`]];
  return (
    <>
      <div style={card}>
        <div style={{ ...bar, marginBottom: 10 }}>
          {VIEWS.map(([k, l]) => <TogglePill key={k} on={view === k} onClick={() => setView(k)}>{l}</TogglePill>)}
          <button style={{ ...btn(), ...sm, marginLeft: 'auto' }} onClick={load}>⟳ Refresh</button>
        </div>
        <div style={hint}>Each listing is read from the brand’s store page (Price rules). If that page can’t be used — blocked, no photos, wrong model — the next store page of the same model on Market Prices is tried by itself: Flipkart → Amazon → Reliance → Croma → brand site. A listing waits for you only when a price needs your OK or no store page works.</div>
      </div>
      <div style={tableBox}>
        <table className="m-cards" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr><th style={{ ...th, minWidth: 230 }}>Product</th><th style={{ ...th, width: 150 }}>Status</th><th style={th}>Details</th><th style={{ ...th, width: 1 }}></th></tr></thead>
          <tbody>{shown.map(r => {
            const [txt, tone] = status(r);
            const canAccept = r.status === 'failed' && !!codesOf(r);
            return (
              <tr key={r.id}>
                <td style={td}>
                  <div style={{ fontWeight: 700 }}>{r.name}</div>
                  <div style={{ fontSize: 11.5, color: M.color.muted }}>{r.brand} · all colours &amp; variants</div>
                  <div style={{ fontSize: 12, marginTop: 3 }}>From <a href={r.url} target="_blank" rel="noreferrer">{STORE_LABEL[r.store] ?? r.store} ↗</a></div>
                </td>
                <td style={td}>
                  <MPill tone={tone}>{txt}</MPill>
                  <div style={{ fontSize: 11, color: M.color.faint, marginTop: 5 }}>{when(r.updatedAt)}</div>
                </td>
                <td style={{ ...td, fontSize: 12.5 }}>
                  {r.photos > 0 && <div style={{ fontWeight: 600 }}>📷 {r.photos} photos</div>}
                  {r.status === 'failed' && r.history && !canAccept
                    ? <div style={{ color: M.color.bad }}>
                        <div style={{ fontWeight: 600 }}>No store page gave a listing — add another store link on Market Prices, then Try again:</div>
                        <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{r.history.split(' · ').map((h, i) => <li key={i}>{h}</li>)}</ul>
                      </div>
                    : r.error && <div style={{ color: r.status === 'done' ? M.color.muted : canAccept ? M.color.warn : M.color.bad, marginTop: r.photos ? 3 : 0 }}>{r.status === 'done' ? 'Note: ' : ''}{r.error}</div>}
                  {r.history && r.status !== 'failed' && <div style={{ fontSize: 11.5, color: M.color.faint, marginTop: 3 }}>Tried before: {r.history}</div>}
                  {!r.error && !r.photos && working(r) && <span style={{ color: M.color.faint }}>Working on it…</span>}
                </td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                    {r.status === 'done' && r.shopifyProductId && admin && <a style={{ ...btn(), ...sm }} href={admin + r.shopifyProductId.split('/').pop()} target="_blank" rel="noreferrer">Open in Shopify ↗</a>}
                    {r.status === 'done' && <button style={{ ...btn(), ...sm }} title="Read the store page again and update this listing (photos, variants, prices, description)"
                      onClick={() => { if (confirm(`Rebuild "${r.name}"? Photos, variants, description and new-variant prices are read again; the same website product is updated.`)) act(() => api(`/shopify/listings/${r.id}/retry`, { method: 'POST' })); }}>⟳ Rebuild</button>}
                    {canAccept && <button style={{ ...btn(true), ...sm, ...ok }} title="Accept the warning and create the listing anyway" onClick={() => review(r)}>✔ Accept &amp; create</button>}
                    {needsMe(r) && <>
                      <button style={{ ...btn(!canAccept), ...sm }} title="Start again from the first store page" onClick={() => act(() => api(`/shopify/listings/${r.id}/retry`, { method: 'POST' }))}>Try again</button>
                      <button style={{ ...btn(false, true), ...sm }} onClick={() => { if (confirm(`Remove "${r.name}" from this list? Nothing on the website changes.`)) act(() => api(`/shopify/listings/${r.id}`, { method: 'DELETE' })); }}>Remove</button>
                    </>}
                  </div>
                </td>
              </tr>);
          })}</tbody>
        </table>
        {!shown.length && <div style={{ padding: 16, ...hint }}>Nothing here.</div>}
      </div>
    </>
  );
}

// ── Mismatches ─────────────────────────────────────────────────────────────
// Everything where the website and the inventory disagree, in one list, with a fix next to each.
interface Mismatch {
  type: string; productId: string | null; model: string | null; brand: string | null; category: string | null;
  variantId: string | null; shopifyProductId: string | null; websiteName: string | null; websiteStatus: string | null;
  websiteVariant?: string | null; websiteSku?: string | null; websiteBarcode?: string | null;
  erpStock: number | null; websiteQty: number | null; openOrders: number; target: number | null;
  websitePrice: number | null; mrp: number | null; cost: number | null; syncStock: boolean | null; detail: string;
  suggestion: { productId?: string; model?: string; variantId?: string; name?: string; score: number; why: string } | null;
}
interface MismatchReport { rows: Mismatch[]; counts: Record<string, number>; mode: string; shopifyReadAt: number; checkedAt: string; lastAutoLink: { linked: number; skipped: number; at: string } | null }
const MM: Record<string, { label: string; tone: 'bad' | 'warn' | 'muted' }> = {
  stock: { label: 'Stock differs', tone: 'bad' },
  website_only: { label: 'On website, not in inventory', tone: 'bad' },
  erp_only: { label: 'In inventory, not on website', tone: 'warn' },
  variant_missing: { label: 'Deleted on website', tone: 'bad' },
  not_tracked: { label: 'Website not counting stock', tone: 'bad' },
  not_at_location: { label: 'Not at sync location', tone: 'warn' },
  check_link: { label: 'Check link', tone: 'warn' },
  price_below_cost: { label: 'Price below cost', tone: 'bad' },
  price_above_mrp: { label: 'Price above MRP', tone: 'warn' },
};
const MM_ORDER = Object.keys(MM);
// Two views of "Stock differs" that cost money in different ways.
const STOCK_VIEWS: Record<string, { label: string; test: (r: Mismatch) => boolean; hint: string }> = {
  web_more: { label: '🔴 Website shows more than inventory', test: r => r.type === 'stock' && r.websiteQty != null && r.target != null && r.websiteQty > r.target,
    hint: 'The website can sell units you do not have — fix these first.' },
  web_zero: { label: '🟠 In inventory, website shows 0', test: r => r.type === 'stock' && r.websiteQty === 0 && r.target != null && r.target > 0,
    hint: 'You have stock but the website shows it sold out — sales lost.' },
};

function MismatchTab({ shop, mode, reload, goSetup }: { shop: string | null; mode: string; reload: () => void; goSetup: () => void }) {
  const [data, setData] = useState<MismatchReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [type, setType] = useState<string>('all');
  const [qtext, setQtext] = useState('');
  const [picking, setPicking] = useState<Mismatch | null>(null);
  // Tick stock rows to fix only some of them.
  const [sel, setSel] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setSel(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const load = async (fresh = false) => {
    setBusy(fresh ? 'Reading Shopify…' : 'Checking…');
    try { setData(await api<MismatchReport>(`/shopify/mismatches${fresh ? '?fresh=1' : ''}`, {}, true, 120_000)); }
    catch (e: any) { alert(e?.message || 'Could not check'); }
    finally { setBusy(null); }
  };
  useEffect(() => { load(); const t = setInterval(() => load(), 120_000); return () => clearInterval(t); }, []);
  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try { await fn(); await load(true); reload(); } catch (e: any) { alert(e?.message || 'Failed'); setBusy(null); }
  };
  const rows = useMemo(() => {
    const t = qtext.trim().toLowerCase();
    return (data?.rows ?? []).filter(r => (type === 'all' || (STOCK_VIEWS[type] ? STOCK_VIEWS[type].test(r) : r.type === type))
      && (!t || [r.model, r.websiteName, r.brand, r.category].some(x => (x ?? '').toLowerCase().includes(t))))
      .sort((a, b) => MM_ORDER.indexOf(a.type) - MM_ORDER.indexOf(b.type) || (a.brand ?? '').localeCompare(b.brand ?? '') || (a.model ?? a.websiteName ?? '').localeCompare(b.model ?? b.websiteName ?? ''));
  }, [data, type, qtext]);
  // "Fix all" fixes what is on screen when a stock view is chosen, else every stock difference.
  const stockIds = (STOCK_VIEWS[type] ? rows : (data?.rows ?? [])).filter(r => r.type === 'stock' && r.productId).map(r => r.productId!);
  const visibleStock = rows.filter(r => r.type === 'stock' && r.productId).map(r => r.productId!);
  // Only ticks still on screen count (a fixed product disappears from the list).
  const chosen = visibleStock.filter(id => sel.has(id));
  const allTicked = visibleStock.length > 0 && chosen.length === visibleStock.length;
  const fixIds = chosen.length ? chosen : stockIds;
  const admin = (r: Mismatch) => shop && r.shopifyProductId ? `https://${shop}/admin/products/${r.shopifyProductId.split('/').pop()}${r.variantId ? `/variants/${r.variantId.split('/').pop()}` : ''}` : null;
  const total = data?.rows.length ?? 0;

  return (
    <div>
      {mode !== 'live' && <div style={{ ...card, background: M.color.warnBg, borderColor: '#fcd34d' }}>
        <b>The sync is OFF.</b> Stock differences below are not fixed on their own — fix them here one by one, or switch the sync to <b>Live</b> in Setup so the website always follows the inventory (every stock movement within ~15 s, and a full check every 3 minutes).
        <div style={{ marginTop: 8 }}><button style={btn(true)} onClick={goSetup}>Go to Setup</button></div>
      </div>}
      <div style={card}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 300px', fontSize: 13, color: M.color.muted }}>
            {data ? <>Checked {when(data.checkedAt)} · website read {when(new Date(data.shopifyReadAt).toISOString())}
              {data.lastAutoLink && <> · last automatic linking {when(data.lastAutoLink.at)} ({data.lastAutoLink.linked} linked)</>}</> : 'Checking…'}
            <div style={{ marginTop: 3 }}>Products already on the website are attached to the inventory automatically every hour when the match is certain (same barcode, or website SKU = ERP name). The rest show here with the most likely match.</div>
          </div>
          <button style={btn()} disabled={!!busy} onClick={() => act('Linking…', () => api('/shopify/links/auto', { method: 'POST' }))}>🔗 Attach exact matches now</button>
          <button style={btn()} disabled={!!busy} onClick={() => load(true)}>⟳ Check again</button>
          {fixIds.length > 0 && <button style={btn(true)} disabled={!!busy}
            onClick={() => { if (confirm(`Set the website stock of ${fixIds.length} product(s) to the inventory figure now?`)) act('Fixing stock…', async () => { await api('/shopify/mismatches/fix-stock', { method: 'POST', body: JSON.stringify({ productIds: fixIds }) }, true, 180_000); setSel(new Set()); }); }}>
            {chosen.length ? `Fix selected (${chosen.length})` : `Fix all stock (${stockIds.length})`}</button>}
          {chosen.length > 0 && <button style={btn()} disabled={!!busy} onClick={() => setSel(new Set())}>Clear selection</button>}
        </div>
        {busy && <div style={{ marginTop: 8, fontSize: 13, color: M.color.brand, fontWeight: 700 }}>{busy}</div>}
        {data && <SearchBox value={qtext} onChange={setQtext} placeholder="Search product…" style={{ marginTop: 12 }} />}
        {data && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <TogglePill on={type === 'all'} onClick={() => setType('all')}>All ({total})</TogglePill>
          {Object.entries(STOCK_VIEWS).map(([k, v]) => { const n = data.rows.filter(v.test).length; return n ? <TogglePill key={k} title={v.hint} on={type === k} tone={k === 'web_more' ? 'red' : 'amber'} onClick={() => setType(k)}>{v.label} ({n})</TogglePill> : null; })}
          {MM_ORDER.filter(k => data.counts[k]).map(k => <TogglePill key={k} on={type === k} onClick={() => setType(k)}>{MM[k].label} ({data.counts[k]})</TogglePill>)}
        </div>}
      </div>
      {picking && <ErpPicker row={picking} onClose={() => setPicking(null)}
        onPick={(p) => { const r = picking; setPicking(null); act('Linking…', () => api(`/shopify/links/${p.id}`, { method: 'PUT', body: JSON.stringify({ variantId: r.variantId }) })); }} />}
      {data && STOCK_VIEWS[type] && <div style={{ ...card, padding: '10px 16px', fontSize: 13 }}>{STOCK_VIEWS[type].hint}</div>}
      {data && !total && <div style={card}>✅ Everything matches — every linked product shows the same stock on the website as in the inventory.</div>}
      {data && total > 0 && <div style={tableBox}>
        <table className="m-cards" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={{ ...th, width: 34 }}>{visibleStock.length > 0 && <input type="checkbox" title="Select all stock rows shown" checked={allTicked}
            onChange={() => setSel(prev => { const n = new Set(prev); if (allTicked) visibleStock.forEach(id => n.delete(id)); else visibleStock.forEach(id => n.add(id)); return n; })} />}</th><th style={th}>Problem</th><th style={th}>Inventory (ERP)</th><th style={th}>Website (Shopify)</th><th style={th}>Stock ERP / web</th><th style={th}>Details</th><th style={th}></th></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={r.type + (r.productId ?? '') + (r.variantId ?? '') + i} style={r.type === 'stock' && r.productId && sel.has(r.productId) ? { background: '#fff7ed' } : undefined}>
              <td style={td}>{r.type === 'stock' && r.productId && <input type="checkbox" checked={sel.has(r.productId)} onChange={() => toggle(r.productId!)} />}</td>
              <td style={td}><MPill tone={MM[r.type]?.tone ?? 'muted'}>{MM[r.type]?.label ?? r.type}</MPill></td>
              <td style={td}>{r.model ? <><b>{r.model}</b><div style={{ fontSize: 11.5, color: M.color.muted }}>{[r.brand, r.category].filter(Boolean).join(' · ')}</div></> : <span style={{ color: M.color.muted }}>—</span>}</td>
              <td style={td}>{r.websiteName ? <>{r.websiteVariant && <div style={{ marginBottom: 3 }}><MPill tone="brand">Variant: {r.websiteVariant}</MPill></div>}
                {admin(r) ? <a href={admin(r)!} target="_blank" rel="noreferrer">{r.websiteName}</a> : r.websiteName}
                {(r.websiteSku || r.websiteBarcode) && <div style={{ fontSize: 11.5, color: M.color.muted, marginTop: 2 }}>{[r.websiteSku && `SKU ${r.websiteSku}`, r.websiteBarcode && `EAN ${r.websiteBarcode}`].filter(Boolean).join(' · ')}</div>}{r.websitePrice != null && <div style={{ fontSize: 11.5, color: M.color.muted }}>{rs(r.websitePrice)}{r.websiteStatus && r.websiteStatus !== 'ACTIVE' ? ` · ${r.websiteStatus.toLowerCase()}` : ''}</div>}</> : <span style={{ color: M.color.muted }}>—</span>}</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>{r.erpStock ?? '—'} / {r.websiteQty ?? '—'}{r.target != null && <div style={{ fontSize: 11.5, color: M.color.muted }}>should be {r.target}</div>}</td>
              <td style={{ ...td, fontSize: 12.5 }}>{r.detail}</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>
                {r.type === 'stock' && r.productId && <button style={{ ...btn(true), ...sm }} disabled={!!busy}
                  onClick={() => act('Fixing…', () => api('/shopify/mismatches/fix-stock', { method: 'POST', body: JSON.stringify({ productIds: [r.productId] }) }))}>Fix → {r.target}</button>}
                {r.type === 'website_only' && r.suggestion?.productId && <button style={{ ...btn(true), ...sm }} disabled={!!busy} title={r.suggestion.why}
                  onClick={() => { if (confirm(`Attach website "${r.websiteName}" to inventory product "${r.suggestion!.model}"?`)) act('Linking…', () => api(`/shopify/links/${r.suggestion!.productId}`, { method: 'PUT', body: JSON.stringify({ variantId: r.variantId }) })); }}>Link to {r.suggestion.model}</button>}
                {r.type === 'website_only' && r.variantId && <button style={{ ...btn(), ...sm, marginLeft: 6 }} disabled={!!busy}
                  title="Search the inventory by product name or EAN and link the right one" onClick={() => setPicking(r)}>{r.suggestion ? 'Wrong match? Choose…' : 'Choose product…'}</button>}
                {r.type === 'erp_only' && r.productId && r.suggestion?.variantId && <button style={{ ...btn(true), ...sm, marginRight: 6 }} disabled={!!busy} title={r.suggestion.why}
                  onClick={() => { if (confirm(`Attach "${r.model}" to website "${r.suggestion!.name}"?`)) act('Linking…', () => api(`/shopify/links/${r.productId}`, { method: 'PUT', body: JSON.stringify({ variantId: r.suggestion!.variantId }) })); }}>Link</button>}
                {(r.type === 'erp_only' || r.type === 'variant_missing') && r.productId && <button style={{ ...btn(), ...sm }} disabled={!!busy}
                  onClick={() => act('Requesting listing…', () => api('/shopify/listings', { method: 'POST', body: JSON.stringify({ productIds: [r.productId] }) }))}>Create listing</button>}
                {r.type === 'check_link' && r.productId && <button style={{ ...btn(true), ...sm, marginRight: 6 }} disabled={!!busy}
                  title="You checked it: the link is right. It won't be flagged again unless the product is linked to another website item."
                  onClick={() => { if (confirm(`"${r.model}" ↔ website "${r.websiteVariant ? `${r.websiteVariant}` : r.websiteName}" is the right product?\n\nIt won't be flagged again (unless the link is changed).`)) act('Saving…', () => api(`/shopify/links/${r.productId}/verify`, { method: 'POST', body: JSON.stringify({ ok: true }) })); }}>✓ Link is correct</button>}
                {(r.type === 'variant_missing' || r.type === 'check_link') && r.productId && <button style={{ ...btn(false, true), ...sm, marginLeft: 6 }} disabled={!!busy}
                  onClick={() => { if (confirm(`Remove the link of "${r.model}"?`)) act('Unlinking…', () => api(`/shopify/links/${r.productId}`, { method: 'DELETE' })); }}>Unlink</button>}
                {(r.type === 'not_tracked' || r.type === 'not_at_location' || r.type.startsWith('price_') || (r.type === 'website_only' && !r.suggestion)) && admin(r) &&
                  <a href={admin(r)!} target="_blank" rel="noreferrer" style={{ ...btn(), ...sm, textDecoration: 'none', display: 'inline-block' }}>Open in Shopify</a>}
              </td>
            </tr>))}</tbody>
        </table>
      </div>}
    </div>
  );
}

/** Search the inventory by name, EAN or IMEI and pick the product a website item really is. */
function ErpPicker({ row, onClose, onPick }: { row: Mismatch; onClose: () => void; onPick: (p: { id: string; model: string }) => void }) {
  const [text, setText] = useState('');
  const [list, setList] = useState<{ id: string; model: string; brand: string; ean: string; category?: { name: string } }[] | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const t = text.trim();
    if (t.length < 2) { setList(null); return; }
    setLoading(true);
    const h = setTimeout(() => {
      api<{ data?: any[]; items?: any[] }>(`/products?search=${encodeURIComponent(t)}&page=1&limit=20`)
        .then(r => setList((r as any).data ?? (r as any).items ?? []))
        .catch(() => setList([])).finally(() => setLoading(false));
    }, 300);
    return () => clearTimeout(h);
  }, [text]);
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 50, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: '8vh' }} onClick={onClose}>
      <div style={{ ...card, width: 'min(640px, 94vw)', maxHeight: '78vh', overflow: 'auto', marginBottom: 0 }} onClick={e => e.stopPropagation()}>
        <div style={{ fontWeight: 800, fontSize: 15 }}>Link website item to the right inventory product</div>
        <div style={{ fontSize: 13, color: M.color.muted, margin: '4px 0 10px' }}>Website: <b style={{ color: M.color.ink }}>{row.websiteName}</b>{row.websiteVariant && <> · variant <b style={{ color: M.color.ink }}>{row.websiteVariant}</b></>}{row.websiteBarcode && <> · EAN {row.websiteBarcode}</>}{row.suggestion?.model && <> · suggested: {row.suggestion.model}</>}</div>
        <input autoFocus placeholder="Type product name, EAN or an IMEI…" value={text} onChange={e => setText(e.target.value)}
          style={{ width: '100%', padding: '9px 12px', border: `1px solid ${M.color.line}`, borderRadius: 9, fontSize: 14, boxSizing: 'border-box' }} />
        <div style={{ marginTop: 10 }}>
          {loading && <div style={{ fontSize: 13, color: M.color.muted }}>Searching…</div>}
          {!loading && list && !list.length && <div style={{ fontSize: 13, color: M.color.muted }}>No inventory product found.</div>}
          {!loading && list?.map(p => (
            <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 4px', borderBottom: `1px solid ${M.color.line}` }}>
              <div style={{ flex: 1 }}><b>{p.model}</b><div style={{ fontSize: 11.5, color: M.color.muted }}>{[p.brand, p.category?.name, p.ean && `EAN ${p.ean}`].filter(Boolean).join(' · ')}</div></div>
              <button style={{ ...btn(true), ...sm }}
                onClick={() => { if (confirm(`Link website "${row.websiteName}" to inventory "${p.model}"?\n\nIf "${p.model}" is already linked to another website item, that link is replaced.`)) onPick(p); }}>Link</button>
            </div>))}
        </div>
        <div style={{ textAlign: 'right', marginTop: 12 }}><button style={btn()} onClick={onClose}>Cancel</button></div>
      </div>
    </div>
  );
}

// ── History ───────────────────────────────────────────────────────────────
// Every change the sync made on the website, newest first, with what started it.
interface HistRow { id: string; runId: string; kind: string; productId: string | null; variantId: string | null; name: string; oldValue: string; newValue: string; status: string; reason: string | null; trigger: string | null; createdAt: string;
  websiteUrl?: string | null; adminUrl?: string | null; sourceStore?: string | null; sourceUrl?: string | null }
const TRIGGER: Record<string, string> = {
  'stock-change': 'Stock In/Out in ERP', schedule: 'Automatic check (every 3 min)', manual: 'Run now (Live)', 'mismatch-fix': 'Fix on Mismatches',
  'shopify-manual': '✋ Changed by hand on Shopify', 'shopify-order': '🛒 Website order',
  'approvals-refresh': 'Refresh on Price approvals', 'store-reread': 'New store reading',
};
function HistoryTab() {
  const [rows, setRows] = useState<HistRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [today, setToday] = useState<{ kind: string; status: string; n: number }[]>([]);
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [qtext, setQtext] = useState('');
  const [day, setDay] = useState('');
  const [who, setWho] = useState('');
  const [loading, setLoading] = useState(false);
  const params = (extra: Record<string, string> = {}) => {
    const u = new URLSearchParams({ limit: '200', ...extra });
    if (kind) u.set('kind', kind);
    if (status) u.set('status', status);
    if (qtext.trim()) u.set('q', qtext.trim());
    if (who) u.set('who', who);
    if (day) { const from = new Date(`${day}T00:00:00+05:30`); u.set('from', from.toISOString()); u.set('to', new Date(from.getTime() + 86_400_000).toISOString()); }
    return u.toString();
  };
  const load = async () => {
    setLoading(true);
    try { const r = await api<{ rows: HistRow[]; more: boolean; today: any[] }>(`/shopify/history?${params()}`); setRows(r.rows); setMore(r.more); setToday(r.today); }
    catch (e: any) { alert(e?.message || 'Could not load'); } finally { setLoading(false); }
  };
  const loadMore = async () => {
    if (!rows?.length) return;
    const last = rows[rows.length - 1];
    setLoading(true);
    try { const r = await api<{ rows: HistRow[]; more: boolean }>(`/shopify/history?${params({ before: last.createdAt, beforeId: last.id })}`); setRows([...rows, ...r.rows]); setMore(r.more); }
    catch (e: any) { alert(e?.message || 'Could not load'); } finally { setLoading(false); }
  };
  useEffect(() => { const t = setTimeout(load, qtext ? 350 : 0); return () => clearTimeout(t); }, [kind, status, qtext, day, who]);
  useEffect(() => { const t = setInterval(() => { if (!day) load(); }, 60_000); return () => clearInterval(t); }, [kind, status, qtext, day, who]);
  const n = (k: string, s: string) => today.filter(t => t.kind === k && t.status === s).reduce((a, t) => a + t.n, 0);
  const sel = field;
  // ↑ green when the figure went up, ↓ red when it went down; failed / held say so instead.
  const change = (r: HistRow) => {
    const unit = r.kind === 'stock' ? (n: number) => `${n} unit${n === 1 ? '' : 's'}` : (n: number) => rs(n);
    if (r.kind === 'listing') return <div><MPill tone="brand">🆕 Listing</MPill> <b style={{ fontSize: 12.5 }}>{r.newValue}</b></div>;
    const a = r.oldValue === '' || r.oldValue == null ? null : Number(r.oldValue), b = Number(r.newValue);
    const up = a != null && b > a, down = a != null && b < a;
    // Colours come from fixed classes (index.css) so a festive look never changes them.
    // The arrow always shows the direction (green up, red down), also for held or failed changes;
    // the label above says held / failed.
    const cls = up ? 'chg-up' : down ? 'chg-down' : '';
    const label = r.status === 'failed' ? 'chg-fail' : r.status === 'held' ? 'chg-held' : '';
    return (
      <div className="dw-plain" style={{ display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
        <span className={cls} style={{ fontSize: 22, lineHeight: 1, fontWeight: 900, width: 18, textAlign: 'center' }}>{up ? '↑' : down ? '↓' : '•'}</span>
        <div>
          <div className={label} style={{ fontSize: 11, fontWeight: 800, color: M.color.muted, textTransform: 'uppercase', letterSpacing: .3 }}>{r.kind === 'stock' ? 'Stock' : 'Price'}{r.status === 'failed' ? ' · failed' : r.status === 'held' ? ' · held for approval' : ''}</div>
          <span style={{ color: M.color.muted, textDecoration: r.status === 'applied' ? 'line-through' : 'none' }}>{a == null ? '—' : unit(a)}</span>
          {' → '}<b className={cls}>{unit(b)}</b>
          {a != null && (up || down) && <span className={cls} style={{ fontSize: 11.5, marginLeft: 6 }}>({up ? '+' : '−'}{r.kind === 'stock' ? Math.abs(b - a) : rs(Math.abs(b - a))})</span>}
        </div>
      </div>);
  };
  return (
    <div>
      <div style={card}>
        <div style={{ fontSize: 13, color: M.color.muted, marginBottom: 10 }}>Every change made on the website — stock, prices and listings — newest first. Prices waiting for your OK are on Price approvals, not here. Refreshes every minute.</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <MPill tone="good">Today: {n('stock', 'applied')} stock changes</MPill>
          <MPill tone="good">{n('price', 'applied')} price changes</MPill>
          <MPill tone="brand">{n('listing', 'applied')} listings</MPill>
          {(n('stock', 'failed') + n('price', 'failed')) > 0 && <MPill tone="bad">{n('stock', 'failed') + n('price', 'failed')} failed</MPill>}
        </div>
        <SearchBox value={qtext} onChange={setQtext} placeholder="Search product…" />
        <FilterRow>
          <FilterPill label="Change" value={kind} icon={FilterIcon.type} onChange={setKind} options={[['', 'All Changes'], ['stock', 'Stock'], ['price', 'Price'], ['listing', 'Listings']]} />
          <FilterPill label="Result" value={status} icon={FilterIcon.status} onChange={setStatus} options={[['', 'Done on the website'], ['failed', 'Failed (not done)']]} />
          <FilterPill label="Done by" value={who} icon={FilterIcon.person} onChange={setWho} options={[['', 'ERP & Shopify'], ['erp', 'Done by the ERP'], ['manual', 'Changed by hand on Shopify'], ['order', 'Website orders']]} />
          <DatePill value={day} onChange={setDay} title="One day only" />
          {(kind || status || who || day || qtext) && <ClearPill onClick={() => { setKind(''); setStatus(''); setWho(''); setDay(''); setQtext(''); }} />}
          <button style={{ ...btn(), ...sm, marginLeft: 'auto' }} disabled={loading} onClick={load}>⟳ Refresh</button>
        </FilterRow>
      </div>
      {!rows ? <div style={card}>Loading…</div> : !rows.length ? <div style={card}>No changes on the website {day ? 'on this day' : 'yet'}{kind || status || qtext ? ' for this filter' : ''}.</div> :
        <div style={tableBox}>
          <table className="m-cards" style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th style={th}>When</th><th style={th}>Product</th><th style={th}>Change</th><th style={th}>Why / started by</th></tr></thead>
            <tbody>{rows.map(r => (
              <tr key={r.id} style={r.status === 'failed' ? { background: '#fef2f2' } : r.status === 'held' ? { background: '#fffbeb' } : undefined}>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{new Date(r.createdAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
                <td style={td}><b>{r.name}</b>
                  {(r.adminUrl || r.websiteUrl) && <div style={{ fontSize: 12, marginTop: 2 }}><a href={(r.adminUrl || r.websiteUrl)!} target="_blank" rel="noreferrer">{r.adminUrl ? 'Open in Shopify ↗' : 'View on website ↗'}</a></div>}</td>
                <td style={td}>{change(r)}</td>
                <td style={{ ...td, fontSize: 12.5 }}>{r.reason}
                  {r.kind === 'price' && r.sourceStore && <div style={{ marginTop: 2 }}>Price from {r.sourceUrl ? <a href={r.sourceUrl} target="_blank" rel="noreferrer">{STORE_LABEL[r.sourceStore] ?? r.sourceStore} ↗</a> : (STORE_LABEL[r.sourceStore] ?? r.sourceStore)}</div>}
                  {r.trigger && (r.trigger === 'shopify-manual' || r.trigger === 'shopify-order'
                    ? <div style={{ marginTop: 3 }}><MPill tone={r.trigger === 'shopify-manual' ? 'warn' : 'brand'}>{TRIGGER[r.trigger]}</MPill></div>
                    : <div style={{ fontSize: 11.5, color: M.color.muted }}>{TRIGGER[r.trigger] ?? r.trigger}</div>)}</td>
              </tr>))}</tbody>
          </table>
          {more && <div style={{ padding: 12, textAlign: 'center' }}><button style={btn()} disabled={loading} onClick={loadMore}>Load older changes</button></div>}
        </div>}
    </div>
  );
}

// ── Chain: everything that decides what the website shows for one product ─────
interface Chain {
  erp: { id: string; model: string; brand: string; ean: string; mrp: number | null; cost: number | null; stock: number; deleted: boolean };
  asExtra: { variantId: string; mainId: string | null; mainModel: string | null } | null;
  extras: { id: string; model: string; ean: string; stock: number }[];
  websiteStockTarget: number | null;
  website: null | { variantId: string; name: string; missing: boolean; price: number | null; compareAt: number | null; available: number | null; status: string | null; sku: string | null; barcode: string | null; adminUrl: string | null; websiteUrl: string | null; verified: boolean; syncStock: boolean | null; syncPrice: boolean | null };
  item: null | { id: string; name: string; active: boolean; dismissed: boolean; members: { id: string; model: string; me: boolean }[] };
  rule: { store: string } | null; stores: string[];
  pages: { store: string; url: string | null; notListed: boolean }[];
  reading: null | { status: string; price: number | null; mrp: number | null; inStock: boolean | null; title: string | null; fetchedAt: string; url: string | null };
  hold: null | { price: number; status: string; reason: string };
  next: { action: string; text: string }; maxAgeHours: number;
}

function ChainPanel({ productId, onChanged, onClose, onChangeLink, onRemoveExtra }: { productId: string; onChanged: () => void; onClose: () => void; onChangeLink: () => void; onRemoveExtra: () => void }) {
  const [c, setC] = useState<Chain | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [url, setUrl] = useState('');
  const phone = useIsPhone();
  const load = () => api<Chain>(`/shopify/chain/${productId}`).then(d => { setC(d); setErr(''); setUrl(d.pages.find(x => x.store === d.rule?.store)?.url ?? ''); }).catch(e => setErr(e?.message || 'Could not load'));
  useEffect(() => { load(); }, [productId]);
  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try { await fn(); await load(); onChanged(); } catch (e: any) { alert(e?.message || 'Failed'); } finally { setBusy(''); }
  };
  if (err) return <div style={{ color: M.color.bad }}>{err} <button style={{ ...btn(), ...sm }} onClick={load}>Retry</button></div>;
  if (!c) return <div style={hint}>Loading the chain…</div>;
  const ruleStore = c.rule?.store ?? null;
  const page = c.pages.find(x => x.store === ruleStore) ?? null;
  const ageH = c.reading ? (Date.now() - new Date(c.reading.fetchedAt).getTime()) / 3_600_000 : null;
  const tone = (ok: boolean | null): React.CSSProperties => ({ borderLeft: `4px solid ${ok === null ? M.color.line : ok ? '#16a34a' : '#dc2626'}` });
  const step: React.CSSProperties = { background: '#fff', border: `1px solid ${M.color.line}`, borderRadius: 10, padding: 12, flex: '1 1 230px', minWidth: 0 };
  const head = (n: string, t: string) => <div style={{ fontSize: 11, fontWeight: 800, color: M.color.muted, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 6 }}>{n} · {t}</div>;
  const arrow = <div style={{ alignSelf: 'center', color: M.color.faint, fontSize: 18, flex: phone ? '1 1 100%' : '0 0 auto', textAlign: 'center', lineHeight: 1 }}>{phone ? '↓' : '→'}</div>;
  return (
    <div>
      <div style={{ ...bar, marginBottom: 10 }}>
        <b style={{ fontSize: 14 }}>⛓ Chain of {c.erp.model}</b>
        <button style={{ ...btn(), ...sm, marginLeft: 'auto' }} onClick={load} disabled={!!busy}>⟳</button>
        <button style={{ ...btn(), ...sm }} onClick={onClose}>Close</button>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'stretch' }}>
        {/* 1. ERP */}
        <div style={{ ...step, ...tone(!c.erp.deleted) }}>
          {head('1', 'ERP product')}
          <div style={{ fontWeight: 700 }}>{c.erp.model}</div>
          <div style={{ fontSize: 12, color: M.color.muted }}>EAN {c.erp.ean} · stock {c.erp.stock} · MRP {rs(c.erp.mrp)} · cost {rs(c.erp.cost)}</div>
          {c.asExtra && <div style={{ fontSize: 12, marginTop: 6 }}>➕ Its stock is added to the website item of <b>{c.asExtra.mainModel}</b> (same phone, other EAN). <button style={{ ...btn(false, true), ...sm, marginTop: 4 }} onClick={onRemoveExtra}>Stop adding</button></div>}
          {!!c.extras.length && <div style={{ fontSize: 12, marginTop: 6 }}>➕ Stock also counted from: {c.extras.map(e => `${e.model} · EAN ${e.ean} (${e.stock})`).join(', ')}</div>}
          {c.websiteStockTarget != null && <div style={{ fontSize: 12, marginTop: 6 }}>Website stock should be <b>{c.websiteStockTarget}</b></div>}
        </div>
        {arrow}
        {/* 2. Website */}
        <div style={{ ...step, ...tone(c.website ? !c.website.missing : null) }}>
          {head('2', 'Website item')}
          {c.website ? <>
            <div style={{ fontWeight: 700 }}>{c.website.name}</div>
            <div style={{ fontSize: 12, color: M.color.muted }}>{[c.website.sku && `SKU ${c.website.sku}`, c.website.barcode && `EAN ${c.website.barcode}`].filter(Boolean).join(' · ')}</div>
            <div style={{ fontSize: 12, marginTop: 4 }}>Price <b>{rs(c.website.price)}</b>{c.website.compareAt ? <> · MRP {rs(c.website.compareAt)}</> : null} · stock <b>{c.website.available ?? '—'}</b>{c.website.status && c.website.status !== 'ACTIVE' ? ` · ${c.website.status.toLowerCase()}` : ''}</div>
            {c.website.syncStock != null && <div style={{ fontSize: 11.5, color: M.color.muted, marginTop: 2 }}>stock sync {c.website.syncStock ? 'on' : 'OFF'} · price sync {c.website.syncPrice ? 'on' : 'OFF'}{c.website.verified ? ' · ✓ checked' : ''}</div>}
            <div style={{ ...bar, marginTop: 6 }}>
              {c.website.adminUrl && <a style={{ ...btn(), ...sm }} href={c.website.adminUrl} target="_blank" rel="noreferrer">Shopify ↗</a>}
              {c.website.websiteUrl && <a style={{ ...btn(), ...sm }} href={c.website.websiteUrl} target="_blank" rel="noreferrer">Website ↗</a>}
              {!c.asExtra && <button style={{ ...btn(), ...sm }} onClick={onChangeLink}>Change…</button>}
            </div>
          </> : <><div style={{ color: M.color.muted, fontSize: 13 }}>Not on the website.</div><button style={{ ...btn(), ...sm, marginTop: 6 }} onClick={onChangeLink}>Choose…</button></>}
        </div>
        {arrow}
        {/* 3. Market Prices */}
        <div style={{ ...step, ...tone(c.item ? c.item.active && !c.item.dismissed : false) }}>
          {head('3', 'Market Prices entry')}
          {c.item ? <>
            <div style={{ fontWeight: 700 }}>{c.item.name}</div>
            <div style={{ fontSize: 12, color: M.color.muted }}>{c.item.members.length} ERP product(s) share this entry and its store prices{!c.item.active ? ' · paused' : ''}{c.item.dismissed ? ' · hidden' : ''}</div>
            <div style={{ fontSize: 11.5, color: M.color.muted, marginTop: 4, maxHeight: 70, overflow: 'auto' }}>{c.item.members.map(m => <div key={m.id} style={{ fontWeight: m.me ? 700 : 400 }}>{m.me ? '▸ ' : ''}{m.model}</div>)}</div>
            <a style={{ ...btn(), ...sm, marginTop: 6 }} href={`/market-prices?open=${c.item.id}`} target="_blank" rel="noreferrer">Open in Market Prices ↗</a>
            <div style={{ fontSize: 11, color: M.color.faint, marginTop: 4 }}>Products are grouped by name (all colours of one RAM/storage). A product in the wrong entry means its name in Product Master needs fixing.</div>
          </> : <div style={{ color: M.color.bad, fontSize: 13 }}>Not on Market Prices yet — it joins on the next catalogue sync (in stock, watched brand / category).</div>}
        </div>
        {arrow}
        {/* 4. Rule + store page */}
        <div style={{ ...step, ...tone(ruleStore && page?.url ? !!(c.reading && c.reading.status === 'ok' && (ageH ?? 99) <= c.maxAgeHours) : false) }}>
          {head('4', 'Price follows')}
          <label style={{ fontSize: 12, color: M.color.muted, display: 'block' }}>{c.erp.brand} price rule (all {c.erp.brand} products)
            <select value={ruleStore ?? ''} disabled={!!busy} style={{ ...field, display: 'block', marginTop: 4, maxWidth: '100%' }}
              onChange={e => { const v = e.target.value; if (confirm(v ? `All ${c.erp.brand} products will follow ${STORE_LABEL[v] ?? v} prices. Continue?` : `${c.erp.brand} prices will no longer be changed on the website. Continue?`)) run('rule', () => api('/shopify/rules', { method: 'PUT', body: JSON.stringify({ brand: c.erp.brand, store: v || null }) })); }}>
              <option value="">— no rule (website price left alone) —</option>
              {c.stores.map(st => <option key={st} value={st}>{STORE_LABEL[st] ?? st}</option>)}
            </select></label>
          {ruleStore && c.item && <>
            <div style={{ fontSize: 12, color: M.color.muted, marginTop: 8 }}>{STORE_LABEL[ruleStore] ?? ruleStore} page for this product</div>
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <input value={url} onChange={e => setUrl(e.target.value)} placeholder="Paste the store page link" style={{ ...field, flex: 1, minWidth: 0, maxWidth: 'none' }} />
              <button style={{ ...btn(true), ...sm }} disabled={!!busy || url === (page?.url ?? '')} onClick={() => run('page', () => api(`/price-watch/items/${c.item!.id}/links/${ruleStore}`, { method: 'PUT', body: JSON.stringify({ url: url.trim() || null }) }))}>Save</button>
            </div>
            {page?.url && <a href={page.url} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>Open page ↗</a>}
            {page?.notListed && <div style={{ fontSize: 12, color: M.color.warn }}>Marked “not on {STORE_LABEL[ruleStore] ?? ruleStore}”</div>}
            <div style={{ fontSize: 12, marginTop: 6 }}>{c.reading
              ? <>Last read <b>{rs(c.reading.price)}</b>{c.reading.mrp ? ` (MRP ${rs(c.reading.mrp)})` : ''} · {c.reading.inStock === false ? 'out of stock' : 'in stock'} · {c.reading.status} · {ageH! < 1 ? `${Math.round(ageH! * 60)} min` : `${Math.round(ageH!)} h`} ago
                {c.reading.title && <div style={{ fontSize: 11, color: M.color.faint }}>Page title: {c.reading.title}</div>}</>
              : <span style={{ color: M.color.muted }}>Never read yet.</span>}</div>
            <button style={{ ...btn(), ...sm, marginTop: 6 }} disabled={!!busy} onClick={() => run('read', () => api(`/price-watch/items/${c.item!.id}/request`, { method: 'POST', body: '{}' }))}>{busy === 'read' ? 'Asking…' : 'Read the page again'}</button>
          </>}
        </div>
        {arrow}
        {/* 5. Result */}
        <div style={{ ...step, ...tone(c.next.action === 'skip' ? false : c.next.action === 'hold' ? null : true) }}>
          {head('5', 'Next price sync')}
          <div style={{ fontSize: 13, color: c.next.action === 'skip' ? M.color.bad : c.next.action === 'hold' ? M.color.warn : M.color.ink }}>{c.next.text}</div>
          {c.hold && c.hold.status === 'pending' && <div style={{ fontSize: 12, marginTop: 6 }}>Waiting in Price approvals: {rs(c.hold.price)}</div>}
          {c.hold && c.hold.status === 'rejected' && <div style={{ fontSize: 12, marginTop: 6, color: M.color.muted }}>You rejected {rs(c.hold.price)} — not applied unless the store price changes.</div>}
        </div>
      </div>
    </div>
  );
}


// ── Website products: the Shopify side ─────────────────────────────────────
// Every website product / variant and the ERP product behind it (or none).
function WebsiteTab({ enabled, onChange }: { enabled: boolean; onChange: () => void }) {
  const [data, setData] = useState<LinkData | null>(linkCache);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<'all' | 'no' | 'yes'>('no');
  const [status, setStatus] = useState('ACTIVE');
  const [qtext, setQtext] = useState('');
  const [picking, setPicking] = useState<SiteVariant | null>(null);
  const [chainOf, setChainOf] = useState<string | null>(null);
  const load = (fresh = false) => {
    setBusy(true);
    return api<LinkData>(`/shopify/candidates${fresh ? '?fresh=1' : ''}`, {}, true, 120_000)
      .then(d => { linkCache = d; setData(d); setErr(''); })
      .catch(e => { if (!data) setErr(e?.message || 'Could not load'); else alert(e?.message || 'Could not refresh'); })
      .finally(() => setBusy(false));
  };
  useEffect(() => { if (enabled) load(); }, [enabled]);
  if (!enabled) return <div style={card}>Choose the store in Settings first.</div>;
  if (err) return <div style={{ ...card, color: M.color.bad }}>{err} <button style={{ ...btn(), ...sm, marginLeft: 10 }} onClick={() => load()}>⟳ Try again</button></div>;
  if (!data) return <div style={card}>Reading products from Shopify…</div>;

  const isLinked = (v: SiteVariant) => !!v.linkedTo;
  const byStatus = data.variants.filter(v => !status || v.status === status);
  const counts = { all: byStatus.length, yes: byStatus.filter(isLinked).length, no: byStatus.filter(v => !isLinked(v)).length };
  const words = qtext.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = byStatus.filter(v => (view === 'all' || (view === 'yes') === isLinked(v))
    && words.every(w => [v.name, v.sku, v.barcode, v.linkedTo?.model, v.vendor].filter(Boolean).join(' ').toLowerCase().includes(w)));
  // grouped by website product, products with unlinked variants first
  const groups = new Map<string, SiteVariant[]>();
  for (const v of rows) groups.set(v.productId ?? v.name, [...(groups.get(v.productId ?? v.name) ?? []), v]);
  const ordered = [...groups.values()].sort((a, b) => Number(a.every(isLinked)) - Number(b.every(isLinked)) || String(a[0].product ?? a[0].name).localeCompare(String(b[0].product ?? b[0].name)));
  const VIEWS: [typeof view, string][] = [['no', `Not linked (${counts.no})`], ['yes', `Linked to ERP (${counts.yes})`], ['all', `All (${counts.all})`]];
  const variantTitle = (v: SiteVariant) => (v.product && v.name.startsWith(`${v.product} - `) ? v.name.slice(v.product.length + 3) : v.name);
  const linkTo = async (v: SiteVariant, p: { id: string; model: string }) => {
    setPicking(null);
    try { await api(`/shopify/links/${p.id}`, { method: 'PUT', body: JSON.stringify({ variantId: v.variantId }) }); await load(); onChange(); }
    catch (e: any) { alert(e?.message || 'Could not link'); }
  };
  const unlink = async (v: SiteVariant) => {
    if (!v.linkedTo || !confirm(`Unlink "${v.name}" from "${v.linkedTo.model}"? The website item will no longer be changed by the sync.`)) return;
    try { await api(`/shopify/links/${v.linkedTo.productId}`, { method: 'DELETE' }); await load(); onChange(); }
    catch (e: any) { alert(e?.message || 'Could not unlink'); }
  };
  return (
    <>
      <div style={card}>
        <SearchBox value={qtext} onChange={setQtext} placeholder="Search name, SKU, EAN, ERP product…" />
        <div style={{ ...bar, marginBottom: 10 }}>
          {VIEWS.map(([k, l]) => <TogglePill key={k} on={view === k} onClick={() => setView(k)}>{l}</TogglePill>)}
          <FilterPill label="Status" value={status} defaultValue="ACTIVE" icon={FilterIcon.status} onChange={setStatus}
            options={[['ACTIVE', 'Active on the website'], ['DRAFT', 'Draft'], ['ARCHIVED', 'Archived'], ['', 'Any status']]} />
          <button style={{ ...btn(), ...sm, marginLeft: 'auto' }} disabled={busy} onClick={() => load(true)}>{busy ? 'Reading…' : '⟳ Refresh from Shopify'}</button>
        </div>
        <div style={hint}>{rows.length} variant(s) in {ordered.length} website product(s) · not linked = the sync never changes its stock or price · link it to the ERP product it is, or leave it (e.g. a product you don’t stock).</div>
      </div>
      <div style={tableBox}>
        <table className="m-cards" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr><th style={{ ...th, minWidth: 260 }}>Website product / variant</th><th style={th}>Price</th><th style={th}>Stock</th><th style={{ ...th, minWidth: 240 }}>ERP product</th><th style={{ ...th, width: 1 }}></th></tr></thead>
          <tbody>{ordered.slice(0, 600).map(g => (
            <Fragment key={g[0].productId ?? g[0].name}>
              <tr><td colSpan={5} style={{ ...td, background: '#f8fafc', fontWeight: 800, fontSize: 13 }}>
                {g[0].product ?? g[0].name}
                <span style={{ fontWeight: 500, color: M.color.muted, marginLeft: 8 }}>{g.filter(isLinked).length}/{g.length} linked{g[0].status !== 'ACTIVE' ? ` · ${g[0].status.toLowerCase()}` : ''}</span>
                {g[0].adminUrl && <a href={g[0].adminUrl.replace(/\/variants\/\d+$/, '')} target="_blank" rel="noreferrer" style={{ fontWeight: 500, fontSize: 12, marginLeft: 10 }}>Shopify ↗</a>}
              </td></tr>
              {g.map(v => (
                <Fragment key={v.variantId}>
                  <tr>
                    <td style={td}><div style={{ fontWeight: 600 }}>{variantTitle(v)}</div>
                      <div style={{ fontSize: 11.5, color: M.color.muted }}>{[v.sku && `SKU ${v.sku}`, v.barcode && `EAN ${v.barcode}`].filter(Boolean).join(' · ') || 'no SKU / EAN'}</div></td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{rs(v.price ?? null)}</td>
                    <td style={td}>{v.available ?? '—'}</td>
                    <td style={td}>{v.linkedTo
                      ? <><div><MPill tone="good">Linked</MPill> <b style={{ marginLeft: 4 }}>{v.linkedTo.model}</b></div>
                          {!!v.extras?.length && <div style={{ fontSize: 11.5, color: M.color.muted, marginTop: 3 }}>➕ stock also from {v.extras.map(e => e.model).join(', ')}</div>}</>
                      : <MPill tone="warn">Not linked</MPill>}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}><div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                      {v.linkedTo ? <>
                        <button style={{ ...btn(chainOf === v.variantId), ...sm }} onClick={() => setChainOf(chainOf === v.variantId ? null : v.variantId)}>⛓ Chain</button>
                        <button style={{ ...btn(), ...sm }} onClick={() => setPicking(v)}>Change…</button>
                        <button style={{ ...btn(false, true), ...sm }} onClick={() => unlink(v)}>Unlink</button>
                      </> : <button style={{ ...btn(true), ...sm }} onClick={() => setPicking(v)}>Link to ERP product…</button>}
                      {v.adminUrl && <a style={{ ...btn(), ...sm }} href={v.adminUrl} target="_blank" rel="noreferrer">↗</a>}
                    </div></td>
                  </tr>
                  {chainOf === v.variantId && v.linkedTo && <tr><td colSpan={5} style={{ ...td, background: '#f8fafc', padding: 12 }}>
                    <ChainPanel productId={v.linkedTo.productId} onChanged={() => { load(); onChange(); }} onClose={() => setChainOf(null)}
                      onChangeLink={() => setPicking(v)} onRemoveExtra={() => undefined} />
                  </td></tr>}
                </Fragment>))}
            </Fragment>))}
          </tbody>
        </table>
        {ordered.length > 600 && <div style={{ padding: 10, ...hint }}>Showing the first 600 website products — search to narrow down.</div>}
        {!rows.length && <div style={{ padding: 16, ...hint }}>{view === 'no' ? '✅ Every website item here is linked to an ERP product.' : 'Nothing here.'}</div>}
      </div>
      {picking && <ErpPicker row={{ websiteName: picking.product ?? picking.name, websiteVariant: variantTitle(picking), websiteBarcode: picking.barcode ?? null, suggestion: null } as any}
        onClose={() => setPicking(null)} onPick={p => linkTo(picking, p)} />}
    </>
  );
}

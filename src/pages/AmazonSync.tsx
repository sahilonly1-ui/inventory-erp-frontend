import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { M, MEmpty, MPill, useIsPhone } from '../mobile/ui';
import { FilterPill, FilterRow, SearchBox, TogglePill, ClearPill, FilterIcon, type FilterOption } from '../components/Filters';

// Amazon (FBA) for the showroom's stock, admin only:
//   Stock      what is listed on Amazon and what is not; tick products to send
//   Brands     which brands may be sold without approval
//   Shipments  FBA shipment to a warehouse and its appointment
//   Setup      listings report, connection, pickup address, warehouses
// Nothing final happens on Amazon without a confirm click here.

type Tab = 'stock' | 'brands' | 'ship' | 'setup';
type BrandStatus = 'ok' | 'approval' | 'blocked' | 'mixed' | 'unknown';
type Tone = 'good' | 'warn' | 'bad' | 'brand' | 'muted';
interface Address { name: string; companyName?: string; addressLine1: string; addressLine2?: string; city: string; stateOrProvinceCode?: string; postalCode: string; phoneNumber: string }
interface Status { settings: { warehouses: string[]; address: Address | null }; environment: string; missingKeys: string[]; liveAllowed: boolean; connected: boolean; listings: number; listingsInfo: { at: string; listings: number } | null; listingsError: string | null; refreshing: boolean; checkingBrands: { done: number; total: number } | null; lastTest: { ok: boolean; message: string; at: string } | null }
interface Listing { sku: string; asin: string | null; name: string; price: number | null; status: string | null; channel: string; fbaAvailable: number | null; fbaInbound: number | null }
interface Product { productId: string; model: string; brand: string; ean: string; category: string | null; stock: number; brandStatus: BrandStatus; state: 'fixed' | 'listed' | 'check' | 'none'; listing: Listing | null; options: (Listing & { same: boolean; note: string | null })[] }
interface Stock { listingsAt: string | null; known: boolean; products: Product[] }
interface Brand { brand: string; products: number; units: number; listed: number; status: BrandStatus; note: string | null; source: string | null; checkedAt: string | null; sampleEan: string | null }
interface Page { asin: string; name: string; image: string | null; productType: string | null; position: number | null; barcode: boolean; verdict: 'same' | 'maybe' | 'no'; note: string | null; permission: { status: 'ok' | 'approval' | 'blocked'; message: string | null; link: string | null } | null }
interface Found { product: { productId: string; model: string; ean: string; stock: number; mrp: number | null }; searched: string; suggested: string | null; results: Page[] }
interface Part { shipmentId: string; warehouse: string | null; city: string | null; confirmationId?: string | null; items: { sku: string; quantity: number }[] }
interface Shipment { id: string; name: string; warehouse: string; items: { productId: string; sku: string; name: string; quantity: number }[]; step: string; problem: string | null; createdAt: string;
  state: { fee?: number; parts?: Part[]; transport?: Record<string, { id: string; mode: string; carrier: string | null }[]>; slots?: Record<string, { slotId: string; start: string; end: string }[]>; booked?: Record<string, { appointmentId: number | null; start: string; end: string }> } }

const SLOW = 100_000;   // reading every listing from Amazon can take a minute
const SHOW = 200;       // rows drawn at once
const rs = (n: number | null) => (n === null ? '—' : `₹${n.toLocaleString('en-IN')}`);
const when = (s: string | number) => new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const amazonUrl = (asin: string) => `https://www.amazon.in/dp/${encodeURIComponent(asin)}`;
const btn = (primary = false): React.CSSProperties => ({
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, whiteSpace: 'nowrap', lineHeight: 1.2, width: 'auto',
  padding: '8px 14px', borderRadius: 9, fontSize: 13, fontWeight: 700, cursor: 'pointer', boxSizing: 'border-box',
  border: `1px solid ${primary ? M.color.brand : M.color.line}`, background: primary ? M.color.brand : '#fff', color: primary ? '#fff' : M.color.ink,
});
const sm: React.CSSProperties = { padding: '5px 11px', fontSize: 12, borderRadius: 8 };
const card: React.CSSProperties = { background: '#fff', border: `1px solid ${M.color.line}`, borderRadius: 12, padding: 16, marginBottom: 14 };
const tableBox: React.CSSProperties = { ...card, padding: 0, overflow: 'auto', maxHeight: '70vh' };
const bar: React.CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 };
const hint: React.CSSProperties = { fontSize: 12.5, color: M.color.muted };
const field: React.CSSProperties = { width: 'auto', minWidth: 170, maxWidth: 260, flex: '0 1 auto', padding: '7px 10px', border: `1px solid ${M.color.line}`, borderRadius: 8, fontSize: 13, background: '#fff', boxSizing: 'border-box' };
const th: React.CSSProperties = { textAlign: 'left', padding: '8px 10px', fontSize: 12, color: M.color.muted, borderBottom: `1px solid ${M.color.line}`, position: 'sticky', top: 0, background: '#f8fafc', zIndex: 1 };
const td: React.CSSProperties = { padding: '8px 10px', fontSize: 13, borderBottom: `1px solid ${M.color.line}`, verticalAlign: 'top' };
const tickBox: React.CSSProperties = { width: 16, height: 16, minWidth: 16, margin: 0, padding: 0, flex: 'none', accentColor: M.color.brand, cursor: 'pointer' };
const tick: React.CSSProperties = { display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 6, fontSize: 12.5, margin: 0 };

const post = <T,>(path: string, body?: unknown, method = 'POST') => api<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, true, SLOW);
const scSearch = (q: string) => `https://sellercentral.amazon.in/product-search/search?q=${encodeURIComponent(q)}`;
const BRAND: Record<BrandStatus, [string, Tone]> = { ok: ['Can sell', 'good'], approval: ['Needs approval', 'warn'], blocked: ['Not allowed', 'bad'], mixed: ['Some products only', 'warn'], unknown: ['Not checked', 'muted'] };
const matches = (term: string, ...vals: (string | null | undefined)[]) => { const h = vals.join(' ').toLowerCase(); return term.toLowerCase().split(/\s+/).every(w => h.includes(w)); };
const Note = ({ tone = 'warn', children }: { tone?: 'warn' | 'bad'; children: React.ReactNode }) => <div role={tone === 'bad' ? 'alert' : undefined} style={{ ...card, padding: '10px 14px', fontSize: 13, color: tone === 'bad' ? M.color.bad : '#92400e', background: tone === 'bad' ? M.color.badBg : '#fffbeb' }}>{children}</div>;

const TABS: [Tab, string][] = [['stock', 'Stock'], ['brands', 'Brands'], ['ship', 'Shipments'], ['setup', 'Setup']];

export default function AmazonSync() {
  const { user } = useAuth();
  const isAdmin = (user?.permissions ?? []).includes('*');
  const isPhone = useIsPhone();
  const [tab, setTab] = useState<Tab>('stock');
  const [st, setSt] = useState<Status | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<Status>('/amazon/status').then(s => { setSt(s); setErr(''); }).catch(e => setErr(e?.message || 'Could not load'));
  useEffect(() => { if (isAdmin) void load(); }, [isAdmin]);
  // Reading listings or checking brands goes on in the background: look again until it is done.
  const working = !!st && (st.refreshing || !!st.checkingBrands);
  useEffect(() => { if (!working) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [working]);
  if (!isAdmin) return <MEmpty icon="🔒" title="Admins only" hint="Amazon Sync is visible to administrators only." />;

  return (
    <div style={{ padding: isPhone ? 12 : '20px 24px', maxWidth: 1400, width: '100%', boxSizing: 'border-box', margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ flex: '1 1 260px' }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: M.color.ink }}>Amazon Sync</div>
          <div style={{ fontSize: 13, color: M.color.muted, marginTop: 2 }}>What is on Amazon, what can be listed, and FBA shipments.</div>
        </div>
        {st && (st.connected ? <MPill tone="good">Connected</MPill> : <MPill tone="warn">Amazon API not connected</MPill>)}
      </div>
      {err && <Note tone="bad">{err}</Note>}
      <div role="tablist" style={{ display: 'flex', gap: 2, flexWrap: 'wrap', marginBottom: 16, borderBottom: `1px solid ${M.color.line}` }}>
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} style={{
            padding: '10px 14px', fontSize: 13.5, fontWeight: tab === k ? 800 : 600, cursor: 'pointer', whiteSpace: 'nowrap',
            background: 'transparent', border: 'none', borderBottom: `3px solid ${tab === k ? M.color.brand : 'transparent'}`, marginBottom: -1,
            color: tab === k ? M.color.brand : M.color.muted, borderRadius: 0, width: 'auto',
          }}>{l}</button>))}
      </div>
      {st && tab === 'stock' && <StockTab key={st.listingsInfo?.at ?? ''} st={st} goSetup={() => setTab('setup')} goShip={() => setTab('ship')} />}
      {st && tab === 'brands' && <BrandsTab key={String(!!st.checkingBrands)} st={st} reload={load} />}
      {st && tab === 'ship' && <ShipTab st={st} goStock={() => setTab('stock')} />}
      {st && tab === 'setup' && <SetupTab st={st} reload={load} />}
    </div>
  );
}

// ── Stock ───────────────────────────────────────────────────────────────────
const SHOWS = { all: 'All in stock', on: 'On Amazon', check: 'Please check', none: 'Not on Amazon' } as const;
type Show = keyof typeof SHOWS;
const showOf = (p: Product): Show => (p.state === 'fixed' || p.state === 'listed' ? 'on' : p.state);

function StockTab({ st, goSetup, goShip }: { st: Status; goSetup: () => void; goShip: () => void }) {
  const [d, setD] = useState<Stock | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [term, setTerm] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [brand, setBrand] = useState('');
  const [can, setCan] = useState(false);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [wh, setWh] = useState(st.settings.warehouses[0]);
  const [choose, setChoose] = useState<Product | null>(null);
  const [find, setFind] = useState<Product | null>(null);
  const load = () => api<Stock>('/amazon/stock', {}, true, SLOW).then(r => { setD(r); setErr(''); }).catch(e => setErr(e?.message || 'Could not load'));
  useEffect(() => { void load(); }, []);
  const act = async (k: string, fn: () => Promise<unknown>) => { setBusy(k); try { await fn(); await load(); } catch (e: any) { alert(e?.message || 'Failed'); } finally { setBusy(''); } };

  const all = d?.products ?? [];
  const count = useMemo(() => { const c: Record<Show, number> = { all: all.length, on: 0, check: 0, none: 0 }; for (const p of all) c[showOf(p)]++; return c; }, [d]);
  const brandNames = useMemo(() => [...new Set(all.map(p => p.brand))].sort((a, b) => a.localeCompare(b)), [d]);
  const rows = all.filter(p => (show === 'all' || showOf(p) === show) && (!brand || p.brand === brand) && (!can || p.brandStatus === 'ok' || p.brandStatus === 'mixed') && (!term || matches(term, p.model, p.brand, p.ean, p.listing?.sku, p.listing?.asin)));
  const ticked = all.filter(p => qty[p.productId] !== undefined);
  const units = ticked.reduce((n, p) => n + (Number(qty[p.productId]) || 0), 0);
  const single = all.filter(p => p.state === 'listed' && new Set(p.options.filter(o => o.same).map(o => o.asin ?? o.sku)).size === 1).length;

  const send = () => act('send', async () => {
    const bad = ticked.find(p => !(Number.isInteger(Number(qty[p.productId])) && Number(qty[p.productId]) >= 1 && Number(qty[p.productId]) <= p.stock));
    if (bad) throw new Error(`${bad.model}: quantity must be 1 to ${bad.stock}`);
    // A product with a sure match but no fixed listing yet: fix the one shown on its row.
    const open = ticked.filter(p => p.state === 'listed');
    if (open.length && !confirm(`${open.length} of these will be fixed to the Amazon listing shown on their row, now and for later shipments. OK?`)) return;
    for (const p of open) await post(`/amazon/fix/${p.productId}`, { sku: p.listing!.sku }, 'PUT');
    await post('/amazon/shipments', { warehouse: wh, items: ticked.map(p => ({ productId: p.productId, quantity: Number(qty[p.productId]) })) });
    setQty({}); goShip();
  });

  if (err && !d) return <Note tone="bad">{err} <button style={{ ...btn(), ...sm, marginLeft: 8 }} onClick={load}>Try again</button></Note>;
  if (!d) return <div style={hint}>Comparing your stock with Amazon…</div>;
  return (
    <>
      {!d.known && <Note>Your Amazon listings are not in the ERP yet, so everything shows as "Not on Amazon". <button style={{ ...btn(true), ...sm, marginLeft: 6 }} onClick={goSetup}>Add the listings report</button></Note>}
      <SearchBox value={term} onChange={setTerm} placeholder="Search name, EAN, SKU, ASIN…" />
      <FilterRow style={{ marginBottom: 10 }}>
        {(Object.keys(SHOWS) as Show[]).map(k => <TogglePill key={k} on={show === k} onClick={() => setShow(k)}>{SHOWS[k]} ({count[k]})</TogglePill>)}
      </FilterRow>
      <FilterRow style={{ marginBottom: 12 }}>
        <FilterPill label="Brand" value={brand} icon={FilterIcon.brand} onChange={setBrand} options={[['', 'All Brands'], ...brandNames.map(b => [b, b] as FilterOption)]} />
        <TogglePill on={can} onClick={() => setCan(v => !v)}>Only brands I can sell{can ? ' ✓' : ''}</TogglePill>
        {(brand || can || term) && <ClearPill onClick={() => { setBrand(''); setCan(false); setTerm(''); }} />}
        {single > 0 && <button style={btn()} disabled={!!busy} onClick={() => { if (confirm(`Fix the Amazon listing of ${single} products that have only one matching page?`)) void act('all', () => post('/amazon/fix-all')); }}>{busy === 'all' ? 'Working…' : `Fix ${single} sure ${single === 1 ? 'match' : 'matches'}`}</button>}
        {d.listingsAt && <span style={hint}>Listings from {when(d.listingsAt)}</span>}
      </FilterRow>
      {!rows.length ? <MEmpty icon="✓" title="Nothing here" hint="Change the search or the filter." /> : (
        <div style={{ ...tableBox, maxHeight: '64vh' }}>
          <table className="m-cards" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Send', 'ERP product', 'ERP stock', 'Amazon listing', 'At Amazon', ''].map((h, i) => <th key={i} style={th}>{h}</th>)}</tr></thead>
            <tbody>{rows.slice(0, SHOW).map(p => {
              const on = qty[p.productId] !== undefined; const l = p.listing; const ready = p.state === 'fixed' || p.state === 'listed';
              return (
                <tr key={p.productId} style={on ? { background: '#eff6ff' } : undefined}>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>{ready ? <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input type="checkbox" aria-label={`Send ${p.model}`} style={tickBox} checked={on} onChange={() => setQty(o => { const n = { ...o }; if (on) delete n[p.productId]; else n[p.productId] = String(p.stock); return n; })} />
                    {on && <input type="number" min={1} max={p.stock} aria-label={`Quantity of ${p.model}`} style={{ ...field, minWidth: 64, width: 64, padding: '4px 6px' }} value={qty[p.productId]} onChange={e => setQty(o => ({ ...o, [p.productId]: e.target.value }))} />}
                  </div> : null}</td>
                  <td style={td} data-label="ERP product"><b>{p.model}</b><div style={{ ...hint, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>{p.brand} · {p.ean} {p.brandStatus !== 'unknown' && <MPill tone={BRAND[p.brandStatus][1]}>{BRAND[p.brandStatus][0]}</MPill>}</div></td>
                  <td style={td} data-label="ERP stock" data-short="">{p.stock}</td>
                  <td style={td} data-label="Amazon listing">
                    {l ? <>
                      <div>{l.asin ? <a href={amazonUrl(l.asin)} target="_blank" rel="noreferrer">{l.name}</a> : l.name}</div>
                      <div style={{ ...hint, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>SKU {l.sku}{p.state === 'fixed' && <MPill tone="good">Fixed</MPill>}{l.status && l.status !== 'Active' && <MPill tone="warn">{l.status}</MPill>}{p.state === 'listed' && p.options.filter(o => o.same).length > 1 && <span>{p.options.filter(o => o.same).length} matching listings</span>}</div>
                    </> : p.state === 'check' ? <span>{p.options.length} similar {p.options.length === 1 ? 'listing' : 'listings'}<div style={hint}>{p.options[0].note}</div></span> : <span style={hint}>Not on Amazon</span>}
                  </td>
                  <td style={td} data-label="At Amazon" data-short="">{l && l.fbaAvailable !== null ? <>{l.fbaAvailable} units{l.fbaInbound ? <div style={hint}>{l.fbaInbound} on the way</div> : null}</> : '—'}{l?.price != null && <div style={hint}>{rs(l.price)}</div>}</td>
                  <td style={td}><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {p.state !== 'none' && <button style={{ ...btn(p.state === 'check'), ...sm }} disabled={!!busy} onClick={() => setChoose(p)}>{p.state === 'fixed' ? 'Change' : 'Choose listing'}</button>}
                    {!ready && <button style={{ ...btn(p.state === 'none'), ...sm }} disabled={!!busy} onClick={() => setFind(p)}>Find on Amazon</button>}
                  </div></td>
                </tr>);
            })}</tbody>
          </table>
        </div>)}
      {rows.length > SHOW && <div style={hint}>Showing {SHOW} of {rows.length}. Search or pick a brand to narrow it down.</div>}
      {ticked.length > 0 && <div style={{ ...card, position: 'sticky', bottom: 8, zIndex: 5, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', boxShadow: '0 6px 20px rgba(15,23,42,.15)' }}>
        <b style={{ fontSize: 14 }}>{ticked.length} {ticked.length === 1 ? 'product' : 'products'}, {units} units</b>
        <label style={tick}>Warehouse<select aria-label="Warehouse" style={{ ...field, minWidth: 100 }} value={wh} onChange={e => setWh(e.target.value)}>{st.settings.warehouses.map(w => <option key={w}>{w}</option>)}</select></label>
        <button style={btn(true)} disabled={!!busy} onClick={send}>{busy === 'send' ? 'Making…' : 'Make shipment'}</button>
        <button style={btn()} onClick={() => setQty({})}>Clear</button>
      </div>}
      {choose && <ChooseDialog p={choose} onClose={() => setChoose(null)} act={act} onFind={() => { setFind(choose); setChoose(null); }} />}
      {find && <FindDialog p={find} st={st} onClose={() => setFind(null)} onDone={() => { setFind(null); void load(); }} />}
    </>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div data-sheet-open role="dialog" aria-modal="true" aria-label={title} onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div onClick={e => e.stopPropagation()} style={{ ...card, margin: 0, width: 'min(760px, 100%)', maxHeight: '90vh', overflow: 'auto', boxSizing: 'border-box' }}>
        <div data-keep-row style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginBottom: 10 }}><div style={{ fontWeight: 800, fontSize: 15, flex: 1, minWidth: 0 }}>{title}</div><button style={{ ...btn(), ...sm }} onClick={onClose}>Close</button></div>
        {children}
      </div>
    </div>
  );
}

function ChooseDialog({ p, onClose, act, onFind }: { p: Product; onClose: () => void; act: (k: string, fn: () => Promise<unknown>) => Promise<void>; onFind: () => void }) {
  const list = p.state === 'fixed' ? [] : p.options;
  return (
    <Dialog title={`Amazon listing for ${p.model}`} onClose={onClose}>
      <div style={{ ...hint, marginBottom: 8 }}>The listing you choose is used for every shipment of this product.</div>
      {p.state === 'fixed' && p.listing && <><div style={{ fontSize: 13, marginBottom: 10 }}>Now: {p.listing.name}<div style={hint}>SKU {p.listing.sku} · {p.listing.asin}</div></div>
        <button style={btn()} onClick={() => { onClose(); void act(p.productId, () => post(`/amazon/fix/${p.productId}`, undefined, 'DELETE')); }}>Remove, then choose again</button></>}
      {list.map(o => (
        <div key={o.sku} data-keep-row style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 0', borderTop: `1px solid ${M.color.line}` }}>
          <div style={{ flex: 1, minWidth: 0, fontSize: 13, overflowWrap: 'anywhere' }}>{o.asin ? <a href={amazonUrl(o.asin)} target="_blank" rel="noreferrer">{o.name}</a> : o.name}
            <div style={hint}>SKU {o.sku} · {o.asin} · {o.status ?? 'status not known'}{o.price != null && ` · ${rs(o.price)}`}</div>{o.note && <div style={{ fontSize: 12, color: '#92400e' }}>{o.note}</div>}</div>
          <button style={{ ...btn(true), ...sm }} onClick={() => { onClose(); void act(p.productId, () => post(`/amazon/fix/${p.productId}`, { sku: o.sku }, 'PUT')); }}>Use this</button>
        </div>))}
      {p.state !== 'fixed' && <div style={{ marginTop: 12 }}><button style={btn()} onClick={onFind}>None of these: find on Amazon</button></div>}
    </Dialog>
  );
}

/** Amazon's search results for a product that is not listed yet, and adding our offer to one of them. */
function FindDialog({ p, st, onClose, onDone }: { p: Product; st: Status; onClose: () => void; onDone: () => void }) {
  const [d, setD] = useState<Found | null>(null);
  const [err, setErr] = useState('');
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState('');
  const [pick, setPick] = useState('');
  const [price, setPrice] = useState('');
  const [battery, setBattery] = useState('');
  const [info, setInfo] = useState({ wh: '', grams: '', count: '', cells: '' });
  const [fromPage, setFromPage] = useState(false);
  const [check, setCheck] = useState<{ valid: boolean; sku: string; belowCost: boolean; problems: string[] } | null>(null);
  const search = (q = '') => { setBusy('find'); setErr(''); setCheck(null); return api<Found>(`/amazon/find/${p.productId}${q ? `?q=${encodeURIComponent(q)}` : ''}`, {}, true, SLOW).then(r => { setD(r); setPick(r.suggested ?? ''); setWords(r.searched); }).catch(e => setErr(e?.message || 'Could not search')).finally(() => setBusy('')); };
  useEffect(() => { if (st.connected) void search(); }, []);
  // Amazon's page often says what battery is in it already.
  useEffect(() => {
    setBattery(''); setInfo({ wh: '', grams: '', count: '', cells: '' }); setFromPage(false);
    if (!pick) return;
    let live = true;
    api<{ battery: string | null; wh: number | null; grams: number | null; count: number | null; cells: number | null }>(`/amazon/battery/${pick}`).then(b => {
      if (!live) return;
      const s = (n: number | null) => (n ? String(n) : '');
      setBattery(b.battery ?? ''); setInfo({ wh: s(b.wh), grams: s(b.grams), count: s(b.count), cells: s(b.cells) }); setFromPage(!!(b.battery || b.wh || b.grams || b.count || b.cells));
    }).catch(() => { /* then it is filled in by hand */ });
    return () => { live = false; };
  }, [pick]);
  const plain = `${p.brand} ${p.model}`.replace(/[()]/g, ' ');
  if (!st.connected) return (
    <Dialog title={p.model} onClose={onClose}>
      <div style={{ fontSize: 13.5, marginBottom: 12 }}>Until Amazon's API is connected, look it up in Seller Central. It shows the product page and says whether you need approval.</div>
      <div style={bar}>
        {/^\d{8,14}$/.test(p.ean) && <a style={btn(true)} href={scSearch(p.ean)} target="_blank" rel="noreferrer">Seller Central, by EAN</a>}
        <a style={btn()} href={scSearch(plain)} target="_blank" rel="noreferrer">Seller Central, by name</a>
        <a style={btn()} href={`https://www.amazon.in/s?k=${encodeURIComponent(plain)}`} target="_blank" rel="noreferrer">Amazon.in search</a>
      </div>
      <div style={hint}>After you list it there, upload a new listings report in Setup and it will show as listed here.</div>
    </Dialog>);
  const chosen = d?.results.find(r => r.asin === pick);
  const infoDone = battery === 'none' || Object.values(info).every(v => Number(v) > 0);
  const offer = async (send: boolean) => {
    if (send && !confirm(`List "${p.model}" on Amazon page ${pick} at ${rs(Number(price))}, shipped by Amazon (FBA)?${check?.belowCost ? '\n\nWarning: this price is below your cost.' : ''}`)) return;
    setBusy(send ? 'send' : 'check'); setErr('');
    try {
      const r = await post<{ sent: boolean; valid: boolean; sku: string; belowCost: boolean; problems: string[] }>('/amazon/offer', { productId: p.productId, asin: pick, price: Number(price), productType: chosen?.productType, send, belowCost: send && !!check?.belowCost, battery, batteryInfo: battery === 'none' ? null : { wh: Number(info.wh), grams: Number(info.grams), count: Number(info.count), cells: Number(info.cells) } });
      if (r.sent) { alert('Sent to Amazon. The new listing can take some minutes to appear.'); onDone(); } else setCheck(r);
    } catch (e: any) { setErr(e?.message || 'Failed'); } finally { setBusy(''); }
  };
  return (
    <Dialog title={p.model} onClose={onClose}>
      <form style={bar} onSubmit={e => { e.preventDefault(); void search(words); }}>
        <input aria-label="Search words" style={{ ...field, flex: '1 1 240px', maxWidth: 'none' }} value={words} onChange={e => setWords(e.target.value)} />
        <button style={btn()} disabled={!!busy}>{busy === 'find' ? 'Searching…' : 'Search'}</button>
      </form>
      {err && <Note tone="bad">{err}</Note>}
      {d && !d.results.length && <div style={hint}>Amazon found nothing for these words.</div>}
      {d?.results.map(r => {
        const okay = r.permission?.status === 'ok';
        return (
          <label key={r.asin} data-keep-row style={{ display: 'flex', flexDirection: 'row', gap: 12, alignItems: 'center', padding: '10px 8px', margin: 0, borderTop: `1px solid ${M.color.line}`, background: pick === r.asin ? '#eff6ff' : undefined, cursor: okay ? 'pointer' : 'default', fontWeight: 400 }}>
            <input type="radio" name="page" style={tickBox} disabled={!okay} checked={pick === r.asin} onChange={() => { setPick(r.asin); setCheck(null); }} />
            <span style={{ width: 52, height: 52, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{r.image && <img src={r.image} alt="" loading="lazy" style={{ maxWidth: 52, maxHeight: 52 }} />}</span>
            <span style={{ flex: 1, minWidth: 0, fontSize: 13, overflowWrap: 'anywhere' }}>
              <a href={amazonUrl(r.asin)} target="_blank" rel="noreferrer">{r.name}</a>
              <span style={{ ...hint, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 3 }}>
                {r.position ? `Result ${r.position}` : 'Found by barcode'}{r.position && r.barcode ? ', same barcode' : ''}
                {r.verdict === 'same' ? <MPill tone="good">Same product</MPill> : r.verdict === 'maybe' ? <MPill tone="warn">Please check</MPill> : <MPill tone="muted">Different</MPill>}
                {r.permission && <MPill tone={BRAND[r.permission.status][1]}>{BRAND[r.permission.status][0]}</MPill>}
              </span>
              {r.note && <span style={{ display: 'block', fontSize: 12, color: '#92400e' }}>{r.note}</span>}
              {r.permission?.link && <a style={{ fontSize: 12 }} href={r.permission.link} target="_blank" rel="noreferrer">Ask Amazon for approval</a>}
            </span>
          </label>);
      })}
      {chosen && <div style={{ ...bar, margin: '14px 0 0', padding: '10px 0', position: 'sticky', bottom: 0, background: '#fff', borderTop: `1px solid ${M.color.line}` }}>
        <label style={tick}>Selling price ₹<input type="number" min={1} aria-label="Selling price" style={{ ...field, minWidth: 110, width: 110 }} value={price} onChange={e => { setPrice(e.target.value); setCheck(null); }} /></label>
        <select aria-label="Battery" style={{ ...field, minWidth: 190 }} value={battery} onChange={e => { setBattery(e.target.value); setCheck(null); }}>
          <option value="">Does it have a battery?</option>
          <option value="none">No battery</option>
          <option value="inside">Lithium battery inside</option>
          <option value="separate">Lithium battery in the box, separate</option>
          <option value="bank">It is a power bank</option>
        </select>
        {battery && battery !== 'none' && ([['wh', 'Watt-hours'], ['grams', 'Battery weight (g)'], ['count', 'Batteries'], ['cells', 'Cells']] as const).map(([k, t]) =>
          <label key={k} style={tick}>{t}<input type="number" min={0} step="any" aria-label={t} style={{ ...field, minWidth: 74, width: 74 }} value={info[k]} onChange={e => { setInfo({ ...info, [k]: e.target.value }); setCheck(null); }} /></label>)}
        {battery && battery !== 'none' && <span style={{ ...hint, flexBasis: '100%' }}>{fromPage ? "Filled from Amazon's page. Check it with the box." : 'See the label or the box.'} Only mAh given? Watt-hours = mAh × 3.7 ÷ 1000.</span>}
        {!check?.valid && <button style={btn(true)} disabled={!!busy || !battery || !infoDone || !(Number(price) > 0)} onClick={() => offer(false)}>{busy === 'check' ? 'Checking…' : 'Check with Amazon'}</button>}
        {check?.valid && <button style={btn(true)} disabled={!!busy || !st.liveAllowed} onClick={() => offer(true)}>{busy === 'send' ? 'Listing…' : 'List it'}</button>}
        {d?.product.mrp ? <span style={hint}>MRP {rs(d.product.mrp)}</span> : null}
      </div>}
      {check && (check.valid ? <div style={{ ...hint, marginTop: 8, color: '#15803d' }}>Amazon accepts it. SKU will be "{check.sku}".{!st.liveAllowed && ' Listing is still locked, see Setup.'}{check.belowCost && ' Note: the price is below your cost.'}</div>
        : <div style={{ marginTop: 8, fontSize: 13, color: M.color.bad }}>Amazon would refuse it: {check.problems.join(' · ')}</div>)}
    </Dialog>
  );
}

// ── Brands ──────────────────────────────────────────────────────────────────
function BrandsTab({ st, reload }: { st: Status; reload: () => void }) {
  const [rows, setRows] = useState<Brand[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<Brand[]>('/amazon/brands', {}, true, SLOW).then(r => { setRows(r); setErr(''); }).catch(e => setErr(e?.message || 'Could not load'));
  useEffect(() => { void load(); }, []);
  const check = async (brands: string[]) => { try { await post('/amazon/brands/check', { brands }); reload(); } catch (e: any) { alert(e?.message || 'Failed'); } };
  const set = async (b: Brand, status: string) => { try { await post('/amazon/brands', { brand: b.brand, status }, 'PUT'); await load(); } catch (e: any) { alert(e?.message || 'Failed'); } };
  if (err) return <Note tone="bad">{err}</Note>;
  if (!rows) return <div style={hint}>Loading…</div>;
  const n = (s: BrandStatus) => rows.filter(b => b.status === s).length;
  return (
    <>
      <div style={bar}>
        <button style={btn(true)} disabled={!st.connected || !!st.checkingBrands} onClick={() => check([])}>{st.checkingBrands ? `Asking Amazon, ${st.checkingBrands.done} of ${st.checkingBrands.total}` : 'Check all brands with Amazon'}</button>
        <span style={hint}>{n('ok')} can be sold, {n('approval')} need approval, {n('blocked')} not allowed, {n('unknown')} not checked</span>
      </div>
      <div style={{ ...hint, marginBottom: 12 }}>Amazon decides product by product, so an answer comes from a few products of the brand.{!st.connected && ' Until the API is connected, open a product in Seller Central and set the answer here.'}</div>
      <div style={tableBox}>
        <table className="m-cards" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{['Brand', 'In stock', 'On Amazon', 'Can I sell it?', 'Details', ''].map((h, i) => <th key={i} style={th}>{h}</th>)}</tr></thead>
          <tbody>{rows.map(b => (
            <tr key={b.brand}>
              <td style={td} data-label="Brand"><b>{b.brand}</b></td>
              <td style={td} data-label="In stock" data-short="">{b.products} products<div style={hint}>{b.units} units</div></td>
              <td style={td} data-label="On Amazon" data-short="">{b.listed}</td>
              <td style={td} data-label="Can I sell it?"><select aria-label={`Can I sell ${b.brand}?`} style={{ ...field, minWidth: 150, color: b.status === 'ok' ? '#15803d' : b.status === 'blocked' ? M.color.bad : b.status === 'unknown' ? M.color.muted : '#92400e', fontWeight: 700 }} value={b.status} onChange={e => set(b, e.target.value)}>{(Object.keys(BRAND) as BrandStatus[]).map(k => <option key={k} value={k}>{BRAND[k][0]}</option>)}</select></td>
              <td style={{ ...td, color: M.color.muted }} data-label="Details">{b.note}{b.checkedAt && <div style={hint}>{b.source === 'amazon' ? 'Amazon' : 'Set by you'}, {when(b.checkedAt)}</div>}</td>
              <td style={td}><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {st.connected ? <button style={{ ...btn(), ...sm }} disabled={!!st.checkingBrands} onClick={() => check([b.brand])}>Check</button>
                  : b.sampleEan && <a style={{ ...btn(), ...sm, textDecoration: 'none' }} href={scSearch(b.sampleEan)} target="_blank" rel="noreferrer">Open in Seller Central</a>}
              </div></td>
            </tr>))}</tbody>
        </table>
      </div>
    </>
  );
}

// ── Shipments ───────────────────────────────────────────────────────────────
const STEP: Record<string, [string, Tone]> = {
  draft: ['Draft', 'muted'], planning: ['Making the plan…', 'brand'], placing: ['Asking the warehouse…', 'brand'], boxes: ['Needs box details', 'warn'], packing: ['Saving boxes…', 'brand'], ready: ['Ready to confirm', 'warn'],
  confirming: ['Confirming…', 'brand'], transporting: ['Getting transport…', 'brand'], transport: ['Choose transport', 'warn'], transport_confirming: ['Confirming transport…', 'brand'], slotting: ['Getting appointments…', 'brand'], slots: ['Choose appointment', 'warn'], booked: ['Appointment booked', 'good'], cancelled: ['Cancelled', 'muted'],
};
const isWaiting = (s: string) => ['planning', 'placing', 'packing', 'confirming', 'transporting', 'transport_confirming', 'slotting'].includes(s);

function ShipTab({ st, goStock }: { st: Status; goStock: () => void }) {
  const [rows, setRows] = useState<Shipment[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState('');
  const load = () => api<Shipment[]>('/amazon/shipments').then(r => { setRows(r); setErr(''); }).catch(e => setErr(e?.message || 'Could not load'));
  useEffect(() => { void load(); }, []);
  const waiting = (rows ?? []).some(r => isWaiting(r.step));
  useEffect(() => { if (!waiting) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [waiting]);
  if (err && !rows) return <Note tone="bad">{err}</Note>;
  if (!rows) return <div style={hint}>Loading…</div>;
  if (!rows.length) return <div style={{ textAlign: 'center' }}><MEmpty icon="📦" title="No shipments yet" hint="Tick products on the Stock tab and press Make shipment." /><button style={btn(true)} onClick={goStock}>Go to Stock</button></div>;
  return (
    <>
      {!st.liveAllowed && <Note>Shipments can be prepared here now. Making them on Amazon opens once the API is connected and real changes are allowed (see Setup). Until then use the list in Seller Central's Send to Amazon.</Note>}
      {rows.map((s, i) => <ShipCard key={s.id} s={s} st={st} open={open ? open === s.id : i === 0} onToggle={o => setOpen(o ? s.id : 'none')} reload={load} />)}
    </>
  );
}

function ShipCard({ s, st, open, onToggle, reload }: { s: Shipment; st: Status; open: boolean; onToggle: (o: boolean) => void; reload: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const units = s.items.reduce((n, i) => n + i.quantity, 0);
  const act = async (path: string, body?: unknown, method = 'POST') => { setBusy(true); try { await post(`/amazon/shipments/${s.id}/${path}`, body, method); } catch (e: any) { alert(e?.message || 'Failed'); } finally { await reload(); setBusy(false); } };
  const nameOf = (sku: string) => s.items.find(i => i.sku === sku)?.name ?? sku;
  const parts = s.state.parts ?? [];
  const copy = async () => { const t = s.items.map(i => `${i.sku}\t${i.quantity}`).join('\n'); try { await navigator.clipboard.writeText(t); alert('SKU and quantity list copied'); } catch { prompt('Copy this list', t); } };
  return (
    <div style={{ ...card, padding: 0 }}>
      <button aria-expanded={open} onClick={() => onToggle(!open)} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', width: '100%', height: 'auto', minHeight: 48, padding: '12px 16px', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', color: M.color.ink }}>
        <b style={{ fontSize: 14 }}>{s.warehouse}</b><span style={{ fontSize: 13 }}>{s.items.length} products, {units} units</span><span style={hint}>{when(s.createdAt)}</span><span style={{ flex: 1 }} />
        <MPill tone={STEP[s.step]?.[1] ?? 'muted'}>{STEP[s.step]?.[0] ?? s.step}</MPill>
      </button>
      {open && <div style={{ padding: '0 16px 16px' }}>
        {s.problem && <Note tone="bad">{s.problem}</Note>}
        <div style={{ borderTop: `1px solid ${M.color.line}` }}>{s.items.map(i => <div key={i.sku} data-keep-row style={{ display: 'flex', gap: 10, padding: '7px 0', borderBottom: `1px solid ${M.color.line}`, fontSize: 13 }}><span style={{ flex: 1, minWidth: 0 }}>{i.name}<span style={{ ...hint, display: 'block' }}>SKU {i.sku}</span></span><b>{i.quantity}</b></div>)}</div>
        <div style={{ marginTop: 12 }}>
          {s.step === 'draft' && <div style={bar}>
            <label style={tick}>Warehouse<select aria-label="Warehouse" style={{ ...field, minWidth: 100 }} value={s.warehouse} disabled={busy} onChange={e => act('warehouse', { warehouse: e.target.value }, 'PUT')}>{[...new Set([s.warehouse, ...st.settings.warehouses])].map(w => <option key={w}>{w}</option>)}</select></label>
            <button style={btn(true)} disabled={busy || !st.liveAllowed} onClick={() => act('plan')}>Make plan on Amazon</button>
            <button style={btn()} onClick={copy}>Copy SKU list</button>
            <a style={{ ...btn(), textDecoration: 'none' }} href="https://sellercentral.amazon.in/fba/sendtoamazon" target="_blank" rel="noreferrer">Open Send to Amazon</a>
          </div>}
          {isWaiting(s.step) && <div style={hint}>Amazon is working on it. This page updates by itself.</div>}
          {s.step === 'boxes' && <Boxes parts={parts} nameOf={nameOf} busy={busy} onSave={b => act('boxes', { boxes: b })} />}
          {s.step === 'ready' && <>
            <div style={{ fontSize: 13, marginBottom: 10 }}>{parts.map(p => `${p.warehouse ?? s.warehouse}${p.city ? `, ${p.city}` : ''}: ${p.items.reduce((n, i) => n + i.quantity, 0)} units`).join(' · ')}. Amazon's placement fee: {rs(s.state.fee ?? 0)}</div>
            <button style={btn(true)} disabled={busy} onClick={() => { if (confirm(`Confirm this shipment to ${s.warehouse}? Products, quantities and warehouse cannot be changed after this.`)) void act('confirm'); }}>Confirm shipment</button></>}
          {s.step === 'transport' && <>
            {parts.map(p => <div key={p.shipmentId} style={{ marginBottom: 10 }}><div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>{p.confirmationId ?? s.warehouse}: how do you send it?</div>{(s.state.transport?.[p.shipmentId] ?? []).map(o => <label key={o.id} style={{ ...tick, padding: '4px 0' }}><input type="radio" style={tickBox} name={p.shipmentId} checked={choice[p.shipmentId] === o.id} onChange={() => setChoice(c => ({ ...c, [p.shipmentId]: o.id }))} />{o.mode === 'GROUND_SMALL_PARCEL' ? 'Own transport, boxes' : /FREIGHT/.test(o.mode) ? 'Own transport, truck' : o.mode}{o.carrier && ` (${o.carrier})`}</label>)}</div>)}
            <button style={btn(true)} disabled={busy || parts.some(p => !choice[p.shipmentId])} onClick={() => act('transport', { choice })}>Confirm transport</button></>}
          {(s.step === 'slots' || s.step === 'booked') && <>
            {parts.map(p => { const done = s.state.booked?.[p.shipmentId]; const slots = (s.state.slots?.[p.shipmentId] ?? []); return (
              <div key={p.shipmentId} style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>{p.confirmationId ?? s.warehouse}{done && <span style={{ color: '#15803d' }}>: {when(done.start)}{done.appointmentId ? `, appointment ${done.appointmentId}` : ''}</span>}</div>
                {s.step === 'slots' && <div style={{ ...bar, margin: 0 }}>{slots.slice(0, 12).map((o, i) => <button key={o.slotId} style={{ ...btn(i === 0 && !done), ...sm }} disabled={busy} onClick={() => { if (confirm(`${done ? 'Change' : 'Book'} the appointment ${done ? 'to' : 'for'} ${when(o.start)}?`)) void act('book', { shipmentId: p.shipmentId, slotId: o.slotId }); }}>{when(o.start)}{i === 0 ? ' (earliest)' : ''}</button>)}</div>}
              </div>); })}
            <button style={{ ...btn(), ...sm }} disabled={busy} onClick={() => act('slots')}>{s.step === 'booked' ? 'Change appointment' : 'Load times again'}</button>
            {s.step === 'booked' && <div style={{ ...hint, marginTop: 10 }}>Print the box labels in Seller Central, then enter the goods in Stock Out. This page does not reduce ERP stock.</div>}</>}
          {['draft', 'boxes', 'ready'].includes(s.step) && <div style={{ marginTop: 12 }}><button style={{ ...btn(), ...sm }} disabled={busy} onClick={() => { if (confirm('Cancel this shipment?')) void act('cancel'); }}>Cancel shipment</button></div>}
        </div>
      </div>}
    </div>
  );
}

type Box = { shipmentId: string; count: string; length: string; width: string; height: string; weight: string; items: Record<string, string> };
function Boxes({ parts, nameOf, busy, onSave }: { parts: Part[]; nameOf: (sku: string) => string; busy: boolean; onSave: (b: unknown[]) => void }) {
  const empty = (p: Part, full: boolean): Box => ({ shipmentId: p.shipmentId, count: '1', length: '', width: '', height: '', weight: '', items: Object.fromEntries(p.items.map(i => [i.sku, full ? String(i.quantity) : '0'])) });
  const [list, setList] = useState<Box[]>(() => parts.map(p => empty(p, true)));
  const set = (i: number, patch: Partial<Box>) => setList(l => l.map((b, k) => (k === i ? { ...b, ...patch } : b)));
  const num: React.CSSProperties = { ...field, minWidth: 66, width: 66, padding: '6px 8px' };
  const packed = (p: Part, sku: string) => list.filter(b => b.shipmentId === p.shipmentId).reduce((n, b) => n + (Number(b.count) || 0) * (Number(b.items[sku]) || 0), 0);
  const equal = parts.every(p => p.items.every(i => packed(p, i.sku) === i.quantity));
  return (
    <>
      {parts.map((p, pi) => (
        <div key={p.shipmentId} style={{ marginBottom: 14 }}>
          <div style={{ fontWeight: 800, fontSize: 13.5, marginBottom: 8 }}>{parts.length > 1 ? `Part ${pi + 1}: ` : ''}Boxes for {p.warehouse ?? 'Amazon'}</div>
          {list.map((b, i) => b.shipmentId !== p.shipmentId ? null : (
            <div key={i} style={{ border: `1px solid ${M.color.line}`, borderRadius: 10, padding: 12, marginBottom: 8 }}>
              <div style={{ ...bar, marginBottom: 8 }}>{([['count', 'Boxes'], ['length', 'Length cm'], ['width', 'Width cm'], ['height', 'Height cm'], ['weight', 'Weight kg']] as const).map(([k, l]) => <label key={k} style={{ ...tick, flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}>{l}<input type="number" min={0} style={num} value={b[k]} onChange={e => set(i, { [k]: e.target.value } as Partial<Box>)} /></label>)}</div>
              {p.items.map(it => <label key={it.sku} data-keep-row style={{ ...tick, padding: '3px 0' }}><input type="number" min={0} aria-label={`${nameOf(it.sku)} in each box`} style={num} value={b.items[it.sku] ?? '0'} onChange={e => set(i, { items: { ...b.items, [it.sku]: e.target.value } })} />{nameOf(it.sku)}</label>)}
              {list.filter(x => x.shipmentId === p.shipmentId).length > 1 && <button style={{ ...btn(), ...sm, marginTop: 6 }} onClick={() => setList(l => l.filter((_, k) => k !== i))}>Remove box</button>}
            </div>))}
          {p.items.filter(i => packed(p, i.sku) !== i.quantity).map(i => <div key={i.sku} style={{ fontSize: 12.5, color: M.color.bad }}>{nameOf(i.sku)}: {packed(p, i.sku)} packed of {i.quantity}</div>)}
          <button style={{ ...btn(), ...sm, marginTop: 6 }} onClick={() => setList(l => [...l, empty(p, false)])}>Add another kind of box</button>
        </div>))}
      <button style={btn(true)} disabled={busy || !equal} onClick={() => onSave(list.map(b => ({ ...b, count: Number(b.count), length: Number(b.length), width: Number(b.width), height: Number(b.height), weight: Number(b.weight), items: Object.entries(b.items).map(([sku, q]) => ({ sku, quantity: Number(q) })) })))}>Save boxes</button>
    </>
  );
}

// ── Setup ───────────────────────────────────────────────────────────────────
/** Amazon writes the report in UTF-8 or, for some accounts, Windows-1252. Only the needed columns are sent. */
async function readReport(f: File): Promise<string> {
  const buf = await f.arrayBuffer();
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1252').decode(buf); }
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const head = lines[0].split('\t').map(h => h.trim().toLowerCase());
  const drop = new Set(head.map((h, i) => (/description|image|note|shipping|zshop|bid|browse/.test(h) ? i : -1)).filter(i => i >= 0));
  return lines.map(l => l.split('\t').filter((_, i) => !drop.has(i)).join('\t')).join('\n');
}

function SetupTab({ st, reload }: { st: Status; reload: () => Promise<unknown> }) {
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [wh, setWh] = useState(st.settings.warehouses.join(', '));
  const [a, setA] = useState<Address>(st.settings.address ?? { name: '', companyName: '', addressLine1: '', addressLine2: '', city: '', stateOrProvinceCode: '', postalCode: '', phoneNumber: '' });
  const act = async (k: string, fn: () => Promise<unknown>) => { setBusy(k); setMsg(''); try { await fn(); await reload(); } catch (e: any) { alert(e?.message || 'Failed'); } finally { setBusy(''); } };
  const upload = (f: File | undefined) => { if (f) void act('up', async () => { const r = await post<{ listings: number }>('/amazon/listings/import', { text: await readReport(f) }); setMsg(`${r.listings.toLocaleString('en-IN')} listings read. See the Stock tab.`); }); };
  const steps: [boolean, string, string][] = [
    [!st.missingKeys.length, 'Amazon keys on the server', st.missingKeys.length ? `Missing on Render: ${st.missingKeys.join(', ')}` : 'All four keys are set'],
    [st.environment === 'production', 'Your real Amazon account', st.environment === 'production' ? 'Reading your amazon.in account' : 'Set AMAZON_ENV to production once Amazon approves the app'],
    [st.liveAllowed, 'Listing and shipping from here', st.liveAllowed ? 'Allowed. You still confirm each one' : 'Locked. Set AMAZON_ALLOW_LIVE to yes when you are ready'],
  ];
  const f = (k: keyof Address, label: string) => <label style={{ ...tick, flexDirection: 'column', alignItems: 'flex-start', gap: 3, flex: '1 1 200px' }}>{label}<input style={{ ...field, width: '100%', maxWidth: 'none' }} value={a[k] ?? ''} onChange={e => setA({ ...a, [k]: e.target.value })} /></label>;
  return (
    <>
      <div style={card}>
        <div style={{ fontWeight: 800, marginBottom: 4 }}>Your Amazon listings</div>
        <div style={{ ...hint, marginBottom: 10 }}>In Seller Central open <a href="https://sellercentral.amazon.in/listing/reports" target="_blank" rel="noreferrer">Inventory reports</a>, request "All Listings Report", download it and add the file here. {st.listingsInfo ? `Now in the ERP: ${st.listings.toLocaleString('en-IN')} listings, from ${when(st.listingsInfo.at)}.` : ''}</div>
        <div style={{ ...bar, margin: 0 }}>
          <label style={{ ...btn(true), margin: 0 }}>{busy === 'up' ? 'Reading…' : 'Add report file'}<input type="file" accept=".txt,.tsv,.csv,text/plain" disabled={!!busy} style={{ position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden', padding: 0 }} onChange={e => { upload(e.target.files?.[0]); e.target.value = ''; }} /></label>
          {st.connected && <button style={btn()} disabled={!!busy || st.refreshing} onClick={() => act('rf', () => post('/amazon/listings/refresh'))}>{st.refreshing ? 'Reading from Amazon…' : 'Read from Amazon'}</button>}
          {msg && <span style={{ fontSize: 13, color: '#15803d' }}>{msg}</span>}
          {st.listingsError && <span style={{ fontSize: 13, color: M.color.bad }}>{st.listingsError}</span>}
        </div>
      </div>
      <div style={card}>
        <div style={{ fontWeight: 800, marginBottom: 8 }}>Connection</div>
        {steps.map(([done, t, d]) => (
          <div key={t} data-keep-row style={{ display: 'flex', gap: 10, padding: '8px 0', borderTop: `1px solid ${M.color.line}` }}>
            <span aria-label={done ? 'Done' : 'To do'} style={{ width: 20, flex: 'none', fontWeight: 800, color: done ? '#15803d' : M.color.muted }}>{done ? '✓' : '○'}</span>
            <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}><div style={{ fontSize: 13.5, fontWeight: 700 }}>{t}</div><div style={hint}>{d}</div></div>
          </div>))}
        <div style={{ ...bar, margin: '12px 0 0' }}>
          <button style={btn()} disabled={!!busy} onClick={() => act('test', () => post('/amazon/test'))}>{busy === 'test' ? 'Testing…' : 'Test connection'}</button>
          {st.lastTest && <span style={{ fontSize: 13, color: st.lastTest.ok ? '#15803d' : M.color.bad, overflowWrap: 'anywhere' }}>{st.lastTest.message} ({when(st.lastTest.at)})</span>}
        </div>
      </div>
      <div style={card}>
        <div style={{ fontWeight: 800, marginBottom: 4 }}>Warehouses</div>
        <div style={{ ...hint, marginBottom: 10 }}>In the order you prefer. The first one is offered first.</div>
        <div style={{ ...bar, margin: 0 }}><input aria-label="Warehouse codes" style={{ ...field, flex: '1 1 260px', maxWidth: 420 }} value={wh} onChange={e => setWh(e.target.value)} /><button style={btn()} disabled={!!busy} onClick={() => act('wh', () => post('/amazon/settings', { warehouses: wh }, 'PUT'))}>Save</button></div>
      </div>
      <div style={card}>
        <div style={{ fontWeight: 800, marginBottom: 4 }}>Pickup address</div>
        <div style={{ ...hint, marginBottom: 10 }}>The address your shipments leave from, as registered with Amazon.</div>
        <div style={{ ...bar, alignItems: 'flex-end' }}>{f('name', 'Contact name')}{f('companyName', 'Company')}{f('phoneNumber', 'Phone')}{f('addressLine1', 'Address')}{f('addressLine2', 'Address, second line')}{f('city', 'City')}{f('stateOrProvinceCode', 'State')}{f('postalCode', 'PIN code')}</div>
        <button style={btn()} disabled={!!busy} onClick={() => act('ad', () => post('/amazon/settings', { address: a }, 'PUT'))}>Save address</button>
      </div>
    </>
  );
}

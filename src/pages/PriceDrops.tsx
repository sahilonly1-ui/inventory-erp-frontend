/*
 * Analytics → Price Drops: products that became cheaper than ANYWHERE in the market.
 *
 * Stores keep matching each other (Amazon is at ₹13,999, so Reliance comes down to
 * ₹13,999 too) — nothing got cheaper for a buyer, so that is not shown. A row appears
 * only when one store goes below the lowest price every other store had, and only
 * while it is still the cheapest. One row per product.
 * Filter by period, category, brand, store and our own stock; the brand and store
 * breakdowns double as filters (tap a bar).
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useIsPhone, M, MEmpty, mInput } from '../mobile/ui';

type StoreKey = 'amazon' | 'flipkart' | 'reliance' | 'croma' | 'official';
const STORES: { key: StoreKey; label: string; color: string }[] = [
  { key: 'amazon', label: 'Amazon', color: '#ff9900' },
  { key: 'flipkart', label: 'Flipkart', color: '#2874f0' },
  { key: 'reliance', label: 'Reliance Digital', color: '#e42529' },
  { key: 'croma', label: 'Croma', color: '#12a29b' },
  { key: 'official', label: 'Brand site', color: '#475569' },
];
const storeOf = (k: StoreKey) => STORES.find(s => s.key === k) ?? { key: k, label: k, color: '#475569' };

interface Drop {
  itemId: string; name: string; brand: string | null; category: string | null; mrp: number | null; store: StoreKey;
  /** was = the market low just before (cheapest of every store), set by wasStore; storeWas = this store's own earlier price. */
  was: number; wasStore: StoreKey; storeWas: number; now: number; drop: number; pct: number; droppedAt: string; prevAt: string; url: string | null;
  inStock: boolean | null; effectivePrice: number | null; bestOffer: string | null; stock: number;
  /** Stores that have since come down to the same price; the next cheapest store above it. */
  matchedBy: StoreKey[]; nextBest: { store: StoreKey; price: number } | null;
}
type Sort = 'pct' | 'amount' | 'new' | 'price';
type StockF = '' | 'have' | 'none';

const PERIODS = [{ d: 1, l: '24 hours' }, { d: 3, l: '3 days' }, { d: 7, l: '7 days' }, { d: 30, l: '30 days' }, { d: 90, l: '90 days' }];
const pctTxt = (n: number) => String(Math.round(n * 10) / 10);
const inr = (n: number | null | undefined) => (n == null ? '—' : '₹' + Math.round(n).toLocaleString('en-IN'));
function ago(s: string): string {
  const m = Math.round((Date.now() - new Date(s).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
const stamp = (s: string) => new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
function offerLabel(b: string | null): string {
  if (!b) return '';
  const parts = b.split(' · ');
  const short = (t: string) => t.replace(/^Credit Card$/, 'CC').replace(/^Debit Card$/, 'DC').replace(/^Credit & Debit$/, 'CC/DC');
  const saving = /^₹/.test(parts[0]) ? parts.shift()! : '';
  const card = parts[1] && !/swipe|emi/i.test(parts[1]) ? short(parts[1]) : '';
  const emi = /^emi$/i.test(parts[parts.length - 1] || '') ? ' (EMI)' : '';
  return [saving, [parts[0] || '', card].filter(Boolean).join(' ') + emi].filter(Boolean).join(' · ');
}

// Filters survive leaving the page; the last list shows at once while a fresh one loads.
const KEY = 'erp_price_drops_filters_v2';
const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } })();
const cache = new Map<number, Drop[]>();

const btn = (on = false): React.CSSProperties => ({
  height: 36, padding: '0 14px', borderRadius: 9, fontSize: 13, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
  border: on ? '1px solid #15803d' : `1px solid ${M.color.line}`, background: on ? '#15803d' : '#fff', color: on ? '#fff' : M.color.ink,
});

export default function PriceDrops() {
  const { user } = useAuth();
  const isAdmin = (user?.permissions ?? []).includes('*');
  const isPhone = useIsPhone();
  const nav = useNavigate();

  const [days, setDays] = useState<number>(saved.days ?? 1);
  const [rows, setRows] = useState<Drop[] | null>(() => cache.get(saved.days ?? 1) ?? null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string>(saved.cat ?? '');
  const [brand, setBrand] = useState<string>(saved.brand ?? '');
  const [store, setStore] = useState<string>(saved.store ?? '');
  const [stock, setStock] = useState<StockF>(saved.stock ?? '');
  const [minPct, setMinPct] = useState<number>(saved.minPct ?? 0);
  const [sort, setSort] = useState<Sort>(saved.sort ?? 'pct');
  const [limit, setLimit] = useState(60);

  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify({ days, cat, brand, store, stock, minPct, sort })); } catch { /* private mode */ } },
    [days, cat, brand, store, stock, minPct, sort]);

  const load = (d = days) => {
    setErr('');
    // Out-of-stock listings can't be bought, so they are no deal.
    return api<Drop[]>(`/price-watch/drops?days=${d}`)
      .then(r => { const list = r.filter(x => x.inStock !== false); cache.set(d, list); setRows(list); })
      .catch(e => { setErr(e?.message || 'Could not load price drops'); setRows(r => r ?? []); });
  };
  useEffect(() => {
    if (!isAdmin) return;
    setRows(cache.get(days) ?? null);
    void load(days);
    const t = setInterval(() => { if (!document.hidden) void load(days); }, 5 * 60_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, isAdmin]);
  useEffect(() => setLimit(60), [days, cat, brand, store, stock, minPct, sort, q]);

  // Options come from what dropped in this period, so every choice shows something.
  const catOptions = useMemo(() => [...new Set((rows ?? []).map(r => r.category).filter(Boolean) as string[])].sort(), [rows]);
  const brandOptions = useMemo(() => [...new Set((rows ?? []).filter(r => !cat || r.category === cat).map(r => r.brand).filter(Boolean) as string[])].sort(), [rows, cat]);

  // Everything but brand/store applied — the breakdowns are built from this.
  const base = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
    return (rows ?? []).filter(r =>
      (!cat || r.category === cat) &&
      (!stock || (stock === 'have' ? r.stock > 0 : r.stock <= 0)) &&
      r.pct >= minPct &&
      (!words.length || words.every(w => squash(`${r.brand ?? ''} ${r.name}`).includes(squash(w)))));
  }, [rows, cat, stock, minPct, q]);

  const shown = useMemo(() => {
    const list = base.filter(r => (!brand || r.brand === brand) && (!store || r.store === store));
    const by: Record<Sort, (a: Drop, b: Drop) => number> = {
      pct: (a, b) => b.pct - a.pct,
      amount: (a, b) => b.drop - a.drop,
      new: (a, b) => +new Date(b.droppedAt) - +new Date(a.droppedAt),
      price: (a, b) => a.now - b.now,
    };
    return [...list].sort(by[sort]);
  }, [base, brand, store, sort]);

  const kpi = useMemo(() => {
    const products = new Set(shown.map(r => r.itemId)).size;
    const avg = shown.length ? shown.reduce((n, r) => n + r.pct, 0) / shown.length : 0;
    const top = shown.reduce<Drop | null>((m, r) => (!m || r.drop > m.drop ? r : m), null);
    const ours = new Set(shown.filter(r => r.stock > 0).map(r => r.itemId)).size;
    return { products, avg, top, ours };
  }, [shown]);

  const brandBars = useMemo(() => {
    const m = new Map<string, { n: number; pct: number }>();
    for (const r of base.filter(r => !store || r.store === store)) {
      const k = r.brand || 'Other'; const e = m.get(k) ?? { n: 0, pct: 0 }; e.n++; e.pct += r.pct; m.set(k, e);
    }
    return [...m].map(([k, v]) => ({ k, n: v.n, avg: v.pct / v.n })).sort((a, b) => b.n - a.n).slice(0, isPhone ? 6 : 10);
  }, [base, store, isPhone]);
  const storeBars = useMemo(() => {
    const m = new Map<StoreKey, number>();
    for (const r of base.filter(r => !brand || r.brand === brand)) m.set(r.store, (m.get(r.store) ?? 0) + 1);
    return STORES.map(s => ({ ...s, n: m.get(s.key) ?? 0 })).filter(s => s.n > 0);
  }, [base, brand]);

  const filtersOn = !!(cat || brand || store || stock || minPct || q);
  const clear = () => { setCat(''); setBrand(''); setStore(''); setStock(''); setMinPct(0); setQ(''); };
  const openItem = (id: string) => nav(`/market-prices?open=${encodeURIComponent(id)}`);

  const exportCsv = () => {
    const head = ['Product', 'Brand', 'Category', 'Cheapest store', 'New price', 'Market low before', 'Was on', 'Drop ₹', 'Drop %', 'Next cheapest', 'Next price', 'Matched by', 'With offer', 'Offer', 'Dropped at', 'Our stock', 'Link'];
    const cell = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [head, ...shown.map(r => [r.name, r.brand, r.category, storeOf(r.store).label, Math.round(r.now), Math.round(r.was), storeOf(r.wasStore).label, Math.round(r.drop), pctTxt(r.pct),
      r.nextBest ? storeOf(r.nextBest.store).label : '', r.nextBest ? Math.round(r.nextBest.price) : '', (r.matchedBy ?? []).map(k => storeOf(k).label).join(' / '),
      r.effectivePrice != null ? Math.round(r.effectivePrice) : '', r.bestOffer ?? '', stamp(r.droppedAt), r.stock, r.url ?? ''])].map(l => l.map(cell).join(','));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `price-drops-${days}d${cat ? '-' + cat : ''}${brand ? '-' + brand : ''}.csv`.replace(/\s+/g, '_');
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  if (!isAdmin) return <MEmpty icon="🔒" title="Admins only" hint="Price drops are visible to the admin." />;

  const sel: React.CSSProperties = { ...mInput, height: isPhone ? 44 : 40, minWidth: 0 };
  const maxBrand = Math.max(1, ...brandBars.map(b => b.n));

  return (
    <div style={{ maxWidth: 1400, margin: '0 auto' }}>
      {/* Header */}
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ flex: '1 1 260px', minWidth: 0 }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: M.color.ink }}>📉 Price Drops</div>
          <div style={{ fontSize: 13, color: M.color.muted, marginTop: 2, lineHeight: 1.45 }}>
            New lowest prices in the market — a product shows only when one store goes <b>below every other store</b>.
            Stores just matching each other are left out, and so is anything out of stock.
          </div>
        </div>
        <div style={isPhone ? { display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0,1fr))', gap: 6, width: '100%' } : { display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {PERIODS.map(p => (
            <button key={p.d} onClick={() => setDays(p.d)} style={{ ...btn(p.d === days), padding: isPhone ? 0 : '0 14px', fontSize: isPhone ? 12 : 13 }}>
              {isPhone ? p.l.replace(' hours', 'h').replace(' days', 'd') : p.l}
            </button>
          ))}
        </div>
      </div>

      {err && <div style={{ padding: '10px 14px', borderRadius: 10, background: M.color.badBg, border: '1px solid #fecaca', color: M.color.bad, fontSize: 13, marginBottom: 12 }}>
        {err} <button onClick={() => load()} style={{ ...btn(), height: 28, marginLeft: 8 }}>Retry</button></div>}

      {/* KPIs */}
      <div style={{ display: 'grid', gridTemplateColumns: isPhone ? 'minmax(0,1fr) minmax(0,1fr)' : 'repeat(4, minmax(0,1fr))', gap: 10, marginBottom: 14 }}>
        <Kpi label="New market lows" value={rows ? String(shown.length) : '…'} sub="products cheaper than anywhere before" tone="#15803d" />
        <Kpi label="Average drop" value={rows ? `${kpi.avg.toFixed(1)}%` : '…'} sub={`below the old market low · last ${PERIODS.find(p => p.d === days)?.l ?? ''}`} tone="#0f766e" />
        <Kpi label="Biggest drop" value={kpi.top ? `−${inr(kpi.top.drop)}` : '—'} sub={kpi.top ? kpi.top.name : ''} tone="#b45309" onClick={kpi.top ? () => openItem(kpi.top!.itemId) : undefined} />
        <Kpi label="We have stock" value={rows ? String(kpi.ours) : '…'} sub="products already in stock" tone="#1d4ed8" onClick={() => setStock(stock === 'have' ? '' : 'have')} active={stock === 'have'} />
      </div>

      {/* Filters */}
      <div style={{ background: '#fff', border: `1px solid ${M.color.line}`, borderRadius: 12, padding: 12, marginBottom: 14,
        display: 'grid', gap: 8, gridTemplateColumns: isPhone ? 'minmax(0,1fr) minmax(0,1fr)' : 'minmax(0,2fr) repeat(6, minmax(0,1fr))' }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search product…" style={{ ...sel, gridColumn: isPhone ? '1 / -1' : undefined }} />
        <select value={cat} onChange={e => { setCat(e.target.value); setBrand(''); }} style={sel}>
          <option value="">All categories</option>
          {catOptions.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={brand} onChange={e => setBrand(e.target.value)} style={sel}>
          <option value="">All brands</option>
          {brandOptions.map(b => <option key={b} value={b}>{b}</option>)}
        </select>
        <select value={store} onChange={e => setStore(e.target.value)} style={sel}>
          <option value="">All stores</option>
          {STORES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <select value={stock} onChange={e => setStock(e.target.value as StockF)} style={sel}>
          <option value="">Our stock: any</option>
          <option value="have">We have stock</option>
          <option value="none">We have no stock</option>
        </select>
        <select value={minPct} onChange={e => setMinPct(Number(e.target.value))} style={sel}>
          <option value={0}>Any drop</option>
          {[3, 5, 10, 15, 20].map(n => <option key={n} value={n}>{n}% or more</option>)}
        </select>
        <select value={sort} onChange={e => setSort(e.target.value as Sort)} style={sel}>
          <option value="pct">Biggest % first</option>
          <option value="amount">Biggest ₹ first</option>
          <option value="new">Newest first</option>
          <option value="price">Lowest price first</option>
        </select>
        <div data-keep-row style={{ gridColumn: '1 / -1', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5, color: M.color.muted }}>
          <span style={{ flex: 1, minWidth: 0 }}>Showing <b style={{ color: M.color.ink }}>{shown.length}</b> of {rows?.length ?? 0} products</span>
          {filtersOn && <button onClick={clear} style={{ ...btn(), height: 32 }}>✕ Clear filters</button>}
          <button onClick={exportCsv} disabled={!shown.length} style={{ ...btn(), height: 32 }}>⬇ Export</button>
        </div>
      </div>

      {/* Breakdowns */}
      {!!rows?.length && (
        <div style={{ display: 'grid', gridTemplateColumns: isPhone ? 'minmax(0,1fr)' : 'minmax(0,2fr) minmax(0,1fr)', gap: 12, marginBottom: 14 }}>
          <Panel title="By brand" hint="tap to filter">
            {!brandBars.length ? <Faint>Nothing for these filters.</Faint> : brandBars.map(b => (
              <button key={b.k} onClick={() => setBrand(brand === b.k ? '' : b.k)} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,110px) minmax(0,1fr) auto', gap: 10, alignItems: 'center', width: '100%',
                background: brand === b.k ? '#f0fdf4' : 'none', border: 'none', borderRadius: 8, padding: '5px 6px', cursor: 'pointer', minHeight: 0, textAlign: 'left' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: M.color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.k}</span>
                <span style={{ height: 10, borderRadius: 99, background: '#ecfdf5', overflow: 'hidden' }}>
                  <span style={{ display: 'block', height: '100%', width: `${(b.n / maxBrand) * 100}%`, background: brand === b.k ? '#15803d' : '#4ade80', borderRadius: 99 }} />
                </span>
                <span style={{ fontSize: 12, color: M.color.muted, whiteSpace: 'nowrap' }}><b style={{ color: M.color.ink }}>{b.n}</b> · avg {b.avg.toFixed(1)}%</span>
              </button>
            ))}
          </Panel>
          <Panel title="Who went lowest" hint="tap to filter">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {!storeBars.length ? <Faint>Nothing for these filters.</Faint> : storeBars.map(s => (
                <button key={s.key} onClick={() => setStore(store === s.key ? '' : s.key)} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, height: 36, padding: '0 12px', borderRadius: 999, cursor: 'pointer',
                  border: `1px solid ${store === s.key ? s.color : M.color.line}`, background: store === s.key ? s.color : '#fff', color: store === s.key ? '#fff' : M.color.ink, fontWeight: 700, fontSize: 13 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 99, background: store === s.key ? '#fff' : s.color }} />{s.label}<span style={{ opacity: 0.75 }}>{s.n}</span>
                </button>
              ))}
            </div>
          </Panel>
        </div>
      )}

      {/* List */}
      {rows === null ? <Faint>Loading price drops…</Faint>
        : !shown.length ? <MEmpty icon="📉" title={rows.length ? 'Nothing matches these filters' : 'No new market lows in this period'} hint={rows.length ? 'Clear a filter or choose a longer period.' : 'No store went below the rest. Try a longer period.'} />
        : isPhone ? (
          <div style={{ display: 'grid', gap: 10 }}>
            {shown.slice(0, limit).map(d => <DropCard key={d.itemId} d={d} onOpen={openItem} />)}
          </div>
        ) : (
          <div style={{ background: '#fff', border: `1px solid ${M.color.line}`, borderRadius: 12, overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr style={{ background: '#f8fafc' }}>{['Product', 'New lowest price', 'Market low before', 'Drop', 'Next cheapest now', 'With offer', 'When', 'Our stock', ''].map(h => (
                <th key={h} style={{ textAlign: 'left', padding: '9px 10px', fontSize: 11, color: M.color.muted, borderBottom: `1px solid ${M.color.line}`, textTransform: 'uppercase', letterSpacing: 0.3, whiteSpace: 'nowrap' }}>{h}</th>))}</tr></thead>
              <tbody>
                {shown.slice(0, limit).map(d => {
                  const s = storeOf(d.store); const w = storeOf(d.wasStore);
                  return (
                    <tr key={d.itemId} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '9px 10px', minWidth: 230 }}>
                        <button onClick={() => openItem(d.itemId)} style={{ background: 'none', border: 'none', padding: 0, fontWeight: 700, color: M.color.ink, cursor: 'pointer', textAlign: 'left' }}>{d.name}</button>
                        <div style={{ fontSize: 11.5, color: M.color.faint }}>{[d.brand, d.category].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                        <div style={{ fontSize: 15, fontWeight: 900, color: '#15803d' }}>{inr(d.now)}</div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: s.color }}>{s.label}{!!d.matchedBy?.length && <span style={{ color: M.color.muted, fontWeight: 500 }}> · also {d.matchedBy.map(k => storeOf(k).label).join(', ')}</span>}</div>
                      </td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }} title={d.wasStore !== d.store ? `${s.label} itself was ${inr(d.storeWas)}` : ''}>
                        <div style={{ color: M.color.muted, textDecoration: 'line-through' }}>{inr(d.was)}</div>
                        <div style={{ fontSize: 11.5, color: M.color.faint }}>lowest was {d.wasStore === d.store ? `${w.label} itself` : w.label}</div>
                      </td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}><Pct d={d} /></td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}><NextBest d={d} /></td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }} title={d.bestOffer ?? ''}>
                        {d.effectivePrice != null ? <><b style={{ color: '#15803d' }}>{inr(d.effectivePrice)}</b><div style={{ fontSize: 11, color: M.color.muted, maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis' }}>{offerLabel(d.bestOffer)}</div></> : '—'}
                      </td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap', color: M.color.muted }} title={`Dropped ${stamp(d.droppedAt)}`}>{ago(d.droppedAt)}</td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap', fontWeight: 700, color: d.stock > 0 ? M.color.good : M.color.bad }}>{d.stock > 0 ? d.stock : 'No stock'}</td>
                      <td style={{ padding: '9px 10px' }}>{d.url && <a href={d.url} target="_blank" rel="noreferrer" style={{ ...btn(true), height: 30, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>Buy ↗</a>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      {shown.length > limit && (
        <div style={{ textAlign: 'center', margin: '14px 0' }}>
          <button onClick={() => setLimit(l => l + 60)} style={{ ...btn(), height: 40, width: isPhone ? '100%' : undefined }}>Show more ({shown.length - limit} left)</button>
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, sub, tone, onClick, active }: { label: string; value: string; sub?: string; tone: string; onClick?: () => void; active?: boolean }) {
  return (
    <div onClick={onClick} role={onClick ? 'button' : undefined} style={{ background: '#fff', border: `1px solid ${active ? tone : M.color.line}`, boxShadow: active ? `0 0 0 2px ${tone}22` : undefined,
      borderRadius: 12, padding: '12px 14px', cursor: onClick ? 'pointer' : 'default', minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 800, color: M.color.muted, textTransform: 'uppercase', letterSpacing: 0.4 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 900, color: tone, marginTop: 2 }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: M.color.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</div>}
    </div>
  );
}

function Panel({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ background: '#fff', border: `1px solid ${M.color.line}`, borderRadius: 12, padding: 12, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
        <b style={{ fontSize: 14, color: M.color.ink }}>{title}</b>{hint && <span style={{ fontSize: 11.5, color: M.color.faint }}>{hint}</span>}
      </div>
      <div style={{ display: 'grid', gap: 2 }}>{children}</div>
    </div>
  );
}

const Faint = ({ children }: { children: React.ReactNode }) => <div style={{ color: M.color.faint, fontSize: 13, padding: '8px 2px' }}>{children}</div>;

function Pct({ d }: { d: Drop }) {
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
    <span style={{ fontSize: 12, fontWeight: 800, color: '#fff', background: d.pct >= 10 ? '#15803d' : '#22c55e', borderRadius: 999, padding: '2px 8px' }}>−{pctTxt(d.pct)}%</span>
    <span style={{ fontWeight: 700, color: '#15803d' }}>−{inr(d.drop)}</span>
  </span>;
}

function NextBest({ d }: { d: Drop }) {
  if (!d.nextBest) return <span style={{ fontSize: 12, color: M.color.muted }}>{d.matchedBy?.length ? 'matched — no one cheaper' : 'only store with a price'}</span>;
  const n = storeOf(d.nextBest.store);
  return <span style={{ fontSize: 12.5 }}><b style={{ color: n.color }}>{n.label}</b> {inr(d.nextBest.price)} <span style={{ color: '#15803d', fontWeight: 700 }}>(+{inr(d.nextBest.price - d.now)})</span></span>;
}

function DropCard({ d, onOpen }: { d: Drop; onOpen: (id: string) => void }) {
  const s = storeOf(d.store); const w = storeOf(d.wasStore);
  return (
    <div style={{ background: '#fff', border: `1px solid ${M.color.line}`, borderLeft: `4px solid ${s.color}`, borderRadius: 12, padding: 12, minWidth: 0 }}>
      <div data-keep-row style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <button onClick={() => onOpen(d.itemId)} style={{ flex: 1, minWidth: 0, minHeight: 0, background: 'none', border: 'none', padding: 0, fontWeight: 800, fontSize: 14.5, color: M.color.ink, cursor: 'pointer', textAlign: 'left', lineHeight: 1.3 }}>{d.name}</button>
        <span style={{ fontSize: 12, fontWeight: 800, color: '#fff', background: d.pct >= 10 ? '#15803d' : '#22c55e', borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap' }}>−{pctTxt(d.pct)}%</span>
      </div>
      <div style={{ fontSize: 11.5, color: M.color.faint, marginTop: 2 }}>{[d.brand, d.category].filter(Boolean).join(' · ')}</div>
      <div data-keep-row style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 20, fontWeight: 900, color: '#15803d' }}>{inr(d.now)}</span>
        <span style={{ fontSize: 13, fontWeight: 800, color: s.color }}>on {s.label}</span>
      </div>
      <div style={{ fontSize: 12.5, color: M.color.muted, marginTop: 2 }}>
        Market low was <span style={{ textDecoration: 'line-through' }}>{inr(d.was)}</span> ({d.wasStore === d.store ? `${w.label} itself` : w.label}) · <b style={{ color: '#15803d' }}>−{inr(d.drop)}</b>
      </div>
      <div style={{ fontSize: 12.5, marginTop: 4 }}>Next cheapest: <NextBest d={d} /></div>
      {!!d.matchedBy?.length && <div style={{ fontSize: 12, color: M.color.muted, marginTop: 2 }}>Also at this price: {d.matchedBy.map(k => storeOf(k).label).join(', ')}</div>}
      {d.effectivePrice != null && <div style={{ fontSize: 12, color: '#15803d', fontWeight: 700, marginTop: 4 }}>{inr(d.effectivePrice)} <span style={{ fontWeight: 500 }}>with offer</span><span style={{ color: M.color.muted, fontWeight: 500 }}> · {offerLabel(d.bestOffer)}</span></div>}
      <div data-keep-row style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
        <span style={{ fontSize: 12, color: M.color.muted, flex: 1, minWidth: 0 }}>{ago(d.droppedAt)} · our stock <b style={{ color: d.stock > 0 ? M.color.good : M.color.bad }}>{d.stock > 0 ? d.stock : 'none'}</b></span>
        {d.url && <a href={d.url} target="_blank" rel="noreferrer" style={{ ...btn(true), height: 34, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>Buy ↗</a>}
      </div>
    </div>
  );
}

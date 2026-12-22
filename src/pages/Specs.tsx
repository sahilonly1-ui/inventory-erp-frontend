import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useIsPhone } from '../mobile/ui';
import { buildView, brandCounts, PriceSort } from './specsView';

/*
 * Specifications — a customer-facing spec sheet of everything in stock, one
 * category at a time (Smartphones by default), grouped by brand and sorted by
 * price. Specs are fetched once per model/variant by the server and kept; this
 * page only shows them, polls while new ones are being fetched, lets a missing
 * model be fetched from a link, and prints on A4.
 */

type Field = { key: string; label: string };
type Row = {
  productId: string; ean: string; brand: string; model: string; key: string; qty: number; activated: number;
  price: number; priceEdited: boolean; costPrice: number; mrp: number;
  status: 'PENDING' | 'FETCHING' | 'OK' | 'NOT_FOUND' | 'ERROR' | 'NO_AI';
  specs: Record<string, string>; sources: string[]; error: string | null; sourceUrl: string | null; manual: boolean;
  market?: { price: number; effective: number; store: string; offer: string | null; at: string; url?: string | null } | null;
};
type Sheet = { category: { id: string; name: string }; fields: Field[]; rows: Row[]; aiEnabled: boolean };
type Cat = { id: string; name: string; count: number };

const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
const esc = (t: string) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const busy = (s: Row['status']) => s === 'PENDING' || s === 'FETCHING';
// Selling price not set yet: never changed on this sheet, or still equal to the cost price.
const needsPrice = (r: { priceEdited: boolean; price: number; costPrice: number }) =>
  !r.priceEdited || Math.round(r.price) === Math.round(r.costPrice);
// Specs the AI filled from its own knowledge (no web page) — salesman should verify before quoting.
const fromAi = (r: Row) => (r.sources ?? []).includes('ai:knowledge');

// "₹1,500 off · RBL Bank · Credit Card · Full swipe" → "₹1,500 off · RBL Bank CC" (as on Market Prices).
function shortOffer(b: string | null | undefined): string {
  if (!b) return '';
  const parts = b.split(' · ');
  const short = (t: string) => t.replace(/^Credit Card$/, 'CC').replace(/^Debit Card$/, 'DC').replace(/^Credit & Debit$/, 'CC/DC');
  const saving = /^₹/.test(parts[0]) ? parts.shift()! : '';
  const bank = parts[0] || '';
  const card = parts[1] && !/swipe|emi/i.test(parts[1]) ? short(parts[1]) : '';
  const emi = /^emi$/i.test(parts[parts.length - 1] || '') ? ' (EMI)' : '';
  return [saving, [bank, card].filter(Boolean).join(' ') + emi].filter(Boolean).join(' · ');
}

// The last sheet of each category is kept in this browser and shown at once; the fresh
// one replaces it a moment later.
const cacheKey = (id: string) => `erp_specs_sheet_${id}`;
const readCache = <T,>(k: string): T | null => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : null; } catch { return null; } };
const writeCache = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full / blocked */ } };

export default function Specs() {
  const isPhone = useIsPhone();
  const { user } = useAuth();
  const canEdit = (user?.permissions ?? []).some(p => p === '*' || p === 'products.update');

  const [cats, setCats] = useState<Cat[]>([]);
  const [catId, setCatId] = useState('');
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');
  const [editPrice, setEditPrice] = useState<{ id: string; v: string } | null>(null);
  const [editRow, setEditRow] = useState<{ key: string; v: Record<string, string> } | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [linkOpen, setLinkOpen] = useState<string | null>(null);
  const [brand, setBrand] = useState('');
  const [priceSort, setPriceSort] = useState<PriceSort>('');
  const [onlyUnpriced, setOnlyUnpriced] = useState(false);
  // Market best-price column (admins): hidden before printing or showing a customer.
  const [showMarket, setShowMarket] = useState(() => readCache<boolean>('erp_specs_market') ?? true);
  useEffect(() => writeCache('erp_specs_market', showMarket), [showMarket]);
  const timer = useRef<number | null>(null);

  const say = (t: string) => { setToast(t); window.setTimeout(() => setToast(''), 3500); };

  // Categories with stock; default to Smartphones.
  useEffect(() => {
    const cached = readCache<Cat[]>('erp_specs_cats');
    if (cached?.length) { setCats(cached); const d = cached.find(x => /smart\s*phone/i.test(x.name)) ?? cached[0]; if (d) setCatId(id => id || d.id); }
    api<Cat[]>('/specs/categories').then(c => {
      setCats(c); writeCache('erp_specs_cats', c);
      const def = c.find(x => /smart\s*phone/i.test(x.name)) ?? c.find(x => /phone|mobile/i.test(x.name)) ?? c[0];
      if (def) setCatId(id => (id && c.some(x => x.id === id) ? id : def.id));
    }).catch(e => setErr(e.message || 'Could not load categories'));
  }, []);

  const load = useCallback(async (quiet = false) => {
    if (!catId) return;
    if (!quiet) setLoading(true);
    try { const s = await api<Sheet>(`/specs?categoryId=${catId}`); setSheet(s); writeCache(cacheKey(catId), s); setErr(''); }
    catch (e: any) { if (!quiet) setErr(e.message || 'Could not load specifications'); }
    finally { if (!quiet) setLoading(false); }
  }, [catId]);
  useEffect(() => {
    const cached = catId ? readCache<Sheet>(cacheKey(catId)) : null;
    setSheet(cached);
    load(!!cached);
  }, [load, catId]);

  // While specs are still being fetched, check back every few seconds.
  const pending = sheet?.rows.filter(r => busy(r.status) && !Object.keys(r.specs ?? {}).length).length ?? 0;
  const hasMarket = !!sheet?.rows.some(r => r.market !== undefined);
  const marketOn = hasMarket && showMarket;
  const noAi = sheet?.rows.filter(r => r.status === 'NO_AI').length ?? 0;
  useEffect(() => {
    if (timer.current) window.clearTimeout(timer.current);
    if (pending > 0) timer.current = window.setTimeout(() => load(true), 6000);
    return () => { if (timer.current) window.clearTimeout(timer.current); };
  }, [sheet, pending, load]);

  // Brand and price filters. The screen and the A4 print both read viewGroups,
  // so a printout always matches what is on screen.
  const brandChoices = useMemo(() => brandCounts(sheet?.rows ?? []), [sheet]);
  // A brand picked in one category may not exist in the next; then show all.
  const activeBrand = brandChoices.some(([b]) => b === brand) ? brand : '';
  const view = useMemo(
    () => buildView(sheet?.rows ?? [], { brand: activeBrand, priceSort, keep: onlyUnpriced ? needsPrice : undefined }),
    [sheet, activeBrand, priceSort, onlyUnpriced],
  );
  const viewGroups = view.groups;
  // Price order is one list across every brand: no brand headers, so each row
  // carries its brand instead.
  const grouped = view.grouped;
  const viewRows = useMemo(() => viewGroups.flatMap(([, r]) => r), [viewGroups]);
  const models = new Set(sheet?.rows.map(r => r.key)).size;
  const ready = new Set(sheet?.rows.filter(r => r.status === 'OK').map(r => r.key)).size;
  const unpriced = (sheet?.rows ?? []).filter(r => (!activeBrand || r.brand === activeBrand) && needsPrice(r)).length;

  const savePrice = async (r: Row, raw: string) => {
    const v = raw.trim() === '' ? null : Number(raw);
    if (v !== null && !(v > 0)) { say('Enter a price above 0, or leave it empty to use the cost price'); return; }
    try {
      await api(`/specs/price/${r.productId}`, { method: 'PUT', body: JSON.stringify({ price: v }) });
      setEditPrice(null); load(true);
    } catch (e: any) { say(e.message || 'Could not save the price'); }
  };

  const saveSpecs = async () => {
    if (!editRow) return;
    try {
      await api('/specs/entry', { method: 'PUT', body: JSON.stringify({ key: editRow.key, specs: editRow.v }) });
      setEditRow(null); say('Specifications saved'); load(true);
    } catch (e: any) { say(e.message || 'Could not save the specifications'); }
  };

  const refetch = async (r: Row, withLink: boolean) => {
    const url = (links[r.key] ?? '').trim();
    if (withLink && !/^https?:\/\/\S+\.\S+/.test(url)) { say('Paste the full website link, starting with https://'); return; }
    try {
      await api('/specs/refetch', { method: 'POST', body: JSON.stringify({ key: r.key, url: withLink ? url : null }) });
      say(withLink ? 'Fetching specifications from that link…' : 'Fetching specifications again…');
      load(true);
    } catch (e: any) { say(e.message || 'Could not start fetching'); }
  };

  // ── A4 print ────────────────────────────────────────────────────────────
  const handlePrint = () => {
    if (!sheet) return;
    const f = sheet.fields;
    const date = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    const body = viewGroups.map(([brand, rows]) => `
      ${grouped ? `<tr class="brand"><td colspan="${f.length + 3 + (marketOn ? 1 : 0)}">${esc(brand)}</td></tr>` : ''}
      ${rows.map(r => `<tr>
        <td class="model">${grouped ? '' : `<span class="bd">${esc(r.brand)}</span>`}${esc(r.model)}${!r.manual && fromAi(r) ? ' *' : ''}</td>
        <td class="price">${inr(r.price)}</td>
        <td class="stock">${r.qty}</td>
        ${marketOn ? `<td class="price">${r.market ? inr(r.market.price) + `<div class="mk">${esc(r.market.store)}</div>` + (r.market.effective < r.market.price ? `<div class="mko">${inr(r.market.effective)} with offer</div><div class="mk">${esc(shortOffer(r.market.offer))}</div>` : '') : '—'}</td>` : ''}
        ${r.status === 'OK' || Object.keys(r.specs).length
          ? f.map(x => `<td>${esc(r.specs[x.key] || '—')}</td>`).join('')
          : `<td colspan="${f.length}" class="na">Specifications not available</td>`}
      </tr>`).join('')}`).join('');
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(sheet.category.name)} specifications ${date}</title>
<style>
@page{size:A4 landscape;margin:8mm}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Inter,'Segoe UI',Arial,sans-serif;font-feature-settings:'calt' 0;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.hd{display:flex;align-items:baseline;justify-content:space-between;border-bottom:2px solid #111;padding-bottom:2mm;margin-bottom:2mm}
.hd h1{font-size:17pt;font-weight:900;letter-spacing:.01em}
.hd .sub{font-size:8.5pt;color:#444;font-weight:600}
table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:7.4pt;line-height:1.3}
thead{display:table-header-group}
th{background:#1e293b;color:#fff;font-weight:700;text-align:left;padding:1.4mm 1.2mm;font-size:7.2pt}
td{border-bottom:.5pt solid #cbd5e1;padding:1.2mm;vertical-align:top;word-wrap:break-word}
tr{page-break-inside:avoid}
tr.brand td{background:#e2e8f0;font-weight:900;font-size:9.5pt;padding:1.6mm 1.2mm;border-bottom:1pt solid #1e293b}
td.model{font-weight:700}
.bd{display:block;font-size:6pt;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.05em}
td.price{font-weight:800;white-space:nowrap}
td.stock{text-align:center;font-weight:800}
td.na{color:#888;font-style:italic}
.mk{font-size:6pt;font-weight:600;color:#64748b}
.mko{font-size:6.5pt;font-weight:700;color:#15803d}
.ft{margin-top:2mm;font-size:6.5pt;color:#666}
</style></head><body>
<div class="hd"><h1>${esc(sheet.category.name)} specifications</h1>
<div class="sub">iTechArena, in stock on ${date}${activeBrand ? ` \u00b7 ${esc(activeBrand)}` : ''}${priceSort === 'asc' ? ' \u00b7 price low to high' : ''}</div></div>
<table><colgroup><col style="width:15%"><col style="width:6.5%"><col style="width:4.5%">${marketOn ? '<col style="width:6.5%">' : ''}${f.map(() => `<col>`).join('')}</colgroup>
<thead><tr><th>Model &amp; Variant</th><th>Price</th><th style="text-align:center">Stock</th>${marketOn ? '<th>Market best</th>' : ''}${f.map(x => `<th>${esc(x.label)}</th>`).join('')}</tr></thead>
<tbody>${body}</tbody></table>
<div class="ft">Specifications are from the manufacturer and authorised spec sources${viewRows.some(r => !r.manual && fromAi(r)) ? '; * marked items are unverified, please confirm before purchase' : ''}. Prices and availability may change.</div>
</body></html>`;
    const w = window.open('', '_blank');
    if (!w) { alert('Allow pop-ups to print'); return; }
    w.document.write(html); w.document.close(); w.focus();
    setTimeout(() => { w.print(); w.close(); }, 350);
  };

  // ── UI ──────────────────────────────────────────────────────────────────
  const fields = sheet?.fields ?? [];
  // Sized to fit the screen width: fixed layout, compact type, text wraps inside its column.
  const fs = isPhone ? 11 : 11.5;
  const cell: React.CSSProperties = { padding: '6px 7px', borderBottom: '1px solid var(--bdr-s, #e5e7eb)', verticalAlign: 'top', fontSize: fs, lineHeight: 1.35, overflowWrap: 'anywhere' };
  const th: React.CSSProperties = { padding: '7px 7px', textAlign: 'left', fontSize: 10, fontWeight: 700, color: '#475569', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', position: 'sticky', top: 0, zIndex: 1, whiteSpace: 'normal', lineHeight: 1.25 };
  const link: React.CSSProperties = { border: 'none', background: 'none', color: '#2563eb', fontSize: 10.5, fontWeight: 700, cursor: 'pointer', padding: 0 };

  // ── Phone: one card per item, nothing wider than the screen ─────────────
  const chip = (on = false, tone: 'plain' | 'brand' | 'good' = 'plain'): React.CSSProperties => ({
    height: 40, minHeight: 40, padding: '0 10px', borderRadius: 10, fontSize: 13, fontWeight: 700, cursor: 'pointer',
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, width: '100%', whiteSpace: 'nowrap',
    border: tone === 'brand' ? 'none' : `1px solid ${on ? '#86efac' : '#e2e8f0'}`,
    background: tone === 'brand' ? 'var(--fx-btn2, #2563eb)' : on ? '#f0fdf4' : '#fff',
    color: tone === 'brand' ? '#fff' : on ? '#166534' : '#334155',
  });
  const pSel: React.CSSProperties = { width: '100%', height: 44, padding: '0 12px', border: '1.5px solid #c7d2fe', borderRadius: 11, fontWeight: 700, color: '#1e3a8a', background: '#eef2ff', minWidth: 0 };
  const act: React.CSSProperties = { minHeight: 30, height: 30, padding: '0 11px', borderRadius: 8, border: '1px solid #dbeafe', background: '#eff6ff', color: '#1d4ed8', fontSize: 12, fontWeight: 700, cursor: 'pointer' };

  const phoneCard = (r: Row) => {
    const editingThis = editRow?.key === r.key;
    const hasSpecs = Object.keys(r.specs).length > 0;
    const filled = fields.filter(f => r.specs[f.key]);
    return (
      <div key={r.productId} className="sp-card">
        <div data-keep-row style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {!grouped && <div style={{ fontSize: 10.5, fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.06em' }}>{r.brand}</div>}
            <div style={{ fontSize: 15, fontWeight: 700, color: '#0f172a', lineHeight: 1.3, overflowWrap: 'anywhere' }}>{r.model}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, fontWeight: 800, padding: '2px 9px', borderRadius: 999, background: r.qty <= 1 ? '#fef3c7' : '#dcfce7', color: r.qty <= 1 ? '#92400e' : '#166534' }}>{r.qty} in stock</span>
              {r.activated > 0 && <span style={{ fontSize: 11.5, fontWeight: 800, padding: '2px 9px', borderRadius: 999, background: '#f3e8ff', color: '#7c3aed' }}>{r.activated} ACC</span>}
              {r.manual && <span style={{ fontSize: 11, fontWeight: 700, color: '#a16207' }}>edited</span>}
              {!r.manual && fromAi(r) && r.status === 'OK' && <span style={{ fontSize: 11, fontWeight: 800, color: '#9a3412', background: '#ffedd5', borderRadius: 6, padding: '2px 7px' }}>AI — verify</span>}
            </div>
          </div>
          <div style={{ textAlign: 'right', flexShrink: 0 }}>
            {editPrice?.id === r.productId ? null : (
              <button onClick={() => canEdit && setEditPrice({ id: r.productId, v: String(Math.round(r.price)) })}
                style={{ minHeight: 0, border: 'none', background: 'none', padding: 0, cursor: canEdit ? 'pointer' : 'default', textAlign: 'right' }}>
                <div style={{ fontSize: 18, fontWeight: 900, color: needsPrice(r) ? '#c2410c' : '#0f172a', borderBottom: canEdit ? '1px dashed #94a3b8' : 'none', lineHeight: 1.2 }}>{inr(r.price)}</div>
                {needsPrice(r) && <div style={{ marginTop: 4, display: 'inline-block', fontSize: 10.5, fontWeight: 800, color: '#fff', background: '#ea580c', borderRadius: 5, padding: '2px 7px' }}>Update price</div>}
              </button>
            )}
          </div>
        </div>

        {editPrice?.id === r.productId && (
          <div className="sp-box" style={{ background: '#eff6ff', borderColor: '#bfdbfe' }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: '#1d4ed8', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 6 }}>Selling price on this sheet</div>
            <input autoFocus type="number" inputMode="numeric" min="1" value={editPrice.v} onChange={e => setEditPrice({ id: r.productId, v: e.target.value })}
              onKeyDown={e => { if (e.key === 'Enter') savePrice(r, editPrice.v); }}
              placeholder={String(Math.round(r.costPrice))}
              style={{ width: '100%', height: 44, padding: '0 12px', border: '1.5px solid #2563eb', borderRadius: 10, fontWeight: 700 }} />
            <div style={{ display: 'grid', gridTemplateColumns: r.priceEdited ? '1fr 1fr 1fr' : '1fr 1fr', gap: 8, marginTop: 8 }}>
              <button onClick={() => savePrice(r, editPrice.v)} style={chip(false, 'brand')}>Save</button>
              <button onClick={() => setEditPrice(null)} style={chip()}>Cancel</button>
              {r.priceEdited && <button onClick={() => savePrice(r, '')} style={chip()}>Cost price</button>}
            </div>
          </div>
        )}

        {marketOn && (
          r.market ? (
            <div className="sp-box" style={{ background: '#f0fdf4', borderColor: '#bbf7d0' }}>
              <div data-keep-row style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span style={{ fontSize: 10.5, fontWeight: 800, color: '#166534', textTransform: 'uppercase', letterSpacing: '.06em' }}>Market best</span>
                <span style={{ fontSize: 11.5, color: '#64748b', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {r.market.url ? <a href={r.market.url} target="_blank" rel="noreferrer" style={{ color: '#2563eb', fontWeight: 700, textDecoration: 'none' }}>{r.market.store} ↗</a> : r.market.store}
                </span>
                {r.market.url
                  ? <a href={r.market.url} target="_blank" rel="noreferrer" style={{ fontSize: 15, fontWeight: 900, color: '#0f172a', textDecoration: 'none' }}>{inr(r.market.price)}</a>
                  : <span style={{ fontSize: 15, fontWeight: 900, color: '#0f172a' }}>{inr(r.market.price)}</span>}
              </div>
              {r.market.effective < r.market.price && (
                <div style={{ marginTop: 3, fontSize: 12.5, color: '#15803d', fontWeight: 700, lineHeight: 1.35 }}>
                  {inr(r.market.effective)} <span style={{ fontWeight: 500 }}>with offer</span>
                  <span style={{ color: '#64748b', fontWeight: 500 }}> · {shortOffer(r.market.offer)}</span>
                </div>
              )}
            </div>
          ) : <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 8 }}>No current market price</div>
        )}

        {editingThis ? (
          <div className="sp-box" style={{ background: '#f8fafc' }}>
            {fields.map(f => (
              <label key={f.key} style={{ display: 'block', fontSize: 11, fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 8 }}>{f.label}
                <textarea value={editRow!.v[f.key] ?? ''} rows={2} onChange={e => setEditRow({ key: r.key, v: { ...editRow!.v, [f.key]: e.target.value } })}
                  style={{ display: 'block', width: '100%', marginTop: 4, padding: 8, border: '1px solid #cbd5e1', borderRadius: 8, fontFamily: 'inherit', textTransform: 'none', letterSpacing: 0, fontWeight: 500, resize: 'vertical' }} />
              </label>
            ))}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button onClick={saveSpecs} style={chip(false, 'brand')}>Save</button>
              <button onClick={() => setEditRow(null)} style={chip()}>Cancel</button>
            </div>
          </div>
        ) : busy(r.status) && !hasSpecs ? (
          <div className="sp-box sp-fetching">{r.status === 'FETCHING' ? 'Fetching specifications…' : 'Waiting to fetch specifications…'}</div>
        ) : r.status === 'OK' || hasSpecs ? (
          <div className="sp-specs">
            {(filled.length ? filled : fields).map(f => (
              <div key={f.key} className="sp-spec">
                <div className="sp-spec-l">{f.label}</div>
                <div className="sp-spec-v">{r.specs[f.key] || '—'}</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="sp-box" style={{ background: '#fffbeb', borderColor: '#fde68a' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#92400e', lineHeight: 1.4 }}>
              {r.status === 'NO_AI' ? 'Automatic fetching is not on for this category yet.' : r.status === 'ERROR' ? 'Fetching did not work this time.' : 'Specifications for this exact model were not found.'}
              <span style={{ fontWeight: 500 }}> Paste a page that has them (brand site, GSMArena, 91mobiles…).</span>
            </div>
            {r.error && r.status === 'ERROR' && <div style={{ fontSize: 12, color: '#b45309', marginTop: 3 }}>{r.error}</div>}
            <input value={links[r.key] ?? r.sourceUrl ?? ''} onChange={e => setLinks(l => ({ ...l, [r.key]: e.target.value }))}
              placeholder="https://www.gsmarena.com/…" inputMode="url"
              style={{ width: '100%', height: 44, padding: '0 12px', marginTop: 8, border: '1px solid #fcd34d', borderRadius: 10, background: '#fff' }} />
            <div style={{ display: 'grid', gridTemplateColumns: canEdit ? '1.3fr 1fr 1fr' : '1.3fr 1fr', gap: 8, marginTop: 8 }}>
              <button onClick={() => refetch(r, true)} style={{ ...chip(), background: '#d97706', color: '#fff', border: 'none' }}>Fetch link</button>
              <button onClick={() => refetch(r, false)} style={chip()}>Try again</button>
              {canEdit && <button onClick={() => setEditRow({ key: r.key, v: { ...r.specs } })} style={chip()}>Type in</button>}
            </div>
          </div>
        )}

        {!editingThis && (r.status === 'OK' || hasSpecs) && !busy(r.status) && (
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            {canEdit && <button onClick={() => setEditRow({ key: r.key, v: { ...r.specs } })} style={act}>Edit</button>}
            <button onClick={() => refetch(r, false)} style={act}>Refetch</button>
            <button onClick={() => setLinkOpen(linkOpen === r.key ? null : r.key)} style={act}>Other link</button>
          </div>
        )}
        {linkOpen === r.key && (
          <div style={{ marginTop: 8 }}>
            <input autoFocus value={links[r.key] ?? ''} onChange={e => setLinks(l => ({ ...l, [r.key]: e.target.value }))}
              onKeyDown={e => { if (e.key === 'Enter') { refetch(r, true); setLinkOpen(null); } }}
              placeholder="Paste specs page link" inputMode="url"
              style={{ width: '100%', height: 44, padding: '0 12px', border: '1px solid #93c5fd', borderRadius: 10 }} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
              <button onClick={() => { refetch(r, true); setLinkOpen(null); }} style={chip(false, 'brand')}>Fetch</button>
              <button onClick={() => setLinkOpen(null)} style={chip()}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    );
  };

  if (isPhone) return (
    <div className="sp-phone">
      <div style={{ padding: '12px 12px 10px', background: '#fff', borderBottom: '1px solid #e5e7eb', display: 'grid', gap: 8 }}>
        <select value={catId} onChange={e => setCatId(e.target.value)} aria-label="Category" style={pSel}>
          {cats.map(c => <option key={c.id} value={c.id}>{c.name} ({c.count})</option>)}
        </select>
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 8 }}>
          <select value={activeBrand} onChange={e => setBrand(e.target.value)} aria-label="Brand" style={pSel}>
            <option value="">All brands ({sheet?.rows.length ?? 0})</option>
            {brandChoices.map(([b, n]) => <option key={b} value={b}>{b} ({n})</option>)}
          </select>
          <select value={priceSort} onChange={e => setPriceSort(e.target.value as PriceSort)} aria-label="Price order" style={pSel}>
            <option value="">Price: default</option>
            <option value="asc">Price: low → high</option>
          </select>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: hasMarket ? '1.25fr 1fr 1fr' : '1fr 1fr', gap: 8 }}>
          {hasMarket && <button onClick={() => setShowMarket(v => !v)} style={chip(showMarket)}>{showMarket ? '👁 Market' : '🙈 Market'}</button>}
          <button onClick={() => load()} style={chip()}>⟳ Refresh</button>
          <button onClick={handlePrint} disabled={!sheet?.rows.length} style={chip(false, 'brand')}>Print A4</button>
        </div>
        <div style={{ fontSize: 12, color: '#64748b' }}>
          {sheet ? `${viewRows.length}${viewRows.length !== sheet.rows.length ? ` of ${sheet.rows.length}` : ''} items in stock · ${new Set(viewRows.map(r => r.key)).size} models` : 'Only items in stock are listed'}
        </div>
      </div>

      {sheet && (unpriced > 0 || onlyUnpriced) && (
        <div className="sp-note" style={{ background: '#fff7ed', color: '#9a3412', borderColor: '#fed7aa' }}>
          <span style={{ flex: 1 }}>⚠ {unpriced} still show{unpriced === 1 ? 's' : ''} the cost price</span>
          <button onClick={() => setOnlyUnpriced(v => !v)} style={{ ...act, borderColor: '#fdba74', background: onlyUnpriced ? '#ea580c' : '#fff', color: onlyUnpriced ? '#fff' : '#9a3412' }}>
            {onlyUnpriced ? 'Show all' : 'Show these'}
          </button>
        </div>
      )}
      {sheet && pending > 0 && <div className="sp-note" style={{ background: '#eff6ff', color: '#1d4ed8', borderColor: '#bfdbfe' }}>Fetching specs for new models: {ready} of {models} ready</div>}
      {sheet && pending === 0 && noAi > 0 && <div className="sp-note" style={{ background: '#fff7ed', color: '#9a3412', borderColor: '#fed7aa' }}>Automatic fetching for {sheet.category.name} is not on yet. Specs can be typed in.</div>}
      {err && <div className="sp-note" style={{ background: '#fef2f2', color: '#b91c1c', borderColor: '#fecaca' }}>{err}</div>}
      {toast && <div className="m-toast">{toast}</div>}

      <div style={{ padding: '4px 12px 16px' }}>
        {loading && !sheet && <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>Loading…</div>}
        {sheet && sheet.rows.length === 0 && <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>Nothing in stock in {sheet.category.name}. Pick another category.</div>}
        {viewGroups.map(([b, rows]) => (
          <div key={b || 'all'}>
            {grouped && <div className="m-group-head">{b}<span>{rows.length}</span></div>}
            <div style={{ display: 'grid', gap: 10 }}>{rows.map(phoneCard)}</div>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: isPhone ? '12px 14px' : '14px 20px', borderBottom: '1px solid #e5e7eb', flexWrap: 'wrap', background: '#fff', color: '#334155' }}>
        <div style={{ flex: 1, minWidth: 180 }}>
          <div style={{ fontSize: 17, fontWeight: 800, color: '#0f172a' }}>Specifications</div>
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
            {sheet ? `${viewRows.length}${viewRows.length !== sheet.rows.length ? ` of ${sheet.rows.length}` : ''} items in stock, ${new Set(viewRows.map(r => r.key)).size} models` : 'Only items in stock are listed'}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <select value={catId} onChange={e => setCatId(e.target.value)} aria-label="Category"
          style={{ width: 'auto', flex: '0 0 auto', height: 38, padding: '0 12px', border: '1.5px solid #c7d2fe', borderRadius: 10, fontSize: 14, fontWeight: 700, color: '#1e3a8a', background: '#eef2ff', minWidth: 200 }}>
          {cats.map(c => <option key={c.id} value={c.id}>{c.name} ({c.count})</option>)}
        </select>
        <select value={activeBrand} onChange={e => setBrand(e.target.value)} aria-label="Brand"
          style={{ width: 'auto', flex: '0 0 auto', height: 38, padding: '0 12px', border: '1.5px solid #c7d2fe', borderRadius: 10, fontSize: 14, fontWeight: 700, color: '#1e3a8a', background: '#eef2ff', minWidth: 160 }}>
          <option value="">All Brands ({sheet?.rows.length ?? 0})</option>
          {brandChoices.map(([b, n]) => <option key={b} value={b}>{b} ({n})</option>)}
        </select>
        <select value={priceSort} onChange={e => setPriceSort(e.target.value as PriceSort)} aria-label="Price order"
          style={{ width: 'auto', flex: '0 0 auto', height: 38, padding: '0 12px', border: '1.5px solid #c7d2fe', borderRadius: 10, fontSize: 14, fontWeight: 700, color: '#1e3a8a', background: '#eef2ff', minWidth: 190 }}>
          <option value="">Price: Default</option>
          <option value="asc">Price: Low to High</option>
        </select>
        {hasMarket && (
          <button onClick={() => setShowMarket(v => !v)} title="Lowest price on Amazon / Flipkart / Reliance / Croma / brand site (from Market Prices). Hide it before printing or showing a customer."
            style={{ height: 38, padding: '0 14px', border: `1px solid ${showMarket ? '#86efac' : '#e2e8f0'}`, borderRadius: 10, background: showMarket ? '#f0fdf4' : '#fff', color: showMarket ? '#166534' : '#64748b', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
            {showMarket ? '👁 Market price: shown' : '🙈 Market price: hidden'}
          </button>
        )}
        <button onClick={() => load()} style={{ height: 38, padding: '0 14px', border: '1px solid #e2e8f0', borderRadius: 10, background: '#fff', color: '#334155', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Refresh</button>
        <button onClick={handlePrint} disabled={!sheet?.rows.length}
          style={{ height: 38, padding: '0 16px', border: 'none', borderRadius: 10, background: '#2563eb', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>Print A4</button>
        </div>
      </div>

      {sheet && (unpriced > 0 || onlyUnpriced) && (
        <div style={{ padding: '7px 20px', fontSize: 12.5, fontWeight: 700, background: '#fff7ed', color: '#9a3412', borderBottom: '1px solid #fed7aa', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span>⚠ {unpriced} item{unpriced === 1 ? ' still shows' : 's still show'} the cost price — selling price not updated yet.</span>
          <button onClick={() => setOnlyUnpriced(v => !v)}
            style={{ height: 26, padding: '0 10px', borderRadius: 6, border: '1px solid #fdba74', background: onlyUnpriced ? '#ea580c' : '#fff', color: onlyUnpriced ? '#fff' : '#9a3412', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
            {onlyUnpriced ? 'Show all items' : 'Show only these'}
          </button>
        </div>
      )}
      {sheet && pending > 0 && (
        <div style={{ padding: '8px 20px', fontSize: 12.5, fontWeight: 600, background: '#eff6ff', color: '#1d4ed8', borderBottom: '1px solid #e5e7eb' }}>
          Fetching specifications for new models: {ready} of {models} ready. This page updates by itself.
        </div>
      )}
      {sheet && pending === 0 && noAi > 0 && (
        <div style={{ padding: '8px 20px', fontSize: 12.5, fontWeight: 600, background: '#fff7ed', color: '#9a3412', borderBottom: '1px solid #e5e7eb' }}>
          Automatic fetching for {sheet.category.name} is not switched on yet. Specs can be typed in for now.
        </div>
      )}

      {err && <div style={{ margin: 16, padding: 12, background: '#fef2f2', color: '#b91c1c', borderRadius: 8, fontWeight: 600 }}>{err}</div>}
      {toast && <div style={{ position: 'fixed', bottom: 20, right: 20, background: '#0f172a', color: '#fff', padding: '10px 16px', borderRadius: 10, fontSize: 13, fontWeight: 600, zIndex: 50 }}>{toast}</div>}

      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', background: '#fff', color: '#334155' }}>
        {loading && !sheet && <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>Loading…</div>}
        {sheet && sheet.rows.length === 0 && (
          <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>Nothing in stock in {sheet.category.name}. Pick another category.</div>
        )}
        {sheet && sheet.rows.length > 0 && (
          // Fixed widths for the first columns and at least ~105px per spec column: on a narrow
          // screen (or a phone in desktop view) the table scrolls sideways instead of the
          // columns squeezing into each other.
          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', minWidth: 190 + 84 + 58 + (marketOn ? 124 : 0) + fields.length * 105 }}>
            <colgroup>
              <col style={{ width: 190 }} /><col style={{ width: 84 }} /><col style={{ width: 58 }} />
              {marketOn && <col style={{ width: 124 }} />}
              {fields.map(f => <col key={f.key} />)}
            </colgroup>
            <thead><tr>
              <th style={th}>Model &amp; Variant</th>
              <th style={th}>Price</th>
              <th style={{ ...th, textAlign: 'center' }}>Stock</th>
              {marketOn && <th style={{ ...th, color: '#166534' }}>Market best</th>}
              {fields.map(f => <th key={f.key} style={th}>{f.label}</th>)}
            </tr></thead>
            <tbody>
              {viewGroups.map(([brand, rows]) => [
                ...(grouped ? [<tr key={`b-${brand}`}><td colSpan={fields.length + 3 + (marketOn ? 1 : 0)}
                  style={{ background: '#1e293b', color: '#fff', fontWeight: 800, fontSize: 14, padding: '8px 12px' }}>{brand}
                  <span style={{ fontWeight: 500, fontSize: 12, color: '#cbd5e1', marginLeft: 8 }}>{rows.length}</span></td></tr>] : []),
                ...rows.map(r => {
                  const editingThis = editRow?.key === r.key;
                  const hasSpecs = Object.keys(r.specs).length > 0;
                  return (
                    <tr key={r.productId}>
                      <td style={{ ...cell, fontWeight: 600, color: '#0f172a' }}>
                        {!grouped && <div style={{ fontSize: 9.5, fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 1 }}>{r.brand}</div>}
                        {r.model}
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 8px', marginTop: 3, fontWeight: 500 }}>
                          {canEdit && (r.status === 'OK' || hasSpecs) && !editingThis && (
                            <button onClick={() => setEditRow({ key: r.key, v: { ...r.specs } })} style={link}>Edit</button>
                          )}
                          {(r.status === 'OK' || hasSpecs) && !busy(r.status) && <>
                            <button onClick={() => refetch(r, false)} style={link} title="Fetch these specifications again">Refetch</button>
                            <button onClick={() => setLinkOpen(linkOpen === r.key ? null : r.key)} style={link} title="Fetch from a website you choose">Other link</button>
                          </>}
                          {r.manual && <span style={{ fontSize: 10, color: '#a16207' }}>edited</span>}
                          {!r.manual && fromAi(r) && (r.status === 'OK') && (
                            <span title="Filled from AI knowledge, not from a website. Check before telling a customer, or use Other link."
                              style={{ fontSize: 9.5, fontWeight: 800, color: '#9a3412', background: '#ffedd5', borderRadius: 4, padding: '0 5px' }}>AI — verify</span>
                          )}
                        </div>
                        {linkOpen === r.key && (
                          <div style={{ marginTop: 5 }}>
                            <input autoFocus value={links[r.key] ?? ''} onChange={e => setLinks(l => ({ ...l, [r.key]: e.target.value }))}
                              onKeyDown={e => { if (e.key === 'Enter') { refetch(r, true); setLinkOpen(null); } if (e.key === 'Escape') setLinkOpen(null); }}
                              placeholder="Paste specs page link"
                              style={{ width: '100%', height: 26, padding: '0 6px', border: '1px solid #93c5fd', borderRadius: 6, fontSize: 11 }} />
                            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                              <button onClick={() => { refetch(r, true); setLinkOpen(null); }} style={{ fontSize: 10.5, fontWeight: 700, color: '#fff', background: '#2563eb', border: 'none', borderRadius: 5, padding: '3px 8px', cursor: 'pointer' }}>Fetch</button>
                              <button onClick={() => setLinkOpen(null)} style={{ fontSize: 10.5, border: '1px solid #e2e8f0', background: '#fff', color: '#334155', borderRadius: 5, padding: '3px 8px', cursor: 'pointer' }}>Cancel</button>
                            </div>
                          </div>
                        )}
                      </td>
                      <td style={{ ...cell, whiteSpace: 'nowrap' }}>
                        {editPrice?.id === r.productId ? (
                          <div>
                            <input autoFocus type="number" min="1" value={editPrice.v} onChange={e => setEditPrice({ id: r.productId, v: e.target.value })}
                              onKeyDown={e => { if (e.key === 'Enter') savePrice(r, editPrice.v); if (e.key === 'Escape') setEditPrice(null); }}
                              placeholder={String(Math.round(r.costPrice))}
                              style={{ width: '100%', maxWidth: 90, height: 26, padding: '0 5px', border: '1.5px solid #2563eb', borderRadius: 6, fontSize: 12 }} />
                            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                              <button onClick={() => savePrice(r, editPrice.v)} style={{ fontSize: 11, fontWeight: 700, color: '#fff', background: '#2563eb', border: 'none', borderRadius: 5, padding: '3px 8px', cursor: 'pointer' }}>Save</button>
                              <button onClick={() => setEditPrice(null)} style={{ fontSize: 11, border: '1px solid #e2e8f0', background: '#fff', color: '#334155', borderRadius: 5, padding: '3px 8px', cursor: 'pointer' }}>Cancel</button>
                            </div>
                            {r.priceEdited && <button onClick={() => savePrice(r, '')} style={{ marginTop: 4, fontSize: 11, color: '#64748b', border: 'none', background: 'none', cursor: 'pointer', padding: 0 }}>Use cost price</button>}
                          </div>
                        ) : (
                          <><span onClick={() => canEdit && setEditPrice({ id: r.productId, v: String(Math.round(r.price)) })}
                            title={canEdit ? 'Click to change the price shown on this sheet (cost price is not changed)' : ''}
                            style={{ display: 'inline-block', fontWeight: 800, fontSize: fs + 1, color: needsPrice(r) ? '#c2410c' : '#0f172a', cursor: canEdit ? 'pointer' : 'default', borderBottom: canEdit ? '1px dashed #94a3b8' : 'none' }}>
                            {inr(r.price)}
                          </span>
                          {needsPrice(r) && (
                            <div onClick={() => canEdit && setEditPrice({ id: r.productId, v: String(Math.round(r.price)) })}
                              title="This is still the cost price. Click to set the selling price."
                              style={{ marginTop: 4, display: 'block', width: 'fit-content', fontSize: 9.5, fontWeight: 800, color: '#fff', background: '#ea580c', borderRadius: 4, padding: '1px 6px', cursor: canEdit ? 'pointer' : 'default', whiteSpace: 'nowrap' }}>
                              Update price
                            </div>
                          )}</>
                        )}
                      </td>
                      <td style={{ ...cell, textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <span style={{ display: 'inline-block', minWidth: 24, padding: '1px 7px', borderRadius: 999, fontWeight: 800, fontSize: fs + 0.5,
                                       background: r.qty <= 1 ? '#fef3c7' : '#dcfce7', color: r.qty <= 1 ? '#92400e' : '#166534' }}>{r.qty}</span>
                        {r.activated > 0 && <div style={{ fontSize: 10.5, color: '#7c3aed', fontWeight: 700, marginTop: 3 }}>{r.activated} ACC</div>}
                      </td>
                      {marketOn && (
                        <td style={{ ...cell, overflow: 'hidden' }}
                          title={r.market ? `Lowest market price — ${r.market.store}: ${inr(r.market.price)}${r.market.effective < r.market.price ? `\n${inr(r.market.effective)} with ${r.market.offer ?? 'bank offer'}` : ''}` : 'No current market price (see Market Prices)'}>
                          {r.market ? <>
                            {r.market.url ? (
                              // Opens the store page with this price, like on Market Prices.
                              <a href={r.market.url} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} style={{ textDecoration: 'none', display: 'block' }}
                                title={`Open on ${r.market.store}`}>
                                <div style={{ fontWeight: 800, fontSize: 13.5, color: '#0f172a' }}>{inr(r.market.price)}</div>
                                <div style={{ fontSize: 10, color: '#2563eb', fontWeight: 700 }}>{r.market.store} ↗</div>
                              </a>
                            ) : <>
                              <div style={{ fontWeight: 800, fontSize: 13.5, color: '#0f172a' }}>{inr(r.market.price)}</div>
                              <div style={{ fontSize: 10, color: '#64748b' }}>{r.market.store}</div>
                            </>}
                            {r.market.effective < r.market.price && <>
                              <div style={{ fontSize: 11.5, color: '#15803d', fontWeight: 700, whiteSpace: 'nowrap' }}>{inr(r.market.effective)} <span style={{ fontWeight: 500, fontSize: 10 }}>with offer</span></div>
                              <div style={{ fontSize: 10, color: '#64748b', lineHeight: 1.3, overflowWrap: 'anywhere' }}>{shortOffer(r.market.offer)}</div>
                            </>}
                          </> : <span style={{ color: '#cbd5e1' }}>—</span>}
                        </td>
                      )}
                      {editingThis ? (
                        <td colSpan={fields.length} style={cell}>
                          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${isPhone ? 1 : Math.min(4, fields.length)}, 1fr)`, gap: 8 }}>
                            {fields.map(f => (
                              <label key={f.key} style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>{f.label}
                                <textarea value={editRow!.v[f.key] ?? ''} rows={2} onChange={e => setEditRow({ key: r.key, v: { ...editRow!.v, [f.key]: e.target.value } })}
                                  style={{ display: 'block', width: '100%', marginTop: 3, padding: 6, border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', resize: 'vertical' }} />
                              </label>
                            ))}
                          </div>
                          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                            <button onClick={saveSpecs} style={{ fontSize: 12, fontWeight: 700, color: '#fff', background: '#2563eb', border: 'none', borderRadius: 6, padding: '6px 12px', cursor: 'pointer' }}>Save specifications</button>
                            <button onClick={() => setEditRow(null)} style={{ fontSize: 12, border: '1px solid #e2e8f0', background: '#fff', color: '#334155', borderRadius: 6, padding: '6px 12px', cursor: 'pointer' }}>Cancel</button>
                          </div>
                        </td>
                      ) : busy(r.status) && !hasSpecs ? (
                        <td colSpan={fields.length} style={{ ...cell, color: '#2563eb', fontWeight: 600 }}>
                          {r.status === 'FETCHING' ? 'Fetching specifications…' : 'Waiting to fetch specifications…'}
                        </td>
                      ) : r.status === 'OK' || hasSpecs ? (
                        fields.map(f => <td key={f.key} style={cell}>{r.specs[f.key] || <span style={{ color: '#cbd5e1' }}>—</span>}</td>)
                      ) : (
                        <td colSpan={fields.length} style={{ ...cell, background: '#fffbeb' }}>
                          <div style={{ position: 'sticky', left: 0, maxWidth: 'min(860px, 72vw)' }}>
                          <div style={{ fontSize: 12.5, fontWeight: 700, color: '#92400e' }}>
                            {r.status === 'NO_AI' ? 'Automatic fetching is not switched on for this category yet.' : r.status === 'ERROR' ? 'Fetching the specifications did not work this time.' : 'Specifications for this exact model could not be found.'}
                            {' '}Provide a website link that has this model's specifications (brand site, GSMArena, 91mobiles…).
                          </div>
                          {r.error && r.status === 'ERROR' && <div style={{ fontSize: 11.5, color: '#b45309', marginTop: 2 }}>{r.error}</div>}
                          <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                            <input value={links[r.key] ?? r.sourceUrl ?? ''} onChange={e => setLinks(l => ({ ...l, [r.key]: e.target.value }))}
                              placeholder="https://www.gsmarena.com/…"
                              style={{ flex: 1, minWidth: 220, height: 30, padding: '0 8px', border: '1px solid #fcd34d', borderRadius: 6, fontSize: 12.5, background: '#fff', color: '#334155' }} />
                            <button onClick={() => refetch(r, true)} style={{ fontSize: 12, fontWeight: 700, color: '#fff', background: '#d97706', border: 'none', borderRadius: 6, padding: '0 12px', height: 30, cursor: 'pointer' }}>Fetch from this link</button>
                            <button onClick={() => refetch(r, false)} style={{ fontSize: 12, border: '1px solid #fcd34d', background: '#fff', color: '#334155', borderRadius: 6, padding: '0 10px', height: 30, cursor: 'pointer' }}>Try again</button>
                            {canEdit && <button onClick={() => setEditRow({ key: r.key, v: { ...r.specs } })} style={{ fontSize: 12, border: '1px solid #e2e8f0', background: '#fff', color: '#334155', borderRadius: 6, padding: '0 10px', height: 30, cursor: 'pointer' }}>Type them in</button>}
                          </div>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                }),
              ])}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

import { useState, useEffect, useCallback, useRef } from 'react';
import { saveFile, canvasToBlob } from '../native/download';
import { useIsPhone, MSheet } from '../mobile/ui';
import { api } from '../api/client';
import { brandsOf, categoriesOf } from '../lib/brandCategory';

interface Category  { id: string; name: string; }
interface ReportRow {
  productId: string; ean: string; model: string; brand: string;
  category: string; categoryId: string; imeiRequired: boolean;
  totalQty: number; retail: number; activated: number; demo?: number; openBox?: number;
}
interface ReportData { rows: ReportRow[]; categories: Category[]; brands: string[]; asOf?: string | null; }

const asOfLabel = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric', timeZone:'UTC' });

const fmtDate = (d: Date) =>
  d.toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' });

// Multi-select dropdown component
// ── Modern filter panel: shows all options as pill chips ─────────────────────
// Selected chips = solid colored, deselected = muted ghost pill.
// No dropdown, no checkbox confusion — everything visible at once.
function MultiSelect({
  label, options, allKeys, selected, onChange, getKey, getLabel,
}: {
  label: string;
  /** The entries offered now: those related to what is picked in the other filter. */
  options: any[];
  /** Keys of every entry, including the ones not offered now. */
  allKeys: string[];
  /** Keys switched OFF (empty = no filter). */
  selected: Set<string>;
  onChange: (v: Set<string>) => void;
  getKey: (o: any) => string;
  getLabel: (o: any) => string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  // On a phone the list opens as a sheet from the bottom: a dropdown under the
  // pill ran off the right edge of the screen.
  const isPhone = useIsPhone();

  useEffect(() => {
    const fn = (e: MouseEvent) => {
      if ((e.target as Element)?.closest?.('[data-sheet-open]')) return;
      if (ref.current && !ref.current.contains(e.target as Node)) { setOpen(false); setSearch(''); }
    };
    document.addEventListener('mousedown', fn);
    return () => document.removeEventListener('mousedown', fn);
  }, []);

  const toggle = (key: string) => {
    const next = new Set(selected);
    // The first pick also switches off the entries not offered now; otherwise they would come
    // back by themselves when the other filter changes.
    if (!selected.size) { const shown = new Set(options.map(getKey)); allKeys.forEach(k => { if (!shown.has(k)) next.add(k); }); }
    next.has(key) ? next.delete(key) : next.add(key);
    onChange(options.every(o => !next.has(getKey(o))) ? new Set() : next);
  };

  const activeCount = options.filter(o => !selected.has(getKey(o))).length;
  const isAll  = selected.size === 0;
  const isNone = !isAll && activeCount === 0;
  const visible = options.filter(o => getLabel(o).toLowerCase().includes(search.toLowerCase()));

  // Trigger button text + style
  const triggerLabel = isAll ? `All ${label}` : isNone ? `No ${label}` : `${activeCount} / ${options.length}`;
  const triggerStyle: React.CSSProperties = {
    height: 32, padding: '0 11px',
    border: isNone ? '1.5px solid #fca5a5' : isAll ? '1.5px solid #bbf7d0' : '1.5px solid #93c5fd',
    borderRadius: 20,
    background: isNone ? '#fff1f2' : isAll ? '#f0fdf4' : '#eff6ff',
    color: isNone ? '#dc2626' : isAll ? '#16a34a' : '#1d4ed8',
    fontSize: 12, fontWeight: 700, cursor: 'pointer',
    display: 'flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
  };

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      {/* Trigger pill */}
      <button onClick={() => setOpen(o => !o)} style={isPhone ? { ...triggerStyle, width: '100%', justifyContent: 'center', height: 40 } : triggerStyle}>
        <span style={{ fontSize: 10, opacity: .7, letterSpacing: '.04em' }}>{label.toUpperCase()}</span>
        <span>{triggerLabel}</span>
        <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"
          style={{ opacity:.6, transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }}>
          <path d="m6 9 6 6 6-6"/>
        </svg>
      </button>

      {/* Dropdown */}
      {open && (c => isPhone ? <MSheet title={label} onClose={() => { setOpen(false); setSearch(''); }}>{c}</MSheet> : c)(
        <div style={isPhone ? { display: 'flex', flexDirection: 'column' } : {
          position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 400,
          background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14,
          boxShadow: '0 16px 48px rgba(0,0,0,.16)',
          width: 280, display: 'flex', flexDirection: 'column', overflow: 'hidden',
        }}>
          {/* Panel header */}
          <div style={{ padding: '12px 14px 10px', borderBottom: '1px solid #f1f5f9', background: '#fafafa' }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: '#374151', textTransform: 'uppercase', letterSpacing: '.08em', marginBottom: 8 }}>
              {label}
            </div>
            {/* Search bar */}
            <div style={{ position: 'relative', marginBottom: 8 }}>
              <svg style={{ position:'absolute',left:9,top:'50%',transform:'translateY(-50%)',pointerEvents:'none' }}
                width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2">
                <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
              </svg>
              <input
                value={search} onChange={e => setSearch(e.target.value)}
                placeholder={`Search ${label.toLowerCase()}…`}
                style={{
                  width:'100%', height:30, padding:'0 10px 0 28px',
                  border:'1px solid #e2e8f0', borderRadius:8, fontSize:12,
                  outline:'none', background:'#fff', boxSizing:'border-box', color:'#374151',
                }}
              />
              {search && (
                <button onClick={() => setSearch('')} style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',border:'none',background:'none',cursor:'pointer',color:'#94a3b8',fontSize:14,lineHeight:1 }}>×</button>
              )}
            </div>
            {/* Quick actions */}
            <div style={{ display:'flex', gap:6 }}>
              <button onClick={() => onChange(new Set())} style={{
                flex:1, height:26, borderRadius:7,
                border:'1.5px solid #bbf7d0', background:'#f0fdf4',
                fontSize:11, fontWeight:700, color:'#16a34a', cursor:'pointer',
              }}>✓ All</button>
              <button onClick={() => onChange(new Set([...allKeys, ...options.map(getKey)]))} style={{
                flex:1, height:26, borderRadius:7,
                border:'1.5px solid #fca5a5', background:'#fff1f2',
                fontSize:11, fontWeight:700, color:'#dc2626', cursor:'pointer',
              }}>✕ None</button>
            </div>
          </div>

          {/* Chip grid — all options as toggleable pills */}
          <div style={{ padding:'10px 12px', display:'flex', flexWrap:'wrap', gap:6, maxHeight: isPhone ? 'none' : 260, overflowY:'auto' }}>
            {visible.map(o => {
              const key = getKey(o);
              const active = !selected.has(key); // NOT in excluded set = active/visible
              return (
                <button
                  key={key}
                  onClick={() => toggle(key)}
                  style={{
                    height: 30, padding: '0 12px',
                    borderRadius: 20,
                    border: active ? '1.5px solid #2563eb' : '1.5px solid #e2e8f0',
                    background: active ? '#2563eb' : '#f8fafc',
                    color: active ? '#fff' : '#94a3b8',
                    fontSize: 12, fontWeight: active ? 600 : 400,
                    cursor: 'pointer',
                    display: 'flex', alignItems: 'center', gap: 5,
                    transition: 'all .12s',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {active && (
                    <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <polyline points="2 6 5 9 10 3"/>
                    </svg>
                  )}
                  {getLabel(o)}
                </button>
              );
            })}
            {visible.length === 0 && (
              <div style={{ fontSize:12, color:'#94a3b8', padding:'8px 4px' }}>No matches</div>
            )}
          </div>

          {/* Footer */}
          <div style={{ padding:'8px 14px', borderTop:'1px solid #f1f5f9', background:'#fafafa', fontSize:11, color:'#64748b', textAlign:'center' }}>
            {activeCount} of {options.length} selected · <span style={{ color:'#2563eb', cursor:'pointer', fontWeight:600 }} onClick={() => onChange(new Set())}>Reset</span>
            {allKeys.length > options.length && (
              <div style={{ marginTop:3, color:'#94a3b8' }}>{allKeys.length - options.length} not related to the selected {label === 'Brands' ? 'categories' : 'brands'} — hidden</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// Live report and filters from the last visit this session: the tab reopens
// instantly with them while a fresh copy loads behind.
let memo: { data: ReportData; exCats: Set<string>; exBrands: Set<string>; at: Date } | null = null;

export function StockReport() {
  const [data,        setData]        = useState<ReportData|null>(() => memo?.data ?? null);
  const [exCats,      setExCats]      = useState<Set<string>>(() => memo?.exCats ?? new Set()); // excluded categories
  const isPhone = useIsPhone();
  // Brand tables need ~360px each: 3 side by side only when there is room (a phone in
  // desktop view gets 2, so names don't wrap into narrow strips).
  const gridRef = useRef<HTMLDivElement>(null);
  const [gridW, setGridW] = useState(1200);
  useEffect(() => {
    const el = gridRef.current; if (!el) return;
    const ro = new ResizeObserver(e => setGridW(e[0].contentRect.width));
    ro.observe(el); setGridW(el.clientWidth);
    return () => ro.disconnect();
  });
  const screenCols = isPhone ? 1 : Math.max(1, Math.min(3, Math.floor((gridW + 14) / 374)));
  const [exBrands,    setExBrands]    = useState<Set<string>>(() => memo?.exBrands ?? new Set()); // excluded brands
  const [loading,     setLoading]     = useState(false);
  const [lastFetch,   setLastFetch]   = useState<Date|null>(() => memo?.at ?? null);
  const [imgLoading,  setImgLoading]  = useState(false);
  const reportRef = useRef<HTMLDivElement>(null);

  const defaultApplied = useRef(!!memo);
  // Empty means live stock. A date rebuilds the position as it stood that day.
  const [asOf, setAsOf] = useState('');

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const r = await api<ReportData>(`/inventory/stock-report${asOf ? `?date=${asOf}` : ''}`);
      setData(r);
      setLastFetch(new Date());
      // On first load, default to showing only Smartphones + Tabs
      if (!defaultApplied.current) {
        defaultApplied.current = true;
        const nonDefault = r.categories
          .filter(c => {
            const n = c.name.toLowerCase();
            return !n.includes('smartphone') && !n.includes('tab');
          })
          .map(c => c.id);
        if (nonDefault.length > 0) setExCats(new Set(nonDefault));
      }
    } catch (e: any) { if (!quiet) alert('Failed to load: ' + e.message); }
    finally { setLoading(false); }
  }, [asOf]);

  useEffect(() => { load(!asOf && !!memo); }, [load, asOf]);
  // Keep the live view for the next visit (a past-date view is not kept).
  useEffect(() => { if (data && !asOf) memo = { data, exCats, exBrands, at: lastFetch ?? new Date() }; }, [data, exCats, exBrands, asOf, lastFetch]);

  // Filtered rows — exclude unchecked cats/brands
  const rows = (data?.rows ?? []).filter(r => {
    if (exCats.size   > 0 && exCats.has(r.categoryId))   return false;
    if (exBrands.size > 0 && exBrands.has(r.brand))      return false;
    return true;
  });

  const byBrand: Record<string, ReportRow[]> = {};
  for (const r of rows) { if (!byBrand[r.brand]) byBrand[r.brand] = []; byBrand[r.brand].push(r); }
  const brandList = Object.keys(byBrand).sort();

  const grandTotal     = rows.reduce((s, r) => s + r.totalQty,   0);
  const grandRetail    = rows.reduce((s, r) => s + r.retail,     0);
  const grandActivated = rows.reduce((s, r) => s + r.activated,  0);
  const grandDemo      = rows.reduce((s, r) => s + (r.demo || 0), 0);

  // What the report is actually showing — used in the on-screen banner and in
  // the print / PNG headers, so anyone reading it knows which stock this is.
  // The two filters are linked: each offers only entries related to what is picked in the other
  // (rows are the products in stock). Nothing picked, or nothing filtered, offers everything.
  const catOk     = categoriesOf(data?.rows ?? null, exBrands.size ? (data?.brands ?? []).filter(b => !exBrands.has(b)) : []);
  const brandOk   = brandsOf(data?.rows ?? null, exCats.size ? (data?.categories ?? []).filter(c => !exCats.has(c.id)).map(c => c.id) : []);
  const catOpts   = (data?.categories ?? []).filter(c => catOk(c.id));
  const brandOpts = (data?.brands ?? []).filter(b => brandOk(b));
  const selCats   = catOpts.filter(c => !exCats.has(c.id)).map(c => c.name);
  const selBrands = brandOpts.filter(b => !exBrands.has(b));
  const allCats   = exCats.size === 0;
  const allBrands = exBrands.size === 0;
  const catTitle  = allCats ? 'All Categories' : (selCats.join(' + ') || 'No Categories');
  const brandLine = allBrands ? 'All Brands' : (selBrands.join(', ') || 'No Brands');
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const esc = (t: string) => t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

  // Distribute brand cards across N columns, balancing by estimated height.
  // CSS multi-column paginates unreliably when printing (it was producing a
  // blank first page), so columns are computed here and laid out with flex.
  const buildBalancedColumns = (colCount: number) => {
    const cards = brandList.map(brand => ({
      brand,
      // header + column-header + one line per product + total line
      weight: byBrand[brand].length + 3,
    }));
    const cols: { brands: string[]; weight: number }[] =
      Array.from({ length: colCount }, () => ({ brands: [], weight: 0 }));
    // Largest-first into the currently shortest column — keeps columns even.
    for (const c of [...cards].sort((a, b) => b.weight - a.weight)) {
      const target = cols.reduce((min, col) => (col.weight < min.weight ? col : min), cols[0]);
      target.brands.push(c.brand);
      target.weight += c.weight;
    }
    // Restore alphabetical order within each column
    for (const col of cols) col.brands.sort((a, b) => a.localeCompare(b));
    return cols;
  };

  // Build print HTML — auto-shrinks to fit exactly one A4 landscape page
  const buildPrintHTML = () => {
    const cardFor = (brand: string) => {
      const bRows  = byBrand[brand];
      const bTotal = bRows.reduce((s,r)=>s+r.totalQty,0);
      const bRet   = bRows.reduce((s,r)=>s+r.retail,0);
      const bAcc   = bRows.reduce((s,r)=>s+r.activated,0);
      return `<div class="bb">
        <table>
          <thead>
            <tr><th colspan="4" class="bh">${brand}</th></tr>
            <tr class="ch"><th class="cn">Product Name</th><th class="cq">Qty</th><th class="cr">Retail</th><th class="ca">ACC</th></tr>
          </thead>
          <tbody>
            ${bRows.map(r=>`<tr><td class="cn">${r.model}${r.demo?` <span class="dm">+${r.demo} demo</span>`:''}</td><td class="cq">${r.totalQty}</td><td class="cr">${r.retail}</td><td class="ca">${r.activated||0}</td></tr>`).join('')}
          </tbody>
          <tfoot><tr class="bt"><td class="cn">Total — ${brand}</td><td class="cq">${bTotal}</td><td class="cr">${bRet}</td><td class="ca">${bAcc}</td></tr></tfoot>
        </table>
      </div>`;
    };

    // Every brand card with a weight (about its height in lines). The page script lays
    // them out in as many columns as fill the A4 sheet best — a fixed 3 columns left
    // the right side of the sheet empty and the type tiny when the list was long.
    const cards = brandList.map(brand => ({ w: byBrand[brand].length + 3, b: brand, h: cardFor(brand) }));
    const cardsJson = JSON.stringify(cards).replace(/</g, '\u003c');

    return `<!DOCTYPE html><html><head><title>${esc(catTitle)} Stock Report ${fmtDate(new Date())}</title>
<style>
@page{size:A4 landscape;margin:5mm 5mm}
*{box-sizing:border-box;margin:0;padding:0}
html,body{-webkit-print-color-adjust:exact;print-color-adjust:exact;margin:0;padding:0;overflow:hidden}
/* One sheet only: never let a stray element open a second page. */
@media print{
  html,body{height:auto}
  /* Belt and braces: a single sheet is the whole point of this view, so the
     wrapper is not allowed to break, and nothing may follow it. */
  #wrap{page-break-after:avoid;page-break-inside:avoid;break-inside:avoid;break-after:avoid}
  #wrap *{break-after:avoid;page-break-after:avoid}
}
body{font-family:Arial,sans-serif;font-size:7.5pt;color:#000}
#wrap{transform-origin:top left;width:max-content}
h1{font-size:11pt;font-weight:800;margin-bottom:1mm}
.hd{display:flex;align-items:baseline;gap:5mm;margin-bottom:1.5mm}
.hd .cat{font-size:20pt;font-weight:900;letter-spacing:.02em;color:#000;line-height:1.05}
.hd .sub{font-size:9pt;font-weight:700;color:#444;white-space:nowrap}
.meta{font-size:7pt;color:#444;margin-bottom:2mm;padding-bottom:1mm;border-bottom:1px solid #bbb}
.cols{display:flex;gap:3mm;align-items:flex-start;width:max-content}
.col{flex:0 0 auto}
.bb{margin-bottom:3mm;break-inside:avoid;page-break-inside:avoid}
table{width:100%;border-collapse:collapse}
th,td{border:.4pt solid #999;padding:1.5pt 3pt}
.bh{background:#1e293b!important;color:#fff!important;font-size:8pt;font-weight:700;text-align:left;padding:2pt 4pt;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.ch th{background:#e8e8e8!important;font-size:7pt;font-weight:700;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.cn{text-align:left;font-size:7pt;white-space:nowrap}
.dm{font-size:5.5pt;font-weight:700;color:#b45309;background:#fffbeb;padding:1px 4px;border-radius:6px}
.cq,.cr,.ca{text-align:center;width:22pt;font-weight:700;font-size:7.5pt}
.bt td{background:#f0f0f0!important;font-weight:700;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.gt{margin-top:2mm;background:#1e293b!important;color:#fff!important;padding:2.5pt 8pt;font-size:8pt;font-weight:700;display:flex;gap:15mm;break-inside:avoid;page-break-inside:avoid;break-before:avoid;page-break-before:avoid;-webkit-print-color-adjust:exact;print-color-adjust:exact}
</style></head><body>
<div id="wrap">
  <div class="hd">
    <div class="cat">${esc(catTitle.toUpperCase())}</div>
    <div class="sub">iTechArena — Stock Report${asOf ? ` as on ${asOfLabel(asOf)}` : ` · ${fmtDate(new Date())}`}</div>
  </div>
  <div class="meta">Categories: <b>${esc(catTitle)}</b> &nbsp;·&nbsp; Brands: <b>${esc(allBrands ? 'All Brands' : brandList.join(', '))}</b> &nbsp;·&nbsp; Total: ${grandTotal} units (Retail: ${grandRetail} | ACC: ${grandActivated})</div>
  <div class="cols" id="cols"></div>
  <div class="gt"><span>GRAND TOTAL</span><span>Qty: ${grandTotal}</span><span>Retail: ${grandRetail}</span><span>ACC: ${grandActivated}</span></div>
</div>
<script>
(function(){
  var CARDS = ${cardsJson};
  var MM = 96 / 25.4;                 // px per mm at CSS 96dpi
  // Budget for margins we do not control: Chrome's "Default" margin setting can
  // override the 5mm @page margin with about 10mm per side.
  var MARGIN_MM = 12;
  var availW = (297 - MARGIN_MM * 2) * MM;
  var availH = (210 - MARGIN_MM * 2) * MM;
  var wrap = document.getElementById('wrap');
  var box = document.getElementById('cols');

  // Largest-first into the shortest column keeps columns even; alphabetical inside each.
  function layout(n) {
    var cols = []; for (var k = 0; k < n; k++) cols.push({ w: 0, c: [] });
    var sorted = CARDS.slice().sort(function (a, b) { return b.w - a.w; });
    for (var i = 0; i < sorted.length; i++) {
      var t = cols[0];
      for (var j = 1; j < cols.length; j++) if (cols[j].w < t.w) t = cols[j];
      t.c.push(sorted[i]); t.w += sorted[i].w;
    }
    box.innerHTML = cols.filter(function (c) { return c.c.length; }).map(function (c) {
      c.c.sort(function (a, b) { return a.b.localeCompare(b.b); });
      return '<div class="col">' + c.c.map(function (x) { return x.h; }).join('') + '</div>';
    }).join('');
    // Same width for every column (the widest), so cards line up on one grid.
    var els = box.querySelectorAll('.col'), maxW = 0, q;
    for (q = 0; q < els.length; q++) els[q].style.width = 'max-content';
    for (q = 0; q < els.length; q++) maxW = Math.max(maxW, els[q].getBoundingClientRect().width);
    for (q = 0; q < els.length; q++) els[q].style.width = maxW + 'px';
  }
  function fitZoom() {
    var zoom = 1;
    for (var pass = 0; pass < 8; pass++) {
      wrap.style.zoom = zoom;
      var r = wrap.getBoundingClientRect();
      var fit = Math.min(availW / r.width, availH / r.height);
      if (fit >= 1 && fit < 1.02) break;
      zoom = Math.max(0.2, Math.min(3, zoom * fit * 0.98));
    }
    return zoom;
  }

  // Try 1 to 8 columns and keep the one that lets the text be largest —
  // the layout that uses the whole sheet, width and height.
  var maxCols = Math.max(1, Math.min(8, CARDS.length));
  var best = { n: 1, z: 0 };
  for (var n = 1; n <= maxCols; n++) {
    wrap.style.zoom = 1;
    layout(n);
    var z = fitZoom();
    if (z > best.z) best = { n: n, z: z };
  }
  wrap.style.zoom = 1;
  layout(best.n);
  var zoom = fitZoom();
  window.__reportZoom = zoom;   // read by the caller before printing
  window.__reportReady = true;
})();
<\/script>
</body></html>`;
  };

  const handlePrint = () => {
    const w = window.open('', '_blank');
    if (!w) { alert('Allow popups to print'); return; }
    w.document.write(buildPrintHTML());
    w.document.close();
    w.focus();
    // Print only once the fit-to-one-page pass has run, otherwise the dialog
    // can open against the un-zoomed layout and paginate onto a second sheet.
    let waited = 0;
    const tick = () => {
      const done = (w as any).__reportReady === true;
      if (done || waited > 3000) { w.print(); w.close(); return; }
      waited += 100;
      setTimeout(tick, 100);
    };
    setTimeout(tick, 150);
  };

  // Download as PNG image using html2canvas via CDN
  const handleImageDownload = async () => {
    if (rows.length === 0) return;
    setImgLoading(true);
    try {
      // Build an offscreen iframe with the report HTML, then use canvas
      const html = buildPrintHTML();

      // Use a blob URL and fetch approach with html2canvas
      // Since we can't load external scripts easily, use the print window + screenshot approach
      // Actually: open the print window, user can screenshot — but better: use canvas API
      
      // Create offscreen div with report content for canvas rendering
      const container = document.createElement('div');
      // width: max-content (at least 1122px) so a long product name widens the image
      // instead of pushing the Qty / Retail / ACC columns out of the card.
      // "dw-plain" keeps the festive theme's colours out of the downloaded image.
      container.className = 'dw-plain';
      container.style.cssText = 'position:fixed;top:0;left:0;width:max-content;min-width:1122px;background:#fff;padding:12px;font-family:Arial,sans-serif;font-size:9px;z-index:-1;opacity:0';
      
      // Build the visual report in DOM
      // The app's own table header style (uppercase, wide letter spacing, padding)
      // would otherwise apply here and widen the headers past the card edge.
      const TH = 'padding:2px;text-align:center;border:0.5px solid #aaa;font-size:8px;font-weight:700;text-transform:none;letter-spacing:normal;background:#e8e8e8;';
      const cardHTML = (brand: string) => {
        const bRows  = byBrand[brand];
        const bTotal = bRows.reduce((s,r)=>s+r.totalQty,0);
        const bRet   = bRows.reduce((s,r)=>s+r.retail,0);
        const bAcc   = bRows.reduce((s,r)=>s+r.activated,0);
        return `<div style="border:1px solid #ccc;border-radius:6px;overflow:hidden;margin-bottom:8px">
          <div style="background:#1e293b;color:#fff;padding:4px 8px;font-size:9px;font-weight:800">${brand}</div>
          <table style="width:100%;border-collapse:collapse;font-size:8px">
            <tr style="background:#e8e8e8"><th style="${TH}text-align:left;padding:2px 6px;white-space:nowrap;color:#334155">Product Name</th><th style="${TH}width:32px;color:#334155">Qty</th><th style="${TH}width:40px;color:#16a34a">Retail</th><th style="${TH}width:30px;color:#7c3aed">ACC</th></tr>
            ${bRows.map((r,i)=>`<tr style="background:${i%2===0?'#fff':'#fafafa'}"><td style="padding:2px 6px;border:0.5px solid #eee;white-space:nowrap">${r.model}${r.demo?` <span style="font-size:6px;font-weight:700;color:#b45309;background:#fffbeb;padding:1px 4px;border-radius:6px">+${r.demo} demo</span>`:''}</td><td style="padding:2px;text-align:center;font-weight:700;border:0.5px solid #eee">${r.totalQty}</td><td style="padding:2px;text-align:center;font-weight:700;color:#16a34a;border:0.5px solid #eee">${r.retail}</td><td style="padding:2px;text-align:center;font-weight:700;color:${r.activated>0?'#7c3aed':'#ccc'};border:0.5px solid #eee">${r.activated||0}</td></tr>`).join('')}
            <tr style="background:#f0f0f0;font-weight:700"><td style="padding:2px 6px;border:0.5px solid #ccc">Total — ${brand}</td><td style="padding:2px;text-align:center;border:0.5px solid #ccc">${bTotal}</td><td style="padding:2px;text-align:center;color:#16a34a;border:0.5px solid #ccc">${bRet}</td><td style="padding:2px;text-align:center;color:#7c3aed;border:0.5px solid #ccc">${bAcc}</td></tr>
          </table>
        </div>`;
      };

      // Never more columns than brands; a column is never narrower than its widest card.
      const brandSectionsHTML = buildBalancedColumns(Math.max(1, Math.min(3, brandList.length)))
        .filter(col => col.brands.length)
        .map(col => `<div style="flex:1 1 0;min-width:max-content">${col.brands.map(cardHTML).join('')}</div>`)
        .join('');

      container.innerHTML = `
        <div style="display:flex;align-items:baseline;gap:14px;margin-bottom:4px;flex-wrap:wrap">
          <div style="font-size:26px;font-weight:900;color:#0f172a;letter-spacing:.02em;line-height:1.1">${esc(catTitle.toUpperCase())}</div>
          <div style="font-size:12px;font-weight:700;color:#475569">iTechArena — Stock Report${asOf ? ` as on ${asOfLabel(asOf)}` : ` · ${fmtDate(new Date())}`}</div>
        </div>
        <div style="font-size:10px;color:#64748b;margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid #e2e8f0">
          Brands: <b style="color:#0f172a">${esc(allBrands ? 'All Brands' : brandList.join(', '))}</b> · Total: ${grandTotal} units · Retail: ${grandRetail} · ACC: ${grandActivated}
        </div>
        <div style="display:flex;gap:8px;align-items:flex-start">
          ${brandSectionsHTML}
        </div>
        <div style="margin-top:8px;background:#1e293b;color:#fff;padding:6px 12px;border-radius:6px;display:flex;gap:24px;font-size:9px;font-weight:700">
          <span>GRAND TOTAL</span><span>Quantity: ${grandTotal}</span><span>Retail: ${grandRetail}</span><span>ACC: ${grandActivated}</span>
        </div>`;
      
      document.body.appendChild(container);
      container.style.opacity = '1';
      container.style.zIndex = '9999';

      // html2canvas is bundled rather than pulled from a CDN: inside the APK
      // the page is served from a local origin and the external script was
      // blocked, so the download silently produced nothing.
      const html2canvas = (await import('html2canvas')).default;

      await new Promise(r => setTimeout(r, 200)); // let the DOM settle

      // The report is laid out at 1122px, so a fixed scale of 2 produced a
      // 2244px image — soft once WhatsApp recompresses it. Derive the scale
      // from a target width instead, so the output stays sharp regardless of
      // how the layout width changes later.
      const TARGET_WIDTH = 3000;
      const TARGET_HEIGHT = 2600;
      const w = container.offsetWidth || 1122;
      const h = container.offsetHeight || 1;
      // Whichever dimension needs more magnification decides the scale, so both
      // minimums are met; capped to keep the canvas within browser limits.
      let scale = Math.min(6, Math.max(2, TARGET_WIDTH / w, TARGET_HEIGHT / h));

      // Browsers cap canvas dimensions (commonly 16384px) and total area. A tall
      // report at high scale silently produces a blank image instead of failing,
      // so pull the scale back until it fits rather than exporting nothing.
      const MAX_EDGE = 16000;
      const MAX_AREA = 100_000_000;
      const fitEdge = Math.min(MAX_EDGE / w, MAX_EDGE / h);
      const fitArea = Math.sqrt(MAX_AREA / (w * h));
      scale = Math.max(1, Math.min(scale, fitEdge, fitArea));

      const canvas = await html2canvas(container, {
        scale,
        useCORS: true,
        backgroundColor: '#ffffff',
        width: w,
        height: h,
      });

      document.body.removeChild(container);

      // saveFile, canvasToBlob already imported statically
      const blob = await canvasToBlob(canvas);
      await saveFile(
        `StockReport_${new Date().toISOString().slice(0,10)}_${canvas.width}x${canvas.height}.png`,
        blob, 'image/png',
      );
    } catch (e: any) {
      alert('Image download failed: ' + e.message + '\n\nTip: Use Print → Save as PDF instead.');
    } finally {
      setImgLoading(false);
    }
  };

  const thS: React.CSSProperties = { padding:'9px 10px', textAlign:'left', fontSize:10, fontWeight:700, color:'#64748b', textTransform:'uppercase', letterSpacing:'.06em', borderBottom:'2px solid #e2e8f0', whiteSpace:'nowrap', background:'#fff' };

  return (
    <div className="page-root" style={{ display:'flex', flexDirection:'column', height:'100vh', background:'#f8fafc', overflow:'hidden' }}>

      {/* Header */}
      <div style={isPhone
        ? { padding:'10px 12px', background:'#fff', borderBottom:'1px solid #e2e8f0', display:'grid', gridTemplateColumns:'minmax(0,1fr) minmax(0,1fr)', gap:8, flexShrink:0 }
        : { padding:'10px 16px', background:'#fff', borderBottom:'1px solid #e2e8f0', display:'flex', alignItems:'center', gap:10, flexShrink:0, flexWrap:'wrap' }}>
        <div style={isPhone ? { gridColumn:'1 / -1' } : undefined}>
          <div className="dup-title" style={{ fontSize:15, fontWeight:800, color:'#0f172a' }}>Stock Report</div>
          <div style={{ fontSize:11, color: asOf ? '#b45309' : '#94a3b8' }}>
            {asOf
              ? `Brand-wise · position as on ${asOfLabel(asOf)} — not live stock`
              : `Brand-wise · ${lastFetch ? fmtDate(lastFetch) : 'Loading…'}`}
          </div>
        </div>
        {!isPhone && <div style={{ flex:1 }} />}

        {/* Multi-select: Categories */}
        <MultiSelect
          label="Categories"
          options={catOpts}
          allKeys={(data?.categories ?? []).map(c => c.id)}
          selected={exCats}
          onChange={setExCats}
          getKey={c => c.id}
          getLabel={c => c.name}
        />

        {/* Multi-select: Brands */}
        <MultiSelect
          label="Brands"
          options={brandOpts.map(b => ({ id:b, name:b }))}
          allKeys={data?.brands ?? []}
          selected={exBrands}
          onChange={setExBrands}
          getKey={b => b.id}
          getLabel={b => b.name}
        />

        {(exCats.size > 0 || exBrands.size > 0) && (
          <button onClick={() => { setExCats(new Set()); setExBrands(new Set()); }}
            style={{ gridColumn: isPhone ? '1 / -1' : undefined, height:34, padding:'0 12px', border:'1px solid #fca5a5', borderRadius:8, background:'#fef2f2', fontSize:12, color:'#dc2626', cursor:'pointer', fontWeight:600 }}>
            ✕ Reset
          </button>
        )}

        {/* As-of date. Empty means live stock; a past date rebuilds the
            position from the movement history for that day. */}
        <input
          type="date"
          value={asOf}
          max={new Date().toISOString().slice(0, 10)}
          onChange={e => setAsOf(e.target.value)}
          title="Show stock as it stood on this date"
          style={{ height:34, padding:'0 8px', border:`1px solid ${asOf ? '#f59e0b' : '#e2e8f0'}`,
                   borderRadius:8, background: asOf ? '#fffbeb' : '#fff', fontSize:12,
                   color:'#0f172a', cursor:'pointer',
                   // Sized to its content. Without an explicit width it stretches
                   // to fill the toolbar row and dwarfs every control beside it.
                   width: isPhone ? '100%' : 150, flex:'0 0 auto', boxSizing:'border-box', minHeight: isPhone ? 40 : undefined }}
        />
        {asOf && (
          <button onClick={() => setAsOf('')}
            style={{ gridColumn: isPhone ? '1 / -1' : undefined, height:34, padding:'0 12px', border:'1px solid #fde68a', borderRadius:8, background:'#fffbeb', fontSize:12, color:'#92400e', cursor:'pointer', fontWeight:600 }}>
            ← Live stock
          </button>
        )}

        <button onClick={() => load()} disabled={loading}
          style={{ height:34, padding:'0 12px', border:'1px solid #e2e8f0', borderRadius:8, background:'#fff', fontSize:12, color:'#64748b', cursor:'pointer' }}>
          🔄
        </button>

        <button onClick={handlePrint} disabled={loading || rows.length === 0}
          style={{ height:34, padding:'0 14px', border:'none', borderRadius:8, background:'#2563eb', color:'#fff', fontSize:12, fontWeight:700, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:6 }}>
          🖨️ Print
        </button>

        <button onClick={handleImageDownload} disabled={loading || imgLoading || rows.length === 0}
          style={{ height:34, padding:'0 14px', border:'none', borderRadius:8, background: imgLoading ? '#94a3b8' : '#16a34a', color:'#fff', fontSize:12, fontWeight:700, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:6 }}>
          {imgLoading ? '⏳ Generating…' : '🖼️ Download Image'}
        </button>
      </div>

      {/* Summary strip */}
      <div style={{ display:'flex', background:'#fff', borderBottom:'1px solid #e2e8f0', flexShrink:0 }}>
        {[
          { l:'Products',  v:rows.length,       c:'#374151' },
          { l:'Total Units',   v:grandTotal,    c:'#2563eb' },
          { l:'Retail',        v:grandRetail,   c:'#16a34a' },
          { l:'ACC',           v:grandActivated,c:'#7c3aed' },
          // Demo units are shown here, separately from Retail — they are not
          // sellable stock and were being counted as Retail before this fix.
          { l:'Demo',          v:grandDemo,     c:'#d97706' },
          { l:'Brands',        v:brandList.length,c:'#0891b2'},
        ].map(k => (
          <div key={k.l} style={{ padding:'8px 16px', borderRight:'1px solid #e2e8f0' }}>
            <div style={{ fontSize:20, fontWeight:800, color:k.c }}>{loading ? '…' : k.v.toLocaleString('en-IN')}</div>
            <div style={{ fontSize:10, color:'#94a3b8', fontWeight:600, textTransform:'uppercase', letterSpacing:'.05em' }}>{k.l}</div>
          </div>
        ))}
        {/* Filter summary + "what am I looking at" chips, in the strip's empty
            space so the report body keeps its full height. Chips are big enough
            to read from across the counter. */}
        <div style={{ padding:'6px 16px', flex:1, minWidth:0, display:'flex', alignItems:'center', gap:12, flexWrap:'wrap' }}>
          <span style={{ fontSize:11, color:'#64748b', whiteSpace:'nowrap' }}>
            {allCats ? 'All categories' : plural(selCats.length, 'category', 'categories')}
            {' · '}
            {allBrands ? 'All brands' : plural(selBrands.length, 'brand', 'brands')}
          </span>
          {data && (
            <div style={{ display:'flex', flexWrap:'wrap', alignItems:'center', gap:8 }}>
              {allCats ? (
                <span style={{ fontSize: isPhone ? 16 : 22, fontWeight:900, color:'#fff', background:'#16a34a',
                               padding:'3px 14px', borderRadius:10, lineHeight:1.2, whiteSpace:'nowrap' }}>ALL CATEGORIES</span>
              ) : selCats.length === 0 ? (
                <span style={{ fontSize: isPhone ? 16 : 22, fontWeight:900, color:'#fff', background:'#dc2626',
                               padding:'3px 14px', borderRadius:10, lineHeight:1.2, whiteSpace:'nowrap' }}>NO CATEGORY SELECTED</span>
              ) : selCats.map(n => (
                <span key={n} style={{ fontSize: isPhone ? 16 : 22, fontWeight:900, color:'#fff', background:'#1d4ed8',
                                       padding:'3px 14px', borderRadius:10, lineHeight:1.2,
                                       letterSpacing:'.02em', whiteSpace:'nowrap' }}>
                  {n.toUpperCase()}
                </span>
              ))}
              {!allBrands && (
                <span style={{ fontSize: isPhone ? 12 : 14, fontWeight:700, color:'#334155' }}>
                  Brands: <span style={{ color:'#0f172a' }}>{brandLine}</span>
                </span>
              )}
              {asOf && (
                <span style={{ fontSize: isPhone ? 12 : 14, fontWeight:800, color:'#b45309' }}>As on {asOfLabel(asOf)}</span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Report body */}
      {loading ? (
        <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', gap:12, color:'#64748b' }}>
          <div className="spinner" style={{ width:24, height:24 }} /> Loading…
        </div>
      ) : rows.length === 0 ? (
        <div style={{ flex:1, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:8, color:'#94a3b8' }}>
          <div style={{ fontSize:36 }}>📊</div>
          <div style={{ fontSize:14, fontWeight:600 }}>No stock found</div>
          <div style={{ fontSize:12 }}>Uncheck some filters to show more data</div>
        </div>
      ) : (
        <div className="page-scroll pad-phone" ref={reportRef} style={{ flex:1, overflowY:'auto', padding:'14px 16px' }}>
          <div ref={gridRef} style={{ display:'flex', flexDirection: screenCols === 1 ? 'column' : 'row', gap:14, alignItems:'flex-start' }}>
            {buildBalancedColumns(screenCols).map((col, ci) => (
              <div key={ci} style={{ flex:'1 1 0', minWidth:0, width: screenCols === 1 ? '100%' : undefined }}>
                {col.brands.map(brand => {
                  const bRows  = byBrand[brand];
                  const bTotal = bRows.reduce((s,r)=>s+r.totalQty,0);
                  const bRet   = bRows.reduce((s,r)=>s+r.retail,0);
                  const bAcc   = bRows.reduce((s,r)=>s+r.activated,0);
                  return (
                <div key={brand} style={{ background:'#fff', border:'1px solid #e2e8f0', borderRadius:10, overflow:'hidden', boxShadow:'0 1px 3px rgba(0,0,0,.04)', marginBottom:14 }}>
                  <div style={{ background:'#1e293b', color:'#fff', padding:'7px 12px', fontSize:12, fontWeight:800 }}>{brand}</div>
                  <table className="m-fit" style={{ width:'100%', borderCollapse:'collapse', fontSize: isPhone ? 12 : 11 }}>
                    <thead>
                      <tr>
                        <th style={{ ...thS, padding:'5px 10px', fontSize:9 }}>Product Name</th>
                        <th style={{ ...thS, padding: isPhone ? '5px 2px' : '5px 8px', fontSize:9, textAlign:'center', width: isPhone ? 38 : 55 }}>Qty</th>
                        <th style={{ ...thS, padding: isPhone ? '5px 2px' : '5px 8px', fontSize:9, textAlign:'center', color:'#16a34a', width: isPhone ? 46 : 55 }}>Retail</th>
                        <th style={{ ...thS, padding: isPhone ? '5px 2px' : '5px 8px', fontSize:9, textAlign:'center', color:'#7c3aed', width: isPhone ? 36 : 45 }}>ACC</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bRows.map((r,idx) => (
                        <tr key={r.productId} style={{ background:idx%2===0?'#fff':'#fafafa', borderBottom:'1px solid #f1f5f9' }}>
                          <td style={{ padding: isPhone ? '6px 8px' : '4px 10px', color:'#0f172a', fontSize: isPhone ? 12.5 : 11, lineHeight:1.3 }}>
                            {r.model}
                            {!!r.demo && (
                              <span style={{ marginLeft:6, fontSize:9, fontWeight:700, color:'#d97706', background:'#fffbeb', padding:'1px 6px', borderRadius:8 }}>
                                +{r.demo} demo
                              </span>
                            )}
                          </td>
                          <td style={{ padding:'4px 8px', textAlign:'center', fontWeight:700, color:'#374151' }}>{r.totalQty}</td>
                          <td style={{ padding:'4px 8px', textAlign:'center', fontWeight:700, color:'#16a34a' }}>{r.retail}</td>
                          <td style={{ padding:'4px 8px', textAlign:'center', fontWeight:700, color:r.activated>0?'#7c3aed':'#cbd5e1' }}>{r.activated||0}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr style={{ background:'#f1f5f9', borderTop:'2px solid #e2e8f0' }}>
                        <td style={{ padding:'5px 10px', fontWeight:700, fontSize:11 }}>Total — {brand}</td>
                        <td style={{ padding:'5px 8px', textAlign:'center', fontWeight:800 }}>{bTotal}</td>
                        <td style={{ padding:'5px 8px', textAlign:'center', fontWeight:800, color:'#16a34a' }}>{bRet}</td>
                        <td style={{ padding:'5px 8px', textAlign:'center', fontWeight:800, color:'#7c3aed' }}>{bAcc}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                  );
                })}
              </div>
            ))}
          </div>
          <div style={{ marginTop:14, background:'#1e293b', borderRadius:10, padding: isPhone ? '10px 14px' : '10px 18px', display:'flex', gap: isPhone ? '6px 16px' : 28, alignItems:'center', flexWrap:'wrap' }}>
            <span style={{ color:'#fff', fontWeight:700, fontSize:13 }}>GRAND TOTAL</span>
            <span style={{ color:'#93c5fd', fontSize:12 }}>Quantity: <strong style={{ color:'#fff' }}>{grandTotal}</strong></span>
            <span style={{ color:'#86efac', fontSize:12 }}>Retail: <strong style={{ color:'#fff' }}>{grandRetail}</strong></span>
            <span style={{ color:'#c4b5fd', fontSize:12 }}>ACC: <strong style={{ color:'#fff' }}>{grandActivated}</strong></span>
          </div>
        </div>
      )}
    </div>
  );
}
export default StockReport;

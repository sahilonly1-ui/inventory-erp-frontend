import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { M, MEmpty, MPill, useIsPhone } from '../mobile/ui';

// ERP → Amazon stock sync (admin only). Nothing reaches Amazon until:
//   1. the Amazon keys are on the server,
//   2. products are linked to their Amazon listing,
//   3. a dry run has been checked, and
//   4. real updates are unlocked on the server.
// Prices are only shown, never changed. FBA stock is never touched.

type Tab = 'link' | 'new' | 'run' | 'history' | 'setup';
interface Run { runId: string; dry: boolean; at: string; linked: number; planned: number; sent: number; same: number; skipped: number; failed: number; manyZeros: boolean }
interface RunRow { productId: string; sku: string; name: string; oldValue: number | null; newValue: number | null; status: string; reason: string }
interface Status { settings: { buffer: number }; environment: 'sandbox' | 'production'; missingKeys: string[]; liveAllowed: boolean; linked: number; lastRun: Run | null; lastTest: { ok: boolean; message: string; at: string } | null; running: boolean }
interface Listing { sku: string; asin: string | null; name: string; channel: 'merchant' | 'fba' | 'unknown'; quantity: number | null; price: number | null; buyable: boolean; problems: string[] }
interface Cand { productId: string; model: string; brand: string; ean: string; stock: number; deleted: boolean; linked: (Listing & { missing: boolean; syncStock: boolean }) | null; suggestions: (Listing & { why: string; score: number; exact: boolean })[] }
interface Cands { readAt: number; complete: boolean; listings: (Listing & { linked: boolean })[]; products: Cand[] }
interface NewRow { productId: string; model: string; brand: string; ean: string; stock: number; barcodeOk: boolean }
interface Check { productId: string; checked: boolean; matches: { asin: string; name: string; brand: string | null }[] }
interface LogRow extends RunRow { id: string; runId: string; dry: boolean; createdAt: string }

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

const TABS: [Tab, string, string][] = [
  ['link', 'Link products', 'Match each ERP product to its Amazon listing. Only linked products are ever updated.'],
  ['new', 'Not on Amazon', 'In stock in the ERP and not linked to a listing. Check which ones Amazon already has a page for.'],
  ['run', 'Stock update', 'See what would change on Amazon before anything is sent.'],
  ['history', 'History', 'Every dry run and update of the last 90 days.'],
  ['setup', 'Setup', 'Connection to Amazon and how many units to keep back.'],
];
const STATUS: Record<string, [string, 'good' | 'bad' | 'warn' | 'muted' | 'brand']> = {
  planned: ['Would change', 'brand'], sent: ['Sent', 'good'], same: ['Correct', 'muted'], skipped: ['Left alone', 'muted'], failed: ['Failed', 'bad'], refused: ['Amazon would refuse', 'bad'],
};
const Pill = ({ s }: { s: string }) => <MPill tone={(STATUS[s]?.[1] ?? 'muted')}>{STATUS[s]?.[0] ?? s}</MPill>;
const Channel = ({ l }: { l: Listing }) => l.channel === 'fba' ? <MPill tone="warn">FBA</MPill> : l.channel === 'merchant' ? <MPill tone="muted">You ship</MPill> : <MPill tone="muted">Unknown</MPill>;
const matches = (term: string, ...vals: (string | null | undefined)[]) => { const h = vals.join(' ').toLowerCase(); return term.toLowerCase().split(/\s+/).every(w => h.includes(w)); };

export default function AmazonSync() {
  const { user } = useAuth();
  const isAdmin = (user?.permissions ?? []).includes('*');
  const isPhone = useIsPhone();
  const [tab, setTab] = useState<Tab>('link');
  const [st, setSt] = useState<Status | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<Status>('/amazon/status').then(s => { setSt(s); setErr(''); return s; }).catch(e => { setErr(e?.message || 'Could not load'); return null; });
  // Not connected yet: open Setup first.
  useEffect(() => { if (isAdmin) void load().then(s => { if (s && (s.missingKeys.length || s.environment === 'sandbox')) setTab('setup'); }); }, [isAdmin]);

  if (!isAdmin) return <MEmpty icon="🔒" title="Admins only" hint="Amazon Sync is visible to administrators only." />;
  const ready = !!st && !st.missingKeys.length && st.environment === 'production';
  const info = TABS.find(t => t[0] === tab)!;

  return (
    <div style={{ padding: isPhone ? 12 : '20px 24px', maxWidth: 1400, width: '100%', boxSizing: 'border-box', margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ flex: '1 1 260px' }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: M.color.ink }}>Amazon Sync</div>
          <div style={{ fontSize: 13, color: M.color.muted, marginTop: 2 }}>ERP stock → amazon.in. Prices and FBA stock are never changed.</div>
        </div>
        {st && (!ready ? <MPill tone="warn">{st.missingKeys.length ? 'Not connected' : 'Test mode'}</MPill>
          : st.liveAllowed ? <MPill tone="good">Real updates allowed</MPill> : <MPill tone="muted">Dry runs only</MPill>)}
      </div>
      {err && <div role="alert" style={{ ...card, background: M.color.badBg, color: M.color.bad }}>{err}</div>}
      <div role="tablist" style={{ display: 'flex', gap: 2, flexWrap: 'wrap', marginBottom: 16, borderBottom: `1px solid ${M.color.line}` }}>
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} style={{
            padding: '10px 14px', fontSize: 13.5, fontWeight: tab === k ? 800 : 600, cursor: 'pointer', whiteSpace: 'nowrap',
            background: 'transparent', border: 'none', borderBottom: `3px solid ${tab === k ? M.color.brand : 'transparent'}`, marginBottom: -1,
            color: tab === k ? M.color.brand : M.color.muted, borderRadius: 0, width: 'auto',
          }}>{l}{k === 'link' && st ? ` (${st.linked})` : ''}</button>))}
      </div>
      <div style={{ ...hint, marginBottom: 12 }}>{info[2]}</div>

      {st && !ready && (tab === 'link' || tab === 'run') && <MEmpty icon="🔌" title="Amazon is not connected yet" hint="This works once Amazon approves the app and its keys are on the server. See Setup." />}
      {st && ready && tab === 'link' && <LinkTab onChange={load} />}
      {st && tab === 'new' && <NewTab ready={ready} />}
      {st && ready && tab === 'run' && <RunTab st={st} reload={load} />}
      {st && tab === 'history' && <HistoryTab />}
      {st && tab === 'setup' && <SetupTab st={st} reload={load} />}
    </div>
  );
}

// ── Link products ───────────────────────────────────────────────────────────
function LinkTab({ onChange }: { onChange: () => void }) {
  const [d, setD] = useState<Cands | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [term, setTerm] = useState('');
  const [show, setShow] = useState<'todo' | 'linked' | 'all'>('todo');
  const [pick, setPick] = useState<Cand | null>(null);
  const load = (fresh = false) => { setBusy('load'); return api<Cands>(`/amazon/candidates${fresh ? '?fresh=1' : ''}`, {}, true, SLOW).then(r => { setD(r); setErr(''); }).catch(e => setErr(e?.message || 'Could not read Amazon')).finally(() => setBusy('')); };
  useEffect(() => { void load(); }, []);
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try { await fn(); await load(); onChange(); } catch (e: any) { alert(e?.message || 'Failed'); } finally { setBusy(''); }
  };
  const doLink = (p: Cand, sku: string) => { setPick(null); void act(p.productId, () => api(`/amazon/links/${p.productId}`, { method: 'PUT', body: JSON.stringify({ sku }) })); };

  const rows = useMemo(() => (d?.products ?? []).filter(p => (show === 'all' || (show === 'linked' ? !!p.linked : !p.linked)) && (!term || matches(term, p.model, p.brand, p.ean, p.linked?.sku, p.linked?.asin)))
    .sort((a, b) => Number(!!b.suggestions.length) - Number(!!a.suggestions.length)), [d, show, term]);
  const exact = (d?.products ?? []).filter(p => !p.linked && p.suggestions.filter(s => s.exact).length === 1).length;

  if (err && !d) return <div role="alert" style={{ ...card, color: M.color.bad }}>{err} <button style={{ ...btn(), ...sm, marginLeft: 8 }} onClick={() => load()}>Try again</button></div>;
  if (!d) return <div style={hint}>Reading your Amazon listings. This can take a minute…</div>;
  return (
    <>
      <div style={bar}>
        <input aria-label="Search products" style={field} placeholder="Search name, EAN, SKU" value={term} onChange={e => setTerm(e.target.value)} />
        <select aria-label="Show" style={field} value={show} onChange={e => setShow(e.target.value as any)}>
          <option value="todo">Not linked</option><option value="linked">Linked</option><option value="all">All products</option>
        </select>
        <button style={btn()} disabled={!!busy} onClick={() => load(true)}>{busy === 'load' ? 'Reading…' : 'Read Amazon again'}</button>
        {exact > 0 && <button style={btn(true)} disabled={!!busy} onClick={() => { if (confirm(`Link ${exact} product${exact === 1 ? '' : 's'} with an exact barcode or name match?`)) void act('exact', () => api('/amazon/links/exact', { method: 'POST' }, true, SLOW)); }}>Link {exact} exact {exact === 1 ? 'match' : 'matches'}</button>}
        <span style={hint}>{d.listings.length} Amazon listings, read {when(d.readAt)}</span>
      </div>
      {err && <div role="alert" style={{ ...card, color: M.color.bad }}>{err}</div>}
      {!d.complete && <div style={{ ...card, color: '#92400e', background: '#fffbeb' }}>Amazon did not return every listing, so some may be missing here.</div>}
      {!rows.length ? <MEmpty icon="✓" title="Nothing here" hint="Change the search or the filter." /> : (
        <div style={tableBox}>
          <table className="m-cards" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['ERP product', 'ERP stock', 'Amazon listing', 'On Amazon', ''].map((h, i) => <th key={i} style={th}>{h}</th>)}</tr></thead>
            <tbody>{rows.slice(0, SHOW).map(p => {
              const l: Listing | undefined = p.linked ?? p.suggestions[0];
              return (
                <tr key={p.productId}>
                  <td style={td} data-label="ERP product"><b>{p.model}</b>{p.deleted && ' (deleted in ERP)'}<div style={hint}>{p.brand} · {p.ean}</div></td>
                  <td style={td} data-label="ERP stock" data-short="">{p.stock}</td>
                  <td style={td} data-label="Amazon listing">
                    {!l ? <span style={hint}>No likely listing found</span> : <>
                      <div>{l.asin ? <a href={amazonUrl(l.asin)} target="_blank" rel="noreferrer">{l.name}</a> : l.name}</div>
                      <div style={{ ...hint, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>SKU {l.sku} <Channel l={l} />{!p.linked && <span>Suggested: {p.suggestions[0].why}</span>}</div>
                      {p.linked?.missing && <div style={{ color: M.color.bad, fontSize: 12 }}>Not in your Amazon account any more. Link it again.</div>}
                      {l.problems[0] && <div style={{ color: M.color.bad, fontSize: 12 }}>Amazon says: {l.problems[0]}</div>}
                    </>}
                  </td>
                  <td style={td} data-label="On Amazon" data-short="">{l ? <>{l.channel === 'fba' ? 'FBA stock' : `${l.quantity ?? '—'} units`}<div style={hint}>{rs(l.price)}</div></> : '—'}</td>
                  <td style={td}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      {p.linked ? <>
                        <label style={tick}><input type="checkbox" style={tickBox} checked={p.linked.syncStock} disabled={!!busy} onChange={e => { const syncStock = e.target.checked; void act(p.productId, () => api(`/amazon/links/${p.productId}`, { method: 'PATCH', body: JSON.stringify({ syncStock }) })); }} />Update stock</label>
                        <button style={{ ...btn(), ...sm }} disabled={!!busy} onClick={() => { if (confirm(`Unlink ${p.model}? Its Amazon listing stays as it is.`)) void act(p.productId, () => api(`/amazon/links/${p.productId}`, { method: 'DELETE' })); }}>Unlink</button>
                      </> : <>
                        {l && <button style={{ ...btn(true), ...sm }} disabled={!!busy} onClick={() => doLink(p, l.sku)}>{busy === p.productId ? 'Linking…' : 'Link'}</button>}
                        <button style={{ ...btn(), ...sm }} disabled={!!busy} onClick={() => setPick(p)}>Choose…</button>
                      </>}
                    </div>
                  </td>
                </tr>);
            })}</tbody>
          </table>
        </div>)}
      {rows.length > SHOW && <div style={hint}>Showing {SHOW} of {rows.length}. Search to narrow it down.</div>}
      {pick && <Picker product={pick} listings={d.listings} onClose={() => setPick(null)} onPick={sku => doLink(pick, sku)} />}
    </>
  );
}

function Picker({ product, listings, onClose, onPick }: { product: Cand; listings: Cands['listings']; onClose: () => void; onPick: (sku: string) => void }) {
  const [term, setTerm] = useState(product.brand);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [onClose]);
  const found = listings.filter(l => !l.linked && (!term || matches(term, l.name, l.sku, l.asin)));
  return (
    <div data-sheet-open role="dialog" aria-modal="true" aria-label="Choose the Amazon listing" onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ ...card, margin: 0, width: 'min(680px, 100%)', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 8 }}>Amazon listing for {product.model}</div>
        <input autoFocus aria-label="Search listings" style={{ ...field, maxWidth: 'none', width: '100%' }} value={term} onChange={e => setTerm(e.target.value)} placeholder="Search name, SKU or ASIN" />
        <div style={{ overflow: 'auto', margin: '10px 0' }}>
          {!found.length && <div style={hint}>No unlinked listing matches.</div>}
          {found.slice(0, 60).map(l => (
            <div key={l.sku} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 0', borderBottom: `1px solid ${M.color.line}` }}>
              <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>{l.name}<div style={{ ...hint, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>SKU {l.sku} <Channel l={l} /></div></div>
              <button style={{ ...btn(true), ...sm }} onClick={() => onPick(l.sku)}>Link</button>
            </div>))}
        </div>
        <div><button style={btn()} onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

// ── Not on Amazon ───────────────────────────────────────────────────────────
function NewTab({ ready }: { ready: boolean }) {
  const [rows, setRows] = useState<NewRow[] | null>(null);
  const [err, setErr] = useState('');
  const [term, setTerm] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [res, setRes] = useState<Record<string, Check>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<NewRow[]>('/amazon/not-listed').then(setRows).catch(e => setErr(e?.message || 'Could not load')); }, []);
  const list = (rows ?? []).filter(r => !term || matches(term, r.model, r.brand, r.ean));
  const toggle = (id: string) => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else if (n.size < 20) n.add(id); return n; });
  const check = async () => {
    setBusy(true);
    try { const r = await api<Check[]>('/amazon/not-listed/check', { method: 'POST', body: JSON.stringify({ productIds: [...sel] }) }, true, SLOW); setRes(o => ({ ...o, ...Object.fromEntries(r.map(c => [c.productId, c])) })); setSel(new Set()); }
    catch (e: any) { alert(e?.message || 'Failed'); } finally { setBusy(false); }
  };
  if (err) return <div role="alert" style={{ ...card, color: M.color.bad }}>{err}</div>;
  if (!rows) return <div style={hint}>Loading…</div>;
  if (!rows.length) return <MEmpty icon="✓" title="Everything in stock is linked" hint="New stock that is not on Amazon will show here." />;
  return (
    <>
      <div style={bar}>
        <input aria-label="Search products" style={field} placeholder="Search name or EAN" value={term} onChange={e => setTerm(e.target.value)} />
        <button style={btn()} disabled={!ready} onClick={() => setSel(new Set(list.filter(r => r.barcodeOk && !res[r.productId]).slice(0, 20).map(r => r.productId)))}>Select next 20</button>
        <button style={{ ...btn(true), opacity: ready && sel.size ? 1 : .5 }} disabled={!ready || busy || !sel.size} onClick={check}>{busy ? 'Checking…' : `Check on Amazon (${sel.size})`}</button>
        <span style={hint}>{list.length} products{ready ? '' : '. Checking works once Amazon is connected.'}</span>
      </div>
      <div style={tableBox}>
        <table className="m-cards" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{['', 'ERP product', 'ERP stock', 'On Amazon'].map((h, i) => <th key={i} style={th}>{h}</th>)}</tr></thead>
          <tbody>{list.slice(0, SHOW).map(r => { const c = res[r.productId]; return (
            <tr key={r.productId}>
              <td style={{ ...td, width: 34 }}><input type="checkbox" aria-label={`Select ${r.model}`} style={tickBox} disabled={!ready || !r.barcodeOk} checked={sel.has(r.productId)} onChange={() => toggle(r.productId)} /></td>
              <td style={td} data-label="ERP product"><b>{r.model}</b><div style={hint}>{r.brand} · {r.ean}</div></td>
              <td style={td} data-label="ERP stock" data-short="">{r.stock}</td>
              <td style={td} data-label="On Amazon">{!r.barcodeOk ? <span style={hint}>Barcode is not a standard EAN, so it can't be looked up</span>
                : !c ? <span style={hint}>Not checked</span>
                : !c.matches.length ? 'No page with this EAN. A new listing is needed'
                : c.matches.map(m => <div key={m.asin}><a href={amazonUrl(m.asin)} target="_blank" rel="noreferrer">{m.name}</a> <span style={hint}>{m.asin}</span></div>)}</td>
            </tr>); })}</tbody>
        </table>
      </div>
      {list.length > SHOW && <div style={hint}>Showing {SHOW} of {list.length}. Search to narrow it down.</div>}
    </>
  );
}

// ── Stock update ────────────────────────────────────────────────────────────
function Changes({ rows }: { rows: (RunRow & { id?: string; dry?: boolean; createdAt?: string })[] }) {
  const withTime = rows.some(r => r.createdAt);
  return (
    <div style={tableBox}>
      <table className="m-cards" style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{[...(withTime ? ['When'] : []), 'Product', 'Amazon now', 'New', 'Result', 'Why'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
        <tbody>{rows.map(r => (
          <tr key={r.id ?? r.productId}>
            {withTime && <td style={{ ...td, whiteSpace: 'nowrap' }} data-label="When">{when(r.createdAt!)}<div style={hint}>{r.dry ? 'Dry run' : 'Real update'}</div></td>}
            <td style={td} data-label="Product"><b>{r.name}</b><div style={hint}>SKU {r.sku}</div></td>
            <td style={td} data-label="Amazon now" data-short="">{r.oldValue ?? '—'}</td>
            <td style={{ ...td, fontWeight: 700 }} data-label="New" data-short="">{r.newValue ?? '—'}</td>
            <td style={td} data-label="Result"><Pill s={r.status} /></td>
            <td style={{ ...td, color: M.color.muted }} data-label="Why">{r.reason}</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

function RunTab({ st, reload }: { st: Status; reload: () => void }) {
  const [res, setRes] = useState<(Run & { rows: RunRow[] }) | null>(null);
  const [busy, setBusy] = useState('');
  const [check, setCheck] = useState(false);
  const [err, setErr] = useState('');
  const go = async (dry: boolean) => {
    if (!dry && !confirm(`Send ${res?.planned ?? 0} stock changes to Amazon now?${res?.manyZeros ? '\n\nWarning: this takes many listings off sale at once.' : ''}`)) return;
    setBusy(dry ? 'dry' : 'live'); setErr('');
    try { setRes(await api('/amazon/run', { method: 'POST', body: JSON.stringify({ dry, check: dry && check, confirmZeros: !dry && !!res?.manyZeros }) }, true, SLOW)); reload(); }
    catch (e: any) { setErr(e?.message || 'Failed'); } finally { setBusy(''); }
  };
  const rows = (res?.rows ?? []).filter(r => r.status !== 'same');
  const canSend = st.liveAllowed && !!res?.dry && res.planned > 0;
  return (
    <>
      <div style={bar}>
        <button style={btn(true)} disabled={!!busy} onClick={() => go(true)}>{busy === 'dry' ? 'Working it out…' : 'Dry run'}</button>
        <label style={tick}><input type="checkbox" style={tickBox} checked={check} onChange={e => setCheck(e.target.checked)} />Also ask Amazon if it would accept the first 20</label>
        {canSend && <button style={{ ...btn(), background: '#15803d', borderColor: '#15803d', color: '#fff' }} disabled={!!busy} onClick={() => go(false)}>{busy === 'live' ? 'Sending…' : `Send ${res!.planned} changes to Amazon`}</button>}
      </div>
      <div style={{ ...hint, marginBottom: 12 }}>Amazon quantity = ERP sellable stock − units in unshipped Amazon orders − {st.settings.buffer} kept back.{!st.liveAllowed && ' Real updates are locked on the server.'}</div>
      {err && <div role="alert" style={{ ...card, color: M.color.bad }}>{err}</div>}
      {res && <>
        <div style={{ ...card, display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 13 }}>
          <b>{res.dry ? 'Dry run, nothing was sent' : 'Sent to Amazon. It can take a few minutes to show'}</b>
          <span>{res.dry ? `${res.planned} would change` : `${res.sent} sent`}</span><span>{res.same} already correct</span><span>{res.skipped} left alone</span><span style={{ color: res.failed ? M.color.bad : undefined }}>{res.failed} with a problem</span>
        </div>
        {res.manyZeros && <div style={{ ...card, color: '#92400e', background: '#fffbeb' }}>Many listings would go to 0 together. Check that ERP stock is right first.</div>}
        {rows.length ? <Changes rows={rows} /> : <MEmpty icon="✓" title="Amazon already matches the ERP" />}
      </>}
    </>
  );
}

function HistoryTab() {
  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api<LogRow[]>('/amazon/history').then(setRows).catch(e => setErr(e?.message || 'Could not load')); }, []);
  if (err) return <div role="alert" style={{ ...card, color: M.color.bad }}>{err}</div>;
  if (!rows) return <div style={hint}>Loading…</div>;
  return rows.length ? <Changes rows={rows} /> : <MEmpty icon="🕘" title="No runs yet" hint="Dry runs and updates will show here." />;
}

// ── Setup ───────────────────────────────────────────────────────────────────
function SetupTab({ st, reload }: { st: Status; reload: () => Promise<unknown> }) {
  const [busy, setBusy] = useState('');
  const [buffer, setBuffer] = useState(String(st.settings.buffer));
  const act = async (k: string, fn: () => Promise<unknown>) => { setBusy(k); try { await fn(); await reload(); } catch (e: any) { alert(e?.message || 'Failed'); } finally { setBusy(''); } };
  const steps: [boolean, string, string][] = [
    [!st.missingKeys.length, 'Amazon keys on the server', st.missingKeys.length ? `Missing on Render: ${st.missingKeys.join(', ')}` : 'All four keys are set'],
    [st.environment === 'production', 'Your real Amazon account', st.environment === 'production' ? 'Reading your amazon.in account' : 'Test mode for now. Set AMAZON_ENV to production once Amazon approves the app'],
    [st.liveAllowed, 'Real updates', st.liveAllowed ? 'Allowed. You still confirm every update' : 'Locked. Set AMAZON_ALLOW_LIVE to yes when the dry runs look right'],
  ];
  return (
    <>
      <div style={card}>
        <div style={{ fontWeight: 800, marginBottom: 8 }}>Connection</div>
        {steps.map(([done, t, d]) => (
          <div key={t} data-keep-row style={{ display: 'flex', gap: 10, padding: '8px 0', borderTop: `1px solid ${M.color.line}` }}>
            <span aria-label={done ? 'Done' : 'To do'} style={{ width: 20, flex: 'none', fontWeight: 800, color: done ? '#15803d' : M.color.muted }}>{done ? '✓' : '○'}</span>
            <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}><div style={{ fontSize: 13.5, fontWeight: 700 }}>{t}</div><div style={hint}>{d}</div></div>
          </div>))}
        <div style={{ ...bar, margin: '12px 0 0' }}>
          <button style={btn(true)} disabled={!!busy} onClick={() => act('test', () => api('/amazon/test', { method: 'POST' }, true, SLOW))}>{busy === 'test' ? 'Testing…' : 'Test connection'}</button>
          {st.lastTest && <span style={{ fontSize: 13, color: st.lastTest.ok ? '#15803d' : M.color.bad, overflowWrap: 'anywhere' }}>{st.lastTest.message} ({when(st.lastTest.at)})</span>}
        </div>
      </div>
      <div style={card}>
        <div style={{ fontWeight: 800, marginBottom: 4 }}>Units to keep back</div>
        <div style={{ ...hint, marginBottom: 10 }}>Amazon always shows this many fewer than the ERP, so the last piece is less likely to sell on Amazon and in the showroom or website together.</div>
        <div style={{ ...bar, margin: 0 }}>
          <input type="number" min={0} max={20} aria-label="Units to keep back" style={{ ...field, minWidth: 80, width: 80 }} value={buffer} onChange={e => setBuffer(e.target.value)} />
          <button style={btn()} disabled={!!busy || buffer === '' || Number(buffer) === st.settings.buffer} onClick={() => act('buffer', () => api('/amazon/settings', { method: 'PUT', body: JSON.stringify({ buffer: Number(buffer) }) }))}>Save</button>
        </div>
      </div>
    </>
  );
}

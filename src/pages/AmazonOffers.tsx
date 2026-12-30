import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useIsPhone, M, MCard, MPill, MEmpty, mInput } from '../mobile/ui';

/** Offers on Amazon prices, full payment only. Coupons and deals come with the price from Amazon's API. Bank offers are in no Amazon API:
 *  the admin can add one, and reading them from the banks' websites is an option that is off by default. */
interface BankOffer {
  id?: string; bank: string | null; cardType: string | null; offerType: string; mode: string | null; amount: number | null; percent: number | null;
  maxDiscount: number | null; minTxn: number | null; summary: string; itemId: string | null; itemName?: string | null; brands: string[]; categories: string[]; startsOn: string | null; endsOn: string;
  tiers?: { min: number; off: number }[]; status?: 'on' | 'wait'; ask?: string | null; source?: string | null; sourceUrl?: string | null;
}
interface Run { at: string; sources: { name: string; ok: boolean; offers: number; error: string | null }[] }
const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
const niceDay = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const btn = (primary = false): React.CSSProperties => ({ height: 36, padding: '0 14px', borderRadius: 9, border: `1px solid ${primary ? M.color.brand : M.color.line}`, background: primary ? M.color.brand : '#fff', color: primary ? '#fff' : M.color.ink, fontWeight: 600, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap' });
const field: React.CSSProperties = { ...mInput, height: 36, fontSize: 13, width: '100%', boxSizing: 'border-box' };
const blank: BankOffer = { bank: '', cardType: 'Credit Card', offerType: 'instant_discount', mode: null, amount: null, percent: null, maxDiscount: null, minTxn: null, summary: '', itemId: null, brands: [], categories: [], startsOn: null, endsOn: '' };

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return <label style={{ display: 'grid', gap: 3, fontSize: 11.5, color: M.color.muted, minWidth: 0 }}>{label}{children}</label>;
}
function Tick({ on, disabled, onClick, children }: { on: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button role="checkbox" aria-checked={on} disabled={disabled} onClick={onClick} style={{ display: 'flex', gap: 9, alignItems: 'flex-start', background: 'none', border: 'none', padding: 0, margin: '0 0 14px', textAlign: 'left', cursor: 'pointer', fontSize: 12.5, fontWeight: 600, lineHeight: 1.45, color: M.color.ink }}>
      <span aria-hidden style={{ flex: 'none', width: 18, height: 18, borderRadius: 5, border: `1.5px solid ${on ? M.color.brand : '#94a3b8'}`, background: on ? M.color.brand : '#fff', color: '#fff', fontSize: 12, lineHeight: '16px', textAlign: 'center', boxSizing: 'border-box' }}>{on ? '✓' : ''}</span>
      <span>{children}</span>
    </button>);
}
const words = (o: BankOffer) => [
  o.offerType === 'no_cost_emi' ? 'No Cost EMI' : o.percent || o.amount ? `${o.percent ? `${o.percent}%` : inr(o.amount!)} ${o.offerType === 'cashback' ? 'cashback' : 'off'}` : '',
  o.maxDiscount ? `up to ${inr(o.maxDiscount)}` : '', o.minTxn ? `min order ${inr(o.minTxn)}` : '', o.mode === 'EMI' ? 'EMI only' : o.mode ?? '',
  o.tiers?.length ? `${o.percent || o.amount ? 'extra ' : ''}${o.tiers.map(t => `${inr(t.off)} from ${inr(t.min)}`).join(', ')}` : ''].filter(Boolean).join(' · ');
const where = (o: BankOffer) => o.itemId ? (o.itemName ?? 'One product') : [o.brands.length ? o.brands.join(', ') : 'All brands', o.categories.length ? o.categories.join(', ') : 'all categories'].join(' · ');

/** item = opened from one product: new offers are for that product alone. */
export default function AmazonOffers({ item, onClose, onChanged }: { item?: { id: string; name: string } | null; onClose: () => void; onChanged: () => void }) {
  const isPhone = useIsPhone();
  const [all, setAll] = useState<BankOffer[] | null>(null);
  const [today, setToday] = useState('');
  const [opts, setOpts] = useState<{ brands: string[]; categories: string[] }>({ brands: [], categories: [] });
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<BankOffer[]>([]);
  const [brands, setBrands] = useState<string[]>([]);
  const [cats, setCats] = useState<string[]>([]);
  const [from, setFrom] = useState(''); const [till, setTill] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [onlyThis, setOnlyThis] = useState(!!item);
  const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false);
  const [lastRun, setLastRun] = useState<Run | null>(null);
  const [trust, setTrust] = useState(false);
  const [sites, setSites] = useState(false);
  const [fromApi, setFromApi] = useState<{ at: string; coupons?: number; deals?: number } | null>(null);
  const [byHand, setByHand] = useState(!!item);
  const [checking, setChecking] = useState(false);

  const load = () => api<{ today: string; offers: BankOffer[]; run: Run | null; trust: boolean; sites: boolean; api: { at: string; coupons?: number; deals?: number } | null }>('/price-watch/amazon-offers').then(d => { setAll(d.offers); setToday(d.today); setLastRun(d.run); setTrust(d.trust); setSites(d.sites); setFromApi(d.api); return d; }).catch(e => { setAll(a => a ?? []); setMsg(e?.message || 'Could not load the offers'); return null; });
  // A check started from here takes 2–4 minutes on GitHub: look for its result meanwhile.
  useEffect(() => {
    if (!checking) return;
    const before = lastRun?.at ?? '', began = Date.now();
    const t = setInterval(async () => {
      const d = await load();
      if (d?.run && d.run.at !== before) { setChecking(false); onChanged(); }
      else if (Date.now() - began > 8 * 60_000) { setChecking(false); setMsg('The check did not finish. The next automatic one will try again.'); }
    }, 15_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checking]);
  useEffect(() => {
    void load();
    api<{ options?: { brands: string[]; categories: string[] } }>('/price-watch/settings').then(s => s.options && setOpts(s.options)).catch(() => undefined);
  }, []);
  const run = async (f: () => Promise<void>) => { setBusy(true); setMsg(''); try { await f(); } catch (e: any) { setMsg(e?.message || 'Failed'); } finally { setBusy(false); } };
  const read = () => run(async () => {
    const got = await api<Partial<BankOffer>[]>('/price-watch/amazon-offers/read', { method: 'POST', body: JSON.stringify({ text }) });
    if (!got.length) { setMsg('No full-payment bank offer found in that text. Copy the lines that name the bank and the discount, or fill it in by hand.'); return; }
    setEditId(null); setDraft(got.map(o => ({ ...blank, ...o })));
  });
  const change = (i: number, p: Partial<BankOffer>) => setDraft(d => d.map((o, k) => (k === i ? { ...o, ...p, summary: '' } : o)));
  const reset = () => { setByHand(!!item); setDraft([]); setText(''); setEditId(null); setBrands([]); setCats([]); setFrom(''); setTill(''); };
  const save = () => run(async () => {
    const scope = onlyThis && item ? { itemId: item.id, brands: [], categories: [] } : { itemId: editId ? draft[0].itemId : null, brands, categories: cats };
    let left = draft;
    for (const o of draft) {
      await api(`/price-watch/amazon-offers${editId ? `/${editId}` : ''}`, { method: editId ? 'PUT' : 'POST', body: JSON.stringify({ ...o, ...scope, startsOn: from || null, endsOn: till }) });
      left = left.slice(1); setDraft(left);   // what is saved is not sent twice if a later one is refused
    }
    reset(); await load(); onChanged();
  });
  const answer = (list: BankOffer[], use: boolean) => run(async () => { for (const o of list) await api(`/price-watch/amazon-offers/${o.id}/answer`, { method: 'POST', body: JSON.stringify({ use }) }); await load(); onChanged(); });
  const setTrusted = (on: boolean) => run(async () => { await api('/price-watch/amazon-offers/trust', { method: 'POST', body: JSON.stringify({ on }) }); await load(); onChanged(); });
  const switchSites = (on: boolean) => run(async () => { await api('/price-watch/amazon-offers/sites', { method: 'POST', body: JSON.stringify({ on }) }); await load(); onChanged(); });
  const checkBanks = () => run(async () => {
    const d = await api<{ started: boolean }>('/price-watch/amazon-offers/check', { method: 'POST', body: '{}' });
    if (d.started) setChecking(true); else setMsg('Could not start the check now. It runs by itself 4 times a day.');
  });
  const edit = (o: BankOffer) => {
    setByHand(true);
    setEditId(o.id!); setDraft([{ ...o }]); setBrands(o.brands); setCats(o.categories); setFrom(o.startsOn ?? ''); setTill(o.endsOn < today ? '' : o.endsOn); setMsg('');
    setOnlyThis(!!item && o.itemId === item.id);
  };
  const del = (o: BankOffer) => { if (confirm(`Delete this offer?${o.source ? ' It will not be added again.' : ''}\n\n${o.bank} · ${words(o)}`)) void run(async () => { await api(`/price-watch/amazon-offers/${o.id}`, { method: 'DELETE' }); await load(); onChanged(); }); };
  const chips = (list: string[], on: string[], set: (v: string[]) => void) => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 112, overflow: 'auto' }}>
      {[...new Set([...on, ...list])].sort((a, b) => a.localeCompare(b)).map(v => { const y = on.includes(v); return <button key={v} style={{ ...btn(y), height: 28, padding: '0 10px', fontSize: 12 }} onClick={() => set(y ? on.filter(a => a !== v) : [...on, v])}>{y ? '✓ ' : ''}{v}</button>; })}
    </div>);
  const wait = (all ?? []).filter(o => o.status === 'wait'), used = (all ?? []).filter(o => o.status !== 'wait');
  const title = (o: BankOffer) => [o.bank, o.cardType].filter(Boolean).join(' · ');
  const state = (o: BankOffer) => o.endsOn < today ? <MPill tone="muted">Ended {niceDay(o.endsOn)}</MPill> : o.startsOn && o.startsOn > today ? <MPill tone="warn">From {niceDay(o.startsOn)}</MPill> : <MPill tone="good">Till {niceDay(o.endsOn)}</MPill>;

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: isPhone ? 8 : 14 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, width: 'min(780px, 100%)', maxHeight: isPhone ? '83vh' : '92vh', overflow: 'auto', padding: isPhone ? 14 : 18 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <b style={{ fontSize: 17, color: M.color.ink }}>Amazon offers</b>
          <button aria-label="Close" onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: M.color.muted }}>×</button>
        </div>
        <div style={{ fontSize: 12.5, color: M.color.muted, margin: '2px 0 10px', lineHeight: 1.5 }}>Full-payment offers only. EMI offers are left out on every store.</div>
        <div style={{ border: `1px solid ${M.color.line}`, borderRadius: 12, padding: 12, marginBottom: 12, background: '#f8fafc' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 13.5, color: M.color.ink }}>
            <b>From Amazon’s API</b>
            {fromApi?.coupons !== undefined ? <><MPill tone={fromApi.coupons ? 'good' : 'muted'}>{fromApi.coupons} with a coupon</MPill><MPill tone={fromApi.deals ? 'good' : 'muted'}>{fromApi.deals ?? 0} with a deal</MPill></> : <MPill tone="muted">Not read yet</MPill>}
          </div>
          <div style={{ fontSize: 12, color: M.color.muted, marginTop: 4, lineHeight: 1.5 }}>
            Read with every price, 6 times a day{fromApi ? `, last ${new Date(fromApi.at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}. A deal lowers the price itself; a coupon shows as “with offer”. Amazon does not give bank offers in its API.
          </div>
        </div>
        {!byHand && <button style={{ ...btn(), marginBottom: 14 }} onClick={() => setByHand(true)}>+ Add a bank offer by hand</button>}
        {!!wait.length && !draft.length && (
          <div style={{ border: '1px solid #fde68a', background: '#fffbeb', borderRadius: 12, padding: isPhone ? 10 : 12, marginBottom: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
              <b style={{ fontSize: 13.5, color: M.color.ink }}>Waiting for your OK ({wait.length})</b>
              {wait.length > 1 && <button style={{ ...btn(), height: 30, fontSize: 12 }} disabled={busy} onClick={() => { if (confirm(`Use all ${wait.length} offers?`)) void answer(wait, true); }}>✓ Use all {wait.length}</button>}
            </div>
            <div style={{ fontSize: 12, color: M.color.muted, marginBottom: 8 }}>You are asked once: the same offer next month is used without asking.</div>
            <div style={{ display: 'grid', gap: 8 }}>
              {wait.map(o => (
                <div key={o.id} style={{ background: '#fff', border: `1px solid ${M.color.line}`, borderRadius: 10, padding: 10, display: 'flex', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'center' }}>
                  <div style={{ flex: '1 1 280px', minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5, color: M.color.ink }}>{title(o)}</div>
                    <div style={{ fontSize: 12.5, color: M.color.good, fontWeight: 600 }}>{words(o)}</div>
                    <div style={{ fontSize: 11.5, color: M.color.warn }}>{(o.ask ?? '').replace(/^./, c => c.toUpperCase())}{o.sourceUrl && <> · <a href={o.sourceUrl} target="_blank" rel="noreferrer" style={{ color: M.color.brand, fontWeight: 600 }}>Open page ↗</a></>}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button style={{ ...btn(true), height: 32, padding: '0 12px', fontSize: 12 }} disabled={busy} onClick={() => answer([o], true)}>✓ Use</button>
                    <button style={{ ...btn(), height: 32, padding: '0 10px', fontSize: 12 }} disabled={busy} onClick={() => edit(o)}>Change</button>
                    <button style={{ ...btn(), height: 32, padding: '0 10px', fontSize: 12, color: M.color.bad }} disabled={busy} onClick={() => answer([o], false)}>✕ No</button>
                  </div>
                </div>))}
            </div>
          </div>)}

        {byHand && !draft.length && <>
          <textarea value={text} onChange={e => setText(e.target.value)} rows={4} placeholder={'Paste the offer text from Amazon, for example:\n10% instant discount up to ₹1,250 on SBI Credit Card. Minimum purchase value ₹5,000'}
            style={{ ...mInput, width: '100%', boxSizing: 'border-box', height: 'auto', minHeight: 88, padding: 10, fontSize: 13, resize: 'vertical' }} />
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button style={{ ...btn(true), opacity: text.trim() && !busy ? 1 : 0.5 }} disabled={!text.trim() || busy} onClick={read}>Read offers</button>
            <button style={btn()} onClick={() => { setEditId(null); setDraft([{ ...blank }]); setMsg(''); }}>Fill in by hand</button>
          </div>
        </>}

        {!!draft.length && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, color: M.color.ink }}>{editId ? 'Change this offer' : `Check ${draft.length === 1 ? 'the offer' : `these ${draft.length} offers`}, then save`}</div>
            {draft.map((o, i) => (
              <div key={i} style={{ border: `1px solid ${M.color.line}`, borderRadius: 10, padding: 10 }}>
                <div style={{ display: 'grid', gridTemplateColumns: isPhone ? 'repeat(2, minmax(0,1fr))' : 'repeat(4, minmax(0,1fr))', gap: 8 }}>
                  <F label="Bank"><input style={field} value={o.bank ?? ''} onChange={e => change(i, { bank: e.target.value })} /></F>
                  <F label="Card"><select style={field} value={o.cardType ?? ''} onChange={e => change(i, { cardType: e.target.value || null })}>
                    {['', 'Credit Card', 'Debit Card', 'Credit & Debit', 'UPI'].map(v => <option key={v} value={v}>{v || 'Any'}</option>)}</select></F>
                  <F label="Type"><select style={field} value={o.offerType} onChange={e => change(i, { offerType: e.target.value })}>
                    <option value="instant_discount">Instant discount</option><option value="cashback">Cashback</option></select></F>
                  <F label="Payment"><select style={field} value={o.mode ?? ''} onChange={e => change(i, { mode: e.target.value || null })}>
                    {['', 'Full swipe', 'EMI & Full swipe'].map(v => <option key={v} value={v}>{v || 'Any'}</option>)}</select></F>
                  {([['percent', 'Discount %'], ['amount', 'or flat ₹'], ['maxDiscount', 'Up to ₹'], ['minTxn', 'Minimum order ₹']] as const).map(([k, l]) => (
                    <F key={k} label={l}><input style={field} type="number" inputMode="decimal" min={0} value={o[k] ?? ''} onChange={e => change(i, { [k]: e.target.value ? Number(e.target.value) : null })} /></F>))}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, marginTop: 8, fontSize: 12, color: M.color.muted }}>
                  <span>{o.summary}</span>
                  {!editId && <button onClick={() => setDraft(d => d.filter((_, k) => k !== i))} style={{ background: 'none', border: 'none', padding: 0, color: M.color.bad, fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>Leave out</button>}
                </div>
              </div>
            ))}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 8, maxWidth: 380 }}>
              <F label="First day (optional)"><input type="date" style={field} value={from} onChange={e => setFrom(e.target.value)} /></F>
              <F label="Last day"><input type="date" style={field} min={today} value={till} onChange={e => setTill(e.target.value)} /></F>
            </div>
            {item && <Tick on={onlyThis} onClick={() => setOnlyThis(v => !v)}>Only for {item.name}</Tick>}
            {!(onlyThis && item) && !(editId && draft[0].itemId) && <>
              <div><div style={{ fontSize: 12.5, marginBottom: 5 }}><b>Brands</b> <span style={{ color: M.color.faint }}>(none picked = all)</span></div>{chips(opts.brands, brands, setBrands)}</div>
              <div><div style={{ fontSize: 12.5, marginBottom: 5 }}><b>Categories</b> <span style={{ color: M.color.faint }}>(none picked = all)</span></div>{chips(opts.categories, cats, setCats)}</div>
            </>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button style={{ ...btn(true), opacity: till && !busy ? 1 : 0.5 }} disabled={!till || busy} onClick={save}>{busy ? 'Saving…' : till ? 'Save' : 'Set the last day to save'}</button>
              <button style={btn()} onClick={() => { reset(); setMsg(''); }}>Cancel</button>
            </div>
          </div>
        )}
        {msg && <div role="alert" style={{ marginTop: 10, padding: '8px 12px', borderRadius: 9, background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: 12.5 }}>{msg}</div>}

        <div style={{ fontWeight: 700, fontSize: 13.5, color: M.color.ink, margin: '18px 0 8px' }}>Bank offers in use ({used.filter(o => o.endsOn >= today).length})</div>
        {!all ? <MEmpty icon="⏳" title="Loading…" /> : !used.length ? <div style={{ fontSize: 13, color: M.color.muted }}>None now.</div> : (
          <div style={{ display: 'grid', gap: 8 }}>
            {used.map(o => (
              <MCard key={o.id} style={{ padding: 11, opacity: o.endsOn < today ? 0.7 : 1 }}>
                <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'center' }}>
                  <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5, color: M.color.ink }}>{title(o)}</div>
                    <div style={{ fontSize: 12.5, color: M.color.good, fontWeight: 600 }}>{words(o)}</div>
                    <div style={{ fontSize: 11.5, color: M.color.muted }}>{where(o)} · {o.source ? <>from {o.sourceUrl ? <a href={o.sourceUrl} target="_blank" rel="noreferrer" style={{ color: M.color.brand, fontWeight: 600 }}>{o.source} ↗</a> : o.source}</> : 'added by hand'}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {state(o)}
                    <button style={{ ...btn(), height: 30, padding: '0 10px', fontSize: 12 }} onClick={() => edit(o)}>{o.endsOn < today ? 'Renew' : 'Change'}</button>
                    <button style={{ ...btn(), height: 30, padding: '0 10px', fontSize: 12, color: M.color.bad }} onClick={() => del(o)}>Delete</button>
                  </div>
                </div>
              </MCard>
            ))}
          </div>)}

        <div style={{ borderTop: `1px solid ${M.color.line}`, marginTop: 18, paddingTop: 14, display: 'grid', gap: 12 }}>
          <Tick on={sites} disabled={busy} onClick={() => switchSites(!sites)}>
            Also read bank offers from bank websites <span style={{ color: M.color.muted, fontWeight: 400 }}>{sites ? '(on)' : '(off: only Amazon’s API and your own entries are used)'}</span>
          </Tick>
          {sites && <>
        <Tick on={trust} disabled={busy} onClick={() => setTrusted(!trust)}>
          Use offers from SaveMoneyIndia without asking me <span style={{ color: M.color.muted, fontWeight: 400 }}>(a deals website; it covers HDFC and other banks whose own sites cannot be read)</span>
        </Tick>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
              <button style={{ ...btn(true), opacity: checking || busy ? 0.6 : 1 }} disabled={checking || busy} onClick={checkBanks}>{checking ? '⟳ Checking banks… (about 5 min)' : '⟳ Check banks now'}</button>
              <span style={{ fontSize: 12, color: M.color.muted }}>{lastRun ? <>Last checked <b>{new Date(lastRun.at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</b></> : 'Not checked yet'}</span>
            </div>
            {lastRun && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {lastRun.sources.map(x => <span key={x.name} title={x.error ?? undefined}><MPill tone={!x.ok ? 'bad' : x.offers ? 'good' : 'muted'}>{x.ok ? (x.offers ? '✓' : '–') : '✕'} {x.name}{x.ok ? ` ${x.offers}` : ' not read'}</MPill></span>)}
            </div>}
          </>}
        </div>
      </div>
    </div>
  );
}

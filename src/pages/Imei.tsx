import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { saveFile, canvasToBlob } from '../native/download';
import { useIsPhone, M, MCard, MPill, MEmpty, MSheet, MSheetOption } from '../mobile/ui';
import { api, getAccessToken } from '../api/client';
import { canScan, scanOnce, buzz } from '../native/scanner';
import { brandsOf, categoriesOf, type BrandCategoryPair } from '../lib/brandCategory';

// Pulls in the xlsx library — kept out of the main IMEI Tracker chunk since
// most visits never open this modal.
const ImeiBulkUpload = lazy(() => import('./ImeiBulkUpload').then(m => ({ default: m.ImeiBulkUpload })));

interface ImeiUnit {
  id:string; imei1:string; imei2?:string; serialNo?:string|null; status:string; imeiType:string;
  swiped:boolean; swipedAt?:string;
  activated:boolean; activatedAt?:string;
  product?:{ ean:string; model:string; brand:string; };
  warehouse?:{ name:string; };
  supplier?:{ name:string; };
  createdAt:string; updatedAt:string;
}
interface Page { items:ImeiUnit[]; total:number; page:number; totalPages:number; }

const STATUS_META: Record<string,{bg:string;color:string;dot:string}> = {
  IN_STOCK:  {bg:'#dcfce7',color:'#15803d',dot:'#16a34a'},
  SOLD:      {bg:'#fee2e2',color:'#dc2626',dot:'#dc2626'},
  RETURNED:  {bg:'#fef9c3',color:'#854d0e',dot:'#ca8a04'},
  OPEN_BOX:  {bg:'#dbeafe',color:'#1d4ed8',dot:'#2563eb'},
  SERVICE:   {bg:'#ede9fe',color:'#6d28d9',dot:'#7c3aed'},
  DAMAGED:   {bg:'#fee2e2',color:'#9f1239',dot:'#be123c'},
  LOST:      {bg:'#f1f5f9',color:'#475569',dot:'#64748b'},
};
const TYPE_META: Record<string,{label:string;bg:string;color:string}> = {
  NIL:         {label:'Standard',  bg:'#f1f5f9',color:'#475569'},
  OPEN_BOX:    {label:'Open Box',  bg:'#dbeafe',color:'#1d4ed8'},
  DEMO:        {label:'Demo',      bg:'#fef9c3',color:'#854d0e'},
  SECOND_IMEI: {label:'2nd IMEI', bg:'#ede9fe',color:'#6d28d9'},
};
// Dates are stored anchored at UTC noon, so render them in UTC — this keeps the
// calendar day identical to what was entered, on any device in any timezone.
const fmt     = (s:string) => new Date(s).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'});
const fmtTime = (s:string) => new Date(s).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'});

// ── Filter Pill ────────────────────────────────────────────────────────────────
function FilterPill({
  label, value, options, onChange, icon,
}:{
  label:string;
  value:string;
  options:[string,string][];
  onChange:(v:string)=>void;
  icon:React.ReactNode;
}){
  const [open,setOpen]=useState(false);
  const ref=useRef<HTMLDivElement>(null);
  const phone=useIsPhone();
  useEffect(()=>{
    // On a phone the options live in a sheet outside this element, so an
    // outside-click here would close it before the tap on an option lands.
    if(phone) return;
    const fn=(e:MouseEvent)=>{if(ref.current&&!ref.current.contains(e.target as Node))setOpen(false);};
    document.addEventListener('mousedown',fn);
    return()=>document.removeEventListener('mousedown',fn);
  },[phone]);

  const active = value!=='';
  const displayLabel = value ? options.find(([v])=>v===value)?.[1] || label : label;

  return(
    <div ref={ref} style={{position:'relative'}}>
      <button onClick={()=>setOpen(o=>!o)} style={{
        display:'flex',alignItems:'center',gap:6,
        height:34,padding:'0 12px',
        border:`1.5px solid ${active?'#2563eb':'#e2e8f0'}`,
        borderRadius:20,
        background:active?'#eff6ff':'#fff',
        color:active?'#1d4ed8':'#64748b',
        fontSize:12,fontWeight:active?700:500,
        cursor:'pointer',whiteSpace:'nowrap',
        transition:'all .15s',
      }}>
        <span style={{color:active?'#2563eb':'#94a3b8',display:'flex',alignItems:'center'}}>{icon}</span>
        <span>{displayLabel}</span>
        {active && (
          <span onClick={e=>{e.stopPropagation();onChange('');}} style={{
            marginLeft:2,width:14,height:14,borderRadius:'50%',
            background:'#bfdbfe',color:'#1d4ed8',
            display:'flex',alignItems:'center',justifyContent:'center',
            fontSize:9,fontWeight:800,lineHeight:1,
          }}>✕</span>
        )}
        {!active && <span style={{fontSize:9,color:'#94a3b8',marginLeft:2}}>▼</span>}
      </button>
      {open && phone && (
        <MSheet title={label} onClose={()=>setOpen(false)}>
          {options.map(([v,l])=>(
            <MSheetOption key={v} label={l.replace(/^● /,'')} selected={value===v} onClick={()=>{onChange(v);setOpen(false);}}/>
          ))}
        </MSheet>
      )}
      {open && !phone && (
        <div style={{
          position:'absolute',top:'calc(100% + 6px)',left:0,zIndex:300,
          background:'#fff',border:'1px solid #e2e8f0',borderRadius:10,
          boxShadow:'0 8px 24px rgba(0,0,0,.1)',minWidth:170,
          // A long list (Brand, and now Category) ran off the bottom of the
          // screen with no way to reach the rest — capped and made scrollable.
          maxHeight:320,overflowY:'auto',overscrollBehavior:'contain',
        }}>
          {options.map(([v,l])=>(
            <button key={v} onClick={()=>{onChange(v);setOpen(false);}} style={{
              display:'flex',alignItems:'center',gap:8,
              width:'100%',padding:'9px 14px',border:'none',textAlign:'left',
              background:value===v?'#eff6ff':'#fff',
              color:value===v?'#1d4ed8':'#374151',
              fontSize:12,fontWeight:value===v?700:400,cursor:'pointer',
              borderBottom:'1px solid #f8fafc',
            }}>
              {value===v && <span style={{color:'#2563eb',fontSize:10}}>✓</span>}
              {value!==v && <span style={{width:10,display:'inline-block'}}/>}
              {l}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}


/**
 * One swipe/activation control as a full-width row.
 *
 * On desktop these are a toggle in one column and a date in another; on a
 * phone that split is unusable, so the state, the date and the edit affordance
 * sit together on a single tappable line.
 */
function ToggleRow({ label, colour, on, at, busy, onToggle, onEditDate }:{
  label:string; colour:string; on:boolean; at?:string; busy:boolean;
  onToggle:()=>void; onEditDate:()=>void;
}){
  const fmtDay=(s?:string)=>s?new Date(s).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}):'';
  return (
    <div style={{display:'flex',alignItems:'center',gap:10}}>
      <button onClick={onToggle} disabled={busy} aria-label={label}
        style={{width:46,height:26,borderRadius:13,border:'none',flexShrink:0,
                background:on?colour:'#e2e8f0',position:'relative',cursor:busy?'wait':'pointer'}}>
        <span style={{position:'absolute',top:3,left:on?23:3,width:20,height:20,borderRadius:'50%',
                      background:'#fff',transition:'left .18s',display:'block'}}/>
      </button>
      <div style={{flex:1,minWidth:0}}>
        <div style={{fontSize:13,fontWeight:700,color:on?colour:'#64748b'}}>{label}</div>
        {on&&at&&(
          <button onClick={onEditDate}
            style={{border:'none',background:'none',padding:0,fontSize:11.5,color:'#64748b',minHeight:0,
                    textDecoration:'underline dotted',cursor:'pointer',whiteSpace:'nowrap'}}>
            {fmtDay(at)} ✎
          </button>
        )}
      </div>
    </div>
  );
}

export function Imei() {
  const [data,setData]         = useState<Page|null>(null);
  const [loading,setLoading]   = useState(true);
  const [search,setSearch]     = useState('');
  const [status,setStatus]     = useState('');
  const [imeiType,setImeiType] = useState('');
  const [swiped,setSwiped]     = useState('');
  const [activated,setActivated] = useState('');
  const [brand,setBrand]       = useState('');
  const [categoryId,setCategoryId] = useState('');
  const [allCategories,setAllCategories] = useState<{id:string;name:string}[]>([]);
  const [page,setPage]         = useState(1);
  const [exporting,setExporting] = useState(false);
  const [restoring,setRestoring] = useState(false);
  const isPhone = useIsPhone();
  const [allBrands,setAllBrands] = useState<string[]>([]);
  const [pairs,setPairs] = useState<BrandCategoryPair[]|null>(null);
  const [showBulk,setShowBulk]   = useState(false);
  const [updatingId,setUpdatingId] = useState<string|null>(null);
  // Date picker for swiped/activated: { id, field: 'swiped'|'activated', date }
  const [datePicker,setDatePicker] = useState<{id:string;field:'swiped'|'activated';date:string}|null>(null);
  const debRef = useRef<ReturnType<typeof setTimeout>>();
  const today = new Date().toISOString().slice(0,10);

  const load = useCallback(async(
    q=search, s=status, t=imeiType, sw=swiped, act=activated, pg=page, br=brand, cat=categoryId
  )=>{
    setLoading(true);
    try{
      const params=new URLSearchParams({page:String(pg),limit:'50'});
      if(q)   params.set('search',q);
      if(s)   params.set('status',s);
      if(t)   params.set('imeiType',t);
      if(sw)  params.set('swiped',sw);
      if(act) params.set('activated',act);
      if(br)  params.set('brand',br);
      if(cat) params.set('categoryId',cat);
      const d=await api<Page>(`/imei?${params}`);
      setData(d);
    }catch{}
    finally{setLoading(false);}
  },[search,status,imeiType,swiped,activated,page,brand,categoryId]);

  useEffect(()=>{load();},[load]);

  // Brands are fetched once from the tracker itself: the full Product Master
  // list includes dozens of brands with no tracked units, and deriving them
  // from the visible page would collapse the dropdown as soon as a filter is
  // applied. This gives exactly the brands that have IMEIs or serials.
  useEffect(()=>{
    (async()=>{
      try{
        const bs=await api<any[]>('/imei/brands');
        setAllBrands(bs.map((b:any)=>typeof b==='string'?b:b.name).filter(Boolean));
      }catch{ /* fall back to brands seen in the current page */ }
    })();
    (async()=>{
      try{
        const cs=await api<{id:string;name:string}[]>('/products/categories');
        setAllCategories(cs);
      }catch{ /* category filter simply won't offer options if this fails */ }
    })();
    (async()=>{
      try{ setPairs(await api<BrandCategoryPair[]>('/imei/brand-categories')); }
      catch{ /* without the pairs both filters list everything */ }
    })();
  },[]);

  // ── Camera scan into search ────────────────────────────────────────────
  // Box labels carry the EAN, IMEI 1/2 and serial as separate barcodes; the
  // operator points at whichever one they have. QR codes on some phone boxes
  // pack several values into one string, so pull the first 15-digit run out
  // as the IMEI; anything else is searched exactly as read.
  const [scanning,setScanning] = useState(false);
  const cleanScan=(raw:string)=>{
    const v=raw.trim();
    if(/^[A-Za-z0-9\-\/._]+$/.test(v)) return v;
    const imei=v.match(/(?<!\d)\d{15}(?!\d)/);
    if(imei) return imei[0];
    return v.split(/[\s,;|]+/).find(Boolean) ?? v;
  };
  const scanToSearch=async()=>{
    if(scanning) return;
    setScanning(true);
    try{
      const hit=await scanOnce();
      if(!hit?.value) return;               // operator backed out
      const code=cleanScan(hit.value);
      clearTimeout(debRef.current);
      setSearch(code);setPage(1);           // load() re-runs via its effect
    }catch(e:any){
      await buzz('error');
      alert(e?.message ?? 'Could not open the camera.');
    }finally{ setScanning(false); }
  };

  const onSearch=(v:string)=>{
    setSearch(v);setPage(1);
    clearTimeout(debRef.current);
    debRef.current=setTimeout(()=>load(v,status,imeiType,swiped,activated,1),350);
  };

  const onFilterChange=(key:'status'|'imeiType'|'swiped'|'activated'|'brand'|'category',val:string)=>{
    const ns  = key==='status'    ? val : status;
    const nt  = key==='imeiType'  ? val : imeiType;
    const nsw = key==='swiped'    ? val : swiped;
    const nact= key==='activated' ? val : activated;
    const nbr = key==='brand'     ? val : brand;
    const ncat= key==='category'  ? val : categoryId;
    if(key==='status')    setStatus(val);
    if(key==='imeiType')  setImeiType(val);
    if(key==='swiped')    setSwiped(val);
    if(key==='activated') setActivated(val);
    if(key==='brand')     setBrand(val);
    if(key==='category')  setCategoryId(val);
    setPage(1);
    load(search,ns,nt,nsw,nact,1,nbr,ncat);
  };

  const clearAll=()=>{
    setSearch('');setStatus('');setImeiType('');setSwiped('');setActivated('');setBrand('');setCategoryId('');setPage(1);
    load('','','','','',1,'','');
  };

  // When toggle is OFF → turn ON with today's date directly (no popup)
  // When toggle is ON → turn OFF immediately
  const handleSwipedClick=(id:string,cur:boolean)=>{
    if(cur){
      commitSwiped(id,false,null);
    } else {
      commitSwiped(id,true,today);
    }
  };

  const handleActivatedClick=(id:string,cur:boolean)=>{
    if(cur){
      commitActivated(id,false,null);
    } else {
      commitActivated(id,true,today);
    }
  };

  const commitSwiped=async(id:string,newSwiped:boolean,dateStr:string|null)=>{
    setUpdatingId(id);
    const isoDate = newSwiped && dateStr ? `${dateStr}T12:00:00.000Z` : null;
    setData(d=>d?{...d,items:d.items.map(i=>i.id===id?{...i,swiped:newSwiped,swipedAt:isoDate??undefined}:i)}:d);
    try{
      const body:any={swiped:newSwiped};
      if(newSwiped&&dateStr) body.swipedAt=isoDate;
      const res=await api<{id:string;swiped:boolean;swipedAt:string|null}>(`/imei/${id}/swiped`,{method:'PATCH',body:JSON.stringify(body)});
      setData(d=>d?{...d,items:d.items.map(i=>i.id===id?{...i,swiped:res.swiped,swipedAt:res.swipedAt??undefined}:i)}:d);
    }catch(e:any){
      setData(d=>d?{...d,items:d.items.map(i=>i.id===id?{...i,swiped:!newSwiped}:i)}:d);
      alert(e.message);
    }
    finally{setUpdatingId(null);}
  };

  const commitActivated=async(id:string,newVal:boolean,dateStr:string|null)=>{
    setUpdatingId(id);
    const isoDate = newVal && dateStr ? `${dateStr}T12:00:00.000Z` : null;
    setData(d=>d?{...d,items:d.items.map(i=>i.id===id?{...i,activated:newVal,activatedAt:isoDate??undefined}:i)}:d);
    try{
      const body:any={activated:newVal};
      if(newVal&&dateStr) body.activatedAt=isoDate;
      const res=await api<{id:string;activated:boolean;activatedAt:string|null}>(`/imei/${id}/activated`,{method:'PATCH',body:JSON.stringify(body)});
      setData(d=>d?{...d,items:d.items.map(i=>i.id===id?{...i,activated:res.activated,activatedAt:res.activatedAt??undefined}:i)}:d);
    }catch(e:any){
      setData(d=>d?{...d,items:d.items.map(i=>i.id===id?{...i,activated:!newVal}:i)}:d);
      alert(e.message);
    }
    finally{setUpdatingId(null);}
  };

  const changeStatus=async(id:string,imei1:string,ns:string)=>{
    setUpdatingId(id);
    try{
      await api(`/imei/${encodeURIComponent(imei1)}/status`,{method:'PATCH',body:JSON.stringify({status:ns})});
      // Back to IN STOCK makes a demo / open-box unit a regular (sellable) unit again.
      // Demo keeps the unit in stock and sets its type to DEMO (a unit already at status
      // DEMO from before is left as it was).
      setData(d=>d?{...d,items:d.items.map(i=>{
        if(i.id!==id)return i;
        if(ns==='DEMO')return i.status==='DEMO'?i:{...i,status:'IN_STOCK',imeiType:'DEMO'};
        return {...i,status:ns,imeiType:ns==='IN_STOCK'&&(i.imeiType==='DEMO'||i.imeiType==='OPEN_BOX')?'NIL':i.imeiType};
      })}:d);
    }catch(e:any){alert(e.message);}
    finally{setUpdatingId(null);}
  };

  // Recover swipe/activation history that an entry edit wiped.
  // Runs a dry pass first and reports what it found, so nothing is written
  // until the numbers have been seen and confirmed.
  const restoreActivations=async()=>{
    setRestoring(true);
    try{
      const preview=await api<{candidates:number;liveMatched:number;restored:number;sample:any[]}>(
        '/imei/restore-activations',{method:'POST',body:JSON.stringify({dryRun:true})});

      let deletedCount=0;
      try{
        const dp=await api<{restorable:number}>('/imei/restore-deleted',
          {method:'POST',body:JSON.stringify({dryRun:true})});
        deletedCount=dp.restorable||0;
      }catch{ /* preview only */ }

      if(!preview.restored&&!deletedCount){
        alert(`Nothing to restore.\n\nFound ${preview.candidates} archived record(s), but nothing is missing on the current units.`);
        return;
      }

      if(!preview.restored&&deletedCount){
        if(!confirm(`Bring back ${deletedCount} unit(s) that a deleted Stock Out removed from the tracker?\n\nThey will return as IN STOCK.`))return;
        const back=await api<{restored:number;skippedNoEntry?:number}>('/imei/restore-deleted',
          {method:'POST',body:JSON.stringify({dryRun:false})});
        alert(
          `✓ Brought back ${back.restored} unit(s).`+
          (back.skippedNoEntry
            ? `\n\n${back.skippedNoEntry} unit(s) were left alone because their Stock In entry no longer exists — `+
              `restoring those would add stock with nothing behind it.`
            : '')
        );
        load(search,status,imeiType,swiped,activated,page,brand);
        return;
      }

      const lines=preview.sample.slice(0,10).map((x:any)=>{
        const bits=[];
        if(x.activated) bits.push(`Activated ${x.activatedAt?new Date(x.activatedAt).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}):''}`);
        if(x.swiped) bits.push(`Swiped ${x.swipedAt?new Date(x.swipedAt).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}):''}`);
        return `  ${x.imei} — ${bits.join(' · ')}`;
      }).join('\n');

      const goAhead=confirm(
        `Restore ${preview.restored} unit(s)?\n\n`+
        `Examples:\n${lines}${preview.restored>10?`\n  …and ${preview.restored-10} more`:''}\n\n`+
        `Only blank flags are filled in — anything you have set since stays as it is.`);
      if(!goAhead) return;

      const done=await api<{restored:number}>('/imei/restore-activations',
        {method:'POST',body:JSON.stringify({dryRun:false})});

      // Units erased by a deleted Stock Out are a separate kind of loss; sweep
      // them up in the same action rather than making it a second button.
      let broughtBack=0;
      try{
        const back=await api<{restored:number}>('/imei/restore-deleted',
          {method:'POST',body:JSON.stringify({dryRun:false})});
        broughtBack=back.restored||0;
      }catch{ /* activations were still restored; don't fail the whole action */ }

      alert(`✓ Restored ${done.restored} activation(s)`+
        (broughtBack?`\n✓ Brought back ${broughtBack} unit(s) removed by a deleted Stock Out`:''));
      load(search,status,imeiType,swiped,activated,page,brand);
    }catch(e:any){
      alert(`Could not restore\n\n${e.message}`);
    }finally{ setRestoring(false); }
  };

  const exportXlsx=async()=>{
    setExporting(true);
    try{
      const base=(import.meta.env.VITE_API_URL as string)??'https://inventory-erp-backend-iplr.onrender.com/api/v1';
      const resp=await fetch(`${base}/reports/imei_filtered`,{
        method:'POST',
        headers:{'Content-Type':'application/json','Authorization':`Bearer ${getAccessToken()}`},
        body:JSON.stringify({search:search||undefined,status:status||undefined,imeiType:imeiType||undefined,swiped:swiped||undefined,activated:activated||undefined,brand:brand||undefined,categoryId:categoryId||undefined}),
      });
      if(!resp.ok)throw new Error('Export failed');
      const blob=await resp.blob();
      // saveFile already imported statically
      await saveFile(`IMEI_Export_${new Date().toISOString().slice(0,10)}.xlsx`,blob,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    }catch(e:any){alert(e.message);}
    finally{setExporting(false);}
  };

  const items = data?.items||[];
  const total = data?.total||0;
  const hasFilters = !!(search||status||imeiType||swiped||activated||brand||categoryId);
  // Derive unique brands from loaded items for the filter dropdown
  const brandSource = allBrands.length
    ? allBrands
    : Array.from(new Set(items.map(i=>i.product?.brand||'').filter(Boolean))).sort();
  // Brand and Category are linked: picking one leaves only its related entries in the other.
  // The value already picked always stays listed.
  const brandOk = brandsOf(pairs, categoryId?[categoryId]:[]);
  const catOk   = categoriesOf(pairs, brand?[brand]:[]);
  const brandOptions:[string,string][] = [['','All Brands'],...brandSource.filter(b=>b===brand||brandOk(b)).map(b=>[b,b] as [string,string])];
  const categoryOptions:[string,string][] = [['','All Categories'],...allCategories.filter(c=>c.id===categoryId||catOk(c.id)).map(c=>[c.id,c.name] as [string,string])];

  // Icons
  const IcoStatus    = <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><circle cx="12" cy="12" r="10"/><path d="M12 8v4l3 3"/></svg>;
  const IcoType      = <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>;
  const IcoSwiped    = <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>;
  const IcoActivated = <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>;
  const IcoBrand     = <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>;

  const thS:React.CSSProperties = {
    padding:'10px 14px',textAlign:'left',fontSize:10,fontWeight:700,
    color:'#64748b',textTransform:'uppercase',letterSpacing:'.07em',
    borderBottom:'2px solid #e2e8f0',whiteSpace:'nowrap',background:'#fff',
    position:'sticky',top:0,zIndex:1,
  };

  return (
    <div className="page-root" style={{display:'flex',flexDirection:'column',height:'100vh',background:'#f8fafc',overflow:'hidden'}}>

      {/* ── Header ── */}
      <div className="page-head" style={{padding:'12px 20px',borderBottom:'1px solid #e2e8f0',background:'#fff',flexShrink:0}}>

        {/* Title row — actions scroll sideways on a phone instead of wrapping into a wall of buttons */}
        <div className={isPhone?'chip-row':undefined} data-keep-row style={{display:'flex',alignItems:'center',gap:12,marginBottom:10}}>
          <div>
            {!isPhone&&<div style={{fontSize:17,fontWeight:800,color:'#0f172a',letterSpacing:'-.3px'}}>IMEI Tracker</div>}
            <div style={{fontSize:11,color:'#94a3b8',marginTop:1}}>
              {loading ? 'Loading…' : `${total.toLocaleString('en-IN')} records`}
              {hasFilters && <span style={{marginLeft:6,color:'#2563eb',fontWeight:600}}>· filtered</span>}
            </div>
          </div>
          <div style={{flex:1}}/>
          <button onClick={exportXlsx} disabled={exporting} style={{
            height:32,padding:'0 14px',border:'1px solid #d0d5dd',borderRadius:7,
            background:'#fff',fontSize:12,fontWeight:600,color:'#374151',
            cursor:exporting?'not-allowed':'pointer',display:'flex',alignItems:'center',gap:6,
          }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            {exporting?'Exporting…':'Download XLSX'}
          </button>
          <button onClick={restoreActivations} disabled={restoring}
            title="Recover swipe/activation dates lost when a stock-in entry was edited"
            style={{
            height:32,padding:'0 14px',border:'1px solid #fde68a',borderRadius:7,
            background:'#fffbeb',fontSize:12,fontWeight:600,color:'#92400e',
            cursor:restoring?'wait':'pointer',display:'flex',alignItems:'center',gap:6,
            opacity:restoring?0.6:1,
          }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M3 12a9 9 0 1 0 3-6.7"/><polyline points="3 3 3 9 9 9"/>
            </svg>
            {restoring?'Checking…':'Restore Activations'}
          </button>
          <button onClick={()=>setShowBulk(true)} style={{
            height:32,padding:'0 14px',border:'1.5px solid #c7d2fe',borderRadius:7,
            background:'#eff6ff',fontSize:12,fontWeight:700,color:'#4338ca',
            cursor:'pointer',display:'flex',alignItems:'center',gap:6,
          }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
            </svg>
            Bulk Swipe / Activate
          </button>
        </div>

        {/* Search bar */}
        <div style={{position:'relative',marginBottom:10}}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2"
            style={{position:'absolute',left:11,top:'50%',transform:'translateY(-50%)',pointerEvents:'none'}}>
            <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <input value={search} onChange={e=>onSearch(e.target.value)}
            placeholder={canScan()?"Scan or search IMEI, EAN, serial…":"Search IMEI, EAN, serial no., product name, brand…"}
            inputMode="search" enterKeyHint="search"
            style={{
              width:'100%',height:isPhone?44:36,paddingLeft:34,
              paddingRight:(search?32:10)+(canScan()?44:0),
              border:'1.5px solid #e2e8f0',borderRadius:8,fontSize:13,outline:'none',
              background:'#fff',boxSizing:'border-box',color:'#0f172a',
            }}
            onFocus={e=>(e.target as HTMLInputElement).style.borderColor='#2563eb'}
            onBlur={e=>(e.target as HTMLInputElement).style.borderColor='#e2e8f0'}
          />
          {search && (
            <button onClick={()=>onSearch('')} aria-label="Clear search" style={{
              position:'absolute',right:canScan()?54:10,top:'50%',transform:'translateY(-50%)',
              width:18,height:18,borderRadius:'50%',border:'none',background:'#e2e8f0',
              color:'#64748b',fontSize:11,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',
            }}>✕</button>
          )}
          {canScan() && (
            <button onClick={scanToSearch} disabled={scanning} aria-label="Scan barcode to search"
              style={{
                position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',
                width:40,height:isPhone?36:30,borderRadius:6,border:'none',
                background:scanning?'#94a3b8':'#2563eb',color:'#fff',cursor:scanning?'wait':'pointer',
                display:'flex',alignItems:'center',justifyContent:'center',
              }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/>
                <path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>
              </svg>
            </button>
          )}
        </div>

        {/* Filter pills row — one sideways-scrolling line on a phone */}
        <div className={isPhone?'chip-row':undefined} data-keep-row style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
          <FilterPill
            label="Status" value={status} icon={IcoStatus}
            onChange={v=>onFilterChange('status',v)}
            options={[
              ['','All Status'],
              ['IN_STOCK','● In Stock'],
              ['SOLD','● Sold'],
              ['RETURNED','● Returned'],
              ['OPEN_BOX','● Open Box'],
              ['SERVICE','● Service'],
              ['DAMAGED','● Damaged'],
              ['LOST','● Lost'],
            ]}
          />
          <FilterPill
            label="IMEI Type" value={imeiType} icon={IcoType}
            onChange={v=>onFilterChange('imeiType',v)}
            options={[
              ['','All Types'],
              ['NIL','Standard'],
              ['OPEN_BOX','Open Box'],
              ['DEMO','Demo'],
              ['SECOND_IMEI','2nd IMEI'],
            ]}
          />
          <FilterPill
            label="Swiped" value={swiped} icon={IcoSwiped}
            onChange={v=>onFilterChange('swiped',v)}
            options={[
              ['','All'],
              ['true','Swiped ✓'],
              ['false','Not Swiped'],
            ]}
          />
          <FilterPill
            label="Activated" value={activated} icon={IcoActivated}
            onChange={v=>onFilterChange('activated',v)}
            options={[
              ['','All'],
              ['true','Activated ✓'],
              ['false','Not Activated'],
            ]}
          />
          <FilterPill
            label="Brand" value={brand} icon={IcoBrand}
            onChange={v=>onFilterChange('brand',v)}
            options={brandOptions}
          />
          <FilterPill
            label="Category" value={categoryId} icon={IcoBrand}
            onChange={v=>onFilterChange('category',v)}
            options={categoryOptions}
          />
          {hasFilters && (
            <button onClick={clearAll} style={{
              height:34,padding:'0 14px',border:'1.5px solid #fca5a5',
              borderRadius:20,background:'#fef2f2',color:'#dc2626',
              fontSize:12,fontWeight:600,cursor:'pointer',display:'flex',alignItems:'center',gap:5,
            }}>
              <span>✕</span> Clear all
            </button>
          )}
        </div>
      </div>

      {/* ── Table ── */}
      <div className="page-scroll" style={{flex:1,overflow:'auto'}}>
        {loading ? (
          <div style={{display:'flex',justifyContent:'center',padding:'64px'}}>
            <div className="spinner" style={{width:28,height:28}}/>
          </div>
        ) : items.length===0 ? (
          <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',height:'60%',gap:12,color:'#94a3b8'}}>
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" strokeWidth="1.5">
              <rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>
            </svg>
            <div style={{fontSize:14,fontWeight:600}}>No records found</div>
            {hasFilters && <button onClick={clearAll} style={{fontSize:12,color:'#2563eb',background:'none',border:'none',cursor:'pointer',textDecoration:'underline'}}>Clear filters</button>}
          </div>
        ) : isPhone ? (
          /* Eleven columns cannot be read on a phone. Each unit becomes a card
             with the identifier first and the two toggles as full-width rows. */
          <div style={{display:'grid',gap:M.gap,padding:M.pad}}>
            {items.map(item=>(
              <MCard key={item.id} tone={item.activated?'brand':'plain'}>
                <div style={{display:'flex',alignItems:'flex-start',gap:9}}>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:15,fontWeight:800,color:M.color.ink,fontFamily:'monospace',letterSpacing:'-.2px'}}>
                      {item.imei1}
                    </div>
                    {item.serialNo && <div style={{fontSize:12,color:'#0369a1',fontFamily:'monospace',marginTop:2}}>S/N {item.serialNo}</div>}
                    <div style={{fontSize:M.text.body,color:M.color.ink,marginTop:4,lineHeight:1.35}}>
                      {item.product?.model ?? '—'}
                    </div>
                    <div style={{fontSize:M.text.micro,color:M.color.faint,marginTop:2}}>
                      {item.product?.brand}{item.product?.ean?` · ${item.product.ean}`:''}
                    </div>
                  </div>
                  <div style={{display:'flex',flexDirection:'column',alignItems:'flex-end',gap:4}}>
                    <MPill tone={item.status==='IN_STOCK'?'good':item.status==='SOLD'?'bad':'muted'}>
                      {item.status.replace('_',' ')}
                    </MPill>
                    {item.imeiType && item.imeiType!=='NIL' && (
                      <span style={{padding:'2px 8px',borderRadius:10,background:TYPE_META[item.imeiType]?.bg||'#f1f5f9',color:TYPE_META[item.imeiType]?.color||'#64748b',fontWeight:700,fontSize:10,whiteSpace:'nowrap'}}>
                        {TYPE_META[item.imeiType]?.label||item.imeiType}
                      </span>
                    )}
                  </div>
                </div>

                <div style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) minmax(0,1fr)',gap:8,marginTop:12,paddingTop:12,borderTop:`1px solid ${M.color.line}`}}>
                  <ToggleRow
                    label="Swiped" colour="#2563eb"
                    on={item.swiped} at={item.swipedAt}
                    busy={updatingId===item.id}
                    onToggle={()=>handleSwipedClick(item.id,item.swiped)}
                    onEditDate={()=>item.swipedAt&&setDatePicker({id:item.id,field:'swiped',date:item.swipedAt.slice(0,10)})}
                  />
                  <ToggleRow
                    label="Activated" colour="#7c3aed"
                    on={item.activated} at={item.activatedAt}
                    busy={updatingId===item.id}
                    onToggle={()=>handleActivatedClick(item.id,item.activated)}
                    onEditDate={()=>item.activatedAt&&setDatePicker({id:item.id,field:'activated',date:item.activatedAt.slice(0,10)})}
                  />
                </div>

                <div style={{display:'flex',alignItems:'center',gap:8,marginTop:10,fontSize:M.text.micro,color:M.color.faint}}>
                  <span>In {fmt(item.createdAt)}</span>
                  {item.supplier?.name && <span>· {item.supplier.name}</span>}
                </div>
              </MCard>
            ))}
          </div>
        ) : (
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:12,minWidth:1100}}>
            <thead>
              <tr>
                <th style={thS}>IMEI / SERIAL</th>
                <th style={thS}>Product</th>
                <th style={thS}>Status</th>
                <th style={{...thS,textAlign:'center'}}>Swiped</th>
                <th style={thS}>Swiped On</th>
                <th style={{...thS,textAlign:'center',color:'#7c3aed'}}>Activated</th>
                <th style={{...thS,color:'#7c3aed'}}>Activated On</th>
                <th style={thS}>Supplier</th>
                <th style={thS}>Stock In</th>
                <th style={thS}>Last Updated</th>
                <th style={thS}>Change Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item,idx)=>{
                const sm = STATUS_META[item.status]||{bg:'#f1f5f9',color:'#64748b',dot:'#94a3b8'};
                return(
                  <>
                    <tr key={item.id}
                      style={{background:idx%2===0?'#fff':'#fafafa',borderBottom:'1px solid #f1f5f9'}}>
                      {/* IMEI */}
                      <td style={{padding:'10px 14px',fontFamily:'monospace',fontSize:12,fontWeight:600,color:'#0f172a',whiteSpace:'nowrap'}}>
                        <div>{item.imei1}</div>
                        {item.imei2 && <div style={{fontSize:10,color:'#94a3b8',marginTop:2}}>{item.imei2}</div>}
                        {item.serialNo && <div style={{fontSize:10,color:'#0369a1',marginTop:2}}>S/N {item.serialNo}</div>}
                      </td>
                      {/* Product */}
                      <td style={{padding:'10px 14px',maxWidth:240}}>
                        <div style={{fontWeight:600,color:'#0f172a',fontSize:12,wordBreak:'break-word',whiteSpace:'normal',lineHeight:1.4}}>{item.product?.model||'—'}</div>
                        <div style={{fontSize:10,color:'#94a3b8',marginTop:2}}>{item.product?.brand} · {item.product?.ean}</div>
                      </td>
                      {/* Status + Type — Type shown inline so Open Box/Demo/Second IMEI
                          units are identifiable at a glance, no click needed. */}
                      <td style={{padding:'10px 14px',whiteSpace:'nowrap'}}>
                        <span style={{display:'inline-flex',alignItems:'center',gap:5,padding:'3px 10px',borderRadius:20,background:sm.bg,color:sm.color,fontSize:11,fontWeight:700}}>
                          <span style={{width:6,height:6,borderRadius:'50%',background:sm.dot,flexShrink:0}}/>
                          {item.status.replace(/_/g,' ')}
                        </span>
                        {item.imeiType && item.imeiType!=='NIL' && (
                          <div style={{marginTop:4}}>
                            <span style={{padding:'2px 8px',borderRadius:10,background:TYPE_META[item.imeiType]?.bg||'#f1f5f9',color:TYPE_META[item.imeiType]?.color||'#64748b',fontWeight:700,fontSize:10}}>
                              {TYPE_META[item.imeiType]?.label||item.imeiType}
                            </span>
                          </div>
                        )}
                      </td>
                      {/* Swiped toggle */}
                      <td style={{padding:'10px 14px',textAlign:'center'}}>
                        <button onClick={e=>{e.stopPropagation();handleSwipedClick(item.id,item.swiped);}}
                          disabled={updatingId===item.id}
                          title={item.swiped?'Mark not swiped':'Mark as swiped'}
                          style={{width:44,height:24,borderRadius:12,border:'none',cursor:'pointer',
                            background:item.swiped?'#2563eb':'#e2e8f0',transition:'background .2s',position:'relative',display:'inline-block'}}>
                          <span style={{position:'absolute',top:2,left:item.swiped?22:2,width:20,height:20,borderRadius:'50%',background:'#fff',transition:'left .2s',display:'block'}}/>
                        </button>
                      </td>
                      {/* Swiped On — click to edit date */}
                      <td style={{padding:'10px 14px',whiteSpace:'nowrap',fontSize:11}}>
                        {item.swiped&&item.swipedAt?(
                          <div onClick={e=>{e.stopPropagation();setDatePicker({id:item.id,field:'swiped',date:item.swipedAt!.slice(0,10)});}} style={{cursor:'pointer',display:'inline-block'}}>
                            <div style={{color:'#2563eb',fontWeight:600,textDecoration:'underline dotted'}}>{fmt(item.swipedAt)}</div>
                            <div style={{color:'#94a3b8',fontSize:10}}>tap to edit</div>
                          </div>
                        ):'—'}
                      </td>
                      {/* Activated toggle */}
                      <td style={{padding:'10px 14px',textAlign:'center'}}>
                        <button onClick={e=>{e.stopPropagation();handleActivatedClick(item.id,item.activated);}}
                          disabled={updatingId===item.id}
                          title={item.activated?'Mark not activated':'Mark as activated'}
                          style={{width:44,height:24,borderRadius:12,border:'none',cursor:'pointer',
                            background:item.activated?'#7c3aed':'#e2e8f0',transition:'background .2s',position:'relative',display:'inline-block'}}>
                          <span style={{position:'absolute',top:2,left:item.activated?22:2,width:20,height:20,borderRadius:'50%',background:'#fff',transition:'left .2s',display:'block'}}/>
                        </button>
                      </td>
                      {/* Activated On — click to edit date */}
                      <td style={{padding:'10px 14px',whiteSpace:'nowrap',fontSize:11}}>
                        {item.activated&&item.activatedAt?(
                          <div onClick={e=>{e.stopPropagation();setDatePicker({id:item.id,field:'activated',date:item.activatedAt!.slice(0,10)});}} style={{cursor:'pointer',display:'inline-block'}}>
                            <div style={{color:'#7c3aed',fontWeight:600,textDecoration:'underline dotted'}}>{fmt(item.activatedAt)}</div>
                            <div style={{color:'#94a3b8',fontSize:10}}>tap to edit</div>
                          </div>
                        ):'—'}
                      </td>
                      {/* Supplier (+ Warehouse, folded in here since it was the only other
                          field the click-to-expand panel showed) */}
                      <td style={{padding:'10px 14px',color:'#374151',fontSize:12}}>
                        {item.supplier?.name||'—'}
                        {item.warehouse?.name && (
                          <div style={{fontSize:10,color:'#94a3b8',marginTop:2}}>{item.warehouse.name}</div>
                        )}
                      </td>
                      {/* Stock In */}
                      <td style={{padding:'10px 14px',color:'#64748b',fontSize:11,whiteSpace:'nowrap'}}>{fmt(item.createdAt)}</td>
                      {/* Last Updated */}
                      <td style={{padding:'10px 14px',color:'#94a3b8',fontSize:11,whiteSpace:'nowrap'}}>{fmt(item.updatedAt)}</td>
                      {/* Change Status — locked once SOLD. This dropdown moves the ledger
                          directly (a RETURN or ADJUSTMENT entry with no paperwork behind it),
                          so once a unit has actually been sold to a customer, reversing that
                          belongs to a proper return process, not a casual click here. */}
                      <td style={{padding:'10px 14px'}} onClick={e=>e.stopPropagation()}>
                        {/* A unit received as Demo / Open Box sits at IN STOCK with that type —
                            show the type here so choosing IN STOCK actually fires and converts it. */}
                        <select value={item.status==='IN_STOCK'&&(item.imeiType==='DEMO'||item.imeiType==='OPEN_BOX')?item.imeiType:item.status}
                          onChange={e=>changeStatus(item.id,item.imei1,e.target.value)}
                          disabled={updatingId===item.id||item.status==='SOLD'}
                          title={item.status==='SOLD'?'Sold units are locked — reverse the Stock Out entry instead of changing status here.':undefined}
                          style={{height:28,padding:'0 8px',border:'1px solid #e2e8f0',borderRadius:6,fontSize:11,
                                  background:item.status==='SOLD'?'#f8fafc':'#fff',outline:'none',
                                  cursor:item.status==='SOLD'?'not-allowed':'pointer',
                                  color:item.status==='SOLD'?'#94a3b8':undefined}}>
                          {['IN_STOCK','SOLD','RETURNED','OPEN_BOX','DEMO','SERVICE','DAMAGED','LOST'].map(s=>(
                            <option key={s} value={s}>{s.replace(/_/g,' ')}</option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  </>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* ── Pagination ── */}
      {data && data.totalPages>1 && isPhone && (
        <div data-keep-row style={{display:'flex',alignItems:'center',gap:8,padding:`10px ${M.pad}px 14px`}}>
          <button disabled={data.page<=1} onClick={()=>{const p=data.page-1;setPage(p);load(search,status,imeiType,swiped,activated,p);window.scrollTo({top:0,behavior:'smooth'});}}
            style={{height:44,padding:'0 16px',border:`1px solid ${M.color.line}`,borderRadius:12,background:'#fff',color:data.page<=1?'#cbd5e1':M.color.ink,fontSize:14,fontWeight:600}}>
            ‹ Prev
          </button>
          <div style={{flex:1,textAlign:'center',lineHeight:1.25}}>
            <div style={{fontSize:14,fontWeight:700,color:M.color.ink}}>Page {data.page} of {data.totalPages}</div>
            <div style={{fontSize:11,color:M.color.faint}}>{total.toLocaleString('en-IN')} units</div>
          </div>
          <button disabled={data.page>=data.totalPages} onClick={()=>{const p=data.page+1;setPage(p);load(search,status,imeiType,swiped,activated,p);window.scrollTo({top:0,behavior:'smooth'});}}
            style={{height:44,padding:'0 16px',border:'none',borderRadius:12,background:data.page>=data.totalPages?'#e2e8f0':M.color.brand,color:'#fff',fontSize:14,fontWeight:700}}>
            Next ›
          </button>
        </div>
      )}
      {data && data.totalPages>1 && !isPhone && (
        <div style={{padding:'10px 20px',borderTop:'1px solid #e2e8f0',background:'#fff',display:'flex',alignItems:'center',gap:8,flexShrink:0}}>
          <span style={{fontSize:12,color:'#64748b',flex:1}}>
            Page {data.page} of {data.totalPages} · {total.toLocaleString('en-IN')} total
          </span>
          {Array.from({length:data.totalPages},(_,i)=>i+1).filter(p=>p===1||p===data.totalPages||Math.abs(p-data.page)<=2).map((p,i,arr)=>(
            <>
              {i>0&&arr[i-1]!==p-1&&<span key={`d${p}`} style={{color:'#94a3b8',fontSize:12}}>…</span>}
              <button key={p} onClick={()=>{setPage(p);load(search,status,imeiType,swiped,activated,p);}}
                style={{width:32,height:32,border:`1.5px solid ${p===data.page?'#2563eb':'#e2e8f0'}`,borderRadius:7,
                  background:p===data.page?'#2563eb':'#fff',color:p===data.page?'#fff':'#374151',
                  fontSize:12,fontWeight:p===data.page?700:400,cursor:'pointer'}}>
                {p}
              </button>
            </>
          ))}
        </div>
      )}
      {showBulk && (
        <Suspense fallback={null}>
          <ImeiBulkUpload
            onClose={()=>setShowBulk(false)}
            onDone={()=>{ load(search,status,imeiType,swiped,activated,page,brand); }}
          />
        </Suspense>
      )}

      {/* ── Date Picker Modal for Swiped / Activated ── */}
      {datePicker && (
        <div style={{position:'fixed',inset:0,zIndex:500,display:'flex',alignItems:'center',justifyContent:'center'}}>
          <div style={{position:'absolute',inset:0,background:'rgba(0,0,0,.35)'}} onClick={()=>setDatePicker(null)}/>
          <div style={{position:'relative',background:'#fff',borderRadius:14,boxShadow:'0 8px 40px rgba(0,0,0,.18)',padding:'24px 28px',minWidth:280,zIndex:1}}>
            <div style={{fontSize:14,fontWeight:800,color:'#0f172a',marginBottom:4}}>
              {datePicker.field==='swiped'?'📄 Set Swiped Date':'✅ Set Activated Date'}
            </div>
            <div style={{fontSize:11,color:'#94a3b8',marginBottom:16}}>
              {datePicker.field==='swiped'?'Date when SIM was swiped':'Date when device was activated'}
            </div>
            <input type="date" value={datePicker.date}
              max={today}
              onChange={e=>setDatePicker(p=>p?{...p,date:e.target.value}:p)}
              style={{width:'100%',height:38,padding:'0 12px',border:'1.5px solid #d0d5dd',borderRadius:8,fontSize:14,outline:'none',boxSizing:'border-box',marginBottom:16}}
            />
            <div style={{display:'flex',gap:8,justifyContent:'flex-end'}}>
              <button onClick={()=>setDatePicker(null)}
                style={{height:34,padding:'0 16px',border:'1px solid #e2e8f0',borderRadius:7,background:'#f8fafc',fontSize:12,fontWeight:600,color:'#64748b',cursor:'pointer'}}>
                Cancel
              </button>
              <button
                onClick={()=>{
                  if(!datePicker.date)return;
                  const {id,field,date}=datePicker;
                  setDatePicker(null);
                  if(field==='swiped') commitSwiped(id,true,date);
                  else commitActivated(id,true,date);
                }}
                style={{height:34,padding:'0 16px',border:'none',borderRadius:7,
                  background:datePicker.field==='swiped'?'#2563eb':'#7c3aed',
                  color:'#fff',fontSize:12,fontWeight:700,cursor:'pointer'}}>
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
export default Imei;

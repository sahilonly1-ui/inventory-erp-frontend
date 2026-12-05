import { useState, useEffect, useRef, useCallback } from 'react';
import ScanButton from '../native/ScanButton';
import { useIsPhone, M } from '../mobile/ui';
import { MScanFooter } from '../mobile/MScanCard';
import { useSearchParams } from 'react-router-dom';
import { bgSave } from '../lib/bgSave';
import { api, ApiError } from '../api/client';

interface Warehouse { id: string; name: string; }
type FC = 'ean'|'imei'|'srno';
type RS = 'empty'|'loading'|'not_found'|'found'|'saved'|'err';
interface Row { id:string; ean:string; productId:string; model:string; brand:string; imeiRequired:boolean; srnoRequired:boolean; qty:number; imei:string; srno:string; imeiType:string; status:RS; errMsg:string; errField:'imei'|'srno'|''; isReturn?:boolean; returnNote?:string; }

const uid=()=>Math.random().toString(36).slice(2,9);
const genDoc=()=>`SIN-${new Date().toISOString().slice(0,10).replace(/-/g,'')}-${Math.floor(Math.random()*9000+1000)}`;
const mk=():Row=>({id:uid(),ean:'',productId:'',model:'',brand:'',imeiRequired:false,srnoRequired:false,qty:0,imei:'',srno:'',imeiType:'NIL',status:'empty',errMsg:'',errField:''});

// A code already in the tracker means one of two different things. If the unit
// is IN STOCK it really is a duplicate scan. If it was SOLD, it is a customer
// return — the unit is physically back and must be taken into stock again,
// which the old blanket "already stocked in" error made impossible.
const fmtD=(d:string)=>new Date(d).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});
function classifyExisting(existing:any):{kind:'return';note:string}|{kind:'dup';msg:string}{
  if(existing?.status==='SOLD'){
    const when=existing.sale?.date?fmtD(existing.sale.date):'';
    const who=existing.sale?.customer?` to ${existing.sale.customer}`:'';
    return {kind:'return',note:`Sold${when?' on '+when:''}${who} — will be taken back as a return`};
  }
  const sup=existing?.supplier?.name||'unknown supplier';
  const st=existing?.status&&existing.status!=='IN_STOCK'?` (status: ${String(existing.status).replace(/_/g,' ')})`:'';
  return {kind:'dup',msg:`Already stocked in on ${fmtD(existing.createdAt)} from ${sup}${st}. Duplicate scan!`};
}
const SK='erp_supp_v3', DK='sin_draft_v2';
const getH=():string[]=>{try{return JSON.parse(localStorage.getItem(SK)||'[]');}catch{return[];}};
const saveH=(n:string)=>{const h=getH().filter(x=>x!==n);localStorage.setItem(SK,JSON.stringify([n,...h].slice(0,100)));};
const toT=(s:string)=>s.trim().replace(/\w+/g,w=>w[0].toUpperCase()+w.slice(1).toLowerCase());
const eCache=new Map<string,{productId:string;model:string;brand:string;imeiRequired:boolean;srnoRequired:boolean}|null>();
// seq removed — per-row race safety handled inside handleEan via setRows guard
const STATES=['Andhra Pradesh','Arunachal Pradesh','Assam','Bihar','Chandigarh','Chhattisgarh','Dadra & Nagar Haveli','Daman & Diu','Delhi','Goa','Gujarat','Haryana','Himachal Pradesh','Jammu & Kashmir','Jharkhand','Karnataka','Kerala','Ladakh','Lakshadweep','Madhya Pradesh','Maharashtra','Manipur','Meghalaya','Mizoram','Nagaland','Odisha','Puducherry','Punjab','Rajasthan','Sikkim','Tamil Nadu','Telangana','Tripura','Uttar Pradesh','Uttarakhand','West Bengal','Other'];

function SM({name,onSave,onSkip}:{name:string;onSave:(s:string)=>void;onSkip:()=>void}){
  const[st,setSt]=useState('');
  return(
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,.5)',zIndex:600,display:'flex',alignItems:'center',justifyContent:'center'}}>
      <div style={{background:'#fff',borderRadius:16,padding:28,width:420,boxShadow:'0 24px 64px rgba(0,0,0,.2)'}}>
        <div style={{fontSize:17,fontWeight:800,color:'#0f172a',marginBottom:4}}>New Supplier</div>
        <div style={{fontSize:13,color:'#64748b',marginBottom:20}}><strong style={{color:'#2563eb'}}>{toT(name)}</strong> — select state to register.</div>
        <label style={{fontSize:11,fontWeight:700,color:'#64748b',textTransform:'uppercase',letterSpacing:'.07em',display:'block',marginBottom:6}}>State *</label>
        <select value={st} onChange={e=>setSt(e.target.value)} autoFocus style={{width:'100%',height:42,padding:'0 12px',border:'1.5px solid #d0d5dd',borderRadius:8,fontSize:14,background:'#fff',outline:'none',marginBottom:20}}>
          <option value="">Select state…</option>
          {STATES.map(s=><option key={s} value={s}>{s}</option>)}
        </select>
        <div style={{display:'flex',gap:10}}>
          <button onClick={()=>st&&onSave(st)} disabled={!st} style={{flex:1,height:42,border:'none',borderRadius:8,background:st?'#2563eb':'#94a3b8',color:'#fff',fontSize:14,fontWeight:700,cursor:st?'pointer':'not-allowed'}}>Save & Continue</button>
          <button onClick={onSkip} style={{height:42,padding:'0 18px',border:'1px solid #e2e8f0',borderRadius:8,background:'#fff',fontSize:13,color:'#64748b',cursor:'pointer'}}>Skip</button>
        </div>
      </div>
    </div>
  );
}

// Edit mode context stored in localStorage by Dashboard
interface EditMode {
  txnIds: string[];
  supplierName: string;
  supplierVendorId: string;
  sign: '+' | '-';
  originalDate: string;
}

export function StockIn(){
  const[searchParams]=useSearchParams();
  const[whs,setWhs]=useState<Warehouse[]>([]);
  const isMobile = useIsPhone();
  const[whId,setWhId]=useState('');
  const[supp,setSupp]=useState('');
  const[suppId,setSuppId]=useState('');
  const[inv,setInv]=useState('');
  const[date,setDate]=useState(new Date().toISOString().slice(0,10));
  const[ss,setSs]=useState('');
  const[sDrop,setSDrop]=useState(false);
  const[sHist,setSHist]=useState<string[]>(getH);
  const[sModal,setSModal]=useState<string|null>(null);
  const[doc]=useState(genDoc);
  const[rows,setRows]=useState<Row[]>([mk()]);
  const[ar,setAr]=useState(0);
  const[fc,setFc]=useState<FC>('ean');
  const[busy,setBusy]=useState(false);
  const[drawer,setDrawer]=useState<string|null>(null);
  const[df,setDf]=useState({ean:'',model:'',brand:'',cat:'',cost:'',sell:'',mrp:'',gst:'18',imei:false,srno:false});
  // Brands / categories for the "New Product Detected" drawer — every field there is mandatory,
  // same as Product Master → Add Product.
  const[dfMeta,setDfMeta]=useState<{brands:{id:string;name:string}[];cats:{id:string;name:string;parentId?:string|null}[]}>({brands:[],cats:[]});
  const[dfErr,setDfErr]=useState('');const[dfBusy,setDfBusy]=useState(false);
  useEffect(()=>{
    if(!drawer)return;
    setDfErr('');
    Promise.allSettled([api<any[]>('/products/brands/list'),api<any[]>('/products/categories')]).then(([b,c])=>{
      setDfMeta({brands:b.status==='fulfilled'&&Array.isArray(b.value)?b.value:[],cats:c.status==='fulfilled'&&Array.isArray(c.value)?c.value.filter((x:any)=>!x.parentId):[]});
    });
  },[drawer]);
  const saveNewProduct=async()=>{
    const miss=!df.model.trim()?'Product Name':!df.brand.trim()?'Brand':!df.cat?'Category':!(parseFloat(df.mrp)>0)?'MRP (more than 0)':!(parseFloat(df.cost)>0)?'Cost Price (more than 0)':'';
    if(miss){setDfErr(`${miss} is required`);return;}
    setDfBusy(true);setDfErr('');
    try{
      const b=dfMeta.brands.find(x=>x.name===df.brand);
      await api('/products',{method:'POST',body:JSON.stringify({ean:df.ean,model:df.model.trim(),brand:df.brand.trim(),brandId:b?.id,categoryId:df.cat,
        costPrice:parseFloat(df.cost),sellingPrice:parseFloat(df.mrp),imeiRequired:df.imei,serialRequired:df.srno,gstRate:parseFloat(df.gst)||18,status:'ACTIVE'})});
      eCache.delete(df.ean);setDrawer(null);
      setDf({ean:'',model:'',brand:'',cat:'',cost:'',sell:'',mrp:'',gst:'18',imei:false,srno:false});
      const xi=rows.findIndex(r=>r.ean===df.ean&&r.status==='not_found');if(xi>=0){upd(xi,{errMsg:'',status:'empty'});moveTo(xi,'ean');}
    }catch(e:any){setDfErr(e.message||'Failed to save');}
    finally{setDfBusy(false);}
  };
  const[editMode,setEditMode]=useState<EditMode|null>(null); // set when redirected from Dashboard Edit
  const lastEan=useRef<Record<number,{v:string;t:number}>>({});
  const lastSrno=useRef<Record<number,{v:string;t:number}>>({});
  const restored=useRef(false);
  const refs=useRef<Record<string,HTMLInputElement|null>>({});
  const R=(i:number,c:FC)=>(el:HTMLInputElement|null)=>{refs.current[`${i}-${c}`]=el;};
  const ERef=useRef<(i:number,e:string)=>void>(()=>{});

  useEffect(()=>{
    api<Warehouse[]>('/warehouses').then(ws=>{setWhs(ws);const m=ws.find(w=>w.name.toLowerCase().includes('main'));setWhId(m?.id||ws[0]?.id||'');}).catch(()=>{});

    const sessionId=searchParams.get('editSession');
    if(sessionId){
      // Edit mode: fetch session from server (no localStorage dependency)
      api<{draft:{r:Row[];s:string;iv:string;dt:string};editMeta:EditMode}>(`/inventory/edit-sessions/${sessionId}`)
        .then(({draft,editMeta})=>{
          setEditMode(editMeta);
          if(editMeta.supplierName)setSupp(editMeta.supplierName);
          if((editMeta as any).invoiceNo)setInv((editMeta as any).invoiceNo);
          if(editMeta.supplierVendorId)setSuppId(editMeta.supplierVendorId);
          if(editMeta.originalDate)setDate(editMeta.originalDate);
          if(draft.r?.some((x:Row)=>x.status!=='empty'))setRows(draft.r);
          if(draft.iv)setInv(draft.iv);
        })
        .catch(e=>alert('Could not load edit session: '+(e.message||'expired')));
      return; // skip localStorage draft
    }

    // Normal mode: load local draft
    const d=localStorage.getItem(DK);
    if(d){try{const{r,s,iv,dt}=JSON.parse(d);if(r?.some((x:Row)=>x.status!=='empty')){setRows(r);if(s)setSupp(s);if(iv)setInv(iv);if(dt)setDate(dt);}}catch{}}
    restored.current=true;
  },[searchParams]);

  // Persist only after the restore pass has run. Without this the save effect
  // fires on mount with the default date and clobbers the stored one, so a
  // draft started yesterday silently became today's entry.
  useEffect(()=>{
    if(!restored.current)return;
    if(rows.some(r=>r.status!=='empty'))localStorage.setItem(DK,JSON.stringify({r:rows,s:supp,iv:inv,dt:date}));
  },[rows,supp,inv,date]);

  const moveTo=useCallback((ri:number,cell:FC)=>{
    setAr(ri);setFc(cell);
    let n=0;const go=()=>{const el=refs.current[`${ri}-${cell}`];if(el){try{el.focus();if(cell==='ean')el.select();}catch{}return;}if(++n<12)setTimeout(go,40);};
    setTimeout(go,20);
  },[]);
  const upd=useCallback((i:number,p:Partial<Row>)=>setRows(rs=>rs.map((r,x)=>x===i?{...r,...p}:r)),[]);
  const ins=useCallback((i:number,pre:Partial<Row>={})=>{const nr={...mk(),...pre};setRows(rs=>{const n=[...rs];if(i>=rs.length-1)n.push(nr);else n.splice(i+1,0,nr);return n;});return i+1;},[]);

  // Non-blocking EAN lookup: the next row is opened and focused immediately so
  // scanning never waits on the network. The product resolves in the
  // background and the row is filled in — or flagged — when it arrives.
  const handleEan=useCallback(async(i:number,ean:string)=>{
    const v=ean.trim();if(!v)return;
    // Drop the gun's Enter echo: same EAN at same row within 300ms = duplicate.
    const _now=Date.now();
    const _prev=lastEan.current[i];
    if(_prev&&_prev.v===v&&_now-_prev.t<300)return;
    lastEan.current[i]={v,t:_now};
    upd(i,{ean:v,status:'loading',errMsg:'',errField:''});

    // Open the next row and advance right away.
    setRows(rs=>{
      const nextRow=rs[i+1];
      if(nextRow&&!nextRow.ean.trim()&&nextRow.status==='empty')return rs;
      const nr={id:Math.random().toString(36).slice(2,9),ean:'',productId:'',model:'',brand:'',imeiRequired:false,srnoRequired:false,qty:0,imei:'',srno:'',imeiType:'NIL',status:'empty' as const,errMsg:'',errField:'' as const};
      const next=[...rs];
      if(i>=rs.length-1)next.push(nr);else next.splice(i+1,0,nr);
      return next;
    });
    setTimeout(()=>moveTo(i+1,'ean'),0);

    let p=eCache.get(v);
    if(p===undefined){
      try{
        const r=await api<{product:{id:string;model:string;brand:string;imeiRequired:boolean;srnoRequired:boolean;brandImeiRequired:boolean;brandSrnoRequired:boolean}}>(`/inventory/lookup?ean=${encodeURIComponent(v)}`);
        p={productId:r.product.id,model:r.product.model,brand:r.product.brand,imeiRequired:r.product.imeiRequired,srnoRequired:r.product.srnoRequired||false};
        eCache.set(v,p);
      }catch(err){
        // Don't permanently cache as null — next scan should retry
        p=eCache.get(v)??null;
        // A 403 means this user cannot look products up at all; saying the EAN
        // is missing would send them chasing a catalogue problem that isn't real.
        if(!p&&err instanceof ApiError&&(err.status===403||err.status===401)){
          setRows(rs=>rs[i]?.ean===v
            ?rs.map((r,x)=>x===i?{...r,status:'not_found' as const,errMsg:'No permission to look up products — ask the admin to grant "View Stock" access'}:r)
            :rs);
          return;
        }
      }
    }

    setRows(rs=>{
      if(rs[i]?.ean!==v)return rs; // row was changed during lookup — skip
      if(!p){
        // Unknown EAN: flag the row in place. The operator keeps scanning and
        // can come back to it; clicking the row opens the New Product drawer.
        return rs.map((r,x)=>x===i?{...r,status:'not_found' as const,errMsg:`EAN ${v} not in Product Master — tap to add`}:r);
      }
      const needsSrno=p!.srnoRequired||false;
      return rs.map((r,x)=>x===i?{...r,...p!,srnoRequired:needsSrno,status:'saved' as const,qty:1}:r);
    });
  },[upd,ins,moveTo,setDrawer,setDf]);
  useEffect(()=>{ERef.current=handleEan;},[handleEan]);

  // IMEI column — ALWAYS strict 15 digits, regardless of imeiRequired flag
  const handleImei=useCallback(async(i:number,val:string)=>{
    const v=val.trim();
    const row=rows[i];
    if(!v){const ni=i+1;if(ni<rows.length)moveTo(ni,'imei');return;}

    // 1. Length check — always 15 digits
    if(!/^\d{15}$/.test(v)){
      upd(i,{errMsg:/^\d+$/.test(v)?`IMEI must be exactly 15 digits — scanned ${v.length}. Re-scan.`:`IMEI must be digits only (15 required). Re-scan.`,status:'err',errField:'imei'});
      moveTo(i,'imei');return;
    }
    if(!row.productId){upd(i,{errMsg:'Scan the EAN barcode first, then IMEI.',status:'err',errField:'imei'});moveTo(i,'imei');return;}

    // 2. Within-session duplicate (same IMEI scanned twice in this draft)
    const curId=rows[i]?.id;
    const sessDup=rows.findIndex(r=>r.id!==curId&&r.imei.toLowerCase()===v.toLowerCase());
    if(sessDup!==-1){
      upd(i,{errMsg:`Duplicate scan! IMEI already entered in row ${sessDup+1} of this entry.`,status:'err',errField:'imei'});
      moveTo(i,'imei');return;
    }

    // 3. Cross-session duplicate (already in IMEI database)
    // Accept the scan and advance first — the check runs in the background and
    // flags the row if it turns out to be a duplicate, so the operator can keep
    // scanning at full speed instead of waiting on each network round-trip.
    // Skipped in edit mode: the loaded IMEIs belong to the entry being edited.
    upd(i,{imei:v,qty:1,status:'saved',errMsg:'',errField:'',isReturn:false,returnNote:''});
    const ni=i+1;if(ni<rows.length)moveTo(ni,'imei');

    if(!editMode){
      void (async()=>{
        try{
          const existing=await api<any>(`/imei/${encodeURIComponent(v)}`);
          const c=classifyExisting(existing);
          setRows(rs=>rs.map((r,x)=>x===i&&r.imei===v
            ?(c.kind==='return'
                ?{...r,isReturn:true,returnNote:c.note,errMsg:'',errField:''}
                :{...r,status:'err',errMsg:c.msg,errField:'imei'})
            :r));
        }catch{}
      })();
    }
  },[rows,upd,moveTo,editMode]);

  // Sr. No. column — no length restriction but duplicate detection
  const handleSrno=useCallback((i:number,val:string)=>{
    const v=val.trim();
    // Drop the gun's Enter echo: same serial at same row within 300ms.
    if(v){
      const _n=Date.now(); const _p=lastSrno.current[i];
      if(_p&&_p.v===v&&_n-_p.t<300)return;
      lastSrno.current[i]={v,t:_n};
    }
    const row=rows[i];
    if(!row.productId){const ni=i+1;if(ni<rows.length)moveTo(ni,'srno');return;}
    // Empty Sr.No.: fine if not required; block if required
    if(!v){
      if(row.srnoRequired&&!row.imei){upd(i,{errMsg:'Sr. No. required for this brand',errField:'srno',status:'found'});moveTo(i,'srno');return;}
      upd(i,{qty:1,status:row.imeiRequired&&!row.imei?'found':'saved',errMsg:'',errField:''});
      const ni=ins(i);moveTo(ni,'ean');return;
    }
    // Within-session duplicate Sr.No.
    const curId2=rows[i]?.id;
    const sessDup=rows.findIndex(r=>r.id!==curId2&&r.srno.toLowerCase()===v.toLowerCase());
    if(sessDup!==-1){
      upd(i,{errMsg:`Duplicate! Sr.No. "${v}" already in row ${sessDup+1} of this entry.`,status:'err',errField:'srno'});
      moveTo(i,'srno');return;
    }
    // Scanning a serial completes the row. Move to the next row's serial field
    // rather than inserting a row and jumping to EAN — that jump was letting
    // the tail of a fast gun scan land in the EAN box and spawn extra rows.
    upd(i,{srno:v,qty:row.imei?row.qty:1,status:'saved',errMsg:'',errField:'',isReturn:false,returnNote:''});
    if(i+1<rows.length) moveTo(i+1,'srno');
    else { const ni=ins(i); moveTo(ni,'srno'); }

    // Serials used to be checked only when saving, so a returned serial failed
    // at the very end. Checked here too, in the background, like IMEIs.
    if(!editMode){
      void (async()=>{
        try{
          const existing=await api<any>(`/imei/${encodeURIComponent(v)}`);
          const c=classifyExisting(existing);
          setRows(rs=>rs.map(r=>r.id===curId2&&r.srno===v
            ?(c.kind==='return'
                ?{...r,isReturn:true,returnNote:c.note,errMsg:'',errField:''}
                :{...r,status:'err',errMsg:c.msg,errField:'srno'})
            :r));
        }catch{}
      })();
    }
  },[rows,upd,ins,moveTo,editMode]);

  const del=(i:number)=>{setRows(rs=>rs.length===1?[mk()]:rs.filter((_,x)=>x!==i));moveTo(Math.max(0,ar>=i?ar-1:ar),'ean');};
  const clear=()=>{if(!confirm('Clear all rows and draft?'))return;eCache.clear();setRows([mk()]);moveTo(0,'ean');localStorage.removeItem(DK);};


  // Camera scans follow the same path as the barcode gun: fill the next empty
  // EAN, otherwise supply the next missing IMEI or serial.
  const scanFromCamera=useCallback(async(code:string)=>{
    const emptyEan=rows.findIndex(r=>!r.ean.trim());
    if(emptyEan!==-1){ await handleEan(emptyEan,code); return; }
    const needsCode=rows.findIndex(r=>r.productId&&!r.imei&&!r.srno);
    if(needsCode!==-1){
      if(/^\d{15}$/.test(code)) await handleImei(needsCode,code);
      else await handleSrno(needsCode,code);
      return;
    }
    await handleEan(rows.length-1,code);
  },[rows,handleEan,handleImei,handleSrno]);

  const commit=useCallback(async()=>{
    // Background lookups may have flagged rows after they were scanned.
    const unknown=rows.findIndex(r=>r.status==='not_found');
    if(unknown!==-1){
      alert(`⚠ Row ${unknown+1}: EAN ${rows[unknown].ean} is not in Product Master.\n\nTap "+ New EAN" to add it, or remove that row before saving.`);
      moveTo(unknown,'ean');
      return;
    }
    const stillLoading=rows.findIndex(r=>r.status==='loading');
    if(stillLoading!==-1){
      alert('⏳ Still checking a few scans — try again in a moment.');
      return;
    }
    const flagged=rows.findIndex(r=>r.status==='err'&&r.errMsg);
    if(flagged!==-1){
      alert(`⚠ Row ${flagged+1} has an error\n\n${rows[flagged].errMsg}\n\nFix or remove that row before saving.`);
      moveTo(flagged,rows[flagged].errField==='srno'?'srno':'imei');
      return;
    }
    // Ensure supplier is resolved before committing (handles race condition)
    let resolvedSuppId=suppId;
    if(supp&&!suppId){
      try{
        const r=await api<any>('/vendors/find-or-create',{method:'POST',body:JSON.stringify({name:toT(supp)})});
        if(r.vendor){resolvedSuppId=r.vendor.id;setSuppId(r.vendor.id);}
        else if(r.needsState){
          // A brand-new supplier needs its state for GST. Ask now rather than
          // quietly filing the receipt against no supplier at all.
          setSModal(toT(supp));
          setBusy(false);
          return;
        }
      }catch(e){console.warn('Supplier resolve failed:',supp,e);}
    }
    if(supp.trim()&&!resolvedSuppId){
      if(!confirm(`"${toT(supp)}" could not be saved as a supplier.\n\nSave anyway? It will show as "No Vendor".`))  {setBusy(false);return;}
    }
    // Block rows that still need IMEI
    // Only rows still awaiting their product lookup block the save. Missing
    // codes are handled below with a confirm, because accessories legitimately
    // have neither an IMEI nor a serial.
    const stillResolving=rows.filter(r=>r.productId&&r.status==='found');
    if(stillResolving.length){
      alert(`⚠ ${stillResolving.length} row(s) are still being checked:\n${stillResolving.map(r=>`  • ${r.model}`).join('\n')}\n\nTry again in a moment.`);
      const fi=rows.findIndex(r=>r.productId&&r.status==='found');
      if(fi>=0)moveTo(fi,'imei');
      return;
    }
    // Block rows that still need IMEI or SrNo
    const noCode=rows.filter(r=>r.status==='saved'&&r.productId&&!r.imei&&!r.srno);
    if(noCode.length){
      const names=[...new Set(noCode.map(r=>r.model))].slice(0,6).map(m=>`  • ${m}`).join('\n');
      const extra=noCode.length-Math.min(6,noCode.length);
      const proceed=confirm(
        `${noCode.length} row(s) have no IMEI or Sr. No.:\n\n${names}${extra>0?`\n  …and ${extra} more`:''}\n\n`+
        `That is expected for accessories. Save anyway?`);
      if(!proceed)return;
    }
        const sv=rows.filter(r=>r.status==='saved'&&r.productId);
    if(!sv.length||!whId)return;

    // A draft can sit for days; make an unintended date impossible to miss.
    const todayStr=new Date().toISOString().slice(0,10);
    if(date!==todayStr){
      const dl=new Date(date+'T12:00:00Z').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'});
      if(!confirm(`This entry will be recorded on ${dl}, not today.\n\nContinue?`))return;
    }

    setBusy(true);
    const rmk=`${editMode?'EDIT:':''}${doc}${supp?' | '+supp:''}${inv?' | INV:'+inv:''}`;
    try{
      // Build every line of the entry first; nothing is changed until it is all ready.
      // Serials are unit identifiers exactly like IMEIs and live in the same
      // table, so they go through /imei/receive too. Units coming back from a
      // customer are taken into stock as a return (they already exist in the tracker).
      const ops:{type:string;body:any}[]=[];
      const returnRows=sv.filter(r=>r.isReturn&&(r.imei||r.srno));
      if(returnRows.length){
        ops.push({type:'imeiReturn',body:{
          imeis:returnRows.map(r=>r.imei||r.srno),
          vendorId:resolvedSuppId||undefined,
          remarks:rmk,
          txnDate:date,
          invoiceNo:inv||undefined,
        }});
      }
      const imeiRows=sv.filter(r=>!r.isReturn&&(r.imei||r.srno));
      const imeiByProduct=imeiRows.reduce((a:any,r)=>{
        if(!a[r.productId])a[r.productId]=[];
        // A device with both (tablets) keeps both: the IMEI identifies it and the serial rides along.
        a[r.productId].push({imei1:r.imei||r.srno,...(r.imei&&r.srno?{serialNo:r.srno}:{}),imeiType:r.imeiType||'NIL'});
        return a;
      },{});
      for(const[productId,imeis] of Object.entries(imeiByProduct) as any[]){
        ops.push({type:'imeiReceive',body:{
          productId,warehouseId:whId,
          imeis,
          vendorId:resolvedSuppId||undefined,
          force:true,
          remarks:rmk,
          txnDate:date,
          invoiceNo:inv||undefined,
        }});
      }
      // Only rows with no unit code at all — accessories counted by quantity.
      const nonImeiByProduct=sv.filter(r=>!r.imei&&!r.srno).reduce((a:any,r)=>{
        if(!a[r.productId])a[r.productId]={productId:r.productId,qty:0};
        a[r.productId].qty+=(r.qty||1);
        return a;
      },{});
      for(const[productId,data] of Object.entries(nonImeiByProduct) as any[]){
        ops.push({type:'stockIn',body:{
          productId,warehouseId:whId,
          quantity:data.qty,
          vendorId:resolvedSuppId||undefined,
          remarks:rmk,
          txnDate:date,
        }});
      }

      if(editMode?.txnIds?.length){
        // ── EDIT: the server replaces the old entry in ONE step — all or nothing.
        // If any line fails, nothing changes and the original entry stays as it was.
        if(!confirm(`This will replace the original entry from ${editMode.supplierName} (${editMode.txnIds.length} transaction${editMode.txnIds.length!==1?'s':''}).\n\nProceed?`)){
          setBusy(false);return;
        }
        await api('/inventory/entries/replace',{method:'POST',body:JSON.stringify({deleteIds:editMode.txnIds,ops})});
      }else if(ops.length){
        // NEW ENTRY: clear the screen at once and save in the background (one
        // all-or-nothing request). If the server refuses it, everything comes back.
        const keep={rows,supp,suppId,inv,draft:localStorage.getItem(DK)}, keepDoc=doc, count=sv.length;
        eCache.clear();setRows([mk()]);moveTo(0,'ean');
        setSupp('');setSuppId('');setInv('');
        localStorage.removeItem(DK);
        bgSave(`${count} item(s) stocked in — ${keepDoc}`,()=>api('/inventory/entries/save',{method:'POST',body:JSON.stringify({ops})}))
          .catch((e:any)=>{
            setRows(keep.rows);setSupp(keep.supp);setSuppId(keep.suppId);setInv(keep.inv);
            if(keep.draft)localStorage.setItem(DK,keep.draft);
            alert(`⚠ Stock In ${keepDoc} was NOT saved.\n\n${e?.message||'Unknown error'}\n\nYour rows are back on screen — fix the problem and press Commit again.`);
          });
        return;
      }

      eCache.clear();setRows([mk()]);moveTo(0,'ean');
      setSupp('');setSuppId('');setInv('');setEditMode(null);
      localStorage.removeItem(DK);
      alert(editMode
        ?`✓ Entry updated — ${sv.length} item(s) saved. Original entry replaced.`
        :`✓ ${sv.length} item(s) committed — ${doc}`
      );
      if(editMode)window.location.href='/';
    }catch(e:any){
      const msg=e.message||'Unknown error';
      if(editMode?.txnIds?.length){
        // Edits are all-or-nothing on the server: a failure leaves the original entry untouched.
        alert(`⚠ Update not saved.\n\n${msg}\n\nThe original entry has NOT been changed — your scanned rows are still on screen. Fix the problem above and press Update again.`);
      }else{
        alert(`Commit failed: ${msg}\n\nTip: Check if any IMEI was previously scanned (use IMEI Tracker to verify).`);
      }
    }
    finally{setBusy(false);}
  },[rows,whId,suppId,supp,inv,doc,moveTo,editMode,date]);

  const resolveSupp=useCallback(async(name:string,state?:string)=>{
    const t=toT(name);
    try{const r=await api<any>('/vendors/find-or-create',{method:'POST',body:JSON.stringify({name:t,state})});if(r.needsState){setSModal(name);return;}if(r.vendor){setSupp(t);setSuppId(r.vendor.id);saveH(t);setSHist(getH());}}catch{}
  },[]);

  const sv=rows.filter(r=>r.status==='saved'&&r.qty>0);
  const sm=(Object.values(sv.reduce((a:any,r)=>{const k=r.model||r.ean;if(!a[k])a[k]={m:k,q:0};a[k].q+=r.qty;return a;},{})) as any[]).sort((a:any,b:any)=>a.m.localeCompare(b.m));
  const tot=sm.reduce((s,r)=>s+r.q,0);
  const sg=sHist.filter(x=>x.toLowerCase().includes(ss.toLowerCase())).slice(0,8);
  const CI=(ex:React.CSSProperties={}):React.CSSProperties=>({width:'100%',height:'100%',border:'none',padding:'0 10px',background:'transparent',fontSize:13,color:'#101828',outline:'none',fontFamily:'inherit',...ex});

  return(
    <div className="page-root" style={{display:'flex',flexDirection:'column',height:'100vh',background:'#fff',overflow:'hidden'}}>
      {/* Session header */}
      <div className="page-head" style={{background:'#fff',borderBottom:'1px solid #e2e8f0',padding:'8px 16px',flexShrink:0}}>
        <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:8}}>
          <span style={{fontSize:11,fontWeight:700,color:'#2563eb',background:'#eff6ff',padding:'3px 12px',borderRadius:20,border:'1px solid #bfdbfe'}}>{doc}</span>
          <span style={{fontSize:10,fontWeight:700,color:'#f59e0b',background:'#fffbeb',padding:'2px 8px',borderRadius:10,border:'1px solid #fde68a',letterSpacing:'.05em'}}>DRAFT</span>
          {editMode?(
            <span style={{fontSize:13,fontWeight:700,color:'#7c3aed',marginLeft:4,display:'flex',alignItems:'center',gap:6}}>
              ✏️ Editing Entry
              <span style={{fontSize:10,background:'#f5f3ff',color:'#7c3aed',padding:'2px 8px',borderRadius:10,border:'1px solid #ddd6fe',fontWeight:700}}>
                {editMode.supplierName} · {editMode.txnIds.length} original txn{editMode.txnIds.length!==1?'s':''}
              </span>
            </span>
          ):(
            <span style={{fontSize:13,fontWeight:700,color:'#0f172a',marginLeft:4}}>Stock In Entry</span>
          )}
          <div style={{flex:1}}/>
          {!isMobile&&<span style={{fontSize:11,color:'#94a3b8'}}>{sv.length} items · {tot} units</span>}
          {editMode&&(
            <button onClick={()=>{if(!confirm('Discard changes and go back to Dashboard?'))return;setEditMode(null);localStorage.removeItem(DK);window.location.href='/';}}
              style={{height:28,padding:'0 10px',border:'1px solid #fecdd3',borderRadius:6,background:'#fff5f5',color:'#dc2626',fontSize:11,fontWeight:600,cursor:'pointer'}}>
              ← Cancel Edit
            </button>
          )}
          {!editMode&&(
            <button onClick={clear} style={{height:28,padding:'0 10px',border:'1px solid #fecdd3',borderRadius:6,background:'#fff5f5',color:'#dc2626',fontSize:11,fontWeight:600,cursor:'pointer'}}>Clear All</button>
          )}
          {!isMobile&&(
            <button onClick={commit} disabled={!sv.length||busy} style={{height:30,padding:'0 18px',border:'none',borderRadius:7,background:(!sv.length||busy)?'#94a3b8':'#16a34a',color:'#fff',fontSize:12,fontWeight:700,cursor:(!sv.length||busy)?'not-allowed':'pointer'}}>
              {busy?(editMode?'Updating…':'Saving…'):editMode?`💾 Update (${sv.length})`:`✓ Done (${sv.length})`}
            </button>
          )}
        </div>
        <div className="session-grid" style={{display:'grid',gridTemplateColumns:'1fr 148px 200px 180px',gap:8}}>
          <div style={{position:'relative'}}>
            <label style={{fontSize:9,fontWeight:800,color:'#94a3b8',textTransform:'uppercase',letterSpacing:'.08em',display:'block',marginBottom:3}}>SUPPLIER / RECEIVED FROM *</label>
            <input value={ss||(supp?toT(supp):'')} placeholder="Type supplier name…"
              onChange={e=>{setSs(e.target.value);setSupp('');setSuppId('');setSDrop(true);}}
              onFocus={()=>{setSs(supp);setSDrop(true);}}
              onBlur={()=>setTimeout(()=>{setSDrop(false);if(ss&&!supp){const n=toT(ss);setSupp(n);resolveSupp(n);}},200)}
              onKeyDown={e=>{if(e.key==='Enter'&&ss){const n=toT(ss);setSupp(n);setSs('');setSDrop(false);resolveSupp(n);}}}
              style={{width:'100%',height:34,padding:'0 10px',border:`1.5px solid ${supp?'#2563eb':'#d0d5dd'}`,borderRadius:7,fontSize:13,outline:'none',boxSizing:'border-box'}}/>
            {sDrop&&(sg.length>0||ss)&&(
              <div style={{position:'absolute',top:'100%',left:0,right:0,background:'#fff',border:'1px solid #e2e8f0',borderRadius:8,boxShadow:'0 8px 24px rgba(0,0,0,.12)',zIndex:200,marginTop:2,overflow:'hidden'}}>
                {sg.map(s=><div key={s} onMouseDown={()=>{setSupp(s);setSs('');setSDrop(false);resolveSupp(s);}} style={{padding:'8px 12px',fontSize:13,cursor:'pointer'}} onMouseEnter={e=>(e.currentTarget as HTMLElement).style.background='#f8fafc'} onMouseLeave={e=>(e.currentTarget as HTMLElement).style.background='transparent'}>{s}</div>)}
                {ss&&!sg.find(x=>x.toLowerCase()===ss.toLowerCase())&&(
                  <div onMouseDown={()=>{const n=toT(ss);setSupp(n);setSs('');setSDrop(false);resolveSupp(n);}} style={{padding:'8px 12px',fontSize:13,cursor:'pointer',color:'#2563eb',fontWeight:600,borderTop:'1px solid #f1f5f9'}}>＋ Add "{toT(ss)}"</div>
                )}
              </div>
            )}
          </div>
          <div>
            <label style={{fontSize:9,fontWeight:800,color:'#94a3b8',textTransform:'uppercase',letterSpacing:'.08em',display:'block',marginBottom:3}}>DATE</label>
            <input type="date" value={date} onChange={e=>setDate(e.target.value)} style={{width:'100%',height:34,padding:'0 10px',border:'1.5px solid #d0d5dd',borderRadius:7,fontSize:13,outline:'none',boxSizing:'border-box'}}/>
          </div>
          <div>
            <label style={{fontSize:9,fontWeight:800,color:'#94a3b8',textTransform:'uppercase',letterSpacing:'.08em',display:'block',marginBottom:3}}>INVOICE NO. (OPTIONAL)</label>
            <input value={inv} onChange={e=>setInv(e.target.value)} placeholder="e.g. INV-2026-001" style={{width:'100%',height:34,padding:'0 10px',border:'1.5px solid #d0d5dd',borderRadius:7,fontSize:13,outline:'none',boxSizing:'border-box'}}/>
          </div>
          <div>
            <label style={{fontSize:9,fontWeight:800,color:'#94a3b8',textTransform:'uppercase',letterSpacing:'.08em',display:'block',marginBottom:3}}>WAREHOUSE</label>
            <select value={whId} onChange={e=>setWhId(e.target.value)} style={{width:'100%',height:34,padding:'0 8px',border:'1.5px solid #d0d5dd',borderRadius:7,fontSize:13,outline:'none',background:'#fff',boxSizing:'border-box'}}>
              {whs.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </div>
        </div>
      </div>

      <div className="page-body-row" style={{flex:1,display:'flex',overflow:'hidden'}}>
        {/* The phone card view lives inside this scroller too, so it must stay
            visible on phones — only the desktop table is hidden there. It was
            previously hidden as a whole, which left Stock In blank on phones. */}
        <div className="page-scroll" style={{flex:1,overflowY:'auto',overflowX:'auto',display:'block',background:isMobile?M.color.bg:undefined}}>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:13,tableLayout:'fixed',minWidth:1020,display:isMobile?'none':undefined}}>
            <colgroup><col style={{width:36}}/><col style={{width:140}}/><col/><col style={{width:50}}/><col style={{width:162}}/><col style={{width:148}}/><col style={{width:108}}/><col style={{width:80}}/><col style={{width:42}}/></colgroup>
            <thead>
              <tr style={{background:'#f8fafc',position:'sticky',top:0,zIndex:5,boxShadow:'0 1px 0 #e2e8f0'}}>
                {['#','EAN / BARCODE','PRODUCT NAME','QTY','IMEI (15 digits)','Sr. No. (any)','IMEI TYPE','STATUS',''].map((h,i)=>(
                  <th key={i} style={{padding:'0 10px',height:34,textAlign:i===3?'center':'left',fontWeight:700,color:i===4?'#dc2626':i===5?'#2563eb':'#64748b',fontSize:10,textTransform:'uppercase',letterSpacing:'.07em',whiteSpace:'nowrap'}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row,i)=>{
                const isA=i===ar;
                const needsImei=(row.status==='found')||(row.status==='saved'&&row.imeiRequired&&!row.imei);
                const bg=row.errMsg?'#fff5f5':needsImei?'#fffbeb':row.isReturn?'#fff7ed':row.status==='saved'?'#f0fdf4':isA?'#f0f9ff':i%2===0?'#fff':'#fafafa';
                const eOL=(f:FC)=>isA&&fc===f?`2px solid ${f==='imei'?'#dc2626':f==='srno'?'#2563eb':'#2563eb'}`:'2px solid transparent';
                return(
                  <tr key={row.id} style={{background:bg}}>
                    <td style={{padding:'0 8px',height:38,textAlign:'center',color:'#cbd5e1',fontSize:11,fontWeight:700,background:'#f8fafc',borderBottom:'1px solid #e2e8f0',borderRight:'1px solid #e2e8f0'}}>{i+1}</td>
                    {/* EAN */}
                    <td style={{borderBottom:'1px solid #e2e8f0',borderRight:'1px solid #e2e8f0',padding:0}}>
                      <div style={{height:38,outline:eOL('ean'),display:'flex',alignItems:'center'}}>
                        <input ref={R(i,'ean')} value={row.ean}
                          onChange={e=>{
                            const v=e.target.value;
                            upd(i,{ean:v,status:'empty',errMsg:'',errField:''});
                            // Mobile scanner auto-submit: EAN-8 (8), UPC-A (12), EAN-13 (13)
                            // Scanners paste full code without Enter — auto-trigger on known lengths
                            if(v.length===8||v.length===12||v.length===13){
                              setTimeout(()=>handleEan(i,v.trim()),80);
                            }
                          }}
                          onKeyDown={e=>{
                            if(e.key==='Enter'||e.key==='Tab'){e.preventDefault();handleEan(i,(e.target as HTMLInputElement).value);return;}
                            // Ctrl+D / Cmd+D = fill EAN down into consecutive empty rows (like Excel)
                            if((e.ctrlKey||e.metaKey)&&e.key==='d'){e.preventDefault();const v=row.ean.trim();if(!v)return;
                              setRows(rs=>{const next=[...rs];let j=i+1;// Find contiguous empty EAN rows below
                              while(j<next.length&&!next[j].ean){next[j]={...next[j],ean:v,status:'loading',errMsg:'',errField:''};j++;}
                              // If no empty rows, add one
                              if(j===i+1)next.push({...mk(),ean:v,status:'loading',errMsg:'',errField:''});
                              return next;});
                              // Trigger handleEan for all newly filled rows
                              let j=i+1;const cur=rows;while(j<cur.length&&(!cur[j].ean||cur[j].ean==='')){setTimeout(()=>ERef.current(j,v),80*(j-i));j++;}
                            }
                          }}
                          onPaste={e=>{e.preventDefault();const raw=e.clipboardData.getData('text');const lines=raw.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);if(lines.length>1){// Multi-line EAN paste (Excel column) — fill consecutive rows
                            // First ensure we have enough rows
                            setRows(rs=>{const needed=i+lines.length;const cur=[...rs];while(cur.length<needed)cur.push(mk());return cur;});
                            // Fire all EAN lookups concurrently — seq race is gone, each updates its own row.
                            // Small stagger (20ms) just to avoid hammering API with 20 simultaneous calls.
                            lines.forEach((line,offset)=>{setTimeout(()=>{const ri=i+offset;setRows(rs=>rs.map((r,x)=>x===ri?{...r,ean:line,status:'loading',errMsg:'',errField:''}:r));ERef.current(ri,line);},20*offset);});
                          }else if(lines[0]){upd(i,{ean:lines[0]});setTimeout(()=>handleEan(i,lines[0]),30);}}}
                          onFocus={()=>{setAr(i);setFc('ean');}} placeholder={i===0?'Scan EAN…':''} style={CI()}/>
                        {row.status==='loading'&&<div className="spinner" style={{width:13,height:13,margin:'0 6px',flexShrink:0}}/>}
                      </div>
                    </td>
                    {/* Product */}
                    <td style={{borderBottom:'1px solid #e2e8f0',borderRight:'1px solid #e2e8f0',padding:'2px 10px',color:row.model?'#0f172a':'#cbd5e1',fontWeight:row.model?500:400,verticalAlign:'middle'}}>
                      <div style={{display:'-webkit-box',WebkitLineClamp:2,WebkitBoxOrient:'vertical' as any,overflow:'hidden',fontSize:12,lineHeight:1.35,wordBreak:'break-word'}}>
                        {row.model||'Auto-filled after EAN scan'}
                        {row.isReturn&&row.returnNote&&<div style={{fontSize:10,fontWeight:600,color:'#c2410c',marginTop:1}}>↩ {row.returnNote}</div>}
                      </div>
                    </td>
                    {/* Qty */}
                    <td style={{borderBottom:'1px solid #e2e8f0',borderRight:'1px solid #e2e8f0',textAlign:'center',fontWeight:700,fontSize:14,color:row.qty>0?'#16a34a':'#cbd5e1'}}>{row.qty>0?row.qty:'—'}</td>
                    {/* IMEI — strict 15 digits ALWAYS */}
                    <td style={{borderBottom:'1px solid #e2e8f0',borderRight:'1px solid #e2e8f0',padding:0,background:row.errField==='imei'?'#fff5f5':''}}>
                      <div style={{height:38,outline:eOL('imei'),background:isA&&fc==='imei'?'#fff5f5':'',display:'flex'}}>
                        <input ref={R(i,'imei')} value={row.imei}
                          onChange={e=>{
                            const v=e.target.value;upd(i,{imei:v,errMsg:'',errField:''});
                            // Auto-submit when scanner finishes (exactly 15 digits entered)
                            if(/^\d{15}$/.test(v.trim()))setTimeout(()=>handleImei(i,v.trim()),60);
                          }}
                          onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();handleImei(i,(e.target as HTMLInputElement).value);}if(e.key==='Tab'){e.preventDefault();handleImei(i,(e.target as HTMLInputElement).value);}if(e.key==='Escape')upd(i,{errMsg:'',errField:'',imei:'',status:row.productId?'found':'empty'});}}
                          onPaste={e=>{e.preventDefault();const raw=e.clipboardData.getData('text');const lines=raw.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);if(lines.length>1){// Multi-line paste (Excel column) — fill consecutive rows
                            lines.forEach((line,offset)=>{const ri=i+offset;if(ri<rows.length){upd(ri,{imei:line,errMsg:'',errField:''});setTimeout(()=>handleImei(ri,line),30+offset*80);}});
                          }else if(lines[0]){upd(i,{imei:lines[0]});setTimeout(()=>handleImei(i,lines[0]),30);}}}
                          onFocus={()=>{setAr(i);setFc('imei');}}
                          placeholder="Scan IMEI (15 digits)…"
                          style={CI({fontSize:13,color:row.errField==='imei'?'#dc2626':'#0f172a'})}/>
                      </div>
                    </td>
                    {/* Sr. No. — any text, no restriction */}
                    <td style={{borderBottom:'1px solid #e2e8f0',borderRight:'1px solid #e2e8f0',padding:0}}>
                      <div style={{height:38,outline:eOL('srno'),background:isA&&fc==='srno'?'#eff6ff':'',display:'flex'}}>
                        <input ref={R(i,'srno')} value={row.srno}
                          onChange={e=>upd(i,{srno:e.target.value})}
                          onKeyDown={e=>{if(e.key==='Enter'||e.key==='Tab'){e.preventDefault();handleSrno(i,(e.target as HTMLInputElement).value);}}}
                          onPaste={e=>{e.preventDefault();const raw=e.clipboardData.getData('text');const lines=raw.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);if(lines.length>1){lines.forEach((line,offset)=>{const ri=i+offset;if(ri<rows.length){upd(ri,{srno:line});setTimeout(()=>handleSrno(ri,line),30+offset*80);}});}else if(lines[0]){upd(i,{srno:lines[0]});setTimeout(()=>handleSrno(i,lines[0]),30);}}}
                          onFocus={()=>{setAr(i);setFc('srno');}}
                          placeholder="Serial / any text…"
                          style={CI({fontSize:12,color:'#374151'})}/>
                      </div>
                    </td>
                    {/* IMEI Type */}
                    <td style={{borderBottom:'1px solid #e2e8f0',borderRight:'1px solid #e2e8f0',padding:'0 4px'}}>
                      <select value={row.imeiType||'NIL'} onChange={e=>upd(i,{imeiType:e.target.value})}
                        style={{width:'100%',height:36,border:'none',background:'transparent',fontSize:11,outline:'none',cursor:'pointer',color:row.imeiType&&row.imeiType!=='NIL'?'#2563eb':'#94a3b8',fontWeight:row.imeiType&&row.imeiType!=='NIL'?600:400}}>
                        <option value="NIL">— Standard</option>
                        <option value="OPEN_BOX">📦 Open Box</option>
                        <option value="DEMO">🎯 Demo</option>
                        <option value="SECOND_IMEI">2️⃣ 2nd IMEI</option>
                      </select>
                    </td>
                    {/* Status */}
                    <td style={{borderBottom:'1px solid #e2e8f0',borderRight:'1px solid #e2e8f0',padding:'0 8px',textAlign:'center'}}>
                      {row.errMsg&&<span style={{fontSize:9,background:'#fef2f2',color:'#dc2626',padding:'2px 6px',borderRadius:8,fontWeight:700,cursor:'help',display:'block',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',maxWidth:72}} title={row.errMsg}>✕ Error</span>}
                      {!row.errMsg&&row.status==='saved'&&row.isReturn&&<span title={row.returnNote} style={{fontSize:10,background:'#ffedd5',color:'#c2410c',padding:'2px 8px',borderRadius:10,fontWeight:700,cursor:'help'}}>↩ RETURN</span>}
                      {!row.errMsg&&row.status==='saved'&&!row.isReturn&&<span style={{fontSize:10,background:'#dcfce7',color:'#15803d',padding:'2px 8px',borderRadius:10,fontWeight:700}}>{row.imeiRequired?'✓ IMEI':row.srnoRequired?'✓ S/N':'✓'}</span>}
                      {!row.errMsg&&row.status==='found'&&row.imeiRequired&&<span style={{fontSize:10,background:'#fef9c3',color:'#92400e',padding:'2px 8px',borderRadius:10,fontWeight:700}}>⚠ IMEI</span>}
                      {!row.errMsg&&row.status==='found'&&!row.imeiRequired&&row.srnoRequired&&<span style={{fontSize:10,background:'#fed7aa',color:'#9a3412',padding:'2px 8px',borderRadius:10,fontWeight:700}}>⚠ S/N</span>}
                      {row.status==='not_found'&&<button onClick={()=>{setDrawer(row.ean);setDf(d=>({...d,ean:row.ean}));}} title="Add this product to Product Master" style={{fontSize:10,background:'#fef2f2',color:'#dc2626',padding:'2px 8px',borderRadius:10,border:'1px solid #fecaca',cursor:'pointer',fontWeight:700}}>+ New EAN</button>}
                    </td>
                    {/* Delete */}
                    <td style={{borderBottom:'1px solid #e2e8f0',padding:0,textAlign:'center'}}>
                      <button onClick={()=>del(i)} title="Delete row"
                        style={{width:40,height:38,border:'none',background:'none',cursor:'pointer',color:'#94a3b8',display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto',transition:'color .1s'}}
                        onMouseEnter={e=>(e.currentTarget as HTMLElement).style.color='#dc2626'} onMouseLeave={e=>(e.currentTarget as HTMLElement).style.color='#94a3b8'}>
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {/* ── MOBILE CARD VIEW ── */}
          {isMobile&&(
            <div style={{padding:`${M.pad}px ${M.pad}px 150px`}}>
              <div data-keep-row style={{display:'flex',alignItems:'baseline',justifyContent:'space-between',margin:'2px 2px 10px'}}>
                <div style={{fontSize:15,fontWeight:700,color:M.color.ink}}>Scan products</div>
                <div style={{fontSize:12,color:M.color.muted}}>{sv.length} ready · {sv.reduce((t,r)=>t+r.qty,0)} units</div>
              </div>
              {rows.map((row,i)=>{
                const isDone=row.status==='saved';
                const hasErr=!!row.errMsg;
                const needsImei=row.status==='found'&&row.imeiRequired;
                const needsSrno=row.status==='found'&&row.srnoRequired&&!row.imeiRequired;
                if(row.status==='empty'&&i>0&&!rows[i-1]?.productId)return null;
                return(
                  <div key={row.id} style={{margin:'0 0 12px 0',border:`2px solid ${hasErr?'#fca5a5':isDone?'#86efac':'#e2e8f0'}`,borderRadius:14,background:hasErr?'#fff5f5':isDone?'#f0fdf4':'#fff',overflow:'hidden'}}>
                    <div style={{padding:'8px 14px',background:isDone?'#dcfce7':hasErr?'#fee2e2':'#f8fafc',display:'flex',alignItems:'center',gap:8,borderBottom:'1px solid rgba(0,0,0,.06)'}}>
                      <span style={{fontSize:12,fontWeight:700,color:'#94a3b8'}}>#{i+1}</span>
                      {isDone&&!row.isReturn&&<span style={{fontSize:11,background:'#16a34a',color:'#fff',padding:'2px 10px',borderRadius:20,fontWeight:700}}>{row.imei?'✓ IMEI':'✓ Done'}</span>}
                      {isDone&&row.isReturn&&<span style={{fontSize:11,background:'#ea580c',color:'#fff',padding:'2px 10px',borderRadius:20,fontWeight:700}}>↩ RETURN</span>}
                      {needsImei&&<span style={{fontSize:11,background:'#f59e0b',color:'#fff',padding:'2px 10px',borderRadius:20,fontWeight:700}}>⚠ Scan IMEI</span>}
                      {needsSrno&&<span style={{fontSize:11,background:'#f97316',color:'#fff',padding:'2px 10px',borderRadius:20,fontWeight:700}}>⚠ Sr. No.</span>}
                      {hasErr&&<span style={{fontSize:11,background:'#dc2626',color:'#fff',padding:'2px 10px',borderRadius:20,fontWeight:700}}>✕ Error</span>}
                      <div style={{flex:1}}/>
                      <button onClick={()=>setRows(rs=>{const n=[...rs];n.splice(i,1);return n.length?n:[mk()];})} style={{width:30,height:30,border:'1px solid #fca5a5',borderRadius:8,background:'#fef2f2',color:'#dc2626',fontSize:14,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center'}}>✕</button>
                    </div>
                    <div style={{padding:'12px 14px',borderBottom:row.productId?'1px solid #f1f5f9':'none'}}>
                      <div style={{fontSize:10,fontWeight:700,color:'#94a3b8',marginBottom:5,textTransform:'uppercase',letterSpacing:'.06em'}}>EAN / Barcode</div>
                      <input ref={R(i,'ean')} value={row.ean} inputMode="numeric" autoComplete="off"
                        onChange={e=>{const v=e.target.value;upd(i,{ean:v,status:'empty',errMsg:'',errField:''});if(v.length===8||v.length===12||v.length===13){setTimeout(()=>handleEan(i,v.trim()),80);}}}
                        onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();handleEan(i,(e.target as HTMLInputElement).value);}}}
                        placeholder="Scan or type barcode..."
                        style={{width:'100%',height:52,fontSize:18,padding:'0 14px',border:'1.5px solid #d0d5dd',borderRadius:10,boxSizing:'border-box',outline:'none',WebkitAppearance:'none'}}
                      />
                      {row.model&&<div style={{marginTop:8,fontSize:14,fontWeight:700,color:'#0f172a'}}>{row.model}</div>}
                      {row.isReturn&&row.returnNote&&<div style={{marginTop:4,fontSize:12,fontWeight:600,color:'#c2410c'}}>↩ {row.returnNote}</div>}
                      {row.brand&&<div style={{fontSize:12,color:'#64748b'}}>{row.brand} · EAN: {row.ean}</div>}
                      {row.status==='not_found'&&<div style={{marginTop:6,fontSize:13,color:'#dc2626'}}>✕ Not found in Product Master</div>}
                      {row.status==='loading'&&<div style={{marginTop:6,fontSize:13,color:'#2563eb'}}>🔍 Looking up...</div>}
                    </div>
                    {row.productId&&(
                      <div style={{padding:'12px 14px'}}>
                        <div style={{fontSize:10,fontWeight:700,color:'#dc2626',marginBottom:5,textTransform:'uppercase',letterSpacing:'.06em'}}>IMEI (15 digits)</div>
                            <input ref={R(i,'imei')} value={row.imei} inputMode="numeric" autoComplete="off"
                              onChange={e=>{const v=e.target.value;upd(i,{imei:v,errMsg:'',errField:''});if(/^\d{15}$/.test(v.trim()))setTimeout(()=>handleImei(i,v.trim()),60);}}
                              onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();handleImei(i,(e.target as HTMLInputElement).value);}}}
                              placeholder="Scan IMEI..."
                              style={{width:'100%',height:52,fontSize:18,padding:'0 14px',border:`1.5px solid ${row.errField==='imei'?'#dc2626':'#d0d5dd'}`,borderRadius:10,boxSizing:'border-box',outline:'none',WebkitAppearance:'none'}}
                            />
                        <div style={{fontSize:10,fontWeight:700,color:'#0ea5e9',marginBottom:5,marginTop:10,textTransform:'uppercase',letterSpacing:'.06em'}}>Serial / Sr. No.</div>
                            <input ref={R(i,'srno')} value={row.srno} autoComplete="off"
                              onChange={e=>upd(i,{srno:e.target.value})}
                              onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();handleSrno(i,(e.target as HTMLInputElement).value);}}}
                              onBlur={e=>{if(e.target.value.trim())handleSrno(i,e.target.value.trim());}}
                              placeholder="Enter serial/box number..."
                              style={{width:'100%',height:52,fontSize:16,padding:'0 14px',border:`1.5px solid ${row.errField==='srno'?'#dc2626':'#d0d5dd'}`,borderRadius:10,boxSizing:'border-box',outline:'none',WebkitAppearance:'none'}}
                            />
                        {row.errMsg&&<div style={{marginTop:8,fontSize:13,color:'#dc2626',fontWeight:600}}>✕ {row.errMsg}</div>}
                      </div>
                    )}
                  </div>
                );
              })}
              <button onClick={()=>setRows(r=>[...r,mk()])} style={{width:'100%',height:56,border:'2px dashed #cbd5e1',borderRadius:14,background:'#f8fafc',fontSize:16,color:'#64748b',cursor:'pointer',fontWeight:600,marginTop:4}}>+ Add Next Product</button>
            </div>
          )}
        </div>

        {/* Live Summary — desktop only; the phone footer shows the totals */}
        <div style={{width:240,borderLeft:'1px solid #e2e8f0',background:'#fff',display:isMobile?'none':'flex',flexDirection:'column',flexShrink:0}}>
          <div style={{padding:'10px 14px 8px',borderBottom:'1px solid #f1f5f9'}}>
            <div style={{fontSize:9,fontWeight:800,color:'#94a3b8',textTransform:'uppercase',letterSpacing:'.1em'}}>STOCK RECEIVED — {date}</div>
            {supp?<div style={{fontSize:11,color:'#2563eb',fontWeight:600,marginTop:2}}>↑ {toT(supp)}</div>:<div style={{fontSize:10,color:'#cbd5e1',marginTop:2}}>No supplier selected</div>}
          </div>
          <div style={{flex:1,overflowY:'auto',padding:'6px 0'}}>
            {sm.length===0?<div style={{padding:'20px 14px',textAlign:'center',color:'#cbd5e1',fontSize:12}}>Scan products to see summary</div>
              :sm.map((s:any)=>(
              <div key={s.m} style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'5px 14px',fontSize:12}}>
                <div style={{
                  display:'-webkit-box',WebkitLineClamp:2,
                  WebkitBoxOrient:'vertical' as any,
                  overflow:'hidden',fontSize:10,lineHeight:1.3,
                  wordBreak:'break-word',flex:1,minWidth:0,color:'#374151',
                }}>{s.m}</div>
                <span style={{fontWeight:700,color:'#16a34a',flexShrink:0,marginLeft:6}}>{s.q}</span>
              </div>
            ))}
          </div>
          {tot>0&&<div style={{padding:'10px 14px',borderTop:'1px solid #f1f5f9',display:'flex',justifyContent:'space-between',fontSize:13,fontWeight:800}}><span style={{color:'#0f172a'}}>Grand Total</span><span style={{color:'#16a34a'}}>{tot}</span></div>}
        </div>
      </div>

      {/* New Product Drawer */}
      {drawer&&(
        <div style={{position:'fixed',inset:0,zIndex:300,display:'flex',justifyContent:'flex-end'}}>
          <div style={{position:'absolute',inset:0,background:'rgba(0,0,0,.22)'}} onClick={()=>setDrawer(null)}/>
          <div style={{width:380,background:'#fff',boxShadow:'-8px 0 40px rgba(0,0,0,.15)',display:'flex',flexDirection:'column',position:'relative',zIndex:1,borderRadius:'16px 0 0 16px'}}>
            <div style={{padding:'16px 20px',borderBottom:'1px solid #e2e8f0'}}>
              <div style={{fontSize:15,fontWeight:800,color:'#0f172a'}}>New Product Detected</div>
              <div style={{fontSize:12,color:'#94a3b8',marginTop:2}}>EAN <strong style={{color:'#2563eb',fontFamily:'monospace'}}>{drawer}</strong></div>
            </div>
            <div style={{flex:1,overflow:'auto',padding:'16px 20px'}}>
              {dfErr&&<div style={{background:'#fef2f2',border:'1px solid #fecaca',color:'#dc2626',borderRadius:8,padding:'8px 10px',fontSize:12,fontWeight:600,marginBottom:12}}>{dfErr}</div>}
              {(()=>{
                const L=(t:string)=><label style={{fontSize:10,fontWeight:700,color:'#64748b',textTransform:'uppercase',letterSpacing:'.06em',display:'block',marginBottom:4}}>{t} <span style={{color:'#dc2626'}}>*</span></label>;
                const st={width:'100%',height:36,padding:'0 10px',border:'1.5px solid #d0d5dd',borderRadius:7,fontSize:13,outline:'none',boxSizing:'border-box' as const,background:'#fff'};
                const f=(k:keyof typeof df,v:string)=>{setDf(d=>({...d,[k]:v}));setDfErr('');};
                return(<>
                  <div style={{marginBottom:12}}>{L('Product Name')}<input value={df.model} onChange={e=>f('model',e.target.value)} style={st}/></div>
                  <div style={{marginBottom:12}}>{L('Brand')}
                    <select value={df.brand} onChange={e=>f('brand',e.target.value)} style={st}>
                      <option value="">Select brand…</option>
                      {dfMeta.brands.map(b=><option key={b.id} value={b.name}>{b.name}</option>)}
                    </select>
                  </div>
                  <div style={{marginBottom:12}}>{L('Category')}
                    <select value={df.cat} onChange={e=>f('cat',e.target.value)} style={st}>
                      <option value="">Select category…</option>
                      {dfMeta.cats.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10,marginBottom:12}}>
                    <div>{L('MRP ₹')}<input type="number" min="1" value={df.mrp} onChange={e=>f('mrp',e.target.value)} style={st}/></div>
                    <div>{L('Cost ₹')}<input type="number" min="1" value={df.cost} onChange={e=>f('cost',e.target.value)} style={st}/></div>
                  </div>
                  <div style={{marginBottom:12}}>{L('GST %')}<input type="number" value={df.gst} onChange={e=>f('gst',e.target.value)} style={st}/></div>
                </>);
              })()}
              {/* Tracking: IMEI for phones/tablets, Sr. No. for everything else that has one
                  (speakers, laptops, watches, TVs…). One or the other — ticking one clears the other. */}
              <div style={{border:'1px solid #e2e8f0',borderRadius:10,padding:'10px 12px',marginBottom:20,display:'grid',gap:10}}>
                <div style={{fontSize:10,fontWeight:700,color:'#64748b',textTransform:'uppercase',letterSpacing:'.06em'}}>Unit tracking</div>
                <label style={{display:'flex',alignItems:'flex-start',gap:8,cursor:'pointer'}}>
                  <input type="checkbox" checked={df.imei} onChange={e=>setDf(d=>({...d,imei:e.target.checked,srno:e.target.checked?false:d.srno}))} style={{width:16,height:16,marginTop:1,accentColor:'#2563eb'}}/>
                  <span style={{fontSize:13,color:'#374151',fontWeight:500,lineHeight:1.35}}>Requires IMEI tracking<span style={{display:'block',fontSize:11,color:'#94a3b8',fontWeight:400}}>Phones and tablets</span></span>
                </label>
                <label style={{display:'flex',alignItems:'flex-start',gap:8,cursor:'pointer'}}>
                  <input type="checkbox" checked={df.srno} onChange={e=>setDf(d=>({...d,srno:e.target.checked,imei:e.target.checked?false:d.imei}))} style={{width:16,height:16,marginTop:1,accentColor:'#ea580c'}}/>
                  <span style={{fontSize:13,color:'#374151',fontWeight:500,lineHeight:1.35}}>Requires Sr. No. tracking<span style={{display:'block',fontSize:11,color:'#94a3b8',fontWeight:400}}>Speakers, laptops, watches, TVs… — Sr. No. is asked at every Stock In / Stock Out</span></span>
                </label>
              </div>
              <button onClick={saveNewProduct} disabled={dfBusy} style={{width:'100%',height:42,border:'none',borderRadius:8,background:'#2563eb',color:'#fff',fontSize:14,fontWeight:700,cursor:'pointer'}}>{dfBusy?'Saving…':'Save & Continue'}</button>
            </div>
          </div>
        </div>
      )}
      {sModal&&<SM name={sModal} onSave={async s=>{await resolveSupp(sModal,s);setSModal(null);}} onSkip={()=>setSModal(null)}/>}

      {/* Camera scanning — renders only inside the Android app. */}
      {/* Totals and Save stay reachable without scrolling a long scan list. */}
      {isMobile && (
        <MScanFooter items={sv.length} units={sv.reduce((t,r)=>t+r.qty,0)}
          onSave={commit} saving={busy} saveLabel={editMode?'Update':'Save'} />
      )}

      <ScanButton onScan={scanFromCamera}/>
    </div>
  );
}

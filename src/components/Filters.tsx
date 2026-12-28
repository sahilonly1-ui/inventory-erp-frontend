/**
 * The one filter look for the whole ERP (IMEI Tracker's design). Every list screen uses these,
 * so a new tab or a changed screen looks like the rest:
 *
 *   <SearchBox … />                       full-width search line
 *   <FilterRow>                           the line of pills under it
 *     <FilterPill label="Brand" … />        one choice from a list
 *     <TogglePill on=… >Label</TogglePill>  on / off, or one of a few views with counts
 *     <DatePill … />                        one day
 *     <SortPill … />                        order of the list
 *     <ClearPill … />                       shown only while something is filtered
 *   </FilterRow>
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useIsPhone, MSheet, MSheetOption } from '../mobile/ui';

const svg = (d: ReactNode) => <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">{d}</svg>;
export const FilterIcon = {
  status:   svg(<><circle cx="12" cy="12" r="10"/><path d="M12 8v4l3 3"/></>),
  type:     svg(<><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></>),
  swiped:   svg(<><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></>),
  activated: svg(<><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></>),
  brand:    svg(<><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></>),
  category: svg(<><path d="M12 2 2 7l10 5 10-5-10-5z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/></>),
  stock:    svg(<><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/></>),
  store:    svg(<><path d="M3 9 5 3h14l2 6"/><path d="M4 9v12h16V9"/><path d="M9 21v-6h6v6"/></>),
  sort:     svg(<><path d="M7 4v16"/><path d="m3 8 4-4 4 4"/><path d="M17 20V4"/><path d="m21 16-4 4-4-4"/></>),
  show:     svg(<path d="M22 3H2l8 9.5V19l4 2v-8.5z"/>),
  drop:     svg(<><path d="m22 17-8.5-8.5-5 5L2 7"/><path d="M16 17h6v-6"/></>),
  person:   svg(<><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>),
};

/** The pill itself: blue when it filters something, white when not. */
export const pillStyle = (active: boolean, tone: 'blue' | 'amber' | 'red' | 'green' = 'blue'): CSSProperties => {
  const t = { blue: ['#2563eb', '#eff6ff', '#1d4ed8'], amber: ['#d97706', '#fffbeb', '#b45309'], red: ['#dc2626', '#fef2f2', '#dc2626'], green: ['#16a34a', '#f0fdf4', '#15803d'] }[tone];
  return {
    display: 'inline-flex', alignItems: 'center', gap: 6, width: 'auto', flex: '0 0 auto', maxWidth: '100%', boxSizing: 'border-box',
    height: 34, minHeight: 34, padding: '0 12px', margin: 0,
    border: `1.5px solid ${active ? t[0] : '#e2e8f0'}`, borderRadius: 20,
    background: active ? t[1] : '#fff', color: active ? t[2] : '#64748b',
    fontSize: 12, fontWeight: active ? 700 : 500, lineHeight: 1.2, cursor: 'pointer', whiteSpace: 'nowrap', transition: 'all .15s',
  };
};

export type FilterOption = [value: string, label: string];

const SEARCH_FROM = 12;   // lists longer than this get a search box

export function FilterPill({ label, value, options, onChange, icon, defaultValue = '', required = false, title }: {
  label: string;
  value: string;
  options: FilterOption[];
  onChange: (v: string) => void;
  icon?: ReactNode;
  /** The value that means "not filtered" (also what ✕ goes back to). */
  defaultValue?: string;
  /** Something is always picked (e.g. the category of a sheet): no ✕. */
  required?: boolean;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [right, setRight] = useState(false);
  const [find, setFind] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const phone = useIsPhone();
  const close = () => { setOpen(false); setFind(''); };
  useEffect(() => {
    // On a phone the options live in a sheet outside this element, so an
    // outside-click here would close it before the tap on an option lands.
    if (phone || !open) return;
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', down); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [phone, open]);

  const active = required || value !== defaultValue;
  const text = value === '' && defaultValue === '' && !required ? label : (options.find(([v]) => v === value)?.[1] ?? label);
  const plain = (l: string) => l.replace(/^● /, '');
  const pick = (v: string) => { onChange(v); close(); };
  const long = options.length > SEARCH_FROM;
  const words = find.trim().toLowerCase();
  const list = words ? options.filter(([, l]) => l.toLowerCase().includes(words)) : options;
  const toggle = () => {
    // Near the right edge the list opens leftwards, so it never runs off the screen.
    const r = ref.current?.getBoundingClientRect();
    setRight(!!r && r.left + 260 > window.innerWidth);
    open ? close() : setOpen(true);
  };
  const search = long && (
    <input value={find} onChange={e => setFind(e.target.value)} autoFocus={!phone} aria-label={`Search ${label}`} placeholder={`Search ${label.toLowerCase()}…`}
      onKeyDown={e => { if (e.key === 'Enter' && words && list.length) pick(list[0][0]); }}
      style={{ width: '100%', height: phone ? 44 : 32, padding: '0 10px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: phone ? 16 : 12, outline: 'none', background: '#fff', boxSizing: 'border-box', color: '#0f172a' }} />
  );

  return (
    <div ref={ref} style={{ position: 'relative', flex: '0 0 auto', maxWidth: '100%' }}>
      <button type="button" onClick={toggle} aria-haspopup="listbox" aria-expanded={open} aria-label={text === label ? label : `${label}: ${plain(text)}`} title={title} style={pillStyle(active)}>
        {icon && <span style={{ color: active ? '#2563eb' : '#94a3b8', display: 'flex', alignItems: 'center', flex: 'none' }}>{icon}</span>}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 220 }}>{plain(text)}</span>
        {active && !required
          ? <span title="Clear" onClick={e => { e.stopPropagation(); close(); onChange(defaultValue); }} style={{
              marginLeft: 2, width: 16, height: 16, borderRadius: '50%', background: '#bfdbfe', color: '#1d4ed8', flex: 'none',
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, fontWeight: 800, lineHeight: 1 }}>✕</span>
          : <span style={{ fontSize: 9, color: active ? '#2563eb' : '#94a3b8', marginLeft: 2, flex: 'none' }}>▼</span>}
      </button>
      {open && phone && (
        <MSheet title={label} onClose={close}>
          {search && <div style={{ padding: '4px 4px 8px' }}>{search}</div>}
          {list.map(([v, l]) => <MSheetOption key={v} label={plain(l)} selected={value === v} onClick={() => pick(v)} />)}
          {!list.length && <div style={{ padding: 14, color: '#94a3b8', fontSize: 14 }}>No matches</div>}
        </MSheet>
      )}
      {open && !phone && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 6px)', ...(right ? { right: 0 } : { left: 0 }), zIndex: 300, minWidth: 190, width: 'max-content', maxWidth: 320,
          background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,.1)', overflow: 'hidden',
        }}>
          {search && <div style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>{search}</div>}
          <div role="listbox" aria-label={label} style={{ maxHeight: 320, overflowY: 'auto', overscrollBehavior: 'contain' }}>
            {list.map(([v, l]) => (
              <button type="button" role="option" aria-selected={value === v} key={v} onClick={() => pick(v)} style={{
                display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '9px 14px', border: 'none', borderRadius: 0, textAlign: 'left',
                background: value === v ? '#eff6ff' : '#fff', color: value === v ? '#1d4ed8' : '#374151',
                fontSize: 12, fontWeight: value === v ? 700 : 400, cursor: 'pointer', borderBottom: '1px solid #f8fafc',
              }}>
                <span style={{ width: 10, flex: 'none', color: '#2563eb', fontSize: 10 }}>{value === v ? '✓' : ''}</span>{l}
              </button>
            ))}
            {!list.length && <div style={{ padding: '10px 14px', color: '#94a3b8', fontSize: 12 }}>No matches</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** The order of the list. Neutral while it is the usual order. */
export function SortPill({ value, options, onChange, defaultValue }: { value: string; options: FilterOption[]; onChange: (v: string) => void; defaultValue: string }) {
  return <FilterPill label="Sort" value={value} options={options} onChange={onChange} defaultValue={defaultValue} icon={FilterIcon.sort} title="Sort the list" />;
}

/** On / off, or one of a few views side by side (with their counts). */
export function TogglePill({ on, onClick, children, tone, title }: { on: boolean; onClick: () => void; children: ReactNode; tone?: 'blue' | 'amber' | 'red' | 'green'; title?: string }) {
  return <button type="button" aria-pressed={on} title={title} onClick={onClick} style={pillStyle(on, tone)}>{children}</button>;
}

/** One day; empty = every day. */
export function DatePill({ value, onChange, title, max }: { value: string; onChange: (v: string) => void; title?: string; max?: string }) {
  return (
    <span style={{ ...pillStyle(!!value), padding: '0 8px 0 12px', cursor: 'default' }}>
      <input type="date" value={value} max={max} title={title} aria-label={title ?? 'Date'} onChange={e => onChange(e.target.value)}
        style={{ width: 'auto', minWidth: 0, height: 28, minHeight: 0, padding: 0, margin: 0, border: 'none', background: 'transparent', boxShadow: 'none', outline: 'none', color: 'inherit', fontSize: 12, fontWeight: 'inherit' as CSSProperties['fontWeight'], cursor: 'pointer' }} />
      {value && <button type="button" onClick={() => onChange('')} aria-label="Clear date" style={{ width: 16, height: 16, minHeight: 0, padding: 0, border: 'none', borderRadius: '50%', background: '#bfdbfe', color: '#1d4ed8', fontSize: 9, fontWeight: 800, lineHeight: 1, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>✕</button>}
    </span>
  );
}

export function ClearPill({ onClick, children = 'Clear all' }: { onClick: () => void; children?: ReactNode }) {
  return <button type="button" onClick={onClick} style={{ ...pillStyle(true, 'red'), border: '1.5px solid #fca5a5', fontWeight: 600, padding: '0 14px', gap: 5 }}><span>✕</span>{children}</button>;
}

/** The line of pills; wraps on a phone. */
export function FilterRow({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return <div data-keep-row style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', ...style }}>{children}</div>;
}

export function SearchBox({ value, onChange, placeholder, style }: { value: string; onChange: (v: string) => void; placeholder: string; style?: CSSProperties }) {
  const phone = useIsPhone();
  return (
    <div style={{ position: 'relative', marginBottom: 10, ...style }}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2" aria-hidden="true"
        style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}>
        <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
      </svg>
      <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} inputMode="search" enterKeyHint="search"
        style={{ width: '100%', height: phone ? 44 : 36, padding: `0 ${value ? 34 : 10}px 0 34px`, border: '1.5px solid #e2e8f0', borderRadius: 8, fontSize: 13, outline: 'none', background: '#fff', boxSizing: 'border-box', color: '#0f172a' }}
        onFocus={e => { e.target.style.borderColor = '#2563eb'; }} onBlur={e => { e.target.style.borderColor = '#e2e8f0'; }} />
      {value && <button type="button" onClick={() => onChange('')} aria-label="Clear search" style={{
        position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', width: 18, height: 18, minHeight: 0, padding: 0, borderRadius: '50%', border: 'none',
        background: '#e2e8f0', color: '#64748b', fontSize: 11, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>✕</button>}
    </div>
  );
}

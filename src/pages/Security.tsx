import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import qrcode from 'qrcode-generator';
import { api, setAccessToken, setRefreshToken } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { M, MPill, useIsPhone } from '../mobile/ui';
import { biometricEnabled, disableBiometric } from '../native/biometric';

// A person's own password and two-step sign-in. Opened from the menu, and shown in
// place of every page (forced) once an administrator requires it of everyone.

export const PASSWORD_RULE = 'At least 12 characters with a capital letter, a small letter, a number and a special character such as ! or @.';
export const strongPassword = (p: string) => p.length >= 12 && p.length <= 128 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9\s]/.test(p);

const card: React.CSSProperties = { background: M.color.surface, border: `1px solid ${M.color.line}`, borderRadius: 12, padding: 18, marginBottom: 14 };
const field: React.CSSProperties = { width: '100%', height: 44, padding: '0 12px', boxSizing: 'border-box', border: '1.5px solid #cbd5e1', borderRadius: 9, fontSize: 15, color: '#0f172a', background: '#fff' };
const label: React.CSSProperties = { display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', margin: '0 0 5px' };
const main: React.CSSProperties = { height: 44, padding: '0 18px', border: 'none', borderRadius: 9, background: '#2563eb', color: '#fff', fontSize: 14.5, fontWeight: 700, cursor: 'pointer' };
const plain: React.CSSProperties = { ...main, background: '#fff', color: '#334155', border: '1px solid #cbd5e1' };
const note: React.CSSProperties = { fontSize: 13.5, color: '#64748b', lineHeight: 1.5 };
const Err = ({ text }: { text: string }) => (text ? <div role="alert" style={{ fontSize: 13.5, color: '#dc2626' }}>{text}</div> : null);

type Tokens = { accessToken: string; refreshToken: string };
const post = <T,>(path: string, body: unknown) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });

export default function Security({ forced = false }: { forced?: boolean }) {
  const { user, renewSession, logout } = useAuth();
  const navigate = useNavigate();
  const isPhone = useIsPhone();
  const [codes, setCodes] = useState<string[] | null>(null);
  const s = user?.security;
  // The new login is stored at once, but the profile is read again only after the
  // codes are kept: that closes this screen when it is a required set-up.
  if (!user || !s) return <div style={{ padding: 24, ...note }}>Loading…</div>;
  const body = (
    <div style={{ width: '100%', maxWidth: 560, margin: '0 auto', padding: isPhone ? 14 : '24px 20px', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginBottom: 14 }}>
        <div style={{ flex: 1 }}>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: '#0f172a', margin: 0 }}>{forced ? 'Secure your sign-in' : 'Sign-in security'}</h1>
          <div style={{ ...note, marginTop: 4 }}>{forced ? 'Your administrator requires this for everyone. It takes about two minutes, then the ERP opens.' : user.email}</div>
        </div>
        {forced && <button style={{ ...plain, height: 36, padding: '0 12px', fontSize: 13 }} onClick={() => { logout(); navigate('/login'); }}>Sign out</button>}
      </div>
      {codes ? <Recovery codes={codes} onDone={() => { setCodes(null); void renewSession(); }} /> : <>
        <Password ok={s.passwordOk} step={forced ? '1. ' : ''} />
        {(!forced || s.passwordOk) ? <TwoStep on={s.twoStep} step={forced ? '2. ' : ''} onCodes={(c, t) => { setAccessToken(t.accessToken); setRefreshToken(t.refreshToken); setCodes(c); }} />
          : <div style={{ ...card, color: M.color.muted, fontWeight: 700 }}>2. Two-step sign-in <span style={{ fontWeight: 400 }}>(after the password)</span></div>}
      </>}
    </div>);
  return forced ? <div style={{ minHeight: '100dvh', background: '#f8fafc', paddingTop: 'env(safe-area-inset-top)' }}>{body}</div> : body;
}

function Password({ ok, step }: { ok: boolean; step: string }) {
  const { user, renewSession } = useAuth();
  const [open, setOpen] = useState(!ok);
  const [now, setNow] = useState(''); const [next, setNext] = useState(''); const [again, setAgain] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [done, setDone] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    if (!strongPassword(next)) return setErr(PASSWORD_RULE);
    if (next !== again) return setErr('The two new passwords are not the same.');
    setBusy(true);
    try {
      const t = await post<Tokens>('/auth/change-password', { currentPassword: now, newPassword: next });
      if (biometricEnabled()) await disableBiometric();   // the fingerprint holds the old password
      await renewSession(t); setDone(true); setOpen(false); setNow(''); setNext(''); setAgain('');
    } catch (e: any) { setErr(e?.message || 'Could not save'); } finally { setBusy(false); }
  };
  return (
    <div style={card}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><div style={{ flex: 1, fontWeight: 800, fontSize: 16 }}>{step}Password</div>{ok ? <MPill tone="good">Up to date</MPill> : <MPill tone="warn">Needs a new one</MPill>}</div>
      {done && <div style={{ ...note, color: '#15803d', marginTop: 6 }}>Password changed. Other devices were signed out.</div>}
      {!open ? <button style={{ ...plain, marginTop: 12 }} onClick={() => { setOpen(true); setDone(false); }}>Change password</button> : (
        <form onSubmit={save} style={{ display: 'grid', gap: 12, marginTop: 12 }}>
          <input type="text" name="username" autoComplete="username" value={user?.email ?? ''} readOnly hidden />
          <div><label style={label} htmlFor="pw0">Current password</label><input id="pw0" style={field} type="password" autoComplete="current-password" required value={now} onChange={e => setNow(e.target.value)} /></div>
          <div><label style={label} htmlFor="pw1">New password</label><input id="pw1" style={field} type="password" autoComplete="new-password" required value={next} onChange={e => setNext(e.target.value)} /><div style={{ ...note, fontSize: 12.5, marginTop: 4 }}>{PASSWORD_RULE} It must be changed once a year.</div></div>
          <div><label style={label} htmlFor="pw2">New password again</label><input id="pw2" style={field} type="password" autoComplete="new-password" required value={again} onChange={e => setAgain(e.target.value)} /></div>
          <Err text={err} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><button style={main} disabled={busy}>{busy ? 'Saving…' : 'Save new password'}</button>{ok && <button type="button" style={plain} onClick={() => setOpen(false)}>Cancel</button>}</div>
        </form>)}
    </div>);
}

function TwoStep({ on, step, onCodes }: { on: boolean; step: string; onCodes: (c: string[], t: Tokens) => void }) {
  const isPhone = useIsPhone();
  const [open, setOpen] = useState(!on);
  const [pw, setPw] = useState(''); const [old, setOld] = useState('');
  const [secret, setSecret] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [copied, setCopied] = useState(false);
  const run = async (e: FormEvent, fn: () => Promise<void>) => { e.preventDefault(); setErr(''); setBusy(true); try { await fn(); } catch (x: any) { setErr(x?.message || 'Failed'); } finally { setBusy(false); } };
  const qr = secret ? (() => { const q = qrcode(0, 'M'); q.addData(secret.uri); q.make(); return q.createDataURL(5, 12); })() : '';
  return (
    <div style={card}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><div style={{ flex: 1, fontWeight: 800, fontSize: 16 }}>{step}Two-step sign-in</div>{on ? <MPill tone="good">On</MPill> : <MPill tone="warn">Off</MPill>}</div>
      <div style={{ ...note, marginTop: 6 }}>After your password, the ERP asks for a 6-digit code from an app on your phone.</div>
      {!open ? <button style={{ ...plain, marginTop: 12 }} onClick={() => setOpen(true)}>Move to a new phone</button>
        : !secret ? (
          <form style={{ display: 'grid', gap: 12, marginTop: 12 }} onSubmit={e => run(e, async () => { setSecret(await post('/auth/two-step/start', { password: pw, code: old || undefined })); setPw(''); setOld(''); })}>
            <div style={note}>Install Google Authenticator or Microsoft Authenticator on your phone first.</div>
            <div><label style={label} htmlFor="ts0">Your password</label><input id="ts0" style={field} type="password" autoComplete="current-password" required value={pw} onChange={e => setPw(e.target.value)} /></div>
            {on && <div><label style={label} htmlFor="ts1">Code from the old phone, or a recovery code</label><input id="ts1" style={field} required autoComplete="one-time-code" value={old} onChange={e => setOld(e.target.value)} /></div>}
            <Err text={err} />
            <div><button style={main} disabled={busy}>{busy ? 'Please wait…' : 'Continue'}</button></div>
          </form>)
          : (
            <form style={{ display: 'grid', gap: 12, marginTop: 12 }} onSubmit={e => run(e, async () => { const r = await post<{ recoveryCodes: string[] } & Tokens>('/auth/two-step/confirm', { code }); onCodes(r.recoveryCodes, r); })}>
              {isPhone && <a style={{ ...plain, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }} href={secret.uri}>Open the authenticator app</a>}
              <div style={note}>{isPhone ? 'Or scan this from another phone:' : 'In the app press +, then "Scan a QR code":'}</div>
              <img src={qr} alt="QR code for the authenticator app" style={{ width: 200, height: 200, justifySelf: 'center', imageRendering: 'pixelated' }} />
              <div style={{ ...note, overflowWrap: 'anywhere' }}>Cannot scan? Choose "Enter a setup key" and type <b style={{ color: '#0f172a', fontFamily: 'monospace' }}>{secret.secret.match(/.{4}/g)!.join(' ')}</b>{' '}
                <button type="button" style={{ border: 'none', background: 'none', color: '#2563eb', fontWeight: 700, padding: 0, cursor: 'pointer' }} onClick={() => navigator.clipboard?.writeText(secret.secret).then(() => setCopied(true)).catch(() => {})}>{copied ? 'Copied' : 'Copy'}</button></div>
              <div><label style={label} htmlFor="ts2">6-digit code the app shows now</label><input id="ts2" style={{ ...field, fontSize: 20, letterSpacing: 4, textAlign: 'center' }} inputMode="numeric" autoComplete="one-time-code" maxLength={7} required value={code} onChange={e => setCode(e.target.value)} /></div>
              <Err text={err} />
              <div><button style={main} disabled={busy || code.replace(/\s/g, '').length < 6}>{busy ? 'Checking…' : 'Turn on'}</button></div>
            </form>)}
    </div>);
}

function Recovery({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [kept, setKept] = useState(false); const [copied, setCopied] = useState(false);
  return (
    <div style={card}>
      <div style={{ fontWeight: 800, fontSize: 16, color: '#15803d' }}>Two-step sign-in is on</div>
      <div style={{ ...note, margin: '6px 0 12px' }}>Write these recovery codes on paper and keep them safe, not on this phone. Each one signs you in once if you lose the phone. They are shown only now.</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontFamily: 'monospace', fontSize: 17, fontWeight: 700, background: '#f1f5f9', borderRadius: 10, padding: 14, textAlign: 'center' }}>{codes.map(c => <span key={c}>{c}</span>)}</div>
      <label style={{ display: 'flex', flexDirection: 'row', gap: 10, alignItems: 'center', fontSize: 14, margin: '14px 0', fontWeight: 600 }}><input type="checkbox" style={{ width: 20, height: 20, flex: 'none' }} checked={kept} onChange={e => setKept(e.target.checked)} />I have kept these codes safe</label>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><button style={{ ...main, opacity: kept ? 1 : .5 }} disabled={!kept} onClick={onDone}>Done</button>
        <button style={plain} onClick={() => navigator.clipboard?.writeText(codes.join('\n')).then(() => setCopied(true)).catch(() => {})}>{copied ? 'Copied' : 'Copy codes'}</button></div>
    </div>);
}

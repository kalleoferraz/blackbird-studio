import { tr } from './i18n.ts';
import { useState } from 'react';
import { api } from './api.ts';
import type { Me } from './types.ts';
import { BlackbirdIcon } from './Brand.tsx';
import { Spinner } from './Spinner.tsx';
import { errorText, Message, PasswordInput } from './ui.tsx';

/** The domain added to a bare user name typed in the login's email field. */
const LOGIN_DOMAIN = 'blackbirdstudio.app';
/** "editor" becomes "editor@blackbirdstudio.app"; anything with an @ (or empty) is left as typed. */
const completeEmail = (v: string) => { const t = v.trim(); return t && !t.includes('@') ? `${t}@${LOGIN_DOMAIN}` : v; };

export function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    const full = completeEmail(email);
    setEmail(full);
    try { onLogin(await api<Me>('POST', '/api/login', { email: full, password })); }
    catch (err: any) { setError(err.status === 429 ? tr('Too many attempts. Try again later.') : err.status === 401 ? tr('Email or password is wrong.') : errorText(err)); }
    finally { setBusy(false); }
  };
  return (
    <form className="card narrow" onSubmit={submit}>
      <h1 className="brand">{busy ? <Spinner size="page" /> : <BlackbirdIcon />}{tr('Blackbird Studio')}</h1>
      <label>{tr('Email')}<input type="text" inputMode="email" autoCapitalize="none" spellCheck={false} autoFocus autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={() => setEmail(completeEmail(email))} /></label>
      <label>{tr('Password')}<PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <Message text={error} onClose={() => setError('')} />
      <button className="primary" disabled={busy || !email || !password}>{busy ? tr('Signing in…') : tr('Sign in')}</button>
    </form>
  );
}

/** The fields for a new password, with the button that saves it: in Account settings and at the forced change. */
export function PasswordForm({ onDone }: { onDone: (me: Me) => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next !== again) { setError(tr('The new passwords do not match.')); return; }
    setBusy(true);
    try { onDone(await api<Me>('POST', '/api/me/password', { currentPassword: current, newPassword: next })); }
    catch (err: any) { setError(err.code === 'wrong_password' ? tr('The current password is wrong.') : err.status === 429 ? tr('Too many attempts. Try again later.') : errorText(err)); setBusy(false); }
  };
  return (
    <form onSubmit={submit}>
      <label>{tr('Current password')}<PasswordInput autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
      <label>{tr('New password')}<PasswordInput autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
      <label>{tr('New password again')}<PasswordInput autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
      <Message text={error} onClose={() => setError('')} />
      <div className="row end"><button className="primary" disabled={busy || !current || !next || !again}>{tr('Save password')}</button></div>
    </form>
  );
}

/** The whole page after signing in with a temporary password: nothing else can be done before. */
export function ForcedPassword({ onDone }: { onDone: (me: Me) => void }) {
  return (
    <div className="card narrow">
      <h1>{tr('Choose a new password')}</h1>
      <p className="muted">{tr('Your password was set by the administrator. Choose your own to continue.')}</p>
      <PasswordForm onDone={onDone} />
    </div>
  );
}

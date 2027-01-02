// Account settings (Bible, decision log 2027-01-01): the person's name, email, language, picture, password and spending.
import { locale, switchLocale, tr } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { formatMoney } from '../../src/shared/llm.ts';
import type { SpendingView } from '../../src/server/spending.ts';
import { api } from './api.ts';
import { LimitBar, LimitForm, MonthSelect, months } from './AiUsage.tsx';
import { PasswordForm } from './Login.tsx';
import { needsOnline, useOnline } from './offline/status.ts';
import { PersonFace } from './PersonFace.tsx';
import { PictureCropDialog } from './PictureCrop.tsx';
import type { Me } from './types.ts';
import { APP_LOCALES, type AppLocale } from '../../src/shared/app-locales.ts';
import { mayLeave, unsaved } from './App.tsx';
import { Dialog, Message, PasswordInput, errorText } from './ui.tsx';

type Tab = 'account' | 'password' | 'spending';

export function AccountSettings({ me, onMe, onClose }: { me: Me; onMe: (me: Me) => void; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('account');
  // The admin takes part in no project, so nothing is ever spent on their accounts.
  const tabs: [Tab, string][] = [['account', tr('Account')], ['password', tr('Password')], ...(me.user.isAdmin ? [] : [['spending', tr('Spending')] as [Tab, string]])];
  return (
    <Dialog title={tr('Account settings')} onClose={onClose}>
      <div className="tabs integ-tabs" role="tablist">{tabs.map(([id, label]) => <button key={id} type="button" role="tab" id={`acct-tab-${id}`} aria-controls={`acct-${id}`} aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>)}</div>
      {/* All stay in the page, so that what was typed in one is still there after a look at another. */}
      {tabs.map(([id]) => <div key={id} role="tabpanel" id={`acct-${id}`} aria-labelledby={`acct-tab-${id}`} hidden={tab !== id}>
        {id === 'account' ? <Account me={me} onMe={onMe} /> : id === 'password' ? <Password onMe={onMe} /> : <Spending me={me} onMe={onMe} />}</div>)}
      <div className="row end acct-foot"><button type="button" onClick={onClose}>{tr('Close')}</button></div>
    </Dialog>);
}

function Account({ me, onMe }: { me: Me; onMe: (me: Me) => void }) {
  const [name, setName] = useState(me.user.displayName);
  const [email, setEmail] = useState(me.user.email);
  const [lang, setLang] = useState<AppLocale>(me.user.locale ?? locale());
  const [password, setPassword] = useState('');
  const [picked, setPicked] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const online = useOnline();
  const newEmail = email.trim().toLowerCase() !== me.user.email, newLang = lang !== (me.user.locale ?? locale()), changed = newEmail || newLang || name.trim() !== me.user.displayName;
  const act = async (fn: () => Promise<void>) => { setBusy(true); setError(''); setNote(''); try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  const save = () => act(async () => {
    if (newLang && !mayLeave()) return; // the page is loaded again in the new language
    const m = await api<Me>('PATCH', '/api/me', { displayName: name, ...(newLang ? { locale: lang } : {}), ...(newEmail ? { email, currentPassword: password } : {}) });
    if (newLang) { unsaved.docs.clear(); if (switchLocale(lang)) return; }
    onMe(m); setName(m.user.displayName); setEmail(m.user.email); setPassword('');
    setNote(newEmail ? tr('Saved. Sign in with {0} from now on.', m.user.email) : tr('Saved.'));
  });
  return <>
    <div className="acct-face">
      <PersonFace name={me.user.displayName} pictureId={me.user.pictureId} size="big" />
      <div className="row">
        <button type="button" {...needsOnline(online, busy)} onClick={() => input.current?.click()}>{me.user.pictureId ? tr('Replace picture…') : tr('Add picture…')}</button>
        {me.user.pictureId && <button type="button" {...needsOnline(online, busy)} onClick={() => void act(async () => { onMe(await api<Me>('DELETE', '/api/me/picture')); setNote(tr('Picture removed.')); })}>{tr('Remove')}</button>}
      </div>
      <input ref={input} type="file" hidden accept="image/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) setPicked(f); e.target.value = ''; }} />
    </div>
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label>{tr('Name')}<input value={name} maxLength={100} autoComplete="name" onChange={(e) => { setName(e.target.value); setNote(''); }} /></label>
      <label>{tr('Email')}<input type="email" value={email} maxLength={254} autoComplete="email" disabled={me.user.isAdmin} onChange={(e) => { setEmail(e.target.value); setNote(''); }} /></label>
      {me.user.isAdmin && <p className="muted small">{tr("The admin's email is set on the server.")}</p>}
      {newEmail && <>
        <label>{tr('Current password')}<PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <p className="muted small">{tr('You sign in with the new email as soon as it is saved. No confirmation is sent, so check it for typing mistakes.')}</p></>}
      <label>{tr('Language')}<select className="acct-lang" value={lang} onChange={(e) => { setLang(e.target.value as AppLocale); setNote(''); }}>{APP_LOCALES.map((l) => <option key={l.code} value={l.code} lang={l.tag}>{l.flag} {l.name}</option>)}</select></label>
      <p className="muted small">{tr("For the app's own texts; your projects keep their language. The page reloads once it is saved.")}</p>
      <div className="row end">{note && <span className="muted small grow" role="status">{note}</span>}
        <button className="primary" {...needsOnline(online, busy || !changed || !name.trim() || (newEmail && !password))}>{tr('Save')}</button></div>
    </form>
    <Message text={error} onClose={() => setError('')} />
    {picked && <PictureCropDialog file={picked} onClose={() => setPicked(null)} onSaved={(m) => { onMe(m); setPicked(null); setNote(tr('Picture saved.')); }} />}
  </>;
}

function Password({ onMe }: { onMe: (me: Me) => void }) {
  const [done, setDone] = useState(0); // a new form after each change, with its fields empty
  return <>
    {done > 0 && <p className="test-passed" role="status">{tr('Password changed. Your other devices are signed out.')}</p>}
    <PasswordForm key={done} onDone={(m) => { onMe(m); setDone((n) => n + 1); }} />
  </>;
}

function Spending({ me, onMe }: { me: Me; onMe: (me: Me) => void }) {
  const [month, setMonth] = useState(months()[0]!);
  const [view, setView] = useState<SpendingView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true;
    void api<SpendingView>('GET', `/api/me/spending?month=${month}`).then((v) => { if (on) setView(v); }, (e) => { if (on) setError(errorText(e)); });
    return () => { on = false; };
  }, [month]);
  const show = async (on: boolean) => { setBusy(true); try { onMe(await api<Me>('PUT', '/api/me/show-costs', { show: on })); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  const shown = view?.month === month ? view : null;
  return (
    <div className="ai-costs">
      <p className="muted">{tr('What the AI assistants cost in the projects you own, whoever asked them. ElevenLabs is not included.')}</p>
      <section>
        <div className="ai-costs-head"><h3>{tr('Spent in')}</h3><MonthSelect value={month} onChange={setMonth} /><b className="ai-costs-sum">{shown ? formatMoney(shown.spent.USD ?? 0, 'USD') : '…'}</b></div>
        {shown && month === months()[0] && <LimitBar spent={shown.spent.USD ?? 0} limit={shown.limits.USD} />}
        <div className="ai-costs-head muted"><span>{tr('Since the beginning')}</span><span className="ai-costs-ever">{view ? formatMoney(view.total.USD ?? 0, 'USD') : '…'}</span></div>
      </section>
      <section>
        <label className="check"><input type="checkbox" checked={me.showCosts} disabled={busy} onChange={(e) => void show(e.target.checked)} />{' '}{tr('Show prices while I work')}</label>
        <p className="muted small">{tr("Every amount, everywhere: in threads and chats, for each answer and assistant, the estimates before asking or generating, and the cost breakdown in the overview of projects you own. Unticked, none of it shows. In other people's projects, their authors and editors can decide this for you.")}</p>
      </section>
      {view && <LimitForm limits={view.limits} onSaved={(limits) => setView({ ...view, limits })} />}
      <Message text={error} onClose={() => setError('')} />
    </div>);
}

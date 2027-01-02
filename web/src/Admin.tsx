import { tr, trd, trx } from './i18n.ts';
import { CopyIcon, copyText } from './copy.tsx';
import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api } from './api.ts';
import type { Me } from './types.ts';
import { AdminModels } from './AdminModels.tsx';
import { AdminTranslations } from './AdminTranslations.tsx';
import { go } from './App.tsx';
import { Brand } from './Brand.tsx';
import { Confirm, Dialog, errorText, MenuButton, Message } from './ui.tsx';

interface AdminUser { id: string; email: string; displayName: string; isAdmin: boolean; developer: boolean; disabled: boolean; mustChangePassword: boolean; memberships: { projectId: string; title: string; role: string }[] }
interface AdminTeam { id: string; name: string; members: { id: string; email: string; displayName: string }[] }

export function Admin({ me, tab, onLogout, onAccount }: { me: Me; tab: '' | 'translations'; onLogout: () => void; onAccount: () => void }) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [message, setMessage] = useState<string>('');
  const [secrets, setSecrets] = useState<{ email: string; password: string }[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState<'reset' | 'disable' | 'enable' | 'remove' | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [failures, setFailures] = useState<{ title: string; items: { name: string; email: string; reason: string }[] } | null>(null);
  const [filter, setFilter] = useState<{ password: 'all' | 'temporary' | 'own'; status: 'enabled' | 'disabled' | 'all' }>({ password: 'all', status: 'enabled' });
  const [removingUser, setRemovingUser] = useState<AdminUser | null>(null);
  const [newUser, setNewUser] = useState({ email: '', displayName: '' });
  const [newTeam, setNewTeam] = useState('');
  const [confirmTeam, setConfirmTeam] = useState<AdminTeam | null>(null);
  const [rename, setRename] = useState<AdminTeam | null>(null);
  const [editing, setEditing] = useState<{ id: string; displayName: string; email: string } | null>(null);

  const load = useCallback(async () => {
    const u = await api<{ users: AdminUser[] }>('GET', '/api/admin/users');
    const t = await api<{ teams: AdminTeam[] }>('GET', '/api/admin/teams');
    setUsers(u.users); setTeams(t.teams);
  }, []);
  useEffect(() => { void load(); }, [load]);
  const act = (fn: () => Promise<unknown>) => async () => {
    setMessage('');
    try { await fn(); await load(); } catch (e: any) {
      setMessage(errorText(e));
    }
  };

  const saveEdit = () => {
    if (!editing) return;
    void act(async () => { await api('PATCH', `/api/admin/users/${editing.id}`, { displayName: editing.displayName, email: editing.email }); setEditing(null); })();
  };
  // Both filters apply together. Defaults: every password status, enabled accounts only.
  const listed = users.filter((u) => !u.isAdmin
    && (filter.password === 'all' || (filter.password === 'temporary') === u.mustChangePassword)
    && (filter.status === 'all' || (filter.status === 'disabled') === u.disabled));
  const picked = listed.filter((u) => selected.has(u.id));
  const allPicked = listed.length > 0 && picked.length === listed.length;
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // Runs one request per account, one after another; failures are collected and shown together in one dialog.
  // Row buttons use it with a single account, the bar below the table with the selection (which it then clears).
  const runOn = async (kind: 'reset' | 'disable' | 'enable' | 'remove', targets: AdminUser[], fromSelection = false) => {
    setBatchBusy(true); setMessage('');
    const done: { email: string; password: string }[] = [];
    const failed: { name: string; email: string; reason: string }[] = [];
    for (const u of kind === 'disable' ? targets.filter((x) => !x.disabled) : kind === 'enable' ? targets.filter((x) => x.disabled) : targets) {
      try {
        if (kind === 'reset') {
          const r = await api<{ temporaryPassword: string }>('POST', `/api/admin/users/${u.id}/reset-password`);
          done.push({ email: u.email, password: r.temporaryPassword });
        } else if (kind === 'disable' || kind === 'enable') {
          await api('POST', `/api/admin/users/${u.id}/disabled`, { disabled: kind === 'disable' });
        } else {
          await api('DELETE', `/api/admin/users/${u.id}`);
        }
      } catch (e: any) {
        failed.push({ name: u.displayName, email: u.email, reason: e.code === 'last_author' ? lastAuthorReason(e.body.projects.map((p: any) => p.title)) : errorText(e) });
      }
    }
    setBatchBusy(false); setBatch(null);
    if (fromSelection) setSelected(new Set());
    if (done.length) setSecrets(done);
    if (failed.length) setFailures({ title: { reset: tr('Could not reset passwords'), disable: tr('Could not disable'), enable: tr('Could not enable'), remove: tr('Could not remove') }[kind], items: failed });
    try { await load(); } catch (e) { setMessage(errorText(e)); }
  };
  const editKeys = (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); saveEdit(); } else if (e.key === 'Escape') setEditing(null); };

  return (
    <div className="page">
      <header className="topbar"><Brand /><span className="muted">{tr('Administration')}</span><span className="grow" />
        <span className="muted">{me.user.email}</span><button onClick={onAccount}>{tr('Account settings')}</button><button onClick={onLogout}>{tr('Sign out')}</button></header>
      <div className="tabs integ-tabs" role="tablist">{([['', tr('Accounts and AI models')], ['translations', tr('Translations')]] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => go(id ? `/admin/${id}` : '/')}>{label}</button>)}</div>
      {tab === 'translations' ? <AdminTranslations /> : <>
      <Message text={message} onClose={() => setMessage('')} />
      <section className="card">
        <h2 className="card-head accounts-head"><span>{tr('Accounts')}</span>
          <span className="grow" />
          <MenuButton className={'icon-btn filter-toggle' + (filter.password !== 'all' ? ' on' : '')} title={tr('Filter by password status')} items={[
            { label: tr('See only with temporary passwords reset'), checked: filter.password === 'temporary', onClick: () => setFilter({ ...filter, password: 'temporary' }) },
            { label: tr('See only with own defined passwords'), checked: filter.password === 'own', onClick: () => setFilter({ ...filter, password: 'own' }) },
            { label: tr('See all accounts regardless of password status'), checked: filter.password === 'all', onClick: () => setFilter({ ...filter, password: 'all' }) },
          ]}>{filter.password === 'temporary' ? <TempPassIcon /> : <KeyIcon />}</MenuButton>
          <MenuButton className={'icon-btn filter-toggle' + (filter.status !== 'all' ? ' on' : '')} title={tr('Filter by account status')} items={[
            { label: tr('See only enabled users (default)'), checked: filter.status === 'enabled', onClick: () => setFilter({ ...filter, status: 'enabled' }) },
            { label: tr('See only disabled users'), checked: filter.status === 'disabled', onClick: () => setFilter({ ...filter, status: 'disabled' }) },
            { label: tr('See all users'), checked: filter.status === 'all', onClick: () => setFilter({ ...filter, status: 'all' }) },
          ]}>{filter.status === 'enabled' ? <EnableIcon /> : <DisableIcon />}</MenuButton>
        </h2>
        <table className="table accounts-table">
          <thead><tr><th className="check-col"><input type="checkbox" aria-label={tr('Select all')} checked={allPicked} ref={(el) => { if (el) el.indeterminate = picked.length > 0 && !allPicked; }} onChange={() => setSelected(allPicked ? new Set() : new Set(listed.map((u) => u.id)))} /></th><th>{tr('Name')}</th><th>{tr('Email')}</th><th>{tr('Teams')}</th><th className="acc-dev">{tr('Developer')}</th>
            <th className="actions"><div className="row end bulk-tools">
              <button className="small-btn" disabled={batchBusy || !picked.length} title={tr('Clear the selection')} onClick={() => setSelected(new Set())}>{tr('Clear')}</button>
              <button className="icon-btn" disabled={batchBusy || !picked.length} title={tr('Reset passwords of the selected')} aria-label={tr('Reset passwords of the selected')} onClick={() => setBatch('reset')}><KeyIcon /></button>
              <button className="icon-btn" disabled={batchBusy || !picked.length} title={tr('Disable the selected')} aria-label={tr('Disable the selected')} onClick={() => setBatch('disable')}><DisableIcon /></button>
              {picked.some((u) => u.disabled) && <button className="icon-btn enable" disabled={batchBusy} title={tr('Enable the selected')} aria-label={tr('Enable the selected')} onClick={() => setBatch('enable')}><EnableIcon /></button>}
              <button className="icon-btn danger" disabled={batchBusy || !picked.length} title={tr('Remove the selected')} aria-label={tr('Remove the selected')} onClick={() => setBatch('remove')}><TrashIcon /></button>
            </div></th></tr></thead>
          <tbody>{listed.map((u) => editing?.id === u.id ? (
            <tr key={u.id} className="editing">
              <td className="check-col"><input type="checkbox" aria-label={tr('Select {0}', u.displayName)} checked={selected.has(u.id)} onChange={() => toggle(u.id)} /></td>
              <td className="acc-name"><input className="cell-input" size={1} aria-label={tr('Name')} autoFocus value={editing.displayName} maxLength={100} onChange={(e) => setEditing({ ...editing, displayName: e.target.value })} onKeyDown={editKeys} /></td>
              <td className="acc-email"><input className="cell-input" size={1} aria-label={tr('Email')} type="email" value={editing.email} onChange={(e) => setEditing({ ...editing, email: e.target.value })} onKeyDown={editKeys} /></td>
              <td className="acc-teams">{teams.filter((t) => t.members.some((m) => m.id === u.id)).map((t) => t.name).join(', ') || '—'}</td>
              <td className="acc-dev"><label title={tr('Sees the commit and what goes to and comes from the AI providers, in the live app too')}><input type="checkbox" aria-label={tr('{0} is a developer', u.displayName)} checked={u.developer} onChange={(e) => { const developer = e.target.checked; void act(async () => { await api('POST', `/api/admin/users/${u.id}/developer`, { developer }); })(); }} /><span>{tr('Developer')}</span></label></td>
              <td className="actions"><div className="row end">
                <button className="icon-btn" title={tr('Save')} aria-label={tr('Save')} disabled={!editing.displayName.trim() || !editing.email.trim()} onClick={saveEdit}><SaveIcon /></button>
                <button className="icon-btn" title={tr('Cancel')} aria-label={tr('Cancel')} onClick={() => setEditing(null)}><CancelIcon /></button>
              </div></td>
            </tr>
          ) : (
            <tr key={u.id} className={u.disabled ? 'disabled-row' : ''}>
              <td className="check-col"><input type="checkbox" aria-label={tr('Select {0}', u.displayName)} checked={selected.has(u.id)} onChange={() => toggle(u.id)} /></td>
              <td className="acc-name">{u.displayName}{u.mustChangePassword && <span className="temp-pass" title={tr('Temporary password: must be changed at the next sign-in')} aria-label={tr('Temporary password')}><TempPassIcon /></span>}</td>
              <td className="acc-email">{u.email}</td>
              <td className="acc-teams">{teams.filter((t) => t.members.some((m) => m.id === u.id)).map((t) => t.name).join(', ') || '—'}</td>
              <td className="acc-dev"><label title={tr('Sees the commit and what goes to and comes from the AI providers, in the live app too')}><input type="checkbox" aria-label={tr('{0} is a developer', u.displayName)} checked={u.developer} onChange={(e) => { const developer = e.target.checked; void act(async () => { await api('POST', `/api/admin/users/${u.id}/developer`, { developer }); })(); }} /><span>{tr('Developer')}</span></label></td>
              <td className="actions"><div className="row end">
                <button className="icon-btn" title={tr('Edit name and email')} aria-label={tr('Edit name and email')} onClick={() => { setMessage(''); setEditing({ id: u.id, displayName: u.displayName, email: u.email }); }}><EditIcon /></button>
                <button className="icon-btn" title={tr('Reset password')} aria-label={tr('Reset password')} onClick={() => void runOn('reset', [u])}><KeyIcon /></button>
                <button className={'icon-btn' + (u.disabled ? ' enable' : '')} title={u.disabled ? tr('Enable') : tr('Disable')} aria-label={u.disabled ? tr('Enable') : tr('Disable')} onClick={() => void runOn(u.disabled ? 'enable' : 'disable', [u])}>{u.disabled ? <EnableIcon /> : <DisableIcon />}</button>
                <button className="icon-btn danger" title={tr('Remove')} aria-label={tr('Remove')} onClick={() => setRemovingUser(u)}><TrashIcon /></button>
              </div></td>
            </tr>))}</tbody>
        </table>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void act(async () => {
          const r = await api<{ temporaryPassword: string; email: string }>('POST', '/api/admin/users', newUser);
          setSecrets([{ email: r.email, password: r.temporaryPassword }]); setNewUser({ email: '', displayName: '' });
        })(); }}>
          <input placeholder={tr('Name')} value={newUser.displayName} onChange={(e) => setNewUser({ ...newUser, displayName: e.target.value })} />
          <input placeholder={tr('Email')} type="email" value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} />
          <button className="primary" disabled={!newUser.email || !newUser.displayName}>{tr('Create account')}</button>
        </form>
      </section>

      <section className="card">
        <h2>{tr('Teams')}</h2>
        <p className="muted">{tr('Authors can only add people who share a team with them.')}</p>
        {teams.map((t) => (
          <div key={t.id} className="team">
            <div className="row"><strong>{t.name}</strong><span className="grow" />
              <button onClick={() => setRename(t)}>{tr('Rename')}</button>
              <button className="danger" onClick={() => setConfirmTeam(t)}>{tr('Delete')}</button></div>
            <div className="chips">
              {t.members.map((m) => (
                <span key={m.id} className="chip">{m.displayName}
                  <button title={tr('Remove')} onClick={act(() => api('DELETE', `/api/admin/teams/${t.id}/members/${m.id}`))}>×</button></span>))}
              <select value="" onChange={(e) => { if (e.target.value) void act(() => api('PUT', `/api/admin/teams/${t.id}/members/${e.target.value}`))(); }}>
                <option value="">{tr('Add member…')}</option>
                {users.filter((u) => !u.isAdmin && !u.disabled && !t.members.some((m) => m.id === u.id)).map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
              </select>
            </div>
          </div>))}
        <form className="row" onSubmit={(e) => { e.preventDefault(); void act(async () => { await api('POST', '/api/admin/teams', { name: newTeam }); setNewTeam(''); })(); }}>
          <input placeholder={tr('New team name')} value={newTeam} onChange={(e) => setNewTeam(e.target.value)} />
          <button className="primary" disabled={!newTeam.trim()}>{tr('Create team')}</button>
        </form>
      </section>

      <AdminModels />
      </>}

      {secrets && (
        <Dialog title={secrets.length === 1 ? tr('Temporary password') : tr('Temporary passwords')} onClose={() => setSecrets(null)}>
          {secrets.length === 1 ? (<>
            <p>{trx('For {0}. It is shown only now; the person must choose their own at first sign-in.', <strong>{secrets[0]!.email}</strong>)}</p>
            <div className="copy-row"><code className="secret">{secrets[0]!.password}</code><CopyButton text={secrets[0]!.password} /></div>
          </>) : (<>
            <p>{tr('{0} passwords. They are shown only now; each person must choose their own at first sign-in.', secrets.length)}</p>
            <table className="table secrets-table"><tbody>{secrets.map((x) => (
              <tr key={x.email}><td>{x.email}</td><td><code>{x.password}</code></td><td className="actions"><div className="row end"><CopyButton text={x.password} /></div></td></tr>))}</tbody></table>
            <div className="row"><CopyButton text={secrets.map((x) => `${x.email}\t${x.password}`).join('\n')} /><span className="muted small">{tr('all, one per line (email, tab, password)')}</span></div>
          </>)}
          <div className="row end"><button className="primary" onClick={() => setSecrets(null)}>{tr('Done')}</button></div>
        </Dialog>)}
      {failures && (
        <Dialog title={failures.title} onClose={() => setFailures(null)}>
          <p>{failures.items.length === 1 ? tr('This account was left unchanged:') : tr('These {0} accounts were left unchanged:', failures.items.length)}</p>
          <ul className="failure-list">{failures.items.map((f) => (
            <li key={f.email}><strong>{f.name}</strong> <span className="muted small">{f.email}</span><div className="muted">{trd(f.reason)}</div></li>))}</ul>
          <div className="row end"><button className="primary" onClick={() => setFailures(null)}>{tr('OK')}</button></div>
        </Dialog>)}
      {batch && <Confirm title={{ reset: tr('Reset passwords'), disable: tr('Disable accounts'), enable: tr('Enable accounts'), remove: tr('Remove accounts') }[batch]} danger={batch === 'remove'}
        confirmLabel={{ reset: tr('Reset'), disable: tr('Disable'), enable: tr('Enable'), remove: tr('Remove') }[batch]}
        message={batch === 'reset'
          ? tr('Give {0} account(s) a new temporary password? Their current passwords stop working and they are signed out: {1}.', picked.length, picked.map((u) => u.displayName).join(', '))
          : batch === 'enable'
          ? tr('Enable {0} account(s)? They can sign in again: {1}.', picked.filter((u) => u.disabled).length, picked.filter((u) => u.disabled).map((u) => u.displayName).join(', '))
          : batch === 'disable'
          ? tr('Disable {0} account(s)? They are signed out and cannot sign in until enabled again: {1}.', picked.filter((u) => !u.disabled).length, picked.filter((u) => !u.disabled).map((u) => u.displayName).join(', '))
          : tr('Remove {0} account(s) for good? They lose every project and team; their notes stay, without an author. This cannot be undone: {1}.', picked.length, picked.map((u) => u.displayName).join(', '))}
        onConfirm={() => runOn(batch, picked, true)} onClose={() => setBatch(null)} />}
      {removingUser && <Confirm title={tr('Remove account')} danger confirmLabel={tr('Remove')} message={tr('Remove the account of {0} ({1}) for good? They lose every project and team; their notes stay, without an author. This cannot be undone.', removingUser.displayName, removingUser.email)}
        onConfirm={() => runOn('remove', [removingUser])} onClose={() => setRemovingUser(null)} />}
      {confirmTeam && <Confirm title={tr('Delete team')} danger confirmLabel={tr('Delete')} message={tr('Delete "{0}"? Existing project members keep their access.', confirmTeam.name)}
        onConfirm={act(() => api('DELETE', `/api/admin/teams/${confirmTeam.id}`))} onClose={() => setConfirmTeam(null)} />}
      {rename && <RenameTeam team={rename} onClose={() => setRename(null)} onSave={(n) => act(() => api('PATCH', `/api/admin/teams/${rename.id}`, { name: n }))()} />}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    await copyText(text);
    setDone(true); setTimeout(() => setDone(false), 2000);
  };
  return (
    <button type="button" className="copy-btn" onClick={() => void copy()} title={tr('Copy to clipboard')}>
      <CopyIcon done={done} />{done ? tr('Copied') : tr('Copy')}
    </button>
  );
}

function RenameTeam({ team, onSave, onClose }: { team: AdminTeam; onSave: (n: string) => void; onClose: () => void }) {
  const [name, setName] = useState(team.name);
  return (
    <Dialog title={tr('Rename team')} onClose={onClose}>
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
      <div className="row end"><button onClick={onClose}>{tr('Cancel')}</button>
        <button className="primary" disabled={!name.trim()} onClick={() => { onSave(name.trim()); onClose(); }}>{tr('Save')}</button></div>
    </Dialog>
  );
}

const svg = (d: ReactNode) => <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
const KeyIcon = () => svg(<><circle cx="7.5" cy="15.5" r="4.5" /><path d="M10.7 12.3 20 3M16 7l3 3M14 9l2 2" /></>);
const DisableIcon = () => svg(<><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" /></>);
const EnableIcon = () => svg(<><path d="M12 3v8" /><path d="M7.1 6.3a8 8 0 1 0 9.8 0" /></>);
const SaveIcon = () => svg(<path d="M5 12.5l4.5 4.5L19 7" />);
/** Why an account that is the only author of some projects cannot be removed. */
function lastAuthorReason(titles: string[]): string {
  const list = titles.length > 3 ? tr('{0} and {1} more', titles.slice(0, 3).join(', '), titles.length - 3) : titles.length > 1 ? tr('{0} and {1}', titles.slice(0, -1).join(', '), titles.at(-1)) : titles[0];
  return (titles.length === 1 ? tr('Only author of the project: {0}. Add another author first.', list) : tr('Only author of {0} projects: {1}. Add another author first.', titles.length, list));
}
const EditIcon = () => svg(<><path d="M4 20h4L19 9l-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" /></>);
const CancelIcon = () => svg(<path d="M6 6l12 12M18 6L6 18" />);
const TrashIcon = () => svg(<><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></>);
const TempPassIcon = () => svg(<><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5M9 2h6" /></>);

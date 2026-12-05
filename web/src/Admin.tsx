import { formatDateTime } from './format.ts';
import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api } from './api.ts';
import type { Me } from './types.ts';
import { Brand } from './Brand.tsx';
import { Confirm, Dialog, errorText, MenuButton, Message, PasswordInput } from './ui.tsx';

interface AdminUser { id: string; email: string; displayName: string; isAdmin: boolean; disabled: boolean; mustChangePassword: boolean; memberships: { projectId: string; title: string; role: string }[] }
interface AdminTeam { id: string; name: string; members: { id: string; email: string; displayName: string }[] }

export function Admin({ me, onLogout }: { me: Me; onLogout: () => void }) {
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
    if (failed.length) setFailures({ title: `Could not ${{ reset: 'reset passwords', disable: 'disable', enable: 'enable', remove: 'remove' }[kind]}`, items: failed });
    try { await load(); } catch (e) { setMessage(errorText(e)); }
  };
  const editKeys = (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); saveEdit(); } else if (e.key === 'Escape') setEditing(null); };

  return (
    <div className="page">
      <header className="topbar"><Brand /><span className="muted">Administration</span><span className="grow" />
        <span className="muted">{me.user.email}</span><button onClick={onLogout}>Sign out</button></header>
      <Message text={message} onClose={() => setMessage('')} />
      <section className="card">
        <h2 className="card-head accounts-head"><span>Accounts</span>
          <span className="grow" />
          <MenuButton className={'icon-btn filter-toggle' + (filter.password !== 'all' ? ' on' : '')} title="Filter by password status" items={[
            { label: 'See only with temporary passwords reset', checked: filter.password === 'temporary', onClick: () => setFilter({ ...filter, password: 'temporary' }) },
            { label: 'See only with own defined passwords', checked: filter.password === 'own', onClick: () => setFilter({ ...filter, password: 'own' }) },
            { label: 'See all accounts regardless of password status', checked: filter.password === 'all', onClick: () => setFilter({ ...filter, password: 'all' }) },
          ]}>{filter.password === 'temporary' ? <TempPassIcon /> : <KeyIcon />}</MenuButton>
          <MenuButton className={'icon-btn filter-toggle' + (filter.status !== 'all' ? ' on' : '')} title="Filter by account status" items={[
            { label: 'See only enabled users (default)', checked: filter.status === 'enabled', onClick: () => setFilter({ ...filter, status: 'enabled' }) },
            { label: 'See only disabled users', checked: filter.status === 'disabled', onClick: () => setFilter({ ...filter, status: 'disabled' }) },
            { label: 'See all users', checked: filter.status === 'all', onClick: () => setFilter({ ...filter, status: 'all' }) },
          ]}>{filter.status === 'enabled' ? <EnableIcon /> : <DisableIcon />}</MenuButton>
        </h2>
        <table className="table accounts-table">
          <thead><tr><th className="check-col"><input type="checkbox" aria-label="Select all" checked={allPicked} ref={(el) => { if (el) el.indeterminate = picked.length > 0 && !allPicked; }} onChange={() => setSelected(allPicked ? new Set() : new Set(listed.map((u) => u.id)))} /></th><th>Name</th><th>Email</th><th>Teams</th>
            <th className="actions"><div className="row end bulk-tools">
              <button className="small-btn" disabled={batchBusy || !picked.length} title="Clear the selection" onClick={() => setSelected(new Set())}>Clear</button>
              <button className="icon-btn" disabled={batchBusy || !picked.length} title="Reset passwords of the selected" aria-label="Reset passwords of the selected" onClick={() => setBatch('reset')}><KeyIcon /></button>
              <button className="icon-btn" disabled={batchBusy || !picked.length} title="Disable the selected" aria-label="Disable the selected" onClick={() => setBatch('disable')}><DisableIcon /></button>
              {picked.some((u) => u.disabled) && <button className="icon-btn enable" disabled={batchBusy} title="Enable the selected" aria-label="Enable the selected" onClick={() => setBatch('enable')}><EnableIcon /></button>}
              <button className="icon-btn danger" disabled={batchBusy || !picked.length} title="Remove the selected" aria-label="Remove the selected" onClick={() => setBatch('remove')}><TrashIcon /></button>
            </div></th></tr></thead>
          <tbody>{listed.map((u) => editing?.id === u.id ? (
            <tr key={u.id} className="editing">
              <td className="check-col"><input type="checkbox" aria-label={`Select ${u.displayName}`} checked={selected.has(u.id)} onChange={() => toggle(u.id)} /></td>
              <td className="acc-name"><input className="cell-input" size={1} aria-label="Name" autoFocus value={editing.displayName} maxLength={100} onChange={(e) => setEditing({ ...editing, displayName: e.target.value })} onKeyDown={editKeys} /></td>
              <td className="acc-email"><input className="cell-input" size={1} aria-label="Email" type="email" value={editing.email} onChange={(e) => setEditing({ ...editing, email: e.target.value })} onKeyDown={editKeys} /></td>
              <td className="acc-teams">{teams.filter((t) => t.members.some((m) => m.id === u.id)).map((t) => t.name).join(', ') || '—'}</td>
              <td className="actions"><div className="row end">
                <button className="icon-btn" title="Save" aria-label="Save" disabled={!editing.displayName.trim() || !editing.email.trim()} onClick={saveEdit}><SaveIcon /></button>
                <button className="icon-btn" title="Cancel" aria-label="Cancel" onClick={() => setEditing(null)}><CancelIcon /></button>
              </div></td>
            </tr>
          ) : (
            <tr key={u.id} className={u.disabled ? 'disabled-row' : ''}>
              <td className="check-col"><input type="checkbox" aria-label={`Select ${u.displayName}`} checked={selected.has(u.id)} onChange={() => toggle(u.id)} /></td>
              <td className="acc-name">{u.displayName}{u.mustChangePassword && <span className="temp-pass" title="Temporary password: must be changed at the next sign-in" aria-label="Temporary password"><TempPassIcon /></span>}</td>
              <td className="acc-email">{u.email}</td>
              <td className="acc-teams">{teams.filter((t) => t.members.some((m) => m.id === u.id)).map((t) => t.name).join(', ') || '—'}</td>
              <td className="actions"><div className="row end">
                <button className="icon-btn" title="Edit name and email" aria-label="Edit name and email" onClick={() => { setMessage(''); setEditing({ id: u.id, displayName: u.displayName, email: u.email }); }}><EditIcon /></button>
                <button className="icon-btn" title="Reset password" aria-label="Reset password" onClick={() => void runOn('reset', [u])}><KeyIcon /></button>
                <button className={'icon-btn' + (u.disabled ? ' enable' : '')} title={u.disabled ? 'Enable' : 'Disable'} aria-label={u.disabled ? 'Enable' : 'Disable'} onClick={() => void runOn(u.disabled ? 'enable' : 'disable', [u])}>{u.disabled ? <EnableIcon /> : <DisableIcon />}</button>
                <button className="icon-btn danger" title="Remove" aria-label="Remove" onClick={() => setRemovingUser(u)}><TrashIcon /></button>
              </div></td>
            </tr>))}</tbody>
        </table>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void act(async () => {
          const r = await api<{ temporaryPassword: string; email: string }>('POST', '/api/admin/users', newUser);
          setSecrets([{ email: r.email, password: r.temporaryPassword }]); setNewUser({ email: '', displayName: '' });
        })(); }}>
          <input placeholder="Name" value={newUser.displayName} onChange={(e) => setNewUser({ ...newUser, displayName: e.target.value })} />
          <input placeholder="Email" type="email" value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} />
          <button className="primary" disabled={!newUser.email || !newUser.displayName}>Create account</button>
        </form>
      </section>

      <section className="card">
        <h2>Teams</h2>
        <p className="muted">Authors can only add people who share a team with them.</p>
        {teams.map((t) => (
          <div key={t.id} className="team">
            <div className="row"><strong>{t.name}</strong><span className="grow" />
              <button onClick={() => setRename(t)}>Rename</button>
              <button className="danger" onClick={() => setConfirmTeam(t)}>Delete</button></div>
            <div className="chips">
              {t.members.map((m) => (
                <span key={m.id} className="chip">{m.displayName}
                  <button title="Remove" onClick={act(() => api('DELETE', `/api/admin/teams/${t.id}/members/${m.id}`))}>×</button></span>))}
              <select value="" onChange={(e) => { if (e.target.value) void act(() => api('PUT', `/api/admin/teams/${t.id}/members/${e.target.value}`))(); }}>
                <option value="">Add member…</option>
                {users.filter((u) => !u.isAdmin && !u.disabled && !t.members.some((m) => m.id === u.id)).map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
              </select>
            </div>
          </div>))}
        <form className="row" onSubmit={(e) => { e.preventDefault(); void act(async () => { await api('POST', '/api/admin/teams', { name: newTeam }); setNewTeam(''); })(); }}>
          <input placeholder="New team name" value={newTeam} onChange={(e) => setNewTeam(e.target.value)} />
          <button className="primary" disabled={!newTeam.trim()}>Create team</button>
        </form>
      </section>

      <SnapshotSettings />
      <VoiceSettingsCard />

      {secrets && (
        <Dialog title={secrets.length === 1 ? 'Temporary password' : 'Temporary passwords'} onClose={() => setSecrets(null)}>
          {secrets.length === 1 ? (<>
            <p>For <strong>{secrets[0]!.email}</strong>. It is shown only now; the person must choose their own at first sign-in.</p>
            <div className="copy-row"><code className="secret">{secrets[0]!.password}</code><CopyButton text={secrets[0]!.password} /></div>
          </>) : (<>
            <p>{secrets.length} passwords. They are shown only now; each person must choose their own at first sign-in.</p>
            <table className="table secrets-table"><tbody>{secrets.map((x) => (
              <tr key={x.email}><td>{x.email}</td><td><code>{x.password}</code></td><td className="actions"><div className="row end"><CopyButton text={x.password} /></div></td></tr>))}</tbody></table>
            <div className="row"><CopyButton text={secrets.map((x) => `${x.email}\t${x.password}`).join('\n')} /><span className="muted small">all, one per line (email, tab, password)</span></div>
          </>)}
          <div className="row end"><button className="primary" onClick={() => setSecrets(null)}>Done</button></div>
        </Dialog>)}
      {failures && (
        <Dialog title={failures.title} onClose={() => setFailures(null)}>
          <p>{failures.items.length === 1 ? 'This account was left unchanged:' : `These ${failures.items.length} accounts were left unchanged:`}</p>
          <ul className="failure-list">{failures.items.map((f) => (
            <li key={f.email}><strong>{f.name}</strong> <span className="muted small">{f.email}</span><div className="muted">{f.reason}</div></li>))}</ul>
          <div className="row end"><button className="primary" onClick={() => setFailures(null)}>OK</button></div>
        </Dialog>)}
      {batch && <Confirm title={{ reset: 'Reset passwords', disable: 'Disable accounts', enable: 'Enable accounts', remove: 'Remove accounts' }[batch]} danger={batch === 'remove'}
        confirmLabel={{ reset: 'Reset', disable: 'Disable', enable: 'Enable', remove: 'Remove' }[batch]}
        message={batch === 'reset'
          ? `Give ${picked.length} account(s) a new temporary password? Their current passwords stop working and they are signed out: ${picked.map((u) => u.displayName).join(', ')}.`
          : batch === 'enable'
          ? `Enable ${picked.filter((u) => u.disabled).length} account(s)? They can sign in again: ${picked.filter((u) => u.disabled).map((u) => u.displayName).join(', ')}.`
          : batch === 'disable'
          ? `Disable ${picked.filter((u) => !u.disabled).length} account(s)? They are signed out and cannot sign in until enabled again: ${picked.filter((u) => !u.disabled).map((u) => u.displayName).join(', ')}.`
          : `Remove ${picked.length} account(s) for good? They lose every project and team; their notes stay, without an author. This cannot be undone: ${picked.map((u) => u.displayName).join(', ')}.`}
        onConfirm={() => runOn(batch, picked, true)} onClose={() => setBatch(null)} />}
      {removingUser && <Confirm title="Remove account" danger confirmLabel="Remove" message={`Remove the account of ${removingUser.displayName} (${removingUser.email}) for good? They lose every project and team; their notes stay, without an author. This cannot be undone.`}
        onConfirm={() => runOn('remove', [removingUser])} onClose={() => setRemovingUser(null)} />}
      {confirmTeam && <Confirm title="Delete team" danger confirmLabel="Delete" message={`Delete "${confirmTeam.name}"? Existing project members keep their access.`}
        onConfirm={act(() => api('DELETE', `/api/admin/teams/${confirmTeam.id}`))} onClose={() => setConfirmTeam(null)} />}
      {rename && <RenameTeam team={rename} onClose={() => setRename(null)} onSave={(n) => act(() => api('PATCH', `/api/admin/teams/${rename.id}`, { name: n }))()} />}
    </div>
  );
}

interface SnapshotConfig { repo: string | null; branch: string | null; tokenSet: boolean; tokenUnreadable: boolean; canStoreToken: boolean; source: { repo: string | null; branch: string | null; token: string | null } }

/** Where snapshots go: a GitHub repository and a token that can write to it. Saved here, so no server variables are needed. */
function SnapshotSettings() {
  const [cfg, setCfg] = useState<SnapshotConfig | null>(null);
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('');
  const [token, setToken] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const show = (c: SnapshotConfig) => { setCfg(c); setRepo(c.source.repo === 'app' ? c.repo ?? '' : ''); setBranch(c.source.branch === 'app' ? c.branch ?? '' : ''); setToken(''); };
  useEffect(() => { api<SnapshotConfig>('GET', '/api/admin/settings/snapshots').then(show).catch((e) => setNote({ ok: false, text: errorText(e) })); }, []);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setNote(null); try { await fn(); } catch (e) { setNote({ ok: false, text: errorText(e) }); } setBusy(false); };
  const save = () => run(async () => {
    const r = await api<SnapshotConfig>('PUT', '/api/admin/settings/snapshots', { repo, branch, ...(token ? { token } : {}) });
    show(r); setNote({ ok: true, text: 'Saved.' });
  });
  const test = () => run(async () => {
    const r = await api<{ ok: boolean; message: string }>('POST', '/api/admin/settings/snapshots/test', { repo: repo || undefined, branch: branch || undefined, ...(token ? { token } : {}) });
    setNote({ ok: r.ok, text: r.message });
  });
  const clearToken = () => run(async () => { show(await api<SnapshotConfig>('PUT', '/api/admin/settings/snapshots', { clearToken: true })); setNote({ ok: true, text: 'The saved token was removed.' }); });
  const state = !cfg ? '' : cfg.repo && cfg.tokenSet ? 'Snapshots are set up.' : `Snapshots are not set up: ${[!cfg.repo && 'no repository', !cfg.tokenSet && (cfg.tokenUnreadable ? 'the saved token can no longer be read' : 'no token')].filter(Boolean).join(', ')}.`;
  const from = (s: string | null) => (s === 'env' ? ' (now taken from the server settings)' : '');
  return (
    <section className="card">
      <h2>Snapshots</h2>
      <p className="muted">Saving a snapshot commits the project's text to a private GitHub repository. {state}</p>
      <form className="settings-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label>Repository<input placeholder="owner/name" value={repo} onChange={(e) => setRepo(e.target.value)} autoComplete="off" />
          <span className="muted small">For example kalleoferraz/media-projects{cfg ? from(cfg.source.repo) : ''}</span></label>
        <label>Branch (optional)<input placeholder="the repository's default branch" value={branch} onChange={(e) => setBranch(e.target.value)} autoComplete="off" />
          <span className="muted small">{cfg ? from(cfg.source.branch) : ''}</span></label>
        <label>Access token<PasswordInput placeholder={cfg?.tokenSet ? '•••••••• saved (type to replace)' : 'Paste a GitHub token'} value={token} onChange={(e) => setToken(e.target.value)} autoComplete="new-password" />
          <span className="muted small">A fine-grained token with access to that repository and Contents: Read and write. It is stored encrypted and never shown again{cfg ? from(cfg.source.token) : ''}.</span></label>
        {cfg && !cfg.canStoreToken && <p className="error">A token cannot be stored: SESSION_SECRET is missing on this server.</p>}
        <div className="row">
          <button className="primary" disabled={busy || !cfg}>Save</button>
          <button type="button" disabled={busy || !cfg} onClick={() => void test()}>Test connection</button>
          {cfg?.source.token === 'app' && <button type="button" disabled={busy} onClick={() => void clearToken()}>Remove saved token</button>}
        </div>
      </form>
      {note?.ok && <p className="muted" role="status">{note.text}</p>}
        <Message text={note && !note.ok ? note.text : ''} onClose={() => setNote(null)} />
    </section>
  );
}

interface VoiceConfig {
  apiUrl: string; keySet: boolean; keyUnreadable: boolean; canStoreKey: boolean;
  source: { apiUrl: string | null; key: string | null };
  defaults: { apiUrl: string };
}
interface Plan { tier: string; status: string; characterCount: number; characterLimit: number; nextResetUnix: number | null; voiceLimit: number; voiceSlotsUsed: number; canClone: boolean }

/** ElevenLabs: API URL (without a version) and key, plus the plan's figures. The speech model and output format are set per project (Integrations). */
function VoiceSettingsCard() {
  const [cfg, setCfg] = useState<VoiceConfig | null>(null);
  const [apiUrl, setApiUrl] = useState('');
  const [key, setKey] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const show = (c: VoiceConfig) => {
    setCfg(c); setApiUrl(c.source.apiUrl === 'app' ? c.apiUrl : ''); setKey('');
  };
  const loadPlan = () => api<{ plan: Plan | null }>('GET', '/api/admin/settings/voices/plan').then((r) => setPlan(r.plan)).catch((e) => setNote({ ok: false, text: errorText(e) }));
  useEffect(() => {
    api<VoiceConfig>('GET', '/api/admin/settings/voices').then((c) => { show(c); if (c.keySet) void loadPlan(); }).catch((e) => setNote({ ok: false, text: errorText(e) }));
  }, []);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setNote(null); try { await fn(); } catch (e) { setNote({ ok: false, text: errorText(e) }); } setBusy(false); };
  const save = () => run(async () => {
    const r = await api<VoiceConfig>('PUT', '/api/admin/settings/voices', { apiUrl, ...(key ? { key } : {}) });
    show(r); setNote({ ok: true, text: 'Saved.' }); if (r.keySet) void loadPlan(); else setPlan(null);
  });
  const test = () => run(async () => {
    const r = await api<{ ok: boolean; message: string; plan?: Plan }>('POST', '/api/admin/settings/voices/test', { apiUrl: apiUrl || undefined, ...(key ? { key } : {}) });
    setNote({ ok: r.ok, text: r.message }); if (r.plan) setPlan(r.plan);
  });
  const clearKey = () => run(async () => { show(await api<VoiceConfig>('PUT', '/api/admin/settings/voices', { clearKey: true })); setPlan(null); setNote({ ok: true, text: 'The saved key was removed.' }); });
  const from = (s: string | null) => (s === 'env' ? ' (now taken from the server settings)' : '');
  const state = !cfg ? '' : cfg.keySet ? 'Voice features are on.' : `Voice features are off: ${cfg.keyUnreadable ? 'the saved key can no longer be read' : 'no API key'}.`;
  const n = (v: number) => v.toLocaleString();
  return (
    <section className="card">
      <h2>Voices (ElevenLabs)</h2>
      <p className="muted">Speech, sound effects, music and the voice changer in the studio use this ElevenLabs account. {state}</p>
      <form className="settings-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label>API URL<input placeholder={cfg?.defaults.apiUrl ?? 'https://api.elevenlabs.io'} value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} autoComplete="off" />
          <span className="muted small">Without a version: each call adds its own (for example /v1/text-to-speech, /v2/voices){cfg ? from(cfg.source.apiUrl) : ''}.</span></label>
        <label>API key<PasswordInput placeholder={cfg?.keySet ? '•••••••• saved (type to replace)' : 'Paste an ElevenLabs API key'} value={key} onChange={(e) => setKey(e.target.value)} autoComplete="new-password" />
          <span className="muted small">Stored encrypted and never shown again{cfg ? from(cfg.source.key) : ''}.</span></label>
        {cfg && !cfg.canStoreKey && <p className="error">A key cannot be stored: SESSION_SECRET is missing on this server.</p>}
        <p className="muted small">The speech model and the output format are chosen per media project, in the script's Integrations dialog.</p>
        <div className="row">
          <button className="primary" disabled={busy || !cfg}>Save</button>
          <button type="button" disabled={busy || !cfg} onClick={() => void test()}>Test key</button>
          {cfg?.source.key === 'app' && <button type="button" disabled={busy} onClick={() => void clearKey()}>Remove saved key</button>}
        </div>
      </form>
      {note?.ok && <p className="muted" role="status">{note.text}</p>}
        <Message text={note && !note.ok ? note.text : ''} onClose={() => setNote(null)} />
      {plan && (
        <div className="voice-plan">
          <h3>Plan</h3>
          <dl>
            <dt>Plan</dt><dd>{plan.tier || '—'}{plan.status ? ` · ${plan.status}` : ''}</dd>
            <dt>Characters</dt><dd>{n(plan.characterCount)} of {n(plan.characterLimit)} used · {n(Math.max(0, plan.characterLimit - plan.characterCount))} left</dd>
            <dt>Resets</dt><dd>{plan.nextResetUnix ? formatDateTime(plan.nextResetUnix * 1000) : '—'}</dd>
            <dt>Voice slots</dt><dd>{plan.voiceSlotsUsed} of {plan.voiceLimit} used</dd>
            <dt>Voice cloning</dt><dd>{plan.canClone ? 'Allowed' : 'Not in this plan'}</dd>
          </dl>
          <button type="button" disabled={busy} onClick={() => void loadPlan()}>Refresh</button>
        </div>)}
    </section>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      document.body.removeChild(t);
    }
    setDone(true); setTimeout(() => setDone(false), 2000);
  };
  return (
    <button type="button" className="copy-btn" onClick={() => void copy()} title="Copy to clipboard">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
        {done ? <path d="m3.500 8.500 3 3 6-7" /> : <><rect x="5.500" y="5.500" width="8" height="9" rx="1.500" /><path d="M10.500 5.500v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h2" /></>}
      </svg>{done ? 'Copied' : 'Copy'}
    </button>
  );
}

function RenameTeam({ team, onSave, onClose }: { team: AdminTeam; onSave: (n: string) => void; onClose: () => void }) {
  const [name, setName] = useState(team.name);
  return (
    <Dialog title="Rename team" onClose={onClose}>
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
      <div className="row end"><button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!name.trim()} onClick={() => { onSave(name.trim()); onClose(); }}>Save</button></div>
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
  const list = titles.length > 3 ? `${titles.slice(0, 3).join(', ')} and ${titles.length - 3} more` : titles.length > 1 ? `${titles.slice(0, -1).join(', ')} and ${titles.at(-1)}` : titles[0];
  return `Only author of ${titles.length === 1 ? 'the project' : `${titles.length} projects`}: ${list}. Add another author first.`;
}
const EditIcon = () => svg(<><path d="M4 20h4L19 9l-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" /></>);
const CancelIcon = () => svg(<path d="M6 6l12 12M18 6L6 18" />);
const TrashIcon = () => svg(<><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></>);
const TempPassIcon = () => svg(<><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5M9 2h6" /></>);

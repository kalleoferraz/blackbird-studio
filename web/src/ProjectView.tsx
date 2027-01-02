import { inSentence, numberLocale, tr, trx } from './i18n.ts';
import { Spinner } from './Spinner.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, assetUrl, startDownload, uploadFile } from './api.ts';
import { go } from './App.tsx';
import { TYPES } from './Projects.tsx';
import type { Character, Edition, Language, Me, Member, ProjectCard } from './types.ts';
import { MiniFace } from './characterArt.tsx';
import { COST_VIEWS, type CostView } from '../../src/shared/costs.ts';
import { costsShown } from './costs.tsx';
import { CostsIcon, QuillIcon } from './icons.tsx';
import { chooseEdition } from './edition.ts';
import { ago, formatBytes } from './format.ts';
import { BlackbirdIcon } from './Brand.tsx';
import { ProjectCostsCard } from './AiUsage.tsx';
import { PersonFace } from './PersonFace.tsx';
import { AccountMenu } from './AccountMenu.tsx';
import { Confirm, Dialog, MenuButton, errorText, Message } from './ui.tsx';
import { exportMenu, useScriptExport } from './SceneExport.tsx';
import { editionFileTitle } from './scriptExport.ts';
import { RestoreLibrary } from './RestoreLibrary.tsx';
import { CoverCropDialog } from './CoverCrop.tsx';
import { dropOffline, makeOffline, offlineProject, type OfflineProject } from './offline/cache.ts';
import { useOnline } from './offline/status.ts';

/** The local time for the exported file's name: DD.MM.YY HH:mm. */
function stamp(): string {
  const d = new Date(), p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${p(d.getFullYear() % 100)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function ProjectView({ me, projectId, onLogout, onAccount }: { me: Me; projectId: string; onLogout: () => void; onAccount: () => void }) {
  const [p, setP] = useState<ProjectCard | null>(null);
  const [langs, setLangs] = useState<Language[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [editions, setEditions] = useState<Edition[]>([]);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [restoring, setRestoring] = useState<File | null>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    try {
      const card = await api<ProjectCard>('GET', `/api/projects/${projectId}`);
      setP(card);
      // Only those who may see the members get the list.
      setMembers(card.permissions.includes('members.view') ? (await api<{ members: Member[] }>('GET', `/api/projects/${projectId}/members`)).members : []);
      setEditions((await api<{ editions: Edition[] }>('GET', `/api/projects/${projectId}/editions`)).editions);
    } catch (e: any) { setError(e.status === 404 ? tr('This project does not exist, or you are not a member.') : errorText(e)); }
  }, [projectId]);
  useEffect(() => { void load(); void api<{ languages: Language[] }>('GET', '/api/languages').then((r) => setLangs(r.languages)); }, [load]);

  // A new name, email or picture of one's own shows in the members list at once.
  const own = `${me.user.displayName} ${me.user.email} ${me.user.pictureId}`, shownOwn = useRef(own);
  useEffect(() => { if (shownOwn.current !== own) { shownOwn.current = own; void load(); } }, [own, load]);

  const patch = async (body: object) => { try { setP(await api<ProjectCard>('PATCH', `/api/projects/${projectId}`, body)); setError(''); } catch (e) { setError(errorText(e)); } };
  const exportProject = async () => {
    setExporting(true);
    try { await api('GET', `/api/projects/${projectId}/export/check`); startDownload(`/api/projects/${projectId}/export?stamp=${encodeURIComponent(stamp())}`); setError(''); } catch (e) { setError(errorText(e)); } finally { setExporting(false); }
  };
  if (error && !p) return <Message text={error} onClose={() => go('/')} />;
  if (!p) return <Spinner size="page" />;
  const author = p.role === 'author';

  return (
    <div className="page">
      <header className="topbar"><a href="#/" className="brand" title={tr('Projects')}><BlackbirdIcon /></a><a href="#/">{tr('← Projects')}</a><a href={`#/p/${p.id}/s`}>{tr('Script')}</a><span className="grow" />
        <AccountMenu me={me} onAccount={onAccount} onLogout={onLogout} /></header>
      <Message text={error} onClose={() => setError('')} />
      <section className="card details-card">
        <Cover p={p} author={author} onChange={(card) => setP(card)} setError={setError} reload={load} />
        <div className="details-main">
          <EditableText value={p.title} disabled={!author} className="h1" onSave={(v) => v.trim() && patch({ title: v.trim() })} />
          <EditableText value={p.subtitle ?? ''} placeholder={tr('Add a subtitle')} disabled={!author} className="sub" onSave={(v) => patch({ subtitle: v.trim() })} />
          <dl className="facts">
            <dt>{tr('Type')}</dt><dd>{TYPES.find((t) => t.id === p.type)?.label ?? p.type}</dd>
            <dt>{tr('Language')}</dt><dd>{author ? (
              <select value={p.language} onChange={(e) => void patch({ language: e.target.value })}>
                {langs.map((l) => <option key={l.code} value={l.code}>{l.flag} {l.label}</option>)}</select>) : p.language}</dd>
            <dt>{tr('Repository folder')}</dt><dd>{p.repoFolder}</dd>
            <dt>{tr('Chapters')}</dt><dd>{p.chapterCount}</dd>
            <dt>{tr('Size')}</dt><dd>{formatBytes(p.sizeBytes)}</dd>
            <dt>{tr('Last edited')}</dt><dd>{ago(p.lastEditedAt)}</dd>
            <dt>{tr('Last snapshot')}</dt><dd>{ago(p.lastSnapshotAt)}{p.dirtySince && <span className="dirty">{' '}{tr('· unsaved changes')}</span>}</dd>
          </dl>
          <button className="primary open-script" onClick={() => go(`/p/${p.id}/s`)}>{tr('Open script')}</button>
        </div>
      </section>
      <EditionsPanel projectId={p.id} editions={editions} author={author} langs={langs} onChange={load} setError={setError} coverId={p.coverAssetId} />
      {editions.filter((e) => e.myRole === 'translator').map((e) => <WorkPanel key={e.id} projectId={p.id} edition={e} mode="translate" />)}
      {editions.some((e) => e.myRole === 'voice_actor') && <section className="card"><h2>{tr('To record')}</h2>
        {editions.filter((e) => e.myRole === 'voice_actor').map((e) => <WorkPanel key={'r' + e.id} projectId={p.id} edition={e} mode="record" embedded />)}</section>}
      {(author || p.permissions.includes('members.view')) && <MembersPanel projectId={p.id} members={members} me={me} author={author} staff={author || p.memberRole === 'editor'} editions={editions} onChange={load} setError={setError} />}
      {costsShown(me, p) && members.some((m) => m.owner && m.userId === me.user.id) && <ProjectCostsCard projectId={p.id} />}
      <OfflinePanel projectId={p.id} setError={setError} />
      {author && <section className="card"><h2>{tr('Manage Project')}</h2>
        <div className="manage-actions">
          <div className="manage-col"><button disabled={exporting} onClick={() => void exportProject()}>{tr('Export')}</button>
            <p className="muted small">{tr("Saves the whole project as one .zip: project.json (story, notes, characters, AI assistants with their threads and your own private chats, and the library's file list) and all the library's files. Members, snapshots, API keys and other members' private chats are not included.")}</p></div>
          <div className="manage-col"><button onClick={() => zipInput.current?.click()}>{tr('Update assets only')}</button>
            <p className="muted small">{tr('Puts the files of an exported .zip back into this project: missing files are filled in, and for files already here you choose to keep or replace them. The story and notes are not changed.')}</p>
            <input ref={zipInput} type="file" hidden accept=".zip,application/zip"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) setRestoring(f); e.target.value = ''; }} /></div>
          <div className="manage-col"><button className="danger solid delete-project" onClick={() => setDeleting(true)}>{tr('Delete permanently')}</button>
            <p className="muted small">{tr('Removes the project and everything in it. Snapshots already in the repository are kept.')}</p></div>
        </div></section>}
      {restoring && <RestoreLibrary projectId={p.id} zip={restoring} onClose={() => { setRestoring(null); void load(); }} />}
      {deleting && <DeleteProject p={p} onClose={() => setDeleting(false)} />}
    </div>
  );
}

/** Keeps the whole project's text and structure in this browser, for working without internet. Audio is not downloaded. */
function OfflinePanel({ projectId, setError }: { projectId: string; setError: (s: string) => void }) {
  const online = useOnline();
  const [kept, setKept] = useState<OfflineProject | null | undefined>(undefined);
  const [progress, setProgress] = useState<number | null>(null);
  useEffect(() => { void offlineProject(projectId).then(setKept); }, [projectId]);
  const save = async () => {
    setProgress(0);
    try { setKept(await makeOffline(projectId, (u) => api('GET', u), setProgress)); setError(''); }
    catch (e) { setError(tr('The project could not be made available offline: {0}', errorText(e))); }
    finally { setProgress(null); }
  };
  const stop = async () => { await dropOffline(projectId); setKept(null); };
  if (kept === undefined) return null;
  return (
    <section className="card offline-card"><h2>{tr('Offline')}</h2>
      {progress !== null ? <p>{tr('Saving the project in this browser… {0}%', Math.round(progress * 100))}</p>
        : kept ? <>
          <p>{tr('Available offline in this browser · updated {0}', ago(new Date(kept.savedAt).toISOString()))}</p>
          <div className="offline-actions">
            <button disabled={!online} title={online ? undefined : tr('Needs a connection')} onClick={() => void save()}>{tr('Update now')}</button>
            <button onClick={() => void stop()}>{tr('Stop keeping offline')}</button>
          </div>
        </> : <button disabled={!online} title={online ? undefined : tr('Needs a connection')} onClick={() => void save()}>{tr('Make available offline')}</button>}
      <p className="muted small">{tr("Keeps the whole project's text and structure (story, scripts, documents, notes) in this browser, to read and edit it without internet. Edits made offline are sent when the connection is back. Audio is not downloaded: files played while online are kept and play offline too. Logging out removes everything kept.")}</p>
    </section>
  );
}

function Cover({ p, author, setError, reload }: { p: ProjectCard; author: boolean; onChange: (c: ProjectCard) => void; setError: (s: string) => void; reload: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [earlier, setEarlier] = useState<string | null>(null);
  const [cropping, setCropping] = useState(false);
  const send = async (f: File) => {
    setBusy(true);
    try { await uploadFile('PUT', `/api/projects/${p.id}/cover?name=${encodeURIComponent(f.name)}`, f); setError(''); await reload(); }
    catch (e: any) {
      if (e.code === 'same_as_earlier_cover') setEarlier(e.body.assetId);
      else setError(errorText(e));
    } finally { setBusy(false); }
  };
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); setError(''); await reload(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  if (!p.coverAssetId && !author) return null;
  return (
    <div className={'cover' + (p.coverAssetId ? '' : ' empty')}>
      {p.coverAssetId ? <img src={assetUrl(p.coverAssetId, true)} alt={tr('Cover')} /> : <span className="muted">{tr('No cover')}</span>}
      {author && <div className="cover-actions">
        <button disabled={busy} onClick={() => input.current?.click()}>{p.coverAssetId ? tr('Replace cover') : tr('Add cover')}</button>
        {p.coverAssetId && <button disabled={busy} title={tr('Choose the part of the cover shown in the Projects list')} onClick={() => setCropping(true)}>{tr('List view area')}</button>}
        {p.coverAssetId && <button disabled={busy} onClick={() => void act(() => api('DELETE', `/api/projects/${p.id}/cover`))}>{tr('Remove')}</button>}
      </div>}
      <input ref={input} type="file" hidden accept="image/jpeg,image/png,image/webp,image/gif,image/svg+xml"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void send(f); e.target.value = ''; }} />
      {cropping && p.coverAssetId && <CoverCropDialog projectId={p.id} assetId={p.coverAssetId} crop={p.coverCrop} onSaved={reload} onClose={() => setCropping(false)} />}
      {earlier && <Confirm title={tr('Earlier cover')} confirmLabel={tr('Use it again')}
        message={tr('This image is an earlier cover of this project. Swap it back in? The current cover becomes an earlier one.')}
        onConfirm={() => act(() => api('POST', `/api/projects/${p.id}/cover/use`, { assetId: earlier }))} onClose={() => setEarlier(null)} />}
    </div>
  );
}

function EditableText({ value, onSave, className, placeholder, disabled }: { value: string; onSave: (v: string) => void; className?: string; placeholder?: string; disabled?: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  if (disabled) return <div className={className}>{value}</div>;
  return <input className={'inline ' + (className ?? '')} value={text} placeholder={placeholder}
    onChange={(e) => setText(e.target.value)} onBlur={() => text !== value && onSave(text)}
    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setText(value); (e.target as HTMLInputElement).blur(); } }} />;
}

const ROLE_LABEL: Record<string, string> = { author: tr('Author'), editor: tr('Editor'), voice_actor: tr('Voice actor'), translator: tr('Translator'), reviewer: tr('Reviewer'), reader: tr('Viewer'), viewer: tr('Viewer') };

const COST_LABEL: Record<CostView, string> = { hide: tr('Hide'), wanted: tr('Show if wanted'), show: tr('Show') };
const COST_HINT: Record<CostView, string> = { hide: tr('never sees prices here'), wanted: tr('sees prices here if they chose to in Account settings'), show: tr('always sees prices here') };
/** Whether a member sees prices: a coin that is struck through, outlined or full. Its menu changes it. */
function CostViewButton({ member, self, onPick }: { member: Member; self: boolean; onPick: (v: CostView) => void }) {
  const now = member.costs, title = member.owner ? (self ? tr('You pay, so this is your own choice, in Account settings') : tr('{0} pays, so this is their own choice, in Account settings', member.name)) : `${member.name} ${COST_HINT[now]}`;
  const icon = <span className={`cost-view ${now}`}><CostsIcon /></span>;
  if (member.owner || self) return <span className="cost-view-fixed" role="img" title={member.owner ? title : tr('{0}. Another author or editor sets this', title)} aria-label={title}>{icon}</span>;
  return <MenuButton className="icon-btn" title={title} items={[{ heading: tr('Prices and costs') }, ...COST_VIEWS.map((v) => ({ label: COST_LABEL[v], checked: v === now, onClick: () => { if (v !== now) onPick(v); } }))]}>{icon}</MenuButton>;
}

function MembersPanel({ projectId, members, me, author, staff, editions, onChange, setError }: {
  projectId: string; members: Member[]; me: Me; author: boolean; /** Authors and editors. */ staff: boolean; editions: Edition[]; onChange: () => void; setError: (s: string) => void;
}) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ id: string; name: string; email: string }[]>([]);
  const [role, setRole] = useState('viewer');
  const [editionId, setEditionId] = useState('');
  const [chars, setChars] = useState<Character[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [voicing, setVoicing] = useState<{ userId: string; name: string; editionId: string; picked: string[] } | null>(null);
  const [asking, setAsking] = useState<{ title: string; message: string; confirmLabel: string; go: () => void | Promise<void> } | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(() => { void api<{ users: any[] }>('GET', `/api/projects/${projectId}/user-search?q=${encodeURIComponent(q.trim())}`)
      .then((r) => setFound(r.users.map((u) => ({ id: u.id ?? u.userId, name: u.name ?? u.displayName, email: u.email })))).catch(() => setFound([])); }, 250);
    return () => clearTimeout(t);
  }, [q, projectId]);
  useEffect(() => {
    if (!author) return;
    void api<{ characters: Character[] }>('GET', `/api/projects/${projectId}/characters`)
      .then((r) => setChars(r.characters)).catch(() => setChars([]));
  }, [author, projectId]);
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); setError(''); onChange(); } catch (e: any) { setError(e.code === 'last_author' ? tr('A project needs at least one author.') : errorText(e)); } };
  const editionName = (id: string) => { const e = editions.find((x) => x.id === id); return e ? (e.nickname || e.languageLabel) : ''; };
  const add = (userId: string) => run(async () => {
    await api('PUT', `/api/projects/${projectId}/members/${userId}`, { role, ...(role !== 'author' && editionId ? { edition: editionId } : {}), ...(role === 'voice_actor' ? { characterIds: picked } : {}) });
    setQ('');
  });
  return (
    <section className="card">
      <h2>{tr('Members')}</h2>
      <table className="table members">
        <thead><tr><th>{tr('Name')}</th><th>{tr('Email')}</th>{editions.map((ed) => <th key={ed.id} title={ed.title}>{ed.flag} {ed.languageLabel} · {ed.title}</th>)}{staff && <th className="mem-costs">{tr('Prices')}</th>}<th /></tr></thead>
        <tbody>{members.map((m) => {
          const put = (role: string, edition?: string) => run(() => api('PUT', `/api/projects/${projectId}/members/${m.userId}`, { role, ...(edition ? { edition } : {}) }));
          const isAuthor = m.role === 'author';
          const soleAuthor = isAuthor && members.filter((x) => x.role === 'author').length === 1;
          const iOwn = members.some((x) => x.owner && x.userId === me.user.id);
          return (
        <tr key={m.userId}>
          <td className="mem-name"><PersonFace name={m.name} pictureId={m.pictureId} /> {m.name}{m.userId === me.user.id && ` ${tr('(you)')}`}{m.owner && <span className="muted small" title={tr("The project works with this person's ElevenLabs and GitHub accounts")}>{' '}{tr('· Owner')}</span>}</td><td className="mem-email muted">{m.email}</td>
          {editions.map((ed) => {
            const here = (m.editions ?? []).find((x) => x.editionId === ed.id);
            const mine = isAuthor ? 'author' : here?.role;
            // The edition's name stands before the role on a phone, where the table has no header.
            const label = <span className="mem-edition"><span aria-hidden="true">{ed.flag}</span> {ed.nickname || ed.title}</span>;
            const faces = isAuthor ? undefined : here?.characterIds?.map((id) => chars.find((c) => c.id === id)).filter((c): c is Character => !!c).map((c) => <MiniFace key={c.id} character={c} />);
            if (!author || soleAuthor || m.owner) return <td key={ed.id} className="mem-role">{label}{mine ? <span className="member-role">{ROLE_LABEL[mine] ?? mine}{faces}</span> : <span className="muted">{tr('No access')}</span>}</td>;
            const pickVoices = () => setVoicing({ userId: m.userId, name: m.name, editionId: ed.id, picked: (!isAuthor && here?.characterIds) || [] });
            const only = isAuthor || (!!mine && (m.editions ?? []).length <= 1);
            const choose = (to: string) => {
              const give = () => (to === 'voice_actor' ? pickVoices() : put(to === 'reader' ? 'viewer' : to, ed.id));
              // Author is the one role that covers every edition, so a change to or from it reaches the other editions too.
              if (to === 'author') setAsking({ title: tr('Make author'), confirmLabel: tr('Make author'), go: () => put('author'),
                message: tr('An author can do everything, in every edition. Make {0} an author? This replaces their current roles.', m.name) });
              else if (isAuthor && editions.length > 1) setAsking({ title: tr('Change author'), confirmLabel: tr('Change role'), go: give,
                message: tr('{0} will no longer be an author. They become {1} in "{2}" and have no access to the other editions until you give them a role there.', m.name, inSentence(ROLE_LABEL[to]!), ed.nickname || ed.title) });
              else if (to) void give();
              else void run(() => api('DELETE', `/api/projects/${projectId}/members/${m.userId}?edition=${ed.id}`));
            };
            return <td key={ed.id} className="mem-role">{label}
              <select value={mine ?? ''} aria-label={tr('Role of {0} in {1}', m.name, ed.nickname || ed.title)} onChange={(e) => choose(e.target.value)}>
                <option value="" disabled={only} title={only ? tr('Use Remove to take them out of the project') : undefined}>{tr('No access')}</option>
                {['editor', 'reviewer', 'translator', 'voice_actor', 'reader'].map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                <option value="author">{tr('Author')}{editions.length > 1 ? ` ${tr('(all editions)')}` : ''}</option>
              </select>
              {mine === 'voice_actor' && <button className="linklike member-faces" title={tr('Change the characters')} onClick={pickVoices}><span className="mem-chars">{tr('Characters')}</span>{faces?.length ? faces : tr('Pick characters')}</button>}</td>;
          })}
          {staff && <td className="mem-costs"><span className="mem-chars">{tr('Prices')}</span><CostViewButton member={m} self={m.userId === me.user.id} onPick={(costs) => void run(() => api('PUT', `/api/projects/${projectId}/members/${m.userId}/costs`, { costs }))} /></td>}
          <td className="mem-leave">{iOwn && isAuthor && !m.owner && <button onClick={() => setAsking({ title: tr('Make owner'), confirmLabel: tr('Make owner'),
            go: () => run(() => api('PUT', `/api/projects/${projectId}/owner`, { userId: m.userId })),
            message: tr("From then on the project works with {0}'s ElevenLabs and GitHub accounts instead of yours, and only {0} can hand it over again. Voices that exist only in your ElevenLabs account stop working here.", m.name) })}>{tr('Make owner')}</button>}
          {(author || m.userId === me.user.id) && <button className="danger" disabled={m.owner} title={m.owner ? (soleAuthor ? tr('A project needs at least one author') : tr('Make another author the owner first')) : undefined} onClick={() => void run(async () => {
            await api('DELETE', `/api/projects/${projectId}/members/${m.userId}`);
            if (m.userId === me.user.id) go('/');
          })}>{m.userId === me.user.id ? tr('Leave') : tr('Remove')}</button>}</td>
        </tr>); })}</tbody></table>
      {author && <div className="add-member">
        <div className="row">
          <select value={role} onChange={(e) => { setRole(e.target.value); setPicked([]); }} aria-label={tr('Role')}>
            {['editor', 'reviewer', 'translator', 'voice_actor', 'viewer', 'author'].map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
          {role !== 'author' && editions.length > 1 && <select value={editionId} onChange={(e) => setEditionId(e.target.value)} aria-label={tr('Edition')}>
            <option value="">{editionName(editions.find((e) => e.isOriginal)?.id ?? '') || tr('Original')}{' '}{tr('(original)')}</option>
            {editions.filter((e) => !e.isOriginal).map((e) => <option key={e.id} value={e.id}>{editionName(e.id)}</option>)}</select>}
        </div>
        {role === 'voice_actor' && <div className="char-pick">{chars.map((c) => (
          <label key={c.id} className={'char-opt' + (picked.includes(c.id) ? ' on' : '')}>
            <input type="checkbox" checked={picked.includes(c.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, c.id] : picked.filter((x) => x !== c.id))} />
            <MiniFace character={c} /><span className="char-opt-name">{c.name}</span></label>))}</div>}
        <input placeholder={tr('Add someone from your teams (name or email)')} value={q} onChange={(e) => setQ(e.target.value)} />
        {found.length > 0 && <div className="found">{found.map((u) => (
          <div key={u.id} className="row"><span className="grow">{u.name} <span className="muted">{u.email}</span></span>
            <button disabled={role === 'voice_actor' && picked.length === 0} title={role === 'voice_actor' && picked.length === 0 ? tr('Pick the characters first') : undefined}
              onClick={() => void add(u.id)}>{tr('Add as {0}', inSentence(ROLE_LABEL[role]!))}</button></div>))}</div>}
        {q.trim().length >= 2 && found.length === 0 && <p className="muted">{tr('No one found. You can only add people who share a team with you.')}</p>}
      </div>}
      {asking && <Confirm title={asking.title} message={asking.message} confirmLabel={asking.confirmLabel} onConfirm={asking.go} onClose={() => setAsking(null)} />}
      {voicing && <Dialog title={tr('Characters voiced by {0}', voicing.name)} onClose={() => setVoicing(null)}>
        <div className="char-pick">{chars.map((c) => (
          <label key={c.id} className={'char-opt' + (voicing.picked.includes(c.id) ? ' on' : '')}>
            <input type="checkbox" checked={voicing.picked.includes(c.id)} onChange={(e) => setVoicing({ ...voicing, picked: e.target.checked ? [...voicing.picked, c.id] : voicing.picked.filter((x) => x !== c.id) })} />
            <MiniFace character={c} /><span className="char-opt-name">{c.name}</span></label>))}</div>
        <div className="row end"><button onClick={() => setVoicing(null)}>{tr('Cancel')}</button>
          <button className="primary" disabled={voicing.picked.length === 0} onClick={() => { const v = voicing; setVoicing(null);
            void run(() => api('PUT', `/api/projects/${projectId}/members/${v.userId}`, { role: 'voice_actor', edition: v.editionId, characterIds: v.picked })); }}>{tr('Save')}</button></div>
      </Dialog>}
    </section>
  );
}

/** Opens an edition's script at a cue, or at a character. */
function openAt(projectId: string, editionId: string, target: { segmentId?: string; cueId?: string; characterId?: string }) {
  try { sessionStorage.setItem('rs.goto', JSON.stringify({ projectId, ...target })); } catch { /* the script still opens */ }
  chooseEdition(projectId, editionId);
  go(`/p/${projectId}/s`);
}

/** A duration as "1 hour 32 min 12 s", leaving out the units that are zero. */
function spokenTime(ms: number): string {
  const t = Math.round(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  const parts = [h ? (h === 1 ? tr('{0} hour', h) : tr('{0} hours', h)) : '', m ? tr('{0} min', m) : '', sec ? `${sec} s` : ''].filter(Boolean);
  return parts.join(' ') || '0 s';
}

/**
 * A member's work list in one edition, grouped by chapter and segment, each item with a way there.
 * translate (a translator): what is still to translate, with the original's text and the words left.
 * record (a voice actor): the speeches of their characters still without a take, with the seconds left.
 */
function WorkPanel({ projectId, edition, mode, embedded }: { projectId: string; edition: Edition; mode: 'translate' | 'record'; /** A section inside another card (To record: one per edition). */ embedded?: boolean }) {
  type Item = { id: string; segmentId: string; chapter: string; segment: string; scene: number; startMs: number; original?: string; text?: string; lengthMs?: number; character?: string; colour?: string };
  const [list, setList] = useState<{ cues: Item[]; characters: { id: string; name: string }[]; playing: { id: string; name: string; colour: string }[] } | null>(null);
  useEffect(() => {
    void api<{ cues: Item[]; characters?: { id: string; name: string }[]; playing?: { id: string; name: string; colour: string }[] }>('GET', `/api/editions/${edition.id}/${mode === 'translate' ? 'to-translate' : 'to-record'}`)
      .then((r) => setList({ cues: r.cues, characters: r.characters ?? [], playing: r.playing ?? [] })).catch(() => setList(null));
  }, [edition.id, mode]);
  const textOf = (q: Item) => (mode === 'translate' ? q.original : q.text) ?? '';
  const verb = mode === 'translate' ? tr('to translate') : tr('to record');
  const goTo = (target: Parameters<typeof openAt>[2]) => openAt(projectId, edition.id, target);
  const excerpt = (t: string) => { const x = t.replace(/[*_#>`\[\]]/g, '').replace(/\s+/g, ' ').trim(); return x.length > 90 ? x.slice(0, 90) + '…' : x || '(empty)'; };
  const total = list ? list.cues.length + list.characters.length : 0;
  // Groups start closed, each with a count: Characters, then each chapter, and each chapter's segments.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (k: string) => setOpened((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const wordsIn = (t: string) => t.replace(/[*_#>`\[\]]/g, ' ').split(/\s+/).filter(Boolean).length;
  const chapters: { key: string; title: string; count: number; words: number; segments: { key: string; title: string; cues: Item[]; words: number }[] }[] = [];
  for (const q of list?.cues ?? []) {
    let ch = chapters[chapters.length - 1];
    if (!ch || ch.title !== q.chapter) { ch = { key: 'c' + q.id, title: q.chapter, count: 0, words: 0, segments: [] }; chapters.push(ch); }
    let sg = ch.segments[ch.segments.length - 1];
    if (!sg || sg.key !== 's' + q.segmentId) { sg = { key: 's' + q.segmentId, title: q.segment, cues: [], words: 0 }; ch.segments.push(sg); }
    const w = mode === 'translate' ? wordsIn(textOf(q)) : (q.lengthMs ?? 0);
    sg.cues.push(q); sg.words += w; ch.count++; ch.words += w;
  }
  const head = (key: string, cls: string, title: string, count: number, words?: number) => (
    <div key={key} className={'xl-head ' + cls}>
      <button type="button" className="xl-toggle" aria-expanded={opened.has(key)} onClick={() => toggle(key)}>
        <span className={'xl-caret' + (opened.has(key) ? ' open' : '')} aria-hidden="true">▸</span>{title}
        <span className="xl-sum">{count} {verb}{words === undefined ? '' : mode === 'translate' ? (words === 1 ? ` ${tr('· {0} word', words.toLocaleString(numberLocale()))}` : ` ${tr('· {0} words', words.toLocaleString(numberLocale()))}`) : ` · ${spokenTime(words)}`}</span>
      </button></div>);
  const goIcon = <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>;
  return (
    <section className={embedded ? 'translate-card xl-edition' : 'card translate-card'}>
      {embedded
        ? <h3 className="xl-ed-head">{edition.flag} {edition.title}{list && list.playing.length > 0 && <span className="xl-playing">{' '}{tr('as')}{' '}{list.playing.map((c, i) => <span key={c.id}>{i > 0 && (i === list.playing.length - 1 ? ` ${tr('and')} ` : ', ')}<b style={{ color: c.colour }}>{c.name}</b></span>)}</span>}
            <span className="muted small">{list ? ` ${tr('· {0} left', total)}` : ''}</span></h3>
        : <h2>{mode === 'translate' ? tr('To translate') : tr('To record')} <span className="muted small">{edition.flag} {edition.title}{list ? ` ${tr('· {0} left', total)}` : ''}</span></h2>}
      {!list ? <Spinner /> : total === 0 ? <p className="muted">{mode === 'translate' ? tr('Nothing left to translate.') : tr('Nothing left to record.')}</p> : (
        <div className="xl-scroll">
          {list.characters.length > 0 && head('chars', 'xl-ch', tr('Characters'), list.characters.length)}
          {opened.has('chars') && list.characters.map((c) => (
            <div key={c.id} className="xl-row" onClick={() => goTo({ characterId: c.id })}><span className="xl-text">{c.name}</span>
              <span className="xl-go"><button className="icon-btn" title={tr('Open this character')} aria-label={tr('Open {0}', c.name)} onClick={(e) => { e.stopPropagation(); goTo({ characterId: c.id }); }}>{goIcon}</button></span></div>))}
          {chapters.flatMap((ch) => [
            head(ch.key, 'xl-ch', ch.title, ch.count, ch.words),
            ...(!opened.has(ch.key) ? [] : ch.segments.flatMap((sg) => [
              head(sg.key, 'xl-seg', sg.title, sg.cues.length, sg.words),
              ...(!opened.has(sg.key) ? [] : sg.cues.map((q) => (
                <div key={q.id} className="xl-row" onClick={() => goTo({ segmentId: q.segmentId, cueId: q.id })}><span className="xl-text"><span className="xl-scene" title={tr('Scene {0}', q.scene)}>{q.scene}</span>{q.character && <b className="xl-who" style={{ color: q.colour }}>{q.character}</b>}{excerpt(textOf(q))}</span>
                  <span className="xl-go"><button className="icon-btn" title={tr('Go to this cue in the script')} aria-label={tr('Go to this cue')} onClick={(e) => { e.stopPropagation(); goTo({ segmentId: q.segmentId, cueId: q.id }); }}>{goIcon}</button></span></div>))),
            ])),
          ])}
        </div>)}
    </section>
  );
}

function DeleteProject({ p, onClose }: { p: ProjectCard; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  const [deleteFiles, setDeleteFiles] = useState(false);
  return (
    <Dialog title={tr('Delete permanently')} onClose={onClose}>
      <p>{tr('This cannot be undone. Type the project title to confirm:')}</p>
      <p><strong>{p.title}</strong></p>
      <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
      <label className="check"><input type="checkbox" checked={deleteFiles} onChange={(e) => setDeleteFiles(e.target.checked)} />
        {tr("Also delete the project's files (library, covers, pictures) from disk. Unchecked, they are kept on the server.")}</label>
      <Message text={error} onClose={() => setError('')} />
      <div className="row end"><button onClick={onClose}>{tr('Cancel')}</button>
        <button className="danger solid" disabled={typed !== p.title} onClick={async () => {
          try { await api('DELETE', `/api/projects/${p.id}`, { confirmTitle: typed, deleteFiles }); go('/'); } catch (e) { setError(errorText(e)); }
        }}>{tr('Delete forever')}</button></div>
    </Dialog>
  );
}

/** The editions of the project: language, title, size and last edit, with a button that opens each one's script. */
function EditionsPanel({ projectId, editions, author, langs, onChange, setError, coverId }: {
  projectId: string; editions: Edition[]; author: boolean; langs: Language[]; onChange: () => Promise<void>; setError: (s: string) => void; coverId: string | null;
}) {
  const open = (e: Edition) => { chooseEdition(projectId, e.id); go(`/p/${projectId}/s`); };
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<Edition | null>(null);
  const [editingEd, setEditingEd] = useState<Edition | null>(null);
  const scriptExport = useScriptExport({ projectId, onError: setError, onShow: (piece, at) => openAt(projectId, piece.editionId!, at) });
  const coverInput = useRef<HTMLInputElement>(null);
  const coverFor = useRef<Edition | null>(null);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); setError(''); await onChange(); } catch (x) { setError(errorText(x)); } };
  const pickCover = (e: Edition) => { coverFor.current = e; coverInput.current?.click(); };
  const sendCover = (f: File) => {
    const e = coverFor.current;
    if (e) void act(() => uploadFile('PUT', `/api/editions/${e.id}/cover?name=${encodeURIComponent(f.name)}`, f));
  };
  return (
    <section className="card editions-card">
      <h2>{tr('Editions')}</h2>
      {editions.length === 0 ? <p className="muted">{tr('No editions.')}</p> : (
        <table className="editions">
          <thead><tr><th>{tr('Language')}</th><th>{tr('Title')}</th><th className="num">{tr('Size')}</th><th>{tr('Last edit')}</th><th aria-label={tr('Actions')} /></tr></thead>
          <tbody>{editions.map((e) => (
            <tr key={e.id}>
              <td className="lang"><span className="flag" aria-hidden="true">{e.flag}</span> {e.languageLabel}</td>
              <td className="ed-name">{e.coverAssetId ? <img className="ed-cover" src={assetUrl(e.coverAssetId, true)} alt="" /> : e.isOriginal && coverId ? <img className="ed-cover" src={assetUrl(coverId, true)} alt="" /> : <span className="ed-cover none" />}
                <div><span className="ed-title">{e.title}</span>{e.isOriginal && <span className="ed-tag">{tr('original')}</span>}
                {e.nickname && <div className="muted small">{e.nickname}</div>}</div></td>
              <td className="num">{formatBytes(e.sizeBytes ?? 0)}</td>
              <td>{ago(e.lastEditedAt ?? null)}</td>
              <td className="ed-actions">
                <button className="round open-ed" title={tr('Open the script of {0}', e.title)} aria-label={tr('Open the script of {0}', e.title)} onClick={() => open(e)}><QuillIcon /></button>
                {(author || e.myRole === 'editor') && <MenuButton className="ed-menu" title={tr('Edition options')} items={[
                  ...(author ? [{ label: tr('Edit…'), onClick: () => setEditingEd(e) }] : []),
                  ...(author && !e.isOriginal ? [{ label: e.coverAssetId ? tr('Replace cover…') : tr('Add cover…'), onClick: () => pickCover(e) }] : []),
                  ...(author && !e.isOriginal && e.coverAssetId ? [
                    { label: tr('Use as project cover'), onClick: () => void act(() => api('POST', `/api/editions/${e.id}/cover/use-for-project`)) },
                    { label: tr('Remove cover'), onClick: () => void act(() => api('DELETE', `/api/editions/${e.id}/cover`)) },
                  ] : []),
                  ...(author ? ['sep' as const] : []),
                  exportMenu((format) => scriptExport.ask({ editionId: e.id, title: e.title, subtitle: e.subtitle, fileTitle: editionFileTitle(e), scope: { kind: 'project' } }, format)),
                ]}>⋯</MenuButton>}
                {author && <button className="danger" disabled={editions.length <= 1} title={editions.length <= 1 ? tr('A project keeps at least one edition') : undefined}
                  onClick={() => setRemoving(e)}>{tr('Remove')}</button>}
              </td>
            </tr>))}</tbody>
        </table>)}
      {author && <div className="row"><button onClick={() => setCreating(true)}>{tr('New Edition')}</button></div>}
      <input ref={coverInput} type="file" hidden accept="image/jpeg,image/png,image/webp,image/gif,image/svg+xml"
        onChange={(ev) => { const f = ev.target.files?.[0]; if (f) sendCover(f); ev.target.value = ''; }} />
      {scriptExport.dialogs}
      {editingEd && <EditEditionDialog edition={editingEd} langs={langs} setError={setError}
        onClose={() => setEditingEd(null)} onSaved={async () => { setEditingEd(null); await onChange(); }} />}
      {removing && <RemoveEditionDialog edition={removing} setError={setError}
        onClose={() => setRemoving(null)} onRemoved={async () => { setRemoving(null); await onChange(); }} />}
      {creating && <NewEditionDialog projectId={projectId} editions={editions} langs={langs} setError={setError}
        onClose={() => setCreating(false)} onCreated={async () => { setCreating(false); await onChange(); }} />}
    </section>
  );
}

/** Makes an edition from a source edition: its title, subtitle, nickname and language (with locale). */
function NewEditionDialog({ projectId, editions, langs, onClose, onCreated, setError }: {
  projectId: string; editions: Edition[]; langs: Language[]; onClose: () => void; onCreated: () => Promise<void>; setError: (s: string) => void;
}) {
  const first = editions.find((e) => e.isOriginal) ?? editions[0];
  const [source, setSource] = useState(first?.id ?? '');
  const from = editions.find((e) => e.id === source);
  const [title, setTitle] = useState(from?.title ?? '');
  const [subtitle, setSubtitle] = useState(from?.subtitle ?? '');
  const [nickname, setNickname] = useState('');
  const [language, setLanguage] = useState(from?.language ?? langs[0]?.code ?? '');
  const [busy, setBusy] = useState(false);
  const pick = (id: string) => {
    const e = editions.find((x) => x.id === id);
    setSource(id);
    if (e) { setTitle(e.title); setSubtitle(e.subtitle ?? ''); setLanguage(e.language); }
  };
  const create = async () => {
    setBusy(true);
    try {
      await api('POST', `/api/projects/${projectId}/editions`, { source, title: title.trim(), subtitle: subtitle.trim() || null, nickname: nickname.trim() || null, language });
      setError('');
      await onCreated();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog title={tr('New Edition')} onClose={onClose}>
      <div className="form-grid">
        <label>{tr('Copied from')}<select value={source} onChange={(e) => pick(e.target.value)}>
          {editions.map((e) => <option key={e.id} value={e.id}>{e.flag} {e.languageLabel} - {e.title}{e.nickname ? ` (${e.nickname})` : ''}</option>)}</select></label>
        <label>{tr('Title')}<input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus /></label>
        <label>{tr('Subtitle')}<input value={subtitle} maxLength={200} onChange={(e) => setSubtitle(e.target.value)} /></label>
        <label>{tr('Nickname')}<input value={nickname} maxLength={200} placeholder={tr('Such as 2nd Edition in English')} onChange={(e) => setNickname(e.target.value)} /></label>
        <label>{tr('Language')}<select value={language} onChange={(e) => setLanguage(e.target.value)}>
          {langs.map((l) => <option key={l.code} value={l.code}>{l.flag} {l.label} {l.name}</option>)}</select></label>
      </div>
      <p className="muted small">{tr('The new edition starts as a copy of the chosen one: its chapters, segments, scenes and cues, all marked to translate.')}</p>
      <div className="row end">
        <button onClick={onClose}>{tr('Cancel')}</button>
        <button className="primary" disabled={busy || !source || !title.trim() || !language} onClick={() => void create()}>{tr('Create')}</button>
      </div>
    </Dialog>
  );
}

/** Removes an edition. Files of it that other editions use are kept in Shared Storyline, or removed with it. */
function RemoveEditionDialog({ edition, onClose, onRemoved, setError }: {
  edition: Edition; onClose: () => void; onRemoved: () => Promise<void>; setError: (s: string) => void;
}) {
  const [info, setInfo] = useState<{ files: number; used: { assetId: string; path: string; editions: string[] }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<typeof info>('GET', `/api/editions/${edition.id}/removal`).then(setInfo).catch((e) => { setError(errorText(e)); onClose(); });
  }, [edition.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const remove = async (files?: 'keep' | 'remove') => {
    setBusy(true);
    try { await api('DELETE', `/api/editions/${edition.id}${files ? `?files=${files}` : ''}`); setError(''); await onRemoved(); }
    catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const name = `${edition.languageLabel} - ${edition.title}`;
  return (
    <Dialog title={tr('Remove edition')} onClose={onClose} wide={!!info?.used.length}>
      {!info ? <Spinner size="small" text={tr('Checking its files…')} /> : info.used.length === 0 ? (<>
        <p>{(info.files === 1 ? trx('Remove {0}? Its script, notes and {1} file are deleted. This cannot be undone.', <b>{name}</b>, info.files) : trx('Remove {0}? Its script, notes and {1} files are deleted. This cannot be undone.', <b>{name}</b>, info.files))}</p>
        <div className="row end"><button onClick={onClose}>{tr('Cancel')}</button>
          <button className="danger solid" disabled={busy} onClick={() => void remove()}>{tr('Remove')}</button></div>
      </>) : (<>
        <p>{(info.used.length === 1 ? trx('Other editions use {0} file of {1}:', info.used.length, <b>{name}</b>) : trx('Other editions use {0} files of {1}:', info.used.length, <b>{name}</b>))}</p>
        <ul className="used-files">{info.used.map((u) => <li key={u.assetId}><code>{u.path}</code> <span className="muted small">{tr('used by {0}', u.editions.join(', '))}</span></li>)}</ul>
        <p className="muted small">{trx("<0>Keep these files</0> moves them to the project's library under Shared Storyline, where those editions keep using them.<1> Remove all</1> deletes them too: those takes show a missing file, with a comment saying who removed it.", <b />, <b />)}</p>
        <div className="row end"><button onClick={onClose}>{tr('Cancel')}</button>
          <button disabled={busy} onClick={() => void remove('keep')}>{tr('Keep these files')}</button>
          <button className="danger solid" disabled={busy} onClick={() => void remove('remove')}>{tr('Remove all')}</button></div>
      </>)}
    </Dialog>
  );
}

/** Title, subtitle, nickname and language of an edition; a new title or language renames its library folder. */
function EditEditionDialog({ edition, langs, onClose, onSaved, setError }: {
  edition: Edition; langs: Language[]; onClose: () => void; onSaved: () => Promise<void>; setError: (s: string) => void;
}) {
  const [title, setTitle] = useState(edition.title);
  const [subtitle, setSubtitle] = useState(edition.subtitle ?? '');
  const [nickname, setNickname] = useState(edition.nickname ?? '');
  const [language, setLanguage] = useState(edition.language);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api('PATCH', `/api/editions/${edition.id}`, { title: title.trim(), subtitle: subtitle.trim() || null, nickname: nickname.trim() || null, language });
      setError(''); await onSaved();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog title={tr('Edit edition')} onClose={onClose}>
      <div className="form-grid">
        <label>{tr('Title')}<input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus /></label>
        <label>{tr('Subtitle')}<input value={subtitle} maxLength={200} onChange={(e) => setSubtitle(e.target.value)} /></label>
        <label>{tr('Nickname')}<input value={nickname} maxLength={200} onChange={(e) => setNickname(e.target.value)} /></label>
        <label>{tr('Language')}<select value={language} onChange={(e) => setLanguage(e.target.value)}>
          {langs.map((l) => <option key={l.code} value={l.code}>{l.flag} {l.label} {l.name}</option>)}</select></label>
      </div>
      <div className="row end"><button onClick={onClose}>{tr('Cancel')}</button>
        <button className="primary" disabled={busy || !title.trim()} onClick={() => void save()}>{tr('Save')}</button></div>
    </Dialog>
  );
}

import { tr, trx } from './i18n.ts';
import { Spinner } from './Spinner.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, assetUrl } from './api.ts';
import { go } from './App.tsx';
import { AccountMenu } from './AccountMenu.tsx';
import type { Language, Me, ProjectCard } from './types.ts';
import { ago, formatBytes } from './format.ts';
import { Brand } from './Brand.tsx';
import { InstallButton } from './install.tsx';
import { cropStyle } from './CoverCrop.tsx';
import { CARD_COVER_RATIO } from '../../src/shared/cover.ts';
import { Dialog, errorText, Message } from './ui.tsx';
import { PROJECT_FILE, RestoreLibrary } from './RestoreLibrary.tsx';
import { readZipEntry, readZipIndex } from './zip.ts';

export const TYPES = [
  { id: 'audiobook', label: tr('Audiobook') }, { id: 'textbook', label: tr('Textbook') }, { id: 'film', label: tr('Film') },
  { id: 'series', label: tr('Series') }, { id: 'podcast', label: tr('Podcast') },
];

export function Projects({ me, onLogout, onAccount }: { me: Me; onLogout: () => void; onAccount: () => void }) {
  const [list, setList] = useState<ProjectCard[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [clash, setClash] = useState<{ file: unknown; folder: string; suggestion: string; existing?: { id: string; title: string } } | null>(null);
  // The zip being imported (null for a plain .json) and where its files go once the project exists.
  const zip = useRef<File | null>(null);
  const [restoring, setRestoring] = useState<{ projectId: string; title: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => setList((await api<{ projects: ProjectCard[] }>('GET', '/api/projects')).projects), []);
  useEffect(() => { void load(); }, [load]);
  // Import: read the file, check that it is a project file, then let the server create it. When a project already
  // uses the file's repository folder, ask whether to import into another folder.
  const send = async (file: unknown, repoFolder?: string) => {
    setBusy(true);
    setMessage('');
    try {
      const r = await api<{ id: string }>('POST', '/api/projects/import', repoFolder === undefined ? { file } : { file, repoFolder });
      setClash(null);
      if (zip.current) setRestoring({ projectId: r.id, title: tr('Importing files') }); // the project exists now; its files follow
      else go(`/p/${r.id}/s`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'folder_taken') setClash({ file, folder: e.body.folder, suggestion: e.body.suggestion, existing: e.body.existing });
      else { setClash(null); setMessage(errorText(e)); }
    } finally { setBusy(false); }
  };
  const pick = async (f: File) => {
    zip.current = null;
    let data: any;
    const head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
    if (head[0] === 0x50 && head[1] === 0x4b) { // a zip: the project is its project.json
      try {
        const entry = (await readZipIndex(f)).find((e) => e.name.toLowerCase() === PROJECT_FILE);
        if (!entry) { setMessage(tr('"{0}" is not a project export: it has no {1} in its root.', f.name, PROJECT_FILE)); return; }
        data = JSON.parse(await (await readZipEntry(f, entry)).text());
        zip.current = f;
      } catch (e) { setMessage(tr('"{0}" could not be read: {1}', f.name, errorText(e))); return; }
    } else {
      try { data = JSON.parse(await f.text()); } catch { setMessage(tr('"{0}" is not a project file: it is not a zip and not valid JSON.', f.name)); return; }
    }
    if (data?.format !== 'blackbird-project' || typeof data?.project?.title !== 'string') { setMessage(tr('"{0}" is not a project file exported from this app.', f.name)); return; }
    if (data.version !== 1) { setMessage(tr('"{0}" was made by a different version of the app (file version {1}).', f.name, String(data.version))); return; }
    await send(data);
  };
  return (
    <div className="page">
      <header className="topbar"><Brand /><span className="grow" />
        <InstallButton />
        <AccountMenu me={me} onAccount={onAccount} onLogout={onLogout} /></header>
      <div className="row"><h1 className="grow">{tr('Projects')}</h1><button disabled={busy} onClick={() => picker.current?.click()}>{tr('Import')}</button>
        <button className="primary" onClick={() => setCreating(true)}>{tr('New project')}</button>
        <input ref={picker} type="file" hidden accept=".zip,.json,application/zip,application/json" onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); e.target.value = ''; }} /></div>
      <Message text={message} onClose={() => setMessage('')} />
      {list === null ? <Spinner size="page" /> : list.length === 0 ? <p className="muted">{tr('No projects yet. Create the first one.')}</p> : (
        <div className="grid">
          {list.map((p) => (
            <a key={p.id} className="project-card" href={`#/p/${p.id}/s`}>
              {p.coverAssetId && <div className="pc-cover" style={{ aspectRatio: CARD_COVER_RATIO }}><img src={assetUrl(p.coverAssetId, true)} alt="" loading="lazy" style={p.coverCrop ? cropStyle(p.coverCrop) : undefined} /></div>}
              <div className="pc-type">{TYPES.find((t) => t.id === p.type)?.label ?? p.type} · {p.language}{p.role === 'viewer' && p.memberRole === 'reader' && ` ${tr('· view only')}`}</div>
              <div className="pc-title">{p.title}</div>
              {p.subtitle && <div className="pc-sub">{p.subtitle}</div>}
              <div className="pc-meta">{(p.chapterCount === 1 ? tr('{0} chapter · {1}', p.chapterCount, formatBytes(p.sizeBytes)) : tr('{0} chapters · {1}', p.chapterCount, formatBytes(p.sizeBytes)))}</div>
              <div className="pc-meta">{tr('Edited {0}', ago(p.lastEditedAt))}{p.dirtySince && <span className="dirty" title={tr('Changes not yet saved as a snapshot')}> ●</span>}</div>
            </a>))}
        </div>)}
      {clash && <FolderClash folder={clash.folder} suggestion={clash.suggestion} busy={busy} existing={zip.current ? clash.existing : undefined} onCancel={() => setClash(null)} onImport={(f) => void send(clash.file, f)}
        onAddFiles={(e) => { setClash(null); setRestoring({ projectId: e.id, title: tr('Adding files to {0}', e.title) }); }} />}
      {restoring && zip.current && <RestoreLibrary projectId={restoring.projectId} zip={zip.current} title={restoring.title} onClose={() => { const id = restoring.projectId; setRestoring(null); go(`/p/${id}/s`); }} />}
      {creating && <NewProject onClose={() => setCreating(false)} onCreated={(id) => go(`/p/${id}/s`)} />}
    </div>
  );
}

function NewProject({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [langs, setLangs] = useState<Language[]>([]);
  const [type, setType] = useState('audiobook');
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [language, setLanguage] = useState('en-US');
  const [error, setError] = useState('');
  useEffect(() => { void api<{ languages: Language[] }>('GET', '/api/languages').then((r) => setLangs(r.languages)); }, []);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try { const r = await api<ProjectCard>('POST', '/api/projects', { type, title: title.trim(), subtitle: subtitle.trim() || null, language }); onCreated(r.id); }
    catch (err) { setError(errorText(err)); }
  };
  return (
    <Dialog title={tr('New project')} onClose={onClose}>
      <form onSubmit={submit}>
        <label>{tr('Type')}<select value={type} onChange={(e) => setType(e.target.value)}>{TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
        <label>{tr('Title')}<input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>{tr('Subtitle (optional)')}<input value={subtitle} onChange={(e) => setSubtitle(e.target.value)} /></label>
        <label>{tr('Language')}<select value={language} onChange={(e) => setLanguage(e.target.value)}>
          {langs.map((l) => <option key={l.code} value={l.code}>{l.flag} {l.label}</option>)}</select></label>
        <Message text={error} onClose={() => setError('')} />
        <div className="row end"><button type="button" onClick={onClose}>{tr('Cancel')}</button><button className="primary" disabled={!title.trim()}>{tr('Create')}</button></div>
      </form>
    </Dialog>
  );
}

function FolderClash({ folder, suggestion, busy, existing, onCancel, onImport, onAddFiles }: {
  folder: string; suggestion: string; busy: boolean; existing?: { id: string; title: string }; onCancel: () => void; onImport: (folder: string) => void; onAddFiles: (project: { id: string; title: string }) => void;
}) {
  const [name, setName] = useState(suggestion);
  return (
    <Dialog title={tr('Folder already in use')} onClose={onCancel}>
      <p>{trx('A project with the repository folder {0} already exists. Import this one into another folder?', <strong>{folder}</strong>)}</p>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) onImport(name.trim()); }}>
        <label>{tr('Folder name')}<input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
        <div className="row end"><button type="button" onClick={onCancel}>{tr('Cancel')}</button><button className="primary" disabled={busy || !name.trim()}>{tr('Import into this folder')}</button></div>
      </form>
      {existing && <div className="clash-existing"><p className="muted small">{trx('Or put the files of this zip into {0}, which already uses that folder. Its story and notes are not changed.', <strong>{existing.title}</strong>)}</p>
        <div className="row end"><button disabled={busy} onClick={() => onAddFiles(existing)}>{tr('Add the files to the existing project')}</button></div></div>}
    </Dialog>
  );
}

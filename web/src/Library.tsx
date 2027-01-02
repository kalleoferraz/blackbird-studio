import { tr, trd, trx } from './i18n.ts';
import { Spinner } from './Spinner.tsx';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, assetUrl, uploadFile } from './api.ts';
import { asUploadable, needsConversion } from './audioConvert.ts';
import { formatBytes, formatDuration, formatDate } from './format.ts';
import type { LibFile, LibFolder, LibListing, NoteItem } from './types.ts';
import { Confirm, Dialog, MenuButton, errorText, useLocalState, Message } from './ui.tsx';
import { AssetNoteIcons, RefKey, useNotes } from './notesContext.tsx';
import { forgetPeaks } from './peaks.ts';
import { LibPlayContext } from './libplayer.ts';

/** Dispatched on `window` when files are added to the library from outside the Library panel. */
export const LIBRARY_CHANGED = 'library-changed';

const KIND_ICON: Record<string, string> = { image: '🖼', audio: '♪', video: '▶', document: '📄', other: '▫' };
/** The icon of a file: by kind, with MIDI files (stored as "other") shown as a keyboard. */
const MIDI_ICON = (
  <svg viewBox="0 0 16 16" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.3" aria-label={tr('MIDI')} style={{ verticalAlign: '-0.125em' }}>
    <rect x="1.5" y="2.5" width="13" height="11" rx="1" /><path d="M5.8 13.5V8.5M10.2 13.5V8.5" />
    <path d="M4.6 2.5h2.4v6H4.6zM9 2.5h2.4v6H9z" fill="currentColor" stroke="none" />
  </svg>);
const fileIcon = (f: { kind: string; name: string }) => (/\.midi?$/i.test(f.name) ? MIDI_ICON : KIND_ICON[f.kind]);
const ROOT: LibFolder = { name: '/', path: '', managed: true, writable: true };
const MOVE_TYPE = 'application/x-blackbird-asset';

/** The library as an explorer tree: folders open and close in place, there is no navigation. */
/** A cue that plays a file, with its place in the story (from `GET /api/assets/:id/cues`). */
export interface FileCue { cueId: string; sceneId: string; sceneNo: number; segmentId: string; segment: string; chapterId: string; chapter: string; text: string; chosen: boolean }

/** A file the panel is asked to show: its folders open, it scrolls into view and is marked. */
export interface LibFocus { assetId: string; path: string; n: number }

export function LibraryPanel({ focus, onFocused, projectId, readOnly, onError, onAssetChanged, notes: allNotes, onOpenCue, root, hideRoot, title, showAlso, hideTop }: {
  /** Folders at the top of the library not shown here (the Project section leaves out Storyline, Editions and Characters). */
  hideTop?: string[];
  /** `root`: show only this folder (e.g. a character's) as the top of the tree, instead of the whole library. */
  root?: { path: string; name: string };
  /** With `root`: show what is inside it directly (no row for the folder itself), with Add Folder and Upload buttons below. */
  hideRoot?: boolean;
  /** With `root`: the library is a container box with this title, and its Add folder and Upload buttons are icons at the right of the header. */
  title?: string;
  /** With `root`: a folder below it (or '' for the root itself) to open and re-read each time this number changes (the editor bumps it after a picture is added). */
  showAlso?: { n: number; folder: string };
  projectId: string; readOnly: boolean; onError: (m: string) => void; onAssetChanged: () => void;
  focus?: LibFocus | null; onFocused?: () => void;
  notes: NoteItem[]; onOpenCue: (c: FileCue) => void;
}) {
  const rootFolder: LibFolder = root ? { ...ROOT, name: root.name, path: root.path } : ROOT;
  const [open, setOpen] = useLocalState<string[]>(root ? `rs.libOpen.${projectId}.${root.path}` : `rs.libOpen.${projectId}`, []);
  const [lists, setLists] = useState<Record<string, LibListing>>({});
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [preview, setPreview] = useState<LibFile | null>(null);
  const [newIn, setNewIn] = useState<LibFolder | null>(null);
  const [renaming, setRenaming] = useState<LibFolder | null>(null);
  const [renamingFile, setRenamingFile] = useState<LibFile | null>(null);
  const [removeFile, setRemoveFile] = useState<LibFile | null>(null);
  const [removeFolder, setRemoveFolder] = useState<{ folder: LibFolder; nonEmpty: boolean } | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const reInput = useRef<HTMLInputElement>(null);
  const reTarget = useRef<{ file: LibFile; folder: string } | null>(null);
  const phInput = useRef<HTMLInputElement>(null);
  const [info, setInfo] = useState('');
  const notes = useNotes();
  const playInBar = useContext(LibPlayContext);
  // An audio file plays in the player bar, which also holds its details (the (i) button).
  const playFile = (f: LibFile) => {
    if (f.fileState === 'missing') { onError(tr('The file is missing on the server. Re-upload it from the file’s menu.')); return; }
    if (!(f.status === 'ready' || f.format === 'mp3')) { onError(f.status === 'failed' ? tr('The MP3 could not be made: {0}', trd(f.error ?? '') || tr('unknown error')) : tr('The MP3 playback copy is being made…')); return; }
    playInBar?.(f);
  };
  const target = useRef('');
  const expanded = new Set([rootFolder.path, ...open]);

  const fetchList = useCallback(async (path: string) => {
    try {
      const l = await api<LibListing>('GET', `/api/projects/${projectId}/library?folder=${encodeURIComponent(path)}`);
      setLists((prev) => ({ ...prev, [path]: l }));
      return l;
    } catch (e: any) {
      if (e.status === 404 && path && path !== rootFolder.path) setOpen(open.filter((o) => o !== path && !o.startsWith(path + '/'))); else onError(errorText(e));
      return null;
    }
  }, [projectId, onError]); // eslint-disable-line react-hooks/exhaustive-deps

  // reloadOpen is memoised, so its default must read the folders open *now*, not the ones open when it was created.
  const expandedRef = useRef<string[]>([]);
  expandedRef.current = [...expanded];
  const reloadOpen = useCallback(async (paths: string[] = expandedRef.current) => {
    setLists({});
    await Promise.all(paths.map((p) => fetchList(p)));
  }, [fetchList]);

  const reloadRef = useRef(reloadOpen);
  reloadRef.current = reloadOpen;
  useEffect(() => { void reloadOpen([rootFolder.path, ...open]); }, [projectId, rootFolder.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // When the Library first opens, check that every listed file is really on the server and flag the ones that are not.
  useEffect(() => {
    if (root) return;
    let live = true;
    void api<{ changed: number }>('POST', `/api/projects/${projectId}/library/verify`)
      .then((r) => { if (live && r.changed) void reloadRef.current(); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [projectId]);

  // Something outside the panel changed the library (a take was recorded): look again at the folders that are open.
  useEffect(() => {
    const again = () => { void reloadRef.current(); };
    window.addEventListener(LIBRARY_CHANGED, again);
    return () => window.removeEventListener(LIBRARY_CHANGED, again);
  }, []);

  // While an audio file is still being encoded, look again every two seconds (Bible: the browser polls the status).
  const working = Object.entries(lists).filter(([, l]) => l.files.some((f) => f.status === 'pending' || f.status === 'processing')).map(([p]) => p);
  const workingKey = working.join('\n');
  useEffect(() => {
    if (!working.length) return;
    const timer = setTimeout(() => { for (const p of working) void fetchList(p); }, 2000);
    return () => clearTimeout(timer);
  }, [workingKey, lists]); // eslint-disable-line react-hooks/exhaustive-deps

  // The Characters folder's menu: the image shown, faded, for characters without a picture (stored there as profile_placeholder).
  const uploadPlaceholder = async (f: File) => {
    try {
      await uploadFile('PUT', `/api/projects/${projectId}/character-placeholder?name=${encodeURIComponent(f.name)}`, f);
      await reloadOpen(); onAssetChanged();
    } catch (e) { onError(errorText(e)); }
  };

  const retry = async (file: LibFile, folder: string) => {
    try { await api('POST', `/api/assets/${file.id}/retry`); await fetchList(folder); } catch (e) { onError(errorText(e)); }
  };

  /** A new file for an asset that exists in the list (a missing one put back). Its cues keep their clips. */
  const reupload = async (file: LibFile, folder: string, picked: File) => {
    setInfo(''); setBusy(`${needsConversion(picked) ? tr('Converting') : tr('Uploading')} ${picked.name}…`); setProgress(0);
    try {
      const f = await asUploadable(picked);
      const r = await uploadFile<{ tasks: number }>('POST', `/api/assets/${file.id}/replace`, f, setProgress);
      forgetPeaks(file.id);
      onError('');
      if (r.tasks) setInfo(r.tasks === 1 ? tr('Added the task “Check if new audio is fitting” to the cue.') : tr('Added the task “Check if new audio is fitting” to {0} cues.', r.tasks));
      await fetchList(folder);
      onAssetChanged();
      if (file.kind === 'audio') {
        // The waveform is made again in the background: look until it is there, then redraw the timeline.
        for (let i = 0; i < 60; i++) {
          await new Promise((res) => setTimeout(res, 1500));
          const a = await api<{ status: string }>('GET', `/api/assets/${file.id}`).catch(() => null);
          if (a && a.status !== 'pending' && a.status !== 'processing') break;
        }
        forgetPeaks(file.id);
        await fetchList(folder);
        onAssetChanged();
      }
    } catch (e) { onError(errorText(e)); }
    setBusy(''); setProgress(null);
  };

  useEffect(() => {
    if (!root || !showAlso?.n) return;
    const path = showAlso.folder ? `${root.path}/${showAlso.folder}` : root.path;
    const next = open.includes(path) ? open : [...open, path];
    setOpen(next);
    void reloadOpen([root.path, ...next]);
  }, [showAlso?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  const [marked, setMarked] = useState<string | null>(null);
  const toScroll = useRef(false);
  useEffect(() => {
    if (!focus) return;
    const parts = focus.path.split('/').slice(0, -1);
    const folders = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
    setOpen([...new Set([...open, ...folders])]);
    for (const p of [rootFolder.path, ...folders]) void fetchList(p);
    setMarked(focus.assetId);
    toScroll.current = true;
    onFocused?.();
  }, [focus?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Scrolls to the marked file once its row is there (and only once). */
  const showRow = useCallback((row: HTMLDivElement | null) => {
    if (!row || !toScroll.current) return;
    toScroll.current = false;
    // After the folders above have filled in, so the row is where it will stay.
    setTimeout(() => row.scrollIntoView({ block: 'center' }), 150);
  }, []);

  const toggle = (path: string) => {
    if (expanded.has(path)) { setOpen(open.filter((o) => o !== path)); return; }
    setOpen([...open, path]);
    if (!lists[path]) void fetchList(path);
  };
  const expand = (path: string) => { if (path && !expanded.has(path)) setOpen([...open, path]); };

  const upload = async (folder: string, files: FileList | File[]) => {
    const all = [...files];
    const problems: string[] = [];
    for (let i = 0; i < all.length; i++) {
      const picked = all[i]!;
      try {
        if (needsConversion(picked)) { setBusy(tr('Converting {0} of {1}: {2}', i + 1, all.length, picked.name)); setProgress(null); }
        const f = await asUploadable(picked);
        setBusy(tr('Uploading {0} of {1}: {2}', i + 1, all.length, f.name)); setProgress(0);
        await uploadFile('POST', `/api/projects/${projectId}/library/files?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(f.name)}`, f, setProgress);
      } catch (e) { problems.push(`${picked.name}: ${errorText(e)}`); }
    }
    setBusy(''); setProgress(null);
    onError(problems.join(' · '));
    expand(folder);
    await fetchList(folder);
  };

  const moveFile = async (id: string, from: string, to: string) => {
    if (from === to) return;
    try {
      await api('POST', `/api/assets/${id}/move`, { folder: to });
      forgetPeaks(id);
      expand(to);
      await Promise.all([fetchList(from), fetchList(to)]);
      onAssetChanged();
      // The file may come from another section of the Library (Edition, Project, Characters): they read again too.
      window.dispatchEvent(new Event(LIBRARY_CHANGED));
    } catch (e) { onError(errorText(e)); }
  };

  const askRemoveFolder = async (f: LibFolder) => {
    const l = lists[f.path] ?? (await fetchList(f.path));
    if (l) setRemoveFolder({ folder: f, nonEmpty: l.files.length + l.folders.length > 0 });
  };

  const renderFolder = (f: LibFolder, depth: number, isRoot = false, hideRow = false) => {
    const isOpen = expanded.has(f.path);
    const l = lists[f.path];
    return (
      <div key={f.path || 'root'}>
        {!hideRow && (
        <div className={'tree-row' + (dropOn === f.path ? ' drop' : '')} data-level={depth} data-open={isOpen} data-root={isRoot || undefined} style={{ paddingLeft: depth * 14 }}
          onDragOver={(e) => { if (!readOnly && f.writable) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = e.dataTransfer.types.includes(MOVE_TYPE) ? 'move' : 'copy'; setDropOn(f.path); } }}
          onDragLeave={() => setDropOn(null)}
          onDrop={(e) => {
            setDropOn(null);
            if (readOnly || !f.writable) return;
            const moving = e.dataTransfer.getData(MOVE_TYPE);
            if (moving) {
              e.preventDefault(); e.stopPropagation();
              try { const m = JSON.parse(moving) as { id: string; folder: string }; void moveFile(m.id, m.folder, f.path); } catch { /* not ours */ }
            } else if (e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); void upload(f.path, e.dataTransfer.files); }
          }}>
          <button className="tree-main" onClick={() => (isRoot ? undefined : toggle(f.path))} style={isRoot ? { cursor: 'default', fontWeight: 600 } : undefined}>
            <span className="tree-icon folder">{isOpen
              ? <svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H7.2a2 2 0 0 0-1.9 1.4L3 17z" fill="#C9830A" /><path d="M5.3 11.4A2 2 0 0 1 7.2 10H21l-2.3 7.6a2 2 0 0 1-1.9 1.4H3z" fill="#EF9B0B" /></svg>
              : <svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="#EF9B0B" /></svg>}</span>
            <span className="grow lib-name">{f.name}</span>
          </button>
          {!readOnly && <MenuButton className="more show" title={tr('Folder')} items={[
            { label: tr('Upload…'), disabled: !f.writable, onClick: () => { target.current = f.path; input.current?.click(); } },
            { label: tr('New folder…'), disabled: !f.writable, onClick: () => setNewIn(f) },
            ...(!root && f.path.toLowerCase() === 'characters' ? [{ label: tr('Upload character placeholder image…'), onClick: () => phInput.current?.click() }] : []),
            'sep',
            { label: tr('Rename…'), disabled: f.managed, onClick: () => setRenaming(f) },
            { label: tr('Delete…'), danger: true, disabled: f.managed, onClick: () => void askRemoveFolder(f) },
          ]}>⋯</MenuButton>}
        </div>
        )}
        {isOpen && (l ? (
          <>
            {hideRow && !l.folders.length && !l.files.length && <div className="lib-empty">{tr('Nothing here yet.')}</div>}
            {l.folders.filter((c) => !(f.path === '' && hideTop?.some((h) => h.toLowerCase() === c.name.toLowerCase()))).map((c) => renderFolder(c, depth + 1))}
            {l.files.map((file) => (
              <div key={file.id} className={'tree-row' + (marked === file.id ? ' marked' : '')} data-level={depth + 1} data-asset={file.id} ref={marked === file.id ? showRow : undefined} style={{ paddingLeft: (depth + 1) * 14 }}
                onPointerDown={() => setMarked(null)}
                draggable={!readOnly && l.writable && !file.pointer}
                onDragStart={(e) => { e.dataTransfer.setData(MOVE_TYPE, JSON.stringify({ id: file.id, folder: l.folder })); e.dataTransfer.effectAllowed = 'move'; }}>
                {file.fileState === 'missing' && <span className="lib-missing" role="img" aria-label={tr('File missing')} title={tr('The file is missing: it is listed in the project but its bytes are not here. Re-upload it from the menu.')}>!</span>}
                <span className="note-icons"><AssetNoteIcons assetId={file.id} /></span>
                <button className="tree-main" onClick={() => (file.kind === 'audio' ? playFile(file) : setPreview(file))} title={file.pointer ? tr('A take of an earlier edition: the file is {0}', file.path) : file.usage?.length ? tr('Used by {0}', file.usage.map(trd).join(', ')) : file.name}>
                  <span className={'tree-icon' + (file.pointer ? ' pointer' : '')}>{file.kind === 'image' ? <img src={assetUrl(file.id, file.hasLightweight)} alt="" loading="lazy" /> : fileIcon(file)}
                    {file.pointer && <svg className="pointer-mark" viewBox="0 0 12 12" width="11" height="11" aria-label={tr('Points to a file of an earlier edition')}><path d="M3 9.5 9 3.5M5 3.5h4v4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>}</span>
                  <span className="grow"><span className="lib-name">{file.name}</span>
                    <span className="muted small lib-meta">{formatBytes(file.size)}{file.width ? ` · ${file.width}×${file.height}` : ''}{file.durationMs ? ` · ${formatDuration(file.durationMs)}` : ''}{file.usage?.length ? ` · ${file.usage.map(trd).join(', ')}` : ''}
                    {(file.status === 'pending' || file.status === 'processing') && <span className="lib-status working"> · <span className="encoding-spinner" aria-hidden /> {file.format === 'wav' ? tr('making the MP3…') : tr('preparing…')}</span>}
                    {file.status === 'failed' && <span className="lib-status failed" title={trd(file.error ?? '')}>{' '}{tr('· encoding failed')}</span>}</span></span>
                </button>
                <MenuButton className="more show" title={tr('File')} items={[
                  { label: file.kind === 'image' ? tr('Preview') : file.kind === 'audio' ? tr('Play') : tr('Details'), onClick: () => (file.kind === 'audio' ? playFile(file) : setPreview(file)) },
                  { label: file.kind === 'audio' && file.format === 'wav' ? tr('Download WAV') : tr('Download'), onClick: () => { window.location.href = assetUrl(file.id, false, true); } },
                  ...(file.kind === 'audio' && file.hasLightweight ? [{ label: tr('Download MP3'), onClick: () => { window.location.href = assetUrl(file.id, true, true); } }] : []),
                  ...(file.fileState === 'missing' && !readOnly ? [{ label: tr('Re-upload file…'), onClick: () => { reTarget.current = { file, folder: l.folder }; if (reInput.current) { reInput.current.accept = /\.[A-Za-z0-9]+$/.test(file.name) ? file.name.slice(file.name.lastIndexOf('.')) : ''; reInput.current.click(); } } }] : []),
                  ...(file.status === 'failed' && !readOnly ? [{ label: tr('Retry encoding'), onClick: () => void retry(file, l.folder) }] : []),
                  ...(readOnly ? [] : [{ label: tr('Rename…'), onClick: () => setRenamingFile(file) }]),
                  ...(readOnly ? [] : [{ label: tr('Add note…'), onClick: () => notes.add({ kind: 'asset', id: file.id }, tr('file “{0}”', file.name)) }]),
                  ...(readOnly ? [] : ['sep' as const, { label: tr('Move to Trash…'), danger: true, disabled: !!file.usage?.length, hint: file.usage?.length ? tr('in use') : undefined, onClick: () => setRemoveFile(file) }]),
                ]}>⋯</MenuButton>
              </div>))}
          </>) : <div style={{ paddingLeft: (depth + 1) * 14 + 20 }}><Spinner size="small" px={22} /></div>)}
      </div>
    );
  };

  return (
    <div className={(root ? 'library' : 'panel-body library') + (title ? ' card lib-card' : '') + (hideRoot && dropOn === rootFolder.path ? ' drop' : '')}
      // With its folder row hidden, the whole box takes files dropped on it (from another section, or from the computer).
      onDragOver={hideRoot ? (e) => { if (!readOnly && !e.defaultPrevented) { e.preventDefault(); e.dataTransfer.dropEffect = e.dataTransfer.types.includes(MOVE_TYPE) ? 'move' : 'copy'; setDropOn(rootFolder.path); } } : undefined}
      onDragLeave={hideRoot ? () => setDropOn(null) : undefined}
      onDrop={hideRoot ? (e) => {
        setDropOn(null);
        if (readOnly || e.defaultPrevented) return;
        const moving = e.dataTransfer.getData(MOVE_TYPE);
        if (moving) { e.preventDefault(); try { const m = JSON.parse(moving) as { id: string; folder: string }; void moveFile(m.id, m.folder, rootFolder.path); } catch { /* not ours */ } }
        else if (e.dataTransfer.files.length) { e.preventDefault(); void upload(rootFolder.path, e.dataTransfer.files); }
      } : undefined}>
      {title && (
        <h2 className="card-head">
          <span>{title}</span>
          {!readOnly && <span className="head-actions">
            <button type="button" title={tr('Add folder')} aria-label={tr('Add folder')} onClick={() => setNewIn(rootFolder)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.2h7.5A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" /><path d="M12 10.8v5M9.5 13.3h5" /></svg>
            </button>
            <button type="button" title={tr('Upload files')} aria-label={tr('Upload files')} onClick={() => { target.current = rootFolder.path; input.current?.click(); }}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9V2.8M9 5.5l3-2.7 3 2.7" /><rect x="3" y="11.5" width="18" height="8.5" rx="2.2" /><path d="M7 15.7h.01M10.5 15.7H17" /></svg>
            </button>
          </span>}
        </h2>)}
      {busy && <p className="muted small">{busy}{progress !== null ? ` · ${Math.round(progress * 100)}%` : ''}</p>}
      {busy && progress !== null && <div className="upload-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}><div style={{ width: `${progress * 100}%` }} /></div>}
      {!busy && info && <p className="muted small">{info}</p>}
      {renderFolder({ ...rootFolder, writable: !readOnly }, hideRoot ? -1 : 0, true, !!hideRoot)}
      <input ref={phInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/svg+xml" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadPlaceholder(f); e.target.value = ''; }} />
      <input ref={reInput} type="file" hidden onChange={(e) => { const f = e.target.files?.[0]; const t = reTarget.current; if (f && t) void reupload(t.file, t.folder, f); e.target.value = ''; }} />
      <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files) void upload(target.current, e.target.files); e.target.value = ''; }} />

      {preview && <Dialog title={preview.name} wide onClose={() => setPreview(null)}>
        {preview.kind === 'image' ? <div className="preview"><img src={assetUrl(preview.id)} alt={preview.name} /></div>
          : <p className="muted">{tr('No preview for this kind of file.')}</p>}
        <p className="muted small">{preview.path} · {formatBytes(preview.size)}{preview.width ? ` · ${preview.width}×${preview.height}` : ''}
          {preview.durationMs ? ` · ${formatDuration(preview.durationMs)}` : ''}{preview.sampleRate ? (preview.channels === 1 ? ` ${tr('· {0} kHz mono', (preview.sampleRate / 1000).toString().replace(/\.0+$/, ''))}` : ` ${tr('· {0} kHz stereo', (preview.sampleRate / 1000).toString().replace(/\.0+$/, ''))}`) : ''}
          {preview.sizeLightweight ? ` · ${preview.kind === 'audio' ? tr('MP3 copy') : tr('reduced copy')} ${formatBytes(preview.sizeLightweight)}` : ''}</p>
        <FileDetails file={preview} onLeave={() => setPreview(null)} notes={allNotes} onOpenCue={(c) => { setPreview(null); onOpenCue(c); }}
          onShowNote={() => { const id = preview.id; setPreview(null); notes.show({ assetId: id }); }} onError={onError} />
        <div className="row end"><a className="button" href={assetUrl(preview.id, false, true)}>{tr('Download')}</a><button onClick={() => setPreview(null)}>{tr('Close')}</button></div>
      </Dialog>}

      {newIn && <NameDialog title={tr('New folder')} label={tr('Name')} action={tr('Create')} initial="" onClose={() => setNewIn(null)} onSubmit={async (name) => {
        await api('POST', `/api/projects/${projectId}/library/folders`, { parent: newIn.path, name });
        expand(newIn.path); setNewIn(null); await fetchList(newIn.path);
      }} />}

      {renamingFile && (() => {
        const dot = renamingFile.name.lastIndexOf('.');
        const ext = dot > 0 ? renamingFile.name.slice(dot) : '';
        return <NameDialog title={tr('Rename file')} label={ext ? tr('New name (the {0} ending stays)', ext) : tr('New name')} action={tr('Rename')} initial={ext ? renamingFile.name.slice(0, dot) : renamingFile.name}
          onClose={() => setRenamingFile(null)} onSubmit={async (name) => {
            await api('PATCH', `/api/assets/${renamingFile.id}`, { name: name + ext });
            setRenamingFile(null); await reloadOpen(); onAssetChanged();
          }} />;
      })()}

      {renaming && <NameDialog title={tr('Rename folder')} label={tr('New name')} action={tr('Rename')} initial={renaming.name} onClose={() => setRenaming(null)} onSubmit={async (name) => {
        const r = await api<{ path: string }>('PATCH', `/api/projects/${projectId}/library/folders`, { path: renaming.path, name });
        const from = renaming.path;
        const moved = (p: string) => (p === from || p.startsWith(from + '/') ? r.path + p.slice(from.length) : p);
        const next = open.map(moved);
        setOpen(next); setRenaming(null);
        await reloadOpen([rootFolder.path, ...next]);
        onAssetChanged();
      }} />}

      {removeFile && <Confirm title={tr('Move to Trash')} danger confirmLabel={tr('Move to Trash')} message={tr('Move {0} to the Trash? You can restore it from there until it is erased.', removeFile.name)}
        onConfirm={async () => {
          try { await api('DELETE', `/api/assets/${removeFile.id}`); window.dispatchEvent(new Event(LIBRARY_CHANGED)); onAssetChanged(); } catch (e) { onError(errorText(e)); }
        }} onClose={() => setRemoveFile(null)} />}

      {removeFolder && <Confirm title={tr('Delete folder')} danger confirmLabel={removeFolder.nonEmpty ? tr('Move files to Trash') : tr('Delete')}
        message={removeFolder.nonEmpty ? tr('{0} is not empty. Delete the folder and move its files to the Trash?', removeFolder.folder.name)
          : tr('Delete the folder {0}?', removeFolder.folder.name)}
        onConfirm={async () => {
          try {
            await api('DELETE', `/api/projects/${projectId}/library/folders?path=${encodeURIComponent(removeFolder.folder.path)}&recursive=1`);
            const gone = removeFolder.folder.path;
            const next = open.filter((o) => o !== gone && !o.startsWith(gone + '/'));
            setOpen(next); await reloadOpen([rootFolder.path, ...next]); window.dispatchEvent(new Event(LIBRARY_CHANGED)); onAssetChanged();
          } catch (e) { onError(errorText(e)); }
        }} onClose={() => setRemoveFolder(null)} />}
    </div>
  );
}

/** Under a file's preview: its notes and the cues that play it; a cue opens in the script. */
function FileDetails({ file, notes, onOpenCue, onShowNote, onError, onLeave }: {
  file: LibFile; notes: NoteItem[]; onOpenCue: (c: FileCue) => void; onShowNote: () => void; onError: (m: string) => void; onLeave?: () => void;
}) {
  const [cues, setCues] = useState<FileCue[] | null>(null);
  useEffect(() => {
    let live = true;
    setCues(null);
    api<{ cues: FileCue[] }>('GET', `/api/assets/${file.id}/cues`).then((r) => live && setCues(r.cues)).catch((e) => { if (live) { setCues([]); onError(errorText(e)); } });
    return () => { live = false; };
  }, [file.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = notes.filter((n) => !n.rootNoteId && !n.deleted && n.target?.kind === 'asset' && n.target.id === file.id);
  const label = { comment: tr('Comment'), task: tr('Task'), reference: tr('Reference') } as Record<string, string>;
  return (
    <>
      {cues && cues.length > 0 && (
        <div className="file-detail">
          <h4>{(cues.length === 1 ? tr('Used in 1 cue') : tr('Used in {0} cues', cues.length))}</h4>
          <ul>{cues.map((c) => (
            <li key={c.cueId}><button type="button" className="link-btn" onClick={() => onOpenCue(c)} title={tr('Show this cue in the script')}>
              {trx('{0} › {1} › Scene {2} › {3}{4}', c.chapter, c.segment, c.sceneNo, <span className="muted">{c.text || tr('(no text)')}</span>, c.chosen ? '' : ` ${tr('(alternative take)')}`)}
            </button></li>))}</ul>
        </div>)}
      {mine.length > 0 && (
        <div className="file-detail">
          <h4>{tr('Notes')}</h4>
          <ul>{mine.map((n) => (
            <li key={n.id} className="file-note">
              <span className={'file-note-type ' + n.type}>{label[n.type] ?? n.type}{n.type === 'task' && n.doneAt ? ` ${tr('(done)')}` : ''}</span>
              {n.type === 'reference' && <RefKey className="file-note-ref" onGo={onLeave} source={{ ...n, documentId: n.refDocumentId }} />}
              <button type="button" className="link-btn inline" onClick={onShowNote} title={tr('Show in the Notes tab')}>
                <span className="muted">{(n.textMd || n.refText || '').replace(/\s+/g, ' ').slice(0, 160)}</span>
              </button>
            </li>))}</ul>
        </div>)}
    </>
  );
}

/** The panel above the player bar with everything about the library sound: its facts, the cues that play it, its notes. */
export function FileInfoPanel({ file, notes, onOpenCue, onShowNote, onError, onClose }: {
  file: LibFile; notes: NoteItem[]; onOpenCue: (c: FileCue) => void; onShowNote: () => void; onError: (m: string) => void; onClose: () => void;
}) {
  const khz = file.sampleRate ? tr('{0} kHz', (file.sampleRate / 1000).toString().replace(/\.0+$/, '')) : '';
  const rows: [string, string][] = [
    [tr('Format'), (file.format ?? '').toUpperCase() || '–'],
    [tr('Length'), file.durationMs ? formatDuration(file.durationMs) : '–'],
    [tr('Sample rate'), khz ? `${khz}${file.channels ? (file.channels === 1 ? ' · mono' : ' · stereo') : ''}` : '–'],
    [tr('Size'), formatBytes(file.size)],
    ...(file.sizeLightweight ? [['MP3 copy', formatBytes(file.sizeLightweight)] as [string, string]] : []),
    [tr('Added'), formatDate(file.createdAt)],
  ];
  return (
    <section className="lib-info" aria-label={tr('File info')}>
      <div className="lib-info-head">
        <b>{file.name}</b>
        <a className="button" href={assetUrl(file.id, false, true)}>{file.format === 'wav' ? tr('Download WAV') : tr('Download')}</a>
        {file.hasLightweight && file.format === 'wav' && <a className="button" href={assetUrl(file.id, true, true)}>{tr('Download MP3')}</a>}
        <button type="button" onClick={onClose} aria-label={tr('Close file info')} title={tr('Close file info')}>✕</button>
      </div>
      <dl className="lib-info-grid">
        <div className="wide"><dt>{tr('Path')}</dt><dd>{file.path}</dd></div>
        {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <FileDetails file={file} notes={notes} onOpenCue={onOpenCue} onShowNote={onShowNote} onError={onError} />
    </section>
  );
}

function NameDialog({ title, label, action, initial, onClose, onSubmit }: {
  title: string; label: string; action: string; initial: string; onClose: () => void; onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState('');
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={async (e) => { e.preventDefault(); try { await onSubmit(name.trim()); } catch (er) { setError(errorText(er)); } }}>
        <label>{label}<input autoFocus value={name} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} /></label>
        <Message text={error} onClose={() => setError('')} />
        <div className="row end"><button type="button" onClick={onClose}>{tr('Cancel')}</button><button className="primary" disabled={!name.trim()}>{action}</button></div>
      </form>
    </Dialog>
  );
}

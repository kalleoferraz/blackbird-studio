import { tr, trd } from './i18n.ts';
import { Spinner } from './Spinner.tsx';
import { Suspense, lazy, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { ApiError, api, assetUrl, uploadFile } from './api.ts';
import { asUploadable, needsConversion } from './audioConvert.ts';
import { save as saveEdit } from './offline/outbox.ts';
import { go, unsaved } from './App.tsx';
import type { DocContent, DocSpot, DocGroup, NoteItem, Story } from './types.ts';
import type { EditorHandle, Format } from './docEditorApi.ts';
import { safeLink } from './docLinks.ts';
import { CiteDialog, SourceSummary, citeStyle } from './Cite.tsx';
import { CITATION, FONT_COLORS, HEADING_LINE, citedKeys, decodeHeading, documentLinksOf, documentTarget, foldKey, headingKey, headingsOf, outlineOf, plainHeading, type DocumentLink, type OutlineEntry } from '../../src/shared/documents.ts';
import { useNotes } from './notesContext.tsx';
import { Dialog, DropdownButton, Message, errorText, useLocalState } from './ui.tsx';
import { plainIndex } from './format.ts';
import './documents.css';

const DocEditor = lazy(() => import('./DocEditor.tsx'));

const TOOLS: ([Format, string, string] | 'link' | 'file' | 'doc' | 'cite' | 'color' | 'sep')[] = [
  ['bold', 'B', tr('Bold')], ['italic', 'I', tr('Italic')], ['strike', 'S', tr('Strikethrough')], 'color', 'sep',
  ['text', '¶', tr('Plain paragraph')], ['h1', 'H1', tr('Heading 1')], ['h2', 'H2', tr('Heading 2')], ['h3', 'H3', tr('Heading 3')], 'sep',
  ['bullets', '•', tr('Bulleted list')], ['numbers', '1.', tr('Numbered list')], ['outdent', '⇤', tr('Outdent list item')], ['indent', '⇥', tr('Indent list item')],
  ['quote', '❝', tr('Quote')], ['table', '▦', tr('Table')], ['divider', '―', tr('Divider')], 'sep',
  'link', 'doc', 'file', 'cite', 'sep', ['undo', '↶', tr('Undo')], ['redo', '↷', tr('Redo')],
];

const icon = (path: string) => <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
/** The two ways of writing: the text as it looks (a heading over lines), or its Markdown source. */
const MODE_ICONS = { formatted: icon('M4 5h10M4 11h16M4 15h16M4 19h11'), markdown: icon('M8 7l-5 5 5 5M16 7l5 5-5 5') };

/** A document open in the centre, in place of the script. Its text is saved when asked (Save, or Ctrl/Cmd+S). */
/** What the text on screen cites, links to and has as headings. */
export interface LiveText { docId: string; keys: string[]; headings: string[]; links: DocumentLink[] }

export function DocumentView({ viewId, projectId, docId, active, hotkeys, style, onFocus, groups, readOnly, notes, story, onGroups, onOpenDocument, spot, onSaved, onLive, onDirty }: {
  /** The view's id in the header, to find it on the page. */
  viewId: string;
  projectId: string; docId: string; groups: DocGroup[]; readOnly: boolean; notes: NoteItem[]; story: Story;
  onGroups: (g: DocGroup[]) => void; onOpenDocument: (id: string, at?: DocSpot) => void; onSaved: () => void;
  /** Told as the text changes; null when the document's view is closed. */
  onLive: (docId: string, t: LiveText | null) => void;
  /** Shown now; a view out of sight keeps its unsaved text. */
  active: boolean;
  /** Takes the keyboard shortcut to save: with two documents side by side, only the one in use. */
  hotkeys: boolean;
  onDirty: (docId: string, dirty: boolean) => void;
  /** Its column, when views stand side by side. */
  style?: CSSProperties; onFocus: () => void;
  /** A place to bring into view. */
  spot: (DocSpot & { n: number }) | null;
}) {
  const [doc, setDoc] = useState<DocContent | null>(null);
  const [draft, setDraft] = useState('');
  const [load, setLoad] = useState(0); // counts loads, so the editor starts again from a newly loaded text
  const [mode, setMode] = useLocalState<'formatted' | 'markdown'>('rs.docMode', 'formatted');
  const [error, setError] = useState('');
  const [loadSeen, setLoadSeen] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState<null | { kind: 'link'; href: string; text: string; selected: boolean } | { kind: 'doc'; text: string; target?: string }>(null);
  const [popup, setPopup] = useState<{ href: string; x: number; y: number } | null>(null);
  const editor = useRef<EditorHandle>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const draftRef = useRef(draft); draftRef.current = draft;
  const { references } = useNotes();
  const [citing, setCiting] = useState<null | { initial?: string }>(null);
  const [source, setSource] = useState<{ key: string; x: number; y: number } | null>(null);
  const body = useRef<HTMLDivElement>(null);

  const fetchDoc = useCallback(async () => {
    try {
      const d = await api<DocContent>('GET', `/api/documents/${docId}`);
      setDoc(d); setDraft(d.textMd); setLoad((n) => n + 1); setConflict(false); setError('');
    } catch (e) { setError(errorText(e)); }
  }, [docId]);
  useEffect(() => { void fetchDoc(); }, [fetchDoc]);

  const listed = groups.flatMap((g) => g.documents.map((d) => ({ ...d, group: g }))).find((d) => d.id === docId);
  const title = listed?.title ?? doc?.title ?? '';
  const dirty = !!doc && draft !== doc.textMd;
  useEffect(() => {
    onDirty(docId, dirty);
    if (!dirty) return;
    unsaved.docs.add(docId);
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); unsaved.docs.delete(docId); };
  }, [dirty, docId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onDirty(docId, false), []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (revision = doc?.revision) => {
    if (!doc || readOnly || busy) return;
    const textMd = draftRef.current;
    setBusy(tr('Saving…')); setError('');
    try {
      const d = await saveEdit<DocContent>('PATCH', `/api/documents/${docId}`, { textMd, revision }, { projectId, docId });
      setDoc(d); setConflict(false); onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'changed') setConflict(true); else setError(errorText(e));
    } finally { setBusy(''); }
  };
  const overwrite = async () => {
    try { await save((await api<DocContent>('GET', `/api/documents/${docId}`)).revision); } catch (e) { setError(errorText(e)); }
  };
  const saveRef = useRef(save); saveRef.current = save;
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  // Save automatically: every 30 seconds, whatever was written since the last save (not while a conflict waits).
  const [autoSave, setAutoSave] = useLocalState('rs.docAutoSave', false);
  const conflictRef = useRef(conflict); conflictRef.current = conflict;
  useEffect(() => {
    if (!autoSave || readOnly) return;
    const t = window.setInterval(() => { if (dirtyRef.current && !conflictRef.current) void saveRef.current(); }, 30_000);
    return () => window.clearInterval(t);
  }, [autoSave, readOnly]);
  useEffect(() => { if (!active) { setPopup(null); setSource(null); } }, [active]);
  useEffect(() => {
    if (!hotkeys) return;
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (dirtyRef.current) void saveRef.current(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [hotkeys]);

  // The Notes panel follows the text as it is written.
  const read = doc ? JSON.stringify({ keys: [...citedKeys(draft)], headings: headingsOf(draft), links: documentLinksOf(draft) }) : null;
  useEffect(() => { onLive(docId, read === null ? null : { docId, ...(JSON.parse(read) as Omit<LiveText, 'docId'>) }); }, [read, docId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onLive(docId, null), []); // eslint-disable-line react-hooks/exhaustive-deps

  // A source given a new key rewrites the citations on the server, and the text may have changed elsewhere: an unchanged
  // document reads it again, also when its view is shown again.
  const keys = references.map((r) => r.refKey).join('\n');
  const docRef = useRef(doc); docRef.current = doc;
  useEffect(() => {
    if (!docRef.current || dirtyRef.current) return;
    void api<DocContent>('GET', `/api/documents/${docId}`).then((d) => {
      if (!dirtyRef.current && docRef.current && d.revision !== docRef.current.revision) { setDoc(d); setDraft(d.textMd); setLoad((n) => n + 1); }
    }).catch(() => undefined);
  }, [keys, docId, active]);

  // Edits made offline reached the server: take its revision (and its text, unless the reader is typing).
  useEffect(() => {
    const h = (e: Event) => {
      if (!(e as CustomEvent<{ urls: string[] }>).detail.urls.includes(`/api/documents/${docId}`)) return;
      void api<DocContent>('GET', `/api/documents/${docId}`).then((d) => {
        if (dirtyRef.current) { setDoc((was) => (was ? { ...was, revision: d.revision } : d)); return; }
        setDoc(d); setDraft(d.textMd); setLoad((n) => n + 1);
      }).catch(() => undefined);
    };
    window.addEventListener('offline-synced', h);
    return () => window.removeEventListener('offline-synced', h);
  }, [docId]);

  // Shows the asked place once the editor has drawn it.
  const loaded = !!doc;
  useEffect(() => {
    if (!spot || !loaded) return;
    let tries = 0, timer: ReturnType<typeof setTimeout>;
    const find = () => {
      const el = area.current;
      if (el) {
        const at = placeIn(el.value, spot);
        if (at) { el.focus(); el.setSelectionRange(at[0], at[1]); el.scrollIntoView({ block: 'nearest' }); }
        return;
      }
      const found = body.current && elementIn(body.current, spot);
      if (!found) { if (++tries < 40) timer = setTimeout(find, 100); return; }
      found.scrollIntoView({ block: 'center' });
      found.animate([{ background: 'var(--primary)' }, { background: 'transparent' }], { duration: 1800 });
    };
    timer = setTimeout(find, 50);
    return () => clearTimeout(timer);
  }, [spot?.n, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const outline = doc ? outlineOf(draft) : [];
  /** Brings a heading of the outline to the top of the text. A heading written twice is told apart by its place. */
  const jump = (at: number) => {
    const key = headingKey(outline[at]!.text), nth = outline.slice(0, at).filter((h) => headingKey(h.text) === key).length;
    const el = area.current;
    if (el) {
      const found = [...el.value.matchAll(HEADING_LINE)].filter((m) => headingKey(plainHeading(m[1]!)) === key && !inFence(el.value, m.index!))[nth];
      if (!found) return;
      el.focus({ preventScroll: true }); el.setSelectionRange(found.index!, found.index! + found[0].length);
      showLine(el, found.index!);
      return;
    }
    const heading = body.current && headingsIn(body.current).filter((h) => headingKey(headingWords(h)) === key)[nth];
    heading?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  const insertCitation = (key: string) => {
    if (mode === 'formatted') { editor.current?.cite(key); return; }
    const el = area.current, now = draftRef.current;
    const at = el?.selectionEnd ?? now.length;
    el?.setSelectionRange(at, at);
    insert(`${at && !/\s/.test(now[at - 1]!) ? ' ' : ''}[@${key}]`);
  };

  const rename = async (value: string) => {
    const next = value.trim();
    if (!next || next === title) return;
    try {
      await saveEdit('PATCH', `/api/documents/${docId}`, { title: next }, { projectId, docId });
      onGroups((await api<{ groups: DocGroup[] }>('GET', `/api/projects/${projectId}/documents`)).groups);
      onSaved();
    } catch (e) { setError(errorText(e)); }
  };

  /** Puts Markdown into the manual editor in place of the selection. */
  const insert = (markdown: string) => {
    const el = area.current, now = draftRef.current;
    const from = el?.selectionStart ?? now.length, to = el?.selectionEnd ?? now.length;
    const next = now.slice(0, from) + markdown + now.slice(to);
    draftRef.current = next; setDraft(next);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(from + markdown.length, from + markdown.length); });
  };
  /** A dividing line in the Markdown text: `---` with an empty line around it, so the line above does not become a heading. */
  const insertRule = () => {
    const el = area.current, now = draftRef.current;
    const at = el?.selectionEnd ?? now.length;
    el?.setSelectionRange(at, at);
    const before = now.slice(0, at), after = now.slice(at);
    const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const tail = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
    insert(`${lead}---${tail}`);
  };
  const label = (s: string) => s.replace(/([\\[\]])/g, '\\$1');
  const addLink = (href: string, text: string) => {
    if (mode === 'formatted') editor.current?.link(href, text);
    else if (href) insert(`[${label(text || href)}](${href.replace(/ /g, '%20')})`);
  };
  const addFiles = async (files: File[]) => {
    if (readOnly) return;
    for (const picked of files) {
      setBusy(`${needsConversion(picked) ? tr('Converting') : tr('Uploading')} ${picked.name}…`); setError('');
      try {
        const f = await asUploadable(picked);
        const a = await uploadFile<{ id: string; path: string; kind: string }>('POST', `/api/documents/${docId}/files?name=${encodeURIComponent(f.name)}`, f);
        const name = a.path.slice(a.path.lastIndexOf('/') + 1), image = a.kind === 'image';
        if (mode === 'formatted') editor.current?.file(a.id, name, image);
        else insert(`${image ? '!' : ''}[${label(name)}](file:${a.id}) `);
        window.dispatchEvent(new Event('library-changed'));
        onSaved();
      } catch (e) { setError(`${picked.name}: ${errorText(e)}`); }
    }
    setBusy('');
  };
  const openLinkDialog = () => {
    const s = mode === 'formatted' ? editor.current?.selection() : { href: '', text: draft.slice(area.current?.selectionStart ?? 0, area.current?.selectionEnd ?? 0) };
    setDialog({ kind: 'link', href: s?.href ?? '', text: s?.text ?? '', selected: !!s?.text || !!s?.href });
  };
  const open = (href: string) => {
    setPopup(null);
    const internal = /(?:^#\/p\/[0-9A-Z]{26}\/d\/|^doc:)([0-9A-Z]{26})(?:\?h=(.*))?$/.exec(href);
    if (internal) onOpenDocument(internal[1]!, internal[2] ? { heading: decodeHeading(internal[2]) } : undefined);
    else if (/^file:/.test(href)) window.open(assetUrl(href.slice(5)), '_blank', 'noopener');
    else if (href.startsWith('#')) go(href.slice(1));
    else window.open(href, '_blank', 'noopener');
  };

  if (!doc) return <main data-view-id={viewId} className={'center-col doc-view' + (active ? '' : ' off')} style={style} onPointerDownCapture={onFocus} onFocusCapture={onFocus}>{error ? <p className="muted">{tr('This document could not be loaded.')}</p> : <Spinner size="page" />}<Message text={loadSeen ? '' : error} onClose={() => setLoadSeen(true)} /></main>;

  return (
    <main data-view-id={viewId} className={'center-col doc-view' + (active ? '' : ' off')} style={style} onPointerDownCapture={onFocus} onFocusCapture={onFocus}>
      <div className={'doc' + (outline.length ? ' has-outline' : '')}>
        <div className="doc-grid">
        <div className="doc-head">
        {readOnly ? <h1 className="segment-title">{title}</h1> : <TitleField key={title} value={title} onSave={(v) => void rename(v)} />}
          <span className="muted small" role="status">{busy}</span>
          <div className="doc-mode" role="tablist">
            {(['formatted', 'markdown'] as const).map((m) => <button key={m} role="tab" aria-selected={mode === m} aria-label={m === 'formatted' ? tr('Formatted') : tr('Markdown')} title={m === 'formatted' ? tr('Formatted') : tr('Markdown')} className={mode === m ? 'on' : ''} onClick={() => { setPopup(null); setSource(null); setMode(m); }}>{MODE_ICONS[m]}</button>)}
          </div>
          {!readOnly && <DropdownButton className="primary" disabled={!dirty || !!busy} onClick={() => void save()} title={autoSave ? tr('Saves by itself every 30 seconds (Ctrl/Cmd+S saves now)') : tr('Save (Ctrl/Cmd+S)')}
            label={dirty ? tr('Save') : tr('Saved')} menuTitle={tr('Save options')}
            items={[{ label: tr('Save manually'), checked: !autoSave, onClick: () => setAutoSave(false) }, { label: tr('Save automatically'), checked: autoSave, hint: tr('every 30 s'), onClick: () => setAutoSave(true) }]} />}
        </div>
        {outline.length > 0 && <nav className="doc-outline" aria-label={tr('Contents')}><OutlineItems outline={outline} onPick={jump} /></nav>}
        <div className="doc-bar">
        {conflict && <div className="doc-conflict">
          <span>{tr('This document was changed elsewhere since you opened it.')}</span>
          <button onClick={() => void fetchDoc()}>{tr('Load that version (discard mine)')}</button>
          <button onClick={() => void overwrite()}>{tr('Save mine over it')}</button>
        </div>}
        <Message text={error} onClose={() => setError('')} />
        {!readOnly && <div className="doc-tools" role="toolbar">
          {TOOLS.map((t, i) => {
            if (t === 'sep') return <span key={i} className="sep" />;
            if (t === 'color') return mode === 'markdown' ? null : <ColorButton key={t} onPick={(c) => editor.current?.color(c)} />;
            if (t === 'link') return <button key={t} title={tr('Link')} onClick={openLinkDialog}>🔗</button>;
            if (t === 'doc') return <button key={t} title={tr('Link to a document')} onClick={() => setDialog({ kind: 'doc', text: mode === 'formatted' ? editor.current?.selection().text ?? '' : draft.slice(area.current?.selectionStart ?? 0, area.current?.selectionEnd ?? 0) })}>📄</button>;
            if (t === 'cite') return <button key={t} className="t-cite" title={tr('Cite a source')} onMouseDown={(e) => e.preventDefault()} onClick={() => setCiting({})}>{tr('Cite')}</button>;
            if (t === 'file') return <button key={t} title={tr('Attach a file (image, sound, …)')} onClick={() => picker.current?.click()}>📎</button>;
            if (mode === 'markdown' && t[0] !== 'divider') return null; // the other tools format the formatted view
            return <button key={t[0]} className={'t-' + t[0]} title={t[2]} aria-label={t[2]} onMouseDown={(e) => e.preventDefault()} onClick={() => (mode === 'markdown' ? insertRule() : editor.current?.run(t[0]))}>{t[1]}</button>;
          })}
          <input ref={picker} type="file" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void addFiles(f); }} />
        </div>}
        {outline.length > 0 && <FloatingOutline outline={outline} active={active} onPick={jump} />}
        </div>
        <style>{citeStyle(references)}</style>
        <div className="doc-scroll">
        <div className="doc-body" ref={body}
          onClickCapture={(e) => {
            const tag = (e.target as HTMLElement).closest<HTMLElement>('.doc-editor .cite');
            setSource(null);
            if (tag) { setPopup(null); setSource({ key: tag.dataset.citeKey ?? '', x: e.clientX, y: e.clientY }); return; }
            const a = (e.target as HTMLElement).closest('.doc-editor a');
            if (!a) { setPopup(null); return; }
            e.preventDefault();
            const href = a.getAttribute('href') ?? '';
            if (!safeLink(href)) return;
            if (e.metaKey || e.ctrlKey) open(href); else setPopup({ href, x: e.clientX, y: e.clientY });
          }}
          onDragOverCapture={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
          onDropCapture={(e) => { const f = [...e.dataTransfer.files]; if (f.length) { e.preventDefault(); e.stopPropagation(); void addFiles(f); } }}
          onPasteCapture={(e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); e.stopPropagation(); void addFiles(f); } }}>
          {mode === 'formatted'
            ? <Suspense fallback={<Spinner />}>
              <DocEditor key={load} projectId={projectId} initial={draft} readOnly={readOnly} onChange={setDraft} handle={editor} />
            </Suspense>
            : <textarea ref={area} className="doc-markdown" value={draft} readOnly={readOnly} spellCheck onChange={(e) => setDraft(e.target.value)} aria-label={tr('Markdown')} />}
        </div>
        <CitedBy docId={docId} notes={notes} story={story} onAddNote={() => ({ kind: 'document' as const, id: docId, label: tr('document “{0}”', title) })} />
        </div>
        </div>
      </div>
      {popup && <div className="doc-linkpop" style={{ left: Math.min(popup.x, window.innerWidth - 280), top: popup.y + 12 }}>
        <span className="muted small">{popup.href.startsWith('#') ? tr('Document') + (popup.href.includes('?h=') ? ` § ${decodeHeading(popup.href.split('?h=')[1]!)}` : '') : popup.href.startsWith('/api/') ? tr('Library file') : popup.href}</span>
        <button className="primary" onClick={() => open(popup.href)}>{tr('Open')}</button>
        <button onClick={() => setPopup(null)} aria-label={tr('Close')}>✕</button>
      </div>}
      {source && (() => {
        const found = references.find((r) => !r.documentId && foldKey(r.refKey) === foldKey(source.key));
        return <div className="doc-linkpop cite-pop" style={{ left: Math.max(8, Math.min(source.x, window.innerWidth - 330)), top: source.y + 14 }}>
          {found ? <SourceSummary source={found} /> : <div className="cite-source"><b>{source.key}</b><div className="muted small">{tr('No source has this key yet.')}</div></div>}
          {found?.link && <button className="primary" onClick={() => { setSource(null); window.open(found.link!, '_blank', 'noopener'); }}>{tr('Open')}</button>}
          {!found && !readOnly && <button className="primary" onClick={() => { setCiting({ initial: source.key }); setSource(null); }}>{tr('Add source')}</button>}
          <button onClick={() => setSource(null)} aria-label={tr('Close')}>✕</button>
        </div>;
      })()}
      {citing && <CiteDialog projectId={projectId} initial={citing.initial} onClose={() => setCiting(null)} onDone={(key, created) => {
        const only = !!citing.initial;
        setCiting(null);
        if (!only) insertCitation(key);
        if (created) onSaved(); // reads the sources again
      }} />}
      {dialog?.kind === 'link' && <LinkDialog {...dialog} onClose={() => setDialog(null)} onDone={(href, text) => { setDialog(null); addLink(href, text); }} />}
      {dialog?.kind === 'doc' && (() => {
        const all = groups.flatMap((g) => g.documents);
        const target = all.find((d) => d.id === dialog.target);
        const linkTo = (d: (typeof all)[number], heading?: string) => { setDialog(null); addLink(documentTarget(d.id, heading), dialog.text || (heading ? `${d.title} § ${heading}` : d.title)); };
        return <Dialog title={target ? tr('Link to “{0}”', target.title) : tr('Link to a document')} onClose={() => setDialog(null)}>
          <div className="doc-picker">
            {target ? <>
              <button className="menu-item" onClick={() => linkTo(target)}>{tr('Whole document')}</button>
              {target.headings.map((h) => <button key={h} className="menu-item" onClick={() => linkTo(target, h)}>§ {h}</button>)}
            </> : <>
              {groups.filter((g) => g.documents.some((d) => d.id !== docId)).map((g) => <div key={g.id}><div className="menu-label">{g.name}</div>
                {g.documents.filter((d) => d.id !== docId).map((d) => <button key={d.id} className="menu-item" onClick={() => (d.headings.length ? setDialog({ ...dialog, target: d.id }) : linkTo(d))}>{d.title}</button>)}</div>)}
              {!groups.some((g) => g.documents.some((d) => d.id !== docId)) && <p className="muted">{tr('There is no other document yet.')}</p>}
            </>}
          </div>
          <div className="row end">{target && <button onClick={() => setDialog({ ...dialog, target: undefined })}>{tr('Back')}</button>}<button onClick={() => setDialog(null)}>{tr('Cancel')}</button></div>
        </Dialog>;
      })()}
    </main>
  );
}

/** Where a place is in the Markdown text: from and to. */
function placeIn(text: string, spot: DocSpot): [number, number] | null {
  const found = spot.cite !== undefined ? [...text.matchAll(CITATION)].find((m) => foldKey(m[1]!) === foldKey(spot.cite!))
    : spot.heading !== undefined ? [...text.matchAll(HEADING_LINE)].find((m) => headingKey(plainHeading(m[1]!)) === headingKey(spot.heading!)) : undefined;
  if (found) return [found.index!, found.index! + found[0].length];
  const at = spot.link ? [`](${spot.link})`, `](${spot.link} `].map((s) => text.indexOf(s)).find((i) => i >= 0) : undefined;
  return at === undefined ? null : [at + 2, at + 2 + spot.link!.length];
}

/** The element of a place in the formatted view. */
function elementIn(root: HTMLElement, spot: DocSpot): HTMLElement | null {
  if (spot.cite !== undefined) return root.querySelector<HTMLElement>(`.cite[data-cite="${CSS.escape(foldKey(spot.cite))}"]`);
  if (spot.heading !== undefined) {
    return headingsIn(root).find((h) => headingKey(headingWords(h)) === headingKey(spot.heading!)) ?? null;
  }
  const end = spot.link?.replace(/^doc:/, '/d/');
  return (end && [...root.querySelectorAll<HTMLElement>('.doc-text a')].find((a) => a.getAttribute('href')?.endsWith(end))) || null;
}

const headingsIn = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('.doc-text :is(h1, h2, h3)')];
/** A drawn heading's words, without its citations. */
function headingWords(h: HTMLElement): string {
  const words = h.cloneNode(true) as HTMLElement;
  words.querySelectorAll('.cite').forEach((c) => c.remove());
  return (words.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Whether a place of the Markdown text is inside a code block: an odd number of fences stands before it. */
const inFence = (text: string, at: number) => (text.slice(0, at).match(/^[ \t]*(```|~~~)/gm)?.length ?? 0) % 2 === 1;

/** Scrolls so that the line starting at `index` of the Markdown field is at the top: a copy of the text above it gives its height. */
function showLine(el: HTMLTextAreaElement, index: number) {
  const style = getComputedStyle(el), copy = document.createElement('div');
  for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingLeft', 'paddingRight', 'tabSize'] as const) copy.style[p] = style[p];
  Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', boxSizing: 'border-box', width: `${el.clientWidth}px`, whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
  copy.textContent = el.value.slice(0, index);
  const line = document.createElement('span'); line.textContent = '#';
  copy.appendChild(line); document.body.appendChild(copy);
  const top = line.offsetTop + parseFloat(style.paddingTop);
  copy.remove();
  // A field that grows with its text is moved by the view around it; one of a fixed height scrolls by itself.
  if (el.scrollHeight > el.clientHeight + 1) { el.scrollTop = top; el.scrollIntoView({ block: 'nearest' }); return; }
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)) {
      const bar = box.querySelector<HTMLElement>('.doc-bar'); // held at the top, it would cover the line
      const covered = bar && getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
      box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top + top - covered - 8;
      return;
    }
  }
}

function OutlineItems({ outline, onPick }: { outline: OutlineEntry[]; onPick: (at: number) => void }) {
  return <>{outline.map((h, i) => <button type="button" key={i} className={'l' + h.level} title={h.text} onClick={() => onPick(i)}>{h.text}</button>)}</>;
}

/** Where the view has no room for the outline beside the text: a mark over the text's top right corner that opens it,
    under the mouse or with a tap. Opened by a click or tap it stays until a heading is chosen or something else is pressed. */
function FloatingOutline({ outline, active, onPick }: { outline: OutlineEntry[]; active: boolean; onPick: (at: number) => void }) {
  const [open, setOpen] = useState<false | 'hover' | 'click'>(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', down, true); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <div className="doc-index" ref={box} onPointerEnter={(e) => { if (e.pointerType === 'mouse') setOpen((o) => o || 'hover'); }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setOpen((o) => (o === 'hover' ? false : o)); }}>
      <button type="button" className="doc-index-mark" title={tr('Contents')} aria-label={tr('Contents')} aria-expanded={!!open} onClick={() => setOpen((o) => (o === 'click' ? false : 'click'))}>
        {icon('M3 6h14M7 12h14M11 18h10')}
      </button>
      {open && <nav className="doc-index-menu" aria-label={tr('Contents')}><OutlineItems outline={outline} onPick={(i) => { setOpen(false); onPick(i); }} /></nav>}
    </div>
  );
}

/** The font color button: opens the colors; one of them colors the selected text. */
function ColorButton({ onPick }: { onPick: (color: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', down); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);
  const pick = (c: string | null) => { setOpen(false); onPick(c); };
  // mousedown is held back so that the text stays selected
  return (
    <span className="doc-color" ref={box} onMouseDown={(e) => e.preventDefault()}>
      <button type="button" className="t-color" title={tr('Font color')} aria-label={tr('Font color')} aria-expanded={open} onClick={() => setOpen(!open)}>A</button>
      {open && <span className="doc-swatches" role="menu">
        {FONT_COLORS.map((c) => <button type="button" role="menuitem" key={c} className="swatch" data-color={c} title={trd(c[0]!.toUpperCase() + c.slice(1))} aria-label={trd(c[0]!.toUpperCase() + c.slice(1))} onClick={() => pick(c)} />)}
        <button type="button" role="menuitem" className="swatch none" title={tr('Default color')} aria-label={tr('Default color')} onClick={() => pick(null)}>✕</button>
      </span>}
    </span>
  );
}

function TitleField({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  return <input className="inline segment-title" aria-label={tr('Title')} value={v} maxLength={200} onChange={(e) => setV(e.target.value)}
    onBlur={() => (v.trim() ? onSave(v) : setV(value))} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

function LinkDialog({ href, text, selected, onClose, onDone }: { href: string; text: string; selected: boolean; onClose: () => void; onDone: (href: string, text: string) => void }) {
  const [address, setAddress] = useState(href);
  const [words, setWords] = useState(text);
  const value = address.trim();
  // An address typed without a scheme is a web address.
  const full = !value || /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  const ok = !full ? !!href : safeLink(full);
  return (
    <Dialog title={tr('Link')} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok) onDone(full, words.trim()); }}>
        <label>{tr('Address')}<input autoFocus value={address} placeholder={tr('https://…')} onChange={(e) => setAddress(e.target.value)} /></label>
        {!selected && <label>{tr('Text (optional)')}<input value={words} onChange={(e) => setWords(e.target.value)} /></label>}
        {href && <p className="muted small">{tr('Leave the address empty to remove the link.')}</p>}
        <div className="row end"><button type="button" onClick={onClose}>{tr('Cancel')}</button><button className="primary" disabled={!ok}>{!value && href ? tr('Remove link') : tr('Add link')}</button></div>
      </form>
    </Dialog>
  );
}

/** The sources that are this document, with the reference notes citing them; and the way to the notes written on it. */
function CitedBy({ docId, notes, story, onAddNote }: { docId: string; notes: NoteItem[]; story: Story; onAddNote: () => { kind: 'document'; id: string; label: string } }) {
  const { references, show, add, readOnly } = useNotes();
  const here = references.filter((r) => r.documentId === docId);
  const own = notes.filter((n) => n.target?.kind === 'document' && n.target.id === docId && !n.rootNoteId).length;
  const where = (n: NoteItem) => {
    const p = n.place, kind = n.target?.kind;
    if (!kind) return tr('Media project');
    if (kind === 'asset' || kind === 'character' || kind === 'document') return `${kind === 'asset' ? tr('File') : kind === 'character' ? tr('Character') : tr('Document')} ${p.label ?? ''}`;
    const chapter = story.chapters.find((c) => c.id === p.chapterId);
    return [chapter && `${plainIndex(chapter.index)} ${chapter.title}`, chapter?.segments.find((s) => s.id === p.segmentId)?.title, p.sceneNo !== null && tr('Scene {0}', p.sceneNo), kind === 'cue' && p.label && `“${p.label.slice(0, 60)}”`].filter(Boolean).join(' › ');
  };
  return (
    <section className="doc-cited">
      <div className="row">
        {own > 0 && <button className="linklike small" onClick={() => show({ documentId: docId })}>{(own === 1 ? tr('{0} note on this document', own) : tr('{0} notes on this document', own))}</button>}
        {!readOnly && <button className="linklike small" onClick={() => { const t = onAddNote(); add({ kind: t.kind, id: t.id }, t.label); }}>{tr('Add note…')}</button>}
      </div>
      {here.length > 0 && <>
        <h2>{tr('Cited by')}</h2>
        {here.map((r) => {
          const uses = notes.filter((n) => n.referenceId === r.id && !n.deleted);
          return (
            <div key={r.id} className="note-thread reference">
              <b className="ref-key">{r.refKey}</b>
              {r.textMd && <div className="note-text small">{r.textMd}</div>}
              {uses.length ? <ul className="source-uses">{uses.map((n) => <li key={n.id}>
                <button className="linklike small" onClick={() => show({ ...n.place })}>{where(n)}</button>
                {n.heading && <div className="muted small">§ {n.heading}</div>}
                {n.textMd && <div className="note-text small">{n.textMd}</div>}</li>)}</ul>
                : <div className="muted small">{tr('No note cites it yet.')}</div>}
            </div>);
        })}
      </>}
    </section>
  );
}

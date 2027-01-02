import { sceneTitle, tr, trd } from './i18n.ts';
import { PersonFace } from './PersonFace.tsx';
import { NoteThread } from './Threads.tsx';
import './notes.css';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.ts';
import { ago, plainIndex } from './format.ts';
import type { NoteFocus, NoteItem, NoteRequest, NoteTargetKind, NoteType, ReferenceItem, Story } from './types.ts';
import { RefKey, useNotes } from './notesContext.tsx';
import { documentKey, documentTarget, headingKey } from '../../src/shared/documents.ts';
import { Confirm, Dialog, MenuButton, errorText, useLocalState, Message } from './ui.tsx';

const TYPES: NoteType[] = ['comment', 'task', 'reference'];
const TYPE_LABEL: Record<NoteType, string> = { comment: tr('Comments'), task: tr('Tasks'), reference: tr('References') };
const TYPE_ONE: Record<NoteType, string> = { comment: tr('Comment'), task: tr('Task'), reference: tr('Reference') };

/** The choices behind the arrow of a type's filter. */
type TaskShow = 'all' | 'done' | 'todo';
type RefShow = 'all' | 'internal' | 'external';
const TASK_SHOW: [TaskShow, string][] = [['all', tr('All')], ['done', tr('Done##tasks')], ['todo', tr('To Do')]];
const REF_SHOW: [RefShow, string][] = [['all', tr('All')], ['internal', tr('Internal')], ['external', tr('External')]];

type Target = { kind: NoteTargetKind; id: string } | null;
const keyOf = (t: Target) => (t ? `${t.kind}:${t.id}` : 'project');

interface Thread { root: NoteItem; replies: NoteItem[] }
interface TNode { key: string; target: Target; title: string; sort: number; threads: Thread[]; kids: TNode[]; count: number; onPath: boolean;
  /** On a document: what its text cites. */
  cited: Cited[] }

/** A citation in a document's text: of an external source, or a link to another document or one of its headings. */
type Cited = { id: string; source: ReferenceItem } | { id: string; link: { documentId: string; heading: string | null; refKey: string } };

const authorName = (n: NoteItem, meId: string) =>
  n.authorKind === 'system' ? tr('System') : n.authorKind === 'llm' ? tr('Assistant') : !n.author ? tr('Deleted user') : n.author.id === meId ? tr('You') : n.author.name;

/** What the app itself wrote is shown in the reader's language. */
const noteText = (n: NoteItem) => (n.authorKind === 'system' ? trd(n.textMd || n.refText || '') : n.textMd || n.refText);

interface Ctx {
  projectId: string; meId: string; readOnly: boolean;
  isOpen: (key: string) => boolean; toggle: (key: string, above?: string[]) => void;
  changed: () => void; onError: (m: string) => void;
}

export function NotesPanel({ projectId, meId, readOnly, notes, story, focus, request, onChanged, onError }: {
  projectId: string; meId: string; readOnly: boolean; notes: NoteItem[]; story: Story; focus: NoteFocus;
  request: NoteRequest | null; onChanged: () => void; onError: (m: string) => void;
}) {
  const [types, setTypes] = useLocalState<NoteType[]>('rs.notesTypes', TYPES);
  const [search, setSearch] = useState('');
  const { references, documents: groups } = useNotes();
  const [openList, setOpenList] = useLocalState<string[]>(`rs.notesOpen.${projectId}`, []);
  const open = useMemo(() => new Set(openList), [openList]);
  const [taskShow, setTaskShow] = useLocalState<TaskShow>('rs.notesTaskShow', 'all');
  const [refShow, setRefShow] = useLocalState<RefShow>('rs.notesRefShow', 'all');
  const q = search.trim().toLowerCase();
  const filtering = !!q || types.length < TYPES.length || taskShow !== 'all' || refShow !== 'all';
  const showType = (t: NoteType, on: boolean) => setTypes(TYPES.filter((x) => (x === t ? on : types.includes(x))));
  // Choosing what to show of a type also switches that type on.
  const choices = <T extends string>(type: NoteType, list: [T, string][], value: T, set: (v: T) => void) =>
    list.map(([v, label]) => ({ label, checked: v === value, onClick: () => { set(v); showType(type, true); } }));
  const menus: Partial<Record<NoteType, ReturnType<typeof choices>>> = {
    task: choices('task', TASK_SHOW, taskShow, setTaskShow), reference: choices('reference', REF_SHOW, refShow, setRefShow),
  };

  // Nodes open and close only by hand (and for a request below); the ref keeps updates in one render pass from overwriting each other.
  const openRef = useRef(openList);
  openRef.current = openList;
  const setOpen = (list: string[]) => { openRef.current = list; setOpenList(list); };
  const openKeys = (keys: string[]) => {
    const missing = keys.filter((k) => !openRef.current.includes(k));
    if (missing.length) setOpen([...openRef.current, ...missing]);
  };
  // A search shows its matches expanded; what is closed meanwhile is not saved.
  const [searchClosed, setSearchClosed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => { setSearchClosed(new Set()); }, [q, request?.n]);
  const isOpen = (key: string) => (q ? !searchClosed.has(key) : open.has(key));
  /** Closes `key`, or opens it together with the levels sharing its line. */
  const toggle = (key: string, above: string[] = []) => {
    const keys = [...above, key], close = isOpen(key);
    if (q) setSearchClosed((closed) => {
      const next = new Set(closed);
      if (close) next.add(key); else for (const k of keys) next.delete(k);
      return next;
    });
    else if (close) setOpen(openRef.current.filter((k) => k !== key));
    else openKeys(keys);
  };
  const focusKeys = useMemo(() => [
    focus.chapterId && `chapter:${focus.chapterId}`, focus.segmentId && `segment:${focus.segmentId}`,
    focus.sceneId && `scene:${focus.sceneId}`, focus.cueId && `cue:${focus.cueId}`,
  ].filter((k): k is string => !!k), [focus]);
  // The current position and the open document are only marked, on the deepest node that shows.
  const focusSig = focusKeys.join('|');

  // A request from a cue's notes icon or a Library badge: open that place, scroll to it, offer the composer when it is empty.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!request) return;
    const keys = [
      request.chapterId && `chapter:${request.chapterId}`, request.segmentId && `segment:${request.segmentId}`,
      request.sceneId && `scene:${request.sceneId}`, request.cueId && `cue:${request.cueId}`, request.assetId && `asset:${request.assetId}`,
      request.assetId && 'library', request.characterId && `character:${request.characterId}`, request.characterId && 'characters',
      request.documentId && `document:${request.documentId}`, request.documentId && 'documents',
      request.chapterId && 'script', !(request.chapterId || request.assetId || request.characterId || request.documentId) && 'project',
    ].filter((k): k is string => !!k);
    openKeys(keys);
    const last = keys.filter((k) => !['script', 'project', 'library', 'characters', 'documents'].includes(k)).at(-1);
    setTimeout(() => {
      const el = last && rootRef.current?.querySelector(`[data-note-node="${CSS.escape(last)}"], [data-note-above~="${CSS.escape(last)}"]`);
      if (el) (el as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 80);
  }, [request?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- threads, filtered ----
  const threads = useMemo(() => {
    const replies = new Map<string, NoteItem[]>();
    for (const n of notes) if (n.rootNoteId) (replies.get(n.rootNoteId) ?? replies.set(n.rootNoteId, []).get(n.rootNoteId)!).push(n);
    const text = (n: NoteItem) => `${n.textMd} ${n.refKey ?? ''} ${n.link ?? ''} ${n.refText ?? ''} ${authorName(n, meId)}`.toLowerCase();
    return notes.filter((n) => !n.rootNoteId).map((root): Thread => ({ root, replies: replies.get(root.id) ?? [] }))
      .filter((t) => types.includes(t.root.type)
        && (t.root.type !== 'task' || taskShow === 'all' || !!t.root.doneAt === (taskShow === 'done'))
        && (t.root.type !== 'reference' || refShow === 'all' || !!t.root.refDocumentId === (refShow === 'internal'))
        && (!q || [t.root, ...t.replies].some((n) => !n.deleted && text(n).includes(q))));
  }, [notes, types, taskShow, refShow, q, meId]);

  // ---- the tree: chapters and segments from the story, scenes and cues from the notes' places ----
  const { script, project, characters, library, documents } = useMemo(() => {
    const map = new Map<string, TNode>();
    const path = new Set(focusKeys);
    if (focus.documentId) path.add(`document:${focus.documentId}`);
    const make = (target: Target, title: string, sort: number): TNode => {
      const key = keyOf(target);
      let node = map.get(key);
      if (!node) { node = { key, target, title, sort, threads: [], kids: [], count: 0, onPath: path.has(key), cited: [] }; map.set(key, node); }
      return node;
    };
    const chapters: TNode[] = [];
    for (const c of story.chapters) {
      const cn = make({ kind: 'chapter', id: c.id }, `${plainIndex(c.index)}  ${c.title}`, c.position);
      chapters.push(cn);
      for (const s of c.segments) cn.kids.push(make({ kind: 'segment', id: s.id }, `${s.position}  ${s.title}`, s.position));
    }
    const ensureScene = (segmentId: string, sceneId: string, no: number | null, label: string | null) => {
      const seg = map.get(`segment:${segmentId}`);
      if (!seg) return null;
      const existed = map.has(`scene:${sceneId}`);
      const sn = make({ kind: 'scene', id: sceneId }, no === null ? label || tr('Scene {0}', '').trim() : sceneTitle(label, no), no ?? 0);
      if (!existed) seg.kids.push(sn);
      return sn;
    };
    const ensureCue = (sn: TNode, cueId: string, label: string | null, start: number | null) => {
      const existed = map.has(`cue:${cueId}`);
      const cn = make({ kind: 'cue', id: cueId }, label ? `“${label}”` : tr('Cue'), start ?? 0);
      if (!existed) sn.kids.push(cn);
      return cn;
    };
    const projectThreads: Thread[] = [];
    const assets = new Map<string, TNode>(), people = new Map<string, TNode>(), papers = new Map<string, TNode>();
    for (const t of threads) {
      const p = t.root.place, tg = t.root.target;
      if (!tg) { projectThreads.push(t); continue; }
      if (tg.kind === 'asset') {
        const an = assets.get(tg.id) ?? make({ kind: 'asset', id: tg.id }, p.label ?? tr('File'), 0);
        assets.set(tg.id, an); an.threads.push(t); continue;
      }
      if (tg.kind === 'character') {
        const cn = people.get(tg.id) ?? make({ kind: 'character', id: tg.id }, p.label ?? tr('Character'), 0);
        people.set(tg.id, cn); cn.threads.push(t); continue;
      }
      if (tg.kind === 'document') {
        const dn = papers.get(tg.id) ?? make({ kind: 'document', id: tg.id }, p.label ?? tr('Document'), 0);
        papers.set(tg.id, dn); dn.threads.push(t); continue;
      }
      let node: TNode | null | undefined;
      if (tg.kind === 'chapter' || tg.kind === 'segment') node = map.get(keyOf(tg));
      else if (p.segmentId && p.sceneId) {
        const sn = ensureScene(p.segmentId, p.sceneId, p.sceneNo, tg.kind === 'scene' ? p.label : null);
        node = tg.kind === 'scene' ? sn : sn && p.cueId ? ensureCue(sn, p.cueId, p.label, p.cueStartMs) : null;
      }
      node?.threads.push(t);
    }
    const finish = (n: TNode): number => {
      n.kids.sort((a, b) => a.sort - b.sort);
      n.count = n.threads.length + n.kids.reduce((sum, k) => sum + finish(k), 0);
      n.kids = n.kids.filter((k) => k.count > 0);
      n.onPath = n.onPath || n.kids.some((k) => k.onPath);
      return n.count;
    };
    chapters.forEach(finish);
    const shown = chapters.filter((c) => c.count > 0);
    const lib = [...assets.values()].sort((a, b) => a.title.localeCompare(b.title));
    const cast = [...people.values()].sort((a, b) => a.title.localeCompare(b.title));
    // What documents' texts cite, unless a reference note on that document already shows it.
    if (types.includes('reference')) {
      const all = groups.flatMap((g) => g.documents.map((d) => ({ ...d, key: documentKey(g.name, d.title) })));
      const byId = new Map(all.map((d) => [d.id, d]));
      const noted = (id: string) => notes.filter((n) => !n.deleted && n.target?.kind === 'document' && n.target.id === id);
      const add = (id: string, item: Cited) => {
        const doc = byId.get(id);
        if (!doc) return;
        const dn = papers.get(id) ?? make({ kind: 'document', id }, doc.title, 0);
        papers.set(id, dn); dn.cited.push(item);
      };
      for (const r of refShow === 'internal' ? [] : references) {
        if (q && !`${r.refKey} ${r.link ?? ''} ${r.textMd}`.toLowerCase().includes(q)) continue;
        for (const id of r.citedIn) if (!noted(id).some((n) => n.referenceId === r.id)) add(id, { id: r.id, source: r });
      }
      for (const d of all) for (const l of refShow === 'external' ? [] : d.links) {
        const target = byId.get(l.documentId);
        if (!target || (q && !`${target.key} ${l.heading ?? ''}`.toLowerCase().includes(q))) continue;
        if (noted(d.id).some((n) => n.refDocumentId === l.documentId && headingKey(n.heading ?? '') === headingKey(l.heading ?? ''))) continue;
        add(d.id, { id: documentTarget(l.documentId, l.heading), link: { ...l, refKey: target.key } });
      }
    }
    const docs = [...papers.values()].sort((a, b) => a.title.localeCompare(b.title));
    [...lib, ...cast, ...docs].forEach((n) => { n.count = n.threads.length + n.cited.length; n.onPath = path.has(n.key); });
    return { script: shown, project: projectThreads, characters: cast, library: lib, documents: docs };
  }, [story, threads, notes, filtering, refShow, focusSig, focus.documentId, references, groups]); // eslint-disable-line react-hooks/exhaustive-deps

  const ctx: Ctx = { projectId, meId, readOnly, isOpen, toggle, changed: onChanged, onError };
  const nothing = script.length === 0 && project.length === 0 && characters.length === 0 && library.length === 0 && documents.length === 0;
  const scriptOpen = isOpen('script');
  const scriptTotal = script.reduce((s, n) => s + n.count, 0);
  const onScript = script.some((n) => n.onPath);
  const onDocument = documents.some((n) => n.onPath);
  const documentsOpen = isOpen('documents');
  const documentsTotal = documents.reduce((s, n) => s + n.count, 0);
  const charactersOpen = isOpen('characters');
  const charactersTotal = characters.reduce((s, n) => s + n.count, 0);
  const projectOpen = isOpen('project');
  const libraryOpen = isOpen('library');
  const projectTotal = project.length;
  const libraryTotal = library.reduce((s, n) => s + n.count, 0);

  return (
    <div className="notes" ref={rootRef}>
      <div className="notes-head">
        <div className="note-filters">
          {TYPES.map((t) => {
            const cls = 'nf ' + t + (types.includes(t) ? ' on' : ''), menu = menus[t];
            const chip = <button key={t} className={cls} aria-pressed={types.includes(t)} onClick={() => showType(t, !types.includes(t))}>{TYPE_LABEL[t]}</button>;
            if (!menu) return chip;
            return (
              <span key={t} className="nf-split">
                {chip}
                <MenuButton className={cls + ' nf-arrow'} title={tr('{0} shown: {1}', TYPE_LABEL[t], menu.find((m) => m.checked)?.label)} items={menu}>
                  <svg viewBox="0 0 10 6" width="9" height="6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M1 1l4 4 4-4" /></svg>
                </MenuButton>
              </span>);
          })}
        </div>
        <input type="search" placeholder={tr('Search notes…')} value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="notes-body">
        <div className="note-group">
          <div className="note-node-row group" data-note-node="project">
            <button className="caret" onClick={() => toggle('project')} aria-label={tr('Toggle')} aria-expanded={projectOpen}>{projectOpen ? '▾' : '▸'}</button>
            <button className="note-title" onClick={() => toggle('project')}>{tr('Media project')}</button>
            {projectTotal > 0 && <span className="note-count">{projectTotal}</span>}
          </div>
          {projectOpen && <div className="note-node-body">
            {project.map((t) => <ThreadView key={t.root.id} thread={t} ctx={ctx} />)}
            {projectTotal === 0 && <p className="muted small note-empty">{tr('No notes on the media project.')}</p>}
          </div>}
          <div className={'note-node-row group' + (onScript && !scriptOpen ? ' here' : '')} data-note-node="script">
            <button className="caret" onClick={() => toggle('script')} aria-label={tr('Toggle')} aria-expanded={scriptOpen}>{scriptOpen ? '▾' : '▸'}</button>
            <button className="note-title" onClick={() => toggle('script')}>{tr('Script')}</button>
            {scriptTotal > 0 && <span className="note-count">{scriptTotal}</span>}
          </div>
          {scriptOpen && <div className="note-node-body">
            {script.map((n) => <NodeView key={n.key} node={n} depth={0} ctx={ctx} />)}
            {script.length === 0 && <p className="muted small note-empty">{tr('No notes in the script.')}</p>}
          </div>}
          <div className={'note-node-row group' + (onDocument && !documentsOpen ? ' here' : '')} data-note-node="documents">
            <button className="caret" onClick={() => toggle('documents')} aria-label={tr('Toggle')} aria-expanded={documentsOpen}>{documentsOpen ? '▾' : '▸'}</button>
            <button className="note-title" onClick={() => toggle('documents')}>{tr('Documents')}</button>
            {documentsTotal > 0 && <span className="note-count">{documentsTotal}</span>}
          </div>
          {documentsOpen && <div className="note-node-body">
            {documents.map((n) => <NodeView key={n.key} node={n} depth={0} ctx={ctx} />)}
            {documents.length === 0 && <p className="muted small note-empty">{tr('Nothing on documents yet.')}</p>}
          </div>}
          <div className="note-node-row group" data-note-node="characters">
            <button className="caret" onClick={() => toggle('characters')} aria-label={tr('Toggle')} aria-expanded={charactersOpen}>{charactersOpen ? '▾' : '▸'}</button>
            <button className="note-title" onClick={() => toggle('characters')}>{tr('Characters')}</button>
            {charactersTotal > 0 && <span className="note-count">{charactersTotal}</span>}
          </div>
          {charactersOpen && <div className="note-node-body">
            {characters.map((n) => <NodeView key={n.key} node={n} depth={0} ctx={ctx} />)}
            {characters.length === 0 && <p className="muted small note-empty">{tr('No notes on characters.')}</p>}
          </div>}
          <div className="note-node-row group" data-note-node="library">
            <button className="caret" onClick={() => toggle('library')} aria-label={tr('Toggle')} aria-expanded={libraryOpen}>{libraryOpen ? '▾' : '▸'}</button>
            <button className="note-title" onClick={() => toggle('library')}>{tr('Library files')}</button>
            {libraryTotal > 0 && <span className="note-count">{libraryTotal}</span>}
          </div>
          {libraryOpen && <div className="note-node-body">
            {library.map((n) => <NodeView key={n.key} node={n} depth={0} ctx={ctx} />)}
            {library.length === 0 && <p className="muted small note-empty">{tr('No notes on files.')}</p>}
          </div>}
        </div>
        {nothing && filtering && <p className="muted small note-empty">{tr('No notes match.')}</p>}
      </div>
    </div>
  );
}

/** A node of the tree. Levels with no notes of their own and a single level below share one line with it. */
function NodeView({ node, depth, ctx }: { node: TNode; depth: number; ctx: Ctx }) {
  const chain = [node];
  let end = node;
  while (!end.threads.length && !end.cited.length && end.kids.length === 1) { end = end.kids[0]!; chain.push(end); }
  const above = chain.slice(0, -1).map((n) => n.key);
  const isOpen = ctx.isOpen(end.key);
  const here = node.onPath && (!isOpen || !end.kids.some((k) => k.onPath));
  const flip = () => ctx.toggle(end.key, above);
  return (
    <div className={'note-node' + (node.onPath ? ' on-path' : '') + (here ? ' here' : '')}>
      <div className="note-node-row" style={{ paddingLeft: depth * 12 }} data-note-node={end.key} data-note-above={above.join(' ') || undefined}>
        <button className="caret" onClick={flip} aria-label={tr('Toggle')} aria-expanded={isOpen}>{isOpen ? '▾' : '▸'}</button>
        <button className="note-title" onClick={flip}>
          {chain.map((n, i) => <Fragment key={n.key}>{i > 0 && <span className="sep" aria-hidden="true"> ▸ </span>}{n.title}</Fragment>)}
        </button>
        {end.count > 0 && <span className="note-count">{end.count}</span>}
      </div>
      {isOpen && (
        <div className="note-node-body" style={{ paddingLeft: depth * 12 }}>
          {end.threads.map((t) => <ThreadView key={t.root.id} thread={t} ctx={ctx} />)}
          {end.cited.map((c) => <CitedItem key={c.id} item={c} documentId={end.target!.id} />)}
          {end.kids.map((k) => <NodeView key={k.key} node={k} depth={depth + 1} ctx={ctx} />)}
        </div>)}
    </div>
  );
}

/** A citation in a document's text. */
function CitedItem({ item, documentId }: { item: Cited; documentId: string }) {
  const { openDocument } = useNotes();
  const spot = 'source' in item ? { cite: item.source.refKey } : { link: item.id };
  return (
    <div className="note-thread reference">
      <div className="note-meta small"><span className="note-tag reference">{tr('Citation')}</span><span className="grow" />
        <button type="button" className="linklike small" onClick={() => openDocument(documentId, spot)}>{tr('Show in text')}</button></div>
      <div className="note-ref">
        {'source' in item ? <><b className="ref-key">{item.source.refKey}</b>
          {item.source.link && <a href={item.source.link} target="_blank" rel="noopener noreferrer">{item.source.link}</a>}</>
          : <RefKey source={{ ...item.link, link: null }} />}
      </div>
      {'source' in item && item.source.textMd && <div className="note-text">{item.source.textMd}</div>}
    </div>
  );
}

/** One root note with its replies. */
function ThreadView({ thread, ctx }: { thread: Thread; ctx: Ctx }) {
  const [replying, setReplying] = useState(false);
  const { root, replies } = thread;
  return (
    <div className={'note-thread ' + root.type}>
      <NoteBody note={root} ctx={ctx} root />
      {replies.length > 0 && <div className="note-replies">{replies.map((r) => <NoteBody key={r.id} note={r} ctx={ctx} />)}</div>}
      {!ctx.readOnly && !replying && <button className="linklike small" onClick={() => setReplying(true)}>{tr('Reply')}</button>}
      {!replying && !root.deleted && <NoteThread noteId={root.id} about={tr(`this ${root.type}${replies.length ? ' and its replies' : ''}`)} />}
      {replying && <Composer projectId={ctx.projectId} onChanged={ctx.changed} target={null} replyTo={root.id} onDone={() => setReplying(false)} />}
    </div>
  );
}

function NoteBody({ note, ctx, root }: { note: NoteItem; ctx: Ctx; root?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mine = note.authorKind === 'user' && note.author?.id === ctx.meId;
  if (note.deleted) return <div className="note deleted muted small">{tr('This note was deleted.')}</div>;
  const check = async (done: boolean) => {
    try { await api('POST', `/api/notes/${note.id}/done`, { done }); ctx.changed(); } catch (e) { ctx.onError(errorText(e)); }
  };
  const remove = async () => {
    try { await api('DELETE', `/api/notes/${note.id}`); ctx.changed(); } catch (e) { ctx.onError(errorText(e)); }
  };
  if (editing) return <Composer projectId={ctx.projectId} onChanged={ctx.changed} target={null} editing={note} onDone={() => setEditing(false)} />;
  return (
    <div className={'note' + (note.authorKind !== 'user' ? ' by-' + note.authorKind : '')}>
      <div className="note-meta small">
        {root && <span className={'note-tag ' + note.type}>{TYPE_ONE[note.type]}</span>}
        {note.author && <PersonFace name={note.author.name} pictureId={note.author.pictureId} />}<span className="note-author">{authorName(note, ctx.meId)}</span>
        <span className="muted">{ago(note.createdAt)}{note.editedAt ? ` ${tr('· edited')}` : ''}</span>
        <span className="grow" />
        {mine && !ctx.readOnly && <MenuButton className="more show" title={tr('Note')} items={[
          { label: tr('Edit'), onClick: () => setEditing(true) },
          { label: tr('Delete'), danger: true, onClick: () => setConfirmDelete(true) },
        ]}>⋯</MenuButton>}
      </div>
      {note.type === 'reference' && root && (
        <div className="note-ref">
          <RefKey source={{ ...note, documentId: note.refDocumentId }} />
          {note.link && <a href={note.link} target="_blank" rel="noopener noreferrer">{note.link}</a>}
          <CitingDocuments referenceId={note.referenceId} />
        </div>)}
      <div className="note-line">
        {note.type === 'task' && root && (
          <input type="checkbox" className="note-check" checked={!!note.doneAt} disabled={ctx.readOnly}
            onChange={(e) => void check(e.target.checked)} aria-label={tr('Done##tasks')} />)}
        {(note.textMd || note.refText) && <div className={'note-text' + (note.doneAt ? ' done' : '')}>{noteText(note)}</div>}
      </div>
      {note.doneAt && note.doneBy && <div className="muted small">{tr('Done by {0} · {1}', note.doneBy.id === ctx.meId ? tr('you') : note.doneBy.name, ago(note.doneAt))}</div>}
      {confirmDelete && <Confirm title={tr('Delete note')} danger confirmLabel={tr('Delete')}
        message={tr('Delete this note? If it has replies, they stay and this note shows as deleted.')} onConfirm={remove} onClose={() => setConfirmDelete(false)} />}
    </div>
  );
}

/** Adds a root note on `target`, adds a reply (`replyTo`) or edits `editing`. */
function Composer({ projectId, onChanged, target, initialType, replyTo, editing, onDone }: {
  projectId: string; onChanged: () => void; target: Target; initialType?: NoteType; replyTo?: string; editing?: NoteItem; onDone: () => void;
}) {
  const [type, setType] = useState<NoteType>(editing?.type ?? initialType ?? 'comment');
  const [text, setText] = useState(editing ? editing.textMd || editing.refText || '' : '');
  const [refKey, setRefKey] = useState(editing?.refKey ?? '');
  const [link, setLink] = useState(editing?.link ?? '');
  const [documentId, setDocumentId] = useState(editing?.refDocumentId ?? '');
  const [heading, setHeading] = useState(editing?.heading ?? '');
  const [internal, setInternal] = useState(!!editing?.refDocumentId);
  const { references, documents } = useNotes();
  const external = references.filter((r) => !r.documentId);
  const headings = documents.flatMap((g) => g.documents).find((d) => d.id === documentId)?.headings ?? [];
  const [suggest, setSuggest] = useState(false);
  // Text that came from a chosen source; choosing another one may replace it, typed text is never replaced.
  const filled = useRef('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { area.current?.focus(); }, []);
  const isRef = (editing ? editing.type : type) === 'reference' && !replyTo;
  const known = isRef && !internal ? external.find((r) => sameKey(r.refKey, refKey)) : undefined;
  const matches = isRef && !internal && refKey.trim() ? external.filter((r) => fold(r.refKey).includes(fold(refKey))).slice(0, 8) : [];
  const pick = (r: ReferenceItem) => {
    setRefKey(r.refKey); setLink(r.link ?? ''); setSuggest(false);
    if (!text.trim() || text === filled.current) { setText(r.textMd); filled.current = r.textMd; }
  };
  // A typed key that is an existing source brings its link, as choosing it from the list does.
  const typeKey = (value: string) => {
    setRefKey(value); setSuggest(true);
    const r = external.find((x) => sameKey(x.refKey, value));
    if (r) { if (!link.trim()) setLink(r.link ?? ''); }
    else if (known && link === (known.link ?? '')) setLink('');
  };
  // How many other places a changed link reaches.
  const others = known ? known.uses - (editing?.referenceId === known.id ? 1 : 0) : 0;
  const sourceChanges = !!known && link.trim() !== (known.link ?? '') && (!!link.trim() || editing?.referenceId === known.id);
  const ok = !isRef ? !!text.trim() : internal ? !!documentId : !!refKey.trim() && (!!text.trim() || !!link.trim() || !!known);
  const source = internal ? { documentId, heading: heading || null } : { refKey: refKey.trim(), link: link.trim() || null };
  const submit = async () => {
    setBusy(true); setError('');
    try {
      if (editing) {
        await api('PATCH', `/api/notes/${editing.id}`, isRef ? { textMd: text, ...source } : { textMd: text });
      } else if (replyTo) {
        await api('POST', `/api/projects/${projectId}/notes`, { replyTo, textMd: text });
      } else {
        await api('POST', `/api/projects/${projectId}/notes`, {
          type, textMd: text, ...(target ? { target } : {}),
          ...(type === 'reference' ? source : {}),
        });
      }
      onChanged(); onDone();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <form className="note-composer" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) void submit(); }}>
      {!replyTo && !editing && (
        <div className="row compact">
          {TYPES.map((t) => <button type="button" key={t} className={'nf ' + t + (type === t ? ' on' : '')} onClick={() => setType(t)}>{TYPE_ONE[t]}</button>)}
        </div>)}
      {isRef && (
        <div className="row compact" role="radiogroup" aria-label={tr('Kind of reference')}>
          {([false, true] as const).map((v) => <button type="button" key={String(v)} role="radio" aria-checked={internal === v} className={'nf reference' + (internal === v ? ' on' : '')} onClick={() => setInternal(v)}>{v ? tr('Document') : tr('External')}</button>)}
        </div>)}
      {isRef && !internal && (
        <div className="row compact">
          <div className="ref-key-field">
            <input className="ref-key-input" placeholder={tr('Key (e.g. Smith20)')} maxLength={24} value={refKey} autoComplete="off" onChange={(e) => typeKey(e.target.value)}
              onFocus={() => setSuggest(true)} onBlur={() => setSuggest(false)} onKeyDown={(e) => { if (e.key === 'Escape') setSuggest(false); }} />
            {suggest && matches.length > 0 && !(matches.length === 1 && matches[0]!.refKey === refKey && link === (matches[0]!.link ?? '')) && (
              <ul className="ref-suggest" role="listbox">
                {matches.map((r) => (
                  <li key={r.id}><button type="button" role="option" aria-selected={false} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(r)}>
                    <b>{r.refKey}</b><span className="muted">{r.link || r.textMd}</span></button></li>))}
              </ul>)}
          </div>
          <input placeholder={tr('Link (https://…)')} value={link} onChange={(e) => setLink(e.target.value)} />
        </div>)}
      {isRef && internal && (documents.some((g) => g.documents.length) ? <>
        <select className="ref-doc" aria-label={tr('Document')} value={documentId} onChange={(e) => { setDocumentId(e.target.value); setHeading(''); }}>
          <option value="">{tr('Choose a document…')}</option>
          {documents.filter((g) => g.documents.length).map((g) => <optgroup key={g.id} label={g.name}>{g.documents.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</optgroup>)}
        </select>
        {documentId && <select className="ref-doc" aria-label={tr('Heading')} value={heading} onChange={(e) => setHeading(e.target.value)}>
          <option value="">{tr('Whole document')}</option>
          {heading && !headings.includes(heading) && <option value={heading}>{tr('§ {0} (not found)', heading)}</option>}
          {headings.map((h) => <option key={h} value={h}>§ {h}</option>)}
        </select>}
      </> : <p className="muted small">{tr('There is no document yet.')}</p>)}
      {sourceChanges && others > 0 && <p className="muted small ref-hint">{(others === 1 ? tr('The change of link also applies to {0} other place using “{1}”.', others, known!.refKey) : tr('The change of link also applies to {0} other places using “{1}”.', others, known!.refKey))}</p>}
      <textarea ref={area} rows={replyTo ? 2 : 3} value={text} maxLength={20000}
        placeholder={replyTo ? tr('Reply…') : isRef ? (internal || known ? tr('Comment on this use (optional, Markdown)') : tr('Source or description (Markdown)')) : type === 'task' ? tr('What needs to be done?') : tr('Write a note (Markdown)…')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') onDone(); else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ok && !busy) void submit(); }} />
      <Message text={error} onClose={() => setError('')} />
      <div className="row end compact">
        <button type="button" onClick={onDone}>{tr('Cancel')}</button>
        <button className="primary" disabled={!ok || busy}>{editing ? tr('Save') : replyTo ? tr('Reply') : tr('Add')}</button>
      </div>
    </form>
  );
}

/** The dialog that adds a note on a place (a cue, a scene, a segment, a chapter, a file or the media project). */
export function AddNoteDialog({ projectId, target, label, onClose, onSaved }: {
  projectId: string; target: { kind: NoteTargetKind; id: string } | null; label: string; onClose: () => void; onSaved: () => void;
}) {
  return (
    <Dialog title={tr('Add note')} onClose={onClose}>
      <p className="muted small note-where" title={label}>{tr('On {0}', label)}</p>
      <Composer projectId={projectId} onChanged={onSaved} target={target} onDone={onClose} />
    </Dialog>
  );
}

/** Keys are matched ignoring case and accents, as the server does. */
const fold = (s: string) => s.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const sameKey = (a: string, b: string) => fold(a) === fold(b);

/** Every source once, with the places that use it. A source stays when its last use goes, and only then can it be deleted. */
/** The documents that cite an external source, each opened at the citation. */
function CitingDocuments({ referenceId }: { referenceId: string | null }) {
  const { documents, references, openDocument } = useNotes();
  const source = references.find((r) => r.id === referenceId);
  if (!source) return null;
  const all = documents.flatMap((g) => g.documents);
  return <>{source.citedIn.map((id) => {
    const found = all.find((d) => d.id === id);
    return found ? <button type="button" key={id} className="linklike small doc-ref" title={tr('Open at the citation')} onClick={() => openDocument(id, { cite: source.refKey })}>📄 {found.title}</button> : null;
  })}</>;
}

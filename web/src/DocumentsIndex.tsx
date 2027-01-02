import { tr } from './i18n.ts';
import { useRef, useState } from 'react';
import { api } from './api.ts';
import { WAITING, save, useOutbox } from './offline/outbox.ts';
import type { DocGroup } from './types.ts';
import { Confirm, MenuButton, PlusIcon, errorText, useLocalState, type MenuItem } from './ui.tsx';
import { useNotes } from './notesContext.tsx';
import { useDragOrder } from './dragOrder.ts';
import { landing } from './landing.ts';

type Doc = DocGroup['documents'][number];
interface Removal { title: string; message: string; url: string; ids: string[]; offerFiles: boolean }

/** The left panel's Documents tab: groups of documents, arranged like the script's index. */
export function DocumentsIndex({ projectId, groups, currentId, dirty, readOnly, onGroups, onOpen, onDeleted, onChanged, onError }: {
  projectId: string; groups: DocGroup[]; currentId?: string; /** Documents with unsaved text. */ dirty: ReadonlySet<string>; readOnly: boolean; onGroups: (g: DocGroup[]) => void;
  onOpen: (id: string) => void; onDeleted: (documentIds: string[]) => void; onChanged: () => void; onError: (m: string) => void;
}) {
  const [collapsed, setCollapsed] = useLocalState<string[]>(`docs-collapsed-${projectId}`, []);
  const [editing, setEditing] = useState<string | null>(null); // a group or document id; 'new-group'; `new:<group id>`
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [withFiles, setWithFiles] = useState(false);
  const notes = useNotes();
  const waiting = useOutbox().targets;

  const reload = async () => onGroups((await api<{ groups: DocGroup[] }>('GET', `/api/projects/${projectId}/documents`)).groups);
  const run = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    try { const r = await fn(); await reload(); onChanged(); return r; } catch (e) { onError(errorText(e)); await reload().catch(() => undefined); return null; }
  };
  const expand = (id: string) => setCollapsed(collapsed.filter((x) => x !== id));
  const toggle = (id: string) => (collapsed.includes(id) ? expand(id) : setCollapsed([...collapsed, id]));
  const patchGroup = (id: string, body: object) => void run(() => api('PATCH', `/api/document-groups/${id}`, body));
  const patchDoc = (id: string, body: object) => void run(() => save('PATCH', `/api/documents/${id}`, body as Record<string, unknown>, { projectId }));
  const create = async (groupId: string, title: string) => {
    const r = await run(() => save<DocGroup>('POST', `/api/document-groups/${groupId}/documents`, { title }, { projectId }));
    if (r?.created) onOpen(r.created);
  };
  const ask = (r: Removal) => { setWithFiles(false); setRemoval(r); };
  const consequences = tr('Notes written on it are deleted; sources that point to it stay, without the document.');

  const groupMenu = (g: DocGroup, i: number): MenuItem[] => [
    { label: tr('New document'), onClick: () => { expand(g.id); setEditing(`new:${g.id}`); } },
    { label: tr('Rename'), onClick: () => setEditing(g.id) },
    'sep',
    { label: tr('Move up'), disabled: i === 0, onClick: () => patchGroup(g.id, { position: i }) },
    { label: tr('Move down'), disabled: i === groups.length - 1, onClick: () => patchGroup(g.id, { position: i + 2 }) },
    'sep',
    { label: tr('Delete'), danger: true, onClick: () => {
      const n = g.documents.length;
      if (!n) { void run(() => api('DELETE', `/api/document-groups/${g.id}`)); return; }
      ask({ title: tr('Delete group'), url: `/api/document-groups/${g.id}?contents=1`, ids: g.documents.map((d) => d.id), offerFiles: true,
        message: (n === 1 ? tr('Delete “{0}” with {1} document? This cannot be undone. Notes written on them are deleted; sources that point to them stay, without the document.', g.name, n) : tr('Delete “{0}” with {1} documents? This cannot be undone. Notes written on them are deleted; sources that point to them stay, without the document.', g.name, n)) });
    } },
  ];
  const docMenu = (g: DocGroup, d: Doc, i: number): MenuItem[] => [
    { label: tr('Rename'), onClick: () => setEditing(d.id) },
    { label: tr('Add note…'), onClick: () => notes.add({ kind: 'document', id: d.id }, tr('document “{0}”', d.title)) },
    { label: tr('Move up'), disabled: i === 0, onClick: () => patchDoc(d.id, { position: i }) },
    { label: tr('Move down'), disabled: i === g.documents.length - 1, onClick: () => patchDoc(d.id, { position: i + 2 }) },
    ...(groups.length > 1 ? [{ label: tr('Move to group'), sub: (close: () => void) => <>{groups.filter((x) => x.id !== g.id).map((x) => (
      <button key={x.id} className="menu-item" onClick={() => { close(); patchDoc(d.id, { groupId: x.id }); }}><span className="menu-check" />{x.name}</button>))}</> }] : []),
    'sep',
    { label: tr('Delete'), danger: true, onClick: () => ask({ title: tr('Delete document'), url: `/api/documents/${d.id}?`, ids: [d.id], offerFiles: true,
      message: tr('Delete “{0}”? This cannot be undone. {1}', d.title, consequences) }) },
  ];

  const { source, target, mark } = useDragOrder((d, id, side) => {
    if (d.kind === 'parent') {
      const position = side === 'into' ? null : landing(groups.map((g) => g.id), d.id, id, side);
      if (position) patchGroup(d.id, { position });
      return;
    }
    const to = groups.find((g) => (side === 'into' ? g.id === id : g.documents.some((x) => x.id === id)));
    if (!to) return;
    const position = side === 'into' ? to.documents.length + 1 : landing(to.documents.map((x) => x.id), d.id, id, side); // into a group: at its end
    if (position) patchDoc(d.id, { ...(to.documents.some((x) => x.id === d.id) ? {} : { groupId: to.id }), position });
  });

  return (
    <nav className="story-index documents-index">
      {groups.map((g, gi) => {
        const open = !collapsed.includes(g.id);
        return (
          <div key={g.id} className={'chapter' + mark(g.id)} {...target('parent', g.id)}>
            <div className="row-item chapter-row" {...source('parent', g.id, !readOnly && editing !== g.id)}
              onClick={() => editing !== g.id && toggle(g.id)}>
              <span className={'caret' + (open ? ' open' : '')} aria-hidden>
                <svg viewBox="0 0 10 10" width="10" height="10"><path d="M3 1.5L7 5L3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg></span>
              {editing === g.id ? <NameInput value={g.name} max={80} onDone={(v) => { setEditing(null); if (v && v !== g.name) patchGroup(g.id, { name: v }); }} />
                : <span className="title" onDoubleClick={() => !readOnly && setEditing(g.id)}>{g.name}</span>}
              {!readOnly && <MenuButton className="more" items={groupMenu(g, gi)} title={tr('Group options')}>⋯</MenuButton>}
            </div>
            {open && g.documents.map((d, i) => (
              <div key={d.id} className={'index-child' + mark(d.id)} {...target('child', d.id)}>
              <div title={waiting.has(d.id) ? WAITING : undefined} className={'row-item segment-row' + (d.id === currentId ? ' current' : '') + (waiting.has(d.id) ? ' waiting' : '')}
                {...source('child', d.id, !readOnly && editing !== d.id)}
                onClick={() => { if (editing !== d.id) onOpen(d.id); }}>
                <span className={'doc-bullet' + (dirty.has(d.id) ? ' unsaved' : '')}
                  {...(dirty.has(d.id) ? { role: 'img', 'aria-label': tr('Unsaved changes'), title: tr('Unsaved changes') } : { 'aria-hidden': true })} />
                {editing === d.id ? <NameInput value={d.title} max={200} onDone={(v) => { setEditing(null); if (v && v !== d.title) patchDoc(d.id, { title: v }); }} />
                  : <span className="title" title={d.title} onDoubleClick={() => !readOnly && setEditing(d.id)}>{d.title}</span>}
                {!readOnly && <MenuButton className="more" items={docMenu(g, d, i)} title={tr('Document options')}>⋯</MenuButton>}
              </div>
              </div>))}
            {open && editing === `new:${g.id}` && <div className="row-item segment-row"><NameInput value="" max={200} onDone={(v) => { setEditing(null); if (v) void create(g.id, v); }} /></div>}
            {open && !readOnly && editing !== `new:${g.id}` && <button className="add-document" onClick={() => setEditing(`new:${g.id}`)}>{tr('+ New document')}</button>}
          </div>);
      })}
      {groups.length === 0 && <p className="muted small note-empty">{tr('No groups yet.')}</p>}
      {!readOnly && (editing === 'new-group' ? (
        <div className="row-item"><NameInput value="" max={80} onDone={(v) => { setEditing(null); if (v) void run(() => api('POST', `/api/projects/${projectId}/document-groups`, { name: v })); }} /></div>
      ) : <button className="add-chapter" title={tr('Add group')} onClick={() => setEditing('new-group')}><PlusIcon /></button>)}
      {removal && <Confirm title={removal.title} message={removal.message} confirmLabel={tr('Delete')} danger onClose={() => setRemoval(null)}
        extra={removal.offerFiles ? <label className="check"><input type="checkbox" checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} />{' '}{tr('Also move uploaded files that nothing else uses to the Trash')}</label> : undefined}
        onConfirm={async () => {
          const r = removal;
          const done = await run(() => api('DELETE', `${r.url}${withFiles ? '&files=1' : ''}`));
          if (done) onDeleted(r.ids);
        }} />}
    </nav>
  );
}

function NameInput({ value, max, onDone }: { value: string; max: number; onDone: (v: string) => void }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = (keep: boolean) => { if (done.current) return; done.current = true; onDone(keep ? v.trim() : ''); };
  return <input className="title-input" autoFocus value={v} maxLength={max} placeholder={tr('Name')} onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()}
    onClick={(e) => e.stopPropagation()} onBlur={() => finish(true)}
    onKeyDown={(e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); }} />;
}

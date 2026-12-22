import { useRef, useState } from 'react';
import { api } from './api.ts';
import { WAITING, save, useOutbox } from './offline/outbox.ts';
import type { DocGroup } from './types.ts';
import { Confirm, MenuButton, PlusIcon, errorText, useLocalState, type MenuItem } from './ui.tsx';
import { useNotes } from './notesContext.tsx';

type Drag = { kind: 'group'; id: string } | { kind: 'document'; id: string } | null;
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
  const [over, setOver] = useState<string | null>(null);
  const drag = useRef<Drag>(null);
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
  const consequences = 'Notes written on it are deleted; sources that point to it stay, without the document.';

  const groupMenu = (g: DocGroup, i: number): MenuItem[] => [
    { label: 'New document', onClick: () => { expand(g.id); setEditing(`new:${g.id}`); } },
    { label: 'Rename', onClick: () => setEditing(g.id) },
    'sep',
    { label: 'Move up', disabled: i === 0, onClick: () => patchGroup(g.id, { position: i }) },
    { label: 'Move down', disabled: i === groups.length - 1, onClick: () => patchGroup(g.id, { position: i + 2 }) },
    'sep',
    { label: 'Delete', danger: true, onClick: () => {
      const n = g.documents.length;
      if (!n) { void run(() => api('DELETE', `/api/document-groups/${g.id}`)); return; }
      ask({ title: 'Delete group', url: `/api/document-groups/${g.id}?contents=1`, ids: g.documents.map((d) => d.id), offerFiles: true,
        message: `Delete “${g.name}” with ${n} document${n === 1 ? '' : 's'}? This cannot be undone. Notes written on them are deleted; sources that point to them stay, without the document.` });
    } },
  ];
  const docMenu = (g: DocGroup, d: Doc, i: number): MenuItem[] => [
    { label: 'Rename', onClick: () => setEditing(d.id) },
    { label: 'Add note…', onClick: () => notes.add({ kind: 'document', id: d.id }, `document “${d.title}”`) },
    { label: 'Move up', disabled: i === 0, onClick: () => patchDoc(d.id, { position: i }) },
    { label: 'Move down', disabled: i === g.documents.length - 1, onClick: () => patchDoc(d.id, { position: i + 2 }) },
    ...(groups.length > 1 ? [{ label: 'Move to group', sub: (close: () => void) => <>{groups.filter((x) => x.id !== g.id).map((x) => (
      <button key={x.id} className="menu-item" onClick={() => { close(); patchDoc(d.id, { groupId: x.id }); }}><span className="menu-check" />{x.name}</button>))}</> }] : []),
    'sep',
    { label: 'Delete', danger: true, onClick: () => ask({ title: 'Delete document', url: `/api/documents/${d.id}?`, ids: [d.id], offerFiles: true,
      message: `Delete “${d.title}”? This cannot be undone. ${consequences}` }) },
  ];

  const drop = (g: DocGroup, position?: number) => {
    const d = drag.current; drag.current = null; setOver(null);
    if (!d) return;
    if (d.kind === 'group') { if (d.id !== g.id) patchGroup(d.id, { position: groups.indexOf(g) + 1 }); return; }
    const inGroup = g.documents.some((x) => x.id === d.id);
    if (position === undefined && inGroup) return;
    patchDoc(d.id, { ...(inGroup ? {} : { groupId: g.id }), ...(position === undefined ? {} : { position }) });
  };

  return (
    <nav className="story-index documents-index">
      {groups.map((g, gi) => {
        const open = !collapsed.includes(g.id);
        return (
          <div key={g.id} className="chapter">
            <div className={'row-item chapter-row' + (over === g.id ? ' over' : '')} draggable={!readOnly && editing !== g.id}
              onDragStart={() => { drag.current = { kind: 'group', id: g.id }; }}
              onDragOver={(e) => { if (drag.current) { e.preventDefault(); setOver(g.id); } }} onDragLeave={() => setOver(null)}
              onDrop={() => drop(g)} onClick={() => editing !== g.id && toggle(g.id)}>
              <span className={'caret' + (open ? ' open' : '')} aria-hidden>
                <svg viewBox="0 0 10 10" width="10" height="10"><path d="M3 1.5L7 5L3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg></span>
              {editing === g.id ? <NameInput value={g.name} max={80} onDone={(v) => { setEditing(null); if (v && v !== g.name) patchGroup(g.id, { name: v }); }} />
                : <span className="title" onDoubleClick={() => !readOnly && setEditing(g.id)}>{g.name}</span>}
              {!readOnly && <MenuButton className="more" items={groupMenu(g, gi)} title="Group options">⋯</MenuButton>}
            </div>
            {open && g.documents.map((d, i) => (
              <div key={d.id} title={waiting.has(d.id) ? WAITING : undefined} className={'row-item segment-row' + (d.id === currentId ? ' current' : '') + (over === d.id ? ' over' : '') + (waiting.has(d.id) ? ' waiting' : '')}
                draggable={!readOnly && editing !== d.id}
                onDragStart={(e) => { e.stopPropagation(); drag.current = { kind: 'document', id: d.id }; }}
                onDragOver={(e) => { if (drag.current?.kind === 'document') { e.preventDefault(); e.stopPropagation(); setOver(d.id); } }}
                onDragLeave={() => setOver(null)}
                onDrop={(e) => { e.stopPropagation(); if (drag.current?.id !== d.id) drop(g, i + 1); }}
                onClick={() => { if (editing !== d.id) onOpen(d.id); }}>
                <span className={'doc-bullet' + (dirty.has(d.id) ? ' unsaved' : '')}
                  {...(dirty.has(d.id) ? { role: 'img', 'aria-label': 'Unsaved changes', title: 'Unsaved changes' } : { 'aria-hidden': true })} />
                {editing === d.id ? <NameInput value={d.title} max={200} onDone={(v) => { setEditing(null); if (v && v !== d.title) patchDoc(d.id, { title: v }); }} />
                  : <span className="title" title={d.title} onDoubleClick={() => !readOnly && setEditing(d.id)}>{d.title}</span>}
                {!readOnly && <MenuButton className="more" items={docMenu(g, d, i)} title="Document options">⋯</MenuButton>}
              </div>))}
            {open && editing === `new:${g.id}` && <div className="row-item segment-row"><NameInput value="" max={200} onDone={(v) => { setEditing(null); if (v) void create(g.id, v); }} /></div>}
            {open && !readOnly && editing !== `new:${g.id}` && <button className="add-document" onClick={() => setEditing(`new:${g.id}`)}>+ New document</button>}
          </div>);
      })}
      {groups.length === 0 && <p className="muted small note-empty">No groups yet.</p>}
      {!readOnly && (editing === 'new-group' ? (
        <div className="row-item"><NameInput value="" max={80} onDone={(v) => { setEditing(null); if (v) void run(() => api('POST', `/api/projects/${projectId}/document-groups`, { name: v })); }} /></div>
      ) : <button className="add-chapter" title="Add group" onClick={() => setEditing('new-group')}><PlusIcon /></button>)}
      {removal && <Confirm title={removal.title} message={removal.message} confirmLabel="Delete" danger onClose={() => setRemoval(null)}
        extra={removal.offerFiles ? <label className="check"><input type="checkbox" checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} /> Also move uploaded files that nothing else uses to the Trash</label> : undefined}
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
  return <input className="title-input" autoFocus value={v} maxLength={max} placeholder="Name" onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()}
    onClick={(e) => e.stopPropagation()} onBlur={() => finish(true)}
    onKeyDown={(e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); }} />;
}

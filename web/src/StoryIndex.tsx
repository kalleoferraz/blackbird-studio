import { Fragment, useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { WAITING, save, useOutbox } from './offline/outbox.ts';
import { editionParam } from './edition.ts';
import type { Story, StoryChapter, StoryScene, StorySegment } from './types.ts';
import { Confirm, MenuButton, PlusIcon, errorText, useLocalState, type MenuItem } from './ui.tsx';
import { plainIndex } from './format.ts';
import { useNotes } from './notesContext.tsx';


type Drag = { kind: 'chapter'; id: string } | { kind: 'segment'; id: string } | null;

const Arrow = () => <svg viewBox="0 0 10 10" width="10" height="10"><path d="M3 1.5L7 5L3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;

export function StoryIndex({ projectId, story, currentSegmentId, currentSceneId, scenesOf, readOnly, onStory, onOpenSegment, onOpenScene, onPick, onError, onChanged }: {
  projectId: string; story: Story; currentSegmentId?: string; readOnly: boolean;
  onStory: (s: Story) => void; onOpenSegment: (id: string) => void; onError: (m: string) => void; onChanged: () => void;
  currentSceneId?: string | null; scenesOf: (s: StorySegment) => StoryScene[]; onOpenScene: (segmentId: string, sceneId: string) => void;
  /** The reader clicked a segment row (not a segment made or opened by a menu action). */
  onPick?: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useLocalState<string[]>(`story-collapsed-${projectId}`, []);
  // The segments whose scenes are listed: closed until opened, unlike the chapters.
  const [opened, setOpened] = useLocalState<string[]>(`story-scenes-${projectId}`, []);
  const [editing, setEditing] = useState<string | null>(null); // chapter or segment id; 'new-chapter' for the new row
  const [confirm, setConfirm] = useState<null | { title: string; message: string; run: () => Promise<void> }>(null);
  const drag = useRef<Drag>(null);
  const notes = useNotes();
  const waiting = useOutbox().targets;
  const [over, setOver] = useState<string | null>(null);

  /** A change to the story: it works offline too (it waits, and is sent when the connection is back). */
  const write = (method: string, url: string, body?: Record<string, unknown>) => save<Story>(method, url, body, { projectId });
  const run = async (fn: () => Promise<Story>) => {
    try { const s = await fn(); onStory(s); onChanged(); return s; } catch (e) { onError(errorText(e)); return null; }
  };
  const toggle = (id: string) => setCollapsed(collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id]);

  const chapterMenu = (c: StoryChapter, i: number): MenuItem[] => [
    { label: 'Rename', onClick: () => setEditing(c.id) },
    ...(story.sourceEditionId ? [{ label: 'Link to original', sub: (close: () => void) => <LinkChoices kind="chapters" id={c.id} onDone={async () => { close(); await run(() => api<Story>('GET', `/api/projects/${projectId}/story${editionParam(projectId)}`)); }} /> } as MenuItem] : []),
    { label: 'Add segment', onClick: async () => {
      const s = await run(() => write('POST', `/api/chapters/${c.id}/segments`, { title: 'New segment' }));
      if (s?.created) { setCollapsed(collapsed.filter((x) => x !== c.id)); setEditing(s.created); onOpenSegment(s.created); } } },
    { label: 'Add note…', onClick: () => notes.add({ kind: 'chapter', id: c.id }, `chapter “${c.title}”`) },
    { label: c.introductory ? 'Make a numbered chapter' : 'Mark as introductory', onClick: () => void run(() => write('PATCH', `/api/chapters/${c.id}`, { introductory: !c.introductory })) },
    'sep',
    { label: 'Move up', disabled: i === 0 || story.chapters[i - 1]!.introductory !== c.introductory, onClick: () => void run(() => write('POST', `/api/chapters/${c.id}/move`, { position: c.position - 1 })) },
    { label: 'Move down', disabled: i === story.chapters.length - 1 || story.chapters[i + 1]!.introductory !== c.introductory, onClick: () => void run(() => write('POST', `/api/chapters/${c.id}/move`, { position: c.position + 1 })) },
    'sep',
    { label: 'Delete', danger: true, onClick: () => {
      const cues = c.segments.reduce((n, s) => n + s.cueCount, 0);
      setConfirm({ title: 'Delete chapter', message: `Delete "${c.title}" with ${c.segments.length} segment${c.segments.length === 1 ? '' : 's'} and ${cues} cue${cues === 1 ? '' : 's'}?`,
        run: async () => { const s = await run(() => write('DELETE', `/api/chapters/${c.id}`));
          if (s && c.segments.some((x) => x.id === currentSegmentId)) { const first = s.chapters.flatMap((x) => x.segments)[0]; if (first) onOpenSegment(first.id); } } });
    } },
  ];

  const onDropChapter = (target: StoryChapter) => {
    const d = drag.current; drag.current = null; setOver(null);
    if (!d) return;
    if (d.kind === 'chapter' && d.id !== target.id) void run(() => write('POST', `/api/chapters/${d.id}/move`, { position: target.position }));
    if (d.kind === 'segment') void run(() => write('POST', `/api/segments/${d.id}/move`, { chapterId: target.id, position: 1000 }));
  };

  return (
    <nav className="story-index">
      {story.chapters.map((c, ci) => {
        const open = !collapsed.includes(c.id);
        return (
          <div key={c.id} className="chapter">
            <div className={'row-item chapter-row' + (over === c.id ? ' over' : '') + (c.toTranslate ? ' to-translate' : '') + (waiting.has(c.id) ? ' waiting' : '')} title={waiting.has(c.id) ? WAITING : c.toTranslate ? `${c.toTranslate} cue${c.toTranslate === 1 ? '' : 's'} to translate` : undefined} draggable={!readOnly && editing !== c.id}
              onDragStart={() => { drag.current = { kind: 'chapter', id: c.id }; }}
              onDragOver={(e) => { if (drag.current) { e.preventDefault(); setOver(c.id); } }} onDragLeave={() => setOver(null)}
              onDrop={() => onDropChapter(c)} onClick={() => editing !== c.id && toggle(c.id)}>
              <span className={'caret' + (open ? ' open' : '')} aria-hidden><Arrow /></span>
              <span className="idx">{plainIndex(c.index)}</span>
              {editing === c.id ? (
                <TitleInput value={c.title} onDone={(v) => { setEditing(null); if (v && v !== c.title) void run(() => write('PATCH', `/api/chapters/${c.id}`, { title: v })); }} />
              ) : <span className="title" onDoubleClick={() => !readOnly && setEditing(c.id)}>{c.title}</span>}
              {!readOnly && <MenuButton className="more" items={chapterMenu(c, ci)} title="Chapter options">⋯</MenuButton>}
            </div>
            {open && c.segments.map((s, si) => { const scenes = scenesOf(s), shown = opened.includes(s.id); return (
              <Fragment key={s.id}>
              <div title={waiting.has(s.id) ? WAITING : s.toTranslate ? `${s.toTranslate} cue${s.toTranslate === 1 ? '' : 's'} to translate` : undefined} className={'row-item segment-row' + (s.id === currentSegmentId ? ' current' : '') + (over === s.id ? ' over' : '') + (s.toTranslate ? ' to-translate' : '') + (waiting.has(s.id) ? ' waiting' : '')}
                draggable={!readOnly && editing !== s.id}
                onDragStart={(e) => { e.stopPropagation(); drag.current = { kind: 'segment', id: s.id }; }}
                onDragOver={(e) => { if (drag.current?.kind === 'segment') { e.preventDefault(); e.stopPropagation(); setOver(s.id); } }}
                onDragLeave={() => setOver(null)}
                onDrop={(e) => { e.stopPropagation(); const d = drag.current; drag.current = null; setOver(null);
                  if (d?.kind === 'segment' && d.id !== s.id) void run(() => write('POST', `/api/segments/${d.id}/move`, { chapterId: c.id, position: s.position })); }}
                onClick={() => { if (editing !== s.id) { onOpenSegment(s.id); onPick?.(s.id); } }}>
                {scenes.length > 0 && <button type="button" className="seg-open" aria-expanded={shown} aria-label={`${shown ? 'Hide' : 'Show'} the scenes of ${s.title}`} title={shown ? 'Hide the scenes' : 'Show the scenes'}
                  onClick={(e) => { e.stopPropagation(); setOpened(shown ? opened.filter((x) => x !== s.id) : [...opened, s.id]); }}><span className={'caret' + (shown ? ' open' : '')} aria-hidden><Arrow /></span></button>}
                <span className="idx seg-idx">{plainIndex(c.index)}.{s.position}</span>
                {editing === s.id ? (
                  <TitleInput value={s.title} onDone={(v) => { setEditing(null); if (v && v !== s.title) void run(() => write('PATCH', `/api/segments/${s.id}`, { title: v })); }} />
                ) : <span className="title" onDoubleClick={() => !readOnly && setEditing(s.id)}>{s.title}</span>}
                {!readOnly && <MenuButton className="more" title="Segment options" items={[
                  { label: 'Rename', onClick: () => setEditing(s.id) },
                  ...(c.sourceId ? [{ label: 'Link to original', sub: (close: () => void) => <LinkChoices kind="segments" id={s.id} onDone={async () => { close(); await run(() => api<Story>('GET', `/api/projects/${projectId}/story${editionParam(projectId)}`)); }} /> } as MenuItem] : []),
                  { label: 'Add note…', onClick: () => notes.add({ kind: 'segment', id: s.id }, `segment “${s.title}”`) },
                  { label: 'Move up', disabled: si === 0, onClick: () => void run(() => write('POST', `/api/segments/${s.id}/move`, { chapterId: c.id, position: s.position - 1 })) },
                  { label: 'Move down', disabled: si === c.segments.length - 1, onClick: () => void run(() => write('POST', `/api/segments/${s.id}/move`, { chapterId: c.id, position: s.position + 1 })) },
                  'sep',
                  { label: 'Delete', danger: true, onClick: () => setConfirm({
                    title: 'Delete segment', message: `Delete "${s.title}" with ${s.cueCount} cue${s.cueCount === 1 ? '' : 's'}?`,
                    run: async () => { const st = await run(() => write('DELETE', `/api/segments/${s.id}`));
                      if (st && s.id === currentSegmentId) { const next = st.chapters.flatMap((x) => x.segments)[0]; if (next) onOpenSegment(next.id); } } }) },
                ]}>⋯</MenuButton>}
              </div>
              {shown && scenes.map((sc) => (
                <div key={sc.id} className={'row-item segment-row scene-row' + (sc.id === currentSceneId ? ' on' : '') + (sc.hidden ? ' off' : '')} title={sc.hidden ? 'Hidden: not played' : undefined} onClick={() => onOpenScene(s.id, sc.id)}>
                  {/* As wide as the segment's number, so that the scenes begin where its title does. */}
                  <span className="idx seg-idx" aria-hidden>{plainIndex(c.index)}.{s.position}</span>
                  <span className="title">{sc.label?.trim() || `Scene ${sc.position}`}</span>
                </div>))}
              </Fragment>); })}
          </div>);
      })}
      {!readOnly && (editing === 'new-chapter' ? (
        <div className="row-item"><TitleInput value="" onDone={(v) => { setEditing(null); if (v) void run(() => write('POST', `/api/projects/${projectId}/chapters${editionParam(projectId)}`, { title: v })); }} /></div>
      ) : <button className="add-chapter" title="Add chapter" onClick={() => setEditing('new-chapter')}><PlusIcon /></button>)}
      {confirm && <Confirm title={confirm.title} message={confirm.message} confirmLabel="Delete" danger onConfirm={confirm.run} onClose={() => setConfirm(null)} />}
    </nav>
  );
}

function TitleInput({ value, onDone }: { value: string; onDone: (v: string) => void }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = (keep: boolean) => { if (done.current) return; done.current = true; onDone(keep ? v.trim() : ''); };
  return <input className="title-input" autoFocus value={v} placeholder="Title" onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()}
    onClick={(e) => e.stopPropagation()} onBlur={() => finish(true)}
    onKeyDown={(e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); }} />;
}

/** The "Link to original" submenu: Unlink first, then the source's chapters or segments (those already linked disabled). */
function LinkChoices({ kind, id, onDone }: { kind: 'chapters' | 'segments'; id: string; onDone: () => Promise<void> }) {
  const [o, setO] = useState<{ linked: string | null; options: { id: string; label: string; taken: boolean }[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { void api<NonNullable<typeof o>>('GET', `/api/${kind}/${id}/link-options`).then(setO).catch((e) => setError(errorText(e))); }, [kind, id]);
  const link = async (sourceId: string | null) => {
    try { await api('POST', `/api/${kind}/${id}/link`, { sourceId }); await onDone(); } catch (e) { setError(errorText(e)); }
  };
  if (error) return <div className="menu-label">{error}</div>;
  if (!o) return <div className="menu-label">Loading…</div>;
  return (
    <div className="link-choices">
      <button type="button" className="menu-item" disabled={!o.linked} onClick={() => void link(null)}>Unlink</button>
      <div className="menu-sep" />
      {o.options.length === 0 && <div className="menu-label">Nothing to link to</div>}
      {o.options.map((x) => (
        <button type="button" key={x.id} className={'menu-item' + (o.linked === x.id ? ' checked' : '')} disabled={x.taken || o.linked === x.id}
          title={x.taken ? 'Already linked to another one' : undefined} onClick={() => void link(x.id)}>{o.linked === x.id ? '✓ ' : ''}{x.label}</button>))}
    </div>
  );
}

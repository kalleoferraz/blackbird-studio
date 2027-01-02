import { sceneTitle, tr } from './i18n.ts';
import { Spinner } from './Spinner.tsx';
import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { WAITING, save, useOutbox } from './offline/outbox.ts';
import { editionParam } from './edition.ts';
import type { Story, StoryChapter, StoryScene, StorySegment } from './types.ts';
import type { ImportItems } from './ImportScene.tsx';
import { ImportIcon } from './icons.tsx';
import { exportMenu } from './SceneExport.tsx';
import type { ExportFormat } from './sceneExport.ts';
import type { ExportScope } from './scriptExport.ts';
import { Confirm, MenuButton, PlusIcon, errorText, useLocalState, type MenuItem } from './ui.tsx';
import { plainIndex } from './format.ts';
import { useNotes } from './notesContext.tsx';
import { useDragOrder } from './dragOrder.ts';
import { landing } from './landing.ts';

const Arrow = () => <svg viewBox="0 0 10 10" width="10" height="10"><path d="M3 1.5L7 5L3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;

export function StoryIndex({ projectId, story, currentSegmentId, currentSceneId, scenesOf, readOnly, importItems, onExport, reveal, onRevealed, onStory, onOpenSegment, onOpenScene, onPick, onError, onChanged }: {
  projectId: string; story: Story; currentSegmentId?: string; readOnly: boolean;
  onStory: (s: Story) => void; onOpenSegment: (id: string) => void; onError: (m: string) => void; onChanged: () => void;
  currentSceneId?: string | null; scenesOf: (s: StorySegment) => StoryScene[]; onOpenScene: (segmentId: string, sceneId: string) => void;
  importItems: ImportItems;
  onExport: (scope: ExportScope, format: ExportFormat) => void;
  /** A segment to open here with its scenes, once (a scene was imported into it). */
  reveal: string | null; onRevealed: () => void;
  /** The reader clicked a segment row (not a segment made or opened by a menu action). */
  onPick?: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useLocalState<string[]>(`story-collapsed-${projectId}`, []);
  // The segments whose scenes are listed: closed until opened, unlike the chapters.
  const [opened, setOpened] = useLocalState<string[]>(`story-scenes-${projectId}`, []);
  const [editing, setEditing] = useState<string | null>(null); // chapter or segment id; 'new-chapter' for the new row
  const [confirm, setConfirm] = useState<null | { title: string; message: string; run: () => Promise<void> }>(null);
  const notes = useNotes();
  const waiting = useOutbox().targets;

  useEffect(() => {
    if (!reveal) return;
    setCollapsed(collapsed.filter((x) => !story.chapters.some((c) => c.id === x && c.segments.some((sg) => sg.id === reveal))));
    if (!opened.includes(reveal)) setOpened([...opened, reveal]);
    onRevealed();
  }, [reveal]); // eslint-disable-line react-hooks/exhaustive-deps

  /** A change to the story: it works offline too (it waits, and is sent when the connection is back). */
  const write = (method: string, url: string, body?: Record<string, unknown>) => save<Story>(method, url, body, { projectId });
  const run = async (fn: () => Promise<Story>) => {
    try { const s = await fn(); onStory(s); onChanged(); return s; } catch (e) { onError(errorText(e)); return null; }
  };
  const toggle = (id: string) => setCollapsed(collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id]);

  const chapterMenu = (c: StoryChapter, i: number): MenuItem[] => [
    { label: tr('Rename'), onClick: () => setEditing(c.id) },
    { label: tr('Add segment'), onClick: async () => {
      const s = await run(() => write('POST', `/api/chapters/${c.id}/segments`, { title: tr('New segment') }));
      if (s?.created) { setCollapsed(collapsed.filter((x) => x !== c.id)); setEditing(s.created); onOpenSegment(s.created); } } },
    { label: tr('Add note…'), onClick: () => notes.add({ kind: 'chapter', id: c.id }, tr('chapter “{0}”', c.title)) },
    { label: c.appendix ? tr('Make a numbered chapter') : tr('Make an appendix'), onClick: () => void run(() => write('PATCH', `/api/chapters/${c.id}`, { appendix: !c.appendix })) },
    ...(story.sourceEditionId ? [{ label: tr('Link to original'), sub: (close: () => void) => <LinkChoices kind="chapters" id={c.id} onDone={async () => { close(); await run(() => api<Story>('GET', `/api/projects/${projectId}/story${editionParam(projectId)}`)); }} /> } as MenuItem] : []),
    'sep',
    { label: tr('Move up'), disabled: i === 0, onClick: () => void run(() => write('POST', `/api/chapters/${c.id}/move`, { position: c.position - 1 })) },
    { label: tr('Move down'), disabled: i === story.chapters.length - 1, onClick: () => void run(() => write('POST', `/api/chapters/${c.id}/move`, { position: c.position + 1 })) },
    'sep',
    exportMenu((format) => onExport({ kind: 'chapter', id: c.id }, format)),
    'sep',
    { label: tr('Delete'), danger: true, onClick: () => {
      const cues = c.segments.reduce((n, s) => n + s.cueCount, 0);
      setConfirm({ title: tr('Delete chapter'), message: (c.segments.length === 1 ? (cues === 1 ? tr('Delete "{0}" with {1} segment and {2} cue?', c.title, c.segments.length, cues) : tr('Delete "{0}" with {1} segment and {2} cues?', c.title, c.segments.length, cues)) : (cues === 1 ? tr('Delete "{0}" with {1} segments and {2} cue?', c.title, c.segments.length, cues) : tr('Delete "{0}" with {1} segments and {2} cues?', c.title, c.segments.length, cues))),
        run: async () => { const s = await run(() => write('DELETE', `/api/chapters/${c.id}`));
          if (s && c.segments.some((x) => x.id === currentSegmentId)) { const first = s.chapters.flatMap((x) => x.segments)[0]; if (first) onOpenSegment(first.id); } } });
    } },
  ];

  const { source, target, mark } = useDragOrder((d, id, side) => {
    if (d.kind === 'parent') {
      const position = side === 'into' ? null : landing(story.chapters.map((c) => c.id), d.id, id, side);
      if (position) void run(() => write('POST', `/api/chapters/${d.id}/move`, { position }));
      return;
    }
    const to = story.chapters.find((c) => (side === 'into' ? c.id === id : c.segments.some((s) => s.id === id)));
    const position = side === 'into' ? 1000 : to ? landing(to.segments.map((s) => s.id), d.id, id, side) : null; // into a chapter: at its end
    if (to && position) void run(() => write('POST', `/api/segments/${d.id}/move`, { chapterId: to.id, position }));
  });

  return (
    <nav className="story-index">
      {story.chapters.map((c, ci) => {
        const open = !collapsed.includes(c.id);
        return (
          <div key={c.id} className={'chapter' + mark(c.id)} {...target('parent', c.id)}>
            <div className={'row-item chapter-row' + (c.toTranslate ? ' to-translate' : '') + (waiting.has(c.id) ? ' waiting' : '')} title={waiting.has(c.id) ? WAITING : c.toTranslate ? (c.toTranslate === 1 ? tr('{0} cue to translate', c.toTranslate) : tr('{0} cues to translate', c.toTranslate)) : undefined} {...source('parent', c.id, !readOnly && editing !== c.id)}
              onClick={() => editing !== c.id && toggle(c.id)}>
              <span className={'caret' + (open ? ' open' : '')} aria-hidden><Arrow /></span>
              <span className="idx">{plainIndex(c.index)}</span>
              {editing === c.id ? (
                <TitleInput value={c.title} onDone={(v) => { setEditing(null); if (v && v !== c.title) void run(() => write('PATCH', `/api/chapters/${c.id}`, { title: v })); }} />
              ) : <span className="title" onDoubleClick={() => !readOnly && setEditing(c.id)}>{c.title}</span>}
              {!readOnly && <MenuButton className="more" items={chapterMenu(c, ci)} title={tr('Chapter options')}>⋯</MenuButton>}
            </div>
            {open && c.segments.map((s, si) => { const scenes = scenesOf(s), shown = opened.includes(s.id); return (
              <div key={s.id} className={'index-child' + mark(s.id)} {...target('child', s.id)}>
              <div title={waiting.has(s.id) ? WAITING : s.toTranslate ? (s.toTranslate === 1 ? tr('{0} cue to translate', s.toTranslate) : tr('{0} cues to translate', s.toTranslate)) : undefined} className={'row-item segment-row' + (s.id === currentSegmentId ? ' current' : '') + (s.toTranslate ? ' to-translate' : '') + (waiting.has(s.id) ? ' waiting' : '')}
                {...source('child', s.id, !readOnly && editing !== s.id)}
                onClick={() => { if (editing !== s.id) { onOpenSegment(s.id); onPick?.(s.id); } }}>
                {scenes.length > 0 && <button type="button" className="seg-open" aria-expanded={shown} aria-label={tr('{0} the scenes of {1}', shown ? tr('Hide') : tr('Show'), s.title)} title={shown ? tr('Hide the scenes') : tr('Show the scenes')}
                  onClick={(e) => { e.stopPropagation(); setOpened(shown ? opened.filter((x) => x !== s.id) : [...opened, s.id]); }}><span className={'caret' + (shown ? ' open' : '')} aria-hidden><Arrow /></span></button>}
                <span className="idx seg-idx">{plainIndex(c.index)}.{s.position}</span>
                {editing === s.id ? (
                  <TitleInput value={s.title} onDone={(v) => { setEditing(null); if (v && v !== s.title) void run(() => write('PATCH', `/api/segments/${s.id}`, { title: v })); }} />
                ) : <span className="title" onDoubleClick={() => !readOnly && setEditing(s.id)}>{s.title}</span>}
                {!readOnly && <MenuButton className="more" title={tr('Segment options')} items={[
                  { label: tr('Rename'), onClick: () => setEditing(s.id) },
                  { label: tr('Add note…'), onClick: () => notes.add({ kind: 'segment', id: s.id }, tr('segment “{0}”', s.title)) },
                  { label: tr('Move up'), disabled: si === 0, onClick: () => void run(() => write('POST', `/api/segments/${s.id}/move`, { chapterId: c.id, position: s.position - 1 })) },
                  { label: tr('Move down'), disabled: si === c.segments.length - 1, onClick: () => void run(() => write('POST', `/api/segments/${s.id}/move`, { chapterId: c.id, position: s.position + 1 })) },
                  ...(c.sourceId ? [{ label: tr('Link to original'), sub: (close: () => void) => <LinkChoices kind="segments" id={s.id} onDone={async () => { close(); await run(() => api<Story>('GET', `/api/projects/${projectId}/story${editionParam(projectId)}`)); }} /> } as MenuItem] : []),
                  'sep',
                  { label: tr('Import scene'), icon: <ImportIcon />, sub: (close: () => void) => importItems(s, 'end').map((it) => (
                    <button key={it.label} type="button" className="menu-item" disabled={it.disabled} onClick={() => { close(); it.onClick(); }}>{it.label}{it.hint && <span className="menu-hint">{it.hint}</span>}</button>)) },
                  exportMenu((format) => onExport({ kind: 'segment', id: s.id }, format)),
                  'sep',
                  { label: tr('Delete'), danger: true, onClick: () => setConfirm({
                    title: tr('Delete segment'), message: (s.cueCount === 1 ? tr('Delete "{0}" with {1} cue?', s.title, s.cueCount) : tr('Delete "{0}" with {1} cues?', s.title, s.cueCount)),
                    run: async () => { const st = await run(() => write('DELETE', `/api/segments/${s.id}`));
                      if (st && s.id === currentSegmentId) { const next = st.chapters.flatMap((x) => x.segments)[0]; if (next) onOpenSegment(next.id); } } }) },
                ]}>⋯</MenuButton>}
              </div>
              {shown && scenes.map((sc) => (
                <div key={sc.id} className={'row-item segment-row scene-row' + (sc.id === currentSceneId ? ' on' : '') + (sc.hidden ? ' off' : '')} title={sc.hidden ? tr('Hidden: not played') : undefined} onClick={() => onOpenScene(s.id, sc.id)}>
                  {/* As wide as the segment's number, so that the scenes begin where its title does. */}
                  <span className="idx seg-idx" aria-hidden>{plainIndex(c.index)}.{s.position}</span>
                  <span className="title">{sceneTitle(sc.label, sc.position)}</span>
                </div>))}
              </div>); })}
          </div>);
      })}
      {!readOnly && (editing === 'new-chapter' ? (
        <div className="row-item"><TitleInput value="" onDone={(v) => { setEditing(null); if (v) void run(() => write('POST', `/api/projects/${projectId}/chapters${editionParam(projectId)}`, { title: v })); }} /></div>
      ) : <button className="add-chapter" title={tr('Add chapter')} onClick={() => setEditing('new-chapter')}><PlusIcon /></button>)}
      {confirm && <Confirm title={confirm.title} message={confirm.message} confirmLabel={tr('Delete')} danger onConfirm={confirm.run} onClose={() => setConfirm(null)} />}
    </nav>
  );
}

function TitleInput({ value, onDone }: { value: string; onDone: (v: string) => void }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = (keep: boolean) => { if (done.current) return; done.current = true; onDone(keep ? v.trim() : ''); };
  return <input className="title-input" autoFocus value={v} placeholder={tr('Title')} onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()}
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
  if (!o) return <Spinner size="small" />;
  return (
    <div className="link-choices">
      <button type="button" className="menu-item" disabled={!o.linked} onClick={() => void link(null)}>{tr('Unlink')}</button>
      <div className="menu-sep" />
      {o.options.length === 0 && <div className="menu-label">{tr('Nothing to link to')}</div>}
      {o.options.map((x) => (
        <button type="button" key={x.id} className={'menu-item' + (o.linked === x.id ? ' checked' : '')} disabled={x.taken || o.linked === x.id}
          title={x.taken ? tr('Already linked to another one') : undefined} onClick={() => void link(x.id)}>{o.linked === x.id ? '✓ ' : ''}{x.label}</button>))}
    </div>
  );
}

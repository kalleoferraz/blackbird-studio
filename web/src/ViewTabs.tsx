import './tabs.css';
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent } from 'react';
import { Menu, type MenuItem } from './ui.tsx';
import { PathBar } from './NavBar.tsx';
import { scriptPathCandidates, where } from './nav.ts';
import { plainIndex } from './format.ts';
import type { PlaybackStore } from './playback.ts';
import { ColumnsIcon, PageIcon, QuillIcon } from './icons.tsx';
import { canAddScript, canClose, canMove, canSplitFrom, groupsOf, MAX_GROUPS, type ScriptTab, type ViewTab, type Views } from './tabs.ts';
import type { DocGroup, Story } from './types.ts';

/** What a drag of a tab carries; nothing else takes it. */
const DRAG = 'application/x-view-tab';

/**
 * The header of the centre: a tab for each open view, in one group or, while split, a group above each column; at the
 * end a button for another view of the script and one to split.
 */
export function ViewTabs({ views, groups, style, visible, story, documents, dirty, storeOf, split, onMove, onPick, onClose, onAdd }: {
  views: Views; story: Story; documents: DocGroup[]; dirty: ReadonlySet<string>; storeOf: (t: ScriptTab) => PlaybackStore;
  /** The groups as shown, and their columns. */
  groups: ViewTab[][]; style?: CSSProperties;
  /** The views on screen. */
  visible: ReadonlySet<string>;
  /** Splitting, and how many columns there is room for; absent where there is never room. */
  split?: { room: number; onSplit: (id: string) => void; onJoin: () => void };
  /** A tab dragged into a group, before another tab or to the end; absent where tabs stay put. */
  onMove?: (id: string, group: number, before: string | null) => void;
  onPick: (t: ViewTab) => void; onClose: (t: ViewTab) => void; onAdd: () => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => { bar.current?.querySelectorAll('.vt.on').forEach((el) => el.scrollIntoView({ block: 'nearest', inline: 'nearest' })); }, [views.active, views.tabs.length, groups.length]);
  const dragged = useRef<string | null>(null);
  const [drop, setDrop] = useState<{ group: number; before: string | null } | null>(null);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const docs = documents.flatMap((g) => g.documents);
  const titleOf = (t: ViewTab & { kind: 'doc' }) => docs.find((d) => d.id === t.docId)?.title ?? 'Document';
  const addable = canAddScript(views);
  const addTitle = addable ? 'Another view of the script' : 'Two views of the script are open';
  const split_ = groups.length > 1;
  const endDrag = () => { dragged.current = null; setDrop(null); };
  // Where a tab held over a group would land: before the tab whose left half it is on, or after it, or at the end.
  const target = (e: DragEvent, group: number) => {
    const id = dragged.current;
    if (!onMove || !id || !e.dataTransfer.types.includes(DRAG) || !canMove(views, id, group)) return null;
    const over = (e.target as HTMLElement).closest<HTMLElement>('.vt');
    let before: string | null = null;
    if (over) {
      const box = over.getBoundingClientRect(), tabs = groups[group]!;
      const i = tabs.findIndex((t) => t.id === over.dataset.tab) + (e.clientX > box.left + box.width / 2 ? 1 : 0);
      before = tabs[i]?.id ?? null;
    }
    return { group, before };
  };

  const splitItems = (): MenuItem[] => {
    const real = groupsOf(views);
    const fits = real.length < (split?.room ?? 0);
    const note = real.length >= MAX_GROUPS ? 'Three groups at most' : !fits ? 'Not enough room (a folded panel gives more)' : '';
    return [
      { heading: 'Split from:' },
      ...real.flatMap((tabs, g): MenuItem[] => [
        ...(g ? ['sep' as const] : []),
        ...tabs.map((t): MenuItem => ({
          label: t.kind === 'doc' ? titleOf(t) : scriptName(t, story), icon: t.kind === 'doc' ? <PageIcon /> : <QuillIcon />,
          disabled: !fits || !canSplitFrom(views, t.id), onClick: () => split!.onSplit(t.id),
        })),
      ]),
      ...(note ? [{ heading: note }] : []),
      ...(real.length > 1 ? ['sep' as const, { label: 'Join all', onClick: split!.onJoin }] : []),
    ];
  };
  const splitTitle = views.tabs.length < 2 ? 'Split: open a document or a second script view'
    : groupsOf(views).length > groups.length ? 'Split (not enough room to show it: a folded panel gives more)' : 'Split';

  return (
    <div className={'viewtabs' + (split_ ? ' split' : '')} style={style} ref={bar}>
      {groups.map((tabs, g) => (
        <div className="vt-group" key={g} data-group={g}
          onDragOver={(e) => { const to = target(e, g); if (to) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } if (to?.group !== drop?.group || to?.before !== drop?.before) setDrop(to); }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null); }}
          onDrop={(e) => { const to = target(e, g), id = dragged.current; endDrag(); if (to && id) { e.preventDefault(); onMove!(id, to.group, to.before); } }}>
          <div className={'vt-list' + (drop?.group === g && drop.before === null ? ' drop-end' : '')} role="tablist" aria-label={split_ ? `Open views, group ${g + 1}` : 'Open views'}>
            {tabs.map((t) => {
              const on = visible.has(t.id);
              const title = t.kind === 'doc' ? titleOf(t) : '';
              return (
                <div key={t.id} data-tab={t.id} data-view={t.kind}
                  className={'vt' + (on ? ' on' : '') + (t.id === views.active ? ' focus' : '') + (split_ && t.id === views.lastScript ? ' current' : '') + (drop?.before === t.id ? ' drop-before' : '')}
                  draggable={!!onMove} onDragStart={(e) => { dragged.current = t.id; e.dataTransfer.setData(DRAG, t.id); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={endDrag}
                  onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }} onAuxClick={(e) => { if (e.button === 1 && canClose(views, t)) onClose(t); }}>
                  <button type="button" role="tab" aria-selected={on} className="vt-pick" onClick={() => onPick(t)}>
                    {t.kind === 'script' ? <><QuillIcon /><ScriptLabel tab={t} on={on} store={storeOf(t)} story={story} /></>
                      : <span className="vt-doc" title={title}>
                        {dirty.has(t.docId) && <span className="vt-dirty" role="img" aria-label="Unsaved changes" title="Unsaved changes">●</span>}
                        <PageIcon /><span className="vt-title">{title}</span></span>}
                  </button>
                  {canClose(views, t) && <button type="button" className="vt-x" aria-label="Close" title="Close" onClick={() => onClose(t)}>×</button>}
                </div>);
            })}
          </div>
          {g === groups.length - 1 && <>
            <button type="button" className="vt-add" aria-label={addTitle} title={addTitle} disabled={!addable} onClick={onAdd}><span aria-hidden="true">+</span><QuillIcon /></button>
            {split && <button type="button" className={'vt-split' + (split_ ? ' on' : '')} aria-label={splitTitle} aria-haspopup="menu" aria-expanded={!!menu} title={splitTitle}
              disabled={views.tabs.length < 2} onClick={(e) => setMenu(menu ? null : e.currentTarget)}><ColumnsIcon /></button>}
          </>}
        </div>))}
      {split && menu && <Menu anchor={menu} items={splitItems()} onClose={() => setMenu(null)} />}
    </div>
  );
}

function pathInfo(tab: ScriptTab, story: Story, segmentId = tab.segmentId, at = tab.at) {
  const chapter = story.chapters.find((c) => c.segments.some((s) => s.id === segmentId));
  const segment = chapter?.segments.find((s) => s.id === segmentId);
  return chapter && segment ? { chapterIndex: plainIndex(chapter.index), chapterTitle: chapter.title, segmentPosition: segment.position, segmentTitle: segment.title, scene: at?.scene ?? 1, sceneLabel: at?.label } : null;
}
/** A script view in a menu: its segment, and the scene it shows. */
function scriptName(tab: ScriptTab, story: Story): string {
  const info = pathInfo(tab, story);
  if (!info) return 'Script';
  const full = scriptPathCandidates(info)[0]!;
  return (tab.at ? full.slice(-2) : full.slice(-2, -1)).join(' › ');
}

/** A script view's place on the path; a view playing out of sight follows its playhead. */
function ScriptLabel({ tab, on, store, story }: { tab: ScriptTab; on: boolean; store: PlaybackStore; story: Story }) {
  const playing = useSyncExternalStore(store.subscribe, () => {
    const seg = !on && store.playing ? store.current() : null;
    return seg && store.pos ? JSON.stringify([seg.id, where(seg, store.pos).scene, seg.scenes[store.pos.scene]?.label ?? null]) : '';
  });
  const live = playing ? (JSON.parse(playing) as [string, number, string | null]) : null;
  const segmentId = live?.[0] ?? tab.segmentId;
  const at = live ? { scene: live[1], label: live[2] } : tab.at;
  const info = pathInfo(tab, story, segmentId, at);
  if (!info) return <span className="vt-title">Script</span>;
  const full = scriptPathCandidates(info);
  // Without a scene the path ends at the segment.
  const candidates = at ? full : [full[0]!.slice(0, 2), ['…', full[0]![1]!], [full[0]![1]!]];
  return (
    <span className="vt-path">
      {/* gives the tab the width of the whole path, as far as there is room */}
      <span className="vt-size" aria-hidden="true">{candidates[0]!.join(' › ')}</span>
      <PathBar candidates={candidates} label={candidates[0]!.join(' › ')} />
    </span>
  );
}

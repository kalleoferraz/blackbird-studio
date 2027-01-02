import { sceneTitle, tr } from './i18n.ts';
import { createPortal } from 'react-dom';
import './tabs.css';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent } from 'react';
import { Menu, type MenuItem } from './ui.tsx';
import { PathBar } from './NavBar.tsx';
import { scriptPathCandidates, where } from './nav.ts';
import { plainIndex } from './format.ts';
import type { PlaybackStore } from './playback.ts';
import { ColumnsIcon, PageIcon, QuillIcon } from './icons.tsx';
import type { Edition } from './types.ts';
import { canAddScript, canClose, canMove, cutsIn, fitTabs, groupsOf, MAX_GROUPS, onlyAction, type ScriptTab, type ViewTab, type Views } from './tabs.ts';
import type { DocGroup, SegmentContent, Story } from './types.ts';

/** No tab is narrower, in px (as in tabs.css). */
const LEAST = 120;
/** What a drag of a tab carries; nothing else takes it. */
const DRAG = 'application/x-view-tab';

/**
 * The header of the centre: a tab for each open view, in one group or, while split, a group above each column; at the
 * end a button for another view of the script and one to split.
 */
export function ViewTabs({ views, groups, style, visible, story, segments, documents, dirty, storeOf, split, onMove, onPick, onSegment, onScene, onClose, onAdd, editions = [] }: {
  /** The project's editions: with script views of two editions open, each script tab shows its edition's flag. */
  editions?: Edition[];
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
  /** The segments loaded, for their scenes. */
  segments: Record<string, SegmentContent>;
  /** A place chosen from a tab's path. */
  onSegment: (t: ScriptTab, segmentId: string) => void; onScene: (t: ScriptTab, sceneId: string) => void;
}) {
  const scriptEditions = new Set(views.tabs.flatMap((t) => (t.kind === 'script' && t.editionId ? [t.editionId] : [])));
  const mixed = scriptEditions.size > 1;
  const bar = useRef<HTMLDivElement>(null);
  const fit = useCallback(() => { bar.current?.querySelectorAll<HTMLElement>('.vt-list').forEach(fitList); }, []);
  useLayoutEffect(fit);
  useEffect(() => {
    const ro = new ResizeObserver(fit);
    bar.current?.querySelectorAll('.vt-list').forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [fit, groups.length]);
  useEffect(() => { void document.fonts?.ready.then(fit); }, [fit]);
  // The yellow quill: the script view that is playing; when none is, the one in use (while split, the one with the player).
  const scripts = views.tabs.filter((t): t is ScriptTab => t.kind === 'script');
  const playing = useSyncExternalStore(
    (changed) => { const off = scripts.map((t) => storeOf(t).subscribe(changed)); return () => off.forEach((f) => f()); },
    () => scripts.find((t) => storeOf(t).playing)?.id ?? '');
  const yolk = playing || (groups.length > 1 ? views.lastScript : views.active);
  useEffect(() => { bar.current?.querySelectorAll('.vt.on').forEach((el) => el.scrollIntoView({ block: 'nearest', inline: 'nearest' })); }, [views.active, views.tabs.length, groups.length]);
  const dragged = useRef<string | null>(null);
  const [drop, setDrop] = useState<{ group: number; before: string | null } | null>(null);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const docs = documents.flatMap((g) => g.documents);
  const titleOf = (t: ViewTab & { kind: 'doc' }) => docs.find((d) => d.id === t.docId)?.title ?? tr('Document');
  const addable = canAddScript(views);
  const addTitle = addable ? tr('Another view of the script') : tr('Two views of the script are open');
  const split_ = groups.length > 1;
  const endDrag = () => { dragged.current = null; setDrop(null); };
  // A click on a name in the path of a view on screen drops down the list it is one of (chapters, the chapter's segments,
  // the segment's scenes) to go to another: it opens over that name, in the tab's own type and row height.
  const [list, setList] = useState<{ anchor: HTMLElement; place: { x: number; y: number }; row: number; tab: string; level: 'chapter' | 'segment' | 'scene' } | null>(null);
  const closeList = useCallback(() => setList(null), []);
  const openList = (t: ScriptTab, e: EventTarget) => {
    const name = (e as Element).closest<HTMLElement>('.shown .lv');
    if (!name) return false;
    // Counted from the end of the path, which is the scene when there is one.
    const up = Number(name.dataset.up) + (name.closest<HTMLElement>('.vt-path')?.dataset.scene ? 0 : 1);
    const text = document.createRange();
    text.selectNodeContents(name);
    const tab = name.closest('.vt')!.getBoundingClientRect();
    // 13 and 1: the list's border and padding, so its first row reads on the tab's line, from where the name does.
    setList({ anchor: name, place: { x: text.getBoundingClientRect().left - 13, y: tab.top - 1 }, row: tab.height - 2, tab: t.id, level: up === 0 ? 'scene' : up === 1 ? 'segment' : 'chapter' });
    return true;
  };
  const listItems = (): MenuItem[] => {
    const t = scripts.find((x) => x.id === list?.tab);
    const chapter = story.chapters.find((c) => c.segments.some((s) => s.id === t?.segmentId));
    if (!list || !t || !chapter) return [];
    // The current one is written as the end of the path is.
    const item = (label: string, current: boolean, onClick: () => void, disabled?: boolean): MenuItem => ({ label, color: current ? 'var(--primary)' : undefined, onClick, disabled });
    if (list.level === 'chapter') return story.chapters.map((c) => item(c.title.trim() ? `${plainIndex(c.index)}. ${c.title.trim()}` : tr('Ch.{0}', plainIndex(c.index)),
      c.id === chapter.id, () => onSegment(t, c.id === chapter.id ? t.segmentId! : c.segments[0]!.id), !c.segments.length));
    if (list.level === 'segment') return chapter.segments.map((s) => item(s.title.trim() || tr('Seg.{0}', s.position), s.id === t.segmentId, () => onSegment(t, s.id)));
    return (segments[t.segmentId!]?.scenes ?? []).map((sc, i) => item(sceneTitle(sc.label, i + 1), i + 1 === (t.at?.scene ?? 1), () => onScene(t, sc.id)));
  };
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

  const splitMenu = () => {
    const real = groupsOf(views);
    const fits = real.length < (split?.room ?? 0);
    const note = real.length >= MAX_GROUPS ? tr('Three groups at most') : !fits ? tr('Not enough room (a folded panel gives more)') : '';
    const close = () => setMenu(null);
    return <>
      <div className="menu-label">{tr('Split View')}</div>
      {real.map((tabs, g) => (
        <Fragment key={g}>
          {g > 0 && <div className="menu-sep" />}
          <SplitGroup tabs={tabs} cuts={fits ? cutsIn(views, g) : []} name={(t) => (t.kind === 'doc' ? titleOf(t) : scriptName(t, story))}
            onSplit={(id) => { close(); split!.onSplit(id); }} />
        </Fragment>))}
      {note && <div className="menu-label">{note}</div>}
      {real.length > 1 && <><div className="menu-sep" />
        <button type="button" className="menu-item" onClick={() => { close(); split!.onJoin(); }}><span className="menu-check" />{tr('Join all')}</button></>}
    </>;
  };
  const only = split ? onlyAction(views, split.room) : null;
  const splitTitle = views.tabs.length < 2 ? tr('Split: open a document or a second script view')
    : only === 'join' ? tr('Join all')
    : groupsOf(views).length > groups.length ? tr('Split (not enough room to show it: a folded panel gives more)') : tr('Split');

  return (
    <div className={'viewtabs' + (split_ ? ' split' : '')} style={style} ref={bar}>
      {groups.map((tabs, g) => (
        <div className="vt-group" key={g} data-group={g}
          onDragOver={(e) => { const to = target(e, g); if (to) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } if (to?.group !== drop?.group || to?.before !== drop?.before) setDrop(to); }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null); }}
          onDrop={(e) => { const to = target(e, g), id = dragged.current; endDrag(); if (to && id) { e.preventDefault(); onMove!(id, to.group, to.before); } }}>
          <div className={'vt-list' + (drop?.group === g && drop.before === null ? ' drop-end' : '')} role="tablist" aria-label={split_ ? tr('Open views, group {0}', g + 1) : tr('Open views')}>
            {tabs.map((t) => {
              const on = visible.has(t.id);
              const title = t.kind === 'doc' ? titleOf(t) : '';
              return (
                <div key={t.id} data-tab={t.id} data-view={t.kind}
                  className={'vt' + (on ? ' on' : '') + (t.id === views.active ? ' focus' : '') + (t.id === yolk ? ' yolk' : '') + (drop?.before === t.id ? ' drop-before' : '')}
                  draggable={!!onMove} onDragStart={(e) => { dragged.current = t.id; e.dataTransfer.setData(DRAG, t.id); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={endDrag}
                  onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }} onAuxClick={(e) => { if (e.button === 1 && canClose(views, t)) onClose(t); }}>
                  <button type="button" role="tab" aria-selected={on} className="vt-pick" onClick={(e) => {
                    if (on && t.kind === 'script' && openList(t, e.target)) { if (t.id !== views.active) onPick(t); return; }
                    closeList();
                    onPick(t);
                  }}>
                    {t.kind === 'script' ? <><QuillIcon />{mixed && <EditionFlag edition={editions.find((e) => e.id === t.editionId)} />}<ScriptLabel tab={t} on={on} store={storeOf(t)} story={story} onPath={fit} /></>
                      : <span className="vt-doc" title={title}>
                        {dirty.has(t.docId) && <span className="vt-dirty" role="img" aria-label={tr('Unsaved changes')} title={tr('Unsaved changes')}>●</span>}
                        <PageIcon /><span className="vt-title">{title}</span></span>}
                  </button>
                  {canClose(views, t) && <button type="button" className="vt-x" aria-label={tr('Close')} title={tr('Close')} onClick={() => onClose(t)}>×</button>}
                </div>);
            })}
          </div>
          {g === groups.length - 1 && <>
            <button type="button" className="vt-add" aria-label={addTitle} title={addTitle} disabled={!addable} onClick={onAdd}><span aria-hidden="true">+</span><QuillIcon /></button>
            {split && <button type="button" className={'vt-split' + (split_ ? ' on' : '')} aria-label={splitTitle} aria-haspopup={only ? undefined : 'menu'} aria-expanded={only ? undefined : !!menu} title={splitTitle}
              disabled={views.tabs.length < 2} onClick={(e) => {
                if (only === 'join') split.onJoin();
                else if (only) split.onSplit(only.split);
                else setMenu(menu ? null : e.currentTarget);
              }}><ColumnsIcon /></button>}
          </>}
        </div>))}
      {list && <Menu anchor={list.anchor} place={list.place} style={{ '--row': `${list.row}px` } as CSSProperties} className="path-menu" items={listItems()} onClose={closeList} />}
      {split && menu && <Menu anchor={menu} items={[]} onClose={() => setMenu(null)}>{splitMenu()}</Menu>}
    </div>
  );
}

/** Gives each tab of a header its width (see fitTabs). */
function fitList(list: HTMLElement) {
  const tabs = [...list.querySelectorAll<HTMLElement>(':scope > .vt')], at = list.scrollLeft;
  // As wide as their content, to see what each takes.
  tabs.forEach((el) => { el.style.flex = '0 0 max-content'; });
  const needs = tabs.map((el) => {
    const width = Math.ceil(el.getBoundingClientRect().width);
    const path = el.querySelector<HTMLElement>('.vt-path');
    if (!path) return [width];
    const rest = width - path.getBoundingClientRect().width;
    return [...path.querySelectorAll<HTMLElement>('.cand')].map((c) => Math.ceil(rest + c.offsetWidth) + 1).sort((a, b) => a - b);
  });
  fitTabs(needs, list.clientWidth, LEAST).forEach((w, i) => { tabs[i]!.style.flex = `0 0 ${w}px`; });
  list.scrollLeft = at;
}

/**
 * A group's views in the split menu. What is chosen is a gap between two of them: a line shows the allowed gap nearest
 * to the pointer, and a click splits there.
 */
function SplitGroup({ tabs, cuts, name, onSplit }: { tabs: ViewTab[]; cuts: string[]; name: (t: ViewTab) => string; onSplit: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [hot, setHot] = useState<string | null>(null);
  const nearest = (y: number) => {
    let best: string | null = null, far = Infinity;
    box.current?.querySelectorAll<HTMLElement>('[data-cut]').forEach((el) => {
      const r = el.getBoundingClientRect(), d = Math.abs(y - (r.top + r.bottom) / 2);
      if (d < far) { far = d; best = el.dataset.cut!; }
    });
    return best as string | null;
  };
  return (
    <div ref={box} className={'split-group' + (cuts.length ? '' : ' fixed')}
      onPointerMove={(e) => setHot(nearest(e.clientY))} onPointerLeave={() => setHot(null)}
      // A key press has no place (detail 0): it takes the gap that has the focus.
      onClick={(e) => { const id = e.detail ? nearest(e.clientY) : (e.target as HTMLElement).dataset.cut; if (id) onSplit(id); }}>
      {tabs.map((t, i) => (
        <Fragment key={t.id}>
          {i > 0 && (cuts.includes(t.id)
            ? <button type="button" className={'split-gap' + (hot === t.id ? ' hot' : '')} data-cut={t.id} aria-label={tr('Split between {0} and {1}', name(tabs[i - 1]!), name(t))}
              onFocus={() => setHot(t.id)} onBlur={() => setHot(null)} />
            : <div className="split-gap" />)}
          <div className="split-row"><span className="menu-check">{t.kind === 'doc' ? <PageIcon /> : <QuillIcon />}</span>{name(t)}</div>
        </Fragment>))}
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
  if (!info) return tr('Script');
  const full = scriptPathCandidates(info)[0]!;
  return (tab.at ? full.slice(-2) : full.slice(-2, -1)).join(' › ');
}

/** A script view's place on the path; a view playing out of sight follows its playhead. */
function ScriptLabel({ tab, on, store, story, onPath }: { tab: ScriptTab; on: boolean; store: PlaybackStore; story: Story; onPath: () => void }) {
  const playing = useSyncExternalStore(store.subscribe, () => {
    const seg = !on && store.playing ? store.current() : null;
    return seg && store.pos ? JSON.stringify([seg.id, where(seg, store.pos).scene, seg.scenes[store.pos.scene]?.label ?? null]) : '';
  });
  const live = playing ? (JSON.parse(playing) as [string, number, string | null]) : null;
  const segmentId = live?.[0] ?? tab.segmentId;
  const at = live ? { scene: live[1], label: live[2] } : tab.at;
  const info = pathInfo(tab, story, segmentId, at);
  // A path that changes out of sight needs another width.
  useLayoutEffect(() => { onPath(); }, [playing, onPath]);
  if (!info) return <span className="vt-title">{tr('Script')}</span>;
  const full = scriptPathCandidates(info);
  // Without a scene the path ends at the segment.
  const candidates = at ? full : [full[0]!.slice(0, 2), ['…', full[0]![1]!], [full[0]![1]!]];
  return (
    <span className="vt-path" data-scene={at ? 1 : undefined}>
      <PathBar candidates={candidates} label={candidates[0]!.join(' › ')} />
    </span>
  );
}

/** A script tab's edition, as its flag; hovering shows the edition as the edition menu does (over everything). */
function EditionFlag({ edition }: { edition?: Edition }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  if (!edition) return null;
  return (
    <span className="vt-flag" aria-label={`${edition.languageLabel} · ${edition.title}`}
      onPointerEnter={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ x: r.left - 6, y: r.bottom + 6 }); }} onPointerLeave={() => setAt(null)}>
      {edition.flag}
      {at && createPortal(
        <span className="vt-flag-pop" role="tooltip" style={{ left: at.x, top: at.y }}>
          <span className="ed-flag" aria-hidden="true">{edition.flag}</span>
          <span className="ed-text"><span className="ed-title">{edition.title}</span>{edition.nickname && <span className="ed-nick">{edition.nickname}</span>}</span>
        </span>, document.body)}
    </span>);
}

import { tr } from './i18n.ts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties, type MutableRefObject } from 'react';
import { api } from './api.ts';
import { toNav } from './nav.ts';
import { NavContext, type PlaybackStore } from './playback.ts';
import type { ScriptTab, TabScene } from './tabs.ts';
import type { SegmentContent } from './types.ts';
import { MenuButton, errorText } from './ui.tsx';
import { ExportIcon, ImportIcon } from './icons.tsx';
import type { ImportItems } from './ImportScene.tsx';
import { exportItems } from './SceneExport.tsx';
import type { ExportFormat } from './sceneExport.ts';
import type { ExportScope } from './scriptExport.ts';
import { Writing } from './Writing.tsx';

type WritingProps = ComponentProps<typeof Writing>;

/**
 * One view of the script: a segment with its own scroll position and playhead. It stays in the page while the view is
 * open, shown or not, follows its playhead, and gives that playhead the segment it is in.
 */
import { usePerms } from './permissions.tsx';
import { ScriptHelp } from './TimelineHelp.tsx';

/** The script's width at most (.doc in styles.css), and what lies between a cue and its character's circle. */
const DOC_WIDTH = 750, FACE_GAP = 16;
/** The biggest circle: as high as a cue of few words, and all circles of a scene go by its shortest cue. */
const FACE_MAX = 88;

export function ScriptColumn({ tab, store, content: found, shown, style, follow, narrow, landscape, readOnly, scrolls, resume, showing, onShown, jumpScene, onJumped, onFocus, onLoaded, onContent, onSegment, onAt, onScrolled,
  onEditing, record, onRename, characters, importItems, onExport, onNewCharacter, onOpenCharacter, onError }: {
  tab: ScriptTab; store: PlaybackStore;
  /** The tab's segment, once loaded. */
  content: SegmentContent | undefined;
  shown: boolean; style?: CSSProperties; follow: boolean; narrow: boolean; landscape: boolean; readOnly: boolean;
  /** Scroll positions by view. */
  scrolls: MutableRefObject<Record<string, number>>;
  /** Scroll to the playhead once: where the script stopped last time. */
  resume: boolean;
  /** A cue to put the playhead on and scroll to. */
  showing: { segmentId: string; cueId: string; /** Another edition: at once, this far from the top of the view, where its pair was. */ top?: number } | null; onShown: () => void;
  /** A scene to put the playhead on and bring to the top. */
  jumpScene: string | null; onJumped: () => void;
  onFocus: () => void;
  onLoaded: (c: SegmentContent) => void; onContent: (c: SegmentContent) => void;
  /** The playhead moved into another segment, which the view is to show. */
  onSegment: (segmentId: string) => void;
  onAt: (at: TabScene | undefined) => void; onScrolled: () => void;
  onEditing: (on: boolean) => void; record: (cueId: string) => void;
  onRename: (kind: 'chapter' | 'segment', id: string, title: string) => void;
  /** "Import scene", at the end of the segment's title. */
  importItems: ImportItems;
  /** "Export", right of it. */
  onExport: (scope: ExportScope, format: ExportFormat) => void;
  characters: WritingProps['characters']; onNewCharacter: WritingProps['onNewCharacter']; onOpenCharacter: WritingProps['onOpenCharacter']; onError: (m: string) => void;
}) {
  const perms = usePerms();
  const segmentId = tab.segmentId;
  // While the next segment loads, the one before stays on screen.
  const last = useRef(found);
  if (found || !segmentId) last.current = found;
  const content = last.current;
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!segmentId) return;
    let live = true;
    api<SegmentContent>('GET', `/api/segments/${segmentId}`).then((c) => live && onLoaded(c)).catch((e) => live && onError(errorText(e)));
    return () => { live = false; };
  }, [segmentId]); // eslint-disable-line react-hooks/exhaustive-deps

  const [editingN, setEditingN] = useState(0);
  const editing = editingN > 0;
  const outer = useRef(onEditing); outer.current = onEditing;
  const setEditing = useCallback((on: boolean) => { setEditingN((n) => Math.max(0, n + (on ? 1 : -1))); outer.current(on); }, []);
  const nav = useMemo(() => ({ store, setEditing, record }), [store, setEditing, record]);
  const sub = store.subscribe;
  const wanted = useSyncExternalStore(sub, () => store.wantedSegment() ?? '');
  const curCue = useSyncExternalStore(sub, () => store.currentCueId());
  const curScene = useSyncExternalStore(sub, () => store.currentSceneId());

  // Opening a segment yourself (index, address, back button) puts the playhead at its start; the view's own moves,
  // made to follow the playhead, are marked in `expected`.
  const expected = useRef<string | null>(null);
  useEffect(() => {
    if (!segmentId) return;
    if (expected.current === segmentId) { expected.current = null; return; }
    if (store.wantedSegment() !== segmentId) store.jump(segmentId, 'play', false);
  }, [segmentId, store]);
  // Follow: the view goes where its playhead goes (not while a cue is being edited).
  useEffect(() => {
    const w = store.wantedSegment();
    if (follow && !editing && w && segmentId && w !== segmentId) { expected.current = w; onSegment(w); }
  }, [follow, editing, wanted, segmentId]); // eslint-disable-line react-hooks/exhaustive-deps
  // The playhead's segment: the one shown when it is loaded, otherwise fetched for the bar alone.
  useEffect(() => {
    if (!wanted) return;
    if (content && content.segment.id === wanted) { store.setData(toNav(content)); return; }
    if (follow && !editing) return; // the view is on its way there and supplies the content
    let live = true;
    api<SegmentContent>('GET', `/api/segments/${wanted}`).then((c) => live && store.setData(toNav(c))).catch(() => undefined);
    return () => { live = false; };
  }, [wanted, content, follow, editing, store]);

  // The view starts where it was left; another segment starts at its top.
  const ready = content && content.segment.id === segmentId ? segmentId : null;
  const placed = useRef<string | null>(null);
  const scrolled = useRef(''); // the place Follow last scrolled to
  const holdFollow = useRef(false);
  const resumeScroll = useRef(resume);
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!ready || !main || placed.current === ready) return;
    const top = placed.current === null ? scrolls.current[tab.id] : undefined;
    placed.current = ready;
    main.scrollTop = top ?? 0;
    scrolls.current[tab.id] = main.scrollTop;
    // Follow must not scroll away from a restored position.
    if (top === undefined || store.playing || !follow) return;
    const here = store.currentCueId() || store.currentSceneId();
    if (here) scrolled.current = `${follow}|${here}`; else holdFollow.current = true;
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    let timer: ReturnType<typeof setTimeout>;
    const onScroll = () => {
      if (!placed.current || !main.offsetParent) return;
      scrolls.current[tab.id] = main.scrollTop;
      clearTimeout(timer); timer = setTimeout(onScrolled, 300);
    };
    main.addEventListener('scroll', onScroll, { passive: true });
    return () => { main.removeEventListener('scroll', onScroll); clearTimeout(timer); };
  }, [tab.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const here = () => {
    const main = mainRef.current;
    return ((curCue && main?.querySelector(`[data-cue-id="${curCue}"]`)) || (curScene && main?.querySelector(`[data-scene-id="${curScene}"]`)) || null) as HTMLElement | null;
  };
  useEffect(() => {
    if (!resumeScroll.current) return;
    const el = here();
    if (el) { resumeScroll.current = false; el.scrollIntoView({ block: 'center' }); }
  }, [curCue, curScene, content]); // eslint-disable-line react-hooks/exhaustive-deps
  // Follow: scroll to the cue (or empty scene) under the playhead when it changes, and when Follow is switched on.
  useEffect(() => {
    if (!follow || editing) return;
    const id = `${follow}|${curCue || curScene}`;
    if (holdFollow.current) { if (curCue || curScene) { holdFollow.current = false; scrolled.current = id; } return; }
    if (scrolled.current === id) return;
    const el = here();
    if (el) { scrolled.current = id; el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  }, [follow, editing, curCue, curScene, content]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!showing || !content || content.segment.id !== showing.segmentId) return;
    const si = content.scenes.findIndex((sc) => sc.cues.some((q) => q.id === showing.cueId));
    onShown();
    if (si < 0) return;
    const q = content.scenes[si]!.cues.find((x) => x.id === showing.cueId)!;
    store.seek({ segmentId: content.segment.id, scene: si, ms: q.startMs });
    // A cue of a hidden scene is not on screen: its scene's header is shown instead.
    const sceneId = content.scenes[si]!.id;
    const { top } = showing;
    if (top !== undefined) {
      const put = () => {
        const main = mainRef.current, el = main?.querySelector(`[data-cue-id="${showing.cueId}"]`) ?? main?.querySelector(`.scene[data-scene-id="${sceneId}"]`);
        if (main && el) main.scrollTop += el.getBoundingClientRect().top - main.getBoundingClientRect().top - top;
      };
      // Follow would centre the cue instead.
      scrolled.current = `${follow}|${store.currentCueId() || store.currentSceneId()}`; holdFollow.current = false;
      put(); setTimeout(put, 60); // again once the heights have settled
      return;
    }
    setTimeout(() => ((mainRef.current?.querySelector(`[data-cue-id="${showing.cueId}"]`) ?? mainRef.current?.querySelector(`.scene[data-scene-id="${sceneId}"]`)) as HTMLElement | null)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);
  }, [showing, content, store]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!jumpScene || !content || content.segment.id !== segmentId) return;
    const si = content.scenes.findIndex((sc) => sc.id === jumpScene);
    onJumped();
    if (si < 0) return;
    store.seek({ segmentId: content.segment.id, scene: si, ms: 0 });
    // Follow would centre the cue instead.
    scrolled.current = `${follow}|${store.currentCueId() || store.currentSceneId()}`; holdFollow.current = false;
    mainRef.current?.querySelector(`.scene[data-scene-id="${jumpScene}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [jumpScene, content, segmentId, store]); // eslint-disable-line react-hooks/exhaustive-deps

  // The scene at the top of the view, named in the view's tab.
  const [topScene, setTopScene] = useState<string | null>(null);
  useEffect(() => {
    const root = mainRef.current;
    if (!root || !content) { setTopScene(null); return; }
    let raf = 0;
    const update = () => {
      raf = 0;
      if (!root.offsetParent) return;
      const line = root.getBoundingClientRect().top + 31;
      let id: string | null = null;
      root.querySelectorAll<HTMLElement>('.scene[data-scene-id]').forEach((s) => { if (s.getBoundingClientRect().top <= line) id = s.dataset.sceneId ?? null; });
      setTopScene(id);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => { root.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf); };
  }, [content, shown]);
  useEffect(() => {
    if (!content || content.segment.id !== segmentId) return;
    const i = Math.max(0, content.scenes.findIndex((s) => s.id === topScene));
    const scene = content.scenes[i];
    const at = scene ? { scene: i + 1, label: scene.label } : undefined;
    if (tab.at?.scene !== at?.scene || tab.at?.label !== at?.label) onAt(at);
  }, [topScene, content, segmentId, tab.at]); // eslint-disable-line react-hooks/exhaustive-deps

  // On a wide screen the script stands in the middle together with the room for its characters' circles at the left, so that
  // the space at both sides is the same, whichever cues are in view. The circle takes 50 to 88 px, whatever fits; with less,
  // the script stands in the middle alone. The room is measured, not assumed, so it follows the panels and the window.
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    if (narrow && !landscape) { main.removeAttribute('data-faces'); main.style.removeProperty('--doc-x'); main.style.removeProperty('--doc-w'); main.style.paddingRight = ''; return; } // a phone held sideways has room for them
    const place = (left: number | null, width = 0) => {
      main.style.paddingRight = left === null ? '' : '0'; // or the browser adds it to the width and lets the script scroll sideways
      if (left === null) { main.style.removeProperty('--doc-x'); main.style.removeProperty('--doc-w'); return; }
      main.style.setProperty('--doc-x', `${left}px`); main.style.setProperty('--doc-w', `${width}px`);
    };
    const update = () => {
      const doc = main.querySelector('.doc');
      if (!doc) { main.removeAttribute('data-faces'); return; }
      let room: number;
      if (narrow) { // a phone held sideways: its place is in styles.css
        place(null);
        room = Math.min(FACE_MAX, Math.floor(doc.getBoundingClientRect().left - (main.getBoundingClientRect().left + main.clientLeft) - 30));
      } else {
        // The mark of an edition stands right of the cues, in the space at the side: not counted, but never cut off.
        const scene = main.querySelector('.scene'), mark = scene ? parseFloat(getComputedStyle(scene).paddingRight) || 0 : 0, side = Math.max(32, mark), full = DOC_WIDTH - mark;
        room = Math.min(FACE_MAX, Math.floor(main.clientWidth - full - FACE_GAP - 2 * side));
        const faces = room < 50 ? 0 : room + FACE_GAP, cues = Math.min(full, main.clientWidth - faces - 2 * side);
        place((main.clientWidth - faces - cues) / 2 + faces - parseFloat(getComputedStyle(main).paddingLeft), cues + mark);
      }
      if (room < 50) { main.removeAttribute('data-faces'); return; }
      main.setAttribute('data-faces', '');
      // All circles of a scene share one size: the room available, or the shortest cue of that scene if smaller.
      main.querySelectorAll<HTMLElement>('.scene').forEach((sc) => {
        let size = room;
        sc.querySelectorAll<HTMLElement>('.cue.faced').forEach((q) => { size = Math.min(size, Math.floor(q.offsetHeight - 4)); });
        sc.style.setProperty('--face', Math.max(size, 24) + 'px');
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(main);
    const watched = new Set<Element>();
    const watch = () => main.querySelectorAll('.cue.faced').forEach((q) => { if (!watched.has(q)) { watched.add(q); ro.observe(q); } });
    watch();
    const mo = new MutationObserver(() => { watch(); update(); });
    mo.observe(main, { childList: true, subtree: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [narrow, landscape, content?.segment.id]);

  return (
    <NavContext.Provider value={nav}>
      <main className={'center-col script-col' + (shown ? '' : ' away')} style={style} data-view-id={tab.id} ref={mainRef}
        onPointerDownCapture={onFocus} onFocusCapture={onFocus}>
        {content ? (
          <div className="doc">
            <div className="seg-titles">
              <div className="chapter-line">
                <TitleEdit className="chapter-title" value={content.segment.chapterTitle} disabled={readOnly && !perms.can('script.translate')} onSave={(v) => onRename('chapter', content.segment.chapterId, v)} />
                {!narrow && <ScriptHelp />}
              </div>
              <div className={'title-field' + (readOnly ? '' : ' with-import')}>
                <TitleEdit className="segment-title" value={content.segment.title} disabled={readOnly && !perms.can('script.translate')} onSave={(v) => onRename('segment', content.segment.id, v)} />
                {!readOnly && <MenuButton className="title-import" title={tr('Import a scene before the first one')} items={importItems(content.segment, 'start')}><ImportIcon size={20} /></MenuButton>}
                {!readOnly && <MenuButton className="title-import title-export" title={tr('Export this segment')} items={exportItems((format) => onExport({ kind: 'segment', id: content.segment.id }, format))}><ExportIcon size={20} /></MenuButton>}
              </div>
            </div>
            <Writing content={content} characters={characters} importItems={importItems} readOnly={readOnly} onContent={onContent} onError={onError}
              onNewCharacter={onNewCharacter} onOpenCharacter={onOpenCharacter} />
          </div>
        ) : <p className="muted">{tr('Select or add a segment.')}</p>}
      </main>
    </NavContext.Provider>
  );
}

function TitleEdit({ value, onSave, className, disabled }: { value: string; onSave: (v: string) => void; className: string; disabled: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  if (disabled) return <div className={className}>{value}</div>;
  return <input className={'inline ' + className} value={v} onChange={(e) => setV(e.target.value)}
    onBlur={() => { if (!v.trim()) setV(value); else if (v !== value) onSave(v.trim()); }} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

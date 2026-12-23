import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties, type MutableRefObject } from 'react';
import { api } from './api.ts';
import { toNav } from './nav.ts';
import { NavContext, type PlaybackStore } from './playback.ts';
import type { ScriptTab, TabScene } from './tabs.ts';
import type { SegmentContent } from './types.ts';
import { errorText } from './ui.tsx';
import { Writing } from './Writing.tsx';

type WritingProps = ComponentProps<typeof Writing>;

/**
 * One view of the script: a segment with its own scroll position and playhead. It stays in the page while the view is
 * open, shown or not, follows its playhead, and gives that playhead the segment it is in.
 */
import { usePerms } from './permissions.tsx';

export function ScriptColumn({ tab, store, content: found, shown, style, follow, narrow, landscape, readOnly, scrolls, resume, showing, onShown, jumpScene, onJumped, onFocus, onLoaded, onContent, onSegment, onAt, onScrolled,
  onEditing, record, onRename, characters, onNewCharacter, onOpenCharacter, onError }: {
  tab: ScriptTab; store: PlaybackStore;
  /** The tab's segment, once loaded. */
  content: SegmentContent | undefined;
  shown: boolean; style?: CSSProperties; follow: boolean; narrow: boolean; landscape: boolean; readOnly: boolean;
  /** Scroll positions by view. */
  scrolls: MutableRefObject<Record<string, number>>;
  /** Scroll to the playhead once: where the script stopped last time. */
  resume: boolean;
  /** A cue to put the playhead on and scroll to. */
  showing: { segmentId: string; cueId: string } | null; onShown: () => void;
  /** A scene to put the playhead on and bring to the top. */
  jumpScene: string | null; onJumped: () => void;
  onFocus: () => void;
  onLoaded: (c: SegmentContent) => void; onContent: (c: SegmentContent) => void;
  /** The playhead moved into another segment, which the view is to show. */
  onSegment: (segmentId: string) => void;
  onAt: (at: TabScene | undefined) => void; onScrolled: () => void;
  onEditing: (on: boolean) => void; record: (cueId: string) => void;
  onRename: (kind: 'chapter' | 'segment', id: string, title: string) => void;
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

  // On a wide screen the script is at its maximum width and leaves room at its left: speech cues show their character there
  // (the circle is 50 to 100 px, whatever fits). The room is measured, not assumed, so it follows the panels and the window.
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    if (narrow && !landscape) { main.removeAttribute('data-faces'); return; } // a phone held sideways has room for them
    const update = () => {
      const doc = main.querySelector('.doc');
      if (!doc) { main.removeAttribute('data-faces'); return; }
      const free = doc.getBoundingClientRect().left - (main.getBoundingClientRect().left + main.clientLeft);
      const room = Math.min(100, Math.floor(free - 30)); // 30: the tail, its gap and a margin at the window edge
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
              <TitleEdit className="chapter-title" value={content.segment.chapterTitle} disabled={readOnly && !perms.can('script.translate')} onSave={(v) => onRename('chapter', content.segment.chapterId, v)} />
              <TitleEdit className="segment-title" value={content.segment.title} disabled={readOnly && !perms.can('script.translate')} onSave={(v) => onRename('segment', content.segment.id, v)} />
            </div>
            <Writing content={content} characters={characters} readOnly={readOnly} onContent={onContent} onError={onError}
              onNewCharacter={onNewCharacter} onOpenCharacter={onOpenCharacter} />
          </div>
        ) : <p className="muted">Select or add a segment.</p>}
      </main>
    </NavContext.Provider>
  );
}

function TitleEdit({ value, onSave, className, disabled }: { value: string; onSave: (v: string) => void; className: string; disabled: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  if (disabled) return <div className={className}>{value}</div>;
  return <input className={'inline ' + className} value={v} onChange={(e) => setV(e.target.value)}
    onBlur={() => v.trim() && v !== value && onSave(v.trim())} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

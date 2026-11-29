import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as RPointerEvent, type ReactNode, useLayoutEffect } from 'react';
import { api, assetUrl, uploadFile } from './api.ts';
import { go, unsaved } from './App.tsx';
import { DocumentsIndex } from './DocumentsIndex.tsx';
import { DocumentView, type LiveText } from './DocumentView.tsx';
import type { Character, DocGroup, DocSpot, LibListing, Me, NoteFocus, NoteItem, NoteRequest, NoteTargetKind, ProjectCard, ReferenceItem, SegmentContent, Story } from './types.ts';
import { NotesContext, badgesOf, type NotesInfo } from './notesContext.tsx';
import { AddNoteDialog } from './NotesPanel.tsx';
import { StoryIndex } from './StoryIndex.tsx';
import { foldKey } from '../../src/shared/documents.ts';
import { Writing } from './Writing.tsx';
import { PlaceholderContext } from './characterArt.tsx';
import { RightPanel, type CharacterDialogState } from './RightPanel.tsx';
import { ShowFileContext, type FileRef } from './TakeInfo.tsx';
import type { LibFocus } from './Library.tsx';
import { ago, cueCountOrder, inOrder } from './format.ts';
import { BlackbirdIcon } from './Brand.tsx';
import { ChangeCount, MenuButton, errorText, useIsLandscape, useIsMobile, useLocalState, type MenuItem } from './ui.tsx';
import { NavBar } from './NavBar.tsx';
import { MobileAudioPanel } from './MobileAudio.tsx';
import { accountItems } from './AccountMenu.tsx';
import { onEditCueAudio, type AudioEdit } from './AudioSettings.tsx';
import { NavContext, type PlaybackStore } from './playback.ts';
import { toNav, type Pos } from './nav.ts';
import { recordTake } from './recording.ts';
import { TrimDialog, type TrimRequest } from './TrimDialog.tsx';
import { Timeline } from './Timeline.tsx';
import { MobileLanesPanel } from './MobileLanes.tsx';
import { Playbacks } from './playbacks.ts';
import { ViewTabs } from './ViewTabs.tsx';
import { activate, activeTab, applyAddress, canAddScript, closeTabs, hashOf, neighbourId, newTabId, patchScript, readViews, scriptTab, switchStep, type ScriptTab, type ViewTab, type Views } from './tabs.ts';
import { LibPlayContext, LibraryPlayer, type LibTrack } from './libplayer.ts';
import { FileInfoPanel } from './Library.tsx';
import { IntegrationsDialog } from './Integrations.tsx';
import { ContentSink } from './contentSink.ts';

export function ScriptView({ me, projectId, segmentId: routeSegment, docId: routeDoc, onAccount, onLogout }: { me: Me; projectId: string; segmentId?: string; docId?: string; onAccount: () => void; onLogout: () => void }) {
  // The open views (script views and documents), kept in the browser per project. The address follows the one shown.
  const viewsKey = `rs.tabs.${projectId}`;
  const [saved0] = useState(() => { let raw: string | null = null; try { raw = localStorage.getItem(viewsKey); } catch { /* ignore */ } return { raw, ...readViews(raw) }; });
  const [views, setViews] = useState<Views>(() => applyAddress({ tabs: saved0.tabs, active: saved0.active, lastScript: saved0.lastScript }, routeSegment, routeDoc));
  const viewsRef = useRef(views); viewsRef.current = views;
  const shownTab = activeTab(views);
  // While a document is shown the script view last used waits behind it.
  const docId = shownTab.kind === 'doc' ? shownTab.docId : undefined;
  const segmentId = scriptTab(views).segmentId;
  const seenAddress = useRef(`${routeSegment}|${routeDoc}`);
  useLayoutEffect(() => {
    const address = `${routeSegment}|${routeDoc}`;
    if (seenAddress.current === address) return;
    seenAddress.current = address;
    setViews((v) => applyAddress(v, routeSegment, routeDoc));
  }, [routeSegment, routeDoc]);
  const scrolls = useRef<Record<string, number>>({ ...saved0.scroll });
  // A view whose segment changes starts that segment at its top.
  const shownSegments = useRef(new Map(saved0.tabs.map((t) => [t.id, t.kind === 'script' ? t.segmentId : undefined])));
  for (const t of views.tabs) {
    if (t.kind !== 'script') continue;
    if (shownSegments.current.has(t.id) && shownSegments.current.get(t.id) !== t.segmentId) delete scrolls.current[t.id];
    shownSegments.current.set(t.id, t.segmentId);
  }
  const showAddress = useCallback((v: Views) => {
    const hash = hashOf(projectId, activeTab(v));
    if (location.hash === hash) return;
    history.replaceState(history.state, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, [projectId]);
  unsaved.projectId = projectId;
  const [dirtyDocs, setDirtyDocs] = useState<ReadonlySet<string>>(new Set());
  const markDirty = useCallback((id: string, dirty: boolean) => setDirtyDocs((was) => {
    if (was.has(id) === dirty) return was;
    const next = new Set(was); if (dirty) next.add(id); else next.delete(id); return next;
  }), []);
  // A document's view is made when first shown, and then stays, with its unsaved text, until closed.
  const visitedDocs = useRef(new Set<string>());
  if (docId) visitedDocs.current.add(docId);
  const [documents, setDocuments] = useState<DocGroup[]>([]);
  const [leftTab, setLeftTab] = useLocalState<'script' | 'documents'>('rs.leftTab', 'script');
  useEffect(() => { if (docId) setLeftTab('documents'); }, [docId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [project, setProject] = useState<ProjectCard | null>(null);
  const [story, setStory] = useState<Story | null>(null);
  const [content, setContent] = useState<SegmentContent | null>(null);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [error, setError] = useState('');
  const [leftW, setLeftW] = useLocalState('rs.leftW', 280);
  const [rightW, setRightW] = useLocalState('rs.rightW', 320);
  const [dialog, setDialog] = useState<CharacterDialogState>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState('');
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [references, setReferences] = useState<ReferenceItem[]>([]);
  const [noteRequest, setNoteRequest] = useState<NoteRequest | null>(null);
  // A file the Library is asked to show (from a take's info); n makes asking twice for the same file count.
  const [libFocus, setLibFocus] = useState<LibFocus | null>(null);
  const [addNote, setAddNote] = useState<{ target: { kind: NoteTargetKind; id: string } | null; label: string } | null>(null);
  // On a phone one panel fills the screen at a time; the menu in the top bar chooses it.
  const isMobile = useIsMobile();
  const isMobileRef = useRef(isMobile); isMobileRef.current = isMobile;
  // Each panel the menu opens is a step in the browser's history, so Back returns to the panel shown before (Index, Script, …)
  // and only leaves the script when there is none. The entries keep the page's address; the panel is in the history state.
  const [mview, setMview] = useState<MobileView>(() => (history.state?.rsView as MobileView | undefined) ?? 'script');
  const mviewRef = useRef(mview);
  // The character view (a character opened from the list) is one more step in that history, so Back, like the title, returns to the list.
  const openEditor = useCallback((s: CharacterDialogState) => {
    if (s && isMobileRef.current && !history.state?.rsEditor) history.pushState({ rsView: 'characters', rsEditor: true }, '');
    setDialog(s);
  }, []);
  const closeEditor = (then?: boolean) => {
    if (isMobile && history.state?.rsEditor) { history.go(then ? -2 : -1); return; } // the popstate handler closes it
    setDialog(null);
  };
  const showView = useCallback((v: MobileView) => {
    if (v === mviewRef.current) return;
    history.pushState({ rsView: v }, '');
    mviewRef.current = v; setMview(v);
  }, []);
  const showFile = useCallback((file: FileRef) => { setLibFocus({ ...file, n: Date.now() }); showView('library'); }, [showView]);
  useEffect(() => {
    if (!isMobile) return;
    if (history.state?.rsView === undefined) history.replaceState({ ...(history.state ?? {}), rsView: mviewRef.current }, '');
    const pop = (e: PopStateEvent) => { const v = (e.state?.rsView as MobileView | undefined) ?? 'script'; mviewRef.current = v; setMview(v); if (!e.state?.rsEditor) setDialog(null); };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, [isMobile]);

  const loadProject = useCallback(async () => { try { setProject(await api<ProjectCard>('GET', `/api/projects/${projectId}`)); } catch (e) { setError(errorText(e)); } }, [projectId]);
  // The Characters tab lists the most used first. The order is taken once, when the page loads the list, and kept after that.
  const charOrder = useRef<{ projectId: string; ids: string[] } | null>(null);
  const loadCharacters = useCallback(async () => {
    const list = (await api<{ characters: Character[] }>('GET', `/api/projects/${projectId}/characters`)).characters;
    if (charOrder.current?.projectId !== projectId) charOrder.current = { projectId, ids: cueCountOrder(list) };
    setCharacters(list);
  }, [projectId]);
  const panelCharacters = useMemo(() => inOrder(characters, charOrder.current?.ids ?? []), [characters]);
  const loadStory = useCallback(async () => setStory(await api<Story>('GET', `/api/projects/${projectId}/story`)), [projectId]);

  // A new chapter or segment title or order renames the Storyline folders: the Library reads them again.
  const folderKey = story ? JSON.stringify(story.chapters.map((c) => [c.index, c.title, c.segments.map((s) => [s.id, s.title])])) : '';
  const lastFolderKey = useRef('');
  useEffect(() => {
    if (lastFolderKey.current && folderKey && lastFolderKey.current !== folderKey) window.dispatchEvent(new Event('library-changed'));
    lastFolderKey.current = folderKey;
  }, [folderKey]);

  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  const loadDocuments = useCallback(async () => {
    try { setDocuments((await api<{ groups: DocGroup[] }>('GET', `/api/projects/${projectId}/documents`)).groups); setDocumentsLoaded(true); } catch (e) { setError(errorText(e)); }
  }, [projectId]);
  useEffect(() => { void loadDocuments(); }, [loadDocuments]);
  const loadNotes = useCallback(async () => {
    try {
      const [n, r] = await Promise.all([api<{ notes: NoteItem[] }>('GET', `/api/projects/${projectId}/notes`), api<{ references: ReferenceItem[] }>('GET', `/api/projects/${projectId}/references`)]);
      setNotes(n.notes); setReferences(r.references);
    } catch (e) { setError(errorText(e)); }
  }, [projectId]);
  useEffect(() => { void loadNotes(); }, [loadNotes]);
  useEffect(() => { void loadProject(); void loadCharacters(); void loadStory().catch((e) => setError(errorText(e))); }, [loadProject, loadCharacters, loadStory]);

  // Where the script stopped last time (the playhead's place), kept in the browser per project: opening the project returns
  // there. Saved views carry each its own place instead.
  const resumeKey = `rs.resume.${projectId}`;
  const resume = useRef<Pos | null>((() => { if (saved0.raw) return null; try { const r = JSON.parse(localStorage.getItem(resumeKey) ?? 'null'); return r && typeof r.segmentId === 'string' && Number.isFinite(r.scene) && Number.isFinite(r.ms) ? (r as Pos) : null; } catch { return null; } })());
  const resumeScroll = useRef(false);
  // A script view without a segment, or with one that is gone, shows the one the script stopped in, or the first one.
  useEffect(() => {
    if (!story) return;
    const all = story.chapters.flatMap((c) => c.segments);
    const known = new Set(all.map((s) => s.id));
    const first = all.find((s) => s.id === resume.current?.segmentId) ?? all[0];
    let next = viewsRef.current;
    for (const t of next.tabs) {
      if (t.kind !== 'script' || (t.segmentId && known.has(t.segmentId)) || (!first && !t.segmentId)) continue;
      next = patchScript(next, t.id, { segmentId: first?.id, at: undefined });
    }
    if (next === viewsRef.current) {
      // An address without a segment, e.g. from the project's page, shows the view that was in use.
      if (!routeSegment && !routeDoc && (docId || segmentId)) showAddress(next);
      return;
    }
    setViews(next); showAddress(next);
  }, [story, views.tabs, routeSegment, routeDoc]); // eslint-disable-line react-hooks/exhaustive-deps
  // Views of documents that no longer exist are dropped when the project is opened.
  const pruned = useRef(false);
  useEffect(() => {
    if (!documentsLoaded || pruned.current) return;
    pruned.current = true;
    const known = new Set(documents.flatMap((g) => g.documents.map((d) => d.id)));
    const gone = viewsRef.current.tabs.filter((t) => t.kind === 'doc' && !known.has(t.docId)).map((t) => t.id);
    if (!gone.length) return;
    const next = closeTabs(viewsRef.current, gone);
    setViews(next); showAddress(next);
  }, [documentsLoaded, documents, showAddress]);
  useEffect(() => {
    if (!segmentId) { setContent(null); return; }
    let live = true;
    api<SegmentContent>('GET', `/api/segments/${segmentId}`).then((c) => live && setContent(c)).catch((e) => live && setError(errorText(e)));
    return () => { live = false; };
  }, [segmentId]);

  // Opening another segment starts at its top; re-clicking the open one leaves the scroll where it is.
  const mainRef = useRef<HTMLElement>(null);
  const [tlDesk, setTlDesk] = useLocalState('rs.timelineOpen', true);
  // A phone keeps its own switch, closed at first: upright it opens the lane levels, sideways the timeline.
  const [tlPhone, setTlPhone] = useLocalState('rs.timelineOpenPhone', false);
  const tlOpen = isMobile ? tlPhone : tlDesk;
  const setTlOpen = isMobile ? setTlPhone : setTlDesk;
  const landscape = useIsLandscape();
  const fullTimeline = tlOpen && (!isMobile || landscape);
  // A cue open for audio editing in the timeline (a button of the audio settings, a double click on the cue there).
  const [audioEdit, setAudioEdit] = useState<AudioEdit | null>(null);
  useEffect(() => onEditCueAudio((e) => {
    if (!isMobileRef.current && !tlOpen) setTlOpen(true);
    setAudioEdit(e);
  }), [tlOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setAudioEdit(null), [segmentId]);
  // The scene at the top of the view, named in the view's tab.
  const [topScene, setTopScene] = useState<string | null>(null);
  useEffect(() => {
    const root = mainRef.current;
    if (!root || !content) { setTopScene(null); return; }
    let raf = 0;
    const update = () => {
      raf = 0;
      if (!root.offsetParent) return; // hidden behind a document
      const line = root.getBoundingClientRect().top + 31;
      let id: string | null = null;
      root.querySelectorAll<HTMLElement>('.scene[data-scene-id]').forEach((s) => { if (s.getBoundingClientRect().top <= line) id = s.dataset.sceneId ?? null; });
      setTopScene(id);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => { root.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf); };
  }, [content, views.active]);
  useEffect(() => {
    if (docId || !content || content.segment.id !== segmentId) return;
    const found = content.scenes.findIndex((s) => s.id === topScene);
    const i = Math.max(0, found);
    const scene = content.scenes[i];
    const at = scene ? { scene: i + 1, label: scene.label } : undefined;
    const tab = scriptTab(viewsRef.current);
    if (tab.at?.scene === at?.scene && tab.at?.label === at?.label) return;
    setViews((v) => patchScript(v, tab.id, { at }));
  }, [topScene, content, segmentId, docId, views.active]);

  const readOnly = project?.role === 'viewer';
  // The project's character placeholder (an image called profile_placeholder in the Characters folder).
  const [placeholder, setPlaceholder] = useState<string | null>(null);
  const loadPlaceholder = useCallback(() => {
    void api<LibListing>('GET', `/api/projects/${projectId}/library?folder=Characters`).then((l) => {
      const f = l.files.find((x) => x.kind === 'image' && x.name.replace(/\.[^.]+$/, '').toLowerCase() === 'profile_placeholder');
      setPlaceholder(f ? assetUrl(f.id, f.hasLightweight) : null);
    }).catch(() => undefined);
  }, [projectId]);
  useEffect(loadPlaceholder, [loadPlaceholder]);
  // On a wide screen the script is at its maximum width and leaves room at its left: speech cues show their character there
  // (the circle is 50 to 100 px, whatever fits). The room is measured, not assumed, so it follows the panels and the window.
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    if (isMobile && !landscape) { main.removeAttribute('data-faces'); return; } // a phone held sideways has room for them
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
  }, [isMobile, landscape, content?.segment.id]);
  const refreshAfterEdit = () => { void loadProject(); void loadStory(); void loadNotes(); loadPlaceholder(); };
  const onContent = (c: SegmentContent) => { setContent(c); refreshAfterEdit(); };
  // On a phone, changing segment must not add history steps (Back would walk through segments instead of panels).
  const openSegment = (id: string) => {
    if (!isMobile) { go(`/p/${projectId}/s/${id}`); return; }
    history.replaceState(history.state, '', `#/p/${projectId}/s/${id}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };

  // A cue picked in the Library (a file's preview): open its segment, put the playhead on it and scroll to it.
  const [showing, setShowing] = useState<{ segmentId: string; cueId: string } | null>(null);
  const showCue = (c: { segmentId: string; cueId: string }) => {
    setShowing({ segmentId: c.segmentId, cueId: c.cueId });
    showView('script');
    if (c.segmentId !== segmentId || docId) { if (c.segmentId !== segmentId) expectedNav.current = c.segmentId; openSegment(c.segmentId); }
  };

  // A citation the open document is asked to show; n makes asking twice for the same one count.
  const [spot, setSpot] = useState<(DocSpot & { docId: string; n: number }) | null>(null);
  const openDocument = (id: string, at?: DocSpot) => {
    if (playback.rec) { setError('Stop the recording first.'); return; }
    setSpot(at ? { ...at, docId: id, n: Date.now() } : null);
    showView('script'); // the centre panel
    if (!isMobile) { go(`/p/${projectId}/d/${id}`); return; }
    if (id === docId) return;
    history.replaceState(history.state, '', `#/p/${projectId}/d/${id}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };
  const openDocumentRef = useRef(openDocument); openDocumentRef.current = openDocument;

  // ---- playheads: one for each script view; the navigation bar shows that of the view shown ----
  const [playbacks] = useState(() => new Playbacks());
  useEffect(() => () => playbacks.dispose(), [playbacks]);
  const savedPos = useRef<Record<string, Pos>>({ ...saved0.pos });
  const storeOf = (t: ScriptTab) => playbacks.get(t.id, savedPos.current[t.id]);
  const playback = storeOf(scriptTab(views));
  const playbackRef = useRef(playback); playbackRef.current = playback;
  useEffect(() => { playbacks.keep(new Set(views.tabs.map((t) => t.id))); }, [playbacks, views.tabs]);

  // Showing another view. A script view comes back where its playhead is: it may have played on out of sight.
  const switchTo = (id: string, from: Views = viewsRef.current) => {
    if (playback.rec) { setError('Stop the recording first.'); return; }
    (document.activeElement as HTMLElement | null)?.blur?.();
    let next = activate(from, id);
    const t = activeTab(next);
    if (t.kind === 'script') {
      const s = storeOf(t), w = s.wantedSegment();
      if (w && w !== t.segmentId) { next = patchScript(next, t.id, { segmentId: w, at: undefined }); expectedNav.current = w; }
      if (s.playing) delete scrolls.current[t.id];
      if (t.id !== from.lastScript) setAudioEdit(null);
    }
    setViews(next); showView('script'); showAddress(next);
  };
  const switchRef = useRef(switchTo); switchRef.current = switchTo;
  const closeDocument = () => switchTo(viewsRef.current.lastScript);
  const closeView = (t: ViewTab) => {
    if (t.kind === 'script' && t.id === views.lastScript && playback.rec) { setError('Stop the recording first.'); return; }
    if (t.kind === 'doc' && dirtyDocs.has(t.docId) && !window.confirm('This document has unsaved changes. Close it and lose them?')) return;
    if (t.kind === 'doc') visitedDocs.current.delete(t.docId);
    const next = closeTabs(viewsRef.current, [t.id]);
    if (next.active === viewsRef.current.active) setViews(next); else switchTo(next.active, next);
  };
  const addView = () => {
    if (!canAddScript(viewsRef.current)) return;
    if (playback.rec) { setError('Stop the recording first.'); return; }
    const from = scriptTab(viewsRef.current), id = newTabId();
    const copy: ScriptTab = { ...from, id };
    if (playback.pos) savedPos.current[id] = playback.pos;
    if (scrolls.current[from.id] !== undefined) scrolls.current[id] = scrolls.current[from.id]!;
    shownSegments.current.set(id, copy.segmentId);
    switchTo(id, { ...viewsRef.current, tabs: [...viewsRef.current.tabs, copy] });
  };
  // Option+Tab (Alt+Q elsewhere than on a Mac) goes to the next view, with Shift to the one before.
  useEffect(() => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const key = (e: KeyboardEvent) => {
      const step = switchStep(e, mac);
      if (!step) return;
      e.preventDefault(); e.stopPropagation();
      if (!document.querySelector('.backdrop')) switchRef.current(neighbourId(viewsRef.current, step));
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  // A sound played from the Library: the bar takes the library layout, and the script waits where it was until "Return to script".
  const [lib] = useState(() => new LibraryPlayer());
  useEffect(() => () => lib.dispose(), [lib]);
  const libTrack = useSyncExternalStore(lib.subscribe, () => lib.track);
  const [libInfo, setLibInfo] = useState(false);
  useEffect(() => { if (!libTrack) setLibInfo(false); }, [libTrack]);
  const playLib = useCallback((t: LibTrack, startFrac?: number) => {
    if (playback.rec) { setError('Stop the recording first.'); return; } // the sound would go into the microphone
    playbacks.pauseAll();
    lib.play(t, startFrac);
  }, [playback, playbacks, lib]);
  useEffect(() => { if (docId) playbacks.pauseAll(); }, [docId, playbacks]);
  const [follow, setFollow] = useLocalState('rs.follow', true);
  useEffect(() => { playbacks.setHoldScene(!follow); }, [playbacks, follow]);
  const [editingN, setEditingN] = useState(0);
  const editing = editingN > 0;
  const setEditing = useCallback((on: boolean) => setEditingN((n) => Math.max(0, n + (on ? 1 : -1))), []);
  const contentRef = useRef(content); contentRef.current = content;
  const onContentRef = useRef(onContent); onContentRef.current = onContent;
  const [trim, setTrim] = useState<TrimRequest | null>(null);
  const record = useCallback((cueId: string) => {
    const c = contentRef.current;
    const si = c ? c.scenes.findIndex((s) => s.cues.some((q) => q.id === cueId)) : -1;
    if (!c || si < 0) return;
    lib.close();
    playbacks.pauseAll(playback); // the other views would be heard in the take
    const q = c.scenes[si]!.cues.find((x) => x.id === cueId)!;
    void recordTake({
      store: playback, cueId,
      seek: () => playback.seek({ segmentId: c.segment.id, scene: si, ms: q.startMs }),
      review: (take) => new Promise((resolve) => setTrim({ take, text: q.text, resolve })),
      upload: async (wav, mic) => {
        const from = `?device=${encodeURIComponent(mic.device)}&rate=${mic.rate}`;
        onContentRef.current(await uploadFile<SegmentContent>('POST', `/api/cues/${cueId}/recording${from}`, wav));
        window.dispatchEvent(new Event('library-changed'));
      },
      onError: setError,
    });
  }, [playback, playbacks, lib]);
  const nav = useMemo(() => ({ store: playback, setEditing, record }), [playback, setEditing, record]);
  const order = useMemo(() => (story ? story.chapters.flatMap((c) => c.segments.map((x) => x.id)) : []), [story]);
  useEffect(() => playbacks.setOrder(order), [playbacks, order]);
  const sub = playback.subscribe;
  const wanted = useSyncExternalStore(sub, () => playback.wantedSegment() ?? '');
  const curCue = useSyncExternalStore(sub, () => playback.currentCueId());
  const curScene = useSyncExternalStore(sub, () => playback.currentSceneId());
  // The Notes panel opens on the place the reader is at: the open segment's chapter, and the scene and cue under the playhead.
  const noteFocus = useMemo<NoteFocus>(() => {
    const seg = content?.segment;
    const sceneIdx = content ? content.scenes.findIndex((s) => s.id === curScene) : -1;
    const cueRow = content && curCue ? content.scenes.flatMap((s) => s.cues).find((c) => c.id === curCue) : undefined;
    return {
      chapterId: seg?.chapterId ?? null, segmentId: seg?.id ?? null,
      sceneId: sceneIdx >= 0 ? curScene : null, sceneNo: sceneIdx >= 0 ? content!.scenes[sceneIdx]!.position : null,
      cueId: cueRow && sceneIdx >= 0 ? cueRow.id : null,
      cueLabel: cueRow ? cueRow.text.replace(/\s+/g, ' ').trim().slice(0, 60) || null : null,
    };
  }, [content, curScene, curCue]);
  const shownFocus = useMemo<NoteFocus>(() => (docId ? { chapterId: null, segmentId: null, sceneId: null, sceneNo: null, cueId: null, cueLabel: null, documentId: docId } : noteFocus), [docId, noteFocus]);
  // For the open document, citations, links and headings are those of its text on screen, so that they show before it is saved.
  const [live, setLive] = useState<Record<string, LiveText>>({});
  const onLive = useCallback((id: string, t: LiveText | null) => setLive((was) => {
    if (t) return { ...was, [id]: t };
    const next = { ...was }; delete next[id]; return next;
  }), []);
  const shownReferences = useMemo(() => {
    const texts = Object.values(live).map((t) => ({ docId: t.docId, cited: new Set(t.keys) }));
    if (!texts.length) return references;
    return references.map((r) => {
      if (r.documentId) return r;
      return texts.reduce((now, t) => {
        const has = t.cited.has(foldKey(r.refKey));
        return has === now.citedIn.includes(t.docId) ? now : { ...now, citedIn: has ? [...now.citedIn, t.docId] : now.citedIn.filter((d) => d !== t.docId) };
      }, r);
    });
  }, [references, live]);
  const shownDocuments = useMemo(() => documents.map((g) => ({ ...g, documents: g.documents.map((d) => (live[d.id] ? { ...d, headings: live[d.id]!.headings, links: live[d.id]!.links } : d)) })), [documents, live]);
  const notesInfo = useMemo<NotesInfo>(() => ({ ...badgesOf(notes), references: shownReferences, documents: shownDocuments, openDocument: (id, at) => openDocumentRef.current(id, at),
    forTarget: (kind, id) => notes.filter((n) => n.target?.kind === kind && n.target.id === id && !n.rootNoteId && !n.deleted),
    readOnly: !!readOnly,
    setDone: async (noteId, done) => {
      try { await api('POST', `/api/notes/${noteId}/done`, { done }); await loadNotes(); void loadProject(); } catch (e) { setError(errorText(e)); }
    },
    show: (r) => { setNoteRequest({ ...r, n: Date.now() }); showView('notes'); }, add: (target, label) => setAddNote({ target, label }) }), [notes, shownReferences, shownDocuments, readOnly, loadNotes, loadProject, showView]);
  // Opening a segment yourself (index, address, back button) puts the playhead at its start. Moves the bar makes
  // itself are marked in `expectedNav` so they are not mistaken for that.
  const expectedNav = useRef<string | null>(null);
  useEffect(() => {
    if (!segmentId) return;
    if (resume.current && resume.current.segmentId === segmentId) { const r = resume.current; resume.current = null; resumeScroll.current = true; playback.seek(r); return; }
    resume.current = null;
    if (expectedNav.current === segmentId) { expectedNav.current = null; return; }
    if (playback.wantedSegment() !== segmentId) playback.jump(segmentId, 'start', false);
  }, [segmentId, playback]);
  // Follow: the open segment goes where the playhead goes (not while a cue is being edited).
  useEffect(() => {
    const w = playback.wantedSegment();
    if (follow && !editing && !docId && w && segmentId && w !== segmentId) { expectedNav.current = w; openSegment(w); }
  }, [follow, editing, wanted, segmentId]); // eslint-disable-line react-hooks/exhaustive-deps
  // The playhead's segment: the open one when its content is loaded, otherwise fetched for the bar alone.
  useEffect(() => {
    if (!wanted) return;
    if (content && content.segment.id === wanted) { playback.setData(toNav(content)); return; }
    if (follow && !editing) return; // the view is on its way there and supplies the content
    let live = true;
    api<SegmentContent>('GET', `/api/segments/${wanted}`).then((c) => live && playback.setData(toNav(c))).catch(() => undefined);
    return () => { live = false; };
  }, [wanted, content, follow, editing, playback]);
  // A view playing out of sight gets the content of the segments it moves into; when it stops, its tab takes its place.
  const fetching = useRef(new Set<string>());
  const feed = (id: string, store: PlaybackStore) => {
    if (id === viewsRef.current.lastScript || !store.pos && !store.pending) return;
    const w = store.wantedSegment();
    if (!w || (!store.pending && store.current())) return;
    if (contentRef.current?.segment.id === w) { store.setData(toNav(contentRef.current)); return; }
    if (fetching.current.has(`${id}|${w}`)) return;
    fetching.current.add(`${id}|${w}`);
    api<SegmentContent>('GET', `/api/segments/${w}`).then((c) => { if (store.wantedSegment() === w) store.setData(toNav(c)); })
      .catch(() => undefined).finally(() => fetching.current.delete(`${id}|${w}`));
  };
  playbacks.hooks = {
    changed: feed,
    stopped: (id, store) => {
      const w = store.wantedSegment();
      if (id === viewsRef.current.lastScript || !w || !store.pos) return;
      const seg = store.current();
      const at = seg && seg.id === w ? { scene: store.pos.scene + 1, label: seg.scenes[store.pos.scene]?.label ?? null } : undefined;
      delete scrolls.current[id]; shownSegments.current.set(id, w);
      queueMicrotask(() => setViews((v) => (id === v.lastScript ? v : patchScript(v, id, { segmentId: w, at }))));
    },
  };
  useEffect(() => { playbacks.forEach((s, id) => feed(id, s)); }, [views.lastScript]); // eslint-disable-line react-hooks/exhaustive-deps
  // Content shown (and edited) here also serves the other playheads that are in the same segment.
  useEffect(() => {
    if (content) playbacks.forEach((s) => { if (s !== playbackRef.current && s.wantedSegment() === content.segment.id) s.setData(toNav(content)); });
  }, [content, playbacks]);
  // The views, their places and scroll positions are saved in the browser.
  const saveViews = useRef(() => undefined as void);
  saveViews.current = () => {
    const v = viewsRef.current;
    playbacks.forEach((s, id) => { if (s.pos) savedPos.current[id] = s.pos; });
    const ids = new Set(v.tabs.map((t) => t.id));
    const only = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([id]) => ids.has(id)));
    // A view playing out of sight is saved where it has got to.
    const tabs = v.tabs.map((t) => { const at = t.kind === 'script' && t.id !== v.lastScript ? savedPos.current[t.id] : undefined; return t.kind === 'script' && at && at.segmentId !== t.segmentId ? { ...t, segmentId: at.segmentId, at: undefined } : t; });
    try { localStorage.setItem(viewsKey, JSON.stringify({ ...v, tabs, pos: only(savedPos.current), scroll: only(scrolls.current) })); } catch { /* ignore */ }
  };
  useEffect(() => { saveViews.current(); }, [views, wanted, curCue, curScene]);
  useLayoutEffect(() => { // before the playheads are let go
    const save = () => saveViews.current();
    window.addEventListener('pagehide', save);
    return () => { window.removeEventListener('pagehide', save); save(); };
  }, []);
  // Showing a script view brings back its scroll position.
  const shownKey = !docId && content && content.segment.id === segmentId ? `${views.lastScript}|${segmentId}` : null;
  const restored = useRef<string | null>(null);
  const holdFollow = useRef(false);
  const scrolled = useRef(''); // the place Follow last scrolled to
  useLayoutEffect(() => {
    if (docId) { restored.current = null; return; }
    const main = mainRef.current;
    if (!shownKey || !main || restored.current === shownKey) return;
    restored.current = shownKey;
    const top = scrolls.current[views.lastScript];
    main.scrollTop = top ?? 0;
    // Follow must not scroll away from it.
    holdFollow.current = false;
    if (top === undefined || playback.playing || !follow) return;
    const here = playback.currentCueId() || playback.currentSceneId();
    if (here) scrolled.current = `${follow}|${here}`; else holdFollow.current = true;
  }, [shownKey, docId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const main = mainRef.current;
    if (!main || !shownKey) return;
    const keep = () => { if (restored.current === shownKey && main.offsetParent) scrolls.current[viewsRef.current.lastScript] = main.scrollTop; };
    let timer: ReturnType<typeof setTimeout>;
    const onScroll = () => { keep(); clearTimeout(timer); timer = setTimeout(() => saveViews.current(), 300); };
    main.addEventListener('scroll', onScroll, { passive: true });
    return () => { main.removeEventListener('scroll', onScroll); clearTimeout(timer); };
  }, [shownKey]);
  // Remember the playhead's place; on opening, scroll to it once.
  useEffect(() => {
    const p = playback.pos;
    if (p) { try { localStorage.setItem(resumeKey, JSON.stringify({ segmentId: p.segmentId, scene: p.scene, ms: p.ms })); } catch { /* ignore */ } }
  }, [wanted, curCue, curScene, playback, resumeKey]);
  useEffect(() => {
    if (!resumeScroll.current) return;
    const el = (curCue && document.querySelector(`[data-cue-id="${curCue}"]`)) || (curScene && document.querySelector(`[data-scene-id="${curScene}"]`));
    if (el) { resumeScroll.current = false; (el as HTMLElement).scrollIntoView({ block: 'center' }); }
  }, [curCue, curScene, content]);
  // Follow: scroll to the cue (or empty scene) under the playhead when it changes, and when Follow is switched on.
  useEffect(() => {
    if (!follow || editing) return;
    const id = `${follow}|${curCue || curScene}`;
    if (holdFollow.current) { if (curCue || curScene) { holdFollow.current = false; scrolled.current = id; } return; }
    if (scrolled.current === id) return;
    const el = (curCue && document.querySelector(`[data-cue-id="${curCue}"]`)) || (curScene && document.querySelector(`[data-scene-id="${curScene}"]`));
    if (el) { scrolled.current = id; (el as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  }, [follow, editing, curCue, curScene, content]);
  useEffect(() => {
    if (!showing || !content || content.segment.id !== showing.segmentId) return;
    const si = content.scenes.findIndex((sc) => sc.cues.some((q) => q.id === showing.cueId));
    setShowing(null);
    if (si < 0) return;
    const q = content.scenes[si]!.cues.find((x) => x.id === showing.cueId)!;
    playback.seek({ segmentId: content.segment.id, scene: si, ms: q.startMs });
    setTimeout(() => (document.querySelector(`[data-cue-id="${showing.cueId}"]`) as HTMLElement | null)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);
  }, [showing, content, playback]);

  const renameTitle = async (kind: 'chapter' | 'segment', id: string, title: string) => {
    try { await api(`PATCH`, `/api/${kind === 'chapter' ? 'chapters' : 'segments'}/${id}`, { title }); await loadStory(); if (segmentId) setContent(await api<SegmentContent>('GET', `/api/segments/${segmentId}`)); }
    catch (e) { setError(errorText(e)); }
  };

  const [integrations, setIntegrations] = useState(false);
  const saveSnapshot = async () => {
    setSaving(true); setSaved(''); setError('');
    try { await api('POST', `/api/projects/${projectId}/snapshot`, {}); setSaved('Snapshot saved.'); await loadProject(); }
    catch (e: any) { setError(e.status === 404 ? 'Snapshots are not available yet.' : errorText(e)); }
    finally { setSaving(false); }
  };

  const leftShown = isMobile ? (mview === 'documents' ? 'documents' : 'script') : leftTab;

  if (error && !project) return <div className="page"><a href="#/">← Projects</a><p className="error">{error}</p></div>;
  if (!project || !story) return <div className="center muted">Loading…</div>;

  return (
    <ShowFileContext.Provider value={showFile}>
    <NavContext.Provider value={nav}>
    <ContentSink.Provider value={(c) => { if (content && c.segment.id === content.segment.id) onContent(c); else refreshAfterEdit(); }}>
    <LibPlayContext.Provider value={playLib}>
    <NotesContext.Provider value={notesInfo}>
    <PlaceholderContext.Provider value={placeholder}>
    <div className={'script' + (isMobile && landscape ? ' m-land' : '') + (isMobile && landscape && fullTimeline && !docId ? ' tl-on' : '')}>
      {isMobile ? (
        <header className="topbar mobile-top">
          <a href="#/" className="brand" title="Projects"><BlackbirdIcon /></a>
          <div className={'m-title' + (mview === 'characters' && dialog ? ' tap' : '')} onClick={() => { if (mview === 'characters' && dialog) closeEditor(!!dialog.then); }}><b>{mview === 'script' ? project.title : MOBILE_VIEWS.find((v) => v.id === mview)!.label}</b>
            {(mview !== 'script' || readOnly) && <span>{mview === 'script' ? 'view only' : project.title + (readOnly ? ' · view only' : '')}</span>}</div>
          <MenuButton className="m-menu" title="Menu" items={mobileMenu(mview, (v) => {
              if (v === 'characters' && mview === 'characters' && dialog) closeEditor(!!dialog.then);
              else { showView(v); if (v === 'script' && docId) closeDocument(); }
            }, {
            readOnly: !!readOnly, saving, status: project.dirtySince ? <ChangeCount n={project.changesSinceSnapshot} /> : ago(project.lastSnapshotAt), onSnapshot: () => void saveSnapshot(), onIntegrations: () => setIntegrations(true),
            onProject: () => go(`/p/${projectId}`), onProjects: () => go('/'), onAccount, onLogout })}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </MenuButton>
        </header>
      ) : (
      <header className="topbar">
        <a href="#/" className="brand" title="Projects"><BlackbirdIcon /></a>
        <a href={`#/p/${projectId}`}>{project.title}</a>
        {project.subtitle && <span className="topbar-sub" title={project.subtitle}>{project.subtitle}</span>}<span className="grow" />
        {error && <span className="error inline-error" onClick={() => setError('')}>{error}</span>}
        {saved && <span className="muted">{saved}</span>}
        <span className="muted small">{project.dirtySince ? 'Unsaved changes' : `Snapshot ${ago(project.lastSnapshotAt)}`}{readOnly && ' · view only'}</span>
        <MenuButton className="m-menu" title="Menu" items={[
          { label: 'Project properties', onClick: () => go(`/p/${projectId}`) },
          { label: 'All projects', onClick: () => go('/') },
          'sep',
          ...(readOnly ? [] : [{ label: saving ? 'Saving…' : 'Save snapshot', hint: project.dirtySince ? <ChangeCount n={project.changesSinceSnapshot} /> : ago(project.lastSnapshotAt), disabled: saving, onClick: () => void saveSnapshot() } as MenuItem]),
          { label: 'Integrations', onClick: () => setIntegrations(true) },
          'sep', ...accountItems(onAccount, onLogout),
        ]}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
        </MenuButton>
      </header>)}
      {integrations && <IntegrationsDialog projectId={projectId} onClose={() => setIntegrations(false)} />}
      {isMobile && (error || saved) && <div className={'m-banner ' + (error ? 'error' : 'muted')} onClick={() => { setError(''); setSaved(''); }}>{error || saved}</div>}
      <div className="script-body" data-mview={isMobile ? mview : undefined} style={{ '--lw': `${leftW}px`, '--rw': `${rightW}px` } as CSSProperties}>
        {!isMobile && <Splitter side="left" width={leftW} onChange={setLeftW} />}
        {!isMobile && <Splitter side="right" width={rightW} onChange={setRightW} />}
        <div className="story">
          <div className="tabs" role="tablist">
            {(['script', 'documents'] as const).map((t) => <button key={t} role="tab" aria-selected={leftShown === t} className={leftShown === t ? 'on' : ''} onClick={() => setLeftTab(t)}>{t === 'script' ? 'Script' : 'Documents'}</button>)}
          </div>
          {leftShown === 'script' ? <StoryIndex projectId={projectId} story={story} currentSegmentId={docId ? undefined : segmentId} readOnly={!!readOnly}
            onPick={() => showView('script')}
            onStory={setStory} onOpenSegment={openSegment} onError={setError} onChanged={() => { void loadProject(); void loadNotes(); if (segmentId) void api<SegmentContent>('GET', `/api/segments/${segmentId}`).then(setContent).catch(() => setContent(null)); }} />
          : <DocumentsIndex projectId={projectId} groups={documents} currentId={docId} readOnly={!!readOnly} onGroups={setDocuments} onOpen={openDocument}
            onDeleted={(ids) => {
              const gone = views.tabs.filter((t) => t.kind === 'doc' && ids.includes(t.docId)).map((t) => t.id);
              for (const id of ids) { visitedDocs.current.delete(id); unsaved.docs.delete(id); }
              if (!gone.length) return;
              const next = closeTabs(viewsRef.current, gone);
              if (next.active === viewsRef.current.active) setViews(next);
              else { switchTo(next.active, next); if (isMobile) showView('documents'); }
            }}
            onChanged={() => { void loadProject(); void loadNotes(); window.dispatchEvent(new Event('library-changed')); }} onError={setError} />}
        </div>
        <ViewTabs views={views} story={story} documents={documents} dirty={dirtyDocs} storeOf={storeOf} onClose={closeView} onAdd={addView}
          onPick={(t) => { if (t.id !== views.active) switchTo(t.id); else if (t.kind === 'script') mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' }); else showView('script'); }} />
        <main className={'center-col' + (docId ? ' off' : '')} ref={mainRef}>
          {content ? (
            <>
            <div className="doc">
              <div className="seg-titles">
              <TitleEdit className="chapter-title" value={content.segment.chapterTitle} disabled={!!readOnly} onSave={(v) => renameTitle('chapter', content.segment.chapterId, v)} />
              <TitleEdit className="segment-title" value={content.segment.title} disabled={!!readOnly} onSave={(v) => renameTitle('segment', content.segment.id, v)} />
              </div>
              <Writing content={content} characters={characters} readOnly={!!readOnly} onContent={onContent} onError={setError}
                onNewCharacter={(then) => { if (isMobile) showView('characters'); openEditor({ then }); }}
                onOpenCharacter={readOnly ? undefined : (c) => { if (isMobile) showView('characters'); openEditor({ character: c }); }} />
            </div>
            </>
          ) : <p className="muted">Select or add a segment.</p>}
        </main>
        {views.tabs.map((t) => t.kind === 'doc' && visitedDocs.current.has(t.docId) && <DocumentView key={t.docId} projectId={projectId} docId={t.docId} active={t.id === views.active}
          groups={documents} readOnly={!!readOnly} notes={notes} story={story} onClose={closeDocument} onGroups={setDocuments} onOpenDocument={openDocument}
          spot={spot?.docId === t.docId ? spot : null} onLive={onLive} onDirty={markDirty} onSaved={() => { void loadProject(); void loadNotes(); void loadDocuments(); }} />)}
        <RightPanel projectId={projectId} meId={me.user.id} characters={panelCharacters} readOnly={!!readOnly}
          onCharacters={() => { void loadCharacters(); void loadNotes(); void loadProject(); }} onError={setError} openDialog={openEditor}
          editor={dialog} allCharacters={characters}
          onCloseEditor={() => closeEditor(!!dialog?.then)}
          onEditorSaved={() => { void loadCharacters(); void loadNotes(); if (segmentId) void api<SegmentContent>('GET', `/api/segments/${segmentId}`).then(setContent); }}
          notes={notes} story={story} noteFocus={shownFocus} noteRequest={noteRequest} onNotesChanged={() => { void loadNotes(); void loadProject(); }} onAssetChanged={refreshAfterEdit} onOpenCue={showCue}
          libFocus={libFocus} onLibFocused={() => setLibFocus(null)}
          mobileTab={isMobile && (mview === 'characters' || mview === 'library' || mview === 'notes') ? mview : undefined} />
      </div>
      {content && project.type !== 'textbook' && fullTimeline && !docId && <Timeline follow={follow} characters={characters} content={content} readOnly={!!readOnly} onContent={onContent} onError={setError} audioEdit={audioEdit} onAudioEdit={setAudioEdit} />}
      {libTrack && libInfo && <FileInfoPanel file={libTrack} notes={notes} onClose={() => setLibInfo(false)} onError={setError}
        onOpenCue={(c) => { lib.close(); showCue(c); }} onShowNote={() => notesInfo.show({ assetId: libTrack.id })} />}
      {content && !docId && isMobile && !landscape && tlOpen && !audioEdit && project.type !== 'textbook' && <MobileLanesPanel content={content} readOnly={!!readOnly} onContent={onContent} onError={setError} onClose={() => setTlOpen(false)} />}
      {content && !docId && isMobile && audioEdit && !fullTimeline && <MobileAudioPanel content={content} edit={audioEdit} onEdit={setAudioEdit} onContent={onContent} onError={setError} onClose={() => setAudioEdit(null)} />}
      {(!docId || libTrack) && <NavBar store={playback} lib={lib} libInfo={{ open: libInfo, onToggle: () => setLibInfo((v) => !v) }} story={story} follow={follow} onFollow={setFollow} editing={editing} mobile={isMobile}
        timeline={project.type !== 'textbook' ? { open: tlOpen, onToggle: () => setTlOpen(!tlOpen) } : undefined} />}
      {addNote && <AddNoteDialog projectId={projectId} target={addNote.target} label={addNote.label} onClose={() => setAddNote(null)}
        onSaved={() => { void loadNotes(); void loadProject(); }} />}
      {trim && <TrimDialog req={trim} onDone={(keep) => { trim.resolve(keep); setTrim(null); }} />}
    </div>
    </PlaceholderContext.Provider>
    </NotesContext.Provider>
    </LibPlayContext.Provider>
    </ContentSink.Provider>
    </NavContext.Provider>
    </ShowFileContext.Provider>
  );
}

type MobileView = 'script' | 'index' | 'documents' | 'characters' | 'library' | 'notes';
const MOBILE_VIEWS: { id: MobileView; label: string }[] = [
  { id: 'script', label: 'Script' }, { id: 'index', label: 'Index' }, { id: 'documents', label: 'Documents' }, { id: 'characters', label: 'Characters' },
  { id: 'library', label: 'Library' }, { id: 'notes', label: 'Notes' },
];

/** The phone's menu: which panel fills the screen, then the actions the desktop top bar has. */
function mobileMenu(current: MobileView, show: (v: MobileView) => void, o: {
  readOnly: boolean; saving: boolean; status: ReactNode; onSnapshot: () => void; onIntegrations: () => void; onProject: () => void; onProjects: () => void; onAccount: () => void; onLogout: () => void;
}): MenuItem[] {
  return [
    ...MOBILE_VIEWS.map((v): MenuItem => ({ label: v.label, checked: v.id === current, onClick: () => show(v.id) })),
    'sep',
    { label: 'Project properties', onClick: o.onProject },
    { label: 'All projects', onClick: o.onProjects },
    'sep',
    ...(o.readOnly ? [] : [{ label: o.saving ? 'Saving…' : 'Save snapshot', hint: o.status, disabled: o.saving, onClick: o.onSnapshot } as MenuItem]),
    { label: 'Integrations', onClick: o.onIntegrations },
    'sep',
    ...accountItems(o.onAccount, o.onLogout),
  ];
}

function TitleEdit({ value, onSave, className, disabled }: { value: string; onSave: (v: string) => void; className: string; disabled: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  if (disabled) return <div className={className}>{value}</div>;
  return <input className={'inline ' + className} value={v} onChange={(e) => setV(e.target.value)}
    onBlur={() => v.trim() && v !== value && onSave(v.trim())} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

/** A draggable divider between a side panel and the writing panel; the width is remembered in the browser. */
function Splitter({ side, width, onChange }: { side: 'left' | 'right'; width: number; onChange: (w: number) => void }) {
  const start = (e: RPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = width;
    let latest = w0;
    const body = e.currentTarget.parentElement!;
    const move = (m: PointerEvent) => {
      const delta = side === 'left' ? m.clientX - x0 : x0 - m.clientX;
      latest = Math.max(180, Math.min(640, w0 + delta));
      body.style.setProperty(side === 'left' ? '--lw' : '--rw', `${latest}px`);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); onChange(latest); };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return <div className={'splitter sp-' + side} style={side === 'left' ? { left: `calc(var(--lw) - 3px)` } : { right: `calc(var(--rw) - 3px)` }}
    onPointerDown={start} onDoubleClick={() => onChange(side === 'left' ? 280 : 320)} title="Drag to resize (double-click to reset)" />;
}

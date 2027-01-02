import { tr } from './i18n.ts';
import { CostsContext, costsShown } from './costs.tsx';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as RPointerEvent, type ReactNode, useLayoutEffect } from 'react';
import { api, assetUrl, uploadFile } from './api.ts';
import { save } from './offline/outbox.ts';
import { OnlineSign } from './offline/OfflineUi.tsx';
import { useOutbox } from './offline/outbox.ts';
import { UndoButtons, type Undone } from './undo/UndoButtons.tsx';
import { isOnline, useOnline } from './offline/status.ts';
import { go, unsaved } from './App.tsx';
import { DocumentsIndex } from './DocumentsIndex.tsx';
import { DocumentView, type LiveText } from './DocumentView.tsx';
import type { Character, DocGroup, DocSpot, Edition, LibListing, Me, NoteFocus, NoteItem, NoteRequest, NoteTargetKind, ProjectCard, ReferenceItem, SegmentContent, Story } from './types.ts';
import { PermsContext, makePerms } from './permissions.tsx';
import { EditionCtx, chooseEdition, chosenEdition, editionParam } from './edition.ts';
import { NotesContext, badgesOf, type NotesInfo } from './notesContext.tsx';
import { AddNoteDialog } from './NotesPanel.tsx';
import { StoryIndex } from './StoryIndex.tsx';
import { usePanelWidth, useWidthSlide } from './panelWidths.ts';
import { holdUpdates } from './updates.ts';
import { Spinner } from './Spinner.tsx';
import { useSceneImport } from './ImportScene.tsx';
import { useScriptExport } from './SceneExport.tsx';
import type { ExportFormat } from './sceneExport.ts';
import { editionFileTitle, type ExportScope } from './scriptExport.ts';
import { foldKey } from '../../src/shared/documents.ts';
import { ScriptColumn } from './ScriptColumn.tsx';
import { AssistantIcon, ChevronIcon, FolderIcon, IndexIcon, NoteIcon, PageIcon, PersonIcon, QuillIcon } from './icons.tsx';
import { FlagIcon } from './Flagged.tsx';
import { PanelTabs } from './PanelTabs.tsx';
import { PlaceholderContext } from './characterArt.tsx';
import { AiContext, PickBar, useAiThreads } from './aiThreads.tsx';
import { RightPanel, type CharacterDialogState, type RightTab } from './RightPanel.tsx';
import { ShowFileContext, type FileRef } from './TakeInfo.tsx';
import type { LibFocus } from './Library.tsx';
import { ago, cueCountOrder, inOrder } from './format.ts';
import { BlackbirdIcon } from './Brand.tsx';
import { ChangeCount, Menu, MenuButton, Message, errorText, useIsLandscape, useIsMobile, useLocalState, type MenuItem } from './ui.tsx';
import { NavBar } from './NavBar.tsx';
import { MobileAudioPanel } from './MobileAudio.tsx';
import { accountItems } from './AccountMenu.tsx';
import { voiceProject } from './voiceStatus.ts';
import { onEditCueAudio, type AudioEdit } from './AudioSettings.tsx';
import { NavContext, type PlaybackStore } from './playback.ts';
import { toNav, type Pos } from './nav.ts';
import { CaptureContext, RecordCuePanel, useCaptureController } from './RecordCue.tsx';
import { useLandscapeLock } from './useLandscapeLock.ts';
import { Timeline, TimelinePlace } from './Timeline.tsx';
import { MobileLanesPanel } from './MobileLanes.tsx';
import { Playbacks } from './playbacks.ts';
import { ViewTabs } from './ViewTabs.tsx';
import { activate, activeTab, addScript, applyAddress, canAddScript, closeTabs, groupOf, groupsOf, hashOf, joinGroups, MIN_COLUMN, moveDivider, moveTab, neighbourId, newTabId, patchScript, readViews, scriptTab, shownIn, splitAt, type ScriptTab, type ViewTab, type Views } from './tabs.ts';
import { ViewLock, useLinkedViews } from './linkedViews.tsx';
import { LibPlayContext, LibraryPlayer, type LibTrack } from './libplayer.ts';
import { FileInfoPanel } from './Library.tsx';
import { IntegrationsDialog } from './Integrations.tsx';
import { ContentSink } from './contentSink.ts';
import { currentSection, useKeyboard } from './keys/useKeyboard.ts';
import type { Section } from './keys/moves.ts';
import { sendCueKey } from './keys/cueKeys.ts';
import { wrongSound } from './keys/wrong.ts';

/** The width of a folded side panel. */
const STRIP = 44;

export function ScriptView({ me, projectId, segmentId: routeSegment, docId: routeDoc, onAccount, onLogout }: { me: Me; projectId: string; segmentId?: string; docId?: string; onAccount: () => void; onLogout: () => void }) {
  // The open views (script views and documents), kept in the browser per project. The address follows the one shown.
  // The views are kept per project; each script view knows the edition its segment is in, so two views can show
  // two editions side by side. The edition chosen is the one of the script view last used (Bible, section 5, Editions).
  // The resume point is kept per edition: each edition has its own chapters and segments.
  const editionNow = chosenEdition(projectId);
  const viewsKey = `rs.tabs.${projectId}`;
  const [saved0] = useState(() => {
    let raw: string | null = null;
    try { raw = localStorage.getItem(viewsKey) ?? (editionNow ? localStorage.getItem(`${viewsKey}.${editionNow}`) : null); } catch { /* ignore */ }
    return { raw, ...readViews(raw) };
  });
  const [views, setViews] = useState<Views>(() => {
    const v = applyAddress({ tabs: saved0.tabs, active: saved0.active, lastScript: saved0.lastScript, recent: saved0.recent, locked: saved0.locked }, routeSegment, routeDoc);
    // Views from before editions per view, and the view in use, are in the edition shown.
    return editionNow ? { ...v, tabs: v.tabs.map((t) => (t.kind === 'script' && (!t.editionId || t.id === v.lastScript) ? { ...t, editionId: editionNow } : t)) } : v;
  });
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
  const showAddress = useCallback((v: Views) => {
    const hash = hashOf(projectId, activeTab(v));
    if (location.hash === hash) return;
    history.replaceState(history.state, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, [projectId]);
  unsaved.projectId = projectId;
  voiceProject(projectId);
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
  // The segments loaded for the script views, shared by them: an edit shows in both views of a segment.
  const [segments, setSegments] = useState<Record<string, SegmentContent>>({});
  const segmentsRef = useRef(segments); segmentsRef.current = segments;
  const setContent = useCallback((c: SegmentContent) => setSegments((was) => ({ ...was, [c.segment.id]: c })), []);
  const content = (segmentId && segments[segmentId]) || null;
  // Reads the segments on screen again.
  const reloadSegments = () => {
    const ids = new Set(viewsRef.current.tabs.flatMap((t) => (t.kind === 'script' && t.segmentId ? [t.segmentId] : [])));
    for (const id of ids) {
      void api<SegmentContent>('GET', `/api/segments/${id}`).then(setContent)
        .catch(() => setSegments((was) => { const next = { ...was }; delete next[id]; return next; }));
    }
  };
  // A take whose file is still being prepared (a recorded WAV getting its MP3 copy) shows as ready once the server is done:
  // its segment is read again every 2 s until none is left, so lists that need ready takes (the voice changer) see it.
  const preparing = Object.values(segments).filter((c) => c.scenes.some((sc) => sc.cues.some((q) => q.clips.some((k) => k.status === 'pending' || k.status === 'processing'))))
    .map((c) => c.segment.id).sort().join(',');
  useEffect(() => {
    if (!preparing) return;
    const t = setTimeout(() => {
      for (const id of preparing.split(',')) void api<SegmentContent>('GET', `/api/segments/${id}`).then(setContent).catch(() => undefined);
    }, 2000);
    return () => clearTimeout(t);
  }, [preparing, segments, setContent]);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [error, setError] = useState('');
  // Each tab of the side panels has its own width.
  const [rightTab, setRightTab] = useState<RightTab | null>(null);
  const [leftW, setLeftW] = usePanelWidth('rs.leftWidths', 'rs.leftW', leftTab, 280);
  const [rightW, setRightW] = usePanelWidth('rs.rightWidths', 'rs.rightW', rightTab, 320);
  const [leftFolded, setLeftFolded] = useLocalState('rs.leftFolded', false);
  const [rightFolded, setRightFolded] = useLocalState('rs.rightFolded', false);
  const bodyRef = useRef<HTMLDivElement>(null);
  useWidthSlide(bodyRef, '--lw', leftTab, leftW, leftFolded);
  useWidthSlide(bodyRef, '--rw', rightTab, rightW, rightFolded);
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
    const list = (await api<{ characters: Character[] }>('GET', `/api/projects/${projectId}/characters${editionParam(projectId)}`)).characters;
    if (charOrder.current?.projectId !== projectId) charOrder.current = { projectId, ids: cueCountOrder(list) };
    setCharacters(list);
  }, [projectId]);
  const panelCharacters = useMemo(() => inOrder(characters, charOrder.current?.ids ?? []), [characters]);
  const loadStory = useCallback(async () => setStory(await api<Story>('GET', `/api/projects/${projectId}/story${editionParam(projectId)}`)), [projectId]);
  // The editions the user can open, and the one shown: the browser's last choice, else the one remembered for the user.
  const [editions, setEditions] = useState<Edition[]>([]);
  useEffect(() => {
    void api<{ editions: Edition[]; chosen: string | null }>('GET', `/api/projects/${projectId}/editions`).then((r) => {
      setEditions(r.editions);
      const mine = chosenEdition(projectId);
      const want = mine && r.editions.some((e) => e.id === mine) ? mine : r.chosen ?? r.editions[0]?.id ?? null;
      if (want && want !== mine) chooseEdition(projectId, want); // shows the script in that edition
    }).catch(() => undefined);
  }, [projectId]);
  // The stories of other editions shown in a script view, for their labels (the index shows only the edition in use).
  const otherEditions = [...new Set(views.tabs.flatMap((t) => (t.kind === 'script' && t.editionId && t.editionId !== editionNow ? [t.editionId] : [])))].sort().join(',');
  const [otherStories, setOtherStories] = useState<Story[]>([]);
  const [storiesOf, setStoriesOf] = useState(''); // the editions whose stories are all there
  useEffect(() => {
    if (!otherEditions) { setOtherStories([]); setStoriesOf(''); return; }
    let live = true;
    void Promise.all(otherEditions.split(',').map((e) => api<Story>('GET', `/api/projects/${projectId}/story?edition=${encodeURIComponent(e)}`).catch(() => null)))
      .then((list) => { if (!live) return; setOtherStories(list.filter((x): x is Story => !!x)); setStoriesOf(list.every(Boolean) ? otherEditions : ''); });
    return () => { live = false; };
  }, [otherEditions, projectId]);
  const tabsStory = useMemo(() => (story && otherStories.length ? { ...story, chapters: [...story.chapters, ...otherStories.flatMap((o) => o.chapters)] } : story), [story, otherStories]);
  // Another edition: the script view in use moves to the same place in it; a second view stays as it is.
  const switchEdition = async (id: string) => {
    if (id === editionNow) return;
    const tab = scriptTab(viewsRef.current);
    let segment: string | undefined, cue: string | undefined;
    // Where the reader is: the cue under the playhead when it is on screen, else the first one in view.
    const here = tab.segmentId ? placeInView(new Set(segments[tab.segmentId]?.scenes.flatMap((s) => s.cues.map((c) => c.id))), curCue) : null;
    if (tab.segmentId) {
      try {
        const r = await api<{ segmentId: string | null; cueId?: string }>('GET', `/api/segments/${tab.segmentId}/counterpart?edition=${encodeURIComponent(id)}${here ? `&cue=${here.cueId}` : ''}`);
        segment = r.segmentId ?? undefined; cue = r.cueId;
      } catch { segment = undefined; }
    }
    arriving = segment && cue && here ? { projectId, editionId: id, segmentId: segment, cueId: cue, top: here.top } : null;
    viewsRef.current = patchScript(viewsRef.current, tab.id, { segmentId: segment, at: undefined, editionId: id });
    history.replaceState(history.state, '', hashOf(projectId, activeTab(viewsRef.current)));
    saveViews.current();
    void api('PUT', `/api/projects/${projectId}/edition-choice`, { edition: id }).catch(() => undefined);
    chooseEdition(projectId, id);
  };
  // A script view of another edition taken into use: the script shows that edition.
  const lastEdition = scriptTab(views).editionId;
  useEffect(() => {
    if (!lastEdition || !editionNow || lastEdition === editionNow) return;
    saveViews.current();
    void api('PUT', `/api/projects/${projectId}/edition-choice`, { edition: lastEdition }).catch(() => undefined);
    chooseEdition(projectId, lastEdition);
  }, [lastEdition]); // eslint-disable-line react-hooks/exhaustive-deps
  const [edMenu, setEdMenu] = useState<HTMLElement | null>(null);
  const shown = editions.find((e) => e.id === editionNow) ?? editions[0];
  // A header too tight for the project's title: the edition shows only its flag; tighter still, the title is cut short.
  const headerRef = useRef<HTMLElement>(null);
  const [edCompact, setEdCompact] = useState(false);
  const nameW = useRef(0);
  const checkHeader = () => {
    const h = headerRef.current;
    if (!h) return;
    const title = h.querySelector<HTMLElement>('.topbar-title, .m-title b');
    const name = h.querySelector<HTMLElement>('.edition-btn .ed-name');
    const grow = h.querySelector<HTMLElement>('.grow');
    // On a phone the online sign shares the title's line, so its width is not spare.
    const sign = h.querySelector<HTMLElement>('.m-line .online-sign');
    const spare = grow ? grow.offsetWidth : title?.parentElement ? title.parentElement.clientWidth - title.scrollWidth - (sign ? sign.offsetWidth : 0) : 0;
    if (name) nameW.current = name.offsetWidth + 8;
    const cut = !!title && title.scrollWidth > title.clientWidth + 1;
    setEdCompact((was) => (was ? cut || spare < nameW.current : cut));
  };
  const checkRef = useRef(checkHeader); checkRef.current = checkHeader;
  // Checked after every render (the editions arrive later than the title) and whenever the header changes size.
  useLayoutEffect(() => { checkRef.current(); });
  useEffect(() => {
    const h = headerRef.current;
    if (!h || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => checkRef.current());
    ro.observe(h);
    return () => ro.disconnect();
  }, [isMobile, !!project]); // eslint-disable-line react-hooks/exhaustive-deps
  const editionPicker = shown && (
    <span className="edition-pick">
      <button type="button" className="edition-btn" title={`${shown.languageLabel} · ${shown.title}${shown.nickname ? ` (${shown.nickname})` : ''}`} aria-haspopup="menu" aria-expanded={!!edMenu}
        onClick={(e) => setEdMenu(edMenu ? null : e.currentTarget)}>
        <span className="ed-flag" aria-hidden="true">{shown.flag}</span>
        {!edCompact && <span className="ed-name">{shown.nickname || shown.title}</span>}
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {edMenu && <Menu anchor={edMenu} items={[]} className="edition-menu" onClose={() => setEdMenu(null)}>
        {editions.map((e) => <button key={e.id} type="button" role="menuitem" className={'edition-item' + (e.id === shown.id ? ' on' : '')} title={e.languageLabel}
          onClick={() => { setEdMenu(null); void switchEdition(e.id); }}>
          <span className="ed-flag" aria-hidden="true">{e.flag}</span>
          <span className="ed-text"><span className="ed-title">{e.title}</span>{e.nickname && <span className="ed-nick">{e.nickname}</span>}</span>
        </button>)}
      </Menu>}
    </span>);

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
  // Edits made offline reached the server: show what it made of them (the real timing, lanes and ids).
  const reloadRef = useRef(() => {}); reloadRef.current = () => { void loadStory().catch(() => undefined); reloadSegments(); void loadDocuments(); };
  useEffect(() => { const h = () => reloadRef.current(); window.addEventListener('offline-synced', h); return () => window.removeEventListener('offline-synced', h); }, []);

  // Where the script stopped last time (the playhead's place), kept in the browser per project: opening the project returns
  // there. Saved views carry each its own place instead.
  const resumeKey = `rs.resume.${projectId}${editionNow ? `.${editionNow}` : ''}`;
  const resume = useRef<Pos | null>((() => { if (saved0.raw) return null; try { const r = JSON.parse(localStorage.getItem(resumeKey) ?? 'null'); return r && typeof r.segmentId === 'string' && Number.isFinite(r.scene) && Number.isFinite(r.ms) ? (r as Pos) : null; } catch { return null; } })());
  // A script view without a segment, or with one that is gone, shows the one the script stopped in, or the first one.
  useEffect(() => {
    if (!story) return;
    const all = story.chapters.flatMap((c) => c.segments);
    const known = new Set(all.map((s) => s.id));
    const first = all.find((s) => s.id === resume.current?.segmentId) ?? all[0];
    let next = viewsRef.current;
    for (const t of next.tabs) {
      if (t.kind !== 'script' || (t.segmentId && known.has(t.segmentId)) || (!first && !t.segmentId)) continue;
      if (editionNow && t.editionId && t.editionId !== editionNow && t.segmentId) continue; // a view of another edition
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
  const [tlDesk, setTlDesk] = useLocalState('rs.timelineOpen', true);
  // A phone keeps its own switch, closed at first: upright it opens the lane levels, sideways the timeline.
  const [tlPhone, setTlPhone] = useLocalState('rs.timelineOpenPhone', false);
  const tlOpen = isMobile ? tlPhone : tlDesk;
  const setTlOpen = isMobile ? setTlPhone : setTlDesk;
  const landscape = useIsLandscape();
  useLandscapeLock(isMobile && tlOpen);
  const fullTimeline = tlOpen && (!isMobile || landscape);
  // A cue open for audio editing in the timeline (a button of the audio settings, a double click on the cue there).
  const [audioEdit, setAudioEdit] = useState<AudioEdit | null>(null);
  useEffect(() => onEditCueAudio((e) => {
    if (!isMobileRef.current && !tlOpen) setTlOpen(true);
    setAudioEdit(e);
  }), [tlOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setAudioEdit(null), [segmentId]);
  // What this member may do here: the role in the edition on screen (an author's applies everywhere).
  const perms = useMemo(() => {
    const ed = editions.find((e) => e.id === editionNow);
    return makePerms(project?.memberRole === 'author' ? 'author' : (ed?.myRole ?? project?.memberRole), ed?.myCharacterIds);
  }, [editions, editionNow, project?.memberRole]);
  const viewOnly = !perms.can('script.edit') && !perms.can('script.translate') && !perms.can('take.add');
  const readOnly = !perms.can('script.edit'); // the script's structure; text, takes and notes have their own permissions
  // The project's character placeholder (an image called profile_placeholder in the Characters folder).
  const [placeholder, setPlaceholder] = useState<string | null>(null);
  const loadPlaceholder = useCallback(() => {
    void api<LibListing>('GET', `/api/projects/${projectId}/library?folder=Characters`).then((l) => {
      const f = l.files.find((x) => x.kind === 'image' && x.name.replace(/\.[^.]+$/, '').toLowerCase() === 'profile_placeholder');
      setPlaceholder(f ? assetUrl(f.id, f.hasLightweight) : null);
    }).catch(() => undefined);
  }, [projectId]);
  useEffect(loadPlaceholder, [loadPlaceholder]);
  const refreshAfterEdit = () => { void loadProject(); void loadStory(); void loadNotes(); loadPlaceholder(); };
  /**
   * After a cue gets new audio (a take generated, recorded, uploaded or chosen), the script plays from that cue (2026-12-02).
   * Only for one cue at a time, so a batch (Generate speeches) does not keep moving the playhead.
   */
  const playChanged = (was: SegmentContent | undefined, c: SegmentContent) => {
    if (!was) return;
    const before = new Map(was.scenes.flatMap((sc) => sc.cues).map((q) => [q.id, q.clipId]));
    const changed: { scene: number; ms: number }[] = [];
    c.scenes.forEach((sc, si) => sc.cues.forEach((q) => { if (q.clipId && before.has(q.id) && before.get(q.id) !== q.clipId) changed.push({ scene: si, ms: q.startMs }); }));
    if (changed.length !== 1) return;
    const at = changed[0]!;
    const go = (tries: number) => {
      const store = playbackNow.current;
      if (store.wantedSegment() !== c.segment.id) return;
      if (store.rec) { if (tries > 0) setTimeout(() => go(tries - 1), 100); return; } // the recording panel is still closing
      store.seek({ segmentId: c.segment.id, scene: at.scene, ms: at.ms });
      store.play();
    };
    setTimeout(() => go(20), 0);
  };
  const onContent = (c: SegmentContent, autoPlay = true) => {
    if (autoPlay) playChanged(segmentsRef.current[c.segment.id], c);
    setContent(c); refreshAfterEdit();
  };
  // On a phone, changing segment must not add history steps (Back would walk through segments instead of panels).
  const openSegment = (id: string) => {
    if (!isMobile) { go(`/p/${projectId}/s/${id}`); return; }
    history.replaceState(history.state, '', `#/p/${projectId}/s/${id}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };

  /** Puts the script on a scene. */
  const openScene = (id: string, sceneId: string) => {
    if (playback.rec) { setError(tr('Stop the recording first.')); return; }
    setJumping({ tabId: viewsRef.current.lastScript, segmentId: id, sceneId });
    if (id !== segmentId || docId) openSegment(id);
    showView('script');
  };
  // "Import scene", from the index and from a segment's title.
  const [reveal, setReveal] = useState<string | null>(null);
  const openSceneRef = useRef(openScene); openSceneRef.current = openScene; // the import may end long after it was asked for
  const sceneImport = useSceneImport({ characters, references, onDone: (id, c) => {
    setContent(c); // the new scene is there when the view is sent to it
    setReveal(id);
    void loadCharacters(); void loadProject(); void loadNotes(); window.dispatchEvent(new Event('library-changed'));
    void loadStory().catch((e) => setError(errorText(e)));
    if (c.created) openSceneRef.current(id, c.created);
  } });

  // A cue picked in the Library (a file's preview): open its segment, put the playhead on it and scroll to it. After a change
  // of edition, the pair of the cue the reader was at.
  const [showing, setShowing] = useState<{ segmentId: string; cueId: string; /** Put there at once, this far from the top of the view. */ top?: number } | null>(() => (arriving?.projectId === projectId && arriving.editionId === editionNow ? arriving : null));
  useEffect(() => { arriving = null; }, []);
  const showCue = (c: { segmentId: string; cueId: string }, stay = false) => {
    setShowing({ segmentId: c.segmentId, cueId: c.cueId });
    if (!stay) showView('script');
    if (c.segmentId !== segmentId || docId) openSegment(c.segmentId);
  };

  // "Export" of a chapter or a segment, from the index.
  const scriptExport = useScriptExport({ projectId, onError: setError, onShow: (_, at) => showCue(at) });
  const exportOf = (edition: Edition | undefined) => (scope: ExportScope, format: ExportFormat) => scriptExport.ask({ editionId: edition?.id ?? editionNow, title: edition?.title ?? project?.title ?? '', subtitle: edition?.subtitle, fileTitle: edition ? editionFileTitle(edition) : project?.title ?? '', scope }, format);

  // A place picked elsewhere (the To translate list in Project Overview): a cue, or a character to open.
  useEffect(() => {
    let g: { projectId: string; segmentId?: string; cueId?: string; characterId?: string } | null = null;
    try { g = JSON.parse(sessionStorage.getItem('rs.goto') ?? 'null'); } catch { g = null; }
    if (!g || g.projectId !== projectId) return;
    if (g.characterId) {
      if (!characters.length) return;
      sessionStorage.removeItem('rs.goto');
      const c = characters.find((x) => x.id === g!.characterId);
      if (c) openEditor({ character: c });
    } else if (g.segmentId && g.cueId) {
      sessionStorage.removeItem('rs.goto');
      showCue({ segmentId: g.segmentId, cueId: g.cueId });
    }
  }, [characters, projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // A scene picked in a view's tab or in the index; it waits until its segment is the one in the view.
  const [jumping, setJumping] = useState<{ tabId: string; segmentId: string; sceneId: string } | null>(null);

  // A citation the open document is asked to show; n makes asking twice for the same one count.
  const [spot, setSpot] = useState<(DocSpot & { docId: string; n: number }) | null>(null);
  const openDocument = (id: string, at?: DocSpot) => {
    if (playback.rec) { setError(tr('Stop the recording first.')); return; }
    setSpot(at ? { ...at, docId: id, n: Date.now() } : null);
    showView('script'); // the centre panel
    if (!isMobile) { go(`/p/${projectId}/d/${id}`); return; }
    if (id === docId) return;
    history.replaceState(history.state, '', `#/p/${projectId}/d/${id}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };
  const openDocumentRef = useRef(openDocument); openDocumentRef.current = openDocument;

  // ---- split: each group of views has its own column, when there is room for all ----
  const [centreEl, setCentreEl] = useState<HTMLDivElement | null>(null);
  const [centreWidth, setCentreWidth] = useState(0);
  useLayoutEffect(() => {
    if (!centreEl) return;
    const measure = () => setCentreWidth(centreEl.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(centreEl);
    return () => ro.disconnect();
  }, [centreEl]);
  const groups = groupsOf(views);
  // A phone, or a window too narrow for the groups, shows them as one; they return when there is room.
  const room = isMobile ? 1 : Math.floor(centreWidth / MIN_COLUMN);
  const splitOn = groups.length > 1 && groups.length <= room;
  // The views on screen.
  const visible = new Set(splitOn ? groups.map((g) => shownIn(views, g)) : [views.active]);
  for (const t of views.tabs) if (t.kind === 'doc' && visible.has(t.id)) visitedDocs.current.add(t.docId);
  // With no script on screen the script stops; beside a document, it goes on.
  const covered = !views.tabs.some((t) => t.kind === 'script' && visible.has(t.id));
  // The columns' shares of the width, once a divider was moved; not saved, and another number of groups starts even.
  const [shares, setShares] = useState<number[] | null>(null);
  if (shares && shares.length !== groups.length) setShares(null);

  // ---- playheads: one for each script view; the navigation bar shows that of the view shown ----
  const [playbacks] = useState(() => new Playbacks());
  useEffect(() => () => playbacks.dispose(), [playbacks]);
  const savedPos = useRef<Record<string, Pos>>({ ...saved0.pos });
  // Without saved views, the first one starts where the script stopped.
  const storeOf = (t: ScriptTab) => {
    const r = resume.current;
    return playbacks.get(t.id, savedPos.current[t.id] ?? (r && (!t.segmentId || t.segmentId === r.segmentId) ? r : undefined));
  };
  useEffect(() => { if (content) resume.current = null; }, [content]);
  const playback = storeOf(scriptTab(views));
  const playbackRef = useRef(playback); playbackRef.current = playback;
  useEffect(() => { playbacks.keep(new Set(views.tabs.map((t) => t.id))); }, [playbacks, views.tabs]);

  // Showing another view, or turning to one that stands beside the one in use.
  const switchTo = (id: string, from: Views = viewsRef.current) => {
    if (playback.rec) { setError(tr('Stop the recording first.')); return; }
    (document.activeElement as HTMLElement | null)?.blur?.();
    const next = activate(from, id);
    if (next.lastScript !== from.lastScript) setAudioEdit(null);
    setViews(next); showView('script'); showAddress(next);
  };
  /** A view side by side with others was clicked: it becomes the one in use, without moving anything. */
  const focusView = (id: string) => {
    const was = viewsRef.current;
    if (!splitOn || was.active === id) return;
    const next = activate(was, id);
    if (next.lastScript !== was.lastScript) {
      if (playback.rec) return; // the bar stays with the take
      setAudioEdit(null);
    }
    viewsRef.current = next; setViews(next); showAddress(next);
  };
  const switchRef = useRef(switchTo); switchRef.current = switchTo;
  const closeDocument = () => switchTo(viewsRef.current.lastScript);
  const closeView = (t: ViewTab) => {
    if (t.kind === 'script' && t.id === views.lastScript && playback.rec) { setError(tr('Stop the recording first.')); return; }
    if (t.kind === 'doc' && dirtyDocs.has(t.docId) && !window.confirm(tr('This document has unsaved changes. Close it and lose them?'))) return;
    if (t.kind === 'doc') visitedDocs.current.delete(t.docId);
    const next = closeTabs(viewsRef.current, [t.id]);
    if (next.active === viewsRef.current.active) setViews(next); else switchTo(next.active, next);
  };
  const addView = () => {
    if (!canAddScript(viewsRef.current)) return;
    if (playback.rec) { setError(tr('Stop the recording first.')); return; }
    const from = scriptTab(viewsRef.current), id = newTabId();
    const copy: ScriptTab = { ...from, id };
    if (playback.pos) savedPos.current[id] = playback.pos;
    if (scrolls.current[from.id] !== undefined) scrolls.current[id] = scrolls.current[from.id]!;
    switchTo(id, addScript(viewsRef.current, copy));
  };
  // A sound played from the Library: the bar takes the library layout, and the script waits where it was until "Return to script".
  const [lib] = useState(() => new LibraryPlayer());
  useEffect(() => () => lib.dispose(), [lib]);
  const libTrack = useSyncExternalStore(lib.subscribe, () => lib.track);
  const [libInfo, setLibInfo] = useState(false);
  useEffect(() => { if (!libTrack) setLibInfo(false); }, [libTrack]);
  // The panel the sound was played from: "Return" (Esc) goes back to its file there.
  const soundFrom = useRef<'library' | 'characters' | null>(null);
  // A document in front does not stop the script: what is playing goes on, and the bar stays.
  const playLib = useCallback((t: LibTrack, startFrac?: number) => {
    if (playback.rec) { setError(tr('Stop the recording first.')); return; } // the sound would go into the microphone
    playbacks.pauseAll();
    const from = currentSection();
    soundFrom.current = from === 'library' || from === 'characters' ? from : null;
    lib.play(t, startFrac);
  }, [playback, playbacks, lib]);
  const [follow, setFollow] = useLocalState('rs.follow', true);
  const [autoNext, setAutoNext] = useLocalState('rs.autoNext', true);
  const [windowFollows, setWindowFollows] = useLocalState('rs.timelineFollows', true);
  // Before the views' own effects, which move their playheads. Without "next scene", playback stops where the scene ends.
  useLayoutEffect(() => { playbacks.setHoldScene(!autoNext); }, [playbacks, autoNext]);
  const [editingN, setEditingN] = useState(0);
  const editing = editingN > 0;
  useEffect(() => (editingN > 0 ? holdUpdates() : undefined), [editingN > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const setEditing = useCallback((on: boolean) => setEditingN((n) => Math.max(0, n + (on ? 1 : -1))), []);
  const contentRef = useRef(content); contentRef.current = content;
  const playbackNow = useRef(playback); playbackNow.current = playback;
  const onContentRef = useRef(onContent); onContentRef.current = onContent;
  const capture = useCaptureController({
    // Nothing else may sound or record while the microphone is open.
    prepare: () => {
      if (playbackNow.current.rec) { setError(tr('Stop the recording first.')); return false; }
      lib.close(); playbacks.pauseAll(); return true;
    },
    onContent: (c) => { if (segmentsRef.current[c.segment.id]) onContentRef.current(c); else refreshAfterEdit(); },
    onError: setError,
    perms,
  });
  const { recordTake } = capture;
  // A take for a cue. From the timeline the playhead runs along from the cue's start, with the other lanes sounding.
  const record = useCallback((cueId: string, fromTimeline?: boolean) => {
    const store = playbackNow.current, c = contentRef.current;
    const si = c ? c.scenes.findIndex((s) => s.cues.some((q) => q.id === cueId)) : -1;
    if (!c || si < 0) return;
    if (store.rec) { setError(tr('Stop the recording first.')); return; }
    lib.close();
    playbacks.pauseAll(fromTimeline ? store : undefined); // anything else would be heard in the take
    const q = c.scenes[si]!.cues.find((x) => x.id === cueId)!;
    if (!fromTimeline) { store.pause(); recordTake({ cueId, text: q.text }); return; }
    const start = { segmentId: c.segment.id, scene: si, ms: q.startMs };
    const sync = {
      run: (ms: number) => { store.setRec({ cueId, phase: 'rec' }); store.seekInto(start, ms); store.play(); },
      hold: () => { store.pause(); store.setRec({ cueId, phase: 'paused' }); },
      seek: (ms: number) => store.seekInto(start, ms),
      end: () => { store.pause(); store.setRec(null); },
    };
    store.pause(); store.seek(start);
    recordTake({ cueId, timeline: { text: q.text, sync } });
  }, [playbacks, lib, recordTake]);
  const nav = useMemo(() => ({ store: playback, setEditing, record }), [playback, setEditing, record]);
  const online = useOnline();
  const order = useMemo(() => (story ? story.chapters.flatMap((c) => c.segments.map((x) => x.id)) : []), [story]);
  const otherOrders = useMemo(() => otherStories.map((o) => o.chapters.flatMap((c) => c.segments.map((x) => x.id))), [otherStories]);
  useLayoutEffect(() => playbacks.setOrder(order, otherOrders, storiesOf === otherEditions), [playbacks, order, otherOrders, storiesOf, otherEditions]);
  // Two script views side by side in linked segments of two editions: a lock on the line between them makes them move together.
  const mate = splitOn ? views.tabs.find((t): t is ScriptTab => t.kind === 'script' && t.id !== views.lastScript) : undefined;
  const lead = scriptTab(views);
  const beside = mate?.editionId && editionNow && mate.editionId !== editionNow && Math.abs(groupOf(mate) - groupOf(lead)) === 1
    && visible.has(mate.id) && visible.has(lead.id) ? mate : null;
  const linksNow = useMemo(() => (beside ? [lead.segmentId, beside.segmentId].map((id) => [
    tabsStory?.chapters.flatMap((c) => c.segments).find((x) => x.id === id)?.sourceId,
    (id && segments[id]?.scenes.flatMap((sc) => sc.cues.map((q) => `${q.id}:${q.sourceId ?? ''}`)).join()) || '',
  ].join()).join('|') + `|${online}` : ''), [beside, lead.segmentId, tabsStory, segments, online]);
  const lockShown = useLinkedViews({ store: playback, segmentId: lead.segmentId }, beside && { store: storeOf(beside), segmentId: beside.segmentId, editionId: beside.editionId! }, !!views.locked, linksNow);
  const sub = playback.subscribe;
  const wanted = useSyncExternalStore(sub, () => playback.wantedSegment() ?? '');
  const curCue = useSyncExternalStore(sub, () => playback.currentCueId());
  const curScene = useSyncExternalStore(sub, () => playback.currentSceneId());
  // The characters who speak in the scene under the playhead, with their number of cues there (Characters tab, "only the ones present").
  const sceneCast = useMemo(() => {
    const sc = content?.scenes.find((x) => x.id === curScene);
    if (!sc) return null;
    const m = new Map<string, number>();
    for (const c of sc.cues) if (c.type === 'speech' && c.characterId) m.set(c.characterId, (m.get(c.characterId) ?? 0) + 1);
    return m;
  }, [content, curScene]);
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
    readOnly: !perms.can('notes.comment') || !online, // notes are written online
    setDone: async (noteId, done) => {
      try { await api('POST', `/api/notes/${noteId}/done`, { done }); await loadNotes(); void loadProject(); } catch (e) { setError(errorText(e)); }
    },
    show: (r) => { setNoteRequest({ ...r, n: Date.now() }); showView('notes'); }, add: (target, label) => setAddNote({ target, label }) }), [notes, shownReferences, shownDocuments, perms, loadNotes, loadProject, showView, online]);
  const ai = useAiThreads(projectId, editionNow ?? null, perms.can('assistants.use'), () => showView('assistants'), () => { refreshAfterEdit(); reloadSegments(); void loadNotes(); }, editions, (id) => void switchEdition(id));
  // The views, their places and scroll positions are saved in the browser.
  const saveViews = useRef(() => undefined as void);
  saveViews.current = () => {
    const v = viewsRef.current;
    playbacks.forEach((s, id) => { if (s.pos) savedPos.current[id] = s.pos; });
    const ids = new Set(v.tabs.map((t) => t.id));
    const only = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([id]) => ids.has(id)));
    try { localStorage.setItem(viewsKey, JSON.stringify({ ...v, pos: only(savedPos.current), scroll: only(scrolls.current) })); } catch { /* ignore */ }
  };
  useEffect(() => { saveViews.current(); }, [views, wanted, curCue, curScene]);
  useLayoutEffect(() => { // before the playheads are let go
    const save = () => saveViews.current();
    window.addEventListener('pagehide', save);
    return () => { window.removeEventListener('pagehide', save); save(); };
  }, []);
  // Remember the playhead's place.
  useEffect(() => {
    const p = playback.pos;
    if (p) { try { localStorage.setItem(resumeKey, JSON.stringify({ segmentId: p.segmentId, scene: p.scene, ms: p.ms })); } catch { /* ignore */ } }
  }, [wanted, curCue, curScene, playback, resumeKey]);

  const renameTitle = async (kind: 'chapter' | 'segment', id: string, title: string) => {
    try { await save('PATCH', `/api/${kind === 'chapter' ? 'chapters' : 'segments'}/${id}`, { title }, { projectId }); await loadStory(); reloadSegments(); }
    catch (e) { setError(errorText(e)); }
  };

  // Undo and redo (web/src/undo): after a step the script, its notes and the files are read again, and the place it changed is shown.
  const { ops: waitingOps } = useOutbox();
  const recNow = useSyncExternalStore(playback.subscribe, () => !!playback.rec);
  const undone = (u: Undone) => {
    refreshAfterEdit(); void loadCharacters(); reloadSegments();
    if (u.files) window.dispatchEvent(new Event('library-changed'));
    if (u.last.segmentId && u.last.cueId && u.segmentIds.includes(u.last.segmentId)) {
      const { segmentId: at, cueId } = u.last;
      void api<SegmentContent>('GET', `/api/segments/${at}`).then((c) => {
        setContent(c);
        if (c.scenes.some((sc) => sc.cues.some((q) => q.id === cueId))) showCue({ segmentId: at, cueId });
      }).catch(() => undefined);
    }
  };
  // The keyboard goes from part to part of the page (desktop). A panel on the right is asked for as a note or a file is.
  const timelineOn = !!content && project?.type !== 'textbook' && fullTimeline && !covered;
  const [rightGo, setRightGo] = useState<{ tab: RightTab; n: number } | null>(null);
  const keyboardTo = useKeyboard({
    enabled: !isMobile,
    timeline: timelineOn,
    busy: () => !!playbackNow.current.rec || !!capture.target,
    there: (s) => (s === 'timeline' ? timelineOn : s === 'assistants' ? perms.can('assistants.use') : true),
    show: (s: Section) => {
      if (s === 'index' || s === 'documents') { setLeftTab(s === 'index' ? 'script' : 'documents'); setLeftFolded(false); }
      else if (s === 'assistants' || s === 'characters' || s === 'flagged' || s === 'library' || s === 'notes') setRightGo({ tab: s, n: Date.now() });
    },
    switchView: (step) => { const to = neighbourId(viewsRef.current, step); if (to !== viewsRef.current.active) switchRef.current(to); },
    store: () => (lib.track || activeTab(viewsRef.current).kind !== 'script' ? null : playbackNow.current),
    viewId: () => viewsRef.current.active,
    onCue: (act) => {
      const store = playbackNow.current;
      if (!sendCueKey({ act, cueId: store.currentCueId(), sceneId: store.currentSceneId(), viewId: viewsRef.current.active })) wrongSound();
    },
    leaveSound: () => leaveSound(),
  });
  // Opening the timeline takes the keyboard into it (not when it was open already, as when the page loads or a document leaves the front).
  const tlWasOpen = useRef(tlOpen);
  useEffect(() => {
    const opened = tlOpen && !tlWasOpen.current;
    tlWasOpen.current = tlOpen;
    if (opened && timelineOn && !isMobile) keyboardTo('timeline');
  }, [tlOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const leaveSound = () => {
    const file = lib.track, from = soundFrom.current;
    if (!file) return false;
    lib.close();
    if (from && !isMobile) keyboardTo(from, file.id);
    return true;
  };

  const undoTools = viewOnly ? null : (
    <UndoButtons projectId={projectId} editionId={editionNow ?? null} onDone={undone} onError={setError}
      blocked={!online ? tr('Undo and redo need a connection.') : waitingOps.length ? tr('Undo and redo wait until the offline edits are sent.') : recNow ? tr('Stop the recording first.') : editing ? tr('Save or discard the text you are editing first.') : null} />);

  const [integrations, setIntegrations] = useState(false);
  // The burger's counter: authors and editors see the changes since the last snapshot; a voice actor the speeches
  // still to record in this edition (microphone), a translator what is still to translate (pencil).
  const staff = perms.role === 'author' || perms.role === 'editor';
  const workKind = perms.role === 'voice_actor' ? 'record' : perms.role === 'translator' ? 'translate' : null;
  const [workLeft, setWorkLeft] = useState(0);
  useEffect(() => {
    if (!workKind || !editionNow) { setWorkLeft(0); return; }
    let live = true;
    void api<{ cues: unknown[]; characters?: unknown[] }>('GET', `/api/editions/${editionNow}/${workKind === 'record' ? 'to-record' : 'to-translate'}`)
      .then((r) => { if (live) setWorkLeft(r.cues.length + (r.characters?.length ?? 0)); }).catch(() => undefined);
    return () => { live = false; };
  }, [workKind, editionNow, story]);
  const workTitle = workKind === 'record' ? (workLeft === 1 ? tr('{0} speech to record', workLeft) : tr('{0} speeches to record', workLeft)) : tr('{0} to translate', workLeft);
  const workHint = workKind && workLeft > 0 ? <WorkCount n={workLeft} kind={workKind} title={workTitle} /> : undefined;
  const changes = project?.dirtySince ? project.changesSinceSnapshot : 0;
  const burgerBadge = staff ? (changes > 0 && <span className="burger-badge" title={(changes === 1 ? tr('{0} saved change since the last snapshot', changes) : tr('{0} saved changes since the last snapshot', changes))}>{changes > 99 ? '99+' : changes}</span>)
    : workKind && workLeft > 0 ? <span className="burger-badge" title={workTitle}>{workLeft > 99 ? '99+' : workLeft}</span> : null;
  const saveSnapshot = async () => {
    setSaving(true); setSaved(''); setError('');
    try { await api('POST', `/api/projects/${projectId}/snapshot`, {}); setSaved(tr('Snapshot saved.')); await loadProject(); }
    catch (e: any) { setError(e.status === 404 ? tr('Snapshots are not available yet.') : errorText(e)); }
    finally { setSaving(false); }
  };

  const leftShown = isMobile ? (mview === 'documents' ? 'documents' : 'script') : leftTab;
  const foldLeft = !isMobile && leftFolded, foldRight = !isMobile && rightFolded;
  const scriptTabs = views.tabs.filter((t): t is ScriptTab => t.kind === 'script');
  // In a stable order, so that moving a tab does not move its view in the page (it would lose its scroll position).
  const mounted = [...views.tabs].sort((a, b) => a.id.localeCompare(b.id));
  const columnStyle = (t: ViewTab) => (splitOn ? { gridColumn: groupOf(t) + 1, borderLeft: groupOf(t) ? '1px solid var(--line)' : undefined } : undefined);
  const columnsStyle = splitOn ? { gridTemplateColumns: shares?.length === groups.length ? sharedColumns(shares) : `repeat(${groups.length}, minmax(0, 1fr))` } : undefined;
  // A changed arrangement is used like a switch of views, unless nothing is to be shown anew.
  const rearrange = (next: Views) => { if (next.active === viewsRef.current.active) setViews(next); else switchTo(next.active, next); };

  if (error && !project) return <Message text={error} onClose={() => go('/')} />;
  if (!project || !story) return <Spinner size="page" />;
  const transport = !covered; // the timeline belongs to a script view; the bar stays while a document is in front

  return (
    <ShowFileContext.Provider value={showFile}>
    <NavContext.Provider value={nav}>
    <CaptureContext.Provider value={capture.context}>
    <EditionCtx.Provider value={editions.find((e) => e.id === editionNow) ?? null}>
    <PermsContext.Provider value={perms}>
    <CostsContext.Provider value={costsShown(me, project)}>
    <ContentSink.Provider value={(c) => { if (segmentsRef.current[c.segment.id]) onContent(c, false); else refreshAfterEdit(); }}>
    <LibPlayContext.Provider value={playLib}>
    <NotesContext.Provider value={notesInfo}>
    <AiContext.Provider value={ai}>
    <PlaceholderContext.Provider value={placeholder}>
    <div className={'script' + (isMobile && landscape ? ' m-land' : '') + (isMobile && landscape && fullTimeline && transport ? ' tl-on' : '')}>
      {isMobile ? (
        <header className="topbar mobile-top" ref={headerRef}>
          <a href="#/" className="brand" title={tr('Projects')}><BlackbirdIcon /></a>
          <div className={'m-title' + (mview === 'characters' && dialog ? ' tap' : '')} onClick={() => { if (mview === 'characters' && dialog) closeEditor(!!dialog.then); }}><div className="m-line"><b>{mview === 'script' ? project.title : MOBILE_VIEWS.find((v) => v.id === mview)!.label}</b>{mview === 'script' && <OnlineSign />}</div>
            {(mview !== 'script' || viewOnly) && <span>{mview === 'script' ? (viewOnly ? tr('view only') : tr(perms.role.replace('_', ' '))) : project.title + (viewOnly ? ` ${tr('· view only')}` : '')}</span>}</div>
          {mview === 'script' && undoTools}
          {editionPicker}
          <MenuButton className="m-menu" title={tr('Menu')} items={mobileMenu(mview, (v) => {
              if (v === 'characters' && mview === 'characters' && dialog) closeEditor(!!dialog.then);
              else { showView(v); if (v === 'script' && docId) closeDocument(); }
            }, {
            readOnly: !staff, assists: perms.can('assistants.use'), workHint, saving, status: project.dirtySince ? <ChangeCount n={project.changesSinceSnapshot} /> : ago(project.lastSnapshotAt), onSnapshot: () => void saveSnapshot(), onIntegrations: () => setIntegrations(true),
            onProject: () => go(`/p/${projectId}`), onProjects: () => go('/'), onAccount, onLogout })}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            {burgerBadge}
          </MenuButton>
        </header>
      ) : (
      <header className="topbar" ref={headerRef}>
        <a href="#/" className="brand" title={tr('Projects')}><BlackbirdIcon /></a>
        <a className="topbar-title" href={`#/p/${projectId}`} title={project.title}>{project.title}</a><OnlineSign />{undoTools}
        <span className="grow" />
        {viewOnly && <span className="muted small">{tr('view only')}</span>}
        {editionPicker}
        <MenuButton className="m-menu" title={tr('Menu')} items={[
          { label: tr('Project Overview'), hint: workHint, onClick: () => go(`/p/${projectId}`) },
          { label: tr('All projects'), onClick: () => go('/') },
          'sep',
          ...(!staff ? [] : [{ label: saving ? tr('Saving…') : tr('Save snapshot'), hint: project.dirtySince ? <ChangeCount n={project.changesSinceSnapshot} /> : ago(project.lastSnapshotAt), disabled: saving || !online, onClick: () => void saveSnapshot() } as MenuItem,
            { label: tr('Integrations'), onClick: () => setIntegrations(true) } as MenuItem, 'sep' as const]),
          ...accountItems(onAccount, onLogout),
        ]}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            {burgerBadge}
        </MenuButton>
      </header>)}
      {capture.target && <RecordCuePanel {...capture.panel} />}
      {integrations && <IntegrationsDialog projectId={projectId} onClose={() => { setIntegrations(false); window.dispatchEvent(new Event('ai-changed')); }} />}
      <Message title={tr('Snapshot')} text={saved} onClose={() => setSaved('')} />
      <Message text={error} onClose={() => setError('')} />
      {sceneImport.dialog}
      {scriptExport.dialogs}
      <div ref={bodyRef} className={'script-body' + (foldRight ? ' right-folded' : '')} data-mview={isMobile ? mview : undefined}
        style={{ '--lw': foldLeft ? `${STRIP}px` : `${leftW}px`, '--rw': foldRight ? `${STRIP}px` : `${rightW}px` } as CSSProperties}>
        {!isMobile && !foldLeft && <Splitter side="left" width={leftW} onChange={setLeftW} />}
        {!isMobile && !foldRight && <Splitter side="right" width={rightW} onChange={setRightW} />}
        <div className={'story' + (foldLeft ? ' folded' : '')}>
          {foldLeft && (
            <div className="panel-strip">
              <button type="button" className="fold" aria-label={tr('Expand the left panel')} title={tr('Expand')} onClick={() => setLeftFolded(false)}><ChevronIcon right /></button>
              {(['script', 'documents'] as const).map((t) => <button key={t} type="button" className={leftShown === t ? 'on' : ''} aria-label={t === 'script' ? tr('Script') : tr('Documents')} title={t === 'script' ? tr('Script') : tr('Documents')}
                onClick={() => { setLeftTab(t); setLeftFolded(false); }}>{t === 'script' ? <QuillIcon /> : <PageIcon />}</button>)}
            </div>)}
          <PanelTabs tabs={[{ id: 'script', name: tr('Script'), icon: <QuillIcon /> }, { id: 'documents', name: tr('Documents'), icon: <PageIcon /> }]} current={leftShown} onPick={setLeftTab}
            after={!isMobile && <button type="button" className="fold" aria-label={tr('Collapse the left panel')} title={tr('Collapse')} onClick={() => setLeftFolded(true)}><ChevronIcon /></button>} />
          {leftShown === 'script' ? <StoryIndex projectId={projectId} story={story} currentSegmentId={covered ? undefined : segmentId} currentSceneId={covered ? null : curScene} scenesOf={(s) => segments[s.id]?.scenes ?? s.scenes ?? []} readOnly={!!readOnly}
            onOpenScene={openScene}
            onPick={() => showView('script')}
            importItems={sceneImport.items} reveal={reveal}
            onExport={exportOf(shown)} onRevealed={() => setReveal(null)}
            onStory={setStory} onOpenSegment={(id) => { setJumping(null); openSegment(id); }} onError={setError} onChanged={() => { void loadProject(); void loadNotes(); reloadSegments(); }} />
          : <DocumentsIndex projectId={projectId} groups={documents} currentId={docId} dirty={dirtyDocs} readOnly={!perms.can('documents.edit')} onGroups={setDocuments} onOpen={openDocument}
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
        {/* Dragging needs the groups as they are: not while a narrow window shows them as one. */}
        <ViewTabs views={views} groups={splitOn ? groups : [views.tabs]} style={columnsStyle} visible={visible} story={tabsStory!} editions={editions} segments={segments}
          onSegment={(t, id) => {
            if (storeOf(t).rec) { setError(tr('Stop the recording first.')); return; }
            if (t.segmentId !== id) openSegment(id);
            else centreEl?.querySelector(`[data-view-id="${t.id}"]`)?.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          onScene={(t, sceneId) => { if (storeOf(t).rec) setError(tr('Stop the recording first.')); else setJumping({ tabId: t.id, segmentId: t.segmentId!, sceneId }); }}
          documents={documents} dirty={dirtyDocs} storeOf={storeOf} onClose={closeView} onAdd={addView}
          split={isMobile ? undefined : { room, onSplit: (id) => rearrange(splitAt(viewsRef.current, id)), onJoin: () => rearrange(joinGroups(viewsRef.current)) }}
          onMove={isMobile || (groups.length > 1 && !splitOn) ? undefined : (id, group, before) => {
            const next = moveTab(viewsRef.current, id, group, before);
            if (next !== viewsRef.current) switchTo(next.active, next);
          }}
          onPick={(t) => {
            if (t.id !== views.active) switchTo(t.id);
            else if (t.kind === 'script') centreEl?.querySelector(`[data-view-id="${t.id}"]`)?.scrollTo({ top: 0, behavior: 'smooth' });
            else showView('script');
          }} />
        <div className={'centre' + (splitOn ? ' split' : '')} ref={setCentreEl} style={columnsStyle}>
          {mounted.map((t) => t.kind === 'script' ? (
            <ScriptColumn key={t.id} tab={t} store={storeOf(t)} content={t.segmentId ? segments[t.segmentId] : undefined}
              jumpScene={jumping?.tabId === t.id && jumping.segmentId === t.segmentId ? jumping.sceneId : null} onJumped={() => setJumping(null)}
              shown={visible.has(t.id)} style={columnStyle(t)}
              follow={follow} narrow={isMobile} landscape={landscape} readOnly={!!readOnly} scrolls={scrolls}
              resume={t.id === views.lastScript && !!resume.current && resume.current.segmentId === t.segmentId}
              showing={t.id === views.lastScript ? showing : null} onShown={() => setShowing(null)}
              onFocus={() => focusView(t.id)} onLoaded={setContent} onContent={onContent}
              onSegment={(id) => {
                if (viewsRef.current.active === t.id) openSegment(id);
                else setViews((v) => patchScript(v, t.id, { segmentId: id, at: undefined }));
              }}
              onAt={(at) => setViews((v) => patchScript(v, t.id, { at }))} onScrolled={() => saveViews.current()}
              onEditing={setEditing} record={record} onRename={(kind, id, title) => void renameTitle(kind, id, title)}
              characters={characters} importItems={sceneImport.items} onExport={exportOf(editions.find((e) => e.id === t.editionId) ?? shown)} onError={setError}
              onNewCharacter={(then) => { if (isMobile) showView('characters'); openEditor({ then }); }}
              onOpenCharacter={readOnly ? undefined : (c) => { if (isMobile) showView('characters'); openEditor({ character: c }); }} />
          ) : visitedDocs.current.has(t.docId) && (
            <DocumentView key={t.id} viewId={t.id} projectId={projectId} docId={t.docId} active={visible.has(t.id)}
              hotkeys={visible.has(t.id) && (t.id === views.active || shownTab.kind !== 'doc')}
              style={columnStyle(t)} onFocus={() => focusView(t.id)}
              groups={documents} readOnly={!perms.can('documents.edit')} notes={notes} story={story} onGroups={setDocuments} onOpenDocument={openDocument}
              spot={spot?.docId === t.docId ? spot : null} onLive={onLive} onDirty={markDirty} onSaved={() => { void loadProject(); void loadNotes(); void loadDocuments(); }} />
          ))}
          <PickBar />
          {splitOn && groups.slice(1).map((_, i) => <ColumnDivider key={i} at={i + 1} onChange={setShares} />)}
          {lockShown && beside && <ViewLock column={Math.max(groupOf(beside), groupOf(lead)) + 1} locked={!!views.locked} onToggle={() => setViews((v) => ({ ...v, locked: !v.locked }))} />}
        </div>
        <RightPanel projectId={projectId} meId={me.user.id} characters={panelCharacters} sceneCast={sceneCast} readOnly={!!readOnly} edition={editions.find((e) => e.id === editionNow) ?? null}
          onCharacters={() => { void loadCharacters(); void loadNotes(); void loadProject(); }} onError={setError} openDialog={openEditor}
          editor={dialog} allCharacters={characters}
          onCloseEditor={() => closeEditor(!!dialog?.then)}
          onEditorSaved={() => { void loadCharacters(); void loadNotes(); reloadSegments(); }}
          go={rightGo} onTab={setRightTab} folded={foldRight} onFold={isMobile ? undefined : setRightFolded}
          notes={notes} story={story} noteFocus={shownFocus} noteRequest={noteRequest} onNotesChanged={() => { void loadNotes(); void loadProject(); }} onAssetChanged={refreshAfterEdit} onOpenCue={showCue}
          onOpenPart={(p) => { if (p.cueId) showCue({ segmentId: p.segmentId, cueId: p.cueId }, p.stay); else { showView('script'); openSegment(p.segmentId); } }} onIntegrations={() => setIntegrations(true)}
          libFocus={libFocus} onLibFocused={() => setLibFocus(null)}
          mobileTab={isMobile && (mview === 'assistants' || mview === 'characters' || mview === 'flagged' || mview === 'library' || mview === 'notes') ? mview : undefined} />
      </div>
      {!content && segmentId && !isMobile && fullTimeline && !covered && project.type !== 'textbook' && <TimelinePlace />}
      {content && timelineOn && <Timeline key={views.lastScript} windowFollows={windowFollows} characters={characters} content={content} readOnly={!!readOnly} onContent={onContent} onError={setError} audioEdit={audioEdit} onAudioEdit={setAudioEdit} />}
      {libTrack && libInfo && <FileInfoPanel file={libTrack} notes={notes} onClose={() => setLibInfo(false)} onError={setError}
        onOpenCue={(c) => { lib.close(); showCue(c); }} onShowNote={() => notesInfo.show({ assetId: libTrack.id })} />}
      {content && !docId && isMobile && !landscape && tlOpen && !audioEdit && project.type !== 'textbook' && staff && <MobileLanesPanel content={content} readOnly={!!readOnly} onContent={onContent} onError={setError} onClose={() => setTlOpen(false)} />}
      {content && !docId && isMobile && audioEdit && !fullTimeline && <MobileAudioPanel content={content} edit={audioEdit} onEdit={setAudioEdit} onContent={onContent} onError={setError} onClose={() => setAudioEdit(null)} />}
      <NavBar store={playback} lib={lib} onLeaveSound={leaveSound} libInfo={{ open: libInfo, onToggle: () => setLibInfo((v) => !v) }} story={story} follow={follow} onFollow={setFollow} autoNext={autoNext} onAutoNext={setAutoNext} windowFollows={windowFollows} onWindowFollows={setWindowFollows} editing={editing} mobile={isMobile}
        timeline={project.type !== 'textbook' ? { open: tlOpen, onToggle: () => setTlOpen(!tlOpen) } : undefined} />
      {addNote && <AddNoteDialog projectId={projectId} target={addNote.target} label={addNote.label} onClose={() => setAddNote(null)}
        onSaved={() => { void loadNotes(); void loadProject(); }} />}
    </div>
    </PlaceholderContext.Provider>
    </AiContext.Provider>
    </NotesContext.Provider>
    </LibPlayContext.Provider>
    </ContentSink.Provider>
    </CostsContext.Provider>
    </PermsContext.Provider>
    </EditionCtx.Provider>
    </CaptureContext.Provider>
    </NavContext.Provider>
    </ShowFileContext.Provider>
  );
}

type MobileView = 'script' | 'index' | 'documents' | 'assistants' | 'characters' | 'flagged' | 'library' | 'notes';
const MOBILE_VIEWS: { id: MobileView; label: string; icon: ReactNode }[] = [
  { id: 'index', label: tr('Index'), icon: <IndexIcon /> }, { id: 'script', label: tr('Script'), icon: <QuillIcon /> }, { id: 'documents', label: tr('Documents'), icon: <PageIcon /> },
  { id: 'assistants', label: tr('Assistants'), icon: <AssistantIcon /> }, { id: 'characters', label: tr('Characters'), icon: <PersonIcon /> }, { id: 'flagged', label: tr('Flagged'), icon: <FlagIcon /> }, { id: 'library', label: tr('Library'), icon: <FolderIcon /> }, { id: 'notes', label: tr('Notes'), icon: <NoteIcon /> },
];

/** The phone's menu: which panel fills the screen, then the actions the desktop top bar has. */
function mobileMenu(current: MobileView, show: (v: MobileView) => void, o: {
  readOnly: boolean; assists: boolean; workHint?: ReactNode; saving: boolean; status: ReactNode; onSnapshot: () => void; onIntegrations: () => void; onProject: () => void; onProjects: () => void; onAccount: () => void; onLogout: () => void;
}): MenuItem[] {
  return [
    // The texts first, then the panels beside them.
    ...MOBILE_VIEWS.filter((v) => v.id !== 'assistants' || o.assists).flatMap((v): MenuItem[] => [{ label: v.label, icon: v.icon, current: v.id === current, onClick: () => show(v.id) }, ...(v.id === 'documents' ? ['sep' as const] : [])]),
    'sep',
    { label: tr('Project Overview'), hint: o.workHint, onClick: o.onProject },
    { label: tr('All projects'), onClick: o.onProjects },
    'sep',
    ...(o.readOnly ? [] : [{ label: o.saving ? tr('Saving…') : tr('Save snapshot'), hint: o.status, disabled: o.saving || !isOnline(), onClick: o.onSnapshot } as MenuItem,
      { label: tr('Integrations'), onClick: o.onIntegrations } as MenuItem, 'sep' as const]),
    ...accountItems(o.onAccount, o.onLogout),
  ];
}

const sharedColumns = (shares: number[]) => shares.map((s) => `minmax(${MIN_COLUMN}px, ${s}fr)`).join(' ');

/** The divider before a column of a split view: dragged, it shares the width anew between the two columns beside it. */
/** Where a change of edition leads: the script view is made anew for each edition. */
let arriving: { projectId: string; editionId: string; segmentId: string; cueId: string; top: number } | null = null;

/** The cue a reader of these cues is at, and how far it is from the top of its view: `current` if on screen, else the first in view. */
function placeInView(cues: Set<string>, current: string | null | undefined): { cueId: string; top: number } | null {
  const seen = [...document.querySelectorAll<HTMLElement>('.cue[data-cue-id]')].flatMap((el) => {
    const main = el.closest('main'), cueId = el.dataset.cueId!;
    if (!main || !el.offsetParent || !cues.has(cueId)) return [];
    const r = el.getBoundingClientRect(), m = main.getBoundingClientRect();
    return r.bottom > m.top + 40 && r.top < m.bottom - 20 ? [{ cueId, top: r.top - m.top }] : [];
  });
  return seen.find((x) => x.cueId === current) ?? seen.find((x) => x.top >= 0) ?? seen[0] ?? null;
}

function ColumnDivider({ at, onChange }: { at: number; onChange: (shares: number[] | null) => void }) {
  const start = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    e.preventDefault();
    const handle = e.currentTarget, centre = handle.parentElement!;
    // The header over the columns moves with them.
    const rows = [centre, centre.parentElement!.querySelector<HTMLElement>(':scope > .viewtabs')];
    const x0 = e.clientX, widths = getComputedStyle(centre).gridTemplateColumns.split(' ').map(parseFloat);
    let latest: number[] | null = null;
    const move = (m: PointerEvent) => {
      if (m.clientX === x0 && !latest) return;
      latest = moveDivider(widths, at, m.clientX - x0, MIN_COLUMN);
      for (const row of rows) if (row) row.style.gridTemplateColumns = sharedColumns(latest);
    };
    const up = () => {
      handle.removeEventListener('pointermove', move); handle.removeEventListener('lostpointercapture', up);
      document.body.classList.remove('resizing');
      if (latest) onChange(latest);
    };
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', up);
  };
  return <div className="col-split" role="separator" aria-orientation="vertical" style={{ gridColumn: at + 1 }}
    onPointerDown={start} onDoubleClick={() => onChange(null)} title={tr('Drag to resize (double-click to even out)')} />;
}

/** A draggable divider between a side panel and the writing panel; the width is remembered in the browser, per tab (panelWidths.ts). */
function Splitter({ side, width, onChange }: { side: 'left' | 'right'; width: number; onChange: (w: number) => void }) {
  const start = (e: RPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = width;
    let latest = w0;
    const body = e.currentTarget.parentElement!;
    for (const a of body.getAnimations()) if (a.id === 'panel-width') a.cancel();
    const move = (m: PointerEvent) => {
      const delta = side === 'left' ? m.clientX - x0 : x0 - m.clientX;
      latest = Math.max(180, Math.min(640, w0 + delta));
      body.style.setProperty(side === 'left' ? '--lw' : '--rw', `${latest}px`);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); if (latest !== w0) onChange(latest); };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return <div className={'splitter sp-' + side} style={side === 'left' ? { left: `calc(var(--lw) - 3px)` } : { right: `calc(var(--rw) - 3px)` }}
    onPointerDown={start} onDoubleClick={() => onChange(side === 'left' ? 280 : 320)} title={tr('Drag to resize (double-click to reset)')} />;
}

/** A count of work left, as a small badge: a microphone for speeches to record, a pencil for what is to translate. */
function WorkCount({ n, kind, title }: { n: number; kind: 'record' | 'translate'; title: string }) {
  return (
    <span className="change-count" title={title} aria-label={title}>
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {kind === 'record' ? <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></> : <path d="M4 20h4L19 9l-4-4L4 16v4z" />}</svg>
      {n > 999 ? '999+' : n}
    </span>);
}

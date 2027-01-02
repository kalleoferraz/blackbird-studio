// The timeline of the open scene: its lanes over time, with the cues as blocks (waveform of the chosen clip inside),
// a playhead that follows playback, click to seek, drag to move a cue and drag its right edge to resize it.
// After resizing a speech cue the author is asked whether the later cues move with it (ripple) or stay where they are;
// sound effects and music never ripple: they only stop where the next cue of their lane begins.
import { sceneTitle, tr } from './i18n.ts';
import { useNotes } from './notesContext.tsx';
import { createPortal } from 'react-dom';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode, useContext } from 'react';
import { api, uploadFile } from './api.ts';
import { undoGroup } from './undo/history.ts';
import { GenerateDialog, type GeneratePreset } from './GenerateAudio.tsx';
import { useVoiceStatus } from './voiceStatus.ts';
import type { Character, Clip, Cue, Lane, SegmentContent } from './types.ts';
import { useNav, useStoreValue } from './playback.ts';
import { heardCues, silentLanes } from './nav.ts';
import { loadPeaks, type Peaks } from './peaks.ts';
import { MasterMeterView } from './MasterMeterView.tsx';
import { usePerms } from './permissions.tsx';
import { useCapture } from './RecordCue.tsx';
import { measureMix, type ClipRegion, type MixAnalysis } from './clip-regions.ts';
import { CompressRegionDialog } from './CompressRegionDialog.tsx';
import { cutsFor, withCuts } from './compress-region.ts';
import { AudioHelp, TimelineHelp } from './TimelineHelp.tsx';
import { Confirm, Menu, MenuButton, useKeepInView, errorText, useLocalState, Slider, type MenuItem } from './ui.tsx';
import { ExportIcon, MergeIcon, SplitIcon } from './icons.tsx';
import { MIN_CUT_MS, canCutAt, mergeablePairs, splitBody } from './cueCut.ts';
import { cueRefsOf } from './sceneExport.ts';
import { exportItems, useSceneExport } from './SceneExport.tsx';
import { AudioPicker } from './AudioPicker.tsx';
import { audioMenuItems } from './audioMenu.ts';
import { plainMd } from './md.tsx';
import { ENVELOPE_RANGE, LEVEL_MAX_DB, LEVEL_MIN_DB, MAX_VOLUME_POINTS, VOLUME_MAX_DB, VOLUME_MIN_DB, envelopeValue, sourceAt, type EnvelopeKind } from '../../src/shared/audio-settings.ts';
import { AudioSliders, ENVELOPE_NAME, type AudioEdit } from './AudioSettings.tsx';
import { RemoveAudioDialog } from './RemoveAudio.tsx';
import { DuckDialog, type DuckResult, type DuckRun } from './DuckDialog.tsx';
import { BalanceDialog, BalanceIcon, type BalanceResult, type BalanceTargets } from './BalanceDialog.tsx';
import { NEEDS_ONLINE, useOnline } from './offline/status.ts';
import { RemoveCuesDialog } from './CueVersions.tsx';
import { lyricsAlong, sameRow, songsOf } from '../../src/shared/lyrics.ts';
import { cueAt, cueBeside, editOf, roomFor } from './keys/moves.ts';
import { currentSection, timelineKeys } from './keys/useKeyboard.ts';
import { wrongSound } from './keys/wrong.ts';
import { EASE, MS } from './panelWidths.ts';

const LANE_H = 54;
/** The row for lyrics below the music of a lane that has some. */
const LYRICS_H = 24;
/** A finger, not a mouse: the lane of the cue being edited is taller, so its envelope points are easier to reach. */
const COARSE = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const RULER_H = 22;
const MIN_CUE_MS = 100;
const MAX_MS = 99 * 60 * 1000;
const DRAG_PX = 3;
const DEFAULT_PPS = 34; // a new scene opens zoomed in enough to show the grid of seconds
const SNAP_MS = 1000; // a dragged cue is pulled to an edge of another cue when it is this near
const SNAP_HEAD_PX = 10; // and to the paused playhead when it is this near on screen: a click leaves the playhead at the cue's start, so a pull measured in time would hold every small move back

const clock = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const laneColour = (c: string) => (c.toLowerCase() === '#000000' ? '#EDE4DC' : c);

interface Drag { cueId: string; kind: 'move' | 'resize'; startMs: number; lengthMs: number; shift: number; /** The cues of a selection moving together: id to new start. */ group?: Map<string, number>; /** Cues of the lane pushed ahead of a cue moved to the right: id to new start. */ pushed?: Map<string, number> }
/** A resized speech cue waiting for the answer to "shift the later cues too?". */
interface Ask { drag: Drag; later: number; x: number; y: number; clamped: boolean; /** The lanes with later cues, and the ones among them whose cues stay. */ lanes: { id: string; title: string; colour: string; n: number }[]; off: string[] }

/** The scene last shown by a timeline, also by one that has since left the page (another script view, a segment being read). */
let lastScene: string | null = null;

/** Keeps the timeline's place while the segment to show is being read, so that the next timeline goes on from its height. */
export function TimelinePlace() {
  const [height] = useLocalState('rs.timelineH', 240);
  return lastScene === null ? null : <div className="timeline" style={{ height }} aria-hidden="true" />;
}

export function Timeline({ content, readOnly, onContent, onError, audioEdit, onAudioEdit, windowFollows = true, characters = [] }: {
  /** The project's characters: the Narrator's lane comes first among the speech lanes. */
  characters?: Character[];
  /** The view scrolls along with the playhead (the Follow switch of the bar). */
  /** The timeline window follows the playhead: it moves on when the playhead reaches its right end and to wherever the playhead is put. */
  windowFollows?: boolean;
  content: SegmentContent; readOnly: boolean; onContent: (c: SegmentContent) => void; onError: (m: string) => void;
  /** The cue open for audio editing (taller, with its volume envelope and a panel of settings), and the way to open or close it. */
  audioEdit: AudioEdit | null; onAudioEdit: (e: AudioEdit | null) => void;
}) {
  const nav = useNav();
  const store = nav?.store;
  const curScene = useStoreValue(store, (s) => s.currentSceneId(), '');
  const curCue = useStoreValue(store, (s) => s.currentCueId(), '');
  const sceneIndex = Math.max(0, content.scenes.findIndex((s) => s.id === curScene));
  const scene = content.scenes[sceneIndex]!;

  const [height, setHeight] = useLocalState('rs.timelineH', 240);
  // The regions where the sum of the lanes may reach the red zone (the switch above the master meter): worked out again whenever the cues, their levels, automation or fades change.
  const [clipsSetting, setShowClips] = useLocalState('rs.timelineClips', false);
  // A viewer gets no red regions: the switch is hidden and the regions are off.
  const perms = usePerms();
  // Exporting the scene and the lane levels and balance: authors and editors only.
  const staff = perms.role === 'author' || perms.role === 'editor';
  const viewOnly = !perms.can('script.edit') && !perms.can('script.translate') && !perms.can('take.add');
  const showClips = clipsSetting && !viewOnly;
  const justOn = useRef(false);
  const [clipNote, setClipNote] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<MixAnalysis | null>(null);
  const clipping: ClipRegion[] = showClips && analysis ? analysis.regions : [];
  const [compressing, setCompressing] = useState<ClipRegion | null>(null);
  // Cues on muted lanes, or on lanes left out by a solo, are not heard: they count as muted.
  const silent = useMemo(() => silentLanes(content.lanes), [content.lanes]);
  const heard = useMemo(() => heardCues(scene.cues, content.lanes), [scene.cues, content.lanes]);
  // The scene is mixed down offline and its loudest sample read (a moment after the last change, as mixing takes a little).
  useEffect(() => {
    if (!showClips) { setAnalysis(null); return; }
    let alive = true;
    const timer = window.setTimeout(() => {
      measureMix(scene, heard).then((a) => {
        if (!alive) return;
        const r = a.regions;
        setAnalysis(a);
        if (justOn.current) { // the switch was just turned on: say so when nothing was found
          justOn.current = false;
          if (r.length === 0) { setClipNote(tr('No region found: the lanes together stay out of the red zone.')); window.setTimeout(() => setClipNote(null), 3500); }
        }
      }).catch(() => { if (alive && justOn.current) { justOn.current = false; setClipNote(tr('The mix could not be measured.')); window.setTimeout(() => setClipNote(null), 3500); } });
    }, justOn.current ? 0 : 500);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [showClips, scene, heard]);
  const [zoom, setZoom] = useState<number | null>(DEFAULT_PPS); // pixels per second; null fits the scene to the width
  const [drag, setDrag] = useState<Drag | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [bw, setBw] = useState(800);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBw(el.clientWidth));
    ro.observe(el); setBw(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  // The lane labels are as wide as the longest lane title unless the author has dragged the edge (double-click: back to automatic).
  const [labelPref, setLabelPref] = useLocalState('rs.timelineLabelW', 0);
  const autoLabelW = useMemo(() => {
    const g = document.createElement('canvas').getContext('2d');
    if (!g) return 120;
    g.font = `${Math.round(0.8 * 16)}px ${getComputedStyle(document.body).fontFamily}`;
    const w = content.lanes.reduce((m, l) => Math.max(m, g.measureText(l.title).width), 0);
    return Math.round(Math.min(370, Math.max(140, w + 96))); // the colour mark, the lane level button, the M and S buttons and the padding
  }, [content.lanes]);
  const labelW = labelPref || autoLabelW;
  const vw = Math.max(200, bw - labelW);
  const [selId, setSelId] = useState<string | null>(null);
  const [menu, setMenu] = useState<null | { x: number; y: number; cue: Cue; colour: string }>(null);
  const [picking, setPicking] = useState<null | { cue: Cue; colour: string }>(null);
  const [removing, setRemoving] = useState<Cue | null>(null);
  const recording = useStoreValue(store, (st) => !!st.rec, false);
  useEffect(() => setZoom(DEFAULT_PPS), [scene.id]);
  const [multi, setMulti] = useState<string[]>([]); // cues selected together (Shift-click, Shift-drag a rectangle)
  const [snap, setSnap] = useState<number | null>(null); // where a dragged cue is held by the magnetic line, ms
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  useEffect(() => setMulti([]), [scene.id]);
  useEffect(() => {
    if (!multi.length) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement).closest('input, textarea')) setMulti([]); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [multi.length]);

  // Ctrl (or Cmd) with + or -, while the timeline is in use: zoom, around the playhead when it is in view; with 0: fit the scene.
  // Ctrl (or Cmd) with Up/Down: the level of the selected cue's take (or the one playing) in 0.5 dB steps; with Shift
  // also, a point of its volume envelope at the playhead. Presses are applied one after another, each on the latest content.
  const keyState = useRef({ content, scene, selId, curCue, readOnly, multi, expanded: audioEdit?.cueId ?? null });
  keyState.current = { content, scene, selId, curCue, readOnly, multi, expanded: audioEdit?.cueId ?? null };
  const keyQueue = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const closer = e.key === '+' || e.key === '=' || e.code === 'NumpadAdd' || (e.code === 'BracketRight' && e.key === '*'); // * : Shift with the + key of a German keyboard
      const fitAll = e.key === '0' || e.code === 'Numpad0';
      if (closer || fitAll || e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') {
        const box = scroller.current;
        if (!box || currentSection() !== 'timeline' || el?.closest('input:not([type=range]), textarea, select, [contenteditable="true"]') || document.querySelector('.backdrop')) return;
        e.preventDefault(); // not the browser's zoom
        if (fitAll) { setZoom(null); return; }
        zoomAt(closer ? 1.5 : 1 / 1.5, (labelRef.current + box.clientWidth) / 2);
        return;
      }
      if (el?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const up = e.key === 'ArrowUp', down = e.key === 'ArrowDown';
      if (!up && !down) return;
      const k = keyState.current;
      if (k.readOnly) return;
      const cueOf = (c: SegmentContent) => c.scenes.flatMap((s) => s.cues).find((q) => q.id === (k.selId ?? k.curCue)) ?? null;
      const first = cueOf(k.content);
      if (!first?.clipId) return;
      e.preventDefault();
      const step = up ? 0.5 : -0.5, envelope = e.shiftKey;
      keyQueue.current = keyQueue.current.then(async () => {
        const cue = cueOf(keyState.current.content);
        const clip = cue?.clips.find((q) => q.id === cue.clipId);
        if (!cue || !clip) return;
        let body: Record<string, unknown>;
        if (!envelope) {
          const v = Math.max(LEVEL_MIN_DB, Math.min(LEVEL_MAX_DB, Math.round((clip.gainDb + step) * 2) / 2));
          if (v === clip.gainDb) return;
          body = { gainDb: v };
        } else {
          const pos = store?.pos, sc = keyState.current.content.scenes.find((s) => s.cues.some((q) => q.id === cue.id));
          const t = pos && sc && store?.currentSceneId() === sc.id ? pos.ms - cue.startMs : -1;
          if (t < 0 || t > cue.lengthMs) { onError(tr('Move the playhead into the cue to add a level point there.')); return; }
          const pts: [number, number][] = [...(clip.volumePoints ?? [])];
          const near = pts.findIndex(([ms]) => Math.abs(ms - t) <= 100);
          const v = Math.max(VOLUME_MIN_DB, Math.min(VOLUME_MAX_DB, Math.round((envelopeValue(pts, t, 'level') + step) * 2) / 2));
          if (near >= 0) pts[near] = [pts[near]![0], v];
          else if (pts.length >= MAX_VOLUME_POINTS) { onError(tr('An envelope has at most {0} points.', MAX_VOLUME_POINTS)); return; }
          else pts.push([Math.round(t), v]);
          body = { volumePoints: pts.sort((a, b) => a[0] - b[0]) };
        }
        try {
          const next = await api<SegmentContent>('PATCH', `/api/clips/${clip.id}`, body);
          keyState.current = { ...keyState.current, content: next };
          onContent(next);
        } catch (err) { onError(errorText(err)); }
      });
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [store, onContent, onError]);

  // C: the cue expanded for automation is split at the playhead, when the playhead is inside it; otherwise nothing happens.
  const runRef = useRef<(m: string, u: string, b?: unknown) => Promise<void>>(async () => undefined);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'c' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('.backdrop')) return;
      const k = keyState.current, pos = store?.pos;
      const c = k.expanded ? k.scene.cues.find((q) => q.id === k.expanded) : undefined;
      if (k.readOnly || !c || !pos || store?.currentSceneId() !== k.scene.id || !canCutAt(c, pos.ms - c.startMs)) return;
      e.preventDefault();
      void runRef.current('POST', `/api/cues/${c.id}/split`, splitBody(pos.ms - c.startMs));
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [store]);

  // Backspace or Delete: the selected cue (or the cues selected together) is deleted, after a confirmation.
  const [deleting, setDeleting] = useState<string[] | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.key !== 'Backspace' && e.key !== 'Delete') || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (currentSection() !== 'timeline' && currentSection() !== 'script') return; // the keyboard is in another panel
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('.backdrop')) return;
      const k = keyState.current;
      const ids = (k.multi.length ? k.multi : k.selId ? [k.selId] : []).filter((id) => k.scene.cues.some((c) => c.id === id));
      if (k.readOnly || !ids.length) return;
      e.preventDefault();
      const said = k.scene.cues.some((c) => ids.includes(c.id) && (c.text.trim() || c.clips.length));
      if (said) setDeleting(ids); else void deleteRef.current(ids); // empty cues go without a question
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  const deleteRef = useRef<(ids: string[]) => Promise<void>>(async () => undefined);
  const deleteCues = async (ids: string[], forever = false) => {
    try {
      let next: SegmentContent | null = null;
      const together = ids.length > 1 ? undoGroup(`Remove ${ids.length} cues`) : undefined;
      for (const id of ids) next = await api<SegmentContent>('DELETE', `/api/cues/${id}${forever ? '?forever=1' : ''}`, undefined, together);
      if (next) onContent(next);
      setMulti([]); setSelId(null);
    } catch (e) { onError(errorText(e)); }
  };

  deleteRef.current = deleteCues;

  const generic = tr('Scene {0}', scene.position);
  const own = sceneTitle(scene.label, scene.position), heading = own === generic ? generic : `${generic} · ${own}`;
  const extentMs = Math.max(scene.lengthMs + 5000, 15000);
  const fit = (vw / extentMs) * 1000;
  const pps = zoom ?? fit;
  const width = Math.max(vw, (extentMs / 1000) * pps);
  const x = (ms: number) => (ms / 1000) * pps;
  // Zooming keeps the playhead where it is on screen; when it is out of view, the moment under `cx` (pixels from the left edge of the scroll area).
  const ppsRef = useRef(pps); ppsRef.current = pps;
  const fitRef = useRef(fit); fitRef.current = fit;
  const labelRef = useRef(labelW); labelRef.current = labelW;
  const anchor = useRef<{ t: number; cx: number } | null>(null);
  const zoomAt = (f: number, cx: number) => {
    const el = scroller.current;
    const cur = ppsRef.current;
    const next = Math.min(400, Math.max(fitRef.current * 0.5, cur * f));
    if (!el || next === cur) return;
    const head = canvasRef.current?.querySelector<HTMLElement>('.tl-playhead'); // as drawn: while playing it glides ahead of the store
    if (head && head.style.display !== 'none') {
      const px = labelRef.current + parseFloat(head.style.left) - el.scrollLeft;
      if (px >= labelRef.current && px <= el.clientWidth) cx = px;
    }
    anchor.current = { t: (el.scrollLeft + cx - labelRef.current) / cur, cx };
    setZoom(next);
  };
  useLayoutEffect(() => {
    const a = anchor.current, el = scroller.current;
    if (!a || !el) return;
    anchor.current = null;
    el.scrollLeft = Math.max(0, a.t * pps + labelW - a.cx);
  }, [pps, labelW]);
  const zoomBy = (f: number) => zoomAt(f, labelW + (bw - labelW) / 2);
  // Up and Down scroll the lanes while the pointer is over the timeline (with Ctrl or Cmd they set the level of a cue, see below).
  const over = useRef(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !over.current) return;
      const el = scroller.current, t = e.target as HTMLElement | null;
      if (!el || t?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (el.scrollHeight <= el.clientHeight) return;
      e.preventDefault();
      el.scrollTop += (e.key === 'ArrowUp' ? -1 : 1) * LANE_H;
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) { zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - el.getBoundingClientRect().left); return; } // around the pointer when the playhead is out of view
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit;
      if (e.altKey) el.scrollTop += d || e.deltaX * unit; // Alt: the lanes, up and down (some systems turn Alt+wheel sideways)
      else el.scrollLeft += d; // the wheel alone: along the timeline
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const lanes = useMemo(() => {
    const used = new Set(scene.cues.map((c) => c.laneId));
    // Music first, then sound effects, then speech (the Narrator, or no character, on top); each group alphabetically.
    const narr = new Set(characters.filter((c) => c.isNarrator).map((c) => c.id));
    const rank = new Map<string, number>();
    for (const c of scene.cues) rank.set(c.laneId, Math.min(rank.get(c.laneId) ?? 9, c.type === 'music' ? 0 : c.type === 'sfx' ? 1 : 2));
    const sub = (l: Lane) => ((rank.get(l.id) ?? 2) === 2 && (!l.characterId || narr.has(l.characterId)) ? 0 : 1);
    return content.lanes.filter((l) => used.has(l.id))
      .sort((a, b) => (rank.get(a.id) ?? 2) - (rank.get(b.id) ?? 2) || sub(a) - sub(b) || a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }) || a.position - b.position);
  }, [content.lanes, scene.cues, characters]);

  // The lane of the cue open for audio editing is half as tall again, so the volume envelope has room; the others move down with a transition.
  const editId = audioEdit?.cueId ?? null;
  const editCue = editId ? scene.cues.find((c) => c.id === editId) : undefined;
  // The height of the lane being edited is the person's to set (drag the grip at the bottom of its header): the taller, the finer the automation can be
  // drawn, and it is the height every cue gets while its automation is edited.
  const EDIT_MIN = Math.round(LANE_H * 1.5), EDIT_MAX = 800, EDIT_DEFAULT = Math.round(LANE_H * (COARSE ? 2.6 : 1.5));
  const [editH, setEditH] = useLocalState('rs.editLaneH', 0);
  const editLaneH = Math.max(EDIT_MIN, Math.min(EDIT_MAX, editH || EDIT_DEFAULT));
  const sung = useMemo(() => new Set(scene.cues.filter((c) => c.lyrics).map((c) => c.laneId)), [scene.cues]);
  const lyricsH = (laneId: string) => (sung.has(laneId) ? LYRICS_H : 0);
  /** The row of the cues with sound; the lyrics come below it. */
  const mainH = lanes.map((l) => (editCue && l.id === editCue.laneId ? editLaneH : LANE_H));
  const laneH = lanes.map((l, i) => mainH[i]! + lyricsH(l.id));
  /** Where a cue stands from top to bottom. */
  const rowOf = (c: Cue, li: number) => (c.lyrics ? { top: laneTop[li]! + mainH[li]! - 3, h: LYRICS_H - 3 } : { top: laneTop[li]!, h: mainH[li]! - 6 });
  const laneTop = laneH.map((_, i) => RULER_H + laneH.slice(0, i).reduce((a, b) => a + b, 0));
  const totalH = RULER_H + laneH.reduce((a, b) => a + b, 0);
  const editLane = editCue ? lanes.findIndex((l) => l.id === editCue.laneId) : -1;
  const editPlace = useRef<{ top: number; height: number } | null>(null);
  editPlace.current = editLane < 0 ? null : { top: laneTop[editLane]!, height: laneH[editLane]! };
  // Opened from the script's menu for a cue of another scene: the playhead goes there, which shows that scene.
  useEffect(() => {
    if (!editId || editCue) return;
    const si = content.scenes.findIndex((s) => s.cues.some((c) => c.id === editId));
    if (si >= 0) store?.seek({ segmentId: content.segment.id, scene: si, ms: content.scenes[si]!.cues.find((c) => c.id === editId)!.startMs });
  }, [editId]); // eslint-disable-line react-hooks/exhaustive-deps
  // The lane it is on grows, and is brought into view with its whole height (its top, when that is more than fits), while it grows.
  const editOn = !!editCue;
  useEffect(() => {
    if (!editOn) return;
    let raf = 0;
    const until = performance.now() + 350; // the transition's 0.25 s and a little more
    const follow = () => {
      const el = scroller.current, g = editPlace.current;
      if (!el || !g) return;
      const top = g.top - RULER_H; // under the ruler, which stays at the top
      const to = Math.min(top, Math.max(el.scrollTop, g.top + g.height - el.clientHeight));
      if (Math.abs(to - el.scrollTop) >= 1) el.scrollTop = to;
      if (performance.now() < until) raf = requestAnimationFrame(follow);
    };
    raf = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(raf);
  }, [editId, editOn]);
  /** Ends the audio editing and leaves the keyboard in the timeline. */
  const endEdit = () => { onAudioEdit(null); setTimeout(() => sectionRef.current?.focus({ preventScroll: true }), 0); };
  // A press outside the edited cue, its panel and the menus ends the editing; the lane shrinks back.
  useEffect(() => {
    if (!editId) return;
    const down = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.tl-cue.audio-edit, .tl-audio-panel, .tl-lane-grip, .menu, .backdrop')) onAudioEdit(null);
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [editId, onAudioEdit]);
  useEffect(() => {
    if (!editId) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement).closest('input:not([type=range]), textarea, .backdrop')) endEdit(); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [editId, onAudioEdit]);

  // The timeline window follows the playhead (when switched on): the playhead runs from the left of the window to its right end, then the window
  // moves on so that the playhead starts again at the left. If the playhead is put out of view (the navigation bar, another scene), the window
  // moves to start at the playhead. A hand on the timeline (press, wheel) leaves the window alone while playing, until a moment after it lets go.
  const hold = useRef(0);
  const EDGE = 16;
  const glide = (ms: number, playing: boolean) => {
    const el = scroller.current;
    if (!el || !windowFollows || drag || (playing && performance.now() < hold.current)) return;
    const px = x(ms), seen = el.clientWidth - labelW; // the playhead's place in the canvas; the width of the canvas as seen
    if (px >= el.scrollLeft && px <= el.scrollLeft + seen - (playing ? EDGE : 0)) return;
    const to = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, Math.round(px - EDGE)));
    if (Math.abs(to - el.scrollLeft) >= 1) el.scrollLeft = to;
  };
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const down = () => {
      hold.current = Infinity;
      const up = () => { window.removeEventListener('pointerup', up); hold.current = performance.now() + 1500; };
      window.addEventListener('pointerup', up);
    };
    const wheel = () => { hold.current = Math.max(hold.current === Infinity ? 0 : hold.current, performance.now() + 1500); };
    el.addEventListener('pointerdown', down, true); el.addEventListener('wheel', wheel, { passive: true });
    return () => { el.removeEventListener('pointerdown', down, true); el.removeEventListener('wheel', wheel); };
  }, []);

  const seek = (ms: number) => store?.seek({ segmentId: content.segment.id, scene: sceneIndex, ms: Math.max(0, Math.round(ms)) });
  // A plain click on a cue (select it, put the playhead at its start) takes effect only after the double-click time: a double click opens the audio editing and none of that happens.
  const pendingClick = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPending = () => { if (pendingClick.current) { clearTimeout(pendingClick.current); pendingClick.current = null; } };
  const seekAt = (clientX: number) => {
    seek(((clientX - canvasRef.current!.getBoundingClientRect().left) / pps) * 1000);
  };

  const openMenu = (cue: Cue, lane: Lane) => (e: React.MouseEvent) => {
    e.preventDefault();
    if (readOnly) return;
    setSelId(cue.id);
    if (cue.lyrics) return; // no audio, no audio menu
    setMenu({ x: e.clientX, y: e.clientY, cue, colour: laneColour(lane.colour) });
  };
  const [generating, setGenerating] = useState<null | { cue: Cue; preset: GeneratePreset }>(null);
  const voice = useVoiceStatus();
  const capture = useCapture();
  // After a file is uploaded to an empty speech cue: the cue whose audio may be transcribed into its text.
  const [askTranscribe, setAskTranscribe] = useState<string | null>(null);
  const runOnCue = async (method: string, url: string, body?: unknown, onProgress?: (done: number) => void): Promise<SegmentContent | null> => {
    try {
      const next = body instanceof Blob ? await uploadFile<SegmentContent>('POST', url, body, onProgress) : await api<SegmentContent>(method, url, body);
      onContent(next);
      // A file was added to the library, or takes were renamed after the cue's text: open Library folders look again.
      if (body instanceof Blob || (next as { renamedTakes?: number }).renamedTakes) window.dispatchEvent(new Event('library-changed'));
      return next;
    } catch (e) { onError(errorText(e)); return null; }
  };
  runRef.current = runOnCue;
  // Where the paused playhead crosses a cue, the line splits it there; where two cues of the same audio file meet, they can be merged.
  const headMs = useStoreValue(store, (s) => (!s.playing && s.pos && s.currentSceneId() === scene.id ? s.pos.ms : -1), -1);
  // Splitting only on the cue expanded for automation.
  const cuttable = readOnly || headMs < 0 || !audioEdit ? [] : scene.cues.filter((c) => c.id === audioEdit.cueId && canCutAt(c, headMs - c.startMs));
  const mergeable = readOnly ? [] : mergeablePairs(scene);
  // The join of two cues of the same audio: a click merges them; a drag moves the cut (the first cue ends later or earlier, the second starts there).
  const [seam, setSeam] = useState<{ aId: string; bId: string; delta: number } | null>(null);
  const seamDown = (a: Cue, b: Cue) => (e: RPointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX;
    let delta = 0, moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      if (!moved && Math.abs(dx) < DRAG_PX) return;
      moved = true;
      delta = Math.max(MIN_CUT_MS - a.lengthMs, Math.min(b.lengthMs - MIN_CUT_MS, Math.round((dx / pps) * 1000)));
      setSeam({ aId: a.id, bId: b.id, delta });
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      setSeam(null);
      if (!moved) void runOnCue('POST', `/api/cues/${a.id}/merge-next`);
      else if (delta) void runOnCue('POST', `/api/cues/${a.id}/move-cut`, { deltaMs: delta });
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const [ducking, setDucking] = useState<Lane | null>(null);
  const runDuck: DuckRun = async (listenLaneIds, settings) => {
    try {
      const next = await api<SegmentContent & { ducked?: DuckResult }>('POST', `/api/lanes/${ducking!.id}/duck`, { listenLaneIds, settings });
      onContent(next);
      return next;
    } catch (e) { onError(errorText(e)); return null; }
  };
  // Compress lanes at a clipping region: the selected lanes get the cuts added to their level automation, in proportion to their signal there.
  const applyCompression = async (laneIds: string[]): Promise<string | null> => {
    const region = compressing;
    if (!region || !analysis) return null;
    const cuts = cutsFor(analysis, laneIds, region.startMs, region.endMs);
    const together = undoGroup('Compress lanes');
    try {
      let content2: SegmentContent | null = null;
      for (const c of heard) {
        const clip = c.clips.find((k) => k.id === c.clipId);
        if (!clip || !laneIds.includes(c.laneId)) continue;
        const pts = withCuts(clip.volumePoints, c.startMs, Math.min(c.lengthMs, clip.lengthMs), cuts, region.startMs);
        if (pts) content2 = await api<SegmentContent>('PATCH', `/api/clips/${clip.id}`, { volumePoints: pts }, together);
      }
      if (content2) onContent(content2);
      return content2 ? null : tr('Nothing could be lowered: the selected lanes have no take there.');
    } catch (e) { return errorText(e); }
  };
  const [balance, setBalance] = useState<null | { laneIds: string[] | null; scope: string }>(null);
  const runBalance = async (targets: BalanceTargets) => {
    try {
      const next = await api<SegmentContent & { balanced?: BalanceResult }>('POST', `/api/segments/${content.segment.id}/balance`, { ...(balance?.laneIds ? { laneIds: balance.laneIds } : {}), targets });
      onContent(next);
      return next;
    } catch (e) { onError(errorText(e)); return null; }
  };
  const runAutomate = async (cueIds: string[]) => {
    try {
      const next = await api<SegmentContent & { automated: { takes: number; skipped: { cueId: string; why: 'under' | 'nopeaks' }[] } }>('POST', `/api/segments/${content.segment.id}/balance-automate`, { cueIds });
      onContent(next);
      return next.automated;
    } catch (e) { return errorText(e); } // shown in the dialog (an error banner would hide behind it)
  };
  const answer = async (mode: 'ripple' | 'trim' | null) => {
    const a = ask; setAsk(null);
    if (a && mode) await commit(a.drag.cueId, { lengthMs: a.drag.lengthMs, mode, ...(mode === 'ripple' && a.off.length ? { laneIds: a.lanes.filter((l) => !a.off.includes(l.id)).map((l) => l.id) } : {}) });
  };
  const shifting = !ask ? 0 : ask.lanes.length ? ask.lanes.reduce((n, l) => n + (ask.off.includes(l.id) ? 0 : l.n), 0) : ask.later; // how many cues "Shift" would move
  useEffect(() => {
    if (!ask) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') void answer(null); else if (e.key === 'Enter' && !(e.target as HTMLElement).closest('.tl-ask button') && shifting > 0) void answer('ripple'); }; // on a button, Enter presses that button
    const away = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.tl-ask')) void answer(null); };
    window.addEventListener('keydown', key); window.addEventListener('pointerdown', away, true);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('pointerdown', away, true); };
  }, [ask]); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = async (cueId: string, body: object) => {
    try { onContent(await api<SegmentContent>('POST', `/api/cues/${cueId}/place`, body)); }
    catch (e) { onError(errorText(e)); }
  };

  /** The magnet of the paused playhead: its place in this scene (null while playing or in another scene) and how near it pulls, both in ms. */
  const headMagnet = () => ({
    head: store?.pos && !store.playing && store.currentSceneId() === scene.id ? Math.round(store.pos.ms) : null,
    reach: Math.min(SNAP_MS, (SNAP_HEAD_PX / pps) * 1000),
  });
  /** How far the moving cues must be shifted more to align with an edge of a cue that stays: a start with an end, or an end with a start, within SNAP_MS; or a start or an end with the paused playhead, within SNAP_HEAD_PX. */
  const snapDelta = (moving: Cue[], others: Cue[], d: number): { adj: number; at: number } | null => {
    let best: { adj: number; at: number } | null = null;
    const { head, reach } = headMagnet();
    const consider = (adj: number, at: number, within = SNAP_MS) => { if (Math.abs(adj) <= within && (!best || Math.abs(adj) < Math.abs(best.adj))) best = { adj, at }; };
    for (const c of moving) {
      const s = c.startMs + d, en = s + c.lengthMs;
      for (const o of others) { consider(o.startMs + o.lengthMs - s, o.startMs + o.lengthMs); consider(o.startMs - en, o.startMs); }
      if (head !== null) { consider(head - s, head, reach); consider(head - en, head, reach); }
    }
    return best;
  };

  /** While a cue is dragged near the left or right edge of the canvas, the view scrolls (faster the closer to the edge) and the drag goes on from the new position. */
  const edgeScroll = (x0: number, move: (ev: PointerEvent) => void) => {
    const el = scroller.current!, sl0 = el.scrollLeft;
    let last: PointerEvent | null = null;
    const dx = (ev: PointerEvent) => ev.clientX - x0 + (el.scrollLeft - sl0);
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (!last || Math.abs(dx(last)) < DRAG_PX) return;
      const r = el.getBoundingClientRect(), L = r.left + labelRef.current, R = r.right, Z = 64;
      const v = last.clientX > R - Z ? Math.min(1, (last.clientX - (R - Z)) / Z) : last.clientX < L + Z ? -Math.min(1, (L + Z - last.clientX) / Z) : 0;
      if (!v) return;
      const before = el.scrollLeft;
      el.scrollLeft = before + Math.sign(v) * Math.max(2, Math.abs(v) * 22);
      if (el.scrollLeft !== before) move(last);
    };
    let raf = requestAnimationFrame(tick);
    return { dx, feed: (ev: PointerEvent) => { last = ev; }, stop: () => cancelAnimationFrame(raf) };
  };

  /** Dragging one of the selected cues moves them all, keeping their places relative to each other; nothing is pushed. */
  const beginGroup = (cue: Cue, e: RPointerEvent) => {
    const along = lyricsAlong(scene.cues, new Map(multi.map((id) => [id, 1]))); // the lyrics of the songs among them
    const members = scene.cues.filter((c) => multi.includes(c.id) || along.has(c.id));
    const ids = new Set(members.map((c) => c.id));
    const others = scene.cues.filter((c) => !ids.has(c.id));
    const { lo, hi } = roomFor(scene.cues, ids, MAX_MS);
    const x0 = e.clientX;
    let moved = false, delta = 0;
    const es = edgeScroll(x0, (ev) => move(ev));
    const move = (ev: PointerEvent) => {
      es.feed(ev);
      if (!moved && Math.abs(es.dx(ev)) < DRAG_PX) return;
      moved = true;
      let d = Math.max(lo, Math.min(hi, Math.round((es.dx(ev) / pps) * 100) * 10));
      let line: number | null = null;
      if (!ev.ctrlKey && !ev.metaKey) {
        const s = snapDelta(members, others, d);
        if (s && d + s.adj >= lo && d + s.adj <= hi) { d += s.adj; line = s.at; }
      }
      delta = d; setSnap(line);
      setDrag({ cueId: cue.id, kind: 'move', startMs: cue.startMs + d, lengthMs: cue.lengthMs, shift: 0, group: new Map(members.map((c) => [c.id, c.startMs + d])) });
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing'); es.stop();
      setDrag(null); setSnap(null);
      if (!moved) { setMulti([]); seek(cue.startMs); return; } // a plain click on a selected cue selects just that one
      if (delta !== 0) void runOnCue('POST', '/api/cues/shift', { cueIds: [...ids], deltaMs: delta });
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  const begin = (cue: Cue, kind: 'move' | 'resize') => (e: RPointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (e.shiftKey && kind === 'move' && !readOnly) {
      // Shift-click: the first click selects the cue, the second deselects it. A cue already selected joins the group.
      e.preventDefault();
      setMulti((m) => (m.includes(cue.id) ? m.filter((i) => i !== cue.id) : [...(m.length === 0 && selId && selId !== cue.id && scene.cues.some((c) => c.id === selId) ? [selId] : m), cue.id]));
      return;
    }
    cancelPending();
    const wasSelected = selId === cue.id; // a click on the selected cue puts the playhead where it was clicked, not at the cue's start
    const inGroup = kind === 'move' && multi.length > 1 && multi.includes(cue.id);
    if (!inGroup && multi.length) setMulti([]);
    const deferClick = !readOnly && kind === 'move' && !inGroup && !!cue.clipId; // a cue with audio can be double-clicked
    if (!deferClick) setSelId(cue.id);
    if (readOnly) { seek(cue.startMs); return; }
    e.preventDefault();
    if (inGroup) { beginGroup(cue, e); return; }
    const x0 = e.clientX;
    const mates = scene.cues.filter((c) => sameRow(c, cue) && c.id !== cue.id);
    const songs = songsOf(scene.cues);
    const prevEnd = mates.filter((c) => c.startMs < cue.startMs).reduce((m, c) => Math.max(m, c.startMs + c.lengthMs), 0);
    const nextStart = mates.filter((c) => c.startMs > cue.startMs).reduce((m, c) => Math.min(m, c.startMs), Infinity);
    // Cues to the right on the lane: a cue moved to the right pushes the ones in its way ahead of it (a narrator's chain of paragraphs).
    const ahead = mates.filter((c) => c.startMs > cue.startMs).sort((a, b) => a.startMs - b.startMs);
    const pushFor = (start: number): { pushed: Map<string, number>; end: number } => {
      const pushed = new Map<string, number>();
      let edge = start + cue.lengthMs;
      for (const o of ahead) {
        if (o.startMs >= edge) break;
        pushed.set(o.id, edge);
        edge += o.lengthMs;
      }
      return { pushed, end: edge };
    };
    let moved = false;
    let last: Drag = { cueId: cue.id, kind, startMs: cue.startMs, lengthMs: cue.lengthMs, shift: 0 };
    const es = edgeScroll(x0, (ev) => move(ev));
    const move = (ev: PointerEvent) => {
      es.feed(ev);
      if (!moved && Math.abs(es.dx(ev)) < DRAG_PX) return;
      if (!moved && deferClick) setSelId(cue.id);
      moved = true;
      const dms = Math.round((es.dx(ev) / pps) * 100) * 10; // steps of 10 ms
      if (kind === 'move') {
        let start = Math.max(0, cue.startMs + dms, prevEnd);
        let line: number | null = null;
        if (!ev.ctrlKey && !ev.metaKey) { // Ctrl: no magnet, for small movements
          const s = snapDelta([cue], scene.cues.filter((c) => c.id !== cue.id && songs.get(c.id) !== cue.id), start - cue.startMs);
          if (s && start + s.adj >= Math.max(0, prevEnd)) { start += s.adj; line = s.at; }
        }
        setSnap(line);
        let push = pushFor(start);
        // The pushed chain must still fit in the scene: stop where its last cue reaches the end.
        for (let i = 0; i < 20 && push.end > MAX_MS && start > cue.startMs; i++) { start = Math.max(cue.startMs, start - (push.end - MAX_MS)); push = pushFor(start); }
        // Every song that moves takes its lyrics along.
        const by = new Map([[cue.id, start - cue.startMs], ...mates.flatMap((o): [string, number][] => { const to = push.pushed.get(o.id); return to === undefined ? [] : [[o.id, to - o.startMs]]; })]);
        for (const [id, d] of lyricsAlong(scene.cues, by)) push.pushed.set(id, scene.cues.find((c) => c.id === id)!.startMs + d);
        last = { cueId: cue.id, kind, startMs: start, lengthMs: cue.lengthMs, shift: 0, pushed: push.pushed };
      } else {
        let len = Math.max(MIN_CUE_MS, cue.lengthMs + dms);
        const { head, reach } = headMagnet();
        if (!ev.ctrlKey && !ev.metaKey && head !== null && head - cue.startMs >= MIN_CUE_MS && Math.abs(head - cue.startMs - len) <= reach) len = head - cue.startMs;
        // A sound effect or music stops at the next cue of its lane; a speech cue may grow, and the author decides on release.
        if (cue.type !== 'speech' && nextStart !== Infinity) len = Math.min(len, Math.max(MIN_CUE_MS, nextStart - cue.startMs));
        len = Math.min(len, MAX_MS - cue.startMs);
        setSnap(!ev.ctrlKey && !ev.metaKey && cue.startMs + len === head ? head : null);
        last = { cueId: cue.id, kind, startMs: cue.startMs, lengthMs: len, shift: 0 };
      }
      setDrag(last);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing'); es.stop();
      setDrag(null); setSnap(null); // a speech cue's new length is kept in `ask` until it is answered
      if (!moved) {
        if (kind !== 'move') return;
        const go = () => (wasSelected ? seekAt(x0) : seek(cue.startMs));
        if (deferClick) pendingClick.current = setTimeout(() => { pendingClick.current = null; setSelId(cue.id); go(); }, 350);
        else go();
        return;
      }
      if (kind === 'move') { if (last.startMs !== cue.startMs) void commit(cue.id, { startMs: last.startMs, push: true }); }
      else if (last.lengthMs !== cue.lengthMs) {
        const oldEnd = cue.startMs + cue.lengthMs;
        const under = songs.has(cue.id); // a line of lyrics in a song moves only the lyrics after it: no lanes to choose
        const after = scene.cues.filter((c) => c.id !== cue.id && c.startMs >= oldEnd && (under || !songs.has(c.id))); // the lyrics of a song go with it
        const later = after.length;
        const byLane = under ? [] : lanes.map((l) => ({ id: l.id, title: l.title, colour: laneColour(l.colour), n: after.filter((c) => c.laneId === l.id).length })).filter((l) => l.n > 0);
        if (cue.type !== 'speech') void commit(cue.id, { lengthMs: last.lengthMs, mode: 'trim' });
        else if (later === 0 && (nextStart === Infinity || cue.startMs + last.lengthMs <= nextStart)) void commit(cue.id, { lengthMs: last.lengthMs, mode: 'ripple' });
        else setAsk({ drag: { ...last, shift: last.lengthMs - cue.lengthMs }, later, x: ev.clientX, y: ev.clientY, clamped: nextStart !== Infinity && cue.startMs + last.lengthMs > nextStart, lanes: byLane, off: [] });
      }
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  // Empty space: drag to move the view (a plain click seeks). The ruler seeks at once and follows the pointer.
  const onCanvasDown = (e: RPointerEvent) => {
    const el = scroller.current;
    const t = e.target as HTMLElement;
    if (e.button !== 0 || !el || t.closest('.tl-cue')) return;
    if (t.closest('.tl-ruler')) {
      seekAt(e.clientX);
      const move = (m: PointerEvent) => seekAt(m.clientX);
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
      return;
    }
    if (e.shiftKey && !readOnly) {
      // Shift-drag on empty space: a rectangle selects the cues it touches (added to the selection).
      const r = canvasRef.current!.getBoundingClientRect();
      const ax = e.clientX - r.left, ay = e.clientY - r.top, sl0 = el.scrollLeft;
      let bx = ax, by = ay;
      const move = (m: PointerEvent) => { bx = m.clientX - r.left + (el.scrollLeft - sl0); by = m.clientY - r.top; setBand({ x0: ax, y0: ay, x1: bx, y1: by }); };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        setBand(null);
        const l = Math.min(ax, bx), rr = Math.max(ax, bx), tp = Math.min(ay, by), bt = Math.max(ay, by);
        const hit = scene.cues.filter((c) => {
          const li = lanes.findIndex((q) => q.id === c.laneId);
          if (li < 0) return false;
          const s = shown(c), cx0 = x(s.start), cx1 = x(s.start + s.len), row = rowOf(c, li), cy0 = row.top + 3, cy1 = cy0 + row.h;
          return cx0 <= rr && cx1 >= l && cy0 <= bt && cy1 >= tp;
        }).map((c) => c.id);
        if (hit.length) setMulti((prev) => [...new Set([...prev, ...hit])]);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
      return;
    }
    const x0 = e.clientX, y0 = e.clientY, sl = el.scrollLeft, st = el.scrollTop;
    let panned = false;
    const move = (m: PointerEvent) => {
      if (!panned && Math.abs(m.clientX - x0) + Math.abs(m.clientY - y0) < DRAG_PX) return;
      if (!panned) { panned = true; el.classList.add('panning'); }
      el.scrollLeft = sl - (m.clientX - x0); el.scrollTop = st - (m.clientY - y0);
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      el.classList.remove('panning');
      if (!panned) { seekAt(x0); setMulti([]); }
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const startLaneResize = (e: RPointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const y0 = e.clientY, h0 = editLaneH;
    const move = (m: PointerEvent) => setEditH(Math.max(EDIT_MIN, Math.min(EDIT_MAX, Math.round(h0 + m.clientY - y0))));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('resizing-v'); };
    document.body.classList.add('resizing-v');
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const startLabelResize = (e: RPointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, w0 = labelW;
    const move = (m: PointerEvent) => setLabelPref(Math.max(60, Math.min(400, Math.round(w0 + m.clientX - x0))));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  // The panel is never taller than its lanes need: the ruler and the lanes, plus the horizontal scroll bar when there is one, so that no vertical scroll bar shows.
  const sectionRef = useRef<HTMLElement>(null);
  const fitHeight = () => {
    const sec = sectionRef.current, sc = scroller.current;
    const chrome = sec && sc ? sec.offsetHeight - sc.offsetHeight : 44;
    const bar = sc ? sc.offsetHeight - sc.clientHeight : 0; // the horizontal scroll bar (0 where scroll bars float over the content)
    return Math.round(chrome + bar + RULER_H + lanes.reduce((h, l) => h + LANE_H + lyricsH(l.id), 0) + 2);
  };
  // The panel goes smoothly to a height it is given (not one it is dragged to).
  const growing = useRef<Animation[]>([]);
  const slideTo = (to: number) => {
    const sec = sectionRef.current, sc = scroller.current, from = sec?.offsetHeight ?? to; // also halfway through the move before
    for (const a of growing.current) a.cancel();
    growing.current = [];
    setHeight(to);
    if (!sec || !sc || from === to || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timing = { duration: MS, easing: EASE };
    growing.current = [sec.animate([{ height: `${from}px` }, { height: `${to}px` }], timing)];
    // No vertical scroll bar on the way to a height that shows all lanes.
    if (to >= fitHeight()) growing.current.push(sc.animate([{ overflowY: 'hidden' }, { overflowY: 'hidden' }], timing));
  };
  // Moving to another scene sets the panel to the height that shows all its lanes, at most half the window; resizing by hand works afterwards.
  // A scene opened on load keeps the height the author left, unless that is more than the lanes need. Gaining or losing a lane in the same scene only shortens the panel.
  const shownScene = useRef(lastScene ?? scene.id);
  useEffect(() => {
    const fit = fitHeight();
    lastScene = scene.id;
    if (shownScene.current !== scene.id) { shownScene.current = scene.id; slideTo(Math.min(fit, Math.floor(window.innerHeight / 2))); }
    else if (height > fit) slideTo(fit);
  }, [lanes.length, sung.size, scene.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const startResize = (e: RPointerEvent) => {
    e.preventDefault();
    for (const a of growing.current) a.cancel();
    const y0 = e.clientY, h0 = height;
    const max = Math.min(600, Math.max(fitHeight(), 100)), min = Math.min(120, max);
    let latest = h0;
    const move = (m: PointerEvent) => { latest = Math.max(min, Math.min(max, h0 + (y0 - m.clientY))); setHeight(latest); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  // The keys of the timeline when it is the part in use (Bible, section 13, Keyboard). A lane reached with Up or Down stays
  // highlighted until Esc or a click; while it is, Left and Right go from cue to cue on it.
  const [laneOn, setLaneOn] = useState<string | null>(null);
  useEffect(() => setLaneOn(null), [scene.id]);
  /** Scrolls the lanes until this one shows. */
  const showLane = (i: number) => {
    const el = scroller.current;
    if (!el || laneTop[i] === undefined) return;
    const top = laneTop[i]! - RULER_H, bottom = laneTop[i]! + laneH[i]!;
    if (top < el.scrollTop) el.scrollTop = top; else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
  };
  // Ctrl with a letter (not Cmd, whose letters are the browser's and the system's): what the buttons of a lane do, for the
  // highlighted lane. Compression and level take the selected cue's lane when none is highlighted.
  const [levelAsk, setLevelAsk] = useState<{ laneId: string; n: number } | null>(null);
  const onCtrl = (key: string): boolean => {
    const on = lanes.find((l) => l.id === laneOn), lane = on ?? lanes.find((l) => l.id === target?.laneId);
    const dialog = () => setTimeout(() => document.querySelector<HTMLElement>('.backdrop .dialog :is(input, select, button):not(:disabled)')?.focus(), 30);
    const no = () => { wrongSound(); return true; };
    if (key === 'b') {
      if (!staff || readOnly || !scene.cues.length) return no();
      setBalance(on ? { laneIds: [on.id], scope: tr('Lane {0}, in the whole segment', on.title) } : { laneIds: null, scope: tr('All lanes of this segment') });
      dialog();
    } else if (key === 'c') {
      if (!staff || readOnly || !lane || !laneGains(content, lane.id).length) return no();
      setDucking(lane); dialog();
    } else if (key === 'l') {
      if (!staff || !lane || !laneGains(content, lane.id).length) return no();
      showLane(lanes.indexOf(lane));
      setLevelAsk({ laneId: lane.id, n: Date.now() });
    } else if (key === 'm') {
      if (readOnly || (!on && !target?.clipId)) return no();
      if (on) void runOnCue('PATCH', `/api/lanes/${on.id}`, { muted: !on.muted });
      else void runOnCue('PATCH', `/api/cues/${target!.id}`, { muted: !target!.muted });
    } else if (key === 's') {
      if (readOnly || !on) return no();
      void runOnCue('PATCH', `/api/lanes/${on.id}`, { solo: !on.solo });
    } else if (key === 'r') {
      if (!canRecord || !online || !target) return no(); // as the Record button
      nav?.record(target.id, true);
    } else return false;
    return true;
  };
  const ctrlRef = useRef(onCtrl); ctrlRef.current = onCtrl;
  // , and . move the selected cue, or the cues selected together, as dragging does: a single cue pushes those on its right
  // ahead. I and O cut off its beginning or its end at the playhead; nothing else moves. One press after another, each on
  // the latest content; while a key is held, presses that come before the last one is done are left out.
  const editing = useRef(0);
  const onEdit = (what: number | 'start' | 'end', held: boolean) => {
    if (held && (editing.current > 0 || typeof what !== 'number')) return;
    const id = target?.id, head = store?.pos?.ms ?? 0;
    if (readOnly || !id) { wrongSound(); return; }
    const together = typeof what === 'number' && multi.length > 1 ? multi : null;
    cancelPending(); setSelId(id);
    editing.current++;
    keyQueue.current = keyQueue.current.then(async () => {
      const { scene: sc } = keyState.current, cue = sc.cues.find((c) => c.id === id);
      let url = `/api/cues/${id}/place`, body: object | null = null;
      if (!cue) return;
      if (together) {
        const ids = new Set([...together, ...lyricsAlong(sc.cues, new Map(together.map((c) => [c, 1]))).keys()].filter((c) => sc.cues.some((q) => q.id === c)));
        const { lo, hi } = roomFor(sc.cues, ids, MAX_MS), by = Math.max(lo, Math.min(hi, what as number));
        if (by && ids.size) { url = '/api/cues/shift'; body = { cueIds: [...ids], deltaMs: by }; }
      } else if (typeof what === 'number') {
        const { lo } = roomFor(sc.cues, new Set([id]), MAX_MS), by = Math.max(lo, what);
        if (by) body = { startMs: cue.startMs + by, push: true };
      } else {
        const at = Math.round(head) - cue.startMs, take = cue.clips.find((k) => k.id === cue.clipId);
        if (!canCutAt(cue, at)) body = null;
        else if (what === 'end') body = { lengthMs: at, mode: 'trim' };
        else if (!take || take.loops !== 0 || take.lengthMs - at >= MIN_CUT_MS) body = { trimStartMs: cue.startMs + at };
      }
      if (!body) { wrongSound(); return; }
      const next = await runOnCue('POST', url, body);
      const then = next?.scenes.find((s) => s.id === sc.id);
      if (!next || !then) return;
      keyState.current = { ...keyState.current, content: next, scene: then };
      const now = then.cues.find((c) => c.id === id), el = scroller.current;
      if (typeof what === 'number' && now && el) { // the window goes along when the cue would leave it
        const px = x(now.startMs);
        if (px < el.scrollLeft || px > el.scrollLeft + vw - EDGE) el.scrollLeft = Math.max(0, what < 0 ? px - EDGE : px - vw + 2 * EDGE);
      }
    }).finally(() => { editing.current--; });
  };
  useEffect(() => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const key = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented || currentSection() !== 'timeline') return;
      const t = e.target as HTMLElement | null, k = e.key.toLowerCase();
      if (!/^[bclmrs]$/.test(k) || t?.closest('input:not([type=range]), textarea, select, [contenteditable="true"], [role=dialog]') || document.querySelector('.backdrop, body > .menu')) return;
      if (store?.rec || (k === 'c' && !mac && !getSelection()?.isCollapsed)) return; // elsewhere than on a Mac Ctrl+C copies what is marked
      e.preventDefault(); e.stopPropagation(); // Ctrl+S would save a document that stands beside
      if (!e.repeat) ctrlRef.current(k);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [store]);
  const onKeys = (e: KeyboardEvent): boolean => {
    const el = scroller.current, pos = store?.pos;
    if (e.key === 'Escape') { setLaneOn(null); return false; } // it also ends a selection or the audio editing
    if (!el || !pos || store?.currentSceneId() !== scene.id) return false;
    // In the panel of audio settings Tab, Enter, Up and Down are its own.
    if ((e.target as Element | null)?.closest?.('.tl-audio-panel') && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return false;
    if (e.key === 'Enter') {
      if (e.shiftKey || (e.target as Element | null)?.closest?.('button, a')) return false;
      if (readOnly || !target?.clipId) { wrongSound(); return true; } // no take, nothing to set
      const px = x(target.startMs);
      if (px > el.scrollLeft + vw - EDGE || px + x(target.lengthMs) < el.scrollLeft + EDGE) el.scrollLeft = Math.max(0, px - EDGE);
      cancelPending(); setSelId(target.id);
      onAudioEdit({ cueId: target.id, kind: 'level' });
      // The panel takes a moment to find its place, and cannot have the focus before.
      setTimeout(() => document.querySelector<HTMLInputElement>('.tl-audio-panel input[aria-label="Level"]')?.focus({ preventScroll: true }), 60);
      return true;
    }
    // Record, mute and solo are on their letters alone, too, as in most audio programs.
    if (/^[rms]$/i.test(e.key) && !e.shiftKey) { if (!e.repeat) onCtrl(e.key.toLowerCase()); return true; }
    const edit = editOf(e);
    if (edit !== null) { onEdit(edit, e.repeat); return true; }
    const page = e.key === 'PageUp' || e.key === 'PageDown', back = e.key === 'ArrowLeft' || e.key === 'PageUp';
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Tab') {
      const round = e.key === 'Tab', up = e.key === 'ArrowUp' || (round && e.shiftKey);
      if (e.shiftKey && !round) return false;
      const from = lanes.findIndex((l) => l.id === (laneOn ?? target?.laneId));
      const next = from < 0 ? (up && round ? lanes.length - 1 : 0) : from + (up ? -1 : 1);
      const i = round && lanes.length ? (next + lanes.length) % lanes.length : next, lane = lanes[i];
      if (!lane) { wrongSound(); return true; }
      setLaneOn(lane.id);
      const here = cueAt(scene.cues, lane.id, pos.ms);
      if (here) { setMulti([]); setSelId(here.id); }
      showLane(i);
      return true;
    }
    if ((!page && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || (page && e.shiftKey)) return false;
    if (laneOn && !page && !e.shiftKey) {
      const cue = cueBeside(scene.cues, laneOn, pos.ms, back ? -1 : 1);
      if (!cue) { wrongSound(); return true; }
      setMulti([]); setSelId(cue.id);
      const px = x(cue.startMs);
      if (px < el.scrollLeft || px > el.scrollLeft + vw - EDGE) el.scrollLeft = Math.max(0, px - EDGE);
      seek(cue.startMs);
      return true;
    }
    const by = page ? (vw / pps) * 1000 : e.shiftKey ? 10_000 : 1000;
    const to = Math.max(0, Math.min(scene.lengthMs, Math.round(pos.ms + (back ? -by : by))));
    if (to === pos.ms) { wrongSound(); return true; } // the scene ends here
    el.scrollLeft += x(to - pos.ms); // the window goes along, before the playhead, which would otherwise pull it
    seek(to);
    return true;
  };
  useEffect(() => { timelineKeys.current = onKeys; });
  useEffect(() => () => { timelineKeys.current = null; }, []);

  const ticks = useMemo(() => {
    const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => s * pps >= 70) ?? 600;
    const out: number[] = [];
    for (let t = 0; t * 1000 <= extentMs; t += step) out.push(t * 1000);
    return out;
  }, [pps, extentMs]);

  // While a cue is resized with ripple, the later cues are shown moving with it.
  const target = scene.cues.find((c) => c.id === selId) ?? scene.cues.find((c) => c.id === curCue);
  const online = useOnline();
  const canRecord = !readOnly && !recording && target?.type === 'speech';
  const view = drag ?? ask?.drag ?? null;
  const shown = (c: Cue): { start: number; len: number } => {
    if (seam && c.id === seam.aId) return { start: c.startMs, len: c.lengthMs + seam.delta };
    if (seam && c.id === seam.bId) return { start: c.startMs + seam.delta, len: c.lengthMs - seam.delta };
    const grouped = view?.group?.get(c.id);
    if (grouped !== undefined) return { start: grouped, len: c.lengthMs };
    if (view && c.id === view.cueId) return { start: view.startMs, len: view.lengthMs };
    const pushedTo = view?.pushed?.get(c.id);
    if (pushedTo !== undefined) return { start: pushedTo, len: c.lengthMs };
    return { start: c.startMs, len: c.lengthMs };
  };

  // Export of the scene shown, as from the scene's menu in the script.
  const notesForTarget = useNotes().forTarget;
  const sceneExport = useSceneExport(() => ({ scene, index: sceneIndex, characters, lanes: content.lanes, refsOf: cueRefsOf(notesForTarget),
    place: { projectTitle: content.project.title, chapterIndex: content.segment.chapterIndex, chapterTitle: content.segment.chapterTitle, segment: content.segment.position, segmentTitle: content.segment.title } }), onError);
  const noAudio = !scene.cues.some((c) => c.clipId && !c.muted);

  return (
    <section className="timeline" tabIndex={-1} ref={sectionRef} style={{ height }} data-testid="timeline" onPointerDownCapture={() => setLaneOn(null)} onPointerEnter={() => { over.current = true; }} onPointerLeave={() => { over.current = false; }}>
      <div className="tl-divider" onPointerDown={startResize} title={tr('Drag to resize')} />
      <div className="tl-head">
        {staff && <MenuButton className="tl-export" items={exportItems(sceneExport.ask, noAudio)} title={tr('Export this scene')}><ExportIcon /></MenuButton>}
        {sceneExport.dialogs}
        <b>{tr('Timeline')}</b>
        <span className="muted">{heading} · {clock(scene.lengthMs)}</span>
        <span className="grow" />
        <button className="tl-rec" disabled={!canRecord || !online} data-testid="timeline-record" onClick={() => target && nav?.record(target.id, true)}
          title={!online ? NEEDS_ONLINE : canRecord ? tr('Record a take for the selected cue (R)') : tr('Select a speech cue to record it')}><i />{tr('Record')}</button>
        <button className="tl-zoom" onClick={() => zoomBy(1 / 1.5)} title={tr('Zoom out')}>−</button>
        <button className="tl-zoom" onClick={() => zoomBy(1.5)} title={tr('Zoom in')}>+</button>
        <button className="tl-zoom wide" onClick={() => setZoom(null)} disabled={zoom === null} title={tr('Fit the scene (Ctrl/Cmd+0)')}>{tr('Fit')}</button>
        {readOnly ? <span className="muted small">{tr('View only')}</span> : (
          <TimelineHelp />)}
      </div>
      <div className="tl-main">
      <div className="tl-body" ref={scroller}>
        <div className="tl-inner" style={{ width: labelW + width }}>
          <div className="tl-labels" style={{ width: labelW }}>
            <div className="tl-corner" style={{ height: RULER_H }}>
              {staff && <button type="button" className="tl-bal-btn" data-testid="balance-all" disabled={readOnly || !scene.cues.length}
                title={tr('Balance audio of all lanes')} aria-label={tr('Balance audio of all lanes')} onClick={() => setBalance({ laneIds: null, scope: tr('All lanes of this segment') })}><BalanceIcon /><span>{tr('Balance audio…')}</span></button>}
            </div>
            {lanes.map((l, i) => {
              const ms = <LaneMuteSolo lane={l} readOnly={readOnly} run={(body) => void runOnCue('PATCH', `/api/lanes/${l.id}`, body)} />;
              return <div key={l.id} className={'tl-label' + (sung.has(l.id) ? ' sung' : '') + (silent.has(l.id) ? ' silent' : '') + (l.id === laneOn ? ' on' : '')} style={{ height: laneH[i], '--lyrics': `${lyricsH(l.id)}px` } as React.CSSProperties} title={l.title}>
                {staff && <LaneLevel lane={l} content={content} readOnly={readOnly} run={(m, u, b) => runOnCue(m, u, b)} ask={levelAsk?.laneId === l.id ? levelAsk.n : 0} onEscape={() => sectionRef.current?.focus({ preventScroll: true })} onBalance={() => setBalance({ laneIds: [l.id], scope: tr('Lane {0}, in the whole segment', l.title) })} onDuck={() => setDucking(l)} />}
                <i style={{ background: laneColour(l.colour) }} /><span className="tl-label-title">{l.title}</span>
                {sung.has(l.id) && <span className={'tl-label-lyrics' + (staff ? ' after-level' : '')}>{tr('Lyrics')}</span>}
                {(!readOnly || l.muted || l.solo) && ms}
                {editCue?.laneId === l.id && <div className="tl-lane-grip" onPointerDown={startLaneResize} onDoubleClick={() => setEditH(0)} title={tr('Drag to make the lane taller or shorter for editing the automation (double-click: the standard height)')}><i /></div>}
              </div>;
            })}
            <div className="tl-label-grip" onPointerDown={startLabelResize} onDoubleClick={() => setLabelPref(0)} title={tr('Drag to resize (double-click: fit the longest name)')} />
          </div>
          <div className="tl-canvas" ref={canvasRef} style={{ width, height: Math.max(totalH, RULER_H + LANE_H) }}
            onPointerDown={onCanvasDown}>
            <div className="tl-ruler" style={{ height: RULER_H }}>
              {ticks.map((t) => <span key={t} style={{ left: x(t) }}>{clock(t)}</span>)}
              {!readOnly && clipping.map((r) => (
                <button key={'fix' + r.startMs} type="button" className="tl-clip-fix" style={{ left: x((r.startMs + r.endMs) / 2) - 9 }}
                  title={tr('Compress lanes to avoid signal clipping')} aria-label={tr('Compress lanes to avoid signal clipping')} onPointerDown={(e) => e.stopPropagation()} onClick={() => setCompressing(r)}>
                  <svg viewBox="0 0 24 14" width="12" height="7" aria-hidden="true"><path d="M1 7h3l2-4 3 8 3-10 3 12 2-6h6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>))}
            </div>
            <div className="tl-grid" style={{ top: RULER_H, '--s': `${pps}px`, '--t': `${pps * 10}px`, '--sec': pps >= 6 ? 1 : 0 } as React.CSSProperties} />
            {lanes.map((l, i) => <div key={l.id} className={'tl-lane' + (silent.has(l.id) ? ' silent' : '') + (l.id === laneOn ? ' on' : '')} style={{ top: laneTop[i], height: laneH[i] }} />)}
            {clipping.map((r) => <div key={r.startMs} className="tl-clip-region" title={tr('The lanes together may reach the red zone here')} style={{ left: x(r.startMs), width: Math.max(2, x(r.endMs) - x(r.startMs)), top: RULER_H, bottom: 0 }} />)}
            {scene.cues.map((c) => {
              const li = lanes.findIndex((l) => l.id === c.laneId);
              if (li < 0) return null;
              const s = shown(c);
              return <CueBlock key={c.id} cue={c} lane={lanes[li]!} left={x(s.start)} width={Math.max(3, x(s.len))} lengthMs={s.len}
                top={rowOf(c, li).top} h={rowOf(c, li).h} silent={silent.has(c.laneId)} now={c.id === curCue} sel={c.id === target?.id} dragging={view?.cueId === c.id || !!view?.group?.has(c.id)} multi={multi.includes(c.id)} readOnly={readOnly}
                editing={c.id === editId ? audioEdit!.kind : null} onEditAudio={() => { cancelPending(); onAudioEdit({ cueId: c.id, kind: 'level' }); }}
                onSeekIn={(ms) => seek(c.startMs + ms)}
                onEnvelope={(points) => void runOnCue('PATCH', `/api/clips/${c.clipId}`, { [ENVELOPE_KEY[audioEdit!.kind]]: points })}
                onFade={(patch) => void runOnCue('PATCH', `/api/clips/${c.clipId}`, patch)}
                onMove={begin(c, 'move')} onResize={begin(c, 'resize')} onMenu={openMenu(c, lanes[li]!)} />;
            })}
            {editCue && (() => {
              const li = lanes.findIndex((l) => l.id === editCue.laneId), s = shown(editCue), k = editCue.clips.find((q) => q.id === editCue.clipId);
              if (li < 0 || !k) return null;
              return (
                <AudioPanel onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                  <div className="tl-ap-head"><b>{tr('Audio settings')}</b><span className="tl-ap-right"><button className="tl-ap-done" onClick={endEdit}>{tr('Done')}</button>
                    <AudioHelp /></span></div>
                  <AudioSliders clip={k} run={(m, u, b) => void runOnCue(m, u, b)} env={audioEdit!.kind} onEnv={(kind) => onAudioEdit({ cueId: editCue.id, kind })} />
                </AudioPanel>);
            })()}
            {cuttable.map((c) => {
              const li = lanes.findIndex((l) => l.id === c.laneId);
              return li < 0 ? null : (
                // Only the handle at the top takes clicks: the line itself lets them through to the envelope, since the first click of a
                // double click (which adds a point) puts the playhead, and so this line, right under the pointer.
                <button key={'cut' + c.id} type="button" className="tl-cut split" aria-label={tr('Split cue here')} style={{ left: x(headMs), top: laneTop[li]! + 3, height: mainH[li]! - 6 }}
                  onPointerDown={(e) => e.stopPropagation()} onClick={() => void runOnCue('POST', `/api/cues/${c.id}/split`, splitBody(headMs - c.startMs))}>
                  <span className="tl-cut-grip" aria-hidden="true" /><span className="tl-cut-tag"><SplitIcon />{tr('Split cue here')}</span></button>);
            })}
            {mergeable.map(([a, b]) => {
              const li = lanes.findIndex((l) => l.id === a.laneId);
              return li < 0 ? null : (
                <button key={'merge' + a.id} type="button" className={'tl-cut merge' + (seam?.aId === a.id ? ' moving' : '')} aria-label={tr('Merge cues (drag to move the cut)')}
                  style={{ left: x(b.startMs + (seam?.aId === a.id ? seam.delta : 0)), top: laneTop[li]! + 3, height: mainH[li]! - 6 }}
                  onPointerDown={seamDown(a, b)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void runOnCue('POST', `/api/cues/${a.id}/merge-next`); } }}>
                  <span className="tl-merge-mark"><MergeIcon /></span><span className="tl-cut-tag"><MergeIcon />{tr('Merge cues · drag to move the cut')}</span></button>);
            })}
            {snap !== null && <div className="tl-snap" style={{ left: x(snap), top: RULER_H, bottom: 0 }} />}
            {band && <div className="tl-band" style={{ left: Math.min(band.x0, band.x1), top: Math.min(band.y0, band.y1), width: Math.abs(band.x1 - band.x0), height: Math.abs(band.y1 - band.y0) }} />}
            <Playhead sceneId={scene.id} x={x} onFrame={glide} />
          </div>
        </div>
      </div>
      <MasterMeterView store={nav?.store} showRegions={showClips} note={clipNote} onShowRegions={viewOnly ? undefined : (on) => { justOn.current = on; setClipNote(null); setShowClips(on); }} />
      </div>
      {menu && <Menu anchor={{ x: menu.x, y: menu.y }} onClose={() => setMenu(null)}
        items={audioMenuItems(menu.cue, { nav: nav && { ...nav, record: (id) => nav.record(id, true) }, run: (m, u, b, p) => runOnCue(m, u, b, p),
          offerTranscribe: capture && voice?.enabled && perms.can('ai.generate') ? () => setAskTranscribe(menu.cue.id) : undefined,
          chooseAudio: () => setPicking({ cue: menu.cue, colour: menu.colour }), generate: (p) => setGenerating({ cue: menu.cue, preset: p }), voice, removeAudio: (clipId) => setRemoving(clipId ? { ...menu.cue, clipId } : menu.cue), edit: (kind) => onAudioEdit({ cueId: menu.cue.id, kind }) })} />}
      {picking && <AudioPicker cue={picking.cue} content={content} colour={picking.colour} onContent={onContent} onError={onError} onClose={() => setPicking(null)} />}
      {removing && <RemoveAudioDialog cue={removing} onContent={onContent} onError={onError} onClose={() => setRemoving(null)} />}
      {askTranscribe && capture && <Confirm title={tr('Transcribe audio')} confirmLabel={tr('Transcribe')} message={tr('Transcribe the speech in the uploaded audio into the cue’s text?')}
        onConfirm={() => { capture.transcribe(askTranscribe); }} onClose={() => setAskTranscribe(null)} />}
      {deleting && <RemoveCuesDialog n={deleting.length} cueId={deleting.length === 1 ? deleting[0] : undefined} onRemove={(forever) => deleteCues(deleting, forever)} onClose={() => setDeleting(null)} />}
      {compressing && analysis && <CompressRegionDialog region={compressing} analysis={analysis} lanes={content.lanes} onClose={() => setCompressing(null)} onApply={applyCompression} />}
      {ducking && <DuckDialog lane={ducking} content={content} sceneId={scene.id} run={runDuck} onClose={() => setDucking(null)} />}
      {balance && <BalanceDialog scope={balance.scope} run={runBalance} automate={runAutomate} onClose={() => setBalance(null)} />}
      {generating && <GenerateDialog cue={content.scenes.flatMap((sc) => sc.cues).find((q) => q.id === generating.cue.id) ?? generating.cue} characters={characters} preset={generating.preset} onContent={onContent} onClose={() => setGenerating(null)} />}
      {ask && (
        <div className="tl-ask" role="dialog" style={{ left: Math.max(8, Math.min(window.innerWidth - 330, ask.x - 150)), bottom: window.innerHeight - ask.y + 14 }}>
          <div>{tr('Shift {0} with it?', shifting === 0 ? tr('no later cues') : (shifting === 1 ? tr('the {0} later cue', shifting) : tr('the {0} later cues', shifting)))}</div>
          {ask.lanes.length > 0 && (
            <div className="tl-ask-lanes">
              {ask.lanes.map((l) => (
                <label key={l.id}>
                  <input type="checkbox" checked={!ask.off.includes(l.id)} onChange={(e) => { const on = e.target.checked; setAsk((a) => a && { ...a, off: on ? a.off.filter((i) => i !== l.id) : [...a.off, l.id] }); }} />
                  <i style={{ background: l.colour }} /><span>{l.title}</span><small className="muted">{(l.n === 1 ? tr('{0} cue', l.n) : tr('{0} cues', l.n))}</small>
                </label>
              ))}
            </div>
          )}
          {ask.clamped && <div className="muted small">{tr('If the cues on its own lane stay, this cue stops where the next one begins.')}</div>}
          <div className="row">
            <button className="primary" autoFocus disabled={shifting === 0} onClick={() => void answer('ripple')}>{tr('Shift them')}</button>
            <button onClick={() => void answer('trim')}>{tr('Keep them in place')}</button>
            <button className="tl-ask-x" onClick={() => void answer(null)}>{tr('Cancel')}</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** The playhead glides between the store's 100 ms steps; while playing it reports each frame so the view can follow it. */
const Playhead = memo(function Playhead({ sceneId, x, onFrame }: { sceneId: string; x: (ms: number) => number; onFrame: (ms: number, playing: boolean) => void }) {
  const nav = useNav();
  const store = nav?.store;
  const el = useRef<HTMLDivElement>(null);
  const xr = useRef(x); xr.current = x;
  const fr = useRef(onFrame); fr.current = onFrame;
  const stamp = useRef({ ms: -1, at: 0 });
  const draw = useRef<(follow?: boolean) => void>(() => {});
  draw.current = (follow = false) => {
    const d = el.current;
    if (!d || !store) return;
    const on = store.currentSceneId() === sceneId && store.pos;
    if (!on) { d.style.display = 'none'; return; }
    const ms = store.playing ? stamp.current.ms + Math.min(performance.now() - stamp.current.at, 150) : store.pos!.ms;
    d.style.display = '';
    d.style.left = xr.current(ms) + 'px';
    if (follow) fr.current(ms, store.playing);
  };
  useEffect(() => {
    if (!store) return;
    let raf = 0;
    const loop = () => { draw.current(true); raf = store.playing ? requestAnimationFrame(loop) : 0; };
    // The window follows the playhead only when the playhead has moved (or playing started or stopped): a store update that changes nothing about it (the content was
    // saved, a fade changed) must not bring the window back to a playhead that is out of view.
    let seen = '';
    const sync = () => {
      stamp.current = { ms: store.pos?.ms ?? -1, at: performance.now() };
      const key = `${store.currentSceneId()}:${store.pos?.ms ?? -1}:${store.playing}`, moved = key !== seen; seen = key;
      if (store.playing && !raf) raf = requestAnimationFrame(loop); else if (!store.playing) draw.current(moved);
    };
    sync();
    const off = store.subscribe(sync);
    return () => { off(); cancelAnimationFrame(raf); };
  }, [store, sceneId]);
  useLayoutEffect(() => draw.current());
  return <div className="tl-playhead" ref={el} style={{ display: 'none' }} />;
});

/** The audio settings of the cue being edited: a panel outside the timeline (so nothing clips it), beside the cue, on the left when the screen ends on the right, and moved up when it would run off the bottom. */
/** The middle value of some levels (null for none). */
export const medianOf = (values: number[]): number | null => {
  const v = [...values].sort((a, b) => a - b), n = v.length;
  return n === 0 ? null : n % 2 ? v[(n - 1) / 2]! : (v[n / 2 - 1]! + v[n / 2]!) / 2;
};

/** The levels of the takes a lane's cues play, in the whole segment. */
export const laneGains = (content: SegmentContent, laneId: string): number[] => content.scenes.flatMap((s) => s.cues)
  .filter((c) => c.laneId === laneId && c.clipId).map((c) => c.clips.find((k) => k.id === c.clipId)?.gainDb).filter((g): g is number => g !== undefined);

const levelText = (v: number) => tr('{0}{1} dB', v > 0 ? '+' : '', v.toFixed(1));

type LaneRun = (method: string, url: string, body?: unknown) => unknown; // a promise when it can be waited for
/**
 * The lane level slider (Bible, decision log 2026-11-20): it shows the median level of the lane's takes; letting it go moves
 * the level of every take on the lane by the same number of dB, so the lane gets louder or quieter as a whole. Used in the
 * timeline's lane popover and in the phone's lane panel.
 */
export function LaneLevelRow({ lane, content, readOnly, run, label = tr('Level') }: { lane: Lane; content: SegmentContent; readOnly: boolean; run: LaneRun; label?: ReactNode }) {
  const median = medianOf(laneGains(content, lane.id));
  const [value, setValue] = useState(median ?? 0);
  // What was asked for, what the server has, and whether a change is on its way: changes go one after another, each from
  // where the last one left off, so a held key moves the lane step by step without counting a step twice.
  const now = useRef({ wanted: median ?? 0, sent: median ?? 0, busy: false });
  useEffect(() => { if (!now.current.busy) { now.current.wanted = now.current.sent = median ?? 0; setValue(median ?? 0); } }, [median]);
  const medianRef = useRef(median); medianRef.current = median;
  const commit = async (v: number) => {
    const s = now.current;
    if (median === null) return;
    s.wanted = v;
    if (s.busy) return;
    s.busy = true;
    while (Math.abs(s.wanted - s.sent) >= 0.005) {
      const to = s.wanted;
      await run('POST', `/api/lanes/${lane.id}/level`, { deltaDb: Math.round((to - s.sent) * 100) / 100 });
      s.sent = to;
    }
    s.busy = false;
    // Where the lane really is now: a take at the end of its range stays there, and a change may have failed.
    setTimeout(() => { if (!s.busy) { s.wanted = s.sent = medianRef.current ?? 0; setValue(s.sent); } }, 0);
  };
  /** The arrows, + and −: a step, heard and seen on the lane at once. */
  const step = (e: React.KeyboardEvent) => {
    const by = e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === '+' || e.key === '=' ? 0.5 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === '-' ? -0.5 : 0;
    if (!by || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const v = Math.max(LEVEL_MIN_DB, Math.min(LEVEL_MAX_DB, Math.round((now.current.wanted + by) * 100) / 100));
    setValue(v); void commit(v);
  };
  return (
    <div className="as-row lane">
      <span className="as-name" title={tr("The middle level of the lane's takes")}>{label}</span>
      <Slider min={LEVEL_MIN_DB} max={LEVEL_MAX_DB} step={0.5} value={value} disabled={readOnly || median === null} aria-label={tr('Level of {0}', lane.title)} onKeyDown={step}
        onChange={(e) => setValue(Number(e.target.value))}
        onPointerUp={(e) => void commit(Number(e.currentTarget.value))} onKeyUp={(e) => { if (/^(Home|End|Page)/.test(e.key)) void commit(Number(e.currentTarget.value)); }} />
      <output>{median === null ? '—' : levelText(value)}</output>
    </div>
  );
}

/** The lane level button left of a lane's name in the timeline, opening its slider. */
/** Mute (M, above) and solo (S, below) of a lane, at the right of its label: both show on hover; when the pointer leaves, the one that is on stays and slides to the middle. */
function LaneMuteSolo({ lane, readOnly, run }: { lane: Lane; readOnly: boolean; run: (body: { muted?: boolean; solo?: boolean }) => void }) {
  return (
    <span className={'tl-ms' + (lane.muted !== lane.solo ? ' one' : '')}>
      <button type="button" className={'m' + (lane.muted ? ' on' : '')} disabled={readOnly} aria-pressed={lane.muted} title={lane.muted ? tr('Unmute the lane') : tr('Mute the lane')}
        onClick={(e) => { e.stopPropagation(); run({ muted: !lane.muted }); }}>M</button>
      <button type="button" className={'s' + (lane.solo ? ' on' : '')} disabled={readOnly} aria-pressed={lane.solo} title={lane.solo ? tr('Stop the solo') : tr('Solo: hear only this lane (and other soloed lanes)')}
        onClick={(e) => { e.stopPropagation(); run({ solo: !lane.solo }); }}>S</button>
    </span>);
}

function LaneLevel({ lane, content, readOnly, run, ask, onEscape, onBalance, onDuck }: { lane: Lane; content: SegmentContent; readOnly: boolean; run: LaneRun;
  /** Changes when the keyboard asks for the slider. */
  ask: number; onEscape: () => void; onBalance: () => void; onDuck: () => void }) {
  const gains = laneGains(content, lane.id);
  const median = medianOf(gains);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const open = () => { const r = opener.current!.getBoundingClientRect(); setAt({ x: r.right + 6, y: r.top }); };
  useKeepInView(pop);
  useEffect(() => {
    if (!ask) return;
    open();
    const t = setTimeout(() => pop.current?.querySelector<HTMLInputElement>('input[type=range]')?.focus({ preventScroll: true }), 30);
    return () => clearTimeout(t);
  }, [ask]);
  useEffect(() => {
    if (!at) return;
    const away = (e: PointerEvent) => { if (!pop.current?.contains(e.target as Node)) setAt(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setAt(null); onEscape(); } };
    window.addEventListener('pointerdown', away, true); window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc); };
  }, [at]);
  const none = median === null;
  return (
    <>
      <button type="button" ref={opener} className={'tl-lane-level' + (at ? ' on' : '')} disabled={none} data-testid="lane-level"
        title={none ? tr('No takes on this lane yet') : tr('Lane level: {0} (the middle level of its takes)', levelText(median))} aria-label={tr('Lane level')}
        onClick={() => { if (at) setAt(null); else open(); }}>
        <LaneLevelIcon />
      </button>
      {at && !none && createPortal(
        <div ref={pop} className="tl-lane-pop" role="dialog" aria-label={tr('Level of {0}', lane.title)}
          style={{ left: Math.min(at.x, window.innerWidth - 328), top: Math.max(8, at.y) }}>
          <div className="tl-ap-head"><b>{lane.title}</b><span className="muted small">{(gains.length === 1 ? tr('{0} take', gains.length) : tr('{0} takes', gains.length))}</span></div>
          <LaneLevelRow lane={lane} content={content} readOnly={readOnly} run={run} />
          <p className="muted small">{readOnly ? tr('View only.') : tr('Moves every take on this lane by the same amount.')}</p>
          {!readOnly && <div className="tl-bal-row"><button type="button" data-testid="lane-balance" onClick={() => { setAt(null); onBalance(); }}>{tr('Balance audio')}</button> <button type="button" data-testid="lane-duck" onClick={() => { setAt(null); onDuck(); }}>{tr('Automate Compression')}</button></div>}
        </div>, document.body)}
    </>
  );
}

export const LaneLevelIcon = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 2v12M8 2v12M12 2v12" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity=".55" /><rect x="2" y="8" width="4" height="2.6" rx="1" fill="currentColor" /><rect x="6" y="4" width="4" height="2.6" rx="1" fill="currentColor" /><rect x="10" y="10" width="4" height="2.6" rx="1" fill="currentColor" /></svg>
);

function AudioPanel({ children, ...rest }: { children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let raf = 0;
    const place = () => {
      raf = requestAnimationFrame(place);
      const d = el.current, cue = document.querySelector('.tl-cue.audio-edit');
      if (!d || !cue) return;
      const r = cue.getBoundingClientRect(), w = d.offsetWidth, h = d.offsetHeight, W = window.innerWidth, H = window.innerHeight;
      // 1. Room to the right of the cue: the panel's top left corner at the cue's top right corner (plus the margin).
      // 2. Otherwise room below: right edges aligned (less the margin), the panel under the cue.
      // 3. Otherwise above the cue, right edges aligned.
      const m = 8;
      let left: number, top: number;
      if (r.right + m + w <= W - m) { left = r.right + m; top = Math.max(m, Math.min(r.top, H - m - h)); }
      else {
        left = Math.max(m, Math.min(r.right - w - m, W - m - w));
        top = r.bottom + m + h <= H - m ? r.bottom + m : Math.max(m, r.top - h - m);
      }
      d.style.left = left + 'px'; d.style.top = top + 'px'; d.style.visibility = '';
    };
    place();
    return () => cancelAnimationFrame(raf);
  }, []);
  return createPortal(<div ref={el} className="tl-audio-panel" style={{ visibility: 'hidden' }} {...rest}>{children}</div>, document.body);
}

/**
 * How loud a cue plays, from the peaks of its take (the loudest sample of every 100 ms, in dBFS) plus its level and its
 * volume envelope: the median, the quietest and the loudest 100 ms. Silent stretches (-60 dB and below) are left out.
 */
export function cueLevelStats(peaks: Peaks, clip: Clip, playedMs: number): { median: number; min: number; max: number } | null {
  const out: number[] = [];
  for (let t = 0; t < playedMs; t += peaks.step) {
    const a = Math.floor((clip.offsetMs + sourceAt(clip.speed, clip.speedPoints, t)) / peaks.step);
    const b = Math.max(a + 1, Math.floor((clip.offsetMs + sourceAt(clip.speed, clip.speedPoints, Math.min(playedMs, t + peaks.step))) / peaks.step));
    let m = 0;
    for (let i = a; i < b && i < peaks.data.length; i++) m = Math.max(m, peaks.data[i]!);
    if (m === 0) continue;
    out.push((m / 255) * 60 - 60 + clip.gainDb + envelopeValue(clip.volumePoints, t, 'level'));
  }
  if (!out.length) return null;
  out.sort((x, y) => x - y);
  const n = out.length, median = n % 2 ? out[(n - 1) / 2]! : (out[n / 2 - 1]! + out[n / 2]!) / 2;
  return { median, min: out[0]!, max: out[n - 1]! };
}

/** Shown at the bottom of a cue under the pointer: the median level in the middle, how far the quietest and loudest parts are from it at the left and right. */
function CueLevel({ stats, width }: { stats: { median: number; min: number; max: number }; width: number }) {
  const d = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(1)}`;
  const wide = width >= 120;
  return (
    <div className="tl-level" title={tr('Median {0} dB · quietest {1} dB · loudest {2} dB (peaks, with the level and envelope)', stats.median.toFixed(1), stats.min.toFixed(1), stats.max.toFixed(1))}>
      {wide && <span className="lo">{d(stats.min - stats.median)}</span>}
      <b>{tr('{0} dB', d(stats.median).replace('±', ''))}</b>
      {wide && <span className="hi">{d(stats.max - stats.median)}</span>}
    </div>
  );
}

const CueBlock = memo(function CueBlock({ cue, lane, left, width, lengthMs, top, h, silent, now, sel, dragging, multi, readOnly, editing, onEditAudio, onEnvelope, onFade, onSeekIn, onMove, onResize, onMenu }: {
  cue: Cue; lane: Lane; left: number; width: number; lengthMs: number; top: number; h: number; silent: boolean; now: boolean; sel: boolean; dragging: boolean; multi: boolean; readOnly: boolean;
  editing: EnvelopeKind | null; onEditAudio: () => void; onEnvelope: (points: [number, number][] | null) => void; onFade: (patch: { fadeInMs?: number; fadeOutMs?: number }) => void; onSeekIn: (ms: number) => void;
  onMove: (e: RPointerEvent) => void; onResize: (e: RPointerEvent) => void; onMenu: (e: React.MouseEvent) => void;
}) {
  const nav = useNav();
  const past = useStoreValue(nav?.store, (s) => s.cueState(cue.id) === 2000, false);
  const clip = cue.clips.find((k) => k.id === cue.clipId) ?? null;
  const colour = laneColour(lane.colour);
  // While the cue is stretched, its audio piece is shown fitting the new length (from the same start, up to the end of the file); the server does the same on release.
  const stretching = dragging && lengthMs !== cue.lengthMs;
  const clipMs = clip && stretching && clip.loops === 0 && clip.assetDurationMs !== null ? Math.max(0, Math.min(lengthMs, (clip.assetDurationMs - clip.offsetMs) / clip.speed)) : clip?.lengthMs ?? 0;
  const [peaks, setPeaks] = useState<Peaks | null>(null);
  useEffect(() => {
    setPeaks(null);
    if (!clip?.hasPeaks) return;
    let live = true;
    void loadPeaks(clip.assetId).then((p) => live && setPeaks(p));
    return () => { live = false; };
  }, [clip?.assetId, clip?.hasPeaks, clip?.status]);
  const stats = useMemo(() => (clip && peaks ? cueLevelStats(peaks, clip, Math.min(lengthMs, clipMs)) : null), [peaks, clip, lengthMs, clipMs]);
  return (
    <div className={'tl-cue' + (now ? ' now' : '') + (sel ? ' sel' : '') + (multi ? ' multi' : '') + (past ? ' past' : '') + (dragging ? ' dragging' : '') + (clip ? '' : ' empty') + (cue.lyrics ? ' lyrics' : '') + (cue.muted ? ' muted' : '') + (silent ? ' silent' : '') + (editing ? ' audio-edit' : '') + (cue.review ? ' review-' + cue.review : '')} data-cue-id={cue.id}
      style={{ left, width, top: top + 3, height: h, '--c': colour } as React.CSSProperties}
      onPointerDown={editing ? undefined : onMove} onContextMenu={onMenu} title={cue.text || (cue.lyrics ? tr('lyrics') : tr(cue.type))}
      onDoubleClick={() => { if (clip && !readOnly && !editing) onEditAudio(); }}>
      {clip && peaks && <Wave peaks={peaks} offsetMs={clip.offsetMs} clipMs={clipMs} lengthMs={lengthMs} width={width} colour={colour} speed={clip.speed} speedPoints={clip.speedPoints} height={h} />}
      {clip && editing && !readOnly ? <EnvelopeEditor key={editing} kind={editing} points={clip[ENVELOPE_KEY[editing]]} lengthMs={lengthMs} width={width} height={h} onChange={onEnvelope} onSeek={(ms) => onSeekIn(ms)} fadeInMs={clip.fadeInMs} fadeOutMs={clip.fadeOutMs} onFade={onFade} />
        : clip && ((Array.isArray(clip.volumePoints) && clip.volumePoints.length > 0) || clip.fadeInMs > 0 || clip.fadeOutMs > 0) && <EnvelopeLine points={Array.isArray(clip.volumePoints) ? clip.volumePoints : []} lengthMs={lengthMs} width={width} height={h} fadeInMs={clip.fadeInMs} fadeOutMs={clip.fadeOutMs} />}
      <span className="tl-text">{plainMd(cue.text) || (cue.type === 'speech' ? '' : cue.lyrics ? tr('lyrics') : tr(cue.type))}</span>
      {stats && !editing && width >= 56 && <CueLevel stats={stats} width={width} />}
      {!readOnly && <div className="tl-grip" onPointerDown={onResize} />}
    </div>
  );
});

/** The vertical scale of an envelope: the top is the highest value, and a speed is spread by octaves so that 1 sits in the middle. */
function envScale(kind: EnvelopeKind, height: number) {
  const { min, max, neutral } = ENVELOPE_RANGE[kind];
  const f = kind === 'speed' ? Math.log2 : (v: number) => v, g = kind === 'speed' ? (v: number) => 2 ** v : (v: number) => v;
  const span = Math.max(1, height - 6);
  const y = (v: number) => 3 + ((f(max) - f(v)) / (f(max) - f(min))) * span;
  const value = (py: number): number => {
    if (Math.abs(py - y(neutral)) < 5) return neutral; // sticks to "no change"
    const raw = g(f(max) - ((py - 3) / span) * (f(max) - f(min)));
    const clamped = Math.max(min, Math.min(max, raw));
    return kind === 'level' ? Math.round(clamped * 2) / 2 : kind === 'pitch' ? Math.round(clamped / 10) * 10 : Math.round(clamped * 100) / 100;
  };
  return { y, value };
}
const envText = (kind: EnvelopeKind, v: number) => (kind === 'level' ? tr('{0}{1} dB', v > 0 ? '+' : '', v.toFixed(1)) : kind === 'pitch' ? tr('{0}{1} st', v > 0 ? '+' : '', (v / 100).toFixed(1)) : `${v.toFixed(2)}×`);

/**
 * The line of a take's level: its envelope, with the fades drawn as part of it. A fade in starts at silence (the bottom) at the start of the take and reaches
 * the envelope's level `fadeIn` ms later; a fade out leaves the envelope's level `fadeOut` ms before the end and reaches silence at the end.
 * The fades are properties of the take (not envelope points); this only draws them.
 */
function levelPath(points: [number, number][], lengthMs: number, fadeIn: number, fadeOut: number, x: (ms: number) => number, y: (db: number) => number): string {
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  const at = (ms: number) => envelopeValue(sorted.length ? sorted : null, ms, 'level');
  const from = fadeIn > 0 ? fadeIn : 0, to = fadeOut > 0 ? lengthMs - fadeOut : lengthMs;
  const out: string[] = [fadeIn > 0 ? `M${x(0)},${y(VOLUME_MIN_DB)} L${x(fadeIn)},${y(at(fadeIn))}` : `M${x(0)},${y(at(0))}`];
  for (const [ms, db] of sorted) if (ms > from && ms < to) out.push(`L${x(ms)},${y(db)}`);
  out.push(fadeOut > 0 ? `L${x(to)},${y(at(to))} L${x(lengthMs)},${y(VOLUME_MIN_DB)}` : `L${x(lengthMs)},${y(at(lengthMs))}`);
  return out.join(' ');
}

/** The clip field that holds the envelope of each setting. */
export const ENVELOPE_KEY = { level: 'volumePoints', pitch: 'pitchPoints', speed: 'speedPoints' } as const;

/** The envelope being edited on the cue: click to add a point, drag to move it, double-click a point to remove it. */
export function EnvelopeEditor({ kind, points, lengthMs, width, height, onChange, onSeek, fadeInMs = 0, fadeOutMs = 0, onFade }: { kind: EnvelopeKind; points: [number, number][] | null; lengthMs: number; width: number; height: number; onChange: (p: [number, number][] | null) => void; /** A single click: the playing time (ms from the start of the take) to move the playhead to. */ onSeek: (ms: number) => void;
  /** The level envelope's corner handles set the take's fade in and fade out (ms); without `onFade` there are none. */
  fadeInMs?: number; fadeOutMs?: number; onFade?: (patch: { fadeInMs?: number; fadeOutMs?: number }) => void }) {
  const [pts, setPts] = useState<[number, number][]>(Array.isArray(points) ? points : []);
  const dragging = useRef<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [held, setHeld] = useState<number | null>(null); // the point being dragged (state, so its value label follows it)
  const moved = useRef(false);
  const lastTap = useRef<{ i: number | null; t: number; x: number; y: number } | null>(null);
  useEffect(() => { if (dragging.current === null) setPts(Array.isArray(points) ? points : []); }, [points]);
  // Fades: the bottom corners show a handle when the pointer comes near; pressing it opens a horizontal slide with a node, letting go sets the fade, Esc cancels.
  const FADE_W = 38, FADE_H = 28, FADE_STEP = 10;
  const canFade = kind === 'level' && !!onFade && width >= 100;
  const [corner, setCorner] = useState<'in' | 'out' | null>(null);
  const [fade, setFadeState] = useState<null | { side: 'in' | 'out'; ms: number }>(null);
  const fadeRef = useRef<typeof fade>(null);
  const setFade = (f: typeof fade) => { fadeRef.current = f; setFadeState(f); };
  const cancelledFade = useRef(false);
  const room = (side: 'in' | 'out') => Math.max(0, lengthMs - (side === 'in' ? fadeOutMs : fadeInMs)); // fade in plus fade out must fit in the cue
  useEffect(() => {
    if (!fade) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation(); e.preventDefault(); // the Escape that ends editing the cue's audio is not for this
      cancelledFade.current = true; setFade(null);
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [fade !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  const fadeFrom = (e: React.PointerEvent, side: 'in' | 'out') => {
    const r = (e.currentTarget as Element).closest('svg')!.getBoundingClientRect();
    const frac = side === 'in' ? (e.clientX - r.left) / Math.max(1, r.width) : (r.right - e.clientX) / Math.max(1, r.width);
    return Math.max(0, Math.min(room(side), Math.round((frac * lengthMs) / FADE_STEP) * FADE_STEP));
  };
  const startFade = (side: 'in' | 'out') => (e: React.PointerEvent) => {
    e.stopPropagation(); e.preventDefault();
    cancelledFade.current = false;
    (e.currentTarget as Element).closest('svg')!.setPointerCapture(e.pointerId);
    setFade({ side, ms: side === 'in' ? fadeInMs : fadeOutMs });
  };
  const nearCorner = (e: React.PointerEvent): 'in' | 'out' | null => {
    if (!canFade || dragging.current !== null || fadeRef.current) return null;
    const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (y < height - FADE_H) return null;
    return x <= FADE_W ? 'in' : x >= width - FADE_W ? 'out' : null;
  };

  const { y, value } = envScale(kind, height);
  const px = (ms: number) => Math.max(0, Math.min(width, (ms / Math.max(1, lengthMs)) * width));
  const at = (e: React.PointerEvent): [number, number] => {
    const r = e.currentTarget.closest('svg')!.getBoundingClientRect();
    const ms = Math.max(0, Math.min(lengthMs, ((e.clientX - r.left) / Math.max(1, r.width)) * lengthMs));
    return [Math.round(ms), value(e.clientY - r.top)];
  };
  const commit = (list: [number, number][]) => onChange(list.length ? [...list].sort((a, b) => a[0] - b[0]) : null);
  const start = (i: number | null) => (e: React.PointerEvent) => {
    e.stopPropagation();
    if (i === null) { const c = nearCorner(e); if (c) { startFade(c)(e); return; } } // pressing in a corner (touch has no hover) opens the fade slide
    // A second press within a moment is a double click / double tap: on a point it removes the point, on the empty line it adds one.
    const now = Date.now(), last = lastTap.current;
    const dbl = !!last && last.i === i && now - last.t < 400 && (i !== null || (Math.abs(last.x - e.clientX) < 12 && Math.abs(last.y - e.clientY) < 12));
    lastTap.current = dbl ? null : { i, t: now, x: e.clientX, y: e.clientY };
    const svg = e.currentTarget.closest('svg') as Element;
    if (i !== null) {
      if (dbl) { const next = pts.filter((_, k) => k !== i); setPts(next); commit(next); return; }
      moved.current = false; dragging.current = i; setHeld(i); svg.setPointerCapture(e.pointerId);
      return;
    }
    if (!dbl) { onSeek(at(e)[0]); return; } // a single click puts the playhead there
    if (pts.length >= MAX_VOLUME_POINTS) return;
    const next = [...pts, at(e)];
    setPts(next); moved.current = true; dragging.current = next.length - 1; setHeld(next.length - 1); svg.setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent) => {
    if (fadeRef.current) { const side = fadeRef.current.side; setFade({ side, ms: fadeFrom(e, side) }); return; }
    const c = nearCorner(e); if (c !== corner) setCorner(c);
    const i = dragging.current; if (i === null) return; moved.current = true; const v = at(e); setPts((p) => p.map((q, k) => (k === i ? v : q))); };
  const end = () => {
    const f = fadeRef.current;
    if (f) { // letting go creates the fade (0 removes it)
      setFade(null);
      if (!cancelledFade.current && f.ms !== (f.side === 'in' ? fadeInMs : fadeOutMs)) onFade?.(f.side === 'in' ? { fadeInMs: f.ms } : { fadeOutMs: f.ms });
      return;
    }
    if (dragging.current === null) return; dragging.current = null; setHeld(null); if (moved.current) commit(pts);
  };
  const sorted = [...pts].sort((a, b) => a[0] - b[0]);
  const d = sorted.length ? `M0,${y(sorted[0]![1])} ${sorted.map(([ms, db]) => `L${px(ms)},${y(db)}`).join(' ')} L${width},${y(sorted[sorted.length - 1]![1])}` : `M0,${y(ENVELOPE_RANGE[kind].neutral)} L${width},${y(ENVELOPE_RANGE[kind].neutral)}`;
  const fin = canFade ? (fade?.side === 'in' ? fade.ms : fadeInMs) : 0, fout = canFade ? (fade?.side === 'out' ? fade.ms : fadeOutMs) : 0;
  const lvl = (ms: number) => envelopeValue(sorted.length ? sorted : null, ms, 'level');
  const line = fin > 0 || fout > 0 ? levelPath(sorted, lengthMs, fin, fout, px, y) : d;
  return (
    <svg className={'tl-envelope edit k-' + kind} width={width} height={height} onPointerDown={start(null)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onPointerLeave={() => { if (!fadeRef.current) setCorner(null); }}>
      <line x1={0} x2={width} y1={y(ENVELOPE_RANGE[kind].neutral)} y2={y(ENVELOPE_RANGE[kind].neutral)} className="zero" />
      <path d={line} className={sorted.length || fin > 0 || fout > 0 ? '' : 'flat'} />
      {canFade && (() => {
        return (<>
          {fin > 0 && <path className="fade-ramp" d={`M0,${y(VOLUME_MIN_DB)} L${px(fin)},${y(lvl(fin))} L${px(fin)},3 L0,3 Z`} />}
          {fout > 0 && <path className="fade-ramp" d={`M${width},${y(VOLUME_MIN_DB)} L${px(lengthMs - fout)},${y(lvl(lengthMs - fout))} L${px(lengthMs - fout)},3 L${width},3 Z`} />}
          {(['in', 'out'] as const).map((side) => {
            const x0 = side === 'in' ? 0 : width - FADE_W, show = corner === side && !fade;
            return (
              <g key={side} className={'fade-handle' + (show ? ' show' : '')} transform={`translate(${x0},${height - FADE_H})`} onPointerDown={show ? startFade(side) : undefined}>
                <title>{side === 'in' ? tr('Fade in: drag sideways') : tr('Fade out: drag sideways')}</title>
                <rect className="hit" width={FADE_W} height={FADE_H} />
                <rect className="chip" x={side === 'in' ? 4 : FADE_W - 28} y={FADE_H - 22} width={24} height={18} rx={4} />
                <path className="glyph" d={side === 'in' ? `M9,${FADE_H - 8} L25,${FADE_H - 18}` : `M${FADE_W - 9},${FADE_H - 8} L${FADE_W - 25},${FADE_H - 18}`} />
              </g>);
          })}
          {(['in', 'out'] as const).map((side) => {
            const f = side === 'in' ? fin : fout;
            if (f <= 0) return null;
            const t = side === 'in' ? f : lengthMs - f, cx = px(t), cy = y(lvl(t));
            return (<g key={'fade-' + side} className="fade-node">
              <g onPointerDown={startFade(side)} onDoubleClick={(e) => { e.stopPropagation(); onFade?.(side === 'in' ? { fadeInMs: 0 } : { fadeOutMs: 0 }); }}>
                <title>{(side === 'in' ? tr('Fade in: drag sideways, double-click to remove') : tr('Fade out: drag sideways, double-click to remove'))}</title>
                <circle className="hit" cx={cx} cy={cy} r={16} /><circle className="dot" cx={cx} cy={cy} r={5} />
              </g>
              {fade?.side === side && <text className="env-value" x={Math.max(8, Math.min(width - 8, cx))} y={cy - 12 >= 11 ? cy - 12 : cy + 20} textAnchor={cx < 70 ? 'start' : cx > width - 70 ? 'end' : 'middle'}>{(side === 'in' ? `${tr('Fade in')} ` : `${tr('Fade out')} `) + (f / 1000).toFixed(2) + ' s'}</text>}
            </g>);
          })}
          {fade && (fade.side === 'in' ? fin : fout) === 0 && (
            <text className="env-value" x={fade.side === 'in' ? 8 : width - 8} y={height - 10} textAnchor={fade.side === 'in' ? 'start' : 'end'}>{fade.side === 'in' ? tr('Fade in off') : tr('Fade out off')}</text>)}
        </>);
      })()}

      {pts.map(([ms, db], i) => <g key={i} onPointerDown={start(i)} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover((h) => (h === i ? null : h))}><circle className="hit" cx={px(ms)} cy={y(db)} r={16} /><circle className="dot" cx={px(ms)} cy={y(db)} r={5} /></g>)}
      {(() => {
        // The value of the point under the pointer or being dragged, beside it (to its left near the right edge).
        const i = held ?? hover, p = i !== null ? pts[i] : undefined;
        if (!p) return null;
        const cx = px(p[0]), right = cx < width - 70;
        const py = y(p[1]), cy = py - 9 >= 11 ? py - 9 : Math.min(height - 3, py + 18); // above the point, off the line; below it near the top
        return <text className="env-value" x={right ? cx + 10 : cx - 10} y={cy} textAnchor={right ? 'start' : 'end'}>{envText(kind, p[1])}</text>;
      })()}
    </svg>
  );
}

/** The volume envelope over the cue's waveform: a thin line, high for loud and low for soft. */
function EnvelopeLine({ points, lengthMs, width, height, fadeInMs = 0, fadeOutMs = 0 }: { points: [number, number][]; lengthMs: number; width: number; height: number; fadeInMs?: number; fadeOutMs?: number }) {
  const x = (ms: number) => Math.max(0, Math.min(width, (ms / Math.max(1, lengthMs)) * width));
  const y = (db: number) => 3 + ((VOLUME_MAX_DB - db) / (VOLUME_MAX_DB - VOLUME_MIN_DB)) * (height - 6);
  const d = levelPath(points, lengthMs, fadeInMs, fadeOutMs, x, y);
  return <svg className="tl-envelope" width={width} height={height} aria-hidden="true"><path d={d} /></svg>;
}

/** A canvas wider than this is slow or refused by some browsers, so a long cue is drawn on several canvases side by side. */
const WAVE_TILE = 4000; // a multiple of BAR + GAP, so no bar is cut between two canvases
const WAVE_MAX = WAVE_TILE * 100; // beyond this (hours at high zoom) the bars are stretched rather than adding canvases

export function Wave({ peaks, offsetMs, clipMs, lengthMs, width, colour, speed, speedPoints, height }: { peaks: Peaks; offsetMs: number; clipMs: number; lengthMs: number; width: number; colour: string; speed: number; speedPoints?: [number, number][] | null; height: number }) {
  const refs = useRef<(HTMLCanvasElement | null)[]>([]);
  const h = height;
  // The canvases are as many pixels wide as the cue, so every bar has the same width and spacing at any cue length.
  const w = Math.min(WAVE_MAX, Math.max(1, Math.round(width)));
  const tiles = Math.ceil(w / WAVE_TILE);
  useEffect(() => {
    const gs: CanvasRenderingContext2D[] = [];
    for (let t = 0; t < tiles; t++) {
      const cv = refs.current[t];
      if (!cv) return;
      cv.width = Math.min(WAVE_TILE, w - t * WAVE_TILE); cv.height = h;
      const g = cv.getContext('2d')!;
      g.clearRect(0, 0, cv.width, h);
      g.fillStyle = colour; g.globalAlpha = 0.85;
      gs.push(g);
    }
    const played = Math.min(lengthMs, clipMs); // a longer cue is silent after its clip ends
    // Thin rounded bars with a gap between them: one bar every BAR+GAP pixels.
    const BAR = 2, GAP = 2;
    const span = Math.max(1, Math.round((played / Math.max(1, lengthMs)) * w));
    const cols = Math.max(1, Math.floor(span / (BAR + GAP)));
    for (let k = 0; k < cols; k++) {
      const a = Math.floor((offsetMs + sourceAt(speed, speedPoints, (k / cols) * played)) / peaks.step);
      const b = Math.max(a + 1, Math.floor((offsetMs + sourceAt(speed, speedPoints, ((k + 1) / cols) * played)) / peaks.step));
      let m = 0;
      for (let i = a; i < b && i < peaks.data.length; i++) m = Math.max(m, peaks.data[i]!);
      const bar = m === 0 ? BAR : Math.max(BAR + 1, (m / 255) * (h - 8));
      const x = k * (BAR + GAP), t = Math.floor(x / WAVE_TILE), g = gs[t];
      if (!g) break;
      g.beginPath();
      g.roundRect(x - t * WAVE_TILE, (h - bar) / 2, BAR, bar, BAR / 2);
      g.fill();
    }
  }, [peaks, offsetMs, clipMs, lengthMs, w, h, colour, speed, speedPoints, tiles]);
  return (
    <div className="tl-wave">
      {Array.from({ length: tiles }, (_, t) => (
        <canvas key={t} ref={(el) => { refs.current[t] = el; }}
          style={{ left: `${(t * WAVE_TILE / w) * 100}%`, width: `${(Math.min(WAVE_TILE, w - t * WAVE_TILE) / w) * 100}%` }} />
      ))}
    </div>
  );
}

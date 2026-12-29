import { CueMark, useAi } from './aiThreads.tsx';
import { REVIEW_LABEL, stronger, type Review } from '../../src/shared/review.ts';
import { BalanceDialog, BalanceIcon, type BalanceRun } from './BalanceDialog.tsx';
import { ExportIcon, SplitIcon } from './icons.tsx';
import { MIN_CUT_MS, canCutAt, cutMsForText, splitBody } from './cueCut.ts';
import { ReviewExportDialog, ReviewIcon, flaggedCues } from './ReviewExport.tsx';
import { cueRefsOf, exportScene, type ExportFormat, type ScenePlace } from './sceneExport.ts';
import { createPortal } from 'react-dom';
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type DragEvent as RDragEvent, type MouseEvent as RMouseEvent, type ReactNode } from 'react';
import { api, uploadFile } from './api.ts';
import { WAITING, save, useOutbox } from './offline/outbox.ts';
import { NEEDS_ONLINE, useOnline } from './offline/status.ts';
import type { Character, Cue, CueType, Lane, SegmentContent, Scene } from './types.ts';
import { formatClock, formatMinutes, formatMs, formatSeconds, formatTenths, parseLength } from './format.ts';
import { CHARACTER_DRAG, Confirm, Dialog, Menu, MenuButton, Message, errorText, useIsMobile, type MenuItem } from './ui.tsx';
import { useNav, useStoreValue } from './playback.ts';
import { AudioPicker } from './AudioPicker.tsx';
import { GenerateDialog, type GeneratePreset } from './GenerateAudio.tsx';
import { useVoiceStatus } from './voiceStatus.ts';
import { songsOf } from '../../src/shared/lyrics.ts';
import { NO_LYRICS_AUDIO, audioMenuItems, pickAudioFile, uploadToCue } from './audioMenu.ts';
import { useCueUpload } from './cueActivity.ts';
import { RemoveAudioDialog } from './RemoveAudio.tsx';
import { placeRemoved } from '../../src/shared/removed.ts';
import type { RemovedCueView } from '../../src/server/cue-versions.ts';
import { CueVersions, RemoveCuesDialog, RemovedCue, useRemovedCues, useShowRemoved } from './CueVersions.tsx';
import { CueNoteIcons, useNotes } from './notesContext.tsx';
import { CueFace } from './characterArt.tsx';
import { renderMd } from './md.tsx';
import { editCueAudio } from './AudioSettings.tsx';
import { usePerms } from './permissions.tsx';
import { CcIcon, MicIcon, useCapture } from './RecordCue.tsx';

interface Props {
  content: SegmentContent;
  characters: Character[];
  readOnly: boolean;
  onContent: (c: SegmentContent) => void;
  onError: (message: string) => void;
  onNewCharacter: (then: (c: Character) => void) => void;
  /** A click on a cue's balloon opens that character. */
  onOpenCharacter?: (c: Character) => void;
}

/** Simple monochrome type icons: a mouth for speech, a waveform for sfx, a note for music. */
function TypeIcon({ type }: { type: CueType }) {
  return (
    <svg className="type-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {type === 'speech' && <><path d="M1.800 8c2.200-2.800 4.200-3.300 6.200-1.800 2-1.500 4-1 6.200 1.800-2.200 3.200-4.200 4-6.200 4S4 11.200 1.800 8Z" /><path d="M2 8h12" /></>}
      {type === 'sfx' && <path d="M2 7v2M4.500 5v6M7 2.500v11M9.500 4.500v7M12 6v4M14 7.500v1" />}
      {type === 'music' && <><path d="M6.200 12V3.500L13 2v8.500" /><circle cx="4.600" cy="12" r="1.700" /><circle cx="11.400" cy="10.500" r="1.700" /></>}
    </svg>
  );
}
/** What made a take, for the shape of the audio icon: recorded (a microphone), generated (a speaker with a star); any other audio (uploaded, chosen in the library) is the plain speaker. */
export type TakeShape = 'recorded' | 'generated';
export const takeShape = (origin: string | null | undefined): TakeShape | undefined =>
  origin === 'human-recorded' ? 'recorded' : origin === 'generated' || origin === 'voice-converted' ? 'generated' : undefined;

/**
 * The cue's audio icon (2026-12-02): its shape says how the chosen take was made, its colour (set by the button) whether
 * there is audio. The plain speaker with waves for any other audio (uploaded) and when there is no take; a cross (a slash on
 * the microphone) when muted.
 */
export function AudioIcon({ muted, shape }: { muted?: boolean; shape?: TakeShape }) {
  const speaker = <path d="M2 6v4h2.5L8 13V3L4.500 6H2Z" fill="currentColor" />;
  const cross = <path d="M10.500 5.500l4 5M14.500 5.500l-4 5" />;
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {shape === 'recorded' ? <>
        <rect x="5.6" y="1.5" width="4.8" height="8" rx="2.4" fill="currentColor" />
        <path d="M3.4 7.6a4.6 4.6 0 0 0 9.2 0M8 12.3v2.2M5.6 14.5h4.8" />
        {muted && <path d="M2.2 2.2l11.6 11.6" />}
      </> : <>
        {speaker}
        {muted ? cross
          : shape === 'generated' ? <path d="M12.3 4.3Q12.7 7.6 15.8 8Q12.7 8.4 12.3 11.7Q11.9 8.4 8.8 8Q11.9 7.6 12.3 4.3Z" fill="currentColor" strokeWidth="0.8" />
          : <path d="M10.500 5.500a3.500 3.500 0 0 1 0 5M12.500 3.500a6 6 0 0 1 0 9" />}
      </>}
    </svg>
  );
}

/** The cue being dragged to another place in the segment (a drag's data cannot be read while it is over a target). */
const CUE_DRAG = 'application/x-blackbird-cue';
const dragCue: { id: string | null } = { id: null };

const TYPE_LABEL: Record<CueType, string> = { speech: 'Speech', sfx: 'Sound effect', music: 'Music' };

/** Opens "Generate audio" for a cue (set by Writing, used by every cue block). */
const GenerateCtx = createContext<((cue: Cue, preset: GeneratePreset) => void) | null>(null);

export function Writing({ content, characters, readOnly, onContent, onError, onNewCharacter, onOpenCharacter }: Props) {
  const [generating, setGenerating] = useState<null | { cue: Cue; preset: GeneratePreset }>(null);
  const [confirm, setConfirm] = useState<null | { title: string; message: string; label: string; run: () => Promise<void>; notDanger?: boolean }>(null);
  const [picking, setPicking] = useState<null | { cue: Cue; colour: string }>(null);
  const [removing, setRemoving] = useState<Cue | null>(null);
  // A new cue exists only in the browser until its check button (or Enter) is used.
  const [draft, setDraft] = useState<Draft | null>(null);
  const online = useOnline();
  const narrator = characters.find((c) => c.isNarrator);
  const lanes = new Map(content.lanes.map((l) => [l.id, l]));

  const call = async (method: string, url: string, body?: unknown, onProgress?: (done: number) => void) => {
    try {
      const next = body instanceof Blob ? await uploadFile<SegmentContent>('POST', url, body, onProgress)
        : await save<SegmentContent>(method, url, body as Record<string, unknown> | undefined, { projectId: content.segment.projectId, segmentId: content.segment.id });
      onContent(next);
      // A file was added to the library, or takes were renamed after the cue's text: open Library folders look again.
      if (body instanceof Blob || (next as { renamedTakes?: number }).renamedTakes) window.dispatchEvent(new Event('library-changed'));
      return next;
    } catch (e) { onError(errorText(e)); return null; }
  };
  const startDraft = (sceneId: string, afterCueId: string | null) =>
    setDraft({ sceneId, afterCueId, type: 'speech', characterId: narrator?.id ?? null });
  /** Persists the draft; with `more`, a fresh Narrator draft follows the saved cue. */
  const saveDraft = async (text: string, more: boolean) => {
    if (!draft) return false;
    const d = draft;
    const next = await call('POST', `/api/scenes/${d.sceneId}/cues`, {
      afterCueId: d.afterCueId, type: d.type, ...(d.type === 'music' && d.lyrics ? { lyrics: true } : {}), characterId: d.type === 'speech' ? d.characterId : null, text });
    if (!next) return false;
    if (more && next.created) startDraft(d.sceneId, next.created); else setDraft(null);
    return true;
  };

  const total = content.scenes.length;
  const capture = useCapture();
  const voice = useVoiceStatus();
  const perms = usePerms();
  /**
   * "Upload audio file" on a speech draft: the cue is saved (with any text typed), the file is uploaded as its take and,
   * when the cue has no text, its words are transcribed into it. If the upload fails, the new cue is removed again.
   */
  const uploadDraft = async (file: File, text: string) => {
    if (!draft) return;
    const d = draft;
    const next = await call('POST', `/api/scenes/${d.sceneId}/cues`, { afterCueId: d.afterCueId, type: 'speech', characterId: d.characterId, text });
    const cueId = next?.created as string | undefined;
    if (!cueId) return;
    setDraft(null);
    const done = await uploadToCue(cueId, file, call);
    if (!done) { await call('DELETE', `/api/cues/${cueId}?forever=1`); return; }
    if (text.trim()) return;
    if (capture && voice?.enabled && perms.can('ai.generate')) capture.transcribe(cueId);
    else onError(voice?.enabled ? 'The audio is uploaded; transcribing needs the permission to use AI.' : 'The audio is uploaded; transcription is off (no ElevenLabs key).');
  };
  const isMobile = useIsMobile();
  const lastScene = content.scenes[total - 1];
  const [showRemoved, setShowRemoved] = useShowRemoved();
  const removed = useRemovedCues(content.segment.id, content.scenes.map((sc) => `${sc.id}:${sc.cues.map((c) => c.id).join()}`).join(';'), !readOnly && online);
  const gone = showRemoved && removed.list.length ? placeRemoved(content.scenes, removed.list) : null;
  const removedCue = (r: RemovedCueView, sceneId: string) => <RemovedCue key={r.cueId} cue={r} segmentId={content.segment.id} onList={removed.setList} onRestore={() => call('POST', `/api/scenes/${sceneId}/removed-cues/${r.cueId}/restore`, {})} />;
  return (
    <GenerateCtx.Provider value={(cue, preset) => setGenerating({ cue, preset })}>
    <div className="writing">
      {content.scenes.map((seg, i) => (
        <SceneBlock key={seg.id} seg={seg} index={i} total={total} prevScene={content.scenes[i - 1]} nextScene={content.scenes[i + 1]} segmentId={content.segment.id} chapterId={content.segment.chapterId} place={{ projectTitle: content.project.title, chapterIndex: content.segment.chapterIndex, chapterTitle: content.segment.chapterTitle, segment: content.segment.position, segmentTitle: content.segment.title }} lanes={lanes} characters={characters} readOnly={readOnly}
          draft={draft} setDraft={setDraft} startDraft={startDraft} saveDraft={saveDraft} uploadDraft={perms.can('take.add') && online ? uploadDraft : undefined}
          call={call} setConfirm={setConfirm} setPicking={setPicking} setRemoving={setRemoving} onNewCharacter={onNewCharacter} onOpenCharacter={onOpenCharacter} hideRemoved={removed.list.length ? { n: removed.list.length, on: !showRemoved, flip: () => setShowRemoved(!showRemoved) } : undefined} removedAt={(after) => gone?.at.get(seg.id)?.get(after)?.map((r) => removedCue(r, seg.id)) ?? null} />
      ))}
      {!!gone?.lost.length && lastScene && <section className="removed-lost"><p className="small">Removed cues whose scene is gone. Restored, they go to the last scene.</p>{gone.lost.map((r) => removedCue(r, lastScene.id))}</section>}
      {!readOnly && <div className="segment-end">
        <button className="add-scene" onClick={() => void call('POST', `/api/segments/${content.segment.id}/scenes`, {})}>+ Add scene</button>
        {isMobile && capture && lastScene && !lastScene.hidden && <button className="record-end" disabled={!online} title={online ? undefined : NEEDS_ONLINE} onClick={() => capture.record(lastScene.id, lastScene.cues[lastScene.cues.length - 1]?.id ?? null)}><MicIcon /> Record cue</button>}
      </div>}
      {picking && <AudioPicker cue={picking.cue} content={content} colour={picking.colour} onContent={onContent} onError={onError} onClose={() => setPicking(null)} />}
      {removing && <RemoveAudioDialog cue={removing} onContent={onContent} onError={onError} onClose={() => setRemoving(null)} />}
      {confirm && <Confirm title={confirm.title} message={confirm.message} confirmLabel={confirm.label} danger={!confirm.notDanger} onConfirm={confirm.run} onClose={() => setConfirm(null)} />}
      {generating && <GenerateDialog cue={content.scenes.flatMap((sc) => sc.cues).find((q) => q.id === generating.cue.id) ?? generating.cue} characters={characters} preset={generating.preset} onContent={onContent} onClose={() => setGenerating(null)} />}
    </div>
    </GenerateCtx.Provider>
  );
}

type Call = (method: string, url: string, body?: unknown, onProgress?: (done: number) => void) => Promise<SegmentContent | null>;
interface Draft { sceneId: string; afterCueId: string | null; type: CueType; lyrics?: boolean; characterId: string | null }
interface DraftApi {
  draft: Draft | null; setDraft: (d: Draft | null) => void;
  startDraft: (sceneId: string, afterCueId: string | null) => void; saveDraft: (text: string, more: boolean) => Promise<boolean>;
  uploadDraft?: (file: File, text: string) => Promise<void>;
}

function SceneBlock({ seg, index, total, prevScene, nextScene, segmentId, chapterId, place, lanes, characters, readOnly, draft, setDraft, startDraft, saveDraft, uploadDraft, call, setConfirm, setPicking, setRemoving, onNewCharacter, onOpenCharacter, removedAt, hideRemoved }: DraftApi & {
  /** Missing: the segment has none. */ hideRemoved?: { n: number; on: boolean; flip: () => void };
  /** The removed cues that stood after this cue ('': at the beginning), while they are shown. */ removedAt: (after: string) => ReactNode;
  seg: Scene; index: number; total: number; prevScene?: Scene; nextScene?: Scene; segmentId: string; chapterId: string; place: ScenePlace; lanes: Map<string, Lane>; characters: Character[]; readOnly: boolean; call: Call;
  setConfirm: (c: any) => void; setPicking: (p: { cue: Cue; colour: string } | null) => void; setRemoving: (c: Cue | null) => void; onNewCharacter: Props['onNewCharacter']; onOpenCharacter: Props['onOpenCharacter'];
}) {
  const sceneWaiting = useOutbox().targets.has(seg.id);
  const online = useOnline();
  // The scene's title is stored in `label`; it is edited from the scene's "⋯" menu.
  const [label, setLabel] = useState(seg.label ?? '');
  const [editingTitle, setEditingTitle] = useState(false);
  const [balancing, setBalancing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState('');
  const [exportAsk, setExportAsk] = useState<ExportFormat | null>(null);
  const runExport = (format: ExportFormat, sure = false) => {
    if (!sure && flaggedCues(seg.cues).length) { setExportAsk(format); return; }
    setExporting(true);
    exportScene(format, seg, index, place, characters, [...lanes.values()], cueRefsOf(notes.forTarget))
      .catch((e) => setExportFailed(errorText(e)))
      .finally(() => setExporting(false));
  };
  const exportItem = (format: ExportFormat, label: string, ext: string, close: () => void) => (
    <button key={format} className="menu-item plain" disabled={format !== 'md' && !seg.cues.some((c) => c.clipId && !c.muted)}
      onClick={() => { close(); runExport(format); }}>{label}<span className="menu-hint">{ext}</span></button>);
  useEffect(() => setLabel(seg.label ?? ''), [seg.label]);
  const saveTitle = () => {
    setEditingTitle(false);
    if (label.trim() !== (seg.label ?? '')) void call('PATCH', `/api/scenes/${seg.id}`, { label: label.trim() || null });
  };
  const nav = useNav();
  const capture = useCapture();
  const record = capture ? (afterId: string | null) => capture.record(seg.id, afterId) : undefined;
  const notes = useNotes(), ai = useAi();
  const sceneRole = usePerms().role;
  const sceneStaff = sceneRole === 'author' || sceneRole === 'editor';
  const isMobile = useIsMobile();
  const addScene = (place: { beforeSceneId: string } | { afterSceneId: string }) => void call('POST', `/api/segments/${segmentId}/scenes`, place);
  const hide = (hidden: boolean) => {
    if (hidden && draft?.sceneId === seg.id) setDraft(null);
    void call('PATCH', `/api/scenes/${seg.id}`, { hidden });
  };
  const menu: MenuItem[] = [
    { label: seg.label ? 'Edit title' : 'Add title', onClick: () => setEditingTitle(true) },
    { label: 'Add note…', onClick: () => notes.add({ kind: 'scene', id: seg.id }, `scene “${seg.label || index + 1}”`) },
    ...(ai.on ? [{ label: 'Start a thread…', disabled: !seg.cues.length || !online, onClick: () => ai.start({ cueIds: seg.cues.map((c) => c.id), ...(seg.hidden ? { hiddenSceneId: seg.id } : {}), about: `scene “${seg.label || index + 1}”` }) } as MenuItem] : []),
    // The bars between cues add a scene below; a phone has no bars, and its menu adds one above.
    ...(isMobile ? [{ label: 'Add scene above', onClick: () => addScene({ beforeSceneId: seg.id }) } as MenuItem] : []),
    { label: 'Merge with previous', disabled: index === 0, onClick: () => void call('POST', `/api/scenes/${seg.id}/merge-previous`) },
    'sep',
    { label: 'Hide scene', checked: !!seg.hidden, onClick: () => hide(!seg.hidden) },
    ...(hideRemoved ? [{ label: 'Hide removed cues', checked: hideRemoved.on, hint: String(hideRemoved.n), onClick: hideRemoved.flip } as MenuItem] : []),
    { label: 'Delete scene', danger: true, disabled: total === 1, onClick: () => setConfirm({
      title: 'Delete scene', label: 'Delete',
      message: seg.cues.length ? `This scene has ${seg.cues.length} cue${seg.cues.length === 1 ? '' : 's'}. Delete the scene with ${seg.cues.length === 1 ? 'it' : 'them'}?` : 'Delete this empty scene?',
      run: async () => { await call('DELETE', `/api/scenes/${seg.id}`); } }) },
    // Balancing and exporting a scene: authors and editors only.
    ...(sceneStaff ? ['sep' as const,
      { label: 'Balance audio', icon: <BalanceIcon />, disabled: !online || !seg.cues.some((c) => c.clipId), ...(online ? {} : { hint: 'offline' }), onClick: () => setBalancing(true) } as MenuItem,
      { label: 'Export', icon: <ExportIcon />, disabled: exporting, sub: (close: () => void) => [exportItem('md', 'Text', 'MD', close), exportItem('wav', 'Audio', 'WAV', close), exportItem('mp3', 'Audio', 'MP3', close)] } as MenuItem] : []),
  ];
  // Dragging a cue onto another: it goes before or after that one (the half the pointer is in), in this or another scene.
  const [dropAt, setDropAt] = useState<string | null>(null);
  const dropCue = (afterId: string | null) => {
    const id = dragCue.id;
    dragCue.id = null; setDropAt(null);
    if (!id || id === afterId) return;
    const at = seg.cues.findIndex((c) => c.id === id);
    if (at >= 0 && (afterId === null ? at === 0 : seg.cues[at - 1]?.id === afterId)) return; // already there
    void call('POST', `/api/cues/${id}/move`, { sceneId: seg.id, afterCueId: afterId });
  };
  // The cue menu's Move: one place up or down in the scene, to the end of the previous scene, or to the start of the next (made when there is none).
  const moveTo = (id: string, sceneId: string, afterCueId: string | null) => void call('POST', `/api/cues/${id}/move`, { sceneId, afterCueId });
  const moveOf = (i: number): CueMove => {
    const id = seg.cues[i]!.id;
    // A song moves with its lyrics: they are not places to move it to.
    const songs = songsOf(seg.cues), list = seg.cues.filter((c) => songs.get(c.id) !== id), at = list.findIndex((c) => c.id === id);
    return {
      up: at > 0 ? () => moveTo(id, seg.id, at >= 2 ? list[at - 2]!.id : null) : undefined,
      down: at < list.length - 1 ? () => moveTo(id, seg.id, list[at + 1]!.id) : undefined,
      prevScene: prevScene ? () => moveTo(id, prevScene.id, prevScene.cues[prevScene.cues.length - 1]?.id ?? null) : undefined,
      nextScene: async () => {
        let to = nextScene?.id;
        if (!to) to = (await call('POST', `/api/segments/${segmentId}/scenes`, {}))?.created as string | undefined;
        if (to) moveTo(id, to, null);
      },
    };
  };
  const dragOn = (e: RDragEvent) => !readOnly && dragCue.id !== null && e.dataTransfer.types.includes(CUE_DRAG);
  return (
    <section className={'scene' + (sceneWaiting ? ' waiting' : '') + (seg.hidden ? ' hidden-scene' : '')} data-scene-id={seg.id}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null); }}
      onDragOver={(e) => { if (seg.cues.length === 0 && dragOn(e)) { e.preventDefault(); setDropAt('start'); } }}
      onDrop={(e) => { if (seg.cues.length === 0 && dragOn(e)) { e.preventDefault(); dropCue(null); } }}>
      <div className={'scene-head' + (dropAt === 'start' ? ' drop-start' : '')}
        onDragOver={(e) => { if (dragOn(e)) { e.preventDefault(); e.stopPropagation(); setDropAt('start'); } }}
        onDrop={(e) => { if (dragOn(e)) { e.preventDefault(); e.stopPropagation(); dropCue(null); } }}>
        {editingTitle ? (
          <input className="seg-label" autoFocus placeholder="Scene title" maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)}
            onBlur={saveTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') { setLabel(seg.label ?? ''); setEditingTitle(false); }
            }} />
        ) : seg.label || seg.hidden ? <span className="seg-label">{seg.label || `Scene ${index + 1}`}</span> : null}
        <span className="line" />
        <span className="seg-start">{formatClock(seg.startMs)}</span>
        <span className="seg-length">{formatMinutes(seg.lengthMs)}</span>
        {exporting && <span className="seg-exporting">Exporting…</span>}
        {!readOnly && <MenuButton className="icon" items={menu} title="Scene">⋯</MenuButton>}
        <Message text={exportFailed} title="Export failed" onClose={() => setExportFailed('')} />
        {exportAsk && <ReviewExportDialog cues={seg.cues} characters={characters} onGo={() => runExport(exportAsk, true)} onClose={() => setExportAsk(null)} />}
        {balancing && <BalanceDialog scope={`All lanes of scene ${seg.label || index + 1}`} onClose={() => setBalancing(false)}
          run={(targets) => call('POST', `/api/segments/${segmentId}/balance`, { sceneId: seg.id, targets }) as ReturnType<BalanceRun>}
          automate={async (cueIds) => {
            const r = (await call('POST', `/api/segments/${segmentId}/balance-automate`, { cueIds })) as { automated?: { takes: number; skipped: { cueId: string; why: 'under' | 'nopeaks' }[] } } | null;
            return r?.automated ?? 'the request failed';
          }} />}
      </div>
      {!seg.hidden && (() => {
        const here = draft && draft.sceneId === seg.id ? draft : null;
        const draftAfter = (afterId: string | null) => {
          if (!here || here.afterCueId !== afterId) return null;
          const prev = seg.cues.find((c) => c.id === afterId);
          const pseudo: Cue = { id: 'draft', laneId: '', type: here.type, lyrics: here.type === 'music' && !!here.lyrics, characterId: here.characterId, startMs: prev ? prev.startMs + prev.lengthMs : 0,
            lengthMs: 0, lengthAuto: true, muted: false, text: '', clipId: null, clips: [] };
          return <CueBlock key={'draft-' + afterId} cue={pseudo} lane={undefined} characters={characters} sceneCast={sceneCast} readOnly={false} call={call} isLast={afterId === (seg.cues[seg.cues.length - 1]?.id ?? null)}
            drafting={{ patch: (b) => setDraft({ ...here, ...b }), save: saveDraft, cancel: () => setDraft(null), upload: uploadDraft }}
            startDraft={() => undefined} setConfirm={setConfirm} setPicking={setPicking} setRemoving={setRemoving} onNewCharacter={onNewCharacter} />;
        };
        const add = (afterId: string | null) => startDraft(seg.id, afterId);
        const sceneCast = new Set(seg.cues.flatMap((c) => (c.type === 'speech' && c.characterId ? [c.characterId] : [])));
        const sceneBelow = () => addScene({ afterSceneId: seg.id });
        return (<>
          {removedAt('')}
          {seg.cues.length === 0 && draftAfter(null)}
          {seg.cues.length === 0 && !readOnly && <Gap onRecord={record} seg={seg} afterId={null} canSplit={false} call={call} onAdd={add} onAddScene={sceneBelow} last always />}
          {seg.cues.map((c, i) => (
            <div key={c.id} className={dropAt === c.id + ':b' ? 'drop-before' : dropAt === c.id + ':a' ? 'drop-after' : undefined}
              onDragOver={(e) => { if (!dragOn(e)) return; e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setDropAt(c.id + (e.clientY > r.top + r.height / 2 ? ':a' : ':b')); }}
              onDrop={(e) => { if (!dragOn(e)) return; e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); dropCue(e.clientY > r.top + r.height / 2 ? c.id : i === 0 ? null : seg.cues[i - 1]!.id); }}>
              {i === 0 && draftAfter(null)}
              {i === 0 && !readOnly && <Gap onRecord={record} seg={seg} afterId={null} canSplit={false} call={call} onAdd={add} onAddScene={sceneBelow} before />}
              <CueBlock cue={c} lane={lanes.get(c.laneId)} characters={characters} sceneCast={sceneCast} readOnly={readOnly} call={call} isLast={i === seg.cues.length - 1}
                around={{ above: () => add(i === 0 ? null : seg.cues[i - 1]!.id), recordAbove: record && (() => record(i === 0 ? null : seg.cues[i - 1]!.id)), split: i > 0 ? () => void call('POST', `/api/scenes/${seg.id}/split`, { beforeCueId: c.id }) : undefined }}
                move={moveOf(i)} startDraft={() => startDraft(seg.id, c.id)} setConfirm={setConfirm} setPicking={setPicking} setRemoving={setRemoving} onNewCharacter={onNewCharacter} onOpenCharacter={onOpenCharacter}
                onSeek={() => nav?.store.seek({ segmentId, scene: index, ms: c.startMs })} place={{ segmentId, sceneId: seg.id, chapterId }} />
              {draftAfter(c.id)}
              {!readOnly && <Gap onRecord={record} seg={seg} afterId={c.id} canSplit={i < seg.cues.length - 1} nextId={seg.cues[i + 1]?.id} call={call} onAdd={add} onAddScene={sceneBelow} last={i === seg.cues.length - 1} />}
              {removedAt(c.id)}
            </div>
          ))}
        </>);
      })()}
    </section>
  );
}

function Gap({ seg, afterId, canSplit, nextId, call, onAdd, onAddScene, onRecord, last, before, always }: {
  onRecord?: (afterId: string | null) => void; /** A new scene below this one. */ onAddScene: () => void; seg: Scene; afterId: string | null; canSplit: boolean; nextId?: string; call: Call; onAdd: (afterId: string | null) => void; last?: boolean; before?: boolean; always?: boolean;
}) {
  // The space is reserved, so the layout does not move when the buttons appear on hover.
  const online = useOnline();
  return (
    <div className={'gap' + (last ? ' last' : '') + (before ? ' before' : '') + (always ? ' always' : '')}>
      <div className="gap-inner">
        <span className="gap-line" />
        <button onClick={() => onAdd(afterId)}>Add cue</button>
        <button title="Add a scene below this one" onClick={onAddScene}>Add scene</button>
        {onRecord && <button disabled={!online} title={online ? undefined : NEEDS_ONLINE} onClick={() => onRecord(afterId)}>Record cue</button>}
        {canSplit && nextId && <button onClick={() => void call('POST', `/api/scenes/${seg.id}/split`, { beforeCueId: nextId })}>Split scene here</button>}
        <span className="gap-line" />
      </div>
    </div>
  );
}

/** A cue's moves; absent where that move is not possible. */
interface CueMove { up?: () => void; down?: () => void; prevScene?: () => void; nextScene: () => void }

function CueBlock({ cue, lane, characters, sceneCast, readOnly, call, isLast, startDraft, around, move, drafting, setConfirm, setPicking, setRemoving, onNewCharacter, onOpenCharacter, onSeek, place }: {
  cue: Cue; lane?: Lane; characters: Character[]; /** The characters who speak in the cue's scene. */ sceneCast: Set<string>; readOnly: boolean; call: Call; isLast: boolean; startDraft: () => void;
  /** Adding above and splitting the scene here: the gaps between cues have these buttons on a mouse; on a phone the cue's own menu does. */
  around?: { above: () => void; recordAbove?: () => void; split?: () => void };
  move?: CueMove;
  /** Present for a cue that only exists in the browser so far. */
  drafting?: { patch: (b: Partial<Draft>) => void; save: (text: string, more: boolean) => Promise<boolean>; cancel: () => void; upload?: (file: File, text: string) => Promise<void> };
  setConfirm: (c: any) => void; setPicking: (p: { cue: Cue; colour: string } | null) => void; setRemoving: (c: Cue | null) => void; onNewCharacter: Props['onNewCharacter']; onOpenCharacter?: Props['onOpenCharacter'];
  /** A click on the cue puts the playhead at its start. */
  onSeek?: () => void;
  /** The cue's segment, scene and chapter (for its notes icon); absent for a draft. */
  place?: { segmentId: string; sceneId: string; chapterId: string };
}) {
  const openGenerate = useContext(GenerateCtx);
  const capture = useCapture();
  const transcribing = !!capture?.transcribing.has(cue.id);
  const uploading = useCueUpload(cue.id);
  const voice = useVoiceStatus();
  const notes = useNotes(), ai = useAi();
  const perms = usePerms();
  // Authors, editors and the edition's translators mark translations done; to everyone else the mark only informs.
  const translates = perms.role === 'author' || perms.role === 'editor' || perms.role === 'translator';
  // Text and the translation flag belong to editors and translators; takes to those who may add them to this cue (a voice actor: their own).
  const canText = !readOnly || perms.can('script.translate');
  const canTake = perms.can('take.add') && perms.ownsCue(cue);
  const isMobile = useIsMobile();
  const [editing, setEditing] = useState(!!drafting);
  const [text, setText] = useState(cue.text);
  const [editLen, setEditLen] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (!editing) setText(cue.text); }, [cue.text, editing]);
  // "CC" while editing: the words of the cue's audio replace the text in the field, to be saved or cancelled like typed text.
  const [hearing, setHearing] = useState(false);
  const [hearingFailed, setHearingFailed] = useState('');
  const asked = useRef(0);
  useEffect(() => { if (!editing) { asked.current++; setHearing(false); } }, [editing]); // a late answer is dropped
  const hear = async () => {
    const mine = ++asked.current;
    setHearing(true);
    try {
      const r = await api<{ text: string }>('POST', `/api/cues/${cue.id}/transcribe`, { preview: true });
      if (asked.current === mine) { setText(r.text); area.current?.focus(); }
    } catch (e) { if (asked.current === mine) setHearingFailed(errorText(e)); }
    if (asked.current === mine) setHearing(false);
  };
  // Focus and put the caret at the end only when editing starts; doing it on every keystroke threw the caret to the end.
  useEffect(() => {
    if (editing && area.current) {
      area.current.focus(); area.current.setSelectionRange(area.current.value.length, area.current.value.length);
    }
  }, [editing]);
  useEffect(() => {
    if (editing && area.current) { area.current.style.height = 'auto'; area.current.style.height = area.current.scrollHeight + 'px'; }
  }, [editing, text]);

  // While a cue is being edited, the navigation bar's Follow pauses (the script must not scroll away from the text field).
  const nav = useNav();
  const setNavEditing = nav?.setEditing;
  useEffect(() => {
    if (!editing || !setNavEditing) return;
    setNavEditing(true);
    return () => setNavEditing(false);
  }, [editing, setNavEditing]);
  // The playhead, per cue: -1 waiting, 0..1000 while playing (overlapping cues play side by side), 2000 once finished.
  const play = useStoreValue(nav?.store, (st) => st.cueState(cue.id), -1);
  // The cue being recorded progresses like a playing one (in red-orange) and stays full once its estimated length is over.
  const recPhase = useStoreValue(nav?.store, (st) => st.recPhase(cue.id), '');
  const recording = recPhase !== '';
  const shown = recording && play === 2000 ? 1000 : recording && play < 0 ? 0 : play;
  const isNow = shown >= 0 && shown <= 1000, played = shown === 2000 && !recording;
  // A click puts the playhead at the cue, but a double click (which starts editing) must not move it, so the seek waits a moment.
  const seekTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(seekTimer.current), []);
  const onCueClick = (e: RMouseEvent) => {
    if (editing || drafting || !onSeek) return;
    if ((e.target as HTMLElement).closest('button, input, textarea, a, .menu')) return;
    clearTimeout(seekTimer.current);
    seekTimer.current = setTimeout(onSeek, 220);
  };

  const chosenClip = cue.clips.find((k) => k.id === cue.clipId);
  // Changed offline: highlighted until the change reaches the server.
  const waiting = useOutbox().targets.has(cue.id);
  const character = characters.find((c) => c.id === cue.characterId);
  const colour = lane?.colour ?? character?.colour ?? '#888888';
  const patch2 = (method: string, url: string, body?: unknown, onProgress?: (done: number) => void) => call(method, url, body, onProgress);
  const patch = async (body: object) => {
    if (drafting) { drafting.patch(body as Partial<Draft>); return null; }
    return call('PATCH', `/api/cues/${cue.id}`, body);
  };
  const cancel = () => { if (drafting) { drafting.cancel(); return; } setText(cue.text); setEditing(false); };
  // A cue of an edition copied from another (Bible, section 5, Editions): it shows whether it waits for translation.
  // Text is saved only with the Save button (or Ctrl/Cmd+Enter). Leaving a cue whose text changed asks first:
  // a press anywhere outside the cue (another cue, a tab, the index, the edition) is held back until the author chooses.
  const root = useRef<HTMLDivElement>(null);
  const dirty = editing && (drafting ? text.trim() !== '' : text !== cue.text);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!dirty) return;
    let swallowClick = false;
    const outside = (t: EventTarget | null) => {
      const el = t instanceof Element ? t : null;
      return !!el && !root.current?.contains(el) && !el.closest('.backdrop, .dialog, .menu, .popover');
    };
    const down = (e: PointerEvent) => {
      if (!outside(e.target)) return;
      e.preventDefault(); e.stopPropagation(); swallowClick = true; setLeaving(true);
    };
    const click = (e: MouseEvent) => { if (swallowClick && outside(e.target)) { e.preventDefault(); e.stopPropagation(); } swallowClick = false; };
    const unload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('click', click, true);
    window.addEventListener('beforeunload', unload);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('click', click, true);
      window.removeEventListener('beforeunload', unload);
    };
  }, [dirty]);
  // Split at the text cursor: the place in the text is estimated in the audio, then the cue is split as on the timeline.
  const [cutFailed, setCutFailed] = useState('');
  const splitHere = async () => {
    const at = area.current?.selectionStart ?? 0;
    if (at <= 0 || at >= text.trimEnd().length) { setCutFailed('Put the text cursor where the cue should be split.'); return; }
    const atMs = await cutMsForText(cue, text, at);
    if (!canCutAt(cue, atMs)) { setCutFailed('That place is too close to the start or the end of the cue to split it there.'); return; }
    if (await call('POST', `/api/cues/${cue.id}/split`, splitBody(atMs, { text, textAt: at }))) setEditing(false);
  };
  /** Saves the text; Enter on the last cue of a scene goes on to a new Narrator cue. */
  const [askDone, setAskDone] = useState(false);
  const save = async (more: boolean) => {
    if (drafting) { await drafting.save(text, more && isLast); return; }
    const changed = text !== cue.text;
    if (changed && !(await patch({ text }))) return;
    setEditing(false);
    const goOn = () => { if (!more) return; if (isLast) startDraft(); else editNextCue(cue.id); };
    // New text in a cue still to translate: is the translation finished? Going on waits for the answer.
    if (changed && cue.review === 'translation' && translates) { afterAsk.current = goOn; setAskDone(true); return; }
    goOn();
  };
  const afterAsk = useRef<() => void>(() => undefined);
  const answered = (done: boolean) => { setAskDone(false); if (done) void patch({ review: null }); const next = afterAsk.current; afterAsk.current = () => undefined; next(); };
  // Ctrl/Cmd+Enter in the cue before opens this one's text.
  useEffect(() => {
    const open = (e: Event) => { if ((e as CustomEvent<string>).detail === cue.id && canText) { setEditing(true); document.querySelector(`[data-cue-id="${cue.id}"]`)?.scrollIntoView({ block: 'nearest' }); } };
    window.addEventListener(EDIT_CUE, open);
    return () => window.removeEventListener(EDIT_CUE, open);
  }, [cue.id, canText]); // eslint-disable-line react-hooks/exhaustive-deps
  const commitLen = () => {
    const ms = editLen === null ? null : parseLength(editLen);
    setEditLen(null);
    if (ms !== null && ms >= 100 && ms !== cue.lengthMs) void patch({ lengthMs: ms });
  };

  const typeMenu: MenuItem[] = (['speech', 'sfx', 'music'] as CueType[]).map((t) => ({
    label: TYPE_LABEL[t], checked: cue.type === t, onClick: () => void patch({ type: t }) }));
  // A music cue describes the music or holds a song's words.
  const musicMenu: MenuItem[] = [false, true].map((lyrics) => ({ label: lyrics ? 'Lyrics' : 'Music', checked: !!cue.lyrics === lyrics, onClick: () => { if (!!cue.lyrics !== lyrics) void patch({ lyrics }); } }));
  // The characters already in the scene come first, then the others; each list by name.
  const byName = [...characters].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  const charItems = (list: Character[]) => list.map((c): MenuItem => ({ label: c.name, color: c.colour.toLowerCase() === '#000000' ? 'var(--text)' : c.colour, checked: cue.characterId === c.id, onClick: () => void patch({ characterId: c.id }) }));
  const others = charItems(byName.filter((c) => !sceneCast.has(c.id)));
  const charMenu: MenuItem[] = [
    { label: 'None', checked: !cue.characterId, onClick: () => void patch({ characterId: null }) },
    ...charItems(byName.filter((c) => sceneCast.has(c.id))),
    ...(others.length ? ['sep' as const, ...others] : []),
    'sep',
    { label: 'New character…', onClick: () => onNewCharacter((c) => void patch({ characterId: c.id })) },
  ];
  const lengthMenu: MenuItem[] = [
    ...(cue.type === 'speech' ? [{ label: 'Re-estimate from text', onClick: () => void patch({ lengthAuto: true }) } as MenuItem] : []),
    { label: 'Edit length', onClick: () => setEditLen(formatMs(cue.lengthMs)) },
  ];
  // An empty cue goes without a question.
  const [removingCue, setRemovingCue] = useState(false);
  const askDelete = () => (!cue.text.trim() && !cue.clips.length ? void call('DELETE', `/api/cues/${cue.id}`) : setRemovingCue(true));

  const audioMenuAll = audioMenuItems(cue, {
    nav, run: (m, u, b, p) => patch2(m, u, b, p),
    offerTranscribe: capture && voice?.enabled && perms.can('ai.generate') ? () => setConfirm({
      title: 'Transcribe audio', label: 'Transcribe', notDanger: true, message: 'Transcribe the speech in the uploaded audio into the cue’s text?',
      run: async () => { capture.transcribe(cue.id); } }) : undefined,
    generate: openGenerate ? (p) => openGenerate(cue, p) : undefined, voice,
    transcribe: capture && !transcribing ? () => capture.transcribe(cue.id) : undefined,
    chooseAudio: () => setPicking({ cue, colour: colour.toLowerCase() === '#000000' ? '#EDE4DC' : colour }),
    removeAudio: (clipId) => setRemoving(clipId ? { ...cue, clipId } : cue), // the dialog removes the cue's clipId
    edit: isMobile ? undefined : (kind) => editCueAudio(cue.id, kind),
    panel: isMobile ? (kind) => editCueAudio(cue.id, kind) : undefined, // no timeline on a phone: the panel above the player bar
  });
  // Generating and transcribing are for those who may use AI.
  const allowed = perms.can('ai.generate') ? audioMenuAll : audioMenuAll.filter((i) => typeof i === 'string' || !('label' in i) || !/^(Generate|Transcribe)/.test(i.label));
  // Offline: choosing among the takes and anything else with audio needs the server; the audio itself still plays.
  const online = useOnline();
  const audioMenu = online ? allowed : allowed.map((i) => (typeof i === 'string' || !('label' in i) ? i : { ...i, disabled: true, hint: 'offline' } as MenuItem));
  // A length that is only an estimate (no audio, not set by hand) is shown in gray.
  const estimated = !chosenClip && cue.lengthAuto ? ' est' : '';
  // The chosen take's audio file is gone from the server: the audio icon turns red.
  const audioMissing = !!chosenClip?.fileMissing;
  const audioClass = 'audio-btn' + (audioMissing ? ' missing' : chosenClip ? ' has' : ' none');
  const audioTitle = cue.clips.length ? 'No take chosen' : 'No audio yet: record a take or choose audio';
  const audioName = chosenClip ? (audioMissing ? `${chosenClip.name} – file missing: re-upload it in the Library` : cue.muted ? `${chosenClip.name} (muted)` : chosenClip.name) : audioTitle;
  const placeholder = transcribing ? 'Transcribing…' : cue.type === 'speech' ? 'Spoken text (Markdown)…' : cue.type === 'sfx' ? 'Describe the sound effect…' : cue.lyrics ? 'Lyrics…' : 'Describe the music…';
  const black = colour.toLowerCase() === '#000000';
  const isNarr = cue.type === 'speech' && !!character?.isNarrator;
  const showAudio = !drafting && (!canTake ? cue.clips.length > 0 : true);
  const name = cue.type === 'speech' ? (character?.name ?? lane?.title ?? 'No character') : cue.lyrics ? 'Lyrics' : (lane?.title ?? TYPE_LABEL[cue.type]);
  const nameStyle = { color: black ? 'var(--text)' : colour };
  // A character dragged from the Characters tab onto the cue: the cue becomes that character's speech.
  const [dropHere, setDropHere] = useState(false);
  const canDrop = (e: RDragEvent) => !readOnly && e.dataTransfer.types.includes(CHARACTER_DRAG);
  // The review mark (src/shared/review.ts): the cue's flag, or a faint check; a click lists what can be done with it.
  const [markMenu, setMarkMenu] = useState<HTMLElement | null>(null);
  const review = cue.review ?? null;
  const canFlag = canText && translates;
  const info = (cue.reviewInfo ?? {}) as { sourceText?: string; changes?: string[]; why?: string; solved?: Review; solvedAt?: string; comment?: string; by?: string; byHand?: boolean };
  const [flagging, setFlagging] = useState<Review | null>(null);
  const [flagTip, setFlagTip] = useState<DOMRect | null>(null);
  const WHY: Record<string, string> = { text: 'the text changed', voice: 'the voice changed', character: 'the character changed', type: 'the type changed', 'source-take': "the source's take changed" };
  // The details of a flag (or of one solved): what caused it, the comment, who set it.
  const details = [
    info.byHand ? `Flagged by hand${info.by ? ` by ${info.by}` : ''}` : '',
    info.comment ? `“${info.comment}”` : '',
    info.sourceText ? `Source text: “${info.sourceText.replace(/\s+/g, ' ').trim().slice(0, 120)}”` : '',
    info.changes?.length ? `Changed in the source: ${info.changes.join(', ')}` : '',
    info.why ? `Why: ${WHY[info.why] ?? info.why}` : '',
    info.solvedAt ? `Solved ${new Date(info.solvedAt).toLocaleString()}` : '',
  ].filter(Boolean).join('\n');
  const reviewWhat = review === 'translation' ? (translates ? 'To translate (click when translation is done)' : 'This cue was marked for translation or update')
    : review === 'removed' ? 'Removed in the source edition'
    : review === 'audio' ? `The take may no longer fit${info.why ? ` (${({ text: 'the text changed', voice: 'the voice changed', character: 'the character changed', type: 'the type changed', 'source-take': "the source's take changed" } as Record<string, string>)[info.why] ?? info.why})` : ''}`
    : review === 'consistency' ? `Check consistency${info.changes?.length ? ` (${info.changes.join(', ')} changed in the source)` : ''}`
    : info.solved ? `${REVIEW_LABEL[info.solved]} solved` : 'Flag to review';
  const markTitle = details ? `${reviewWhat}\n${details}` : reviewWhat;
  const markItems: MenuItem[] = [
    ...(review ? [
      { heading: REVIEW_LABEL[review] } as MenuItem,
      ...(info.comment ? [{ heading: `“${info.comment.slice(0, 80)}”` } as MenuItem] : []),
      ...(review === 'translation' && info.sourceText ? [{ heading: `Source: “${info.sourceText.replace(/\s+/g, ' ').trim().slice(0, 60)}”` } as MenuItem] : []),
      { label: review === 'translation' ? 'Translation done' : 'Reviewed', disabled: !canFlag, onClick: () => void patch({ review: null }) } as MenuItem,
      'sep' as const] : []),
    { heading: 'Flag to review' },
    ...(['consistency', 'audio', 'translation', 'removed'] as const).map((r): MenuItem => ({
      label: REVIEW_LABEL[r], checked: review === r, disabled: !canFlag || review === r || stronger(review, r),
      onClick: () => setFlagging(r) })),
    ...(review || info.solved ? ['sep' as const, { label: 'Clear flag', disabled: !canFlag, onClick: () => void patch({ reviewClear: true }) } as MenuItem] : []),
  ];
  const xlateMark = !drafting && (<>
        <button type="button" className={'xlate' + (review ? ' todo r-' + review : info.solved ? ' done solved r-' + info.solved : ' done idle')}
          title={review ? undefined : markTitle} aria-label={reviewWhat} aria-haspopup="menu" aria-description={review ? details || undefined : undefined}
          onPointerEnter={(e) => { if (review && e.pointerType === 'mouse') setFlagTip(e.currentTarget.getBoundingClientRect()); }}
          onPointerLeave={() => setFlagTip(null)}
          onClick={(e) => { e.stopPropagation(); setFlagTip(null); setMarkMenu(markMenu ? null : e.currentTarget); }}>
          {review ? <ReviewIcon review={review} />
            : <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="8.5" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M6.2 10.3l2.6 2.6 5-5.4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
        </button></>);
  // One menu, though the mark is drawn twice (beside the cue, and beside the time on a phone).
  // A flagged cue's reason, in a balloon while the flag is hovered (drawn on the page, so the cue's edges do not cut it).
  const flagTipEl = flagTip && review && !markMenu && createPortal(
    <div className={'flag-tip r-' + review + (flagTip.top < 140 ? ' below' : '')} role="tooltip"
      style={{ left: flagTip.right, top: flagTip.top < 140 ? flagTip.bottom + 8 : flagTip.top - 8 }}>
      <b>{reviewWhat}</b>
      {details && <span>{details}</span>}
    </div>, document.body);
  const markMenuEl = <>
    {flagTipEl}
    {markMenu && <span onClick={(e) => e.stopPropagation()}><Menu anchor={markMenu} items={markItems} onClose={() => setMarkMenu(null)} /></span>}
    {flagging && <span onClick={(e) => e.stopPropagation()}><FlagDialog review={flagging} onClose={() => setFlagging(null)}
      onFlag={(comment) => { setFlagging(null); void patch({ review: flagging, ...(comment ? { reviewComment: comment } : {}) }); }} /></span>}</>;
  return (
    <div ref={root} draggable={!readOnly && !editing && !drafting}
      onDragStart={(e) => { if ((e.target as HTMLElement).closest('textarea, input')) return; dragCue.id = cue.id; e.dataTransfer.setData(CUE_DRAG, cue.id); e.dataTransfer.effectAllowed = 'move'; }}
      onDragEnd={() => { dragCue.id = null; }}
      onDragOver={(e) => { if (canDrop(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropHere(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropHere(false); }}
      onDrop={(e) => {
        setDropHere(false);
        if (!canDrop(e)) return;
        e.preventDefault();
        const id = e.dataTransfer.getData(CHARACTER_DRAG);
        if (characters.some((c) => c.id === id)) void patch({ type: 'speech', characterId: id });
      }}
      style={isNarr ? ({ '--lane': colour } as CSSProperties) : undefined}
      className={'cue ' + (dropHere ? 'drop-char ' : '') + (cue.type === 'speech' && character && !character.isNarrator ? 'faced ' : '') + cue.type + (cue.lyrics ? ' lyrics' : '') + (isNarr ? ' narrator' : '') + (cue.muted ? ' muted' : '') + (editing ? ' editing' : '') + (editing && !drafting ? ' only-text' : '') + (isNow ? ' playhead' : '') + (played ? ' played' : '') + (recording ? ' recording' : '') + (cue.review ? ' review-' + cue.review : '') + (waiting ? ' waiting' : '')} data-cue-id={cue.id} onClick={onCueClick}
      title={waiting ? WAITING : undefined}>
      {waiting && <span className="cue-waiting" aria-hidden="true" />}
      <Message text={hearingFailed} onClose={() => setHearingFailed('')} />
      {leaving && (
        <Dialog title="Unsaved text" onClose={() => setLeaving(false)}>
          <p>The text of this cue has changed and is not saved yet.</p>
          <div className="row end">
            <button onClick={() => { setLeaving(false); area.current?.focus(); }}>Keep editing</button>
            <button className="danger" onClick={() => { setLeaving(false); cancel(); }}>Discard</button>
            <button className="primary" onClick={() => { setLeaving(false); void save(false); }}>Save</button>
          </div>
        </Dialog>)}
      <Message title="Split cue" text={cutFailed} onClose={() => setCutFailed('')} />
      {isNow && <span className="progress" style={{ height: `${shown / 10}%` }} />}
      <span className={'strip' + (black ? ' black' : '') + (isNarr ? ' dotted' : '')} style={isNarr ? { borderColor: colour } : { background: colour }} />
      {isNarr && <svg className="ntail" viewBox="0 0 14 22" aria-hidden="true"><path className="fill" d="M14 0 1.5 11 14 22Z" /><path className="edge" d="M14 .5 1.5 11 14 21.5" /></svg>}
      {ai.picked && !drafting && <label className="cue-pick" title="For a thread with assistants" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={ai.picked.has(cue.id)} onChange={() => ai.pick(cue.id)} aria-label="Choose this cue" /></label>}
      {cue.type !== 'speech' && <span className="cue-icon" style={{ color: black ? '#8a7d76' : colour }} aria-hidden="true"><TypeIcon type={cue.type} /></span>}
      {cue.type === 'speech' && character && !character.isNarrator && <CueFace character={character} colour={black ? '#8a7d76' : colour} onOpen={onOpenCharacter ? () => onOpenCharacter(character) : undefined} />}
      <div className="cue-main">
        {editing ? (
          <textarea ref={area} rows={1} className="cue-text" value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Escape') { e.preventDefault(); cancel(); }
              // Enter breaks the line; Ctrl/Cmd+Enter saves and goes on to the next cue's text (on an empty draft it just drops it).
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (drafting && !text.trim()) cancel(); else void save(true); }
            }} />
        ) : !cue.text && (uploading !== null || transcribing) ? null : (
          <div className={'cue-text' + (cue.text ? '' : ' empty')} onDoubleClick={() => { clearTimeout(seekTimer.current); if (canText) setEditing(true); }}>
            {cue.text ? renderMd(cue.text, cue.type === 'speech' && !character?.isNarrator ? '— ' : '') : placeholder}</div>)}
        {uploading !== null ? (
          <div className="cue-progress">
            <span className="muted small">Uploading audio… {Math.round(uploading * 100)}%</span>
            <div className="upload-bar" role="progressbar" aria-label="Uploading audio" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(uploading * 100)}><div style={{ width: `${uploading * 100}%` }} /></div>
          </div>
        ) : (transcribing || hearing) && (
          <div className="cue-progress">
            <span className="muted small">Transcribing…</span>
            <div className="upload-bar busy" role="progressbar" aria-label="Transcribing"><div /></div>
          </div>)}
      </div>
      <div className="cue-side">
        <div className="side-row side-top">
          {!editing && (!drafting || isNow) && (
            <div className="tag-row">
              {isNow && <span className="now-tag">now</span>}
            </div>)}
          {editing && (
            <div className="edit-actions">
              {!drafting && cue.lengthMs >= 2 * MIN_CUT_MS && (
                <button className="round split" aria-label="Split cue here" title="Split cue here"
                  onMouseDown={(e) => e.preventDefault()} onClick={() => void splitHere()}><SplitIcon /></button>)}
              {cue.type === 'speech' && chosenClip && !audioMissing && (
                <button className={'round transcribe' + (hearing ? ' busy' : '')} aria-label="Transcribe the audio into the text" disabled={hearing || !voice?.enabled}
                  title={!voice?.enabled ? 'Transcription is off: no ElevenLabs key' : hearing ? 'Transcribing…' : 'Replace the text with the words of the audio (ElevenLabs)'}
                  onMouseDown={(e) => e.preventDefault()} onClick={() => void hear()}><CcIcon /></button>)}
              {drafting?.upload && cue.type === 'speech' && (
                <button className="round upload" title="Upload audio file (its words become the text)" aria-label="Upload audio file"
                  onMouseDown={(e) => e.preventDefault()} onClick={() => pickAudioFile((f) => void drafting.upload!(f, text))}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9V2.8M9 5.5l3-2.7 3 2.7" /><rect x="3" y="11.5" width="18" height="8.5" rx="2.2" /><path d="M7 15.7h.01M10.5 15.7H17" /></svg></button>)}
              <button className="round cancel" title="Cancel (Esc)" onMouseDown={(e) => e.preventDefault()} onClick={cancel}>
                <svg viewBox="0 0 12 12" width="12" height="12"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg></button>
              <button className="round confirm" title="Save (Ctrl+Enter)" onMouseDown={(e) => e.preventDefault()} onClick={() => void save(false)}>
                <svg viewBox="0 0 12 12" width="12" height="12"><path d="M2 6.5l2.8 2.8L10 3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
            </div>)}
          {ai.on && !editing && !drafting && <span className="ai-mark-narrow"><CueMark cueId={cue.id} /></span>}
          {!canText || drafting ? null : (<>
            {!editing && <MenuButton className="cue-menu" title="Cue options" items={[
              { label: 'Edit text', onClick: () => { clearTimeout(seekTimer.current); setEditing(true); } },
              ...(notes.readOnly ? [] : [{ label: 'Add note…', onClick: () => notes.add({ kind: 'cue', id: cue.id }, `this cue: “${cue.text.replace(/\s+/g, ' ').trim().slice(0, 40) || name}”`) } as MenuItem]),
              ...(ai.on ? [{ label: 'Start a thread…', disabled: !online, onClick: () => ai.start({ cueIds: [cue.id], about: 'this cue' }) } as MenuItem, { label: ai.picked?.has(cue.id) ? 'Unselect for a thread' : 'Select for a thread', disabled: !online && !ai.picked?.has(cue.id), onClick: () => ai.pick(cue.id) } as MenuItem] : []),
              ...(canFlag ? [{ label: review ? `Flag: ${REVIEW_LABEL[review]}` : 'Flag to review', sub: (close: () => void) => <MenuList items={markItems} onDone={close} /> } as MenuItem] : []),
              ...(around && isMobile && !readOnly ? [ 
                { label: 'Add cue above', onClick: around.above } as MenuItem,
                ...(around.recordAbove ? [{ label: 'Record cue above', disabled: !online, onClick: around.recordAbove } as MenuItem] : []),
                { label: 'Add cue below', onClick: startDraft } as MenuItem,
                { label: 'Split scene here', disabled: !around.split, onClick: () => around.split?.() } as MenuItem] : []),
              ...(move && !readOnly && perms.can('script.edit') ? [{ label: 'Move', sub: (close: () => void) => <MenuList onDone={close} items={[
                { label: 'One cue above', disabled: !move.up, onClick: () => move.up?.() },
                { label: 'One cue below', disabled: !move.down, onClick: () => move.down?.() },
                { label: 'To previous scene', disabled: !move.prevScene, onClick: () => move.prevScene?.() },
                { label: 'To next scene', onClick: () => void move.nextScene() },
              ]} /> } as MenuItem] : []),
              { label: 'Versions', disabled: !online, sub: (close: () => void) => <CueVersions cueId={cue.id} onPick={(text) => { close(); void patch({ text }); }} /> },
              ...(readOnly ? [] : ['sep' as const, { label: 'Remove cue…', danger: true, onClick: askDelete } as MenuItem]),
            ]}>⋯</MenuButton>}
            {removingCue && <RemoveCuesDialog n={1} cueId={cue.id} onRemove={(forever) => call('DELETE', `/api/cues/${cue.id}${forever ? '?forever=1' : ''}`)} onClose={() => setRemovingCue(false)} />}
          </>)}
        </div>
        <div className="side-center">
        <div className="side-row side-mid">
          {cue.type === 'speech' && !readOnly ?
            <MenuButton className="name" items={charMenu} title="Character"><b style={nameStyle}>{name}</b></MenuButton> :
            cue.type === 'music' && !readOnly ?
            <MenuButton className="name" items={musicMenu} title="Music or lyrics"><b style={nameStyle}>{name}</b></MenuButton> :
            <span className="name"><b style={nameStyle}>{name}</b></span>}
          {readOnly ? <span className="type-btn"><TypeIcon type={cue.type} /></span> :
            <MenuButton className="type-btn" items={typeMenu} title={TYPE_LABEL[cue.type]}><TypeIcon type={cue.type} /></MenuButton>}
        </div>
        <div className="side-row side-bot">
          {!editing && !drafting && place && <div className="tag-row"><CueNoteIcons cueId={cue.id} segmentId={place.segmentId} sceneId={place.sceneId} chapterId={place.chapterId} /></div>}
          <div className={'times' + (showAudio ? ' with-audio' : '')}>
            <span className="start" title="Start within the scene">{formatClock(cue.startMs)}</span>
            <div className="len-row">
              {xlateMark && <span className="xlate-mobile">{xlateMark}</span>}
              {editLen !== null ? (
                <input className="len-input" autoFocus value={editLen} onChange={(e) => setEditLen(e.target.value)} onBlur={commitLen}
                  onKeyDown={(e) => { if (e.key === 'Enter') commitLen(); if (e.key === 'Escape') setEditLen(null); }} />
              ) : drafting ? <span className="len">–</span> : readOnly ? <span className={'len' + estimated}>{formatTenths(cue.lengthMs)}</span> : (
                <MenuButton className={'len' + estimated} items={lengthMenu} title={`${formatSeconds(cue.lengthMs)}${cue.lengthAuto ? ' · follows the text (auto)' : ''}`}>{formatTenths(cue.lengthMs)}</MenuButton>)}
              {showAudio && (cue.lyrics ? <span className="audio-btn off" title={NO_LYRICS_AUDIO} aria-label={NO_LYRICS_AUDIO}><AudioIcon /></span> : !canTake ? <span className={audioClass} title={audioName}><AudioIcon muted={cue.muted} shape={takeShape(chosenClip?.origin)} /></span> :
                <MenuButton className={audioClass} items={audioMenu} title={audioName}><AudioIcon muted={cue.muted} shape={takeShape(chosenClip?.origin)} /></MenuButton>)}
            </div>
          </div>
        </div>
        </div>
      </div>
      {ai.on && !drafting && <CueMark cueId={cue.id} />}
      {xlateMark}
      {markMenuEl}
      {askDone && <span onClick={(e) => e.stopPropagation()}><Dialog title="Translation done?" onClose={() => answered(false)}>
        <p>Is the translation of this cue finished, so it can be checked as translated?</p>
        <div className="row end">
          <button onClick={() => answered(false)}>No, not yet</button>
          <button className="primary" autoFocus onClick={() => answered(true)}>Yes, translation done</button>
        </div>
      </Dialog></span>}
    </div>
  );
}

/** Asks the cue with this id (window event detail) to open its text for editing. */
const EDIT_CUE = 'rs-edit-cue';
/** Opens the text of the cue after this one in the script on screen. */
function editNextCue(id: string) {
  const all = [...document.querySelectorAll<HTMLElement>('.cue[data-cue-id]')];
  const i = all.findIndex((el) => el.dataset.cueId === id);
  const next = i >= 0 ? all[i + 1]?.dataset.cueId : undefined;
  if (next) window.dispatchEvent(new CustomEvent(EDIT_CUE, { detail: next }));
}


/** Flagging a cue by hand: what needs a look, in a few words (optional). */
function FlagDialog({ review, onFlag, onClose }: { review: Review; onFlag: (comment: string) => void; onClose: () => void }) {
  const [comment, setComment] = useState('');
  return (
    <Dialog title={`Flag to review: ${REVIEW_LABEL[review]}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onFlag(comment.trim()); }}>
        <label>What should be looked at? (optional)<textarea rows={3} autoFocus value={comment} maxLength={2000} onChange={(e) => setComment(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onFlag(comment.trim()); } }} /></label>
        <div className="row end"><button type="button" onClick={onClose}>Cancel</button><button className="primary">Flag</button></div>
      </form>
    </Dialog>);
}

/** Menu items drawn inside a submenu panel (headings, separators and buttons, as in a Menu). */
function MenuList({ items, onDone }: { items: MenuItem[]; onDone: () => void }) {
  return <>{items.map((it, i) => it === 'sep' ? <div key={i} className="menu-sep" />
    : 'heading' in it ? <div key={i} className="menu-label">{it.heading}</div>
    : 'onClick' in it ? <button key={i} type="button" className={'menu-item' + (it.danger ? ' danger' : '')} disabled={it.disabled} onClick={() => { onDone(); it.onClick(); }}>
        <span className="menu-check">{it.checked ? '✓' : ''}</span>{it.label}</button>
    : null)}</>;
}

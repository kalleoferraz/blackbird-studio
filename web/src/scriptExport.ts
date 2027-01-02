// The export of a segment, a chapter or a whole edition: its text as one Markdown file, or its audio as one WAV or MP3 file.
// The audio is mixed scene by scene and written as it is made, so a file of hours needs no more memory than its longest scene.
import { sceneTitle, tr, trd } from './i18n.ts';
import { api } from './api.ts';
import { chapterMarkdownLines, safeFileName } from '../../src/shared/script-markdown.ts';
import { heardCues } from './nav.ts';
import { MIME, addScene, audioFile, cueRefsOf, fileBytes, framesOf, save, type ExportFormat, type Write } from './sceneExport.ts';
import type { Character, Edition, NoteItem, Scene, SegmentContent, Story, StoryChapter } from './types.ts';

export type ExportScope = { kind: 'project' } | { kind: 'chapter'; id: string } | { kind: 'segment'; id: string };
/** What to export: a piece of one edition, whose title is the project's name in the dialog. */
export interface ExportPiece { editionId: string | null; title: string; subtitle?: string | null; /** The file's name for the whole of it. */ fileTitle: string; scope: ExportScope }
/** The name of an edition's file: its title, with the language first when it is not the original, as its folder in the library. */
export const editionFileTitle = (e: Pick<Edition, 'title' | 'language' | 'isOriginal'>) => (e.isOriginal ? e.title : `${e.language} - ${e.title}`);
type AudioFormat = Exclude<ExportFormat, 'md'>;

export interface LoadedScript {
  chapters: { chapter: StoryChapter; segments: SegmentContent[] }[];
  characters: Character[];
  notes: NoteItem[];
}

/** The chapters of a piece with the segments of it. */
export function chaptersOf(story: Story, scope: ExportScope): StoryChapter[] {
  if (scope.kind === 'project') return story.chapters;
  if (scope.kind === 'chapter') return story.chapters.filter((c) => c.id === scope.id);
  return story.chapters.flatMap((c) => { const segments = c.segments.filter((s) => s.id === scope.id); return segments.length ? [{ ...c, segments }] : []; });
}

/** Reads the script of a piece. Hidden scenes are left out: the player passes over them, and a snapshot's text has none. */
export async function loadScript(projectId: string, piece: ExportPiece, signal: AbortSignal): Promise<LoadedScript> {
  const base = `/api/projects/${projectId}`, q = piece.editionId ? `?edition=${encodeURIComponent(piece.editionId)}` : '';
  const [story, { characters }, { notes }] = await Promise.all([
    api<Story>('GET', `${base}/story${q}`), api<{ characters: Character[] }>('GET', `${base}/characters${q}`), api<{ notes: NoteItem[] }>('GET', `${base}/notes`)]);
  const chapters = chaptersOf(story, piece.scope), ids = chapters.flatMap((c) => c.segments.map((s) => s.id));
  const content = new Map<string, SegmentContent>();
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < ids.length) {
      signal.throwIfAborted();
      const id = ids[next++]!;
      content.set(id, await api<SegmentContent>('GET', `/api/segments/${id}`));
    }
  }));
  const shown = (c: SegmentContent) => ({ ...c, scenes: c.scenes.filter((s) => !s.hidden) });
  return { chapters: chapters.map((chapter) => ({ chapter, segments: chapter.segments.map((s) => shown(content.get(s.id)!)) })), characters, notes };
}

/** What is exported, in words: "Whole project", the chapter, or the chapter and its segment. */
export function pieceName(piece: ExportPiece, story: Story): string {
  const c = chaptersOf(story, piece.scope)[0];
  return piece.scope.kind === 'project' || !c ? tr('Whole project') : piece.scope.kind === 'chapter' ? c.title : `${c.title} › ${c.segments[0]!.title}`;
}

/** `Title.ext`, `Ch01 - Title.ext` or `Ch01Sg02 - Title.ext`, as a scene's file is named. */
export function pieceFileName(piece: ExportPiece, chapters: readonly StoryChapter[], ext: string): string {
  const c = chapters[0];
  if (piece.scope.kind === 'project' || !c) return `${safeFileName(piece.fileTitle)}.${ext}`;
  const s = piece.scope.kind === 'segment' ? c.segments[0] : undefined;
  return `Ch${c.index}${s ? `Sg${String(s.position).padStart(2, '0')}` : ''} - ${safeFileName((s ?? c).title)}.${ext}`;
}

const fileNameOf = (piece: ExportPiece, script: LoadedScript, ext: string) => pieceFileName(piece, script.chapters.map((c) => c.chapter), ext);

/** The text as a snapshot writes it: the whole as its Script.md, a chapter as its chapter file, a segment as a chapter file with that segment alone. */
export function scriptMarkdown(piece: ExportPiece, script: LoadedScript): string {
  const names = new Map(script.characters.filter((c) => !c.isNarrator).map((c) => [c.id, c.name]));
  const byCue = new Map<string, NoteItem[]>();
  for (const n of script.notes) if (n.target?.kind === 'cue' && !n.rootNoteId) byCue.set(n.target.id, [...(byCue.get(n.target.id) ?? []), n]);
  const refsOf = cueRefsOf((_, id) => byCue.get(id) ?? []);
  const whole = piece.scope.kind === 'project';
  const chapters = script.chapters.map(({ chapter, segments }) => chapterMarkdownLines(chapter.index, chapter.title, segments.map((c) => ({
    title: c.segment.title,
    scenes: c.scenes.map((s) => ({ label: s.label, cues: s.cues.map((q) => ({ id: q.id, type: q.type, lyrics: q.lyrics, startMs: q.startMs, text: q.text, characterId: q.characterId, refs: refsOf(q.id) })) })),
  })), whole ? 2 : 1, (id) => names.get(id)).join('\n') + '\n');
  const head = whole ? [`# ${piece.title}`, ...(piece.subtitle ? ['', `_${piece.subtitle}_`] : [])] : [`**${piece.title}**`];
  return `${head.join('\n')}\n\n${chapters.join('\n')}`;
}

export function saveText(piece: ExportPiece, script: LoadedScript): void {
  save(new Blob([scriptMarkdown(piece, script)], { type: 'text/markdown;charset=utf-8' }), fileNameOf(piece, script, 'md'));
}

/** A scene to mix, with its place in words. */
export interface PlannedScene { content: SegmentContent; scene: Scene; title: string; place: string }
export interface AudioPlan { name: string; scenes: PlannedScene[]; frames: number; bytes: number }

/** The scenes that go into the audio, in order. One without a take to hear (not recorded yet) is left out, as it would only be silence. */
export function planAudio(piece: ExportPiece, script: LoadedScript, format: AudioFormat): AudioPlan {
  const scenes = script.chapters.flatMap(({ chapter, segments }) => segments.flatMap((content) => content.scenes
    .filter((s) => s.lengthMs > 0 && heardCues(s.cues, content.lanes).some((c) => !c.muted && c.clips.some((k) => k.id === c.clipId && !k.fileMissing)))
    .map((scene) => ({ content, scene, title: sceneTitle(scene.label, scene.position), place: `${chapter.title} › ${content.segment.title}` }))));
  const frames = scenes.reduce((n, s) => n + framesOf(s.scene), 0);
  return { name: fileNameOf(piece, script, format), scenes, frames, bytes: fileBytes(format, frames) };
}

// ---- where the file goes --------------------------------------------------------------------------------------------

/** Takes the file's bytes as they come. `direct`: they go to the file the user chose, not into a download at the end. */
export interface FileTarget { direct: boolean; write: Write; close: () => Promise<void>; drop: () => Promise<void> }

/** From this size on the file is written straight to the disk, where the browser can; a smaller one is an ordinary download. */
const DIRECT_BYTES = 100 * 1024 * 1024;
const GATHER = 1024 * 1024; // bytes written at a time

type SavePicker = (o: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle & { remove?: () => Promise<void> }>;
const savePicker = () => (window as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;

/** Whether the user is to say where the file goes before it is made. */
export const asksWhere = (plan: AudioPlan) => plan.bytes >= DIRECT_BYTES && !!savePicker();

/** Gathers small chunks into larger ones. */
function gathered(write: Write): { write: Write; flush: () => Promise<void> } {
  let parts: Uint8Array<ArrayBuffer>[] = [], size = 0;
  const flush = async () => {
    if (!size) return;
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { all.set(p, at); at += p.length; }
    parts = []; size = 0;
    await write(all);
  };
  return { flush, write: async (chunk) => { parts.push(chunk); size += chunk.length; if (size >= GATHER) await flush(); } };
}

/** Asks where to save; null when the user changed their mind. Only right after a click: a browser refuses it otherwise. */
export async function chosenFile(name: string, format: AudioFormat): Promise<FileTarget | null> {
  let handle: Awaited<ReturnType<SavePicker>>;
  try {
    handle = await savePicker()!({ suggestedName: name, types: [{ description: tr('{0} audio', format.toUpperCase()), accept: { [MIME[format]]: [`.${format}`] } }] });
  } catch (e) { if ((e as Error).name === 'AbortError') return null; throw e; }
  const out = await handle.createWritable(), g = gathered((chunk) => out.write(chunk));
  return {
    direct: true, write: g.write, close: async () => { await g.flush(); await out.close(); },
    // The browser writes beside the file until it is closed; what is left of a stopped export is an empty file.
    drop: async () => { await out.abort().catch(() => undefined); if ((await handle.getFile()).size === 0) await handle.remove?.(); },
  };
}

/** An ordinary download once everything is there. The browser keeps the pieces outside the page's memory, on the disk when they are many. */
export function downloadedFile(name: string, format: AudioFormat): FileTarget {
  let parts: Blob[] = [];
  const g = gathered((chunk) => { parts.push(new Blob([chunk])); });
  return { direct: false, write: g.write, close: async () => { await g.flush(); save(new Blob(parts, { type: MIME[format] }), name); }, drop: async () => { parts = []; } };
}

/** How far an audio export is: the scene it is at, what it does with it, and the share of the whole, 0 to 1. */
export interface ScriptStep { at: number; of: number; title: string; place: string; doing: string; done: number }

export async function exportAudio(plan: AudioPlan, format: AudioFormat, target: FileTarget, onStep: (s: ScriptStep) => void, signal: AbortSignal): Promise<void> {
  try {
    const file = await audioFile(format, plan.frames, (chunk) => { signal.throwIfAborted(); return target.write(chunk); });
    let before = 0;
    for (const [i, { content, scene, title, place }] of plan.scenes.entries()) {
      signal.throwIfAborted();
      const frames = framesOf(scene);
      const step = (doing: string, share: number) => onStep({ at: i + 1, of: plan.scenes.length, title, place, doing, done: (before + share * frames) / plan.frames });
      step(tr('Loading the audio'), 0);
      try { await addScene(file, format, scene, content.lanes, (s) => step(s.label, s.done)); }
      catch (e) {
        if (signal.aborted) throw e;
        throw new Error(`${place} › ${title}: ${trd(e instanceof Error ? e.message : String(e))}`);
      }
      before += frames;
      if (i === plan.scenes.length - 1) step(tr('Finishing the file'), 0);
    }
    signal.throwIfAborted();
    await file.finish();
    await target.close();
  } catch (e) { await target.drop().catch(() => undefined); throw e; }
}

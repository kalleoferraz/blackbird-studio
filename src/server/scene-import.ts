/**
 * "Import scene" in a segment's menu (2026-12-31): a new scene at the start or the end of the segment, made from a scene's text export
 * or from a recording. This module reads and writes the scene; the routes are in story.ts.
 *
 * A recording is sent first and heard by ElevenLabs in the background (the browser asks how far it is), then the author
 * says who each voice is. Until then it waits in a temporary file: nothing is in the library or the script. It is stored
 * once, and every cue plays its own piece of it.
 */
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, count, eq } from 'drizzle-orm';
import type { Q, Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { AudioError } from '../audio/errors.js';
import { parseMp3 } from '../audio/mp3.js';
import { parseWav } from '../audio/wav.js';
import { character, clip, cue, note, reference, scene } from '../db/schema.js';
import { foldKey } from '../shared/documents.js';
import { speechesOf, voicesOf, type HeardWord } from '../shared/scene-audio.js';
import { foldName, parseSceneMarkdown } from '../shared/scene-text.js';
import type { ElevenLabs } from '../voice/elevenlabs.js';
import { accessTo, checkId } from './access.js';
import { createCharacter } from './characters.js';
import { MAX_SCENE_MS, addClip, cueRow, insertCue, laneFor, newScene } from './content.js';
import { onCueCreated, onSceneCreated } from './edition-sync.js';
import { HttpError, badRequest, reqString } from './http.js';
import { documentKeys } from './references.js';

export const IMPORT_TEXT_MAX = 2 * 1024 * 1024;
const MAX_CUES = 2000;
const CUE_TEXT_MAX = 20_000;
const LABEL_MAX = 100;

// ---- who speaks -----------------------------------------------------------------------------------------------------

type Choice = { characterId: string } | { newName: string };

/** Where the scene goes in the segment: before its scenes, or after them (the default). */
export type ImportAt = 'start' | 'end';
export function readAt(value: unknown): ImportAt {
  if (value === undefined || value === 'end') return 'end';
  if (value === 'start') return 'start';
  throw badRequest('invalid_at');
}

/** The author's choices: for each name (a speaker of the text, or a voice of the recording) a character, or the name of a new one. */
export function readCast(value: unknown): Map<string, Choice> {
  if (!Array.isArray(value) || value.length > 500) throw badRequest('invalid_cast');
  const out = new Map<string, Choice>();
  for (const item of value) {
    if (typeof item !== 'object' || item === null) throw badRequest('invalid_cast');
    const o = item as Record<string, unknown>;
    const name = reqString(o, 'name', 200);
    out.set(name, o.newName !== undefined ? { newName: reqString(o, 'newName', 100) } : { characterId: checkId(o.characterId) });
  }
  return out;
}

/** The characters chosen, by name; new ones are made (one for each name, however often it was given). */
async function castOf(tx: Tx, userId: string, projectId: string, choices: Map<string, Choice>): Promise<Map<string, string>> {
  const known = new Set((await tx.select({ id: character.id }).from(character).where(eq(character.projectId, projectId))).map((c) => c.id));
  const made = new Map<string, string>(), out = new Map<string, string>();
  for (const [name, c] of choices) {
    if ('characterId' in c) {
      if (!known.has(c.characterId)) throw badRequest('invalid_character');
      out.set(name, c.characterId);
      continue;
    }
    const key = foldName(c.newName);
    if (!made.has(key)) {
      if (!made.size) await accessTo(tx, userId, projectId, { need: 'characters.edit' });
      made.set(key, (await createCharacter(tx, projectId, { name: c.newName })).id);
    }
    out.set(name, made.get(key)!);
  }
  return out;
}

const unmatched = (names: string[]) => new HttpError(400, 'cast_incomplete', `Choose a character for ${names.map((n) => `“${n}”`).join(', ')}.`);

// ---- text -----------------------------------------------------------------------------------------------------------

/** The project's references by their key as shown (a document's is its group and title). */
async function referencesByKey(q: Q, projectId: string): Promise<Map<string, string>> {
  const rows = await q.select({ id: reference.id, refKey: reference.refKey, documentId: reference.documentId }).from(reference).where(eq(reference.projectId, projectId));
  const names = await documentKeys(q, rows.flatMap((r) => (r.documentId ? [r.documentId] : [])));
  return new Map(rows.flatMap((r) => { const key = r.documentId ? names.get(r.documentId) : r.refKey; return key ? [[foldKey(key), r.id] as [string, string]] : []; }));
}

/** Makes a scene from a scene's text export. Every named speaker needs a character in `choices`; unnamed text is the Narrator's. */
export async function importText(tx: Tx, o: { userId: string; projectId: string; segmentId: string; markdown: string; at: ImportAt; choices: Map<string, Choice> }): Promise<{ created: string }> {
  const refs = await referencesByKey(tx, o.projectId);
  const parsed = parseSceneMarkdown(o.markdown, (key) => refs.has(foldKey(key)));
  if (parsed.several) throw badRequest('several_scenes', 'This file holds more than one scene. Import the text export of a single scene.');
  if (!parsed.cues.length) throw badRequest('empty_scene', 'No cues were found in this file.');
  if (parsed.cues.length > MAX_CUES) throw badRequest('too_many_cues', `A scene is imported with at most ${MAX_CUES} cues.`);
  if (parsed.cues.some((c) => c.text.length > CUE_TEXT_MAX)) throw badRequest('cue_too_long', 'A cue in this file is longer than 20,000 characters.');
  const choices = new Map([...o.choices].map(([name, c]) => [foldName(name), c]));
  const missing = parsed.speakers.filter((s) => !choices.has(foldName(s)));
  if (missing.length) throw unmatched(missing);
  // Only who is in the file: nothing is made for a name it does not have.
  const spoken = new Set(parsed.speakers.map(foldName));
  const cast = await castOf(tx, o.userId, o.projectId, new Map([...choices].filter(([k]) => spoken.has(k))));
  const narrator = (await tx.select({ id: character.id }).from(character).where(and(eq(character.projectId, o.projectId), eq(character.isNarrator, true))).limit(1))[0]?.id ?? null;

  const created = await newScene(tx, o.segmentId, o.at === 'start' ? 1 : undefined, parsed.title?.slice(0, LABEL_MAX) ?? null);
  await onSceneCreated(tx, created);
  let after: string | null = null;
  for (const c of parsed.cues) {
    const row = await insertCue(tx, created, { afterCueId: after, type: c.type, lyrics: c.lyrics, text: c.text,
      characterId: c.type !== 'speech' ? null : c.speaker === null ? narrator : cast.get(foldName(c.speaker))! }, o.userId);
    await onCueCreated(tx, row, o.userId);
    for (const key of c.refs) {
      await tx.insert(note).values({ id: newUlid(), projectId: o.projectId, authorUserId: o.userId, authorKind: 'user', type: 'reference', textMd: '', referenceId: refs.get(foldKey(key))!, cueId: row.id, createdAt: new Date() });
    }
    after = row.id;
  }
  return { created };
}

// ---- a recording, waiting -------------------------------------------------------------------------------------------

export interface Recording {
  id: string; userId: string; segmentId: string; projectId: string;
  /** The file's own name, with its extension. */
  name: string; file: string; durationMs: number;
  state: 'hearing' | 'ready' | 'failed'; startedAt: number; expires: number;
  /** The scene is being made: a second request must wait. */
  applying?: boolean;
  words: HeardWord[]; error: { code: string; message: string } | null;
}
const recordings = new Map<string, Recording>();
const TTL_MS = 2 * 60 * 60_000;
const MAX_WAITING = 10;
const FOLDER = join(tmpdir(), 'blackbird-scene-imports');

async function sweep(): Promise<void> {
  const now = Date.now();
  for (const r of [...recordings.values()]) if (r.expires < now) await dropRecording(r.id);
  // Files a restart left behind.
  for (const f of await readdir(FOLDER).catch(() => [] as string[])) {
    if (recordings.has(f)) continue;
    const s = await stat(join(FOLDER, f)).catch(() => null);
    if (s && now - s.mtimeMs > TTL_MS) await rm(join(FOLDER, f), { force: true });
  }
}

/** A recording of this user that waits, or 404. */
export function recording(id: string, userId: string): Recording {
  const r = recordings.get(id);
  if (!r || r.userId !== userId || r.expires < Date.now()) throw new HttpError(404, 'import_gone', 'This recording is no longer waiting (recordings wait two hours): import it again.');
  return r;
}
export async function dropRecording(id: string): Promise<void> {
  const r = recordings.get(id);
  recordings.delete(id);
  if (r) await rm(r.file, { force: true });
}

/** Checks a recording before anything is spent on it: a WAV or MP3 (the browser converts the rest) that fits in a scene. */
function durationOf(name: string, data: Buffer): number {
  let ms: number;
  try { ms = /\.wav$/i.test(name) ? parseWav(data).durationMs : parseMp3(data).durationMs; } catch (e) {
    if (e instanceof AudioError) throw new HttpError(e.status, e.code, e.message);
    throw e;
  }
  if (ms > MAX_SCENE_MS) throw new HttpError(400, 'scene_too_long', 'A scene holds at most 99 minutes.');
  return ms;
}

/** Keeps a recording and starts hearing it. */
export async function holdRecording(o: { userId: string; segmentId: string; projectId: string; name: string; data: Buffer; language: string; client: ElevenLabs; log: { error(o: unknown, m?: string): void } }): Promise<Recording> {
  const durationMs = durationOf(o.name, o.data);
  await sweep();
  if (recordings.size >= MAX_WAITING) throw new HttpError(429, 'imports_busy', 'Too many recordings are being imported at the moment. Try again in a while.');
  const id = newUlid(), file = join(FOLDER, id), now = Date.now();
  const r: Recording = { id, userId: o.userId, segmentId: o.segmentId, projectId: o.projectId, name: o.name, file, durationMs, state: 'hearing', startedAt: now, expires: now + TTL_MS, words: [], error: null };
  recordings.set(id, r);
  try {
    await mkdir(FOLDER, { recursive: true });
    await writeFile(file, o.data, { mode: 0o600 });
  } catch (e) { await dropRecording(id); throw e; }
  void o.client.hear({ name: o.name, data: o.data, type: /\.wav$/i.test(o.name) ? 'audio/wav' : 'audio/mpeg' }, o.language).then((words) => {
    r.words = words;
    if (!words.some((w) => !w.spacing)) throw new HttpError(422, 'no_speech', 'No words were found in the recording.');
    r.state = 'ready';
  }).catch((e: unknown) => {
    if (!(e instanceof HttpError)) o.log.error({ err: e }, 'Hearing a recording failed');
    r.error = e instanceof HttpError ? { code: e.code, message: e.message } : { code: 'server_error', message: 'The recording could not be transcribed.' };
    r.state = 'failed';
  });
  return r;
}

export const recordingView = (r: Recording) => ({
  id: r.id, state: r.state, durationMs: r.durationMs, elapsedMs: Date.now() - r.startedAt, error: r.error,
  voices: r.state === 'ready' ? voicesOf(r.words, r.durationMs) : [],
});

export const recordingBytes = (r: Recording): Promise<Buffer> => readFile(r.file);

/** Refused before the file is stored: the transcription is not there, or a voice has no character. */
export function checkVoices(r: Recording, choices: Map<string, Choice>): void {
  if (r.applying) throw new HttpError(409, 'already_importing', 'This recording is being imported already.');
  if (r.state !== 'ready') throw new HttpError(409, 'not_ready', 'The recording is still being transcribed.');
  const missing = voicesOf(r.words, r.durationMs).map((v) => v.voice).filter((v) => !choices.has(v));
  if (missing.length) throw unmatched(missing.map((v) => v.replace(/^speaker_(\d+)$/, (_m, n) => `Voice ${Number(n) + 1}`)));
}

/** Where a scene added to the segment goes: its number and label. */
export async function nextScene(q: Q, segmentId: string, at: ImportAt): Promise<{ position: number; label: string }> {
  const position = at === 'start' ? 1 : Number((await q.select({ n: count() }).from(scene).where(eq(scene.segmentId, segmentId)))[0]!.n) + 1;
  return { position, label: `Scene ${position}` };
}

/** Makes a scene from a recording that is stored as an asset: a cue for each speech, where it is in the recording, playing its piece. */
export async function importRecording(tx: Tx, r: Recording, o: { userId: string; assetId: string; durationMs: number; at: ImportAt; choices: Map<string, Choice>; level: { gainDb: number; levelAuto: 'auto' | 'limited' } | null }): Promise<{ created: string }> {
  const cast = await castOf(tx, o.userId, r.projectId, o.choices);
  const speeches = speechesOf(r.words, o.durationMs, (voice) => cast.get(voice)!);
  if (speeches.length > MAX_CUES) throw badRequest('too_many_cues', `A scene is imported with at most ${MAX_CUES} cues.`);
  const created = await newScene(tx, r.segmentId, o.at === 'start' ? 1 : undefined);
  await onSceneCreated(tx, created);
  const lanes = new Map<string, string>();
  for (const s of speeches) {
    let laneId = lanes.get(s.who);
    if (!laneId) lanes.set(s.who, laneId = await laneFor(tx, { projectId: r.projectId, segmentId: r.segmentId }, { type: 'speech', characterId: s.who, sceneId: created, startMs: s.offsetMs, lengthMs: s.lengthMs }));
    const id = newUlid(), now = new Date();
    await tx.insert(cue).values({ id, sceneId: created, laneId, type: 'speech', lyrics: false, characterId: s.who, startMs: s.offsetMs, lengthMs: s.lengthMs, lengthAuto: false, textMd: s.text, createdAt: now, updatedAt: now });
    await onCueCreated(tx, await cueRow(tx, id), o.userId);
    const take = await addClip(tx, id, { assetId: o.assetId, offsetMs: s.offsetMs, lengthMs: s.lengthMs, choose: true, origin: 'uploaded', level: o.level, createdBy: o.userId });
    // The fades stay in the silence around the words.
    await tx.update(clip).set({ fadeInMs: Math.min(100, s.leadMs, Math.floor(s.lengthMs / 2)), fadeOutMs: Math.min(100, s.tailMs, Math.floor(s.lengthMs / 2)) }).where(eq(clip.id, take));
  }
  return { created };
}

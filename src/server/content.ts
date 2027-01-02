/**
 * The content of a segment: scenes, cues and the lanes created for them (Bible, section 5: Cue types and
 * lanes, Lane rules, Cue length and clip playback). All functions run inside the caller's transaction.
 */
import { and, asc, desc, eq, inArray, max, sql, ne } from 'drizzle-orm';
import { basename } from 'node:path';
import type { Q, Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { closeGap, openGap, PARKED } from '../db/positions.js';
import { asset, assetPeaks, chapter, character, clip, cue, cueSfx, edition, generation, lane, note, project, segment, scene } from '../db/schema.js';
import { MIN_CUT_MS, canMerge, cutText, joinEnvelopes, joinText, rebaseEnvelope, splitEnvelope, textCutAt } from '../shared/cue-cut.js';
import { MIN_CUE_MS, estimateSpeechMs, msPerUnit, speechUnits, type LearnedSpeech } from '../shared/estimate.js';
import { ripple, type RippleCue } from '../shared/ripple.js';
import { LEVEL_MAX_DB, LEVEL_MIN_DB, MAX_VOLUME_POINTS, sourceAt, type VolumePoint } from '../shared/audio-settings.js';
import { HttpError, badRequest, notFound } from './http.js';
import { isSong, lyricsAlong, lyricsSpot, sameRow, songsOf } from '../shared/lyrics.js';
import { stronger, type Review, type ReviewInfo } from '../shared/review.js';

export type CueType = 'speech' | 'sfx' | 'music';
export const MAX_SCENE_MS = 99 * 60 * 1000; // 99 minutes within a scene (Bible, section 5, Limits)
export const MAX_SCENES = 99;

export interface CueRow {
  id: string;
  sceneId: string;
  laneId: string;
  type: CueType;
  /** A music cue that holds the words of a song. */
  lyrics: boolean;
  characterId: string | null;
  startMs: number;
  lengthMs: number;
  lengthAuto: boolean;
  muted: boolean;
  textMd: string;
  clipId: string | null;
  sourceId: string | null;
  review: Review | null;
  reviewInfo: ReviewInfo | null;
}

const cueColumns = {
  id: cue.id,
  sceneId: cue.sceneId,
  laneId: cue.laneId,
  type: cue.type,
  lyrics: cue.lyrics,
  characterId: cue.characterId,
  startMs: cue.startMs,
  lengthMs: cue.lengthMs,
  lengthAuto: cue.lengthAuto,
  muted: cue.muted,
  textMd: cue.textMd,
  clipId: cue.clipId,
  sourceId: cue.sourceId,
  review: cue.review,
  reviewInfo: cue.reviewInfo,
};

// ---- loading ----------------------------------------------------------------------

export async function segmentContext(
  tx: Tx,
  segmentId: string,
): Promise<{ projectId: string; editionId: string | null; language: string; segmentId: string; speech: LearnedSpeech }> {
  // The edition's language and learned speaking rate (an edition is in one language); the project's before editions.
  const rows = await tx
    .select({
      projectId: project.id, editionId: edition.id,
      language: sql<string>`COALESCE(${edition.language}, ${project.language})`,
      units: sql<number>`COALESCE(${edition.speechUnits}, ${project.speechUnits})`,
      ms: sql<number>`COALESCE(${edition.speechMs}, ${project.speechMs})`,
    })
    .from(segment)
    .innerJoin(chapter, eq(chapter.id, segment.chapterId))
    .innerJoin(project, eq(project.id, chapter.projectId))
    .leftJoin(edition, eq(edition.id, chapter.editionId))
    .where(eq(segment.id, segmentId))
    .limit(1);
  const row = rows[0];
  if (!row) throw notFound();
  return { projectId: row.projectId, editionId: row.editionId, language: row.language, segmentId, speech: { units: Number(row.units), ms: Number(row.ms) } };
}

export async function sceneRow(tx: Tx, sceneId: string) {
  const rows = await tx.select().from(scene).where(eq(scene.id, sceneId)).limit(1);
  if (!rows[0]) throw notFound();
  return rows[0];
}

export async function cueRow(tx: Tx, cueId: string): Promise<CueRow> {
  const rows = await tx.select(cueColumns).from(cue).where(eq(cue.id, cueId)).limit(1);
  if (!rows[0]) throw notFound();
  return rows[0];
}

/** The cues of a scene in script order: start time, then lane order. */
export async function sceneCues(tx: Tx, sceneId: string): Promise<CueRow[]> {
  return tx
    .select(cueColumns)
    .from(cue)
    .innerJoin(lane, eq(lane.id, cue.laneId))
    .where(eq(cue.sceneId, sceneId))
    .orderBy(asc(cue.startMs), asc(lane.position), asc(cue.lyrics), asc(cue.id));
}

export async function narratorOf(tx: Tx, projectId: string) {
  const rows = await tx
    .select()
    .from(character)
    .where(and(eq(character.projectId, projectId), eq(character.isNarrator, true)))
    .limit(1);
  return rows[0];
}

async function characterIn(tx: Tx, projectId: string, characterId: string) {
  const rows = await tx
    .select()
    .from(character)
    .where(and(eq(character.id, characterId), eq(character.projectId, projectId)))
    .limit(1);
  if (!rows[0]) throw new HttpError(400, 'invalid_character');
  return rows[0];
}

// ---- lanes ------------------------------------------------------------------------

const LANE_COLOURS: Record<CueType, string> = { speech: '#B5A89F', sfx: '#8C7F78', music: '#CFC3B8' };
const LANE_TITLES: Record<CueType, string> = { speech: 'Speech', sfx: 'SFX', music: 'Music' };

/** The lane a cue belongs on, created when the segment has none that fits (Cue types and lanes). */
export async function laneFor(
  tx: Tx,
  ctx: { projectId: string; segmentId: string },
  spec: { type: CueType; lyrics?: boolean; characterId: string | null; sceneId: string; startMs: number; lengthMs: number; excludeCueId?: string },
): Promise<string> {
  const lanes = await tx.select().from(lane).where(eq(lane.segmentId, ctx.segmentId)).orderBy(asc(lane.position));
  const typeRows = await tx
    .select({ laneId: cue.laneId, type: cue.type })
    .from(cue)
    .innerJoin(scene, eq(scene.id, cue.sceneId))
    .where(and(eq(scene.segmentId, ctx.segmentId)))
    .groupBy(cue.laneId, cue.type);
  const typesOf = new Map<string, Set<string>>();
  for (const r of typeRows) {
    if (!typesOf.has(r.laneId)) typesOf.set(r.laneId, new Set());
    typesOf.get(r.laneId)!.add(r.type);
  }
  const sameScene = await tx.select(cueColumns).from(cue).where(eq(cue.sceneId, spec.sceneId));
  const busy = (laneId: string) =>
    sameScene.some(
      (c) =>
        c.laneId === laneId &&
        c.lyrics === !!spec.lyrics &&
        c.id !== spec.excludeCueId &&
        c.startMs < spec.startMs + spec.lengthMs &&
        spec.startMs < c.startMs + c.lengthMs,
    );

  let found: string | undefined;
  if (spec.type === 'speech' && spec.characterId) {
    found = lanes.find((l) => l.characterId === spec.characterId)?.id;
  } else {
    const kindLanes = lanes.filter((l) => l.characterId === null && (typesOf.get(l.id)?.has(spec.type) ?? false));
    found = kindLanes.find((l) => !busy(l.id))?.id;
    if (spec.type === 'speech') found = kindLanes[0]?.id; // one plain Speech lane; overlap is resolved by position
  }
  if (found) return found;

  let title = LANE_TITLES[spec.type];
  let colour = LANE_COLOURS[spec.type];
  if (spec.type === 'speech' && spec.characterId) {
    const ch = await characterIn(tx, ctx.projectId, spec.characterId);
    title = ch.name;
    colour = ch.defaultColour;
  } else if (spec.type !== 'speech') {
    const used = new Set(lanes.map((l) => l.title));
    let n = 1;
    while (used.has(n === 1 ? title : `${title} ${n}`)) n += 1;
    title = n === 1 ? title : `${title} ${n}`;
  }
  const [{ maxPosition }] = (await tx
    .select({ maxPosition: max(lane.position) })
    .from(lane)
    .where(eq(lane.segmentId, ctx.segmentId))) as [{ maxPosition: number | null }];
  const now = new Date();
  const id = newUlid();
  await tx.insert(lane).values({
    id,
    segmentId: ctx.segmentId,
    characterId: spec.type === 'speech' ? spec.characterId : null,
    position: (maxPosition ?? 0) + 1,
    title,
    colour,
    auto: true,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

/** Deletes the automatic lanes of a segment that no cue uses any more, and closes the gaps in the order. */
export async function pruneLanes(tx: Tx, segmentId: string): Promise<void> {
  const lanes = await tx.select().from(lane).where(eq(lane.segmentId, segmentId)).orderBy(asc(lane.position));
  const used = await tx
    .selectDistinct({ laneId: cue.laneId })
    .from(cue)
    .where(inArray(cue.laneId, lanes.length ? lanes.map((l) => l.id) : ['']));
  const usedIds = new Set(used.map((u) => u.laneId));
  const doomed = lanes.filter((l) => l.auto && !usedIds.has(l.id));
  if (doomed.length === 0) return;
  await tx.delete(lane).where(inArray(lane.id, doomed.map((l) => l.id)));
  const keep = lanes.filter((l) => !doomed.includes(l));
  // Renumber 1..n in two passes so the unique index never sees a duplicate.
  for (const [i, l] of keep.entries()) {
    if (l.position !== i + 1) await tx.update(lane).set({ position: PARKED - 1 - i }).where(eq(lane.id, l.id));
  }
  for (const [i, l] of keep.entries()) {
    if (l.position !== i + 1) await tx.update(lane).set({ position: i + 1 }).where(eq(lane.id, l.id));
  }
}

// ---- ripple -----------------------------------------------------------------------

async function applyRipple(
  tx: Tx,
  sceneId: string,
  oldEndMs: number,
  delta: number,
  excludeIds: string[],
  dropIds: string[] = [],
): Promise<void> {
  const cues = (await sceneCues(tx, sceneId)).filter((c) => !dropIds.includes(c.id));
  // Lyrics go with their song, or stay with it. Without one they move like any cue, in a row of their own.
  const songs = songsOf(cues);
  const moved = ripple(cues.filter((c) => !songs.has(c.id)).map((c): RippleCue => ({ ...c, laneId: c.lyrics ? `${c.laneId}/lyrics` : c.laneId })), oldEndMs, delta, excludeIds);
  await carryLyrics(tx, cues, new Map([...moved].map(([id, startMs]) => [id, startMs - cues.find((c) => c.id === id)!.startMs])));
  for (const [id, startMs] of moved) await tx.update(cue).set({ startMs, updatedAt: new Date() }).where(eq(cue.id, id));
}

/** Moves the lyrics of the songs that moved. `cues`: as they were before; `moved`: how far each cue moved. */
async function carryLyrics(tx: Tx, cues: readonly CueRow[], moved: ReadonlyMap<string, number>): Promise<void> {
  for (const [id, by] of lyricsAlong(cues, moved)) await tx.update(cue).set({ startMs: cues.find((c) => c.id === id)!.startMs + by, updatedAt: new Date() }).where(eq(cue.id, id));
}

/** After lyrics were placed or changed: the ones after them in their row that are in the way move on, and nothing else does. */
async function pushLyrics(tx: Tx, cueId: string): Promise<void> {
  const c = await cueRow(tx, cueId);
  let edge = c.startMs + c.lengthMs;
  for (const o of (await sceneCues(tx, c.sceneId)).filter((x) => x.id !== c.id && sameRow(x, c) && x.startMs >= c.startMs)) {
    if (o.startMs >= edge) break;
    checkSpan(edge, o.lengthMs);
    await tx.update(cue).set({ startMs: edge, updatedAt: new Date() }).where(eq(cue.id, o.id));
    edge += o.lengthMs;
  }
}

/** A song without audio, whose length nobody set, lasts as long as its lyrics; what comes after it follows. */
async function fitSong(tx: Tx, sceneId: string, songId: string | undefined): Promise<void> {
  if (!songId) return;
  for (;;) { // a longer song may reach the next lyrics
    const cues = await sceneCues(tx, sceneId), song = cues.find((c) => c.id === songId);
    if (!song || !isSong(song) || song.clipId || !song.lengthAuto) return;
    const songs = songsOf(cues);
    const lengthMs = cues.filter((c) => songs.get(c.id) === songId).reduce((m, c) => Math.max(m, c.startMs + c.lengthMs - song.startMs), MIN_CUE_MS);
    if (lengthMs === song.lengthMs) return;
    checkSpan(song.startMs, lengthMs);
    // While the lyrics are still under the old length, so that they are known as the song's.
    await applyRipple(tx, sceneId, song.startMs + song.lengthMs, lengthMs - song.lengthMs, [songId]);
    await tx.update(cue).set({ lengthMs, updatedAt: new Date() }).where(eq(cue.id, songId));
    if (lengthMs < song.lengthMs) return;
  }
}
const songIdOf = async (tx: Tx, c: CueRow): Promise<string | undefined> => songsOf(await sceneCues(tx, c.sceneId)).get(c.id);

/** Pushes a start past any cue in the same row of the lane that overlaps it (the lane rule wins). */
async function clearLaneConflicts(tx: Tx, c: { id: string; lyrics: boolean; sceneId: string; laneId: string; startMs: number; lengthMs: number }): Promise<number> {
  let start = c.startMs;
  for (let i = 0; i < 1000; i++) {
    const others = await tx
      .select({ startMs: cue.startMs, lengthMs: cue.lengthMs })
      .from(cue)
      .where(and(eq(cue.sceneId, c.sceneId), eq(cue.laneId, c.laneId), eq(cue.lyrics, c.lyrics), ne(cue.id, c.id)));
    const clash = others.find((o) => o.startMs < start + c.lengthMs && start < o.startMs + o.lengthMs);
    if (!clash) return start;
    start = clash.startMs + clash.lengthMs;
  }
  return start;
}

function checkSpan(startMs: number, lengthMs: number): void {
  if (startMs + lengthMs > MAX_SCENE_MS) {
    throw new HttpError(400, 'scene_too_long', 'A scene holds at most 99 minutes.');
  }
}

// ---- cues -------------------------------------------------------------------------

/**
 * Where a cue inserted (or dropped) after another one starts, in script order (`cues` sorted by start, lane, id):
 * where that cue ends, unless the next cue starts earlier (a long music bed under later cues, say); then where the
 * next cue starts, so the new cue sits between the two and the ripple moves the next one on. Also returns the cues up
 * to and including `after`, which must not move. After a song, or the last of its lyrics, means after both.
 */
export function insertionPoint(cues: readonly CueRow[], after: CueRow | undefined): { startMs: number; keep: string[] } {
  if (!after) return { startMs: 0, keep: [] };
  const i = cues.findIndex((c) => c.id === after.id);
  const songs = songsOf(cues), songId = isSong(after) ? after.id : songs.get(after.id);
  const ofSong = songId ? cues.filter((c) => c.id === songId || songs.get(c.id) === songId) : [];
  const next = cues.slice(i + 1).find((c) => !songs.has(c.id));
  const between = after.lyrics && ofSong.some((c) => cues.indexOf(c) > i);
  const end = between ? after.startMs + after.lengthMs : ofSong.reduce((m, c) => Math.max(m, c.startMs + c.lengthMs), after.startMs + after.lengthMs);
  const startMs = next && next.startMs < end ? Math.max(after.startMs, next.startMs) : end;
  return { startMs, keep: cues.slice(0, i + 1).map((c) => c.id) };
}

export interface NewCue {
  /** The id the browser gave it (an edit made offline). */
  id?: string;
  afterCueId?: string | null;
  type?: CueType;
  /** Of a music cue: the words of a song. */
  lyrics?: boolean;
  characterId?: string | null;
  text?: string;
}

/** Lyrics have no audio for now: nothing is recorded, uploaded, chosen or generated for them. */
export function refuseLyrics(c: { lyrics: boolean }): void {
  if (c.lyrics) throw new HttpError(400, 'lyrics_no_audio', 'Lyrics have no audio for now.');
}

/** Inserts a cue after another one (or first in the scene), rippling the later cues by its length. */
export async function insertCue(tx: Tx, sceneId: string, input: NewCue, userId: string): Promise<CueRow> {
  void userId;
  const seg = await sceneRow(tx, sceneId);
  const ctx = await segmentContext(tx, seg.segmentId);
  const cues = await sceneCues(tx, sceneId);

  let after: CueRow | undefined;
  if (input.afterCueId) {
    after = cues.find((c) => c.id === input.afterCueId);
    if (!after) throw new HttpError(400, 'invalid_after_cue');
  }

  // Type and character: given, else those of the previous cue, else the Narrator.
  let previous: CueRow | undefined = after;
  if (!previous && input.type === undefined) {
    if (cues[0]) previous = cues[0];
    else {
      const earlier = await tx
        .select({ id: scene.id })
        .from(scene)
        .where(and(eq(scene.segmentId, seg.segmentId)))
        .orderBy(desc(scene.position));
      for (const s of earlier) {
        if (s.id === sceneId) continue;
        const sc = await sceneCues(tx, s.id);
        if (sc.length && (await sceneRow(tx, s.id)).position < seg.position) {
          previous = sc[sc.length - 1];
          break;
        }
      }
    }
  }
  const type: CueType = input.type ?? previous?.type ?? 'speech';
  const lyrics = type === 'music' && (input.lyrics ?? (input.type === undefined && !!previous?.lyrics));
  let characterId: string | null;
  if (type !== 'speech') characterId = null;
  else if (input.characterId !== undefined) characterId = input.characterId;
  else if (previous) characterId = previous.type === 'speech' ? previous.characterId : null;
  else characterId = (await narratorOf(tx, ctx.projectId))?.id ?? null;
  if (characterId) await characterIn(tx, ctx.projectId, characterId);

  const text = input.text ?? '';
  const lengthMs = type === 'speech' ? estimateSpeechMs(text, ctx.language, ctx.speech) : MIN_CUE_MS;
  const id = input.id ?? newUlid();
  const now = new Date();
  // Lyrics after a song, or among its lyrics, go under it and move only lyrics.
  const spot = lyrics ? lyricsSpot(cues, after) : null;
  if (spot) {
    checkSpan(spot.startMs, lengthMs);
    await tx.insert(cue).values({ id, sceneId, laneId: spot.song.laneId, type, lyrics, characterId, startMs: spot.startMs, lengthMs, lengthAuto: true, textMd: text, createdAt: now, updatedAt: now });
    await pushLyrics(tx, id);
    await fitSong(tx, sceneId, spot.song.id);
    return cueRow(tx, id);
  }
  const { startMs: desired, keep } = insertionPoint(cues, after);
  checkSpan(desired, lengthMs);
  // Ripple first, so the lane is chosen with the later cues already out of the way.
  await applyRipple(tx, sceneId, desired, lengthMs, keep);
  const laneId = await laneFor(tx, ctx, { type, lyrics, characterId, sceneId, startMs: desired, lengthMs });
  const startMs = await clearLaneConflicts(tx, { id, lyrics, sceneId, laneId, startMs: desired, lengthMs });
  await tx.insert(cue).values({
    id,
    sceneId,
    laneId,
    type,
    lyrics,
    characterId,
    startMs,
    lengthMs,
    lengthAuto: true,
    textMd: text,
    createdAt: now,
    updatedAt: now,
  });
  return cueRow(tx, id);
}

export interface CuePatch {
  text?: string;
  type?: CueType;
  /** Of a music cue: the words of a song (its takes are kept, none chosen). */
  lyrics?: boolean;
  characterId?: string | null;
  lengthMs?: number;
  lengthAuto?: boolean; // true: re-estimate now (speech) and follow the text again
  muted?: boolean;
  /** Set by hand: a flag to review (raised only above a weaker one), or null to clear it (a weaker one waiting under it comes back). */
  review?: Review | null;
  /** With a flag set by hand: why (a comment), and who set it. */
  reviewComment?: string;
  reviewBy?: string;
  /** Clears the flag and everything known about it, solved or waiting. */
  reviewClear?: boolean;
}

export async function updateCue(tx: Tx, cueId: string, patch: CuePatch): Promise<CueRow> {
  const current = await cueRow(tx, cueId);
  const seg = await sceneRow(tx, current.sceneId);
  const ctx = await segmentContext(tx, seg.segmentId);

  const type: CueType = patch.type ?? current.type;
  const lyrics = type === 'music' && (patch.lyrics ?? current.lyrics);
  let characterId = patch.characterId !== undefined ? patch.characterId : current.characterId;
  if (type !== 'speech') characterId = null;
  else if (patch.type && patch.type !== current.type && patch.characterId === undefined) {
    characterId = (await narratorOf(tx, ctx.projectId))?.id ?? null; // a cue that becomes speech is the Narrator's until chosen
  }
  if (characterId) await characterIn(tx, ctx.projectId, characterId);
  const text = patch.text ?? current.textMd;

  let lengthMs = current.lengthMs;
  let lengthAuto = current.lengthAuto;
  if (patch.lengthMs !== undefined) {
    lengthMs = patch.lengthMs;
    lengthAuto = false;
  } else if (patch.lengthAuto === true) {
    lengthAuto = true;
    lengthMs = type === 'speech' ? estimateSpeechMs(text, ctx.language, ctx.speech) : MIN_CUE_MS;
  } else if (patch.lengthAuto === false) {
    lengthAuto = false;
  } else if (lengthAuto && type === 'speech' && (patch.text !== undefined || patch.type !== undefined)) {
    lengthMs = estimateSpeechMs(text, ctx.language, ctx.speech);
  } else if (lengthAuto && type !== 'speech' && patch.type !== undefined) {
    lengthMs = MIN_CUE_MS; // sfx and music follow their clip; with none they start at the minimum
  } else if (lengthAuto && lyrics && !current.lyrics) lengthMs = MIN_CUE_MS; // no longer the length of its audio

  // A cue that becomes lyrics goes under the song before it in the script, when there is one.
  const wasUnder = current.lyrics ? await songIdOf(tx, current) : undefined;
  let startMs = current.startMs, under: string | undefined = lyrics ? wasUnder : undefined;
  let underLane: string | undefined;
  if (lyrics && !current.lyrics) {
    const all = await sceneCues(tx, current.sceneId), at = all.findIndex((c) => c.id === cueId);
    if (lyricsSpot(all.filter((c) => c.id !== cueId), all[at - 1])) {
      await applyRipple(tx, current.sceneId, current.startMs + current.lengthMs, -current.lengthMs, [], [cueId]);
      const rest = (await sceneCues(tx, current.sceneId)).filter((c) => c.id !== cueId);
      const spot = lyricsSpot(rest, rest.find((c) => c.id === all[at - 1]!.id));
      if (spot) { startMs = spot.startMs; under = spot.song.id; underLane = spot.song.laneId; }
    }
  }

  checkSpan(startMs, lengthMs);
  let laneId = underLane ?? current.laneId;
  if (!underLane && (type !== current.type || characterId !== current.characterId || lyrics !== current.lyrics)) {
    laneId = await laneFor(tx, ctx, {
      type,
      lyrics,
      characterId,
      sceneId: current.sceneId,
      startMs,
      lengthMs,
      excludeCueId: cueId,
    });
    // Lyrics stood below other cues; as another kind of cue they need a place of their own.
    if (current.lyrics && !lyrics) startMs = await clearLaneConflicts(tx, { id: cueId, lyrics, sceneId: current.sceneId, laneId, startMs, lengthMs });
  }
  const delta = lengthMs - current.lengthMs;
  await tx
    .update(cue)
    .set({ type, lyrics, ...(lyrics ? { clipId: null } : {}), characterId, laneId, startMs, lengthMs, lengthAuto, muted: patch.muted ?? current.muted, textMd: text, updatedAt: new Date() })
    .where(eq(cue.id, cueId));
  if (patch.reviewClear) await tx.update(cue).set({ review: null, reviewInfo: null }).where(eq(cue.id, cueId));
  else if (patch.review === null) await clearReview(tx, cueId);
  else if (patch.review) await raiseReview(tx, cueId, patch.review, { byHand: true, ...(patch.reviewComment ? { comment: patch.reviewComment } : {}), ...(patch.reviewBy ? { by: patch.reviewBy } : {}) });
  // New text makes the chosen take doubtful: audio, under a stronger flag if there is one.
  if (patch.text !== undefined && patch.text !== current.textMd && current.clipId && !lyrics) await raiseReview(tx, cueId, 'audio', { why: 'text' });
  if (under) await pushLyrics(tx, cueId);
  else if (delta !== 0 && !wasUnder) await applyRipple(tx, current.sceneId, current.startMs + current.lengthMs, delta, [cueId]);
  await fitSong(tx, current.sceneId, under);
  if (wasUnder !== under) await fitSong(tx, current.sceneId, wasUnder);
  if (laneId !== current.laneId) await pruneLanes(tx, seg.segmentId);
  return cueRow(tx, cueId);
}

export interface CuePlace {
  startMs?: number;
  lengthMs?: number;
  /** For a new length: `ripple` moves the later cues by the change, `trim` cuts the cue where the next one on its lane begins. */
  mode?: 'ripple' | 'trim';
  /** With `ripple`: only the later cues of these lanes move (all lanes when left out). If the cue's own lane is not among them, the cue is also cut where the next one on it begins. */
  laneIds?: string[];
  /** For a new start: cues of the lane that the moved cue runs into (to its right) are pushed ahead of it instead of refusing the move. */
  push?: boolean;
  /** The moment of the scene, inside the cue, where the cue now begins: what comes before is cut off, and its end and the audio after it stay where they are. */
  trimStartMs?: number;
}

/**
 * The timeline's move and resize. A move changes the cue's start; it is refused when it would overlap a cue on the
 * same lane, except with `push`, where the cues of the lane to its right that are in the way are pushed ahead of it
 * (a chain of back-to-back cues moves right as one). A resize keeps the start: in ripple mode the later cues move by
 * the change (as with a length typed in the writing panel), in trim mode nothing else moves and the length stops where
 * the next cue of the lane begins; the chosen clip's piece of audio then follows the new length (see fitClipToCue).
 * A hand-set length turns length auto off.
 */
/**
 * Moves several cues of a scene by the same amount of time (a selection dragged on the timeline). Nothing is pushed: the cues
 * keep their places relative to each other, and the move is refused if one of them would run into a cue that stays.
 */
export async function shiftCues(tx: Tx, cueIds: string[], deltaMs: number): Promise<void> {
  const first = await cueRow(tx, cueIds[0]!);
  const all = await sceneCues(tx, first.sceneId);
  const ids = new Set(cueIds);
  // The lyrics of the songs among them go along.
  if (cueIds.every((id) => all.some((c) => c.id === id))) for (const id of lyricsAlong(all, new Map(cueIds.map((c) => [c, 1]))).keys()) ids.add(id);
  const moving = all.filter((c) => ids.has(c.id));
  if (moving.length !== ids.size) throw new HttpError(400, 'invalid_cues', 'The cues are not all in the same scene.');
  for (const c of moving) {
    const start = c.startMs + deltaMs;
    if (start < 0) throw new HttpError(409, 'before_start', 'A cue would start before the scene.');
    checkSpan(start, c.lengthMs);
    for (const o of all) {
      if (ids.has(o.id) || !sameRow(o, c)) continue;
      if (o.startMs < start + c.lengthMs && start < o.startMs + o.lengthMs) throw new HttpError(409, 'lane_overlap', 'Another cue on this lane is in the way.');
    }
  }
  const now = new Date();
  for (const c of moving) await tx.update(cue).set({ startMs: c.startMs + deltaMs, updatedAt: now }).where(eq(cue.id, c.id));
}

export async function placeCue(tx: Tx, cueId: string, place: CuePlace): Promise<CueRow> {
  let current = await cueRow(tx, cueId);
  const was = current, all = await sceneCues(tx, current.sceneId), under = songsOf(all).get(cueId);
  const siblings = all.filter((c) => c.id !== cueId && sameRow(c, was));

  if (place.startMs !== undefined && place.startMs !== current.startMs) {
    const startMs = Math.max(0, place.startMs);
    checkSpan(startMs, current.lengthMs);
    const endMs = startMs + current.lengthMs;
    // Cues of the lane that begin before this one's old start are never pushed: running into them is refused.
    if (siblings.some((o) => o.startMs < current.startMs && o.startMs + o.lengthMs > startMs)) {
      throw new HttpError(409, 'lane_overlap', 'Another cue on this lane is in the way.');
    }
    const ahead = siblings.filter((o) => o.startMs >= current.startMs).sort((a, b) => a.startMs - b.startMs);
    if (!place.push) {
      if (ahead.some((o) => o.startMs < endMs && startMs < o.startMs + o.lengthMs)) {
        throw new HttpError(409, 'lane_overlap', 'Another cue on this lane is in the way.');
      }
    }
    const moved = new Map([[cueId, startMs - current.startMs]]);
    if (place.push) {
      // A chain of cues (a narrator speaking paragraph after paragraph): each cue in the way is pushed to where the one before it ends.
      let edge = endMs;
      for (const o of ahead) {
        if (o.startMs >= edge) break; // a gap: the cues after this one are already clear
        checkSpan(edge, o.lengthMs);
        await tx.update(cue).set({ startMs: edge, updatedAt: new Date() }).where(eq(cue.id, o.id));
        moved.set(o.id, edge - o.startMs);
        edge += o.lengthMs;
      }
    }
    await carryLyrics(tx, all, moved);
    await tx.update(cue).set({ startMs, updatedAt: new Date() }).where(eq(cue.id, cueId));
    current = await cueRow(tx, cueId);
  }

  if (place.trimStartMs !== undefined) {
    const atMs = place.trimStartMs - current.startMs, lengthMs = current.lengthMs - atMs;
    if (atMs < MIN_CUT_MS || lengthMs < MIN_CUT_MS) throw new HttpError(400, 'cut_outside', 'Put the cut inside the cue, not at its edge.');
    await tx.update(cue).set({ startMs: place.trimStartMs, lengthMs, lengthAuto: false, updatedAt: new Date() }).where(eq(cue.id, cueId));
    // The chosen take alone is cut, as when the cue's end is trimmed. A take that loops keeps its piece and begins with the cue.
    const k = current.clipId ? (await tx.select().from(clip).where(eq(clip.id, current.clipId)).limit(1))[0] : undefined;
    if (k && k.loops === 0) {
      const { second } = cutClip(k, atMs);
      if (!second) throw new HttpError(400, 'cut_outside', 'The audio ends before that point.');
      const rest = k.lengthMs - atMs, fadeInMs = Math.min(k.fadeInMs, Math.floor(rest / 2));
      await tx.update(clip).set({ ...second, fadeInMs, fadeOutMs: Math.min(k.fadeOutMs, rest - fadeInMs) }).where(eq(clip.id, k.id));
    }
    current = await cueRow(tx, cueId);
  }

  if (place.lengthMs !== undefined && place.lengthMs !== current.lengthMs) {
    let lengthMs = Math.max(100, place.lengthMs);
    const stays = place.mode !== 'trim' && place.laneIds ? all.filter((c) => !place.laneIds!.includes(c.laneId)).map((c) => c.id) : [];
    if (place.mode === 'trim' || (place.laneIds && !place.laneIds.includes(current.laneId))) {
      const next = siblings.filter((o) => o.startMs >= current.startMs + 1).sort((a, b) => a.startMs - b.startMs)[0];
      if (next) lengthMs = Math.min(lengthMs, Math.max(100, next.startMs - current.startMs));
    }
    checkSpan(current.startMs, lengthMs);
    const delta = lengthMs - current.lengthMs;
    await tx.update(cue).set({ lengthMs, lengthAuto: false, updatedAt: new Date() }).where(eq(cue.id, cueId));
    if (place.mode !== 'trim' && under) await pushLyrics(tx, cueId);
    else if (place.mode !== 'trim' && delta !== 0) await applyRipple(tx, current.sceneId, current.startMs + current.lengthMs, delta, [cueId, ...stays]);
    await fitClipToCue(tx, current, lengthMs);
  }
  if (was.lyrics) {
    const now = await songIdOf(tx, current);
    await fitSong(tx, was.sceneId, under);
    if (now !== under) await fitSong(tx, was.sceneId, now);
  }
  return cueRow(tx, cueId);
}

/**
 * After the timeline stretches or shrinks a cue, the chosen clip's piece of audio follows the cue's new length:
 * it keeps its start in the file and ends where the cue ends, or where the file ends if that comes first (the cue
 * is then silent after the audio). A clip that loops keeps its piece, because the author shaped it to repeat.
 */
async function fitClipToCue(tx: Tx, current: CueRow, cueLengthMs: number): Promise<void> {
  if (!current.clipId) return;
  const row = (await tx.select().from(clip).where(eq(clip.id, current.clipId)).limit(1))[0];
  if (!row || row.loops !== 0) return;
  const { projectId } = await cueProject(tx, current.id);
  let duration: number;
  try { duration = await audioDuration(tx, projectId, row.assetId); } catch { return; } // audio not ready: leave the clip alone
  const lengthMs = Math.min(cueLengthMs, duration - row.offsetMs);
  if (lengthMs < MIN_CLIP_MS || lengthMs === row.lengthMs) return;
  // A shorter piece squeezes its fades (as when the piece is trimmed by hand).
  const fadeInMs = Math.min(row.fadeInMs, Math.floor(lengthMs / 2));
  const fadeOutMs = Math.min(row.fadeOutMs, lengthMs - fadeInMs);
  await tx.update(clip).set({ lengthMs, fadeInMs, fadeOutMs }).where(eq(clip.id, row.id));
}

export async function deleteCue(tx: Tx, cueId: string): Promise<void> {
  const current = await cueRow(tx, cueId);
  const seg = await sceneRow(tx, current.sceneId);
  const under = await songIdOf(tx, current);
  await tx.delete(cue).where(eq(cue.id, cueId));
  if (under) await fitSong(tx, current.sceneId, under);
  else await applyRipple(tx, current.sceneId, current.startMs + current.lengthMs, -current.lengthMs, []);
  await pruneLanes(tx, seg.segmentId);
}

/** Moves a cue (drag and drop): placed after another cue of any scene of the same segment, or first in a scene. */
export async function moveCue(tx: Tx, cueId: string, targetSceneId: string, afterCueId: string | null): Promise<CueRow> {
  const current = await cueRow(tx, cueId);
  const fromSeg = await sceneRow(tx, current.sceneId);
  const toSeg = await sceneRow(tx, targetSceneId);
  if (fromSeg.segmentId !== toSeg.segmentId) throw new HttpError(400, 'different_segment');
  if (afterCueId === cueId) throw new HttpError(400, 'invalid_after_cue');

  const here = await sceneCues(tx, current.sceneId), songs = songsOf(here), under = songs.get(cueId);
  const own = here.filter((c) => songs.get(c.id) === cueId); // a song takes its lyrics along
  if (own.some((c) => c.id === afterCueId)) return current;
  const along = [cueId, ...own.map((c) => c.id)];
  // Take the cue out: the later cues close the gap (lyrics leave none).
  if (!under) await applyRipple(tx, current.sceneId, current.startMs + current.lengthMs, -current.lengthMs, [], along);
  // Park it so it does not take part while the target is arranged.
  const cues = (await sceneCues(tx, targetSceneId)).filter((c) => !along.includes(c.id));
  let after: CueRow | undefined;
  if (afterCueId) {
    after = cues.find((c) => c.id === afterCueId);
    if (!after) throw new HttpError(400, 'invalid_after_cue');
  }
  const spot = current.lyrics ? lyricsSpot(cues, after) : null;
  if (spot) {
    checkSpan(spot.startMs, current.lengthMs);
    await tx.update(cue).set({ sceneId: targetSceneId, laneId: spot.song.laneId, startMs: spot.startMs, updatedAt: new Date() }).where(eq(cue.id, cueId));
    await pushLyrics(tx, cueId);
    await fitSong(tx, targetSceneId, spot.song.id);
    if (under !== spot.song.id) await fitSong(tx, current.sceneId, under);
    if (spot.song.laneId !== current.laneId) await pruneLanes(tx, toSeg.segmentId);
    return cueRow(tx, cueId);
  }
  const { startMs: desired, keep } = insertionPoint(cues, after);
  checkSpan(desired, current.lengthMs);
  await tx.update(cue).set({ sceneId: targetSceneId, startMs: MAX_SCENE_MS * 2 }).where(inArray(cue.id, along));
  await applyRipple(tx, targetSceneId, desired, current.lengthMs, [...along, ...keep]);
  const startMs = await clearLaneConflicts(tx, {
    id: cueId,
    lyrics: current.lyrics,
    sceneId: targetSceneId,
    laneId: current.laneId,
    startMs: desired,
    lengthMs: current.lengthMs,
  });
  await tx.update(cue).set({ startMs, updatedAt: new Date() }).where(eq(cue.id, cueId));
  for (const l of own) await tx.update(cue).set({ startMs: startMs + l.startMs - current.startMs, updatedAt: new Date() }).where(eq(cue.id, l.id));
  if (under) await fitSong(tx, current.sceneId, under);
  return cueRow(tx, cueId);
}

// ---- scenes ---------------------------------------------------------------------

export async function newScene(tx: Tx, segmentId: string, atPosition?: number, label: string | null = null, givenId?: string): Promise<string> {
  const existing = await tx.select({ id: scene.id }).from(scene).where(eq(scene.segmentId, segmentId));
  if (existing.length >= MAX_SCENES) throw new HttpError(400, 'too_many_scenes', 'A segment holds at most 99 scenes.');
  const position = atPosition ?? existing.length + 1;
  await openGap(tx, 'scene', segmentId, position);
  const id = givenId ?? newUlid();
  const now = new Date();
  // A new scene is titled "Scene " + its number; the author can change or clear the title.
  await tx.insert(scene).values({ id, segmentId, position, label: label ?? `Scene ${position}`, createdAt: now, updatedAt: now });
  return id;
}

/** Splits a scene before a cue: that cue and the ones after it move to a new scene right after. */
export async function splitScene(tx: Tx, sceneId: string, beforeCueId: string, givenId?: string): Promise<string> {
  const seg = await sceneRow(tx, sceneId);
  const cues = await sceneCues(tx, sceneId);
  const index = cues.findIndex((c) => c.id === beforeCueId);
  if (index < 0) throw new HttpError(400, 'invalid_cue');
  const moving = cues.slice(index);
  const base = moving[0]!.startMs;
  const id = await newScene(tx, seg.segmentId, seg.position + 1, null, givenId);
  for (const c of moving) {
    await tx.update(cue).set({ sceneId: id, startMs: c.startMs - base, updatedAt: new Date() }).where(eq(cue.id, c.id));
  }
  return id;
}

export async function sceneLength(tx: Tx, sceneId: string): Promise<number> {
  const cues = await sceneCues(tx, sceneId);
  return cues.reduce((m, c) => Math.max(m, c.startMs + c.lengthMs), 0);
}

/** Merges a scene into the one before it; its cues keep their order after the previous scene's cues. */
export async function mergeWithPrevious(tx: Tx, sceneId: string): Promise<void> {
  const seg = await sceneRow(tx, sceneId);
  if (seg.position <= 1) throw new HttpError(400, 'no_previous_scene');
  const prev = (
    await tx
      .select()
      .from(scene)
      .where(and(eq(scene.segmentId, seg.segmentId), eq(scene.position, seg.position - 1)))
      .limit(1)
  )[0];
  if (!prev) throw new HttpError(400, 'no_previous_scene');
  const offset = await sceneLength(tx, prev.id);
  const cues = await sceneCues(tx, sceneId);
  if (cues.length) checkSpan(offset, (await sceneLength(tx, sceneId)));
  for (const c of cues) {
    await tx.update(cue).set({ sceneId: prev.id, startMs: c.startMs + offset, updatedAt: new Date() }).where(eq(cue.id, c.id));
  }
  await tx.delete(scene).where(eq(scene.id, sceneId));
  await closeGap(tx, 'scene', seg.segmentId, seg.position);
}

export async function deleteScene(tx: Tx, sceneId: string): Promise<void> {
  const seg = await sceneRow(tx, sceneId);
  const count = await tx.select({ id: scene.id }).from(scene).where(eq(scene.segmentId, seg.segmentId));
  if (count.length <= 1) throw new HttpError(400, 'last_scene', 'A segment needs at least one scene.');
  await tx.delete(scene).where(eq(scene.id, sceneId));
  await closeGap(tx, 'scene', seg.segmentId, seg.position);
  await pruneLanes(tx, seg.segmentId);
}

/** A new segment always has one scene. */
/** `ids`: the ids the browser gave the segment and its first scene (an edit made offline). */
export async function createSegment(tx: Tx, chapterId: string, title: string, position: number, ids: { id?: string; sceneId?: string } = {}): Promise<string> {
  await openGap(tx, 'segment', chapterId, position);
  const id = ids.id ?? newUlid();
  const now = new Date();
  await tx.insert(segment).values({ id, chapterId, position, title, createdAt: now, updatedAt: now });
  await newScene(tx, id, undefined, null, ids.sceneId);
  return id;
}

// ---- clips: audio pieces assigned to a cue (Bible, section 5, Cue length and clip playback) ----------

export const DEFAULT_FADE_MS = 100;
export const MIN_CLIP_MS = 100;
const CLIP_ORIGINS = ['human-recorded', 'generated', 'voice-converted', 'uploaded'] as const;
export type ClipOrigin = (typeof CLIP_ORIGINS)[number];

export interface ClipView {
  id: string;
  cueId: string;
  number: number;
  assetId: string;
  name: string;
  /** The file's place in the project's library (its path there, file name included). */
  path: string;
  offsetMs: number;
  lengthMs: number;
  gainDb: number;
  fadeInMs: number;
  fadeOutMs: number;
  loops: number;
  speed: number;
  pitchCents: number;
  volumePoints: VolumePoint[] | null;
  speedPoints: VolumePoint[] | null;
  pitchPoints: VolumePoint[] | null;
  origin: ClipOrigin;
  /** When the take was added to the cue. */
  createdAt: string;
  /** The level was set automatically from the lane (auto), or set so but held back by the limits (limited); null otherwise. */
  levelAuto: 'auto' | 'limited' | null;
  /** Editions: a take picked from an earlier edition; its file belongs to that edition. */
  pointer?: boolean;
  assetDurationMs: number | null;
  status: 'pending' | 'processing' | 'ready' | 'failed';
  hasPeaks: boolean;
  /** The MP3 playback copy exists (the player asks for it); otherwise the file itself plays. */
  light: boolean;
  /** The audio file behind the clip is missing on the server (the library flags it); the script shows the cue's audio icon in red. */
  fileMissing: boolean;
}

/** The clips of some cues, with what the timeline needs of their audio (never the peaks themselves). */
export async function clipsOfCues(q: Q, cueIds: string[]): Promise<Map<string, ClipView[]>> {
  const out = new Map<string, ClipView[]>();
  if (cueIds.length === 0) return out;
  const rows = await q
    .select({
      id: clip.id,
      cueId: clip.cueId,
      number: clip.number,
      assetId: clip.assetId,
      path: asset.path,
      mediaInfo: asset.mediaInfo,
      lightweightPath: asset.lightweightPath,
      sizeLightweight: asset.sizeLightweight,
      status: asset.status,
      fileState: asset.fileState,
      offsetMs: clip.offsetMs,
      lengthMs: clip.lengthMs,
      gainDb: clip.gainDb,
      fadeInMs: clip.fadeInMs,
      fadeOutMs: clip.fadeOutMs,
      loops: clip.loops,
      speed: clip.speed,
      pitchCents: clip.pitchCents,
      volumePoints: clip.volumePoints,
      speedPoints: clip.speedPoints,
      pitchPoints: clip.pitchPoints,
      origin: clip.origin,
      createdAt: clip.createdAt,
      levelAuto: clip.levelAuto,
      sourceClipId: clip.sourceClipId,
      peaks: assetPeaks.assetId,
    })
    .from(clip)
    .innerJoin(asset, eq(asset.id, clip.assetId))
    .leftJoin(assetPeaks, eq(assetPeaks.assetId, clip.assetId))
    .where(inArray(clip.cueId, cueIds))
    .orderBy(asc(clip.cueId), asc(clip.number));
  for (const r of rows) {
    const dur = (r.mediaInfo as { durationMs?: unknown } | null)?.durationMs;
    const view: ClipView = {
      id: r.id,
      cueId: r.cueId,
      number: r.number,
      assetId: r.assetId,
      name: basename(r.path),
      path: r.path,
      offsetMs: r.offsetMs,
      lengthMs: r.lengthMs,
      gainDb: Number(r.gainDb),
      fadeInMs: r.fadeInMs,
      fadeOutMs: r.fadeOutMs,
      loops: r.loops,
      speed: Number(r.speed),
      pitchCents: r.pitchCents,
      volumePoints: pointsOf(r.volumePoints),
      speedPoints: pointsOf(r.speedPoints),
      pitchPoints: pointsOf(r.pitchPoints),
      origin: r.origin,
      createdAt: r.createdAt.toISOString(),
      levelAuto: r.levelAuto ?? null,
      assetDurationMs: typeof dur === 'number' ? dur : null,
      status: r.status,
      hasPeaks: r.peaks !== null,
      light: r.lightweightPath !== null && r.sizeLightweight !== null,
      fileMissing: r.fileState === 'missing',
      pointer: r.sourceClipId !== null,
    };
    (out.get(r.cueId) ?? out.set(r.cueId, []).get(r.cueId)!).push(view);
  }
  return out;
}

async function audioDuration(tx: Tx, projectId: string, assetId: string): Promise<number> {
  const row = (await tx.select().from(asset).where(and(eq(asset.id, assetId), eq(asset.projectId, projectId))).limit(1))[0];
  if (!row) throw new HttpError(400, 'invalid_asset');
  if (row.mediaKind !== 'audio') throw new HttpError(400, 'not_audio', 'That file is not audio.');
  if (row.status === 'failed') throw new HttpError(409, 'asset_failed', 'That audio file could not be processed.');
  const dur = (row.mediaInfo as { durationMs?: unknown } | null)?.durationMs;
  if (typeof dur !== 'number' || dur <= 0) throw new HttpError(409, 'asset_not_ready');
  return dur;
}

/** The stored envelope as a list (some drivers hand a JSON column back as text); null when there is none or it is unusable. */
function pointsOf(v: unknown): VolumePoint[] | null {
  let x = v;
  if (typeof x === 'string') { try { x = JSON.parse(x); } catch { return null; } }
  return Array.isArray(x) && x.length > 0 ? (x as VolumePoint[]) : null;
}

function checkPiece(offsetMs: number, lengthMs: number, durationMs: number, speed = 1, speedPoints: VolumePoint[] | null = null): void {
  if (lengthMs < MIN_CLIP_MS) throw badRequest('invalid_lengthMs');
  // lengthMs is the playing time; at another speed the piece of the file is longer or shorter (2 ms of slack for the rounding)
  const used = speedPoints ? Math.round(sourceAt(speed, speedPoints, lengthMs)) : Math.round(lengthMs * speed); // a speed envelope changes how much of the file is read
  if (speed === 1 && !speedPoints ? offsetMs + lengthMs > durationMs : offsetMs + used > durationMs + 2) throw new HttpError(400, 'beyond_audio', 'The piece goes past the end of the audio file.');
  checkSpan(0, lengthMs);
}

/** A chosen clip sets the cue's length (audio cues are trim-only); speech stops following the text estimate. */
async function followClip(tx: Tx, current: CueRow, clipLengthMs: number): Promise<void> {
  checkSpan(current.startMs, clipLengthMs);
  const delta = clipLengthMs - current.lengthMs;
  await tx
    .update(cue)
    .set({ lengthMs: clipLengthMs, lengthAuto: current.type === 'speech' ? false : current.lengthAuto, updatedAt: new Date() })
    .where(eq(cue.id, current.id));
  if (delta !== 0) await applyRipple(tx, current.sceneId, current.startMs + current.lengthMs, delta, [current.id]);
}

async function cueProject(tx: Tx, cueId: string): Promise<{ current: CueRow; projectId: string; editionId: string | null; language: string; speech: LearnedSpeech }> {
  const current = await cueRow(tx, cueId);
  const seg = await sceneRow(tx, current.sceneId);
  const ctx = await segmentContext(tx, seg.segmentId);
  return { current, projectId: ctx.projectId, editionId: ctx.editionId, language: ctx.language, speech: ctx.speech };
}

export interface NewClip {
  assetId: string;
  offsetMs?: number;
  lengthMs?: number;
  /** The piece defaults to the cue's length (when the file allows) instead of the rest of the file. */
  keepCueLength?: boolean;
  choose?: boolean;
  origin?: ClipOrigin;
  /** The automatic level of a new take (see levels.ts); without it the take starts at 0 dB. */
  level?: { gainDb: number; levelAuto: 'auto' | 'limited' } | null;
  /** Who adds the take (recorded, uploaded, chose or generated it). */
  createdBy?: string | null;
}

export async function addClip(tx: Tx, cueId: string, input: NewClip): Promise<string> {
  const { current, projectId } = await cueProject(tx, cueId);
  refuseLyrics(current);
  const duration = await audioDuration(tx, projectId, input.assetId);
  const offsetMs = input.offsetMs ?? 0;
  if (offsetMs >= duration) throw new HttpError(400, 'beyond_audio', 'The piece starts past the end of the audio file.');
  const keep = input.keepCueLength ?? !current.lengthAuto;
  const available = duration - offsetMs;
  const lengthMs = input.lengthMs ?? (keep ? Math.min(current.lengthMs, available) : available);
  checkPiece(offsetMs, lengthMs, duration);
  const fade = Math.min(DEFAULT_FADE_MS, Math.floor(lengthMs / 2));
  const last = (await tx.select({ n: max(clip.number) }).from(clip).where(eq(clip.cueId, cueId)))[0]?.n ?? 0;
  const id = newUlid();
  await tx.insert(clip).values({
    id,
    cueId,
    assetId: input.assetId,
    number: Number(last) + 1,
    offsetMs,
    lengthMs,
    fadeInMs: fade,
    fadeOutMs: fade,
    origin: input.origin ?? 'human-recorded',
    createdByUserId: input.createdBy ?? null,
    ...(input.level ? { gainDb: input.level.gainDb.toFixed(2), levelAuto: input.level.levelAuto } : {}),
    createdAt: new Date(),
  });
  if (input.choose ?? true) {
    await tx.update(cue).set({ clipId: id, updatedAt: new Date() }).where(eq(cue.id, cueId));
    await followClip(tx, current, lengthMs);
    await settleAudio(tx, cueId);
  }
  return id;
}

export interface ClipPatch {
  offsetMs?: number;
  lengthMs?: number;
  gainDb?: number;
  fadeInMs?: number;
  fadeOutMs?: number;
  loops?: number;
  speed?: number; // keeps the piece of the file and changes the playing time (and with it the cue's length, like a trim)
  pitchCents?: number;
  volumePoints?: VolumePoint[] | null;
  speedPoints?: VolumePoint[] | null; // relative to the speed: a factor
  pitchPoints?: VolumePoint[] | null; // relative to the pitch: cents
}

/** The column update for one envelope: the new list if one was sent, otherwise the stored one with its times scaled when the speed changed. */
function envelopeUpdate<K extends 'volumePoints' | 'speedPoints' | 'pitchPoints'>(key: K, sent: VolumePoint[] | null | undefined, stored: unknown, oldSpeed: unknown, newSpeed: number | undefined): Partial<Record<K, VolumePoint[] | null>> {
  if (sent !== undefined) return { [key]: sent } as Partial<Record<K, VolumePoint[] | null>>;
  const list = pointsOf(stored);
  if (newSpeed === undefined || !list) return {};
  return { [key]: list.map(([ms, v]): VolumePoint => [Math.round((ms * Number(oldSpeed)) / newSpeed), v]) } as Partial<Record<K, VolumePoint[] | null>>;
}

export async function updateClip(tx: Tx, clipId: string, patch: ClipPatch): Promise<void> {
  const row = (await tx.select().from(clip).where(eq(clip.id, clipId)).limit(1))[0];
  if (!row) throw notFound();
  const { current, projectId } = await cueProject(tx, row.cueId);
  const duration = await audioDuration(tx, projectId, row.assetId);
  const offsetMs = patch.offsetMs ?? row.offsetMs;
  const speed = patch.speed ?? Number(row.speed);
  let lengthMs = patch.lengthMs ?? row.lengthMs;
  if (patch.speed !== undefined && patch.lengthMs === undefined) lengthMs = Math.max(MIN_CLIP_MS, Math.round((row.lengthMs * Number(row.speed)) / speed));
  const speedPoints = patch.speedPoints !== undefined ? patch.speedPoints : pointsOf(row.speedPoints);
  checkPiece(offsetMs, lengthMs, duration, speed, speedPoints);
  let fadeInMs = patch.fadeInMs ?? row.fadeInMs;
  let fadeOutMs = patch.fadeOutMs ?? row.fadeOutMs;
  if (patch.fadeInMs !== undefined || patch.fadeOutMs !== undefined) {
    if (fadeInMs + fadeOutMs > lengthMs) throw new HttpError(400, 'fades_too_long', 'The fades are longer than the piece.');
  } else if (fadeInMs + fadeOutMs > lengthMs) {
    // A shorter piece squeezes its fades instead of refusing the trim.
    fadeInMs = Math.min(fadeInMs, Math.floor(lengthMs / 2));
    fadeOutMs = Math.min(fadeOutMs, lengthMs - fadeInMs);
  }
  await tx
    .update(clip)
    .set({
      offsetMs,
      lengthMs,
      fadeInMs,
      fadeOutMs,
      ...(patch.gainDb !== undefined ? { gainDb: patch.gainDb.toFixed(2), levelAuto: null } : {}), // a level set by hand is no longer automatic
      ...(patch.loops !== undefined ? { loops: patch.loops } : {}),
      ...(patch.speed !== undefined ? { speed: patch.speed.toFixed(2) } : {}),
      ...(patch.pitchCents !== undefined ? { pitchCents: patch.pitchCents } : {}),
      // A new speed moves the envelopes with the sound: their times are playing times, so they scale with the length.
      ...envelopeUpdate('volumePoints', patch.volumePoints, row.volumePoints, row.speed, patch.speed),
      ...envelopeUpdate('speedPoints', patch.speedPoints, row.speedPoints, row.speed, patch.speed),
      ...envelopeUpdate('pitchPoints', patch.pitchPoints, row.pitchPoints, row.speed, patch.speed),
    })
    .where(eq(clip.id, clipId));
  if (current.clipId === clipId && lengthMs !== current.lengthMs) await followClip(tx, current, lengthMs);
}

/**
 * Moves the level of every take on a lane by the same number of dB (the same factor of loudness), so the lane gets louder
 * or quieter as a whole and its takes keep their balance. Each level stays within the Level slider's range.
 */
export async function shiftLaneLevel(tx: Tx, laneId: string, deltaDb: number): Promise<void> {
  const cues = await tx.select({ id: cue.id }).from(cue).where(eq(cue.laneId, laneId));
  if (!cues.length || deltaDb === 0) return;
  await tx
    .update(clip)
    .set({ gainDb: sql`LEAST(${LEVEL_MAX_DB}, GREATEST(${LEVEL_MIN_DB}, ${clip.gainDb} + ${deltaDb.toFixed(2)}))`, levelAuto: null })
    .where(inArray(clip.cueId, cues.map((q) => q.id)));
}

/** Chooses the clip a cue plays (null: none; the cue keeps its length). */
export async function chooseClip(tx: Tx, cueId: string, clipId: string | null): Promise<void> {
  const current = await cueRow(tx, cueId);
  if (clipId === null) {
    await tx.update(cue).set({ clipId: null, updatedAt: new Date() }).where(eq(cue.id, cueId));
    return;
  }
  refuseLyrics(current);
  const row = (await tx.select().from(clip).where(and(eq(clip.id, clipId), eq(clip.cueId, cueId))).limit(1))[0];
  if (!row) throw new HttpError(400, 'invalid_clip');
  await tx.update(cue).set({ clipId, updatedAt: new Date() }).where(eq(cue.id, cueId));
  await followClip(tx, current, row.lengthMs);
  await settleAudio(tx, cueId);
}

/** Removes a take. The audio file stays in the library. */
export async function removeClip(tx: Tx, clipId: string): Promise<void> {
  const row = (await tx.select({ id: clip.id }).from(clip).where(eq(clip.id, clipId)).limit(1))[0];
  if (!row) throw notFound();
  await tx.delete(clip).where(eq(clip.id, clipId)); // the cue's chosen clip becomes null (ON DELETE SET NULL)
}

export const CLIP_ORIGIN_LIST: readonly string[] = CLIP_ORIGINS;

/**
 * Teaches the project's speech-length estimate from a recorded take: the take's length and the speaking units of the
 * cue's text are added to the project's totals, so later estimates follow how this project is actually spoken.
 * The whole take counts, pauses included, since pauses are part of natural speech. Only speech cues with text teach;
 * a take far from the current rate (a take left running, a test click) is ignored.
 */
export async function learnSpeechRate(tx: Tx, cueId: string, clipId: string): Promise<void> {
  const { current, projectId, editionId, language, speech } = await cueProject(tx, cueId);
  if (current.type !== 'speech') return;
  const take = (await tx.select({ lengthMs: clip.lengthMs }).from(clip).where(eq(clip.id, clipId)).limit(1))[0];
  if (!take) return;
  const units = speechUnits(current.textMd, language);
  if (units <= 0) return;
  const rate = take.lengthMs / units;
  const now = msPerUnit(language, speech);
  if (rate < now * 0.4 || rate > now * 2.5) return;
  // The rate is learned per edition (its language); the project keeps the totals only before editions.
  if (editionId) {
    await tx.update(edition)
      .set({ speechUnits: sql`${edition.speechUnits} + ${units}`, speechMs: sql`${edition.speechMs} + ${take.lengthMs}` })
      .where(eq(edition.id, editionId));
    return;
  }
  await tx
    .update(project)
    .set({ speechUnits: sql`${project.speechUnits} + ${units}`, speechMs: sql`${project.speechMs} + ${take.lengthMs}` })
    .where(eq(project.id, projectId));
}

// ---- splitting a cue in two, and merging two cues back into one -----------------------------------------------------

type ClipRow = typeof clip.$inferSelect;
const ENVELOPES = [['volumePoints', 'level'], ['speedPoints', 'speed'], ['pitchPoints', 'pitch']] as const;

/** A take's generation record, copied for a piece of it (so the piece's (i) still tells where the audio came from). */
async function copyGeneration(tx: Tx, fromClipId: string, toClipId: string): Promise<void> {
  const rows = await tx.select().from(generation).where(eq(generation.clipId, fromClipId));
  for (const g of rows) await tx.insert(generation).values({ ...g, id: newUlid(), clipId: toClipId });
}

/**
 * Splits a cue at `atMs` (from its start) into two cues on the same lane, one after the other. The text is divided at
 * `textAt` (a character index), or where the cut falls in the audio, at the nearest break between words. Every take
 * is cut at the same moment: the first cue keeps the part before the cut, the second gets the part after it, with the
 * envelopes divided between them and no fade at the cut (fade out of the first and fade in of the second are 0).
 */
export async function splitCue(tx: Tx, cueId: string, atMs: number, opts: { textAt?: number; text?: string; id?: string } = {}): Promise<string> {
  const current = await cueRow(tx, cueId);
  atMs = Math.round(atMs);
  if (atMs < MIN_CUT_MS || current.lengthMs - atMs < MIN_CUT_MS) throw new HttpError(400, 'cut_outside', 'Put the cut inside the cue, not at its edge.');
  const clips = await tx.select().from(clip).where(eq(clip.cueId, cueId)).orderBy(asc(clip.number));
  const chosen = clips.find((k) => k.id === current.clipId) ?? null;
  const text = opts.text ?? current.textMd;
  const audioMs = chosen && chosen.loops === 0 ? Math.min(current.lengthMs, chosen.lengthMs) : current.lengthMs;
  const at = opts.textAt !== undefined ? Math.max(0, Math.min(text.length, opts.textAt)) : textCutAt(text, atMs / audioMs);
  const [text1, text2] = cutText(text, at);
  const id = opts.id ?? newUlid(), now = new Date();
  await tx.update(cue).set({ lengthMs: atMs, lengthAuto: false, textMd: text1, updatedAt: now }).where(eq(cue.id, cueId));
  await tx.insert(cue).values({
    id, sceneId: current.sceneId, laneId: current.laneId, type: current.type, lyrics: current.lyrics, characterId: current.characterId,
    startMs: current.startMs + atMs, lengthMs: current.lengthMs - atMs, lengthAuto: false, muted: current.muted, textMd: text2, createdAt: now, updatedAt: now,
    // Editions: both parts keep the cue's source (a translator's split), and its translation state.
    sourceId: current.sourceId, review: current.review, reviewInfo: current.reviewInfo,
  });
  let secondChosen: string | null = null;
  for (const k of clips) {
    const piece = await splitClip(tx, k, atMs, id);
    if (k.id === chosen?.id) secondChosen = piece;
  }
  if (secondChosen) await tx.update(cue).set({ clipId: secondChosen }).where(eq(cue.id, id));
  const sfx = (await tx.select().from(cueSfx).where(eq(cueSfx.cueId, cueId)).limit(1))[0];
  if (sfx) await tx.insert(cueSfx).values({ ...sfx, cueId: id });
  return id;
}

/**
 * A take cut at `atMs`: the change to its first part, and its second part (null when the audio ends before the cut, or
 * too little is left after it). No fade at the cut; the envelopes divided between the parts.
 */
function cutClip(k: ClipRow, atMs: number): { first: Partial<ClipRow>; second: Partial<ClipRow> | null } {
  if (k.lengthMs <= atMs) return { first: {}, second: null }; // the audio ends before the cut
  const rest = k.lengthMs - atMs;
  if (rest < MIN_CUT_MS) { // too little after the cut for a part of its own: the first part just ends at the cut
    const fadeInMs = Math.min(k.fadeInMs, Math.floor(atMs / 2));
    return { first: { lengthMs: atMs, fadeInMs, fadeOutMs: Math.min(k.fadeOutMs, atMs - fadeInMs) }, second: null };
  }
  const first: Partial<ClipRow> = { lengthMs: atMs, fadeInMs: Math.min(k.fadeInMs, atMs), fadeOutMs: 0 };
  const second: Partial<ClipRow> = {
    lengthMs: rest, fadeInMs: 0, fadeOutMs: Math.min(k.fadeOutMs, rest),
    offsetMs: k.offsetMs + Math.round(sourceAt(Number(k.speed), pointsOf(k.speedPoints), atMs)),
  };
  for (const [key, kind] of ENVELOPES) {
    const [a, b] = splitEnvelope(pointsOf(k[key]), atMs, kind);
    first[key] = a; second[key] = b;
  }
  return { first, second };
}

/** Cuts one take at `atMs`: its first part stays, its second part becomes a take of the new cue (none when nothing is left after the cut). */
async function splitClip(tx: Tx, k: ClipRow, atMs: number, newCueId: string): Promise<string | null> {
  const id = newUlid();
  if (k.loops !== 0) { // a repeating sound: both cues repeat the same piece
    await tx.insert(clip).values({ ...k, id, cueId: newCueId, createdAt: new Date() });
    await copyGeneration(tx, k.id, id);
    return id;
  }
  const { first, second } = cutClip(k, atMs);
  if (Object.keys(first).length) await tx.update(clip).set(first).where(eq(clip.id, k.id));
  if (!second) return null;
  await tx.insert(clip).values({ ...k, ...second, id, cueId: newCueId, createdAt: new Date() });
  await copyGeneration(tx, k.id, id);
  return id;
}

const mergeShape = (c: CueRow, takes: ClipRow[]) => {
  const k = takes.find((x) => x.id === c.clipId);
  return { laneId: c.laneId, startMs: c.startMs, lengthMs: c.lengthMs, take: k ? { assetId: k.assetId, offsetMs: k.offsetMs, loops: k.loops } : null };
};

/**
 * Where the second take starts within the merged take (ms of playing): right where the first ends when it carries on
 * the same audio (as after a split), otherwise where its piece of the file comes, at the first take's speed.
 */
function joinPoint(a: ClipRow, b: ClipRow): number {
  const end = a.offsetMs + sourceAt(Number(a.speed), pointsOf(a.speedPoints), a.lengthMs);
  return Math.abs(b.offsetMs - end) <= 2 ? a.lengthMs : Math.round((b.offsetMs - a.offsetMs) / Number(a.speed));
}

/** Two takes of the same file as one: the first's start to the second's end, the second's level, speed and pitch kept through its envelopes. */
function mergedClip(a: ClipRow, b: ClipRow): Partial<ClipRow> {
  const at = joinPoint(a, b);
  const change = { level: Number(b.gainDb) - Number(a.gainDb), speed: Number(b.speed) / Number(a.speed), pitch: b.pitchCents - a.pitchCents };
  const out: Partial<ClipRow> = { lengthMs: at + b.lengthMs, fadeOutMs: b.fadeOutMs, levelAuto: change.level === 0 ? a.levelAuto : null };
  for (const [key, kind] of ENVELOPES) {
    const first = at < a.lengthMs ? splitEnvelope(pointsOf(a[key]), at, kind)[0] : pointsOf(a[key]);
    const joined = joinEnvelopes(first, at, rebaseEnvelope(pointsOf(b[key]), kind, change[kind]), kind);
    if (joined && joined.length > MAX_VOLUME_POINTS) throw new HttpError(400, 'too_many_points', `An envelope has at most ${MAX_VOLUME_POINTS} points.`);
    out[key] = joined;
  }
  return out;
}

/** Each take of the second cue with the take of the first it continues (the chosen with the chosen, others by file), or null. */
function takePairs(aTakes: ClipRow[], aChosen: ClipRow, bTakes: ClipRow[], bChosen: ClipRow): [ClipRow, ClipRow | null][] {
  const paired = new Set<string>();
  return [bChosen, ...bTakes.filter((x) => x.id !== bChosen.id)].map((k) => {
    const mate = k === bChosen ? aChosen : aTakes.find((x) => !paired.has(x.id) && x.id !== aChosen.id && x.assetId === k.assetId && x.loops === 0 && k.loops === 0 && k.offsetMs > x.offsetMs) ?? null;
    if (mate) paired.add(mate.id);
    return [k, mate];
  });
}

/**
 * Moves the cut between a cue and the next one of the same audio (see canMerge) by `deltaMs`: the first cue ends
 * later or earlier, the second starts there, and the audio of each pair of takes is divided again at the new moment,
 * as if the two had been merged and split there. The texts stay as they are.
 */
export async function moveCut(tx: Tx, cueId: string, deltaMs: number): Promise<void> {
  const a = await cueRow(tx, cueId);
  const b = await mergeableNext(tx, cueId);
  if (!b) throw new HttpError(400, 'not_mergeable', 'Only the cut between two cues of the same audio can be moved.');
  const aTakes = await tx.select().from(clip).where(eq(clip.cueId, a.id));
  const bTakes = await tx.select().from(clip).where(eq(clip.cueId, b.id));
  const aChosen = aTakes.find((k) => k.id === a.clipId)!, bChosen = bTakes.find((k) => k.id === b.clipId)!;
  const total = joinPoint(aChosen, bChosen) + b.lengthMs;
  const atMs = Math.round(a.lengthMs + deltaMs);
  if (atMs < MIN_CUT_MS || total - atMs < MIN_CUT_MS) throw new HttpError(400, 'cut_outside', 'Each cue needs at least a moment of its own.');
  for (const [k, mate] of takePairs(aTakes, aChosen, bTakes, bChosen)) {
    if (!mate) continue;
    const whole = { ...mate, ...mergedClip(mate, k) } as ClipRow;
    const { first, second } = cutClip(whole, atMs);
    if (!second) {
      if (k === bChosen) throw new HttpError(400, 'cut_outside', 'The audio ends before that point.');
      continue; // an alternative too short to be divided there stays as it was
    }
    await tx.update(clip).set({ ...pick(whole), ...first }).where(eq(clip.id, mate.id));
    await tx.update(clip).set({ ...pick(whole), ...second, gainDb: whole.gainDb, speed: whole.speed, pitchCents: whole.pitchCents }).where(eq(clip.id, k.id));
  }
  const now = new Date();
  await tx.update(cue).set({ lengthMs: atMs, lengthAuto: false, updatedAt: now }).where(eq(cue.id, a.id));
  await tx.update(cue).set({ startMs: a.startMs + atMs, lengthMs: total - atMs, lengthAuto: false, updatedAt: now }).where(eq(cue.id, b.id));
  // Takes that did not carry on the same audio (see joinPoint) can make the pair longer or shorter: the later cues follow.
  const delta = total - (a.lengthMs + b.lengthMs);
  if (delta !== 0) await applyRipple(tx, a.sceneId, b.startMs + b.lengthMs, delta, [a.id, b.id]);
}

/** The columns of a take that the move of a cut sets anew (both parts take them from the whole). */
const pick = (k: ClipRow): Partial<ClipRow> => ({ levelAuto: k.levelAuto, volumePoints: k.volumePoints, speedPoints: k.speedPoints, pitchPoints: k.pitchPoints });

/** The next cue on the same lane, right after this one, when the two can be merged (see canMerge); null otherwise. */
export async function mergeableNext(tx: Tx, cueId: string): Promise<CueRow | null> {
  const a = await cueRow(tx, cueId);
  const b = (await sceneCues(tx, a.sceneId)).find((c) => sameRow(c, a) && c.startMs === a.startMs + a.lengthMs && c.id !== a.id);
  if (!b) return null;
  const takes = await tx.select().from(clip).where(inArray(clip.cueId, [a.id, b.id]));
  return canMerge(mergeShape(a, takes), mergeShape(b, takes)) ? b : null;
}

/**
 * Merges a cue with the one right after it on its lane (the reverse of a split): one cue with both texts, the chosen
 * takes joined into one, and each other take of the second cue joined with a take of the same file of the first, or
 * kept as a take of its own. The second cue's notes move to the merged cue.
 */
export async function mergeCueWithNext(tx: Tx, cueId: string): Promise<void> {
  const a = await cueRow(tx, cueId);
  const b = await mergeableNext(tx, cueId);
  if (!b) throw new HttpError(400, 'not_mergeable', 'Only a cue followed directly by a cue of the same audio file can be merged with it.');
  const aTakes = await tx.select().from(clip).where(eq(clip.cueId, a.id)).orderBy(asc(clip.number));
  const bTakes = await tx.select().from(clip).where(eq(clip.cueId, b.id)).orderBy(asc(clip.number));
  const aChosen = aTakes.find((k) => k.id === a.clipId)!, bChosen = bTakes.find((k) => k.id === b.clipId)!;
  const at = joinPoint(aChosen, bChosen);
  const lengthMs = at + b.lengthMs;
  checkSpan(a.startMs, lengthMs);
  // The takes: the chosen ones joined; each other take of the second cue joined with an unpaired take of the same file, or moved over.
  let number = aTakes.reduce((m, k) => Math.max(m, k.number), 0);
  for (const [k, mate] of takePairs(aTakes, aChosen, bTakes, bChosen)) {
    if (mate) {
      await tx.update(clip).set(mergedClip(mate, k)).where(eq(clip.id, mate.id));
      await tx.delete(clip).where(eq(clip.id, k.id));
    } else await tx.update(clip).set({ cueId: a.id, number: ++number }).where(eq(clip.id, k.id));
  }
  await tx.update(note).set({ cueId: a.id }).where(eq(note.cueId, b.id));
  await tx.update(cue).set({ lengthMs, lengthAuto: false, textMd: joinText(a.textMd, b.textMd), updatedAt: new Date() }).where(eq(cue.id, a.id));
  await tx.delete(cue).where(eq(cue.id, b.id));
  // A second take that started elsewhere in the file than where the first ended makes the cue longer or shorter: the later cues follow.
  const delta = lengthMs - (a.lengthMs + b.lengthMs);
  if (delta !== 0) await applyRipple(tx, a.sceneId, b.startMs + b.lengthMs, delta, [a.id]);
}

// ---- review flags (src/shared/review.ts) ----------------------------------------------------------------------

/**
 * Raises a cue's review flag to `next`: a weaker or equal flag is replaced; under a stronger one, `next` waits in the
 * details (`pending`, the strongest of those waiting) and comes back when the stronger one is cleared.
 */
export async function raiseReview(tx: Tx, cueId: string, next: Review, info: ReviewInfo = {}): Promise<void> {
  const row = (await tx.select({ review: cue.review, info: cue.reviewInfo }).from(cue).where(eq(cue.id, cueId)).limit(1))[0];
  if (!row) return;
  const was = (row.info ?? {}) as ReviewInfo & { pending?: Review };
  if (stronger(row.review, next)) {
    if (!stronger(was.pending, next)) await tx.update(cue).set({ reviewInfo: { ...was, pending: next } }).where(eq(cue.id, cueId));
    return;
  }
  const pending = stronger(was.pending, next) ? was.pending : row.review && row.review !== next ? row.review : undefined;
  await tx.update(cue).set({ review: next, reviewInfo: { ...info, ...(pending ? { pending } : {}) } }).where(eq(cue.id, cueId));
}

/** Clears a cue's flag; a weaker one waiting under it becomes the flag. */
export async function clearReview(tx: Tx, cueId: string): Promise<void> {
  const row = (await tx.select({ info: cue.reviewInfo }).from(cue).where(eq(cue.id, cueId)).limit(1))[0];
  const cur = (await tx.select({ review: cue.review }).from(cue).where(eq(cue.id, cueId)).limit(1))[0]?.review ?? null;
  const pending = ((row?.info ?? {}) as { pending?: Review }).pending;
  // Solved: no flag, but the nature it had stays known (the check mark keeps showing).
  await tx.update(cue).set({ review: pending ?? null, reviewInfo: pending ? {} : cur ? { ...withoutPending(row?.info), solved: cur, solvedAt: new Date().toISOString() } : row?.info ?? null }).where(eq(cue.id, cueId));
}

/** A take was chosen: an audio flag is settled (and one waiting under a stronger flag is dropped). An sfx or music
 * cue's linked cues down the chain get an audio flag: the source's sound changed. */
async function settleAudio(tx: Tx, cueId: string): Promise<void> {
  const me = (await tx.select({ type: cue.type }).from(cue).where(eq(cue.id, cueId)).limit(1))[0];
  if (me && me.type !== 'speech') {
    const flagDown = async (id: string): Promise<void> => {
      for (const l of await tx.select({ id: cue.id }).from(cue).where(eq(cue.sourceId, id))) { await raiseReview(tx, l.id, 'audio', { why: 'source-take' }); await flagDown(l.id); }
    };
    await flagDown(cueId);
  }
  const row = (await tx.select({ review: cue.review, info: cue.reviewInfo }).from(cue).where(eq(cue.id, cueId)).limit(1))[0];
  if (!row) return;
  const info = (row.info ?? {}) as ReviewInfo & { pending?: Review };
  if (row.review === 'audio') await clearReview(tx, cueId);
  else if (info.pending === 'audio') { const { pending: _p, ...rest } = info; await tx.update(cue).set({ reviewInfo: rest }).where(eq(cue.id, cueId)); }
}

function withoutPending(info: ReviewInfo | null | undefined): ReviewInfo {
  const { pending: _p, solved: _s, solvedAt: _a, ...rest } = (info ?? {}) as ReviewInfo & { pending?: unknown; solved?: unknown; solvedAt?: unknown };
  return rest;
}

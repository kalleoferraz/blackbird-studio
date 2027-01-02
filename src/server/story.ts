import { isReview, type Review } from '../shared/review.js';
import { editionOfEntity, resolveEdition } from './editions.js';
import { onChapterCreated, onCueCreated, onCueMerged, onCueMoved, onCueRemoving, onCueSplit, onCueStructureChanged, onCueTextChanged, onCueTimingChanged, onSceneCreated, onSegmentCreated, onTitleChanged } from './edition-sync.js';
import { appendixesOf } from '../library/managed.js';
import type { FastifyInstance } from 'fastify';
import { and, asc, count, eq, inArray, sql, desc } from 'drizzle-orm';
import { inTransaction, withDb, type Q, type Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { closeGap, openGap, parkRow } from '../db/positions.js';
import { touchProject } from '../db/touch.js';
import { asset, assetPeaks, chapter, character, clip, cue, edition, generation, lane, project, removedCue, segment, scene, user } from '../db/schema.js';
import { elevenLabs } from '../voice/elevenlabs.js';
import { assetAudio } from './voices.js';
import { dropTake, generateForCue, holdTake, pendingTake, spokenText, type Generated } from '../voice/generate.js';
import { parseVoiceSettings } from '../voice/character-voice.js';
import { MAX_VARIATIONS, dropVariation, generateVariations, parseSfxSettings, saveSfxSettings, sfxSettings, variation } from '../voice/sfx.js';
import { kickAudioJobs } from '../audio/jobs.js';
import { MAX_UPLOAD, storeFile, type AssetRow } from '../library/files.js';
import { trashFile } from '../library/trash.js';
import { usageOf } from './library.js';
import { chapterIndexLabel } from '../library/managed.js';
import { sceneFolderIn, storylineName, takeKind } from '../library/storyline.js';
import { placeStorylineTakes, renameStorylineFolders, renameTakesToText, storylineState } from '../library/storyline-sync.js';
import { accessTo, accessToEntity, editionAccess, checkId } from './access.js';
import type { Permission } from '../shared/permissions.js';
import { limitEnvelope, takeBars } from '../shared/balance-bars.js';
import { BALANCE_DEFAULTS, BALANCE_TARGET_MAX, BALANCE_TARGET_MIN, planBalance, assetLoudness, autoLevel, FIRST_TAKE_LUFS, levelFor, measureBytes, saveLoudness, type BalanceTargets } from './levels.js';
import { authenticate } from './auth-routes.js';
import { duckLane, parseDuckSettings } from './duck.js';
import {
  MAX_SCENE_MS,
  CLIP_ORIGIN_LIST,
  addClip,
  chooseClip,
  clipsOfCues,
  learnSpeechRate,
  createSegment,
  deleteCue,
  deleteScene,
  insertCue,
  mergeWithPrevious,
  moveCue,
  newScene,
  pruneLanes,
  removeClip,
  sceneCues,
  splitScene,
  updateClip,
  updateCue,
  placeCue,
  shiftCues,
  shiftLaneLevel,
  type CuePlace,
  type ClipOrigin,
  type ClipPatch,
  type CuePatch,
  cueRow,
  segmentContext,
  mergeableNext,
  type CueType,
  splitCue,
  refuseLyrics,
  mergeCueWithNext,
  moveCut,
} from './content.js';
import { LEVEL_MAX_DB, LEVEL_MIN_DB, PITCH_MAX_CENTS, SPEED_MAX, SPEED_MIN, cleanPoints } from '../shared/audio-settings.js';
import { HttpError, asBody, badRequest, optBool, optInt, optString, reqString } from './http.js';
import { checkBase, claimOp, givenId, idFor } from './offline.js';
import { recordSegment, recordStory, undoNote } from './undo.js';
import { IMPORT_TEXT_MAX, checkVoices, dropRecording, holdRecording, importRecording, importText, nextScene, readCast, readAt, recording, recordingBytes, recordingView } from './scene-import.js';
import { eraseCueHistory, keepRemoved, removedIn, restoreRemoved, versionsOf } from './cue-versions.js';

const MAX_NUMBERED = 99;
const MAX_APPENDIXES = 26;
const MAX_SEGMENTS = 99;
const CUE_TYPES = ['speech', 'sfx', 'music'] as const;

const indexLabel = chapterIndexLabel;

/** The microphone a recording was made with, as the browser names it (sent with the upload; every part optional). */
function captureOf(q: Record<string, unknown>): { device: string; sampleRate: number | null } | null {
  const device = typeof q.device === 'string' ? q.device.trim().slice(0, 200) : '';
  const rate = Number(q.rate);
  return device ? { device, sampleRate: Number.isInteger(rate) && rate >= 8000 && rate <= 768_000 ? rate : null } : null;
}

/** The story index of one edition: its chapters and their segments. */
export async function storyOf(q: Q, editionId: string) {
  const chapters = await q.select().from(chapter).where(eq(chapter.editionId, editionId)).orderBy(asc(chapter.position));
  const ids = chapters.map((c) => c.id);
  const segments = ids.length
    ? await q.select().from(segment).where(inArray(segment.chapterId, ids)).orderBy(asc(segment.chapterId), asc(segment.position))
    : [];
  const segmentIds = segments.map((s) => s.id);
  const counts = segmentIds.length
    ? await q
        .select({ segmentId: scene.segmentId, n: count(cue.id), todo: sql<number>`COALESCE(SUM(${cue.review} = 'translation'), 0)` })
        .from(scene)
        .leftJoin(cue, eq(cue.sceneId, scene.id))
        .where(inArray(scene.segmentId, segmentIds))
        .groupBy(scene.segmentId)
    : [];
  const scenes = segmentIds.length
    ? await q.select({ segmentId: scene.segmentId, id: scene.id, position: scene.position, label: scene.label, hidden: scene.hidden }).from(scene).where(inArray(scene.segmentId, segmentIds)).orderBy(asc(scene.position))
    : [];
  const cueCount = new Map(counts.map((c) => [c.segmentId, Number(c.n)]));
  // Editions: how many cues of each segment wait for translation (chapters and segments show orange while any do).
  const toTranslate = new Map(counts.map((c) => [c.segmentId, Number(c.todo)]));
  const appendixes = chapters.filter((c) => c.appendix).map((c) => c.position);
  const ed = (await q.select({ src: edition.sourceEditionId }).from(edition).where(eq(edition.id, editionId)).limit(1))[0];
  return {
    edition: editionId,
    sourceEditionId: ed?.src ?? null,
    chapters: chapters.map((c) => ({
      id: c.id,
      position: c.position,
      index: indexLabel(c.position, c.appendix, appendixes),
      title: c.title,
      appendix: c.appendix,
      sourceId: c.sourceId,
      toTranslate: segments.filter((s) => s.chapterId === c.id).reduce((n, s) => n + (toTranslate.get(s.id) ?? 0), 0),
      segments: segments
        .filter((s) => s.chapterId === c.id)
        .map((s) => ({ id: s.id, position: s.position, title: s.title, cueCount: cueCount.get(s.id) ?? 0, sourceId: s.sourceId, toTranslate: toTranslate.get(s.id) ?? 0,
          scenes: scenes.filter((x) => x.segmentId === s.id).map((x) => ({ id: x.id, position: x.position, label: x.label, hidden: x.hidden })) })),
    })),
  };
}

async function segmentCount(q: Q, chapterId: string): Promise<number> {
  const rows = await q.select({ n: count() }).from(segment).where(eq(segment.chapterId, chapterId));
  return Number(rows[0]?.n ?? 0);
}

async function chapterCounts(q: Q, editionId: string, excludeId?: string) {
  const rows = await q.select({ id: chapter.id, appendix: chapter.appendix }).from(chapter).where(eq(chapter.editionId, editionId));
  const others = rows.filter((r) => r.id !== excludeId);
  return { appendixes: others.filter((r) => r.appendix).length, numbered: others.filter((r) => !r.appendix).length };
}

async function segmentContent(tx: Q, segmentId: string) {
  const sc = (await tx.select().from(segment).where(eq(segment.id, segmentId)).limit(1))[0]!;
  const ch = (await tx.select().from(chapter).where(eq(chapter.id, sc.chapterId)).limit(1))[0]!;
  const pr = (await tx.select().from(project).where(eq(project.id, ch.projectId)).limit(1))[0]!;
  const appendixes = await appendixesOf(tx, ch.editionId, pr.id);
  const scenes = await tx.select().from(scene).where(eq(scene.segmentId, segmentId)).orderBy(asc(scene.position));
  const lanes = await tx.select().from(lane).where(eq(lane.segmentId, segmentId)).orderBy(asc(lane.position));
  let start = 0;
  const outScenes = [];
  const sceneCueRows = [];
  for (const s of scenes) sceneCueRows.push(await sceneCues(tx as Tx, s.id));
  const clips = await clipsOfCues(tx, sceneCueRows.flat().map((c) => c.id));
  for (const [i, s] of scenes.entries()) {
    const cues = sceneCueRows[i]!;
    const length = cues.reduce((m, c) => Math.max(m, c.startMs + c.lengthMs), 0);
    outScenes.push({
      id: s.id,
      position: s.position,
      label: s.label,
      hidden: s.hidden,
      startMs: start,
      lengthMs: length,
      cues: cues.map((c) => ({
        id: c.id,
        laneId: c.laneId,
        type: c.type,
        lyrics: c.lyrics,
        characterId: c.characterId,
        startMs: c.startMs,
        lengthMs: c.lengthMs,
        lengthAuto: c.lengthAuto,
        muted: c.muted,
        text: c.textMd,
        clipId: c.clipId,
        sourceId: c.sourceId,
        review: c.review,
        reviewInfo: c.reviewInfo,
        clips: clips.get(c.id) ?? [],
      })),
    });
    start += length;
  }
  return {
    segment: { id: sc.id, title: sc.title, position: sc.position, chapterId: ch.id, chapterTitle: ch.title, chapterIndex: indexLabel(ch.position, ch.appendix, appendixes), projectId: pr.id },
    project: { id: pr.id, title: pr.title, type: pr.type, language: pr.language },
    scenes: outScenes,
    lanes: lanes.map((l) => ({ id: l.id, title: l.title, colour: l.colour, characterId: l.characterId, position: l.position, auto: l.auto, muted: l.muted, solo: l.solo })),
  };
}

function readCuePatch(body: Record<string, unknown>): CuePatch {
  const patch: CuePatch = {};
  const text = optString(body, 'text', 20000, { trim: false });
  if (text !== undefined && text !== null) patch.text = text;
  if ('type' in body) {
    if (typeof body.type !== 'string' || !(CUE_TYPES as readonly string[]).includes(body.type)) throw badRequest('invalid_type');
    patch.type = body.type as CueType;
  }
  const lyrics = optBool(body, 'lyrics');
  if (lyrics !== undefined) patch.lyrics = lyrics;
  if ('characterId' in body) {
    if (body.characterId === null) patch.characterId = null;
    else patch.characterId = checkId(body.characterId);
  }
  const length = optInt(body, 'lengthMs', 100, MAX_SCENE_MS);
  if (length !== undefined) patch.lengthMs = length;
  const auto = optBool(body, 'lengthAuto');
  if (auto !== undefined) patch.lengthAuto = auto;
  const muted = optBool(body, 'muted');
  if (muted !== undefined) patch.muted = muted;
  if (body.reviewClear === true) patch.reviewClear = true;
  if ('review' in body) {
    if (body.review !== null && !isReview(body.review)) throw badRequest('invalid_review');
    patch.review = body.review as Review | null;
    const comment = optString(body, 'reviewComment', 2000);
    if (comment) patch.reviewComment = comment;
  }
  return patch;
}

const isWav = (b: Buffer) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE';

export function registerStoryRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };
  const small = { ...auth, bodyLimit: 8192 };
  const userId = (r: { account?: { id: string } }) => r.account!.id;
  /** Whether a row with this id is there already (an edit made offline, sent again). */
  const has = (tx: Tx, table: typeof chapter | typeof segment | typeof scene | typeof cue) => async (rowId: string) =>
    (await tx.select({ id: table.id }).from(table).where(eq(table.id, rowId)).limit(1)).length > 0;

  /** Runs a write on an entity: access check, the change, the touch, and the story as the answer. */
  async function storyWrite(
    request: { account?: { id: string }; headers?: Record<string, unknown> },
    kind: 'chapter' | 'segment' | 'project',
    id: string,
    fn: (tx: Tx, projectId: string, editionId: string) => Promise<Record<string, unknown> | void>,
    wantedEdition?: unknown,
    need: Permission = 'script.edit',
  ) {
    let putBack: (() => Promise<void>) | undefined;
    try {
      return await inTransaction(async (tx) => {
        await claimOp(tx, request);
        let projectId = id;
        let editionId: string;
        if (kind === 'project') {
          editionId = (await resolveEdition(tx, id, wantedEdition)).id;
          await editionAccess(tx, userId(request), id, editionId, { need: need });
        } else {
          projectId = (await accessToEntity(tx, userId(request), kind, id, { need })).projectId;
          editionId = await editionOfEntity(tx, kind, id, projectId);
        }
        const storyline = await storylineState(tx, projectId);
        const step = await recordStory(tx, request, { projectId, editionId, need, kind, id });
        const extra = (await fn(tx, projectId, editionId)) ?? {};
        await step.done(tx, extra);
        // A new title or order renames the Storyline folders with it.
        const folders = await renameStorylineFolders(tx, projectId, storyline);
        putBack = folders;
        const takes = await placeStorylineTakes(tx, projectId);
        putBack = async () => { await takes.undo(); await folders(); };
        await touchProject(tx, projectId, userId(request));
        return { ...(await storyOf(tx, editionId)), ...extra };
      });
    } catch (e) {
      await putBack?.();
      throw e;
    }
  }

  app.get('/api/projects/:id/story', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const wanted = (request.query as { edition?: string }).edition;
    return withDb(async (db) => {
      await accessTo(db, userId(request), id);
      const ed = await resolveEdition(db, id, wanted);
      await editionAccess(db, userId(request), id, ed.id);
      return storyOf(db, ed.id);
    });
  });

  // ---- chapters ---------------------------------------------------------------------

  app.post('/api/projects/:id/chapters', small, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const title = reqString(body, 'title', 200);
    const appendix = optBool(body, 'appendix') ?? false;
    const result = await storyWrite(request, 'project', id, async (tx, _projectId, editionId) => {
      const counts = await chapterCounts(tx, editionId);
      if (appendix && counts.appendixes >= MAX_APPENDIXES) throw new HttpError(400, 'too_many_chapters', 'At most 26 appendixes.');
      if (!appendix && counts.numbered >= MAX_NUMBERED) throw new HttpError(400, 'too_many_chapters', 'At most 99 numbered chapters.');
      const position = counts.appendixes + counts.numbered + 1;
      await openGap(tx, 'chapter', editionId, position);
      const chapterId = await idFor(has(tx, chapter), givenId(body));
      const now = new Date();
      await tx.insert(chapter).values({ id: chapterId, projectId: id, editionId, position, title, appendix, createdAt: now, updatedAt: now });
      await onChapterCreated(tx, chapterId);
      return { created: chapterId };
    }, body.edition ?? (request.query as { edition?: string }).edition);
    return reply.code(201).send(result);
  });

  app.patch('/api/chapters/:id', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const title = 'title' in body ? reqString(body, 'title', 200) : undefined;
    const appendix = optBool(body, 'appendix');
    return storyWrite(request, 'chapter', id, async (tx, _projectId, editionId) => {
      const current = (await tx.select().from(chapter).where(eq(chapter.id, id)).limit(1))[0]!;
      checkBase(body.base, { title: current.title, appendix: current.appendix }, { title, appendix });
      if (title !== undefined && title !== current.title) {
        await tx.update(chapter).set({ title, updatedAt: new Date() }).where(eq(chapter.id, id));
        await onTitleChanged(tx, 'chapter', id, title);
      }
      if (appendix !== undefined && appendix !== current.appendix) {
        const counts = await chapterCounts(tx, editionId, id);
        if (appendix && counts.appendixes >= MAX_APPENDIXES) throw new HttpError(400, 'too_many_chapters', 'At most 26 appendixes.');
        if (!appendix && counts.numbered >= MAX_NUMBERED) throw new HttpError(400, 'too_many_chapters', 'At most 99 numbered chapters.');
        await tx.update(chapter).set({ appendix, updatedAt: new Date() }).where(eq(chapter.id, id));
      }
    }, undefined, appendix === undefined ? 'script.translate' : 'script.edit'); // a title alone is a translator's change
  });

  app.post('/api/chapters/:id/move', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const requested = optInt(asBody(request.body), 'position', 1, 1000);
    if (requested === undefined) throw badRequest('invalid_position');
    return storyWrite(request, 'chapter', id, async (tx, _projectId, editionId) => {
      const current = (await tx.select().from(chapter).where(eq(chapter.id, id)).limit(1))[0]!;
      const counts = await chapterCounts(tx, editionId, id);
      const position = Math.min(counts.appendixes + counts.numbered + 1, requested);
      if (position === current.position) return;
      await parkRow(tx, 'chapter', id);
      await closeGap(tx, 'chapter', editionId, current.position);
      await openGap(tx, 'chapter', editionId, position);
      await tx.update(chapter).set({ position, updatedAt: new Date() }).where(eq(chapter.id, id));
    });
  });

  app.delete('/api/chapters/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return storyWrite(request, 'chapter', id, async (tx, _projectId, editionId) => {
      const current = (await tx.select().from(chapter).where(eq(chapter.id, id)).limit(1))[0]!;
      await tx.delete(chapter).where(eq(chapter.id, id)); // segments, scenes, lanes, cues, clips and notes cascade
      await closeGap(tx, 'chapter', editionId, current.position);
    });
  });

  // ---- segments -----------------------------------------------------------------------

  app.post('/api/chapters/:id/segments', small, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const title = reqString(body, 'title', 200);
    const result = await storyWrite(request, 'chapter', id, async (tx) => {
      const n = await segmentCount(tx, id);
      if (n >= MAX_SEGMENTS) throw new HttpError(400, 'too_many_segments', 'A chapter holds at most 99 segments.');
      const segmentId = await idFor(has(tx, segment), givenId(body));
      const sceneId = await idFor(has(tx, scene), givenId(body, 'sceneId'));
      const created = await createSegment(tx, id, title, n + 1, { id: segmentId, sceneId });
      await onSegmentCreated(tx, created);
      return { created };
    });
    return reply.code(201).send(result);
  });

  app.patch('/api/segments/:id', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const title = reqString(body, 'title', 200);
    return storyWrite(request, 'segment', id, async (tx) => {
      const current = (await tx.select({ title: segment.title }).from(segment).where(eq(segment.id, id)).limit(1))[0]!;
      checkBase(body.base, current, { title });
      await tx.update(segment).set({ title, updatedAt: new Date() }).where(eq(segment.id, id));
      await onTitleChanged(tx, 'segment', id, title);
    }, undefined, 'script.translate');
  });

  app.post('/api/segments/:id/move', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const toChapter = checkId(body.chapterId);
    const requested = optInt(body, 'position', 1, 1000);
    if (requested === undefined) throw badRequest('invalid_position');
    return storyWrite(request, 'segment', id, async (tx, projectId, editionId) => {
      const current = (await tx.select().from(segment).where(eq(segment.id, id)).limit(1))[0]!;
      // A segment moves only between chapters of its own edition.
      const target = (await tx.select().from(chapter).where(and(eq(chapter.id, toChapter), eq(chapter.projectId, projectId), eq(chapter.editionId, editionId))).limit(1))[0];
      if (!target) throw new HttpError(404, 'not_found');
      const same = toChapter === current.chapterId;
      const n = await segmentCount(tx, toChapter);
      if (!same && n >= MAX_SEGMENTS) throw new HttpError(400, 'too_many_segments', 'A chapter holds at most 99 segments.');
      const position = Math.min(same ? n : n + 1, Math.max(1, requested));
      if (same && position === current.position) return;
      await parkRow(tx, 'segment', id);
      await closeGap(tx, 'segment', current.chapterId, current.position);
      await openGap(tx, 'segment', toChapter, position);
      await tx.update(segment).set({ chapterId: toChapter, position, updatedAt: new Date() }).where(eq(segment.id, id));
    });
  });

  app.delete('/api/segments/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return storyWrite(request, 'segment', id, async (tx) => {
      const current = (await tx.select().from(segment).where(eq(segment.id, id)).limit(1))[0]!;
      await tx.delete(segment).where(eq(segment.id, id));
      await closeGap(tx, 'segment', current.chapterId, current.position);
    });
  });

  // ---- segment content --------------------------------------------------------------------

  app.get('/api/segments/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      await accessToEntity(db, userId(request), 'segment', id);
      return segmentContent(db, id);
    });
  });

  /** Runs a write inside a segment and answers with the segment's content. */
  async function segmentWrite(
    request: { account?: { id: string }; headers?: Record<string, unknown> },
    kind: 'segment' | 'scene' | 'cue',
    id: string,
    /** `undoLater` keeps how to put the disk back if the transaction fails (files renamed in it). */
    fn: (tx: Tx, segmentId: string, undoLater: (undo: () => Promise<void>) => void) => Promise<Record<string, unknown> | void>,
    /** The change can alter scene folders (a scene added, split, joined, removed or renamed, a cue moved to another scene). */
    placeTakes = false,
    need: Permission = 'script.edit',
  ) {
    let putBack: (() => Promise<void>) | undefined;
    const undos: (() => Promise<void>)[] = [];
    try { return await inTransaction(async (tx) => {
      await claimOp(tx, request);
      const access = await accessToEntity(tx, userId(request), kind, id, { need });
      let segmentId = id;
      if (kind === 'scene') segmentId = (await tx.select({ s: scene.segmentId }).from(scene).where(eq(scene.id, id)).limit(1))[0]!.s;
      if (kind === 'cue') {
        segmentId = (await tx
          .select({ s: scene.segmentId })
          .from(cue)
          .innerJoin(scene, eq(scene.id, cue.sceneId))
          .where(eq(cue.id, id))
          .limit(1))[0]!.s;
      }
      const step = await recordSegment(tx, request, segmentId, { projectId: access.projectId, editionId: await editionOfEntity(tx, 'segment', segmentId, access.projectId), need, kind, id });
      const extra = (await fn(tx, segmentId, (u) => undos.push(u))) ?? {};
      await step.done(tx, extra);
      // The takes follow their scenes' folders.
      if (placeTakes) putBack = (await placeStorylineTakes(tx, access.projectId, segmentId)).undo;
      await touchProject(tx, access.projectId, userId(request));
      return { ...(await segmentContent(tx, segmentId)), ...extra };
    }); } catch (e) {
      await putBack?.();
      for (const u of undos.reverse()) await u().catch(() => undefined);
      throw e;
    }
  }

  app.post('/api/segments/:id/scenes', small, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const label = optString(body, 'label', 100, { allowNull: true });
    // The new scene goes right before or after another one; without either, at the end.
    const before = body.beforeSceneId === undefined ? null : checkId(body.beforeSceneId);
    const after = body.afterSceneId === undefined ? null : checkId(body.afterSceneId);
    if (before && after) throw badRequest('invalid_position');
    const result = await segmentWrite(request, 'segment', id, async (tx) => {
      let at: number | undefined;
      if (before || after) {
        const by = (await tx.select({ position: scene.position }).from(scene).where(and(eq(scene.id, (before ?? after)!), eq(scene.segmentId, id))).limit(1))[0];
        if (!by) throw badRequest('invalid_scene');
        at = before ? by.position : by.position + 1;
      }
      const created = await newScene(tx, id, at, label || null, await idFor(has(tx, scene), givenId(body)));
      await onSceneCreated(tx, created);
      return { created };
    }, true);
    return reply.code(201).send(result);
  });

  // ---- "Import scene" (scene-import.ts) ---------------------------------------------------------------

  app.post('/api/segments/:id/import-text', { ...auth, bodyLimit: 2 * IMPORT_TEXT_MAX }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const markdown = reqString(body, 'markdown', IMPORT_TEXT_MAX, { trim: false });
    const choices = readCast(body.cast), at = readAt(body.at);
    const result = await segmentWrite(request, 'segment', id, async (tx) => {
      const { projectId } = await segmentContext(tx, id);
      return importText(tx, { userId: userId(request), projectId, segmentId: id, markdown, at, choices });
    }, true);
    return reply.code(201).send(result);
  });

  /** A recording of a scene: kept aside and transcribed in the background; `GET /api/scene-imports/:id` tells how far it is. */
  app.post('/api/segments/:id/import-audio', { onRequest: authenticate(), bodyLimit: MAX_UPLOAD + 4096 }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const name = String((request.query as Record<string, unknown>).name ?? '').slice(-200);
    if (!/\.(wav|mp3)$/i.test(name)) throw badRequest('invalid_name', 'Only WAV and MP3 files are accepted here.');
    const data = recordingOf(request.body);
    const { projectId, language } = await withDb(async (db) => {
      await accessToEntity(db, userId(request), 'segment', id, { need: 'script.edit' });
      await accessToEntity(db, userId(request), 'segment', id, { need: 'ai.generate' });
      return segmentContext(db as unknown as Tx, id);
    });
    const { client } = await elevenLabs(userId(request), projectId);
    const r = await holdRecording({ userId: userId(request), segmentId: id, projectId, name, data, language: language.split('-')[0]!.toLowerCase(), client, log: request.log });
    return reply.code(202).send(recordingView(r));
  });

  app.get('/api/scene-imports/:id', auth, async (request) => recordingView(recording(checkId((request.params as { id: string }).id), userId(request))));

  app.delete('/api/scene-imports/:id', auth, async (request) => {
    await dropRecording(recording(checkId((request.params as { id: string }).id), userId(request)).id);
    return { ok: true };
  });

  /** The voices have their characters: the recording goes to the library and the scene is made. */
  app.post('/api/scene-imports/:id/apply', { ...auth, bodyLimit: 65536 }, async (request, reply) => {
    const r = recording(checkId((request.params as { id: string }).id), userId(request));
    const body = asBody(request.body);
    const choices = readCast(body.cast), at = readAt(body.at);
    checkVoices(r, choices);
    r.applying = true;
    try {
      const folder = await withDb(async (db) => {
        await accessToEntity(db, userId(request), 'segment', r.segmentId, { need: 'script.edit' });
        const next = await nextScene(db, r.segmentId, at);
        return sceneFolderIn(db, r.segmentId, next.position, next.label);
      });
      const data = await recordingBytes(r);
      const loudness = await measureBytes(data);
      const stored = await withDb((db) => storeFile(db, { projectId: r.projectId, folder, name: `Recording - ${r.name}`, data, only: ['audio'], maxBytes: MAX_UPLOAD }));
      if (loudness) await saveLoudness(stored.asset.id, loudness);
      if (!stored.duplicate) undoNote(request, { made: [stored.asset.id] });
      const durationMs = Number((stored.asset.mediaInfo as { durationMs?: number } | null)?.durationMs ?? r.durationMs);
      try {
        // One level for all the voices: they keep the balance they have in the recording.
        const result = await segmentWrite(request, 'segment', r.segmentId, (tx) => importRecording(tx, r, { userId: userId(request), assetId: stored.asset.id, durationMs, at, choices, level: levelFor(loudness, FIRST_TAKE_LUFS) }), true);
        await dropRecording(r.id);
        return reply.code(201).send(result);
      } catch (e) {
        // No scene: the file does not stay in the library. The recording still waits, so the author can try again.
        if (!stored.duplicate) await inTransaction(async (tx) => { await trashFile(tx, stored.asset, userId(request)); await tx.delete(asset).where(eq(asset.id, stored.asset.id)); }).catch((x) => request.log.error(x));
        throw e;
      } finally {
        if (stored.asset.status === 'pending') kickAudioJobs(request.log as Parameters<typeof kickAudioJobs>[0]);
      }
    } finally { r.applying = false; }
  });

  app.post('/api/scenes/:id/split', small, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const beforeCueId = checkId(body.beforeCueId);
    const result = await segmentWrite(request, 'scene', id, async (tx) => ({ created: await splitScene(tx, id, beforeCueId, await idFor(has(tx, scene), givenId(body))) }), true);
    return reply.code(201).send(result);
  });

  app.patch('/api/scenes/:id', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const label = optString(body, 'label', 100, { allowNull: true });
    const hidden = optBool(body, 'hidden');
    if (label === undefined && hidden === undefined) throw badRequest('invalid_label');
    const next = { ...(label !== undefined ? { label: label || null } : {}), ...(hidden !== undefined ? { hidden } : {}) };
    return segmentWrite(request, 'scene', id, async (tx) => {
      const current = (await tx.select({ label: scene.label, hidden: scene.hidden }).from(scene).where(eq(scene.id, id)).limit(1))[0]!;
      checkBase(body.base, current, next);
      await tx.update(scene).set({ ...next, updatedAt: new Date() }).where(eq(scene.id, id));
    }, true);
  });

  app.post('/api/scenes/:id/merge-previous', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return segmentWrite(request, 'scene', id, (tx) => mergeWithPrevious(tx, id), true);
  });

  app.delete('/api/scenes/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return segmentWrite(request, 'scene', id, (tx) => deleteScene(tx, id), true);
  });

  // ---- cues -------------------------------------------------------------------------

  app.post('/api/scenes/:id/cues', { ...auth, bodyLimit: 65536 }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const patch = readCuePatch(body);
    const afterCueId = body.afterCueId === undefined || body.afterCueId === null ? null : checkId(body.afterCueId);
    const result = await segmentWrite(request, 'scene', id, async (tx) => {
      const created = await insertCue(tx, id, { id: await idFor(has(tx, cue), givenId(body)), afterCueId, type: patch.type, lyrics: patch.lyrics, characterId: patch.characterId, text: patch.text }, userId(request));
      await onCueCreated(tx, created, userId(request)); // the editions made from this one get it too
      return { created: created.id };
    });
    return reply.code(201).send(result);
  });

  app.patch('/api/cues/:id', { ...auth, bodyLimit: 65536 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const patch = readCuePatch(body);
    // Text and the review flag are a translator's; any other change is the script's.
    const textOnly = Object.keys(patch).every((k) => k === 'text' || k === 'review' || k === 'reviewComment' || k === 'reviewClear');
    return segmentWrite(request, 'cue', id, async (tx, _segmentId, undoLater) => {
      const before = await cueRow(tx, id);
      checkBase(body.base, { text: before.textMd, type: before.type, lyrics: before.lyrics, characterId: before.characterId }, { text: patch.text, type: patch.type, lyrics: patch.lyrics, characterId: patch.characterId });
      if (patch.review) patch.reviewBy = (await tx.select({ n: user.displayName }).from(user).where(eq(user.id, userId(request))).limit(1))[0]?.n;
      const after = await updateCue(tx, id, patch);
      // Editions down the chain: a new text waits for translation there; a new type or character is applied there.
      let renamedTakes = 0;
      if (after.textMd !== before.textMd) {
        await onCueTextChanged(tx, id, after.textMd);
        // The takes' file names follow the cue's first words.
        const r = await renameTakesToText(tx, id);
        undoLater(r.undo);
        renamedTakes = r.renamed;
      }
      await onCueStructureChanged(tx, before, after);
      return renamedTakes ? { renamedTakes } : {};
    }, false, textOnly ? 'script.translate' : 'script.edit');
  });

  app.post('/api/cues/:id/place', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const place: CuePlace = {};
    const startMs = optInt(body, 'startMs', 0, MAX_SCENE_MS);
    const lengthMs = optInt(body, 'lengthMs', 100, MAX_SCENE_MS);
    if (startMs !== undefined) place.startMs = startMs;
    if (lengthMs !== undefined) place.lengthMs = lengthMs;
    const trimStartMs = optInt(body, 'trimStartMs', 0, MAX_SCENE_MS);
    if (trimStartMs !== undefined) place.trimStartMs = trimStartMs;
    if ('mode' in body) {
      if (body.mode !== 'ripple' && body.mode !== 'trim') throw badRequest('invalid_mode');
      place.mode = body.mode;
    }
    if ('laneIds' in body) {
      if (!Array.isArray(body.laneIds) || body.laneIds.length > 500) throw badRequest('invalid_laneIds');
      place.laneIds = [...new Set(body.laneIds.map((l: unknown) => checkId(l)))];
    }
    if ('push' in body) {
      if (typeof body.push !== 'boolean') throw badRequest('invalid_push');
      place.push = body.push;
    }
    return segmentWrite(request, 'cue', id, async (tx) => {
      await placeCue(tx, id, place);
      await onCueTimingChanged(tx, id);
    });
  });

  // Several cues of a scene moved together by the same time.
  app.post('/api/cues/shift', small, async (request) => {
    const body = asBody(request.body);
    if (!Array.isArray(body.cueIds) || body.cueIds.length < 1 || body.cueIds.length > 500) throw badRequest('invalid_cueIds');
    const cueIds = [...new Set(body.cueIds.map((c: unknown) => checkId(c)))];
    const deltaMs = optInt(body, 'deltaMs', -MAX_SCENE_MS, MAX_SCENE_MS);
    if (deltaMs === undefined) throw badRequest('invalid_deltaMs');
    return segmentWrite(request, 'cue', cueIds[0]!, async (tx) => {
      await shiftCues(tx, cueIds, deltaMs);
    });
  });

  // Splitting a cue at a moment (from its start); the text is divided at `textAt`, or where the cut falls in the audio.
  // `text`: the text as being edited (it replaces the cue's text before the split).
  app.post('/api/cues/:id/split', { ...auth, bodyLimit: 65536 }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const atMs = optInt(body, 'atMs', 1, MAX_SCENE_MS);
    if (atMs === undefined) throw badRequest('invalid_atMs');
    const textAt = optInt(body, 'textAt', 0, 20000);
    const text = 'text' in body ? readCuePatch({ text: body.text }).text : undefined;
    const result = await segmentWrite(request, 'cue', id, async (tx) => {
      const whole = text ?? (await cueRow(tx, id)).textMd;
      const created = await splitCue(tx, id, atMs, { textAt, text, id: await idFor(has(tx, cue), givenId(body)) });
      await onCueSplit(tx, await cueRow(tx, id), await cueRow(tx, created), whole, userId(request));
      return { created };
    }, false, 'script.translate');
    return reply.code(201).send(result);
  });

  // Moves the cut between a cue and the next one of the same audio: the first ends `deltaMs` later (earlier when negative), the second starts there.
  app.post('/api/cues/:id/move-cut', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const deltaMs = optInt(asBody(request.body), 'deltaMs', -MAX_SCENE_MS, MAX_SCENE_MS);
    if (deltaMs === undefined) throw badRequest('invalid_deltaMs');
    return segmentWrite(request, 'cue', id, (tx) => moveCut(tx, id, deltaMs));
  });

  app.post('/api/cues/:id/merge-next', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return segmentWrite(request, 'cue', id, async (tx) => {
      const gone = await mergeableNext(tx, id);
      await mergeCueWithNext(tx, id);
      if (gone) await onCueMerged(tx, await cueRow(tx, id), gone.id, gone.textMd);
    }, false, 'script.translate');
  });

  app.post('/api/cues/:id/move', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const sceneId = checkId(body.sceneId);
    const afterCueId = body.afterCueId === undefined || body.afterCueId === null ? null : checkId(body.afterCueId);
    return segmentWrite(request, 'cue', id, async (tx) => {
      const moved = await moveCue(tx, id, sceneId, afterCueId);
      await onCueMoved(tx, moved);
    }, true);
  });

  // ---- clips ------------------------------------------------------------------------

  async function cueOfClip(clipId: string): Promise<string> {
    const row = (await withDb((db) => db.select({ cueId: clip.cueId }).from(clip).where(eq(clip.id, clipId)).limit(1)))[0];
    if (!row) throw new HttpError(404, 'not_found');
    return row.cueId;
  }

  /**
   * Takes of earlier editions for a cue (Bible, section 5, Editions): every ancestor edition, nearest first, with all the
   * takes of the cue linked to this one there; the one each plays is marked.
   */
  app.get('/api/cues/:id/earlier-takes', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      await accessToEntity(db, userId(request), 'cue', id);
      const out: { edition: string; cueId: string; takes: { id: string; origin: string; createdAt: string; path: string; chosen: boolean }[] }[] = [];
      let at = (await db.select({ src: cue.sourceId }).from(cue).where(eq(cue.id, id)).limit(1))[0]?.src ?? null;
      const seen = new Set<string>();
      while (at && !seen.has(at)) {
        seen.add(at);
        const row = (await db.select({ id: cue.id, src: cue.sourceId, clipId: cue.clipId, lang: edition.language, title: edition.title })
          .from(cue).innerJoin(scene, eq(scene.id, cue.sceneId)).innerJoin(segment, eq(segment.id, scene.segmentId))
          .innerJoin(chapter, eq(chapter.id, segment.chapterId)).leftJoin(edition, eq(edition.id, chapter.editionId))
          .where(eq(cue.id, at)).limit(1))[0];
        if (!row) break; // the source cue was removed: the chain ends
        const takes = await db.select({ id: clip.id, origin: clip.origin, createdAt: clip.createdAt, path: asset.path })
          .from(clip).innerJoin(asset, eq(asset.id, clip.assetId)).where(eq(clip.cueId, row.id)).orderBy(asc(clip.number));
        out.push({ edition: `${row.lang ?? ''} - ${row.title ?? ''}`, cueId: row.id,
          takes: takes.map((k) => ({ id: k.id, origin: k.origin, createdAt: k.createdAt.toISOString(), path: k.path, chosen: k.id === row.clipId })) });
        at = row.src;
      }
      return { editions: out };
    });
  });

  /** Picks a take of an earlier edition: a pointer take of this cue on the same file (no file is copied), chosen. */
  app.post('/api/cues/:id/clips/from', small, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const fromId = checkId(asBody(request.body).clipId);
    const result = await segmentWrite(request, 'cue', id, async (tx) => {
      const k = (await tx.select().from(clip).where(eq(clip.id, fromId)).limit(1))[0];
      if (!k) throw new HttpError(404, 'not_found');
      // Only a take of the same media project that the user can see.
      const here = await accessToEntity(tx, userId(request), 'cue', id);
      const there = await accessToEntity(tx, userId(request), 'cue', k.cueId);
      if (here.projectId !== there.projectId) throw new HttpError(404, 'not_found');
      const created = await addClip(tx, id, { assetId: k.assetId, offsetMs: k.offsetMs, lengthMs: k.lengthMs, choose: true, origin: k.origin, createdBy: userId(request) });
      await tx.update(clip).set({ sourceClipId: k.sourceClipId ?? k.id, gainDb: k.gainDb, fadeInMs: k.fadeInMs, fadeOutMs: k.fadeOutMs, speed: k.speed, pitchCents: k.pitchCents }).where(eq(clip.id, created));
      return { created };
    }, false, 'take.add');
    return reply.code(201).send(result);
  });

  app.post('/api/cues/:id/clips', small, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const assetId = checkId(body.assetId);
    const offsetMs = optInt(body, 'offsetMs', 0, MAX_SCENE_MS);
    const lengthMs = optInt(body, 'lengthMs', 100, MAX_SCENE_MS);
    const keepCueLength = optBool(body, 'keepCueLength');
    const choose = optBool(body, 'choose');
    let origin: ClipOrigin = 'uploaded'; // this route takes a file from the library
    if ('origin' in body) {
      if (typeof body.origin !== 'string' || !CLIP_ORIGIN_LIST.includes(body.origin)) throw badRequest('invalid_origin');
      origin = body.origin as ClipOrigin;
    }
    // A take chosen from the library is levelled like a new recording (lane levels).
    const projectId = await withDb(async (db) => (await accessToEntity(db, userId(request), 'cue', id, { need: 'take.add' })).projectId);
    const level = await autoLevel(projectId, id, await assetLoudness(projectId, assetId));
    const result = await segmentWrite(request, 'cue', id, async (tx) => ({
      created: await addClip(tx, id, { assetId, offsetMs, lengthMs, keepCueLength, choose, origin, level, createdBy: userId(request) }),
    }), false, 'take.add');
    return reply.code(201).send(result);
  });

  app.patch('/api/clips/:id', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const patch: ClipPatch = {};
    const offsetMs = optInt(body, 'offsetMs', 0, MAX_SCENE_MS);
    if (offsetMs !== undefined) patch.offsetMs = offsetMs;
    const lengthMs = optInt(body, 'lengthMs', 100, MAX_SCENE_MS);
    if (lengthMs !== undefined) patch.lengthMs = lengthMs;
    const fadeInMs = optInt(body, 'fadeInMs', 0, MAX_SCENE_MS);
    if (fadeInMs !== undefined) patch.fadeInMs = fadeInMs;
    const fadeOutMs = optInt(body, 'fadeOutMs', 0, MAX_SCENE_MS);
    if (fadeOutMs !== undefined) patch.fadeOutMs = fadeOutMs;
    const loops = optInt(body, 'loops', -1, 99);
    if (loops !== undefined) patch.loops = loops;
    if ('gainDb' in body) {
      if (typeof body.gainDb !== 'number' || !Number.isFinite(body.gainDb) || body.gainDb < -60 || body.gainDb > LEVEL_MAX_DB) throw badRequest('invalid_gainDb');
      patch.gainDb = body.gainDb;
    }
    if ('speed' in body) {
      if (typeof body.speed !== 'number' || !Number.isFinite(body.speed) || body.speed < SPEED_MIN || body.speed > SPEED_MAX) throw badRequest('invalid_speed');
      patch.speed = Math.round(body.speed * 100) / 100;
    }
    const pitchCents = optInt(body, 'pitchCents', -PITCH_MAX_CENTS, PITCH_MAX_CENTS);
    if (pitchCents !== undefined) patch.pitchCents = pitchCents;
    for (const [key, kind] of [['volumePoints', 'level'], ['speedPoints', 'speed'], ['pitchPoints', 'pitch']] as const) {
      if (!(key in body)) continue;
      const points = cleanPoints(body[key], MAX_SCENE_MS, kind);
      if (points === undefined) throw badRequest(`invalid_${key}`);
      patch[key] = points;
    }
    const cueId = await cueOfClip(id);
    return segmentWrite(request, 'cue', cueId, async (tx) => {
      await updateClip(tx, id, patch);
    }, false, 'take.edit');
  });

  /** The uploaded bytes of a recording. */
  const recordingOf = (body: unknown): Buffer => {
    if (!Buffer.isBuffer(body)) throw badRequest('invalid_body', 'Send the recording as application/octet-stream.');
    return body;
  };

  /** Stores a recording (or, with `upload`, an uploaded file) under Storyline, attaches it to the cue as its next take and chooses it. */
  async function storeRecording(request: { account?: { id: string }; query: unknown; log: { error(o: unknown): void } }, id: string, data: Buffer, upload?: { ext: string }) {
    const capture = upload ? null : captureOf(request.query as Record<string, unknown>);
    const { projectId, folder, name } = await withDb(async (db) => {
      const access = await accessToEntity(db, userId(request), 'cue', id, { need: 'take.add' });
      refuseLyrics(await cueRow(db as unknown as Tx, id)); // before the file is stored
      const where = await storylineName(db, id, upload ? 'U' : 'R');
      return { projectId: access.projectId, folder: where.folder, name: where.base + (upload ? upload.ext : isWav(data) ? '.wav' : '.mp3') };
    });
    const loudness = await measureBytes(data); // before the file joins the encoding queue
    const stored = await withDb((db) => storeFile(db, { projectId, folder, name, data, only: ['audio'], maxBytes: MAX_UPLOAD }));
    if (loudness) await saveLoudness(stored.asset.id, loudness);
    // Before the encoding starts: the worker adds to the media info it finds.
    if (capture) await withDb((db) => db.update(asset).set({ mediaInfo: { ...((stored.asset.mediaInfo ?? {}) as Record<string, unknown>), capture } }).where(eq(asset.id, stored.asset.id)));
    if (!stored.duplicate) undoNote(request, { made: [stored.asset.id] });
    if (stored.asset.status === 'pending') kickAudioJobs(request.log as Parameters<typeof kickAudioJobs>[0]);
    const level = await autoLevel(projectId, id, loudness);
    return segmentWrite(request, 'cue', id, async (tx) => {
      const created = await addClip(tx, id, { assetId: stored.asset.id, keepCueLength: false, choose: true, origin: upload ? 'uploaded' : 'human-recorded', level, createdBy: userId(request) });
      await learnSpeechRate(tx, id, created); // a speech take teaches the project how fast it is spoken
      return { created, path: stored.asset.path };
    });
  }

  /**
   * A take recorded in the browser (a 24-bit WAV master, from which the worker derives the MP3 copy and the peaks; an MP3 is still accepted): stored under Storyline with the naming scheme, attached to the
   * cue as its next take and chosen. The cue then lasts as long as the take.
   */
  app.post('/api/cues/:id/recording', { onRequest: authenticate(), bodyLimit: MAX_UPLOAD + 4096 }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    return reply.code(201).send(await storeRecording(request, id, recordingOf(request.body)));
  });

  /**
   * "Remove background noise" in the review dialog after a recording (2026-12-20): the take, cleaned by ElevenLabs'
   * voice isolator, sent back to the browser to compare with the original. Nothing is stored; the author saves one of the two.
   * `cueId` for a take of an existing cue, `sceneId` for "Record cue" (the cue is made when the take is saved).
   */
  app.post('/api/audio-isolation', { onRequest: authenticate(), bodyLimit: MAX_UPLOAD + 4096 }, async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const [kind, id] = q.cueId ? ['cue', checkId(q.cueId)] as const : ['scene', checkId(q.sceneId)] as const;
    const data = recordingOf(request.body);
    const projectId = await withDb(async (db) => (await accessToEntity(db, userId(request), kind, id, { need: 'ai.generate' })).projectId);
    const { client } = await elevenLabs(userId(request), projectId);
    const clean = await client.isolate({ name: isWav(data) ? 'take.wav' : 'take.mp3', data, type: isWav(data) ? 'audio/wav' : 'audio/mpeg' });
    return reply.header('content-type', clean.contentType).header('cache-control', 'no-store').send(clean.data);
  });

  /**
   * "Upload file…" in a cue's audio menu (2026-12-01): an audio file from the author's computer, stored under Storyline
   * like a recording (kind U) and chosen. `name` is the file's own name, for its extension.
   */
  app.post('/api/cues/:id/upload', { onRequest: authenticate(), bodyLimit: MAX_UPLOAD + 4096 }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const name = String((request.query as Record<string, unknown>).name ?? '');
    const ext = /\.[A-Za-z0-9]{1,5}$/.exec(name)?.[0]?.toLowerCase();
    if (!ext) throw badRequest('invalid_name', 'The file name needs an extension, such as .wav or .mp3.');
    return reply.code(201).send(await storeRecording(request, id, recordingOf(request.body), { ext }));
  });

  /**
   * "Record cue": a new speech cue without a character, made from a recording (placed after `afterCueId`, or first in
   * the scene). If the recording cannot be stored, no cue is left behind. The text is filled in by `transcribe`.
   */
  app.post('/api/scenes/:id/record-cue', { onRequest: authenticate(), bodyLimit: MAX_UPLOAD + 4096 }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const data = recordingOf(request.body);
    const after = (request.query as Record<string, unknown>).afterCueId;
    const afterCueId = after === undefined || after === '' ? null : checkId(after);
    const { cueId } = await segmentWrite(request, 'scene', id, async (tx) => {
      const created = await insertCue(tx, id, { afterCueId, type: 'speech', characterId: null, text: '' }, userId(request));
      await onCueCreated(tx, created, userId(request));
      return { cueId: created.id };
    }) as unknown as { cueId: string };
    try {
      return reply.code(201).send({ ...(await storeRecording(request, cueId, data)), cueId });
    } catch (e) {
      await segmentWrite(request, 'cue', cueId, async (tx) => { await deleteCue(tx, cueId); return {}; }).catch((x) => request.log.error(x));
      throw e;
    }
  });

  /**
   * Writes the words of a speech cue's chosen take into its text. Only an empty text is filled: nothing is overwritten.
   * With `preview`, nothing is written: the words are returned, for the text field of a cue being edited.
   */
  app.post('/api/cues/:id/transcribe', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const preview = (request.body as { preview?: unknown } | null)?.preview === true;
    const row = await withDb(async (db) => {
      await accessToEntity(db, userId(request), 'cue', id, { edit: true });
      return (await db.select({ type: cue.type, text: cue.textMd, clipId: clip.id, origin: clip.origin, a: asset, language: sql<string>`COALESCE(${edition.language}, ${project.language})` })
        .from(cue)
        .leftJoin(clip, eq(clip.id, cue.clipId))
        .leftJoin(asset, eq(asset.id, clip.assetId))
        .innerJoin(scene, eq(scene.id, cue.sceneId))
        .innerJoin(segment, eq(segment.id, scene.segmentId))
        .innerJoin(chapter, eq(chapter.id, segment.chapterId))
        .innerJoin(project, eq(project.id, chapter.projectId))
        .leftJoin(edition, eq(edition.id, chapter.editionId))
        .where(eq(cue.id, id))
        .limit(1))[0]!;
    });
    if (row.type !== 'speech') throw badRequest('speech_only', 'Only speech cues can be transcribed.');
    if (!preview && row.text.trim()) throw new HttpError(409, 'has_text', 'The cue already has text; clear it first.');
    if (!row.clipId || !row.a) throw badRequest('no_take', 'This cue has no audio to transcribe.');
    const { client } = await elevenLabs(userId(request), row.a.projectId);
    // A take just recorded may still be encoding: until it is ready, the master is sent instead of the MP3 copy.
    const source = row.a.status === 'ready' ? row.a : { ...row.a, lightweightPath: null };
    const text = (await client.transcribe(await assetAudio(source), row.language.split('-')[0]!.toLowerCase())).slice(0, 20000);
    if (!text) throw new HttpError(422, 'no_speech', 'No words were found in the recording.');
    if (preview) return { text };
    return segmentWrite(request, 'cue', id, async (tx, _segmentId, undoLater) => {
      // Text typed while the transcription was running wins.
      const now = (await tx.select({ text: cue.textMd }).from(cue).where(eq(cue.id, id)).limit(1))[0]!;
      if (now.text.trim()) return {};
      await updateCue(tx, id, { text });
      if (row.origin === 'human-recorded') await learnSpeechRate(tx, id, row.clipId!);
      // The take was named "untitled" (the cue had no text): it takes the cue's first words.
      const r = await renameTakesToText(tx, id);
      undoLater(r.undo);
      return r.renamed ? { renamedTakes: r.renamed } : {};
    });
  });

  /** Stores a generated take under Storyline as the cue's next take (chosen or not), with its generation record. */
  async function storeGenerated(request: { account?: { id: string }; log: { error(o: unknown): void } }, id: string, projectId: string, made: Generated, choose: boolean) {
    const { folder, name } = await withDb(async (db) => {
      const where = await storylineName(db, id, takeKind(made.origin));
      return { folder: where.folder, name: `${where.base}.${made.ext}` };
    });
    const loudness = await measureBytes(made.data);
    const stored = await withDb((db) => storeFile(db, { projectId, folder, name, data: made.data, only: ['audio'], maxBytes: MAX_UPLOAD }));
    if (loudness) await saveLoudness(stored.asset.id, loudness);
    if (!stored.duplicate) undoNote(request, { made: [stored.asset.id] });
    if (stored.asset.status === 'pending') kickAudioJobs(request.log as Parameters<typeof kickAudioJobs>[0]);
    const level = await autoLevel(projectId, id, loudness);
    return segmentWrite(request, 'cue', id, async (tx) => {
      const created = await addClip(tx, id, { assetId: stored.asset.id, keepCueLength: !choose, choose, origin: made.origin, level, createdBy: userId(request) });
      await tx.insert(generation).values({ id: newUlid(), projectId, clipId: created, ...made.record, createdByUserId: userId(request), createdAt: new Date() });
      return { created, path: stored.asset.path, characterCost: made.record.characterCost };
    });
  }

  /**
   * The Voice panel's sample: the cue spoken by a character's voice with the panel's settings, saved or not
   * (Bible, decision log 2026-11-21). The take waits in memory until it is kept (✓) or dropped (×).
   */
  app.post('/api/cues/:id/generate/try', { onRequest: authenticate(), bodyLimit: 8192 }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const b = asBody(request.body);
    const characterId = checkId(b.characterId);
    const direction = optString(b, 'voiceDirection', 2000, { allowNull: true }) ?? null;
    const settings = 'voiceSettings' in b ? parseVoiceSettings(b.voiceSettings) : null;
    const { projectId, voiceId } = await withDb(async (db) => {
      const access = await accessToEntity(db, userId(request), 'cue', id, { edit: true });
      const ch = (await db.select({ voiceId: character.voiceId, projectId: character.projectId }).from(character).where(eq(character.id, characterId)).limit(1))[0];
      if (!ch || ch.projectId !== access.projectId) throw badRequest('invalid_characterId');
      if (!ch.voiceId) throw new HttpError(409, 'no_voice', 'Choose, create or clone a voice first.');
      const c = (await db.select({ type: cue.type }).from(cue).where(eq(cue.id, id)).limit(1))[0];
      if (c?.type !== 'speech') throw badRequest('speech_only', 'Select a speech cue in the script to hear it in this voice.');
      return { projectId: access.projectId, voiceId: ch.voiceId };
    });
    const made = await withDb((db) => generateForCue(db, userId(request), id, {
      mode: 'text', direction: null, context: b.context === true, sourceClipId: null, removeNoise: false, override: { voiceId, direction, settings },
    }));
    const pid = newUlid();
    holdTake({ id: pid, userId: userId(request), cueId: id, projectId, made, contentType: made.ext === 'wav' ? 'audio/wav' : 'audio/mpeg' });
    return reply.code(201).send({ pendingId: pid });
  });

  app.get('/api/pending-takes/:pid', auth, async (request, reply) => {
    const t = pendingTake(checkId((request.params as { pid: string }).pid), userId(request));
    return reply.header('content-type', t.contentType).header('cache-control', 'private, no-store').send(t.made.data);
  });

  app.delete('/api/pending-takes/:pid', auth, async (request) => {
    const pid = checkId((request.params as { pid: string }).pid);
    pendingTake(pid, userId(request));
    dropTake(pid);
    return { ok: true };
  });

  /**
   * "Regenerate speeches with this voice" (Bible, decision log 2026-11-23): the character's speech cues in script
   * order, with where they are, the start of their text, their length in characters and their takes.
   */
  app.get('/api/characters/:id/speech-cues', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      const access = await accessToEntity(db, userId(request), 'character', id, { need: 'project.view' });
      const ed = await resolveEdition(db, access.projectId, (request.query as { edition?: string }).edition);
      const rows = await db
        .select({ cueId: cue.id, text: cue.textMd, clipId: cue.clipId, chapterPos: chapter.position, chapterTitle: chapter.title, appendix: chapter.appendix,
          segmentPos: segment.position, segmentTitle: segment.title, scenePos: scene.position, sceneLabel: scene.label })
        .from(cue).innerJoin(scene, eq(scene.id, cue.sceneId)).innerJoin(segment, eq(segment.id, scene.segmentId))
        .innerJoin(chapter, eq(chapter.id, segment.chapterId)).innerJoin(lane, eq(lane.id, cue.laneId))
        .where(and(eq(chapter.projectId, access.projectId), eq(chapter.editionId, ed.id), eq(cue.characterId, id), eq(cue.type, 'speech')))
        .orderBy(asc(chapter.position), asc(segment.position), asc(scene.position), asc(cue.startMs), asc(lane.position));
      const ids = rows.map((r) => r.cueId);
      const clips = ids.length ? await db.select({ cueId: clip.cueId, id: clip.id, origin: clip.origin, assetId: clip.assetId, createdAt: clip.createdAt }).from(clip).where(inArray(clip.cueId, ids)).orderBy(asc(clip.number)) : [];
      const appendixes = await appendixesOf(db, ed.id, access.projectId);
      return {
        cues: rows.map((r) => {
          const mine = clips.filter((k) => k.cueId === r.cueId);
          const spoken = spokenText(r.text);
          return {
            cueId: r.cueId, chapter: { index: chapterIndexLabel(r.chapterPos, r.appendix, appendixes), title: r.chapterTitle },
            segment: { position: r.segmentPos, title: r.segmentTitle }, scene: { position: r.scenePos, label: r.sceneLabel },
            text: spoken, chars: spoken.length, takes: mine.length,
            generatedTakes: mine.filter((k) => k.origin === 'generated' || k.origin === 'voice-converted').length,
            chosenOrigin: mine.find((k) => k.id === r.clipId)?.origin ?? null,
            clipId: r.clipId, clips: mine.map((k) => ({ id: k.id, origin: k.origin, assetId: k.assetId, createdAt: k.createdAt })),
          };
        }),
      };
    });
  });

  /** Generates one cue with a character's voice and the given settings, and stores the take (chosen unless `choose: false`). */
  app.post('/api/cues/:id/generate/with', { onRequest: authenticate(), bodyLimit: 8192 }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const b = asBody(request.body);
    const characterId = checkId(b.characterId);
    const direction = optString(b, 'voiceDirection', 2000, { allowNull: true }) ?? null;
    const settings = 'voiceSettings' in b ? parseVoiceSettings(b.voiceSettings) : null;
    const { projectId, voiceId } = await withDb(async (db) => {
      const access = await accessToEntity(db, userId(request), 'cue', id, { edit: true });
      const ch = (await db.select({ voiceId: character.voiceId, projectId: character.projectId }).from(character).where(eq(character.id, characterId)).limit(1))[0];
      if (!ch || ch.projectId !== access.projectId) throw badRequest('invalid_characterId');
      if (!ch.voiceId) throw new HttpError(409, 'no_voice', 'Choose, create or clone a voice first.');
      const c = (await db.select({ type: cue.type }).from(cue).where(eq(cue.id, id)).limit(1))[0];
      if (c?.type !== 'speech') throw badRequest('speech_only', 'Only speech cues can be spoken.');
      return { projectId: access.projectId, voiceId: ch.voiceId };
    });
    const made = await withDb((db) => generateForCue(db, userId(request), id, {
      mode: 'text', direction: null, context: b.context === true, sourceClipId: null, removeNoise: false, override: { voiceId, direction, settings },
    }));
    return reply.code(201).send(await storeGenerated(request, id, projectId, made, b.choose !== false));
  });

  /** Keeps a tried take as the cue's next take; `choose` makes the cue play it. */
  app.post('/api/pending-takes/:pid/keep', small, async (request, reply) => {
    const pid = checkId((request.params as { pid: string }).pid);
    const t = pendingTake(pid, userId(request));
    const choose = asBody(request.body).choose !== false;
    await withDb((db) => accessToEntity(db, userId(request), 'cue', t.cueId, { edit: true }));
    const result = await storeGenerated(request, t.cueId, t.projectId, t.made, choose);
    dropTake(pid);
    return reply.code(201).send(result);
  });

  /**
   * Generate audio (Bible, decision log 2026-11-20): `mode: text` makes speech, a sound effect or music from the cue's text
   * (with optional `direction` and, for speech, `context`); `mode: take` runs the voice changer on one of the cue's takes
   * (`sourceClipId`, default the chosen one). The result is stored under Storyline, added as the next take and chosen.
   */
  app.post('/api/cues/:id/generate', { onRequest: authenticate(), bodyLimit: 8192 }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const mode = body.mode === 'take' ? 'take' : body.mode === 'text' ? 'text' : null;
    if (!mode) throw badRequest('invalid_mode');
    const direction = optString(body, 'direction', 500, { allowNull: true }) ?? null;
    const sourceClipId = typeof body.sourceClipId === 'string' ? checkId(body.sourceClipId) : null;
    const input = { mode, direction: direction || null, context: body.context === true, sourceClipId, removeNoise: body.removeNoise === true } as const;
    const projectId = await withDb(async (db) => (await accessToEntity(db, userId(request), 'cue', id, { edit: true })).projectId);
    const made = await withDb((db) => generateForCue(db, userId(request), id, input));
    const result = await storeGenerated(request, id, projectId, made, true);
    return reply.code(201).send(result);
  });

  // ---- sound-effect cues: settings, variations, keeping some as takes (Bible, decision log 2026-11-20) ----

  const sfxCue = async (request: { account?: { id: string } }, id: string, edit = true) => withDb(async (db) => {
    const access = await accessToEntity(db, userId(request), 'cue', id, { edit });
    const c = (await db.select({ type: cue.type }).from(cue).where(eq(cue.id, id)).limit(1))[0];
    if (c?.type !== 'sfx') throw badRequest('not_sfx', 'This cue is not a sound effect.');
    return access.projectId;
  });

  app.get('/api/cues/:id/sfx', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    await sfxCue(request, id, false);
    return withDb((db) => sfxSettings(db, id));
  });

  app.put('/api/cues/:id/sfx', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const projectId = await sfxCue(request, id);
    const settings = parseSfxSettings(asBody(request.body));
    await inTransaction(async (tx) => { await saveSfxSettings(tx, id, settings); await touchProject(tx, projectId, userId(request)); });
    return { ...settings, saved: true };
  });

  /** Saves the settings and generates 1 to 4 variations; they wait (30 minutes) until some are kept. */
  app.post('/api/cues/:id/sfx/generate', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const projectId = await sfxCue(request, id);
    const b = asBody(request.body);
    const settings = parseSfxSettings(b);
    const count = typeof b.variations === 'number' && Number.isInteger(b.variations) && b.variations >= 1 && b.variations <= MAX_VARIATIONS ? b.variations : 1;
    await inTransaction(async (tx) => { await saveSfxSettings(tx, id, settings); await touchProject(tx, projectId, userId(request)); });
    return generateVariations({ cueId: id, projectId, userId: userId(request), settings, count });
  });

  app.get('/api/sfx-variations/:vid', auth, async (request, reply) => {
    const v = variation(checkId((request.params as { vid: string }).vid), userId(request));
    return reply.header('content-type', v.contentType).header('cache-control', 'private, no-store').send(v.data);
  });

  /** Keeps chosen variations as the cue's next takes (under Storyline); `chosen` names the one the cue plays. */
  app.post('/api/cues/:id/sfx/keep', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const projectId = await sfxCue(request, id);
    const b = asBody(request.body);
    const ids = Array.isArray(b.variationIds) ? b.variationIds : [];
    if (!ids.length || ids.length > MAX_VARIATIONS * 5 || !ids.every((x) => typeof x === 'string')) throw badRequest('invalid_variationIds', 'Choose at least one variation to keep.');
    const vs = (ids as string[]).map((v) => variation(checkId(v), userId(request)));
    if (vs.some((v) => v.cueId !== id)) throw badRequest('invalid_variationIds', 'A variation belongs to another cue.');
    const chosen = typeof b.chosen === 'string' && ids.includes(b.chosen) ? b.chosen : vs[0]!.id;
    const kept: { v: (typeof vs)[number]; assetId: string; path: string; level: Awaited<ReturnType<typeof autoLevel>> }[] = [];
    for (const v of vs) {
      const { folder, name } = await withDb(async (db) => {
        const where = await storylineName(db, id, 'G', kept.length);
        return { folder: where.folder, name: `${where.base}.${v.ext}` };
      });
      const loudness = await measureBytes(v.data);
      const st = await withDb((db) => storeFile(db, { projectId, folder, name, data: v.data, only: ['audio'], maxBytes: MAX_UPLOAD }));
      if (!st.duplicate) undoNote(request, { made: [st.asset.id] });
      if (loudness) await saveLoudness(st.asset.id, loudness);
      kept.push({ v, assetId: st.asset.id, path: st.asset.path, level: await autoLevel(projectId, id, loudness) });
    }
    kickAudioJobs(request.log);
    const result = await segmentWrite(request, 'cue', id, async (tx) => {
      const created: string[] = [];
      for (const k of kept) {
        const clipId = await addClip(tx, id, { assetId: k.assetId, keepCueLength: k.v.id !== chosen, choose: k.v.id === chosen, origin: 'generated', level: k.level, createdBy: userId(request) });
        await tx.insert(generation).values({
          id: newUlid(), projectId, clipId, kind: 'sfx', model: k.v.settings.model, voiceId: null, textSent: k.v.settings.prompt, direction: null,
          settings: { durationMs: k.v.settings.durationMs, loop: k.v.settings.loop, promptInfluence: k.v.settings.promptInfluence },
          sourceClipId: null, outputFormat: k.v.outputFormat, context: false, requestId: k.v.requestId, characterCost: k.v.characterCost,
          createdByUserId: userId(request), createdAt: new Date(),
        });
        created.push(clipId);
      }
      return { created, paths: kept.map((k) => k.path) };
    });
    for (const k of kept) dropVariation(k.v.id);
    return result;
  });

  // Takes the clip off its cue. With `?deleteAsset=1` the file goes from the library to the Trash too, unless
  // something else still uses it (another cue, a note, a picture): then it stays, and `assetKept` says why.
  /** The editions other than the take's own that use its file, and whether the take is a pointer (its file belongs elsewhere). */
  async function fileElsewhere(q: Q, clipId: string): Promise<{ pointer: boolean; editions: string[] }> {
    const k = (await q.select({ assetId: clip.assetId, cueId: clip.cueId, src: clip.sourceClipId }).from(clip).where(eq(clip.id, clipId)).limit(1))[0];
    if (!k) return { pointer: false, editions: [] };
    const editionOf = (cueCol: typeof clip.cueId) => q.select({ e: chapter.editionId, lang: edition.language, title: edition.title, cueId: cue.id }).from(cue)
      .innerJoin(scene, eq(scene.id, cue.sceneId)).innerJoin(segment, eq(segment.id, scene.segmentId)).innerJoin(chapter, eq(chapter.id, segment.chapterId))
      .leftJoin(edition, eq(edition.id, chapter.editionId)).where(inArray(cue.id, q.select({ c: cueCol }).from(clip).where(eq(clip.assetId, k.assetId))));
    const uses = await editionOf(clip.cueId);
    const mine = uses.find((u) => u.cueId === k.cueId)?.e ?? null;
    const others = [...new Set(uses.filter((u) => u.e !== mine).map((u) => `${u.lang ?? ''} - ${u.title ?? ''}`))];
    return { pointer: !!k.src, editions: others };
  }

  app.get('/api/clips/:id/elsewhere', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      await accessToEntity(db, userId(request), 'cue', await cueOfClip(id));
      return fileElsewhere(db, id);
    });
  });

  app.delete('/api/clips/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const withAsset = (request.query as Record<string, unknown>).deleteAsset === '1';
    const cueId = await cueOfClip(id);
    let gone: AssetRow | null = null;
    if (withAsset) { // the file's other takes go too, wherever they are
      const others = await withDb(async (db) => {
        const held = (await db.select({ a: clip.assetId }).from(clip).where(eq(clip.id, id)).limit(1))[0];
        return held ? db.select({ s: scene.segmentId }).from(clip).innerJoin(cue, eq(cue.id, clip.cueId)).innerJoin(scene, eq(scene.id, cue.sceneId)).where(eq(clip.assetId, held.a)) : [];
      });
      undoNote(request, { segments: others.map((o) => o.s) });
    }
    const result = await segmentWrite(request, 'cue', cueId, async (tx) => {
      const held = (await tx.select({ assetId: clip.assetId }).from(clip).where(eq(clip.id, id)).limit(1))[0];
      // A file another edition uses, or one this take only points at, never leaves the library from here.
      const elsewhere = withAsset ? await fileElsewhere(tx, id) : { pointer: false, editions: [] };
      if (withAsset && (elsewhere.pointer || elsewhere.editions.length)) {
        throw new HttpError(409, 'used_by_other_editions', elsewhere.pointer
          ? 'This take uses a file of an earlier edition: it can only be removed from the cue.'
          : `Other editions use this file (${elsewhere.editions.join(', ')}): it can only be removed from the cue.`);
      }
      await removeClip(tx, id);
      if (!withAsset || !held) return;
      const a = (await tx.select().from(asset).where(eq(asset.id, held.assetId)).limit(1))[0];
      if (!a) return;
      const usage = (await usageOf(tx, a.projectId, [a.id])).get(a.id);
      if (usage) return { assetDeleted: false, assetKept: usage };
      await tx.delete(clip).where(eq(clip.assetId, a.id)); // only alternatives can be left (see usageOf)
      await tx.delete(asset).where(eq(asset.id, a.id));
      gone = a;
      undoNote(request, { trashed: [a.id] });
      return { assetDeleted: true };
    }, false, 'take.edit');
    if (gone) { const g: AssetRow = gone; await withDb((db) => trashFile(db, g, userId(request))).catch((e) => request.log.error(e)); }
    return result;
  });

  /** What the take's (i) shows: its file and where the audio came from. */
  app.get('/api/clips/:id/info', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const cueId = await cueOfClip(id);
    return withDb(async (db) => {
      await accessToEntity(db, userId(request), 'cue', cueId);
      const row = (await db.select({ k: clip, path: asset.path, mediaInfo: asset.mediaInfo, by: user.displayName }).from(clip).innerJoin(asset, eq(asset.id, clip.assetId))
        .leftJoin(user, eq(user.id, clip.createdByUserId)).where(eq(clip.id, id)).limit(1))[0];
      if (!row) throw new HttpError(404, 'not_found');
      const g = (await db.select().from(generation).where(eq(generation.clipId, id)).orderBy(desc(generation.createdAt)).limit(1))[0];
      let source: { assetId: string; path: string } | null = null;
      if (g?.kind === 'voice_change') {
        // Takes converted before the source file was kept still point at the source take, while it exists.
        const sourceId = g.sourceAssetId ?? (g.sourceClipId ? (await db.select({ a: clip.assetId }).from(clip).where(eq(clip.id, g.sourceClipId)).limit(1))[0]?.a : undefined);
        if (sourceId) source = (await db.select({ assetId: asset.id, path: asset.path }).from(asset).where(eq(asset.id, sourceId)).limit(1))[0] ?? null;
      }
      return {
        origin: row.k.origin, createdAt: row.k.createdAt.toISOString(), file: { assetId: row.k.assetId, path: row.path },
        by: row.by ?? null,
        capture: (row.mediaInfo as { capture?: unknown } | null)?.capture ?? null,
        generation: g ? { kind: g.kind, textSent: g.textSent, direction: g.direction, source } : null,
      };
    });
  });

  /** Chooses the clip a cue plays; `clipId: null` chooses none. */
  app.post('/api/cues/:id/choose-clip', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const clipId = body.clipId === null ? null : checkId(body.clipId);
    return segmentWrite(request, 'cue', id, async (tx) => {
      await chooseClip(tx, id, clipId);
    }, false, 'take.edit');
  });

  app.delete('/api/cues/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    // Removed from the script, a cue is kept with its versions, to be put back; with `forever` it is gone, and undo does not bring it back.
    const forever = (request.query as Record<string, unknown>).forever === '1';
    return segmentWrite(request, 'cue', id, async (tx, segmentId) => {
      const { projectId } = await accessToEntity(tx, userId(request), 'cue', id);
      if (forever) { undoNote(request, { forGood: true }); await eraseCueHistory(tx, id); } else await keepRemoved(tx, id, projectId, segmentId, userId(request));
      await onCueRemoving(tx, id); // the linked cues of other editions wait for translation, muted
      await deleteCue(tx, id);
    });
  });

  app.get('/api/cues/:id/versions', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => { await accessToEntity(db, userId(request), 'cue', id); return { versions: await versionsOf(db, id) }; });
  });

  /** The cues removed from this segment that can be put back. */
  app.get('/api/segments/:id/removed-cues', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => { await accessToEntity(db, userId(request), 'segment', id, { need: 'script.edit' }); return { cues: await removedIn(db, id) }; });
  });
  app.get('/api/segments/:id/removed-cues/:cue/versions', auth, async (request) => {
    const { id, cue: cueId } = request.params as { id: string; cue: string };
    checkId(cueId);
    return withDb(async (db) => {
      await accessToEntity(db, userId(request), 'segment', checkId(id), { need: 'script.edit' });
      if (!(await removedIn(db, id)).some((c) => c.cueId === cueId)) throw new HttpError(404, 'not_found');
      return { versions: await versionsOf(db, cueId) };
    });
  });
  /** Puts one back, into this scene. */
  app.post('/api/scenes/:id/removed-cues/:cue/restore', small, async (request) => {
    const { id, cue: cueId } = request.params as { id: string; cue: string };
    checkId(cueId);
    return segmentWrite(request, 'scene', checkId(id), async (tx, segmentId) => {
      const r = (await tx.select({ s: removedCue.segmentId }).from(removedCue).where(eq(removedCue.cueId, cueId)).limit(1))[0];
      if (r?.s !== segmentId) throw new HttpError(404, 'not_found');
      await restoreRemoved(tx, cueId, id, userId(request));
      return { created: cueId };
    }, true);
  });
  app.delete('/api/segments/:id/removed-cues/:cue', auth, async (request) => {
    const { id, cue: cueId } = request.params as { id: string; cue: string };
    checkId(cueId);
    return inTransaction(async (tx) => {
      await accessToEntity(tx, userId(request), 'segment', checkId(id), { need: 'script.edit' });
      const gone = (await removedIn(tx, id)).find((c) => c.cueId === cueId);
      if (!gone) throw new HttpError(404, 'not_found');
      await eraseCueHistory(tx, cueId);
      return { cues: await removedIn(tx, id) };
    });
  });

  // ---- lanes ------------------------------------------------------------------------

  /** Moves the level of every take on the lane by `deltaDb` (the lane's level slider). */
  app.post('/api/lanes/:id/level', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const span = LEVEL_MAX_DB - LEVEL_MIN_DB;
    if (typeof body.deltaDb !== 'number' || !Number.isFinite(body.deltaDb) || Math.abs(body.deltaDb) > span) throw badRequest('invalid_deltaDb');
    const deltaDb = Math.round(body.deltaDb * 100) / 100;
    const row = (await withDb((db) => db.select({ segmentId: lane.segmentId }).from(lane).where(eq(lane.id, id)).limit(1)))[0];
    if (!row) throw new HttpError(404, 'not_found');
    return segmentWrite(request, 'segment', row.segmentId, async (tx) => {
      await shiftLaneLevel(tx, id, deltaDb);
    });
  });

  /**
   * Balance audio: levels the chosen takes of a scene and/or some lanes of the segment to a loudness per cue type.
   * Body: `{ sceneId?, laneIds?, targets?: { speech, sfx, music } }` (LUFS). Answers the segment and what was done.
   */
  app.post('/api/segments/:id/balance', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const sceneId = body.sceneId === undefined || body.sceneId === null ? undefined : checkId(body.sceneId);
    let laneIds: string[] | undefined;
    if (body.laneIds !== undefined && body.laneIds !== null) {
      if (!Array.isArray(body.laneIds) || body.laneIds.length === 0 || body.laneIds.length > 200) throw badRequest('invalid_laneIds');
      laneIds = body.laneIds.map((l) => checkId(l));
    }
    const targets: BalanceTargets = { ...BALANCE_DEFAULTS };
    if (body.targets !== undefined) {
      const t = body.targets as Record<string, unknown> | null;
      if (!t || typeof t !== 'object') throw badRequest('invalid_targets');
      for (const k of ['speech', 'sfx', 'music'] as const) {
        if (!(k in t)) continue;
        const v = t[k];
        if (typeof v !== 'number' || !Number.isFinite(v) || v < BALANCE_TARGET_MIN || v > BALANCE_TARGET_MAX) throw badRequest(`invalid_target_${k}`);
        targets[k] = v;
      }
    }
    const projectId = await withDb(async (db) => (await accessToEntity(db, userId(request), 'segment', id, { edit: true })).projectId);
    const plan = await planBalance(projectId, id, { sceneId, laneIds }, targets);
    return segmentWrite(request, 'segment', id, async (tx) => {
      for (const c of plan.changes) await tx.update(clip).set({ gainDb: c.gainDb.toFixed(2), levelAuto: c.levelAuto }).where(eq(clip.id, c.clipId));
      return { balanced: { changed: plan.changes.length, unchanged: plan.unchanged, unmeasured: plan.unmeasured, limited: plan.short.length, short: plan.short.slice(0, 200) } };
    });
  });

  /**
   * Balance audio, automate: for the chosen takes of some cues, writes an envelope that lowers the peaks passing the ceiling, and what is around them
   * (a look-ahead limiter drawn as points), added to the envelope they already have. Takes with no peak over the ceiling are left as they are. Body: `{ cueIds: string[] }`.
   */
  app.post('/api/segments/:id/balance-automate', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    if (!Array.isArray(body.cueIds) || body.cueIds.length === 0 || body.cueIds.length > 500) throw badRequest('invalid_cueIds');
    const cueIds = body.cueIds.map((c) => checkId(c));
    await withDb(async (db) => accessToEntity(db, userId(request), 'segment', id, { edit: true }));
    const rows = await withDb((db) => db
      .select({ cueId: cue.id, clipId: clip.id, offsetMs: clip.offsetMs, lengthMs: clip.lengthMs, speed: clip.speed, gainDb: clip.gainDb, volumePoints: clip.volumePoints, data: assetPeaks.data, stepMs: assetPeaks.stepMs })
      .from(cue)
      .innerJoin(scene, eq(scene.id, cue.sceneId))
      .innerJoin(clip, eq(clip.id, cue.clipId))
      .innerJoin(assetPeaks, eq(assetPeaks.assetId, clip.assetId))
      .where(and(eq(scene.segmentId, id), inArray(cue.id, cueIds))));
    const plans = rows.map((r) => {
      const take = { offsetMs: Number(r.offsetMs), lengthMs: Number(r.lengthMs), speed: Number(r.speed), gainDb: Number(r.gainDb) };
      const bars = takeBars(r.data, r.stepMs, take);
      const base = Array.isArray(r.volumePoints) && r.volumePoints.length > 0 ? (r.volumePoints as [number, number][]) : null;
      return { cueId: r.cueId, clipId: r.clipId, env: limitEnvelope(bars.db, bars.at, r.stepMs, take, base) };
    });
    // A take without a peak over the ceiling keeps the envelope it has (nothing is written); one whose waveform is not there yet cannot be read.
    const skipped = [
      ...plans.filter((p) => !p.env).map((p) => ({ cueId: p.cueId, why: 'under' as const })),
      ...cueIds.filter((c) => !rows.some((r) => r.cueId === c)).map((c) => ({ cueId: c, why: 'nopeaks' as const })),
    ];
    return segmentWrite(request, 'segment', id, async (tx) => {
      for (const p of plans) if (p.env) await tx.update(clip).set({ volumePoints: p.env }).where(eq(clip.id, p.clipId));
      return { automated: { takes: plans.filter((p) => p.env).length, skipped } };
    });
  });

  /**
   * Automate Compression: writes the ducking envelope into the lane's takes so that the lane gives way while the listening lanes play.
   * Body: `{ listenLaneIds: string[], settings?: { depthDb, attackMs, releaseMs, mergeMs } }`.
   */
  app.post('/api/lanes/:id/duck', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    if (!Array.isArray(body.listenLaneIds) || body.listenLaneIds.length === 0 || body.listenLaneIds.length > 100) throw badRequest('invalid_listenLaneIds');
    const listen = body.listenLaneIds.map((l) => checkId(l));
    const settings = parseDuckSettings(body.settings);
    const row = (await withDb((db) => db.select({ segmentId: lane.segmentId }).from(lane).where(eq(lane.id, id)).limit(1)))[0];
    if (!row) throw new HttpError(404, 'not_found');
    return segmentWrite(request, 'segment', row.segmentId, async (tx) => ({ ducked: await duckLane(tx, id, listen, settings) }));
  });

  app.patch('/api/lanes/:id', small, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const title = 'title' in body ? reqString(body, 'title', 100) : undefined;
    const colour = optString(body, 'colour', 7);
    if (colour !== undefined && (colour === null || !/^#[0-9a-fA-F]{6}$/.test(colour))) throw badRequest('invalid_colour');
    const muted = optBool(body, 'muted'), solo = optBool(body, 'solo');
    const row = (await withDb((db) => db.select().from(lane).where(eq(lane.id, id)).limit(1)))[0];
    if (!row) throw new HttpError(404, 'not_found');
    return segmentWrite(request, 'segment', row.segmentId, async (tx) => {
      const set: Partial<typeof lane.$inferInsert> = { updatedAt: new Date() };
      if (title !== undefined) {
        set.title = title;
        set.auto = false; // a renamed lane stays (proposed); recolouring does not change this
      }
      if (colour) set.colour = colour;
      if (muted !== undefined) set.muted = muted;
      if (solo !== undefined) set.solo = solo;
      await tx.update(lane).set(set).where(eq(lane.id, id));
    });
  });

  void pruneLanes;
  void sql;
}

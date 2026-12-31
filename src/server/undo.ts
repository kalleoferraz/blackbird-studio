/**
 * Undo and redo for the script (2026-12-22). Each write on the script or its notes records a step: every row it changed,
 * as it was before and as it is after, in all the editions it reached. Undo puts "before" back, redo "after". The browser
 * keeps the list of steps (web/src/undo); a step is told to it in the answer's `x-undo` header.
 *
 * - A step is refused when a row it changed is no longer as the step left it (someone else changed it since).
 * - Audio a step brought goes to the Trash when it is undone and comes back when it is redone; audio it removed, the reverse.
 * - File names are not part of a step: the takes are put in their scenes' folders again afterwards.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, getTableColumns, inArray, isNotNull, lt, or, type SQL } from 'drizzle-orm';
import type { MySqlTable } from 'drizzle-orm/mysql-core';
import { inTransaction, withDb, type Q, type Tx } from '../db/client.js';
import { ULID_PATTERN, newUlid } from '../db/ids.js';
import { asset, chapter, clip, cue, cueSfx, generation, lane, note, project, reference, scene, segment, trashedFile, undoStep } from '../db/schema.js';
import { touchProject } from '../db/touch.js';
import { kickAudioJobs } from '../audio/jobs.js';
import type { AssetRow } from '../library/files.js';
import { placeStorylineTakes, renameTakesToText, renameStorylineFolders, storylineState } from '../library/storyline-sync.js';
import { restoreFile, trashFile } from '../library/trash.js';
import { blobStore } from '../storage/blob-store.js';
import type { Permission } from '../shared/permissions.js';
import { accessTo, checkId } from './access.js';
import { authenticate } from './auth-routes.js';
import { forgetGoneCues, noteVersions } from './cue-versions.js';
import { HttpError, asBody, badRequest } from './http.js';
import { usageOf } from './library.js';
import { OP_HEADER, claimOp } from './offline.js';
import { REF_FIELDS } from './references.js';

// ---- the rows a step can hold ---------------------------------------------------------------------------------------

type Row = Record<string, any>;
/** Parents first: rows are written in this order and removed in the opposite one. */
const TABLES = { chapter, segment, scene, lane, cue, clip, cueSfx, generation, reference, note } as const;
type T = keyof typeof TABLES;
const ORDER = Object.keys(TABLES) as T[];
const tableOf = (t: T) => TABLES[t] as unknown as MySqlTable & Record<string, any>;
const pkOf = (t: T) => (t === 'cueSfx' ? 'cueId' : 'id');
const pkCol = (t: T) => tableOf(t)[pkOf(t)];
export type Shot = Map<string, { t: T; id: string; row: Row }>;
interface Change { t: T; id: string; b: Row | null; a: Row | null }

const put = (shot: Shot, t: T, rows: Row[]) => { for (const row of rows) shot.set(`${t}:${row[pkOf(t)]}`, { t, id: row[pkOf(t)], row }); };
/** What is compared: everything but the time of the last write. */
const shown = (r: Row | null) => (r === null ? 'null' : JSON.stringify(r, (k, v) => (k === 'updatedAt' ? undefined : v)));
/** Rows are stored as JSON: their dates come back as dates. */
function revive(t: T, row: Row): Row {
  const out: Row = { ...row };
  for (const [k, c] of Object.entries(getTableColumns(tableOf(t)))) if ((c as { dataType: string }).dataType === 'date' && typeof out[k] === 'string') out[k] = new Date(out[k]);
  return out;
}

/** The segments made from these in other editions, down the chain, with the segments themselves. */
async function family(q: Q, segmentIds: string[]): Promise<string[]> {
  const all = new Set(segmentIds);
  for (let next = segmentIds; next.length;) {
    const rows = await q.select({ id: segment.id }).from(segment).where(inArray(segment.sourceId, next));
    next = rows.map((r) => r.id).filter((id) => !all.has(id));
    next.forEach((id) => all.add(id));
  }
  return [...all];
}

async function threads(q: Q, shot: Shot, where: SQL | undefined): Promise<void> {
  const roots = await q.select().from(note).where(where);
  put(shot, 'note', roots);
  if (roots.length) put(shot, 'note', await q.select().from(note).where(inArray(note.rootNoteId, roots.map((r) => r.id))));
}

/** Everything in some segments (not the segments' own rows). */
async function contents(q: Q, shot: Shot, segmentIds: string[]): Promise<void> {
  if (!segmentIds.length) return;
  const scenes = await q.select().from(scene).where(inArray(scene.segmentId, segmentIds));
  put(shot, 'scene', scenes);
  put(shot, 'lane', await q.select().from(lane).where(inArray(lane.segmentId, segmentIds)));
  if (!scenes.length) return;
  const sceneIds = scenes.map((s) => s.id);
  const cues = await q.select().from(cue).where(inArray(cue.sceneId, sceneIds));
  put(shot, 'cue', cues);
  const cueIds = cues.map((c) => c.id);
  if (cueIds.length) {
    const clips = await q.select().from(clip).where(inArray(clip.cueId, cueIds));
    put(shot, 'clip', clips);
    put(shot, 'cueSfx', await q.select().from(cueSfx).where(inArray(cueSfx.cueId, cueIds)));
    if (clips.length) put(shot, 'generation', await q.select().from(generation).where(inArray(generation.clipId, clips.map((k) => k.id))));
  }
  await threads(q, shot, cueIds.length ? or(inArray(note.sceneId, sceneIds), inArray(note.cueId, cueIds)) : inArray(note.sceneId, sceneIds));
}

// ---- recording ------------------------------------------------------------------------------------------------------

/** What the browser is told about a step. */
interface Told { id: string; projectId: string; editionId: string | null; text: string; where: string; key: string; segmentId: string | null; cueId: string | null }
interface Ctx { told: Told[]; made: string[]; trashed: string[]; extra: string[]; forGood?: boolean }
const contexts = new WeakMap<object, Ctx>();
const ctxOf = (request: object): Ctx => { let c = contexts.get(request); if (!c) contexts.set(request, c = { told: [], made: [], trashed: [], extra: [] }); return c; };

/** Library files this request adds for a take (`made`) or removes with one (`trashed`), and more segments it changes. */
export function undoNote(request: object, what: { made?: string[]; trashed?: string[]; segments?: string[]; /** Cannot be undone: no step is kept. */ forGood?: boolean }): void {
  const c = ctxOf(request);
  if (what.forGood) c.forGood = true;
  c.made.push(...(what.made ?? [])); c.trashed.push(...(what.trashed ?? [])); c.extra.push(...(what.segments ?? []));
}

type Req = { account?: { id: string }; headers?: Record<string, unknown>; method?: string; body?: unknown; params?: unknown; routeOptions?: { url?: string } };
export interface Recorder { done(tx: Tx, extra: Row): Promise<void> }
interface Scope { projectId: string; editionId: string | null; need: Permission; kind: string; id: string }

/** Records a write inside a segment: call before the change, then `done` after it, in the same transaction. */
export async function recordSegment(tx: Tx, request: Req, segmentId: string, s: Scope): Promise<Recorder> {
  const ids = new Set([segmentId, ...ctxOf(request).extra]);
  const to = (request.body as Row | undefined)?.sceneId; // a cue moved to a scene of another segment
  if (typeof to === 'string' && ULID_PATTERN.test(to)) {
    const r = (await tx.select({ s: scene.segmentId }).from(scene).where(eq(scene.id, to)).limit(1))[0];
    if (r) ids.add(r.s);
  }
  const all = await family(tx, [...ids]);
  const before: Shot = new Map();
  await contents(tx, before, all);
  return { done: async (tx2, extra) => {
    const after: Shot = new Map();
    await contents(tx2, after, all);
    await save(tx2, request, s, before, after, extra);
  } };
}

/** Records a change of the story's structure: chapters and segments, with what is in the ones that come or go. */
export async function recordStory(tx: Tx, request: Req, s: Scope): Promise<Recorder> {
  const tree = async (q: Q, shot: Shot) => {
    const chapters = await q.select().from(chapter).where(eq(chapter.projectId, s.projectId));
    put(shot, 'chapter', chapters);
    const segments = chapters.length ? await q.select().from(segment).where(inArray(segment.chapterId, chapters.map((c) => c.id))) : [];
    put(shot, 'segment', segments);
    await threads(q, shot, and(eq(note.projectId, s.projectId), or(isNotNull(note.chapterId), isNotNull(note.segmentId))));
    return segments;
  };
  const before: Shot = new Map();
  const was = await tree(tx, before);
  const going = request.method === 'DELETE' ? was.filter((x) => (s.kind === 'chapter' ? x.chapterId === s.id : x.id === s.id)).map((x) => x.id) : [];
  await contents(tx, before, going);
  return { done: async (tx2, extra) => {
    const after: Shot = new Map();
    const now = await tree(tx2, after);
    const known = new Set(was.map((x) => x.id));
    await contents(tx2, after, now.filter((x) => !known.has(x.id)).map((x) => x.id));
    await save(tx2, request, s, before, after, extra);
  } };
}

/** Records a write on a note: its thread and the sources it uses. Notes on library files, characters and documents are not recorded. */
export async function recordNote(tx: Tx, request: Req, s: { projectId: string; need: Permission; id: string | null }): Promise<Recorder> {
  const shoot = async (q: Q, id: string | null) => {
    const shot: Shot = new Map();
    if (!id) return shot;
    const n = (await q.select().from(note).where(eq(note.id, id)).limit(1))[0];
    if (n) await threads(q, shot, eq(note.id, n.rootNoteId ?? n.id));
    return shot;
  };
  const refs = async (q: Q, shot: Shot, ids: string[]) => { if (ids.length) put(shot, 'reference', await q.select().from(reference).where(inArray(reference.id, ids))); };
  const usedBy = (shot: Shot) => [...shot.values()].map((e) => e.row.referenceId as string | null).filter((x): x is string => !!x);
  const refBody = (request.body as Row | undefined);
  // A new note names its source by key: whether that source was there before is known by looking at all of them.
  const wantsRef = !!refBody && REF_FIELDS.some((k) => k in refBody);
  const before = await shoot(tx, s.id);
  await refs(tx, before, usedBy(before));
  const known = wantsRef ? new Map((await tx.select().from(reference).where(eq(reference.projectId, s.projectId))).map((r) => [r.id, r as Row])) : new Map<string, Row>();
  return { done: async (tx2, extra) => {
    const id = (extra.created as string | undefined) ?? s.id;
    // A reply that is gone: its thread is found from the root it had.
    const root = [...before.values()].find((e) => e.t === 'note' && e.id === id)?.row.rootNoteId as string | null | undefined;
    const after = await shoot(tx2, root ?? id);
    const all = [...before.values(), ...after.values()].filter((e) => e.t === 'note').map((e) => e.row);
    if (all.some((r) => r.assetId || r.characterId || r.documentId)) return;
    const used = [...new Set([...usedBy(before), ...usedBy(after)])];
    for (const r of used) if (!before.has(`reference:${r}`) && known.has(r)) put(before, 'reference', [known.get(r)!]);
    await refs(tx2, after, used);
    await save(tx2, request, { ...s, editionId: null, kind: 'note', id: id ?? '' }, before, after, extra);
  } };
}

async function save(tx: Tx, request: Req, s: Scope, before: Shot, after: Shot, extra: Row): Promise<void> {
  const changes: Change[] = [];
  for (const [k, e] of before) { const a = after.get(k)?.row ?? null; if (shown(e.row) !== shown(a)) changes.push({ t: e.t, id: e.id, b: e.row, a }); }
  for (const [k, e] of after) if (!before.has(k)) changes.push({ t: e.t, id: e.id, b: null, a: e.row });
  const ctx = ctxOf(request);
  if (!changes.length || ctx.forGood) return;
  await noteVersions(tx, s.projectId, request.account!.id, changes.filter((c) => c.t === 'cue'));
  const { text, where, key, segmentId, cueId, editionId } = await describe(tx, request, s, before, after, changes, extra);
  // The edit's own id names the step, so the browser knows it even when the answer is lost; a second step of one request gets a new one.
  const op = request.headers?.[OP_HEADER];
  const id = typeof op === 'string' && ULID_PATTERN.test(op) && !ctx.told.length ? op : newUlid();
  await tx.insert(undoStep).values({
    id, userId: request.account!.id, projectId: s.projectId, editionId, need: s.need,
    data: gzipSync(JSON.stringify({ changes, made: ctx.made.splice(0), trashed: ctx.trashed.splice(0) })), undone: false, createdAt: new Date(),
  });
  ctx.told.push({ id, projectId: s.projectId, editionId, text, where, key, segmentId, cueId });
}

// ---- what a step is called -------------------------------------------------------------------------------------------

const quote = (s: string | null | undefined, max = 40) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t ? `“${t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t}”` : '';
};
const CUE_FIELD: [string, string][] = [['textMd', 'Edit text of'], ['type', 'Change type of'], ['lyrics', 'Change type of'], ['characterId', 'Change character of'], ['lengthMs', 'Resize'], ['lengthAuto', 'Resize'], ['review', 'Change flag of'], ['reviewInfo', 'Change flag of']];
const CLIP_FIELD: [string, string][] = [['gainDb', 'Change level of'], ['volumePoints', 'Change level envelope of'], ['speedPoints', 'Change speed envelope of'], ['pitchPoints', 'Change pitch envelope of'],
  ['speed', 'Change speed of'], ['pitchCents', 'Change pitch of'], ['fadeInMs', 'Change fades of'], ['fadeOutMs', 'Change fades of'], ['offsetMs', 'Trim audio of'], ['lengthMs', 'Trim audio of'], ['loops', 'Change loops of']];

async function describe(q: Q, request: Req, s: Scope, before: Shot, after: Shot, changes: Change[], extra: Row) {
  const url = (request.routeOptions?.url ?? '').replace(/^\/api\//, ''), verb = `${request.method} ${url}`;
  const params = (request.params ?? {}) as { id?: string };
  const rowOf = (t: T, id: string | null | undefined): Row | null => (id ? after.get(`${t}:${id}`)?.row ?? before.get(`${t}:${id}`)?.row ?? null : null);
  const changed = (t: T, id: string, f: string) => { const c = changes.find((x) => x.t === t && x.id === id); return !!c?.b && !!c.a && JSON.stringify(c.b[f]) !== JSON.stringify(c.a[f]); };
  const created = typeof extra.created === 'string' ? extra.created : typeof extra.cueId === 'string' ? extra.cueId : null;

  // The cue, scene, segment and chapter the step is about.
  let cueId: string | null = s.kind === 'cue' ? s.id : rowOf('cue', created) ? created : null;
  let sceneId: string | null = s.kind === 'scene' ? s.id : null;
  let segmentId: string | null = s.kind === 'segment' ? s.id : null;
  let chapterId: string | null = s.kind === 'chapter' ? s.id : null;
  const noteRow = s.kind === 'note' ? rowOf('note', s.id) : null;
  if (noteRow) {
    const root = noteRow.rootNoteId ? rowOf('note', noteRow.rootNoteId) ?? noteRow : noteRow;
    cueId = root.cueId; sceneId = root.sceneId; segmentId = root.segmentId; chapterId = root.chapterId;
  }
  if (s.kind === 'project' || (s.kind === 'chapter' && rowOf('segment', created))) { if (rowOf('segment', created)) segmentId = created; else if (rowOf('chapter', created)) chapterId = created; }
  const one = async (t: T, id: string | null): Promise<Row | null> => (id ? rowOf(t, id) ?? ((await q.select().from(tableOf(t)).where(eq(pkCol(t), id)).limit(1))[0] as Row | undefined) ?? null : null);
  const c = await one('cue', cueId);
  if (c) sceneId = c.sceneId;
  if (!sceneId && created && rowOf('scene', created)) sceneId = created;
  const sc = await one('scene', sceneId);
  if (sc) segmentId = sc.segmentId;
  const sg = await one('segment', segmentId);
  if (sg) chapterId = sg.chapterId;
  const ch = await one('chapter', chapterId);
  const sceneName = sc ? (sc.label && sc.label !== `Scene ${sc.position}` ? sc.label : `Scene ${sc.position}`) : '';

  // A cue goes by its text (the text it had when the step takes it away or empties it).
  const cueName = `cue ${quote(c?.textMd) || quote(before.get(`cue:${cueId}`)?.row.textMd) || '(no text)'}`;
  const theCue = cueName;
  const noteText = (r: Row | null | undefined) => quote(r?.textMd) || quote(rowOf('reference', r?.referenceId)?.refKey);
  let text = '', item = cueId ?? sceneId ?? segmentId ?? chapterId ?? s.projectId, about: 'cue' | 'scene' | 'segment' | 'chapter' = 'cue';
  switch (verb) {
    case 'POST scenes/:id/cues': text = `Add ${theCue}`; break;
    case 'POST scenes/:id/record-cue': text = 'Record new cue'; break;
    case 'DELETE cues/:id': text = `Remove ${theCue}`; break;
    case 'PATCH cues/:id': {
      const f = CUE_FIELD.find(([k]) => changed('cue', cueId!, k));
      text = changed('cue', cueId!, 'muted') ? `${c?.muted ? 'Mute' : 'Unmute'} ${theCue}` : `${f?.[1] ?? 'Change'} ${theCue}`; break;
    }
    case 'POST cues/:id/place': text = `${changed('cue', cueId!, 'lengthMs') ? 'Resize' : 'Move'} ${theCue}`; break;
    case 'POST cues/shift': { const n = ((request.body as Row)?.cueIds as unknown[] | undefined)?.length ?? 1; text = n > 1 ? `Move ${n} cues` : `Move ${theCue}`; break; }
    case 'POST cues/:id/move': text = `Move ${theCue}`; break;
    case 'POST cues/:id/split': text = `Split ${theCue}`; break;
    case 'POST cues/:id/move-cut': text = `Move the cut after ${theCue}`; break;
    case 'POST cues/:id/merge-next': text = `Merge ${theCue} with the next`; break;
    case 'POST cues/:id/transcribe': text = `Transcribe ${theCue}`; break;
    case 'POST cues/:id/recording': text = `Record ${theCue}`; break;
    case 'POST cues/:id/upload': text = `Upload audio to ${theCue}`; break;
    case 'POST cues/:id/clips': case 'POST cues/:id/clips/from': text = `Choose audio for ${theCue}`; break;
    case 'POST cues/:id/choose-clip': text = `Choose take of ${theCue}`; break;
    case 'DELETE clips/:id': text = `Remove take from ${theCue}`; break;
    case 'PATCH clips/:id': { const f = CLIP_FIELD.find(([k]) => changed('clip', params.id ?? '', k)); text = `${f?.[1] ?? 'Change audio of'} ${theCue}`; break; }
    case 'POST lanes/:id/level': case 'POST lanes/:id/duck': case 'PATCH lanes/:id': {
      const l = rowOf('lane', params.id); item = params.id ?? item; about = 'segment';
      text = verb.endsWith('/level') ? `Change level of lane ${quote(l?.title)}` : verb.endsWith('/duck') ? `Automate compression of lane ${quote(l?.title)}`
        : changed('lane', item, 'muted') ? `${l?.muted ? 'Mute' : 'Unmute'} lane ${quote(l?.title)}` : changed('lane', item, 'solo') ? `${l?.solo ? 'Solo' : 'Unsolo'} lane ${quote(l?.title)}` : `Change lane ${quote(l?.title)}`;
      break;
    }
    case 'POST segments/:id/balance': case 'POST segments/:id/balance-automate': text = 'Balance audio'; about = 'segment'; break;
    case 'POST segments/:id/scenes': text = `Add scene ${quote(sceneName)}`; about = 'segment'; break;
    case 'POST segments/:id/import-text': case 'POST scene-imports/:id/apply': text = `Import scene ${quote(sceneName)}`; about = 'segment'; break;
    case 'PATCH scenes/:id': text = changed('scene', s.id, 'hidden') ? `${sc?.hidden ? 'Hide' : 'Show'} scene ${quote(sceneName)}` : `Rename scene ${quote(before.get(`scene:${s.id}`)?.row.label ?? sceneName)}`; about = 'segment'; break;
    case 'POST scenes/:id/split': text = `Split scene ${quote(sceneName)}`; about = 'segment'; break;
    case 'POST scenes/:id/merge-previous': text = `Merge scene ${quote(sceneName)} with the previous`; about = 'segment'; break;
    case 'DELETE scenes/:id': text = `Remove scene ${quote(sceneName)}`; about = 'segment'; break;
    case 'POST projects/:id/chapters': text = `Add chapter ${quote(ch?.title)}`; about = 'chapter'; break;
    case 'PATCH chapters/:id': text = changed('chapter', s.id, 'title') ? `Rename chapter ${quote(before.get(`chapter:${s.id}`)?.row.title)}` : `Change numbering of chapter ${quote(ch?.title)}`; about = 'chapter'; break;
    case 'POST chapters/:id/move': text = `Move chapter ${quote(ch?.title)}`; about = 'chapter'; break;
    case 'DELETE chapters/:id': text = `Remove chapter ${quote(ch?.title)}`; about = 'chapter'; break;
    case 'POST chapters/:id/segments': text = `Add segment ${quote(sg?.title)}`; about = 'segment'; break;
    case 'PATCH segments/:id': text = `Rename segment ${quote(before.get(`segment:${s.id}`)?.row.title)}`; about = 'segment'; break;
    case 'POST segments/:id/move': text = `Move segment ${quote(sg?.title)}`; about = 'segment'; break;
    case 'DELETE segments/:id': text = `Remove segment ${quote(sg?.title)}`; about = 'segment'; break;
    case 'POST projects/:id/notes': text = `Add ${noteRow?.rootNoteId ? 'reply' : noteRow?.type ?? 'note'} ${noteText(noteRow)}`; item = s.id; break;
    case 'PATCH notes/:id': text = `Edit ${noteRow?.type ?? 'note'} ${noteText(noteRow)}`; item = s.id; break;
    case 'DELETE notes/:id': text = `Remove ${noteRow?.rootNoteId ? 'reply' : noteRow?.type ?? 'note'} ${noteText(before.get(`note:${s.id}`)?.row)}`; item = s.id; break;
    case 'POST notes/:id/done': text = `${noteRow?.doneAt ? 'Check' : 'Uncheck'} task ${noteText(noteRow)}`; item = s.id; break;
    default: text = /generate|sfx|pending-takes/.test(url) ? `Generate audio for ${theCue}` : `Change ${theCue}`;
  }
  // "Change speed of cue …" twice in a row on one cue is one step in the list: the same item and the same kind of change.
  const kind = text.replace(/ (cue|lane|scene|segment|chapter|comment|task|reference|reply|note) ?(“.*|\(no text\).*)?$/, '');
  const where = about === 'chapter' ? '' : about === 'segment' ? (ch?.title ?? '') + (verb.includes('segments') && !verb.includes('scenes') && !verb.includes('balance') ? '' : sg ? ` › ${sg.title}` : '')
    : [ch?.title, sg?.title, sceneName].filter(Boolean).join(' › ');
  return { text: text.trim(), where, key: `${kind}:${item}`, segmentId, cueId, editionId: s.editionId ?? ch?.editionId ?? null };
}

// ---- applying a step ------------------------------------------------------------------------------------------------

const changedSince = (step: string, text: string) => new HttpError(409, 'changed_since', text, { step });
const PARK: Partial<Record<T, string>> = { chapter: 'position', segment: 'position', scene: 'position', lane: 'position', clip: 'number' };
/** Rows that hang on a row about to go: if one is not going with it, something was added since. */
const HANGS: [T, T, string][] = [['segment', 'chapter', 'chapterId'], ['scene', 'segment', 'segmentId'], ['lane', 'segment', 'segmentId'], ['cue', 'scene', 'sceneId'], ['cue', 'lane', 'laneId'], ['clip', 'cue', 'cueId'],
  ['note', 'chapter', 'chapterId'], ['note', 'segment', 'segmentId'], ['note', 'scene', 'sceneId'], ['note', 'cue', 'cueId'], ['note', 'note', 'rootNoteId'], ['note', 'reference', 'referenceId']];

/** Writes a step's rows as they were on one side of it. */
async function apply(tx: Tx, stepId: string, changes: Change[], redo: boolean): Promise<void> {
  const from = (c: Change) => (redo ? c.b : c.a), to = (c: Change) => (redo ? c.a : c.b);
  const by = (t: T) => changes.filter((c) => c.t === t);
  const elsewhere = 'This part of the script was changed since, so the step can no longer be ' + (redo ? 'redone.' : 'undone.');

  // Every row must still be as the step left it.
  for (const t of ORDER) {
    const list = by(t);
    if (!list.length) continue;
    const now = new Map((await tx.select().from(tableOf(t)).where(inArray(pkCol(t), list.map((c) => c.id)))).map((r) => [(r as Row)[pkOf(t)] as string, r as Row]));
    for (const c of list) if (shown(now.get(c.id) ?? null) !== shown(from(c))) throw changedSince(stepId, elsewhere);
  }
  const set = (t: T, id: string, v: Row) => tx.update(tableOf(t)).set(v).where(eq(pkCol(t), id));
  // Places in an order are unique: the rows involved step aside first.
  let aside = 60_000;
  for (const [t, col] of Object.entries(PARK) as [T, string][]) for (const c of by(t)) if (from(c)) await set(t, c.id, { [col]: aside++ });

  const stamp = new Date();
  for (const t of ORDER) for (const c of by(t)) {
    const target = to(c);
    if (!target) continue;
    const row = revive(t, target);
    if ('updatedAt' in row) row.updatedAt = stamp;
    if (t === 'cue') row.clipId = null; // its take may not be there yet
    if (t === 'note') row.replyToNoteId = null;
    if (t === 'note' && !from(c) && row.rootNoteId) row.rootNoteId = null;
    if (from(c)) await set(t, c.id, row); else await tx.insert(tableOf(t)).values(row);
  }
  for (const c of by('cue')) if (to(c)?.clipId) await set('cue', c.id, { clipId: to(c)!.clipId });
  for (const c of by('note')) { const n = to(c); if (n && (n.rootNoteId || n.replyToNoteId)) await set('note', c.id, { rootNoteId: n.rootNoteId, replyToNoteId: n.replyToNoteId }); }

  const going = new Map(ORDER.map((t) => [t, new Set(by(t).filter((c) => !to(c)).map((c) => c.id))]));
  for (const [child, parent, col] of HANGS) {
    const parents = [...going.get(parent)!];
    if (!parents.length) continue;
    const left = await tx.select({ id: pkCol(child) }).from(tableOf(child)).where(inArray(tableOf(child)[col], parents));
    if (left.some((r) => !going.get(child)!.has(r.id as string))) throw changedSince(stepId, elsewhere);
  }
  // Ties between rows that go together are cut first: MySQL refuses some cascades that come back to the same table.
  for (const id of going.get('cue')!) await set('cue', id, { clipId: null });
  for (const id of going.get('note')!) await set('note', id, { rootNoteId: null, replyToNoteId: null });
  for (const t of [...ORDER].reverse()) { const ids = [...going.get(t)!]; if (ids.length) await tx.delete(tableOf(t)).where(inArray(pkCol(t), ids)); }
}

const isKeyError = (e: unknown): boolean => { const x = e as { code?: string; cause?: unknown } | undefined; return !!x && (/^ER_(NO_REFERENCED_ROW|ROW_IS_REFERENCED|DUP_ENTRY)/.test(x.code ?? '') || (!!x.cause && isKeyError(x.cause))); };

export function registerUndoRoutes(app: FastifyInstance): void {
  // The steps a write recorded, told to the browser with its answer.
  app.addHook('onSend', async (request, reply) => {
    const told = contexts.get(request)?.told;
    if (told?.length && reply.statusCode < 400) reply.header('x-undo', encodeURIComponent(JSON.stringify(told)));
  });

  /**
   * Undoes (or, with `redo`, does again) some of the user's own steps, in the order given, all or none. A step that cannot
   * be applied is named in the error (`step`): 409 when something changed since, 410 when it or its audio is gone.
   */
  app.post('/api/undo', { preHandler: authenticate(), bodyLimit: 256 * 1024 }, async (request) => {
    const body = asBody(request.body);
    if (!Array.isArray(body.steps) || !body.steps.length || body.steps.length > 5000) throw badRequest('invalid_steps');
    const steps = body.steps.map((x) => checkId(x));
    const redo = body.redo === true;
    const userId = request.account!.id;
    const undoDisk: (() => Promise<void>)[] = [];
    const toTrash: AssetRow[] = [];
    let restored = false;
    let result: { segmentIds: string[]; projectId: string };
    try {
      result = await inTransaction(async (tx) => {
        await claimOp(tx, request);
        const segmentIds = new Set<string>(), retold = new Set<string>();
        let projectId = '';
        let files: Awaited<ReturnType<typeof storylineState>> | null = null;
        for (const id of steps) {
          const s = (await tx.select().from(undoStep).where(and(eq(undoStep.id, id), eq(undoStep.userId, userId))).limit(1))[0];
          if (!s) throw new HttpError(410, 'step_gone', 'This step is too old to be ' + (redo ? 'redone.' : 'undone.'), { step: id });
          if (projectId && s.projectId !== projectId) throw badRequest('invalid_steps');
          await accessTo(tx, userId, s.projectId, { need: s.need as Permission, ...(s.editionId ? { edition: s.editionId } : {}) });
          if (s.undone !== redo) throw changedSince(id, redo ? 'This step was already redone.' : 'This step was already undone.');
          if (!projectId) { projectId = s.projectId; files = await storylineState(tx, projectId); }
          const d = JSON.parse(gunzipSync(s.data).toString('utf8')) as { changes: Change[]; made: string[]; trashed: string[] };
          // Audio that comes back: the takes need it before they are written.
          for (const assetId of redo ? d.made : d.trashed) {
            if ((await tx.select({ id: asset.id }).from(asset).where(eq(asset.id, assetId)).limit(1)).length) continue; // it stayed in the library
            const t = (await tx.select().from(trashedFile).where(eq(trashedFile.assetId, assetId)).orderBy(desc(trashedFile.deletedAt)).limit(1))[0];
            if (!t) throw new HttpError(410, 'audio_gone', 'The audio of this step was erased from the Trash.', { step: id });
            const back = await restoreFile(tx, t);
            restored = true;
            undoDisk.push(async () => {
              const blobs = blobStore();
              await blobs.rename(t.projectId, back.path, t.path).catch(() => undefined);
              if (t.lightweightPath && back.lightweightPath) await blobs.rename(t.projectId, back.lightweightPath, t.lightweightPath).catch(() => undefined);
            });
          }
          try { await apply(tx, id, d.changes, redo); } catch (e) {
            if (isKeyError(e)) throw changedSince(id, 'Something this step needs is no longer there (a character, a file or a place in the script).');
            throw e;
          }
          // Audio that goes: to the Trash once this is saved, unless something else uses it by now.
          for (const assetId of redo ? d.trashed : d.made) {
            const a = (await tx.select().from(asset).where(eq(asset.id, assetId)).limit(1))[0];
            if (!a || (await usageOf(tx, a.projectId, [a.id])).size || (await tx.select({ id: clip.id }).from(clip).where(eq(clip.assetId, a.id)).limit(1)).length) continue;
            await tx.delete(asset).where(eq(asset.id, a.id));
            toTrash.push(a);
          }
          for (const c of d.changes) if (c.t === 'cue' && c.b && c.a && c.b.textMd !== c.a.textMd) retold.add(c.id);
          await tx.update(undoStep).set({ undone: !redo }).where(eq(undoStep.id, id));
          for (const c of d.changes) for (const r of [c.b, c.a]) { if (c.t === 'scene' || c.t === 'lane') { if (r) segmentIds.add(r.segmentId); } }
          const sceneIds = [...new Set(d.changes.filter((c) => c.t === 'cue').flatMap((c) => [c.b?.sceneId, c.a?.sceneId]).filter((x): x is string => !!x))];
          const cueIds = [...new Set(d.changes.filter((c) => c.t === 'clip').flatMap((c) => [c.b?.cueId, c.a?.cueId]).filter((x): x is string => !!x))];
          if (cueIds.length) sceneIds.push(...(await tx.select({ s: cue.sceneId }).from(cue).where(inArray(cue.id, cueIds))).map((r) => r.s));
          if (sceneIds.length) for (const r of await tx.select({ s: scene.segmentId }).from(scene).where(inArray(scene.id, sceneIds))) segmentIds.add(r.s);
        }
        // The takes' files follow the cue's first words, back or forth.
        for (const id of retold) if ((await tx.select({ id: cue.id }).from(cue).where(eq(cue.id, id)).limit(1)).length) undoDisk.push((await renameTakesToText(tx, id)).undo);
        const folders = await renameStorylineFolders(tx, projectId, files!);
        undoDisk.push(folders);
        undoDisk.push((await placeStorylineTakes(tx, projectId)).undo);
        await touchProject(tx, projectId, userId);
        return { segmentIds: [...segmentIds], projectId };
      });
    } catch (e) {
      for (const back of undoDisk.reverse()) await back().catch((x) => request.log.error(x));
      throw e;
    }
    for (const a of toTrash) await withDb((db) => trashFile(db, a, userId)).catch((e) => request.log.error(e));
    if (restored) kickAudioJobs(request.log);
    return { ok: true, ...result, files: restored || toTrash.length > 0 };
  });
}

/** Steps older than a day, or than the project keeps deleted files, are forgotten (with the Trash's sweep). */
export async function forgetOldSteps(q: Q, now = new Date()): Promise<void> {
  await forgetGoneCues(q, now);
  const kept = await q.selectDistinct({ id: undoStep.projectId, hours: project.trashHours }).from(undoStep).innerJoin(project, eq(project.id, undoStep.projectId));
  for (const p of kept) await q.delete(undoStep).where(and(eq(undoStep.projectId, p.id), lt(undoStep.createdAt, new Date(now.getTime() - Math.max(24, p.hours) * 3_600_000))));
}

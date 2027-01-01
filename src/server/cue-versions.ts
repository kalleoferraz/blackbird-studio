/**
 * The versions of a cue's text (Bible, decision log 2026-12-26), and the cues removed from the script. The versions are
 * written where a change of the script is recorded for undo (undo.ts), so no write has code of its own for them. A cue has
 * one version for each different wording; the one with the cue's present text is the current one. So undo, redo and going
 * back to an earlier version add nothing.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { and, asc, desc, eq, getTableColumns, inArray, lt, sql } from 'drizzle-orm';
import type { MySqlTable } from 'drizzle-orm/mysql-core';
import type { Q, Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { asset, assistant, character, clip, cue, cueSfx, cueVersion, generation, note, project, reference, removedCue, scene, user } from '../db/schema.js';
import { clearReview, insertCue, placeCue, sceneCues } from './content.js';
import { onCueCreated } from './edition-sync.js';
import { placeRemoved, type Gone } from '../shared/removed.js';
import { cueName, cueSign, type PartRef } from '../llm/refs.js';
import { HttpError, notFound } from './http.js';

type Row = Record<string, any>;

export interface CueVersionView { id: string; text: string; at: string; /** The person; null when not known. */ by: string | null; /** The assistant whose suggestion it was. */ assistant: string | null; current: boolean }
export interface RemovedCueView extends Gone { text: string; type: 'speech' | 'sfx' | 'music'; lyrics: boolean; character: string | null; takes: number; versions: number; by: string | null }

/** Records what a write did to the cues' texts: `b` as it was, `a` as it is (null: not there). */
export async function noteVersions(tx: Tx, projectId: string, userId: string, changes: { id: string; b: Row | null; a: Row | null }[]): Promise<void> {
  const told = changes.filter((c) => c.a && c.a.textMd !== (c.b?.textMd ?? ''));
  const have = new Map<string, Set<string>>();
  if (told.length) for (const v of await tx.select({ c: cueVersion.cueId, t: cueVersion.textMd }).from(cueVersion).where(inArray(cueVersion.cueId, told.map((c) => c.id)))) (have.get(v.c) ?? have.set(v.c, new Set()).get(v.c)!).add(v.t);
  const now = new Date(), rows: (typeof cueVersion.$inferInsert)[] = [];
  for (const { id, b, a } of told) {
    const texts = have.get(id) ?? new Set<string>();
    // The wording from before versions were kept, or that came with an import: whose it is, is not known.
    if (b?.textMd && !texts.size) { texts.add(b.textMd); rows.push({ id: newUlid(), projectId, cueId: id, textMd: b.textMd, userId: null, createdAt: new Date(b.createdAt) }); }
    if (a!.textMd && !texts.has(a!.textMd)) rows.push({ id: newUlid(), projectId, cueId: id, textMd: a!.textMd, userId, createdAt: now });
  }
  if (rows.length) await tx.insert(cueVersion).values(rows);
  // Cues that went with something else (a scene, a merge): their versions wait as long as undo can bring them back.
  const gone = changes.filter((c) => !c.a).map((c) => c.id);
  if (!gone.length) return;
  const just = keptIn.get(tx) ?? new Set<string>();
  for (const id of gone) if (!just.has(id)) await putRemoved(tx, { cueId: id, projectId, kept: false, removedByUserId: userId, removedAt: now });
}

/** Marks a cue's present wording as an assistant's suggestion, when it is new. */
export async function markSuggested(tx: Tx, cueId: string, assistantId: string | null, since: Date): Promise<void> {
  if (!assistantId) return;
  const text = (await tx.select({ t: cue.textMd }).from(cue).where(eq(cue.id, cueId)).limit(1))[0]?.t;
  const v = (await tx.select().from(cueVersion).where(eq(cueVersion.cueId, cueId))).find((x) => x.textMd === text && x.createdAt >= since);
  if (v) await tx.update(cueVersion).set({ assistantId }).where(eq(cueVersion.id, v.id));
}

/** Newest first; of a removed cue, the current one is the text it had. A cue never changed since versions are kept has the one it shows. */
export async function versionsOf(q: Q, cueId: string): Promise<CueVersionView[]> {
  const kept = async () => unpack((await q.select({ d: removedCue.data }).from(removedCue).where(and(eq(removedCue.cueId, cueId), eq(removedCue.kept, true))).limit(1))[0]?.d ?? null)?.cue;
  const there = (await q.select({ text: cue.textMd, at: cue.createdAt }).from(cue).where(eq(cue.id, cueId)).limit(1))[0], was = there ? undefined : await kept();
  const c = there ?? (was && { text: was.textMd as string, at: new Date(was.createdAt) });
  if (!c) throw notFound();
  const rows = await q.select({ v: cueVersion, by: user.displayName, assistant: assistant.nickname }).from(cueVersion)
    .leftJoin(user, eq(user.id, cueVersion.userId)).leftJoin(assistant, eq(assistant.id, cueVersion.assistantId))
    .where(eq(cueVersion.cueId, cueId)).orderBy(desc(cueVersion.createdAt), desc(cueVersion.id));
  const out = rows.map(({ v, by, assistant: a }) => ({ id: v.id, text: v.textMd, at: v.createdAt.toISOString(), by, assistant: a, current: v.textMd === c.text }));
  if (c.text && !out.some((v) => v.current)) out.push({ id: cueId, text: c.text, at: c.at.toISOString(), by: null, assistant: null, current: true });
  return out;
}

// ---- removed cues -----------------------------------------------------------------------------------

interface Rows { cue: Row; clips: Row[]; sfx: Row | null; generations: Row[]; notes: Row[] }

/** The cues a transaction removes on their own: they stay listed. */
const keptIn = new WeakMap<object, Set<string>>();
/** Called before a cue is removed on its own: keeps what is needed to put it back. An empty one is not worth keeping. */
export async function keepRemoved(tx: Tx, cueId: string, projectId: string, segmentId: string, userId: string): Promise<void> {
  const c = (await tx.select().from(cue).where(eq(cue.id, cueId)).limit(1))[0];
  if (!c) return;
  const clips = await tx.select().from(clip).where(eq(clip.cueId, cueId));
  const roots = await tx.select().from(note).where(eq(note.cueId, cueId));
  if (!c.textMd.trim() && !clips.length && !roots.length) return;
  const rows: Rows = {
    cue: c, clips, sfx: (await tx.select().from(cueSfx).where(eq(cueSfx.cueId, cueId)).limit(1))[0] ?? null,
    generations: clips.length ? await tx.select().from(generation).where(inArray(generation.clipId, clips.map((k) => k.id))) : [],
    notes: [...roots, ...(roots.length ? await tx.select().from(note).where(inArray(note.rootNoteId, roots.map((n) => n.id))) : [])],
  };
  const before = await placeBefore(tx, segmentId, c.sceneId, cueId);
  keptIn.set(tx, new Set([...(keptIn.get(tx) ?? []), cueId]));
  await putRemoved(tx, { cueId, projectId, kept: true, segmentId, sceneId: c.sceneId, afterCueId: before, data: gzipSync(JSON.stringify(rows)), removedByUserId: userId, removedAt: new Date() });
}
/** What stands right before a cue in its scene, the removed ones counted. */
async function placeBefore(tx: Tx, segmentId: string, sceneId: string, cueId: string): Promise<string | null> {
  const list = await sceneCues(tx, sceneId), prev = list[list.findIndex((x) => x.id === cueId) - 1]?.id ?? '';
  return placeRemoved([{ id: sceneId, cues: list }], await removedIn(tx, segmentId)).at.get(sceneId)!.get(prev)?.at(-1)?.cueId ?? (prev || null);
}
async function putRemoved(tx: Tx, row: typeof removedCue.$inferInsert): Promise<void> {
  await tx.delete(removedCue).where(eq(removedCue.cueId, row.cueId));
  await tx.insert(removedCue).values(row);
}

/** Forgets a cue for good: its versions, and what was kept to put it back. */
export async function eraseCueHistory(tx: Tx, cueId: string): Promise<void> {
  // Removed cues that followed it follow what it followed.
  const here = (await tx.select({ sceneId: cue.sceneId, segmentId: scene.segmentId }).from(cue).innerJoin(scene, eq(scene.id, cue.sceneId)).where(eq(cue.id, cueId)).limit(1))[0];
  const next = here ? await placeBefore(tx, here.segmentId, here.sceneId, cueId) : (await tx.select({ after: removedCue.afterCueId }).from(removedCue).where(eq(removedCue.cueId, cueId)).limit(1))[0]?.after ?? null;
  await tx.update(removedCue).set({ afterCueId: next }).where(eq(removedCue.afterCueId, cueId));
  await tx.delete(cueVersion).where(eq(cueVersion.cueId, cueId));
  await tx.delete(removedCue).where(eq(removedCue.cueId, cueId));
}

const unpack = (data: Buffer | null): Rows | null => (data ? (JSON.parse(gunzipSync(data).toString('utf8')) as Rows) : null);

/** The cues removed from a segment that can be put back, the last removed first. */
export async function removedIn(q: Q, segmentId: string): Promise<RemovedCueView[]> {
  const rows = await q.select({ r: removedCue, by: user.displayName, back: cue.id }).from(removedCue)
    .leftJoin(user, eq(user.id, removedCue.removedByUserId)).leftJoin(cue, eq(cue.id, removedCue.cueId))
    .where(and(eq(removedCue.segmentId, segmentId), eq(removedCue.kept, true))).orderBy(desc(removedCue.removedAt));
  const gone = rows.filter((x) => !x.back && x.r.data).map((x) => ({ ...x, rows: unpack(x.r.data)! }));
  if (!gone.length) return [];
  const people = [...new Set(gone.map((x) => x.rows.cue.characterId as string | null).filter((x): x is string => !!x))];
  const names = new Map(people.length ? (await q.select({ id: character.id, name: character.name }).from(character).where(inArray(character.id, people))).map((c) => [c.id, c.name]) : []);
  const count = new Map<string, number>();
  for (const v of await q.select({ c: cueVersion.cueId }).from(cueVersion).where(inArray(cueVersion.cueId, gone.map((x) => x.r.cueId)))) count.set(v.c, (count.get(v.c) ?? 0) + 1);
  return gone.map(({ r, by, rows: d }) => ({ cueId: r.cueId, text: d.cue.textMd, type: d.cue.type, lyrics: !!d.cue.lyrics, character: names.get(d.cue.characterId) ?? null, takes: d.clips.length, versions: Math.max(1, count.get(r.cueId) ?? 0), removedAt: r.removedAt.toISOString(), by, sceneId: r.sceneId, afterCueId: r.afterCueId, startMs: d.cue.startMs }));
}

/** Removed cues by their codes, for the texts that name them. They have no place to go to. */
export async function removedRefs(q: Q, projectId: string, codes: string[]): Promise<Record<string, PartRef>> {
  const rows = await q.select({ id: removedCue.cueId, data: removedCue.data }).from(removedCue).where(and(eq(removedCue.projectId, projectId), eq(removedCue.kept, true), inArray(sql`RIGHT(${removedCue.cueId}, 6)`, codes.map((c) => c.slice(-6)))));
  const cues = rows.flatMap((r) => { const c = unpack(r.data)?.cue; return c ? [{ id: r.id, c }] : []; }), people = cues.map((x) => x.c.characterId as string | null).filter((x): x is string => !!x);
  const names = new Map(people.length ? (await q.select({ id: character.id, name: character.name }).from(character).where(inArray(character.id, people))).map((c) => [c.id, c.name]) : []);
  return Object.fromEntries(codes.flatMap((code) => { const x = cues.find((y) => y.id.endsWith(code)); return x ? [[code, { kind: 'cue', id: x.id, name: cueName({ type: x.c.type, lyrics: !!x.c.lyrics, who: names.get(x.c.characterId) ?? null, text: x.c.textMd }), segmentId: null, cueId: null, cue: cueSign({ type: x.c.type, lyrics: !!x.c.lyrics, who: names.get(x.c.characterId) ?? null, text: x.c.textMd, characterId: x.c.characterId ?? null }) } satisfies PartRef]] : []; }));
}

/** The whole texts of removed cues, by the last six characters of their IDs. */
export async function removedTexts(q: Q, projectId: string, tails: string[]): Promise<Map<string, string>> {
  const rows = tails.length ? await q.select({ id: removedCue.cueId, data: removedCue.data }).from(removedCue).where(and(eq(removedCue.projectId, projectId), eq(removedCue.kept, true), inArray(sql`RIGHT(${removedCue.cueId}, 6)`, tails))) : [];
  return new Map(rows.map((r) => [r.id.slice(-6), String(unpack(r.data)?.cue?.textMd ?? '')]));
}

/** A row kept as JSON, as this version of the app knows it: columns that are gone are left out, dates are dates again. */
function known(table: MySqlTable, row: Row): any {
  return Object.fromEntries(Object.entries(getTableColumns(table)).filter(([k]) => k in row).map(([k, c]) => [k, (c as { dataType: string }).dataType === 'date' && typeof row[k] === 'string' ? new Date(row[k]) : row[k]]));
}

/** Puts a removed cue back into `sceneId`, with its ID (so with its versions), its takes whose files are still there, and its notes. */
export async function restoreRemoved(tx: Tx, cueId: string, sceneId: string, userId: string): Promise<void> {
  const r = (await tx.select().from(removedCue).where(and(eq(removedCue.cueId, cueId), eq(removedCue.kept, true))).limit(1).for('update'))[0], d = unpack(r?.data ?? null);
  if (!r || !d) throw notFound();
  if ((await tx.select({ id: cue.id }).from(cue).where(eq(cue.id, cueId)).limit(1)).length) throw new HttpError(409, 'already_there', 'This cue is in the script again.');
  const was = d.cue, there = await sceneCues(tx, sceneId);
  const speaks = was.characterId && (await tx.select({ id: character.id }).from(character).where(eq(character.id, was.characterId)).limit(1)).length;
  // Where the script shows it among the removed cues.
  const spots = r.segmentId ? placeRemoved([{ id: sceneId, cues: there }], await removedIn(tx, r.segmentId)).at.get(sceneId)! : new Map<string, RemovedCueView[]>();
  const spot = [...spots].find(([, l]) => l.some((x) => x.cueId === cueId))?.[0], after = spot === undefined ? there.at(-1)?.id ?? null : spot || null;
  const made = await insertCue(tx, sceneId, { id: cueId, afterCueId: after, type: was.type, lyrics: !!was.lyrics, characterId: speaks ? was.characterId : null, text: was.textMd }, userId);
  if (made.lengthMs !== was.lengthMs) await placeCue(tx, cueId, { lengthMs: was.lengthMs, mode: 'ripple' });
  const files = d.clips.length ? new Set((await tx.select({ id: asset.id }).from(asset).where(inArray(asset.id, d.clips.map((k) => k.assetId)))).map((a) => a.id)) : new Set<string>();
  const people = new Set((await tx.select({ id: user.id }).from(user).where(inArray(user.id, [userId, ...[...d.clips, ...d.generations].map((x) => x.createdByUserId), ...d.notes.flatMap((n) => [n.authorUserId, n.doneByUserId])].filter((x): x is string => !!x)))).map((u) => u.id));
  const person = (id: string | null) => (id && people.has(id) ? id : null);
  const clips = d.clips.filter((k) => files.has(k.assetId));
  if (clips.length) await tx.insert(clip).values(clips.map((k) => ({ ...known(clip, k), createdByUserId: person(k.createdByUserId) })));
  if (d.sfx) await tx.insert(cueSfx).values(known(cueSfx, d.sfx));
  const back = new Set(clips.map((k) => k.id));
  for (const g of d.generations) if (back.has(g.clipId)) await tx.insert(generation).values({ ...known(generation, g), sourceClipId: back.has(g.sourceClipId) ? g.sourceClipId : null, sourceAssetId: files.has(g.sourceAssetId) ? g.sourceAssetId : null, createdByUserId: person(g.createdByUserId) });
  const used = d.notes.map((n) => n.referenceId as string | null).filter((x): x is string => !!x);
  const sources = new Set(used.length ? (await tx.select({ id: reference.id }).from(reference).where(inArray(reference.id, used))).map((x) => x.id) : []);
  const notes = d.notes.filter((n) => !n.referenceId || sources.has(n.referenceId));
  for (const n of notes) await tx.insert(note).values({ ...known(note, n), authorUserId: person(n.authorUserId), doneByUserId: person(n.doneByUserId), rootNoteId: null, replyToNoteId: null });
  const ids = new Set(notes.map((n) => n.id));
  for (const n of notes) if (n.rootNoteId || n.replyToNoteId) await tx.update(note).set({ rootNoteId: ids.has(n.rootNoteId) ? n.rootNoteId : null, replyToNoteId: ids.has(n.replyToNoteId) ? n.replyToNoteId : null }).where(eq(note.id, n.id));
  const source = was.sourceId && (await tx.select({ id: cue.id }).from(cue).where(eq(cue.id, was.sourceId)).limit(1)).length ? was.sourceId : null;
  await tx.update(cue).set({ clipId: back.has(was.clipId) ? was.clipId : null, muted: was.muted, lengthAuto: was.lengthAuto, sourceId: source, review: was.review, reviewInfo: was.reviewInfo, createdAt: new Date(was.createdAt), updatedAt: new Date() }).where(eq(cue.id, cueId));
  // Its cues in the editions made from this one were muted and flagged when it went; one that is gone there is made again.
  const mates = await tx.select({ id: cue.id, review: cue.review }).from(cue).where(eq(cue.sourceId, cueId)).orderBy(asc(cue.id));
  for (const m of mates) if (m.review === 'removed') { await tx.update(cue).set({ muted: false, updatedAt: new Date() }).where(eq(cue.id, m.id)); await clearReview(tx, m.id); }
  if (!mates.length) await onCueCreated(tx, (await sceneCues(tx, sceneId)).find((c) => c.id === cueId)!, userId);
}

/** With the undo steps' sweep: cues that are back, and the versions of cues that went with a scene, a segment or a merge. */
export async function forgetGoneCues(q: Q, now = new Date()): Promise<void> {
  const old = await q.select({ id: removedCue.cueId, kept: removedCue.kept, back: cue.id, at: removedCue.removedAt, hours: project.trashHours }).from(removedCue)
    .innerJoin(project, eq(project.id, removedCue.projectId)).leftJoin(cue, eq(cue.id, removedCue.cueId)).where(lt(removedCue.removedAt, new Date(now.getTime() - 24 * 3_600_000)));
  const over = old.filter((r) => (r.back || !r.kept) && r.at.getTime() < now.getTime() - Math.max(24, r.hours) * 3_600_000);
  if (!over.length) return;
  const gone = over.filter((r) => !r.back).map((r) => r.id);
  if (gone.length) await q.delete(cueVersion).where(inArray(cueVersion.cueId, gone));
  await q.delete(removedCue).where(inArray(removedCue.cueId, over.map((r) => r.id)));
}

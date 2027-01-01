/**
 * Linking chapters and segments to the source edition by hand (Bible, section 5, Editions, Linking).
 * A chapter's (...) menu offers "Link to original": Unlink first, then the source edition's chapters (those already
 * linked disabled). A segment's menu has the same, only when its chapter is linked, listing that chapter's segments.
 * Unlinking cascades to everything below: that part becomes an independent fork, unaware of its source.
 */
import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { inTransaction, withDb, type Q, type Tx } from '../db/client.js';
import { touchProject } from '../db/touch.js';
import { chapter, cue, edition, scene, segment } from '../db/schema.js';
import { chapterIndexLabel } from '../library/managed.js';
import { accessToEntity, checkId } from './access.js';
import { authenticate } from './auth-routes.js';
import { HttpError, asBody, notFound } from './http.js';

/** Finds what is linked to a part in an edition, through the chain of sources. A source that was removed still joins its copies. */
function linkedIn<T extends { id: string; src: string | null; ed: string | null }>(rows: T[], target: string): (id: string) => T | undefined {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const rootOf = (x: string) => { let at = x; for (let i = 0; i < 50; i++) { const src = byId.get(at)?.src; if (!src) break; at = src; } return at; };
  const there = new Map<string, T>();
  for (const r of rows) if (r.ed === target && !there.has(rootOf(r.id))) there.set(rootOf(r.id), r);
  return (id) => there.get(rootOf(id));
}

async function chapterRow(q: Q, id: string) {
  const c = (await q.select().from(chapter).where(eq(chapter.id, id)).limit(1))[0];
  if (!c) throw notFound();
  return c;
}

/** Unlinks the scenes and cues of segments (the parts below lose their source too). */
async function unlinkBelowSegments(tx: Tx, segmentIds: string[]): Promise<void> {
  if (!segmentIds.length) return;
  const scenes = (await tx.select({ id: scene.id }).from(scene).where(inArray(scene.segmentId, segmentIds))).map((s) => s.id);
  await tx.update(scene).set({ sourceId: null }).where(inArray(scene.segmentId, segmentIds));
  if (scenes.length) await tx.update(cue).set({ sourceId: null }).where(inArray(cue.sceneId, scenes));
}

export function registerEditionLinkRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };

  app.get('/api/chapters/:id/link-options', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      await accessToEntity(db, request.account!.id, 'chapter', id);
      const c = await chapterRow(db, id);
      const ed = c.editionId ? (await db.select().from(edition).where(eq(edition.id, c.editionId)).limit(1))[0] : undefined;
      if (!ed?.sourceEditionId) return { available: false, linked: null, options: [] };
      const theirs = await db.select().from(chapter).where(eq(chapter.editionId, ed.sourceEditionId)).orderBy(asc(chapter.position));
      const taken = new Set((await db.select({ s: chapter.sourceId }).from(chapter)
        .where(and(eq(chapter.editionId, ed.id), ne(chapter.id, id), isNotNull(chapter.sourceId)))).map((r) => r.s));
      const appendixes = theirs.filter((x) => x.appendix).map((x) => x.position);
      return {
        available: true, linked: c.sourceId,
        options: theirs.map((x) => ({ id: x.id, label: `${chapterIndexLabel(x.position, x.appendix, appendixes)} ${x.title}`, taken: taken.has(x.id) })),
      };
    });
  });

  app.post('/api/chapters/:id/link', { ...auth, bodyLimit: 1024 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const to = asBody(request.body).sourceId;
    const sourceId = to === null ? null : checkId(to);
    return inTransaction(async (tx) => {
      const access = await accessToEntity(tx, request.account!.id, 'chapter', id, { edit: true });
      const c = await chapterRow(tx, id);
      const ed = c.editionId ? (await tx.select().from(edition).where(eq(edition.id, c.editionId)).limit(1))[0] : undefined;
      if (!ed?.sourceEditionId) throw new HttpError(409, 'no_source', 'This edition has no source edition.');
      if (sourceId === null) {
        // Unlinking cascades: the chapter and everything in it forget their source.
        const segs = (await tx.select({ id: segment.id }).from(segment).where(eq(segment.chapterId, id))).map((s) => s.id);
        await tx.update(chapter).set({ sourceId: null, updatedAt: new Date() }).where(eq(chapter.id, id));
        if (segs.length) await tx.update(segment).set({ sourceId: null }).where(inArray(segment.id, segs));
        await unlinkBelowSegments(tx, segs);
      } else {
        const target = (await tx.select().from(chapter).where(eq(chapter.id, sourceId)).limit(1))[0];
        if (!target || target.editionId !== ed.sourceEditionId) throw notFound();
        const other = await tx.select({ id: chapter.id }).from(chapter).where(and(eq(chapter.editionId, ed.id), eq(chapter.sourceId, sourceId), ne(chapter.id, id))).limit(1);
        if (other.length) throw new HttpError(409, 'already_linked', 'Another chapter is already linked to that one.');
        await tx.update(chapter).set({ sourceId, updatedAt: new Date() }).where(eq(chapter.id, id));
      }
      await touchProject(tx, access.projectId, request.account!.id);
      return { ok: true };
    });
  });

  // The segment linked to this one in another edition (through the chain of sources, either way): for showing the
  // same place of the script in that edition. null when the edition has no linked segment. With ?cue, also the cue linked
  // to that one, in whichever segment it stands now; without one, the nearest cue of the segment that has one, those before first.
  app.get('/api/segments/:id/counterpart', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const { edition: to, cue: near } = request.query as { edition?: string; cue?: string };
    const target = checkId(String(to ?? '')), cueId = near ? checkId(near) : null;
    return withDb(async (db) => {
      const access = await accessToEntity(db, request.account!.id, 'segment', id);
      const rows = await db.select({ id: segment.id, src: segment.sourceId, ed: chapter.editionId }).from(segment)
        .innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(eq(chapter.projectId, access.projectId));
      const match = linkedIn(rows, target)(id);
      if (!cueId) return { segmentId: match?.id ?? null };
      const cues = await db.select({ id: cue.id, src: cue.sourceId, ed: chapter.editionId, segmentId: scene.segmentId }).from(cue).innerJoin(scene, eq(scene.id, cue.sceneId))
        .innerJoin(segment, eq(segment.id, scene.segmentId)).innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(eq(chapter.projectId, access.projectId))
        .orderBy(asc(scene.position), asc(cue.startMs), asc(cue.id));
      const linked = linkedIn(cues, target), own = cues.filter((c) => c.segmentId === id), at = own.findIndex((c) => c.id === cueId);
      for (const c of at < 0 ? [] : [...own.slice(0, at + 1).reverse(), ...own.slice(at + 1)]) {
        const there = linked(c.id);
        if (there) return { segmentId: there.segmentId, cueId: there.id };
      }
      return { segmentId: match?.id ?? null };
    });
  });

  // The segment linked to this one in another edition, and for each of its cues that has one, the cue linked to it there
  // (through the chain of sources, either way): for two script views locked together.
  app.get('/api/segments/:id/pairs', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const target = checkId(String((request.query as { edition?: string }).edition ?? ''));
    return withDb(async (db) => {
      const access = await accessToEntity(db, request.account!.id, 'segment', id);
      const rows = await db.select({ id: segment.id, src: segment.sourceId, ed: chapter.editionId }).from(segment)
        .innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(eq(chapter.projectId, access.projectId));
      const match = linkedIn(rows, target)(id);
      if (!match || match.id === id) return { segmentId: null, cues: {} };
      const cues = await db.select({ id: cue.id, src: cue.sourceId, ed: chapter.editionId, segmentId: scene.segmentId }).from(cue).innerJoin(scene, eq(scene.id, cue.sceneId))
        .innerJoin(segment, eq(segment.id, scene.segmentId)).innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(eq(chapter.projectId, access.projectId))
        .orderBy(asc(scene.position), asc(cue.startMs), asc(cue.id));
      const linked = linkedIn(cues, target), pairs: Record<string, string> = {};
      for (const c of cues) {
        if (c.segmentId !== id) continue;
        const there = linked(c.id);
        if (there?.segmentId === match.id) pairs[c.id] = there.id;
      }
      return { segmentId: match.id, cues: pairs };
    });
  });

  app.get('/api/segments/:id/link-options', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      await accessToEntity(db, request.account!.id, 'segment', id);
      const s = (await db.select().from(segment).where(eq(segment.id, id)).limit(1))[0];
      if (!s) throw notFound();
      const c = await chapterRow(db, s.chapterId);
      if (!c.sourceId) return { available: false, linked: null, options: [] };
      const theirs = await db.select().from(segment).where(eq(segment.chapterId, c.sourceId)).orderBy(asc(segment.position));
      const taken = new Set((await db.select({ s: segment.sourceId }).from(segment)
        .where(and(eq(segment.chapterId, c.id), ne(segment.id, id), isNotNull(segment.sourceId)))).map((r) => r.s));
      return { available: true, linked: s.sourceId, options: theirs.map((x) => ({ id: x.id, label: `${x.position} ${x.title}`, taken: taken.has(x.id) })) };
    });
  });

  app.post('/api/segments/:id/link', { ...auth, bodyLimit: 1024 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const to = asBody(request.body).sourceId;
    const sourceId = to === null ? null : checkId(to);
    return inTransaction(async (tx) => {
      const access = await accessToEntity(tx, request.account!.id, 'segment', id, { edit: true });
      const s = (await tx.select().from(segment).where(eq(segment.id, id)).limit(1))[0]!;
      const c = await chapterRow(tx, s.chapterId);
      if (!c.sourceId) throw new HttpError(409, 'chapter_not_linked', 'Link the chapter first.');
      if (sourceId === null) {
        await tx.update(segment).set({ sourceId: null, updatedAt: new Date() }).where(eq(segment.id, id));
        await unlinkBelowSegments(tx, [id]);
      } else {
        const target = (await tx.select().from(segment).where(eq(segment.id, sourceId)).limit(1))[0];
        if (!target || target.chapterId !== c.sourceId) throw notFound();
        const other = await tx.select({ id: segment.id }).from(segment).where(and(eq(segment.chapterId, c.id), eq(segment.sourceId, sourceId), ne(segment.id, id))).limit(1);
        if (other.length) throw new HttpError(409, 'already_linked', 'Another segment is already linked to that one.');
        await tx.update(segment).set({ sourceId, updatedAt: new Date() }).where(eq(segment.id, id));
      }
      await touchProject(tx, access.projectId, request.account!.id);
      return { ok: true };
    });
  });
}

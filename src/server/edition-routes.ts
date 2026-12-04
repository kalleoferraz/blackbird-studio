/**
 * Routes of the editions of a media project (Bible, section 5, Editions): the list shown in Project Overview.
 */
import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, like, or, sql } from 'drizzle-orm';
import { withDb, type Q } from '../db/client.js';
import { asset, chapter, cue, scene, segment } from '../db/schema.js';
import { languageProfile } from '../shared/languages.js';
import { STORYLINE } from '../library/managed.js';
import { accessTo, checkId } from './access.js';
import { authenticate } from './auth-routes.js';
import { editionRolesOf, editionsOf, type EditionRow } from './editions.js';

/** Where an edition keeps its own files: the root Storyline for the original, `Editions/<folder>/` for the others. */
export const EDITIONS_ROOT = 'Editions';
export function editionFolderOf(ed: EditionRow): string | null {
  return ed.isOriginal ? null : ed.folder ? `${EDITIONS_ROOT}/${ed.folder}` : null;
}

/** The flag of a BCP 47 tag's region (pt-BR gives the Brazilian flag); empty without a region. */
export function flagOf(tag: string): string {
  const region = tag.split('-').find((p, i) => i > 0 && /^[A-Za-z]{2}$/.test(p));
  if (!region) return '';
  return [...region.toUpperCase()].map((c) => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65)).join('');
}

async function editionFacts(q: Q, projectId: string, eds: EditionRow[]) {
  // Size: the edition's own files (its Storyline, or its folder under Editions), their lightweight copies included.
  const sizes = new Map<string, number>();
  for (const ed of eds) {
    const folder = editionFolderOf(ed);
    const where = ed.isOriginal
      ? or(like(asset.path, `${STORYLINE}/%`), ed.coverAssetId ? eq(asset.id, ed.coverAssetId) : undefined)
      : folder ? like(asset.path, `${folder}/%`) : sql`false`;
    const r = await q.select({ n: sql<number>`COALESCE(SUM(${asset.size} + COALESCE(${asset.sizeLightweight}, 0)), 0)` })
      .from(asset).where(and(eq(asset.projectId, projectId), where));
    sizes.set(ed.id, Number(r[0]?.n ?? 0));
  }
  // Last edit: the latest change to a chapter, segment, scene or cue of the edition.
  const ids = eds.map((e) => e.id);
  const last = new Map<string, Date>();
  const bump = (id: string | null, at: Date | string | null) => {
    if (!id || !at) return;
    const d = new Date(at);
    if (!last.has(id) || last.get(id)! < d) last.set(id, d);
  };
  if (ids.length) {
    for (const r of await q.select({ e: chapter.editionId, at: sql<string>`MAX(${chapter.updatedAt})` }).from(chapter).where(inArray(chapter.editionId, ids)).groupBy(chapter.editionId)) bump(r.e, r.at);
    for (const r of await q.select({ e: chapter.editionId, at: sql<string>`MAX(${segment.updatedAt})` }).from(segment).innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(inArray(chapter.editionId, ids)).groupBy(chapter.editionId)) bump(r.e, r.at);
    for (const r of await q.select({ e: chapter.editionId, at: sql<string>`MAX(${cue.updatedAt})` }).from(cue).innerJoin(scene, eq(scene.id, cue.sceneId))
      .innerJoin(segment, eq(segment.id, scene.segmentId)).innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(inArray(chapter.editionId, ids)).groupBy(chapter.editionId)) bump(r.e, r.at);
  }
  return { sizes, last };
}

export function editionView(ed: EditionRow, facts?: { size: number; lastEditedAt: Date | null }) {
  const lang = languageProfile(ed.language);
  return {
    id: ed.id, language: ed.language, languageLabel: lang?.label ?? ed.language.toUpperCase(), flag: flagOf(ed.language),
    title: ed.title, subtitle: ed.subtitle, nickname: ed.nickname, isOriginal: ed.isOriginal, sourceEditionId: ed.sourceEditionId,
    folder: editionFolderOf(ed), coverAssetId: ed.coverAssetId, createdAt: ed.createdAt.toISOString(),
    ...(facts ? { sizeBytes: facts.size, lastEditedAt: facts.lastEditedAt?.toISOString() ?? null } : {}),
  };
}

export function registerEditionRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };

  /** The editions of a media project. An author sees all; another member only the editions with a role of theirs. */
  app.get('/api/projects/:id/editions', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      const access = await accessTo(db, request.account!.id, id);
      let eds = await editionsOf(db, id);
      if (access.role !== 'author') {
        const mine = new Set((await editionRolesOf(db, id, request.account!.id)).map((r) => r.editionId));
        eds = eds.filter((e) => mine.has(e.id));
      }
      const { sizes, last } = await editionFacts(db, id, eds);
      return { editions: eds.map((e) => editionView(e, { size: sizes.get(e.id) ?? 0, lastEditedAt: last.get(e.id) ?? null })) };
    });
  });
}

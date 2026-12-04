/**
 * Routes of the editions of a media project (Bible, section 5, Editions): the list shown in Project Overview.
 */
import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, like, ne, or, sql } from 'drizzle-orm';
import { inTransaction, withDb, type Q, type Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { touchProject } from '../db/touch.js';
import { sanitizePart } from '../library/storyline.js';
import { asset, chapter, cue, edition, scene, segment } from '../db/schema.js';
import { languageProfile } from '../shared/languages.js';
import { STORYLINE } from '../library/managed.js';
import { accessTo, checkId } from './access.js';
import { HttpError, asBody, badRequest, optString, reqString } from './http.js';
import { authenticate } from './auth-routes.js';
import { copyEdition } from './edition-copy.js';
import { editionRolesOf, editionsOf, resolveEdition, type EditionRow } from './editions.js';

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

/** The folder of an edition under Editions/: "{lang} - {title}", sanitized like chapter folders, a number on collision. */
export async function editionFolderName(q: Q, projectId: string, language: string, title: string, exceptId?: string): Promise<string> {
  const base = `${language} - ${sanitizePart(title, 100)}`;
  const taken = new Set((await q.select({ f: edition.folder }).from(edition)
    .where(and(eq(edition.projectId, projectId), exceptId ? ne(edition.id, exceptId) : undefined))).map((r) => (r.f ?? '').toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 1000; n++) { const c = `${base} (${n})`; if (!taken.has(c.toLowerCase())) return c; }
  return `${base} ${newUlid().slice(-4)}`;
}

/** Who may make an edition from a given one: the author, or an editor of that edition. */
export async function mayCreateFrom(q: Q, projectId: string, userId: string, role: string, sourceId: string): Promise<boolean> {
  if (role === 'author') return true;
  return (await editionRolesOf(q, projectId, userId)).some((r) => r.editionId === sourceId && r.role === 'editor');
}

/** Creates an edition copied from a source edition (the copy itself is added by copyEdition). */
export async function createEdition(tx: Tx, projectId: string, userId: string, input: {
  source: EditionRow; title: string; subtitle: string | null; nickname: string | null; language: string;
}): Promise<EditionRow> {
  const now = new Date();
  const row: EditionRow = {
    id: newUlid(), projectId, language: input.language, title: input.title, subtitle: input.subtitle, nickname: input.nickname,
    sourceEditionId: input.source.id, isOriginal: false, folder: await editionFolderName(tx, projectId, input.language, input.title),
    coverAssetId: null, speechUnits: 0, speechMs: 0, createdByUserId: userId, createdAt: now, updatedAt: now,
  };
  // The same language keeps learning from where the source is; another language starts from its defaults.
  if (input.language === input.source.language) { row.speechUnits = input.source.speechUnits; row.speechMs = input.source.speechMs; }
  await tx.insert(edition).values(row);
  return row;
}

export function registerEditionRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };

  app.post('/api/projects/:id/editions', { ...auth, bodyLimit: 8192 }, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const sourceId = checkId(body.source);
    const title = reqString(body, 'title', 200);
    const subtitle = (optString(body, 'subtitle', 200, { allowNull: true }) || null) as string | null;
    const nickname = (optString(body, 'nickname', 200, { allowNull: true }) || null) as string | null;
    const language = reqString(body, 'language', 16);
    if (!languageProfile(language)) throw badRequest('invalid_language');
    const made = await inTransaction(async (tx) => {
      const access = await accessTo(tx, request.account!.id, id);
      const source = await resolveEdition(tx, id, sourceId);
      if (!(await mayCreateFrom(tx, id, request.account!.id, access.role, source.id))) {
        throw new HttpError(403, 'read_only', 'Only the author or an editor of that edition can make an edition from it.');
      }
      const ed = await createEdition(tx, id, request.account!.id, { source, title, subtitle, nickname, language });
      await copyEdition(tx, source, ed);
      await touchProject(tx, id, request.account!.id);
      return ed;
    });
    return reply.code(201).send(editionView(made, { size: 0, lastEditedAt: null }));
  });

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

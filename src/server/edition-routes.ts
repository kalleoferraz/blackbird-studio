/**
 * Routes of the editions of a media project (Bible, section 5, Editions): the list shown in Project Overview.
 */
import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, like, ne, or, sql } from 'drizzle-orm';
import { inTransaction, withDb, type Q, type Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { touchProject } from '../db/touch.js';
import { sanitizePart } from '../library/storyline.js';
import { MAX_PICTURE, assetsUnder, detect, dirOf, findByHash, freeName, moveAsset, removeFiles, renameDerived, sha256, splitName, storeFile, type AssetRow } from '../library/files.js';
import { coverStamp } from '../library/covers.js';
import { blobStore } from '../storage/blob-store.js';
import { asset, chapter, character, characterEdition, clip, cue, edition, editionMemberCharacter, membership, note, project, scene, segment, user } from '../db/schema.js';
import { languageProfile } from '../shared/languages.js';
import { STORYLINE } from '../library/managed.js';
import { accessTo, checkId, editionAccess } from './access.js';
import { notFound } from './http.js';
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
    coverAssetId: null, aiPrompt: null, speechUnits: 0, speechMs: 0, createdByUserId: userId, createdAt: now, updatedAt: now,
  };
  // The same language keeps learning from where the source is; another language starts from its defaults.
  if (input.language === input.source.language) { row.speechUnits = input.source.speechUnits; row.speechMs = input.source.speechMs; }
  await tx.insert(edition).values(row);
  return row;
}

/** The folder kept files of a removed edition go to, in the Project Library. */
export const SHARED_STORYLINE = 'Shared Storyline';

/** An edition's own files: the root Storyline for the original, its folder under Editions/ for the others. */
async function ownFiles(q: Q, ed: EditionRow): Promise<AssetRow[]> {
  if (ed.isOriginal) return assetsUnder(q, ed.projectId, STORYLINE);
  const folder = editionFolderOf(ed);
  return folder ? assetsUnder(q, ed.projectId, folder) : [];
}

/** Of an edition's files, those that takes in other editions use, with the editions using them. */
async function usedElsewhere(q: Q, ed: EditionRow, files: AssetRow[]) {
  if (!files.length) return [];
  const uses = await q.select({ assetId: clip.assetId, cueId: clip.cueId, editionId: chapter.editionId }).from(clip)
    .innerJoin(cue, eq(cue.id, clip.cueId)).innerJoin(scene, eq(scene.id, cue.sceneId)).innerJoin(segment, eq(segment.id, scene.segmentId))
    .innerJoin(chapter, eq(chapter.id, segment.chapterId))
    .where(and(inArray(clip.assetId, files.map((f) => f.id)), ne(chapter.editionId, ed.id)));
  const eds = new Map((await editionsOf(q, ed.projectId)).map((e) => [e.id, e]));
  return files.filter((f) => uses.some((u) => u.assetId === f.id)).map((f) => {
    const mine = uses.filter((u) => u.assetId === f.id);
    return {
      asset: f, cueIds: [...new Set(mine.map((u) => u.cueId))],
      editions: [...new Set(mine.map((u) => u.editionId))].map((id) => { const e = id ? eds.get(id) : undefined; return e ? `${e.language} - ${e.title}` : '?'; }),
    };
  });
}

/** Where a kept file goes under Shared Storyline: the same structure below the edition's Storyline. */
function sharedPathOf(ed: EditionRow, path: string): string {
  let rel = path;
  const folder = editionFolderOf(ed);
  if (folder && rel.toLowerCase().startsWith(folder.toLowerCase() + '/')) rel = rel.slice(folder.length + 1);
  if (rel.toLowerCase().startsWith(STORYLINE.toLowerCase() + '/')) rel = rel.slice(STORYLINE.length + 1);
  return `${SHARED_STORYLINE}/${rel}`;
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

  /** Changes an edition's title, subtitle, nickname or language; a new title or language renames its library folder. */
  app.patch('/api/editions/:id', { ...auth, bodyLimit: 8192 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const title = 'title' in body ? reqString(body, 'title', 200) : undefined;
    const subtitle = optString(body, 'subtitle', 200, { allowNull: true });
    const nickname = optString(body, 'nickname', 200, { allowNull: true });
    const language = 'language' in body ? reqString(body, 'language', 16) : undefined;
    if (language !== undefined && !languageProfile(language)) throw badRequest('invalid_language');
    let move: { projectId: string; from: string; to: string } | null = null;
    const out = await inTransaction(async (tx) => {
      const ed = await editable(tx, request.account!.id, id);
      const set: Partial<EditionRow> = { updatedAt: new Date() };
      if (title !== undefined) set.title = title;
      if (subtitle !== undefined) set.subtitle = subtitle || null;
      if (nickname !== undefined) set.nickname = nickname || null;
      if (language !== undefined) set.language = language;
      if (!ed.isOriginal && ed.folder && (title !== undefined || language !== undefined)) {
        const folder = await editionFolderName(tx, ed.projectId, language ?? ed.language, title ?? ed.title, ed.id);
        if (folder !== ed.folder) {
          set.folder = folder;
          const from = `${EDITIONS_ROOT}/${ed.folder}`, to = `${EDITIONS_ROOT}/${folder}`;
          // The files' paths follow the folder (master and lightweight copy); the disk is renamed after the commit.
          for (const col of ['path', 'lightweight_path'] as const) {
            const c = sql.raw('`' + col + '`');
            await tx.execute(sql`UPDATE ${asset} SET ${c} = CONCAT(${to}, SUBSTRING(${c}, ${from.length + 1}))
              WHERE ${asset.projectId} = ${ed.projectId} AND ${c} LIKE ${from.replace(/[\\%_]/g, '\\$&') + '/%'}`);
          }
          move = { projectId: ed.projectId, from, to };
        }
      }
      await tx.update(edition).set(set).where(eq(edition.id, ed.id));
      await touchProject(tx, ed.projectId, request.account!.id);
      return (await tx.select().from(edition).where(eq(edition.id, ed.id)).limit(1))[0]!;
    });
    const m = move as { projectId: string; from: string; to: string } | null;
    if (m) await blobStore().rename(m.projectId, m.from, m.to).catch((e) => request.log.error(e));
    return editionView(out);
  });

  /** What removing an edition would touch: the files of it that other editions use. */
  // Everything still to translate in an edition, in story order: cues (with place and the source's text) and characters.
  app.get('/api/editions/:id/to-translate', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      const ed = (await db.select().from(edition).where(eq(edition.id, id)).limit(1))[0];
      if (!ed) throw notFound();
      await editionAccess(db, request.account!.id, ed.projectId, ed.id);
      const rows = await db
        .select({ id: cue.id, sourceId: cue.sourceId, text: cue.textMd, type: cue.type, startMs: cue.startMs,
          chapterTitle: chapter.title, chapterPos: chapter.position, segmentId: segment.id, segmentTitle: segment.title, segmentPos: segment.position, scenePos: scene.position })
        .from(cue)
        .innerJoin(scene, eq(scene.id, cue.sceneId))
        .innerJoin(segment, eq(segment.id, scene.segmentId))
        .innerJoin(chapter, eq(chapter.id, segment.chapterId))
        .where(and(eq(chapter.editionId, ed.id), eq(cue.review, 'translation')))
        .orderBy(chapter.position, segment.position, scene.position, cue.startMs);
      const sourceIds = rows.map((r) => r.sourceId).filter((x): x is string => !!x);
      const sources = new Map<string, string>();
      for (let i = 0; i < sourceIds.length; i += 500) {
        for (const r of await db.select({ id: cue.id, text: cue.textMd }).from(cue).where(inArray(cue.id, sourceIds.slice(i, i + 500)))) sources.set(r.id, r.text);
      }
      const chars = await db.select({ id: character.id, name: character.name })
        .from(characterEdition).innerJoin(character, eq(character.id, characterEdition.characterId))
        .where(and(eq(characterEdition.editionId, ed.id), eq(characterEdition.review, 'translation'), eq(characterEdition.removed, false)))
        .orderBy(character.name);
      return {
        cues: rows.map((r) => ({ id: r.id, type: r.type, segmentId: r.segmentId, chapter: r.chapterTitle, segment: r.segmentTitle, scene: r.scenePos, startMs: r.startMs,
          original: (r.sourceId ? sources.get(r.sourceId) : undefined) ?? r.text })),
        characters: chars,
      };
    });
  });

  // Every cue with a review flag in an edition, in story order, with its place, timing, text and flag.
  app.get('/api/editions/:id/flagged', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      const ed = (await db.select().from(edition).where(eq(edition.id, id)).limit(1))[0];
      if (!ed) throw notFound();
      await editionAccess(db, request.account!.id, ed.projectId, ed.id);
      const rows = await db
        .select({ id: cue.id, type: cue.type, lyrics: cue.lyrics, characterId: cue.characterId, text: cue.textMd, startMs: cue.startMs, lengthMs: cue.lengthMs, review: cue.review, reviewInfo: cue.reviewInfo,
          chapterId: chapter.id, chapter: chapter.title, segmentId: segment.id, segment: segment.title, segmentPos: segment.position, sceneId: scene.id, scene: scene.position, sceneLabel: scene.label })
        .from(cue)
        .innerJoin(scene, eq(scene.id, cue.sceneId))
        .innerJoin(segment, eq(segment.id, scene.segmentId))
        .innerJoin(chapter, eq(chapter.id, segment.chapterId))
        .where(and(eq(chapter.editionId, ed.id), sql`${cue.review} is not null`))
        .orderBy(chapter.position, segment.position, scene.position, cue.startMs);
      return { cues: rows };
    });
  });

  // A voice actor's speeches still without a take in an edition, in story order, with their length.
  app.get('/api/editions/:id/to-record', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const me = request.account!.id;
    return withDb(async (db) => {
      const ed = (await db.select().from(edition).where(eq(edition.id, id)).limit(1))[0];
      if (!ed) throw notFound();
      await editionAccess(db, me, ed.projectId, ed.id);
      const mine = (await db.select({ c: editionMemberCharacter.characterId }).from(editionMemberCharacter)
        .where(and(eq(editionMemberCharacter.userId, me), eq(editionMemberCharacter.editionId, ed.id)))).map((r) => r.c);
      if (!mine.length) return { cues: [], playing: [] };
      const playing = await db.select({ id: character.id, baseName: character.name, editionName: characterEdition.name, colour: character.defaultColour })
        .from(character).leftJoin(characterEdition, and(eq(characterEdition.characterId, character.id), eq(characterEdition.editionId, ed.id)))
        .where(inArray(character.id, mine)).orderBy(character.name);
      const rows = await db
        .select({ id: cue.id, text: cue.textMd, lengthMs: cue.lengthMs, startMs: cue.startMs, characterId: cue.characterId,
          baseName: character.name, editionName: characterEdition.name, colour: character.defaultColour,
          chapterTitle: chapter.title, segmentId: segment.id, segmentTitle: segment.title, scenePos: scene.position })
        .from(cue)
        .innerJoin(scene, eq(scene.id, cue.sceneId))
        .innerJoin(segment, eq(segment.id, scene.segmentId))
        .innerJoin(chapter, eq(chapter.id, segment.chapterId))
        .innerJoin(character, eq(character.id, cue.characterId))
        .leftJoin(characterEdition, and(eq(characterEdition.characterId, cue.characterId), eq(characterEdition.editionId, ed.id)))
        .where(and(eq(chapter.editionId, ed.id), eq(cue.type, 'speech'), inArray(cue.characterId, mine), or(sql`${cue.clipId} is null`, eq(cue.review, 'audio'))))
        .orderBy(chapter.position, segment.position, scene.position, cue.startMs);
      return {
        cues: rows.map((r) => ({ id: r.id, segmentId: r.segmentId, chapter: r.chapterTitle, segment: r.segmentTitle, scene: r.scenePos, startMs: r.startMs,
          lengthMs: r.lengthMs, text: r.text, character: r.editionName ?? r.baseName, colour: r.colour })),
        playing: playing.map((c) => ({ id: c.id, name: c.editionName ?? c.baseName, colour: c.colour })),
      };
    });
  });

  app.get('/api/editions/:id/removal', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      const ed = (await db.select().from(edition).where(eq(edition.id, id)).limit(1))[0];
      if (!ed) throw notFound();
      await accessTo(db, request.account!.id, ed.projectId, { need: 'project.delete' });
      const files = await ownFiles(db, ed);
      const used = await usedElsewhere(db, ed, files);
      const count = (await editionsOf(db, ed.projectId)).length;
      return { files: files.length, last: count <= 1, used: used.map((u) => ({ assetId: u.asset.id, path: u.asset.path, editions: u.editions })) };
    });
  });

  /**
   * Removes an edition (the author only; Bible, section 5, Editions, Removing). Its script and its own files go.
   * Files that other editions use: `files=keep` moves them to Shared Storyline, where those takes keep using them;
   * `files=remove` deletes them too, leaving those takes a missing file and a comment by the person who removed it.
   */
  app.delete('/api/editions/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const mode = (request.query as { files?: string }).files;
    const gone: AssetRow[] = [];
    let dropFolder: string | null = null;
    let projectId = '';
    await inTransaction(async (tx) => {
      const ed = (await tx.select().from(edition).where(eq(edition.id, id)).limit(1))[0];
      if (!ed) throw notFound();
      projectId = ed.projectId;
      const access = await accessTo(tx, request.account!.id, ed.projectId, { need: 'project.delete' });
      if (access.role !== 'author') throw new HttpError(403, 'read_only', 'Only an author can remove an edition.');
      if ((await editionsOf(tx, ed.projectId)).length <= 1) throw new HttpError(409, 'last_edition', 'A media project keeps at least one edition.');
      const files = await ownFiles(tx, ed);
      const used = await usedElsewhere(tx, ed, files);
      if (used.length && mode !== 'keep' && mode !== 'remove') {
        throw new HttpError(409, 'files_in_use', 'Other editions use some of its files: keep them or remove them all.', { used: used.length });
      }
      // The edition's script: chapters cascade to segments, scenes, lanes, cues, clips and their notes.
      await tx.delete(chapter).where(eq(chapter.editionId, ed.id));
      const usedIds = new Set(used.map((u) => u.asset.id));
      if (mode === 'keep') {
        for (const u of used) {
          const to = sharedPathOf(ed, u.asset.path);
          const name = await freeName(tx, ed.projectId, dirOf(to), to.slice(to.lastIndexOf('/') + 1),
            (n) => (u.asset.lightweightPath ? renameDerived(u.asset.lightweightPath.slice(u.asset.lightweightPath.lastIndexOf('/') + 1), `${dirOf(to)}/${n}`, u.asset.mediaKind) : null));
          await moveAsset(tx, u.asset, `${dirOf(to)}/${name}`);
          // The takes are no longer pointers: the file is shared now, and stays where it is.
          await tx.update(clip).set({ sourceClipId: null }).where(eq(clip.assetId, u.asset.id));
        }
      } else if (mode === 'remove' && used.length) {
        const who = (await tx.select({ name: user.displayName }).from(user).where(eq(user.id, request.account!.id)).limit(1))[0];
        const now = new Date();
        for (const u of used) {
          gone.push(u.asset);
          await tx.update(asset).set({ fileState: 'missing', updatedAt: now }).where(eq(asset.id, u.asset.id));
          for (const cueId of u.cueIds) {
            await tx.insert(note).values({
              id: newUlid(), projectId: ed.projectId, authorUserId: request.account!.id, authorKind: 'user', type: 'comment',
              textMd: `Removed by ${who?.name ?? 'user'} in the original: ${u.asset.path}`, cueId, createdAt: now,
            });
          }
        }
      }
      // Files no other edition uses go with the edition.
      const unused = files.filter((f) => !usedIds.has(f.id));
      if (unused.length) {
        await tx.delete(clip).where(inArray(clip.assetId, unused.map((f) => f.id)));
        await tx.delete(asset).where(inArray(asset.id, unused.map((f) => f.id)));
        gone.push(...unused);
      }
      await tx.delete(edition).where(eq(edition.id, ed.id));
      dropFolder = editionFolderOf(ed);
      await touchProject(tx, ed.projectId, request.account!.id);
    });
    // The disk follows once the rows are gone.
    for (const a of gone) await removeFiles(a);
    if (dropFolder) await blobStore().removeDir(projectId, dropFolder).catch(() => undefined);
    return { ok: true };
  });

  /** May this user change the edition (its cover)? The author, or an editor of that edition. */
  const editable = async (q: Q, userId: string, editionId: string): Promise<EditionRow> => {
    const ed = (await q.select().from(edition).where(eq(edition.id, editionId)).limit(1))[0];
    if (!ed) throw notFound();
    const access = await accessTo(q, userId, ed.projectId);
    if (!(await mayCreateFrom(q, ed.projectId, userId, access.role, ed.id))) throw new HttpError(403, 'read_only', 'Only the author or an editor of this edition can change it.');
    return ed;
  };

  /**
   * An edition's cover: `cover.{ext}` in its folder (Bible, section 5, Editions). The original edition uses the
   * project's cover. A replaced cover stays beside it as cover_{stamp}.{ext}.
   */
  app.put('/api/editions/:id/cover', { preHandler: authenticate(), bodyLimit: MAX_PICTURE + 4096 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const b = request.body;
    if (!Buffer.isBuffer(b)) throw badRequest('invalid_body', 'Send the image as the request body.');
    const name = String((request.query as { name?: string }).name ?? 'cover');
    return withDb(async (db) => {
      const ed = await editable(db, request.account!.id, id);
      const folder = editionFolderOf(ed);
      if (!folder) throw new HttpError(409, 'original_uses_project_cover', "The original edition uses the project's cover.");
      const d = await detect(name, b);
      if (d.kind !== 'image') throw new HttpError(415, 'unsupported_type', 'Choose a JPEG, PNG, WebP, SVG or GIF image.');
      const dup = await findByHash(db, ed.projectId, sha256(b));
      if (dup && dup.id === ed.coverAssetId) return { coverAssetId: dup.id, changed: false };
      if (dup) throw new HttpError(409, 'already_in_library', `This image is already in the library at ${dup.path}.`, { path: dup.path });
      const cur = ed.coverAssetId ? (await db.select().from(asset).where(eq(asset.id, ed.coverAssetId)).limit(1))[0] : undefined;
      if (cur) {
        await db.update(edition).set({ coverAssetId: null }).where(eq(edition.id, ed.id));
        const target = `${dirOf(cur.path)}/cover_${coverStamp(new Date())}${splitName(cur.path).ext}`;
        const free = await freeName(db, ed.projectId, dirOf(target), target.slice(target.lastIndexOf('/') + 1), () => null);
        await moveAsset(db, cur, `${dirOf(target)}/${free}`);
      }
      const stored = await storeFile(db, { projectId: ed.projectId, folder, name: `cover${d.ext}`, data: b, only: ['image'], exactName: true, maxBytes: MAX_PICTURE });
      await db.update(edition).set({ coverAssetId: stored.asset.id, updatedAt: new Date() }).where(eq(edition.id, ed.id));
      await touchProject(db, ed.projectId, request.account!.id);
      return { coverAssetId: stored.asset.id, changed: true };
    });
  });

  app.delete('/api/editions/:id/cover', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      const ed = await editable(db, request.account!.id, id);
      await db.update(edition).set({ coverAssetId: null, updatedAt: new Date() }).where(eq(edition.id, ed.id));
      await touchProject(db, ed.projectId, request.account!.id);
      return { ok: true };
    });
  });

  /** The project's cover becomes an edition's cover (the author). */
  app.post('/api/editions/:id/cover/use-for-project', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      const ed = (await db.select().from(edition).where(eq(edition.id, id)).limit(1))[0];
      if (!ed) throw notFound();
      const access = await accessTo(db, request.account!.id, ed.projectId, { need: 'project.delete' });
      if (access.role !== 'author') throw new HttpError(403, 'read_only', 'Only an author can change the project cover.');
      if (!ed.coverAssetId) throw new HttpError(409, 'no_cover', 'This edition has no cover.');
      await db.update(project).set({ coverAssetId: ed.coverAssetId, coverCrop: null, updatedAt: new Date() }).where(eq(project.id, ed.projectId));
      await touchProject(db, ed.projectId, request.account!.id);
      return { coverAssetId: ed.coverAssetId };
    });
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
      // My role in each edition (an author's is author everywhere) and, for a voice actor, the characters assigned.
      const mine = access.role === 'author' ? [] : await editionRolesOf(db, id, request.account!.id);
      const chars = await db.select({ editionId: editionMemberCharacter.editionId, characterId: editionMemberCharacter.characterId })
        .from(editionMemberCharacter).where(and(eq(editionMemberCharacter.userId, request.account!.id), inArray(editionMemberCharacter.editionId, eds.map((e) => e.id).concat('-'))));
      const m = (await db.select({ last: membership.lastEditionId }).from(membership)
        .where(and(eq(membership.userId, request.account!.id), eq(membership.projectId, id))).limit(1))[0];
      const chosen = eds.find((e) => e.id === m?.last)?.id ?? null;
      return { chosen, editions: eds.map((e) => ({ ...editionView(e, { size: sizes.get(e.id) ?? 0, lastEditedAt: last.get(e.id) ?? null }),
        myRole: access.role === 'author' ? 'author' : (mine.find((r) => r.editionId === e.id)?.role ?? 'reader'),
        myCharacterIds: chars.filter((c) => c.editionId === e.id).map((c) => c.characterId) })) };
    });
  });

  /** Remembers the edition this member last chose in the script. */
  app.put('/api/projects/:id/edition-choice', { ...auth, bodyLimit: 1024 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const editionId = checkId(asBody(request.body).edition);
    return withDb(async (db) => {
      const access = await accessTo(db, request.account!.id, id);
      const ed = await resolveEdition(db, id, editionId);
      if (access.role !== 'author' && !(await editionRolesOf(db, id, request.account!.id)).some((r) => r.editionId === ed.id)) throw notFound();
      await db.update(membership).set({ lastEditionId: ed.id }).where(and(eq(membership.userId, request.account!.id), eq(membership.projectId, id)));
      return { chosen: ed.id };
    });
  });
}

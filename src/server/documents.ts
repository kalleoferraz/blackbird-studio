/**
 * Documents: groups (one level) of Markdown documents of a media project (Bible, decision log 2026-11-29). The text
 * is stored in the database and saved on request. A file a document uses is an asset of the library, linked in the
 * text as `file:<id>`; another document is linked as `doc:<id>`. Uploads made in a document go to
 * `Documents/<group>/`, a folder that follows the group's name.
 */
import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { inTransaction, withDb, type Q, type Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { checkBase, claimOp, givenId, idFor } from './offline.js';
import { touchProject } from '../db/touch.js';
import { asset, clip, document, documentGroup, note } from '../db/schema.js';
import { kickAudioJobs } from '../audio/jobs.js';
import { MAX_UPLOAD, assetsUnder, cleanFileName, dirOf, freeName, join, moveAsset, renameDerived, storeFile, type AssetRow } from '../library/files.js';
import { trashFile } from '../library/trash.js';
import { documentFolder } from '../library/managed.js';
import { DEFAULT_GROUPS, documentLinksOf, fileIdsIn, headingsOf } from '../shared/documents.js';
import { releaseDocumentSources } from './references.js';
import { blobStore } from '../storage/blob-store.js';
import { accessTo, accessToEntity, checkId } from './access.js';
import { authenticate } from './auth-routes.js';
import { HttpError, asBody, badRequest, reqString } from './http.js';
import { assetView, usageOf } from './library.js';
import { deleteTargetNotes } from './notes.js';

export const GROUP_NAME_MAX = 80;
export const TITLE_MAX = 200;
export const DOCUMENT_TEXT_MAX = 1_000_000;

type Group = typeof documentGroup.$inferSelect;
type Doc = typeof document.$inferSelect;

/** The groups a new media project starts with. */
export async function createDefaultGroups(tx: Tx, projectId: string): Promise<void> {
  const now = new Date();
  await tx.insert(documentGroup).values(DEFAULT_GROUPS.map((name, i) => ({ id: newUlid(), projectId, name, position: i + 1, createdAt: now, updatedAt: now })));
}

const groupsOf = (q: Q, projectId: string) =>
  q.select().from(documentGroup).where(eq(documentGroup.projectId, projectId)).orderBy(asc(documentGroup.position), asc(documentGroup.id));
const docsIn = (q: Q, groupId: string) =>
  q.select({ id: document.id }).from(document).where(eq(document.groupId, groupId)).orderBy(asc(document.position), asc(document.id));

async function tree(q: Q, projectId: string) {
  const groups = await groupsOf(q, projectId);
  const docs = await q
    .select({ id: document.id, groupId: document.groupId, title: document.title, textMd: document.textMd, updatedAt: document.updatedAt })
    .from(document).where(eq(document.projectId, projectId)).orderBy(asc(document.position), asc(document.id));
  return {
    groups: groups.map((g) => ({
      id: g.id, name: g.name,
      documents: docs.filter((d) => d.groupId === g.id).map((d) => ({ id: d.id, title: d.title, updatedAt: d.updatedAt.toISOString(), headings: headingsOf(d.textMd), links: documentLinksOf(d.textMd) })),
    })),
  };
}

const view = (d: Doc) => ({ id: d.id, groupId: d.groupId, title: d.title, textMd: d.textMd, revision: d.revision, updatedAt: d.updatedAt.toISOString() });

const groupRow = async (q: Q, id: string): Promise<Group> => (await q.select().from(documentGroup).where(eq(documentGroup.id, id)).limit(1))[0]!;
const docRow = async (q: Q, id: string): Promise<Doc> => (await q.select().from(document).where(eq(document.id, id)).limit(1))[0]!;

/** Writes positions 1..n in the order given. */
async function order(tx: Tx, table: typeof documentGroup | typeof document, ids: string[]): Promise<void> {
  for (const [i, id] of ids.entries()) await tx.update(table).set({ position: i + 1 }).where(eq(table.id, id));
}
function place(ids: string[], id: string, position: number): string[] {
  const rest = ids.filter((x) => x !== id);
  rest.splice(Math.min(rest.length, Math.max(0, position - 1)), 0, id);
  return rest;
}
function readPosition(body: Record<string, unknown>): number | undefined {
  const p = body.position;
  if (p === undefined) return undefined;
  if (typeof p !== 'number' || !Number.isInteger(p) || p < 1) throw badRequest('invalid_position');
  return p;
}

/** A group's name must give a library folder of its own. */
async function checkGroupName(q: Q, projectId: string, name: string, exceptId?: string): Promise<void> {
  const folder = documentFolder(name); // throws when nothing usable is left
  const taken = (await groupsOf(q, projectId)).filter((g) => g.id !== exceptId)
    .some((g) => g.name.localeCompare(name, undefined, { sensitivity: 'base' }) === 0 || documentFolder(g.name).toLowerCase() === folder.toLowerCase());
  if (taken) throw new HttpError(409, 'name_taken', 'A group with that name already exists.');
}

// ---- files (outside transactions: bytes on disk are moved together with their rows) ---------------

/** Moves a file into a folder, numbering its name when taken. */
async function moveInto(q: Q, a: AssetRow, folder: string): Promise<void> {
  if (dirOf(a.path) === folder) return;
  const lower = dirOf(a.path).toLowerCase() === folder.toLowerCase();
  const old = a.path.slice(a.path.lastIndexOf('/') + 1);
  const oldLight = a.lightweightPath ? a.lightweightPath.slice(a.lightweightPath.lastIndexOf('/') + 1) : '';
  // A change of letter case only goes through a holding name, because the disk may treat both spellings as one.
  if (lower) {
    const holding = join(`${folder}.renaming`, old);
    await moveAsset(q, a, holding);
    const held = (await q.select().from(asset).where(eq(asset.id, a.id)).limit(1))[0]!;
    await blobStore().removeEmptyDir(a.projectId, dirOf(a.path));
    await moveAsset(q, held, join(folder, old));
    await blobStore().removeEmptyDir(a.projectId, `${folder}.renaming`);
    return;
  }
  const name = await freeName(q, a.projectId, folder, old, (n) => (a.lightweightPath ? renameDerived(oldLight, join('', n), a.mediaKind) : null));
  await moveAsset(q, a, join(folder, name));
}

/** Moves everything in a group's folder, subfolders included, to the folder of its new name. */
async function renameFolder(q: Q, projectId: string, from: string, to: string): Promise<void> {
  if (from === to) return;
  for (const a of await assetsUnder(q, projectId, from)) await moveInto(q, a, to + dirOf(a.path).slice(from.length));
  await blobStore().removeEmptyDir(projectId, from);
}

/** The files a document's text links to that lie in `folder`. */
async function filesIn(q: Q, projectId: string, text: string, folder: string): Promise<AssetRow[]> {
  const ids = fileIdsIn(text);
  if (!ids.length) return [];
  const rows = await q.select().from(asset).where(and(eq(asset.projectId, projectId), inArray(asset.id, ids)));
  return rows.filter((a) => a.path.toLowerCase().startsWith(folder.toLowerCase() + '/'));
}

/** After documents are gone: removes those of their files nothing else uses. */
async function removeUnused(q: Q, projectId: string, files: AssetRow[], userId: string): Promise<number> {
  const used = await usageOf(q, projectId, files.map((a) => a.id));
  let n = 0;
  for (const a of files.filter((f) => !used.has(f.id))) {
    await q.delete(clip).where(eq(clip.assetId, a.id)); // only alternatives can be left (see usageOf)
    await q.delete(asset).where(eq(asset.id, a.id));
    await trashFile(q, a, userId);
    n++;
  }
  return n;
}

/** Deletes documents: the notes written on them go too; references to them from elsewhere stay and say so. */
async function deleteDocuments(tx: Tx, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await deleteTargetNotes(tx, 'document', ids);
  await releaseDocumentSources(tx, ids);
  await tx.delete(document).where(inArray(document.id, ids));
}

export function registerDocumentRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };
  const small = { ...auth, bodyLimit: 4096 };
  const idOf = (params: unknown) => checkId((params as { id: string }).id);
  const flag = (query: unknown, name: string) => (query as Record<string, string>)[name] === '1';

  app.get('/api/projects/:id/documents', auth, async (request) => {
    const projectId = idOf(request.params);
    return withDb(async (db) => {
      // Viewers read no documents; their notes still name the documents they point at.
      const access = await accessTo(db, request.account!.id, projectId);
      if (!access.can('documents.view')) return { groups: [] };
      return tree(db, projectId);
    });
  });

  // ---- groups ---------------------------------------------------------------------------

  app.post('/api/projects/:id/document-groups', small, async (request, reply) => {
    const projectId = idOf(request.params);
    const name = reqString(asBody(request.body), 'name', GROUP_NAME_MAX);
    const result = await inTransaction(async (tx) => {
      await accessTo(tx, request.account!.id, projectId, { need: 'documents.edit' });
      await checkGroupName(tx, projectId, name);
      const now = new Date();
      const id = newUlid();
      const last = (await groupsOf(tx, projectId)).at(-1)?.position ?? 0;
      await tx.insert(documentGroup).values({ id, projectId, name, position: last + 1, createdAt: now, updatedAt: now });
      await touchProject(tx, projectId, request.account!.id);
      return { created: id, ...(await tree(tx, projectId)) };
    });
    return reply.code(201).send(result);
  });

  app.patch('/api/document-groups/:id', small, async (request) => {
    const id = idOf(request.params);
    const body = asBody(request.body);
    const name = 'name' in body ? reqString(body, 'name', GROUP_NAME_MAX) : undefined;
    const position = readPosition(body);
    const done = await inTransaction(async (tx) => {
      const access = await accessToEntity(tx, request.account!.id, 'documentGroup', id, { need: 'documents.edit' });
      const current = await groupRow(tx, id);
      if (name !== undefined && name !== current.name) {
        await checkGroupName(tx, access.projectId, name, id);
        await tx.update(documentGroup).set({ name, updatedAt: new Date() }).where(eq(documentGroup.id, id));
      }
      if (position !== undefined) await order(tx, documentGroup, place((await groupsOf(tx, access.projectId)).map((g) => g.id), id, position));
      await touchProject(tx, access.projectId, request.account!.id);
      return { projectId: access.projectId, from: documentFolder(current.name), to: documentFolder(name ?? current.name) };
    });
    return withDb(async (db) => {
      await renameFolder(db, done.projectId, done.from, done.to);
      return tree(db, done.projectId);
    });
  });

  // A group with documents is deleted only when asked for (`contents=1`); `files=1` also removes their uploads.
  app.delete('/api/document-groups/:id', auth, async (request) => {
    const id = idOf(request.params);
    const done = await inTransaction(async (tx) => {
      const access = await accessToEntity(tx, request.account!.id, 'documentGroup', id, { need: 'documents.edit' });
      const current = await groupRow(tx, id);
      const docs = await tx.select().from(document).where(eq(document.groupId, id));
      if (docs.length && !flag(request.query, 'contents')) throw new HttpError(409, 'not_empty', 'The group is not empty.', { documents: docs.length });
      const folder = documentFolder(current.name);
      const files = flag(request.query, 'files') ? await filesIn(tx, access.projectId, docs.map((d) => d.textMd).join('\n'), folder) : [];
      await deleteDocuments(tx, docs.map((d) => d.id));
      await tx.delete(documentGroup).where(eq(documentGroup.id, id));
      await order(tx, documentGroup, (await groupsOf(tx, access.projectId)).map((g) => g.id));
      await touchProject(tx, access.projectId, request.account!.id);
      return { projectId: access.projectId, folder, files };
    });
    return withDb(async (db) => {
      const removedFiles = await removeUnused(db, done.projectId, done.files, request.account!.id);
      await blobStore().removeEmptyDir(done.projectId, done.folder);
      return { removedFiles, ...(await tree(db, done.projectId)) };
    });
  });

  // ---- documents ------------------------------------------------------------------------

  app.post('/api/document-groups/:id/documents', small, async (request, reply) => {
    const groupId = idOf(request.params);
    const body = asBody(request.body);
    const title = reqString(body, 'title', TITLE_MAX);
    const result = await inTransaction(async (tx) => {
      await claimOp(tx, request);
      const access = await accessToEntity(tx, request.account!.id, 'documentGroup', groupId, { need: 'documents.edit' });
      const now = new Date();
      const id = await idFor(async (d) => (await tx.select({ id: document.id }).from(document).where(eq(document.id, d)).limit(1)).length > 0, givenId(body));
      const position = (await docsIn(tx, groupId)).length + 1;
      await tx.insert(document).values({ id, projectId: access.projectId, groupId, title, position, textMd: '', revision: 0, createdByUserId: request.account!.id, createdAt: now, updatedAt: now });
      await touchProject(tx, access.projectId, request.account!.id);
      return { created: id, ...(await tree(tx, access.projectId)) };
    });
    return reply.code(201).send(result);
  });

  app.get('/api/documents/:id', auth, async (request) => {
    const id = idOf(request.params);
    return withDb(async (db) => {
      await accessToEntity(db, request.account!.id, 'document', id, { need: 'documents.view' });
      return view(await docRow(db, id));
    });
  });

  // Text is saved with the revision it was read at, so an older copy never overwrites a newer one.
  app.patch('/api/documents/:id', { ...auth, bodyLimit: 8 * 1024 * 1024 }, async (request) => {
    const id = idOf(request.params);
    const body = asBody(request.body);
    const title = 'title' in body ? reqString(body, 'title', TITLE_MAX) : undefined;
    const text = body.textMd;
    if (text !== undefined && (typeof text !== 'string' || text.length > DOCUMENT_TEXT_MAX)) throw badRequest('invalid_textMd', 'The document is too long.');
    const groupId = body.groupId === undefined ? undefined : checkId(body.groupId);
    const position = readPosition(body);
    const done = await inTransaction(async (tx) => {
      await claimOp(tx, request);
      const access = await accessToEntity(tx, request.account!.id, 'document', id, { need: 'documents.edit' });
      const current = (await tx.select().from(document).where(eq(document.id, id)).limit(1).for('update'))[0]!;
      checkBase(body.base, { title: current.title }, { title });
      const set: Partial<typeof document.$inferInsert> = { updatedAt: new Date() };
      if (text !== undefined) {
        if (body.revision !== current.revision) throw new HttpError(409, 'changed', 'The document was changed elsewhere since you opened it.');
        set.textMd = text;
        set.revision = current.revision + 1;
      }
      if (title !== undefined) set.title = title;
      let moved: { from: string; to: string; text: string } | null = null;
      if (groupId !== undefined && groupId !== current.groupId) {
        const target = await groupRow(tx, groupId);
        if (!target || target.projectId !== access.projectId) throw badRequest('invalid_group');
        set.groupId = groupId;
        moved = { from: documentFolder((await groupRow(tx, current.groupId)).name), to: documentFolder(target.name), text: set.textMd ?? current.textMd };
      }
      await tx.update(document).set(set).where(eq(document.id, id));
      if (moved || position !== undefined) {
        const inGroup = groupId ?? current.groupId;
        const ids = (await docsIn(tx, inGroup)).map((d) => d.id);
        await order(tx, document, place(ids, id, position ?? ids.length));
        if (moved) await order(tx, document, (await docsIn(tx, current.groupId)).map((d) => d.id));
      }
      await touchProject(tx, access.projectId, request.account!.id);
      return { projectId: access.projectId, moved };
    });
    return withDb(async (db) => {
      // The files no other document uses move along with the document.
      const m = done.moved;
      if (m) {
        const others = await db.select({ id: document.id, textMd: document.textMd }).from(document).where(eq(document.projectId, done.projectId));
        const shared = new Set(others.filter((d) => d.id !== id).flatMap((d) => fileIdsIn(d.textMd)));
        for (const a of await filesIn(db, done.projectId, m.text, m.from)) if (!shared.has(a.id)) await moveInto(db, a, m.to);
        await blobStore().removeEmptyDir(done.projectId, m.from);
      }
      return view(await docRow(db, id));
    });
  });

  app.delete('/api/documents/:id', auth, async (request) => {
    const id = idOf(request.params);
    const done = await inTransaction(async (tx) => {
      const access = await accessToEntity(tx, request.account!.id, 'document', id, { need: 'documents.edit' });
      const current = await docRow(tx, id);
      const folder = documentFolder((await groupRow(tx, current.groupId)).name);
      const files = flag(request.query, 'files') ? await filesIn(tx, access.projectId, current.textMd, folder) : [];
      await deleteDocuments(tx, [id]);
      await order(tx, document, (await docsIn(tx, current.groupId)).map((d) => d.id));
      await touchProject(tx, access.projectId, request.account!.id);
      return { projectId: access.projectId, folder, files };
    });
    return withDb(async (db) => {
      const removedFiles = await removeUnused(db, done.projectId, done.files, request.account!.id);
      await blobStore().removeEmptyDir(done.projectId, done.folder);
      return { removedFiles, ...(await tree(db, done.projectId)) };
    });
  });

  // A file added in a document: stored in its group's folder; one the library already holds is linked instead.
  app.post('/api/documents/:id/files', { ...auth, bodyLimit: MAX_UPLOAD + 4096 }, async (request, reply) => {
    const id = idOf(request.params);
    const name = (request.query as { name?: string }).name ?? '';
    const data = request.body;
    if (!Buffer.isBuffer(data)) throw badRequest('invalid_body', 'Send the file as the request body.');
    return withDb(async (db) => {
      const access = await accessToEntity(db, request.account!.id, 'document', id, { need: 'documents.edit' });
      const current = await docRow(db, id);
      const folder = documentFolder((await groupRow(db, current.groupId)).name);
      const stored = await storeFile(db, { projectId: access.projectId, folder, name: cleanFileName(name), data, maxBytes: MAX_UPLOAD });
      if (!stored.duplicate) {
        await touchProject(db, access.projectId, request.account!.id);
        if (stored.asset.status === 'pending') kickAudioJobs(request.log);
      }
      return reply.code(stored.duplicate ? 200 : 201).send({ ...assetView(stored.asset), existing: stored.duplicate });
    });
  });
}

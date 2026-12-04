/**
 * References: one row per source, used by notes of type reference, on any note target (Bible, decision log 2026-11-29).
 * A source is external (a typed key, with a link and a description) or internal: a document of the project, whose key
 * is made from its group and title and which has no link or description of its own; each note names the heading it
 * points at. A note's comment is its own; empty, it shows the description.
 * A document cites an external source by writing `[@key]`, which is a use too (a new key rewrites those), and another
 * document by linking to it.
 * A source stays when its last use is removed, and only an unused one can be deleted.
 */
import type { FastifyInstance } from 'fastify';
import { and, asc, count, eq, inArray, like, ne } from 'drizzle-orm';
import { inTransaction, withDb, type Q, type Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { touchProject } from '../db/touch.js';
import { document, documentGroup, note, reference } from '../db/schema.js';
import { HEADING_MAX, citable, citedKeys, documentKey, foldKey, renameCitations, storedDocumentKey } from '../shared/documents.js';
import { accessTo, checkId } from './access.js';
import { authenticate } from './auth-routes.js';
import { HttpError, asBody, badRequest, notFound, optString, reqString } from './http.js';

export const REF_KEY_MAX = 24;
export const LINK_MAX = 2048;
export const REF_TEXT_MAX = 20000;
/** The fields of a note request that describe the reference it uses. */
export const REF_FIELDS = ['refKey', 'link', 'documentId', 'heading'] as const;

/** A stored link must be an absolute http or https URL (never javascript: or data:). */
export function checkLink(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw badRequest('invalid_link', 'The link must be a full web address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw badRequest('invalid_link', 'The link must start with http:// or https://.');
  }
  return value;
}

type Row = typeof reference.$inferSelect;

/** The link in a request; undefined: not given (the stored value stays), null: none. */
function readLink(body: Record<string, unknown>): string | null | undefined {
  const raw = optString(body, 'link', LINK_MAX, { allowNull: true });
  return raw === undefined ? undefined : raw === null || raw === '' ? null : checkLink(raw);
}

/** The document in a request, checked to be one of the project's; undefined: not given, null: none. */
async function readDocument(q: Q, projectId: string, body: Record<string, unknown>): Promise<string | null | undefined> {
  const v = body.documentId;
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const id = checkId(v);
  const found = await q.select({ id: document.id }).from(document).where(and(eq(document.id, id), eq(document.projectId, projectId))).limit(1);
  if (!found.length) throw badRequest('invalid_document', 'That document does not exist.');
  return id;
}

const needsContent = (r: { link: string | null; textMd: string }) => {
  if (!r.link && !r.textMd) throw badRequest('invalid_reference', 'A reference needs a description or a link.');
};

/** The key a user typed for an external source. */
function readKey(body: Record<string, unknown>): string {
  const key = reqString(body, 'refKey', REF_KEY_MAX);
  if (key.startsWith('§')) throw badRequest('invalid_refKey', 'A key cannot start with §.');
  return key;
}

/** The shown keys of documents, by id. */
export async function documentKeys(q: Q, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await q.select({ id: document.id, title: document.title, group: documentGroup.name }).from(document)
    .innerJoin(documentGroup, eq(documentGroup.id, document.groupId)).where(inArray(document.id, ids));
  return new Map(rows.map((r) => [r.id, documentKey(r.group, r.title)]));
}

/** Keys are matched ignoring case and accents (the column's collation decides). */
async function byKey(q: Q, projectId: string, refKey: string, exceptId?: string): Promise<Row | undefined> {
  const same = and(eq(reference.projectId, projectId), eq(reference.refKey, refKey));
  return (await q.select().from(reference).where(exceptId ? and(same, ne(reference.id, exceptId)) : same).limit(1))[0];
}

/**
 * Resolves what a reference note uses and says. With a `documentId`, the source of that document (made on first use)
 * and the `heading` pointed at. With a `refKey`, the external source with that key, or a new one, which takes the
 * comment as its description; a comment that only repeats the description is stored empty, and a link sent along
 * changes the source for every use (when a note is added, an empty one leaves it as it is). With neither, the note's
 * present source (`currentId`). A `heading` of undefined leaves the note's heading as it is.
 */
export async function useReference(
  tx: Tx, projectId: string, body: Record<string, unknown>, comment: string, currentId?: string | null,
): Promise<{ referenceId: string; comment: string; heading: string | null | undefined }> {
  const documentId = await readDocument(tx, projectId, body);
  const refKey = body.refKey === undefined || body.refKey === null || documentId ? undefined : readKey(body);
  const rawHeading = optString(body, 'heading', HEADING_MAX, { allowNull: true });
  const heading = rawHeading === undefined ? undefined : rawHeading || null;
  const now = new Date();
  const current = currentId ? (await tx.select().from(reference).where(eq(reference.id, currentId)).limit(1))[0] : undefined;
  const toDocument = (referenceId: string) => ({ referenceId, comment, heading: heading === undefined && referenceId !== currentId ? null : heading });
  if (documentId) {
    const found = (await tx.select().from(reference).where(and(eq(reference.projectId, projectId), eq(reference.documentId, documentId))).limit(1))[0];
    if (found) return toDocument(found.id);
    const id = newUlid();
    await tx.insert(reference).values({ id, projectId, refKey: storedDocumentKey(documentId), link: null, documentId, textMd: '', createdAt: now, updatedAt: now });
    return toDocument(id);
  }
  if (refKey === undefined && current?.documentId) return toDocument(current.id);
  let link = readLink(body);
  if (link === null && !currentId) link = undefined;
  const found = refKey !== undefined ? await byKey(tx, projectId, refKey) : current;
  if (found) {
    if (link !== undefined && link !== found.link) {
      needsContent({ link, textMd: found.textMd });
      await tx.update(reference).set({ link, updatedAt: now }).where(eq(reference.id, found.id));
    }
    return { referenceId: found.id, comment: comment === found.textMd ? '' : comment, heading: null };
  }
  if (refKey === undefined) throw badRequest('invalid_refKey', 'A reference needs a short key or a document.');
  const row = { id: newUlid(), projectId, refKey, link: link ?? null, documentId: null, textMd: comment, createdAt: now, updatedAt: now };
  needsContent(row);
  await tx.insert(reference).values(row);
  return { referenceId: row.id, comment: '', heading: null };
}

/**
 * Before documents are deleted: their sources with notes become external ones that say so, under the name the document
 * had; the others go.
 */
export async function releaseDocumentSources(tx: Tx, documentIds: string[]): Promise<void> {
  const rows = await tx.select().from(reference).where(inArray(reference.documentId, documentIds));
  const names = await documentKeys(tx, documentIds);
  for (const r of rows) {
    const used = Number((await tx.select({ n: count() }).from(note).where(eq(note.referenceId, r.id)))[0]?.n ?? 0);
    if (!used) { await tx.delete(reference).where(eq(reference.id, r.id)); continue; }
    const name = names.get(r.documentId!) ?? 'Deleted document';
    const base = name.replace(/[[\]|\\§]/g, '').trim() || 'Deleted document';
    let key = base.slice(0, REF_KEY_MAX).trim();
    for (let n = 2; await byKey(tx, r.projectId, key, r.id); n++) key = `${base.slice(0, REF_KEY_MAX - String(n).length - 1).trim()} ${n}`;
    await tx.update(reference).set({ refKey: key, documentId: null, textMd: `The document “${name}” was deleted.`, updatedAt: new Date() }).where(eq(reference.id, r.id));
    await tx.update(note).set({ heading: null }).where(eq(note.referenceId, r.id));
  }
}

const view = (r: Row, notes: number, citedIn: string[]) => ({ id: r.id, refKey: r.refKey, link: r.link, documentId: r.documentId, textMd: r.textMd, uses: notes + citedIn.length, citedIn });

/** The project's documents that hold citations. */
const citing = (q: Q, projectId: string) =>
  q.select({ id: document.id, title: document.title, textMd: document.textMd, revision: document.revision }).from(document)
    .where(and(eq(document.projectId, projectId), like(document.textMd, '%[@%'))).orderBy(asc(document.title), asc(document.id));

async function list(q: Q, projectId: string) {
  const rows = await q.select().from(reference).where(eq(reference.projectId, projectId)).orderBy(asc(reference.refKey));
  const uses = await q.select({ id: note.referenceId, n: count() }).from(note).where(eq(note.projectId, projectId)).groupBy(note.referenceId);
  const by = new Map(uses.map((u) => [u.id, Number(u.n)]));
  const docs = (await citing(q, projectId)).map((d) => ({ id: d.id, keys: citedKeys(d.textMd) }));
  const names = await documentKeys(q, rows.flatMap((r) => (r.documentId ? [r.documentId] : [])));
  return rows.map((r) => (r.documentId
    ? view({ ...r, refKey: names.get(r.documentId) ?? '' }, by.get(r.id) ?? 0, [])
    : view(r, by.get(r.id) ?? 0, docs.filter((d) => d.keys.has(foldKey(r.refKey))).map((d) => d.id))))
    .sort((a, b) => a.refKey.localeCompare(b.refKey, undefined, { sensitivity: 'base' }));
}

async function referenceRow(q: Q, id: string): Promise<Row> {
  const row = (await q.select().from(reference).where(eq(reference.id, id)).limit(1))[0];
  if (!row) throw notFound();
  return row;
}

export function registerReferenceRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };

  app.get('/api/projects/:id/references', auth, async (request) => {
    const projectId = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      await accessTo(db, request.account!.id, projectId);
      return { references: await list(db, projectId) };
    });
  });

  // A source made while writing a document: it has no use until the document is saved with its citation.
  app.post('/api/projects/:id/references', { ...auth, bodyLimit: 65536 }, async (request, reply) => {
    const projectId = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const made = await inTransaction(async (tx) => {
      await accessTo(tx, request.account!.id, projectId, { need: 'notes.reference' });
      const refKey = readKey(body);
      if (await byKey(tx, projectId, refKey)) throw new HttpError(409, 'ref_key_taken', `The key "${refKey}" is already used in this media project.`);
      const now = new Date();
      const row = {
        id: newUlid(), projectId, refKey, link: readLink(body) ?? null, documentId: null,
        textMd: optString(body, 'textMd', REF_TEXT_MAX, { allowNull: true }) ?? '', createdAt: now, updatedAt: now,
      };
      needsContent(row);
      await tx.insert(reference).values(row);
      await touchProject(tx, projectId, request.account!.id);
      return (await list(tx, projectId)).find((r) => r.id === row.id)!;
    });
    return reply.code(201).send(made);
  });

  app.patch('/api/references/:id', { ...auth, bodyLimit: 65536 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    return inTransaction(async (tx) => {
      const current = await referenceRow(tx, id);
      await accessTo(tx, request.account!.id, current.projectId, { need: 'script.edit' });
      if (current.documentId) throw badRequest('internal_reference', 'This source is a document: its key follows the document.');
      const refKey = 'refKey' in body ? readKey(body) : current.refKey;
      if (await byKey(tx, current.projectId, refKey, id)) throw new HttpError(409, 'ref_key_taken', `The key "${refKey}" is already used in this media project.`);
      const link = readLink(body);
      const textMd = 'textMd' in body ? (optString(body, 'textMd', REF_TEXT_MAX, { allowNull: true }) ?? '') : current.textMd;
      const next = { refKey, link: link === undefined ? current.link : link, textMd };
      needsContent(next);
      await tx.update(reference).set({ ...next, updatedAt: new Date() }).where(eq(reference.id, id));
      if (refKey !== current.refKey) {
        for (const d of (await citing(tx, current.projectId)).filter((x) => citedKeys(x.textMd).has(foldKey(current.refKey)))) {
          if (!citable(refKey)) throw badRequest('invalid_refKey', 'Documents cite this source, so its key cannot contain [ ] | or \\.');
          await tx.update(document).set({ textMd: renameCitations(d.textMd, current.refKey, refKey), revision: d.revision + 1, updatedAt: new Date() }).where(eq(document.id, d.id));
        }
      }
      await touchProject(tx, current.projectId, request.account!.id);
      return (await list(tx, current.projectId)).find((r) => r.id === id)!;
    });
  });

  app.delete('/api/references/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return inTransaction(async (tx) => {
      const current = await referenceRow(tx, id);
      await accessTo(tx, request.account!.id, current.projectId, { need: 'script.edit' });
      const used = Number((await tx.select({ n: count() }).from(note).where(eq(note.referenceId, id)))[0]?.n ?? 0);
      if (used) throw new HttpError(409, 'in_use', `Used in ${used} place${used === 1 ? '' : 's'}. Delete those reference notes first.`);
      const doc = (await citing(tx, current.projectId)).find((d) => citedKeys(d.textMd).has(foldKey(current.refKey)));
      if (doc) throw new HttpError(409, 'in_use', `Cited in the document “${doc.title}”. Remove the citation first.`);
      await tx.delete(reference).where(eq(reference.id, id));
      await touchProject(tx, current.projectId, request.account!.id);
      return { ok: true };
    });
  });
}

/**
 * References: one row per source (key, link, description), unique by key in a media project. A note of type
 * reference is one use of it, on any note target, with its own comment (Bible, decision log 2026-11-29).
 * An empty comment means the note shows the reference's description.
 * A reference stays when its last use is removed, and only an unused one can be deleted.
 */
import type { FastifyInstance } from 'fastify';
import { and, asc, count, eq, ne } from 'drizzle-orm';
import { inTransaction, withDb, type Q, type Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { touchProject } from '../db/touch.js';
import { note, reference } from '../db/schema.js';
import { accessTo, checkId } from './access.js';
import { authenticate } from './auth-routes.js';
import { HttpError, asBody, badRequest, notFound, optString, reqString } from './http.js';

export const REF_KEY_MAX = 24;
export const LINK_MAX = 2048;
export const REF_TEXT_MAX = 20000;
/** The fields of a note request that describe the reference it uses. */
export const REF_FIELDS = ['refKey', 'link'] as const;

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

const needsContent = (r: { link: string | null; textMd: string }) => {
  if (!r.link && !r.textMd) throw badRequest('invalid_reference', 'A reference needs a description or a link.');
};

/** Keys are matched ignoring case and accents (the column's collation decides). */
async function byKey(q: Q, projectId: string, refKey: string, exceptId?: string): Promise<Row | undefined> {
  const same = and(eq(reference.projectId, projectId), eq(reference.refKey, refKey));
  return (await q.select().from(reference).where(exceptId ? and(same, ne(reference.id, exceptId)) : same).limit(1))[0];
}

/**
 * Resolves what a reference note uses and says: the reference with `refKey`, or a new one with that key; without a
 * key, the note's present one (`currentId`). A new reference takes the comment as its description. A comment that
 * only repeats the description is stored empty. A link sent along changes the reference, so it changes for every
 * use; when a note is added, an empty link leaves an existing reference as it is.
 */
export async function useReference(
  tx: Tx, projectId: string, body: Record<string, unknown>, comment: string, currentId?: string | null,
): Promise<{ referenceId: string; comment: string }> {
  const refKey = body.refKey === undefined || body.refKey === null ? undefined : reqString(body, 'refKey', REF_KEY_MAX);
  let link = readLink(body);
  if (link === null && !currentId) link = undefined;
  const found = refKey !== undefined
    ? await byKey(tx, projectId, refKey)
    : currentId ? (await tx.select().from(reference).where(eq(reference.id, currentId)).limit(1))[0] : undefined;
  const now = new Date();
  if (found) {
    if (link !== undefined && link !== found.link) {
      needsContent({ link, textMd: found.textMd });
      await tx.update(reference).set({ link, updatedAt: now }).where(eq(reference.id, found.id));
    }
    return { referenceId: found.id, comment: comment === found.textMd ? '' : comment };
  }
  if (refKey === undefined) throw badRequest('invalid_refKey', 'A reference needs a short key.');
  const row = { id: newUlid(), projectId, refKey, link: link ?? null, textMd: comment, createdAt: now, updatedAt: now };
  needsContent(row);
  await tx.insert(reference).values(row);
  return { referenceId: row.id, comment: '' };
}

const view = (r: Row, uses: number) => ({ id: r.id, refKey: r.refKey, link: r.link, textMd: r.textMd, uses });

async function list(q: Q, projectId: string) {
  const rows = await q.select().from(reference).where(eq(reference.projectId, projectId)).orderBy(asc(reference.refKey));
  const uses = await q.select({ id: note.referenceId, n: count() }).from(note).where(eq(note.projectId, projectId)).groupBy(note.referenceId);
  const by = new Map(uses.map((u) => [u.id, Number(u.n)]));
  return rows.map((r) => view(r, by.get(r.id) ?? 0));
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

  app.patch('/api/references/:id', { ...auth, bodyLimit: 65536 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    return inTransaction(async (tx) => {
      const current = await referenceRow(tx, id);
      await accessTo(tx, request.account!.id, current.projectId, { edit: true });
      const refKey = 'refKey' in body ? reqString(body, 'refKey', REF_KEY_MAX) : current.refKey;
      if (await byKey(tx, current.projectId, refKey, id)) throw new HttpError(409, 'ref_key_taken', `The key "${refKey}" is already used in this media project.`);
      const link = readLink(body);
      const textMd = 'textMd' in body ? (optString(body, 'textMd', REF_TEXT_MAX, { allowNull: true }) ?? '') : current.textMd;
      const next = { refKey, link: link === undefined ? current.link : link, textMd };
      needsContent(next);
      await tx.update(reference).set({ ...next, updatedAt: new Date() }).where(eq(reference.id, id));
      await touchProject(tx, current.projectId, request.account!.id);
      return (await list(tx, current.projectId)).find((r) => r.id === id)!;
    });
  });

  app.delete('/api/references/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return inTransaction(async (tx) => {
      const current = await referenceRow(tx, id);
      await accessTo(tx, request.account!.id, current.projectId, { edit: true });
      const used = Number((await tx.select({ n: count() }).from(note).where(eq(note.referenceId, id)))[0]?.n ?? 0);
      if (used) throw new HttpError(409, 'in_use', `Used in ${used} place${used === 1 ? '' : 's'}. Delete those reference notes first.`);
      await tx.delete(reference).where(eq(reference.id, id));
      await touchProject(tx, current.projectId, request.account!.id);
      return { ok: true };
    });
  });
}

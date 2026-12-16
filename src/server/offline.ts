// Edits made offline and sent later (web/src/offline). Three rules keep them safe:
// - Every edit sent from the outbox carries its own id (header x-op-id), recorded in the edit's transaction, so an edit
//   sent twice is applied once (409 already_applied the second time).
// - Rows made offline come with the id the browser gave them, so later edits can already name them.
// - An edit carries the values it was based on (`base`); when the server's value changed meanwhile, the edit is refused
//   (409 changed, with the server's current values) and the user chooses.
import { eq } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { appliedOp } from '../db/schema.js';
import { ULID_PATTERN, newUlid } from '../db/ids.js';
import { HttpError, badRequest } from './http.js';

export const OP_HEADER = 'x-op-id';

/** Records the edit's id, if it has one; an id already recorded means the edit was applied before. */
export async function claimOp(tx: Tx, request: { headers?: Record<string, unknown>; account?: { id: string } }): Promise<void> {
  const raw = request.headers?.[OP_HEADER];
  if (raw === undefined) return;
  if (typeof raw !== 'string' || !ULID_PATTERN.test(raw)) throw badRequest('invalid_op_id');
  const seen = await tx.select({ id: appliedOp.id }).from(appliedOp).where(eq(appliedOp.id, raw)).limit(1);
  if (seen.length) throw new HttpError(409, 'already_applied', 'This edit was applied before.');
  await tx.insert(appliedOp).values({ id: raw, userId: request.account!.id, createdAt: new Date() });
}

/** The id the browser gave a new row (`body[key]`), checked; undefined when there is none. */
export function givenId(body: Record<string, unknown>, key = 'id'): string | undefined {
  const v = body[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || !ULID_PATTERN.test(v)) throw badRequest(`invalid_${key}`);
  return v;
}

/** The id for a new row: the browser's, unless a row has it already (the edit was applied before), or a new one. */
export async function idFor(exists: (id: string) => Promise<boolean>, given: string | undefined): Promise<string> {
  if (given === undefined) return newUlid();
  if (await exists(given)) throw new HttpError(409, 'already_applied', 'This edit was applied before.');
  return given;
}

/**
 * Refuses an edit whose fields changed on the server since the edit was made: for each field in `base` that the edit
 * changes, the server's value must still be the base. A field the edit sets to the server's value is no conflict.
 */
export function checkBase(base: unknown, current: Record<string, unknown>, next: Record<string, unknown>): void {
  if (base === undefined || base === null) return;
  if (typeof base !== 'object' || Array.isArray(base)) throw badRequest('invalid_base');
  const changed: string[] = [];
  for (const [k, was] of Object.entries(base as Record<string, unknown>)) {
    if (!(k in current) || next[k] === undefined) continue;
    if (!same(was, current[k]) && !same(next[k], current[k])) changed.push(k);
  }
  if (changed.length) {
    const now: Record<string, unknown> = {};
    for (const k of changed) now[k] = current[k] ?? null;
    throw new HttpError(409, 'changed', 'This was changed elsewhere since the edit was made.', { fields: changed, current: now });
  }
}

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

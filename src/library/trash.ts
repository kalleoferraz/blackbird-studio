/**
 * The Trash (2026-12-22): deleted library files wait in the `Trash` folder at the root of the project's library and are
 * erased after a time set per project (24 hours at first). Each file keeps its library row here, so Restore puts it
 * back with its id, where it was. The folder is never listed with the library's own folders, exported or snapshotted.
 */
import { asc, eq, inArray } from 'drizzle-orm';
import { withDb, type Q } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { asset, project, trashedFile, user } from '../db/schema.js';
import { HttpError } from '../server/http.js';
import { blobStore } from '../storage/blob-store.js';
import { dirOf, findByHash, freeName, join, renameDerived, splitName, type AssetRow } from './files.js';
import { TRASH } from './managed.js';

export const TRASH_HOURS_MAX = 24 * 90;
type TrashRow = typeof trashedFile.$inferSelect;
interface Log { info(o: unknown, m?: string): void; error(o: unknown, m?: string): void }

const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** A path in the Trash that no file on disk has: `name`, then `name (2)`, ... */
async function freeInTrash(projectId: string, name: string): Promise<string> {
  const { base, ext } = splitName(name);
  for (let n = 1; n < 1000; n++) {
    const suffix = n === 1 ? '' : ` (${n})`;
    const path = join(TRASH, base.slice(0, 100 - ext.length - suffix.length).trim() + suffix + ext);
    if ((await blobStore().size(projectId, path)) === null) return path;
  }
  return join(TRASH, `${newUlid()}${ext}`);
}

/** Moves a file (and its derived copy) to the Trash. The caller removes or changes the asset's own row. */
export async function trashFile(q: Q, a: AssetRow, userId: string | null): Promise<void> {
  const blobs = blobStore();
  const there = async (p: string | null) => p !== null && (await blobs.size(a.projectId, p)) !== null;
  if (!(await there(a.path))) { // the bytes are already gone: only a copy may be left
    if (a.lightweightPath) await blobs.remove(a.projectId, a.lightweightPath).catch(() => undefined);
    return;
  }
  const path = await freeInTrash(a.projectId, nameOf(a.path));
  await blobs.rename(a.projectId, a.path, path);
  let lightweightPath: string | null = null;
  try {
    if (await there(a.lightweightPath)) {
      lightweightPath = await freeInTrash(a.projectId, nameOf(a.lightweightPath!));
      await blobs.rename(a.projectId, a.lightweightPath!, lightweightPath);
    }
    await q.insert(trashedFile).values({
      id: newUlid(), projectId: a.projectId, assetId: a.id, originalPath: a.path, path, lightweightPath,
      size: a.size + (lightweightPath ? a.sizeLightweight ?? 0 : 0), row: JSON.parse(JSON.stringify(a)) as Record<string, unknown>,
      deletedByUserId: userId, deletedAt: new Date(),
    });
  } catch (e) {
    await blobs.rename(a.projectId, path, a.path).catch(() => undefined);
    if (lightweightPath) await blobs.rename(a.projectId, lightweightPath, a.lightweightPath!).catch(() => undefined);
    throw e;
  }
}

export async function trashRow(q: Q, id: string): Promise<TrashRow> {
  const r = (await q.select().from(trashedFile).where(eq(trashedFile.id, id)).limit(1))[0];
  if (!r) throw new HttpError(404, 'not_found', 'This file is no longer in the Trash.');
  return r;
}

/** Puts a file back in the library: its old place, or a numbered name when that was taken meanwhile. */
export async function restoreFile(q: Q, t: TrashRow): Promise<AssetRow> {
  const blobs = blobStore();
  const old = t.row as unknown as AssetRow;
  if ((await blobs.size(t.projectId, t.path)) === null) {
    await q.delete(trashedFile).where(eq(trashedFile.id, t.id));
    throw new HttpError(410, 'file_gone', 'The file is no longer on the server.');
  }
  const same = await findByHash(q, t.projectId, old.hash);
  if (same) throw new HttpError(409, 'already_in_library', `The same file is in the library again, at ${same.path}.`, { assetId: same.id, path: same.path });
  const folder = dirOf(t.originalPath);
  const derived = (n: string) => (old.lightweightPath ? renameDerived(nameOf(old.lightweightPath), n, old.mediaKind) : null);
  const name = await freeName(q, t.projectId, folder, nameOf(t.originalPath), derived);
  const path = join(folder, name);
  const light = derived(name);
  const lightweightPath = light ? join(folder, light) : null;
  const idTaken = (await q.select({ id: asset.id }).from(asset).where(eq(asset.id, t.assetId)).limit(1)).length > 0; // a replaced file: the asset lives on with its new bytes
  const audio = old.mediaKind === 'audio';
  const row: AssetRow = {
    ...old, id: idTaken ? newUlid() : t.assetId, path, lightweightPath, sizeLightweight: t.lightweightPath ? old.sizeLightweight : null,
    // The waveform went with the old row: the audio queue makes it again (and the MP3, when it had not been made).
    status: audio ? 'pending' : old.status, fileState: 'ok', claimedBy: null, claimedAt: null, attempts: 0, error: null,
    createdAt: new Date(old.createdAt), updatedAt: new Date(),
  };
  await blobs.rename(t.projectId, t.path, path);
  try {
    if (t.lightweightPath && lightweightPath) await blobs.rename(t.projectId, t.lightweightPath, lightweightPath);
    await q.insert(asset).values(row);
    await q.delete(trashedFile).where(eq(trashedFile.id, t.id));
  } catch (e) {
    await blobs.rename(t.projectId, path, t.path).catch(() => undefined);
    if (t.lightweightPath && lightweightPath) await blobs.rename(t.projectId, lightweightPath, t.lightweightPath).catch(() => undefined);
    throw e;
  }
  return row;
}

/** Erases files in the Trash for good. */
export async function eraseTrashed(q: Q, rows: TrashRow[]): Promise<void> {
  const blobs = blobStore();
  for (const t of rows) {
    await blobs.remove(t.projectId, t.path);
    if (t.lightweightPath) await blobs.remove(t.projectId, t.lightweightPath);
  }
  if (rows.length) await q.delete(trashedFile).where(inArray(trashedFile.id, rows.map((r) => r.id)));
  for (const p of new Set(rows.map((r) => r.projectId))) await blobs.removeEmptyDir(p, TRASH);
}

/** Erases what has been in the Trash longer than its project allows. */
export async function eraseExpired(q: Q, projectId?: string, now = new Date()): Promise<number> {
  const kept = await q.select({ id: trashedFile.id, at: trashedFile.deletedAt, hours: project.trashHours }).from(trashedFile)
    .innerJoin(project, eq(project.id, trashedFile.projectId)).where(projectId ? eq(trashedFile.projectId, projectId) : undefined);
  const due = kept.filter((k) => k.at.getTime() + k.hours * 3_600_000 <= now.getTime()).map((k) => k.id);
  if (!due.length) return 0;
  const rows = await q.select().from(trashedFile).where(inArray(trashedFile.id, due));
  await eraseTrashed(q, rows);
  return rows.length;
}

export async function trashListing(q: Q, projectId: string) {
  await eraseExpired(q, projectId);
  const hours = (await q.select({ h: project.trashHours }).from(project).where(eq(project.id, projectId)).limit(1))[0]?.h ?? 24;
  const rows = await q.select({ t: trashedFile, by: user.displayName }).from(trashedFile).leftJoin(user, eq(user.id, trashedFile.deletedByUserId))
    .where(eq(trashedFile.projectId, projectId)).orderBy(asc(trashedFile.deletedAt), asc(trashedFile.id));
  return {
    hours,
    files: rows.reverse().map(({ t, by }) => ({
      id: t.id, name: nameOf(t.originalPath), originalPath: t.originalPath, size: t.size,
      kind: (t.row as { mediaKind?: string }).mediaKind ?? 'other', durationMs: ((t.row as { mediaInfo?: { durationMs?: number } | null }).mediaInfo)?.durationMs ?? null,
      deletedAt: t.deletedAt.toISOString(), deletedBy: by ?? null, expiresAt: new Date(t.deletedAt.getTime() + hours * 3_600_000).toISOString(),
    })),
  };
}

let timer: NodeJS.Timeout | null = null;
/** At start and every 15 minutes: expired files are erased (`also`: other old things to forget). */
export async function startTrashSweep(log?: Log, also?: (q: Q) => Promise<void>): Promise<void> {
  const sweep = () => withDb(async (db) => { await also?.(db); return eraseExpired(db); })
    .then((n) => { if (n) log?.info({ files: n }, 'Expired files erased from the Trash'); })
    .catch((e) => log?.error({ err: e }, 'The Trash could not be swept'));
  await sweep();
  timer ??= setInterval(() => void sweep(), 15 * 60_000);
  timer.unref();
}

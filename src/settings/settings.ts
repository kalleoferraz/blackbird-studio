import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { withDb, type Q } from '../db/client.js';
import { appSetting, userSetting } from '../db/schema.js';

/** Each person's own snapshot repository, set in the script's Integrations dialog (table `user_setting`). */
export const SNAPSHOT_REPO = 'SNAPSHOT_REPO';
export const SNAPSHOT_BRANCH = 'SNAPSHOT_BRANCH';
export const SNAPSHOT_REPO_TOKEN = 'SNAPSHOT_REPO_TOKEN';

/** The key comes from SESSION_SECRET: when that changes, saved secrets cannot be read any more and must be entered again. */
function key(): Buffer | null {
  const s = process.env.SESSION_SECRET;
  return s && s.length >= 32 ? createHash('sha256').update('app-setting:' + s).digest() : null;
}

export function encryptSecret(plain: string): string {
  const k = key();
  if (!k) throw new Error('SESSION_SECRET is missing or shorter than 32 characters, so a secret cannot be stored.');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join(':');
}

/** The secret, or null when it cannot be read (other SESSION_SECRET, damaged value). */
export function decryptSecret(stored: string): string | null {
  const k = key();
  const [v, iv, tag, body] = stored.split(':');
  if (!k || v !== 'v1' || !iv || !tag || !body) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export async function getSetting(q: Q, name: string): Promise<string | null> {
  const r = (await q.select({ v: appSetting.value }).from(appSetting).where(eq(appSetting.key, name)).limit(1))[0];
  return r ? r.v : null;
}

export async function putSetting(q: Q, name: string, value: string | null): Promise<void> {
  if (value === null) { await q.delete(appSetting).where(eq(appSetting.key, name)); return; }
  const now = new Date();
  await q.insert(appSetting).values({ key: name, value, updatedAt: now }).onDuplicateKeyUpdate({ set: { value, updatedAt: now } });
}

/** One of a person's own settings. */
export async function getUserSetting(q: Q, userId: string, name: string): Promise<string | null> {
  const r = (await q.select({ v: userSetting.value }).from(userSetting).where(and(eq(userSetting.userId, userId), eq(userSetting.key, name))).limit(1))[0];
  return r ? r.v : null;
}

export async function putUserSetting(q: Q, userId: string, name: string, value: string | null): Promise<void> {
  if (value === null) { await q.delete(userSetting).where(and(eq(userSetting.userId, userId), eq(userSetting.key, name))); return; }
  const now = new Date();
  await q.insert(userSetting).values({ userId, key: name, value, updatedAt: now }).onDuplicateKeyUpdate({ set: { value, updatedAt: now } });
}

export interface SnapshotSettings {
  repo: string | null;
  branch: string | null;
  token: string | null;
  /** A token is saved but cannot be read (SESSION_SECRET changed). */
  tokenUnreadable: boolean;
}

/** Where this person's snapshots go. There is no shared fallback: whoever has not set it up cannot save snapshots. */
export async function snapshotSettings(userId: string): Promise<SnapshotSettings> {
  const [repo, branch, saved] = await withDb(async (db) => [
    await getUserSetting(db, userId, SNAPSHOT_REPO), await getUserSetting(db, userId, SNAPSHOT_BRANCH), await getUserSetting(db, userId, SNAPSHOT_REPO_TOKEN),
  ]);
  const token = saved === null ? null : decryptSecret(saved);
  return { repo: repo?.trim() || null, branch: branch?.trim() || null, token, tokenUnreadable: saved !== null && token === null };
}

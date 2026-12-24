import { fileURLToPath } from 'node:url';
import type { Connection, RowDataPacket } from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import { connect } from './connection.js';
import { newUlid } from './ids.js';
import { sessionConfigured } from '../auth/session.js';
import { SNAPSHOT_BRANCH, SNAPSHOT_REPO, SNAPSHOT_REPO_TOKEN, decryptSecret, encryptSecret, getSetting, putSetting } from '../settings/settings.js';
import { ELEVENLABS_API_KEY, ELEVENLABS_API_URL } from '../voice/settings.js';
import { DEFAULT_GROUPS, documentKey, replaceCitations, storedDocumentKey } from '../shared/documents.js';

// One name for the whole app; a second instance (Preview and Published share the database)
// waits here instead of running the same migration at the same time.
export const MIGRATION_LOCK_NAME = 'blackbird_studio_migrate';
const LOCK_WAIT_SECONDS = 60;

// The folder written by `npm run db:generate`; the same relative path works from src/ and from dist/.
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/**
 * Moves reference notes that still carry their key and link themselves to rows of `reference` (2026-11-29). Runs at
 * every start and finds nothing once done; Published, while it is older than Preview, can still write such notes.
 * The new reference takes the note's id and text; where the key already exists, the note joins it.
 */
export async function adoptReferences(conn: Connection): Promise<void> {
  const old = "n.type = 'reference' AND n.reference_id IS NULL AND n.ref_key IS NOT NULL";
  await conn.beginTransaction();
  try {
    await conn.query(`INSERT IGNORE INTO reference (id, project_id, ref_key, link, text_md, created_at, updated_at)
      SELECT n.id, n.project_id, n.ref_key, n.link, n.text_md, n.created_at, COALESCE(n.edited_at, n.created_at) FROM note n WHERE ${old}`);
    await conn.query(`UPDATE note n JOIN reference r ON r.project_id = n.project_id AND r.ref_key = n.ref_key
      SET n.reference_id = r.id, n.text_md = IF(BINARY n.text_md = BINARY r.text_md, '', n.text_md) WHERE ${old}`);
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  }
}

/**
 * Splits the sources that had both a link and a document (the first version of documents, 2026-11-29): with a link they
 * are external and lose the document; without, they become the document's own source. Its description moves to the
 * notes that had none, and `[@key]` citations of it become links. Finds nothing once done.
 */
export async function splitDocumentReferences(conn: Connection): Promise<void> {
  const [rows] = await conn.query<RowDataPacket[]>(`SELECT r.id, r.project_id AS projectId, r.document_id AS documentId, r.link, r.ref_key AS refKey, r.text_md AS textMd, d.title, g.name AS groupName
    FROM reference r JOIN document d ON d.id = r.document_id JOIN document_group g ON g.id = d.group_id
    WHERE r.link IS NOT NULL OR r.text_md <> '' OR LEFT(r.ref_key, 1) <> '§' ORDER BY r.created_at, r.id`);
  for (const r of rows) {
    await conn.beginTransaction();
    try {
      if (r.link !== null) await conn.query('UPDATE reference SET document_id = NULL WHERE id = ?', [r.id]);
      else {
        if (r.textMd) await conn.query("UPDATE note SET text_md = ? WHERE reference_id = ? AND text_md = '' AND deleted_at IS NULL", [r.textMd, r.id]);
        const [citing] = await conn.query<RowDataPacket[]>('SELECT id, text_md AS textMd FROM document WHERE project_id = ?', [r.projectId]);
        for (const d of citing) {
          const text = replaceCitations(d.textMd, r.refKey, `[${documentKey(r.groupName, r.title).replace(/([\\[\]])/g, '\\$1')}](doc:${r.documentId})`);
          if (text !== d.textMd) await conn.query('UPDATE document SET text_md = ?, revision = revision + 1 WHERE id = ?', [text, d.id]);
        }
        const key = storedDocumentKey(r.documentId);
        const [own] = await conn.query<RowDataPacket[]>('SELECT id FROM reference WHERE project_id = ? AND ref_key = ? AND id <> ?', [r.projectId, key, r.id]);
        if (own[0]) {
          await conn.query('UPDATE note SET reference_id = ? WHERE reference_id = ?', [own[0].id, r.id]);
          await conn.query('DELETE FROM reference WHERE id = ?', [r.id]);
        } else await conn.query("UPDATE reference SET ref_key = ?, text_md = '' WHERE id = ?", [key, r.id]);
      }
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    }
  }
}

/**
 * Gives every media project made before documents existed (or by the earlier version) its default groups, once: a
 * project whose groups were removed does not get them again.
 */
export async function seedDocumentGroups(conn: Connection): Promise<void> {
  const [rows] = await conn.query<RowDataPacket[]>('SELECT id FROM project WHERE documents_ready = 0');
  for (const { id } of rows) {
    await conn.beginTransaction();
    try {
      for (const [i, name] of DEFAULT_GROUPS.entries()) {
        await conn.query('INSERT IGNORE INTO document_group (id, project_id, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [newUlid(), id, name, i + 1, new Date(), new Date()]);
      }
      await conn.query('UPDATE project SET documents_ready = 1 WHERE id = ?', [id]);
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    }
  }
}

/** Who takes over the integrations that were set for the whole server until 2026-12-24. Everyone else sets their own. */
export const INTEGRATIONS_HEIR = 'kalleo@blackbirdstudio.app';
export const INTEGRATIONS_MOVED = 'INTEGRATIONS_MOVED_TO_USER';

/**
 * Copies the general snapshot repository and ElevenLabs account (admin area first, then the environment, as they were
 * read before) to the account of INTEGRATIONS_HEIR, once: a mark in `app_setting` keeps a setting removed later from
 * coming back. Until that account exists nothing happens. The old rows stay, because Published, while it is older than
 * Preview, still reads them; this version does not. Returns whether something was copied. Tests pass another account and mark.
 */
export async function moveIntegrationsToUser(conn: Connection, heir = INTEGRATIONS_HEIR, mark = INTEGRATIONS_MOVED): Promise<boolean> {
  const db = drizzle(conn);
  if ((await getSetting(db, mark)) !== null) return false;
  const [users] = await conn.query<RowDataPacket[]>('SELECT id FROM user WHERE email = ?', [heir]);
  const userId = users[0]?.id as string | undefined;
  if (!userId) return false;
  const found: [string, string][] = [];
  for (const name of [SNAPSHOT_REPO, SNAPSHOT_BRANCH, ELEVENLABS_API_URL]) {
    const v = (await getSetting(db, name))?.trim() || process.env[name]?.trim();
    if (v) found.push([name, v]);
  }
  for (const name of [SNAPSHOT_REPO_TOKEN, ELEVENLABS_API_KEY]) {
    const saved = await getSetting(db, name), env = process.env[name]?.trim();
    if (saved !== null && (decryptSecret(saved) !== null || !env)) found.push([name, saved]);
    else if (env) {
      if (!sessionConfigured()) return false; // a secret cannot be stored yet: try again at the next start
      found.push([name, encryptSecret(env)]);
    }
  }
  if (!found.length) return false;
  await conn.beginTransaction();
  try {
    // What the person has already set themselves wins.
    for (const [name, value] of found) await conn.query('INSERT IGNORE INTO user_setting (user_id, `key`, value, updated_at) VALUES (?, ?, ?, ?)', [userId, name, value, new Date()]);
    await putSetting(db, mark, new Date().toISOString());
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  }
  console.log(`Integrations moved to ${heir}: ${found.map(([n]) => n).join(', ')}`);
  return true;
}

/**
 * Applies the pending SQL migrations from ./drizzle under a MySQL advisory lock.
 * Throws if the lock is not
 * obtained in time or a migration fails; the caller decides whether that stops the app.
 */
export async function runMigrations(): Promise<void> {
  const conn = await connect();
  try {
    const [rows] = await conn.query<RowDataPacket[]>('SELECT GET_LOCK(?, ?) AS got', [MIGRATION_LOCK_NAME, LOCK_WAIT_SECONDS]);
    if (rows[0]?.got !== 1) {
      throw new Error(`Could not get the migration lock within ${LOCK_WAIT_SECONDS} s`);
    }
    try {
      await migrate(drizzle(conn), { migrationsFolder });
      await adoptReferences(conn);
      await seedDocumentGroups(conn);
      await splitDocumentReferences(conn);
      await moveIntegrationsToUser(conn);
    } finally {
      await conn.query('SELECT RELEASE_LOCK(?)', [MIGRATION_LOCK_NAME]);
    }
  } finally {
    await conn.end();
  }
}

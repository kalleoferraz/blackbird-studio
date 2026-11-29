import { fileURLToPath } from 'node:url';
import type { Connection, RowDataPacket } from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import { connect } from './connection.js';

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
    } finally {
      await conn.query('SELECT RELEASE_LOCK(?)', [MIGRATION_LOCK_NAME]);
    }
  } finally {
    await conn.end();
  }
}

/**
 * Editions (Bible, section 5, Editions): every media project has one original edition, and any number of
 * editions copied from a source edition. This module holds the data rules; the routes come with the screens.
 */
import { and, asc, eq, notInArray, sql } from 'drizzle-orm';
import { withDb, type Q } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { edition, editionMember, project } from '../db/schema.js';

export type EditionRow = typeof edition.$inferSelect;

/** Creates the original edition of a media project from the project's own title, subtitle and language. */
export async function createOriginalEdition(
  q: Q,
  projectId: string,
  fields: { title: string; subtitle: string | null; language: string },
  userId: string | null = null,
): Promise<string> {
  const now = new Date();
  const id = newUlid();
  await q.insert(edition).values({
    id, projectId, language: fields.language, title: fields.title, subtitle: fields.subtitle, nickname: null,
    sourceEditionId: null, isOriginal: true, folder: null, coverAssetId: null, createdByUserId: userId, createdAt: now, updatedAt: now,
  });
  return id;
}

/** The project's original edition, or null when it was removed (Bible: removing the original leaves no root). */
export async function originalEdition(q: Q, projectId: string): Promise<EditionRow | null> {
  const rows = await q.select().from(edition).where(and(eq(edition.projectId, projectId), eq(edition.isOriginal, true))).limit(1);
  return rows[0] ?? null;
}

/** The project's editions, the original first, then by creation. */
export async function editionsOf(q: Q, projectId: string): Promise<EditionRow[]> {
  const rows = await q.select().from(edition).where(eq(edition.projectId, projectId)).orderBy(asc(edition.createdAt));
  return rows.sort((a, b) => Number(b.isOriginal) - Number(a.isOriginal));
}

/** Every media project made before editions gets its original edition (runs at startup; does nothing once done). */
export async function ensureOriginalEditions(log?: { info(o: unknown, m?: string): void }): Promise<void> {
  const made = await withDb(async (db) => {
    const withEdition = db.select({ id: edition.projectId }).from(edition);
    const missing = await db.select({ id: project.id, title: project.title, subtitle: project.subtitle, language: project.language })
      .from(project).where(notInArray(project.id, withEdition));
    for (const p of missing) await createOriginalEdition(db, p.id, p);
    // Chapters made before editions belong to their project's original edition.
    await db.execute(sql`UPDATE chapter c JOIN edition e ON e.project_id = c.project_id AND e.is_original = true SET c.edition_id = e.id WHERE c.edition_id IS NULL`);
    // Members other than authors are given their role in the original edition, once (they had no edition yet).
    await db.execute(sql`INSERT IGNORE INTO edition_member (user_id, edition_id, project_id, role, created_at)
      SELECT m.user_id, e.id, m.project_id, CASE m.role WHEN 'narrator' THEN 'voice_actor' WHEN 'translator' THEN 'translator' ELSE 'reader' END, m.created_at
      FROM membership m JOIN edition e ON e.project_id = m.project_id AND e.is_original = true
      WHERE m.role <> 'author' AND NOT EXISTS (SELECT 1 FROM edition_member x WHERE x.project_id = m.project_id AND x.user_id = m.user_id)`);
    return missing.length;
  });
  if (made) log?.info({ projects: made }, 'Original editions created');
}


export type EditionRole = (typeof editionMember.$inferSelect)['role'];

/** The member's editions and roles in one media project (empty for authors, whose role covers every edition). */
export async function editionRolesOf(q: Q, projectId: string, userId: string): Promise<{ editionId: string; role: EditionRole }[]> {
  return q.select({ editionId: editionMember.editionId, role: editionMember.role }).from(editionMember)
    .where(and(eq(editionMember.projectId, projectId), eq(editionMember.userId, userId)));
}

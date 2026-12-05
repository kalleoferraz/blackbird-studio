import type { Review } from '../shared/review.js';
/**
 * Editions (Bible, section 5, Editions): every media project has one original edition, and any number of
 * editions copied from a source edition. This module holds the data rules; the routes come with the screens.
 */
import { and, asc, eq, notInArray, sql } from 'drizzle-orm';
import { withDb, type Q } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { chapter, character, characterEdition, characterVoice, edition, editionMember, project, segment } from '../db/schema.js';
import { HttpError } from './http.js';

export type EditionRow = typeof edition.$inferSelect;

/** Creates the original edition of a media project from the project's own title, subtitle and language. */
export async function createOriginalEdition(
  q: Q,
  projectId: string,
  fields: { title: string; subtitle: string | null; language: string; speechUnits?: number; speechMs?: number },
  userId: string | null = null,
): Promise<string> {
  const now = new Date();
  const id = newUlid();
  await q.insert(edition).values({
    id, projectId, language: fields.language, title: fields.title, subtitle: fields.subtitle, nickname: null,
    sourceEditionId: null, isOriginal: true, folder: null, coverAssetId: null, createdByUserId: userId, createdAt: now, updatedAt: now,
    speechUnits: fields.speechUnits ?? 0, speechMs: fields.speechMs ?? 0,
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
    const missing = await db.select({ id: project.id, title: project.title, subtitle: project.subtitle, language: project.language, speechUnits: project.speechUnits, speechMs: project.speechMs })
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

/**
 * The edition a request works on: the one named (it must belong to the project), else the original, else the first.
 * Throws 404 for an edition of another project.
 */
export async function resolveEdition(q: Q, projectId: string, wanted: unknown): Promise<EditionRow> {
  if (typeof wanted === 'string' && wanted) {
    const rows = await q.select().from(edition).where(and(eq(edition.id, wanted), eq(edition.projectId, projectId))).limit(1);
    if (!rows[0]) throw new HttpError(404, 'not_found');
    return rows[0];
  }
  const all = await editionsOf(q, projectId);
  if (!all[0]) throw new HttpError(404, 'no_edition', 'This media project has no edition.');
  return all[0];
}

/** A character's name and description as an edition shows them, its review flag there and whether it was removed there. */
export interface CharacterTexts { name: string; description: string | null; review: Review | null; removed: boolean }

/** The translated texts of the project's characters in an edition (the original reads the character rows). */
export async function characterTextsIn(q: Q, ed: EditionRow): Promise<Map<string, CharacterTexts>> {
  const out = new Map<string, CharacterTexts>();
  const base = await q.select({ id: character.id, name: character.name, description: character.description, removedInOriginal: character.removedInOriginal }).from(character)
    .where(eq(character.projectId, ed.projectId));
  for (const c of base) out.set(c.id, { name: c.name, description: c.description, review: null, removed: c.removedInOriginal });
  if (ed.isOriginal) return out;
  const rows = await q.select().from(characterEdition).where(eq(characterEdition.editionId, ed.id));
  for (const c of base) {
    const r = rows.find((x) => x.characterId === c.id);
    // No row yet (a character added after the edition was made): the original's text, waiting for translation.
    out.set(c.id, r ? { name: r.name, description: r.description, review: r.review, removed: r.removed } : { name: c.name, description: c.description, review: 'translation', removed: false });
  }
  return out;
}

export type VoiceSource = 'account' | 'public' | 'clone' | 'designed';
export interface VoiceChoice { voiceId: string; voiceName: string | null; voiceSource: VoiceSource | null }

/** Adds a voice to the character's list (or refreshes its name), so every edition can choose it. */
export async function rememberVoice(q: Q, characterId: string, v: VoiceChoice): Promise<void> {
  const name = (v.voiceName ?? v.voiceId).slice(0, 100);
  await q.insert(characterVoice).values({ characterId, voiceId: v.voiceId, voiceName: name, voiceSource: v.voiceSource, createdAt: new Date() })
    .onDuplicateKeyUpdate({ set: { voiceName: name } });
}

/** The character's voice list, oldest first. */
export async function voicesOfCharacter(q: Q, characterId: string): Promise<VoiceChoice[]> {
  const rows = await q.select().from(characterVoice).where(eq(characterVoice.characterId, characterId)).orderBy(asc(characterVoice.createdAt));
  return rows.map((r) => ({ voiceId: r.voiceId, voiceName: r.voiceName, voiceSource: r.voiceSource }));
}

/** The voice an edition uses for a character: the character row's in the original, the edition's own choice elsewhere. */
export async function voiceIn(q: Q, characterId: string, ed: EditionRow): Promise<VoiceChoice | null> {
  if (!ed.isOriginal) {
    const r = (await q.select().from(characterEdition).where(and(eq(characterEdition.characterId, characterId), eq(characterEdition.editionId, ed.id))).limit(1))[0];
    return r?.voiceId ? { voiceId: r.voiceId, voiceName: r.voiceName, voiceSource: r.voiceSource } : null;
  }
  const c = (await q.select({ voiceId: character.voiceId, voiceName: character.voiceName, voiceSource: character.voiceSource }).from(character).where(eq(character.id, characterId)).limit(1))[0];
  return c?.voiceId ? { voiceId: c.voiceId, voiceName: c.voiceName, voiceSource: c.voiceSource } : null;
}

/** The edition a chapter or segment belongs to (chapters made before editions fall back to the project's original). */
export async function editionOfEntity(q: Q, kind: 'chapter' | 'segment', id: string, projectId: string): Promise<string> {
  const rows = kind === 'chapter'
    ? await q.select({ e: chapter.editionId }).from(chapter).where(eq(chapter.id, id)).limit(1)
    : await q.select({ e: chapter.editionId }).from(segment).innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(eq(segment.id, id)).limit(1);
  const e = rows[0]?.e;
  if (e) return e;
  return (await resolveEdition(q, projectId, undefined)).id;
}

/**
 * A character's name or description changed in an edition: in the editions made from it, down the chain, the
 * character waits for translation (a stronger flag stays). Removed there: nothing to do.
 */
export async function flagCharacterDown(tx: Q, editionId: string, characterId: string, next: Review): Promise<void> {
  const children = await tx.select().from(edition).where(eq(edition.sourceEditionId, editionId));
  for (const ed of children) {
    const texts = (await characterTextsIn(tx, ed as EditionRow)).get(characterId);
    if (!texts || texts.removed) continue;
    const order = ['removed', 'translation', 'audio', 'consistency'];
    const review = texts.review && order.indexOf(texts.review) < order.indexOf(next) ? texts.review : next;
    await tx.insert(characterEdition).values({ characterId, editionId: ed.id, name: texts.name, description: texts.description, review, updatedAt: new Date() })
      .onDuplicateKeyUpdate({ set: { review, updatedAt: new Date() } });
    await flagCharacterDown(tx, ed.id, characterId, next);
  }
}

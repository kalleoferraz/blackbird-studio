import { and, eq } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { ULID_PATTERN } from '../db/ids.js';
import { chapter, cue, editionMember, membership, segment, scene, character, document, documentGroup } from '../db/schema.js';
import { HttpError, notFound } from './http.js';

/** In v1 only authors edit; every other role is a viewer (Bible, section 5, Membership rules). */
export type Level = 'author' | 'viewer';

export function levelOf(role: string): Level {
  return role === 'author' ? 'author' : 'viewer';
}

export interface Access {
  projectId: string;
  role: string;
  level: Level;
  canEdit: boolean;
}

export function checkId(id: unknown): string {
  if (typeof id !== 'string' || !ULID_PATTERN.test(id)) throw new HttpError(404, 'not_found');
  return id;
}

/** The user's access to a media project, or a 404 (the admin and non-members learn nothing). */
export async function accessTo(q: Q, userId: string, projectId: string, { edit = false } = {}): Promise<Access> {
  const rows = await q
    .select({ role: membership.role })
    .from(membership)
    .where(and(eq(membership.userId, userId), eq(membership.projectId, projectId)))
    .limit(1);
  const row = rows[0];
  if (!row) throw notFound();
  const level = levelOf(row.role);
  if (edit && level !== 'author') throw new HttpError(403, 'read_only', 'Only authors can change this media project.');
  return { projectId, role: row.role, level, canEdit: level === 'author' };
}

export type EntityKind = 'chapter' | 'segment' | 'scene' | 'cue' | 'character' | 'documentGroup' | 'document';

/** The media project an entity belongs to (the tree tables carry no project_id), or a 404. */
export async function projectOf(q: Q, kind: EntityKind, id: string): Promise<string> {
  let rows: { projectId: string }[];
  switch (kind) {
    case 'chapter':
      rows = await q.select({ projectId: chapter.projectId }).from(chapter).where(eq(chapter.id, id)).limit(1);
      break;
    case 'segment':
      rows = await q
        .select({ projectId: chapter.projectId })
        .from(segment)
        .innerJoin(chapter, eq(chapter.id, segment.chapterId))
        .where(eq(segment.id, id))
        .limit(1);
      break;
    case 'scene':
      rows = await q
        .select({ projectId: chapter.projectId })
        .from(scene)
        .innerJoin(segment, eq(segment.id, scene.segmentId))
        .innerJoin(chapter, eq(chapter.id, segment.chapterId))
        .where(eq(scene.id, id))
        .limit(1);
      break;
    case 'cue':
      rows = await q
        .select({ projectId: chapter.projectId })
        .from(cue)
        .innerJoin(scene, eq(scene.id, cue.sceneId))
        .innerJoin(segment, eq(segment.id, scene.segmentId))
        .innerJoin(chapter, eq(chapter.id, segment.chapterId))
        .where(eq(cue.id, id))
        .limit(1);
      break;
    case 'character':
      rows = await q.select({ projectId: character.projectId }).from(character).where(eq(character.id, id)).limit(1);
      break;
    case 'documentGroup':
      rows = await q.select({ projectId: documentGroup.projectId }).from(documentGroup).where(eq(documentGroup.id, id)).limit(1);
      break;
    case 'document':
      rows = await q.select({ projectId: document.projectId }).from(document).where(eq(document.id, id)).limit(1);
      break;
  }
  const row = rows[0];
  if (!row) throw notFound();
  return row.projectId;
}

/** The edition of a part of the script (null for chapters made before editions, and for other kinds). */
export async function editionOfPart(q: Q, kind: EntityKind, id: string): Promise<string | null> {
  const base = q.select({ e: chapter.editionId });
  let rows: { e: string | null }[] = [];
  if (kind === 'chapter') rows = await base.from(chapter).where(eq(chapter.id, id)).limit(1);
  else if (kind === 'segment') rows = await base.from(segment).innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(eq(segment.id, id)).limit(1);
  else if (kind === 'scene') rows = await base.from(scene).innerJoin(segment, eq(segment.id, scene.segmentId)).innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(eq(scene.id, id)).limit(1);
  else if (kind === 'cue') rows = await base.from(cue).innerJoin(scene, eq(scene.id, cue.sceneId)).innerJoin(segment, eq(segment.id, scene.segmentId))
    .innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(eq(cue.id, id)).limit(1);
  return rows[0]?.e ?? null;
}

/** Roles that write in the script of their own edition (Bible, section 5, Editions: roles per edition). */
const EDITION_WRITERS = new Set(['editor', 'translator']);

/**
 * A member's access to one edition: authors reach every edition; anyone else only the editions with a role of
 * theirs (a 404 otherwise), and writes there when that role is editor or translator.
 */
export async function editionAccess(q: Q, userId: string, projectId: string, editionId: string, opts: { edit?: boolean } = {}): Promise<Access> {
  const access = await accessTo(q, userId, projectId);
  if (access.level === 'author') return access;
  const r = (await q.select({ role: editionMember.role }).from(editionMember)
    .where(and(eq(editionMember.userId, userId), eq(editionMember.editionId, editionId))).limit(1))[0];
  if (!r) throw notFound();
  const canEdit = EDITION_WRITERS.has(r.role);
  if (opts.edit && !canEdit) throw new HttpError(403, 'read_only', 'Your role in this edition does not allow changes.');
  return { ...access, role: r.role, canEdit };
}

/** Resolves an entity to its project and checks the user's access in one step (per edition for parts of the script). */
export async function accessToEntity(q: Q, userId: string, kind: EntityKind, id: string, opts: { edit?: boolean } = {}): Promise<Access> {
  checkId(id);
  const projectId = await projectOf(q, kind, id);
  if (kind === 'chapter' || kind === 'segment' || kind === 'scene' || kind === 'cue') {
    const editionId = await editionOfPart(q, kind, id);
    if (editionId) {
      const member = await accessTo(q, userId, projectId);
      if (member.level !== 'author') return editionAccess(q, userId, projectId, editionId, opts);
    }
  }
  return accessTo(q, userId, projectId, opts);
}

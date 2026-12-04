import { and, eq } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { ULID_PATTERN } from '../db/ids.js';
import { chapter, cue, edition, editionMember, editionMemberCharacter, membership, segment, scene, character, document, documentGroup } from '../db/schema.js';
import { HttpError, notFound } from './http.js';

import { can as roleCan, isRole, OWN_PERMISSIONS, strongest, type Permission, type Role } from '../shared/permissions.js';

/** An author has the media project; everyone else has a role in each edition they work on (Bible, section 5, Editions). */
export type Level = 'author' | 'viewer';

export function levelOf(role: string): Level {
  return role === 'author' ? 'author' : 'viewer';
}

export interface Access {
  projectId: string;
  /** The role that applies here: the author's, or the member's role in the edition concerned. */
  role: Role;
  level: Level;
  /** May change the script (structure, cues, timing). Kept for the routes that only ask this. */
  canEdit: boolean;
  /** The edition the role was taken from (null for authors). */
  editionId: string | null;
  /** A voice actor's characters in that edition (empty for every other role). */
  characterIds: string[];
  can(permission: Permission): boolean;
}

export function checkId(id: unknown): string {
  if (typeof id !== 'string' || !ULID_PATTERN.test(id)) throw new HttpError(404, 'not_found');
  return id;
}

export interface AccessOptions {
  /** Shorthand for `need: 'script.edit'`. */
  edit?: boolean;
  /** The permission the request needs; refused with 403 when the role has not got it. */
  need?: Permission;
  /** The edition the request works on: the member's role in it applies (default: the original edition). */
  edition?: string;
}

/** Passes when the role has at least one of the permissions. */
export function requireAny(access: Access, permissions: Permission[]): void {
  if (!permissions.some((p) => access.can(p))) throw forbiddenFor(permissions[0]!);
}

export function forbiddenFor(permission: Permission): HttpError {
  return new HttpError(403, 'forbidden', `Your role does not allow this (${permission}).`);
}

/** The user's access to a media project, or a 404 (the admin and non-members learn nothing). */
export async function accessTo(q: Q, userId: string, projectId: string, opts: AccessOptions = {}): Promise<Access> {
  const need = opts.need ?? (opts.edit ? 'script.edit' : undefined);
  const row = (await q
    .select({ role: membership.role })
    .from(membership)
    .where(and(eq(membership.userId, userId), eq(membership.projectId, projectId)))
    .limit(1))[0];
  if (!row) throw notFound();
  let role: Role = 'author';
  let editionId: string | null = null;
  let characterIds: string[] = [];
  if (levelOf(row.role) !== 'author') {
    const mine = await q.select({ editionId: editionMember.editionId, role: editionMember.role }).from(editionMember)
      .where(and(eq(editionMember.userId, userId), eq(editionMember.projectId, projectId)));
    let chosen = opts.edition ? mine.find((m) => m.editionId === opts.edition) : undefined;
    if (opts.edition && !chosen) throw notFound();
    if (!chosen && mine.length) {
      // A request about the media project as a whole: the role in its original edition, else the strongest one.
      const orig = (await q.select({ id: edition.id }).from(edition).where(and(eq(edition.projectId, projectId), eq(edition.isOriginal, true))).limit(1))[0];
      chosen = mine.find((m) => m.editionId === orig?.id) ?? mine.find((m) => m.role === strongest(mine.map((x) => x.role)));
    }
    role = chosen && isRole(chosen.role) ? chosen.role : 'reader';
    editionId = chosen?.editionId ?? null;
    if (role === 'voice_actor' && editionId) {
      characterIds = (await q.select({ c: editionMemberCharacter.characterId }).from(editionMemberCharacter)
        .where(and(eq(editionMemberCharacter.userId, userId), eq(editionMemberCharacter.editionId, editionId)))).map((r) => r.c);
    }
  }
  const access: Access = {
    projectId, role, level: levelOf(row.role), canEdit: roleCan(role, 'script.edit'), editionId, characterIds,
    can: (p) => roleCan(role, p),
  };
  if (need && !access.can(need)) throw forbiddenFor(need);
  return access;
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

/**
 * A member's access to one edition: authors reach every edition; anyone else only the editions with a role of
 * theirs (a 404 otherwise), with that role's permissions.
 */
export async function editionAccess(q: Q, userId: string, projectId: string, editionId: string, opts: AccessOptions = {}): Promise<Access> {
  return accessTo(q, userId, projectId, { ...opts, edition: editionId });
}

/** Whether a voice actor's permission reaches this target: a cue or a character of theirs (other roles are not limited). */
export async function ownsTarget(q: Q, access: Access, kind: EntityKind, id: string): Promise<boolean> {
  if (access.role !== 'voice_actor') return true;
  if (kind === 'character') return access.characterIds.includes(id);
  if (kind === 'cue') {
    const c = (await q.select({ c: cue.characterId }).from(cue).where(eq(cue.id, id)).limit(1))[0];
    return !!c?.c && access.characterIds.includes(c.c);
  }
  return false;
}

/** Resolves an entity to its project and checks the user's access in one step (per edition for parts of the script). */
export async function accessToEntity(q: Q, userId: string, kind: EntityKind, id: string, opts: AccessOptions = {}): Promise<Access> {
  checkId(id);
  const projectId = await projectOf(q, kind, id);
  const partEdition = kind === 'chapter' || kind === 'segment' || kind === 'scene' || kind === 'cue' ? await editionOfPart(q, kind, id) : null;
  const need = opts.need ?? (opts.edit ? 'script.edit' : undefined);
  const access = await accessTo(q, userId, projectId, { ...opts, edition: partEdition ?? opts.edition });
  if (need && OWN_PERMISSIONS.has(need) && !(await ownsTarget(q, access, kind, id))) throw forbiddenFor(need);
  return access;
}

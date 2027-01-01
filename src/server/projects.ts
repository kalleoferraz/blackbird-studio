import { createOriginalEdition, editionRolesOf, originalEdition } from './editions.js';
import type { FastifyInstance } from 'fastify';
import { and, asc, count, desc, eq, inArray, isNull, like, max, ne, notInArray, sql, sum } from 'drizzle-orm';
import { inTransaction, withDb, type Q, type Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { touchProject } from '../db/touch.js';
import { isAdminEmail, normalizeEmail } from '../auth/accounts.js';
import { createDefaultGroups } from './documents.js';
import { aiThread, assistant, asset, chapter, character, clip, cue, document, documentGroup, lane, membership, edition, editionMember, editionMemberCharacter, note, reference, project, segment, scene, snapshot, teamMember, user } from '../db/schema.js';
import { NARRATOR_COLOUR } from '../shared/palette.js';
import { LANGUAGES, languageProfile } from '../shared/languages.js';
import { readCoverCrop } from '../shared/cover.js';
import { accessTo, checkId, levelOf } from './access.js';
import { isRole, permissionsOf, strongest, type Role } from '../shared/permissions.js';
import { authenticate } from './auth-routes.js';
import { TRASH } from '../library/managed.js';
import { blobStore } from '../storage/blob-store.js';
import { createCharacter } from './characters.js';
import { isCostView, type CostView } from '../shared/costs.js';
import { costViewOf } from './spending.js';
import { projectOwner } from './owner.js';
import { createSegment, insertCue, narratorOf } from './content.js';
import { HttpError, asBody, badRequest, forbidden, optString, reqString, notFound } from './http.js';

export const PROJECT_TYPES = ['audiobook', 'textbook', 'film', 'series', 'podcast'] as const;
type ProjectType = (typeof PROJECT_TYPES)[number];

const FOLDER_MAX = 80;

/** A repo folder name suggested by the title: unsafe characters removed, at most 80 characters, unique ignoring case. */
export async function suggestRepoFolder(q: Q, title: string): Promise<string> {
  const clean =
    title
      // eslint-disable-next-line no-control-regex
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^[. ]+|[. ]+$/g, '')
      .slice(0, FOLDER_MAX)
      .trim() || 'Untitled';
  const rows = await q.select({ f: project.repoFolder }).from(project);
  const taken = new Set(rows.map((r) => (r.f ?? '').toLowerCase()));
  if (!taken.has(clean.toLowerCase())) return clean;
  for (let n = 2; n < 10000; n++) {
    const suffix = ` ${n}`;
    const candidate = clean.slice(0, FOLDER_MAX - suffix.length).trim() + suffix;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return clean + ' ' + newUlid().slice(-6);
}

function levelName(role: string): 'author' | 'viewer' {
  return levelOf(role);
}

// ---- projects ---------------------------------------------------------------------

async function cards(q: Q, userId: string, onlyProjectId?: string) {
  const mine = await q
    .select({ projectId: membership.projectId, role: membership.role })
    .from(membership)
    .where(and(eq(membership.userId, userId), onlyProjectId ? eq(membership.projectId, onlyProjectId) : undefined));
  if (mine.length === 0) return [];
  const ids = mine.map((m) => m.projectId);
  const projects = await q.select().from(project).where(inArray(project.id, ids));
  // The chapters of each project's original edition.
  const chapterCounts = await q
    .select({ projectId: chapter.projectId, n: count() })
    .from(chapter)
    .innerJoin(edition, and(eq(edition.id, chapter.editionId), eq(edition.isOriginal, true)))
    .where(inArray(chapter.projectId, ids))
    .groupBy(chapter.projectId);
  const lastSnaps = await q
    .select({ projectId: snapshot.projectId, at: max(snapshot.createdAt), rev: max(snapshot.revision) })
    .from(snapshot)
    .where(inArray(snapshot.projectId, ids))
    .groupBy(snapshot.projectId);
  const sizes = await q
    .select({ projectId: asset.projectId, size: sum(asset.size), light: sum(asset.sizeLightweight) })
    .from(asset)
    .where(inArray(asset.projectId, ids))
    .groupBy(asset.projectId);
  const comments = await q
    .select({ projectId: note.projectId, n: count() })
    .from(note)
    .where(and(inArray(note.projectId, ids), eq(note.type, 'comment'), isNull(note.rootNoteId))) // a tombstoned root with replies still counts as a thread
    .groupBy(note.projectId);
  const references = await q
    .select({ projectId: note.projectId, n: count() })
    .from(note)
    .where(and(inArray(note.projectId, ids), eq(note.type, 'reference'), isNull(note.deletedAt)))
    .groupBy(note.projectId);
  const tasks = await q
    .select({ projectId: note.projectId, n: count() })
    .from(note)
    .where(and(inArray(note.projectId, ids), eq(note.type, 'task'), isNull(note.doneAt), isNull(note.deletedAt)))
    .groupBy(note.projectId);
  const by = <T extends { projectId: string }>(rows: T[]) => new Map(rows.map((r) => [r.projectId, r]));
  const cc = by(chapterCounts);
  const ls = by(lastSnaps);
  const sz = by(sizes);
  const cm = by(comments);
  const tk = by(tasks);
  const rf = by(references);
  const role = new Map(mine.map((m) => [m.projectId, m.role]));
  const costs = new Map<string, CostView>();
  for (const id of ids) costs.set(id, await costViewOf(q, userId, id));
  // The role that applies to the media project as a whole: the author's, else the one in the original edition (the strongest if none).
  const edRoles = await q.select({ projectId: editionMember.projectId, editionId: editionMember.editionId, role: editionMember.role })
    .from(editionMember).where(and(eq(editionMember.userId, userId), inArray(editionMember.projectId, ids)));
  const originals = new Map((await q.select({ projectId: edition.projectId, id: edition.id }).from(edition)
    .where(and(inArray(edition.projectId, ids), eq(edition.isOriginal, true)))).map((e) => [e.projectId, e.id]));
  const projectRole = (projectId: string): Role => {
    if (levelOf(role.get(projectId)!) === 'author') return 'author';
    const mineHere = edRoles.filter((r) => r.projectId === projectId);
    const orig = mineHere.find((r) => r.editionId === originals.get(projectId));
    const chosen = orig?.role ?? strongest(mineHere.map((r) => r.role as Role));
    return isRole(chosen) ? chosen : 'reader';
  };
  return projects.map((p) => ({
    id: p.id,
    type: p.type,
    title: p.title,
    subtitle: p.subtitle,
    language: p.language,
    role: levelName(role.get(p.id)!),
    memberRole: projectRole(p.id),
    permissions: permissionsOf(projectRole(p.id)),
    /** Whether the reader sees prices here; `wanted`: as they chose for themselves. */
    costs: costs.get(p.id)!,
    createdAt: p.createdAt.toISOString(),
    lastEditedAt: p.lastEditedAt ? p.lastEditedAt.toISOString() : null,
    dirtySince: p.dirtySince ? p.dirtySince.toISOString() : null,
    // Saves since the last snapshot (Bible, decision log 2026-11-20): the revision counter minus the one the last snapshot recorded.
    changesSinceSnapshot: p.dirtySince ? Math.max(1, Number(p.revision) - Number(ls.get(p.id)?.rev ?? 0)) : 0,
    lastSnapshotAt: ls.get(p.id)?.at ? new Date(ls.get(p.id)!.at as Date).toISOString() : null,
    chapterCount: Number(cc.get(p.id)?.n ?? 0),
    sizeBytes: Number(sz.get(p.id)?.size ?? 0) + Number(sz.get(p.id)?.light ?? 0),
    commentCount: Number(cm.get(p.id)?.n ?? 0),
    referenceCount: Number(rf.get(p.id)?.n ?? 0),
    openTaskCount: Number(tk.get(p.id)?.n ?? 0),
    coverAssetId: p.coverAssetId,
    coverCrop: p.coverCrop && p.coverCrop.assetId === p.coverAssetId ? readCoverCrop(p.coverCrop) : null,
    repoFolder: p.repoFolder,
  }));
}

/** New media project: the project, the author membership, the Narrator and one chapter, segment, scene and empty cue. */
export async function createProject(
  tx: Tx,
  userId: string,
  input: { type: ProjectType; title: string; subtitle: string | null; language: string },
): Promise<string> {
  const now = new Date();
  const id = newUlid();
  await tx.insert(project).values({
    id,
    type: input.type,
    title: input.title,
    subtitle: input.subtitle,
    language: input.language,
    revision: 0,
    repoFolder: await suggestRepoFolder(tx, input.title),
    documentsReady: true,
    ownerUserId: userId,
    createdAt: now,
    updatedAt: now,
  });
  await tx.insert(membership).values({ userId, projectId: id, role: 'author', createdAt: now });
  const editionId = await createOriginalEdition(tx, id, input, userId);
  await createCharacter(tx, id, { name: 'Narrator', colour: NARRATOR_COLOUR, isNarrator: true });
  await createDefaultGroups(tx, id);
  const chapterId = newUlid();
  await tx.insert(chapter).values({ id: chapterId, projectId: id, editionId, position: 1, title: 'Chapter 1', appendix: false, createdAt: now, updatedAt: now });
  const segmentId = await createSegment(tx, chapterId, 'Segment 1', 1);
  const seg = await tx.select({ id: scene.id }).from(scene).where(eq(scene.segmentId, segmentId)).limit(1);
  await insertCue(tx, seg[0]!.id, {}, userId); // Narrator, speech, empty text
  await touchProject(tx, id, userId);
  void narratorOf;
  return id;
}

function readType(body: Record<string, unknown>): ProjectType {
  const v = body.type;
  if (typeof v !== 'string' || !(PROJECT_TYPES as readonly string[]).includes(v)) throw badRequest('invalid_type');
  return v as ProjectType;
}

function readLanguage(body: Record<string, unknown>): string {
  const v = body.language;
  if (typeof v !== 'string' || !languageProfile(v)) throw badRequest('invalid_language');
  return v;
}

export function registerProjectRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };

  app.get('/api/languages', auth, async () => ({ languages: LANGUAGES }));

  app.get('/api/projects', auth, async (request) => {
    const list = await withDb((db) => cards(db, request.account!.id));
    list.sort((a, b) => (b.lastEditedAt ?? b.createdAt).localeCompare(a.lastEditedAt ?? a.createdAt));
    return { projects: list };
  });

  app.post('/api/projects', { ...auth, bodyLimit: 8192 }, async (request, reply) => {
    if (request.account!.isAdmin) throw new HttpError(403, 'admin_cannot_create', 'The admin account cannot create media projects.');
    const body = asBody(request.body);
    const input = {
      type: readType(body),
      title: reqString(body, 'title', 200),
      subtitle: (optString(body, 'subtitle', 200, { allowNull: true }) || null) as string | null,
      language: readLanguage(body),
    };
    const id = await inTransaction((tx) => createProject(tx, request.account!.id, input));
    const [card] = await withDb((db) => cards(db, request.account!.id, id));
    return reply.code(201).send(card);
  });

  app.get('/api/projects/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      await accessTo(db, request.account!.id, id);
      const [card] = await cards(db, request.account!.id, id);
      return card;
    });
  });

  app.patch('/api/projects/:id', { ...auth, bodyLimit: 8192 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const title = 'title' in body ? reqString(body, 'title', 200) : undefined;
    const subtitle = optString(body, 'subtitle', 200, { allowNull: true });
    const language = 'language' in body ? readLanguage(body) : undefined;
    return inTransaction(async (tx) => {
      await accessTo(tx, request.account!.id, id, { need: 'project.edit' });
      const set: Partial<typeof project.$inferInsert> = { updatedAt: new Date() };
      if (title !== undefined) set.title = title;
      if (subtitle !== undefined) set.subtitle = subtitle === '' ? null : subtitle;
      if (language !== undefined) set.language = language;
      await tx.update(project).set(set).where(eq(project.id, id));
      await touchProject(tx, id, request.account!.id);
      const [card] = await cards(tx, request.account!.id, id);
      return card;
    });
  });

  // The ordered delete (Bible, section 5): no single cascade, because RESTRICT keys such as clip to asset
  // may fail inside one. Files on disk are the library's concern and come with the library.
  app.delete('/api/projects/:id', { ...auth, bodyLimit: 4096 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const deleteFiles = body.deleteFiles === true;
    const result = await inTransaction(async (tx) => {
      await accessTo(tx, request.account!.id, id, { need: 'project.delete' });
      const row = (await tx.select().from(project).where(eq(project.id, id)).limit(1))[0]!;
      if (body.confirmTitle !== row.title) throw new HttpError(400, 'confirm_title', 'Type the title of the media project to confirm.');
      // Untangle the cycles first instead of leaving them to the cascades: MySQL refuses a cascade that updates a table
      // it is already deleting from (notes: root cascades, reply-to sets null; cues and clips point at each other).
      await tx.update(note).set({ rootNoteId: null, replyToNoteId: null }).where(eq(note.projectId, id));
      await tx.delete(note).where(eq(note.projectId, id));
      await tx.delete(reference).where(eq(reference.projectId, id));
      await tx.delete(document).where(eq(document.projectId, id));
      await tx.delete(documentGroup).where(eq(documentGroup.projectId, id));
      const scenes = tx.select({ id: scene.id }).from(scene).innerJoin(segment, eq(scene.segmentId, segment.id)).innerJoin(chapter, eq(segment.chapterId, chapter.id)).where(eq(chapter.projectId, id));
      await tx.update(cue).set({ clipId: null }).where(inArray(cue.sceneId, scenes));
      await tx.delete(clip).where(inArray(clip.cueId, tx.select({ id: cue.id }).from(cue).where(inArray(cue.sceneId, scenes))));
      // Everything below the chapters goes explicitly, deepest first, so the delete does not depend on how the
      // database's cascades happen to be set up (cues point at characters and lanes with RESTRICT).
      await tx.delete(cue).where(inArray(cue.sceneId, scenes));
      const segments = tx.select({ id: segment.id }).from(segment).innerJoin(chapter, eq(segment.chapterId, chapter.id)).where(eq(chapter.projectId, id));
      await tx.delete(lane).where(inArray(lane.segmentId, segments));
      await tx.delete(scene).where(inArray(scene.segmentId, segments));
      await tx.delete(segment).where(inArray(segment.chapterId, tx.select({ id: chapter.id }).from(chapter).where(eq(chapter.projectId, id))));
      await tx.delete(chapter).where(eq(chapter.projectId, id));
      await tx.delete(editionMemberCharacter).where(inArray(editionMemberCharacter.editionId, tx.select({ id: edition.id }).from(edition).where(eq(edition.projectId, id))));
      await tx.delete(character).where(eq(character.projectId, id));
      await tx.update(project).set({ coverAssetId: null }).where(eq(project.id, id));
      await tx.delete(asset).where(eq(asset.projectId, id));
      await tx.delete(snapshot).where(eq(snapshot.projectId, id));
      await tx.delete(aiThread).where(eq(aiThread.projectId, id));
      await tx.delete(assistant).where(eq(assistant.projectId, id));
      await tx.delete(membership).where(eq(membership.projectId, id));
      await tx.delete(project).where(eq(project.id, id));
      return { ok: true };
    });
    // Files on disk go only when the author chose so; otherwise they stay in the library folder.
    if (!deleteFiles) await blobStore().removeDir(id, TRASH).catch((e) => request.log.error(e)); // kept files do not include the Trash
    if (deleteFiles) await blobStore().removeProject(id).catch((e) => request.log.error(e));
    return result;
  });

  // ---- members ----------------------------------------------------------------------

  app.get('/api/projects/:id/members', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      await accessTo(db, request.account!.id, id, { need: 'members.view' });
      const rows = await db
        .select({ userId: user.id, name: user.displayName, pictureId: user.pictureId, email: user.email, role: membership.role, costs: membership.costs, addedAt: membership.createdAt })
        .from(membership)
        .innerJoin(user, eq(user.id, membership.userId))
        .where(eq(membership.projectId, id))
        .orderBy(asc(membership.createdAt), asc(user.email));
      const roles = await db.select({ userId: editionMember.userId, editionId: editionMember.editionId, role: editionMember.role })
        .from(editionMember).where(eq(editionMember.projectId, id));
      const assigned = await db.select({ userId: editionMemberCharacter.userId, editionId: editionMemberCharacter.editionId, characterId: editionMemberCharacter.characterId })
        .from(editionMemberCharacter).where(inArray(editionMemberCharacter.editionId, db.select({ id: edition.id }).from(edition).where(eq(edition.projectId, id))));
      const owner = await projectOwner(db, id);
      return {
        members: rows.map((r) => ({
          userId: r.userId, name: r.name, pictureId: r.pictureId, email: r.email, role: levelName(r.role), owner: r.userId === owner, costs: r.userId === owner ? 'wanted' as const : r.costs, addedAt: r.addedAt.toISOString(),
          editions: roles.filter((x) => x.userId === r.userId).map((x) => ({ editionId: x.editionId, role: x.role,
            characterIds: assigned.filter((a) => a.userId === r.userId && a.editionId === x.editionId).map((a) => a.characterId) })),
        })),
      };
    });
  });

  // Users who share a team with the author, not yet members; two characters or more.
  app.get('/api/projects/:id/user-search', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const q = String((request.query as { q?: string }).q ?? '').trim();
    return withDb(async (db) => {
      await accessTo(db, request.account!.id, id, { need: 'members.manage' });
      if (q.length < 2) return { users: [], tooShort: true };
      const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      const members = db.select({ id: membership.userId }).from(membership).where(eq(membership.projectId, id));
      const myTeams = db.select({ id: teamMember.teamId }).from(teamMember).where(eq(teamMember.userId, request.account!.id));
      const adminEmail = normalizeEmail(process.env.ADMIN_EMAIL);
      const rows = await db
        .selectDistinct({ id: user.id, name: user.displayName, email: user.email })
        .from(user)
        .innerJoin(teamMember, eq(teamMember.userId, user.id))
        .where(
          and(
            isNull(user.disabledAt),
            notInArray(user.id, members),
            inArray(teamMember.teamId, myTeams),
            adminEmail ? ne(user.email, adminEmail) : undefined,
            sql`(${user.displayName} LIKE ${pattern} OR ${user.email} LIKE ${pattern})`,
          ),
        )
        .orderBy(asc(user.displayName))
        .limit(10);
      return { users: rows.filter((r) => !isAdminEmail(r.email)) };
    });
  });

  async function authorCount(q: Q, projectId: string): Promise<number> {
    const rows = await q
      .select({ n: count() })
      .from(membership)
      .where(and(eq(membership.projectId, projectId), eq(membership.role, 'author')));
    return Number(rows[0]?.n ?? 0);
  }

  /** The owner stays an author of the project until it is handed over. */
  async function refuseOwner(q: Q, projectId: string, userId: string): Promise<void> {
    if ((await projectOwner(q, projectId)) === userId) throw new HttpError(409, 'project_owner', 'The project uses the owner\'s accounts. Make another author the owner first.');
  }

  // Hands the project over to another of its authors. Only the owner does this; any author may when the owner's account is disabled.
  app.put('/api/projects/:id/owner', { ...auth, bodyLimit: 1024 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const to = checkId(asBody(request.body).userId);
    return inTransaction(async (tx) => {
      await accessTo(tx, request.account!.id, id, { need: 'members.manage' });
      const owner = await projectOwner(tx, id);
      if (owner && owner !== request.account!.id) {
        const row = (await tx.select({ disabledAt: user.disabledAt }).from(user).where(eq(user.id, owner)).limit(1))[0];
        if (!row?.disabledAt) throw new HttpError(403, 'not_owner', 'Only the owner can hand the project over.');
      }
      const target = (await tx.select({ role: membership.role, disabledAt: user.disabledAt }).from(membership).innerJoin(user, eq(user.id, membership.userId))
        .where(and(eq(membership.projectId, id), eq(membership.userId, to))).limit(1))[0];
      if (!target || levelOf(target.role) !== 'author' || target.disabledAt) throw new HttpError(409, 'not_an_author', 'The new owner must be an author of the project.');
      await tx.update(project).set({ ownerUserId: to }).where(eq(project.id, id));
      return { ok: true };
    });
  });

  app.put('/api/projects/:id/members/:userId', { ...auth, bodyLimit: 1024 }, async (request) => {
    const params = request.params as { id: string; userId: string };
    const id = checkId(params.id);
    const userId = checkId(params.userId);
    const body = asBody(request.body);
    const role = body.role;
    if (role !== 'author' && role !== 'viewer' && role !== 'editor' && role !== 'voice_actor' && role !== 'translator' && role !== 'reviewer') throw badRequest('invalid_role');
    const wantedEdition = body.edition === undefined ? undefined : checkId(body.edition);
    const characterIds = Array.isArray(body.characterIds) ? [...new Set(body.characterIds.map((c) => checkId(c)))] : [];
    return inTransaction(async (tx) => {
      await accessTo(tx, request.account!.id, id, { need: 'members.manage' });
      // A role other than author is given in one edition (the original unless another is named).
      const editionId = wantedEdition ?? (await originalEdition(tx, id))?.id;
      if (role !== 'author') {
        if (!editionId) throw new HttpError(400, 'no_edition', 'Name the edition this member works on.');
        const ok = await tx.select({ id: edition.id }).from(edition).where(and(eq(edition.id, editionId), eq(edition.projectId, id))).limit(1);
        if (!ok.length) throw new HttpError(404, 'not_found');
      }
      if (role === 'voice_actor') {
        if (!characterIds.length) throw new HttpError(400, 'no_characters', 'A voice actor needs at least one character.');
        const own = await tx.select({ id: character.id }).from(character).where(and(eq(character.projectId, id), inArray(character.id, characterIds)));
        if (own.length !== characterIds.length) throw new HttpError(404, 'not_found');
      }
      const editionRole = role === 'viewer' ? 'reader' : role;
      const setEditionRole = async () => {
        if (role === 'author') { await tx.delete(editionMember).where(and(eq(editionMember.projectId, id), eq(editionMember.userId, userId))); return; }
        await tx.insert(editionMember).values({ userId, editionId: editionId!, projectId: id, role: editionRole as 'editor', createdAt: new Date() })
          .onDuplicateKeyUpdate({ set: { role: editionRole as 'editor' } });
        await tx.delete(editionMemberCharacter).where(and(eq(editionMemberCharacter.userId, userId), eq(editionMemberCharacter.editionId, editionId!)));
        if (role === 'voice_actor') await tx.insert(editionMemberCharacter).values(characterIds.map((characterId) => ({ userId, editionId: editionId!, characterId })));
      };
      const existing = (await tx
        .select()
        .from(membership)
        .where(and(eq(membership.userId, userId), eq(membership.projectId, id)))
        .limit(1))[0];
      if (existing) {
        if (levelOf(existing.role) === 'author' && role !== 'author' && (await authorCount(tx, id)) <= 1) {
          throw new HttpError(409, 'last_author', 'The last author cannot be demoted.');
        }
        if (role !== 'author') await refuseOwner(tx, id, userId);
        await tx
          .update(membership)
          .set({ role: role === 'author' ? 'author' : 'reader' })
          .where(and(eq(membership.userId, userId), eq(membership.projectId, id)));
        await setEditionRole();
        return { ok: true };
      }
      // Adding: only a user the author can find (shares a team), enabled, not the admin.
      const target = (await tx.select().from(user).where(eq(user.id, userId)).limit(1))[0];
      if (!target || target.disabledAt || isAdminEmail(target.email)) throw new HttpError(404, 'not_found');
      const shared = await tx
        .select({ t: teamMember.teamId })
        .from(teamMember)
        .where(
          and(
            eq(teamMember.userId, userId),
            inArray(teamMember.teamId, tx.select({ id: teamMember.teamId }).from(teamMember).where(eq(teamMember.userId, request.account!.id))),
          ),
        )
        .limit(1);
      if (shared.length === 0) throw new HttpError(404, 'not_found');
      await tx.insert(membership).values({ userId, projectId: id, role: role === 'author' ? 'author' : 'reader', createdAt: new Date() });
      await setEditionRole();
      return { ok: true };
    });
  });

  // Whether a member sees prices: authors and editors set it for others, nobody for themselves or for the owner, who pays.
  app.put('/api/projects/:id/members/:userId/costs', { ...auth, bodyLimit: 1024 }, async (request) => {
    const params = request.params as { id: string; userId: string }, id = checkId(params.id), userId = checkId(params.userId), { costs } = asBody(request.body);
    if (!isCostView(costs)) throw badRequest('invalid_costs');
    return inTransaction(async (tx) => {
      const access = await accessTo(tx, request.account!.id, id);
      if (access.role !== 'author' && access.role !== 'editor') throw new HttpError(403, 'forbidden', 'Only authors and editors choose who sees prices.');
      if ((await projectOwner(tx, id)) === userId) throw new HttpError(409, 'is_owner', 'The owner pays, so only they decide whether they see prices.');
      if (userId === request.account!.id) throw new HttpError(409, 'own_costs', 'Another author or editor sets this for you.');
      const member = and(eq(membership.userId, userId), eq(membership.projectId, id));
      if (!(await tx.select({ u: membership.userId }).from(membership).where(member).limit(1))[0]) throw notFound();
      await tx.update(membership).set({ costs }).where(member);
      return { ok: true };
    });
  });

  app.delete('/api/projects/:id/members/:userId', auth, async (request) => {
    const params = request.params as { id: string; userId: string };
    const id = checkId(params.id);
    const userId = checkId(params.userId);
    const fromEdition = (request.query as { edition?: string }).edition;
    const editionId = fromEdition === undefined ? undefined : checkId(fromEdition);
    return inTransaction(async (tx) => {
      await accessTo(tx, request.account!.id, id, { need: 'members.manage' });
      if (editionId) {
        // Only this edition: the member keeps the others, and loses the media project with the last one.
        await tx.delete(editionMember).where(and(eq(editionMember.editionId, editionId), eq(editionMember.userId, userId), eq(editionMember.projectId, id)));
        const left = await editionRolesOf(tx, id, userId);
        const m = (await tx.select().from(membership).where(and(eq(membership.userId, userId), eq(membership.projectId, id))).limit(1))[0];
        if (m && levelOf(m.role) !== 'author' && left.length === 0) await tx.delete(membership).where(and(eq(membership.userId, userId), eq(membership.projectId, id)));
        return { ok: true };
      }
      const existing = (await tx
        .select()
        .from(membership)
        .where(and(eq(membership.userId, userId), eq(membership.projectId, id)))
        .limit(1))[0];
      if (!existing) throw new HttpError(404, 'not_found');
      if (levelOf(existing.role) === 'author' && (await authorCount(tx, id)) <= 1) {
        throw new HttpError(409, 'last_author', 'The last author cannot be removed.');
      }
      await refuseOwner(tx, id, userId);
      await tx.delete(editionMember).where(and(eq(editionMember.projectId, id), eq(editionMember.userId, userId)));
      await tx.delete(membership).where(and(eq(membership.userId, userId), eq(membership.projectId, id)));
      return { ok: true };
    });
  });

  void desc;
  void forbidden;
}

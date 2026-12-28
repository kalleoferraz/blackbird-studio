import { and, asc, eq } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { membership, project } from '../db/schema.js';

/** Whether this person owns a media project, so that their own accounts are used by one. */
export async function ownsProject(q: Q, userId: string): Promise<boolean> {
  const mine = await q.select({ id: membership.projectId }).from(membership).where(and(eq(membership.userId, userId), eq(membership.role, 'author')));
  for (const p of mine) if ((await projectOwner(q, p.id)) === userId) return true;
  return false;
}

/**
 * The owner of a media project: one of its authors, whose accounts (ElevenLabs, GitHub, later the AI providers) everyone
 * in the project works with (Bible, decision log 2026-12-25). It gives no further rights. When the owner's account is
 * gone, or a project comes from before owners existed, the author who has been in it the longest is the owner.
 */
export async function projectOwner(q: Q, projectId: string): Promise<string | null> {
  const authors = await q.select({ userId: membership.userId, owner: project.ownerUserId })
    .from(membership).innerJoin(project, eq(project.id, membership.projectId))
    .where(and(eq(membership.projectId, projectId), eq(membership.role, 'author')))
    .orderBy(asc(membership.createdAt), asc(membership.userId));
  return (authors.find((a) => a.userId === a.owner) ?? authors[0])?.userId ?? null;
}

/**
 * Roles and permissions (Bible, section 5, Membership rules; plan: docs/ROLES_PLAN.md).
 * One fixed map, used by the server and the web app. A permission marked "own" also needs the voice actor's
 * character: it is checked where the cue, character or note is known (`isOwnTarget` in the server's access.ts).
 */

export const ROLES = ['author', 'editor', 'voice_actor', 'translator', 'reviewer', 'reader'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'project.view',
  'project.edit', // properties, cover, character placeholder, repo folder
  'project.delete',
  'project.export',
  'project.restore',
  'members.view',
  'members.manage',
  'snapshot.save',
  'script.edit', // structure, cues, timing, lanes
  'script.translate', // text and titles of a script, merging and splitting cues, translation status
  'characters.edit',
  'characters.picture', // own
  'voices.manage',
  'take.add', // own
  'take.edit', // own
  'ai.generate',
  'library.manage',
  'notes.comment', // own
  'notes.task', // own
  'notes.check', // own
  'notes.reference',
  'notes.deleteOthers',
  'documents.view',
  'documents.edit',
  'assistants.use', // the AI assistants: private chats and shared threads; only the project's owner sets them up
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Permissions that a voice actor holds only for the cues and characters assigned to them. */
export const OWN_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  'characters.picture', 'take.add', 'take.edit', 'notes.comment', 'notes.task', 'notes.check',
]);

const AUTHOR_ONLY: Permission[] = ['project.delete', 'project.restore', 'members.manage'];
const EDITOR: Permission[] = PERMISSIONS.filter((p) => !AUTHOR_ONLY.includes(p));

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  author: PERMISSIONS,
  editor: EDITOR,
  voice_actor: [
    'project.view', 'characters.picture', 'take.add', 'take.edit',
    'notes.comment', 'notes.task', 'notes.check', 'documents.view',
  ],
  translator: [
    'project.view', 'script.translate', 'notes.comment', 'notes.task', 'notes.check', 'documents.view', 'assistants.use',
  ],
  reviewer: [
    'project.view', 'notes.comment', 'notes.task', 'notes.check', 'notes.reference', 'documents.view', 'assistants.use',
  ],
  reader: ['project.view'],
};

export function isRole(x: unknown): x is Role {
  return typeof x === 'string' && (ROLES as readonly string[]).includes(x);
}

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function permissionsOf(role: Role): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

/** Which role wins when a member has several (per edition): the one that can do the most. */
export const ROLE_RANK: Record<Role, number> = { author: 6, editor: 5, translator: 4, voice_actor: 3, reviewer: 2, reader: 1 };

export function strongest(roles: Role[]): Role {
  return roles.reduce<Role>((best, r) => (ROLE_RANK[r] > ROLE_RANK[best] ? r : best), 'reader');
}

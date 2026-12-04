import { createContext, useContext } from 'react';
import { permissionsOf, isRole, type Permission, type Role } from '../../src/shared/permissions.ts';

/** What the signed-in member may do in the edition on screen (the server enforces the same map). */
export interface Perms {
  role: Role;
  characterIds: string[];
  can: (p: Permission) => boolean;
  /** A voice actor's "own" permissions reach only the cues of their characters; others are not limited. */
  ownsCue: (cue: { characterId: string | null }) => boolean;
}

export function makePerms(role: string | undefined, characterIds: string[] = []): Perms {
  const r: Role = role && isRole(role) ? role : 'reader';
  const set = new Set<Permission>(permissionsOf(r));
  return {
    role: r, characterIds, can: (p) => set.has(p),
    ownsCue: (cue) => r !== 'voice_actor' || (!!cue.characterId && characterIds.includes(cue.characterId)),
  };
}

export const PermsContext = createContext<Perms>(makePerms('reader'));
export const usePerms = () => useContext(PermsContext);

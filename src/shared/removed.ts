/** Where the cues removed from a segment stood among those that are there (Bible, decision log 2026-12-26). */
export interface Gone { cueId: string; /** The scene it stood in; it may be gone too. */ sceneId: string | null; /** What it followed, which may be a removed cue itself; null: nothing. */ afterCueId: string | null; startMs: number; removedAt: string }
interface There { id: string; cues: { id: string; startMs: number }[] }

/**
 * For each scene, the removed cues by what they stand after ('' at its beginning, else a cue that is there), in order; and
 * those whose scene is gone. One goes with the cue it followed, wherever that is now; if that is gone for good, by its time.
 */
export function placeRemoved<R extends Gone>(scenes: There[], removed: R[]): { at: Map<string, Map<string, R[]>>; lost: R[] } {
  const home = new Map(scenes.flatMap((s) => s.cues.map((c) => [c.id, s.id] as const)));
  const gone = new Map(removed.filter((r) => !home.has(r.cueId)).map((r) => [r.cueId, r])), after = new Map<string, R[]>();
  const at = new Map<string, Map<string, R[]>>(scenes.map((s) => [s.id, new Map()])), lost: R[] = [];
  const roots: { r: R; scene: string; cue: string }[] = [];
  for (const r of [...gone.values()].sort((a, b) => a.removedAt.localeCompare(b.removedAt) || a.cueId.localeCompare(b.cueId))) {
    const a = r.afterCueId;
    if (a && gone.has(a) && !circles(r)) { after.set(a, [...(after.get(a) ?? []), r]); continue; }
    const scene = (a && home.get(a)) || (scenes.some((s) => s.id === r.sceneId) ? r.sceneId! : null);
    if (!scene) { lost.push(r); continue; }
    roots.push({ r, scene, cue: !a ? '' : home.has(a) ? a : scenes.find((s) => s.id === scene)!.cues.filter((c) => c.startMs < r.startMs).at(-1)?.id ?? '' });
  }
  function circles(r: R): boolean {
    const seen = new Set([r.cueId]);
    for (let x = gone.get(r.afterCueId!); x; x = x.afterCueId ? gone.get(x.afterCueId) : undefined) { if (seen.has(x.cueId)) return true; seen.add(x.cueId); }
    return false;
  }
  const withFollowers = (r: R): R[] => [r, ...(after.get(r.cueId) ?? []).flatMap(withFollowers)];
  for (const { r, scene, cue } of roots) { const m = at.get(scene)!; m.set(cue, [...(m.get(cue) ?? []), ...withFollowers(r)]); }
  return { at, lost: lost.flatMap(withFollowers) };
}

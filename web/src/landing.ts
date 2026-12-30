/** Where a dragged row would land: before or after another one, or in it (a parent: at its end). */
export type Side = 'before' | 'after' | 'into';

/**
 * The new place (from 1) of `id` when it is dropped before or after `target` in the list `ids`; `id` may come from another
 * list. Null when nothing would change.
 */
export function landing(ids: readonly string[], id: string, target: string, side: 'before' | 'after'): number | null {
  if (id === target) return null;
  const rest = ids.filter((x) => x !== id);
  const at = rest.indexOf(target);
  if (at < 0) return null;
  const place = at + (side === 'after' ? 2 : 1);
  return ids.indexOf(id) + 1 === place ? null : place;
}

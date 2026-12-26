import type { AskRequest, SystemPart } from './types.js';

/** Claude and OpenAI keep at most four beginnings per prompt. */
const MARKS = 4;
/** Of the marked parts of a prompt, the last ones: they hold the longest beginnings. */
export function marksOf(r: Pick<AskRequest, 'system' | 'turns'>): Set<SystemPart> {
  const all = [...r.system, ...r.turns.flatMap((t) => (t.role === 'user' ? t.parts ?? [] : []))];
  return new Set(all.filter((p) => p.cache && p.text).slice(-MARKS));
}
export const NO_MARKS: ReadonlySet<SystemPart> = new Set();

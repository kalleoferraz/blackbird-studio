/**
 * Review flags (Bible, section 5, Editions: review flags). A cue, or a character in an edition, carries at most one
 * flag: what waits to be reviewed there, with details for that nature. The natures form a hierarchy, strongest
 * first: a weaker flag never replaces a stronger one.
 * - removed: the linked part was removed in the source edition (a cue is muted).
 * - translation: the source's text changed, or the part is new from the source.
 * - audio: the chosen take may no longer fit (the text changed, the voice changed, the source's take was replaced).
 * - consistency: the type, character, place, order or length changed in the source, or a split or merge.
 */
export const REVIEWS = ['removed', 'translation', 'audio', 'consistency'] as const;
export type Review = (typeof REVIEWS)[number];

/** Details by nature, all optional. */
export interface ReviewInfo {
  /** translation: the source's text when the flag was set. */
  sourceText?: string;
  /** consistency: what changed in the source (type, character, moved, length, split, merge). */
  changes?: string[];
  /** audio: why (text, voice, source-take). */
  why?: string;
  [key: string]: unknown;
}

export const REVIEW_LABEL: Record<Review, string> = { removed: 'Removed', translation: 'Translation', audio: 'Audio', consistency: 'Consistency' };

export function isReview(v: unknown): v is Review {
  return typeof v === 'string' && (REVIEWS as readonly string[]).includes(v);
}

/** Whether `a` is stronger than `b` (null: no flag, the weakest). */
export function stronger(a: Review | null | undefined, b: Review | null | undefined): boolean {
  if (!a) return false;
  if (!b) return true;
  return REVIEWS.indexOf(a) < REVIEWS.indexOf(b);
}

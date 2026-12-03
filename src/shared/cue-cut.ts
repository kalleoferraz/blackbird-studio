// Splitting a cue in two and merging two cues back: the pure parts, shared by the server (which does it) and the
// browser (which shows where it can be done and estimates where to cut).
import { ENVELOPE_RANGE, envelopeValue, type EnvelopeKind, type EnvelopePoint } from './audio-settings.js';

/** The shortest piece a cut may leave on either side (as the shortest cue the timeline allows). */
export const MIN_CUT_MS = 100;

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * An envelope cut at `atMs`: the first piece keeps the points before the cut, the second the points after it (counted from
 * the cut). Each piece gets a point at the cut with the value there, so both sound as the whole did.
 */
export function splitEnvelope(points: readonly EnvelopePoint[] | null | undefined, atMs: number, kind: EnvelopeKind): [EnvelopePoint[] | null, EnvelopePoint[] | null] {
  if (!points || points.length === 0) return [null, null];
  const v = round2(envelopeValue(points, atMs, kind));
  const first: EnvelopePoint[] = [...points.filter(([ms]) => ms < atMs), [Math.round(atMs), v]];
  const second: EnvelopePoint[] = [[0, v], ...points.filter(([ms]) => ms > atMs).map(([ms, x]): EnvelopePoint => [Math.round(ms - atMs), x])];
  return [first, second];
}

/**
 * Two envelopes as one: the second starts `atMs` into the first (which ends there). A missing envelope is the neutral
 * value; where the values meet unequal, both are kept at the same moment (a step).
 */
export function joinEnvelopes(a: readonly EnvelopePoint[] | null | undefined, atMs: number, b: readonly EnvelopePoint[] | null | undefined, kind: EnvelopeKind): EnvelopePoint[] | null {
  if ((!a || a.length === 0) && (!b || b.length === 0)) return null;
  const neutral = ENVELOPE_RANGE[kind].neutral;
  const A = a?.length ? a : [[0, neutral] as EnvelopePoint];
  const B = b?.length ? b : [[0, neutral] as EnvelopePoint];
  const end = round2(envelopeValue(A, atMs, kind)), start = round2(envelopeValue(B, 0, kind));
  const out: EnvelopePoint[] = [...A.filter(([ms]) => ms < atMs), [Math.round(atMs), end]];
  if (start !== end) out.push([Math.round(atMs), start]);
  out.push(...B.filter(([ms]) => ms > 0).map(([ms, x]): EnvelopePoint => [Math.round(ms + atMs), x]));
  return out.every(([, x]) => x === neutral) ? null : out;
}

/** An envelope shifted to another base: a level or pitch by adding, a speed by multiplying (a missing one becomes a single point). */
export function rebaseEnvelope(points: readonly EnvelopePoint[] | null | undefined, kind: EnvelopeKind, change: number): EnvelopePoint[] | null {
  const neutral = ENVELOPE_RANGE[kind].neutral;
  if (kind === 'speed' ? change === 1 : change === 0) return points?.length ? [...points] : null;
  const list = points?.length ? points : [[0, neutral] as EnvelopePoint];
  return list.map(([ms, v]): EnvelopePoint => [ms, round2(kind === 'speed' ? v * change : v + change)]);
}

/** Where to divide a text for a cut `fraction` of the way through its audio: the nearest break between words. */
export function textCutAt(text: string, fraction: number): number {
  const want = Math.round(Math.max(0, Math.min(1, fraction)) * text.length);
  if (want <= 0 || want >= text.length) return want;
  for (let d = 0; d <= text.length; d++) {
    for (const i of [want - d, want + d]) if (i > 0 && i < text.length && (/\s/.test(text[i]!) || /\s/.test(text[i - 1]!))) return i;
  }
  return want;
}

/** The two pieces of a text cut at `at`, without the spaces around the cut. */
export const cutText = (text: string, at: number): [string, string] => [text.slice(0, at).trimEnd(), text.slice(at).trimStart()];

/** Two texts as one, with a space between them. */
export const joinText = (a: string, b: string): string => [a.trimEnd(), b.trimStart()].filter(Boolean).join(' ');

/** What decides whether two cues can be merged. */
export interface MergeCue { laneId: string; startMs: number; lengthMs: number; take: { assetId: string; offsetMs: number; loops: number } | null }

/**
 * Two cues can be merged into one when the second follows the first directly on the same lane and their chosen takes
 * play the same audio file, the second from a later point of it (as after a split; any part between comes back).
 */
export function canMerge(a: MergeCue, b: MergeCue): boolean {
  return a.laneId === b.laneId && a.startMs + a.lengthMs === b.startMs && !!a.take && !!b.take
    && a.take.assetId === b.take.assetId && a.take.loops === 0 && b.take.loops === 0 && b.take.offsetMs > a.take.offsetMs;
}

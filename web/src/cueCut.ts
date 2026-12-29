// Splitting a cue and merging cues back, from the browser: where a cut can go, where a text position falls in the
// audio, and which cues can be merged. The server does the split and the merge (src/server/content.ts).
import { sameRow } from '../../src/shared/lyrics.ts';
import { MIN_CUT_MS, canMerge, type MergeCue } from '../../src/shared/cue-cut.ts';
import { sourceAt } from '../../src/shared/audio-settings.ts';
import { loadPeaks } from './peaks.ts';
import type { Cue, Scene } from './types.ts';

export { MIN_CUT_MS };

/** A moment (ms from the cue's start) that cuts the cue into two pieces, neither shorter than MIN_CUT_MS. */
export const canCutAt = (cue: Cue, atMs: number): boolean => atMs >= MIN_CUT_MS && cue.lengthMs - atMs >= MIN_CUT_MS;

/** The request that splits a cue (the same for the timeline, the C key and the script). */
export const splitBody = (atMs: number, edit?: { text: string; textAt: number }) => ({ atMs: Math.round(atMs), ...(edit ?? {}) });

const SNAP_MS = 400, STEP_MS = 10;

/**
 * Where a place in the text falls in the audio: in proportion to the text, then moved to the quietest moment nearby
 * (a pause between words) when the take's waveform is known.
 */
export async function cutMsForText(cue: Cue, text: string, textAt: number): Promise<number> {
  const clip = cue.clips.find((k) => k.id === cue.clipId);
  const audioMs = clip && clip.loops === 0 ? Math.min(cue.lengthMs, clip.lengthMs) : cue.lengthMs;
  const clamp = (ms: number) => Math.max(MIN_CUT_MS, Math.min(cue.lengthMs - MIN_CUT_MS, ms));
  const est = clamp(Math.round((text.length ? textAt / text.length : 0.5) * audioMs));
  if (!clip || clip.loops !== 0 || !clip.hasPeaks) return est;
  const peaks = await loadPeaks(clip.assetId);
  if (!peaks) return est;
  let best = est, quiet = Infinity;
  for (let t = Math.max(MIN_CUT_MS, est - SNAP_MS); t <= Math.min(audioMs - MIN_CUT_MS, est + SNAP_MS); t += STEP_MS) {
    const v = peaks.data[Math.floor((clip.offsetMs + sourceAt(clip.speed, clip.speedPoints, t)) / peaks.step)] ?? 255;
    if (v < quiet || (v === quiet && Math.abs(t - est) < Math.abs(best - est))) { quiet = v; best = t; }
  }
  return clamp(best);
}

const shape = (c: Cue): MergeCue => {
  const k = c.clips.find((x) => x.id === c.clipId);
  return { laneId: c.laneId, startMs: c.startMs, lengthMs: c.lengthMs, take: k ? { assetId: k.assetId, offsetMs: k.offsetMs, loops: k.loops } : null };
};

/** The pairs of cues of a scene that can be merged: the first, and the one right after it on its lane. */
export function mergeablePairs(scene: Scene): [Cue, Cue][] {
  const out: [Cue, Cue][] = [];
  for (const a of scene.cues) {
    const b = scene.cues.find((c) => c.id !== a.id && sameRow(c, a) && c.startMs === a.startMs + a.lengthMs);
    if (b && canMerge(shape(a), shape(b))) out.push([a, b]);
  }
  return out;
}

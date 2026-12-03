// Where the sum of a scene's takes may pass 0 dBFS (clip): an estimate from the stored peaks (the loudest sample of every 100 ms of each take),
// with each take's level, its level envelope and its fades applied, summed over the takes that play at the same time. The peaks of different
// takes need not fall on the same sample, so this is the worst case: a region shown here can only clip, a region not shown cannot.
import { envelopeValue, sourceAt } from '../../src/shared/audio-settings.ts';
import { PEAK_RANGE_DB } from '../../src/shared/balance-bars.ts';
import type { Cue } from './types.ts';
import type { Peaks } from './peaks.ts';

export interface ClipRegion { startMs: number; endMs: number }

/** The clip a cue plays (its chosen take), when it plays sound. */
export const playedClip = (c: Cue) => (c.muted || !c.clipId ? null : c.clips.find((k) => k.id === c.clipId && k.status === 'ready') ?? null);

export function clipRegions(cues: readonly Cue[], peaksOf: (assetId: string) => Peaks | undefined, stepMs = 100, limit = 1): ClipRegion[] {
  const sum = new Map<number, number>();
  for (const cue of cues) {
    const clip = playedClip(cue), peaks = clip && peaksOf(clip.assetId);
    if (!clip || !peaks) continue;
    const played = Math.min(cue.lengthMs, clip.lengthMs);
    for (let t = 0; t < played; t += stepMs) {
      const t1 = Math.min(played, t + stepMs);
      const a = Math.floor((clip.offsetMs + sourceAt(clip.speed, clip.speedPoints, t)) / peaks.step);
      const b = Math.max(a + 1, Math.floor((clip.offsetMs + sourceAt(clip.speed, clip.speedPoints, t1)) / peaks.step));
      let m = 0;
      for (let i = a; i < b && i < peaks.data.length; i++) m = Math.max(m, peaks.data[i]!);
      if (m === 0) continue;
      const mid = (t + t1) / 2;
      const fadeIn = clip.fadeInMs > 0 ? Math.min(1, mid / clip.fadeInMs) : 1;
      const fadeOut = clip.fadeOutMs > 0 ? Math.min(1, (played - mid) / clip.fadeOutMs) : 1;
      const db = Math.min(0, ((m + 0.5) / 255) * PEAK_RANGE_DB - PEAK_RANGE_DB) + clip.gainDb + envelopeValue(clip.volumePoints, mid, 'level');
      const amp = Math.pow(10, db / 20) * Math.max(0, fadeIn) * Math.max(0, fadeOut);
      const bin = Math.floor((cue.startMs + t) / stepMs);
      sum.set(bin, (sum.get(bin) ?? 0) + amp);
    }
  }
  const bins = [...sum].filter(([, v]) => v >= limit).map(([k]) => k).sort((p, q) => p - q);
  const out: ClipRegion[] = [];
  for (const k of bins) {
    const last = out[out.length - 1];
    if (last && k * stepMs <= last.endMs) last.endMs = (k + 1) * stepMs;
    else out.push({ startMs: k * stepMs, endMs: (k + 1) * stepMs });
  }
  return out;
}

// Compression of a clipping region: the selected lanes are lowered, in proportion to the signal each has there, so that the mix stays under the ceiling.
import { MAX_VOLUME_POINTS, VOLUME_MAX_DB, VOLUME_MIN_DB, envelopeValue, type EnvelopePoint } from '../../src/shared/audio-settings.ts';
import { simplify } from '../../src/shared/duck.ts';
import { BIN_MS, RED, type MixAnalysis } from './clip-regions.ts';

/** The most the lanes are lowered, in dB. */
export const MAX_CUT_DB = 24;
const ATTACK_MS = 100, RELEASE_MS = 400, STEP_MS = 10;
/** A little under the red zone, so that what the estimate leaves over does not bring the region back. */
const AIM = RED * Math.pow(10, -0.3 / 20);

/**
 * For each 100 ms of the region (from `fromMs`), how much the selected lanes must be lowered, in dB (0 or negative). The mix is the sum of the lanes: the selected
 * ones are taken at their share of the signal in that slice (their loudest samples against everybody's), and lowered by the same ratio, so the louder a lane is
 * there, the more it gives; the rest stays as it is.
 */
export function cutsFor(analysis: MixAnalysis, laneIds: readonly string[], fromMs: number, toMs: number): number[] {
  const out: number[] = [];
  for (let k = Math.floor(fromMs / BIN_MS); k * BIN_MS < toMs; k++) {
    const mix = analysis.mix[k] ?? 0;
    let mine = 0, all = 0;
    analysis.lanes.forEach((l, id) => { const p = l.peak[k] ?? 0; all += p; if (laneIds.includes(id)) mine += p; });
    if (mix <= AIM || mine <= 0 || all <= 0) { out.push(0); continue; }
    const share = mix * (mine / all); // the part of the mix that the selected lanes make up
    const g = Math.max(Math.pow(10, -MAX_CUT_DB / 20), 1 - (mix - AIM) / share); // the ratio they keep
    out.push(20 * Math.log10(Math.max(g, 1e-6)));
  }
  return out;
}

/**
 * The level automation of a take (it plays from `startMs` for `playedMs`, in the scene's time) with the cuts added to what it already has, or null when the cuts
 * do not touch it. `cuts[i]` is for the 100 ms that start at `fromMs + i * 100`.
 */
export function withCuts(base: readonly EnvelopePoint[] | null, startMs: number, playedMs: number, cuts: readonly number[], fromMs: number): EnvelopePoint[] | null {
  const n = Math.floor(playedMs / STEP_MS) + 1;
  const red = new Float32Array(n);
  let any = false;
  cuts.forEach((c, i) => {
    if (c >= -0.05) return;
    const a = fromMs + i * BIN_MS - startMs, b = a + BIN_MS;
    if (b <= 0 || a >= playedMs) return;
    any = true;
    const from = Math.max(0, Math.floor((a - ATTACK_MS) / STEP_MS)), to = Math.min(n - 1, Math.ceil((b + RELEASE_MS) / STEP_MS));
    for (let j = from; j <= to; j++) {
      const t = j * STEP_MS;
      const f = t < a ? (t - (a - ATTACK_MS)) / ATTACK_MS : t <= b ? 1 : 1 - (t - b) / RELEASE_MS;
      const v = c * Math.max(0, Math.min(1, f));
      if (v < red[j]!) red[j] = v;
    }
  });
  if (!any) return null;
  const raw: EnvelopePoint[] = [];
  for (let j = 0; j < n; j++) raw.push([j * STEP_MS, Math.max(VOLUME_MIN_DB, Math.min(VOLUME_MAX_DB, envelopeValue(base, j * STEP_MS, 'level') + red[j]!))]);
  raw[n - 1] = [Math.max(raw[n - 1]![0], Math.min(playedMs, (n - 1) * STEP_MS)), raw[n - 1]![1]];
  let tol = 0.25, pts = simplify(raw, tol);
  while (pts.length > MAX_VOLUME_POINTS) pts = simplify(raw, (tol *= 2));
  return pts.map(([ms, v]) => [Math.round(ms), Math.round(v * 100) / 100] as EnvelopePoint);
}

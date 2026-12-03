// Ducking ("Automate Compression"): the gain envelope that lowers a lane (music, say) while other lanes play.
// The listening lanes' cues are regions of time; each lowers the lane by `depthDb`, with an attack before it and a release after it.
import { VOLUME_MIN_DB, type EnvelopePoint } from './audio-settings.js';

export interface DuckSettings {
  /** How far the lane is lowered while the others play, in dB (a positive number). */
  depthDb: number;
  /** Time to reach the full reduction, ending where the other sound starts. */
  attackMs: number;
  /** Time to come back after the other sound ends. */
  releaseMs: number;
  /** Gaps between sounds shorter than this are bridged, so the lane does not pump between phrases. */
  mergeMs: number;
}
export const DUCK_DEFAULTS: DuckSettings = { depthDb: 12, attackMs: 200, releaseMs: 600, mergeMs: 400 };
export const DUCK_LIMITS = { depthDb: [1, 40], attackMs: [10, 3000], releaseMs: [10, 5000], mergeMs: [0, 5000] } as const;

const STEP_MS = 10;
const TOLERANCE_DB = 0.25;

/** Sorts and joins regions that overlap or are less than `gapMs` apart. */
export function mergeRegions(regions: readonly [number, number][], gapMs: number): [number, number][] {
  const sorted = regions.filter(([a, b]) => b > a).map(([a, b]) => [a, b] as [number, number]).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] - last[1] < gapMs) last[1] = Math.max(last[1], r[1]);
    else out.push(r);
  }
  return out;
}

/** Keeps the points that matter: a point stays when dropping it would move the line by more than `tol` dB (Ramer–Douglas–Peucker). */
export function simplify(points: readonly EnvelopePoint[], tol: number): EnvelopePoint[] {
  if (points.length < 3) return points.map((p) => [p[0], p[1]] as EnvelopePoint);
  const keep = new Uint8Array(points.length);
  keep[0] = 1; keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop()!;
    const a = points[lo]!, b = points[hi]!;
    let worst = -1, at = -1;
    for (let i = lo + 1; i < hi; i++) {
      const p = points[i]!;
      const line = b[0] === a[0] ? a[1] : a[1] + ((b[1] - a[1]) * (p[0] - a[0])) / (b[0] - a[0]);
      const d = Math.abs(p[1] - line);
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tol) { keep[at] = 1; stack.push([lo, at], [at, hi]); }
  }
  return points.filter((_, i) => keep[i]).map((p) => [p[0], p[1]] as EnvelopePoint);
}

/**
 * The gain envelope for a take of `lengthMs` that plays while the `regions` (milliseconds from the start of the take) are heard in other lanes.
 * Where ducks overlap the deeper one wins. Null when nothing needs lowering (no region touches the take).
 */
export function duckEnvelope(regions: readonly [number, number][], lengthMs: number, s: DuckSettings): EnvelopePoint[] | null {
  const merged = mergeRegions(regions, s.mergeMs).filter(([a, b]) => b > 0 && a < lengthMs);
  if (merged.length === 0 || lengthMs <= 0) return null;
  const n = Math.floor(lengthMs / STEP_MS) + 1;
  const red = new Float32Array(n); // reduction in dB, 0 or negative
  for (const [a, b] of merged) {
    const from = Math.max(0, Math.floor((a - s.attackMs) / STEP_MS)), to = Math.min(n - 1, Math.ceil((b + s.releaseMs) / STEP_MS));
    for (let i = from; i <= to; i++) {
      const t = i * STEP_MS;
      const f = t < a ? (t - (a - s.attackMs)) / s.attackMs : t <= b ? 1 : 1 - (t - b) / s.releaseMs;
      const v = -s.depthDb * Math.max(0, Math.min(1, f));
      if (v < red[i]!) red[i] = v;
    }
  }
  const raw: EnvelopePoint[] = [];
  for (let i = 0; i < n; i++) raw.push([i * STEP_MS, Math.max(VOLUME_MIN_DB, red[i]!)]);
  raw[n - 1] = [Math.max(raw[n - 1]![0], Math.min(lengthMs, (n - 1) * STEP_MS)), raw[n - 1]![1]];
  return simplify(raw, TOLERANCE_DB).map(([ms, v]) => [Math.round(ms), Math.round(v * 100) / 100] as EnvelopePoint);
}

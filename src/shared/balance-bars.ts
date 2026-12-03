// Balance audio: how the waveform of a take that could not reach its target is read (shared by the server, which writes the automation, and the web app, which draws the bars).
import { envelopeValue, type EnvelopePoint } from './audio-settings.js';
import { simplify } from './duck.js';

/** Peaks are bytes (0 = silence, 255 = 0 dBFS, linear in dB over this range), see src/audio/peaks.ts. */
export const PEAK_RANGE_DB = 60;
/** Windows quieter than this (before the level) are pauses, not too-quiet sound. */
export const PAUSE_DB = -50;
/** The loudest sample of a window may reach this with the level and the automation (the same ceiling as the automatic level). */
export const BAR_CEILING_DB = -1;

export interface BarTake { offsetMs: number; lengthMs: number; speed: number; gainDb: number }

/** The bars of the piece a take plays: the loudest sample of each window in dBFS (before the level, null for none) and the time each starts, in ms from the start of the piece. */
export function takeBars(peaks: ArrayLike<number>, stepMs: number, t: BarTake): { db: number[]; at: number[] } {
  const db: number[] = [], at: number[] = [];
  const speed = t.speed > 0 ? t.speed : 1;
  const first = Math.floor(t.offsetMs / stepMs), last = Math.ceil((t.offsetMs + t.lengthMs * speed) / stepMs);
  for (let i = Math.max(0, first); i < last && i < peaks.length; i++) {
    const b = peaks[i]!;
    db.push(b === 0 ? -Infinity : Math.min(0, ((b + 0.5) / 255) * PEAK_RANGE_DB - PEAK_RANGE_DB)); // the top of the byte's step: the stored peak is rounded, a real peak is never above this
    at.push((i * stepMs - t.offsetMs) / speed);
  }
  return { db, at };
}

/** True for the bars whose loudest sample passes the ceiling once the level is applied (pauses never do). */
export const loudBars = (db: readonly number[], gainDb: number, ceilingDb: number = BAR_CEILING_DB): boolean[] => db.map((v) => v > PAUSE_DB && v + gainDb > ceilingDb);

/** How far the loudest window of the take passes the ceiling with this level (0 when it stays under). */
export const overshootDb = (db: readonly number[], gainDb: number, ceilingDb: number = BAR_CEILING_DB): number =>
  Math.max(0, ...db.map((v) => (v > PAUSE_DB ? v + gainDb - ceilingDb : 0)));

/** The bars on each side of a peak that are lowered as much as the peak itself, and the bars over which the lowering then fades out. */
const LIMIT_MARGIN_DB = 0.2;
const HOLD_BARS = 1;
const FADE_BARS = 3;

type Base = readonly EnvelopePoint[] | null | undefined;

/** The bars with the level envelope the take already has applied: each window moved by what the envelope does at its middle. */
export const barsWithEnvelope = (db: readonly number[], at: readonly number[], stepMs: number, speed: number, env: Base): number[] =>
  !env || env.length === 0 ? [...db] : db.map((v, i) => v + envelopeValue(env, at[i]! + stepMs / (speed > 0 ? speed : 1) / 2, 'level'));

/**
 * How much louder (or softer) the take is on average with its envelope than without: the windows weighted by their energy, pauses left out.
 * An estimate from the peaks (the loudness itself is measured on the file without the envelope).
 */
export function envelopeShiftDb(db: readonly number[], withEnv: readonly number[]): number {
  let e0 = 0, e1 = 0;
  db.forEach((v, i) => { if (v > PAUSE_DB) { e0 += Math.pow(10, v / 10); e1 += Math.pow(10, withEnv[i]! / 10); } });
  return e0 > 0 && e1 > 0 ? 10 * Math.log10(e1 / e0) : 0;
}

/**
 * The envelope that lowers the peaks (and what is around them) so that nothing passes the ceiling: each loud window is lowered by what it passes,
 * the same amount one window to each side, then fading out over a few windows (a look-ahead limiter drawn as points). It is added to the envelope
 * the take already has (`base`), which is kept. Null when nothing passes the ceiling.
 */
export function limitEnvelope(db: readonly number[], at: readonly number[], stepMs: number, t: BarTake, base?: Base, ceilingDb: number = BAR_CEILING_DB): EnvelopePoint[] | null {
  const speed = t.speed > 0 ? t.speed : 1, step = stepMs / speed;
  const eff = barsWithEnvelope(db, at, stepMs, speed, base);
  const aim = ceilingDb - LIMIT_MARGIN_DB; // a little under, so the simplified line never ends up above the ceiling
  const over = eff.map((v, i) => (db[i]! > PAUSE_DB ? Math.max(0, v + t.gainDb - aim) : 0));
  if (!over.some((v) => v > 0.05)) return null;
  const cut = over.map(() => 0);
  over.forEach((r, j) => {
    if (r <= 0) return;
    for (let i = Math.max(0, j - HOLD_BARS - FADE_BARS); i <= Math.min(over.length - 1, j + HOLD_BARS + FADE_BARS); i++) {
      const d = Math.abs(i - j) - HOLD_BARS;
      cut[i] = Math.max(cut[i]!, r * (d <= 0 ? 1 : Math.max(0, 1 - d / (FADE_BARS + 1))));
    }
  });
  const pts: EnvelopePoint[] = [];
  for (let i = 0; i < db.length; i++) {
    const ms = Math.max(0, Math.min(t.lengthMs, Math.round(at[i]! + step / 2)));
    const lower = cut[i]! > 0.05 ? Math.ceil(cut[i]! * 10) / 10 : 0; // rounded away from zero, so the peak is under the ceiling
    const v = Math.max(-60, Math.min(30, Math.round(((base && base.length ? envelopeValue(base, ms, 'level') : 0) - lower) * 10) / 10));
    if (pts.length === 0 || ms > pts[pts.length - 1]![0]) pts.push([ms, v]);
  }
  const out = simplify(pts, 0.1);
  return out.length > 1000 ? out.slice(0, 1000) : out;
}

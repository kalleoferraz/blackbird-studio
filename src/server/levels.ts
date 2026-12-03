import { and, asc, eq, inArray } from 'drizzle-orm';
import { withDb } from '../db/client.js';
import { asset, assetPeaks, clip, cue, lane, scene } from '../db/schema.js';
import { blobStore } from '../storage/blob-store.js';
import { loudnessColumns } from '../audio/jobs.js';
import type { Loudness } from '../audio/loudness.js';
import { MP3_KBPS } from '../audio/encode.js';
import { encodePool } from '../audio/pool.js';
import { LEVEL_MAX_DB, LEVEL_MIN_DB, type EnvelopePoint } from '../shared/audio-settings.js';
import { barsWithEnvelope, takeBars } from '../shared/balance-bars.js';

/**
 * Lane levels (Bible, decision log 2026-11-20): a new take (recorded, generated or chosen from the library) gets the level
 * that makes it sound as loud as the cue just before it on its lane plays (that take's loudness plus its level). The first
 * take of a lane aims at FIRST_TAKE_LUFS. The level is an ordinary level: shown in the take's settings and changed by hand.
 */
export const FIRST_TAKE_LUFS = -18;
/** An automatic level never raises a take by more than this, and never lifts its loudest sample above PEAK_CEILING_DB. */
export const AUTO_MAX_BOOST_DB = 12;
export const PEAK_CEILING_DB = -1;

export interface AutoLevel { gainDb: number; levelAuto: 'auto' | 'limited' }

const isWavBytes = (b: Uint8Array) => b.length > 12 && String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) === 'RIFF' && String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!) === 'WAVE';

/** Measures audio bytes (WAV or MP3) in the audio worker. Null when the format cannot be read. */
export async function measureBytes(data: Uint8Array): Promise<Loudness | null> {
  try {
    const wav = isWavBytes(data);
    return (await encodePool().process({ kind: wav ? 'wav' : 'mp3', data, kbps: MP3_KBPS, peaksOnly: true })).loudness;
  } catch {
    return null;
  }
}

const fromRow = (r: { loudnessLufs: string | null; peakDb: string | null }): Loudness | null =>
  r.peakDb === null ? null : { lufs: r.loudnessLufs === null ? null : Number(r.loudnessLufs), peakDb: Number(r.peakDb) };

/** Keeps a measurement on the asset (only when it has none yet). */
export async function saveLoudness(assetId: string, l: Loudness): Promise<void> {
  await withDb((db) => db.update(asset).set(loudnessColumns(l)).where(and(eq(asset.id, assetId), eq(asset.mediaKind, 'audio'))));
}

/** The loudness of an audio asset of the project: stored, or measured from its file now (and stored). Null if it cannot be had. */
export async function assetLoudness(projectId: string, assetId: string): Promise<Loudness | null> {
  const row = (await withDb((db) => db.select().from(asset).where(and(eq(asset.id, assetId), eq(asset.projectId, projectId))).limit(1)))[0];
  if (!row || row.mediaKind !== 'audio' || row.fileState === 'missing') return null;
  const stored = fromRow(row);
  if (stored) return stored;
  const format = (row.mediaInfo as { format?: string } | null)?.format;
  if (format !== 'wav' && format !== 'mp3') return null;
  try {
    const chunks: Buffer[] = [];
    for await (const c of blobStore().read(row.projectId, row.path)) chunks.push(c as Buffer);
    const l = await measureBytes(Buffer.concat(chunks));
    if (l) await saveLoudness(assetId, l);
    return l;
  } catch {
    return null;
  }
}

/**
 * The loudness a new take of this cue should have: the nearest earlier cue on the same lane (scenes in order, then start
 * time) whose chosen take can be measured; if none, the nearest later one; if none, FIRST_TAKE_LUFS.
 */
export async function laneTarget(projectId: string, cueId: string): Promise<number> {
  const me = (await withDb((db) => db.select({ laneId: cue.laneId }).from(cue).where(eq(cue.id, cueId)).limit(1)))[0];
  if (!me) return FIRST_TAKE_LUFS;
  const rows = await withDb((db) => db
    .select({ id: cue.id, assetId: clip.assetId, gainDb: clip.gainDb })
    .from(cue)
    .innerJoin(scene, eq(scene.id, cue.sceneId))
    .leftJoin(clip, eq(clip.id, cue.clipId))
    .where(eq(cue.laneId, me.laneId))
    .orderBy(asc(scene.position), asc(cue.startMs), asc(cue.id)));
  const at = rows.findIndex((r) => r.id === cueId);
  if (at < 0) return FIRST_TAKE_LUFS;
  const order = [...rows.slice(0, at).reverse(), ...rows.slice(at + 1)];
  for (const r of order) {
    if (!r.assetId) continue;
    const l = await assetLoudness(projectId, r.assetId);
    if (l?.lufs != null) return l.lufs + Number(r.gainDb ?? 0);
  }
  return FIRST_TAKE_LUFS;
}

/** The level that brings a take of this loudness to the target, within the limits. Null when the take has no measurable loudness. */
export function levelFor(l: Loudness | null, target: number): AutoLevel | null {
  if (l?.lufs == null) return null;
  const wanted = target - l.lufs;
  const max = Math.min(AUTO_MAX_BOOST_DB, LEVEL_MAX_DB, PEAK_CEILING_DB - l.peakDb);
  const gain = Math.max(LEVEL_MIN_DB, Math.min(max, wanted));
  return { gainDb: Math.round(gain * 10) / 10, levelAuto: Math.abs(gain - wanted) > 0.05 ? 'limited' : 'auto' };
}

/** The automatic level of a new take of the cue, from its measured loudness. */
export async function autoLevel(projectId: string, cueId: string, l: Loudness | null): Promise<AutoLevel | null> {
  if (l?.lufs == null) return null;
  return levelFor(l, await laneTarget(projectId, cueId));
}

/**
 * Balance audio (feature/audio-balance): levels the chosen take of every cue in a scope to a target loudness per cue type,
 * with the same limits as an automatic level (at most +12 dB, peak at most PEAK_CEILING_DB). The result is an ordinary level.
 */
export type BalanceTargets = Record<'speech' | 'sfx' | 'music', number>;
export const BALANCE_DEFAULTS: BalanceTargets = { speech: -18, sfx: -22, music: -26 };
export const BALANCE_TARGET_MIN = -40;
export const BALANCE_TARGET_MAX = -6;

export interface BalanceChange { clipId: string; cueId: string; laneId: string; gainDb: number; levelAuto: 'auto' | 'limited'; was: number }
/** A take that needs attention after balancing: its peaks pass the ceiling (clip, by overDb), or the Level slider's range kept it from reaching the target (boost, cut). */
export interface BalanceShort {
  cueId: string; laneTitle: string; scenePosition: number; text: string; targetLufs: number; reachedLufs: number; why: 'boost' | 'clip' | 'cut'; overDb: number; volumePoints: EnvelopePoint[] | null;
  /** What the web app needs to draw the take's waveform with the level it now has. */
  assetId: string; offsetMs: number; lengthMs: number; speed: number; gainDb: number;
}
export interface BalancePlan { changes: BalanceChange[]; unmeasured: number; unchanged: number; short: BalanceShort[] }

/** The changes that balance the cues of a segment, optionally only those of one scene and/or some lanes. Muted cues and cues without a chosen take are left alone. */
export async function planBalance(projectId: string, segmentId: string, scope: { sceneId?: string; laneIds?: string[] }, targets: BalanceTargets): Promise<BalancePlan> {
  const conds = [eq(scene.segmentId, segmentId)];
  if (scope.sceneId) conds.push(eq(scene.id, scope.sceneId));
  if (scope.laneIds) conds.push(inArray(cue.laneId, scope.laneIds));
  const rows = await withDb((db) => db
    .select({ cueId: cue.id, laneId: cue.laneId, laneTitle: lane.title, scenePosition: scene.position, text: cue.textMd, type: cue.type, muted: cue.muted, clipId: clip.id, assetId: clip.assetId, gainDb: clip.gainDb, offsetMs: clip.offsetMs, lengthMs: clip.lengthMs, speed: clip.speed, volumePoints: clip.volumePoints, peaks: assetPeaks.data, stepMs: assetPeaks.stepMs })
    .from(cue)
    .innerJoin(scene, eq(scene.id, cue.sceneId))
    .innerJoin(lane, eq(lane.id, cue.laneId))
    .innerJoin(clip, eq(clip.id, cue.clipId))
    .leftJoin(assetPeaks, eq(assetPeaks.assetId, clip.assetId))
    .where(and(...conds)));
  const plan: BalancePlan = { changes: [], unmeasured: 0, unchanged: 0, short: [] };
  for (const r of rows) {
    if (r.muted) continue;
    const target = targets[r.type as keyof BalanceTargets] ?? targets.speech;
    const measured = await assetLoudness(projectId, r.assetId);
    if (measured?.lufs == null) { plan.unmeasured++; continue; }
    // The level makes the loudness (silences left out by the measurement) the target; only the Level slider's range limits it. Peaks that then pass
    // the ceiling are not held back here: they are listed, and Automate lowers them (and what is around them).
    // What goes to the master includes the envelope the take already has: its peaks are the peaks after it.
    const env = Array.isArray(r.volumePoints) && r.volumePoints.length > 0 ? (r.volumePoints as EnvelopePoint[]) : null;
    const take = { offsetMs: Number(r.offsetMs), lengthMs: Number(r.lengthMs), speed: Number(r.speed), gainDb: 0 };
    // The envelope does not change the level aimed at (a limiter or a duck must not be undone by a louder level), but its peaks are the ones that count.
    let peakDb = measured.peakDb;
    if (env && r.peaks) {
      const bars = takeBars(r.peaks, r.stepMs ?? 100, take), eff = barsWithEnvelope(bars.db, bars.at, r.stepMs ?? 100, take.speed, env);
      peakDb = Math.max(...eff.filter((v, i) => Number.isFinite(bars.db[i]!) && bars.db[i]! > -50));
    }
    const wanted = target - measured.lufs;
    const gain = Math.round(Math.max(LEVEL_MIN_DB, Math.min(LEVEL_MAX_DB, wanted)) * 10) / 10;
    const level: AutoLevel = { gainDb: gain, levelAuto: Math.abs(gain - wanted) > 0.05 ? 'limited' : 'auto' };
    const over = Math.round((peakDb + gain - PEAK_CEILING_DB) * 10) / 10;
    if (level.levelAuto === 'limited' || over > 0.05) {
      plan.short.push({
        cueId: r.cueId, laneTitle: r.laneTitle, scenePosition: r.scenePosition, text: r.text.replace(/\s+/g, ' ').trim().slice(0, 80), targetLufs: target,
        reachedLufs: Math.round((measured.lufs + gain) * 10) / 10, overDb: Math.max(0, over),
        assetId: r.assetId, offsetMs: take.offsetMs, lengthMs: take.lengthMs, speed: take.speed, gainDb: gain, volumePoints: env,
        why: level.levelAuto === 'limited' ? (gain <= LEVEL_MIN_DB + 0.05 ? 'cut' : 'boost') : 'clip',
      });
    }
    const was = Number(r.gainDb);
    if (Math.abs(level.gainDb - was) < 0.05) { plan.unchanged++; continue; }
    plan.changes.push({ clipId: r.clipId, cueId: r.cueId, laneId: r.laneId, gainDb: level.gainDb, levelAuto: level.levelAuto, was });
  }
  return plan;
}

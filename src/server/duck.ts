import { and, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { clip, cue, lane, scene } from '../db/schema.js';
import { DUCK_DEFAULTS, DUCK_LIMITS, duckEnvelope, type DuckSettings } from '../shared/duck.js';
import { HttpError, badRequest } from './http.js';

export interface DuckResult { takes: number; points: number; cleared: number }

/** Reads the duck settings of a request body: each value within its limits, the defaults for what is missing. */
export function parseDuckSettings(v: unknown): DuckSettings {
  const out: DuckSettings = { ...DUCK_DEFAULTS };
  if (v === undefined || v === null) return out;
  if (typeof v !== 'object') throw badRequest('invalid_settings');
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(DUCK_LIMITS) as (keyof DuckSettings)[]) {
    if (!(k in o)) continue;
    const x = o[k], [lo, hi] = DUCK_LIMITS[k];
    if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) throw badRequest(`invalid_${k}`);
    out[k] = x;
  }
  return out;
}

/**
 * Automate Compression (ducking): writes into the level envelope of every take the lane plays (its chosen takes, in every scene of the segment)
 * the reduction that makes room for the cues of the listening lanes in the same scene. Replaces the envelope the takes had; a take that needs no
 * reduction gets none.
 */
export async function duckLane(tx: Tx, laneId: string, listenLaneIds: string[], settings: DuckSettings): Promise<DuckResult> {
  const target = (await tx.select({ segmentId: lane.segmentId }).from(lane).where(eq(lane.id, laneId)).limit(1))[0];
  if (!target) throw new HttpError(404, 'not_found');
  const listen = listenLaneIds.filter((id) => id !== laneId);
  if (listen.length === 0) throw badRequest('invalid_listenLaneIds');
  const ok = await tx.select({ id: lane.id }).from(lane).where(and(eq(lane.segmentId, target.segmentId), inArray(lane.id, listen)));
  if (ok.length !== new Set(listen).size) throw badRequest('invalid_listenLaneIds');
  const rows = await tx
    .select({ id: cue.id, laneId: cue.laneId, sceneId: cue.sceneId, startMs: cue.startMs, lengthMs: cue.lengthMs, muted: cue.muted, clipId: cue.clipId })
    .from(cue)
    .innerJoin(scene, eq(scene.id, cue.sceneId))
    .where(and(eq(scene.segmentId, target.segmentId), inArray(cue.laneId, [laneId, ...listen])));
  const res: DuckResult = { takes: 0, points: 0, cleared: 0 };
  for (const t of rows) {
    if (t.laneId !== laneId || !t.clipId) continue;
    const regions: [number, number][] = rows
      .filter((o) => o.laneId !== laneId && o.sceneId === t.sceneId && o.clipId && !o.muted)
      .map((o) => [o.startMs - t.startMs, o.startMs - t.startMs + o.lengthMs]);
    const env = duckEnvelope(regions, t.lengthMs, settings);
    await tx.update(clip).set({ volumePoints: env }).where(eq(clip.id, t.clipId));
    if (env) { res.takes++; res.points += env.length; } else res.cleared++;
  }
  return res;
}

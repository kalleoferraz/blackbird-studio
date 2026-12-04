// Where the sum of a scene's lanes reaches the red zone of the master meter (-1 dBFS and above): the scene is mixed down offline, as it plays (each heard
// cue's take with its level, fades, automation, speed and pitch, the same mix as the scene's audio export), and the loudest sample of every 100 ms of
// the mix is read, so the regions are what the meter shows. The same pass reads each lane on its own (its loudest sample and its energy per 100 ms),
// which the compression of a region needs.
import { renderScene } from './sceneExport.ts';
import type { Cue, Scene } from './types.ts';

export interface ClipRegion { startMs: number; endMs: number }
export const BIN_MS = 100;
/** Where the master meter turns red: -1 dBFS, as an amplitude. */
export const RED = Math.pow(10, -1 / 20);
/** The most lanes read on their own (the offline mix has a pair of channels for each, and a browser allows 32 channels). */
const MAX_LANES = 16;

export interface LaneBins { peak: Float32Array; meanSquare: Float32Array }
export interface MixAnalysis {
  regions: ClipRegion[];
  /** The loudest sample of the mix in each 100 ms. */
  mix: Float32Array;
  /** Each lane on its own (only the lanes with a heard take in the scene). */
  lanes: Map<string, LaneBins>;
}

export const toDb = (a: number) => (a > 1e-6 ? 20 * Math.log10(a) : -Infinity);

export async function measureMix(scene: Scene, cues: readonly Cue[], limit = RED): Promise<MixAnalysis> {
  const laneIds = [...new Set(cues.filter((c) => c.clipId && !c.muted).map((c) => c.laneId))].slice(0, MAX_LANES);
  const empty: MixAnalysis = { regions: [], mix: new Float32Array(0), lanes: new Map() };
  if (laneIds.length === 0) return empty;
  const index = new Map(laneIds.map((id, i) => [id, i]));
  const audio = await renderScene({ ...scene, cues: cues.filter((c) => index.has(c.laneId)) }, { of: (c) => index.get(c.laneId) ?? -1, count: laneIds.length });
  const bin = Math.round((BIN_MS / 1000) * audio.sampleRate), bins = Math.ceil(audio.length / bin);
  const chans = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  const mix = new Float32Array(bins);
  const lanes = new Map<string, LaneBins>(laneIds.map((id) => [id, { peak: new Float32Array(bins), meanSquare: new Float32Array(bins) }]));
  const laneList = laneIds.map((id) => lanes.get(id)!);
  for (let k = 0; k < bins; k++) {
    const from = k * bin, to = Math.min(audio.length, from + bin);
    let peak = 0;
    for (let i = from; i < to; i++) {
      let l = 0, r = 0;
      for (let g = 0; g < laneList.length; g++) {
        const a = chans[2 * g]![i]!, b = chans[2 * g + 1]![i]!;
        l += a; r += b;
        const m = Math.max(Math.abs(a), Math.abs(b)), lane = laneList[g]!;
        if (m > lane.peak[k]!) lane.peak[k] = m;
        lane.meanSquare[k]! += (a * a + b * b) / 2;
      }
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
    }
    mix[k] = peak;
    for (const lane of laneList) lane.meanSquare[k]! /= Math.max(1, to - from);
  }
  const regions: ClipRegion[] = [];
  mix.forEach((p, k) => {
    if (p < limit) return;
    const last = regions[regions.length - 1];
    if (last && last.endMs >= k * BIN_MS) last.endMs = (k + 1) * BIN_MS;
    else regions.push({ startMs: k * BIN_MS, endMs: (k + 1) * BIN_MS });
  });
  return { regions, mix, lanes };
}

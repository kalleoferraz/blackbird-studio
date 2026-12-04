// Where the sum of a scene's lanes reaches the red zone of the master meter (-1 dBFS and above): the scene is mixed down offline, as it plays (each heard
// cue's take with its level, fades, automation, speed and pitch, the same mix as the scene's audio export), and the loudest sample of every 100 ms of
// the mix is read, so the regions are what the meter shows.
import { renderScene } from './sceneExport.ts';
import type { Cue, Scene } from './types.ts';

export interface ClipRegion { startMs: number; endMs: number }

/** Where the master meter turns red: -1 dBFS, as an amplitude. */
export const RED = Math.pow(10, -1 / 20);
const BIN_MS = 100;

/** The stretches of the scene (ms) where the mix reaches `limit`, slices of 100 ms joined where they touch. */
export async function mixRegions(scene: Scene, cues: readonly Cue[], limit = RED): Promise<ClipRegion[]> {
  if (!cues.some((c) => c.clipId && !c.muted)) return [];
  const mix = await renderScene({ ...scene, cues: [...cues] });
  const bin = Math.round((BIN_MS / 1000) * mix.sampleRate);
  const chans = Array.from({ length: mix.numberOfChannels }, (_, i) => mix.getChannelData(i));
  const out: ClipRegion[] = [];
  for (let k = 0; k * bin < mix.length; k++) {
    let peak = 0;
    for (const d of chans) for (let i = k * bin, e = Math.min(d.length, (k + 1) * bin); i < e; i++) { const v = Math.abs(d[i]!); if (v > peak) peak = v; }
    if (peak < limit) continue;
    const last = out[out.length - 1];
    if (last && last.endMs >= k * BIN_MS) last.endMs = (k + 1) * BIN_MS;
    else out.push({ startMs: k * BIN_MS, endMs: (k + 1) * BIN_MS });
  }
  return out;
}


// Plays the audio of the cues while the script plays: each cue's chosen clip starts with the cue and stops with it.
// The clock (PlaybackStore) is the master; this only follows it, correcting the audio when the playhead jumps.
import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import processorUrl from '@soundtouchjs/audio-worklet/processor?url';
import { assetUrl } from './api.ts';
import { envelopeGain, envelopeValue, sourceAt } from '../../src/shared/audio-settings.ts';
import { nextShown, posKey, type NavClip, type NavCue, type NavScene } from './nav.ts';
import type { PlaybackStore } from './playback.ts';
import { MasterMeter } from './master-meter.ts';

const STEP_MS = 30;
const DRIFT_S = 0.4; // the audio is moved only when it is this far from where the clock says it should be
const WARM_MS = 3000; // cues starting within this time are loaded in advance

const urlOf = (c: NavClip) => assetUrl(c.assetId, c.light);

/** An element routed through Web Audio: for a gain above 1 (an element's own volume stops at 1) and, with `node`, for a pitch: the element plays at the speed (its own pitch correction off), the shifter sets the pitch. */
interface Routed { src: MediaElementAudioSourceNode; node?: SoundTouchNode; gain: GainNode }
type Live = { el: HTMLAudioElement; url: string; routed?: Routed };

export class AudioPlayer {
  private live = new Map<string, Live>();
  private ctx: AudioContext | null = null;
  private master: MasterMeter | null = null;
  private shifter: 'none' | 'loading' | 'ready' | 'failed' = 'none';
  private warm = new Map<string, { el: HTMLAudioElement; url: string }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stamp = { key: -1, ms: 0, at: 0, scene: -1 };
  private wasPlaying = false;
  private unsub: () => void;

  constructor(private store: PlaybackStore) {
    this.unsub = store.subscribe(() => this.onStore());
    // The script may open already positioned on a cue (the one last selected): load its audio, and the next
    // cue's, right away, rather than waiting for the first store change.
    this.onStore();
  }

  private onStore() {
    const pos = this.store.pos;
    if (pos) {
      const key = posKey(pos);
      // A new position, or the clock has just started: time is measured from here.
      if (key !== this.stamp.key || (this.store.playing && !this.wasPlaying)) this.stamp = { key, ms: pos.ms, at: performance.now(), scene: pos.scene };
    }
    const starting = this.store.playing && !this.wasPlaying;
    this.wasPlaying = this.store.playing;
    if (starting) this.prime();
    else if (!this.store.playing) this.warmAround();
    if (this.store.playing && !this.timer) this.timer = setInterval(() => this.step(), STEP_MS);
    if (!this.store.playing && this.timer) { clearInterval(this.timer); this.timer = null; this.silence(); }
  }

  /** The cues under the playhead (t from 0 to their length) and those starting within WARM_MS, at the clock's position. */
  private around(): { c: NavCue; clip: NavClip; t: number }[] {
    const d = this.store.current(), pos = this.store.pos;
    const scene = d && pos ? d.scenes[pos.scene] : undefined;
    if (!pos || !scene) return [];
    return scene.cues.flatMap((c) => {
      const clip = c.clip;
      if (!clip || c.muted || this.store.recPhase(c.id)) return [];
      const t = pos.ms - c.startMs;
      return t >= -WARM_MS && t < Math.min(c.lengthMs, clip.lengthMs) ? [{ c, clip, t }] : [];
    });
  }
  /** While paused: the files of the cues around the playhead are loaded, so playing starts at once. */
  private warmAround() {
    for (const { c, clip } of this.around()) this.preload(c.id, clip);
    // The cue right after the one at (or nearest) the playhead, so stepping or starting playback from here is instant too.
    const d = this.store.current(), pos = this.store.pos;
    const scene = d && pos ? d.scenes[pos.scene] : undefined;
    if (!d || !pos || !scene) return;
    const here = scene.cues.find((c) => pos.ms - c.startMs >= 0 && pos.ms - c.startMs < c.lengthMs) ?? scene.cues[0];
    if (here) {
      const n = this.nextCue(d.scenes, pos.scene, here);
      if (n && n.clip) this.preload(n.c.id, n.clip);
    }
  }
  /** The cue that starts right after `after` (same scene, else the first of the next scene that is not hidden), or null past the last one. */
  private nextCue(scenes: NavScene[], sceneIndex: number, after: NavCue): { c: NavCue; clip: NavClip | null | undefined } | null {
    const scene = scenes[sceneIndex];
    if (scene) {
      let best: NavCue | null = null;
      for (const c of scene.cues) if (c.startMs > after.startMs && (!best || c.startMs < best.startMs)) best = c;
      if (best) return { c: best, clip: best.clip };
    }
    const next = scenes[nextShown(scenes, sceneIndex)];
    if (!next?.cues.length) return null;
    let first = next.cues[0]!;
    for (const c of next.cues) if (c.startMs < first.startMs) first = c;
    return { c: first, clip: first.clip };
  }
  /**
   * Playing starts: the cues already under the playhead get their elements, at the right place, and the clock waits
   * (at most 3 s) until they can play. Before, the first moments of the first cue were lost while its file loaded.
   */
  private prime() {
    const waits: Promise<void>[] = [];
    for (const { c, clip, t } of this.around()) {
      if (t < 0 || this.live.has(c.id)) continue;
      const warmed = this.warm.get(c.id);
      this.warm.delete(c.id);
      const l: Live = warmed && warmed.url === urlOf(clip) ? warmed : { el: new Audio(urlOf(clip)), url: urlOf(clip) };
      l.el.preload = 'auto';
      l.el.currentTime = (clip.offsetMs + sourceAt(clip.speed, clip.speedPoints, t)) / 1000;
      this.live.set(c.id, l);
      if (l.el.readyState < 3) waits.push(new Promise((res) => { const done = () => res(); l.el.addEventListener('canplay', done, { once: true }); l.el.addEventListener('error', done, { once: true }); }));
    }
    if (waits.length) this.store.holdFor(Promise.race([Promise.all(waits), new Promise((res) => setTimeout(res, 3000))]));
  }
  /** Holds the clock until the elements can play (or 3 s have passed). */
  private holdUntilReady(els: HTMLAudioElement[]) {
    const waits = els.map((el) => new Promise<void>((res) => { const done = () => res(); el.addEventListener('canplay', done, { once: true }); el.addEventListener('error', done, { once: true }); }));
    this.store.holdFor(Promise.race([Promise.all(waits), new Promise((res) => setTimeout(res, 3000))]));
  }

  private silence() {
    for (const l of this.live.values()) this.release(l);
    this.live.clear();
  }

  private release(l: Live) {
    l.el.pause();
    if (l.routed) { l.routed.src.disconnect(); l.routed.node?.disconnect(); l.routed.gain.disconnect(); }
  }

  private ensureCtx(): AudioContext | null {
    if (!this.ctx) {
      try { this.ctx = new AudioContext(); this.master = new MasterMeter(this.ctx); this.store.meter = this.master; } catch { this.ctx = null; return null; }
    }
    return this.ctx;
  }

  /** The pitch shifter's processor is loaded once, the first time a take has a pitch; until it is ready the take plays at its own pitch. */
  private prepareShifter() {
    if (this.shifter !== 'none') return;
    const ctx = this.ensureCtx();
    if (!ctx) { this.shifter = 'failed'; return; }
    this.shifter = 'loading';
    SoundTouchNode.register(ctx, processorUrl).then(() => { this.shifter = 'ready'; }, () => { this.shifter = 'failed'; });
  }

  private route(l: Live) {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const src = ctx.createMediaElementSource(l.el), gain = ctx.createGain();
    src.connect(gain); gain.connect(this.master ? this.master.input : ctx.destination);
    l.routed = { src, gain };
  }

  /** Puts the pitch shifter between the source and the gain of a routed element. */
  private shift(l: Live) {
    const r = l.routed!, ctx = this.ctx!;
    const node = new SoundTouchNode({ context: ctx });
    r.src.disconnect(); r.src.connect(node); node.connect(r.gain);
    r.node = node;
  }

  private step() {
    const { store } = this;
    const d = store.current(), pos = store.pos;
    const scene = d && pos ? d.scenes[pos.scene] : undefined;
    if (!d || !pos || !scene) { this.silence(); return; }
    // The clock moves in 100 ms steps; between them the time is estimated, so a cue starts close to its exact moment.
    const now = this.stamp.scene === pos.scene ? this.stamp.ms + Math.min(performance.now() - this.stamp.at, 150) : pos.ms;
    const active = new Set<string>();
    const upcoming = new Set<string>();
    for (const c of scene.cues) {
      const clip = c.clip;
      if (!clip || c.muted || store.recPhase(c.id)) continue; // a cue being recorded must not play its old takes into the microphone
      const t = now - c.startMs;
      const len = Math.min(c.lengthMs, clip.lengthMs);
      if (t < 0) { if (-t <= WARM_MS) { upcoming.add(c.id); this.preload(c.id, clip); } continue; }
      if (t >= len) continue;
      active.add(c.id);
      // The next cue is preloaded as soon as this one is sounding, whatever the gap to it (not just within WARM_MS).
      const n = this.nextCue(d.scenes, pos.scene, c);
      if (n && n.clip) { upcoming.add(n.c.id); this.preload(n.c.id, n.clip); }
      const want = (clip.offsetMs + sourceAt(clip.speed, clip.speedPoints, t)) / 1000; // a faster take uses more of the file in the same time
      let l = this.live.get(c.id);
      if (l && l.url !== urlOf(clip)) { this.release(l); this.live.delete(c.id); l = undefined; }
      if (!l) {
        const warmed = this.warm.get(c.id);
        this.warm.delete(c.id);
        l = warmed && warmed.url === urlOf(clip) ? warmed : { el: new Audio(urlOf(clip)), url: urlOf(clip) };
        l.el.currentTime = want;
        this.live.set(c.id, l);
        void l.el.play().catch(() => undefined);
        // A cue whose file cannot play yet holds the clock (at most 3 s) rather than play silence or stutter.
        if (l.el.readyState < 3) this.holdUntilReady([l.el]);
      } else {
        if (Math.abs(l.el.currentTime - want) > DRIFT_S) l.el.currentTime = want;
        if (l.el.paused && !l.el.ended) void l.el.play().catch(() => undefined);
      }
      // Speed (the pitch kept by the browser), pitch (through the shifter) and the volume: the level, the fades and the envelope.
      const rate = clip.speed * envelopeValue(clip.speedPoints, t, 'speed');
      const cents = clip.pitchCents + envelopeValue(clip.pitchPoints, t, 'pitch');
      const pitched = clip.pitchCents !== 0 || !!clip.pitchPoints?.length;
      if (pitched) this.prepareShifter();
      if (!l.routed) this.route(l); // every take goes through Web Audio, so the output meter sees the whole mix (and a level above 0 dB works)
      if (pitched && this.shifter === 'ready') { if (!l.routed) this.route(l); if (l.routed && !l.routed.node) this.shift(l); }
      if (Math.abs(l.el.playbackRate - rate) > 0.001) l.el.playbackRate = rate;
      l.el.preservesPitch = !l.routed?.node;
      const fadeIn = clip.fadeInMs > 0 ? Math.min(1, t / clip.fadeInMs) : 1;
      const fadeOut = clip.fadeOutMs > 0 ? Math.min(1, (len - t) / clip.fadeOutMs) : 1;
      const volume = Math.max(0, 10 ** (clip.gainDb / 20) * fadeIn * fadeOut * envelopeGain(clip.volumePoints, t));
      if (l.routed) {
        if (l.routed.node) { l.routed.node.playbackRate.value = rate; l.routed.node.pitch.value = 2 ** (cents / 1200); }
        l.routed.gain.gain.value = volume;
      } else l.el.volume = Math.min(1, volume);
    }
    // The first cues of the next scene are loaded before the playhead gets there.
    const next = d.scenes[nextShown(d.scenes, pos.scene)];
    const left = scene.lengthMs - now;
    if (next && left <= WARM_MS) {
      for (const c of next.cues) {
        if (!c.clip || c.muted || c.startMs > WARM_MS - left) continue;
        upcoming.add(c.id); this.preload(c.id, c.clip);
      }
    }
    for (const [id, l] of this.live) if (!active.has(id)) { this.release(l); this.live.delete(id); }
    for (const id of this.warm.keys()) if (!upcoming.has(id)) this.warm.delete(id);
  }

  private preload(id: string, clip: NavClip) {
    const url = urlOf(clip);
    if (this.warm.get(id)?.url === url) return;
    const el = new Audio(url);
    el.preload = 'auto';
    this.warm.set(id, { el, url });
  }

  dispose() {
    this.unsub();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.silence();
    this.warm.clear();
    this.store.meter = null;
    void this.ctx?.close().catch(() => undefined);
  }
}

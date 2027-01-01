// One playhead for each script view. Only one of them plays at a time; the others keep their place.
import { AudioPlayer } from './audio-playback.ts';
import { PlaybackStore } from './playback.ts';
import type { Pos } from './nav.ts';

export interface PlaybackHooks {
  /** A playhead changed. */
  changed: (id: string, store: PlaybackStore) => void;
  /** It stopped playing. */
  stopped: (id: string, store: PlaybackStore) => void;
}

export class Playbacks {
  private all = new Map<string, { store: PlaybackStore; player: AudioPlayer }>();
  private order: [ids: string[], others: string[][], whole: boolean] | null = null;
  private hold = false;
  hooks: PlaybackHooks = { changed: () => undefined, stopped: () => undefined };

  /** The playhead of a view, made on first use at `start`. */
  get(id: string, start?: Pos): PlaybackStore {
    const found = this.all.get(id);
    if (found) return found.store;
    const store = new PlaybackStore();
    store.holdScene = this.hold;
    if (start) store.seek(start);
    if (this.order) store.setOrder(...this.order);
    this.all.set(id, { store, player: new AudioPlayer(store) });
    let was = false;
    store.subscribe(() => {
      const now = store.playing;
      const started = now && !was, ended = !now && was;
      was = now;
      if (started) this.pauseAll(store);
      if (ended) this.hooks.stopped(id, store);
      this.hooks.changed(id, store);
    });
    return store;
  }
  forEach(fn: (store: PlaybackStore, id: string) => void) { for (const [id, p] of this.all) fn(p.store, id); }
  pauseAll(except?: PlaybackStore) { this.forEach((s) => { if (s !== except) s.pause(); }); }
  setOrder(ids: string[], others: string[][] = [], whole = true) {
    if (!ids.length) return;
    this.order = [ids, others, whole];
    this.forEach((s) => s.setOrder(ids, others, whole));
  }
  setHoldScene(on: boolean) { this.hold = on; this.forEach((s) => { s.holdScene = on; }); }
  /** Lets go of the playheads of closed views. */
  keep(ids: Set<string>) { for (const [id, p] of this.all) if (!ids.has(id)) { p.player.dispose(); p.store.dispose(); this.all.delete(id); } }
  dispose() { this.keep(new Set()); }
}

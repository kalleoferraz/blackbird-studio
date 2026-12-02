// Plays one take from the info panel of a cue's audio menu (2026-12-02): only the piece the take uses, nothing after it.
// One at a time; the last one played stays marked until another is played.
import { useSyncExternalStore } from 'react';

/** `fromMs`/`toMs`: the piece of the file the take uses. */
export interface TakeSound { id: string; url: string; fromMs: number; toMs: number }

class TakePlayer {
  /** The take played last (marked yolk), and whether it is sounding now. */
  current: string | null = null;
  playing = false;
  private piece: TakeSound | null = null;
  private audio: HTMLAudioElement | null = null;
  private version = 0;
  private subs = new Set<() => void>();
  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  getVersion = () => this.version;
  private emit() { this.version++; for (const f of this.subs) f(); }

  private el(): HTMLAudioElement {
    if (this.audio) return this.audio;
    const a = new Audio();
    a.addEventListener('play', () => { this.playing = true; this.emit(); });
    a.addEventListener('pause', () => { this.playing = false; this.emit(); });
    a.addEventListener('ended', () => { this.playing = false; this.emit(); });
    a.addEventListener('timeupdate', () => { if (this.piece && a.currentTime * 1000 >= this.piece.toMs) a.pause(); });
    return (this.audio = a);
  }
  private load(t: TakeSound) {
    const a = this.el();
    a.pause();
    this.current = t.id; this.piece = t;
    a.src = t.url;
    a.currentTime = t.fromMs / 1000;
  }
  /** Where the take's head is, from 0 to 1 of its piece (0 for a take not loaded). */
  at(id: string): number {
    const a = this.audio, p = this.piece;
    if (!a || !p || this.current !== id) return 0;
    return Math.min(1, Math.max(0, (a.currentTime * 1000 - p.fromMs) / Math.max(1, p.toMs - p.fromMs)));
  }
  /** Plays a take, pauses the one playing, or goes on with the one paused (from the start once it reached the end). */
  toggle(t: TakeSound) {
    const a = this.el();
    if (this.current !== t.id) this.load(t);
    else if (!a.paused) { a.pause(); return; }
    else if (a.ended || a.currentTime * 1000 >= t.toMs - 30) a.currentTime = t.fromMs / 1000;
    void a.play().catch(() => undefined);
    this.emit();
  }
  /** Pauses a take if it is the one playing (its info panel closed). */
  stop(id: string) { if (this.current === id) this.audio?.pause(); }
  /** Puts the take's head at `frac` (0..1) of its piece; a playing take goes on from there. */
  seek(t: TakeSound, frac: number) {
    const a = this.el();
    if (this.current !== t.id) this.load(t);
    a.currentTime = (t.fromMs + frac * (t.toMs - t.fromMs)) / 1000;
    this.emit();
  }
}
export const takePlayer = new TakePlayer();

/** 'off', 'chosen' (played last, now still) or 'playing', for one take. */
export function useTakeState(id: string): 'off' | 'chosen' | 'playing' {
  useSyncExternalStore(takePlayer.subscribe, takePlayer.getVersion);
  return takePlayer.current !== id ? 'off' : takePlayer.playing ? 'playing' : 'chosen';
}

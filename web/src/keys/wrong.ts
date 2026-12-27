/** Two short low notes: the key had nowhere to go. */
let ctx: AudioContext | null = null;
export function wrongSound(): void {
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    for (const [at, hz] of [[0, 196], [0.09, 147]] as const) {
      const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle'; o.frequency.value = hz;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.12, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.1);
    }
  } catch { /* no sound output */ }
}

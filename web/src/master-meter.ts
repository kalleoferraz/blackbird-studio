// The master level meter: the sum of everything the player plays, measured before it reaches the speakers.
// Every playing take is routed through Web Audio into `input`; two analysers (left, right) read the peaks.

export class MasterMeter {
  /** Everything the player plays goes in here (a mono source is spread over both channels). */
  readonly input: GainNode;
  private an: AnalyserNode[] = [];
  private buf: Float32Array<ArrayBuffer>[] = [];

  constructor(ctx: AudioContext) {
    this.input = ctx.createGain();
    this.input.channelCount = 2; this.input.channelCountMode = 'explicit'; this.input.channelInterpretation = 'speakers';
    const split = ctx.createChannelSplitter(2);
    this.input.connect(ctx.destination);
    this.input.connect(split);
    for (let c = 0; c < 2; c++) {
      const a = ctx.createAnalyser();
      a.fftSize = 2048; // about 43 ms: longer than a frame, so no peak falls between two readings
      split.connect(a, c);
      this.an.push(a); this.buf.push(new Float32Array(a.fftSize));
    }
  }

  /** The highest sample (0 to 1, above 1 where the sum clips) of each channel over the last ~43 ms. */
  peaks(): [number, number] {
    const out: [number, number] = [0, 0];
    this.an.forEach((a, c) => {
      const b = this.buf[c]!; a.getFloatTimeDomainData(b);
      let m = 0;
      for (let i = 0; i < b.length; i++) { const v = Math.abs(b[i]!); if (v > m) m = v; }
      out[c] = m;
    });
    return out;
  }
}

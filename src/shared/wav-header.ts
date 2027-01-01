// The header of a WAV file whose length is known before its samples are, so the file can be written from start to end.

/** The most a plain WAV file can hold: its sizes are 32-bit numbers. A longer one is written as RF64 (EBU Tech 3306), which audio programs read as WAV. */
const MAX_RIFF = 0xffffffff;

/** The header of a PCM file of `frames` sample frames. */
export function wavHeader(frames: number, channels: number, sampleRate: number, bytesPerSample: number): Uint8Array<ArrayBuffer> {
  const block = channels * bytesPerSample, data = frames * block;
  const big = 36 + data > MAX_RIFF;
  const out = new Uint8Array(big ? 80 : 44), v = new DataView(out.buffer);
  let o = 0;
  const tag = (s: string) => { for (const c of s) v.setUint8(o++, c.charCodeAt(0)); };
  const u16 = (n: number) => { v.setUint16(o, n, true); o += 2; };
  const u32 = (n: number) => { v.setUint32(o, n, true); o += 4; };
  const u64 = (n: number) => { v.setBigUint64(o, BigInt(n), true); o += 8; };
  tag(big ? 'RF64' : 'RIFF'); u32(big ? MAX_RIFF : 36 + data); tag('WAVE');
  if (big) { tag('ds64'); u32(28); u64(72 + data); u64(data); u64(frames); u32(0); }
  tag('fmt '); u32(16); u16(1); u16(channels); u32(sampleRate); u32(sampleRate * block); u16(block); u16(bytesPerSample * 8);
  tag('data'); u32(big ? MAX_RIFF : data);
  return out;
}

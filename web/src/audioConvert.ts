// Audio the server cannot store as it is (OGG, M4A, FLAC, AAC, Opus, AIFF…) is decoded by the browser and uploaded as a WAV
// master (the server derives the MP3 copy), or as an MP3 when the WAV would be larger than the server accepts.
import { tr } from './i18n.ts';
import { createMp3Encoder } from 'wasm-media-encoders';

const STORED = /\.(wav|mp3)$/i;
const CONVERT = /\.(ogg|oga|opus|m4a|mp4a|aac|flac|aif|aiff|caf|webm|wma|3gp|amr)$/i;
const RATE = 48000;
const MAX_BYTES = 99 * 1024 * 1024; // the server takes 100 MiB
const MP3_KBPS = 192;
const BLOCK = RATE;

/** True for an audio file that has to be converted before it is uploaded. */
export function needsConversion(f: File): boolean {
  if (STORED.test(f.name)) return false;
  return CONVERT.test(f.name) || (f.type.startsWith('audio/') && f.type !== 'audio/wav' && f.type !== 'audio/x-wav' && f.type !== 'audio/mpeg');
}

const baseName = (name: string) => name.replace(/\.[^./\\]+$/, '') || 'audio';

/** True for a file larger than the server accepts. */
export const tooLarge = (f: File): boolean => f.size > MAX_BYTES;

/**
 * The file as it can be uploaded: WAV and MP3 (and anything that is not audio) unchanged, other audio converted.
 * With `shrink`, a WAV or MP3 larger than the server accepts is converted too.
 */
export async function asUploadable(f: File, { shrink = false } = {}): Promise<File> {
  if (!needsConversion(f) && !(shrink && tooLarge(f))) return f;
  let audio: AudioBuffer;
  try {
    const ctx = new OfflineAudioContext(1, 1, RATE); // decodes to 48 kHz, keeping the file's channels
    audio = await ctx.decodeAudioData(await f.arrayBuffer());
  } catch {
    throw new Error(tr('This browser cannot read that audio format. Convert it to WAV or MP3 first.'));
  }
  if (audio.length === 0) throw new Error(tr('The file has no sound.'));
  const ch = Math.min(2, audio.numberOfChannels);
  if (44 + audio.length * ch * 2 <= MAX_BYTES) return new File([wav16(audio, ch)], baseName(f.name) + '.wav', { type: 'audio/wav' });
  return new File([await mp3(audio, ch)], baseName(f.name) + '.mp3', { type: 'audio/mpeg' });
}

/** A 16-bit PCM WAV (the source was lossy or 16-bit; more bits would only make it larger). */
function wav16(audio: AudioBuffer, ch: number): Blob {
  const n = audio.length, data = n * ch * 2, buf = new ArrayBuffer(44 + data), v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, audio.sampleRate, true); v.setUint32(28, audio.sampleRate * ch * 2, true);
  v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, data, true);
  const chans = Array.from({ length: ch }, (_, i) => audio.getChannelData(i));
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (const c of chans) {
      const x = Math.max(-1, Math.min(1, c[i]!));
      v.setInt16(o, Math.round(x < 0 ? x * 0x8000 : x * 0x7fff), true);
      o += 2;
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}

async function mp3(audio: AudioBuffer, ch: number): Promise<Blob> {
  const enc = await createMp3Encoder();
  enc.configure({ sampleRate: audio.sampleRate as 48000, channels: ch as 1 | 2, bitrate: MP3_KBPS });
  const chans = Array.from({ length: ch }, (_, i) => audio.getChannelData(i));
  const parts: Uint8Array[] = [];
  const keep = (chunk: Uint8Array) => { if (chunk.length) parts.push(chunk.slice()); }; // the encoder reuses its buffer
  for (let s = 0; s < audio.length; s += BLOCK) {
    keep(enc.encode(chans.map((c) => c.subarray(s, s + BLOCK))));
    await new Promise((res) => setTimeout(res, 0)); // keeps the page responsive
  }
  keep(enc.finalize());
  return new Blob(parts as BlobPart[], { type: 'audio/mpeg' });
}

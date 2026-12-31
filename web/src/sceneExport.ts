// A scene's export: its text as Markdown, or its audio mixed down (as it plays) to a WAV or an MP3 file the user saves.
import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import processorUrl from '@soundtouchjs/audio-worklet/processor?url';
import { createMp3Encoder } from 'wasm-media-encoders';
import { assetUrl } from './api.ts';
import { envelopeGain, envelopeValue } from '../../src/shared/audio-settings.ts';
import { safeFileName, sceneMarkdownLines } from '../../src/shared/script-markdown.ts';
import type { Character, Cue, Lane, NoteItem, Scene } from './types.ts';
import { heardCues } from './nav.ts';

export type ExportFormat = 'md' | 'wav' | 'mp3';
/** How far an audio export is: what it does now, and the share of the whole, 0 to 1. */
export interface ExportStep { label: string; done: number }
/** Where each part of an export ends in the whole. */
const LOADED = 0.3, MIXED = 0.85;
/** Lets the page draw. */
const breathe = () => new Promise((res) => setTimeout(res, 0));

const RATE = 48000;
const STEP_S = 0.01; // the level, speed and pitch follow their envelopes in steps this long
const MP3_KBPS = 192;
const BLOCK = RATE; // frames given to the MP3 encoder at a time

/** Where the scene is in the story: its chapter's index (`01`, or `03B` for an appendix) and its segment's number. */
export interface ScenePlace { projectTitle: string; chapterIndex: string; chapterTitle: string; segment: number; segmentTitle: string }

/** The file's name: `Ch01Sg02Sc3 - Title.ext`, the title without characters a file system refuses. */
function fileName(scene: Scene, index: number, place: ScenePlace, ext: string) {
  const title = scene.label?.trim() ? safeFileName(scene.label) : '';
  return `Ch${place.chapterIndex}Sg${String(place.segment).padStart(2, '0')}Sc${index + 1}${title ? ' - ' + title : ''}.${ext}`;
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The scene as the snapshot writes it (same standard), under a header naming the project, chapter and segment, with the scene as the title. */
export function sceneMarkdown(scene: Scene, index: number, place: ScenePlace, characters: Character[], refsOf?: (cueId: string) => { key: string; href?: string | null }[]): string {
  const speaker = (id: string) => { const c = characters.find((x) => x.id === id); return c && !c.isNarrator ? c.name : undefined; };
  const cues = scene.cues.map((c) => ({ id: c.id, type: c.type, lyrics: c.lyrics, startMs: c.startMs, text: c.text, characterId: c.characterId, refs: refsOf?.(c.id) }));
  const segment = `${String(place.segment).padStart(2, '0')} · ${place.segmentTitle}`;
  return [`**${place.projectTitle}**`, '', `__${place.chapterIndex} · ${place.chapterTitle} > ${segment}__`, '', '--------------',
    ...sceneMarkdownLines(scene.label?.trim() || `Scene ${index + 1}`, 1, cues, speaker)].join('\n') + '\n';
}

/** Mixes the scene down as it plays: each unmuted cue's chosen take, with its level, fades, envelopes, speed and pitch. */
export async function renderScene(scene: Scene, groups?: { of: (c: Cue) => number; count: number }, onStep?: (s: ExportStep) => void): Promise<AudioBuffer> {
  const frames = Math.max(1, Math.ceil((scene.lengthMs / 1000) * RATE));
  // With `groups` the result has a stereo pair of channels for each group (the lane of each cue, say) instead of the mix: [group 0 left, group 0 right, group 1 left, ...].
  const ctx = new OfflineAudioContext({ numberOfChannels: 2 * (groups?.count ?? 1), length: frames, sampleRate: RATE });
  const buses: AudioNode[] = [];
  if (groups) {
    const merger = ctx.createChannelMerger(2 * groups.count);
    merger.connect(ctx.destination);
    for (let g = 0; g < groups.count; g++) {
      const bus = ctx.createGain(), split = ctx.createChannelSplitter(2);
      bus.channelCount = 2; bus.channelCountMode = 'explicit'; bus.channelInterpretation = 'speakers';
      bus.connect(split); split.connect(merger, 0, 2 * g); split.connect(merger, 1, 2 * g + 1);
      buses.push(bus);
    }
  }
  const files = new Map<string, Promise<AudioBuffer>>();
  const load = (url: string) => {
    let p = files.get(url);
    if (!p) {
      p = fetch(url, { credentials: 'same-origin' }).then((r) => {
        if (!r.ok) throw new Error(`An audio file could not be loaded (${r.status}).`);
        return r.arrayBuffer();
      }).then((b) => ctx.decodeAudioData(b));
      files.set(url, p);
    }
    return p;
  };
  let shifter: Promise<void> | null = null, loaded = 0;
  const takes = scene.cues.flatMap((c) => {
    const clip = c.clips.find((k) => k.id === c.clipId);
    return clip && !c.muted && !clip.fileMissing ? [{ c, clip }] : [];
  });
  await Promise.all(takes.map(async ({ c, clip }) => {
    const buffer = await load(assetUrl(clip.assetId, clip.light));
    onStep?.({ label: 'Loading the audio', done: (LOADED * ++loaded) / takes.length });
    const lenS = Math.min(c.lengthMs, clip.lengthMs) / 1000, when = c.startMs / 1000;
    if (lenS <= 0 || when >= frames / RATE) return;
    const src = ctx.createBufferSource(), gain = ctx.createGain();
    src.buffer = buffer;
    const changed = clip.speed !== 1 || !!clip.speedPoints?.length || clip.pitchCents !== 0 || !!clip.pitchPoints?.length;
    let node: SoundTouchNode | null = null;
    if (changed) {
      // As in playback: the source plays at the speed, the shifter puts the pitch back (and sets the take's own pitch).
      shifter ??= SoundTouchNode.register(ctx, processorUrl);
      await shifter;
      node = new SoundTouchNode({ context: ctx });
      src.connect(node); node.connect(gain);
    } else src.connect(gain);
    gain.connect(groups ? buses[groups.of(c)] ?? ctx.destination : ctx.destination);
    const ms = lenS * 1000;
    const steps = Math.max(1, Math.ceil(lenS / STEP_S));
    for (let i = 0; i <= steps; i++) {
      const tS = Math.min(lenS, i * STEP_S), t = tS * 1000, at = when + tS;
      const fadeIn = clip.fadeInMs > 0 ? Math.min(1, t / clip.fadeInMs) : 1;
      const fadeOut = clip.fadeOutMs > 0 ? Math.min(1, (ms - t) / clip.fadeOutMs) : 1;
      const volume = Math.max(0, 10 ** (clip.gainDb / 20) * fadeIn * fadeOut * envelopeGain(clip.volumePoints, t));
      const set = (p: AudioParam, v: number) => (i === 0 ? p.setValueAtTime(v, at) : p.linearRampToValueAtTime(v, at));
      set(gain.gain, volume);
      if (node) {
        const rate = clip.speed * envelopeValue(clip.speedPoints, t, 'speed');
        set(src.playbackRate, rate);
        set(node.playbackRate, rate);
        set(node.pitch, 2 ** ((clip.pitchCents + envelopeValue(clip.pitchPoints, t, 'pitch')) / 1200));
      }
    }
    src.start(when, clip.offsetMs / 1000);
    src.stop(when + lenS);
  }));
  if (!onStep) return ctx.startRendering();
  const mixed = () => onStep({ label: 'Mixing', done: LOADED + (MIXED - LOADED) * Math.min(1, (ctx.currentTime * RATE) / frames) });
  mixed();
  const timer = setInterval(mixed, 150);
  try { return await ctx.startRendering(); } finally { clearInterval(timer); }
}

async function wavBlob(audio: AudioBuffer, onDone?: (share: number) => void): Promise<Blob> {
  const ch = audio.numberOfChannels, n = audio.length, bytes = 3; // 24-bit PCM
  const data = n * ch * bytes, buf = new ArrayBuffer(44 + data), v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, audio.sampleRate, true); v.setUint32(28, audio.sampleRate * ch * bytes, true);
  v.setUint16(32, ch * bytes, true); v.setUint16(34, bytes * 8, true);
  str(36, 'data'); v.setUint32(40, data, true);
  const chans = Array.from({ length: ch }, (_, i) => audio.getChannelData(i));
  let o = 44;
  for (let i = 0; i < n; i++) {
    if (i % (10 * BLOCK) === 0) { onDone?.(i / n); await breathe(); }
    for (const c of chans) {
      const s = Math.round(Math.max(-1, Math.min(1, c[i]!)) * 8388607);
      v.setUint8(o, s & 0xff); v.setUint8(o + 1, (s >> 8) & 0xff); v.setUint8(o + 2, (s >> 16) & 0xff);
      o += 3;
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}

async function mp3Blob(audio: AudioBuffer, onDone?: (share: number) => void): Promise<Blob> {
  const enc = await createMp3Encoder();
  enc.configure({ sampleRate: audio.sampleRate as 48000, channels: 2, bitrate: MP3_KBPS });
  const l = audio.getChannelData(0), r = audio.getChannelData(audio.numberOfChannels > 1 ? 1 : 0);
  const parts: Uint8Array[] = [];
  const keep = (chunk: Uint8Array) => { if (chunk.length) parts.push(chunk.slice()); }; // the encoder reuses its buffer
  for (let s = 0; s < audio.length; s += BLOCK) {
    keep(enc.encode([l.subarray(s, s + BLOCK), r.subarray(s, s + BLOCK)]));
    onDone?.(s / audio.length);
    await breathe();
  }
  keep(enc.finalize());
  return new Blob(parts as BlobPart[], { type: 'audio/mpeg' });
}

export async function exportScene(format: ExportFormat, scene: Scene, index: number, place: ScenePlace, characters: Character[], lanes: readonly Lane[],
  refsOf?: (cueId: string) => { key: string; href?: string | null }[], onStep?: (s: ExportStep) => void): Promise<void> {
  if (format === 'md') {
    save(new Blob([sceneMarkdown(scene, index, place, characters, refsOf)], { type: 'text/markdown;charset=utf-8' }), fileName(scene, index, place, 'md'));
    return;
  }
  const audio = await renderScene({ ...scene, cues: heardCues(scene.cues, lanes) }, undefined, onStep); // muted and solo lanes as in playback
  const writing = (share: number) => onStep?.({ label: `Writing the ${format.toUpperCase()} file`, done: MIXED + (1 - MIXED) * share });
  save(await (format === 'wav' ? wavBlob : mp3Blob)(audio, writing), fileName(scene, index, place, format));
}

/** A cue's references for the export, `(REFKEY)` linking to the source's address where it has one. */
export function cueRefsOf(forTarget: (kind: 'cue', id: string) => NoteItem[]) {
  return (cueId: string) => {
    const out: { key: string; href?: string | null }[] = [];
    for (const n of forTarget('cue', cueId)) {
      if (n.type !== 'reference' || n.deleted || !n.refKey || out.some((x) => x.key === n.refKey)) continue;
      out.push({ key: n.refKey, href: n.link });
    }
    return out;
  };
}

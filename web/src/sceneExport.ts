// A scene's export: its text as Markdown, or its audio mixed down (as it plays) to a WAV or an MP3 file the user saves.
import { tr } from './i18n.ts';
import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import processorUrl from '@soundtouchjs/audio-worklet/processor?url';
import { createMp3Encoder } from 'wasm-media-encoders';
import { assetUrl } from './api.ts';
import { envelopeGain, envelopeValue } from '../../src/shared/audio-settings.ts';
import { safeFileName, sceneMarkdownLines } from '../../src/shared/script-markdown.ts';
import { wavHeader } from '../../src/shared/wav-header.ts';
import type { Character, Cue, Lane, NoteItem, Scene } from './types.ts';
import { heardCues } from './nav.ts';

export type ExportFormat = 'md' | 'wav' | 'mp3';
/** How far an audio export is: what it does now, and the share of the whole, 0 to 1. */
export interface ExportStep { label: string; done: number }
/** Where each part of an export ends in the whole. */
const LOADED = 0.3, MIXED = 0.85;
/** Lets the page draw. Not with a timer: a browser slows those of a page in the background down to one a second, or one a minute. */
const channel = new MessageChannel(), waiting: (() => void)[] = [];
channel.port1.onmessage = () => waiting.shift()?.();
const breathe = () => new Promise<void>((res) => { waiting.push(res); channel.port2.postMessage(0); });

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

export function save(blob: Blob, name: string) {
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

/** How many sample frames a scene's mix has. */
export const framesOf = (scene: Scene) => Math.max(1, Math.ceil((scene.lengthMs / 1000) * RATE));

/** Mixes the scene down as it plays: each unmuted cue's chosen take, with its level, fades, envelopes, speed and pitch. */
export async function renderScene(scene: Scene, groups?: { of: (c: Cue) => number; count: number }, onStep?: (s: ExportStep) => void): Promise<AudioBuffer> {
  const frames = framesOf(scene);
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
        if (!r.ok) throw new Error(tr('An audio file could not be loaded ({0}).', r.status));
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
    onStep?.({ label: tr('Loading the audio'), done: (LOADED * ++loaded) / takes.length });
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
  const mixed = () => onStep({ label: tr('Mixing'), done: LOADED + (MIXED - LOADED) * Math.min(1, (ctx.currentTime * RATE) / frames) });
  mixed();
  const timer = setInterval(mixed, 150);
  try { return await ctx.startRendering(); } finally { clearInterval(timer); }
}

/** An audio file written from its start to its end, one mix after the other, so only one of them is in memory. */
export interface AudioFile { add(audio: AudioBuffer, onDone?: (share: number) => void): Promise<void>; finish(): Promise<void> }
/** Takes the next bytes of a file. */
export type Write = (chunk: Uint8Array<ArrayBuffer>) => void | Promise<void>;
type AudioFormat = Exclude<ExportFormat, 'md'>;

const WAV_BYTES = 3; // 24-bit PCM
/** About how many bytes an audio file of this many frames takes. */
export const fileBytes = (format: AudioFormat, frames: number) => (format === 'wav' ? frames * 2 * WAV_BYTES : (frames / RATE) * MP3_KBPS * 125);

/** `frames`: how many the whole file will have (a WAV file says so at its start). */
export async function audioFile(format: AudioFormat, frames: number, write: Write): Promise<AudioFile> {
  /** Goes through a mix in blocks; the encoders take stereo. */
  const blocks = async (audio: AudioBuffer, take: (l: Float32Array, r: Float32Array) => void | Promise<void>, onDone?: (share: number) => void) => {
    const l = audio.getChannelData(0), r = audio.getChannelData(audio.numberOfChannels > 1 ? 1 : 0);
    for (let s = 0; s < audio.length; s += BLOCK) {
      await take(l.subarray(s, s + BLOCK), r.subarray(s, s + BLOCK));
      onDone?.(Math.min(1, (s + BLOCK) / audio.length));
      await breathe();
    }
  };
  if (format === 'wav') {
    await write(wavHeader(frames, 2, RATE, WAV_BYTES));
    return {
      add: (audio, onDone) => blocks(audio, (l, r) => {
        const out = new Uint8Array(l.length * 2 * WAV_BYTES);
        let o = 0;
        for (let i = 0; i < l.length; i++) for (const x of [l[i]!, r[i]!]) {
          const s = Math.round(Math.max(-1, Math.min(1, x)) * 8388607);
          out[o++] = s & 0xff; out[o++] = (s >> 8) & 0xff; out[o++] = (s >> 16) & 0xff;
        }
        return write(out);
      }, onDone),
      finish: async () => undefined,
    };
  }
  const enc = await createMp3Encoder();
  enc.configure({ sampleRate: RATE, channels: 2, bitrate: MP3_KBPS });
  const keep = (chunk: Uint8Array) => (chunk.length ? write(new Uint8Array(chunk)) : undefined); // a copy: the encoder reuses its buffer
  return { add: (audio, onDone) => blocks(audio, (l, r) => keep(enc.encode([l, r])), onDone), finish: async () => { await keep(enc.finalize()); } };
}

export async function exportScene(format: ExportFormat, scene: Scene, index: number, place: ScenePlace, characters: Character[], lanes: readonly Lane[],
  refsOf?: (cueId: string) => { key: string; href?: string | null }[], onStep?: (s: ExportStep) => void): Promise<void> {
  if (format === 'md') {
    save(new Blob([sceneMarkdown(scene, index, place, characters, refsOf)], { type: 'text/markdown;charset=utf-8' }), fileName(scene, index, place, 'md'));
    return;
  }
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const file = await audioFile(format, framesOf(scene), (chunk) => { parts.push(chunk); });
  await addScene(file, format, scene, lanes, onStep);
  await file.finish();
  save(new Blob(parts, { type: MIME[format] }), fileName(scene, index, place, format));
}

export const MIME: Record<AudioFormat, string> = { wav: 'audio/wav', mp3: 'audio/mpeg' };

/** Mixes a scene as it is heard (muted and solo lanes as in playback) and writes it to the file. */
export async function addScene(file: AudioFile, format: AudioFormat, scene: Scene, lanes: readonly Lane[], onStep?: (s: ExportStep) => void): Promise<void> {
  const audio = await renderScene({ ...scene, cues: heardCues(scene.cues, lanes) }, undefined, onStep);
  await file.add(audio, (share) => onStep?.({ label: tr('Writing the {0} file', format.toUpperCase()), done: MIXED + (1 - MIXED) * share }));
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

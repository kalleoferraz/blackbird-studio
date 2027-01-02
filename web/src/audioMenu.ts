// The audio menu of a cue (its takes, record, choose audio, mute, remove audio): the same in the script and in the timeline.
import { tr } from './i18n.ts';
import { createElement } from 'react';
import type { EnvelopeKind } from '../../src/shared/audio-settings.ts';
import type { Cue } from './types.ts';
import { AudioSliders } from './AudioSettings.tsx';
import type { NavCtx } from './playback.ts';
import { errorText, type MenuItem } from './ui.tsx';
import { formatTakeTime } from './format.ts';
import { EarlierTakes } from './EarlierTakes.tsx';
import { TakeInfo, takeLabel } from './TakeInfo.tsx';
import { GenerateSub, type GeneratePreset } from './GenerateAudio.tsx';
import type { VoiceStatus } from './voiceStatus.ts';
import { asUploadable } from './audioConvert.ts';
import { setCueUpload } from './cueActivity.ts';

/** Lyrics are only words for now: their audio menu does not open. */
export const NO_LYRICS_AUDIO = tr('Lyrics have no audio for now');

export function audioMenuItems(cue: Cue, o: {
  nav: NavCtx | null;
  /** Runs a change on the cue's content (POST choose-clip, DELETE clip); a File body is sent as the request's bytes. */
  run: (method: 'POST' | 'DELETE' | 'PATCH', url: string, body?: unknown, onProgress?: (done: number) => void) => void | Promise<unknown>;
  /** After a file is uploaded to an empty speech cue: asks whether to transcribe it into the text; absent where it is not offered. */
  offerTranscribe?: () => void;
  chooseAudio: () => void;
  /** Opens "Generate audio" with a preset; absent where it is not offered. */
  generate?: (preset: GeneratePreset) => void;
  voice?: VoiceStatus | null;
  /** Writes the words of the chosen take into the empty text; absent where it is not offered. */
  transcribe?: () => void;
  /** Asks what to do with the chosen audio, or with the take `clipId` (see RemoveAudioDialog). */
  removeAudio: (clipId?: string) => void;
  /** Opens the cue in the timeline with the envelope of a setting to edit (and the settings panel); absent where there is no timeline (a phone). */
  edit?: (kind: EnvelopeKind) => void;
  /** On a phone: opens the audio panel above the player bar (sliders and envelope) instead of the submenu. */
  panel?: (kind?: EnvelopeKind) => void;
}): MenuItem[] {
  if (cue.lyrics) return [{ heading: NO_LYRICS_AUDIO }];
  const chosen = cue.clips.find((k) => k.id === cue.clipId) ?? null;
  return [
    ...(cue.clips.length ? [{ heading: tr('Takes') }] : []),
    ...cue.clips.map((k): MenuItem => ({ label: `${takeLabel(k.origin)} ${formatTakeTime(k.createdAt)}`, checked: k.id === cue.clipId, info: (close) => createElement(TakeInfo, { clip: k, chosen: k.id === cue.clipId, onDone: close,
        onUse: () => o.run('POST', `/api/cues/${cue.id}/choose-clip`, { clipId: k.id }), onRemove: () => o.removeAudio(k.id) }),
      onClick: () => { if (k.id !== cue.clipId) o.run('POST', `/api/cues/${cue.id}/choose-clip`, { clipId: k.id }); } })),
    ...(cue.clips.length ? ['sep' as const] : []),
    { label: tr('Record a take…'), disabled: cue.type !== 'speech', onClick: () => o.nav?.record(cue.id) },
    { label: tr('Upload file…'), onClick: () => pickAudioFile(async (picked) => {
      const done = await uploadToCue(cue.id, picked, o.run);
      if (done && cue.type === 'speech' && !cue.text.trim()) o.offerTranscribe?.();
    }) },
    { label: tr('Choose in Library…'), onClick: o.chooseAudio },
    // Editions: the takes of the linked cues in earlier editions, picked as pointers to the same files.
    ...(cue.sourceId ? [{ label: tr('From previous editions'), sub: (close: () => void) => createElement(EarlierTakes, { cueId: cue.id, pick: (clipId) => { close(); o.run('POST', `/api/cues/${cue.id}/clips/from`, { clipId }); } }) } as MenuItem] : []),
    ...(o.transcribe && chosen && cue.type === 'speech' && !cue.text.trim()
      ? [{ label: tr('Transcribe audio'), disabled: !o.voice?.enabled, hint: o.voice?.enabled ? undefined : tr('off'), onClick: o.transcribe } as MenuItem] : []),
    // A sound effect opens its own dialog (prompt and settings, variations); speech and music have the Default / Custom / take submenu.
    ...(o.generate ? [cue.type === 'sfx'
      ? { label: tr('Generate audio…'), disabled: !o.voice?.enabled, hint: o.voice?.enabled ? undefined : tr('off'), onClick: () => o.generate!('sfx') } as MenuItem
      : { label: cue.type === 'speech' ? tr('Generate speech…') : tr('Generate audio…'), sub: (close: () => void) => createElement(GenerateSub, { cue, enabled: !!o.voice?.enabled, reason: o.voice?.reason, onPick: o.generate!, close }) } as MenuItem] : []),
    'sep',
    { label: tr('Audio settings'), disabled: !chosen, ...(o.panel ? { onClick: () => o.panel?.() } : { sub: (close) => chosen ? createElement(AudioSliders, { clip: chosen, run: o.run, onEnv: o.edit ? (k) => { close(); o.edit?.(k); } : undefined }) : null }) },
    { label: cue.muted ? tr('Unmute audio') : tr('Mute audio'), disabled: !chosen, onClick: () => o.run('PATCH', `/api/cues/${cue.id}`, { muted: !cue.muted }) },
    { label: tr('Remove audio'), danger: true, disabled: !chosen, onClick: () => { if (chosen) o.removeAudio(); } },
  ];
}

/**
 * Uploads a file as a cue's new take, with its progress on the cue (formats other than WAV and MP3 are converted first).
 * Resolves to the runner's answer: null or undefined when it failed (the runner shows why).
 */
export async function uploadToCue(cueId: string, picked: File, run: (method: 'POST', url: string, body: File, onProgress: (done: number) => void) => void | Promise<unknown>): Promise<unknown> {
  setCueUpload(cueId, 0);
  try {
    let f: File;
    try { f = await asUploadable(picked); } catch (e) { window.alert(`${picked.name}: ${errorText(e)}`); return null; }
    return await run('POST', `/api/cues/${cueId}/upload?name=${encodeURIComponent(f.name)}`, f, (p) => setCueUpload(cueId, p));
  } finally { setCueUpload(cueId, null); }
}

/** Opens the file chooser for one audio file. */
export function pickAudioFile(onFile: (f: File) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'audio/*,.wav,.mp3,.flac,.ogg,.oga,.opus,.m4a,.aac,.aif,.aiff,.caf,.webm,.wma';
  input.onchange = () => { const f = input.files?.[0]; if (f) onFile(f); };
  input.click();
}

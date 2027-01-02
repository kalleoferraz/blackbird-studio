// Whether the voice options are on in the open project (its owner set an ElevenLabs key in Integrations): asked once per
// project and person, and again when the key changes.
import { tr } from './i18n.ts';
import { useEffect, useState } from 'react';
import { api } from './api.ts';

export interface VoiceStatus { enabled: boolean; reason?: string }

const CHANGED = 'voice-status-changed';
let cached: Promise<VoiceStatus> | null = null;
let project: string | null = null;
export const voiceStatus = () => (cached ??= api<VoiceStatus>('GET', project ? `/api/voices/status?project=${project}` : '/api/voices/status').catch(() => ({ enabled: false, reason: tr('The voice settings could not be read.') })));

/** The project that is open: its owner's account counts. Called while the script renders, before any view in it asks. */
export function voiceProject(id: string): void {
  if (id === project) return;
  project = id;
  cached = null;
}

export const openProject = () => project;

/** After the key was saved or removed, or another person signed in: every view asks again. */
export function refreshVoiceStatus(): void {
  cached = null;
  window.dispatchEvent(new Event(CHANGED));
}

export function useVoiceStatus(): VoiceStatus | null {
  const [s, setS] = useState<VoiceStatus | null>(null);
  useEffect(() => {
    let on = true;
    const ask = () => { const p = voiceStatus(); void p.then((v) => { if (on && p === cached) setS(v); }); };
    ask();
    window.addEventListener(CHANGED, ask);
    return () => { on = false; window.removeEventListener(CHANGED, ask); };
  }, []);
  return s;
}

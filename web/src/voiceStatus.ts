// Whether this person's voice options are on (they set an ElevenLabs key in Integrations): asked once per page load and
// person, and again when their key changes.
import { useEffect, useState } from 'react';
import { api } from './api.ts';

export interface VoiceStatus { enabled: boolean; reason?: string }

const CHANGED = 'voice-status-changed';
let cached: Promise<VoiceStatus> | null = null;
export const voiceStatus = () => (cached ??= api<VoiceStatus>('GET', '/api/voices/status').catch(() => ({ enabled: false, reason: 'The voice settings could not be read.' })));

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

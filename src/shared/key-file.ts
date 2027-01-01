import { LLM_PROVIDERS, type LlmProviderId } from './llm.js';

/** The keys of a person's integrations as a key file holds them (Bible, decision log 2026-12-28); what is not set is left out. */
export interface KeyValues {
  elevenlabs?: { apiUrl?: string; key?: string };
  github?: { repo?: string; branch?: string; token?: string };
  ai?: Partial<Record<LlmProviderId, string>>;
}

export const MIN_PASSPHRASE = 10;
/** A key file is a few hundred bytes; anything much larger is not one. */
export const MAX_KEY_FILE = 32_768;

/** An integration as the check after sign-in names it. */
export type IntegrationId = 'elevenlabs' | 'github' | LlmProviderId;
/** The accounts a key file holds something for. */
export const filledIds = (v: KeyValues): IntegrationId[] => [...(v.elevenlabs ? ['elevenlabs' as const] : []), ...LLM_PROVIDERS.filter((p) => v.ai?.[p.id]).map((p) => p.id), ...(v.github ? ['github' as const] : [])];
/** Only the chosen accounts of a key file. */
export function pickKeys(v: KeyValues, ids: ReadonlySet<IntegrationId>): KeyValues {
  const ai = Object.fromEntries(LLM_PROVIDERS.filter((p) => v.ai?.[p.id] && ids.has(p.id)).map((p) => [p.id, v.ai![p.id]!]));
  return { ...(v.elevenlabs && ids.has('elevenlabs') ? { elevenlabs: v.elevenlabs } : {}), ...(v.github && ids.has('github') ? { github: v.github } : {}), ...(Object.keys(ai).length ? { ai } : {}) };
}
export interface KeyCheck {
  /** The Integrations dialog opens by itself. */
  open: boolean;
  /** No key at all is saved. */
  none: boolean;
  problems: { id: IntegrationId; name: string; message: string }[];
}

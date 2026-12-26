import { stripMarkdown } from './estimate.js';

/** The spoken text of a cue: Markdown removed, and the leading dash of dialogue. */
export const spokenText = (md: string) => stripMarkdown(md ?? '').replace(/^\s*[—–-]\s*/, '').trim();

/** Directions written as "calm, warm" or "[calm] [warm]" become audio tags: "[calm] [warm]". */
export function audioTags(...directions: (string | null | undefined)[]): string {
  const tags: string[] = [];
  for (const d of directions) {
    if (!d?.trim()) continue;
    const bracketed = d.match(/\[[^\]]+\]/g);
    const parts = bracketed ? bracketed.map((t) => t.slice(1, -1)) : d.split(/[,;\n]+/);
    for (const p of parts) { const t = p.trim(); if (t) tags.push(`[${t}]`); }
  }
  return tags.join(' ');
}

/**
 * What ElevenLabs charges through its API, in US dollars without taxes. The prices are data, kept with each person's
 * ElevenLabs account (Integrations); `FIRST_VOICE_PRICES` is only what an account without any starts with. A plan pays
 * with its credits, at a rate of its own that ElevenLabs does not publish: they are measured on the takes (`VoiceRates`).
 */
export const VOICE_PRICES_FROM = 'https://elevenlabs.io/pricing/api';
export type VoiceKind = 'speech' | 'sfx' | 'music' | 'voice_change';
/** `key`: a speech model, or a kind that has one price. */
export const VOICE_PRICED: readonly { key: string; name: string; unit: '1,000 characters' | 'minute' }[] = [
  { key: 'eleven_v4', name: 'Eleven v4', unit: '1,000 characters' },
  { key: 'eleven_v4_turbo', name: 'Eleven v4 Turbo', unit: '1,000 characters' },
  { key: 'eleven_v3', name: 'Eleven v3', unit: '1,000 characters' },
  { key: 'eleven_multilingual_v2', name: 'Multilingual v2', unit: '1,000 characters' },
  { key: 'eleven_flash_v2_5', name: 'Flash v2.5', unit: '1,000 characters' },
  { key: 'sfx', name: 'Sound effects', unit: 'minute' },
  { key: 'music', name: 'Music', unit: 'minute' },
  { key: 'voice_change', name: 'Voice changer', unit: 'minute' },
];
export type VoicePrices = Record<string, number>;
/** ElevenLabs' list prices of 2026-12-26; migration 0050 holds the same for the accounts of then. */
export const FIRST_VOICE_PRICES: VoicePrices = { eleven_v4: 0.08, eleven_v4_turbo: 0.04, eleven_v3: 0.08, eleven_multilingual_v2: 0.08, eleven_flash_v2_5: 0.04, sfx: 0.12, music: 0.15, voice_change: 0.12 };

/** Credits per character (speech) or per second, by kind and model, and how many takes that was measured on. */
export type VoiceRates = Record<string, { credits: number; takes: number }>;
export const rateKey = (kind: VoiceKind, model: string): string => `${kind}:${model}`;

export interface VoiceCostRow { label: string; amount: [number, number]; unit: 'characters' | 'seconds'; cost: [number, number] | null }
export interface VoiceCost { model: string; rows: VoiceCostRow[]; /** Null: no price is known for this model. */ total: [number, number] | null; /** Null: no take was made yet to measure it on. */ credits: [number, number] | null; takes: number }
type Part = [label: string, least: number, most?: number];

/** `parts`: characters for speech, seconds for the rest; `most` where the model chooses the length. */
export function voiceCost(kind: VoiceKind, model: string, parts: Part[], known: { rates: VoiceRates; prices: VoicePrices }): VoiceCost {
  const price = known.prices[kind === 'speech' ? model : kind] ?? null, each = price === null ? null : price / (kind === 'speech' ? 1000 : 60), rate = known.rates[rateKey(kind, model)];
  const rows = parts.filter(([, n, m]) => n > 0 || (m ?? 0) > 0).map(([label, n, m = n]): VoiceCostRow => ({ label, amount: [n, m], unit: kind === 'speech' ? 'characters' : 'seconds', cost: each === null ? null : [n * each, m * each] }));
  const sum = (k: 0 | 1) => rows.reduce((x, r) => x + r.amount[k], 0), pair = (by: number): [number, number] => [sum(0) * by, sum(1) * by];
  return { model, rows, total: each === null ? null : pair(each), credits: rate ? pair(rate.credits).map(Math.round) as [number, number] : null, takes: rate?.takes ?? 0 };
}

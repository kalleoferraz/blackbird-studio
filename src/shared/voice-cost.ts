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
 * What ElevenLabs charges through its API (elevenlabs.io/pricing/api, read 2026-12-26; taxes excluded): the same on every
 * plan. A plan pays with its credits, at a rate of its own that ElevenLabs does not publish, so credits are measured on
 * the takes already made (`VoiceRates`).
 */
const SPEECH_PER_1000 = (model: string): number => (/turbo|flash|conversational/.test(model) ? 0.04 : 0.08);
const PER_MINUTE = { sfx: 0.12, music: 0.15, voice_change: 0.12 } as const;
export type VoiceKind = 'speech' | keyof typeof PER_MINUTE;

/** Credits per character (speech) or per second, by kind and model, and how many takes that was measured on. */
export type VoiceRates = Record<string, { credits: number; takes: number }>;
export const rateKey = (kind: VoiceKind, model: string): string => `${kind}:${model}`;

export interface VoiceCostRow { label: string; amount: [number, number]; unit: 'characters' | 'seconds'; cost: [number, number] }
export interface VoiceCost { model: string; rows: VoiceCostRow[]; total: [number, number]; /** Null: no take was made yet to measure it on. */ credits: [number, number] | null; takes: number }
type Part = [label: string, least: number, most?: number];

/** `parts`: characters for speech, seconds for the rest; `most` where the model chooses the length. */
export function voiceCost(kind: VoiceKind, model: string, parts: Part[], rates: VoiceRates): VoiceCost {
  const each = kind === 'speech' ? SPEECH_PER_1000(model) / 1000 : PER_MINUTE[kind] / 60, rate = rates[rateKey(kind, model)];
  const rows = parts.filter(([, n, m]) => n > 0 || (m ?? 0) > 0).map(([label, n, m = n]): VoiceCostRow => ({ label, amount: [n, m], unit: kind === 'speech' ? 'characters' : 'seconds', cost: [n * each, m * each] }));
  const sum = (k: 0 | 1, of: 'cost' | 'amount') => rows.reduce((x, r) => x + r[of][k], 0);
  return { model, rows, total: [sum(0, 'cost'), sum(1, 'cost')], credits: rate ? [Math.round(sum(0, 'amount') * rate.credits), Math.round(sum(1, 'amount') * rate.credits)] : null, takes: rate?.takes ?? 0 };
}

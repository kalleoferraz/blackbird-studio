import { eq } from 'drizzle-orm';
import { withDb, type Q } from '../db/client.js';
import { project } from '../db/schema.js';
import { projectOwner } from '../server/owner.js';
import { badRequest } from '../server/http.js';
import { FIRST_VOICE_PRICES, VOICE_PRICED, type VoicePrices } from '../shared/voice-cost.js';
import { decryptSecret, getUserSetting, putUserSetting } from '../settings/settings.js';
import { DEFAULT_API_URL, DEFAULT_OUTPUT_FORMAT, DEFAULT_SPEECH_MODEL, isOutputFormat } from '../shared/voice.js';

/**
 * Each person's own ElevenLabs account (the API URL and the key), set in the Integrations dialog (Bible, decision log
 * 2026-12-24). A media project works with the account of its owner, whoever asks (2026-12-25): see `projectVoiceConfig`. The speech model and the output format belong to each media project (decision log
 * 2026-11-20): see `projectVoiceSettings`.
 */
export const ELEVENLABS_API_URL = 'ELEVENLABS_API_URL';
export const ELEVENLABS_API_KEY = 'ELEVENLABS_API_KEY';

export interface VoiceConfig {
  apiUrl: string;
  /** The person's own URL (null: the default is used). */
  ownApiUrl: string | null;
  key: string | null;
  /** A key is saved but cannot be read (SESSION_SECRET changed). */
  keyUnreadable: boolean;
}

/** This person's settings. There is no shared fallback: without a key of their own, their voice features are off. */
export async function voiceConfig(userId: string): Promise<VoiceConfig> {
  const [url, saved] = await withDb(async (db) => [await getUserSetting(db, userId, ELEVENLABS_API_URL), await getUserSetting(db, userId, ELEVENLABS_API_KEY)]);
  const key = saved === null ? null : decryptSecret(saved);
  const ownApiUrl = url?.trim().replace(/\/+$/, '') || null;
  return { apiUrl: ownApiUrl ?? DEFAULT_API_URL, ownApiUrl, key, keyUnreadable: saved !== null && key === null };
}

/** The ElevenLabs account a media project works with: its owner's. `mine`: the person who asks is the owner. */
export async function projectVoiceConfig(projectId: string, userId: string): Promise<VoiceConfig & { mine: boolean }> {
  const owner = await withDb((db) => projectOwner(db, projectId));
  return { ...(await voiceConfig(owner ?? userId)), mine: owner === null || owner === userId };
}

/** Why the voice features are off, in words for the app; `mine`: the account is the reader's own. */
export const voiceOffReason = (c: VoiceConfig, mine = true): string => (!mine
  ? "The project's owner has no working ElevenLabs API key: ask them to add it in the menu, under Integrations."
  : c.keyUnreadable
  ? 'Your saved ElevenLabs API key can no longer be read; enter it again in the menu, under Integrations.'
  : 'You have not set an ElevenLabs API key yet: add yours in the menu, under Integrations.');

/** What this person's ElevenLabs account charges, for the estimates: a JSON object, one price per key of VOICE_PRICED. */
const ELEVENLABS_PRICES = 'ELEVENLABS_PRICES';
export async function voicePrices(userId: string): Promise<VoicePrices> {
  try { return JSON.parse((await withDb((db) => getUserSetting(db, userId, ELEVENLABS_PRICES))) ?? '{}') as VoicePrices; } catch { return {}; }
}
/** With the first key of an account its prices are entered too, when there are none. */
export async function enterFirstPrices(q: Q, userId: string): Promise<void> {
  if ((await getUserSetting(q, userId, ELEVENLABS_PRICES)) === null) await putUserSetting(q, userId, ELEVENLABS_PRICES, JSON.stringify(FIRST_VOICE_PRICES));
}
export async function setVoicePrices(userId: string, v: Record<string, unknown>): Promise<void> {
  const prices = Object.fromEntries(VOICE_PRICED.map((p) => {
    const n = v[p.key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1000) throw badRequest('invalid_price', `${p.name}: enter a price in dollars.`);
    return [p.key, n];
  }));
  await withDb((db) => putUserSetting(db, userId, ELEVENLABS_PRICES, JSON.stringify(prices)));
}

export interface ProjectVoiceSettings {
  /** What generation uses: the project's choice, or the default. */
  model: string; outputFormat: string;
  /** The project's own choices (null: the default is used). */
  own: { model: string | null; outputFormat: string | null };
}

/** A media project's speech model and output format. */
export async function projectVoiceSettings(projectId: string): Promise<ProjectVoiceSettings> {
  const r = await withDb(async (db) => (await db.select({ m: project.voiceModel, f: project.voiceOutputFormat }).from(project).where(eq(project.id, projectId)).limit(1))[0]);
  const model = r?.m ?? null, format = r?.f && isOutputFormat(r.f) ? r.f : null;
  return { model: model ?? DEFAULT_SPEECH_MODEL, outputFormat: format ?? DEFAULT_OUTPUT_FORMAT, own: { model, outputFormat: format } };
}

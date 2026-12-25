import { withDb, type Q } from '../db/client.js';
import { listModels, type ModelView } from '../server/models.js';
import { projectOwner } from '../server/owner.js';
import { decryptSecret, getUserSetting, putUserSetting } from '../settings/settings.js';
import { LLM_PROVIDERS, type LlmProviderId } from '../shared/llm.js';

/**
 * A person's AI providers (Bible, decision log 2026-12-25): one key per provider, and which of the admin's models may be
 * used in the projects they own. Stored in `user_setting`, the keys encrypted.
 */
export const llmKeyName = (p: LlmProviderId): string => `LLM_KEY_${p.toUpperCase()}`;
/** The models the owner switched off, as a JSON list of IDs: a model the admin adds is available until then. */
export const LLM_MODELS_OFF = 'LLM_MODELS_OFF';

export interface ProviderKey { provider: LlmProviderId; key: string | null; unreadable: boolean }
export async function llmKey(q: Q, userId: string, provider: LlmProviderId): Promise<ProviderKey> {
  const saved = await getUserSetting(q, userId, llmKeyName(provider));
  const key = saved === null ? null : decryptSecret(saved);
  return { provider, key, unreadable: saved !== null && key === null };
}

export async function modelsOff(q: Q, userId: string): Promise<Set<string>> {
  try { const v = JSON.parse((await getUserSetting(q, userId, LLM_MODELS_OFF)) ?? '[]'); return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []); } catch { return new Set(); }
}
export async function setModelOff(q: Q, userId: string, modelId: string, off: boolean, known: string[]): Promise<void> {
  const now = await modelsOff(q, userId);
  if (off) now.add(modelId); else now.delete(modelId);
  const list = [...now].filter((id) => known.includes(id)); // models the admin removed drop out
  await putUserSetting(q, userId, LLM_MODELS_OFF, list.length ? JSON.stringify(list) : null);
}

export interface ProviderView { id: LlmProviderId; name: string; keySet: boolean; keyUnreadable: boolean; models: (ModelView & { on: boolean })[] }
/** The providers that have a model in the admin's list or a key here, with this person's choices. */
export async function providersOf(q: Q, userId: string): Promise<ProviderView[]> {
  const models = (await listModels(q)).filter((m) => m.enabled && m.price), off = await modelsOff(q, userId);
  const out: ProviderView[] = [];
  for (const p of LLM_PROVIDERS) {
    const k = await llmKey(q, userId, p.id), mine = models.filter((m) => m.provider === p.id);
    if (mine.length || k.key || k.unreadable) out.push({ id: p.id, name: p.name, keySet: k.key !== null, keyUnreadable: k.unreadable, models: mine.map((m) => ({ ...m, on: !off.has(m.id) })) });
  }
  return out;
}

/** The models a project can use now: enabled by the admin, not switched off by its owner, and with the owner's key. */
export async function projectModels(q: Q, projectId: string): Promise<ModelView[]> {
  const owner = await projectOwner(q, projectId);
  if (!owner) return [];
  return (await providersOf(q, owner)).filter((p) => p.keySet).flatMap((p) => p.models.filter((m) => m.on).map(({ on: _on, ...m }) => m));
}

/** What every member may see of a project's AI providers: which work, and with which models. */
export async function projectProviders(projectId: string, fallback: string): Promise<{ id: LlmProviderId; name: string; ready: boolean; models: string[] }[]> {
  return withDb(async (db) => {
    const owner = (await projectOwner(db, projectId)) ?? fallback;
    return (await providersOf(db, owner)).map((p) => ({ id: p.id, name: p.name, ready: p.keySet, models: p.models.filter((m) => m.on).map((m) => m.name) }));
  });
}

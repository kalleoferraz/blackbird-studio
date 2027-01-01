import type { FastifyInstance } from 'fastify';
import { withDb } from '../db/client.js';
import { sessionConfigured } from '../auth/session.js';
import { SNAPSHOT_BRANCH, SNAPSHOT_REPO, SNAPSHOT_REPO_TOKEN, encryptSecret, putUserSetting, snapshotSettings } from '../settings/settings.js';
import { DEFAULT_API_URL } from '../shared/voice.js';
import { llmClient } from '../llm/index.js';
import { llmKey, llmKeyName, providersOf, setModelOff } from '../llm/settings.js';
import { LLM_PROVIDERS, isLlmProvider, type Credit, type LlmProviderId } from '../shared/llm.js';
import { MAX_KEY_FILE, MIN_PASSPHRASE, filledIds, pickKeys, type IntegrationId, type KeyCheck, type KeyValues } from '../shared/key-file.js';
import { openKeys, sealKeys } from '../settings/key-file.js';
import { GitHubVersionStore, REPO_PATTERN } from '../snapshot/version-store.js';
import { ElevenLabs } from '../voice/elevenlabs.js';
import { ELEVENLABS_API_KEY, ELEVENLABS_API_URL, projectVoiceConfig, voiceConfig, voiceOffReason, enterFirstPrices, setVoicePrices, voicePrices } from '../voice/settings.js';
import { accessTo, checkId } from './access.js';
import { authenticate, confirmPassword } from './auth-routes.js';
import { HttpError, asBody } from './http.js';
import { listModels } from './models.js';
import { ownsProject } from './owner.js';

/**
 * An ElevenLabs address without a version. Every member can set one and the server calls it, so only ElevenLabs' own
 * hosts are taken (api.elevenlabs.io and its regional ones); any other would let a member point the server anywhere.
 */
export function cleanUrl(v: string): string {
  let u: URL;
  try { u = new URL(v); } catch { throw new HttpError(400, 'invalid_apiUrl', 'The API URL is not a valid address.'); }
  if (u.protocol !== 'https:') throw new HttpError(400, 'invalid_apiUrl', 'The API URL must start with https://.');
  if (!u.hostname.endsWith('.elevenlabs.io') || u.port) throw new HttpError(400, 'invalid_apiUrl', 'The API URL must be an address of ElevenLabs, for example https://api.elevenlabs.io.');
  if (u.pathname !== '/' && u.pathname !== '') throw new HttpError(400, 'invalid_apiUrl', 'Write the API URL without a path or version, for example https://api.elevenlabs.io. The version is added by each call.');
  return u.origin;
}

/** A trimmed text of the body, or undefined when it was not sent. */
function text(b: Record<string, unknown>, k: string, max: number): string | undefined {
  const v = b[k];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > max) throw new HttpError(400, `invalid_${k}`, `The ${k} is not valid.`);
  return v.trim();
}

/** Everything this person has saved, with the secrets as they are. */
async function savedKeys(userId: string) {
  const voice = await voiceConfig(userId), snap = await snapshotSettings(userId);
  const ai = await withDb(async (db) => { const out = []; for (const p of LLM_PROVIDERS) out.push({ ...p, ...(await llmKey(db, userId, p.id)) }); return out; });
  return { voice, snap, ai };
}

/** How long the check after sign-in waits for a service. */
const CHECK_MS = 12_000;
const UNREADABLE = 'The saved key can no longer be read: enter it again.';

/**
 * Whether the saved keys work, asked once after sign-in. Only a clear refusal counts: a service that is slow, busy or down
 * says nothing about the key, and neither does a key that may generate but not read the account.
 */
export async function checkKeys(userId: string): Promise<KeyCheck> {
  const quiet: KeyCheck = { open: false, none: false, problems: [] };
  // Whoever owns no project works with the accounts of others and needs none.
  if (!(await withDb((db) => ownsProject(db, userId)))) return quiet;
  const { voice, snap, ai } = await savedKeys(userId);
  const asks: Promise<KeyCheck['problems'][number] | null>[] = [];
  const ask = (id: KeyCheck['problems'][number]['id'], name: string, wrong: () => Promise<string | null>) => {
    let timer: NodeJS.Timeout;
    const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), CHECK_MS); });
    asks.push(Promise.race([wrong().catch(() => null), late]).then((message) => { clearTimeout(timer); return message ? { id, name, message } : null; }));
  };
  if (voice.keyUnreadable) ask('elevenlabs', 'ElevenLabs', async () => UNREADABLE);
  else if (voice.key) ask('elevenlabs', 'ElevenLabs', async () => {
    try { await new ElevenLabs(voice.apiUrl, voice.key!).subscription(); return null; } catch (e) {
      return e instanceof HttpError && e.code === 'voice_key_invalid' && e.extra?.provider !== 'missing_permissions' ? e.message : null;
    }
  });
  for (const p of ai) {
    if (p.unreadable) ask(p.id, p.name, async () => UNREADABLE);
    else if (p.key) ask(p.id, p.name, async () => {
      try { await llmClient(p.id, p.key!).check(); return null; } catch (e) { return e instanceof HttpError && e.code === 'llm_key_invalid' ? e.message : null; }
    });
  }
  if (snap.tokenUnreadable) ask('github', 'GitHub', async () => 'The saved token can no longer be read: enter it again.');
  else if (snap.token) ask('github', 'GitHub', async () => {
    const m = snap.repo ? REPO_PATTERN.exec(snap.repo) : null;
    if (!m) return 'A token is saved, but no repository.';
    const r = await new GitHubVersionStore(m[1]!, m[2]!, snap.token!, snap.branch ?? undefined).check();
    return r.ok || r.unsure ? null : r.message;
  });
  const none = !asks.length, problems = (await Promise.all(asks)).filter((p) => p !== null);
  return { open: none || problems.length > 0, none, problems };
}

/** Each person's own integrations: snapshot repository, ElevenLabs account and AI providers. The projects they own work with them (Bible, decision log 2026-12-24 and 2026-12-25). */
export function registerIntegrationRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };
  const write = { ...auth, bodyLimit: 4096 };

  // ---- GitHub snapshots ---------------------------------------------------------------------

  const snapshotView = async (userId: string) => {
    const c = await snapshotSettings(userId);
    return { repo: c.repo, branch: c.branch, tokenSet: c.token !== null, tokenUnreadable: c.tokenUnreadable, canStoreToken: sessionConfigured() };
  };

  app.get('/api/me/integrations/snapshots', auth, async (request) => snapshotView(request.account!.id));

  app.put('/api/me/integrations/snapshots', write, async (request) => {
    const me = request.account!.id;
    const b = asBody(request.body);
    const repo = text(b, 'repo', 200), branch = text(b, 'branch', 200), token = text(b, 'token', 500);
    if (repo && !REPO_PATTERN.test(repo)) throw new HttpError(400, 'invalid_repo', 'The repository must be written owner/name, for example kalleoferraz/media-projects.');
    if (branch && !/^[\w./-]+$/.test(branch)) throw new HttpError(400, 'invalid_branch', 'The branch name has characters that are not allowed.');
    if (token && !sessionConfigured()) throw new HttpError(400, 'cannot_store_token', 'The token cannot be stored: SESSION_SECRET is missing on this server.');
    await withDb(async (db) => {
      if (repo !== undefined) await putUserSetting(db, me, SNAPSHOT_REPO, repo || null);
      if (branch !== undefined) await putUserSetting(db, me, SNAPSHOT_BRANCH, branch || null);
      if (b.clearToken === true) await putUserSetting(db, me, SNAPSHOT_REPO_TOKEN, null);
      else if (token) await putUserSetting(db, me, SNAPSHOT_REPO_TOKEN, encryptSecret(token));
    });
    return snapshotView(me);
  });

  // Tries the settings against GitHub. Values in the body (not saved yet) replace the saved ones for this test.
  app.post('/api/me/integrations/snapshots/test', write, async (request) => {
    const b = asBody(request.body);
    const c = await snapshotSettings(request.account!.id);
    const repo = text(b, 'repo', 200) || c.repo, token = text(b, 'token', 500) || c.token;
    const branch = b.branch === undefined ? c.branch : text(b, 'branch', 200) || null;
    const m = repo ? REPO_PATTERN.exec(repo) : null;
    if (!m) return { ok: false, message: repo ? 'The repository must be written owner/name.' : 'No repository is set.' };
    if (!token) return { ok: false, message: c.tokenUnreadable ? 'The saved token can no longer be read: enter it again.' : 'No token is set.' };
    return new GitHubVersionStore(m[1]!, m[2]!, token, branch ?? undefined).check();
  });

  // ---- ElevenLabs: the API URL and the key. The model and the output format are each project's. --------------

  const voiceView = async (userId: string) => {
    const c = await voiceConfig(userId);
    return { apiUrl: c.ownApiUrl, keySet: c.key !== null, keyUnreadable: c.keyUnreadable, canStoreKey: sessionConfigured(), defaults: { apiUrl: DEFAULT_API_URL } };
  };

  app.get('/api/me/integrations/voices', auth, async (request) => voiceView(request.account!.id));

  app.put('/api/me/integrations/voices', write, async (request) => {
    const me = request.account!.id;
    const b = asBody(request.body);
    const apiUrl = text(b, 'apiUrl', 200), key = text(b, 'key', 500);
    const url = apiUrl ? cleanUrl(apiUrl) : apiUrl;
    if (key && !sessionConfigured()) throw new HttpError(400, 'cannot_store_key', 'The key cannot be stored: SESSION_SECRET is missing on this server.');
    await withDb(async (db) => {
      if (url !== undefined) await putUserSetting(db, me, ELEVENLABS_API_URL, url || null);
      if (b.clearKey === true) await putUserSetting(db, me, ELEVENLABS_API_KEY, null);
      else if (key) { await putUserSetting(db, me, ELEVENLABS_API_KEY, encryptSecret(key)); await enterFirstPrices(db, me); }
    });
    return voiceView(me);
  });

  // What this person pays ElevenLabs, for the estimates in the projects they own.
  app.get('/api/me/integrations/voices/prices', auth, async (request) => ({ prices: await voicePrices(request.account!.id) }));
  app.put('/api/me/integrations/voices/prices', write, async (request) => {
    await setVoicePrices(request.account!.id, asBody(asBody(request.body).prices));
    return { prices: await voicePrices(request.account!.id) };
  });

  // Reads the plan with the saved settings, or with the values in the body (not saved yet) for a test.
  app.post('/api/me/integrations/voices/test', write, async (request) => {
    const b = asBody(request.body);
    const c = await voiceConfig(request.account!.id);
    const asked = text(b, 'apiUrl', 200);
    const url = asked ? cleanUrl(asked) : c.apiUrl;
    const key = text(b, 'key', 500) || c.key;
    if (!key) return { ok: false, message: c.keyUnreadable ? 'The saved key can no longer be read: enter it again.' : 'No API key is set.' };
    try {
      const plan = await new ElevenLabs(url, key).subscription();
      return { ok: true, message: `Connected. Plan: ${plan.tier || 'unknown'}.` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  });

  // ---- AI providers: a key each, and which of the admin's models may be used in this person's projects -----------------

  const aiView = async (userId: string) => ({ providers: await withDb((db) => providersOf(db, userId)), canStoreKey: sessionConfigured() });
  const providerOf = (b: Record<string, unknown>) => { if (!isLlmProvider(b.provider)) throw new HttpError(400, 'invalid_provider'); return b.provider; };

  app.get('/api/me/integrations/ai', auth, async (request) => aiView(request.account!.id));

  app.put('/api/me/integrations/ai', write, async (request) => {
    const me = request.account!.id;
    const b = asBody(request.body), provider = providerOf(b), key = text(b, 'key', 500);
    if (key && !/^[\x21-\x7e]+$/.test(key)) throw new HttpError(400, 'invalid_key', 'The key has characters that do not belong in one. Copy it again.');
    if (key && !sessionConfigured()) throw new HttpError(400, 'cannot_store_key', 'The key cannot be stored: SESSION_SECRET is missing on this server.');
    await withDb(async (db) => {
      if (b.clearKey === true) await putUserSetting(db, me, llmKeyName(provider), null);
      else if (key) await putUserSetting(db, me, llmKeyName(provider), encryptSecret(key));
    });
    return aiView(me);
  });

  app.put('/api/me/integrations/ai/models/:id', write, async (request) => {
    const me = request.account!.id, id = checkId((request.params as { id: string }).id);
    const on = asBody(request.body).on;
    if (typeof on !== 'boolean') throw new HttpError(400, 'invalid_on');
    await withDb(async (db) => {
      const known = (await listModels(db)).map((m) => m.id);
      if (!known.includes(id)) throw new HttpError(404, 'not_found');
      await setModelOff(db, me, id, !on, known);
    });
    return aiView(me);
  });

  // Tries the saved key, or the one in the body (not saved yet). It asks for a list only, which costs nothing.
  app.post('/api/me/integrations/ai/test', write, async (request) => {
    const b = asBody(request.body), provider = providerOf(b);
    const saved = await withDb((db) => llmKey(db, request.account!.id, provider));
    const key = text(b, 'key', 500) || saved.key;
    if (!key) return { ok: false, message: saved.unreadable ? 'The saved key can no longer be read: enter it again.' : 'No API key is set.' };
    try { await llmClient(provider, key).check(); return { ok: true, message: 'The key works.' }; } catch (e) { return { ok: false, message: (e as Error).message }; }
  });

  // What is left to spend, from the providers that tell it to a key.
  app.get('/api/me/integrations/ai/credits', auth, async (request) => {
    const { ai } = await savedKeys(request.account!.id);
    const credits: Partial<Record<LlmProviderId, Credit | { error: string }>> = {};
    await Promise.all(ai.map(async (p) => {
      const client = p.key ? llmClient(p.id, p.key) : null;
      if (!client?.credit) return;
      try { credits[p.id] = await client.credit(); } catch (e) { credits[p.id] = { error: (e as Error).message }; }
    }));
    return { credits };
  });

  // ---- All keys at once: the check after sign-in, and the key file --------------------------------------------------

  app.get('/api/me/integrations/check', auth, async (request) => checkKeys(request.account!.id));

  // The one way a saved key leaves the server, so it asks for the password again and answers only the encrypted file.
  app.post('/api/me/integrations/export', write, async (request) => {
    const b = asBody(request.body), me = request.account!.id;
    if (typeof b.password !== 'string' || typeof b.passphrase !== 'string' || b.passphrase.length > 500) throw new HttpError(400, 'invalid_request');
    if (b.passphrase.length < MIN_PASSPHRASE) throw new HttpError(400, 'weak_passphrase', `The passphrase needs at least ${MIN_PASSPHRASE} characters.`);
    // Which accounts to export; all when not said.
    if (b.accounts !== undefined && !(Array.isArray(b.accounts) && b.accounts.every((x) => typeof x === 'string'))) throw new HttpError(400, 'invalid_request');
    await confirmPassword(me, b.password);
    const { voice, snap, ai } = await savedKeys(me), keys = ai.filter((p) => p.key);
    const all: KeyValues = {
      ...(voice.key || voice.ownApiUrl ? { elevenlabs: { ...(voice.ownApiUrl ? { apiUrl: voice.ownApiUrl } : {}), ...(voice.key ? { key: voice.key } : {}) } } : {}),
      ...(snap.token || snap.repo ? { github: { ...(snap.repo ? { repo: snap.repo } : {}), ...(snap.branch ? { branch: snap.branch } : {}), ...(snap.token ? { token: snap.token } : {}) } } : {}),
      ...(keys.length ? { ai: Object.fromEntries(keys.map((p) => [p.id, p.key!])) } : {}),
    };
    const values = b.accounts ? pickKeys(all, new Set(b.accounts as IntegrationId[])) : all;
    if (!filledIds(values).length) throw new HttpError(400, 'nothing_to_export', 'No key is saved that could be exported.');
    return { file: await sealKeys(values, b.passphrase) };
  });

  // Opens a key file and gives its values back for the fields of the dialog. Nothing is saved here.
  app.post('/api/me/integrations/import', { ...auth, bodyLimit: MAX_KEY_FILE + 4096 }, async (request) => {
    const b = asBody(request.body);
    if (typeof b.passphrase !== 'string' || !b.passphrase || b.passphrase.length > 500) throw new HttpError(400, 'invalid_passphrase', 'Enter the passphrase of the file.');
    return { values: await openKeys(b.file, b.passphrase) };
  });

  // The Integrations dialog without a project (the account menu): this person's ElevenLabs plan.
  app.get('/api/me/integrations/plan', auth, async (request) => {
    const c = await voiceConfig(request.account!.id);
    if (!c.key) return { elevenlabs: { configured: false, reason: voiceOffReason(c) } };
    try {
      return { elevenlabs: { configured: true, plan: await new ElevenLabs(c.apiUrl, c.key).subscription() } };
    } catch (e) {
      return { elevenlabs: { configured: true, plan: null, planError: (e as Error).message } };
    }
  });

  // Whether the voice options in the studio are on, and why not: in a project (`?project=`) with its owner's account.
  app.get('/api/voices/status', auth, async (request) => {
    const me = request.account!.id;
    const asked = (request.query as { project?: string }).project;
    if (asked === undefined) {
      const c = await voiceConfig(me);
      return c.key ? { enabled: true } : { enabled: false, reason: voiceOffReason(c) };
    }
    const projectId = checkId(asked);
    await withDb((db) => accessTo(db, me, projectId));
    const c = await projectVoiceConfig(projectId, me);
    return c.key ? { enabled: true } : { enabled: false, reason: voiceOffReason(c, c.mine) };
  });
}

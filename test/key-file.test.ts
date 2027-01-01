import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { HttpError } from '../src/server/http.js';
import { setLlmFactory } from '../src/llm/index.js';
import { OpenRouter } from '../src/llm/openrouter.js';
import { llmKeyName } from '../src/llm/settings.js';
import { SNAPSHOT_REPO_TOKEN, putUserSetting } from '../src/settings/settings.js';
import { openKeys, sealKeys } from '../src/settings/key-file.js';
import { filledIds, pickKeys } from '../src/shared/key-file.js';
import { people } from './support/people.js';

const PASS = 'a long passphrase', ME = '/api/me/integrations';
const code = (c: string) => (e: any) => e.code === c;

describe('the key file', () => {
  const values = { elevenlabs: { key: 'sk_voice' }, github: { repo: 'ann/media', token: 'ghp_x' }, ai: { openai: 'sk-1' } };
  it('opens with its passphrase only, and shows no key', async () => {
    const f = await sealKeys(values, PASS);
    for (const k of ['sk_voice', 'ghp_x', 'sk-1', 'ann/media']) assert.ok(!JSON.stringify(f).includes(k));
    assert.deepEqual(await openKeys(JSON.parse(JSON.stringify(f)), PASS), values);
    await assert.rejects(openKeys(f, 'another passphrase'), code('key_file_closed'));
    await assert.rejects(openKeys({ ...f, data: `AAAA${f.data.slice(4)}` }, PASS), code('key_file_closed'));
    await assert.rejects(openKeys({ ...f, salt: 'x' }, PASS), code('key_file_damaged'));
    await assert.rejects(openKeys({ ...f, version: 2 }, PASS), code('key_file_version'));
    for (const no of [null, [], 'x', { type: 'other' }]) await assert.rejects(openKeys(no, PASS), code('not_a_key_file'));
  });
  it('gives only the accounts chosen', () => {
    assert.deepEqual(filledIds(values), ['elevenlabs', 'openai', 'github']);
    assert.deepEqual(pickKeys(values, new Set(['openai', 'anthropic'])), { ai: { openai: 'sk-1' } });
    assert.deepEqual(pickKeys(values, new Set(['github'])), { github: values.github });
    assert.deepEqual(pickKeys(values, new Set(filledIds(values))), values);
  });
  it('keeps only the fields it knows', async () => {
    const f = await sealKeys({ elevenlabs: { key: ' k ', x: 'y' }, github: { token: 5 }, ai: { openai: 'o', other: 'z' }, more: 1 } as any, PASS);
    assert.deepEqual(await openKeys(f, PASS), { elevenlabs: { key: 'k' }, ai: { openai: 'o' } });
  });
});

describe('the credit of OpenRouter', () => {
  const real = globalThis.fetch;
  afterEach(() => { globalThis.fetch = real; });
  const answers = (by: Record<string, [number, unknown]>) => { globalThis.fetch = (async (u: any) => { const [s, b] = by[new URL(String(u)).pathname.replace('/api/v1', '')]!; return new Response(JSON.stringify(b), { status: s }); }) as typeof fetch; };
  const no: [number, unknown] = [403, { error: { message: 'Only management keys can do this' } }];
  it('is the balance with a management key, else what the key\'s limit leaves', async () => {
    answers({ '/credits': [200, { data: { total_credits: 20, total_usage: 7.5 } }] });
    assert.deepEqual(await new OpenRouter('k').credit(), { of: 'account', left: 12.5, limit: null, resets: null });
    answers({ '/credits': no, '/key': [200, { data: { limit: 100, limit_remaining: 74.5, limit_reset: 'monthly' } }] });
    assert.deepEqual(await new OpenRouter('k').credit(), { of: 'key', left: 74.5, limit: 100, resets: 'monthly' });
    answers({ '/credits': no, '/key': [200, { data: { limit: null, limit_remaining: null, limit_reset: null } }] });
    assert.deepEqual(await new OpenRouter('k').credit(), { of: 'key', left: null, limit: null, resets: null });
    answers({ '/credits': [401, {}], '/key': [401, {}] });
    await assert.rejects(new OpenRouter('k').credit(), code('llm_key_invalid'));
  });
});

let app: FastifyInstance, p: Awaited<ReturnType<typeof people>>;
const run = Date.now().toString(36);
const refused = new Set<string>(), down = new Set<string>();
before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  p = await people(app, ['ann', 'bob', 'cat'], `keys.${run}`);
  setLlmFactory((provider) => ({
    ask: async () => { throw new Error('not used'); }, count: async () => null,
    check: async () => { if (refused.has(provider)) throw new HttpError(502, 'llm_key_invalid', 'No such key.'); if (down.has(provider)) throw new HttpError(504, 'llm_unreachable', 'Down.'); },
    ...(provider === 'openrouter' ? { credit: async () => ({ of: 'account' as const, left: 3, limit: null, resets: null }) } : {}),
  }));
});
after(async () => { setLlmFactory(null); await p.leave(); await app.close(); });

describe('the check after sign-in', () => {
  let project = '';
  const check = async (who = 'ann') => (await p.call(who, 'GET', `${ME}/check`)).body;
  it('leaves people alone who own no project', async () => {
    assert.equal((await p.call('nobody', 'GET', `${ME}/check`)).status, 401);
    assert.deepEqual(await check(), { open: false, none: false, problems: [] });
  });
  it('opens for an owner with no key, and not for a member', async () => {
    const made = await p.call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Keys ${run}`, language: 'en-US' });
    project = made.body.id;
    assert.equal((await p.call('ann', 'PUT', `/api/projects/${project}/members/${p.ids.bob}`, { role: 'editor' })).status, 200);
    assert.deepEqual(await check(), { open: true, none: true, problems: [] });
    assert.equal((await check('bob')).open, false);
  });
  it('names the keys that are refused, not services that are down', async () => {
    for (const provider of ['anthropic', 'openai']) assert.equal((await p.call('ann', 'PUT', `${ME}/ai`, { provider, key: `sk-${provider}` })).status, 200);
    assert.equal((await check()).open, false);
    down.add('openai');
    assert.equal((await check()).open, false);
    refused.add('anthropic');
    assert.deepEqual(await check(), { open: true, none: false, problems: [{ id: 'anthropic', name: 'Claude (Anthropic)', message: 'No such key.' }] });
    refused.clear(); down.clear();
    await withDb((db) => putUserSetting(db, p.ids.ann!, llmKeyName('openai'), 'v1:damaged'));
    assert.match((await check()).problems[0].message, /no longer be read/);
    await p.call('ann', 'PUT', `${ME}/ai`, { provider: 'openai', key: 'sk-openai' });
    await p.call('ann', 'PUT', `${ME}/snapshots`, { token: 'ghp_ann' });
    assert.match((await check()).problems[0].message, /no repository/);
    await withDb((db) => putUserSetting(db, p.ids.ann!, SNAPSHOT_REPO_TOKEN, null));
  });
  it('tells credits only where the provider does', async () => {
    await p.call('ann', 'PUT', `${ME}/ai`, { provider: 'openrouter', key: 'sk-or' });
    assert.deepEqual((await p.call('ann', 'GET', `${ME}/ai/credits`)).body.credits, { openrouter: { of: 'account', left: 3, limit: null, resets: null } });
    assert.deepEqual((await p.call('bob', 'GET', `${ME}/ai/credits`)).body.credits, {});
  });
  after(async () => { await p.call('ann', 'DELETE', `/api/projects/${project}`, { confirmTitle: `Keys ${run}` }); });
});

describe('export and import', () => {
  const password = 'Test-password-123!';
  it('needs the account password and a long passphrase, and gives back what was saved', async () => {
    await p.call('ann', 'PUT', `${ME}/snapshots`, { repo: 'ann/media', branch: 'main', token: 'ghp_ann' });
    const out = (body: object, who = 'ann') => p.call(who, 'POST', `${ME}/export`, body);
    assert.equal((await out({ password: 'wrong', passphrase: PASS })).body.error, 'wrong_password');
    assert.equal((await out({ password, passphrase: 'short' })).body.error, 'weak_passphrase');
    assert.equal((await out({ password, passphrase: PASS }, 'bob')).body.error, 'nothing_to_export');
    const r = await out({ password, passphrase: PASS });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(!/ghp_ann|sk-anthropic/.test(JSON.stringify(r.body)));
    const file = r.body.file;
    assert.equal((await p.call('bob', 'POST', `${ME}/import`, { file, passphrase: 'not this one' })).status, 400);
    const some = async (accounts: unknown) => out({ password, passphrase: PASS, accounts });
    const part = await p.call('bob', 'POST', `${ME}/import`, { file: (await some(['openai', 'github'])).body.file, passphrase: PASS });
    assert.deepEqual(part.body.values, { github: { repo: 'ann/media', branch: 'main', token: 'ghp_ann' }, ai: { openai: 'sk-openai' } }, 'only the chosen ones');
    assert.equal((await some([])).body.error, 'nothing_to_export');
    assert.equal((await some('openai')).status, 400);
    const v = await p.call('bob', 'POST', `${ME}/import`, { file, passphrase: PASS });
    assert.deepEqual(v.body.values, { github: { repo: 'ann/media', branch: 'main', token: 'ghp_ann' }, ai: { anthropic: 'sk-anthropic', openai: 'sk-openai', openrouter: 'sk-or' } });
    assert.equal((await p.call('bob', 'GET', `${ME}/snapshots`)).body.tokenSet, false, 'reading a file saves nothing');
  });
  it('stops guessing at the password', async () => {
    for (let i = 0; i < 8; i++) assert.equal((await p.call('cat', 'POST', `${ME}/export`, { password: 'x', passphrase: PASS })).status, 403);
    assert.equal((await p.call('cat', 'POST', `${ME}/export`, { password, passphrase: PASS })).status, 429);
  });
});

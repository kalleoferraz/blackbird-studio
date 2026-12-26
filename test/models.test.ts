import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { createUser, normalizeEmail } from '../src/auth/accounts.js';
import { llmModel, llmPrice, user } from '../src/db/schema.js';
import { setLlmFactory } from '../src/llm/index.js';
import { llmKeyName, projectModels } from '../src/llm/settings.js';
import { getUserSetting } from '../src/settings/settings.js';
import { listModels } from '../src/server/models.js';
import { chargedUsage, costOf, costParts, shareOut, formatMoney, formatRate, formatSum, type Price } from '../src/shared/llm.js';

const price: Price = { currency: 'USD', input: 4, cached: 0.2, cacheWrite: 5, output: 20, longFrom: null, long: null, webSearch: 10 };
describe('the cost of an answer', () => {
  it('charges each kind of token at its own rate', () => {
    assert.equal(costOf(price, { input: 1e6, cached: 1e6, cacheWrite: 1e6, output: 1e6, reasoning: 5e5, webSearches: 100 }), 4 + 0.2 + 5 + 20 + 1);
  });
  it('charges a rate that is not set like input', () => {
    assert.deepEqual(costParts(price, { input: 1e6, cached: 1e6, cacheWrite: 1e6, output: 1e6, reasoning: 5e5, webSearches: 100 }), { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20, webSearch: 1 });
    assert.deepEqual(shareOut(5, { input: 2, cacheRead: 0, cacheWrite: 0, output: 8, webSearch: 0 }), { input: 1, cacheRead: 0, cacheWrite: 0, output: 4, webSearch: 0 });
    assert.equal(costOf({ ...price, cached: null, cacheWrite: null }, { input: 0, cached: 1e6, cacheWrite: 1e6, output: 0, reasoning: null, webSearches: 0 }), 8);
  });
  it('charges a long prompt the long rates for all its tokens', () => {
    const p = { ...price, longFrom: 200_000, long: { input: 8, cached: 0.4, cacheWrite: 10, output: 30 } };
    const u = { input: 100_000, cached: 100_000, cacheWrite: 0, output: 1000, reasoning: null, webSearches: 0 };
    assert.equal(costOf(p, u).toFixed(4), '0.4400');
    assert.equal(costOf(p, { ...u, input: 100_001 }).toFixed(4), '0.8700');
  });
  it('counts Google\'s unreported cache writes, once they cost something', () => {
    const p: Price = { ...price, input: 4, cacheWrite: 5 }, u = { input: 9000, cached: 1000, cacheWrite: 0, output: 10, reasoning: null, webSearches: 0 };
    assert.deepEqual(chargedUsage('google', p, u), { ...u, input: 0, cacheWrite: 9000 });
    assert.equal(chargedUsage('google', { ...p, cacheWrite: null }, u), u);
    assert.equal(chargedUsage('google', p, { ...u, input: 3000 }).cacheWrite, 0, 'too short to be cached');
    assert.equal(chargedUsage('anthropic', p, u), u);
  });
  it('writes amounts', () => {
    assert.equal(formatMoney(0.0342, 'USD'), '$0.034');
    assert.equal(formatMoney(0.0022, 'USD'), '$0.0022');
    assert.equal(formatMoney(12.5, 'USD'), '$12.50');
    assert.equal(formatSum({ USD: 0.3 }), '$0.300');
    assert.equal(formatSum({}), '0');
    assert.deepEqual([8, 0.2, 0.075, 1.25].map((n) => formatRate(n)), ['$8', '$0.20', '$0.075', '$1.25']);
  });
});

let app: FastifyInstance;
const run = Date.now().toString(36);
const cookies: Record<string, string> = {};
const users: string[] = [];
async function call(who: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method, url, payload: payload as object, headers: { cookie: cookies[who] ?? '' } });
  return { status: res.statusCode, body: res.json() as any };
}
const adminWas = process.env.ADMIN_EMAIL;
before(async () => {
  await runMigrations();
  process.env.ADMIN_EMAIL = normalizeEmail(`boss.mod.${run}@t.test`)!;
  app = buildApp();
  await app.ready();
  for (const who of ['boss', 'ann']) {
    const email = `${who}.mod.${run}@t.test`;
    users.push((await withDb((db) => createUser(db, { email, displayName: who, password: 'Test-password-123!', mustChangePassword: false })))!.id);
    const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email, password: 'Test-password-123!' } });
    cookies[who] = String(res.headers['set-cookie']).split(';')[0]!;
  }
});
after(async () => {
  await withDb(async (db) => { await db.delete(llmModel).where(eq(llmModel.model, `m-${run}`)); for (const id of users) await db.delete(user).where(eq(user.id, id)); });
  if (adminWas === undefined) delete process.env.ADMIN_EMAIL; else process.env.ADMIN_EMAIL = adminWas;
  await app.close();
});

describe('the list of AI models', () => {
  let id = '';
  const put = (rows: object[]) => call('boss', 'PUT', '/api/admin/models', { rows });
  const body = () => ({ provider: 'anthropic', model: `m-${run}`, name: 'Test model', contextTokens: 1000, maxOutput: null, price });
  const mineOf = (r: { body: any }) => r.body.models.find((m: any) => m.id === id);
  const setPrice = async (p: object) => put([{ id, name: 'Test model', contextTokens: 1000, maxOutput: null, price: p }]);
  it('is the admin\'s', async () => {
    assert.equal((await call('ann', 'GET', '/api/admin/models')).status, 403);
    assert.equal((await call('ann', 'PUT', '/api/admin/models', { rows: [body()] })).status, 403);
  });
  it('takes a model with its price, once, and makes it available when ticked', async () => {
    const r = await put([body()]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const m = r.body.models.find((x: any) => x.model === `m-${run}`);
    id = m.id;
    assert.deepEqual([m.price.input, m.price.cached, m.enabled], [4, 0.2, false]);
    assert.equal((await put([body()])).body.error, 'model_exists');
    for (const bad of [{ ...body(), provider: 'nobody' }, { ...body(), model: 'a b' }, { ...body(), model: 'x', price: { ...price, input: -1 } }, { ...body(), model: 'x', price: undefined }]) assert.equal((await put([bad])).status, 400);
    assert.equal((await call('ann', 'PATCH', `/api/admin/models/${id}`, { enabled: true })).status, 403);
    const on = mineOf(await call('boss', 'PATCH', `/api/admin/models/${id}`, { enabled: true }));
    assert.deepEqual([on.enabled, on.lastUpdate], [true, m.lastUpdate]); // ticking it is no price update
  });
  it('keeps the price of the day when it changes', async () => {
    // As if the first price had been set two days ago.
    const before = new Date(Date.now() - 86_400_000);
    await withDb((db) => db.update(llmPrice).set({ validFrom: new Date(Date.now() - 2 * 86_400_000) }).where(eq(llmPrice.modelId, id)));
    const r = mineOf(await setPrice({ ...price, input: 3, longFrom: 200_000, long: { input: 6, output: 30 } }));
    assert.equal(r.price.currency, 'USD');
    assert.equal((await setPrice({ ...price, currency: 'EUR' })).body.error, 'invalid_currency');
    assert.deepEqual(r.price.long, { input: 6, cached: null, cacheWrite: null, output: 30 });
    const then = (await withDb((db) => listModels(db, before))).find((m) => m.id === id)!;
    assert.equal(then.price!.input, 4);
  });
  it('has one price per day: the same day replaces it', async () => {
    const rows = async () => (await withDb((db) => db.select().from(llmPrice).where(eq(llmPrice.modelId, id)))).length;
    assert.equal(await rows(), 2);
    assert.equal(mineOf(await setPrice({ ...price, input: 3.5 })).price.input, 3.5);
    assert.equal(await rows(), 2);
  });
  it('is offered to project owners, who set a key and choose', async () => {
    const AI = '/api/me/integrations/ai';
    const mine = async () => (await call('ann', 'GET', AI)).body.providers.find((x: any) => x.id === 'anthropic');
    assert.equal((await mine()).keySet, false);
    assert.equal((await mine()).models.find((m: any) => m.id === id).on, true);
    const project = (await call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `AI ${run}`, language: 'en-US' })).body.id;
    const usable = async () => (await withDb((db) => projectModels(db, project))).some((m) => m.id === id);
    assert.equal(await usable(), false, 'no key yet');
    const saved = await call('ann', 'PUT', AI, { provider: 'anthropic', key: 'sk-ant-secret' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.ok(!JSON.stringify(saved.body).includes('sk-ant-secret'));
    assert.ok(!(await withDb((db) => getUserSetting(db, users[1]!, llmKeyName('anthropic'))))!.includes('sk-ant-secret'));
    assert.equal(await usable(), true);
    const seen = (await call('ann', 'GET', `/api/projects/${project}/integrations`)).body.ai.find((x: any) => x.id === 'anthropic');
    assert.equal(seen.ready, true);
    assert.ok(seen.models.includes('Test model'));
    await call('ann', 'PUT', `${AI}/models/${id}`, { on: false });
    assert.equal((await mine()).models.find((m: any) => m.id === id).on, false);
    assert.equal(await usable(), false, 'switched off by the owner');
    await call('ann', 'PUT', `${AI}/models/${id}`, { on: true });
    assert.equal(await usable(), true);
    // The test uses the saved key, or the one typed.
    const tried: string[] = [];
    setLlmFactory((provider, key) => { tried.push(`${provider} ${key}`); return { check: async () => { if (key === 'bad') throw new Error('No.'); } } as any; });
    assert.equal((await call('ann', 'POST', `${AI}/test`, { provider: 'anthropic' })).body.ok, true);
    assert.deepEqual((await call('ann', 'POST', `${AI}/test`, { provider: 'anthropic', key: 'bad' })).body, { ok: false, message: 'No.' });
    setLlmFactory(null);
    assert.deepEqual(tried, ['anthropic sk-ant-secret', 'anthropic bad']);
    assert.equal((await call('ann', 'PUT', AI, { provider: 'nobody', key: 'x' })).status, 400);
    assert.equal((await call('ann', 'PUT', AI, { provider: 'openai', key: 'a\nb' })).status, 400);
    await call('ann', 'PUT', AI, { provider: 'anthropic', clearKey: true });
    assert.equal(await usable(), false);
    await call('ann', 'DELETE', `/api/projects/${project}`, { confirmTitle: `AI ${run}` });
  });
  it('knows every model with its price, and saves changed rows together', async () => {
    const sheet = (await call('boss', 'GET', '/api/admin/models')).body.models as any[];
    // The known models came with the migration, complete.
    for (const m of ['claude-fable-5-2', 'gpt-6.2-sol', 'gemini-3.8-flash']) { const x = sheet.find((s) => s.model === m); assert.ok(x?.lastUpdate && x.price, m); assert.equal(x.price.longFrom === null, x.price.long === null); }
    const carbon = sheet.find((s) => s.model === 'gemini-4-carbon');
    assert.deepEqual([carbon.price.input, carbon.price.cacheWrite, carbon.price.webSearch], [4, null, 14]);
    assert.equal((await withDb((db) => db.select().from(llmPrice))).filter((x) => x.validFrom > new Date()).length, 0, 'no price waits for a later day');
    assert.ok(!sheet.some((s) => s.model === 'gemini-4-argon'));
    const mine = sheet.find((m) => m.id === id);
    const row = { id, name: 'Renamed', contextTokens: 5000, maxOutput: null, price: { ...price, input: 2 } };
    const fresh = { provider: 'openai', model: `m-${run}`, name: 'Sheet model', contextTokens: null, maxOutput: null, price };
    // All or nothing, and the message names the row.
    const bad = await put([row, { ...fresh, price: { ...price, output: -1 } }]);
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /^Sheet model: /);
    assert.equal((await call('boss', 'GET', '/api/admin/models')).body.models.find((m: any) => m.id === id).name, 'Test model');
    const r = await put([row, fresh]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const sheetModel = r.body.models.find((m: any) => m.name === 'Sheet model');
    assert.deepEqual([mineOf(r).price.input, mineOf(r).name, sheetModel.enabled], [2, 'Renamed', false]);
    assert.ok(mineOf(r).lastUpdate > mine.lastUpdate);
    // Saving what is there already is no update.
    const was = r.body.models.find((m: any) => m.id === id);
    assert.equal((await put([row])).body.models.find((m: any) => m.id === id).lastUpdate, was.lastUpdate);
    // Any other field counts as an update too.
    const sized = (await put([{ ...row, contextTokens: 6000 }])).body.models.find((m: any) => m.id === id);
    assert.ok(sized.lastUpdate > was.lastUpdate);
    assert.ok(!(await call('boss', 'DELETE', `/api/admin/models/${sheetModel.id}`)).body.models.some((m: any) => m.id === sheetModel.id));
  });
  it('is deleted only when it is not available', async () => {
    assert.equal((await call('boss', 'DELETE', `/api/admin/models/${id}`)).body.error, 'model_available');
    assert.equal(mineOf(await call('boss', 'PATCH', `/api/admin/models/${id}`, { enabled: false })).enabled, false);
    assert.equal(mineOf(await call('boss', 'DELETE', `/api/admin/models/${id}`)), undefined);
  });
});

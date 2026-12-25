import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { newUlid } from '../src/db/ids.js';
import { llmModel, llmPrice } from '../src/db/schema.js';
import { people } from './support/people.js';

let app: FastifyInstance, p: Awaited<ReturnType<typeof people>>;
const run = Date.now().toString(36);
const modelId = newUlid();
const made: string[] = [];
const project = async (title: string) => { const id = (await p.call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `${title} ${run}`, language: 'pt-BR' })).body.id as string; made.push(id); return id; };
let book = '';
const url = () => `/api/projects/${book}/assistants`;

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  p = await people(app, ['ann', 'eva', 'rui', 'vic', 'leo', 'out'], `as${run}`);
  const now = new Date();
  await withDb(async (db) => {
    await db.insert(llmModel).values({ id: modelId, provider: 'anthropic', model: `as-${run}`, name: 'Test Opus', contextTokens: 100_000, maxOutput: 8000, enabled: true, createdAt: now, updatedAt: now });
    await db.insert(llmPrice).values({ id: newUlid(), modelId, validFrom: new Date(now.getTime() - 1000), currency: 'USD', input: 4, cached: 0.2, cacheWrite: 5, output: 20 });
  });
  book = await project('Book');
  for (const [who, role] of [['eva', 'editor'], ['rui', 'reviewer'], ['leo', 'viewer']]) assert.equal((await p.call('ann', 'PUT', `/api/projects/${book}/members/${p.ids[who!]}`, { role })).status, 200);
  const narrator = (await p.call('ann', 'GET', `/api/projects/${book}/characters`)).body.characters[0].id;
  assert.equal((await p.call('ann', 'PUT', `/api/projects/${book}/members/${p.ids.vic}`, { role: 'voice_actor', characterIds: [narrator] })).status, 200);
});
after(async () => {
  for (const id of made) { const t = (await p.call('ann', 'GET', `/api/projects/${id}`)).body?.title; if (t) await p.call('ann', 'DELETE', `/api/projects/${id}`, { confirmTitle: t }); }
  await withDb((db) => db.delete(llmModel).where(eq(llmModel.id, modelId)));
  await p.leave();
  await app.close();
});

const quill = () => ({ nickname: 'Quill', colour: '#7FA7C9', modelId, prompt: 'Prefer the smallest edit.', context: { script: true } });

describe('setting up assistants', () => {
  let id = '';
  it('needs a model that the owner can use', async () => {
    assert.equal((await p.call('ann', 'POST', url(), quill())).body.error, 'model_unavailable');
    await p.call('ann', 'PUT', '/api/me/integrations/ai', { provider: 'anthropic', key: 'sk-test' });
    const r = await p.call('ann', 'POST', url(), quill());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    id = r.body.id;
    assert.equal(r.body.assistants[0].model.name, 'Test Opus');
    assert.equal(r.body.assistants[0].problem, null);
    assert.equal((await p.call('ann', 'POST', url(), { ...quill(), nickname: 'quill' })).body.error, 'nickname_taken');
    assert.equal((await p.call('ann', 'POST', url(), { ...quill(), nickname: 'X', colour: 'red' })).status, 400);
  });

  it('is the owner\'s; the others see nickname and model, never the prompts', async () => {
    for (const who of ['eva', 'rui']) {
      const r = await p.call(who, 'GET', url());
      assert.equal(r.status, 200);
      assert.equal(r.body.owner, false);
      assert.deepEqual(Object.keys(r.body.assistants[0]).sort(), ['colour', 'id', 'model', 'nickname', 'problem']);
      assert.equal((await p.call(who, 'POST', url(), quill())).body.error, 'owner_only');
      assert.equal((await p.call(who, 'PATCH', `/api/assistants/${id}`, { prompt: 'x' })).body.error, 'owner_only');
      assert.equal((await p.call(who, 'PUT', `${url()}/prompts`, { project: 'x' })).body.error, 'owner_only');
    }
    for (const who of ['vic', 'leo']) assert.equal((await p.call(who, 'GET', url())).status, 403, who);
    assert.equal((await p.call('out', 'GET', url())).status, 404);
  });

  it('keeps a general prompt for the owner and one per project', async () => {
    const r = await p.call('ann', 'PUT', `${url()}/prompts`, { general: 'Never explain the plot.', project: '1950s harbour.' });
    assert.deepEqual(r.body.prompts, { general: 'Never explain the plot.', project: '1950s harbour.' });
    const other = await project('Other');
    assert.deepEqual((await p.call('ann', 'GET', `/api/projects/${other}/assistants`)).body.prompts, { general: 'Never explain the plot.', project: '' });
    const c = await p.call('ann', 'POST', `/api/projects/${other}/assistants/copy`, { fromProjectId: book });
    assert.deepEqual(c.body.assistants.map((a: any) => [a.nickname, a.prompt, a.context.script]), [['Quill', 'Prefer the smallest edit.', true]]);
    assert.equal((await p.call('ann', 'POST', `/api/projects/${other}/assistants/copy`, { fromProjectId: book })).body.assistants.length, 1, 'not twice');
  });

  it('says why an assistant cannot answer', async () => {
    const problem = async () => (await p.call('rui', 'GET', url())).body.assistants[0].problem;
    await p.call('ann', 'PUT', `/api/me/integrations/ai/models/${modelId}`, { on: false });
    assert.match(await problem(), /Integrations/);
    await p.call('ann', 'PUT', `/api/me/integrations/ai/models/${modelId}`, { on: true });
    await withDb((db) => db.update(llmModel).set({ enabled: false }).where(eq(llmModel.id, modelId)));
    assert.match(await problem(), /switched off by the admin/);
    await withDb((db) => db.update(llmModel).set({ enabled: true }).where(eq(llmModel.id, modelId)));
    assert.equal(await problem(), null);
  });

  it('edits and removes', async () => {
    const r = await p.call('ann', 'PATCH', `/api/assistants/${id}`, { nickname: 'Quill II', context: { script: false, parts: [], documents: [] } });
    assert.equal(r.body.assistants[0].nickname, 'Quill II');
    assert.equal((await p.call('ann', 'PATCH', `/api/assistants/${id}`, { context: { parts: [{ kind: 'cue', id }] } })).status, 400);
    assert.equal((await p.call('ann', 'DELETE', `/api/assistants/${id}`)).body.assistants.length, 0);
    assert.equal((await p.call('ann', 'PATCH', `/api/assistants/${id}`, { nickname: 'x' })).status, 404);
  });
});

// Private chats with assistants: the prompt queue, streaming, stopping, what it cost, and who may read them. The provider is a fake.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { newUlid } from '../src/db/ids.js';
import { aiMessage, aiRun, aiThread, llmModel, llmPrice, user } from '../src/db/schema.js';
import { setLlmFactory } from '../src/llm/index.js';
import { interruptLost, kickPrompts, promptsIdle } from '../src/llm/jobs.js';
import type { Answer, AskRequest } from '../src/llm/types.js';
import { HttpError } from '../src/server/http.js';
import { people } from './support/people.js';

let app: FastifyInstance, p: Awaited<ReturnType<typeof people>>;
const run = Date.now().toString(36), modelId = newUlid();
let book = '', quill = '', asked: AskRequest[] = [];
let reply: (r: AskRequest) => Promise<Partial<Answer>>;
const usage = { input: 1000, cached: 0, cacheWrite: 0, output: 100, reasoning: null, webSearches: 0 };
const say = (who: string, text: string, more: object = {}) => p.call(who, 'POST', `/api/assistants/${quill}/chat`, { text, ...more });
const chat = async (who: string) => (await p.call(who, 'GET', `/api/assistants/${quill}/chat`)).body.messages as any[];
const until = async (f: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('never happened'); };
/** An answer that says something and then waits until it is stopped. */
const endless = (text: string) => (r: AskRequest) => new Promise<never>((_, no) => { r.onText?.(text); r.signal!.addEventListener('abort', () => no(new Error('aborted'))); });

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  p = await people(app, ['ann', 'eva', 'vic'], `ch${run}`);
  const now = new Date();
  await withDb(async (db) => {
    await db.insert(llmModel).values({ id: modelId, provider: 'anthropic', model: `ch-${run}`, name: 'Test', contextTokens: 100_000, maxOutput: 8000, enabled: true, createdAt: now, updatedAt: now });
    await db.insert(llmPrice).values({ id: newUlid(), modelId, validFrom: new Date(now.getTime() - 1000), currency: 'USD', input: 4, cached: 0.2, cacheWrite: 5, output: 20 });
  });
  book = (await p.call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Chat ${run}`, language: 'pt-BR' })).body.id;
  await p.call('ann', 'PUT', `/api/projects/${book}/members/${p.ids.eva}`, { role: 'editor' });
  await p.call('ann', 'PUT', '/api/me/integrations/ai', { provider: 'anthropic', key: 'sk-test' });
  quill = (await p.call('ann', 'POST', `/api/projects/${book}/assistants`, { nickname: 'Quill', colour: '#7FA7C9', modelId, prompt: '' })).body.id;
  assert.ok(quill);
  setLlmFactory(() => ({ check: async () => {}, count: async () => null, ask: async (r) => { asked.push(r); const a = await reply(r); return { text: '', calls: [], stop: 'end', usage, raw: { provider: 'anthropic', content: null }, ...a } as Answer; } }));
});
beforeEach(() => { asked = []; reply = async (r) => { r.onText?.('Olá'); return { text: 'Olá.' }; }; });
after(async () => {
  setLlmFactory(null);
  await promptsIdle();
  await p.call('ann', 'DELETE', `/api/projects/${book}`, { confirmTitle: `Chat ${run}` });
  await withDb(async (db) => { await db.delete(aiRun).where(eq(aiRun.model, `ch-${run}`)); await db.delete(llmModel).where(eq(llmModel.id, modelId)); });
  await p.leave();
  await app.close();
});

const talk = (r: AskRequest) => r.turns.map((t) => (t.role === 'tool' ? '' : t.text)).join('\n');
describe('private chats', () => {
  it('keeps what was sent and received for a developer alone, in their own project, wherever the app runs', async () => {
    const live = { host: 'studio.example.com' }, last = async (who: string) => (await chat(who)).at(-1)!;
    const developer = (who: string, on: boolean) => withDb((db) => db.update(user).set({ developer: on }).where(eq(user.id, p.ids[who]!)));
    const trace = (who: string, id: string) => p.call(who, 'GET', `/api/ai-messages/${id}/trace`, undefined, live);
    reply = async (r) => { r.onSent?.({ system: 'Regras' }); return { text: 'Sim.', received: { text: 'Sim.' } } as any; };
    await say('ann', 'Zero'); await promptsIdle();
    const none = await last('ann');
    assert.equal(none.traced, false);
    assert.equal((await trace('ann', none.id)).body.error, 'developer_only');
    await developer('ann', true); await developer('eva', true);
    await p.call('ann', 'POST', `/api/assistants/${quill}/chat`, { text: 'Um' }, live); await promptsIdle();
    const m = await last('ann'), t = await trace('ann', m.id);
    assert.equal(m.traced, true);
    assert.deepEqual([t.body.request, t.body.response], [{ system: 'Regras' }, { text: 'Sim.' }]);
    assert.equal((await trace('eva', m.id)).status, 404, 'another person\'s chat');
    // A developer in someone else's project sees nothing, and their private chat is not kept for the owner.
    await say('eva', 'Dois'); await promptsIdle();
    const hers = await last('eva');
    assert.deepEqual([hers.traced, (await trace('eva', hers.id)).body.error], [false, 'developer_only']);
    assert.equal((await withDb((db) => db.select({ t: aiRun.traced }).from(aiRun).where(eq(aiRun.messageId, hers.id))))[0]!.t, false);
    const env = async (host: string, who = 'ann') => (await p.call(who, 'GET', '/api/env', undefined, { host })).body;
    assert.ok('commit' in await env('x.c35.airoapp.ai'), 'a developer sees the commit in the live app');
    await developer('ann', false); await developer('eva', false);
    assert.equal((await last('ann')).traced, false, 'no longer a developer');
    await withDb(async (db) => { await db.delete(aiThread).where(eq(aiThread.assistantId, quill)); await db.delete(aiRun).where(eq(aiRun.model, `ch-${run}`)); });
    assert.deepEqual([(await env('localhost:3000')).env, (await env('192.168.1.20:3000')).env, (await env('x.preview.c35.airoapp.ai')).env], ['local', 'local', 'preview']);
    assert.ok('commit' in await env('localhost:3000', 'nobody'));
    assert.deepEqual([await env('x.c35.airoapp.ai'), await env('x.c35.airoapp.ai', 'nobody')], [{ env: 'live' }, { env: 'live' }]);
  });

  it('answers, remembers the talk and records the cost', async () => {
    const r = await say('eva', 'Oi');
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.messages.length, 2);
    await promptsIdle();
    const m = await chat('eva');
    assert.deepEqual(m.map((x) => [x.kind, x.text, x.state]), [['user', 'Oi', 'done'], ['assistant', 'Olá.', 'done']]);
    assert.deepEqual([m[1].used.cost, m[1].used.currency, m[1].used.guessed], [0.006, 'USD', false]);
    assert.ok(Math.abs(Object.values(m[1].used.parts as Record<string, number>).reduce((x, y) => x + y, 0) - 0.006) < 1e-9, 'the parts add up');
    await say('eva', 'E agora?');
    await promptsIdle();
    assert.match(talk(asked[1]!), /Oi\n<\/message>\n\n<message from="Quill \(assistant\)">\nOlá\.\n<\/message>\n\(Tokens: [\d,]+ in, [\d,]+ out; \$[\d.]+\)\n\n<message from="The person">\nE agora\?/);
    const row = (await withDb((db) => db.select().from(aiRun).where(eq(aiRun.model, `ch-${run}`)).orderBy(asc(aiRun.createdAt))))[0]!;
    assert.deepEqual([row.userId, row.payerId, row.state], [p.ids.eva, p.ids.ann, 'done']);
  });

  it('is read by nobody else, not even the owner', async () => {
    assert.deepEqual(await chat('ann'), []);
    const id = (await chat('eva'))[1].id;
    for (const who of ['ann', 'vic']) for (const [method, path] of [['GET', ''], ['POST', '/stop'], ['POST', '/retry']] as const)
      assert.equal((await p.call(who, method, `/api/ai-messages/${id}${path}`, method === 'POST' ? {} : undefined)).status, 404, `${who} ${method} ${path}`);
    assert.equal((await say('vic', 'Oi')).status, 404);
  });

  it('shows the answer as it is written, takes one prompt at a time and can be stopped', async () => {
    reply = endless('Era uma vez');
    const id = (await say('eva', 'Conta')).body.answerId;
    await until(async () => (await p.call('eva', 'GET', `/api/ai-messages/${id}`)).body.text === 'Era uma vez');
    assert.equal((await say('eva', 'Mais')).body.error, 'thread_busy');
    assert.equal((await p.call('eva', 'POST', `/api/assistants/${quill}/chat/topic`, {})).body.error, 'thread_busy');
    assert.deepEqual((await p.call('eva', 'POST', `/api/ai-messages/${id}/stop`, {})).body, { stopped: true });
    await promptsIdle();
    const m = (await p.call('eva', 'GET', `/api/ai-messages/${id}`)).body;
    assert.deepEqual([m.state, m.text, m.used.guessed], ['stopped', 'Era uma vez', true]);
    assert.ok(m.used.cost > 0);
    // Another try: the same message, a run of its own.
    reply = async () => ({ text: 'Fim.' });
    assert.equal((await p.call('eva', 'POST', `/api/ai-messages/${id}/retry`, {})).status, 200);
    await promptsIdle();
    assert.deepEqual([(await p.call('eva', 'GET', `/api/ai-messages/${id}`)).body.text], ['Fim.']);
    assert.equal((await withDb((db) => db.select().from(aiRun).where(eq(aiRun.messageId, id)))).length, 2);
    assert.equal((await p.call('eva', 'POST', `/api/ai-messages/${id}/retry`, {})).body.error, 'not_open');
  });

  it('says what the provider said when it fails, at no cost', async () => {
    reply = async () => { throw new HttpError(502, 'llm_failed', 'Anthropic: no credit left.'); };
    const id = (await say('eva', 'Oi')).body.answerId;
    await promptsIdle();
    const m = (await p.call('eva', 'GET', `/api/ai-messages/${id}`)).body;
    assert.deepEqual([m.state, m.error, m.used], ['failed', 'Anthropic: no credit left.', null]);
  });

  it('starts afresh after a new topic', async () => {
    assert.equal((await p.call('eva', 'POST', `/api/assistants/${quill}/chat/topic`, {})).body.messages.at(-1).kind, 'topic');
    const twice = (await p.call('eva', 'POST', `/api/assistants/${quill}/chat/topic`, {})).body.messages;
    assert.notEqual(twice.at(-2).kind, 'topic');
    await say('eva', 'Outra coisa');
    await promptsIdle();
    assert.equal(talk(asked[0]!).match(/<message /g)!.length, 1);
    assert.ok(talk(asked[0]!).includes('Outra coisa'));
  });

  it('reads what is chosen for this chat, by its own person', async () => {
    const url = `/api/assistants/${quill}/chat`, system = () => asked[0]!.system.map((x) => x.text).join('\n') + talk(asked[0]!), reads = async (who: string) => (await p.call(who, 'GET', url)).body.reads;
    assert.equal((await p.call('eva', 'PATCH', url, { reads: { parts: [{ kind: 'cue', id: newUlid() }] } })).status, 400);
    assert.equal((await p.call('vic', 'PATCH', url, { reads: { script: true } })).status, 404);
    assert.equal(await reads('ann'), null, 'nothing chosen');
    assert.equal((await p.call('ann', 'PATCH', url, { reads: { script: true, notes: true } })).status, 200, 'also before the first message');
    assert.deepEqual([await reads('ann'), await reads('eva')], [{ script: true, parts: [], documents: [], notes: true }, null]);
    asked = []; await say('ann', 'Oi'); await promptsIdle();
    // Without the conversation and its costs, which grow.
    const whole = system(), rest = (t: string) => t.replace(/# Conversation[\s\S]*?# You/, '').replace(/# Costs[\s\S]*?# Now/, '');
    await p.call('ann', 'PATCH', url, { reads: { script: false } });
    asked = []; await say('ann', 'Oi'); await promptsIdle();
    assert.ok(rest(system()).length < rest(whole).length, 'less is read');
    assert.equal((await chat('ann')).length, 4, 'the talk stays');
  });

  it('reads another part of the script for one prompt', async () => {
    const chapter = (await p.call('ann', 'POST', `/api/projects/${book}/chapters`, { title: 'Um' }));
    assert.ok(chapter.status < 300, JSON.stringify(chapter.body));
    assert.equal((await say('eva', 'Oi', { context: { kind: 'none' } })).status, 201);
    await promptsIdle();
    // A code in an answer comes back with the part it names; one that names nothing does not.
    const id = (await p.call('ann', 'GET', `/api/projects/${book}/assistants/context`)).body.chapters.find((c: any) => c.name.endsWith('Um')).id as string;
    reply = async () => ({ text: `Veja [${id.slice(-6)}] e [ZZZZZZ].` });
    await say('eva', 'Onde?');
    await promptsIdle();
    const { refs } = (await p.call('eva', 'GET', `/api/assistants/${quill}/chat`)).body;
    assert.deepEqual([Object.keys(refs), refs[id.slice(-6)].kind, refs[id.slice(-6)].name], [[id.slice(-6)], 'chapter', 'Um']);
    assert.equal((await say('eva', 'Oi', { context: { kind: 'chapter', id: newUlid() } })).status, 404);
    assert.equal((await say('eva', 'Oi', { context: { kind: 'planet', id: newUlid() } })).status, 400);
  });

  it('estimates from least to most', async () => {
    const e = (await p.call('eva', 'POST', `/api/assistants/${quill}/chat/estimate`, { text: 'Quantas cenas?' })).body;
    assert.equal(e.currency, 'USD');
    assert.ok(e.low > 0 && e.high > e.low && !e.tooLong, JSON.stringify(e));
    for (const [side, whole] of [['least', e.low], ['most', e.high]] as const) assert.ok(Math.abs(Object.values(e[side].parts as Record<string, number>).reduce((x, y) => x + y, 0) - whole) < 1e-9, 'its parts add up');
    assert.ok(e.model === 'Test' && e.least.written === 0 && e.most.read === 0 && e.most.written === e.least.read);
  });

  it('marks what a restart cut off and never repeats it', async () => {
    const t = (await withDb((db) => db.select().from(aiThread).where(eq(aiThread.assistantId, quill))))[0]!;
    const messageId = newUlid(), id = newUlid(), now = new Date();
    await withDb(async (db) => {
      await db.insert(aiMessage).values({ id: messageId, threadId: t.id, kind: 'assistant', assistantId: quill, text: 'Era', state: 'running', createdAt: now, updatedAt: now });
      await db.insert(aiRun).values({ id, projectId: book, messageId, assistantId: quill, modelId, provider: 'anthropic', model: `ch-${run}`, context: { script: true, parts: [], documents: [] }, state: 'running', claimedBy: 'elsewhere:1', claimedAt: new Date(now.getTime() - 600_000), createdAt: now });
    });
    assert.ok(await interruptLost(false) >= 1);
    kickPrompts(); await promptsIdle();
    assert.equal(asked.length, 0);
    assert.equal((await p.call('eva', 'GET', `/api/ai-messages/${messageId}`)).body.state, 'interrupted');
  });

  it('loses the chats with the assistant, not the costs', async () => {
    assert.equal((await p.call('ann', 'DELETE', `/api/assistants/${quill}`)).status, 200);
    assert.equal((await withDb((db) => db.select().from(aiThread).where(eq(aiThread.assistantId, quill)))).length, 0);
    assert.ok((await withDb((db) => db.select().from(aiRun).where(eq(aiRun.model, `ch-${run}`)))).length > 5);
  });
});

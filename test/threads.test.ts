// Shared threads: several assistants per message, the lead, comments, threads made from messages and notes, estimates, limits. The provider is a fake.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { newUlid } from '../src/db/ids.js';
import { aiRun, aiThread, llmModel, llmPrice } from '../src/db/schema.js';
import { setLlmFactory } from '../src/llm/index.js';
import { promptsIdle } from '../src/llm/jobs.js';
import type { Answer, AskRequest } from '../src/llm/types.js';
import { people } from './support/people.js';

let app: FastifyInstance, p: Awaited<ReturnType<typeof people>>;
const run = Date.now().toString(36), modelId = newUlid();
let book = '', quill = '', moss = '', cue = '', asked: AskRequest[] = [];
let reply: (r: AskRequest) => Promise<Partial<Answer>>;
const usage = { input: 1000, cached: 0, cacheWrite: 0, output: 100, reasoning: null, webSearches: 0 };
const until = async (f: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('never happened'); };
/** An answer that says something and then waits until it is stopped. */
const endless = (text: string) => (r: AskRequest) => new Promise<never>((_, no) => { r.onText?.(text); r.signal!.addEventListener('abort', () => no(new Error('aborted'))); });

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  p = await people(app, ['ann', 'eva', 'rui', 'vic'], `th${run}`);
  const now = new Date();
  await withDb(async (db) => {
    await db.insert(llmModel).values({ id: modelId, provider: 'anthropic', model: `th-${run}`, name: 'Test', contextTokens: 100_000, maxOutput: 8000, enabled: true, createdAt: now, updatedAt: now });
    await db.insert(llmPrice).values({ id: newUlid(), modelId, validFrom: new Date(now.getTime() - 1000), currency: 'USD', input: 4, cached: 0.2, cacheWrite: 5, output: 20 });
  });
  book = (await p.call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Thread ${run}`, language: 'pt-BR' })).body.id;
  await p.call('ann', 'PUT', `/api/projects/${book}/members/${p.ids.eva}`, { role: 'editor' });
  await p.call('ann', 'PUT', '/api/me/integrations/ai', { provider: 'anthropic', key: 'sk-test' });
  quill = (await p.call('ann', 'POST', `/api/projects/${book}/assistants`, { nickname: 'Quill', colour: '#7FA7C9', modelId, prompt: '' })).body.id;
  moss = (await p.call('ann', 'POST', `/api/projects/${book}/assistants`, { nickname: 'Moss', colour: '#9EA663', modelId, prompt: '' })).body.id;
  assert.ok(quill && moss);
  await p.call('ann', 'PUT', `/api/projects/${book}/members/${p.ids.rui}`, { role: 'reviewer' });
  await p.call('ann', 'PUT', `/api/projects/${book}/members/${p.ids.vic}`, { role: 'viewer' });
  const segment = (await p.call('ann', 'GET', `/api/projects/${book}/story`)).body.chapters[0].segments[0].id;
  cue = (await p.call('ann', 'GET', `/api/segments/${segment}`)).body.scenes[0].cues[0].id;
  await p.call('ann', 'PATCH', `/api/cues/${cue}`, { text: 'O relógio de sal.' });
  setLlmFactory(() => ({ check: async () => {}, count: async () => null, ask: async (r) => { asked.push(r); const a = await reply(r); return { text: '', calls: [], stop: 'end', usage, raw: { provider: 'anthropic', content: null }, ...a } as Answer; } }));
});
beforeEach(() => { asked = []; reply = async (r) => { r.onText?.('Olá'); return { text: 'Olá.' }; }; });
after(async () => {
  setLlmFactory(null);
  await promptsIdle();
  await p.call('ann', 'DELETE', `/api/projects/${book}`, { confirmTitle: `Thread ${run}` });
  await withDb(async (db) => { await db.delete(aiRun).where(eq(aiRun.model, `th-${run}`)); await db.delete(llmModel).where(eq(llmModel.id, modelId)); });
  await p.leave();
  await app.close();
});


const threads = (who: string) => p.call(who, 'GET', `/api/projects/${book}/ai-threads`);
const start = (who: string, body: object) => p.call(who, 'POST', `/api/projects/${book}/ai-threads`, body);
const open = async (who: string, id: string) => (await p.call(who, 'GET', `/api/ai-threads/${id}`)).body;
const said = (r: AskRequest) => r.turns.map((t) => (t.role === 'tool' ? '' : t.text)).join('\n');
const system = (r: AskRequest) => `${r.system.map((s) => s.text).join('\n')}\n${said(r)}`;

describe('shared threads', () => {
  let id = '';
  it('asks several assistants at once; the lead answers last, having read the others', async () => {
    const order: string[] = [];
    reply = async (r) => { const who = system(r).match(/Your name is (\w+)/)![1]!; order.push(who); await new Promise((x) => setTimeout(x, who === 'Moss' ? 80 : 5)); return { text: `Sou ${who}.` }; };
    const r = await start('eva', { title: 'Ritmo', assistantIds: [quill, moss], leadId: quill, cueIds: [cue], text: 'Onde cortar?', to: [quill, moss] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    id = r.body.thread.id;
    await promptsIdle();
    assert.deepEqual(order, ['Moss', 'Quill']);
    const m = (await open('eva', id)).messages;
    assert.deepEqual(m.map((x: any) => [x.kind, x.text, x.asLead]), [['user', 'Onde cortar?', false], ['assistant', 'Sou Moss.', false], ['assistant', 'Sou Quill.', true]]);
    assert.ok(!said(asked[0]!).includes('Sou'));
    assert.match(said(asked[1]!), /<message from="Moss \(assistant\)">\nSou Moss\.\n<\/message>\n\(Tokens: 1,000 in, 100 out; \$0\.0060\)/);
    assert.ok(!said(asked[0]!).includes('# Costs'), 'nothing was spent yet');
    assert.match(said(asked[1]!), /You lead: answer the last request/);
    // Moss reads no script by itself, but the thread's cue is always there; people go by their role.
    assert.match(system(asked[0]!), /O relógio de sal\./);
    assert.match(said(asked[0]!), /<message from="Editor 1">/);
    assert.ok(!said(asked[0]!).includes('eva'));
  });

  it('lets the first assistant of a model go ahead; the others of it follow together once its answer begins', async () => {
    const more = await Promise.all(['Wren', 'Flint'].map(async (nickname) => (await p.call('ann', 'POST', `/api/projects/${book}/assistants`, { nickname, colour: '#7FA7C9', modelId, prompt: '' })).body.id));
    const started: string[] = [], go = new Map<string, () => void>();
    reply = async (r) => { const who = system(r).match(/Your name is (\w+)/)![1]!; started.push(who); await new Promise<void>((x) => go.set(who, x)); r.onBegin?.(); await new Promise<void>((x) => go.set(who, x)); return { text: who }; };
    const wait = () => new Promise((x) => setTimeout(x, 250));
    const t = (await start('ann', { text: 'Todos?', assistantIds: [moss, ...more], to: [moss, ...more] })).body.thread.id;
    await until(async () => started.length === 1); await wait();
    assert.deepEqual(started, ['Moss']);
    go.get('Moss')!(); // it begins
    await until(async () => started.length === 3);
    for (const who of ['Moss', 'Wren', 'Flint', 'Wren', 'Flint']) { go.get(who)!(); await wait(); }
    await promptsIdle();
    // The first one stopped before a word: the others do not wait for ever.
    started.length = 0; reply = async (r) => { started.push(system(r).match(/Your name is (\w+)/)![1]!); if (started.length === 1) return endless('')(r); return { text: 'Sim.' }; };
    const again = (await p.call('ann', 'POST', `/api/ai-threads/${t}/messages`, { text: 'De novo?', to: [moss, ...more] })).body.messages;
    await until(async () => started.length === 1); await wait();
    assert.equal(started.length, 1);
    await p.call('ann', 'POST', `/api/ai-messages/${again.find((m: any) => m.assistantId === moss && m.state !== 'done').id}/stop`, {});
    await until(async () => started.length === 3);
    await promptsIdle();
    // Those who waited never read the answer of the one before them, not even when it was finished by then.
    asked = []; reply = async (r) => ({ text: `Resposta de ${system(r).match(/Your name is (\w+)/)![1]}.` });
    await p.call('ann', 'POST', `/api/ai-threads/${t}/messages`, { text: 'Mais uma?', to: [moss, ...more] });
    await promptsIdle();
    assert.equal(asked.length, 3);
    for (const r of asked) assert.ok(!said(r).includes('Resposta de'));
    await p.call('ann', 'DELETE', `/api/ai-threads/${t}`);
    for (const x of more) await p.call('ann', 'DELETE', `/api/assistants/${x}`);
  });

  it('is open to everyone who may use the assistants, and to nobody else', async () => {
    const l = await threads('rui');
    assert.deepEqual([l.body.threads.length, l.body.threads[0].title, l.body.threads[0].unread, l.body.threads[0].cueIds], [1, 'Ritmo', 3, [cue]]);
    await open('rui', id);
    assert.equal((await threads('rui')).body.threads[0].unread, 0);
    assert.equal((await threads('vic')).status, 403);
    assert.equal((await p.call('vic', 'GET', `/api/ai-threads/${id}`)).status, 403);
    assert.equal((await p.call('vic', 'POST', `/api/ai-threads/${id}/messages`, { text: 'Oi' })).status, 403);
  });

  it('takes comments, even while an answer is written, and the assistants read them with the next prompt', async () => {
    reply = endless('Hum');
    await p.call('eva', 'POST', `/api/ai-threads/${id}/messages`, { text: 'E o fim?', to: [moss] });
    await until(async () => (await open('eva', id)).messages.at(-1).state === 'running');
    assert.equal((await p.call('rui', 'POST', `/api/ai-threads/${id}/messages`, { text: 'E eu?', to: [quill] })).body.error, 'thread_busy');
    assert.equal((await p.call('rui', 'POST', `/api/ai-threads/${id}/messages`, { text: 'O fim está bom.' })).status, 201);
    const writing = (await open('rui', id)).messages.find((m: any) => m.state === 'running');
    assert.equal((await p.call('rui', 'POST', `/api/ai-messages/${writing.id}/stop`, {})).status, 403); // a reviewer, and not their prompt
    assert.equal((await p.call('ann', 'POST', `/api/ai-messages/${writing.id}/stop`, {})).status, 200);
    await promptsIdle();
    asked = []; reply = async () => ({ text: 'Certo.' });
    await p.call('eva', 'POST', `/api/ai-threads/${id}/messages`, { text: 'Então?', to: [quill] });
    await promptsIdle();
    const talk = said(asked[0]!);
    assert.match(talk, /<message from="Reviewer 1">\nO fim está bom\./);
    assert.match(talk, /<message from="Moss \(assistant\)">\nHum/);
    assert.equal(asked[0]!.turns.at(-1)!.role, 'user');
    assert.match(talk, /<message from="Quill \(assistant\)">\nSou Quill\./);
    assert.ok(!talk.includes('You lead:')); // asked alone
    // What each assistant took, stopped answers too, and the whole; after what is cached, before the request.
    const paid = (await open('eva', id)).messages.filter((m: any) => m.used).slice(0, -1), sum = (k: string, who?: string) => paid.filter((m: any) => !who || m.assistantId === who).reduce((n: number, m: any) => n + m.used[k], 0);
    const table = talk.match(/# Costs\n\| Assistant \| Tokens In \| Tokens Out \| \$ \|\n\|---\|---\|---\|---\|\n([\s\S]*?)\n\n# Now/)![1]!.split('\n').map((l) => l.slice(2, -2).split(' | '));
    const row = (name: string, who?: string) => [name, sum('input', who).toLocaleString('en-US'), sum('output', who).toLocaleString('en-US')];
    assert.equal(paid.length, 3);
    assert.deepEqual(table.map((x) => x.slice(0, 3)), [row('Moss', moss), row('Quill', quill), row('Total for the thread')]);
    assert.ok(Math.abs(Number(table[2]![3]) - sum('cost')) < 0.001);
    assert.match(talk, /Hum[^<]*<\/message>\n\(Tokens: about /);
  });

  it('sends only what changed since', async () => {
    const all = await open('eva', id);
    await new Promise((r) => setTimeout(r, 3100));
    const now = (await open('eva', id)).now;
    await new Promise((r) => setTimeout(r, 50));
    const later = (await p.call('eva', 'GET', `/api/ai-threads/${id}?since=${encodeURIComponent(new Date().toISOString())}`)).body;
    assert.ok(now && all.messages.length > 5);
    assert.equal(later.messages.length, 0);
  });

  it('tells in the list how much was said and what each assistant took, as in the thread itself', async () => {
    const t = (await threads('eva')).body.threads.find((x: any) => x.id === id), page = await open('eva', id);
    assert.equal(t.messages, page.messages.filter((m: any) => !m.removed).length);
    assert.deepEqual(t.suggestions, { open: 0, accepted: 0, rejected: 0 });
    for (const a of [quill, moss]) {
      const used = page.messages.filter((m: any) => m.assistantId === a && m.used), x = t.each.find((y: any) => y.assistantId === a), sum = (k: string) => used.reduce((n: number, m: any) => n + m.used[k], 0);
      assert.deepEqual([x.input, x.cached, x.output, x.made], [sum('input'), sum('cached'), sum('output'), 0]);
      assert.ok(Math.abs(x.cost - sum('cost')) < 1e-9 && x.cost > 0);
    }
  });

  it('marks an answer as well done, for everyone, without making it unread', async () => {
    const all = await open('eva', id), answer = all.messages.find((m: any) => m.kind === 'assistant'), asking = all.messages.find((m: any) => m.kind === 'user');
    await open('rui', id);
    const put = (who: string, m: string, on: unknown) => p.call(who, 'POST', `/api/ai-messages/${m}/well-done`, { on });
    assert.equal(answer.wellDone, false);
    assert.equal((await put('vic', answer.id, true)).status, 403);
    assert.equal((await put('eva', asking.id, true)).status, 409, 'only answers');
    assert.equal((await put('eva', answer.id, 'yes')).status, 400);
    assert.equal((await put('eva', answer.id, true)).status, 200);
    assert.equal((await threads('rui')).body.threads.find((t: any) => t.id === id).unread, 0);
    const since = (await p.call('rui', 'GET', `/api/ai-threads/${id}?since=${encodeURIComponent(all.now)}`)).body.messages.find((m: any) => m.id === answer.id);
    assert.ok(since?.wellDone.by, 'whoever has the thread open sees it');
    assert.equal(since.at, answer.at);
    assert.equal((await put('ann', answer.id, true)).status, 200);
    assert.ok(Object.keys((await open('rui', id)).people).includes((await open('rui', id)).messages.find((m: any) => m.id === answer.id).wellDone.by), 'also of one who never wrote here');
    const share = async () => { const x = (await threads('rui')).body.threads.find((t: any) => t.id === id).each.find((y: any) => y.assistantId === answer.assistantId); return [x.liked, x.answers]; };
    const answers = (await open('rui', id)).messages.filter((m: any) => m.assistantId === answer.assistantId && m.state === 'done' && !m.removed && !m.movedAt).length;
    assert.deepEqual(await share(), [1, answers]);
    assert.equal((await put('rui', answer.id, false)).status, 200, 'anyone takes it back');
    assert.deepEqual(await share(), [0, answers]);
    assert.equal((await open('eva', id)).messages.find((m: any) => m.id === answer.id).wellDone, false);
  });

  it('removes a message, by its writer or an author, leaving a trace that assistants do not read', async () => {
    const m = (await open('rui', id)).messages.find((x: any) => x.text === 'O fim está bom.');
    assert.equal((await p.call('eva', 'DELETE', `/api/ai-messages/${m.id}`)).status, 403);
    const after = (await p.call('rui', 'DELETE', `/api/ai-messages/${m.id}`)).body.messages.find((x: any) => x.id === m.id);
    assert.deepEqual([after.text, after.removed], ['', true]);
    asked = [];
    await p.call('eva', 'POST', `/api/ai-threads/${id}/messages`, { text: 'E agora?', to: [moss] });
    await promptsIdle();
    assert.ok(!said(asked[0]!).includes('está bom'));
  });

  it('is set up by whoever started it, authors and editors', async () => {
    assert.equal((await p.call('rui', 'PATCH', `/api/ai-threads/${id}`, { title: 'X' })).status, 403);
    assert.equal((await p.call('ann', 'PATCH', `/api/ai-threads/${id}`, { leadId: newUlid() })).body.error, 'lead_not_in_team');
    const r = await p.call('ann', 'PATCH', `/api/ai-threads/${id}`, { title: 'Ritmo do porto', prompt: 'Só julgue.', assistantIds: [moss] });
    assert.deepEqual([r.body.thread.title, r.body.thread.leadId, r.body.thread.assistantIds], ['Ritmo do porto', null, [moss]]);
    asked = [];
    await p.call('eva', 'POST', `/api/ai-threads/${id}/messages`, { text: 'Siga.', to: [quill] }); // invited by being asked
    await promptsIdle();
    assert.match(system(asked[0]!), /Só julgue\./);
    assert.equal((await open('eva', id)).thread.assistantIds.length, 2);
  });

  it('is made from chosen messages of a private chat, the rest of which stays private', async () => {
    reply = async () => ({ text: 'Resposta.' });
    for (const text of ['Segredo', 'Corte aqui']) { await p.call('eva', 'POST', `/api/assistants/${quill}/chat`, { text }); await promptsIdle(); }
    const chat = (await p.call('eva', 'GET', `/api/assistants/${quill}/chat`)).body.messages;
    const some = chat.slice(2).map((m: any) => m.id);
    assert.equal((await start('ann', { messageIds: some })).status, 404); // not her chat
    const r = await start('eva', { messageIds: some, title: 'Do chat' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.thread.from, { assistantId: quill });
    const seen = await open('ann', r.body.thread.id);
    assert.deepEqual([seen.thread.origin, seen.thread.from], ['private', null]);
    assert.deepEqual(seen.messages.map((m: any) => m.text), ['Corte aqui', 'Resposta.']);
    assert.ok(seen.messages.every((m: any) => m.movedAt && !m.used)); // its cost is counted where it was written
    asked = [];
    await p.call('ann', 'POST', `/api/ai-threads/${r.body.thread.id}/messages`, { text: 'Continue', to: [quill] });
    await promptsIdle();
    assert.ok(!said(asked[0]!).includes('Segredo'));
    assert.ok((await p.call('eva', 'GET', `/api/assistants/${quill}/chat`)).body.threads.some((t: any) => t.id === r.body.thread.id));
  });

  it('is made from a note with its replies', async () => {
    const n = (await p.call('rui', 'POST', `/api/projects/${book}/notes`, { type: 'task', textMd: 'Rever o relógio.', target: { kind: 'cue', id: cue } })).body;
    await p.call('ann', 'POST', `/api/projects/${book}/notes`, { textMd: 'Concordo.', replyTo: n.id });
    const r = await start('eva', { noteId: n.id });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.messages.map((m: any) => m.text), ['Rever o relógio.', 'Concordo.']);
    assert.deepEqual([r.body.thread.noteId, r.body.thread.cueIds], [n.id, [cue]]);
    // Notes are read with the script when the thread is set to.
    assert.deepEqual(r.body.thread.reads, { script: false, parts: [], documents: [] });
    assert.deepEqual((await p.call('eva', 'PATCH', `/api/ai-threads/${r.body.thread.id}`, { reads: { script: true, notes: true } })).body.thread.reads, { script: true, parts: [], documents: [], notes: true });
    asked = [];
    await p.call('eva', 'POST', `/api/ai-threads/${r.body.thread.id}/messages`, { text: 'Ideias?', to: [moss] });
    await promptsIdle();
    assert.match(system(asked[0]!), /O relógio de sal\.\n\(Task, open: Rever o relógio\.\)\n\(Reply: Concordo\.\)/);
  });

  it('estimates each assistant and the whole', async () => {
    const e = (await p.call('eva', 'POST', `/api/ai-threads/${id}/estimate`, { text: 'E então?', to: [quill, moss] })).body;
    assert.equal(e.each.length, 2);
    assert.ok(Math.abs(e.totals[0].high - e.each[0].high - e.each[1].high) < 1e-9 && e.totals[0].low < e.totals[0].high);
    assert.deepEqual((await p.call('eva', 'POST', `/api/ai-threads/${id}/estimate`, { text: 'Oi', to: [] })).body.totals, []);
    const draft = await p.call('eva', 'POST', `/api/projects/${book}/ai-threads/estimate`, { text: 'Oi', assistantIds: [quill, moss], to: [quill, moss], leadId: quill, cueIds: [cue] });
    assert.ok(draft.body.each?.length === 2 && draft.body.totals[0].high > 0, JSON.stringify(draft.body));
  });

  it('shows the owner who spent what, and stops at the monthly limit', async () => {
    assert.equal((await p.call('eva', 'GET', `/api/projects/${book}/ai-usage`)).body.error, 'owner_only');
    const u = (await p.call('ann', 'GET', `/api/projects/${book}/ai-usage`)).body;
    const eva = u.rows.filter((r: any) => r.member === 'eva');
    assert.ok(eva.length === 2 && eva.every((r: any) => r.cost > 0 && r.prompts > 0));
    assert.ok(!JSON.stringify(u).includes('Segredo'));
    assert.equal((await p.call('ann', 'PUT', '/api/me/ai-limits', { USD: u.spent.USD })).status, 200);
    assert.equal((await p.call('eva', 'POST', `/api/ai-threads/${id}/messages`, { text: 'Mais', to: [moss] })).body.error, 'ai_limit');
    assert.equal((await p.call('eva', 'POST', `/api/assistants/${quill}/chat`, { text: 'Mais' })).body.error, 'ai_limit');
    assert.equal((await p.call('eva', 'POST', `/api/ai-threads/${id}/messages`, { text: 'Um comentário' })).status, 201);
    await p.call('ann', 'PUT', '/api/me/ai-limits', {});
  });

  it('keeps every amount from a member the project hides prices from, and from the assistants they ask', async () => {
    const set = (who: string, whom: string, costs: string) => p.call(who, 'PUT', `/api/projects/${book}/members/${p.ids[whom]}/costs`, { costs });
    assert.equal((await set('rui', 'eva', 'hide')).status, 403);
    assert.equal((await set('eva', 'eva', 'show')).body.error, 'own_costs');
    assert.equal((await set('eva', 'ann', 'hide')).body.error, 'is_owner');
    assert.equal((await set('eva', 'rui', 'no')).status, 400);
    const t = (await start('ann', { text: 'Quanto?', assistantIds: [quill], to: [quill] })).body.thread.id;
    await promptsIdle();
    const used = async (who: string) => (await open(who, t)).messages.at(-1).used, guess = async (who: string) => (await p.call(who, 'POST', `/api/ai-threads/${t}/estimate`, { text: 'E agora?', to: [quill] })).body;
    assert.ok((await used('rui')).cost > 0);
    assert.ok((await guess('rui')).each[0].high > 0);
    assert.equal((await set('eva', 'rui', 'hide')).status, 200);
    assert.equal((await p.call('rui', 'GET', `/api/projects/${book}`)).body.costs, 'hide');
    assert.equal((await p.call('ann', 'GET', `/api/projects/${book}/members`)).body.members.find((m: any) => m.userId === p.ids.rui).costs, 'hide');
    assert.equal(await used('rui'), null);
    assert.ok((await threads('rui')).body.threads.every((x: any) => x.each.every((e: any) => e.cost === 0 && e.currency === null)));
    assert.ok((await p.call('rui', 'GET', `/api/projects/${book}/assistants`)).body.assistants.every((a: any) => a.model.price === null && !a.problem));
    const g = await guess('rui');
    assert.deepEqual([g.each[0].low, g.each[0].high, g.totals[0].high], [0, 0, 0]);
    assert.ok(g.each[0].most.input + g.each[0].most.written > 0, 'the size stays');
    assert.deepEqual((await p.call('rui', 'GET', `/api/projects/${book}/voices/costs`)).body.prices, {});
    asked = [];
    await p.call('rui', 'POST', `/api/ai-threads/${t}/messages`, { text: 'E agora?', to: [quill] });
    await promptsIdle();
    assert.ok(!JSON.stringify(asked[0]).includes('$0.'));
    await p.call('ann', 'POST', `/api/ai-threads/${t}/messages`, { text: 'E agora?', to: [quill] });
    await promptsIdle();
    assert.match(JSON.stringify(asked[1]), /\$0\./);
    assert.equal((await set('ann', 'rui', 'show')).status, 200);
    assert.ok((await used('rui')).cost > 0);
    assert.equal((await set('ann', 'rui', 'wanted')).status, 200);
  });

  it('reads a hidden scene when it was started on that scene', async () => {
    const st = (await p.call('ann', 'GET', `/api/projects/${book}/story`)).body.chapters[0].segments[0], made = await p.call('ann', 'POST', `/api/segments/${st.id}/scenes`, { label: 'Escondida' });
    const sc = made.body.created, c = await p.call('ann', 'POST', `/api/scenes/${sc}/cues`, { type: 'speech', text: 'Ninguém sabe.' });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    await p.call('ann', 'PATCH', `/api/scenes/${sc}`, { hidden: true });
    const begin = async (reads: object) => { asked = []; const r = await p.call('ann', 'POST', `/api/projects/${book}/ai-threads`, { text: 'E isto?', assistantIds: [quill], to: [quill], cueIds: [c.body.created], reads }); assert.equal(r.status, 201, JSON.stringify(r.body)); await promptsIdle(); await p.call('ann', 'DELETE', `/api/ai-threads/${r.body.thread.id}`); return JSON.stringify([asked[0]!.system, asked[0]!.turns]); };
    assert.ok((await begin({ hidden: [sc], notes: true })).includes('Ninguém sabe.'));
    assert.ok(!(await begin({ script: true })).includes('Ninguém sabe.'), 'its cues alone do not open it');
    await p.call('ann', 'DELETE', `/api/scenes/${sc}`);
  });

  it('is removed by an author, or by whoever started it while nobody else wrote there', async () => {
    const start = async (who: string) => (await p.call(who, 'POST', `/api/projects/${book}/ai-threads`, { text: 'Só minha.', assistantIds: [] })).body.thread.id;
    const own = await start('rui'), talked = await start('rui');
    assert.equal((await p.call('eva', 'DELETE', `/api/ai-threads/${own}`)).status, 403);
    assert.equal((await open('rui', own)).canRemoveThread, true);
    assert.equal((await p.call('rui', 'DELETE', `/api/ai-threads/${own}`)).status, 200);
    assert.equal((await p.call('rui', 'GET', `/api/ai-threads/${own}`)).status, 404);
    await p.call('eva', 'POST', `/api/ai-threads/${talked}/messages`, { text: 'Minha também.', to: [quill] });
    assert.equal((await p.call('ann', 'DELETE', `/api/ai-threads/${talked}`)).body.error, 'thread_busy');
    await promptsIdle();
    assert.equal((await p.call('rui', 'DELETE', `/api/ai-threads/${talked}`)).status, 403);
    const spent = async () => (await p.call('ann', 'GET', `/api/projects/${book}/ai-usage`)).body.spent.USD, before = await spent();
    assert.equal((await p.call('ann', 'DELETE', `/api/ai-threads/${talked}`)).status, 200);
    assert.equal(await spent(), before, 'what it cost stays');
  });

  it('stands in the list of other editions too, for who may use the assistants there', async () => {
    const original = (await p.call('ann', 'GET', `/api/projects/${book}/editions`)).body.editions[0].id as string;
    const made = await p.call('ann', 'POST', `/api/projects/${book}/editions`, { source: original, title: `Tide ${run}`, language: 'en-US' });
    assert.equal(made.status, 201);
    const other = (await p.call('ann', 'GET', `/api/projects/${book}/editions`)).body.editions.find((e: any) => e.id !== original).id as string;
    const here = (await p.call('ann', 'POST', `/api/projects/${book}/ai-threads`, { text: 'Lontra daqui', assistantIds: [] })).body.thread.id as string;
    const there = (await p.call('ann', 'POST', `/api/projects/${book}/ai-threads`, { text: 'Otter over there', assistantIds: [], edition: other })).body.thread.id as string;
    const list = async (who: string, ed: string) => { const b = (await p.call(who, 'GET', `/api/projects/${book}/ai-threads?edition=${ed}`)).body, pick = (l: any[]) => l.filter((t) => t.id === here || t.id === there).map((t) => [t.id, t.editionId]); return [pick(b.threads), pick(b.others)]; };
    assert.deepEqual(await list('ann', original), [[[here, original]], [[there, other]]]);
    assert.deepEqual(await list('ann', other), [[[there, other]], [[here, original]]]);
    assert.deepEqual(await list('eva', original), [[[here, original]], []], 'an editor of the original has no role in the other edition');
    const find = async (who: string, q: string) => (await p.call(who, 'GET', `/api/projects/${book}/ai-threads/search?q=${q}&edition=${original}`)).body.ids;
    assert.deepEqual([await find('ann', 'otter'), await find('ann', 'lontra'), await find('eva', 'otter')], [[there], [here], []]);
    for (const x of [here, there]) await p.call('ann', 'DELETE', `/api/ai-threads/${x}`);
  });

  it('is found by words of its messages and of the parts it names, in any order and in part', async () => {
    const code = `[${cue.slice(-6)}]`, make = async (text: string, more: object = {}) => (await p.call('ann', 'POST', `/api/projects/${book}/ai-threads`, { text, assistantIds: [], ...more })).body.thread.id as string;
    const named = await make(`Zebras olham para ${code}`), about = await make('Girafas também', { cueIds: [cue] }), titled = await make('Nada', { title: 'Coração valente' });
    const find = async (words: string, who = 'eva') => (await p.call(who, 'GET', `/api/projects/${book}/ai-threads/search?q=${encodeURIComponent(words)}`)).body.ids as string[];
    const among = async (words: string) => { const ids = await find(words); return [named, about, titled].map((x) => ids.includes(x)); };
    assert.deepEqual(await among('olham ZEBRA'), [true, false, false]);
    assert.deepEqual(await among('sal relogio'), [true, true, false], 'the text of the cue, without its accent');
    assert.deepEqual(await among('irafa ógio'), [false, true, false]);
    assert.deepEqual(await among('coracao val'), [false, false, true]);
    assert.deepEqual(await among('zebra coracao'), [false, false, false], 'every word in one thread');
    assert.deepEqual(await among(cue.slice(-6)), [false, false, false], 'not by codes');
    assert.deepEqual([await find('  '), await find('%')], [[], []]);
    assert.equal((await p.call('vic', 'GET', `/api/projects/${book}/ai-threads/search?q=zebra`)).status, 403);
    for (const x of [named, about, titled]) await p.call('ann', 'DELETE', `/api/ai-threads/${x}`);
  });

  it('keeps the words of a removed assistant', async () => {
    assert.equal((await p.call('ann', 'DELETE', `/api/assistants/${moss}`)).status, 200);
    const t = await open('eva', id);
    assert.deepEqual([t.assistants[moss].nickname, t.assistants[moss].removed, t.thread.assistantIds.includes(moss)], ['Moss', true, false]);
    assert.ok((await withDb((db) => db.select().from(aiThread).where(eq(aiThread.id, id)))).length === 1);
  });
});

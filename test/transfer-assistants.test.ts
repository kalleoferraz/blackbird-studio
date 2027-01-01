import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { newUlid } from '../src/db/ids.js';
import { aiMessage, aiRun, aiThread, aiThreadAssistant, aiThreadCue, assistant, llmModel, llmPrice } from '../src/db/schema.js';
import { buildSnapshotFiles } from '../src/snapshot/build.js';
import { readProjectRows } from '../src/snapshot/save.js';
import { buildBundle } from '../src/server/transfer.js';
import { people } from './support/people.js';

let app: FastifyInstance, p: Awaited<ReturnType<typeof people>>, book = '', copy = '', file: any;
const run = Date.now().toString(36), models = [newUlid(), newUlid()], made: [string, string][] = [];
const ids: Record<string, string> = {};
const ok = async (who: string, method: string, url: string, body?: object) => { const r = await p.call(who, method, url, body); assert.ok(r.status < 300, `${method} ${url}: ${JSON.stringify(r.body)}`); return r.body; };

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  p = await people(app, ['ann', 'bea', 'cy'], `ta${run}`);
  const now = new Date();
  await withDb(async (db) => {
    for (const [i, id] of models.entries()) {
      await db.insert(llmModel).values({ id, provider: 'anthropic', model: `ta${i}-${run}`, name: `Model ${i}`, contextTokens: 100_000, maxOutput: 8000, enabled: true, createdAt: now, updatedAt: now });
      await db.insert(llmPrice).values({ id: newUlid(), modelId: id, validFrom: new Date(now.getTime() - 1000), currency: 'USD', input: 4, cached: 0.2, cacheWrite: 5, output: 20 });
    }
  });
  await ok('ann', 'PUT', '/api/me/integrations/ai', { provider: 'anthropic', key: 'sk-secret-key' });
  book = (await ok('ann', 'POST', '/api/projects', { type: 'audiobook', title: `AI ${run}`, language: 'pt-BR' })).id; made.push(['ann', book]);
  await ok('ann', 'PUT', `/api/projects/${book}/members/${p.ids.bea}`, { role: 'author' });
  const chapter = (await ok('ann', 'GET', `/api/projects/${book}/story`)).chapters[0];
  ids.segment = (await ok('ann', 'POST', `/api/chapters/${chapter.id}/segments`, { title: 'Second' })).created;
  ids.scene = (await ok('ann', 'POST', `/api/segments/${ids.segment}/scenes`, { label: 'Dawn' })).created;
  const group = (await ok('ann', 'GET', `/api/projects/${book}/documents`)).groups[0];
  ids.doc = (await ok('ann', 'POST', `/api/document-groups/${group.id}/documents`, { title: 'Harbour' })).created;
  const base = { colour: '#7FA7C9', prompt: 'Prefer the smallest edit.' };
  await ok('ann', 'POST', `/api/projects/${book}/assistants`, { ...base, nickname: 'Quill', modelId: models[0] });
  await ok('ann', 'POST', `/api/projects/${book}/assistants`, { ...base, nickname: 'Moss', modelId: models[1], prompt: '' });
  ids.cue = (await ok('ann', 'GET', `/api/segments/${chapter.segments[0].id}`)).scenes[0].cues[0]?.id
    ?? (await ok('ann', 'POST', `/api/scenes/${ids.scene}/cues`, { type: 'speech', textMd: 'The tide.' })).created;
  const gone = (await ok('ann', 'POST', `/api/projects/${book}/assistants`, { ...base, nickname: 'Gone', modelId: models[0] })).id;
  // Talks, written as the app would have left them: a private chat each of ann and bea, and a shared thread made from ann's.
  await withDb(async (db) => {
    const bots = await db.select().from(assistant).where(eq(assistant.projectId, book)), id = (n: string) => bots.find((b) => b.nickname === n)!.id;
    const edition = (await ok('ann', 'GET', `/api/projects/${book}/editions`)).editions[0].id, at = (n: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, n));
    const talk = async (t: Partial<typeof aiThread.$inferInsert>, n: number) => { const x = newUlid(); await db.insert(aiThread).values({ id: x, projectId: book, kind: 'private', createdAt: at(n), updatedAt: at(n + 5), ...t }); return x; };
    const say = async (threadId: string, n: number, m: Partial<typeof aiMessage.$inferInsert>) => { const x = newUlid(); await db.insert(aiMessage).values({ id: x, threadId, kind: 'user', text: '', createdAt: at(n), updatedAt: at(n), ...m }); return x; };
    const paid = (messageId: string, n: number) => db.insert(aiRun).values({ id: newUlid(), projectId: book, messageId, assistantId: id('Quill'), userId: p.ids.ann!, payerId: p.ids.ann!, editionId: edition, modelId: models[0]!, provider: 'anthropic', model: 'm', context: { script: true, parts: [], documents: [] }, state: 'done', input: 100, output: 20, currency: 'USD', cost: 0.5, costParts: { input: 0.1, cacheRead: 0, cacheWrite: 0, output: 0.4, webSearch: 0 }, createdAt: at(n), finishedAt: at(n) });
    const mine = await talk({ userId: p.ids.ann!, assistantId: id('Quill'), context: { script: true, parts: [], documents: [], notes: true, characters: false } }, 0);
    const q = await say(mine, 1, { userId: p.ids.ann!, text: 'Ann in private.', focusCueId: ids.cue });
    await paid(await say(mine, 2, { kind: 'assistant', assistantId: id('Quill'), promptId: q, text: `See [${ids.cue!.slice(-6)}] and [${ids.scene!.slice(-6)}], not [ZZZZZZ].`,
      suggestions: [{ no: 1, action: 'edit', part: 'cue', link: `[${ids.cue!.slice(-6)}]`, property: 'text', value: 'Now.', type: '', character: '', place: 'none', beside: '', newCode: '', reason: 'Short.', was: 'Then.', state: 'accepted', by: p.ids.ann, at: '2026-12-20T10:00:00.000Z' }] }), 2);
    await say(mine, 3, { kind: 'topic', userId: p.ids.ann! });
    const hers = await talk({ userId: p.ids.bea!, assistantId: id('Quill') }, 0);
    await say(hers, 1, { userId: p.ids.bea!, text: 'Bea in private.' });
    const shared = await talk({ kind: 'shared', editionId: edition, title: 'The tide', prompt: 'Be brief.', leadId: id('Moss'), startedBy: p.ids.ann!, origin: 'private', fromThreadId: mine,
      context: { script: false, parts: [{ kind: 'scene', id: ids.scene! }, { kind: 'chapter', id: chapter.id }, { kind: 'segment', id: newUlid() }], documents: [ids.doc!, newUlid()], hidden: [ids.scene!] } }, 10);
    await db.insert(aiThreadAssistant).values(['Quill', 'Moss'].map((n) => ({ threadId: shared, assistantId: id(n) })));
    await db.insert(aiThreadCue).values({ threadId: shared, cueId: ids.cue! });
    const b = await say(shared, 11, { userId: p.ids.bea!, text: 'Bea asks.' });
    await say(shared, 12, { kind: 'assistant', assistantId: id('Gone'), promptId: b, text: 'From one who left.' });
    await say(shared, 13, { kind: 'assistant', assistantId: id('Moss'), promptId: b, asLead: true, text: '', state: 'running' });
    await say(shared, 14, { userId: p.ids.ann!, text: '', removedAt: at(15) });
  });
  await ok('ann', 'DELETE', `/api/assistants/${gone}`);
  await ok('ann', 'PUT', `/api/projects/${book}/assistants/prompts`, { general: 'Only for ann.', project: '1950s harbour.', editions: { [(await ok('ann', 'GET', `/api/projects/${book}/editions`)).editions[0].id]: 'Words of the coast.' } });
});
after(async () => {
  for (const [who, id] of made) { const t = (await p.call(who, 'GET', `/api/projects/${id}`)).body?.title; if (t) await p.call(who, 'DELETE', `/api/projects/${id}`, { confirmTitle: t }); }
  await withDb((db) => db.delete(llmModel).where(inArray(llmModel.id, models)));
  await p.leave();
  await app.close();
});

describe('assistants in an exported project', () => {
  it('are in the owner\'s export, without ids, keys or the general prompt', async () => {
    file = JSON.parse(JSON.stringify(await withDb((db) => buildBundle(db, book, p.ids.ann))));
    assert.equal(file.ai.prompt, '1950s harbour.');
    assert.deepEqual(file.ai.editionPrompts, [{ edition: 0, prompt: 'Words of the coast.' }]);
    assert.deepEqual(file.ai.assistants.map((a: any) => a.nickname), ['Quill', 'Moss', 'Gone']);
    assert.equal(file.ai.assistants[2].removed, true);
    assert.deepEqual(file.ai.threads[0].reads, { script: true, notes: true, characters: false, parts: [], documents: [] });
    const { parts, documents } = file.ai.threads[1].reads; // what no longer exists is left out
    assert.deepEqual(parts.map((x: any) => [x.kind, x.path.length]), [['scene', 3], ['chapter', 1]]);
    assert.equal(documents.length, 1);
    const text = JSON.stringify(file);
    for (const no of ['sk-secret', 'Only for ann', models[0]!, ids.scene!, ids.doc!, ids.cue!.slice(-6), 'Bea in private']) assert.ok(!text.includes(no), no);
  });

  it('come with the talks the exporter can read, parts of the script named by place', async () => {
    const [mine, shared] = file.ai.threads;
    assert.equal(file.ai.threads.length, 2);
    assert.equal(mine.with, 0);
    assert.match(mine.messages[1].text, /^See \[cue:0\/[\d.]+\] and \[scene:0\/[\d.]+\], not \[ZZZZZZ\]\.$/);
    assert.match(mine.messages[1].suggestions[0].link, /^\[cue:0\/[\d.]+\]$/);
    assert.ok(!('by' in JSON.parse(JSON.stringify(mine.messages[1].suggestions[0]))), 'members are not in the file');
    assert.deepEqual([shared.team, shared.lead, shared.from, shared.about.length], [[0, 1], 1, 0, 1]);
    assert.deepEqual(shared.messages.map((m: any) => m.mine), [false, undefined, undefined, true]);
    assert.equal(shared.messages[2].state, 'interrupted', 'an answer still under way');
  });

  it('are without prompts in a co-author\'s export, with their own private chat', async () => {
    const theirs: any = await withDb((db) => buildBundle(db, book, p.ids.bea)), text = JSON.stringify(theirs);
    assert.deepEqual(Object.keys(theirs.ai.assistants[0]).sort(), ['colour', 'model', 'nickname']);
    for (const no of ['smallest edit', '1950s', 'Ann in private']) assert.ok(!text.includes(no), no);
    assert.ok(text.includes('Bea in private'));
  });

  it('come back in an imported project, reading the same parts there', async () => {
    copy = (await ok('cy', 'POST', '/api/projects/import', { file, repoFolder: `AI copy ${run}` })).id; made.push(['cy', copy]);
    const v = await ok('cy', 'GET', `/api/projects/${copy}/assistants`);
    assert.equal(v.prompts.project, '1950s harbour.');
    assert.deepEqual(v.assistants.map((a: any) => [a.nickname, a.model.name, a.colour, a.prompt]), [['Quill', 'Model 0', '#7FA7C9', 'Prefer the smallest edit.'], ['Moss', 'Model 1', '#7FA7C9', '']]);
    assert.ok(v.assistants[0].problem, 'cy has no key yet');
    const story = await ok('cy', 'GET', `/api/projects/${copy}/story`), sg = story.chapters[0].segments.find((s: any) => s.title === 'Second');
    const own = (await ok('cy', 'GET', `/api/projects/${copy}/ai-threads`)).threads[0].reads;
    assert.deepEqual(own.parts, [{ kind: 'scene', id: sg.scenes.find((s: any) => s.label === 'Dawn').id }, { kind: 'chapter', id: story.chapters[0].id }]);
    const docs = (await ok('cy', 'GET', `/api/projects/${copy}/documents`)).groups.flatMap((g: any) => g.documents);
    assert.deepEqual(own.hidden, [sg.scenes.find((s: any) => s.label === 'Dawn').id]);
    assert.deepEqual(own.documents, [docs.find((d: any) => d.title === 'Harbour').id]);
    // The talks: cy's now where they were the exporter's, without a name where they were someone else's.
    const quill = v.assistants[0].id, chat = await ok('cy', 'GET', `/api/assistants/${quill}/chat`);
    assert.deepEqual(chat.messages.map((m: any) => m.kind), ['user', 'assistant', 'topic']);
    assert.equal(chat.messages[0].userId, p.ids.cy);
    assert.equal(chat.messages[1].used.cost, 0.5);
    const [change] = chat.messages[1].suggestions;
    assert.deepEqual([change.value, change.state, chat.refs[change.link.slice(1, -1)]?.kind], ['Now.', 'accepted', 'cue']);
    assert.equal(chat.messages[1].used.parts.output, 0.4);
    assert.deepEqual(Object.values(chat.refs).map((x: any) => x.kind).sort(), ['cue', 'scene'], chat.messages[1].text);
    const { threads } = await ok('cy', 'GET', `/api/projects/${copy}/ai-threads`);
    assert.deepEqual(threads.map((t: any) => [t.title, t.prompt, t.unread, t.assistantIds.length, t.cueIds.length, t.from?.assistantId]), [['The tide', 'Be brief.', 0, 2, 1, quill]]);
    const page = await ok('cy', 'GET', `/api/ai-threads/${threads[0].id}`);
    assert.deepEqual(page.messages.map((m: any) => [m.userId, m.state, m.removed]), [[null, 'done', false], [null, 'done', false], [null, 'interrupted', false], [p.ids.cy, 'done', true]]);
    assert.equal(page.assistants[page.messages[1].assistantId].nickname, 'Gone');
    assert.equal((await ok('cy', 'GET', `/api/projects/${copy}/ai-usage?month=2026-12`)).spent.USD ?? 0, 0, 'nobody pays twice');
    const again: any = JSON.parse(JSON.stringify(await withDb((db) => buildBundle(db, copy, p.ids.cy))));
    assert.deepEqual(again.ai, file.ai);
  });

  it('keep waiting for a model that is not offered here, and files without them still import', async () => {
    const other = structuredClone(file); other.ai.assistants[0].model.model = 'unknown-model';
    const one = (await ok('cy', 'POST', '/api/projects/import', { file: other, repoFolder: `AI other ${run}` })).id; made.push(['cy', one]);
    const v = await ok('cy', 'GET', `/api/projects/${one}/assistants`);
    assert.equal(v.assistants[0].model, null); assert.match(v.assistants[0].problem, /chooses another/);
    // A file of the day before had it on the assistant: its talks take it over.
    const before = structuredClone(file); for (const t of before.ai.threads) delete t.reads; before.ai.assistants[1].reads = { script: true, notes: false, parts: [], documents: [] };
    const three = (await ok('cy', 'POST', '/api/projects/import', { file: before, repoFolder: `AI before ${run}` })).id; made.push(['cy', three]);
    assert.equal((await ok('cy', 'GET', `/api/projects/${three}/ai-threads`)).threads[0].reads.script, true);
    const old = structuredClone(file); delete old.ai;
    const two = (await ok('cy', 'POST', '/api/projects/import', { file: old, repoFolder: `AI old ${run}` })).id; made.push(['cy', two]);
    assert.equal((await ok('cy', 'GET', `/api/projects/${two}/assistants`)).assistants.length, 0);
    for (const spoil of [(f: any) => { f.ai.threads[0].with = 9; }, (f: any) => { f.ai.threads[1].messages[1].answers = 3; }, (f: any) => { f.ai.threads[1].about = [[99, 0, 0, 0]]; }]) {
      const f = structuredClone(file); spoil(f);
      assert.equal((await p.call('cy', 'POST', '/api/projects/import', { file: f, repoFolder: `AI spoilt ${run}` })).status, 400);
    }
    const bad = structuredClone(file); bad.ai.threads[1].reads.parts[0].path = [98, 0, 0];
    assert.equal((await p.call('cy', 'POST', '/api/projects/import', { file: bad, repoFolder: `AI bad ${run}` })).status, 400);
  });

  it('are in a snapshot too, with the owner\'s private chats and nobody else\'s', async () => {
    const files = async () => buildSnapshotFiles((await readProjectRows(book))!.rows)['Project.json']!;
    const text = await files(), { ai } = JSON.parse(text);
    assert.deepEqual(ai.assistants.map((a: any) => a.nickname), ['Quill', 'Moss', 'Gone']);
    assert.equal(ai.threads.length, 2);
    assert.ok(text.includes('Ann in private.') && text.includes('Bea asks.'));
    for (const no of ['Bea in private', 'sk-secret']) assert.ok(!text.includes(no), no);
    assert.equal(await files(), text, 'the same project gives the same file');
  });
});

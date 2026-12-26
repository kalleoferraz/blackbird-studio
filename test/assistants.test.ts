import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { newUlid } from '../src/db/ids.js';
import { llmModel, llmPrice } from '../src/db/schema.js';
import { chosenScenes, loadStory, scriptText, shortRefs, systemFor, turnsOf, type Said } from '../src/llm/context.js';
import { resolveEdition } from '../src/server/editions.js';
import { readContext } from '../src/server/assistants.js';
import { buildSnapshotFiles } from '../src/snapshot/build.js';
import { readProjectRows } from '../src/snapshot/save.js';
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

const quill = () => ({ nickname: 'Quill', colour: '#7FA7C9', modelId, prompt: 'Prefer the smallest edit.' });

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
    assert.deepEqual(c.body.assistants.map((a: any) => [a.nickname, a.prompt]), [['Quill', 'Prefer the smallest edit.']]);
    assert.equal((await p.call('ann', 'POST', `/api/projects/${other}/assistants/copy`, { fromProjectId: book })).body.assistants.length, 1, 'not twice');
  });

  it('says why an assistant cannot answer', async () => {
    const problem = async () => (await p.call('rui', 'GET', url())).body.assistants[0].problem;
    await p.call('ann', 'PUT', `/api/me/integrations/ai/models/${modelId}`, { on: false });
    assert.match(await problem(), /Integrations/);
    await p.call('ann', 'PUT', `/api/me/integrations/ai/models/${modelId}`, { on: true });
    await withDb((db) => db.update(llmModel).set({ enabled: false }).where(eq(llmModel.id, modelId)));
    assert.match(await problem(), /not made available by the admin/);
    await withDb((db) => db.update(llmModel).set({ enabled: true }).where(eq(llmModel.id, modelId)));
    assert.equal(await problem(), null);
  });

  it('edits and removes', async () => {
    const r = await p.call('ann', 'PATCH', `/api/assistants/${id}`, { nickname: 'Quill II' });
    assert.equal(r.body.assistants[0].nickname, 'Quill II');
    assert.equal((await p.call('ann', 'DELETE', `/api/assistants/${id}`)).body.assistants.length, 0);
    assert.equal((await p.call('ann', 'PATCH', `/api/assistants/${id}`, { nickname: 'x' })).status, 404);
  });
});

describe('what an assistant reads', () => {
  const who = { nickname: 'Quill', prompt: 'Small edits.', general: 'No plot.' };
  const story = () => withDb(async (db) => loadStory(db, await resolveEdition(db, book, undefined)));
  let one = '', two = '', cueId = '';
  before(async () => {
    const st = (await p.call('ann', 'GET', `/api/projects/${book}/story`)).body;
    const seg = (await p.call('ann', 'GET', `/api/segments/${st.chapters[0].segments[0].id}`)).body;
    one = seg.scenes[0].id; cueId = seg.scenes[0].cues[0].id;
    await p.call('ann', 'PATCH', `/api/cues/${cueId}`, { text: 'A **chuva** parou.' });
    assert.equal((await p.call('ann', 'POST', `/api/scenes/${one}/cues`, { type: 'sfx', text: 'Relógio', afterCueId: cueId })).status, 201);
    const r = await p.call('ann', 'POST', `/api/segments/${st.chapters[0].segments[0].id}/scenes`, {});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    two = (await story()).chapters[0]!.segments[0]!.scenes[1]!.id;
    const c2 = (await p.call('ann', 'POST', `/api/scenes/${two}/cues`, { type: 'speech', text: 'Segredo do cais.' }));
    assert.equal(c2.status, 201);
  });

  it('shortens IDs without mixing two up', () => {
    const a = 'A'.repeat(20) + 'BCDEFG', b = 'A'.repeat(19) + 'XBCDEFG'.slice(0, 7), c = 'C'.repeat(26);
    const r = shortRefs([a, b, c]);
    assert.equal(r.get(c), 'CCCCCC');
    assert.equal(new Set(r.values()).size, 3);
    assert.equal(r.get(a)!.length, 7);
  });

  it('gives the chosen scenes in full and of the others only the outline', async () => {
    const s = await story();
    const all = scriptText(s, chosenScenes(s, { script: true, parts: [] }));
    assert.match(all, /\[\w{6}\] Narrator: A \*\*chuva\*\* parou\.\n\[\w{6}\] SFX: Relógio/);
    assert.ok(all.includes('Segredo do cais.'));
    const part = scriptText(s, chosenScenes(s, { script: false, parts: [{ kind: 'scene', id: one }] }));
    assert.ok(part.includes('chuva') && !part.includes('Segredo'));
    assert.match(part, /1 other scene of this segment not included/);
    const none = scriptText(s, new Set());
    assert.ok(none.includes('Chapter 1') && none.includes('text not included') && !none.includes('chuva'));
    assert.equal(chosenScenes(s, { script: false, parts: [{ kind: 'chapter', id: s.chapters[0]!.id }] }).size, 2);
  });

  it('puts what lasts first and marks it for the cache; the same project gives the same text', async () => {
    const group = (await p.call('ann', 'GET', `/api/projects/${book}/documents`)).body.groups[0];
    const doc = (await p.call('ann', 'POST', `/api/document-groups/${group.id}/documents`, { title: 'Porto' })).body.created;
    const docId = doc;
    await p.call('ann', 'PATCH', `/api/documents/${docId}`, { textMd: 'Fatos do porto.', revision: 0 });
    const c = { script: true, parts: [], documents: [docId] };
    const a = systemFor(await story(), c, who), b = systemFor(await story(), c, { ...who, nickname: 'Wren', prompt: 'Sound first.' });
    assert.deepEqual(a.map((x) => !!x.cache), [false, true, true]);
    assert.deepEqual(a.slice(0, 2), b.slice(0, 2), 'two assistants share the project');
    assert.ok(a[0]!.text.endsWith('No plot.'));
    assert.ok(a[1]!.text.includes('1950s harbour.') && a[1]!.text.includes('script in pt-BR') && a[1]!.text.includes('<document title="Porto"'));
    assert.ok(a[2]!.text.includes('Your name is Quill.\nSmall edits.') && a[2]!.text.includes('Nothing can be changed'));
    assert.ok(!systemFor(await story(), { ...c, documents: [] }, who)[1]!.text.includes('<document'));
  });

  it('sends the talk since the last new topic, with the cue in view', () => {
    const say = (kind: Said['kind'], text: string, focus: string | null = null): Said => ({ kind, text, focus });
    const refs = new Map([['c1', 'K3F9QZ']]);
    assert.deepEqual(turnsOf([say('user', 'old'), say('assistant', 'x'), say('topic', ''), say('user', 'Why?', 'c1'), say('assistant', ''), say('user', 'So?', 'gone')], refs),
      [{ role: 'user', text: '(Looking at cue [K3F9QZ])\nWhy?' }, { role: 'user', text: 'So?' }]);
    const long = Array.from({ length: 130 }, (_, i) => say(i % 2 ? 'assistant' : 'user', String(i)));
    const starts = [120, 121, 130].map((n) => (turnsOf(long.slice(0, n), refs)[0] as { text: string }).text);
    assert.deepEqual(starts, ['60', '80', '80']);
  });

  it('knows nothing of a hidden scene, and neither do the Markdown files of a snapshot', async () => {
    const read = async () => { const st = await story(); return { st, text: systemFor(st, { script: true, parts: [], documents: [], notes: true }, who).map((x) => x.text).join('\n') }; };
    const files = async () => buildSnapshotFiles((await readProjectRows(book))!.rows), md = async () => Object.entries(await files()).filter(([f]) => f.endsWith('.md')).map(([, t]) => t).join('\n');
    const n = await p.call('ann', 'POST', `/api/projects/${book}/notes`, { type: 'comment', textMd: 'Nota escondida.', target: { kind: 'scene', id: two } });
    assert.equal(n.status, 201, JSON.stringify(n.body));
    const open = await read();
    assert.ok(open.text.includes('Segredo do cais.') && open.text.includes('Nota escondida.') && (await md()).includes('Segredo do cais.'));
    assert.equal((await p.call('ann', 'PATCH', `/api/scenes/${two}`, { hidden: true })).status, 200);
    const shut = await read();
    for (const no of ['Segredo do cais.', 'Nota escondida.', open.st.refs.get(two)!]) assert.ok(!shut.text.includes(no), no);
    assert.equal(shut.st.refs.get(two), undefined);
    assert.equal(shut.st.refs.get(one), open.st.refs.get(one), 'the other codes stay');
    assert.ok(!(await p.call('ann', 'GET', `/api/projects/${book}/assistants/context`)).body.chapters[0].segments[0].scenes.some((x: any) => x.id === two), 'nor can it be chosen');
    const now = await md();
    assert.ok(now.includes('chuva') && !now.includes('Segredo do cais.'));
    assert.ok((await files())['Project.json']!.includes('Segredo do cais.'), 'nothing is lost');
    // Chosen on the scene itself: that one is read, and no other hidden scene.
    const own = readContext({ hidden: [two] }), st = await withDb(async (db) => loadStory(db, await resolveEdition(db, book, undefined), own.hidden));
    const text = systemFor(st, own, who).map((x) => x.text).join('\n');
    assert.ok(text.includes('Segredo do cais.') && text.includes('(hidden: not played)') && !text.includes('chuva'));
    const sizes = (await p.call('ann', 'GET', `/api/projects/${book}/assistants/context?hidden=${two}`)).body;
    assert.deepEqual(sizes.opened.map((x: any) => x.id), [two]);
    assert.ok(sizes.opened[0].tokens > 0 && !sizes.chapters[0].segments[0].scenes.some((x: any) => x.id === two), 'apart from the tree');
    await p.call('ann', 'PATCH', `/api/scenes/${two}`, { hidden: false });
  });

  it('leaves out the characters\' profiles and the index when told to', async () => {
    const story = await withDb(async (db) => loadStory(db, await resolveEdition(db, book, undefined)));
    const text = (more: object) => systemFor(story, { script: false, parts: [], documents: [], ...more }, { nickname: 'Q', prompt: '', general: '' }).map((x) => x.text).join('\n');
    const title = story.chapters[0]!.segments[0]!.title, scene = story.chapters[0]!.segments[0]!.scenes[0]!.id;
    assert.ok(text({}).includes('# Characters') && text({}).includes(title));
    assert.ok(!text({ characters: false }).includes('# Characters'));
    assert.ok(!text({ index: false }).includes(title) && text({ index: false }).includes('which is not included'));
    assert.ok(text({ index: false, parts: [{ kind: 'scene', id: scene }] }).includes(title), 'the titles above what is read stay');
  });

  it('tells the size of everything there is to read', async () => {
    const r = await p.call('rui', 'GET', `/api/projects/${book}/assistants/context`);
    assert.equal(r.status, 200);
    const ch = r.body.chapters[0];
    assert.ok(r.body.base > 100);
    assert.ok(r.body.characters > 0 && r.body.index > 0);
    assert.equal(ch.tokens, ch.segments[0].scenes[0].tokens + ch.segments[0].scenes[1].tokens);
    assert.equal(r.body.documents[0].name, 'Porto');
    assert.equal((await p.call('leo', 'GET', `/api/projects/${book}/assistants/context`)).status, 403);
  });
});

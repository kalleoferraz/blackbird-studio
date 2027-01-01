import { codesNamed, ownNumbers, withoutOwn } from '../src/shared/suggestions.js';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { newUlid } from '../src/db/ids.js';
import { llmModel, llmPrice } from '../src/db/schema.js';
import { chosenScenes, loadStory, scriptText, shortRefs, promptFor, talkParts, type PromptParts, type Said, type Story } from '../src/llm/context.js';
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

const all = (p: PromptParts) => [...p.system, ...p.talk, ...p.fresh];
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
    const said = (b: any) => ({ general: b.prompts.general, project: b.prompts.project });
    assert.deepEqual(said(r.body), { general: 'Never explain the plot.', project: '1950s harbour.' });
    const other = await project('Other');
    assert.deepEqual(said((await p.call('ann', 'GET', `/api/projects/${other}/assistants`)).body), { general: 'Never explain the plot.', project: '' });
    const c = await p.call('ann', 'POST', `/api/projects/${other}/assistants/copy`, { fromProjectId: book });
    assert.deepEqual(c.body.assistants.map((a: any) => [a.nickname, a.prompt]), [['Quill', 'Prefer the smallest edit.']]);
    assert.equal((await p.call('ann', 'POST', `/api/projects/${other}/assistants/copy`, { fromProjectId: book })).body.assistants.length, 1, 'not twice');
  });

  it('keeps a prompt for each edition, read only in that one', async () => {
    const two = await project('Two'), at = `/api/projects/${two}`, original = (await p.call('ann', 'GET', `${at}/editions`)).body.editions[0].id;
    const made = (await p.call('ann', 'POST', `${at}/editions`, { source: original, title: 'The Tide', language: 'en-US' })).body.id;
    const put = (editions: unknown, more: object = {}) => p.call('ann', 'PUT', `${at}/assistants/prompts`, { editions, ...more });
    assert.deepEqual((await put({ [original]: 'Sertão words.', [made]: 'Plain English.' }, { project: 'A harbour.' })).body.prompts.editions.map((e: any) => [e.id, e.title, e.prompt]),
      [[original, `Two ${run}`, 'Sertão words.'], [made, 'The Tide', 'Plain English.']]);
    const about = async (id: string) => promptFor(await withDb(async (db) => loadStory(db, await resolveEdition(db, two, id))), { script: false, parts: [], documents: [] }, { nickname: 'Q', prompt: '' }, { general: '' }).system.find((x) => x.title === 'Project')!.text;
    const [pt, en] = [await about(original), await about(made)];
    assert.match(pt, /A harbour\.[\s\S]*# About this edition[\s\S]*Sertão words\./);
    assert.ok(!pt.includes('Plain English') && en.includes('Plain English.') && !en.includes('Sertão'));
    assert.deepEqual((await put({ [made]: '' })).body.prompts.editions.map((e: any) => e.prompt), ['Sertão words.', ''], 'the others stay');
    assert.ok(!(await about(made)).includes('About this edition'));
    const theirs = (await p.call('ann', 'GET', `/api/projects/${book}/editions`)).body.editions[0].id;
    assert.equal((await put({ [theirs]: 'x' })).status, 404, 'of another project');
    assert.ok(!JSON.stringify((await p.call('ann', 'GET', `${at}/editions`)).body).includes('Sertão'), 'not where editions are listed');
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
    const st = await story(), talk = [{ text: 'Q', cache: true }], o = { general: 'No plot.', talk };
    const a = promptFor(st, c, who, o), b = promptFor(st, c, { nickname: 'Wren', prompt: 'Sound first.' }, o);
    assert.deepEqual([a.system, a.talk], [b.system, b.talk], 'all assistants of a talk share everything up to its end');
    assert.deepEqual(a.system.map((x) => [x.title, !!x.cache]), [['Rules', false], ['Project', false], ['Characters', false], ['Document: Porto', true], ['Script', true], ['Details of the talk', false]]);
    assert.ok(a.system[0]!.text.endsWith('No plot.') && a.system[1]!.text.includes('1950s harbour.') && a.system[1]!.text.includes('script in pt-BR') && a.system[3]!.text.includes('<document title="Porto"'));
    assert.deepEqual(a.fresh.map((x) => [x.title, !!x.cache]), [['Assistant', false], ['Chapter being worked on', false], ['Request', false]]);
    assert.ok(a.fresh[0]!.text.includes('Your name is Quill.') && a.fresh[0]!.text.endsWith('Small edits.'));
    assert.ok(promptFor(st, { ...c, documents: [] }, who, o).system.some((x) => x.title === 'Characters' && x.cache));
    // The only chapter that is read is the one being worked on: an edit in it leaves the beginning whole.
    assert.ok(!a.system[4]!.text.includes('chuva') && a.fresh[1]!.text.includes('chuva'));
    const edited: Story = structuredClone(st); edited.chapters[0]!.segments[0]!.scenes[0]!.cues[0]!.text = 'Outra coisa.';
    const e = promptFor(edited, c, who, o);
    assert.deepEqual(e.system, a.system);
    assert.ok(e.fresh[1]!.text.includes('Outra coisa.'));
  });

  it('sends the talk since the last new topic, one block a message; the next request begins with exactly this one', () => {
    let n = 0;
    const say = (kind: Said['kind'], text: string, more: Partial<Said> = {}): Said => ({ id: `m${++n}`, at: n * 10, kind, text, focus: null, assistantId: kind === 'assistant' ? 'a' : null, userId: kind === 'user' ? 'u' : null, promptId: null, asLead: false, removed: false, ...more });
    const refs = new Map([['c1', 'K3F9QZ']]), of = (l: Said[], id: string) => talkParts(l, id, false, new Map([['u', 'Editor 1']]), new Map([['a', 'Quill']]), refs);
    const first = [say('user', 'old'), say('assistant', 'x'), say('topic', ''), say('user', 'Why?', { focus: 'c1' })];
    const one = of(first, 'm4');
    assert.deepEqual(one.map((x) => [x.text, !!x.cache]), [['# Conversation\n<message from="Editor 1">\n(Looking at cue [K3F9QZ])\nWhy?\n</message>', true]]);
    // What it suggested stays as it was said; the decision is an entry of its own.
    const s = { no: 1, action: 'edit', part: 'cue', link: '[K3F9QZ]', property: 'text', value: 'Chove.', type: '', character: '', place: 'none', beside: '', newCode: '', reason: 'Shorter.', was: 'A chuva.', state: 'open' } as const;
    const answer = (x: object) => say('assistant', 'So.', { id: 'm5', at: 50, promptId: 'm4', suggestions: [{ ...s, ...x }] }), ask = say('user', 'And?', { id: 'm6', at: 60 }), later = say('user', 'Then?', { id: 'm8', at: 80 });
    const two = of([...first, answer({}), ask], 'm6'), three = of([...first, answer({ state: 'accepted', by: 'u', at: new Date(70).toISOString() }), ask, say('assistant', 'Yes.', { id: 'm7', at: 65, promptId: 'm6' }), later], 'm8');
    const texts = (l: { text: string }[]) => l.map((x) => x.text);
    assert.deepEqual(texts(two).slice(0, 1), texts(one));
    assert.deepEqual(texts(three).slice(0, two.length), texts(two));
    assert.match(texts(two)[1]!, /So\.\n<suggestion number="1">\nReason: Shorter\.\nedit cue \[K3F9QZ\], text: Chove\./);
    // Decisions in one list per person and decision, with what was added and why something was rejected.
    const many = (id: string, assistantId: string, list: object[]) => ({ ...say('assistant', '', { id, at: 50, promptId: 'm4', suggestions: list.map((x, k) => ({ ...s, no: k + (assistantId === 'q' ? 1 : 11), by: 'u', at: new Date(70 + k).toISOString(), ...x })) }), assistantId });
    const yes = { state: 'accepted' }, no = { state: 'rejected' };
    const both = of([...first, many('m5', 'q', [yes, { ...yes, created: '[ABC123]' }, { ...no, rejection: 'Too\nmuch.' }]), many('m6', 'm', [no, yes]), later], 'm8');
    assert.match(both.at(-2)!.text, /^<decisions>\nEditor 1 accepted from:\n- [^:]+: 1, 2 \(added as \[ABC123\]\)\n- [^:]+: 2\nEditor 1 rejected from:\n- [^:]+: 1\n- [^:]+: 3 \(reason: Too much\.\)\n<\/decisions>$/);
    // A reason keeps the codes of other parts, never that of its own.
    assert.equal(withoutOwn('Depois de [K3F9QZ], ouvir repete [ABC123].', '[K3F9QZ]'), 'Ouvir repete [ABC123].');
    assert.equal(withoutOwn('It says what [ABC123] says.', '[K3F9QZ]'), 'It says what [ABC123] says.');
    assert.equal(codesNamed('As [ABC123] and [DEF456].', (c) => (c === 'ABC123' ? 'Rain' : null)), 'As "Rain" and a part that is gone.');
    // Each assistant counts its own; one tried again later does not renumber the others.
    const own = ownNumbers([{ id: 'a', assistantId: 'q', suggestions: [{ ...s, no: 1 }, { ...s, no: 7 }] }, { id: 'b', assistantId: 'm', suggestions: [{ ...s, no: 3 }] }, { id: 'c', assistantId: 'q', suggestions: [{ ...s, no: 4 }] }]);
    assert.deepEqual([own('a', 1), own('a', 7), own('b', 3), own('c', 4)], [1, 3, 1, 2]);
    assert.equal(three.at(-2)!.text, '<decisions>\nEditor 1 accepted from:\n- Quill: 1\n</decisions>');
    assert.deepEqual(three.map((x) => !!x.cache), [false, false, true, false, false, true], 'marked where the request before ended, and at the end');
    n = 0;
    const long = Array.from({ length: 131 }, (_, i) => say(i % 2 ? 'assistant' : 'user', String(i)));
    assert.deepEqual([121, 123, 131].map((k) => /\n(\d+)\n/.exec(of(long, `m${k}`)[0]!.text)![1]), ['80', '80', '80']);
  });

  it('knows nothing of a hidden scene, and neither do the Markdown files of a snapshot', async () => {
    const read = async () => { const st = await story(); return { st, text: all(promptFor(st, { script: true, parts: [], documents: [], notes: true }, who, { general: '' })).map((x) => x.text).join('\n') }; };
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
    const text = all(promptFor(st, own, who, { general: '' })).map((x) => x.text).join('\n');
    assert.ok(text.includes('Segredo do cais.') && text.includes('(hidden: not played)') && !text.includes('chuva'));
    const sizes = (await p.call('ann', 'GET', `/api/projects/${book}/assistants/context?hidden=${two}`)).body;
    assert.deepEqual(sizes.opened.map((x: any) => x.id), [two]);
    assert.ok(sizes.opened[0].tokens > 0 && !sizes.chapters[0].segments[0].scenes.some((x: any) => x.id === two), 'apart from the tree');
    await p.call('ann', 'PATCH', `/api/scenes/${two}`, { hidden: false });
  });

  it('leaves out the characters\' profiles and the index when told to', async () => {
    const story = await withDb(async (db) => loadStory(db, await resolveEdition(db, book, undefined)));
    const text = (more: object) => all(promptFor(story, { script: false, parts: [], documents: [], ...more }, { nickname: 'Q', prompt: '' }, { general: '' })).map((x) => x.text).join('\n');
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

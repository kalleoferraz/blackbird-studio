// What assistants suggest: reading their answers, checking suggestions against the script, accepting and rejecting them, taking one from a private chat, and the view of what was sent.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { newUlid } from '../src/db/ids.js';
import { aiRun, llmModel, llmPrice, user } from '../src/db/schema.js';
import { setLlmFactory } from '../src/llm/index.js';
import { promptsIdle } from '../src/llm/jobs.js';
import { partialText, readAnswer } from '../src/llm/reply.js';
import { HttpError } from '../src/server/http.js';
import type { Answer, AskRequest } from '../src/llm/types.js';
import { people } from './support/people.js';

describe('an answer', () => {
  it('shows its words while it arrives, whatever it is cut at', () => {
    const words = 'Diz "não" \\ 😀\nfim', raw = JSON.stringify({ 'response-text': words, suggestions: [] }), escaped = raw.replace('😀', '\\ud83d\\ude00');
    for (const r of [raw, escaped]) for (let i = 0; i <= r.length; i++) assert.ok(words.startsWith(partialText(r.slice(0, i))), `${i}: ${partialText(r.slice(0, i))}`);
    assert.equal(partialText(raw), words);
    assert.equal(partialText(escaped), words);
  });
  it('is read in its form, and as plain text when it has none', () => {
    assert.deepEqual(readAnswer('Só texto.'), { text: 'Só texto.', suggestions: [] });
    assert.deepEqual(readAnswer('{"response-text":"Cortado aq'), { text: 'Cortado aq', suggestions: [] });
    const a = readAnswer('```json\n{"response-text":"Sim.","suggestions":[{"action":"edit","part":"cue","code":"k3f9qz","property":"text","value":"X"},{"action":"dance","part":"cue"},7]}\n```');
    const why = (reason: string) => readAnswer(JSON.stringify({ 'response-text': '', suggestions: [{ action: 'remove', part: 'cue', code: 'K3F9QZ', reason }] })).suggestions[0]!.reason;
    assert.deepEqual([why('[K3F9QZ]: repete a fala anterior ([XQFH1B]).'), why('Corta a digressão [05NJ9K] e respira.'), why('Depois de [K3F9QZ], ouvir o ar sair completa.')], ['Repete a fala anterior ([XQFH1B]).', 'Corta a digressão [05NJ9K] e respira.', 'Ouvir o ar sair completa.']);
    assert.deepEqual([a.text, a.suggestions.length, a.suggestions[0]!.link], ['Sim.', 1, '[K3F9QZ]']);
  });
});

let app: FastifyInstance, p: Awaited<ReturnType<typeof people>>;
const run = Date.now().toString(36), modelId = newUlid();
let book = '', quill = '', segment = '', scene = '', cue = '', asked: AskRequest[] = [], reply: (r: AskRequest) => Promise<Partial<Answer>>;
const code = (id: string) => id.slice(-6);
const none = { code: '', property: 'none', value: '', type: '', character: '', place: 'none', beside: '', new_code: '', reason: '' };
const says = (...l: object[]) => { reply = async () => ({ text: JSON.stringify({ 'response-text': 'Assim.', suggestions: l.map((x) => ({ ...none, ...x })) }) }); };

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  p = await people(app, ['ann', 'rui', 'tom'], `su${run}`);
  const now = new Date();
  await withDb(async (db) => {
    await db.update(user).set({ developer: true }).where(eq(user.id, p.ids.ann!));
    await db.insert(llmModel).values({ id: modelId, provider: 'anthropic', model: `su-${run}`, name: 'Test', contextTokens: 100_000, maxOutput: 8000, enabled: true, createdAt: now, updatedAt: now });
    await db.insert(llmPrice).values({ id: newUlid(), modelId, validFrom: new Date(now.getTime() - 1000), currency: 'USD', input: 4, cached: 0.2, cacheWrite: 5, output: 20 });
  });
  book = (await p.call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Sugestões ${run}`, language: 'pt-BR' })).body.id;
  await p.call('ann', 'PUT', `/api/projects/${book}/members/${p.ids.rui}`, { role: 'reviewer' });
  await p.call('ann', 'PUT', '/api/me/integrations/ai', { provider: 'anthropic', key: 'sk-test' });
  quill = (await p.call('ann', 'POST', `/api/projects/${book}/assistants`, { nickname: 'Quill', colour: '#7FA7C9', modelId, prompt: '' })).body.id;
  segment = (await p.call('ann', 'GET', `/api/projects/${book}/story`)).body.chapters[0].segments[0].id;
  const s = (await p.call('ann', 'GET', `/api/segments/${segment}`)).body.scenes[0];
  scene = s.id; cue = s.cues[0].id;
  await p.call('ann', 'PATCH', `/api/cues/${cue}`, { text: 'A chuva parou.' });
  setLlmFactory(() => ({ check: async () => {}, count: async () => null, ask: async (r) => {
    asked.push(r);
    r.onSent?.({ model: r.model, system: r.system.map((x) => ({ text: x.text })), messages: [{ role: 'user', content: (r.turns[0] as any).parts.filter((x: any) => x.text).map((x: any) => ({ text: x.text })) }], max_tokens: r.maxOutput });
    return { text: '', calls: [], stop: 'end', usage: { input: 1000, cached: 0, cacheWrite: 3000, output: 100, reasoning: null, webSearches: 0 }, raw: { provider: 'anthropic', content: null }, ...await reply(r) } as Answer;
  } }));
});
beforeEach(() => { asked = []; });
after(async () => {
  setLlmFactory(null);
  await promptsIdle();
  await p.call('ann', 'DELETE', `/api/projects/${book}`, { confirmTitle: `Sugestões ${run}` });
  await withDb(async (db) => { await db.delete(aiRun).where(eq(aiRun.model, `su-${run}`)); await db.delete(llmModel).where(eq(llmModel.id, modelId)); });
  await p.leave();
  await app.close();
});
let thread = '';
const ask = async (text = 'Então?') => {
  const r = thread ? await p.call('ann', 'POST', `/api/ai-threads/${thread}/messages`, { text, to: [quill] }) : await p.call('ann', 'POST', `/api/projects/${book}/ai-threads`, { text, assistantIds: [quill], to: [quill], reads: { script: true, parts: [], documents: [] } });
  assert.equal(r.status, 201, JSON.stringify(r.body)); thread = r.body.thread.id;
  await promptsIdle();
  return (await p.call('ann', 'GET', `/api/ai-threads/${thread}`)).body.messages.at(-1);
};
const decide = (who: string, m: string, no: number, what = 'accept') => p.call(who, 'POST', `/api/ai-messages/${m}/suggestions/${no}/${what}`, {});
const cues = async (sg = segment) => (await p.call('ann', 'GET', `/api/segments/${sg}`)).body.scenes.map((s: any) => s.cues.map((c: any) => c.text));

describe('suggestions', () => {
  it('change nothing until someone who may edit accepts, and then as if done by hand', async () => {
    says({ action: 'edit', part: 'cue', code: code(cue), property: 'text', value: 'Parou de chover.', reason: 'Ritmo.' });
    const m = await ask();
    assert.deepEqual([m.text, m.suggestions[0].no, m.suggestions[0].was, m.suggestions[0].state], ['Assim.', 1, 'A chuva parou.', 'open']);
    assert.ok(asked[0]!.format);
    assert.deepEqual(await cues(), [['A chuva parou.']]);
    assert.equal((await decide('rui', m.id, 1)).status, 403);
    assert.equal((await decide('tom', m.id, 1)).status, 404);
    const r = await decide('ann', m.id, 1);
    assert.deepEqual([r.status, r.body.suggestion.state, r.body.suggestion.by], [200, 'accepted', p.ids.ann], JSON.stringify(r.body));
    assert.deepEqual(await cues(), [['Parou de chover.']]);
    const [now, first] = (await p.call('ann', 'GET', `/api/cues/${cue}/versions`)).body.versions;
    assert.deepEqual([now.text, now.assistant, now.current, first.text, first.assistant], ['Parou de chover.', 'Quill', true, 'A chuva parou.', null]);
    assert.equal((await decide('ann', m.id, 1)).body.error, 'not_open');
  });
  it('are where a cue was last mentioned', async () => {
    const find = async (c: string) => (await p.call('ann', 'GET', `/api/projects/${book}/ai-threads/mention?cue=${c}`));
    const messages = (await p.call('ann', 'GET', `/api/ai-threads/${thread}`)).body.messages;
    const got = (r: any) => [r.body.threadId, r.body.messageId, r.body.how, r.body.by];
    assert.deepEqual(got(await find(cue)), [thread, messages.at(-1).id, 'named', 'Quill']);
    const other = (await p.call('ann', 'POST', `/api/scenes/${scene}/cues`, { type: 'speech', text: 'x', afterCueId: cue })).body.created;
    assert.equal((await find(other)).status, 404);
    const about = (await p.call('ann', 'POST', `/api/projects/${book}/ai-threads`, { text: 'Hm.', cueIds: [other], assistantIds: [quill], to: [], reads: { script: true, parts: [], documents: [] } })).body.thread.id;
    assert.deepEqual(got(await find(other)), [about, null, 'about', 'you']);
    assert.equal((await p.call('tom', 'GET', `/api/projects/${book}/ai-threads/mention?cue=${cue}`)).status, 404);
    await p.call('ann', 'DELETE', `/api/ai-threads/${about}`); await p.call('ann', 'DELETE', `/api/cues/${other}?forever=1`);
  });
  it('are made without the cues removed from the script', async () => {
    const other = (await p.call('ann', 'POST', `/api/scenes/${scene}/cues`, { type: 'speech', text: 'Zanzibar.', afterCueId: cue })).body.created;
    const read = async () => { asked = []; says(); await ask(); return JSON.stringify([asked[0]!.system, asked[0]!.turns]).includes('Zanzibar'); };
    assert.equal(await read(), true);
    await p.call('ann', 'DELETE', `/api/cues/${other}`);
    assert.equal(await read(), false);
    await p.call('ann', 'DELETE', `/api/segments/${segment}/removed-cues/${other}`);
  });
  it('are refused when the part changed since, and stay open', async () => {
    says({ action: 'edit', part: 'cue', code: code(cue), property: 'text', value: 'Outra.' });
    const m = await ask();
    await p.call('ann', 'PATCH', `/api/cues/${cue}`, { text: 'Mudei.' });
    const r = await decide('ann', m.id, 2);
    assert.deepEqual([r.status, r.body.error], [409, 'changed']);
    assert.equal((await p.call('ann', 'GET', `/api/ai-messages/${m.id}`)).body.suggestions[0].state, 'open');
    const no = (reason: unknown) => p.call('ann', 'POST', `/api/ai-messages/${m.id}/suggestions/2/reject`, { reason });
    assert.equal((await no('x'.repeat(1001))).status, 400);
    assert.deepEqual(((x) => [x.state, x.rejection])((await no(' Perde o\n ritmo. ')).body.suggestion), ['rejected', 'Perde o ritmo.']);
    assert.equal((await p.call('rui', 'GET', `/api/ai-threads/${thread}`)).body.messages.at(-1).suggestions[0].rejection, 'Perde o ritmo.');
    // Taken back, it is open as before; rejected again, it can get another reason. One accepted cannot be rejected.
    assert.equal((await decide('rui', m.id, 2, 'reopen')).status, 403);
    assert.deepEqual(((x) => [x.state, x.by, x.rejection])((await decide('ann', m.id, 2, 'reopen')).body.suggestion), ['open', null, undefined]);
    await no('Outra.');
    assert.equal((await no('Perde o ritmo.')).body.suggestion.rejection, 'Perde o ritmo.');
    const first = (await p.call('ann', 'GET', `/api/ai-threads/${thread}`)).body.messages.find((x: any) => x.suggestions[0]?.no === 1);
    for (const what of ['reject', 'reopen']) assert.equal((await decide('ann', first.id, 1, what)).status, 409);
    assert.deepEqual(await cues(), [['Mudei.']]);
  });
  it('can be taken back and turned round, while nothing they made was changed', async () => {
    says({ action: 'edit', part: 'cue', code: code(cue), property: 'text', value: 'Chove.' }, { action: 'add', part: 'cue', value: 'E venta.', type: 'speech', character: 'narrator', place: 'after', beside: code(cue) });
    const m = await ask(), [edit, add] = m.suggestions.map((s: any) => s.no), before = await cues();
    const state = async (no: number) => (await p.call('ann', 'GET', `/api/ai-messages/${m.id}`)).body.suggestions.find((s: any) => s.no === no);
    assert.equal((await decide('ann', m.id, edit)).status, 200);
    assert.equal((await decide('ann', m.id, add)).status, 200);
    assert.deepEqual(await cues(), [['Chove.', 'E venta.']]);
    const back = await decide('ann', m.id, add, 'unaccept');
    assert.deepEqual([back.status, back.body.suggestion.state, back.body.took.steps.length, back.body.suggestion.created], [200, 'open', 1, undefined]);
    assert.deepEqual(await cues(), [['Chove.']]);
    // An accepted one rejected: out of the script again; and a rejected one accepted.
    const no = await p.call('ann', 'POST', `/api/ai-messages/${m.id}/suggestions/${edit}/reject`, { reason: 'Seco.' });
    assert.deepEqual([no.status, no.body.suggestion.state, no.body.suggestion.rejection], [200, 'rejected', 'Seco.']);
    assert.deepEqual(await cues(), before);
    assert.equal((await decide('ann', m.id, edit)).status, 200);
    assert.deepEqual(await cues(), [['Chove.']]);
    assert.equal((await state(edit)).rejection, undefined);
    // Changed by hand since: it stays accepted, and so does the script.
    await p.call('ann', 'PATCH', `/api/cues/${cue}`, { text: 'Chove muito.' });
    assert.deepEqual(((r) => [r.status, r.body.error])(await decide('ann', m.id, edit, 'unaccept')), [409, 'changed_since']);
    assert.equal((await state(edit)).state, 'accepted');
    assert.equal((await decide('rui', m.id, edit, 'unaccept')).status, 403);
    await p.call('ann', 'PATCH', `/api/cues/${cue}`, { text: before[0]![0] });
    assert.deepEqual(await cues(), before);
  });
  it('can build on one another, and add, move and remove every kind of part', async () => {
    const chapter = (await p.call('ann', 'GET', `/api/projects/${book}/story`)).body.chapters[0].id;
    says({ action: 'add', part: 'segment', value: 'O cais', place: 'before', beside: code(segment), new_code: 'N1' }, { action: 'add', part: 'scene', value: 'Noite', place: 'in', beside: 'N1', new_code: 'N2' },
      { action: 'add', part: 'cue', value: 'Quem vem lá?', type: 'speech', character: 'narrator', place: 'in', beside: 'N2', new_code: 'N3' }, { action: 'add', part: 'cue', value: 'Ondas', type: 'sfx', place: 'before', beside: 'N3' },
      { action: 'add', part: 'note', value: 'Gravar no porto?', type: 'task', place: 'in', beside: 'N3' }, { action: 'add', part: 'chapter', value: 'Fim', new_code: 'N4' }, { action: 'move', part: 'chapter', code: code(chapter), place: 'after', beside: 'N4' },
      { action: 'move', part: 'scene', code: code(scene), place: 'in', beside: 'N1' }, { action: 'edit', part: 'cue', code: 'AAAAAA', property: 'text', value: 'x' }, { action: 'edit', part: 'cue', code: code(cue), property: 'character', value: 'Ninguém' },
      { action: 'edit', part: 'scene', code: code(scene), property: 'title', value: 'Manhã' });
    const m = await ask(), at = (n: number) => m.suggestions[n - 1].no;
    assert.deepEqual(m.suggestions.map((s: any) => s.state), [...Array(7).fill('open'), 'invalid', 'invalid', 'invalid', 'open'], JSON.stringify(m.suggestions));
    assert.equal((await decide('ann', m.id, at(2))).body.error, 'needs_other');
    for (const n of [1, 2, 3, 4, 5, 6, 7, 11]) { const r = await decide('ann', m.id, at(n)); assert.equal(r.status, 200, `${n}: ${JSON.stringify(r.body)}`); }
    const story = (await p.call('ann', 'GET', `/api/projects/${book}/story`)).body;
    assert.deepEqual(story.chapters.map((c: any) => c.title)[0], 'Fim');
    assert.equal(story.chapters[1].id, chapter);
    assert.equal(story.chapters[1].segments[0].title, 'O cais');
    const made = (await p.call('ann', 'GET', `/api/segments/${story.chapters[1].segments[0].id}`)).body;
    assert.deepEqual(made.scenes.map((s: any) => [s.label, s.cues.map((c: any) => [c.type, c.text])]), [['Noite', [['sfx', 'Ondas'], ['speech', 'Quem vem lá?']]]]);
    assert.ok(JSON.stringify((await p.call('ann', 'GET', `/api/projects/${book}/notes`)).body).includes('Gravar no porto?'));
    says({ action: 'remove', part: 'segment', code: code(story.chapters[1].segments[0].id) });
    const gone = await ask();
    assert.ok((asked.at(-1)!.turns[0] as any).text.includes('Author 1 rejected from:\n- Quill: 2 (reason: Perde o ritmo.)'));
    assert.match((asked.at(-1)!.turns[0] as any).text, /<decisions>\nAuthor 1 accepted from:\n- Quill: (?:\d+ \(added as \[\w{6}\]\)|\d+)(?:, )?/);
    assert.equal((await decide('ann', gone.id, gone.suggestions[0].no)).status, 200);
    assert.equal((await p.call('ann', 'GET', `/api/projects/${book}/story`)).body.chapters[1].segments.length, 1);
  });
  it('may stand alone, without a word around them', async () => {
    reply = async () => ({ text: JSON.stringify({ 'response-text': '', suggestions: [{ ...none, action: 'remove', part: 'cue', code: code(cue), reason: 'Sobra.' }] }) });
    const m = await ask();
    assert.deepEqual([m.state, m.text, m.suggestions.length], ['done', '', 1]);
    await ask('E?');
    assert.match((asked.at(-1)!.turns[0] as any).text, /Reason: Sobra\.\nremove cue/);
  });
  it('of a private chat go to a thread to be decided, without what was said there', async () => {
    says({ action: 'edit', part: 'cue', code: code(cue), property: 'text', value: 'Privado.' }, { action: 'remove', part: 'cue', code: code(cue) });
    await p.call('ann', 'POST', `/api/assistants/${quill}/chat`, { text: 'Segredo?', context: { kind: 'script' } });
    await promptsIdle();
    const m = (await p.call('ann', 'GET', `/api/assistants/${quill}/chat`)).body.messages.at(-1);
    assert.equal((await decide('ann', m.id, 1)).body.error, 'private_chat');
    assert.equal((await decide('rui', m.id, 1)).status, 404);
    assert.equal((await p.call('rui', 'POST', `/api/projects/${book}/ai-threads`, { suggestion: { messageId: m.id, no: 1 } })).status, 404);
    const t = await p.call('ann', 'POST', `/api/projects/${book}/ai-threads`, { suggestion: { messageId: m.id, no: 1 }, assistantIds: [quill] });
    assert.equal(t.status, 201, JSON.stringify(t.body));
    assert.ok(!JSON.stringify(t.body).includes('Segredo'));
    assert.deepEqual(t.body.messages.map((x: any) => [x.text, x.suggestions.length]), [['', 1]]);
    assert.equal((await decide('ann', t.body.messages[0].id, 1)).status, 200);
    assert.deepEqual((await cues()).at(-1), ['Privado.']);
  });
  it('are asked for in words when a model cannot be held to a form', async () => {
    reply = async (r) => { if (r.format) throw new HttpError(400, 'llm_invalid', 'output_config.format: not supported'); return { text: 'Só texto.' }; };
    assert.deepEqual([(await ask()).text, asked.length], ['Só texto.', 2]);
  });
  it('shows what was likely cached and what it should cost', async () => {
    says();
    await ask('Primeira');
    const m = await ask('Segunda'), t = (await p.call('ann', 'GET', `/api/ai-messages/${m.id}/trace`)).body;
    assert.deepEqual([t.parts.find((x: any) => x.title === 'Script').kept, t.parts.find((x: any) => x.title === 'Assistant').kept], [true, false]);
    assert.ok(Math.abs(t.tokens.kept + t.tokens.fresh - 4000) < 20, 'scaled to what was reported');
    assert.ok(t.first.written === t.tokens.kept && t.second.read === t.tokens.kept && t.second.cost < t.first.cost);
    assert.ok(t.expected.read > 0 && t.expected.written > 0 && t.expected.read + t.expected.written === t.tokens.kept, JSON.stringify(t.expected));
    assert.deepEqual([t.reported.written, t.output.reported.tokens, t.output.reported.cost], [3000, 100, 0.002]);
    assert.ok(!('messages' in t.settings) && t.settings.max_tokens);
  });
  it('mark the cues they are about, with their state', async () => {
    const changes = async () => (await p.call('ann', 'GET', `/api/projects/${book}/ai-threads`)).body.changes as any[];
    const of = async (id: string) => { const c = (await changes()).find((x) => id.endsWith(x.code)); return c && [c.kind, c.state, c.messageId, c.no]; };
    const sc = (await p.call('ann', 'GET', `/api/segments/${segment}`)).body.scenes[0].id, base = (await p.call('ann', 'POST', `/api/scenes/${sc}/cues`, { type: 'speech', text: 'Base.' })).body.created;
    assert.equal(await of(base), undefined);
    says({ action: 'add', part: 'cue', value: 'Mar.', type: 'sfx', place: 'after', beside: code(base) });
    const m = await ask(), no = m.suggestions[0].no;
    assert.deepEqual(await of(base), ['add', 'open', m.id, no], 'a cue not made yet marks its neighbour');
    await decide('ann', m.id, no, 'reject'); assert.deepEqual(await of(base), ['add', 'rejected', m.id, no]);
    await p.call('ann', 'POST', `/api/ai-messages/${m.id}/suggestions/${no}/reject`, { reason: 'Too much.' });
    const seen = async (who: string) => { const c = (await p.call(who, 'GET', `/api/projects/${book}/ai-threads`)).body.changes.find((x: any) => base.endsWith(x.code)); return [c.by, c.reason, c.decided.by, c.decided.why]; };
    assert.deepEqual((await seen('ann')).slice(0, 1).concat((await seen('ann')).slice(2)), ['Quill', 'you', 'Too much.']);
    assert.notEqual((await seen('rui'))[2], 'you');
    says({ action: 'edit', part: 'cue', code: code(base), value: 'Base two.' });
    const e = await ask(), eno = e.suggestions[0].no;
    assert.deepEqual(await of(base), ['edit', 'open', e.id, eno], 'an open one before a rejected one');
    await decide('ann', m.id, no, 'reopen'); await decide('ann', e.id, eno, 'reject');
    assert.deepEqual(await of(base), ['add', 'open', m.id, no], 'also when the rejection came later');
    const made = (await decide('ann', m.id, no)).body.suggestion.created.slice(1, -1), added = (await p.call('ann', 'GET', `/api/segments/${segment}`)).body.scenes[0].cues.find((c: any) => c.id.endsWith(made)).id;
    assert.deepEqual(await of(added), ['add', 'accepted', m.id, no]);
    // Copied into another thread, it still counts where it was decided.
    const copy = (await p.call('ann', 'POST', `/api/projects/${book}/ai-threads`, { messageIds: [m.id], assistantIds: [quill], reads: { script: true, parts: [], documents: [] } })).body.thread.id;
    assert.deepEqual(await of(added), ['add', 'accepted', m.id, no]);
    await p.call('ann', 'DELETE', `/api/ai-threads/${copy}`);
    says({ action: 'remove', part: 'cue', code: code(added) });
    const r = await ask();
    assert.deepEqual(await of(added), ['add', 'accepted', m.id, no], 'an accepted one before an open one');
    assert.equal((await decide('ann', r.id, r.suggestions[0].no)).status, 200);
    assert.deepEqual(await of(added), ['remove', 'accepted', r.id, r.suggestions[0].no]);
    assert.match((await p.call('ann', 'GET', `/api/ai-threads/${thread}`)).body.refs[made].name, /^SFX: Mar/);
    assert.deepEqual((await p.call('ann', 'GET', `/api/ai-threads/${thread}`)).body.refs[made].cue, { type: 'sfx', lyrics: false, characterId: null, who: null, text: 'Mar.' });
    await p.call('ann', 'DELETE', `/api/segments/${segment}/removed-cues/${added}`);
  });
});

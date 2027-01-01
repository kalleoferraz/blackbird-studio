import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { withDb } from '../src/db/client.js';
import { cue as cueTable, cueVersion, removedCue } from '../src/db/schema.js';
import { buildApp } from '../src/server/app.js';
import { forgetGoneCues } from '../src/server/cue-versions.js';
import { placeRemoved } from '../src/shared/removed.js';
import { grouped, wordDiff } from '../src/shared/wording.js';
import { people } from './support/people.js';

const app = buildApp(), run = Date.now().toString(36).slice(-6);
let p: Awaited<ReturnType<typeof people>>, book = '', segment = '', scene = '', cue = '';
before(async () => {
  await app.ready();
  p = await people(app, ['ann', 'eve', 'tom'], `cv${run}`);
  book = (await p.call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Versions ${run}`, language: 'en-US' })).body.id;
  await p.call('ann', 'PUT', `/api/projects/${book}/members/${p.ids.eve}`, { role: 'editor' });
  segment = (await p.call('ann', 'GET', `/api/projects/${book}/story`)).body.chapters[0].segments[0].id;
  const s = (await p.call('ann', 'GET', `/api/segments/${segment}`)).body.scenes[0];
  scene = s.id;
  cue = (await p.call('ann', 'POST', `/api/scenes/${scene}/cues`, { type: 'speech', text: 'It rained.' })).body.created;
});
after(async () => { await p.call('ann', 'DELETE', `/api/projects/${book}`, { confirmTitle: `Versions ${run}` }); await p.leave(); await app.close(); });

const versions = async (id = cue) => (await p.call('ann', 'GET', `/api/cues/${id}/versions`)).body.versions as any[];
const said = async (id = cue) => (await versions(id)).map((v) => [v.text, v.current]);
const texts = async () => (await p.call('ann', 'GET', `/api/segments/${segment}`)).body.scenes.flatMap((s: any) => s.cues.map((c: any) => c.text));
const edit = (who: string, text: string, id = cue) => p.call(who, 'PATCH', `/api/cues/${id}`, { text });
const step = (r: any) => JSON.parse(decodeURIComponent(r.headers['x-undo'])).at(-1).id as string;

describe('versions of a cue', () => {
  it('are shown with what is different, small changes together', () => {
    const v = (text: string, by = 'A', current = false) => ({ text, by, assistant: null, current });
    assert.deepEqual(grouped([v('Rain fell…'), v('Rain fell.', 'A', true), v('rain  fell'), v('Rain, fell', 'B'), v('Sun.', 'B')]).map((g) => [g.shown.text, g.others.length]), [['Rain fell.', 2], ['Rain, fell', 0], ['Sun.', 0]]);
    const marks = (a: string, b: string) => wordDiff(a, b).map((w) => (w.changed ? `[${w.text}]` : w.text)).join('');
    assert.equal(marks('It rained. We left.', 'It rained! We left.'), 'It [rained.] We left.');
    assert.equal(marks('The old clock stopped, and nobody saw it', 'The clock stopped, and no one saw it'), 'The [old] clock stopped, and [nobody] saw it');
    assert.equal(marks('one two', 'one big two'), '[one two]');
    assert.match(marks(`${'word '.repeat(30)}old end`, `${'word '.repeat(30)}new end`), /^…(word )+\[old\] end$/);
  });
  it('keep every wording once, with who wrote it, and know the present one', async () => {
    await edit('eve', 'It rained!');
    await edit('ann', 'The rain fell.');
    assert.deepEqual(await said(), [['The rain fell.', true], ['It rained!', false], ['It rained.', false]]);
    const [now, dot, first] = await versions();
    assert.notEqual(now.by, dot.by); assert.equal(now.by, first.by); assert.ok(dot.by);
    // Back to an earlier one: nothing new, only another one is current.
    await edit('ann', 'It rained.');
    assert.deepEqual(await said(), [['The rain fell.', false], ['It rained!', false], ['It rained.', true]]);
    await p.call('ann', 'PATCH', `/api/cues/${cue}`, { muted: true });
    assert.equal((await versions()).length, 3);
    assert.equal((await p.call('tom', 'GET', `/api/cues/${cue}/versions`)).status, 404);
  });
  it('begin with the wording from before they were kept', async () => {
    await withDb((db) => db.delete(cueVersion).where(eq(cueVersion.cueId, cue)));
    assert.deepEqual((await versions()).map((v) => [v.text, v.by, v.current]), [['It rained.', null, true]]);
    await edit('eve', 'It poured.');
    assert.deepEqual((await versions()).map((v) => [v.text, !!v.by, v.current]), [['It poured.', true, true], ['It rained.', false, false]]);
  });
  it('come back with a removed cue, in its place, with its notes', async () => {
    const next = (await p.call('ann', 'POST', `/api/scenes/${scene}/cues`, { type: 'speech', text: 'Then sun.', afterCueId: cue })).body.created;
    await p.call('ann', 'POST', `/api/projects/${book}/notes`, { type: 'comment', textMd: 'Keep this', target: { kind: 'cue', id: cue } });
    const before = await texts();
    assert.equal((await p.call('ann', 'DELETE', `/api/cues/${cue}`)).status, 200);
    assert.deepEqual(await texts(), before.filter((t: string) => t !== 'It poured.'));
    const list = (await p.call('eve', 'GET', `/api/segments/${segment}/removed-cues`)).body.cues;
    assert.deepEqual(list.map((c: any) => [c.cueId, c.text, c.versions, c.sceneId]), [[cue, 'It poured.', 2, scene]]);
    const gone = (await p.call('eve', 'GET', `/api/segments/${segment}/removed-cues/${cue}/versions`)).body.versions;
    assert.deepEqual(gone.map((v: any) => [v.text, v.current]), [['It poured.', true], ['It rained.', false]]);
    assert.equal((await p.call('ann', 'GET', `/api/segments/${segment}/removed-cues/${next}/versions`)).status, 404);
    const r = await p.call('ann', 'POST', `/api/scenes/${scene}/removed-cues/${cue}/restore`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(await texts(), before);
    assert.equal((await versions()).length, 2);
    assert.ok(JSON.stringify((await p.call('ann', 'GET', `/api/projects/${book}/notes`)).body).includes('Keep this'));
    assert.deepEqual((await p.call('ann', 'GET', `/api/segments/${segment}/removed-cues`)).body.cues, []);
    assert.equal((await p.call('ann', 'POST', `/api/scenes/${scene}/removed-cues/${cue}/restore`, {})).status, 409);
    await p.call('ann', 'DELETE', `/api/cues/${next}?forever=1`);
  });
  it('come back with its takes, at the same time and length', async () => {
    const id = (await p.call('ann', 'POST', `/api/scenes/${scene}/cues`, { type: 'speech', text: 'With audio.' })).body.created;
    const wav = Buffer.alloc(44 + 96000); wav.write('RIFF', 0); wav.writeUInt32LE(36 + 96000, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(96000, 40);
    const up = await app.inject({ method: 'POST', url: `/api/cues/${id}/upload?name=a.wav`, payload: wav, headers: { cookie: p.cookies.ann!, 'content-type': 'application/octet-stream' } });
    assert.ok(up.statusCode < 300, up.body);
    const find = async () => (await p.call('ann', 'GET', `/api/segments/${segment}`)).body.scenes.flatMap((s: any) => s.cues).find((c: any) => c.id === id);
    const before = await find();
    assert.equal(before.clips.length, 1);
    await p.call('ann', 'DELETE', `/api/cues/${id}`);
    assert.equal(await find(), undefined);
    assert.equal((await p.call('ann', 'POST', `/api/scenes/${scene}/removed-cues/${id}/restore`, {})).status, 200);
    const after = await find();
    assert.deepEqual([after.clipId, after.clips.length, after.lengthMs, after.startMs, after.text], [before.clipId, 1, before.lengthMs, before.startMs, before.text]);
    await p.call('ann', 'DELETE', `/api/cues/${id}?forever=1`);
  });
  it('go with a cue removed for good, which undo does not bring back', async () => {
    const id = (await p.call('ann', 'POST', `/api/scenes/${scene}/cues`, { type: 'speech', text: 'Gone soon.' })).body.created;
    const r = await p.raw('ann', 'DELETE', `/api/cues/${id}?forever=1`);
    assert.equal(r.statusCode, 200); assert.equal(r.headers['x-undo'], undefined);
    assert.equal((await withDb((db) => db.select().from(cueVersion).where(eq(cueVersion.cueId, id)))).length, 0);
    const kept = (await p.call('ann', 'POST', `/api/scenes/${scene}/cues`, { type: 'speech', text: 'Later.' })).body.created;
    await p.call('ann', 'DELETE', `/api/cues/${kept}`);
    assert.deepEqual((await p.call('ann', 'DELETE', `/api/segments/${segment}/removed-cues/${kept}`)).body.cues, []);
    assert.equal((await withDb((db) => db.select().from(cueVersion).where(eq(cueVersion.cueId, kept)))).length, 0);
  });
  it('of a removed cue stay while undo can bring it back; of one that went with its scene, no longer', async () => {
    const other = (await p.call('ann', 'POST', `/api/segments/${segment}/scenes`, {})).body.created;
    const id = (await p.call('ann', 'POST', `/api/scenes/${other}/cues`, { type: 'speech', text: 'In a scene.' })).body.created;
    const gone = await p.raw('ann', 'DELETE', `/api/scenes/${other}`);
    assert.deepEqual((await p.call('ann', 'GET', `/api/segments/${segment}/removed-cues`)).body.cues, []);
    assert.equal((await p.call('ann', 'POST', '/api/undo', { steps: [step(gone)] })).status, 200);
    assert.deepEqual(await said(id), [['In a scene.', true]]);
    await p.call('ann', 'POST', '/api/undo', { steps: [step(gone)], redo: true });
    const mine = await p.raw('ann', 'DELETE', `/api/cues/${cue}`);
    await withDb((db) => forgetGoneCues(db, new Date(Date.now() + 60 * 86_400_000)));
    const left = await withDb((db) => db.select({ c: cueVersion.cueId }).from(cueVersion).where(eq(cueVersion.projectId, book)));
    assert.ok(!left.some((x) => x.c === id)); assert.ok(left.some((x) => x.c === cue));
    assert.equal((await p.call('ann', 'POST', '/api/undo', { steps: [step(mine)] })).status, 200);
    assert.deepEqual((await p.call('ann', 'GET', `/api/segments/${segment}/removed-cues`)).body.cues, []);
    await withDb((db) => forgetGoneCues(db, new Date(Date.now() + 60 * 86_400_000)));
    assert.equal((await withDb((db) => db.select().from(removedCue).where(eq(removedCue.projectId, book)))).length, 0);
  });
  it('come back in a translation as they were: neither muted nor flagged as removed', async () => {
    const id = (await p.call('ann', 'POST', `/api/scenes/${scene}/cues`, { type: 'speech', text: 'Translate me.' })).body.created;
    const editions = async () => (await p.call('ann', 'GET', `/api/projects/${book}/editions`)).body.editions as any[];
    const [original] = await editions();
    assert.ok((await p.call('ann', 'POST', `/api/projects/${book}/editions`, { source: original.id, title: 'Tradução', language: 'pt-BR' })).status < 300);
    const mate = async () => (await withDb((db) => db.select().from(cueTable).where(eq(cueTable.sourceId, id)))).map((c) => [c.muted, c.review]);
    const was = await mate();
    assert.equal(was.length, 1);
    await p.call('ann', 'DELETE', `/api/cues/${id}`);
    assert.deepEqual(await mate(), [[true, 'removed']]);
    assert.equal((await p.call('ann', 'POST', `/api/scenes/${scene}/removed-cues/${id}/restore`, {})).status, 200);
    assert.equal((await mate()).length, 1); assert.equal((await mate())[0]![0], false); assert.notEqual((await mate())[0]![1], 'removed');
  });
  it('leads from a cue to the one linked to it in another edition, else to the nearest that has one', async () => {
    const sg = (await p.call('ann', 'POST', `/api/chapters/${(await p.call('ann', 'GET', `/api/projects/${book}/story`)).body.chapters[0].id}/segments`, { title: 'Pairs' })).body.created;
    const sc = (await p.call('ann', 'GET', `/api/segments/${sg}`)).body.scenes[0].id, add = async (text: string, after: string | null) => (await p.call('ann', 'POST', `/api/scenes/${sc}/cues`, { type: 'speech', text, afterCueId: after })).body.created as string;
    const a = await add('One.', null), b = await add('Two.', a);
    const original = (await p.call('ann', 'GET', `/api/projects/${book}/editions`)).body.editions.find((e: any) => e.isOriginal).id;
    const copies = []; for (const title of ['Dois', 'Zwei']) copies.push((await p.call('ann', 'POST', `/api/projects/${book}/editions`, { source: original, title, language: 'pt-BR' })).body.id);
    const mates = await withDb((db) => db.select().from(cueTable).where(eq(cueTable.sourceId, b)));
    const to = async (segment: string, edition: string, cue?: string) => (await p.call('ann', 'GET', `/api/segments/${segment}/counterpart?edition=${edition}${cue ? `&cue=${cue}` : ''}`)).body;
    const there = await to(sg, copies[0], b);
    assert.ok(mates.some((m) => m.id === there.cueId));
    assert.deepEqual(await to(there.segmentId, original, there.cueId), { segmentId: sg, cueId: b });
    const other = await to(there.segmentId, copies[1], there.cueId); // between two translations
    assert.ok(mates.some((m) => m.id === other.cueId) && other.cueId !== there.cueId);
    assert.deepEqual(await to(sg, copies[0]), { segmentId: there.segmentId });
    // All pairs of two linked segments, for views locked together.
    const pairs = async (segment: string, edition: string) => (await p.call('ann', 'GET', `/api/segments/${segment}/pairs?edition=${edition}`)).body;
    const all = await pairs(there.segmentId, copies[1]);
    assert.equal(all.segmentId, other.segmentId); assert.equal(all.cues[there.cueId], other.cueId);
    assert.deepEqual(await pairs(sg, original), { segmentId: null, cues: {} }, 'its own edition');
    await withDb((db) => db.update(cueTable).set({ sourceId: null }).where(eq(cueTable.id, there.cueId)));
    assert.equal((await pairs(sg, copies[0])).cues[b], undefined);
    assert.deepEqual(await to(sg, copies[0], b), await to(sg, copies[0], a), 'the one before it');
  });
  it('of cues removed one after another go back in the order they had, whichever comes first', async () => {
    const sg = (await p.call('ann', 'POST', `/api/chapters/${(await p.call('ann', 'GET', `/api/projects/${book}/story`)).body.chapters[0].id}/segments`, { title: 'Order' })).body.created;
    const sc = (await p.call('ann', 'GET', `/api/segments/${sg}`)).body.scenes[0].id, id: Record<string, string> = {};
    for (const c of (await p.call('ann', 'GET', `/api/segments/${sg}`)).body.scenes[0].cues) await p.call('ann', 'DELETE', `/api/cues/${c.id}?forever=1`);
    let last: string | null = null;
    for (const t of ['A', 'B', 'C', 'D', 'E']) id[t] = last = (await p.call('ann', 'POST', `/api/scenes/${sc}/cues`, { type: 'speech', text: t, afterCueId: last })).body.created;
    const now = async () => (await p.call('ann', 'GET', `/api/segments/${sg}`)).body.scenes;
    const line = async () => { // as the script shows it, the removed ones in small letters
      const scenes = await now(), { at, lost } = placeRemoved(scenes, (await p.call('ann', 'GET', `/api/segments/${sg}/removed-cues`)).body.cues as any[]);
      const s = (l?: any[]) => (l ?? []).map((r) => r.text.toLowerCase()).join('');
      return scenes.map((x: any) => s(at.get(x.id)!.get('')) + x.cues.map((c: any) => c.text + s(at.get(x.id)!.get(c.id))).join('')).join('|') + (lost.length ? `?${s(lost)}` : '');
    };
    const back = (t: string) => p.call('ann', 'POST', `/api/scenes/${sc}/removed-cues/${id[t]}/restore`, {});
    for (const t of ['B', 'A', 'D', 'C']) await p.call('ann', 'DELETE', `/api/cues/${id[t]}`);
    assert.equal(await line(), 'abcdE');
    await back('B'); assert.equal(await line(), 'aBcdE');
    await back('D'); assert.equal(await line(), 'aBcDE');
    await p.call('ann', 'DELETE', `/api/cues/${id.B}?forever=1`); assert.equal(await line(), 'acDE');
    await back('C'); await back('A'); assert.equal(await line(), 'ACDE');
    // With its scene split, a removed cue stays with the cue it followed; with that scene gone, it is still known.
    await p.call('ann', 'POST', `/api/scenes/${sc}/split`, { beforeCueId: id.D });
    await p.call('ann', 'DELETE', `/api/cues/${id.E}`); assert.equal(await line(), 'AC|De');
    await p.call('ann', 'DELETE', `/api/scenes/${(await now())[1].id}`); assert.equal(await line(), 'AC?e');
    assert.equal((await back('E')).status, 200); assert.equal(await line(), 'ACE');
  });
});

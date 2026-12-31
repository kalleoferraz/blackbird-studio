// "Import scene": reading a text export back, speeches from the words of a recording, and both imports through the API
// (with a local stand-in for ElevenLabs).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { sceneMarkdownLines, type MdCue } from '../src/shared/script-markdown.js';
import { characterNamed, foldName, parseSceneMarkdown } from '../src/shared/scene-text.js';
import { speechesOf, voicesOf, type HeardWord } from '../src/shared/scene-audio.js';

const root = mkdtempSync(path.join(tmpdir(), 'scimp-'));
process.env.LIBRARY_ROOT = root;

const { buildApp } = await import('../src/server/app.js');
const { stopAudioJobs, audioJobsIdle } = await import('../src/audio/jobs.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { withDb } = await import('../src/db/client.js');
const { closeResizePool } = await import('../src/library/pool.js');
const { encryptSecret, putUserSetting } = await import('../src/settings/settings.js');
const { people } = await import('./support/people.js');
const { wavFile } = await import('./support/wav.js');

const HEAD = '**Book**\n\n__01 · One > 02 · Two__\n\n--------------\n';
const who: Record<string, string> = { m: 'Márcia', j: 'João-Pedro' };

describe('names', () => {
  it('ignore case, accents and signs', () => {
    assert.equal(foldName('Conceição'), foldName('CONCEICAO'));
    assert.equal(foldName('João-Pedro'), foldName('joao pedro'));
    assert.equal(foldName('Weiß'), foldName('WEISS'));
    assert.notEqual(foldName('Ana'), foldName('Anna'));
    assert.notEqual(foldName('李'), foldName('王'));
  });
  it('are left to the author when several characters are alike', () => {
    const list = [{ name: 'Zoe' }, { name: 'Zoë' }];
    assert.equal(characterNamed('ZOË', list)?.name, 'Zoë');
    assert.equal(characterNamed('Zo-e', list), null);
    assert.equal(characterNamed('Bia', list), null);
  });
});

describe('a text export read back', () => {
  const cues: MdCue[] = [
    { id: '1', type: 'speech', startMs: 0, text: 'Night fell (slowly).', characterId: 'n' },
    { id: '2', type: 'sfx', startMs: 1, text: 'door [old] slam', characterId: null, refs: [{ key: 'Foley', href: null }] },
    { id: '3', type: 'speech', startMs: 2, text: 'Who is **there**?\nAnswer!', characterId: 'm', refs: [{ key: 'Smith20', href: 'https://x.org/a_(b)' }, { key: 'Doe', href: null }] },
    { id: '4', type: 'music', startMs: 3, text: 'slow waltz', characterId: null },
    { id: '5', type: 'music', lyrics: true, startMs: 4, text: 'One\nTwo\n\nThree', characterId: null },
    { id: '6', type: 'speech', startMs: 5, text: 'Me.', characterId: 'j' },
  ];
  const md = HEAD + sceneMarkdownLines('The door', 1, cues, (id) => who[id]).join('\n') + '\n';
  it('gives the same cues, speakers and references', () => {
    const s = parseSceneMarkdown(md.replace(/\n/g, '\r\n'), (k) => ['Foley', 'Smith20', 'Doe'].includes(k));
    assert.equal(s.title, 'The door');
    assert.equal(s.several, false);
    assert.deepEqual(s.speakers, ['Márcia', 'João-Pedro']);
    assert.deepEqual(s.cues.map((c) => [c.type, c.lyrics, c.speaker, c.text, c.refs]), [
      ['speech', false, null, 'Night fell (slowly).', []],
      ['sfx', false, null, 'door [old] slam', ['Foley']],
      ['speech', false, 'Márcia', 'Who is **there**?\nAnswer!', ['Smith20', 'Doe']],
      ['music', false, null, 'slow waltz', []],
      ['music', true, null, 'One\nTwo\n\nThree', []],
      ['speech', false, 'João-Pedro', 'Me.', []],
    ]);
  });
  it('keeps unknown keys in the text, and drops the number a scene gets by itself', () => {
    const s = parseSceneMarkdown(HEAD + '\n# Scene 3\n\n**Ana**: hi (Doe)\n\n[SFX: rain] (Doe)\n');
    assert.equal(s.title, null);
    assert.deepEqual(s.cues.map((c) => [c.speaker, c.text]), [['Ana', 'hi (Doe)'], [null, 'rain (Doe)']]);
  });
  it('knows a file with several scenes', () => {
    assert.equal(parseSceneMarkdown('# Chapter\n\n## Segment\n\n### Scene\n\ntext').several, true);
    assert.equal(parseSceneMarkdown('# Scene\n\ntext').several, false);
  });
});

/** Words of a voice, 300 ms each with 100 ms between them. */
const say = (voice: string, from: number, text: string): HeardWord[] => text.split(' ').flatMap((t, i) => [
  ...(i ? [{ text: ' ', startMs: from + i * 400 - 100, endMs: from + i * 400, voice, spacing: true }] : []),
  { text: t, startMs: from + i * 400, endMs: from + i * 400 + 300, voice }]);

describe('speeches of a recording', () => {
  const words = [...say('a', 1000, 'Hello my dear'), ...say('b', 2200, 'Hi there'), ...say('a', 3200, 'So long'), ...say('a', 5400, 'Still here')];
  it('begin with another voice or after a pause, and keep half of the silence between them', () => {
    const s = speechesOf(words, 10_000);
    assert.deepEqual(s.map((x) => [x.who, x.text]), [['a', 'Hello my dear'], ['b', 'Hi there'], ['a', 'So long'], ['a', 'Still here']]);
    assert.deepEqual(s.map((x) => [x.offsetMs, x.offsetMs + x.lengthMs]), [[850, 2150], [2150, 3050], [3050, 4200], [5250, 6400]]);
    assert.deepEqual(voicesOf(words, 10_000).map((v) => [v.voice, v.speeches]), [['a', 3], ['b', 1]]);
  });
  it('join two voices of one person, and end with the recording', () => {
    const s = speechesOf(words, 6200, () => 'x');
    assert.deepEqual(s.map((x) => x.text), ['Hello my dear Hi there So long', 'Still here']);
    assert.equal(s[1]!.offsetMs + s[1]!.lengthMs, 6200);
  });
  it('may overlap when people speak at once', () => {
    const s = speechesOf([...say('a', 0, 'one two three'), ...say('b', 500, 'no')], 5000);
    assert.ok(s[1]!.offsetMs < s[0]!.offsetMs + s[0]!.lengthMs);
    assert.equal(s[1]!.leadMs, 0);
  });
});

describe('importing through the API', () => {
  let app: FastifyInstance, server: Server;
  let p: Awaited<ReturnType<typeof people>>;
  let projectId = '', segmentId = '', narrator = '', marcia = '';
  const sent: string[] = [];
  let answer: { status: number; body: unknown } = { status: 200, body: {} };
  const seconds = (w: HeardWord) => ({ text: w.text, start: w.startMs / 1000, end: w.endMs / 1000, type: w.spacing ? 'spacing' : 'word', speaker_id: w.voice });
  const words = [...say('speaker_0', 500, 'Night fell'), ...say('speaker_1', 1600, 'Who is there'), ...say('speaker_0', 5000, 'Nobody came')];
  const raw = { 'content-type': 'application/octet-stream' };
  const send = (name: string, data: Buffer, by = 'ann') => p.call(by, 'POST', `/api/segments/${segmentId}/import-audio?name=${encodeURIComponent(name)}`, data, raw);
  const settled = async (id: string) => {
    for (let i = 0; i < 100; i++) { const r = await p.call('ann', 'GET', `/api/scene-imports/${id}`); if (r.body.state !== 'hearing') return r.body; await new Promise((ok) => setTimeout(ok, 30)); }
    throw new Error('never settled');
  };
  const files = async (): Promise<any[]> => {
    const { asset } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    return withDb((db) => db.select().from(asset).where(eq(asset.projectId, projectId)));
  };

  before(async () => {
    await runMigrations();
    app = buildApp();
    await app.ready();
    p = await people(app, ['ann', 'bob', 'cy'], `imp${Date.now().toString(36)}`);
    const made = await p.call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Imports ${Date.now()}`, language: 'pt-BR' });
    projectId = made.body.id ?? made.body.project?.id;
    segmentId = (await p.call('ann', 'GET', `/api/projects/${projectId}/story`)).body.chapters[0].segments[0].id;
    marcia = (await p.call('ann', 'POST', `/api/projects/${projectId}/characters`, { name: 'Márcia' })).body.id;
    narrator = (await p.call('ann', 'GET', `/api/projects/${projectId}/characters`)).body.characters.find((c: any) => c.isNarrator).id;
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => { sent.push(`${req.url}\n${body.replace(/RIFF[\s\S]*?\r\n--/, '…\r\n--')}`); res.writeHead(answer.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer.body)); });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  });
  after(async () => {
    await p.call('ann', 'DELETE', `/api/projects/${projectId}`);
    await p.leave();
    server.close();
    await app.close(); await stopAudioJobs(); await closeResizePool();
    rmSync(root, { recursive: true, force: true });
  });

  it('makes a scene from a text export, with its references, as one step to undo', async () => {
    const before = (await p.call('ann', 'GET', `/api/segments/${segmentId}`)).body;
    await p.call('ann', 'POST', `/api/projects/${projectId}/references`, { refKey: 'Smith20', textMd: 'A book' });
    const markdown = HEAD + sceneMarkdownLines('The door', 1, [
      { id: '1', type: 'speech', startMs: 0, text: 'Night fell.', characterId: 'n' },
      { id: '2', type: 'speech', startMs: 1, text: 'Who is there?', characterId: 'm', refs: [{ key: 'Smith20', href: null }] },
      { id: '3', type: 'sfx', startMs: 2, text: 'door slam', characterId: null },
      { id: '4', type: 'speech', startMs: 3, text: 'Me.', characterId: 'j' },
    ], (id) => who[id]).join('\n');
    const url = `/api/segments/${segmentId}/import-text`;
    const missing = await p.call('ann', 'POST', url, { markdown, cast: [{ name: 'Márcia', characterId: marcia }] });
    assert.equal(missing.status, 400);
    assert.match(missing.body.message, /João-Pedro/);
    const cast = [{ name: 'Márcia', characterId: marcia }, { name: 'João-Pedro', newName: 'João' }];
    assert.equal((await p.call('cy', 'POST', url, { markdown, cast })).status, 404);
    const res = await app.inject({ method: 'POST', url, payload: { markdown, cast }, headers: { cookie: p.cookies.ann! } });
    assert.equal(res.statusCode, 201, res.body);
    const r = res.json();
    const sc = r.scenes.at(-1);
    assert.deepEqual([sc.id, sc.label, r.scenes.length], [r.created, 'The door', before.scenes.length + 1]);
    const joao = (await p.call('ann', 'GET', `/api/projects/${projectId}/characters`)).body.characters.find((c: any) => c.name === 'João').id;
    assert.deepEqual(sc.cues.map((c: any) => [c.type, c.characterId, c.text]), [['speech', narrator, 'Night fell.'], ['speech', marcia, 'Who is there?'], ['sfx', null, 'door slam'], ['speech', joao, 'Me.']]);
    for (const [i, c] of sc.cues.entries()) if (i) assert.equal(c.startMs, sc.cues[i - 1].startMs + sc.cues[i - 1].lengthMs);
    const notes = (await p.call('ann', 'GET', `/api/projects/${projectId}/notes`)).body.notes.filter((n: any) => n.target?.id === sc.cues[1].id);
    assert.deepEqual(notes.map((n: any) => [n.type, n.refKey]), [['reference', 'Smith20']]);
    const steps = JSON.parse(decodeURIComponent(String(res.headers['x-undo'])));
    assert.deepEqual(steps.map((s: any) => s.text), ['Import scene “The door”']);
    const undone = await p.call('ann', 'POST', '/api/undo', { steps: [steps[0].id] });
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.equal((await p.call('ann', 'GET', `/api/segments/${segmentId}`)).body.scenes.length, before.scenes.length);
  });

  it('puts the scene first when asked', async () => {
    const was = (await p.call('ann', 'GET', `/api/segments/${segmentId}`)).body.scenes.map((s: any) => s.id);
    const url = `/api/segments/${segmentId}/import-text`;
    assert.equal((await p.call('ann', 'POST', url, { markdown: '# First\n\nHello.', cast: [], at: 'middle' })).status, 400);
    const r = await p.call('ann', 'POST', url, { markdown: '# First\n\nHello.', cast: [], at: 'start' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.scenes.map((s: any) => s.id), [r.body.created, ...was]);
  });

  it('refuses files that are not one scene', async () => {
    const url = `/api/segments/${segmentId}/import-text`;
    assert.equal((await p.call('ann', 'POST', url, { markdown: '# A\n\n## B\n\ntext', cast: [] })).body.error, 'several_scenes');
    assert.equal((await p.call('ann', 'POST', url, { markdown: '# A\n', cast: [] })).body.error, 'empty_scene');
  });

  it('makes a scene from a recording: one file, a cue for each speech', async () => {
    const wav = wavFile({ seconds: 8, seed: 71, channels: 1, bits: 16 });
    assert.equal((await send('scene.wav', wav)).status, 409); // no ElevenLabs key
    await withDb(async (db) => {
      await putUserSetting(db, p.ids.ann!, 'ELEVENLABS_API_KEY', encryptSecret('k-test'));
      await putUserSetting(db, p.ids.ann!, 'ELEVENLABS_API_URL', `http://127.0.0.1:${(server.address() as { port: number }).port}`);
    });
    assert.equal((await send('scene.ogg', wav)).status, 400);
    assert.equal((await send('scene.wav', Buffer.from('not audio at all'))).status, 422);
    assert.equal((await send('scene.wav', wav, 'cy')).status, 404);
    assert.equal(sent.length, 0, 'nothing was spent on the refused ones');

    answer = { status: 200, body: { text: 'x', words: words.map(seconds) } };
    const up = await send('scene.wav', wav);
    assert.equal(up.status, 202, JSON.stringify(up.body));
    const heard = await settled(up.body.id);
    assert.equal(heard.state, 'ready', JSON.stringify(heard));
    assert.deepEqual(heard.voices.map((v: any) => [v.voice, v.speeches]), [['speaker_0', 2], ['speaker_1', 1]]);
    for (const [k, v] of [['model_id', 'scribe_v3'], ['diarize', 'true'], ['timestamps_granularity', 'word'], ['language_code', 'pt']]) assert.match(sent[0]!, new RegExp(`name="${k}"\\r\\n\\r\\n${v}`));
    assert.equal((await files()).length, 0, 'nothing is in the library before the voices are chosen');

    const url = `/api/scene-imports/${up.body.id}`;
    assert.equal((await p.call('bob', 'GET', url)).status, 404); // only whoever sent it
    const missing = await p.call('ann', 'POST', `${url}/apply`, { cast: [{ name: 'speaker_0', characterId: narrator }] });
    assert.match(missing.body.message, /Voice 2/);
    const res = await p.raw('ann', 'POST', `${url}/apply`, { cast: [{ name: 'speaker_0', characterId: narrator }, { name: 'speaker_1', characterId: marcia }] });
    assert.equal(res.statusCode, 201, res.body);
    const r = { body: res.json() };
    const sc = r.body.scenes.at(-1);
    assert.equal(sc.id, r.body.created);
    assert.deepEqual(sc.cues.map((c: any) => [c.characterId, c.text]), [[narrator, 'Night fell'], [marcia, 'Who is there'], [narrator, 'Nobody came']]);
    for (const c of sc.cues) {
      const k = c.clips.find((x: any) => x.id === c.clipId);
      assert.deepEqual([k.offsetMs, k.lengthMs, k.origin], [c.startMs, c.lengthMs, 'uploaded']);
    }
    const stored = await files();
    assert.equal(stored.length, 1);
    assert.match(stored[0].path, /^Storyline\/.+\/S\d+ - Scene \d+\/Recording - scene\.wav$/);
    assert.equal((await p.call('ann', 'GET', url)).status, 404);
    await audioJobsIdle();
    assert.equal((await files())[0].status, 'ready');
    // The same recording again, first in the segment: the file is not stored twice.
    const again = await send('again.wav', wav);
    await settled(again.body.id);
    const first = await p.call('ann', 'POST', `/api/scene-imports/${again.body.id}/apply`, { at: 'start', cast: [{ name: 'speaker_0', characterId: narrator }, { name: 'speaker_1', characterId: marcia }] });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.deepEqual([first.body.scenes[0].id, first.body.scenes[0].cues.length, (await files()).length], [first.body.created, 3, 1]);
    assert.equal((await p.call('ann', 'DELETE', `/api/scenes/${first.body.created}`)).status, 200);
    // Undone, the scene goes and its file is in the Trash; redone, both are back.
    const steps = [JSON.parse(decodeURIComponent(String(res.headers['x-undo'])))[0].id];
    const scenes = async () => (await p.call('ann', 'GET', `/api/segments/${segmentId}`)).body.scenes;
    const undone = await p.call('ann', 'POST', '/api/undo', { steps });
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.deepEqual([(await scenes()).some((s: any) => s.id === sc.id), (await files()).length], [false, 0]);
    const redone = await p.call('ann', 'POST', '/api/undo', { steps, redo: true });
    assert.equal(redone.status, 200, JSON.stringify(redone.body));
    assert.deepEqual([(await scenes()).find((s: any) => s.id === sc.id).cues.length, (await files()).length], [3, 1]);
  });

  it('says why a transcription failed, and forgets a dropped recording', async () => {
    answer = { status: 401, body: { detail: { status: 'quota_exceeded', message: 'No credits.' } } };
    const wav = wavFile({ seconds: 2, seed: 72, channels: 1, bits: 16 });
    const up = await send('b.wav', wav);
    const heard = await settled(up.body.id);
    assert.equal(heard.state, 'failed');
    assert.match(heard.error.message, /No credits/);
    assert.equal((await p.call('ann', 'POST', `/api/scene-imports/${up.body.id}/apply`, { cast: [] })).status, 409);
    assert.equal((await p.call('ann', 'DELETE', `/api/scene-imports/${up.body.id}`)).status, 200);
    assert.equal((await p.call('ann', 'GET', `/api/scene-imports/${up.body.id}`)).status, 404);
    assert.equal((await files()).length, 1);
  });
});

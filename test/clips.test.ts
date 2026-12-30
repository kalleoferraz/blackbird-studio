import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, after, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';

const root = mkdtempSync(path.join(tmpdir(), 'clip-'));
process.env.LIBRARY_ROOT = root;

const { sql } = await import('drizzle-orm');
const { buildApp } = await import('../src/server/app.js');
const { audioJobsIdle, stopAudioJobs } = await import('../src/audio/jobs.js');
const { wavFile } = await import('./support/wav.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { withDb } = await import('../src/db/client.js');
const { createUser } = await import('../src/auth/accounts.js');
const { closeResizePool } = await import('../src/library/pool.js');
const { analyseWav } = await import('../src/audio/peaks.js');

/** The level that brings a test file (by its seed) to a loudness, as the lane levels compute it. */
const loudnessOf = (seed: number) => analyseWav(new Uint8Array(wavFile({ seconds: 10, seed }))).loudness.lufs!;
const levelOf = (name: 'birds', target: number) => Math.round((target - loudnessOf({ birds: 3 }[name])) * 10) / 10;

let app: FastifyInstance;
const run = Date.now().toString(36);
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};

async function call(who: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method, url, payload: payload as object, headers: { cookie: cookies[who] ?? '', ...headers } });
  let body: any = null;
  try { body = res.json(); } catch { /* not JSON */ }
  return { status: res.statusCode, body };
}
const upload = (name: string, data: Buffer) =>
  call('ann', 'POST', `/api/projects/${ids.p}/library/files?folder=&name=${encodeURIComponent(name)}`, data, { 'content-type': 'application/octet-stream' });

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  await withDb(async (db) => {
    for (const who of ['ann', 'cy']) {
      const u = await createUser(db, { email: `${who}.clip.${run}@t.test`, displayName: who, password: 'Test-password-123!', mustChangePassword: false });
      ids[who] = u!.id;
    }
  });
  for (const who of ['ann', 'cy']) {
    const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email: `${who}.clip.${run}@t.test`, password: 'Test-password-123!' } });
    cookies[who] = String(res.headers['set-cookie']).split(';')[0]!;
  }
  const p = await call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Clip ${run}`, language: 'en-US' });
  ids.p = p.body.id;
  const story = await call('ann', 'GET', `/api/projects/${ids.p}/story`);
  ids.seg = story.body.chapters[0].segments[0].id;
});

after(async () => {
  await app.close();
  await closeResizePool();
  await stopAudioJobs();
  rmSync(root, { recursive: true, force: true });
});

describe('clips', () => {
  const content = async () => (await call('ann', 'GET', `/api/segments/${ids.seg}`)).body;
  const sfxCue = async (text = 'birds') => {
    const c = await content();
    const r = await call('ann', 'POST', `/api/scenes/${c.scenes[0].id}/cues`, { type: 'sfx', text });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.created as string;
  };
  const cueOf = (body: any, id: string) => body.scenes.flatMap((s: any) => s.cues).find((c: any) => c.id === id);

  it('assigns a piece of an audio file: the cue follows the piece, fades default to 100 ms', async () => {
    const up = await upload('birds.wav', wavFile({ seconds: 10, seed: 3 }));
    assert.equal(up.status, 201, JSON.stringify(up.body));
    ids.birds = up.body.id;
    await audioJobsIdle();
    ids.c1 = await sfxCue();
    const r = await call('ann', 'POST', `/api/cues/${ids.c1}/clips`, { assetId: ids.birds, offsetMs: 2000, lengthMs: 3000 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const cue = cueOf(r.body, ids.c1);
    assert.equal(cue.lengthMs, 3000);
    assert.equal(cue.clipId, r.body.created);
    assert.equal(cue.clips.length, 1);
    assert.deepEqual(
      [cue.clips[0].number, cue.clips[0].offsetMs, cue.clips[0].lengthMs, cue.clips[0].fadeInMs, cue.clips[0].fadeOutMs, cue.clips[0].gainDb, cue.clips[0].name, cue.clips[0].assetDurationMs, cue.clips[0].hasPeaks, cue.clips[0].status],
      [1, 2000, 3000, 100, 100, levelOf('birds', -18), 'birds.wav', 10000, true, 'ready'],
    );
    assert.equal(cue.clips[0].levelAuto, 'auto'); // the first take of a lane is levelled to -18 LUFS
    ids.k1 = r.body.created;
  });

  it('ripples the later cues when the cue length changes', async () => {
    const made = await call('ann', 'POST', `/api/scenes/${(await content()).scenes[0].id}/cues`, { afterCueId: ids.c1, type: 'sfx', text: 'after' });
    ids.c2 = made.body.created;
    const before = cueOf(made.body, ids.c2);
    assert.equal(before.startMs, 3000);
    const r = await call('ann', 'PATCH', `/api/clips/${ids.k1}`, { lengthMs: 4000 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(cueOf(r.body, ids.c1).lengthMs, 4000);
    assert.equal(cueOf(r.body, ids.c2).startMs, 4000);
  });

  it('refuses a piece past the end of the file, long fades, a foreign or non-audio asset', async () => {
    assert.equal((await call('ann', 'PATCH', `/api/clips/${ids.k1}`, { offsetMs: 7000 })).body.error, 'beyond_audio');
    assert.equal((await call('ann', 'PATCH', `/api/clips/${ids.k1}`, { fadeInMs: 3000, fadeOutMs: 2000 })).body.error, 'fades_too_long');
    assert.equal((await call('ann', 'POST', `/api/cues/${ids.c1}/clips`, { assetId: '0'.repeat(26) })).status, 400);
    const other = await call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Other ${run}`, language: 'en-US' });
    const f = await call('ann', 'POST', `/api/projects/${other.body.id}/library/files?folder=&name=x.wav`, wavFile({ seconds: 1, seed: 9 }), { 'content-type': 'application/octet-stream' });
    assert.equal((await call('ann', 'POST', `/api/cues/${ids.c1}/clips`, { assetId: f.body.id })).body.error, 'invalid_asset');
    assert.equal((await call('cy', 'POST', `/api/cues/${ids.c1}/clips`, { assetId: ids.birds })).status, 404);
  });

  it('keeps the cue length by default when it was set by hand, and shortens it for a short file', async () => {
    const short = await upload('short.wav', wavFile({ seconds: 1.5, seed: 4 }));
    await audioJobsIdle();
    ids.c3 = await sfxCue('manual');
    await call('ann', 'PATCH', `/api/cues/${ids.c3}`, { lengthMs: 6000 });
    const long = await call('ann', 'POST', `/api/cues/${ids.c3}/clips`, { assetId: ids.birds, choose: false });
    assert.equal(cueOf(long.body, ids.c3).lengthMs, 6000); // not chosen: the cue is untouched
    assert.equal(cueOf(long.body, ids.c3).clipId, null);
    assert.equal(cueOf(long.body, ids.c3).clips[0].lengthMs, 6000); // the piece defaults to the cue length
    const s = await call('ann', 'POST', `/api/cues/${ids.c3}/clips`, { assetId: short.body.id });
    assert.equal(cueOf(s.body, ids.c3).lengthMs, 1500);
    assert.equal(cueOf(s.body, ids.c3).clips.length, 2);
    assert.equal(cueOf(s.body, ids.c3).clips[1].number, 2);
  });

  it('chooses another take, clears the choice and removes a clip', async () => {
    const c = cueOf(await content(), ids.c3);
    const first = c.clips[0].id;
    const ch = await call('ann', 'POST', `/api/cues/${ids.c3}/choose-clip`, { clipId: first });
    assert.equal(cueOf(ch.body, ids.c3).clipId, first);
    assert.equal(cueOf(ch.body, ids.c3).lengthMs, 6000);
    assert.equal((await call('ann', 'POST', `/api/cues/${ids.c1}/choose-clip`, { clipId: first })).body.error, 'invalid_clip');
    const none = await call('ann', 'POST', `/api/cues/${ids.c3}/choose-clip`, { clipId: null });
    assert.equal(cueOf(none.body, ids.c3).clipId, null);
    const del = await call('ann', 'DELETE', `/api/clips/${first}`);
    assert.equal(cueOf(del.body, ids.c3).clips.length, 1);
    const used = await call('ann', 'DELETE', `/api/assets/${ids.birds}`);
    assert.equal(used.status, 409); // still used by the clip of the first cue
  });

  it('squeezes fades when the piece gets shorter, and removing the chosen clip leaves the cue', async () => {
    const r = await call('ann', 'PATCH', `/api/clips/${ids.k1}`, { lengthMs: 150 });
    assert.equal(r.status, 200);
    const k = cueOf(r.body, ids.c1).clips[0];
    assert.ok(k.fadeInMs + k.fadeOutMs <= 150);
    const d = await call('ann', 'DELETE', `/api/clips/${ids.k1}`);
    assert.equal(cueOf(d.body, ids.c1).clipId, null);
    assert.equal(cueOf(d.body, ids.c1).lengthMs, 150);
  });

  it('stores a recording under Storyline as the next take and chooses it', async () => {
    const { encodeWavToMp3 } = await import('../src/audio/encode.js');
    const { sanitizePart } = await import('../src/library/storyline.js');
    assert.equal(sanitizePart('Ação à Straße — "Hello"!'), 'Acao a Str');
    assert.equal(sanitizePart('???'), 'untitled');
    const mp3 = Buffer.from(await encodeWavToMp3(wavFile({ seconds: 2, seed: 21, sampleRate: 44100, channels: 1 })));
    const cueId = await sfxCue('Splash!');
    const rec = (data: Buffer) => call('ann', 'POST', `/api/cues/${cueId}/recording`, data, { 'content-type': 'application/octet-stream' });
    const r = await rec(mp3);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.path, /^Storyline\/01 - [^/]+\/01 - [^/]+\/S1(?: - [^/]+)?\/\d{4}\.R1 - [^/]+ - Splash\.mp3$/);
    const cue = cueOf(r.body, cueId);
    assert.equal(cue.clipId, r.body.created);
    assert.equal(cue.clips[0].origin, 'human-recorded');
    assert.ok(Math.abs(cue.lengthMs - 2000) < 100, String(cue.lengthMs));
    const again = await rec(Buffer.from(await encodeWavToMp3(wavFile({ seconds: 1, seed: 22, sampleRate: 44100, channels: 1 }))));
    assert.match(again.body.path, /\/\d{4}\.R2 - [^/]+ - Splash\.mp3$/);
    assert.equal(cueOf(again.body, cueId).clips.length, 2);
    assert.equal((await call('cy', 'POST', `/api/cues/${cueId}/recording`, mp3, { 'content-type': 'application/octet-stream' })).status, 404);
    assert.equal((await rec(Buffer.from('not audio at all'))).status >= 400, true);
  });

  it('records a new speech cue without a character, and leaves none behind when the recording is unusable', async () => {
    const before = (await content()).scenes[0];
    const first = before.cues[0].id;
    const headers = { 'content-type': 'application/octet-stream' };
    const url = `/api/scenes/${before.id}/record-cue?afterCueId=${first}`;
    const wav = wavFile({ seconds: 2, seed: 131, sampleRate: 48000, channels: 1, bits: 24 });
    assert.equal((await call('cy', 'POST', url, wav, headers)).status, 404);
    const r = await call('ann', 'POST', url, wav, headers);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const made = cueOf(r.body, r.body.cueId);
    assert.deepEqual([made.type, made.characterId, made.text, made.clipId], ['speech', null, '', r.body.created]);
    assert.ok(Math.abs(made.lengthMs - 2000) < 100, String(made.lengthMs));
    assert.equal(r.body.scenes[0].cues.length, before.cues.length + 1);
    const bad = await call('ann', 'POST', url, Buffer.from('not audio at all'), headers);
    assert.ok(bad.status >= 400, String(bad.status));
    assert.equal((await content()).scenes[0].cues.length, before.cues.length + 1);
    // No ElevenLabs key: the transcription says so and the take stays.
    const t = await call('ann', 'POST', `/api/cues/${r.body.cueId}/transcribe`, {});
    assert.equal(t.status, 409, JSON.stringify(t.body));
    await audioJobsIdle();
    // With a key (here a local stand-in for ElevenLabs) the words go into the cue, once.
    const { createServer } = await import('node:http');
    const sent: string[] = [];
    const fake = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => { sent.push(`${req.url}\n${body}`); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ text: ' Once upon a time. ' })); });
    });
    await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
    const { withDb } = await import('../src/db/client.js');
    const { encryptSecret, putUserSetting } = await import('../src/settings/settings.js');
    const annId = (await call('ann', 'GET', '/api/me')).body.user.id as string;
    await withDb(async (db) => {
      await putUserSetting(db, annId, 'ELEVENLABS_API_KEY', encryptSecret('k-test'));
      await putUserSetting(db, annId, 'ELEVENLABS_API_URL', `http://127.0.0.1:${(fake.address() as { port: number }).port}`);
    });
    try {
      const done = await call('ann', 'POST', `/api/cues/${r.body.cueId}/transcribe`, {});
      assert.equal(done.status, 200, JSON.stringify(done.body));
      const filled = cueOf(done.body, r.body.cueId);
      assert.equal(filled.text, 'Once upon a time.');
      assert.equal(filled.lengthMs, made.lengthMs); // the take keeps deciding the length
      assert.match(sent[0]!, /^\/v1\/speech-to-text\n/);
      assert.match(sent[0]!, /name="model_id"\r\n\r\nscribe_v3/);
      assert.match(sent[0]!, /name="language_code"\r\n\r\nen/);
      assert.equal((await call('ann', 'POST', `/api/cues/${r.body.cueId}/transcribe`, {})).status, 409); // nothing is overwritten
      assert.equal(sent.length, 1);
      const heard = await call('ann', 'POST', `/api/cues/${r.body.cueId}/transcribe`, { preview: true }); // returned, not written
      assert.equal(heard.status, 200, JSON.stringify(heard.body));
      assert.deepEqual(heard.body, { text: 'Once upon a time.' });
      assert.equal(sent.length, 2);
    } finally {
      await withDb(async (db) => { await putUserSetting(db, annId, 'ELEVENLABS_API_KEY', null); await putUserSetting(db, annId, 'ELEVENLABS_API_URL', null); });
      fake.close();
    }
  });

  it('renames the Storyline folders when a chapter or segment is renamed or moved', async () => {
    const story = (await call('ann', 'GET', `/api/projects/${ids.p}/story`)).body;
    const ch = story.chapters[0];
    const sg = ch.segments[0];
    const cueId = await sfxCue('Moves along');
    const r = await call('ann', 'POST', `/api/cues/${cueId}/recording`, wavFile({ seconds: 1, seed: 88, sampleRate: 48000, channels: 1, bits: 24 }), { 'content-type': 'application/octet-stream' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const pathNow = async () => (await call('ann', 'GET', `/api/segments/${sg.id}`)).body.scenes.flatMap((s: any) => s.cues).find((c: any) => c.id === cueId);
    const where = async () => {
      const cue = await pathNow();
      const { withDb } = await import('../src/db/client.js');
      const { asset, clip } = await import('../src/db/schema.js');
      const { eq } = await import('drizzle-orm');
      const row = (await withDb((db) => db.select({ p: asset.path, light: asset.lightweightPath, projectId: asset.projectId }).from(clip).innerJoin(asset, eq(asset.id, clip.assetId)).where(eq(clip.id, cue.clipId))))[0]!;
      const { blobStore } = await import('../src/storage/blob-store.js');
      assert.ok((await blobStore().size(row.projectId, row.p)) !== null, `on disk: ${row.p}`);
      return row.p;
    };
    const name = (p: string) => p.slice(p.lastIndexOf('/') + 1);
    const first = await where();
    const long = 'A chapter with a rather long title';
    assert.equal((await call('ann', 'PATCH', `/api/chapters/${ch.id}`, { title: long })).status, 200);
    const renamed = await where();
    assert.ok(renamed.startsWith(`Storyline/01 - ${long}/01 - `), renamed);
    assert.equal(name(renamed), name(first));
    // Letter case only, then the segment's title.
    await call('ann', 'PATCH', `/api/chapters/${ch.id}`, { title: long.toUpperCase() });
    assert.ok((await where()).startsWith(`Storyline/01 - ${long.toUpperCase()}/`));
    await call('ann', 'PATCH', `/api/segments/${sg.id}`, { title: 'Opening of the story' });
    assert.ok((await where()).startsWith(`Storyline/01 - ${long.toUpperCase()}/01 - Opening of the story/`));
    // A new first segment moved above it takes number 01.
    const added = (await call('ann', 'POST', `/api/chapters/${ch.id}/segments`, { title: 'Prelude' })).body.created;
    await call('ann', 'POST', `/api/segments/${added}/move`, { chapterId: ch.id, position: 1 });
    assert.ok((await where()).includes('/02 - Opening of the story/'));
    assert.equal((await call('ann', 'DELETE', `/api/segments/${added}`)).status, 200);
    assert.ok((await where()).includes('/01 - Opening of the story/'));
    await call('ann', 'PATCH', `/api/segments/${sg.id}`, { title: sg.title });
    await call('ann', 'PATCH', `/api/chapters/${ch.id}`, { title: ch.title });
    assert.equal(await where(), first);
    // The scene's folder follows its label (2026-12-01).
    const sceneId = (await call('ann', 'GET', `/api/segments/${sg.id}`)).body.scenes.find((s: any) => s.cues.some((c: any) => c.id === cueId)).id;
    const label = (await call('ann', 'GET', `/api/segments/${sg.id}`)).body.scenes.find((s: any) => s.id === sceneId).label;
    assert.equal((await call('ann', 'PATCH', `/api/scenes/${sceneId}`, { label: 'Night by the river' })).status, 200);
    assert.match(await where(), /\/S\d+ - Night by the river\/[^/]+$/);
    assert.equal(name(await where()), name(first));
    await call('ann', 'PATCH', `/api/scenes/${sceneId}`, { label });
    assert.equal(await where(), first);
  });

  it('says where a take came from', async () => {
    const cueId = await sfxCue('Where from');
    const r = await call('ann', 'POST', `/api/cues/${cueId}/recording?device=${encodeURIComponent('Test Mic (USB)')}&rate=48000`, wavFile({ seconds: 1, seed: 77, sampleRate: 48000, channels: 1, bits: 24 }), { 'content-type': 'application/octet-stream' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const info = await call('ann', 'GET', `/api/clips/${r.body.created}/info`);
    assert.deepEqual(info.body.capture, { device: 'Test Mic (USB)', sampleRate: 48000 });
    assert.equal(info.body.file.path, r.body.path);
    assert.equal(info.body.generation, null);
    assert.ok(cueOf(r.body, cueId).clips[0].createdAt);
    const other = await sfxCue('Picked');
    const picked = await call('ann', 'POST', `/api/cues/${other}/clips`, { assetId: info.body.file.assetId });
    assert.equal(cueOf(picked.body, other).clips[0].origin, 'uploaded');
    assert.equal((await call('cy', 'GET', `/api/clips/${r.body.created}/info`)).status, 404);
  });

  it('stores a recorded WAV as the master and the worker derives the MP3 copy', async () => {
    const cueId = await sfxCue('Wav take');
    const wav = wavFile({ seconds: 2, seed: 51, sampleRate: 48000, channels: 1, bits: 24 });
    const r = await call('ann', 'POST', `/api/cues/${cueId}/recording`, wav, { 'content-type': 'application/octet-stream' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.path, /\/\d{4}\.R1 - [^/]+ - Wav take\.wav$/);
    assert.ok(Math.abs(cueOf(r.body, cueId).lengthMs - 2000) < 100);
    await audioJobsIdle();
    const row = (await withDb((db) => db.execute(sql`SELECT status, lightweight_path AS lw FROM asset WHERE project_id = ${ids.p} AND path = ${r.body.path}`)) as any)[0][0];
    assert.equal(row.status, 'ready');
    assert.match(row.lw, /\/\d{4}\.R1 - [^/]+ - Wav take\.mp3$/);
  });

  it('lets an unplayed take be deleted from the library, but not the one a cue plays', async () => {
    const { encodeWavToMp3 } = await import('../src/audio/encode.js');
    const cueId = await sfxCue('Takes');
    const rec = async (seed: number) => call('ann', 'POST', `/api/cues/${cueId}/recording`, Buffer.from(await encodeWavToMp3(wavFile({ seconds: 1, seed, sampleRate: 44100, channels: 1 }))), { 'content-type': 'application/octet-stream' });
    const first = await rec(31);
    const second = await rec(32);
    const c = cueOf(second.body, cueId);
    assert.equal(c.clips.length, 2);
    assert.equal(c.clipId, second.body.created); // the newest take is the one played
    const firstAsset = c.clips[0].assetId, secondAsset = c.clips[1].assetId;
    assert.equal((await call('ann', 'DELETE', `/api/assets/${secondAsset}`)).status, 409);
    const del = await call('ann', 'DELETE', `/api/assets/${firstAsset}`);
    assert.equal(del.status, 200, JSON.stringify(del.body));
    const left = cueOf(await content(), cueId);
    assert.deepEqual(left.clips.map((k: any) => k.id), [second.body.created]);
    void first;
  });

  it('learns the speech rate from recorded speech takes, and only from them', async () => {
    const { encodeWavToMp3 } = await import('../src/audio/encode.js');
    const { estimateSpeechMs } = await import('../src/shared/estimate.js');
    // The rate is learned per edition; this project has only the original one.
    const learned = async () => (await withDb((db) => db.execute(sql`SELECT speech_units AS u, speech_ms AS m FROM edition WHERE project_id = ${ids.p}`)) as any)[0][0];
    const before = await learned();
    const c = await content();
    const made = await call('ann', 'POST', `/api/scenes/${c.scenes[0].id}/cues`, { type: 'speech', text: 'Once upon a time there was a quiet little house by the sea.' });
    const cueId = made.body.created;
    const mp3 = Buffer.from(await encodeWavToMp3(wavFile({ seconds: 6, seed: 41, sampleRate: 44100, channels: 1 })));
    const r = await call('ann', 'POST', `/api/cues/${cueId}/recording`, mp3, { 'content-type': 'application/octet-stream' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const after = await learned();
    assert.ok(Number(after.u) > Number(before.u) + 10, JSON.stringify([before, after]));
    assert.ok(Math.abs(Number(after.m) - Number(before.m) - 6000) < 150);
    // An sfx take teaches nothing.
    const sfx = await sfxCue('wind');
    await call('ann', 'POST', `/api/cues/${sfx}/recording`, Buffer.from(await encodeWavToMp3(wavFile({ seconds: 2, seed: 42, sampleRate: 44100, channels: 1 }))), { 'content-type': 'application/octet-stream' });
    assert.equal(Number((await learned()).u), Number(after.u));
    // New estimates use the learned rate; the language's rate alone would give another number.
    const text = 'A new line of speech for this project, about the same length.';
    const again = await call('ann', 'POST', `/api/scenes/${c.scenes[0].id}/cues`, { type: 'speech', text });
    const len = cueOf(again.body, again.body.created).lengthMs;
    assert.notEqual(len, estimateSpeechMs(text, 'en-US'));
  });
});

describe('lane levels', () => {
  let seg = '';
  const content = async () => (await call('ann', 'GET', `/api/segments/${seg}`)).body;
  const cueOf = (body: any, id: string) => body.scenes.flatMap((s: any) => s.cues).find((c: any) => c.id === id);
  const chosen = (body: any, id: string) => { const c = cueOf(body, id); return c.clips.find((k: any) => k.id === c.clipId); };

  before(async () => {
    const p = await call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Levels ${run}`, language: 'en-US' });
    ids.p2 = p.body.id;
    seg = (await call('ann', 'GET', `/api/projects/${ids.p2}/story`)).body.chapters[0].segments[0].id;
    for (const [name, seed] of [['one.wav', 5], ['two.wav', 9]] as const) {
      const up = await call('ann', 'POST', `/api/projects/${ids.p2}/library/files?folder=&name=${name}`, wavFile({ seconds: 10, seed }), { 'content-type': 'application/octet-stream' });
      assert.equal(up.status, 201, JSON.stringify(up.body));
      ids[name] = up.body.id;
    }
    await audioJobsIdle();
  });

  it('levels the first take to -18 LUFS, and a later take to how loud the cue before it plays', async () => {
    const c = await content();
    ids.l1 = (await call('ann', 'POST', `/api/scenes/${c.scenes[0].id}/cues`, { type: 'sfx', text: 'one' })).body.created;
    let r = await call('ann', 'POST', `/api/cues/${ids.l1}/clips`, { assetId: ids['one.wav'] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const first = chosen(r.body, ids.l1);
    assert.equal(first.gainDb, Math.round((-18 - loudnessOf(5)) * 10) / 10);
    assert.equal(first.levelAuto, 'auto');
    // The author makes it louder by hand: the level is no longer automatic, and the next take follows the new loudness.
    r = await call('ann', 'PATCH', `/api/clips/${first.id}`, { gainDb: -8 });
    assert.equal(chosen(r.body, ids.l1).levelAuto, null);
    ids.l2 = (await call('ann', 'POST', `/api/scenes/${c.scenes[0].id}/cues`, { afterCueId: ids.l1, type: 'sfx', text: 'two' })).body.created;
    r = await call('ann', 'POST', `/api/cues/${ids.l2}/clips`, { assetId: ids['two.wav'] });
    const second = chosen(r.body, ids.l2);
    assert.equal(cueOf(r.body, ids.l2).laneId, cueOf(r.body, ids.l1).laneId);
    assert.equal(second.gainDb, Math.round((loudnessOf(5) - 8 - loudnessOf(9)) * 10) / 10);
    assert.equal(second.levelAuto, 'auto');
  });

  it('moves every level of the lane by the same amount, within the slider range', async () => {
    const before = await content();
    const lane = cueOf(before, ids.l1).laneId;
    const g1 = chosen(before, ids.l1).gainDb, g2 = chosen(before, ids.l2).gainDb;
    let r = await call('ann', 'POST', `/api/lanes/${lane}/level`, { deltaDb: 3 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(chosen(r.body, ids.l1).gainDb, g1 + 3);
    assert.equal(chosen(r.body, ids.l2).gainDb, Math.round((g2 + 3) * 100) / 100);
    assert.equal(chosen(r.body, ids.l2).levelAuto, null);
    r = await call('ann', 'POST', `/api/lanes/${lane}/level`, { deltaDb: 50 });
    assert.equal(r.status, 200);
    assert.equal(chosen(r.body, ids.l1).gainDb, 30);
    assert.equal((await call('ann', 'POST', `/api/lanes/${lane}/level`, { deltaDb: 'x' })).status, 400);
    assert.notEqual((await call('cy', 'POST', `/api/lanes/${lane}/level`, { deltaDb: 1 })).status, 200);
  });
});

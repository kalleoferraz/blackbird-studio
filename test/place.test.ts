import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, after, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';

const root = mkdtempSync(path.join(tmpdir(), 'place-'));
process.env.LIBRARY_ROOT = root;

const { sql } = await import('drizzle-orm');
const { buildApp } = await import('../src/server/app.js');
const { audioJobsIdle, stopAudioJobs } = await import('../src/audio/jobs.js');
const { wavFile } = await import('./support/wav.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { withDb } = await import('../src/db/client.js');
const { createUser } = await import('../src/auth/accounts.js');
const { closeResizePool } = await import('../src/library/pool.js');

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
      const u = await createUser(db, { email: `${who}.place.${run}@t.test`, displayName: who, password: 'Test-password-123!', mustChangePassword: false });
      ids[who] = u!.id;
    }
  });
  for (const who of ['ann', 'cy']) {
    const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email: `${who}.place.${run}@t.test`, password: 'Test-password-123!' } });
    cookies[who] = String(res.headers['set-cookie']).split(';')[0]!;
  }
  const p = await call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Place ${run}`, language: 'en-US' });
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

describe('timeline placement', () => {
  const content = async () => (await call('ann', 'GET', `/api/segments/${ids.seg}`)).body;
  const cueOf = (body: any, id: string) => body.scenes.flatMap((s: any) => s.cues).find((c: any) => c.id === id);
  const add = async (type: string, text: string, afterCueId?: string) => {
    const c = await content();
    const r = await call('ann', 'POST', `/api/scenes/${c.scenes[0].id}/cues`, { type, text, afterCueId });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.created as string;
  };
  const place = (id: string, body: object, who = 'ann') => call(who, 'POST', `/api/cues/${id}/place`, body);

  it('moves a cue without touching the others, and refuses an overlap on its lane', async () => {
    ids.a = await add('sfx', 'wind');
    ids.b = await add('sfx', 'rain', ids.a);
    const c = await content();
    const a = cueOf(c, ids.a), b = cueOf(c, ids.b);
    assert.equal(a.laneId, b.laneId); // both on the first SFX lane
    const free = b.startMs + b.lengthMs + 4000;
    const ok = await place(ids.a, { startMs: free });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(cueOf(ok.body, ids.a).startMs, free);
    assert.equal(cueOf(ok.body, ids.b).startMs, b.startMs);
    const clash = await place(ids.a, { startMs: b.startMs + 100 });
    assert.equal(clash.status, 409);
    assert.equal(clash.body.error, 'lane_overlap');
    assert.equal(cueOf(await content(), ids.a).startMs, free);
  });

  it('resizes with ripple by default and trims against the next cue of the lane in trim mode', async () => {
    let c = await content();
    const b = cueOf(c, ids.b), a = cueOf(c, ids.a); // b ends before a starts, a is after b on the lane
    const gap = a.startMs - (b.startMs + b.lengthMs);
    assert.ok(gap > 0);
    // trim: b grows but stops where a begins; a does not move
    const t = await place(ids.b, { lengthMs: b.lengthMs + gap + 5000, mode: 'trim' });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.equal(cueOf(t.body, ids.b).lengthMs, a.startMs - b.startMs);
    assert.equal(cueOf(t.body, ids.b).lengthAuto, false);
    assert.equal(cueOf(t.body, ids.a).startMs, a.startMs);
    // ripple: shrinking b by 500 ms pulls a back by 500 ms (nothing stays against it)
    c = await content();
    const b2 = cueOf(c, ids.b);
    const r = await place(ids.b, { lengthMs: b2.lengthMs - 500 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(cueOf(r.body, ids.a).startMs, a.startMs - 500);
    // growing ripples forward
    const g = await place(ids.b, { lengthMs: cueOf(r.body, ids.b).lengthMs + 2000 });
    assert.equal(cueOf(g.body, ids.a).startMs, a.startMs - 500 + 2000);
  });

  it('ripples only the chosen lanes, and cuts the cue at the next one when its own lane stays', async () => {
    const c0 = await content();
    const a0 = cueOf(c0, ids.a);
    const m = await add('music', 'theme', ids.a); // on another lane, after a
    let c = await content();
    const b = cueOf(c, ids.b), a = cueOf(c, ids.a), mu = cueOf(c, m);
    assert.notEqual(mu.laneId, a.laneId);
    assert.ok(mu.startMs >= b.startMs + b.lengthMs);
    // only the lane of b and a: the music stays
    const own = await place(ids.b, { lengthMs: b.lengthMs + 1000, mode: 'ripple', laneIds: [b.laneId] });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(cueOf(own.body, ids.a).startMs, a.startMs + 1000);
    assert.equal(cueOf(own.body, m).startMs, mu.startMs);
    // only the music: a stays, b stops at it, and the music moves by what b really grew
    c = own.body;
    const b2 = cueOf(c, ids.b), a2 = cueOf(c, ids.a), room = a2.startMs - (b2.startMs + b2.lengthMs);
    const other = await place(ids.b, { lengthMs: b2.lengthMs + room + 3000, mode: 'ripple', laneIds: [mu.laneId] });
    assert.equal(other.status, 200, JSON.stringify(other.body));
    assert.equal(cueOf(other.body, ids.b).lengthMs, b2.lengthMs + room);
    assert.equal(cueOf(other.body, ids.a).startMs, a2.startMs);
    assert.equal(cueOf(other.body, m).startMs, mu.startMs + room);
    assert.equal((await place(ids.b, { lengthMs: 1000, mode: 'ripple', laneIds: 'x' })).status, 400);
    // as it was, for the tests below
    await call('ann', 'DELETE', `/api/cues/${m}`);
    await place(ids.a, { startMs: a0.startMs });
    await place(ids.b, { lengthMs: b.lengthMs, mode: 'trim' });
  });

  it('pushes the cues in the way ahead of a cue moved right with push, and refuses without it', async () => {
    const x = await add('music', 'theme one');
    const y = await add('music', 'theme two', x);
    const z = await add('music', 'theme three', y);
    let c = await content();
    const [cx, cy, cz] = [cueOf(c, x), cueOf(c, y), cueOf(c, z)];
    assert.ok(cx.laneId === cy.laneId && cy.laneId === cz.laneId);
    assert.equal(cy.startMs, cx.startMs + cx.lengthMs); // a chain, back to back
    assert.equal(cz.startMs, cy.startMs + cy.lengthMs);
    const refused = await place(x, { startMs: cx.startMs + 1000 });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'lane_overlap');
    const r = await place(x, { startMs: cx.startMs + 1000, push: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const nx = cueOf(r.body, x).startMs;
    assert.equal(nx, cx.startMs + 1000);
    assert.equal(cueOf(r.body, y).startMs, nx + cx.lengthMs);
    assert.equal(cueOf(r.body, z).startMs, nx + cx.lengthMs + cy.lengthMs);
    // moving left into a cue before it is still refused, push or not
    const back = await place(z, { startMs: cueOf(r.body, y).startMs + 1, push: true });
    assert.equal(back.status, 409);
    assert.equal((await place(x, { startMs: 0, push: 'yes' })).status, 400);
  });

  it('keeps lyrics in a row under their music, which takes them along', async () => {
    const sceneId = (await call('ann', 'POST', `/api/segments/${ids.seg}/scenes`, {})).body.created;
    const made = async (body: object) => { const r = await call('ann', 'POST', `/api/scenes/${sceneId}/cues`, body); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.created as string; };
    const at = async (...list: string[]) => { const c = await content(); return list.map((id) => { const q = cueOf(c, id); return [q.startMs, q.lengthMs]; }); };
    const song = await made({ type: 'music', text: 'song' });
    const next = await made({ type: 'speech', text: 'After the song.', afterCueId: song });
    const l1 = await made({ type: 'music', lyrics: true, text: 'one', afterCueId: song });
    const l3 = await made({ type: 'music', text: 'three', afterCueId: l1 });
    assert.equal((await call('ann', 'PATCH', `/api/cues/${l3}`, { lyrics: true })).status, 200); // a cue turned into lyrics goes there too
    const l2 = await made({ type: 'music', lyrics: true, text: 'two', afterCueId: l1 });
    const c = await content(), scene = c.scenes.find((s: any) => s.id === sceneId);
    assert.deepEqual(scene.cues.map((q: any) => q.id), [song, l1, l2, l3, next]);
    assert.equal(new Set([song, l1, l2, l3].map((id) => cueOf(c, id).laneId)).size, 1);
    // Without audio the song lasts as long as its lyrics, and what comes next waits for it.
    assert.deepEqual((await at(song, l1, l2, l3, next)).map((x) => x[0]), [0, 0, 1000, 2000, 3000]);
    assert.equal((await at(song))[0]![1], 3000);
    // The song moves with its lyrics; lyrics move alone and longer ones push only lyrics.
    assert.equal((await place(song, { startMs: 5000 })).status, 200);
    assert.deepEqual((await at(song, l1, l2, l3, next)).map((x) => x[0]), [5000, 5000, 6000, 7000, 3000]);
    assert.equal((await place(song, { lengthMs: 20_000, mode: 'trim' })).status, 200);
    assert.equal((await call('ann', 'PATCH', `/api/cues/${l2}`, { lengthMs: 4000 })).status, 200);
    assert.deepEqual((await at(song, l1, l2, l3, next)).map((x) => x[0]), [5000, 5000, 6000, 10_000, 3000]);
    assert.equal((await place(l3, { startMs: 12_000 })).status, 200);
    assert.equal((await place(l3, { startMs: 7000 })).status, 409); // lyrics do not overlap lyrics
    assert.equal((await call('ann', 'POST', '/api/cues/shift', { cueIds: [song], deltaMs: 1000 })).status, 200);
    assert.deepEqual((await at(song, l1, l2, l3, next)).map((x) => x[0]), [6000, 6000, 7000, 13_000, 3000]);
    // In the script, the song goes to another scene with them.
    const other = (await call('ann', 'POST', `/api/segments/${ids.seg}/scenes`, {})).body.created;
    assert.equal((await call('ann', 'POST', `/api/cues/${song}/move`, { sceneId: other, afterCueId: null })).status, 200);
    assert.deepEqual((await content()).scenes.find((s: any) => s.id === other).cues.map((q: any) => [q.id, q.startMs]), [[song, 0], [l1, 0], [l2, 1000], [l3, 7000]]);
    for (const s of [sceneId, other]) assert.equal((await call('ann', 'DELETE', `/api/scenes/${s}`)).status, 200);
  });

  it('fits the chosen clip\'s piece to the cue when it is resized, from the same start and up to the end of the file', async () => {
    const up = await upload('fit.wav', wavFile({ seconds: 10, seed: 5 }));
    assert.equal(up.status, 201, JSON.stringify(up.body));
    await audioJobsIdle();
    // Last in the scene, so that no cue of its lane stops it from growing in trim mode.
    const last = (await content()).scenes[0].cues.sort((a: any, b: any) => a.startMs - b.startMs).at(-1);
    const k = await add('sfx', 'fit', last.id);
    const made = await call('ann', 'POST', `/api/cues/${k}/clips`, { assetId: up.body.id, offsetMs: 2000, lengthMs: 3000 });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const clipOf = (body: any) => cueOf(body, k).clips[0];
    // shrink: the piece ends where the cue ends
    let r = await place(k, { lengthMs: 1500, mode: 'trim' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([clipOf(r.body).offsetMs, clipOf(r.body).lengthMs], [2000, 1500]);
    // grow: the piece follows the cue
    r = await place(k, { lengthMs: 6000, mode: 'trim' });
    assert.deepEqual([clipOf(r.body).offsetMs, clipOf(r.body).lengthMs], [2000, 6000]);
    // grow past the end of the 10 s file: the piece stops at the end of the file (offset 2000 + 8000), the cue goes on
    r = await place(k, { lengthMs: 9000, mode: 'trim' });
    assert.equal(cueOf(r.body, k).lengthMs, 9000);
    assert.deepEqual([clipOf(r.body).offsetMs, clipOf(r.body).lengthMs], [2000, 8000]);
    // the beginning is cut off at a moment of the scene: the end and the rest of the audio stay where they are
    const before = cueOf(r.body, k);
    r = await place(k, { trimStartMs: before.startMs + 1200 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([cueOf(r.body, k).startMs, cueOf(r.body, k).lengthMs], [before.startMs + 1200, 7800]);
    assert.deepEqual([clipOf(r.body).offsetMs, clipOf(r.body).lengthMs, clipOf(r.body).fadeInMs], [3200, 6800, clipOf({ scenes: [{ cues: [before] }] }).fadeInMs]);
    assert.equal((await place(k, { trimStartMs: before.startMs + 1250 })).status, 400); // too near its edge
    assert.equal((await place(k, { trimStartMs: before.startMs + 8500 })).status, 400); // the audio has ended by then
    assert.equal(cueOf(await content(), k).lengthMs, 7800); // and nothing was changed
    // a looping clip keeps its piece
    const loop = await call('ann', 'PATCH', `/api/clips/${clipOf(r.body).id}`, { loops: 2, lengthMs: 1000 });
    assert.equal(loop.status, 200, JSON.stringify(loop.body));
    r = await place(k, { lengthMs: 5000, mode: 'trim' });
    assert.equal(clipOf(r.body).lengthMs, 1000);
  });

  it('validates the input and needs write access', async () => {
    assert.equal((await place(ids.a, { mode: 'squash', lengthMs: 2000 })).status, 400);
    assert.equal((await place(ids.a, { startMs: -5 })).status, 400);
    assert.equal((await place(ids.a, { lengthMs: 10 })).status, 400);
    assert.notEqual((await place(ids.a, { startMs: 0 }, 'cy')).status, 200); // not a member
  });
});

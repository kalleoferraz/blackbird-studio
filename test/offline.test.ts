// Edits made offline and sent later: ids made in the browser, an edit applied once, and conflicts refused (src/server/offline.ts).
import assert from 'node:assert/strict';
import { before, after, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { createUser } from '../src/auth/accounts.js';
import { team, teamMember } from '../src/db/schema.js';
import { newUlid } from '../src/db/ids.js';

let app: FastifyInstance;
const run = Date.now().toString(36);
let cookie = '';
const ids: Record<string, string> = {};

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, opId?: string) {
  const headers: Record<string, string> = { cookie };
  if (opId) headers['x-op-id'] = opId;
  const res = await app.inject({ method, url, payload: payload as object, headers });
  let body: any = null;
  try { body = res.json(); } catch { /* empty */ }
  return { status: res.statusCode, body };
}

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  await withDb(async (db) => {
    const u = await createUser(db, { email: `off.${run}@t.test`, displayName: 'off', password: 'Test-password-123!', mustChangePassword: false });
    const teamId = newUlid();
    const now = new Date();
    await db.insert(team).values({ id: teamId, name: `Off ${run}`, createdAt: now, updatedAt: now });
    await db.insert(teamMember).values({ teamId, userId: u!.id });
  });
  const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email: `off.${run}@t.test`, password: 'Test-password-123!' } });
  cookie = String(res.headers['set-cookie']).split(';')[0]!;
  const p = await call('POST', '/api/projects', { type: 'audiobook', title: `Offline ${run}`, language: 'en-US' });
  ids.p = p.body.id ?? p.body.project?.id;
  const story = await call('GET', `/api/projects/${ids.p}/story`);
  ids.ch = story.body.chapters[0].id;
  ids.seg = story.body.chapters[0].segments[0].id;
  const content = await call('GET', `/api/segments/${ids.seg}`);
  ids.scene = content.body.scenes[0].id;
  ids.cue = content.body.scenes[0].cues[0].id;
});

after(async () => { await app.close(); });

describe('offline edits', () => {
  it('creates a cue with the id the browser gave it, once', async () => {
    const id = newUlid(), op = newUlid();
    const a = await call('POST', `/api/scenes/${ids.scene}/cues`, { id, afterCueId: ids.cue, text: 'Made offline.' }, op);
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(a.body.created, id);
    // The answer was lost: the same edit again is refused as applied, and nothing is doubled.
    const again = await call('POST', `/api/scenes/${ids.scene}/cues`, { id, afterCueId: ids.cue, text: 'Made offline.' }, op);
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'already_applied');
    // The same row id under another edit id is refused too.
    const other = await call('POST', `/api/scenes/${ids.scene}/cues`, { id, afterCueId: ids.cue, text: 'Made offline.' }, newUlid());
    assert.equal(other.body.error, 'already_applied');
    const content = await call('GET', `/api/segments/${ids.seg}`);
    assert.equal(content.body.scenes[0].cues.filter((c: any) => c.id === id).length, 1);
    ids.cue2 = id;
  });

  it('applies an edit once when it is sent twice', async () => {
    const op = newUlid();
    const a = await call('PATCH', `/api/cues/${ids.cue2}`, { text: 'First send.' }, op);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    await call('PATCH', `/api/cues/${ids.cue2}`, { text: 'Changed online meanwhile.' });
    const again = await call('PATCH', `/api/cues/${ids.cue2}`, { text: 'First send.' }, op);
    assert.equal(again.body.error, 'already_applied');
    const content = await call('GET', `/api/segments/${ids.seg}`);
    assert.equal(content.body.scenes[0].cues.find((c: any) => c.id === ids.cue2).text, 'Changed online meanwhile.');
  });

  it('refuses an edit whose base changed meanwhile, with the server value', async () => {
    const stale = await call('PATCH', `/api/cues/${ids.cue2}`, { text: 'Mine.', base: { text: 'First send.' } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error, 'changed');
    assert.deepEqual(stale.body.fields, ['text']);
    assert.equal(stale.body.current.text, 'Changed online meanwhile.');
    // On the current base it goes through; setting the server's own value is no conflict.
    assert.equal((await call('PATCH', `/api/cues/${ids.cue2}`, { text: 'Mine.', base: { text: 'Changed online meanwhile.' } })).status, 200);
    assert.equal((await call('PATCH', `/api/cues/${ids.cue2}`, { text: 'Mine.', base: { text: 'Something old.' } })).status, 200);
    // A field the edit does not change is not checked.
    assert.equal((await call('PATCH', `/api/cues/${ids.cue2}`, { text: 'Mine again.', base: { text: 'Mine.', characterId: 'X' } })).status, 200);
  });

  it('a failed edit leaves its id unused, so it can be sent again', async () => {
    const op = newUlid();
    const bad = await call('PATCH', `/api/cues/${ids.cue2}`, { text: 'Retry me.', base: { text: 'stale' } }, op);
    assert.equal(bad.body.error, 'changed');
    const ok = await call('PATCH', `/api/cues/${ids.cue2}`, { text: 'Retry me.' }, op);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });

  it('splits a scene and adds scenes with given ids', async () => {
    const id = newUlid();
    const split = await call('POST', `/api/scenes/${ids.scene}/split`, { beforeCueId: ids.cue2, id }, newUlid());
    assert.equal(split.status, 201, JSON.stringify(split.body));
    assert.equal(split.body.created, id);
    assert.equal(split.body.scenes[1].id, id);
    const added = newUlid();
    const add = await call('POST', `/api/segments/${ids.seg}/scenes`, { id: added }, newUlid());
    assert.equal(add.body.created, added);
    const label = await call('PATCH', `/api/scenes/${added}`, { label: 'Night', base: { label: 'Not this' } });
    assert.equal(label.body.error, 'changed');
  });

  it('creates chapters and segments with given ids, the segment with its first scene', async () => {
    const ch = newUlid();
    const c = await call('POST', `/api/projects/${ids.p}/chapters`, { title: 'Offline chapter', id: ch }, newUlid());
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.equal(c.body.created, ch);
    const seg = newUlid(), scene = newUlid();
    const s = await call('POST', `/api/chapters/${ch}/segments`, { title: 'Offline segment', id: seg, sceneId: scene }, newUlid());
    assert.equal(s.status, 201, JSON.stringify(s.body));
    assert.equal(s.body.created, seg);
    const content = await call('GET', `/api/segments/${seg}`);
    assert.equal(content.body.scenes[0].id, scene);
    const rename = await call('PATCH', `/api/segments/${seg}`, { title: 'X', base: { title: 'Old' } });
    assert.equal(rename.body.error, 'changed');
    const chapterTitle = await call('PATCH', `/api/chapters/${ch}`, { title: 'Y', base: { title: 'Offline chapter' } });
    assert.equal(chapterTitle.status, 200);
  });

  it('creates a document with a given id and checks its title base', async () => {
    const groups = (await call('GET', `/api/projects/${ids.p}/documents`)).body.groups;
    const id = newUlid();
    const d = await call('POST', `/api/document-groups/${groups[0].id}/documents`, { title: 'Notes from the train', id }, newUlid());
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal(d.body.created, id);
    const t = await call('PATCH', `/api/documents/${id}`, { title: 'Renamed', base: { title: 'Something else' } });
    assert.equal(t.body.error, 'changed');
    assert.equal((await call('PATCH', `/api/documents/${id}`, { title: 'Renamed', base: { title: 'Notes from the train' } })).status, 200);
  });

  it('refuses an id that is not a ULID', async () => {
    assert.equal((await call('POST', `/api/scenes/${ids.scene}/cues`, { id: 'nope' })).status, 400);
    assert.equal((await call('PATCH', `/api/cues/${ids.cue}`, { text: 'x' }, 'not-an-op')).status, 400);
  });
});

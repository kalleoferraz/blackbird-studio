// The browser's offline edits (web/src/offline/edits.ts) against the server: a series of edits is applied to the kept
// copy as it happens offline, then sent to the server as the outbox sends it; both must end with the same structure
// (ids, order, titles, text). Timing and lanes are the server's to settle and are not compared.
import assert from 'node:assert/strict';
import { before, after, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { createUser } from '../src/auth/accounts.js';
import { team, teamMember } from '../src/db/schema.js';
import { newUlid } from '../src/db/ids.js';
import { routeOf, type Where } from '../web/src/offline/edits.ts';

let app: FastifyInstance;
const run = Date.now().toString(36);
let cookie = '';
const ids: Record<string, string> = {};
const kept = new Map<string, unknown>();

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: method as 'GET', url, payload: payload as object, headers: { cookie, ...headers } });
  let body: any = null;
  try { body = res.json(); } catch { /* empty */ }
  return { status: res.statusCode, body };
}
const keepGet = async (url: string) => { const r = await call('GET', url); assert.equal(r.status, 200, url); kept.set(url, r.body); return r.body; };

/** The outbox, as the browser runs it: each edit applied to the kept copy, then all sent in order. */
const queue: { method: string; url: string; body: any; base?: any; opId: string }[] = [];
async function offline(method: string, url: string, body: any, where: Where) {
  const route = routeOf(method, url);
  assert.ok(route, `${method} ${url} works offline`);
  const b = route.ids ? route.ids(body ?? {}) : body;
  const read = async <T,>(u: string) => (kept.get(u) as T) ?? null;
  const applied = await route.apply({ where, read }, url, b ?? {});
  assert.ok(applied, `${method} ${url} applies to the kept copy`);
  kept.set(route.kept(where, url)[0]!, applied.result);
  for (const [u, v] of applied.also ?? []) kept.set(u, v);
  queue.push({ method, url, body: b, ...(applied.base ? { base: applied.base } : {}), opId: newUlid() });
  return applied.result as any;
}
async function sendAll() {
  for (const op of queue.splice(0)) {
    const r = await call(op.method, op.url, op.base ? { ...op.body, base: op.base } : op.body, { 'x-op-id': op.opId });
    assert.ok(r.status < 300, `${op.method} ${op.url}: ${r.status} ${JSON.stringify(r.body)}`);
  }
}

const shapeOfSegment = (c: any) => c.scenes.map((s: any) => ({ id: s.id, label: s.label, hidden: !!s.hidden, cues: s.cues.map((q: any) => ({ id: q.id, text: q.text, type: q.type, lyrics: !!q.lyrics, characterId: q.characterId })) }));
const shapeOfStory = (s: any) => s.chapters.map((c: any) => ({ id: c.id, title: c.title, index: c.index, segments: c.segments.map((g: any) => ({ id: g.id, title: g.title })) }));

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  await withDb(async (db) => {
    const u = await createUser(db, { email: `replay.${run}@t.test`, displayName: 'r', password: 'Test-password-123!', mustChangePassword: false });
    const teamId = newUlid();
    const now = new Date();
    await db.insert(team).values({ id: teamId, name: `R ${run}`, createdAt: now, updatedAt: now });
    await db.insert(teamMember).values({ teamId, userId: u!.id });
  });
  const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email: `replay.${run}@t.test`, password: 'Test-password-123!' } });
  cookie = String(res.headers['set-cookie']).split(';')[0]!;
  const p = await call('POST', '/api/projects', { type: 'audiobook', title: `Replay ${run}`, language: 'en-US' });
  ids.p = p.body.id ?? p.body.project?.id;
  // What "Make available offline" keeps.
  const story = await keepGet(`/api/projects/${ids.p}/story`);
  ids.ch = story.chapters[0].id;
  ids.seg = story.chapters[0].segments[0].id;
  const content = await keepGet(`/api/segments/${ids.seg}`);
  ids.scene = content.scenes[0].id;
  ids.cue = content.scenes[0].cues[0].id;
  await keepGet(`/api/projects/${ids.p}`);
  const chars = await keepGet(`/api/projects/${ids.p}/characters`);
  ids.narrator = chars.characters.find((c: any) => c.isNarrator).id;
  const docs = await keepGet(`/api/projects/${ids.p}/documents`);
  ids.group = docs.groups[0].id;
});

after(async () => { await app.close(); });

describe('offline edits, replayed', () => {
  it('ends with the same segment as the server', async () => {
    const w: Where = { projectId: ids.p!, segmentId: ids.seg! };
    await offline('PATCH', `/api/cues/${ids.cue}`, { text: 'The train leaves at dawn.' }, w);
    const a = await offline('POST', `/api/scenes/${ids.scene}/cues`, { afterCueId: ids.cue, type: 'speech', characterId: ids.narrator, text: 'Second line, written offline.' }, w);
    const second = a.created as string;
    const b = await offline('POST', `/api/scenes/${ids.scene}/cues`, { afterCueId: second, type: 'sfx', text: 'Whistle.' }, w);
    const third = b.created as string;
    await offline('PATCH', `/api/cues/${second}`, { text: 'Second line, edited again.' }, w);
    await offline('POST', `/api/cues/${third}/split`, { atMs: 500, text: 'Whistle. Steam.', textAt: 8 }, w);
    const split = await offline('POST', `/api/scenes/${ids.scene}/split`, { beforeCueId: second }, w);
    const scene2 = split.created as string;
    await offline('PATCH', `/api/scenes/${scene2}`, { label: 'Arrival' }, w);
    const added = await offline('POST', `/api/segments/${ids.seg}/scenes`, {}, w);
    await offline('POST', `/api/segments/${ids.seg}/scenes`, { beforeSceneId: ids.scene }, w);
    await offline('POST', `/api/segments/${ids.seg}/scenes`, { afterSceneId: ids.scene }, w);
    await offline('PATCH', `/api/scenes/${scene2}`, { hidden: true }, w);
    await offline('POST', `/api/cues/${ids.cue}/move`, { sceneId: added.created, afterCueId: null }, w);
    await offline('DELETE', `/api/cues/${third}`, undefined, w);
    await offline('PATCH', `/api/cues/${second}`, { type: 'music', lyrics: true }, w);
    const local = kept.get(`/api/segments/${ids.seg}`);
    await sendAll();
    const server = (await call('GET', `/api/segments/${ids.seg}`)).body;
    assert.deepEqual(shapeOfSegment(local), shapeOfSegment(server));
  });

  it('ends with the same story as the server, and a new segment opens offline', async () => {
    const w: Where = { projectId: ids.p! };
    const c = await offline('POST', `/api/projects/${ids.p}/chapters`, { title: 'The crossing' }, w);
    const intro = await offline('POST', `/api/projects/${ids.p}/chapters`, { title: 'Prologue', appendix: true }, w);
    const s = await offline('POST', `/api/chapters/${c.created}/segments`, { title: 'On deck' }, w);
    await offline('POST', `/api/chapters/${ids.ch}/segments`, { title: 'Later' }, w);
    await offline('PATCH', `/api/segments/${s.created}`, { title: 'On the deck' }, w);
    await offline('PATCH', `/api/chapters/${ids.ch}`, { title: 'Departure' }, w);
    await offline('POST', `/api/segments/${s.created}/move`, { chapterId: ids.ch, position: 1 }, w);
    await offline('POST', `/api/chapters/${c.created}/move`, { position: 1 }, w);
    await offline('POST', `/api/chapters/${intro.created}/move`, { position: 2 }, w);
    await offline('PATCH', `/api/chapters/${ids.ch}`, { appendix: true }, w);
    await offline('DELETE', `/api/chapters/${intro.created}`, undefined, w);
    // The new segment's content is kept too, with its first scene: a cue can be written in it offline.
    const segContent = kept.get(`/api/segments/${s.created}`) as any;
    assert.equal(segContent.scenes.length, 1);
    await offline('POST', `/api/scenes/${segContent.scenes[0].id}/cues`, { afterCueId: null, type: 'speech', characterId: ids.narrator, text: 'Gulls.' }, { projectId: ids.p!, segmentId: s.created });
    const local = kept.get(`/api/projects/${ids.p}/story`);
    const localSeg = kept.get(`/api/segments/${s.created}`);
    await sendAll();
    const server = (await call('GET', `/api/projects/${ids.p}/story`)).body;
    assert.deepEqual(shapeOfStory(local), shapeOfStory(server));
    assert.deepEqual(shapeOfSegment(localSeg), shapeOfSegment((await call('GET', `/api/segments/${s.created}`)).body));
  });

  it('ends with the same documents as the server, text saved twice offline', async () => {
    const w: Where = { projectId: ids.p! };
    const d = await offline('POST', `/api/document-groups/${ids.group}/documents`, { title: 'Train notes' }, w);
    const dw: Where = { projectId: ids.p!, docId: d.created };
    const v1 = await offline('PATCH', `/api/documents/${d.created}`, { textMd: 'First draft.', revision: 0 }, dw);
    const v2 = await offline('PATCH', `/api/documents/${d.created}`, { textMd: 'Second draft.', revision: v1.revision }, dw);
    await offline('PATCH', `/api/documents/${d.created}`, { title: 'Notes from the train' }, dw);
    await sendAll();
    const server = (await call('GET', `/api/documents/${d.created}`)).body;
    assert.equal(server.textMd, 'Second draft.');
    assert.equal(server.title, 'Notes from the train');
    assert.equal(v2.revision, server.revision);
  });

  it('a text changed on the server meanwhile is refused, with the server value', async () => {
    const w: Where = { projectId: ids.p!, segmentId: ids.seg! };
    await offline('PATCH', `/api/cues/${ids.cue}`, { text: 'Mine, offline.' }, w);
    await call('PATCH', `/api/cues/${ids.cue}`, { text: 'Theirs, online.' });
    const op = queue.shift()!;
    const r = await call(op.method, op.url, { ...op.body, base: op.base }, { 'x-op-id': op.opId });
    assert.equal(r.status, 409);
    assert.equal(r.body.current.text, 'Theirs, online.');
  });
});

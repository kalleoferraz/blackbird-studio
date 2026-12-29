import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';

const root = mkdtempSync(path.join(tmpdir(), 'undo-'));
process.env.LIBRARY_ROOT = root;

const { buildApp } = await import('../src/server/app.js');
const { audioJobsIdle, stopAudioJobs } = await import('../src/audio/jobs.js');
const { wavFile } = await import('./support/wav.js');
const { eq } = await import('drizzle-orm');
const { runMigrations } = await import('../src/db/migrate.js');
const { withDb } = await import('../src/db/client.js');
const { team, teamMember, undoStep } = await import('../src/db/schema.js');
const { forgetOldSteps } = await import('../src/server/undo.js');
const { newUlid } = await import('../src/db/ids.js');
const { createUser } = await import('../src/auth/accounts.js');
const { closeResizePool } = await import('../src/library/pool.js');

let app: FastifyInstance;
let cookie = '', other = '', projectId = '', original = '', translation = '';
const run = Date.now().toString(36), title = `Undo ${run}`;
interface Told { id: string; text: string; where: string; key: string; segmentId: string | null; cueId: string | null; editionId: string | null }

async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, as = cookie) {
  const headers: Record<string, string> = { cookie: as };
  if (Buffer.isBuffer(payload)) headers['content-type'] = 'application/octet-stream';
  const res = await app.inject({ method, url, payload: payload as object, headers });
  let body: any = null;
  try { body = res.json(); } catch { /* not JSON */ }
  const h = res.headers['x-undo'];
  return { status: res.statusCode, body, told: h ? (JSON.parse(decodeURIComponent(String(h))) as Told[]) : [] };
}
const undo = (steps: string[], redo = false, as = cookie) => call('POST', '/api/undo', { steps, redo }, as);

const scrub = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (k === 'updatedAt' || k === 'status' ? undefined : x)));
/** The whole script as the app shows it, in both editions, with its notes, references and the files' places. */
async function state() {
  const out: Record<string, unknown> = {};
  for (const ed of [original, translation]) {
    const story = (await call('GET', `/api/projects/${projectId}/story?edition=${ed}`)).body;
    out[`story ${ed}`] = story;
    for (const c of story.chapters) for (const s of c.segments) out[`segment ${s.id}`] = (await call('GET', `/api/segments/${s.id}`)).body;
  }
  out.notes = (await call('GET', `/api/projects/${projectId}/notes`)).body.notes;
  out.references = (await call('GET', `/api/projects/${projectId}/references`)).body.references;
  const files: string[] = [];
  const walk = (d: string) => { if (existsSync(d)) for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(path.relative(path.join(root, projectId), p)); } };
  walk(path.join(root, projectId, 'Storyline'));
  out.files = files.sort();
  return scrub(out);
}
const story = async (ed = original) => (await call('GET', `/api/projects/${projectId}/story?edition=${ed}`)).body;
const seg = async (id: string) => (await call('GET', `/api/segments/${id}`)).body;

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  const login = async (who: string) => {
    const email = `${who}.undo.${run}@t.test`;
    const u = await withDb((db) => createUser(db, { email, displayName: who, password: 'Test-password-123!', mustChangePassword: false }));
    const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email, password: 'Test-password-123!' } });
    return { cookie: res.cookies.map((c) => `${c.name}=${c.value}`).join('; '), id: u!.id };
  };
  const ann = await login('ann'), bob = await login('bob');
  cookie = ann.cookie; other = bob.cookie;
  // Members come from the author's team.
  const teamId = newUlid(), now = new Date();
  await withDb(async (db) => { await db.insert(team).values({ id: teamId, name: `Undo ${run}`, createdAt: now, updatedAt: now } as typeof team.$inferInsert); await db.insert(teamMember).values([{ teamId, userId: ann.id }, { teamId, userId: bob.id }]); });
  projectId = (await call('POST', '/api/projects', { title, type: 'audiobook', language: 'en-GB' })).body.id;
  original = (await call('GET', `/api/projects/${projectId}/editions`)).body.editions[0].id;
  const m = await call('PUT', `/api/projects/${projectId}/members/${bob.id}`, { role: 'editor', edition: original });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  const e = await call('POST', `/api/projects/${projectId}/editions`, { source: original, title: 'Tradução', language: 'pt-BR' });
  assert.equal(e.status, 201, JSON.stringify(e.body));
  translation = (await call('GET', `/api/projects/${projectId}/editions`)).body.editions.find((x: any) => x.id !== original).id;
});
after(async () => {
  await call('DELETE', `/api/projects/${projectId}`, { confirmTitle: title, deleteFiles: true });
  await stopAudioJobs(); await closeResizePool(); await app.close();
  rmSync(root, { recursive: true, force: true });
});

describe('undo and redo', () => {
  it('every kind of edit, in both editions: undone one by one to the exact state before, then redone', async () => {
    const steps: { id: string; name: string; before: unknown; after: unknown }[] = [];
    let now = await state();
    const did = async (name: string, method: any, url: string, body?: unknown) => {
      const r = await call(method, url, body);
      assert.ok(r.status < 300, `${name}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
      await audioJobsIdle();
      assert.ok(r.told.length, `${name}: no step`);
      const was = now; now = await state();
      r.told.forEach((t, i) => steps.push({ id: t.id, name: `${name} — ${t.text} [${t.where}]`, before: i ? null : was, after: i === r.told.length - 1 ? now : null }));
      return r;
    };
    const first = (await story()).chapters[0].segments[0].id as string;
    const ch1 = (await story()).chapters[0].id as string;
    const c0 = (await seg(first)).scenes[0].cues[0].id, sc1 = (await seg(first)).scenes[0].id;
    await did('text', 'PATCH', `/api/cues/${c0}`, { text: 'Night falls over the garden, and the blackbird sings.' });
    const c1 = (await did('add cue', 'POST', `/api/scenes/${sc1}/cues`, { afterCueId: c0, type: 'speech', text: 'Second line.' })).body.created;
    const c2 = (await did('add sfx', 'POST', `/api/scenes/${sc1}/cues`, { afterCueId: c1, type: 'sfx', text: 'rain' })).body.created;
    await did('record', 'POST', `/api/cues/${c0}/recording`, wavFile({ seconds: 3, seed: 11 }));
    await did('second take', 'POST', `/api/cues/${c0}/upload?name=x.wav`, wavFile({ seconds: 2, seed: 12 }));
    const clips = (await seg(first)).scenes[0].cues[0].clips;
    await did('choose', 'POST', `/api/cues/${c0}/choose-clip`, { clipId: clips[0].id });
    await did('level', 'PATCH', `/api/clips/${clips[0].id}`, { gainDb: -3 });
    await did('envelope', 'PATCH', `/api/clips/${clips[0].id}`, { volumePoints: [[0, 0], [500, -6]] });
    await did('resize', 'POST', `/api/cues/${c1}/place`, { lengthMs: 4200, mode: 'ripple' });
    await did('mute', 'PATCH', `/api/cues/${c1}`, { muted: true });
    await did('type', 'PATCH', `/api/cues/${c1}`, { type: 'music' });
    await did('lyrics', 'PATCH', `/api/cues/${c1}`, { lyrics: true });
    await did('move', 'POST', `/api/cues/${c2}/move`, { sceneId: sc1, afterCueId: null });
    await did('retitle by text', 'PATCH', `/api/cues/${c0}`, { text: 'Morning rises over the garden, and the blackbird sings.' });
    await did('split cue', 'POST', `/api/cues/${c0}/split`, { atMs: 1500 });
    await did('merge cue', 'POST', `/api/cues/${c0}/merge-next`);
    const sc2 = (await did('split scene', 'POST', `/api/scenes/${sc1}/split`, { beforeCueId: c0 })).body.created;
    await did('rename scene', 'PATCH', `/api/scenes/${sc2}`, { label: 'The garden' });
    await did('hide scene', 'PATCH', `/api/scenes/${sc2}`, { hidden: true });
    await did('show scene', 'PATCH', `/api/scenes/${sc2}`, { hidden: false });
    const above = (await did('add scene above', 'POST', `/api/segments/${first}/scenes`, { beforeSceneId: sc1 })).body.created;
    await did('remove scene', 'DELETE', `/api/scenes/${above}`);
    const task = (await did('note', 'POST', `/api/projects/${projectId}/notes`, { type: 'task', textMd: 'Check this', target: { kind: 'cue', id: c0 } })).body.id;
    await did('reply', 'POST', `/api/projects/${projectId}/notes`, { replyTo: task, textMd: 'Yes, soon' });
    await did('check', 'POST', `/api/notes/${task}/done`, { done: true });
    await did('edit note', 'PATCH', `/api/notes/${task}`, { textMd: 'Check this again' });
    await did('reference', 'POST', `/api/projects/${projectId}/notes`, { type: 'reference', refKey: 'BIRDS', link: 'https://example.org', textMd: 'page 3', target: { kind: 'scene', id: sc2 } });
    await did('tombstone', 'DELETE', `/api/notes/${task}`);
    await did('remove take and file', 'DELETE', `/api/clips/${clips[1].id}?deleteAsset=1`);
    await did('record cue', 'POST', `/api/scenes/${sc2}/record-cue`, wavFile({ seconds: 1, seed: 13 }));
    const ch2 = (await did('add chapter', 'POST', `/api/projects/${projectId}/chapters`, { title: 'Winter', edition: original })).body.created;
    const sg2 = (await did('add segment', 'POST', `/api/chapters/${ch1}/segments`, { title: 'The barn' })).body.created;
    await did('rename segment', 'PATCH', `/api/segments/${sg2}`, { title: 'The old barn' });
    await did('move segment', 'POST', `/api/segments/${sg2}/move`, { chapterId: ch1, position: 1 });
    await did('move chapter', 'POST', `/api/chapters/${ch2}/move`, { position: 1 });
    await did('appendix', 'PATCH', `/api/chapters/${ch2}`, { appendix: true });
    await did('balance', 'POST', `/api/segments/${first}/balance`, { targets: { speech: -20 } });
    const lane = (await seg(first)).lanes[0].id;
    await did('lane mute', 'PATCH', `/api/lanes/${lane}`, { muted: true });
    await did('remove cue', 'DELETE', `/api/cues/${c0}`);
    await did('merge scenes', 'POST', `/api/scenes/${sc2}/merge-previous`);
    await did('remove segment', 'DELETE', `/api/segments/${first}`);
    await did('remove chapter', 'DELETE', `/api/chapters/${ch1}`);
    if (process.env.SHOW) console.error(steps.map((s) => s.name).join('\n'));

    for (const s of [...steps].reverse()) {
      const r = await undo([s.id]);
      assert.equal(r.status, 200, `undo ${s.name}: ${JSON.stringify(r.body)}`);
      await audioJobsIdle();
      if (s.before) assert.deepEqual(await state(), s.before, `undo ${s.name}`);
    }
    for (const s of steps) {
      const r = await undo([s.id], true);
      assert.equal(r.status, 200, `redo ${s.name}: ${JSON.stringify(r.body)}`);
      await audioJobsIdle();
      if (s.after) assert.deepEqual(await state(), s.after, `redo ${s.name}`);
    }
    // All at once, both ways.
    assert.equal((await undo(steps.map((s) => s.id).reverse())).status, 200);
    await audioJobsIdle();
    assert.deepEqual(await state(), steps[0]!.before);
    assert.equal((await undo([steps[0]!.id])).status, 409); // already undone
  });

  it('refuses when someone else changed the part since, when the step is not mine, and when the audio is gone', async () => {
    const sg = (await story()).chapters[0].segments[0].id;
    const c = (await seg(sg)).scenes[0].cues[0].id;
    const a = (await call('PATCH', `/api/cues/${c}`, { text: 'Mine' })).told[0]!;
    assert.equal(a.text, 'Edit text of cue “Mine”');
    assert.equal(a.cueId, c);
    assert.equal(a.segmentId, sg);
    assert.equal((await undo([a.id], false, other)).status, 410);
    await call('PATCH', `/api/cues/${c}`, { text: 'Theirs' }, other);
    const r = await undo([a.id]);
    assert.equal(r.status, 409); assert.equal(r.body.step, a.id);
    assert.equal((await seg(sg)).scenes[0].cues[0].text, 'Theirs');

    // Someone answered with a note on my new cue: undoing the cue would take their note away.
    const mine = await call('POST', `/api/scenes/${(await seg(sg)).scenes[0].id}/cues`, { afterCueId: c, text: 'New' });
    const n = await call('POST', `/api/projects/${projectId}/notes`, { type: 'comment', textMd: 'Nice', target: { kind: 'cue', id: mine.body.created } }, other);
    assert.equal(n.status, 201, JSON.stringify(n.body));
    assert.equal((await undo([mine.told[0]!.id])).status, 409);

    const take = await call('POST', `/api/cues/${c}/recording`, wavFile({ seconds: 1, seed: 21 }));
    await audioJobsIdle();
    assert.equal((await undo([take.told[0]!.id])).status, 200);
    assert.equal((await call('GET', `/api/projects/${projectId}/trash`)).body.files.filter((f: any) => f.originalPath.startsWith('Storyline/')).length > 0, true);
    await call('DELETE', `/api/projects/${projectId}/trash`);
    const gone = await undo([take.told[0]!.id], true);
    assert.equal(gone.status, 410); assert.equal(gone.body.error, 'audio_gone');
  });

  it('notes on characters and files are not steps, and old steps are forgotten', async () => {
    const ch = (await call('GET', `/api/projects/${projectId}/characters`)).body.characters[0].id;
    assert.equal((await call('POST', `/api/projects/${projectId}/notes`, { type: 'comment', textMd: 'x', target: { kind: 'character', id: ch } })).told.length, 0);
    const c = (await call('POST', `/api/projects/${projectId}/chapters`, { title: 'Late' })).told[0]!;
    await withDb((db) => forgetOldSteps(db));
    assert.equal((await withDb((db) => db.select().from(undoStep).where(eq(undoStep.id, c.id)))).length, 1);
    await withDb((db) => forgetOldSteps(db, new Date(Date.now() + 25 * 3_600_000)));
    assert.equal((await undo([c.id])).status, 410);
  });
});

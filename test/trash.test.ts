import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';

const root = mkdtempSync(path.join(tmpdir(), 'trash-'));
process.env.LIBRARY_ROOT = root;

const { buildApp } = await import('../src/server/app.js');
const { audioJobsIdle, stopAudioJobs } = await import('../src/audio/jobs.js');
const { wavFile } = await import('./support/wav.js');
const { eq } = await import('drizzle-orm');
const { runMigrations } = await import('../src/db/migrate.js');
const { withDb } = await import('../src/db/client.js');
const { trashedFile } = await import('../src/db/schema.js');
const { eraseExpired } = await import('../src/library/trash.js');
const { createUser } = await import('../src/auth/accounts.js');
const { closeResizePool } = await import('../src/library/pool.js');

let app: FastifyInstance;
let cookie = '', stranger = '', projectId = '';
const run = Date.now().toString(36);
const disk = (rel: string) => path.join(root, projectId, rel);

async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, as = cookie) {
  const headers: Record<string, string> = { cookie: as };
  if (Buffer.isBuffer(payload)) headers['content-type'] = 'application/octet-stream';
  const res = await app.inject({ method, url, payload: payload as object, headers });
  let body: any = null;
  try { body = res.json(); } catch { /* not JSON */ }
  return { status: res.statusCode, body };
}
const upload = async (folder: string, name: string, data: Buffer) => {
  const r = await call('POST', `/api/projects/${projectId}/library/files?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`, data);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await audioJobsIdle();
  return r.body as { id: string; path: string };
};
const trash = async () => (await call('GET', `/api/projects/${projectId}/trash`)).body as { hours: number; files: any[] };

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  const login = async (who: string) => {
    const email = `${who}.trash.${run}@t.test`;
    await withDb((db) => createUser(db, { email, displayName: who, password: 'Test-password-123!', mustChangePassword: false }));
    const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email, password: 'Test-password-123!' } });
    assert.equal(res.statusCode, 200, res.body);
    return res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  };
  cookie = await login('ann'); stranger = await login('cy');
  const p = await call('POST', '/api/projects', { title: `Trash ${run}`, type: 'audiobook', language: 'en-GB' });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  projectId = p.body.id;
});
after(async () => {
  await call('DELETE', `/api/projects/${projectId}`, { confirmTitle: `Trash ${run}`, deleteFiles: true });
  await stopAudioJobs(); await closeResizePool(); await app.close();
  rmSync(root, { recursive: true, force: true });
});

describe('Trash', () => {
  it('a deleted file waits in Trash with its MP3, hidden from the library and the export, and comes back with its id', async () => {
    const f = await upload('Sounds', 'door.wav', wavFile({ seed: 1 }));
    assert.equal((await call('DELETE', `/api/assets/${f.id}`)).status, 200);
    assert.ok(!existsSync(disk('Sounds/door.wav')));
    assert.deepEqual(readdirSync(disk('Trash')).sort(), ['door.mp3', 'door.wav']);
    const t = await trash();
    assert.equal(t.hours, 24);
    assert.equal(t.files.length, 1);
    assert.equal(t.files[0].originalPath, 'Sounds/door.wav');
    assert.equal(t.files[0].deletedBy, 'ann');
    const lib = await call('GET', `/api/projects/${projectId}/library?folder=`);
    assert.ok(!lib.body.folders.some((x: any) => x.name === 'Trash'));
    assert.equal((await call('GET', `/api/projects/${projectId}/export/check`)).body.files, 0);

    const r = await call('POST', `/api/trash/${t.files[0].id}/restore`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.restored, { id: f.id, path: 'Sounds/door.wav' });
    assert.equal(r.body.files.length, 0);
    await audioJobsIdle();
    assert.ok(existsSync(disk('Sounds/door.wav')) && existsSync(disk('Sounds/door.mp3')));
    const a = await call('GET', `/api/assets/${f.id}`);
    assert.equal(a.body.status, 'ready');
    assert.equal(a.body.hasPeaks, true);
  });

  it('two files of one name stay apart, and a taken place gives a numbered name', async () => {
    const a = await upload('A', 'same.wav', wavFile({ seed: 2 }));
    const b = await upload('B', 'same.wav', wavFile({ seed: 3 }));
    await call('DELETE', `/api/assets/${a.id}`); await call('DELETE', `/api/assets/${b.id}`);
    assert.ok(existsSync(disk('Trash/same.wav')) && existsSync(disk('Trash/same (2).wav')));
    await upload('A', 'same.wav', wavFile({ seed: 4 }));
    const item = (await trash()).files.find((x) => x.originalPath === 'A/same.wav')!;
    assert.equal((await call('POST', `/api/trash/${item.id}/restore`)).body.restored.path, 'A/same (2).wav');
    await audioJobsIdle();
    // The same recording uploaded again: no second copy.
    const other = (await trash()).files[0]!;
    await upload('C', 'again.wav', wavFile({ seed: 3 }));
    assert.equal((await call('POST', `/api/trash/${other.id}/restore`)).status, 409);
  });

  it('a deleted folder sends its files to the Trash, and a replaced file its old bytes', async () => {
    const f = await upload('Box', 'one.wav', wavFile({ seed: 5 }));
    assert.equal((await call('POST', `/api/assets/${f.id}/replace`, wavFile({ seed: 6 }))).status, 200);
    await audioJobsIdle();
    const old = (await trash()).files.find((x) => x.originalPath === 'Box/one.wav')!;
    assert.ok(old);
    const back = await call('POST', `/api/trash/${old.id}/restore`);
    assert.notEqual(back.body.restored.id, f.id); // the asset lives on with its new bytes
    assert.equal(back.body.restored.path, 'Box/one (2).wav');
    await audioJobsIdle();
    assert.equal((await call('DELETE', `/api/projects/${projectId}/library/folders?path=Box&recursive=1`)).status, 200);
    assert.ok(!existsSync(disk('Box')));
    assert.equal((await trash()).files.filter((x) => x.originalPath.startsWith('Box/')).length, 2);
  });

  it('files are erased after the project\'s time, and Empty Trash erases the rest', async () => {
    assert.equal((await call('PUT', `/api/projects/${projectId}/trash`, { hours: 0 })).status, 400);
    const l = (await call('PUT', `/api/projects/${projectId}/trash`, { hours: 6 })).body;
    assert.equal(l.hours, 6);
    const [first, ...rest] = l.files;
    assert.ok(rest.length >= 2);
    await withDb((db) => db.update(trashedFile).set({ deletedAt: new Date(Date.now() - 5.9 * 3_600_000) }).where(eq(trashedFile.id, first.id)));
    assert.equal(await withDb((db) => eraseExpired(db, projectId)), 0);
    await withDb((db) => db.update(trashedFile).set({ deletedAt: new Date(Date.now() - 6.1 * 3_600_000) }).where(eq(trashedFile.id, first.id)));
    assert.equal(await withDb((db) => eraseExpired(db, projectId)), 1);
    assert.equal((await trash()).files.length, rest.length);
    assert.equal((await call('DELETE', `/api/projects/${projectId}/trash`)).body.files.length, 0);
    assert.ok(!existsSync(disk('Trash')));
  });

  it('nobody else gets in, and the Trash takes no uploads', async () => {
    assert.equal((await call('GET', `/api/projects/${projectId}/trash`, undefined, stranger)).status, 404);
    assert.equal((await call('POST', `/api/projects/${projectId}/library/files?folder=Trash&name=x.wav`, wavFile({ seed: 9 }))).status, 400);
    assert.equal((await call('POST', `/api/projects/${projectId}/library/folders`, { parent: '', name: 'trash' })).status, 409);
  });
});

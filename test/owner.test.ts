import assert from 'node:assert/strict';
import { before, after, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { createUser } from '../src/auth/accounts.js';
import { newUlid } from '../src/db/ids.js';
import { project, team, teamMember, user } from '../src/db/schema.js';
import { projectOwner } from '../src/server/owner.js';

let app: FastifyInstance;
const run = Date.now().toString(36);
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};
const teamId = newUlid();
async function call(who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method, url, payload: payload as object, headers: { cookie: cookies[who] ?? '' } });
  let body: any = null;
  try { body = res.json(); } catch { /* empty */ }
  return { status: res.statusCode, body };
}
const ownerNow = (projectId: string) => withDb((db) => projectOwner(db, projectId));

let p = '';
before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  await withDb((db) => db.insert(team).values({ id: teamId, name: `Owners ${run}`, createdAt: new Date(), updatedAt: new Date() }));
  for (const who of ['ann', 'bob', 'cat']) {
    const email = `${who}.own.${run}@t.test`;
    ids[who] = (await withDb((db) => createUser(db, { email, displayName: who, password: 'Test-password-123!', mustChangePassword: false })))!.id;
    await withDb((db) => db.insert(teamMember).values({ teamId, userId: ids[who]! }));
    const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email, password: 'Test-password-123!' } });
    cookies[who] = String(res.headers['set-cookie']).split(';')[0]!;
  }
  p = (await call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Owned ${run}`, language: 'en-US' })).body.id;
  assert.equal((await call('ann', 'PUT', `/api/projects/${p}/members/${ids.bob}`, { role: 'author' })).status, 200);
  assert.equal((await call('ann', 'PUT', `/api/projects/${p}/members/${ids.cat}`, { role: 'editor' })).status, 200);
});
after(async () => {
  for (const who of ['ann', 'bob']) await call(who, 'DELETE', `/api/projects/${p}`, { confirmTitle: `Owned ${run}` });
  await withDb(async (db) => { await db.delete(team).where(eq(team.id, teamId)); for (const id of Object.values(ids)) await db.delete(user).where(eq(user.id, id)); });
  await app.close();
});

describe('the owner of a media project', () => {
  it('is whoever created it, and is marked in the member list', async () => {
    assert.equal(await ownerNow(p), ids.ann);
    const m = (await call('cat', 'GET', `/api/projects/${p}/members`)).body.members;
    assert.deepEqual(m.filter((x: any) => x.owner).map((x: any) => x.userId), [ids.ann]);
  });

  it('cannot leave or be demoted before handing the project over', async () => {
    for (const who of ['ann', 'bob']) {
      assert.equal((await call(who, 'DELETE', `/api/projects/${p}/members/${ids.ann}`)).body.error, 'project_owner');
      assert.equal((await call(who, 'PUT', `/api/projects/${p}/members/${ids.ann}`, { role: 'editor' })).body.error, 'project_owner');
    }
  });

  it('is handed over by the owner alone, to an author', async () => {
    const url = `/api/projects/${p}/owner`;
    assert.equal((await call('bob', 'PUT', url, { userId: ids.bob })).body.error, 'not_owner');
    assert.equal((await call('cat', 'PUT', url, { userId: ids.cat })).status, 403);
    assert.equal((await call('ann', 'PUT', url, { userId: ids.cat })).body.error, 'not_an_author');
    assert.equal((await call('ann', 'PUT', url, { userId: ids.bob })).status, 200);
    assert.equal(await ownerNow(p), ids.bob);
    assert.equal((await call('ann', 'PUT', url, { userId: ids.ann })).body.error, 'not_owner');
  });

  it('can be taken over by another author while the owner\'s account is disabled', async () => {
    await withDb((db) => db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, ids.bob!)));
    assert.equal((await call('ann', 'PUT', `/api/projects/${p}/owner`, { userId: ids.ann })).status, 200);
    await withDb((db) => db.update(user).set({ disabledAt: null }).where(eq(user.id, ids.bob!)));
    assert.equal(await ownerNow(p), ids.ann);
  });

  it('falls to the longest-standing author when none is recorded', async () => {
    await withDb((db) => db.update(project).set({ ownerUserId: null }).where(eq(project.id, p)));
    assert.equal(await ownerNow(p), ids.ann);
  });
});

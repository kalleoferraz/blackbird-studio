// People for tests that go through the API: accounts in one team, signed in.
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { createUser } from '../../src/auth/accounts.js';
import { withDb } from '../../src/db/client.js';
import { newUlid } from '../../src/db/ids.js';
import { team, teamMember, user } from '../../src/db/schema.js';

export async function people(app: FastifyInstance, names: string[], tag: string) {
  const cookies: Record<string, string> = {}, ids: Record<string, string> = {}, teamId = newUlid();
  await withDb((db) => db.insert(team).values({ id: teamId, name: tag, createdAt: new Date(), updatedAt: new Date() }));
  for (const name of names) {
    const email = `${name}.${tag}@t.test`, password = 'Test-password-123!';
    ids[name] = (await withDb((db) => createUser(db, { email, displayName: name, password, mustChangePassword: false })))!.id;
    await withDb((db) => db.insert(teamMember).values({ teamId, userId: ids[name]! }));
    const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email, password } });
    assert.equal(res.statusCode, 200, res.body);
    cookies[name] = String(res.headers['set-cookie']).split(';')[0]!;
  }
  return {
    ids, cookies,
    async call(who: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
      const res = await app.inject({ method, url, payload: payload as object, headers: { cookie: cookies[who] ?? '', ...headers } });
      let body: any = null;
      try { body = res.json(); } catch { /* empty */ }
      return { status: res.statusCode, body };
    },
    /** The answer itself, with its headers. */
    raw: (who: string, method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, ...(payload ? { payload } : {}), headers: { cookie: cookies[who] ?? '' } }),
    async leave() { await withDb(async (db) => { await db.delete(team).where(eq(team.id, teamId)); for (const id of Object.values(ids)) await db.delete(user).where(eq(user.id, id)); }); },
  };
}

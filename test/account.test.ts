import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { newUlid } from '../src/db/ids.js';
import { aiRun, userPicture } from '../src/db/schema.js';
import { people } from './support/people.js';

const run = Date.now().toString(36), PASSWORD = 'Test-password-123!', NEXT = 'Another-password-456!';
// A 1 x 1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let app: ReturnType<typeof buildApp>, p: Awaited<ReturnType<typeof people>>, adminWas: string | undefined;
const projects: Record<string, string> = {};
const mail = (who: string) => `${who}.acct${run}@t.test`;
const login = (email: string, password: string) => app.inject({ method: 'POST', url: '/api/login', payload: { email, password } });
const put = (who: string, data: Buffer) => app.inject({ method: 'PUT', url: '/api/me/picture', payload: data, headers: { cookie: p.cookies[who]!, 'content-type': 'application/octet-stream' } });
const picture = (id: string, who?: string) => app.inject({ method: 'GET', url: `/api/pictures/${id}`, headers: who ? { cookie: p.cookies[who]! } : {} });

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  p = await people(app, ['ann', 'bob', 'root'], `acct${run}`);
  for (const t of ['One', 'Two']) projects[t] = (await p.call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `${t} ${run}`, language: 'en-US' })).body.id;
  assert.equal((await p.call('ann', 'PUT', `/api/projects/${projects.One}/members/${p.ids.bob}`, { role: 'author' })).status, 200);
  adminWas = process.env.ADMIN_EMAIL;
  process.env.ADMIN_EMAIL = mail('root');
});
after(async () => {
  if (adminWas === undefined) delete process.env.ADMIN_EMAIL; else process.env.ADMIN_EMAIL = adminWas;
  await withDb((db) => db.delete(aiRun).where(eq(aiRun.payerId, p.ids.ann!)));
  for (const t of ['One', 'Two']) await p.call('ann', 'DELETE', `/api/projects/${projects[t]}`, { confirmTitle: `${t} ${run}`, deleteFiles: true });
  await p.leave();
  await app.close();
});

describe('account settings: name and email', () => {
  it('keeps the language of the interface, and only one the app has', async () => {
    assert.equal((await p.call('ann', 'GET', '/api/me')).body.user.locale, null);
    assert.equal((await p.call('ann', 'PATCH', '/api/me', { locale: 'pt' })).body.user.locale, 'pt');
    assert.equal((await p.call('ann', 'GET', '/api/me')).body.user.locale, 'pt');
    assert.equal((await p.call('ann', 'PATCH', '/api/me', { locale: 'fr' })).body.error, 'invalid_locale');
  });
  it('changes the name without a password', async () => {
    const r = await p.call('ann', 'PATCH', '/api/me', { displayName: '  Ann Two ' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.user.displayName, 'Ann Two');
    for (const displayName of ['  ', 'x'.repeat(101), 5]) assert.equal((await p.call('ann', 'PATCH', '/api/me', { displayName })).body.error, 'invalid_display_name');
  });

  it('asks for the password before changing the email, and saves nothing without it', async () => {
    for (const currentPassword of [undefined, 'wrong']) assert.equal((await p.call('ann', 'PATCH', '/api/me', { displayName: 'No', email: `new.${mail('ann')}`, currentPassword })).body.error, 'wrong_password');
    assert.equal((await p.call('ann', 'GET', '/api/me')).body.user.displayName, 'Ann Two');
    assert.equal((await p.call('ann', 'PATCH', '/api/me', { email: 'nothing' })).body.error, 'invalid_email');
  });

  it('signs in with the new email from then on, and stays signed in here', async () => {
    const r = await p.call('ann', 'PATCH', '/api/me', { email: ` New.${mail('ann')} `, currentPassword: PASSWORD });
    assert.equal(r.body.user.email, `new.${mail('ann')}`);
    assert.equal((await p.call('ann', 'GET', '/api/me')).status, 200);
    assert.equal((await login(mail('ann'), PASSWORD)).statusCode, 401);
    assert.equal((await login(`new.${mail('ann')}`, PASSWORD)).statusCode, 200);
  });

  it('refuses an address in use, the admin\'s in the same words, and keeps the admin\'s own', async () => {
    const taken = await p.call('ann', 'PATCH', '/api/me', { email: mail('bob'), currentPassword: PASSWORD });
    assert.equal(taken.status, 409);
    assert.deepEqual((await p.call('ann', 'PATCH', '/api/me', { email: mail('root'), currentPassword: PASSWORD })).body, taken.body);
    assert.equal((await p.call('root', 'PATCH', '/api/me', { email: `x.${mail('root')}`, currentPassword: PASSWORD })).body.error, 'admin_email');
    assert.equal((await p.call('root', 'PATCH', '/api/me', { displayName: 'Root', email: mail('root') })).status, 200);
  });
});

describe('account settings: picture', () => {
  it('keeps one picture a person, which members see', async () => {
    const first = (await put('ann', PNG)).json().user.pictureId, second = (await put('ann', PNG)).json().user.pictureId;
    assert.ok(first && second && first !== second);
    assert.equal((await withDb((db) => db.select({ id: userPicture.id }).from(userPicture).where(eq(userPicture.userId, p.ids.ann!)))).length, 1);
    const gone = await picture(first, 'bob'), seen = await picture(second, 'bob');
    assert.equal(gone.statusCode, 404);
    assert.equal(gone.headers['cache-control'], 'no-store');
    assert.equal(seen.headers['content-type'], 'image/png');
    assert.match(String(seen.headers['cache-control']), /immutable/);
    assert.deepEqual(seen.rawPayload, PNG);
    assert.equal((await picture(second)).statusCode, 401);
    const members = (await p.call('bob', 'GET', `/api/projects/${projects.One}/members`)).body.members;
    assert.equal(members.find((m: any) => m.userId === p.ids.ann).pictureId, second);
  });

  it('refuses what is not a picture, and removes one', async () => {
    for (const bad of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), PNG.subarray(0, 40)]) assert.equal((await put('ann', bad)).statusCode, 400);
    const wide = Buffer.from(PNG); wide.writeUInt32BE(5000, 16);
    assert.equal((await put('ann', wide)).json().error, 'picture_too_large');
    const id = (await p.call('ann', 'GET', '/api/me')).body.user.pictureId;
    assert.equal((await p.call('ann', 'DELETE', '/api/me/picture')).body.user.pictureId, null);
    assert.equal((await picture(id, 'ann')).statusCode, 404);
  });
});

describe('account settings: spending', () => {
  before(async () => {
    const old = new Date('2026-11-05T12:00:00Z'), now = new Date();
    const r = (projectId: string, userId: string, cost: number | null, createdAt = now) => ({ id: newUlid(), projectId, userId, payerId: p.ids.ann!, provider: 'anthropic', model: 'm', context: { script: 'all' } as never, state: 'done' as const, currency: 'USD', cost, createdAt });
    await withDb((db) => db.insert(aiRun).values([r(projects.One!, p.ids.ann!, 1), r(projects.One!, p.ids.bob!, 0.5), r(projects.Two!, p.ids.ann!, 2), r(projects.One!, p.ids.ann!, 4, old), r(projects.One!, p.ids.ann!, null)]));
  });

  it('sums the month and everything, for whoever pays', async () => {
    const s = (await p.call('ann', 'GET', '/api/me/spending')).body;
    assert.deepEqual([s.spent, s.total], [{ USD: 3.5 }, { USD: 7.5 }]);
    assert.deepEqual((await p.call('ann', 'GET', '/api/me/spending?month=2026-11')).body.spent, { USD: 4 });
    assert.deepEqual((await p.call('bob', 'GET', '/api/me/spending')).body.total, {});
    assert.equal((await p.call('ann', 'GET', '/api/me/spending?month=x')).status, 400);
  });

  it('breaks one project down, for its owner only', async () => {
    const c = (await p.call('ann', 'GET', `/api/projects/${projects.One}/ai-costs`)).body;
    assert.deepEqual([c.spent, c.total], [{ USD: 1.5 }, { USD: 5.5 }]);
    assert.deepEqual(c.rows.map((r: any) => [r.userId, r.cost]).sort((a: any, b: any) => a[1] - b[1]), [[p.ids.bob, 0.5], [p.ids.ann, 1]]);
    assert.equal((await p.call('bob', 'GET', `/api/projects/${projects.One}/ai-costs`)).body.error, 'owner_only');
    assert.equal((await p.call('bob', 'GET', `/api/projects/${projects.Two}/ai-costs`)).status, 404);
  });

  it('remembers whether the person wants prices', async () => {
    assert.equal((await p.call('ann', 'PUT', '/api/me/show-costs', { show: true })).body.showCosts, true);
    assert.equal((await p.call('ann', 'GET', '/api/me')).body.showCosts, true);
    assert.equal((await p.call('ann', 'PUT', '/api/me/show-costs', { show: 'no' })).status, 400);
    assert.equal((await p.call('ann', 'PUT', '/api/me/show-costs', { show: false })).body.showCosts, false);
  });
});

describe('account settings: password', () => {
  it('changes it, and ends the other sessions', async () => {
    const other = String((await login(mail('bob'), PASSWORD)).headers['set-cookie']).split(';')[0]!;
    assert.equal((await p.call('bob', 'POST', '/api/me/password', { currentPassword: PASSWORD, newPassword: NEXT })).status, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: other } })).statusCode, 401);
    assert.equal((await login(mail('bob'), NEXT)).statusCode, 200);
  });
});

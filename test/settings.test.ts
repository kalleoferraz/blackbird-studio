import assert from 'node:assert/strict';
import { before, after, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { withDb } from '../src/db/client.js';
import { createUser } from '../src/auth/accounts.js';
import { readFileSync } from 'node:fs';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { FIRST_VOICE_PRICES } from '../src/shared/voice-cost.js';
import { connect } from '../src/db/connection.js';
import { user, userSetting } from '../src/db/schema.js';
import { moveIntegrationsToUser } from '../src/db/migrate.js';
import { elevenLabs } from '../src/voice/elevenlabs.js';
import { voiceConfig } from '../src/voice/settings.js';
import { SNAPSHOT_REPO_TOKEN, decryptSecret, encryptSecret, getSetting, getUserSetting, putSetting, putUserSetting, snapshotSettings } from '../src/settings/settings.js';
import { setVersionStoreFactory } from '../src/server/snapshots.js';
import { GitHubVersionStore } from '../src/snapshot/version-store.js';

let app: FastifyInstance;
const run = Date.now().toString(36);
const cookies: Record<string, string> = {};
async function call(who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method, url, payload: payload as object, headers: { cookie: cookies[who] ?? '' } });
  let body: any = null;
  try { body = res.json(); } catch { /* empty */ }
  return { status: res.statusCode, body };
}
async function login(who: string, email: string) {
  const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email, password: 'Test-password-123!' } });
  assert.equal(res.statusCode, 200, res.body);
  cookies[who] = String(res.headers['set-cookie']).split(';')[0]!;
}

const ids: Record<string, string> = {};
const ENV = ['SNAPSHOT_REPO', 'SNAPSHOT_REPO_TOKEN', 'SNAPSHOT_BRANCH', 'ELEVENLABS_API_KEY', 'ELEVENLABS_API_URL'];
const MARK = `TEST_MOVED_${run}`;

before(async () => {
  for (const n of ENV) delete process.env[n];
  await runMigrations();
  app = buildApp();
  await app.ready();
  for (const who of ['ann', 'bob']) {
    const email = `${who}.set.${run}@t.test`;
    ids[who] = (await withDb((db) => createUser(db, { email, displayName: who, password: 'Test-password-123!', mustChangePassword: false })))!.id;
    await login(who, email);
  }
});
after(async () => {
  await withDb(async (db) => { await putSetting(db, MARK, null); for (const id of Object.values(ids)) await db.delete(user).where(eq(user.id, id)); });
  await app.close();
});

const SNAP = '/api/me/integrations/snapshots', VOICE = '/api/me/integrations/voices';

describe("each person's own integrations", () => {
  it('encrypts a secret and refuses a damaged one', () => {
    const e = encryptSecret('ghp_secret');
    assert.ok(!e.includes('ghp_secret'));
    assert.equal(decryptSecret(e), 'ghp_secret');
    assert.equal(decryptSecret(e.slice(0, -3) + 'AAA'), null);
    assert.equal(decryptSecret('nonsense'), null);
  });

  it('needs a signed-in person, starts empty, and is no longer in the admin area', async () => {
    assert.equal((await call('nobody', 'GET', SNAP)).status, 401);
    assert.equal((await call('nobody', 'GET', VOICE)).status, 401);
    assert.deepEqual((await call('ann', 'GET', SNAP)).body, { repo: null, branch: null, tokenSet: false, tokenUnreadable: false, canStoreToken: true });
    assert.equal((await call('ann', 'GET', VOICE)).body.keySet, false);
    assert.equal((await call('ann', 'GET', '/api/admin/settings/snapshots')).status, 404);
    assert.equal((await call('ann', 'GET', '/api/admin/settings/voices')).status, 404);
  });

  it('says what is missing when a snapshot is saved before it is set up', async () => {
    setVersionStoreFactory((userId) => GitHubVersionStore.fromSettings(userId));
    const p = await call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Snap ${run}`, language: 'en-US' });
    const r = await call('ann', 'POST', `/api/projects/${p.body.id}/snapshot`, {});
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.match(r.body.message, /missing the repository and the token/);
    const i = await call('ann', 'GET', `/api/projects/${p.body.id}/integrations`);
    assert.equal(i.body.github.configured, false);
    assert.equal(i.body.elevenlabs.configured, false);
    await call('ann', 'DELETE', `/api/projects/${p.body.id}`, { confirmTitle: `Snap ${run}` });
  });

  it('saves the repository and the token, for this person only (the token is stored encrypted and never returned)', async () => {
    assert.equal((await call('ann', 'PUT', SNAP, { repo: 'https://github.com/x/y' })).status, 400);
    assert.equal((await call('ann', 'PUT', SNAP, { repo: 'ann/media', branch: 'main', token: 'github_pat_abc' })).status, 200);
    const r = await call('ann', 'GET', SNAP);
    assert.equal(r.body.repo, 'ann/media');
    assert.equal(r.body.branch, 'main');
    assert.equal(r.body.tokenSet, true);
    assert.ok(!JSON.stringify(r.body).includes('github_pat_abc'));
    const raw = await withDb((db) => getUserSetting(db, ids.ann!, SNAPSHOT_REPO_TOKEN));
    assert.ok(raw && !raw.includes('github_pat_abc'));
    // leaving the token out keeps it
    await call('ann', 'PUT', SNAP, { repo: 'ann/media' });
    assert.equal((await call('ann', 'GET', SNAP)).body.tokenSet, true);
    assert.deepEqual((await GitHubVersionStore.fromSettings(ids.ann!)).where, { repo: 'ann/media', branch: 'main' });
    // nothing of it reaches bob
    assert.equal((await call('bob', 'GET', SNAP)).body.repo, null);
    await assert.rejects(GitHubVersionStore.fromSettings(ids.bob!), /missing the repository and the token/);
    assert.equal((await call('ann', 'PUT', SNAP, { clearToken: true })).body.tokenSet, false);
  });

  it('keeps an ElevenLabs key per person, and takes only ElevenLabs addresses', async () => {
    for (const apiUrl of ['http://api.elevenlabs.io', 'https://127.0.0.1', 'https://evil.test', 'https://elevenlabs.io.evil.test', 'https://api.elevenlabs.io:8443', 'https://api.elevenlabs.io/v1']) {
      assert.equal((await call('ann', 'PUT', VOICE, { apiUrl })).status, 400, apiUrl);
      assert.equal((await call('ann', 'POST', `${VOICE}/test`, { apiUrl, key: 'k' })).status, 400, apiUrl);
    }
    const r = await call('ann', 'PUT', VOICE, { apiUrl: 'https://api.us.elevenlabs.io/', key: 'sk_ann' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.apiUrl, 'https://api.us.elevenlabs.io');
    assert.equal(r.body.keySet, true);
    assert.ok(!JSON.stringify(r.body).includes('sk_ann'));
    assert.equal((await call('ann', 'GET', '/api/voices/status')).body.enabled, true);
    assert.equal((await call('bob', 'GET', '/api/me/integrations/plan')).body.elevenlabs.configured, false);
    const bob = (await call('bob', 'GET', '/api/voices/status')).body;
    assert.equal(bob.enabled, false);
    assert.match(bob.reason, /Integrations/);
    const p = (await call('bob', 'POST', '/api/projects', { type: 'audiobook', title: `Voice ${run}`, language: 'en-US' })).body.id;
    await assert.rejects(elevenLabs(ids.bob!, p), (e: any) => e.code === 'voice_not_configured');
    await call('bob', 'DELETE', `/api/projects/${p}`, { confirmTitle: `Voice ${run}` });
  });

  it('enters the prices with an account\'s first key, and keeps them as changed, for the projects of their owner', async () => {
    const of = async (who: string) => (await call(who, 'GET', `${VOICE}/prices`)).body.prices, put = (prices: object) => call('ann', 'PUT', `${VOICE}/prices`, { prices });
    await call('ann', 'PUT', VOICE, { key: 'sk_ann' });
    assert.deepEqual([await of('ann'), await of('bob')], [FIRST_VOICE_PRICES, {}]);
    const mine = { ...FIRST_VOICE_PRICES, eleven_v4: 0.05 };
    assert.deepEqual((await put({ ...mine, other: 3 })).body.prices, mine);
    for (const sfx of [-1, 'x', 5000, undefined]) assert.equal((await put({ ...mine, sfx })).status, 400);
    await call('ann', 'PUT', VOICE, { key: 'sk_ann2' });
    assert.deepEqual(await of('ann'), mine, 'another key leaves them');
    const made = await call('ann', 'POST', '/api/projects', { type: 'audiobook', title: `Prices ${run}`, language: 'en-US' }), project = made.body.id;
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.deepEqual((await call('ann', 'GET', `/api/projects/${project}/voices/costs`)).body, { model: 'eleven_v4', rates: {}, prices: mine });
    assert.equal((await call('bob', 'GET', `/api/projects/${project}/voices/costs`)).status, 404);
    await call('ann', 'DELETE', `/api/projects/${project}`, { confirmTitle: `Prices ${run}` });
  });

  it('the migration gives prices to accounts with a key and fills in what is missing, once and for all', async () => {
    const sqls = readFileSync('drizzle/0050_voice_prices.sql', 'utf8').split('--> statement-breakpoint');
    await withDb(async (db) => {
      await db.delete(userSetting).where(and(inArray(userSetting.userId, Object.values(ids)), eq(userSetting.key, 'ELEVENLABS_PRICES')));
      await db.insert(userSetting).values({ userId: ids.bob!, key: 'ELEVENLABS_PRICES', value: '{"music":9}', updatedAt: new Date() });
      for (let n = 0; n < 2; n++) for (const x of sqls) await db.execute(sql.raw(x));
    });
    assert.deepEqual((await call('ann', 'GET', `${VOICE}/prices`)).body.prices, FIRST_VOICE_PRICES);
    assert.deepEqual((await call('bob', 'GET', `${VOICE}/prices`)).body.prices, { ...FIRST_VOICE_PRICES, music: 9 });
  });

  it('does not fall back to the server\'s environment', async () => {
    process.env.SNAPSHOT_REPO = 'env-owner/env-repo'; process.env.SNAPSHOT_REPO_TOKEN = 'env-token'; process.env.ELEVENLABS_API_KEY = 'env-key';
    try {
      assert.equal((await snapshotSettings(ids.bob!)).repo, null);
      assert.equal((await voiceConfig(ids.bob!)).key, null);
    } finally { for (const n of ENV) delete process.env[n]; }
  });

  it('a saved token that cannot be read is reported, not hidden', async () => {
    await withDb((db) => putUserSetting(db, ids.ann!, SNAPSHOT_REPO_TOKEN, 'v1:AAAA:BBBB:CCCC'));
    const r = (await call('ann', 'GET', SNAP)).body;
    assert.equal(r.tokenSet, false);
    assert.equal(r.tokenUnreadable, true);
    const t = await call('ann', 'POST', `${SNAP}/test`, { repo: 'a/b' });
    assert.equal(t.body.ok, false);
    assert.match(t.body.message, /can no longer be read/);
  });

  it('moves the general settings to one account, once', async () => {
    const heir = `bob.set.${run}@t.test`;
    // The general rows are put back afterwards: on a developer's database they may be real.
    const before = await withDb(async (db) => { const o: Record<string, string | null> = {}; for (const n of ENV) o[n] = await getSetting(db, n); return o; });
    const conn = await connect();
    try {
      await withDb(async (db) => {
        await putSetting(db, 'SNAPSHOT_REPO', 'general/repo'); await putSetting(db, 'SNAPSHOT_REPO_TOKEN', encryptSecret('general-token'));
        for (const n of ['SNAPSHOT_BRANCH', 'ELEVENLABS_API_KEY', 'ELEVENLABS_API_URL']) await putSetting(db, n, null);
      });
      process.env.ELEVENLABS_API_KEY = 'env-key'; // the environment was the fallback, so it moves too
      assert.equal(await moveIntegrationsToUser(conn, `nobody.${run}@t.test`, MARK), false); // waits for the account
      assert.equal(await moveIntegrationsToUser(conn, heir, MARK), true);
      const s = await snapshotSettings(ids.bob!);
      assert.equal(s.repo, 'general/repo');
      assert.equal(s.token, 'general-token');
      assert.equal((await voiceConfig(ids.bob!)).key, 'env-key');
      assert.equal((await snapshotSettings(ids.ann!)).repo, 'ann/media');
      // Removed by its owner, it does not come back at the next start.
      await call('bob', 'PUT', VOICE, { clearKey: true });
      assert.equal(await moveIntegrationsToUser(conn, heir, MARK), false);
      assert.equal((await voiceConfig(ids.bob!)).key, null);
    } finally {
      delete process.env.ELEVENLABS_API_KEY;
      await withDb(async (db) => { for (const n of ENV) await putSetting(db, n, before[n] ?? null); });
      await conn.end();
    }
  });

  it('an account that is removed takes its secrets with it', async () => {
    await withDb((db) => db.delete(user).where(eq(user.id, ids.bob!)));
    assert.equal((await withDb((db) => db.select().from(userSetting).where(eq(userSetting.userId, ids.bob!)))).length, 0);
  });
});

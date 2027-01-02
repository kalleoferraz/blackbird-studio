import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildApp } from '../src/server/app.js';
import { makeLocaleFiles, merged } from '../src/server/locales.js';
import { runMigrations } from '../src/db/migrate.js';
import { people } from './support/people.js';

// The admin's changes to the interface's texts (Bible, decision log 2027-01-02).
const run = Date.now().toString(36), log = { info() {}, error(e: unknown) { throw e; } };
let app: ReturnType<typeof buildApp>, p: Awaited<ReturnType<typeof people>>, root: string;
const were = { admin: process.env.ADMIN_EMAIL, library: process.env.LIBRARY_ROOT };
const url = '/api/admin/locales/de', file = () => app.inject({ method: 'GET', url: '/app/locales/de.json' });
const put = (texts: unknown, who = 'root') => p.call(who, 'PUT', url, { texts });
const kept = (name: string) => path.join(root, 'locales', name);

before(async () => {
  await runMigrations();
  root = await mkdtemp(path.join(tmpdir(), 'locales-'));
  process.env.LIBRARY_ROOT = root;
  app = buildApp();
  await app.ready();
  p = await people(app, ['ann', 'root'], `loc${run}`);
  process.env.ADMIN_EMAIL = `root.loc${run}@t.test`;
});
after(async () => {
  for (const [k, v] of [['ADMIN_EMAIL', were.admin], ['LIBRARY_ROOT', were.library]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  await p.leave();
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe('translations of the interface', () => {
  it('are the admin’s to change, in the languages the app has', async () => {
    assert.equal((await p.call('ann', 'GET', url)).status, 403);
    assert.equal((await put([], 'ann')).status, 403);
    for (const l of ['fr', '..']) assert.equal((await p.call('root', 'GET', `/api/admin/locales/${l}`)).status, 404);
    const r = await p.call('root', 'GET', url);
    assert.equal(r.body.savedAt, null);
    const row = r.body.panels.flatMap((x: any) => x.rows).find((x: any) => x.en === 'Sign out');
    assert.equal(row.text, row.built);
  });

  it('make a new file when saved, and keep what was saved before', async () => {
    const first = await file();
    assert.equal(first.statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/app/locales/de.json', headers: { 'if-none-match': `W/${String(first.headers.etag)}` } })).statusCode, 304);
    assert.equal((await put([{ part: 'app', en: 'Sign out', text: 'Tschüss' }])).status, 200);
    const r = await put([{ part: 'server', en: 'The password is wrong.', text: 'Falsch!' }]);
    assert.ok(r.body.savedAt);
    const now = await file();
    assert.equal(now.json().app['Sign out'], 'Tschüss');
    assert.equal(now.json().server['The password is wrong.'], 'Falsch!');
    assert.equal(now.json().app.Cancel, first.json().app.Cancel);
    assert.notEqual(now.headers.etag, first.headers.etag);
  });

  it('are refused when empty, without their signs or unknown, and then nothing is saved', async () => {
    const good = { part: 'app', en: 'Cancel', text: 'Halt' };
    assert.equal((await put([good, { part: 'app', en: 'Save', text: ' ' }])).body.error, 'empty_translation');
    assert.equal((await put([good, { part: 'app', en: 'Last saved: {0}', text: 'Gespeichert' }])).body.error, 'invalid_placeholders');
    for (const t of [{ part: 'app', en: 'No such text', text: 'x' }, { part: 'other', en: 'Save', text: 'x' }, { part: 'app', en: 'constructor', text: 'x' }, null]) assert.equal((await put([good, t])).body.error, 'invalid_texts');
    assert.notEqual((await file()).json().app.Cancel, 'Halt');
  });

  it('are put into the texts of a new version when the app starts', async () => {
    writeFileSync(kept('de.json'), '{"app":{},"server":{}}');
    const changes = JSON.parse(readFileSync(kept('de.changes.json'), 'utf8'));
    changes.app['A text that is gone'] = 'x';
    writeFileSync(kept('de.changes.json'), JSON.stringify(changes));
    await makeLocaleFiles(log);
    const d = (await file()).json();
    assert.equal(d.app['Sign out'], 'Tschüss');
    assert.ok(d.app.Cancel);
    assert.equal(d.app['A text that is gone'], undefined);
    assert.equal(merged({ app: { '{0} a': '{0} b' }, server: {} }, { app: { '{0} a': 'b' }, server: {} }).app['{0} a'], '{0} b');
  });

  it('go back to the original, and with none left the build’s file is used', async () => {
    const r = await put([{ part: 'app', en: 'Sign out', text: null }, { part: 'app', en: 'A text that is gone', text: null }]);
    assert.equal(r.body.error, 'invalid_texts');
    writeFileSync(kept('de.changes.json'), JSON.stringify({ app: { 'Sign out': 'Tschüss' }, server: {} }));
    assert.equal((await put([{ part: 'app', en: 'Sign out', text: null }])).status, 200);
    assert.equal(existsSync(kept('de.json')), false);
    assert.notEqual((await file()).json().app['Sign out'], 'Tschüss');
  });
  it('marks the translations of a changed English text to review, until they are saved or confirmed for it', async () => {
    const english = (text: string | null) => p.call('root', 'PUT', '/api/admin/locales/en', { texts: [{ part: 'app', en: 'Sign out', text }] });
    const seen = async (l = 'de') => { const b = (await p.call('root', 'GET', `/api/admin/locales/${l}`)).body; return { ...b.panels.flatMap((x: any) => x.rows).find((x: any) => x.en === 'Sign out'), toReview: b.toReview }; };
    const page = async () => (await app.inject({ method: 'GET', url: '/app/locales/en.json' })).json().app['Sign out'];
    assert.equal(await page(), undefined);
    assert.equal((await english('Log off')).status, 200);
    assert.equal(await page(), 'Log off');
    assert.deepEqual([(await seen()).before, (await seen()).english, (await seen()).toReview], ['Sign out', 'Log off', { es: 1, de: 1, pt: 1 }]);
    const { text } = await seen();
    assert.equal((await put([{ part: 'app', en: 'Sign out', text }])).status, 200); // confirmed as it is
    assert.deepEqual([(await seen()).before, (await seen()).text, (await seen()).toReview], [undefined, text, { es: 1, pt: 1 }]);
    await english('Leave');
    assert.equal((await seen()).before, 'Log off');
    await english(null);
    assert.equal((await seen('es')).before, undefined, 'never touched, and the English text is the original again');
    assert.equal((await seen()).before, 'Log off', 'it was confirmed for the other one');
    await put([{ part: 'app', en: 'Sign out', text: null }]);
    assert.deepEqual((await seen()).toReview, {});
    assert.equal(await page(), undefined);
  });
});

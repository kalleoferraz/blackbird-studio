// The commit in the menu: read where the repository is, and told through the database to the published app, which has none.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { it } from 'node:test';
import { runMigrations } from '../src/db/migrate.js';
import { buildApp } from '../src/server/app.js';
import { noteCommit } from '../src/server/env.js';
import { isNewVersion } from '../web/src/updates.js';

it('the published app learns its commit from the one with the repository', { skip: !process.env.DB_HOST }, async () => {
  await runMigrations();
  const app = buildApp(), home = process.cwd(), dir = await mkdtemp(join(tmpdir(), 'bb-env-')), sha = 'a1'.repeat(20);
  const write = async (at: string, files: Record<string, string>) => {
    for (const [name, body] of Object.entries(files)) {
      await mkdir(dirname(join(dir, at, name)), { recursive: true });
      await writeFile(join(dir, at, name), body);
    }
  };
  const code = { 'src/a.ts': randomUUID(), 'public/app/index.html': 'page', 'drizzle/0000.sql': 'sql', 'package.json': '{}' };
  const commitAt = async (at: string) => {
    process.chdir(join(dir, at));
    return (await app.inject({ url: '/api/env', headers: { host: 'localhost' } })).json().commit;
  };
  try {
    await write('published', { ...code, COMMIT: '$Format:%H$\n' });
    assert.equal(await commitAt('published'), null, 'nothing is known before Preview has run');
    await write('preview', { ...code, '.git/HEAD': `${sha}\n` });
    assert.equal(await commitAt('preview'), sha);
    assert.equal(await commitAt('published'), sha);
    // Publishing leaves the files of earlier versions behind.
    await write('published', { 'src/old.ts': 'gone since', 'public/app/assets/index-old.js': 'old build' });
    assert.equal(await commitAt('published'), sha, 'left-over files do not matter');
    // An update of the web app alone: Preview notes the new commit without a restart.
    const next = 'b2'.repeat(20), page = { 'public/app/index.html': 'new page' };
    await write('preview', { ...page, '.git/HEAD': `${next}\n` });
    process.chdir(join(dir, 'preview'));
    assert.equal(await noteCommit(), next);
    assert.equal(await commitAt('published'), sha, 'not published yet');
    await write('published', page);
    assert.equal(await commitAt('published'), next);
    // What an open page asks every few seconds: the same commit, without a sign-in only outside the live app.
    const version = async (host: string) => (await app.inject({ url: '/api/version', headers: { host } })).json();
    assert.equal((await version('localhost')).commit, next);
    assert.ok('entry' in await version('x.preview.example.com'));
    assert.deepEqual(await version('blackbirdstudio.app'), {});
    await write('published', { 'src/a.ts': 'other code' });
    assert.equal(await commitAt('published'), null, 'other files are not taken for that commit');
  } finally {
    process.chdir(home);
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('an open page knows a newer version by its commit or its bundle', () => {
  const start = { commit: 'a', entry: 'index-1.js' };
  assert.equal(isNewVersion(start, start, 'index-1.js'), false);
  assert.equal(isNewVersion(start, { commit: 'b', entry: 'index-1.js' }, 'index-1.js'), true, 'only the server changed');
  assert.equal(isNewVersion(start, { commit: 'a', entry: 'index-2.js' }, 'index-1.js'), true, 'a build without a commit');
  assert.equal(isNewVersion(start, { commit: null, entry: 'index-1.js' }, 'index-1.js'), false, 'the commit is not known for a moment');
  assert.equal(isNewVersion(start, { commit: 'b', entry: null }, 'index-1.js'), false, 'the build is not there yet');
});

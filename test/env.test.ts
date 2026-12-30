// The commit in the menu: read where the repository is, and told through the database to the published app, which has none.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { it } from 'node:test';
import { runMigrations } from '../src/db/migrate.js';
import { buildApp } from '../src/server/app.js';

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
    await write('published', { 'src/a.ts': 'other code' });
    assert.equal(await commitAt('published'), null, 'other files are not taken for that commit');
  } finally {
    process.chdir(home);
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { before, after, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';

const { buildApp } = await import('../src/server/app.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { withDb } = await import('../src/db/client.js');
const { connect } = await import('../src/db/connection.js');
const { createUser } = await import('../src/auth/accounts.js');
const { buildBundle, importBundle } = await import('../src/server/transfer.js');
const { readProjectRows } = await import('../src/snapshot/save.js');
const { buildSnapshotFiles } = await import('../src/snapshot/build.js');

let app: FastifyInstance;
let cookie = '';
let userId = '';
const run = Date.now().toString(36);
const ids: Record<string, string> = {};

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method, url, payload: payload as object, headers: { cookie } });
  return { status: res.statusCode, body: res.json() as any };
}
const note = (body: unknown, p = ids.p) => call('POST', `/api/projects/${p}/notes`, body);
const sources = async (p = ids.p) => (await call('GET', `/api/projects/${p}/references`)).body.references as any[];
const notes = async (p = ids.p) => (await call('GET', `/api/projects/${p}/notes`)).body.notes as any[];

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  const email = `refs.${run}@t.test`;
  await withDb((db) => createUser(db, { email, displayName: 'ref', password: 'Test-password-123!', mustChangePassword: false }));
  const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email, password: 'Test-password-123!' } });
  cookie = String(res.headers['set-cookie']).split(';')[0]!;
  userId = (await call('GET', '/api/me')).body.user.id;
  ids.p = (await call('POST', '/api/projects', { type: 'audiobook', title: `Refs ${run}`, language: 'en-US' })).body.id;
  ids.ana = (await call('POST', `/api/projects/${ids.p}/characters`, { name: 'Ana' })).body.id;
  const story = (await call('GET', `/api/projects/${ids.p}/story`)).body;
  ids.chapter = story.chapters[0].id;
  const content = (await call('GET', `/api/segments/${story.chapters[0].segments[0].id}`)).body;
  ids.cue = (await call('POST', `/api/scenes/${content.scenes[0].id}/cues`, { type: 'sfx', text: 'birds' })).body.created;
});

after(async () => { await app.close(); });

describe('references', () => {
  it('shares one source between notes on different places, each with its own comment', async () => {
    const first = await note({ type: 'reference', refKey: 'Wiki', link: 'https://example.com/a', textMd: 'A page about blackbirds', target: { kind: 'cue', id: ids.cue } });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.textMd, ''); // the first comment describes the source
    assert.equal(first.body.refText, 'A page about blackbirds');
    const second = await note({ type: 'reference', refKey: 'wiki', link: '', textMd: 'Took the sound here', target: { kind: 'character', id: ids.ana } });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.equal(second.body.referenceId, first.body.referenceId);
    assert.equal(second.body.textMd, 'Took the sound here');
    assert.equal(second.body.link, 'https://example.com/a'); // an empty link leaves the source as it is
    assert.equal(second.body.place.label, 'Ana');
    const third = await note({ type: 'reference', refKey: 'WIKI', textMd: 'A page about blackbirds' });
    assert.equal(third.body.textMd, ''); // only repeats the description
    ids.first = first.body.id; ids.second = second.body.id; ids.third = third.body.id; ids.ref = first.body.referenceId;
    assert.deepEqual((await sources()).map((r) => [r.refKey, r.uses]), [['Wiki', 3]]);
    assert.equal((await call('GET', `/api/projects/${ids.p}`)).body.referenceCount, 3);
  });

  it('changes the link everywhere and renames the key', async () => {
    assert.equal((await call('PATCH', `/api/notes/${ids.second}`, { link: 'https://example.com/b' })).status, 200);
    assert.ok((await notes()).every((n) => n.link === 'https://example.com/b'));
    assert.equal((await call('PATCH', `/api/references/${ids.ref}`, { refKey: 'Page', textMd: 'New description' })).status, 200);
    assert.ok((await notes()).every((n) => n.refKey === 'Page' && n.refText === 'New description'));
    assert.equal((await call('PATCH', `/api/references/${ids.ref}`, { link: 'javascript:alert(1)' })).status, 400);
    const other = await note({ type: 'reference', refKey: 'other', link: 'https://example.com/o' });
    const taken = await call('PATCH', `/api/references/${other.body.referenceId}`, { refKey: 'PAGE' });
    assert.equal(taken.status, 409);
    ids.other = other.body.referenceId; ids.otherNote = other.body.id;
  });

  it('refuses a new source without link or description, and a key on other notes', async () => {
    assert.equal((await note({ type: 'reference', refKey: 'empty' })).status, 400);
    assert.equal((await note({ type: 'reference', textMd: 'no key' })).status, 400);
    assert.equal((await note({ type: 'comment', textMd: 'x', refKey: 'a' })).status, 400);
  });

  it('keeps an unused source until it is deleted', async () => {
    const used = await call('DELETE', `/api/references/${ids.other}`);
    assert.equal(used.status, 409);
    await call('DELETE', `/api/notes/${ids.otherNote}`);
    assert.equal((await sources()).find((r) => r.id === ids.other)!.uses, 0);
    ids.unused = ids.other;
  });

  it('writes each source once to the snapshot, and carries sources through export and import', async () => {
    await note({ type: 'task', textMd: 'Find her voice', target: { kind: 'character', id: ids.ana } });
    const read = (await readProjectRows(ids.p!))!;
    const md = buildSnapshotFiles(read.rows)['References.md']!;
    assert.equal(md.match(/^## /gm)!.length, 2);
    assert.match(md, /## other\n\n<https:\/\/example\.com\/o>\n\n_Unused\._/);
    assert.match(md, /- Character Ana: Took the sound here/);
    assert.ok(!('refKey' in JSON.parse(buildSnapshotFiles(read.rows)['Project.json']!).notes[0]));

    const bundle: any = await withDb((db) => buildBundle(db, ids.p!));
    const copy = (await importBundle(userId, bundle, `copy ${run}`)).id;
    assert.deepEqual((await sources(copy)).map((r) => [r.refKey, r.uses]), [['other', 0], ['Page', 3]]);
    const onAna = (await notes(copy)).filter((n) => n.target?.kind === 'character');
    assert.equal(onAna.length, 2);
    assert.ok(onAna.every((n) => n.place.label === 'Ana'));
    assert.equal((await call('DELETE', `/api/projects/${copy}`, { confirmTitle: `Refs ${run}` })).status, 200);

    // A file from before the list of sources: key and link sit on the note.
    delete bundle.references;
    bundle.notes = [{ type: 'reference', authorKind: 'user', text: 'Old style', refKey: 'old', link: 'https://example.com/old', createdAt: new Date().toISOString(), target: null, root: null, replyTo: null }];
    const old = (await importBundle(userId, bundle, `old ${run}`)).id;
    assert.deepEqual((await sources(old)).map((r) => [r.refKey, r.textMd, r.uses]), [['old', 'Old style', 1]]);
    assert.equal((await notes(old))[0].textMd, '');
  });

  it('adopts reference notes written by the earlier version', async () => {
    const made = await note({ type: 'reference', refKey: 'tmp', link: 'https://example.com/t' });
    const conn = await connect();
    await conn.query("UPDATE note SET reference_id = NULL, ref_key = 'legacy', link = 'https://example.com/l', text_md = 'From before' WHERE id = ?", [made.body.id]);
    await conn.end();
    await runMigrations();
    await runMigrations();
    const n = (await notes()).find((x) => x.id === made.body.id)!;
    assert.deepEqual([n.refKey, n.link, n.refText, n.textMd], ['legacy', 'https://example.com/l', 'From before', '']);
  });

  it('deletes a character together with its note threads', async () => {
    const root = await note({ type: 'comment', textMd: 'root', target: { kind: 'character', id: ids.ana } });
    const reply = await note({ replyTo: root.body.id, textMd: 'reply' });
    await note({ replyTo: reply.body.id, textMd: 'reply to the reply' });
    const gone = await call('DELETE', `/api/characters/${ids.ana}`);
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.equal((await notes()).filter((n) => n.target?.kind === 'character' || n.rootNoteId).length, 0);
    assert.equal((await sources()).find((r) => r.refKey === 'Page')!.uses, 2);
  });
});

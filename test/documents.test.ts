import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, after, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';

const root = mkdtempSync(path.join(tmpdir(), 'documents-'));
process.env.LIBRARY_ROOT = root;

const { buildApp } = await import('../src/server/app.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { withDb } = await import('../src/db/client.js');
const { connect } = await import('../src/db/connection.js');
const { createUser } = await import('../src/auth/accounts.js');
const { buildBundle, importBundle } = await import('../src/server/transfer.js');
const { readProjectRows } = await import('../src/snapshot/save.js');
const { buildSnapshotFiles } = await import('../src/snapshot/build.js');
const { reference, note } = await import('../src/db/schema.js');
const { newUlid } = await import('../src/db/ids.js');
const { eq } = await import('drizzle-orm');
const { documentLinksOf, documentTarget, headingsOf, outlineOf } = await import('../src/shared/documents.js');
const { audioJobsIdle, stopAudioJobs } = await import('../src/audio/jobs.js');
const { closeResizePool } = await import('../src/library/pool.js');

let app: FastifyInstance;
let cookie = '';
let userId = '';
const run = Date.now().toString(36);
const ids: Record<string, string> = {};

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, type?: string) {
  const res = await app.inject({ method, url, payload: payload as object, headers: { cookie, ...(type ? { 'content-type': type } : {}) } });
  return { status: res.statusCode, body: res.json() as any };
}
const upload = (doc: string, name: string, text: string) => call('POST', `/api/documents/${doc}/files?name=${encodeURIComponent(name)}`, Buffer.from(text), 'application/octet-stream');
const tree = async (p = ids.p) => (await call('GET', `/api/projects/${p}/documents`)).body.groups as any[];
const doc = async (id: string) => (await call('GET', `/api/documents/${id}`)).body;
const asset = async (id: string) => (await call('GET', `/api/assets/${id}`)).body;
const save = async (id: string, textMd: string) => call('PATCH', `/api/documents/${id}`, { textMd, revision: (await doc(id)).revision });
const onDisk = (p: string) => existsSync(path.join(root, ids.p!, p));

before(async () => {
  await runMigrations();
  app = buildApp();
  await app.ready();
  const email = `docs.${run}@t.test`;
  await withDb((db) => createUser(db, { email, displayName: 'doc', password: 'Test-password-123!', mustChangePassword: false }));
  const res = await app.inject({ method: 'POST', url: '/api/login', payload: { email, password: 'Test-password-123!' } });
  cookie = String(res.headers['set-cookie']).split(';')[0]!;
  userId = (await call('GET', '/api/me')).body.user.id;
  ids.p = (await call('POST', '/api/projects', { type: 'audiobook', title: `Docs ${run}`, language: 'en-US' })).body.id;
});

after(async () => {
  await app.close();
  await closeResizePool();
  await stopAudioJobs();
  rmSync(root, { recursive: true, force: true });
});

describe('documents', () => {
  it('starts with Research and Ideas, and groups can be added, renamed and moved', async () => {
    let groups = await tree();
    assert.deepEqual(groups.map((g) => g.name), ['Research', 'Ideas']);
    [ids.research, ids.ideas] = groups.map((g) => g.id);
    const made = await call('POST', `/api/projects/${ids.p}/document-groups`, { name: 'Birds' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    ids.birds = made.body.created;
    assert.equal((await call('POST', `/api/projects/${ids.p}/document-groups`, { name: 'research' })).status, 409);
    assert.equal((await call('POST', `/api/projects/${ids.p}/document-groups`, { name: '..' })).status, 400);
    groups = (await call('PATCH', `/api/document-groups/${ids.birds}`, { position: 1 })).body.groups;
    assert.deepEqual(groups.map((g) => g.name), ['Birds', 'Research', 'Ideas']);
  });

  it('saves text only over the revision it was read at', async () => {
    ids.a = (await call('POST', `/api/document-groups/${ids.research}/documents`, { title: 'Blackbird' })).body.created;
    ids.b = (await call('POST', `/api/document-groups/${ids.ideas}/documents`, { title: 'End: one?' })).body.created;
    assert.equal((await doc(ids.a!)).textMd, '');
    assert.equal((await save(ids.a!, 'first')).status, 200);
    const stale = await call('PATCH', `/api/documents/${ids.a}`, { textMd: 'other', revision: 0 });
    assert.equal(stale.status, 409);
    assert.equal((await doc(ids.a!)).textMd, 'first');
  });

  it('stores uploads under Documents/<group> and links a file the library already has', async () => {
    const up = await upload(ids.a!, 'song.txt', 'own');
    assert.equal(up.status, 201, JSON.stringify(up.body));
    assert.equal(up.body.path, 'Documents/Research/song.txt');
    ids.own = up.body.id;
    const shared = await upload(ids.a!, 'shared.txt', 'shared');
    ids.shared = shared.body.id;
    const again = await upload(ids.b!, 'copy.txt', 'shared');
    assert.equal(again.status, 200);
    assert.deepEqual([again.body.id, again.body.existing], [ids.shared, true]);
    await save(ids.a!, `[own](file:${ids.own}) [shared](file:${ids.shared}) [other](doc:${ids.b})`);
    await save(ids.b!, `[shared](file:${ids.shared})`);
    const used = await call('DELETE', `/api/assets/${ids.own}`);
    assert.equal(used.status, 409);
    assert.match(used.body.message, /the document “Blackbird”/);
    assert.equal((await call('DELETE', `/api/projects/${ids.p}/library/folders?path=Documents%2FResearch&recursive=1`)).body.error, 'managed_folder');
  });

  it('moves the files folder with the group, and unshared files with a document', async () => {
    assert.equal((await call('PATCH', `/api/document-groups/${ids.research}`, { name: 'Facts' })).status, 200);
    assert.equal((await asset(ids.own!)).path, 'Documents/Facts/song.txt');
    assert.ok(onDisk('Documents/Facts/song.txt') && !onDisk('Documents/Research'));
    assert.equal((await call('PATCH', `/api/document-groups/${ids.research}`, { name: 'FACTS' })).status, 200);
    assert.equal((await asset(ids.own!)).path, 'Documents/FACTS/song.txt');
    assert.equal((await call('PATCH', `/api/documents/${ids.a}`, { groupId: ids.birds })).status, 200);
    assert.equal((await asset(ids.own!)).path, 'Documents/Birds/song.txt');
    assert.equal((await asset(ids.shared!)).path, 'Documents/FACTS/shared.txt');
    assert.ok(onDisk('Documents/Birds/song.txt'));
  });

  it('lets references point at a document and notes be written on one', async () => {
    const ref = await call('POST', `/api/projects/${ids.p}/notes`, { type: 'reference', documentId: ids.a, heading: 'Song & call', textMd: 'My research' });
    assert.equal(ref.status, 201, JSON.stringify(ref.body));
    assert.deepEqual([ref.body.refDocumentId, ref.body.refKey, ref.body.heading, ref.body.link, ref.body.textMd], [ids.a, 'Birds_Blackbird', 'Song & call', null, 'My research']);
    const again = await call('POST', `/api/projects/${ids.p}/notes`, { type: 'reference', documentId: ids.a });
    assert.equal(again.body.referenceId, ref.body.referenceId); // one source per document
    assert.equal(again.body.heading, null);
    assert.equal((await call('PATCH', `/api/notes/${again.body.id}`, { textMd: 'x' })).body.refKey, 'Birds_Blackbird');
    assert.equal((await call('PATCH', `/api/references/${ref.body.referenceId}`, { textMd: 'x' })).body.error, 'internal_reference');
    await call('DELETE', `/api/notes/${again.body.id}`);
    const on = await call('POST', `/api/projects/${ids.p}/notes`, { type: 'task', textMd: 'Finish it', target: { kind: 'document', id: ids.b } });
    assert.equal(on.body.place.label, 'End: one?');
    await call('POST', `/api/projects/${ids.p}/notes`, { replyTo: on.body.id, textMd: 'soon' });
    ids.ref = ref.body.referenceId;
  });

  it('puts documents in the snapshot with relative links, and carries them through export and import', async () => {
    const files = buildSnapshotFiles((await readProjectRows(ids.p!))!.rows);
    assert.equal(files['Documents/Birds/Blackbird.md'], `[own](song.txt) [shared](../FACTS/shared.txt) [other](../Ideas/End%20one.md)\n`);
    assert.match(files['References.md']!, /## Birds_Blackbird\n\nDocument: \[Blackbird\]\(Documents\/Birds\/Blackbird\.md\)/);
    assert.match(files['References.md']!, /\[§ Song & call\]\(Documents\/Birds\/Blackbird\.md#song--call\)/);
    const json = JSON.parse(files['Project.json']!);
    assert.equal(json.documents.length, 2);
    assert.ok(!('documentsReady' in json.project));

    const bundle: any = await withDb((db) => buildBundle(db, ids.p!));
    assert.ok(!JSON.stringify(bundle).includes(ids.own!));
    const copy = (await importBundle(userId, bundle, `docs copy ${run}`)).id;
    const groups = await tree(copy);
    assert.deepEqual(groups.map((g) => [g.name, g.documents.length]), [['Birds', 1], ['FACTS', 0], ['Ideas', 1]]);
    const a = await doc(groups[0].documents[0].id);
    assert.match(a.textMd, new RegExp(`doc:${groups[2].documents[0].id}\\)`));
    assert.ok(!a.textMd.includes('#') && !a.textMd.includes(ids.own!));
    const copied = (await call('GET', `/api/projects/${copy}/notes`)).body.notes;
    const moved = copied.find((n: any) => n.type === 'reference');
    assert.deepEqual([moved.refDocumentId, moved.refKey, moved.heading], [a.id, 'Birds_Blackbird', 'Song & call']);
    assert.equal(copied.filter((n: any) => n.target?.kind === 'document').length, 1);
    assert.equal((await call('DELETE', `/api/projects/${copy}`, { confirmTitle: `Docs ${run}` })).status, 200);

    delete bundle.documentGroups; // a file from before documents
    bundle.notes = []; bundle.references = [];
    const old = (await importBundle(userId, bundle, `docs old ${run}`)).id;
    assert.deepEqual((await tree(old)).map((g) => g.name), ['Research', 'Ideas']);
  });

  it('splits sources that had a link and a document', async () => {
    const now = new Date();
    const mixed = newUlid(), own = newUlid();
    await withDb(async (db) => {
      await db.insert(reference).values([
        { id: mixed, projectId: ids.p!, refKey: 'mix', link: 'https://example.org/m', documentId: ids.a!, textMd: '', createdAt: now, updatedAt: now },
        { id: own, projectId: ids.p!, refKey: 'old own', link: null, documentId: ids.b!, textMd: 'Described', createdAt: now, updatedAt: now },
      ]);
    });
    const used = await call('POST', `/api/projects/${ids.p}/notes`, { type: 'comment', textMd: 'x' });
    await withDb((db) => db.update(note).set({ type: 'reference', referenceId: own, textMd: '' }).where(eq(note.id, used.body.id)));
    const original = (await doc(ids.a!)).textMd;
    await save(ids.a!, 'See [@old own].');
    await runMigrations();
    const refs = (await call('GET', `/api/projects/${ids.p}/references`)).body.references as any[];
    assert.equal(refs.find((r) => r.id === mixed).documentId, null);
    assert.equal(refs.find((r) => r.id === own).refKey, 'Ideas_End: one?');
    const n = (await call('GET', `/api/projects/${ids.p}/notes`)).body.notes.find((x: any) => x.id === used.body.id);
    assert.equal(n.textMd, 'Described');
    assert.equal((await doc(ids.a!)).textMd, `See [Ideas_End: one?](doc:${ids.b}).`);
    await save(ids.a!, original);
    await call('DELETE', `/api/notes/${used.body.id}`);
    for (const id of [mixed, own]) assert.equal((await call('DELETE', `/api/references/${id}`)).status, 200);
  });

  it('counts citations as uses, follows a new key and keeps a cited source', async () => {
    const made = await call('POST', `/api/projects/${ids.p}/references`, { refKey: 'Smith 20', link: 'https://example.org/magpie' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.deepEqual([made.body.uses, made.body.citedIn], [0, []]);
    assert.equal((await call('POST', `/api/projects/${ids.p}/references`, { refKey: 'smith 20', textMd: 'x' })).status, 409);
    assert.equal((await call('POST', `/api/projects/${ids.p}/references`, { refKey: 'empty' })).status, 400);
    const text = 'Fact [@smith 20][@bb] and `[@Smith 20]`\n\n```\n[@Smith 20]\n```\n';
    const original = (await doc(ids.a!)).textMd;
    await save(ids.a!, text);
    const get = async () => ((await call('GET', `/api/projects/${ids.p}/references`)).body.references as any[]).find((r) => r.id === made.body.id);
    assert.deepEqual((await get()).citedIn, [ids.a]);
    const refused = await call('DELETE', `/api/references/${made.body.id}`);
    assert.match(refused.body.message, /Cited in the document “Blackbird”/);
    assert.equal((await call('PATCH', `/api/references/${made.body.id}`, { refKey: 'a|b' })).status, 400);
    const before = (await doc(ids.a!)).revision;
    assert.equal((await call('PATCH', `/api/references/${made.body.id}`, { refKey: 'Smith21' })).status, 200);
    const after = await doc(ids.a!);
    assert.equal(after.textMd, text.replace('[@smith 20]', '[@Smith21]'));
    assert.equal(after.revision, before + 1);
    assert.match(buildSnapshotFiles((await readProjectRows(ids.p!))!.rows)['References.md']!, /Cited in: \[Blackbird\]/);
    await save(ids.a!, original); // no citation any more
    assert.equal((await call('DELETE', `/api/references/${made.body.id}`)).status, 200);
  });

  it('deletes: asks for a group with documents, keeps files unless chosen, keeps references', async () => {
    const full = await call('DELETE', `/api/document-groups/${ids.birds}`);
    assert.equal(full.body.error, 'not_empty');
    const gone = await call('DELETE', `/api/documents/${ids.b}`);
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.equal((await asset(ids.shared!)).id, ids.shared);
    const group = await call('DELETE', `/api/document-groups/${ids.birds}?contents=1&files=1`);
    assert.equal(group.body.removedFiles, 1); // own; the shared file is not in this group's folder
    assert.ok(!onDisk('Documents/Birds'));
    const notes = (await call('GET', `/api/projects/${ids.p}/notes`)).body.notes;
    assert.equal(notes.length, 1);
    assert.deepEqual([notes[0].refDocumentId, notes[0].heading, notes[0].refKey], [null, null, 'Birds_Blackbird']);
    assert.match(notes[0].refText, /was deleted/);
  });

  it('reads headings and links to headings, and splits sources of the earlier kind', async () => {
    assert.deepEqual(headingsOf('# One\n## *Two* ##\n#### four\n```\n# code\n```\n### <span style="color:red">Red</span> [site](https://x.y)\n# one'), ['One', 'Two', 'Red site']);
    const target = documentTarget(ids.a!, 'Song (a) & call');
    assert.deepEqual(documentLinksOf(`[x](${target}) \`[y](doc:${ids.b})\``), [{ documentId: ids.a, heading: 'Song (a) & call' }]);
  });

  it('outlines a document: every H1 to H3 in order, repeated ones too, none from code', () => {
    const text = ['# Birds', 'text', '## **Songs** [@Smith20]', '```', '# not a heading', '```', '### Night', '#### too deep', '## Songs', '#'].join('\n');
    assert.deepEqual(outlineOf(text), [{ level: 1, text: 'Birds' }, { level: 2, text: 'Songs' }, { level: 3, text: 'Night' }, { level: 2, text: 'Songs' }]);
  });

  it('does not bring removed default groups back', async () => {
    for (const g of await tree()) await call('DELETE', `/api/document-groups/${g.id}?contents=1`);
    await runMigrations();
    assert.deepEqual(await tree(), []);
    const conn = await connect();
    await conn.query('UPDATE project SET documents_ready = 0 WHERE id = ?', [ids.p]);
    await conn.end();
    await runMigrations(); // a project made by the earlier version
    assert.equal((await tree()).length, 2);
    await audioJobsIdle();
  });
});

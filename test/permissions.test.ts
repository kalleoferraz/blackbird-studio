import { test } from 'node:test';
import assert from 'node:assert/strict';
import { can, permissionsOf, strongest, ROLES } from '../src/shared/permissions.js';

test('the author can do everything; the editor all but delete, restore and members', () => {
  for (const p of permissionsOf('author')) assert.ok(can('author', p));
  for (const p of ['project.delete', 'project.restore', 'members.manage'] as const) {
    assert.ok(can('author', p));
    assert.ok(!can('editor', p), p);
  }
  assert.ok(can('editor', 'script.edit') && can('editor', 'take.add') && can('editor', 'ai.generate'));
});

test('a translator changes text, not structure or takes', () => {
  assert.ok(can('translator', 'script.translate'));
  for (const p of ['script.edit', 'take.add', 'take.edit', 'characters.edit', 'ai.generate', 'library.manage', 'documents.edit'] as const) assert.ok(!can('translator', p), p);
});

test('a voice actor takes takes and may not edit the script, characters or the library', () => {
  assert.ok(can('voice_actor', 'take.add') && can('voice_actor', 'take.edit') && can('voice_actor', 'characters.picture'));
  for (const p of ['script.edit', 'script.translate', 'characters.edit', 'ai.generate', 'library.manage', 'members.view'] as const) assert.ok(!can('voice_actor', p), p);
});

test('a reader only views', () => {
  assert.deepEqual([...permissionsOf('reader')], ['project.view']);
});

test('the strongest role of a set', () => {
  assert.equal(strongest(['reader', 'translator', 'editor']), 'editor');
  assert.ok(ROLES.includes('voice_actor'));
});

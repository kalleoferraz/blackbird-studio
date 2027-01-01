import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstNames } from '../src/shared/first-names.ts';

test('assistants are called by the shortest name that tells them apart', () => {
  assert.deepEqual(firstNames(['Solange Chateau', 'Moss', 'Luana Chantelle']), ['Solange', 'Moss', 'Luana']);
  assert.deepEqual(firstNames(['Solange Chateau', 'Solange Xavier', 'Fulano Detal', 'Fulano Detal (2)']), ['Solange C.', 'Solange X.', 'Fulano', 'Fulano (2)']);
  assert.deepEqual(firstNames(['Solange Chateau', 'Solange Chateau (2)', 'solange Xavier']), ['Solange C.', 'Solange C. (2)', 'solange X.']);
  assert.deepEqual(firstNames(['Ana Costa', 'Ana Maria Campos', 'Ana']), ['Ana Costa', 'Ana Maria Campos', 'Ana']);
  assert.deepEqual(firstNames(['  Quill  (3) ', '(2)']), ['Quill (3)', ' (2)'.trim()]);
});

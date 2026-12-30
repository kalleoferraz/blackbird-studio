import assert from 'node:assert/strict';
import { test } from 'node:test';
import { landing } from '../web/src/landing.ts';

test('where a dragged row lands', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.equal(landing(ids, 'a', 'c', 'after'), 3);
  assert.equal(landing(ids, 'a', 'c', 'before'), 2);
  assert.equal(landing(ids, 'd', 'a', 'before'), 1);
  assert.equal(landing(ids, 'a', 'd', 'after'), 4);
  assert.equal(landing(ids, 'x', 'd', 'after'), 5); // from another list
  assert.equal(landing(ids, 'x', 'a', 'before'), 1);
  assert.equal(landing(ids, 'b', 'a', 'after'), null); // where it already is
  assert.equal(landing(ids, 'b', 'c', 'before'), null);
  assert.equal(landing(ids, 'b', 'b', 'after'), null);
  assert.equal(landing(ids, 'a', 'x', 'after'), null);
});

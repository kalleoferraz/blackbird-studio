import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_STEPS, added, moved, stepsFor, without, type Entry, type History } from '../web/src/undo/history.ts';

const e = (id: string, key: string, at: number, group?: string): Entry => ({ steps: [id], text: `${key} ${id}`, where: '', key, segmentId: null, cueId: null, at, ...(group ? { group } : {}) });
const of = (...list: Entry[]) => list.reduce<History>(added, { undo: [], redo: [] });

test('the same change to the same item within 20 s is one step; another change, item or a longer pause is not', () => {
  assert.deepEqual(of(e('a', 'level:1', 0), e('b', 'level:1', 19_000), e('c', 'level:1', 38_000)).undo.map((x) => x.steps), [['a', 'b', 'c']]);
  assert.equal(of(e('a', 'level:1', 0), e('b', 'level:1', 21_000)).undo.length, 2);
  assert.equal(of(e('a', 'level:1', 0), e('b', 'level:2', 1000)).undo.length, 2);
  assert.equal(of(e('a', 'level:1', 0), e('b', 'text:1', 1000), e('c', 'level:1', 2000)).undo.length, 3);
});
test('a group is one step under the name of its first', () => {
  const h = of(e('a', 'remove:1', 0, 'g'), e('b', 'remove:2', 60_000, 'g'), e('c', 'remove:3', 60_001));
  assert.deepEqual(h.undo.map((x) => x.steps), [['a', 'b'], ['c']]);
});
test('ten steps are kept, and a new one empties the redo list', () => {
  const h = of(...Array.from({ length: 13 }, (_, i) => e(String(i), `k${i}`, i)));
  assert.equal(h.undo.length, MAX_STEPS); assert.deepEqual(h.undo[0]!.steps, ['3']);
  const back = moved(h, 'undo', 2);
  assert.equal(back.redo.length, 2);
  assert.equal(added(back, e('n', 'k', 99)).redo.length, 0);
});
test('several steps go back newest first and return oldest first', () => {
  const h = of(e('a', 'x', 0), e('a2', 'x', 1), e('b', 'y', 2), e('c', 'z', 3));
  assert.deepEqual(stepsFor(h, 'undo', 3), ['c', 'b', 'a2', 'a']);
  const back = moved(h, 'undo', 3);
  assert.deepEqual(stepsFor(back, 'redo', 3), ['a', 'a2', 'b', 'c']);
  assert.deepEqual(moved(back, 'redo', 3).undo.map((x) => x.steps), h.undo.map((x) => x.steps));
  assert.deepEqual(added(back, e('d', 'x', 5)).undo.map((x) => x.steps), [['d']]);
  assert.equal(without(h, 'a2').undo.length, 2);
});

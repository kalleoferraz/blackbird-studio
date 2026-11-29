import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate, applyAddress, arrange, canAddScript, closeTabs, neighbourId, readViews, scriptTab, switchStep, type Views } from '../web/src/tabs.ts';

const one: Views = { tabs: [{ id: 'a', kind: 'script', segmentId: 's1' }], active: 'a', lastScript: 'a' };

test('a document gets one view; a segment goes to the script view in use', () => {
  const doc = applyAddress(one, undefined, 'd1');
  assert.equal(doc.tabs.length, 2);
  assert.equal(doc.lastScript, 'a');
  assert.equal(applyAddress(doc, undefined, 'd1'), doc);
  const back = applyAddress(doc, 's2');
  assert.equal(back.active, 'a');
  assert.equal(scriptTab(back).segmentId, 's2');
  assert.equal(back.tabs.length, 2);
  assert.equal(applyAddress(back), back);
});

test('closing keeps one script view and moves to a neighbour', () => {
  assert.deepEqual(closeTabs(one, ['a']), one);
  const three: Views = { tabs: [...one.tabs, { id: 'd', kind: 'doc', docId: 'd1' }, { id: 'b', kind: 'script', segmentId: 's2' }], active: 'a', lastScript: 'a' };
  const closed = closeTabs(three, ['a']);
  assert.equal(closed.active, 'd');
  assert.equal(closed.lastScript, 'b');
  assert.equal(closeTabs(activate(three, 'b'), ['b']).active, 'd');
});

test('the shortcut goes round the views', () => {
  const two = applyAddress(one, undefined, 'd1');
  assert.equal(neighbourId(two, 1), 'a');
  assert.equal(neighbourId(two, -1), 'a');
  const key = { code: 'Tab', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false };
  assert.equal(switchStep(key, true), 1);
  assert.equal(switchStep({ ...key, shiftKey: true }, true), -1);
  assert.equal(switchStep(key, false), 0);
  assert.equal(switchStep({ ...key, code: 'KeyQ' }, false), 1);
  assert.equal(switchStep({ ...key, ctrlKey: true }, true), 0);
});

test('unusable saved views give one script view', () => {
  for (const raw of [null, 'x', '{}', JSON.stringify({ tabs: [{ id: 'd', kind: 'doc', docId: 'd1' }] })]) assert.equal(readViews(raw).tabs.length, 1);
  const kept = readViews(JSON.stringify({ ...one, active: 'gone', pos: { a: { segmentId: 's1', scene: 0, ms: 5 }, z: 1 }, scroll: { a: 10 } }));
  assert.equal(kept.active, 'a');
  assert.deepEqual(Object.keys(kept.pos), ['a']);
});

test('there are at most two views of the script', () => {
  assert.equal(canAddScript(one), true);
  const tabs: Views['tabs'] = [{ id: 'a', kind: 'script' }, { id: 'b', kind: 'script' }, { id: 'd', kind: 'doc', docId: 'd1' }, { id: 'c', kind: 'script' }];
  assert.equal(canAddScript({ tabs: tabs.slice(0, 3), active: 'a', lastScript: 'a' }), false);
  const read = readViews(JSON.stringify({ tabs, active: 'c', lastScript: 'c' }));
  assert.deepEqual(read.tabs.map((t) => t.id), ['a', 'd', 'c']);
  assert.equal(read.active, 'c');
});

test('documents stand between the two script views', () => {
  const ids = (v: Views) => v.tabs.map((t) => (t.kind === 'doc' ? t.docId : t.id));
  const two: Views = { tabs: [...one.tabs, { id: 'b', kind: 'script', segmentId: 's2' }], active: 'b', lastScript: 'b' };
  const opened = applyAddress(applyAddress(two, undefined, 'd1'), undefined, 'd2');
  assert.deepEqual(ids(opened), ['a', 'd1', 'd2', 'b']);
  // The script view left alone stands at the left, so that a new one comes at the right.
  assert.deepEqual(ids(closeTabs(opened, ['a'])), ['b', 'd1', 'd2']);
  const d: Views['tabs'][number] = { id: 'd', kind: 'doc', docId: 'd1' };
  assert.deepEqual(arrange([d, ...two.tabs]).map((t) => t.id), ['a', 'd', 'b']);
});

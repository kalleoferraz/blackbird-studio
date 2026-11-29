import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate, addScript, applyAddress, canAddScript, canMove, canSplitFrom, closeTabs, groupsOf, joinGroups, moveTab, neighbourId, readViews, scriptTab, shownIn, splitFrom, switchStep, type Views } from '../web/src/tabs.ts';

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

const ids = (v: Views) => groupsOf(v).map((g) => g.map((t) => (t.kind === 'doc' ? t.docId : t.id)).join(' '));
const doc = (id: string) => (v: Views) => v.tabs.find((t) => t.kind === 'doc' && t.docId === id)!.id;
// a, d1, d2, b
const full = () => applyAddress(applyAddress(addScript(one, { id: 'b', kind: 'script', segmentId: 's2' }), undefined, 'd1'), undefined, 'd2');
const start = () => { let v = activate(full(), 'a'); v = moveTab(v, doc('d1')(v), 0, 'b'); v = moveTab(v, doc('d2')(v), 0, 'b'); return activate(v, 'a'); };

test('the second view comes at the end; documents stay together', () => {
  assert.deepEqual(ids(addScript(one, { id: 'b', kind: 'script' })), ['a b']);
  assert.deepEqual(ids(applyAddress(applyAddress(addScript(one, { id: 'b', kind: 'script' }), 's1'), undefined, 'd1')), ['a d1 b']);
  assert.deepEqual(ids(applyAddress(applyAddress(one, undefined, 'd1'), undefined, 'd2')), ['a d1 d2']);
  assert.deepEqual(ids(start()), ['a d1 d2 b']);
});

test('a split takes a view and those after it; a front view stays alone', () => {
  const v = start();
  assert.deepEqual(ids(splitFrom(v, doc('d2')(v))), ['a d1', 'd2 b']);
  assert.deepEqual(ids(splitFrom(v, 'a')), ['a', 'd1 d2 b']);
  assert.deepEqual(ids(splitFrom(v, 'b')), ['a d1 d2', 'b']);
  const front = moveTab(v, doc('d1')(v), 0, 'a');
  // the others would hold both script views: the second joins the view split off
  assert.deepEqual(ids(splitFrom(front, doc('d1')(front))), ['d1 b', 'a d2']);
  const side = moveTab(v, 'b', 0, doc('d1')(v));
  assert.deepEqual(ids(splitFrom(side, doc('d1')(side))), ['a', 'd1 d2 b']);
  assert.equal(splitFrom(v, doc('d2')(v)).active, doc('d2')(v));
});

test('there are at most three groups, and a group of one is not split', () => {
  const two = splitFrom(start(), 'a');
  assert.equal(canSplitFrom(two, 'a'), false);
  const three = splitFrom(two, 'b');
  assert.deepEqual(ids(three), ['a', 'd1 d2', 'b']);
  assert.equal(canSplitFrom(three, doc('d2')(three)), false);
  assert.deepEqual(ids(joinGroups(three)), ['a d1 d2 b']);
});

test('views move between groups, but a split group takes one script view', () => {
  const two = splitFrom(start(), 'b');
  assert.equal(canMove(two, 'b', 0), false);
  assert.equal(moveTab(two, 'b', 0, null), two);
  assert.deepEqual(ids(moveTab(two, 'a', 0, null)), ['d1 d2 a', 'b']);
  const moved = moveTab(two, doc('d1')(two), 1, null);
  assert.deepEqual(ids(moved), ['a d2', 'b d1']);
  assert.equal(shownIn(moved, groupsOf(moved)[1]!), doc('d1')(moved));
  // the script views change sides, and the group left empty goes away
  const left = moveTab(two, 'a', 1, 'b');
  assert.equal(left, two);
  assert.deepEqual(ids(closeTabs(two, ['b'])), ['a d1 d2']);
  assert.deepEqual(ids(moveTab(start(), 'b', 0, 'a')), ['b a d1 d2']);
});

test('while split, a new document keeps off the script in use and a new view off the other script', () => {
  const two = splitFrom(addScript(applyAddress(one, undefined, 'd1'), { id: 'b', kind: 'script' }), 'a');
  assert.deepEqual(ids(closeTabs(two, ['b'])), ['a', 'd1']);
  const bare = activate(splitFrom(addScript(one, { id: 'b', kind: 'script' }), 'b'), 'a');
  assert.deepEqual(ids(applyAddress(bare, undefined, 'd1')), ['a', 'b d1']);
  const added = addScript(closeTabs(two, ['b']), { id: 'c', kind: 'script' });
  assert.deepEqual(ids(added), ['a', 'd1 c']);
});

test('each group shows the view used last in it, also after a reload', () => {
  let v = splitFrom(start(), 'b');
  v = activate(activate(v, doc('d2')(v)), 'b');
  const read = readViews(JSON.stringify(v));
  assert.deepEqual(ids(read), ids(v));
  assert.equal(shownIn(read, groupsOf(read)[0]!), doc('d2')(v));
});

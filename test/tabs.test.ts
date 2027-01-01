import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate, addScript, applyAddress, canAddScript, canMove, cutsIn, closeTabs, fitTabs, groupsOf, joinGroups, moveDivider, moveTab, neighbourId, onlyAction, readViews, scriptTab, shownIn, splitAt, type Views } from '../web/src/tabs.ts';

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

test('Tab goes round the views', () => {
  const two = applyAddress(one, undefined, 'd1');
  assert.equal(neighbourId(two, 1), 'a');
  assert.equal(neighbourId(two, -1), 'a');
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

const named = (v: Views, name: string) => v.tabs.find((t) => (t.kind === 'doc' ? t.docId : t.id) === name)!.id;
const cut = (v: Views, name: string) => splitAt(v, named(v, name));
const cuts = (v: Views, group = 0) => cutsIn(v, group).map((id) => { const t = v.tabs.find((x) => x.id === id)!; return t.kind === 'doc' ? t.docId : t.id; });

test('a split takes a view and those after it, and falls between the script views', () => {
  const v = start(); // a d1 d2 b
  assert.deepEqual(cuts(v), ['d1', 'd2', 'b']);
  assert.deepEqual(ids(cut(v, 'd1')), ['a', 'd1 d2 b']);
  assert.deepEqual(ids(cut(v, 'd2')), ['a d1', 'd2 b']);
  assert.deepEqual(ids(cut(v, 'b')), ['a d1 d2', 'b']);
  assert.equal(cut(v, 'd2').active, v.active);
  const side = moveTab(v, named(v, 'b'), 0, named(v, 'd1')); // a b d1 d2
  assert.deepEqual(cuts(side), ['b']);
  assert.equal(cut(side, 'd2'), side);
  const inner = moveTab(side, named(side, 'd2'), 0, named(side, 'a')); // d2 a b d1
  assert.deepEqual(cuts(inner), ['b']);
});

test('there are at most three groups', () => {
  const two = cut(start(), 'd1');
  assert.deepEqual(cuts(two, 0), []);
  assert.deepEqual(cuts(two, 1), ['d2', 'b']);
  const three = cut(two, 'b');
  assert.deepEqual(ids(three), ['a', 'd1 d2', 'b']);
  assert.deepEqual(cuts(three, 1), []);
  assert.deepEqual(ids(joinGroups(three)), ['a d1 d2 b']);
});

test('views move between groups, but a split group takes one script view', () => {
  const two = cut(start(), 'b');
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
  const three = addScript(applyAddress(one, undefined, 'd1'), { id: 'b', kind: 'script' }); // a d1 b
  const two = activate(cut(three, 'd1'), 'a');
  assert.deepEqual(ids(two), ['a', 'd1 b']);
  assert.deepEqual(ids(closeTabs(two, ['b'])), ['a', 'd1']);
  const pair = addScript(one, { id: 'b', kind: 'script' });
  const bare = activate(cut(pair, 'b'), 'a');
  assert.deepEqual(ids(applyAddress(bare, undefined, 'd1')), ['a', 'b d1']);
  const added = addScript(closeTabs(two, ['b']), { id: 'c', kind: 'script' });
  assert.deepEqual(ids(added), ['a', 'd1 c']);
});

test('each group shows the view used last in it, also after a reload', () => {
  let v = cut(start(), 'b');
  v = activate(activate(v, doc('d2')(v)), 'b');
  const read = readViews(JSON.stringify(v));
  assert.deepEqual(ids(read), ids(v));
  assert.equal(shownIn(read, groupsOf(read)[0]!), doc('d2')(v));
});

test('the split button acts at once when there is only one thing to do', () => {
  const pair = applyAddress(one, undefined, 'd1'); // a d1
  const only = (v: Views, room = 3) => { const x = onlyAction(v, room); return x && x !== 'join' ? ids(splitAt(v, x.split)).join(' | ') : x; };
  assert.equal(only(one), null);
  assert.equal(only(pair, 2), 'a | d1');
  assert.equal(only(pair, 1), null);
  assert.equal(only(addScript(one, { id: 'b', kind: 'script' })), 'a | b');
  const v = start(); // a d1 d2 b
  assert.equal(only(v), null); // three places between the script views
  const side = moveTab(v, named(v, 'b'), 0, named(v, 'd1'));
  assert.equal(only(side), 'a | b d1 d2');
  const two = cut(pair, 'd1');
  assert.equal(only(two), 'join');
  assert.equal(only(two, 1), null); // groups that cannot be shown
  const larger = cut(v, 'b'); // a d1 d2 | b
  assert.equal(only(larger), null);
  assert.equal(only(larger, 2), 'join'); // no room for a third group
  assert.equal(only(cut(cut(v, 'd1'), 'b')), 'join'); // three groups, whatever they hold
});

test('tabs take no more than they show, and script views leave room to documents', () => {
  const script = [100, 200, 400];
  // Room for all: the script view takes its longest path, nothing is stretched.
  assert.deepEqual(fitTabs([script, [150]], 1000, 80), [400, 150]);
  // Less room: a shorter path, and the document keeps its whole title.
  assert.deepEqual(fitTabs([script, [250]], 500, 80), [200, 250]);
  assert.deepEqual(fitTabs([script, [250]], 400, 80), [100, 250]);
  // Not even the shortest contents fit: short tabs stay whole, the long ones share what is left.
  assert.deepEqual(fitTabs([[100], [300], [300]], 500, 80), [100, 200, 200]);
  // Never under the least width.
  assert.deepEqual(fitTabs([[40], [300], [300]], 200, 80), [80, 80, 80]);
  // Two script views grow in turn.
  assert.deepEqual(fitTabs([script, script], 450, 80), [200, 200]);
});

test('a divider moves width between the two columns beside it, down to the least width', () => {
  assert.deepEqual(moveDivider([500, 500], 1, 100, 320), [600, 400]);
  assert.deepEqual(moveDivider([500, 500], 1, -400, 320), [320, 680]);
  assert.deepEqual(moveDivider([400, 400, 400], 2, 300, 320), [400, 480, 320]);
  assert.deepEqual(moveDivider([300, 500], 1, -50, 320), [300, 500]);
  assert.deepEqual(moveDivider([300, 500], 1, 50, 320), [350, 450]);
});

test('the lock of two linked views is kept until one of them is closed', () => {
  const two: Views = { ...addScript(applyAddress(one, undefined, 'd1'), { id: 'b', kind: 'script', segmentId: 's2' }), locked: true };
  const doc = two.tabs.find((t) => t.kind === 'doc')!.id;
  assert.equal(closeTabs(two, [doc]).locked, true);
  assert.equal(closeTabs(two, ['b']).locked, undefined);
  assert.equal(readViews(JSON.stringify({ ...two, pos: {}, scroll: {} })).locked, true);
});

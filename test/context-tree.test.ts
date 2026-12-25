import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { choiceTokens, markOf, marksOf, toggle, type Choice, type TreeNode } from '../src/shared/contextTree.js';

const sc = (id: string): TreeNode => ({ id, name: id, tokens: 10 });
const tree: TreeNode[] = [
  { id: 'c1', name: '1', tokens: 30, segments: [{ id: 's1', name: '1.1', tokens: 20, scenes: [sc('a'), sc('b')] }, { id: 's2', name: '1.2', tokens: 10, scenes: [sc('c')] }] },
  { id: 'c2', name: '2', tokens: 10, segments: [{ id: 's3', name: '2.1', tokens: 10, scenes: [sc('d')] }] },
];
const none: Choice = { script: false, parts: [], documents: [] };
const ids = (c: Choice) => c.parts.map((p) => p.id);

describe('choosing what an assistant reads', () => {
  it('chooses and lets go of a part', () => {
    const a = toggle(tree, none, 's1');
    assert.deepEqual(a.parts, [{ kind: 'segment', id: 's1' }]);
    assert.deepEqual(ids(toggle(tree, a, 's1')), []);
    assert.equal(markOf(tree[0]!, new Set(ids(a))), 'some');
    assert.equal(choiceTokens(tree, [], a), 20);
  });
  it('takes one scene out of a chosen chapter, and puts it back', () => {
    const all = toggle(tree, none, 'c1'), less = toggle(tree, all, 'a');
    assert.deepEqual(less.parts, [{ kind: 'scene', id: 'b' }, { kind: 'segment', id: 's2' }]);
    assert.deepEqual(ids(toggle(tree, less, 'a')), ['c1']);
  });
  it('lets go of a part of the whole script, and of everything in a part', () => {
    const c = toggle(tree, { ...none, script: true }, 's3');
    assert.deepEqual([c.script, ids(c)], [false, ['c1']]);
    assert.deepEqual(ids(toggle(tree, { ...none, parts: [{ kind: 'scene', id: 'a' }] }, 'c1')), ['c1']);
  });
  it('marks everything in a chosen part, down to the last scene', () => {
    const marks = (c: Choice) => Object.fromEntries(marksOf(tree, c));
    assert.deepEqual(marks(toggle(tree, none, 'c1')), { c1: 'all', s1: 'all', a: 'all', b: 'all', s2: 'all', c: 'all', c2: 'none', s3: 'none', d: 'none' });
    const last = toggle(tree, toggle(tree, none, 'a'), 'b'); // the last scene completes its segment
    assert.deepEqual([marks(last).s1, marks(last).a, marks(last).b, marks(last).c1], ['all', 'all', 'all', 'some']);
    const off = marks(toggle(tree, toggle(tree, none, 'c1'), 's1'));
    assert.deepEqual([off.c1, off.s1, off.a, off.s2, off.c], ['some', 'none', 'none', 'all', 'all']);
  });
  it('counts the whole script and the documents', () => {
    assert.equal(choiceTokens(tree, [{ id: 'x', tokens: 5 }, { id: 'y', tokens: 7 }], { script: true, parts: [], documents: ['y'] }), 47);
  });
});

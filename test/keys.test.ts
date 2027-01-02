import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cueActOf, cueAt, cueBeside, gridMove, nextSection, sectionStep, treeMove, type Section, type TreeRow } from '../web/src/keys/moves.ts';

test('the parts follow each other around the ends, without those not there', () => {
  const there = (s: Section) => s !== 'flagged' && s !== 'timeline';
  const seen: Section[] = [];
  for (let s: Section = 'index', i = 0; i < 9; i++) { seen.push(s); s = nextSection(s, 1, there); }
  assert.deepEqual(seen, ['index', 'documents', 'script', 'assistants', 'characters', 'library', 'notes', 'menu', 'index']);
  assert.equal(nextSection('index', -1, there), 'menu');
  assert.equal(nextSection('library', -1, there), 'characters');
  assert.equal(nextSection('flagged', 1, there), 'library'); // from a part that has just gone
});

test('Ctrl+Tab everywhere, Option+Tab on a Mac and Alt+Q elsewhere', () => {
  const key = { code: 'Tab', altKey: false, ctrlKey: true, metaKey: false, shiftKey: false };
  assert.equal(sectionStep(key, true), 1);
  assert.equal(sectionStep({ ...key, shiftKey: true }, false), -1);
  const alt = { ...key, ctrlKey: false, altKey: true };
  assert.equal(sectionStep(alt, true), 1);
  assert.equal(sectionStep(alt, false), 0);
  assert.equal(sectionStep({ ...alt, code: 'KeyQ', shiftKey: true }, false), -1);
  assert.equal(sectionStep({ ...alt, code: 'KeyQ' }, true), 0);
  assert.equal(sectionStep({ ...key, code: 'KeyQ' }, false), 0);
  assert.equal(sectionStep({ ...key, altKey: true }, true), 0);
  assert.equal(sectionStep({ ...key, ctrlKey: false }, true), 0);
});

test('a tree: Up and Down go through the rows as shown, Right opens and enters, Left closes and leaves', () => {
  const rows: TreeRow[] = [
    { level: 0, open: true }, { level: 1, open: true }, { level: 2, open: null }, { level: 1, open: false }, { level: 0, open: false },
  ];
  assert.equal(treeMove(rows, 0, 'ArrowDown'), 1); // an open parent: its first child
  assert.equal(treeMove(rows, 1, 'ArrowUp'), 0); // the first child: its parent
  assert.equal(treeMove(rows, 2, 'ArrowDown'), 3); // the last child: its parent's next sibling
  assert.equal(treeMove(rows, 3, 'ArrowUp'), 2); // the sibling above is open: its last child
  assert.equal(treeMove(rows, 3, 'ArrowDown'), 4);
  assert.equal(treeMove(rows, 0, 'ArrowUp'), null);
  assert.equal(treeMove(rows, 4, 'ArrowDown'), null);
  const shut: TreeRow[] = [{ level: 0, open: true }, { level: 1, open: false }, { level: 1, open: null }];
  assert.equal(treeMove(shut, 1, 'ArrowDown'), 2); // a closed parent: its next sibling
  assert.equal(treeMove(rows, 0, 'ArrowRight'), 1);
  assert.equal(treeMove(rows, 3, 'ArrowRight'), 'toggle');
  assert.equal(treeMove(rows, 2, 'ArrowRight'), null);
  assert.equal(treeMove(rows, 1, 'ArrowLeft'), 'toggle');
  assert.equal(treeMove(rows, 2, 'ArrowLeft'), 1);
  assert.equal(treeMove(rows, 3, 'ArrowLeft'), 0);
  assert.equal(treeMove(rows, 4, 'ArrowLeft'), null);
  assert.equal(treeMove([{ level: 0, open: true }], 0, 'ArrowRight'), null);
});

test('a grid filled in a zig-zag', () => {
  // 0 1 2
  // 5 4 3
  // 6 7
  const places = [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1], [0, 2], [1, 2]].map(([x, y]) => ({ x: x! * 110, y: y! * 150 }));
  assert.equal(gridMove(places, 0, 'ArrowLeft'), null);
  assert.equal(gridMove(places, 2, 'ArrowRight'), null);
  assert.equal(gridMove(places, 2, 'ArrowDown'), 3);
  assert.equal(gridMove(places, 3, 'ArrowLeft'), 4);
  assert.equal(gridMove(places, 5, 'ArrowRight'), 4);
  assert.equal(gridMove(places, 0, 'ArrowDown'), 5);
  assert.equal(gridMove(places, 3, 'ArrowDown'), 7); // the last row is shorter
  assert.equal(gridMove(places, 6, 'ArrowDown'), null);
  assert.equal(gridMove(places, 7, 'ArrowUp'), 4);
  assert.equal(gridMove(places, 1, 'ArrowUp'), null);
});

test('the cues of a lane around the playhead', () => {
  const cues = [{ id: 'b', laneId: 'l', startMs: 5000, lengthMs: 1000 }, { id: 'a', laneId: 'l', startMs: 1000, lengthMs: 1000 }, { id: 'x', laneId: 'm', startMs: 2500, lengthMs: 1000 }];
  assert.equal(cueAt(cues, 'l', 1500)?.id, 'a');
  assert.equal(cueAt(cues, 'l', 2000), undefined);
  assert.equal(cueBeside(cues, 'l', 3000, 1)?.id, 'b');
  assert.equal(cueBeside(cues, 'l', 3000, -1)?.id, 'a');
  assert.equal(cueBeside(cues, 'l', 5000, 1), undefined);
  assert.equal(cueBeside(cues, 'l', 5000, -1)?.id, 'a');
  assert.equal(cueBeside(cues, 'l', 1000, -1), undefined);
});

test('the keys on the cue under the playhead', () => {
  const act = (key: string, held: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', true>> = {}) => cueActOf({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...held });
  assert.equal(act('Enter'), 'edit');
  assert.equal(act('n'), 'below');
  assert.equal(act('N', { shiftKey: true }), 'above');
  assert.equal(act('N'), 'below'); // Caps Lock
  assert.equal(act('T', { shiftKey: true }), 'takeBack');
  assert.equal(act('ArrowUp', { altKey: true }), 'up');
  assert.equal(act('ArrowUp'), null);
  assert.equal(act('ArrowUp', { ctrlKey: true, altKey: true }), null);
  for (const [k, what] of [['r', 'record'], ['m', 'mute']] as const) { assert.equal(act(k), what); assert.equal(act(k, { ctrlKey: true }), what); assert.equal(act(k, { metaKey: true }), null); assert.equal(act(k, { shiftKey: true }), null); }
  for (const k of ['n', 't', 'g', 'Enter']) assert.equal(act(k, { ctrlKey: true }), null); // the browser's, and saving a text
  assert.equal(act('g'), 'generate');
});

test('the keys that move and trim the selected cue on the timeline', async () => {
  const { editOf, roomFor } = await import('../web/src/keys/moves.ts');
  const key = (key: string, code: string, shiftKey = false) => editOf({ key, code, shiftKey });
  assert.deepEqual([key(',', 'Comma'), key('.', 'Period'), key('<', 'Comma', true), key(':', 'Period', true)], [-100, 100, -1000, 1000]);
  assert.deepEqual([key('i', 'KeyI'), key('O', 'KeyO'), key('I', 'KeyI', true), key('x', 'KeyX')], ['start', 'end', null, null]);
  const c = (id: string, laneId: string, startMs: number, lengthMs: number) => ({ id, laneId, startMs, lengthMs });
  const cues = [c('a', 'l', 500, 1000), c('b', 'l', 2000, 1000), c('c', 'l', 3300, 1000), c('d', 'm', 1000, 500)];
  assert.deepEqual(roomFor(cues, new Set(['b']), 10_000), { lo: -500, hi: 300 });
  assert.deepEqual(roomFor(cues, new Set(['a', 'b']), 10_000), { lo: -500, hi: 300 });
  assert.deepEqual(roomFor(cues, new Set(['c', 'd']), 10_000), { lo: -300, hi: 5700 });
});

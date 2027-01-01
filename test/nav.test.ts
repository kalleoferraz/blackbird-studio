import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, arrive, clampPos, libraryPathCandidates, nextMove, prevMove, scriptPathCandidates, where, type NavSegment, type Pos } from '../web/src/nav.ts';
import { PlaybackStore } from '../web/src/playback.ts';
import { pairedPos } from '../web/src/linkedViews.tsx';

// Two scenes: 4 s + 6 s of cues (a, b, then c), and a second segment, and a third.
const A: NavSegment = { id: 'A', scenes: [
  { id: 's1', startMs: 0, lengthMs: 10000, cues: [{ id: 'a', startMs: 0, lengthMs: 4000 }, { id: 'b', startMs: 4000, lengthMs: 6000 }] },
  { id: 's2', startMs: 10000, lengthMs: 5000, cues: [{ id: 'c', startMs: 0, lengthMs: 5000 }] },
] };
const B: NavSegment = { id: 'B', scenes: [{ id: 's3', startMs: 0, lengthMs: 2000, cues: [{ id: 'd', startMs: 0, lengthMs: 2000 }] }, { id: 's4', startMs: 2000, lengthMs: 0, cues: [] }] };
const order = ['A', 'B', 'C'];
const P = (segmentId: string, scene: number, ms: number): Pos => ({ segmentId, scene, ms });

test('previous cue: restart past 3 s, otherwise the previous cue', () => {
  assert.deepEqual(prevMove('cue', A, P('A', 0, 8000), order), { pos: P('A', 0, 4000) }); // 4 s into b
  assert.deepEqual(prevMove('cue', A, P('A', 0, 5000), order), { pos: P('A', 0, 0) });    // 1 s into b -> a
  assert.deepEqual(prevMove('cue', A, P('A', 1, 1000), order), { pos: P('A', 0, 4000) }); // first cue of scene 2 -> b
});

test('previous at the very beginning is unavailable, a little in it restarts', () => {
  assert.equal(prevMove('cue', A, P('A', 0, 0), order), null);
  assert.equal(prevMove('scene', A, P('A', 0, 0), order), null);
  assert.equal(prevMove('segment', A, P('A', 0, 0), order), null);
  assert.deepEqual(prevMove('cue', A, P('A', 0, 1000), order), { pos: P('A', 0, 0) });
  assert.deepEqual(prevMove('scene', A, P('A', 0, 2000), order), { pos: P('A', 0, 0) });
  assert.deepEqual(prevMove('segment', A, P('A', 0, 2000), order), { pos: P('A', 0, 0) });
});

test('previous scene and segment follow the 3 s rule', () => {
  assert.deepEqual(prevMove('scene', A, P('A', 1, 4000), order), { pos: P('A', 1, 0) });
  assert.deepEqual(prevMove('scene', A, P('A', 1, 1000), order), { pos: P('A', 0, 0) });
  assert.deepEqual(prevMove('segment', A, P('A', 1, 1000), order), { pos: P('A', 0, 0) }); // 11 s into the segment
});

test('moves across segments name the segment and where to land', () => {
  assert.deepEqual(prevMove('cue', B, P('B', 0, 1000), order), { segmentId: 'A', arrive: 'last-cue' });
  assert.deepEqual(prevMove('scene', B, P('B', 0, 1000), order), { segmentId: 'A', arrive: 'last-scene' });
  assert.deepEqual(prevMove('segment', B, P('B', 0, 1000), order), { segmentId: 'A', arrive: 'start' });
  assert.deepEqual(nextMove('cue', A, P('A', 1, 0), order), { segmentId: 'B', arrive: 'first-cue' });
  assert.deepEqual(nextMove('scene', A, P('A', 1, 0), order), { segmentId: 'B', arrive: 'start' });
  assert.deepEqual(nextMove('segment', A, P('A', 0, 0), order), { segmentId: 'B', arrive: 'start' });
});

test('next is unavailable at the very end', () => {
  const last = ['A'];
  assert.equal(nextMove('cue', A, P('A', 1, 0), last), null);
  assert.equal(nextMove('scene', A, P('A', 1, 0), last), null);
  assert.equal(nextMove('segment', A, P('A', 0, 0), last), null);
  assert.deepEqual(nextMove('cue', A, P('A', 0, 0), last), { pos: P('A', 0, 4000) });
  assert.deepEqual(nextMove('scene', A, P('A', 0, 9000), last), { pos: P('A', 1, 0) });
});

test('arriving in a segment', () => {
  assert.deepEqual(arrive(A, 'start'), P('A', 0, 0));
  assert.deepEqual(arrive(A, 'first-cue'), P('A', 0, 0));
  assert.deepEqual(arrive(A, 'last-cue'), P('A', 1, 0));
  assert.deepEqual(arrive(A, 'last-scene'), P('A', 1, 0));
  assert.deepEqual(arrive(B, 'last-scene'), P('B', 1, 0));
  const empty: NavSegment = { id: 'E', scenes: [{ id: 'x', startMs: 0, lengthMs: 0, cues: [] }] };
  assert.deepEqual(arrive(empty, 'last-cue'), P('E', 0, 0)); // no cues: the start
});

test('the clock walks scene to scene, into the next segment, and stops at the end', () => {
  assert.deepEqual(advance(A, P('A', 0, 0), 100, order), { pos: P('A', 0, 100) });
  assert.deepEqual(advance(A, P('A', 0, 9950), 100, order), { pos: P('A', 1, 50) }); // carries the remainder
  assert.deepEqual(advance(A, P('A', 1, 4950), 100, order), { move: { segmentId: 'B', arrive: 'play' } });
  assert.deepEqual(advance(A, P('A', 1, 4950), 100, ['A']), { end: P('A', 1, 5000) });
  // an empty scene is passed through at once
  assert.deepEqual(advance(B, P('B', 0, 1950), 100, order), { move: { segmentId: 'C', arrive: 'play' } });
});

test('playing passes over hidden scenes', () => {
  const scene = (id: string, hidden = false) => ({ id, startMs: 0, lengthMs: 1000, hidden, cues: [{ id: 'q' + id, startMs: 0, lengthMs: 1000 }] });
  const H: NavSegment = { id: 'A', scenes: [scene('1', true), scene('2'), scene('3', true), scene('4'), scene('5', true)] };
  assert.deepEqual(arrive(H, 'play'), P('A', 1, 0));
  assert.deepEqual(arrive(H, 'start'), P('A', 0, 0));
  assert.deepEqual(advance(H, P('A', 1, 950), 100, order), { pos: P('A', 3, 50) });
  assert.deepEqual(advance(H, P('A', 3, 950), 100, order), { move: { segmentId: 'B', arrive: 'play' } });
  assert.deepEqual(advance(H, P('A', 3, 950), 100, ['A']), { end: P('A', 3, 1000) });
  assert.deepEqual(advance(H, P('A', 2, 0), 100, order), { pos: P('A', 2, 100) }); // the playhead put in one plays it
});

test('playing into a segment with all its scenes hidden goes on to the next, or stops', () => {
  const only = (id: string, hidden: boolean): NavSegment => ({ id, scenes: [{ id: 's' + id, startMs: 0, lengthMs: 1000, hidden, cues: [] }] });
  for (const last of [false, true]) {
    const st = new PlaybackStore();
    st.setOrder(last ? ['A', 'B'] : ['A', 'B', 'C']);
    st.setData(only('A', false));
    st.jump('A', 'play');
    st.seek(P('A', 0, 1000));
    st.play(); // resting at the end: goes into B
    assert.equal(st.wantedSegment(), 'B');
    st.setData(only('B', true));
    assert.equal(st.wantedSegment(), last ? 'B' : 'C');
    assert.equal(st.playing, !last);
    st.dispose();
  }
});

test('positions are kept inside the segment after edits', () => {
  assert.deepEqual(clampPos(A, P('A', 5, 99999)), P('A', 1, 5000));
  assert.deepEqual(clampPos(A, P('A', 0, -5)), P('A', 0, 0));
});

test('readout numbers', () => {
  assert.deepEqual(where(A, P('A', 0, 5000)), { scene: 1, scenes: 2, cue: 2, cues: 2, sceneMs: 5000, sceneLengthMs: 10000 });
  assert.equal(where(B, P('B', 1, 0)).cues, 0);
});

test('the script path is named, without the cue, and loses its beginning first', () => {
  const info = { chapterIndex: '2', chapterTitle: 'O Feitiço', segmentPosition: 3, segmentTitle: 'A floresta', scene: 4, sceneLabel: 'Na clareira' };
  assert.deepEqual(scriptPathCandidates(info), [
    ['2. O Feitiço', 'A floresta', 'Na clareira'], ['Ch.2', 'A floresta', 'Na clareira'], ['Ch.2', 'Seg.3', 'Na clareira'],
    ['…', 'Seg.3', 'Na clareira'], ['Na clareira'],
  ]);
  assert.equal(scriptPathCandidates({ ...info, sceneLabel: null, segmentTitle: ' ' })[0]!.join('|'), '2. O Feitiço|Seg.3|Scene 4');
});

test('the library path drops folders from the beginning', () => {
  assert.deepEqual(libraryPathCandidates('Characters/Narrator/hello.wav'), [
    ['Characters', 'Narrator', 'hello.wav'], ['…', 'Narrator', 'hello.wav'], ['hello.wav'],
  ]);
  assert.deepEqual(libraryPathCandidates('hello.wav'), [['hello.wav']]);
});

test('linked views: the other goes to the paired cue, else to the nearest that has a pair', () => {
  const X: NavSegment = { id: 'X', scenes: [{ id: 'x1', startMs: 0, lengthMs: 3000, cues: [{ id: 'xa', startMs: 0, lengthMs: 3000 }] },
    { id: 'x2', startMs: 3000, lengthMs: 9000, cues: [{ id: 'new', startMs: 0, lengthMs: 2000 }, { id: 'xc', startMs: 2000, lengthMs: 7000 }] }] };
  assert.deepEqual(pairedPos(A, 'c', X, { a: 'xa', c: 'xc' }), P('X', 1, 2000));
  assert.deepEqual(pairedPos(A, 'b', X, { a: 'xa', c: 'xc' }), P('X', 0, 0), 'the one before');
  assert.deepEqual(pairedPos(A, 'a', X, { c: 'xc' }), P('X', 1, 2000), 'the one after');
  assert.equal(pairedPos(A, 'a', X, {}), null);
  assert.deepEqual(pairedPos(A, '', X, {}), P('X', 0, 0));
});

test('a playhead in another edition keeps its place and moves in the order of that edition', () => {
  const st = new PlaybackStore();
  st.seek(P('A', 1, 1000)); st.setData(A);
  st.setOrder(['P', 'Q'], [], false); // the other stories are still loading
  assert.deepEqual(st.pos, P('A', 1, 1000));
  st.setOrder(['P', 'Q'], [order]);
  st.move('segment', 'next'); st.move('segment', 'next');
  assert.equal(st.wantedSegment(), 'B');
  st.setData(B);
  st.setOrder(['P', 'Q'], []); // gone
  assert.equal(st.pos, null);
  st.dispose();
});

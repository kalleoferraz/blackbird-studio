import { test } from 'node:test';
import assert from 'node:assert/strict';
import { widthOf, withWidth, type Widths } from '../web/src/panelWidths.ts';

test('the first width goes to all tabs of a side, later ones to their own tab', () => {
  let w: Widths = {};
  assert.equal(widthOf(w, 'notes', 320), 320);
  w = withWidth(w, 'library', 450);
  assert.deepEqual(['library', 'notes', 'characters'].map((t) => widthOf(w, t, 320)), [450, 450, 450]);
  w = withWidth(w, 'notes', 300);
  w = withWidth(w, 'library', 500);
  assert.deepEqual(['library', 'notes', 'characters'].map((t) => widthOf(w, t, 320)), [500, 300, 450]);
});

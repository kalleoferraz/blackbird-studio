import assert from 'node:assert/strict';
import { it } from 'node:test';
import { seesCosts } from '../src/shared/costs.js';

it('shows prices by the project\'s choice, else by the person\'s', () => {
  assert.deepEqual((['hide', 'wanted', 'show', undefined] as const).map((here) => [seesCosts(here, false), seesCosts(here, true)]), [[false, false], [false, true], [true, true], [false, true]]);
});

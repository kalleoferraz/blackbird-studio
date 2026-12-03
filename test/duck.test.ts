import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { envelopeValue } from '../src/shared/audio-settings.js';
import { DUCK_DEFAULTS, duckEnvelope, mergeRegions } from '../src/shared/duck.js';

const S = { ...DUCK_DEFAULTS, depthDb: 12, attackMs: 200, releaseMs: 600, mergeMs: 400 };

describe('ducking', () => {
  it('merges regions that overlap or lie closer than the gap', () => {
    assert.deepEqual(mergeRegions([[3000, 4000], [0, 1000], [1200, 2000]], 400), [[0, 2000], [3000, 4000]]);
    assert.deepEqual(mergeRegions([[0, 1000], [1500, 2000]], 400), [[0, 1000], [1500, 2000]]);
  });
  it('lowers the lane while another plays, with an attack and a release', () => {
    const e = duckEnvelope([[2000, 4000]], 10000, S)!;
    assert.equal(envelopeValue(e, 1000, 'level'), 0); // before the attack
    assert.ok(Math.abs(envelopeValue(e, 1900, 'level') - -6) < 0.6); // half way down
    assert.ok(Math.abs(envelopeValue(e, 3000, 'level') - -12) < 0.01); // held
    assert.ok(Math.abs(envelopeValue(e, 4300, 'level') - -6) < 0.6); // half way up
    assert.equal(envelopeValue(e, 6000, 'level'), 0);
  });
  it('starts already lowered when the other sound starts at the very beginning, and stays under the point limit', () => {
    const e = duckEnvelope([[0, 1000]], 5000, S)!;
    assert.ok(envelopeValue(e, 0, 'level') < -11.9);
    const many = Array.from({ length: 200 }, (_, i) => [i * 3000, i * 3000 + 1000] as [number, number]);
    assert.ok(duckEnvelope(many, 600000, S)!.length <= 1000);
  });
  it('gives nothing when no region touches the take', () => {
    assert.equal(duckEnvelope([[20000, 21000]], 10000, S), null);
    assert.equal(duckEnvelope([], 10000, S), null);
  });
});

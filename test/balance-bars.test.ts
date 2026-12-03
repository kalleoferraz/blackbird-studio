import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { barsWithEnvelope, envelopeShiftDb, limitEnvelope, loudBars, overshootDb, takeBars } from '../src/shared/balance-bars.js';
import { envelopeValue } from '../src/shared/audio-settings.js';

// Bytes: 255 = 0 dBFS, 0 = silence; 170 = -20 dB, 128 = -30 dB.
const take = { offsetMs: 0, lengthMs: 1000, speed: 1, gainDb: 0 };
describe('balance bars', () => {
  it('marks the windows that pass the ceiling with the level, not the pauses', () => {
    const { db, at } = takeBars([170, 255, 0, 170, 170], 100, { ...take, lengthMs: 500 });
    assert.equal(db.length, 5); assert.deepEqual(at, [0, 100, 200, 300, 400]);
    assert.deepEqual(loudBars(db, 3), [false, true, false, false, false]);
    assert.equal(overshootDb(db, 3), 4);
  });
  it('lowers a peak and its surroundings so that nothing passes the ceiling, and nothing else', () => {
    const bytes = new Array(10).fill(170); bytes[5] = 255;
    const { db, at } = takeBars(bytes, 100, take);
    const t = { ...take, gainDb: 3 };
    const env = limitEnvelope(db, at, 100, t)!;
    for (let i = 0; i < db.length; i++) {
      const ms = at[i]! + 50, level = db[i]! + t.gainDb + envelopeValue(env, ms, 'level');
      assert.ok(level <= -1 + 1e-6, `bar ${i}: ${level}`);
    }
    assert.ok(env.some((p) => p[1] < -3.9));
    assert.equal(limitEnvelope(db, at, 100, { ...take, gainDb: -2 }), null);
  });
  it('takes the envelope the take already has into account', () => {
    const bytes = new Array(10).fill(170); bytes[5] = 255;
    const { db, at } = takeBars(bytes, 100, take);
    const quiet: [number, number][] = [[0, -6], [1000, -6]];
    assert.ok(Math.abs(envelopeShiftDb(db, barsWithEnvelope(db, at, 100, 1, quiet)) + 6) < 1e-9);
    assert.equal(limitEnvelope(db, at, 100, { ...take, gainDb: 3 }, quiet), null); // already low enough
    const env = limitEnvelope(db, at, 100, { ...take, gainDb: 8 }, quiet)!; // 2 dB over the ceiling after the envelope
    assert.ok(env.every((p) => p[1] <= -6 + 1e-9) && env.some((p) => p[1] < -7.9));
  });
});

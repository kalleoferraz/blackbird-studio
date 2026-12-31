import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { changes, linePieces, suggestionLine } from '../src/shared/suggestion-line.js';

const s = (x: object) => ({ action: 'edit', part: 'cue', property: 'text', value: '', type: '', place: 'none', beside: '', link: '[AAAAAA]', was: null, ...x }) as Parameters<typeof suggestionLine>[0];
const line = (x: object) => suggestionLine(s(x), (l) => ({ '[AAAAAA]': { part: 'cue', name: 'Who goes there?' }, '[CCCCCC]': { part: 'chapter', name: 'The pier' }, N1: { part: 'segment', name: 'Night' } })[l] ?? null);

describe('a suggestion in one line', () => {
  it('shows only what changes', () => {
    assert.deepEqual(changes('This is absurd, how can you do that?', 'This is outrageous, how can you do that to us?'), { from: '…absurd…', to: '…outrageous…to us' });
    assert.deepEqual(changes('It is big.', 'It is very big.'), { from: '…is…', to: '…is very…' });
    assert.deepEqual(changes('Go now.', 'Go now!'), { from: '…now.', to: '…now!' });
    assert.deepEqual(changes('He left.', 'But he left.'), { from: 'He…', to: 'But he…' });
    assert.deepEqual(changes('he left.', 'But he left.'), { from: 'he…', to: 'But he…' });
    assert.deepEqual(changes('One two three', 'Four'), { from: 'One two three', to: 'Four' });
    assert.deepEqual(changes('Test beta line.', 'Test beta, better.'), { from: '…line', to: '…better' });
    assert.deepEqual(changes('', 'Night'), { from: '', to: 'Night' });
    const long = changes('a '.repeat(3) + 'x'.repeat(5), `b ${'long words here '.repeat(12)}`);
    assert.ok(long.to.length <= 61 && long.to.endsWith('…'), long.to);
  });
  it('says what is done, to what', () => {
    assert.equal(line({ action: 'add', part: 'segment', value: 'Night watch' }), 'Add segment "Night watch"');
    assert.equal(line({ action: 'add', part: 'note', type: 'task', value: 'Record at the pier' }), 'Add task "Record at the pier"');
    assert.equal(line({ was: 'This is absurd.', value: 'This is great.' }), 'Change cue "…absurd" to "…great"');
    assert.equal(line({ was: 'Who goes there', value: 'Who goes there, in the dark?' }), 'Append ", in the dark?" to text "Who goes there"');
    assert.equal(line({ part: 'chapter', property: 'title', was: 'The long way back to the harbour', value: 'The long way back to the harbour at night' }), 'Append "at night" to title "…way back to the harbour"');
    assert.equal(line({ part: 'scene', property: 'title', was: '', value: 'Dawn' }), 'Change scene "(empty)" to "Dawn"');
    assert.equal(line({ property: 'type', was: 'speech', value: 'sfx' }), 'Change cue type "Speech" to "SFX"');
    assert.equal(line({ property: 'character', was: '', value: 'Odette' }), 'Set cue character to "Odette"');
    assert.equal(line({ action: 'move', place: 'before', beside: '[AAAAAA]', was: 'Waves' }), 'Move cue "Waves" before cue "Who goes there?"');
    assert.equal(line({ action: 'move', part: 'segment', place: 'in', beside: '[CCCCCC]', was: 'Fog' }), 'Move segment "Fog" to the end of chapter "The pier"');
    assert.equal(line({ action: 'move', place: 'after', beside: 'N1' }), 'Move cue "Who goes there?" after segment "Night"');
    assert.equal(line({ action: 'remove' }), 'Remove cue "Who goes there?"');
    assert.equal(line({ action: 'remove', link: '[ZZZZZZ]' }), 'Remove cue');
    assert.deepEqual(linePieces(s({ action: 'remove', was: 'He said "no".' }), () => null).map((x) => [x.text, x.quoted]), [['Remove cue ', false], ['"He said "no"."', true]]);
  });
});

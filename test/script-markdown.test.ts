import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sceneMarkdownLines } from '../src/shared/script-markdown.js';

describe('script Markdown: references after a cue (2026-12-04)', () => {
  const speaker = (id: string) => (id === 'n' ? undefined : 'Marta');
  it('adds (KEY) links after the text, plain keys without a target', () => {
    const lines = sceneMarkdownLines(null, 2, [
      { id: '1', type: 'speech', startMs: 0, text: 'Come in.', characterId: 'm', refs: [{ key: 'Smith20', href: 'References.md#smith20' }, { key: 'Doe', href: null }] },
      { id: '2', type: 'sfx', startMs: 10, text: 'door slam', characterId: null, refs: [{ key: 'Foley', href: '../References.md#foley' }] },
      { id: '3', type: 'speech', startMs: 20, text: 'Night fell.', characterId: 'n' },
    ], speaker);
    assert.deepEqual(lines.filter(Boolean), [
      '**Marta:** — Come in. ([Smith20](References.md#smith20)) (Doe)',
      '[SFX: door slam] ([Foley](../References.md#foley))',
      'Night fell.',
    ]);
  });
  it('keeps the lines and verses of lyrics', () => {
    const lines = sceneMarkdownLines(null, 2, [{ id: '1', type: 'music', lyrics: true, startMs: 0, text: 'One\nTwo\n\nThree', characterId: null }], speaker);
    assert.deepEqual(lines, ['', '[LYRICS:  \nOne  \nTwo\n\nThree]']);
  });
});

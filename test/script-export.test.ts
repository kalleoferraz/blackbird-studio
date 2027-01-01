import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseWav } from '../src/audio/wav.js';
import { parseSceneMarkdown } from '../src/shared/scene-text.js';
import { chapterMarkdownLines } from '../src/shared/script-markdown.js';
import { wavHeader } from '../src/shared/wav-header.js';

describe('exports of a segment, a chapter and an edition (2027-01-02)', () => {
  it('writes a WAV header that is right before the samples are there', () => {
    const head = wavHeader(480, 2, 48000, 3), file = new Uint8Array(head.length + 480 * 6);
    file.set(head);
    const info = parseWav(file);
    assert.equal(head.length, 44);
    assert.deepEqual([info.frames, info.channels, info.sampleRate, info.bitDepth], [480, 2, 48000, 24]);
  });
  it('writes RF64 from 4 GB on', () => {
    const frames = 48000 * 3600 * 5, head = wavHeader(frames, 2, 48000, 3), v = new DataView(head.buffer);
    const tag = (at: number) => String.fromCharCode(...head.subarray(at, at + 4));
    assert.deepEqual([tag(0), tag(8), tag(12), tag(48), tag(72)], ['RF64', 'WAVE', 'ds64', 'fmt ', 'data']);
    assert.equal(head.length, 80);
    assert.equal(v.getBigUint64(20, true), BigInt(frames * 6 + 72));
    assert.equal(v.getBigUint64(28, true), BigInt(frames * 6));
    assert.equal(v.getBigUint64(36, true), BigInt(frames));
    assert.equal(v.getUint32(76, true), 0xffffffff);
  });
  it('writes a chapter with its segments and scenes, which an import tells from a scene', () => {
    const cue = (id: string, text: string) => ({ id, type: 'speech', startMs: 0, text, characterId: 'm' });
    const lines = chapterMarkdownLines('01', 'The Nest', [{ title: 'Dawn', scenes: [{ label: 'Egg', cues: [cue('1', 'Hello.')] }, { label: null, cues: [cue('2', 'Bye.')] }] }], 1, () => 'Marta');
    assert.deepEqual(lines, ['# 01 · The Nest', '', '## Dawn', '', '### Egg', '', '**Marta:** — Hello.', '', '---', '', '**Marta:** — Bye.']);
    assert.equal(parseSceneMarkdown(`**Book**\n\n${lines.join('\n')}`).several, true);
  });
});

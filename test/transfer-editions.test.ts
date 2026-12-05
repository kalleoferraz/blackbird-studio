import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseBundle } from '../src/server/transfer.js';

// A minimal project file with an original and one translated edition (Bible, section 5, Editions).
const cue = (text: string, extra: Record<string, unknown> = {}) => ({ lane: 0, type: 'speech', character: 0, startMs: 0, lengthMs: 1000, lengthAuto: true, muted: false, text, clips: [], ...extra });
const story = (text: string, extra: Record<string, unknown> = {}, part: Record<string, unknown> = {}) => [{
  title: 'Chapter 1', introductory: false, ...part,
  segments: [{ title: 'Segment 1', ...part, lanes: [{ title: 'Narrator', colour: '#000000', auto: true, character: 0 }], scenes: [{ label: null, ...part, cues: [cue(text, extra)] }] }],
}];
const bundle = {
  format: 'blackbird-project', version: 1,
  project: { type: 'audiobook', title: 'Melro', subtitle: null, language: 'pt-BR', repoFolder: 'Melro', speechUnits: 0, speechMs: 0, cover: null, coverCrop: null },
  assets: [],
  characters: [{ name: 'Narrator', isNarrator: true, colour: '#000000', description: null, folder: 'Narrator', picture: null, voice: null, voiceDirection: null, voiceSettings: null }],
  chapters: story('Era uma vez'),
  editions: [
    { language: 'pt-BR', title: 'Melro', subtitle: null, nickname: null, source: null, folder: null, cover: null, speechUnits: 0, speechMs: 0 },
    { language: 'en-US', title: 'Blackbird', subtitle: null, nickname: '1st English', source: 0, folder: 'en-US - Blackbird', cover: null, speechUnits: 0, speechMs: 0,
      characters: [{ name: 'Narrator', description: null, toTranslate: false, voice: null }],
      chapters: story('Once upon a time', { source: [0, 0, 0, 0], toTranslate: true }, { source: [0] }) },
  ],
  notes: [{ type: 'comment', authorKind: 'system', text: 'Check', target: { kind: 'cue', path: [0, 0, 0, 0], edition: 1 }, createdAt: '2026-12-04T10:00:00Z', root: null, replyTo: null }],
};

describe('project file with editions', () => {
  it('reads the editions, their stories, links and translation state', () => {
    const p = parseBundle(structuredClone(bundle));
    assert.equal(p.editions.length, 2);
    const en = p.editions[1]!;
    assert.equal(en.title, 'Blackbird');
    assert.equal(en.source, 0);
    assert.equal(en.folder, 'en-US - Blackbird');
    assert.deepEqual(en.chapters[0]!.source, [0]);
    const q = en.chapters[0]!.segments[0]!.scenes[0]!.cues[0]!;
    assert.equal(q.text, 'Once upon a time');
    assert.deepEqual(q.source, [0, 0, 0, 0]);
    assert.equal(q.review, 'translation'); // an older file's toTranslate becomes a translation flag
    assert.equal(en.characters[0]!.review, null);
    assert.equal(p.notes[0]!.target!.edition, 1);
  });

  it('refuses an edition that comes before its source, and a note on a missing part of an edition', () => {
    const bad = structuredClone(bundle) as any;
    bad.editions[1].source = 1;
    assert.throws(() => parseBundle(bad), /comes after its source/);
    const lost = structuredClone(bundle) as any;
    lost.notes[0].target.path = [0, 0, 0, 5];
    assert.throws(() => parseBundle(lost), /not in the file/);
  });

  it('still reads files without editions', () => {
    const old = structuredClone(bundle) as any;
    delete old.editions;
    old.notes[0].target = { kind: 'cue', path: [0, 0, 0, 0] };
    assert.equal(parseBundle(old).editions.length, 0);
  });
});

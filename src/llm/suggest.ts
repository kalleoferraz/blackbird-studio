import type { Suggestion, SuggestedPart } from '../shared/suggestions.js';
import type { Story } from './context.js';
import type { Proposed } from './reply.js';

/** What an assistant suggested, checked against the script it read: with what stood there, and why one cannot be made. */
export function settle(story: Story, proposed: Proposed[], firstNo: number): Suggestion[] {
  const at = new Map<string, { part: SuggestedPart; values: Record<string, string> }>(), names = new Map(story.characters.map((c) => [c.id, c.name]));
  const put = (id: string, part: SuggestedPart, values: Record<string, string>) => { const code = story.refs.get(id); if (code) at.set(`[${code}]`, { part, values }); };
  for (const ch of story.chapters) {
    put(ch.id, 'chapter', { title: ch.title });
    for (const sg of ch.segments) {
      put(sg.id, 'segment', { title: sg.title });
      for (const s of sg.scenes) {
        put(s.id, 'scene', { title: s.label ?? '' });
        for (const c of s.cues) put(c.id, 'cue', { text: c.text, type: c.lyrics ? 'lyrics' : c.type, character: (c.characterId && names.get(c.characterId)) || '' });
      }
    }
  }
  const known = (name: string) => story.characters.some((c) => c.name.toLowerCase() === name.trim().toLowerCase());
  const HOLDER: Partial<Record<SuggestedPart, SuggestedPart>> = { segment: 'chapter', scene: 'segment', cue: 'scene' };
  return proposed.map((p, i): Suggestion => {
    const s: Suggestion = { ...p, no: firstNo + i, was: null, state: 'open' }, it = at.get(s.link), by = at.get(s.beside);
    const no = (problem: string): Suggestion => ({ ...s, state: 'invalid', problem });
    const placed = (): string | null => {
      if (s.part === 'note') { s.place = 'in'; return by ? null : 'It names no part of the script that is there.'; }
      if (s.part === 'chapter' && !s.beside) { s.place = 'none'; return null; }
      if (!by) return 'It names a place that is not in the script.';
      if (by.part === HOLDER[s.part]) { s.place = 'in'; return null; }
      if (by.part !== s.part) return `A ${s.part} cannot stand there.`;
      if (s.place !== 'before') s.place = 'after';
      return null;
    };
    const cueValue = (property: string, value: string): string | null =>
      property === 'type' ? (['speech', 'sfx', 'music', 'lyrics'].includes(value) ? null : 'It names a kind of cue that does not exist.') : property === 'character' ? (known(value) ? null : `There is no character called "${value}".`) : null;
    if (s.action === 'add') {
      const wrong = placed();
      if (wrong) return no(wrong);
      if (!s.value.trim() && s.part !== 'scene') return no('It has no text.');
      if (s.part === 'cue') {
        if (!s.type) s.type = 'speech';
        if (s.type !== 'speech') s.character = '';
        const bad = cueValue('type', s.type) ?? (s.character ? cueValue('character', s.character) : null);
        if (bad) return no(bad);
      } else { s.character = ''; s.type = s.part === 'note' ? (s.type === 'task' ? 'task' : 'comment') : ''; }
      if (/^N\d+$/.test(s.newCode) && !at.has(s.newCode)) { if (s.part !== 'note') at.set(s.newCode, { part: s.part, values: {} }); } else s.newCode = '';
      return s;
    }
    if (s.part === 'note') return no('Notes can only be added.');
    if (!it || it.part !== s.part || !s.link.startsWith('[')) return no('It names a part that is not in the script.');
    if (s.action === 'edit') {
      if (s.part !== 'cue') s.property = 'title'; else if (s.property === 'none' || s.property === 'title') s.property = 'text';
      if (s.property === 'type') s.value = s.value.trim().toLowerCase();
      const bad = s.part === 'cue' ? cueValue(s.property, s.value) : s.value.trim() || s.part === 'scene' ? null : 'It has no text.';
      s.was = it.values[s.property] ?? '';
      return bad ? no(bad) : s.was === s.value ? no('It changes nothing.') : s;
    }
    s.was = it.values.text ?? it.values.title ?? null; // what it was called, for when it is gone
    if (s.action === 'move') { if (s.part === 'scene') return no('Scenes cannot be moved.'); if (s.beside === s.link || !s.beside) return no('It names no place.'); const wrong = placed(); return wrong ? no(wrong) : s; }
    return s;
  });
}

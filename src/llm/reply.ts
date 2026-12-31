import { ACTIONS, PARTS, PLACES, PROPERTIES, withoutOwn, type PartLink, type Suggestion } from '../shared/suggestions.js';

/**
 * The form of every answer (docs: ai-prompt-format). The providers hold a model to the schema; the rules describe it too,
 * for models that cannot be held to it. An answer that is not in this form is taken as plain text.
 */
const text = (description: string) => ({ type: 'string', description }), one = (values: readonly string[], description: string) => ({ type: 'string', enum: [...values], description });
const whole = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const ANSWER_FORMAT = {
  name: 'answer',
  schema: whole({
    'response-text': text('What you say to the people apart from the suggestions; empty when they say it all'),
    suggestions: { type: 'array', description: 'Changes to the script, in the order to make them; empty when you suggest none', items: whole({
      reason: text('Why this change: read by the people before the change itself; one or two sentences'),
      action: one(ACTIONS, 'What to do'),
      part: one(PARTS, 'What kind of part'),
      code: text('Code of the part to edit, move or remove; empty for add'),
      property: one(PROPERTIES, 'For edit: what changes; else none'),
      value: text('The complete new title, text, type or character name; for add its title or text; empty for move and remove'),
      type: text('For an added cue: speech, sfx, music or lyrics; for an added note: comment or task; else empty'),
      character: text('For an added speech cue: the character\'s name; else empty'),
      place: one(PLACES, 'For add and move: where, seen from beside; else none'),
      beside: text('Code of the part that place refers to; else empty'),
      new_code: text('For add: N1, N2 … to refer to the new part in later suggestions; else empty'),
    }) },
  }),
};
export const FORMAT_RULES = `# Your answer
Answer with one JSON object and nothing around it:
- "response-text": what you say apart from the suggestions.
- "suggestions": the changes you suggest, or an empty list.
Suggest changes only when they are asked for or clearly useful; an answer to a question needs none. A person accepts or rejects each one; until then nothing has changed.
Never mention your suggestions in "response-text": do not announce, list, summarize or explain them, nor say how many there are. The people see each one with its reason right below it. Use "response-text" only for what belongs to no single suggestion, such as an answer to a question, a doubt or an overall judgment, and leave it empty ("") when there is nothing of the kind. There you may name parts of the script by their codes, to explain something general or something that spans several parts; but never name a part to say what you suggest for it or that it should change: that is a suggestion, with its reason.
Each suggestion has all of these fields, empty ("" or "none") where they do not apply:
- reason: why this change, in one or two sentences. It is shown before the change and is the only place where you explain it. The part it is about is shown right above it, so do not name it again. A reason never holds the code of its own suggestion. Only mention other codes between square brackets, and only when they are somehow directly related to the suggestion given.
- action: add, edit, move or remove.
- part: chapter, segment, scene, cue or note.
- code: the code of the part to edit, move or remove, without brackets.
- property and value, for edit: title (of a chapter, segment or scene), or text, type (speech, sfx, music, lyrics) or character (a character's name) of a cue. value is always the complete new text, not only the changed words.
- For add: value is the title or text; type is speech, sfx, music or lyrics for a cue, comment or task for a note; character is who speaks.
- place and beside, for add and move: in, before or after the part with that code. A chapter stands before or after a chapter; a segment in a chapter, or before or after a segment; a scene in a segment, or before or after a scene; a cue in a scene, or before or after a cue; a note in whatever it is about. "in" means at its end.
- new_code, for add: N1, N2 and so on, to be used as beside in later suggestions of the same answer.
Notes can only be added. Earlier suggestions appear in the conversation with a number, followed by what the people decided.`;

const START = /^\s*(?:```(?:json)?\s*)?\{/;
/** The words of an answer that is still arriving. */
export function partialText(raw: string): string {
  if (!raw.trim() || /^\s*`{1,3}[a-z]*\s*$/.test(raw)) return '';
  if (!START.test(raw)) return raw;
  const m = /"response-text"\s*:\s*"/.exec(raw);
  if (!m) return '';
  const from = m.index + m[0].length;
  let end = from;
  while (end < raw.length && raw[end] !== '"') end += raw[end] === '\\' ? 2 : 1;
  let body = raw.slice(from, Math.min(end, raw.length)).replace(/(?<!\\)((?:\\\\)*)\\(?:u[0-9a-fA-F]{0,3})?$/, '$1');
  // Half of a sign made of two parts waits for the other.
  body = body.replace(/\\u[dD][89abAB][0-9a-fA-F]{2}$/, '');
  try { return JSON.parse(`"${body.replace(/[\u0000-\u001f]/g, (c) => JSON.stringify(c).slice(1, -1))}"`) as string; } catch { return ''; }
}

export type Proposed = Omit<Suggestion, 'no' | 'was' | 'state'>;
const MAX = 100;
export function readAnswer(raw: string): { text: string; suggestions: Proposed[] } {
  if (!START.test(raw)) return { text: raw, suggestions: [] };
  let o: Record<string, unknown> | null = null;
  try { o = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as Record<string, unknown>; } catch { /* cut off: its words are kept */ }
  if (!o || typeof o['response-text'] !== 'string') return { text: partialText(raw) || (o ? '' : raw), suggestions: [] };
  const list = Array.isArray(o.suggestions) ? o.suggestions.slice(0, MAX) : [];
  return { text: o['response-text'], suggestions: list.flatMap((x): Proposed[] => {
    if (!x || typeof x !== 'object') return [];
    const v = x as Record<string, unknown>, str = (k: string, max: number) => (typeof v[k] === 'string' ? (v[k] as string).slice(0, max) : ''), pick = <T extends string>(k: string, of: readonly T[]) => of.find((y) => y === String(v[k] ?? '').toLowerCase());
    const action = pick('action', ACTIONS), part = pick('part', PARTS);
    if (!action || !part) return [];
    return [{ action, part, link: linkOf(str('code', 40)), property: pick('property', PROPERTIES) ?? 'none', value: str('value', 20_000), type: str('type', 16).toLowerCase(), character: str('character', 200).trim(),
      place: pick('place', PLACES) ?? 'none', beside: linkOf(str('beside', 40)), newCode: action === 'add' ? str('new_code', 8).replace(/[[\]\s]/g, '').toUpperCase() : '', reason: withoutOwn(str('reason', 2000), linkOf(str('code', 40))) }];
  }) };
}
/** Codes are kept in brackets, as in any text, so that everything that follows codes in texts follows these too. */
function linkOf(s: string): PartLink { const c = s.replace(/[[\]\s]/g, '').toUpperCase(); return !c || /^N\d+$/.test(c) ? c : `[${c}]`; }

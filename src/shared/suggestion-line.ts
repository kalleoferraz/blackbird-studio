import type { Suggestion } from './suggestions.js';

/** A suggestion in one line, for the list: what would be done, in the words of the script itself. */

const WORD = /[\p{L}\p{M}\p{N}]/u, TOKEN = /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*|[^\s\p{L}\p{M}\p{N}]/gu;
const LONG = 60, END = 24;
const plain = (s: string) => s.replace(/[*_~`\u0001\u0002]/g, '').replace(/\s+/g, ' ').trim();
/** Cut at a word, with an ellipsis. */
export function cut(s: string, max = LONG): string {
  const t = plain(s);
  if (t.length <= max) return t;
  const head = t.slice(0, max), at = head.lastIndexOf(' ');
  return `${(at > max / 2 ? head.slice(0, at) : head).replace(/[\s,;:.–—-]+$/, '')}…`;
}
/** The last words, with an ellipsis before them. */
function ending(s: string): string { const t = plain(s); return t.length <= END ? t : `…${t.slice(-END).replace(/^\S*\s/, '')}`; }

interface Token { text: string; from: number; to: number }
const tokens = (s: string): Token[] => [...s.matchAll(TOKEN)].map((m) => ({ text: m[0], from: m.index, to: m.index + m[0].length }));

/** What two wordings do not have in common: only the words that go and those that come, "…" for what stays. */
export function changes(was: string, now: string): { from: string; to: string } {
  const a = plain(was), b = plain(now), x = tokens(a), y = tokens(b), whole = { from: cut(a), to: cut(b) };
  if (!x.length || !y.length || a === b || x.length * y.length > 1_000_000) return whole;
  const best = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) best[i]![j] = x[i]!.text === y[j]!.text ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
  if (!best[0]![0]) return whole;
  // Pieces [from, to) of both, in tokens, between what is the same.
  type Piece = [number, number];
  const gone: Piece[] = [], come: Piece[] = [];
  for (let i = 0, j = 0; i < x.length || j < y.length;) {
    if (i < x.length && j < y.length && x[i]!.text === y[j]!.text) { i++; j++; continue; }
    const p: Piece = [i, i], q: Piece = [j, j];
    while ((i < x.length || j < y.length) && !(i < x.length && j < y.length && x[i]!.text === y[j]!.text))
      if (j >= y.length || (i < x.length && best[i + 1]![j]! >= best[i]![j + 1]!)) i++; else j++;
    p[1] = i; q[1] = j; gone.push(p); come.push(q);
  }
  const worded = (list: Piece[], of: Token[]) => list.some(([f, t]) => of.slice(f, t).some((k) => WORD.test(k.text)));
  // One side has no words of its own: then both are shown with the word before the change, or the one after it at the beginning.
  if (!worded(gone, x) || !worded(come, y)) gone.forEach((p, k) => {
    const q = come[k]!;
    if (p[0] > 0 && q[0] > 0) do { p[0]--; q[0]--; } while (p[0] > 0 && q[0] > 0 && !WORD.test(x[p[0]]!.text)); else if (p[1] < x.length && q[1] < y.length) { p[1]++; q[1]++; }
  });
  const say = (list: Piece[], of: Token[], s: string): string => {
    // A piece begins at its first word, if it has one, not at the comma before it.
    const full = list.filter(([f, t]) => t > f).map(([f, t]): Piece => { let k = f; while (k < t && !WORD.test(of[k]!.text)) k++; return [k < t ? k : f, t]; });
    let out = '', last = -1;
    for (const [f, t] of full) {
      const start = of[f]!.from, stays = last < 0 ? s.slice(0, start) : s.slice(last, start);
      out += last >= 0 && stays.trim().length <= 3 ? stays : stays.trim() ? '…' : '';
      out += s.slice(start, of[t - 1]!.to); last = of[t - 1]!.to;
    }
    return out + (WORD.test(s.slice(last)) ? '…' : '');
  };
  const short = (s: string) => (s.length > LONG ? cut(s) : s);
  return { from: short(say(gone, x, a)), to: short(say(come, y, b)) };
}

const KIND: Record<string, string> = { speech: 'Speech', sfx: 'SFX', music: 'Music', lyrics: 'Lyrics' };
// What is quoted is marked, as the script's own words may have quotation marks too.
const OPEN = '\u0001', SHUT = '\u0002';
type Named = (link: string) => { part: string; name: string } | null;
type Line = Pick<Suggestion, 'action' | 'part' | 'property' | 'value' | 'type' | 'place' | 'beside' | 'link' | 'was'>;
/** Says an English text, or its translation, with `{0}`, `{1}` … replaced: the web app passes its own (web/src/i18n.ts). */
export type Say = (en: string, ...params: unknown[]) => string;
const english: Say = (en, ...params) => en.replace(/\{(\d)\}/g, (_, n: string) => String(params[Number(n)]));
/** The line in pieces: our words, and those quoted from the script, with their quotation marks. */
export const linePieces = (s: Line, nameOf: Named, say: Say = english): { text: string; quoted: boolean }[] =>
  marked(s, nameOf, say).split(/[\u0001\u0002]/).map((text, i) => ({ text, quoted: i % 2 === 1 })).filter((x) => x.text);
export const suggestionLine = (s: Line, nameOf: Named): string => linePieces(s, nameOf).map((x) => x.text).join('');
/** `nameOf`: the title or text of a part that is in the script, or of one that suggestion adds; null when it is gone. */
function marked(s: Line, nameOf: Named, say: Say): string {
  const quoted = (x: string) => `${OPEN}"${x || say('(empty)')}"${SHUT}`, kind = (x: string) => (KIND[x] ? say(KIND[x]) : x);
  const part = say(s.part === 'note' ? (s.type === 'task' ? 'task' : 'comment') : s.part);
  if (s.action === 'add') return s.value.trim() ? say('Add {0} {1}', part, quoted(cut(s.value))) : say('Add {0}', part);
  if (s.action === 'edit') {
    const was = s.was ?? '', now = s.value;
    if (s.property === 'type') return say('Change {0} type {1} to {2}', part, quoted(kind(was)), quoted(kind(now)));
    if (s.property === 'character') return was ? say('Change {0} character {1} to {2}', part, quoted(was), quoted(now)) : say('Set {0} character to {1}', part, quoted(now));
    if (was.trim() && now.length > was.length && now.startsWith(was) && plain(now.slice(was.length))) return say(s.property === 'title' ? 'Append {0} to title {1}' : 'Append {0} to text {1}', quoted(cut(now.slice(was.length))), quoted(ending(was)));
    const { from, to } = changes(was, now);
    return say('Change {0} {1} to {2}', part, quoted(from), quoted(to));
  }
  const own = s.was ?? nameOf(s.link)?.name, it = own === undefined ? part : `${part} ${quoted(cut(own))}`;
  if (s.action === 'remove') return say('Remove {0}', it);
  const by = s.beside ? nameOf(s.beside) : null;
  if (!by) return say(s.beside ? 'Move {0} to a place that is gone' : 'Move {0} to the end', it);
  const at = `${say(by.part)} ${quoted(cut(by.name, 40))}`;
  return say(s.place === 'in' ? 'Move {0} to the end of {1}' : s.place === 'before' ? 'Move {0} before {1}' : 'Move {0} after {1}', it, at);
}

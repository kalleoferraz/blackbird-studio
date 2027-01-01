import { foldKey } from './documents.js';

/** Plain text search: every word somewhere in the text, in any order, also as a part of a longer word; capitals, accents and markup do not count. */
const bare = (s: string): string => foldKey(s.replace(/\[[0-9A-HJKMNP-TV-Z]{6,26}\]/g, ' ').replace(/[*_~`]/g, ''));
export const wordsOf = (query: string): string[] => [...new Set(bare(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
export function hasWords(texts: readonly string[], words: readonly string[]): boolean {
  if (!words.length) return false;
  const all = bare(texts.join('\n'));
  return words.every((w) => all.includes(w));
}

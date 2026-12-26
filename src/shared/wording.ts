/** What is the same in two wordings apart from punctuation, spaces, capitals and Markdown signs. */
const letters = (s: string) => s.toLocaleLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
export const isSmallChange = (a: string, b: string): boolean => letters(a) === letters(b);

interface Worded { text: string; by: string | null; assistant: string | null; current: boolean }
/** Versions in their order; neighbours by the same person that differ by a small change stand together, under the current one or the first of them. */
export function grouped<V extends Worded>(list: V[]): { shown: V; others: V[] }[] {
  const out: V[][] = [];
  for (const v of list) {
    const last = out.at(-1), mate = last?.at(-1);
    if (mate && mate.by === v.by && mate.assistant === v.assistant && isSmallChange(mate.text, v.text)) last!.push(v); else out.push([v]);
  }
  return out.map((g) => { const shown = g.find((v) => v.current) ?? g[0]!; return { shown, others: g.filter((v) => v !== shown) }; });
}

/** `text` in pieces, marking the words that `other` does not have there. Where it only lacks something, the words around the gap are marked. A long unchanged beginning is shortened, unless it is `whole`. */
export function wordDiff(text: string, other: string, whole = false): { text: string; changed: boolean }[] {
  const words = (s: string) => s.match(/[^\s]+/g) ?? [], a = words(text), b = words(other), marked = new Set<number>(), gaps = new Set<number>();
  if (a.length * b.length > 1_000_000) return [{ text, changed: false }];
  // The longest words in common, in order.
  const best = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i]![j] = a[i] === b[j] ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; } else if (j >= b.length || (i < a.length && best[i + 1]![j]! >= best[i]![j + 1]!)) marked.add(i++); else { gaps.add(i); j++; }
  }
  if (!marked.size) for (const g of gaps) for (const i of [g - 1, g]) if (i >= 0 && i < a.length) marked.add(i);
  const out: { text: string; changed: boolean }[] = [];
  let n = 0;
  for (const piece of text.match(/\s+|[^\s]+/g) ?? []) {
    const last = out.at(-1), space = !piece.trim(), changed = space ? !!last?.changed && marked.has(n) : marked.has(n++);
    if (last && last.changed === changed) last.text += piece; else out.push({ text: piece, changed });
  }
  if (!whole && out.length > 1 && !out[0]!.changed && out[0]!.text.length > 45) out[0]!.text = `…${out[0]!.text.slice(-40).replace(/^\S*\s/, '')}`;
  return out;
}

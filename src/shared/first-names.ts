/** "Solange Chateau (2)": its words, and the number a copy has. */
function parts(name: string) {
  const [, base = name, copy = ''] = /^(.+?)(\s+\(\d+\))?$/s.exec(name.trim()) ?? [], words = base.trim().split(/\s+/);
  return { base: words.join(' '), first: words[0]!, last: words.length > 1 ? words.at(-1)! : '', copy: copy.trim() };
}
const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/**
 * The shortest name that still tells each from the others: the first name; with the initial of the last one where different people share
 * the first ("Solange C."); the whole name where the initials are the same too. A copy keeps its number: "Solange (2)".
 */
export function firstNames(names: readonly string[]): string[] {
  const all = names.map(parts);
  return all.map((x) => {
    const others = all.filter((y) => same(y.first, x.first) && !same(y.base, x.base)), initial = x.last && `${x.first} ${[...x.last][0]!.toLocaleUpperCase()}.`;
    const short = !others.length || !x.last ? x.first : others.some((y) => y.last && same([...y.last][0]!, [...x.last][0]!)) ? x.base : initial;
    return x.copy ? `${short} ${x.copy}` : short;
  });
}

/** Choosing what an assistant reads: a chapter, a segment or a scene, where a part stands for everything in it. */
export type PartKind = 'chapter' | 'segment' | 'scene';
export interface TreeNode { id: string; name: string; tokens: number; notes?: number; segments?: TreeNode[]; scenes?: TreeNode[] }
export interface Choice { script: boolean; parts: { kind: PartKind; id: string }[]; documents: string[]; notes?: boolean; characters?: false; index?: false; hidden?: string[] }
export type Mark = 'all' | 'some' | 'none';

const KINDS: PartKind[] = ['chapter', 'segment', 'scene'];
const below = (n: TreeNode): TreeNode[] => n.segments ?? n.scenes ?? [];

export function markOf(node: TreeNode, chosen: Set<string>): Mark {
  if (chosen.has(node.id)) return 'all';
  const kids = below(node).map((k) => markOf(k, chosen));
  if (kids.length && kids.every((k) => k === 'all')) return 'all';
  return kids.some((k) => k !== 'none') ? 'some' : 'none';
}

/** How every part is marked: what is in a chosen part is chosen with it. */
export function marksOf(chapters: TreeNode[], choice: Pick<Choice, 'script' | 'parts'>): Map<string, Mark> {
  const chosen = new Set(choice.parts.map((p) => p.id)), out = new Map<string, Mark>();
  const walk = (nodes: TreeNode[], above: boolean): void => { for (const n of nodes) { const m = above ? 'all' : markOf(n, chosen); out.set(n.id, m); walk(below(n), m === 'all'); } };
  walk(chapters, choice.script);
  return out;
}

/** The choice with a part switched. The result names the largest parts that are chosen whole, so that what is added to them later is read too. */
export function toggle(chapters: TreeNode[], choice: Choice, id: string): Choice {
  const chosen = new Set(choice.parts.map((p) => p.id)), parts: Choice['parts'] = [];
  const walk = (nodes: TreeNode[], depth: number, above: boolean, flip: boolean | null): void => {
    for (const n of nodes) {
      const was = above || choice.script || markOf(n, chosen) === 'all';
      const now = n.id === id ? !was : flip;
      const inside = find(n, id);
      if (now === null ? was && !inside : now) parts.push({ kind: KINDS[depth]!, id: n.id });
      else if (now !== false) walk(below(n), depth + 1, was, null);
    }
  };
  walk(chapters, 0, false, null);
  // Children that are now all chosen become their parent.
  const set = new Set(parts.map((p) => p.id)), out: Choice['parts'] = [];
  const gather = (nodes: TreeNode[], depth: number): void => { for (const n of nodes) { if (markOf(n, set) === 'all') out.push({ kind: KINDS[depth]!, id: n.id }); else gather(below(n), depth + 1); } };
  gather(chapters, 0);
  return { ...choice, script: false, parts: out };
}
const find = (n: TreeNode, id: string): boolean => below(n).some((k) => k.id === id || find(k, id));

/** What a choice adds to a prompt, in tokens. */
export function choiceTokens(chapters: TreeNode[], documents: { id: string; tokens: number }[], c: Choice): number {
  const chosen = new Set(c.parts.map((p) => p.id));
  const count = (n: TreeNode, all: boolean): number => (all || chosen.has(n.id) ? n.tokens + (c.notes ? n.notes ?? 0 : 0) : below(n).reduce((s, k) => s + count(k, false), 0));
  return chapters.reduce((s, n) => s + count(n, c.script), 0) + documents.filter((d) => c.documents.includes(d.id)).reduce((s, d) => s + d.tokens, 0);
}

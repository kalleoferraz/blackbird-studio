// Citations in the formatted editor: `[@key]` in the Markdown is shown as one tag.
import { $nodeSchema, $remark } from '@milkdown/kit/utils';
import { CITATION, foldKey } from '../../src/shared/documents.ts';

interface Node { type: string; value?: string; key?: string; children?: Node[] }

/** Splits the text of a parsed document at its citations (code is not text; a link's words stay words). */
function split(node: Node): void {
  if (!node.children || node.type === 'link') return;
  node.children = node.children.flatMap((child): Node[] => {
    if (child.type !== 'text') { split(child); return [child]; }
    const text = child.value ?? '', out: Node[] = [];
    let last = 0;
    for (const m of text.matchAll(CITATION)) {
      if (m.index! > last) out.push({ type: 'text', value: text.slice(last, m.index) });
      out.push({ type: 'citation', key: m[1]! });
      last = m.index! + m[0].length;
    }
    if (!out.length) return [child];
    if (last < text.length) out.push({ type: 'text', value: text.slice(last) });
    return out;
  });
}

export const citationRemark = $remark('citation', () => () => (tree: unknown) => split(tree as Node));

export const citationSchema = $nodeSchema('citation', () => ({
  group: 'inline', inline: true, atom: true,
  attrs: { key: { default: '' } },
  parseDOM: [{ tag: 'span[data-cite-key]', getAttrs: (dom) => ({ key: (dom as HTMLElement).dataset.citeKey ?? '' }) }],
  toDOM: (node) => ['span', { class: 'cite', 'data-cite': foldKey(node.attrs.key), 'data-cite-key': node.attrs.key }, node.attrs.key],
  parseMarkdown: { match: (node) => node.type === 'citation', runner: (state, node, type) => { state.addNode(type, { key: node.key as string }); } },
  // Written as it stands (an `html` node is not escaped).
  toMarkdown: { match: (node) => node.type.name === 'citation', runner: (state, node) => { state.addNode('html', undefined, `[@${node.attrs.key}]`); } },
}));

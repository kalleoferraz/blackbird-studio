// Font colors in the formatted editor: `<span style="color:red">…</span>` in the Markdown is shown as colored text.
import { $command, $markSchema, $remark } from '@milkdown/kit/utils';
import { FONT_COLORS } from '../../src/shared/documents.ts';

interface Node { type: string; value?: string; color?: string; children?: Node[] }

const OPEN = new RegExp(`^<span style=["']color:\\s*(${FONT_COLORS.join('|')});?["']>$`);
const isOpen = (n: Node) => n.type === 'html' && /^<span[\s>]/.test(n.value ?? '');
const isClose = (n: Node) => n.type === 'html' && n.value === '</span>';

/** Joins each pair of color tags and what lies between into one node; other HTML stays as it is. */
function pair(node: Node): void {
  const list = node.children;
  if (!list) return;
  const out: Node[] = [];
  for (let i = 0; i < list.length; i++) {
    const child = list[i]!, color = child.type === 'html' ? OPEN.exec(child.value ?? '')?.[1] : undefined;
    if (color) {
      let depth = 1, j = i + 1;
      for (; j < list.length; j++) {
        if (isOpen(list[j]!)) depth++;
        else if (isClose(list[j]!) && --depth === 0) break;
      }
      if (j < list.length) {
        const inner: Node = { type: 'fontColor', color, children: list.slice(i + 1, j) };
        pair(inner);
        out.push(inner); i = j; continue;
      }
    }
    pair(child);
    out.push(child);
  }
  node.children = out;
}

export const colorRemark = $remark('fontColor', () => () => (tree: unknown) => pair(tree as Node));

export const colorSchema = $markSchema('fontColor', () => ({
  attrs: { color: { default: FONT_COLORS[0] as string } },
  parseDOM: [{ tag: 'span[data-color]', getAttrs: (dom) => { const color = (dom as HTMLElement).dataset.color ?? ''; return (FONT_COLORS as readonly string[]).includes(color) ? { color } : false; } }],
  toDOM: (mark) => ['span', { class: 'fc', 'data-color': mark.attrs.color }, 0],
  parseMarkdown: {
    match: (node) => node.type === 'fontColor',
    runner: (state, node, type) => { state.openMark(type, { color: node.color as string }); state.next(node.children); state.closeMark(type); },
  },
  toMarkdown: {
    match: (mark) => mark.type.name === 'fontColor',
    runner: (state, mark) => { state.withMark(mark, 'fontColor', undefined, { color: mark.attrs.color }); },
  },
}));

/** How the Markdown writer writes a colored run. */
export const colorHandler = (node: Node, _parent: unknown, state: { containerPhrasing: (n: never, info: never) => string }, info: object) =>
  `<span style="color:${node.color}">${state.containerPhrasing(node as never, { ...info, before: '>', after: '<' } as never)}</span>`;

/** Colors the selection (or what is typed next); null takes the color away. */
export const setColorCommand = $command('SetFontColor', (ctx) => (color?: string | null) => (state, dispatch) => {
  const type = colorSchema.type(ctx);
  const { from, to, empty } = state.selection;
  let tr = state.tr;
  if (empty) { tr = tr.removeStoredMark(type); if (color) tr = tr.addStoredMark(type.create({ color })); }
  else { tr = tr.removeMark(from, to, type); if (color) tr = tr.addMark(from, to, type.create({ color })); }
  dispatch?.(tr.scrollIntoView());
  return true;
});

// The formatted editor of a document (Milkdown, loaded only when a document is opened). It reads and writes Markdown;
// the text counts as changed only once the reader changes it, so opening a document never rewrites it.
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, remarkStringifyOptionsCtx, rootCtx, serializerCtx } from '@milkdown/kit/core';
import type { Ctx } from '@milkdown/kit/ctx';
import {
  commonmark, imageSchema, liftListItemCommand, linkSchema, remarkPreserveEmptyLinePlugin, sinkListItemCommand, toggleEmphasisCommand,
  toggleStrongCommand, turnIntoTextCommand, wrapInBlockquoteCommand, wrapInBulletListCommand, wrapInHeadingCommand, wrapInOrderedListCommand,
} from '@milkdown/kit/preset/commonmark';
import { gfm, insertTableCommand, toggleStrikethroughCommand } from '@milkdown/kit/preset/gfm';
import { history, redoCommand, undoCommand } from '@milkdown/kit/plugin/history';
import { clipboard } from '@milkdown/kit/plugin/clipboard';
import { Plugin, TextSelection } from '@milkdown/kit/prose/state';
import { $prose, callCommand } from '@milkdown/kit/utils';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import '@milkdown/kit/prose/tables/style/tables.css';
import { citationRemark, citationSchema } from './citationNode.ts';
import { colorHandler, colorRemark, colorSchema, setColorCommand } from './colorNode.ts';
import { toEditor, toStored } from './docLinks.ts';
import type { EditorHandle, Format } from './docEditorApi.ts';

const COMMANDS = {
  bold: toggleStrongCommand, italic: toggleEmphasisCommand, strike: toggleStrikethroughCommand, text: turnIntoTextCommand,
  bullets: wrapInBulletListCommand, numbers: wrapInOrderedListCommand, quote: wrapInBlockquoteCommand,
  indent: sinkListItemCommand, outdent: liftListItemCommand, table: insertTableCommand, undo: undoCommand, redo: redoCommand,
};

export default function DocEditor({ projectId, initial, readOnly, onChange, handle }: {
  projectId: string; initial: string; readOnly: boolean; onChange: (textMd: string) => void; handle: Ref<EditorHandle>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const change = useRef(onChange); change.current = onChange;
  const locked = useRef(readOnly); locked.current = readOnly;

  useEffect(() => {
    const host = document.createElement('div');
    root.current!.appendChild(host);
    let gone = false;
    let baseline: string | null = null; // the editor's own spelling of the text it was given
    const read = (ctx: Ctx) => toStored(projectId, ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc));
    const watch = (ctxOf: () => Ctx | null) => $prose(() => new Plugin({
      view: () => ({
        update: (view, before) => {
          const ctx = ctxOf();
          if (!ctx || baseline === null || view.state.doc.eq(before.doc)) return;
          const now = read(ctx);
          change.current(now === baseline ? initial : now);
        },
      }),
    }));
    let context: Ctx | null = null;
    const making = Editor.make()
      .config((ctx) => {
        context = ctx;
        ctx.set(rootCtx, host);
        ctx.set(defaultValueCtx, toEditor(projectId, initial));
        ctx.update(editorViewOptionsCtx, (o) => ({ ...o, editable: () => !locked.current, attributes: { class: 'doc-text', spellcheck: 'true' } }));
        ctx.update(remarkStringifyOptionsCtx, (o) => ({ ...o, bullet: '-' as const, rule: '-' as const, emphasis: '_' as const, listItemIndent: 'one' as const, handlers: { ...o.handlers, fontColor: colorHandler } as typeof o.handlers }));
      })
      // Without the plugin that writes empty lines as `<br />` into the Markdown.
      .use(commonmark.filter((p) => !(remarkPreserveEmptyLinePlugin as unknown as unknown[]).includes(p)))
      .use(gfm).use(citationRemark).use(citationSchema).use(colorRemark).use(colorSchema).use(setColorCommand).use(history).use(clipboard).use(watch(() => context))
      .create();
    void making.then((e) => {
      if (gone) { void e.destroy(); return; }
      editor.current = e;
      baseline = e.action(read);
    });
    return () => { gone = true; if (editor.current) { void editor.current.destroy(); editor.current = null; } host.remove(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(handle, (): EditorHandle => {
    const act = (fn: (ctx: Ctx) => void) => { editor.current?.action(fn); };
    const focus = () => act((ctx) => ctx.get(editorViewCtx).focus());
    return {
      run: (format: Format) => {
        if (format === 'h1' || format === 'h2' || format === 'h3') editor.current?.action(callCommand(wrapInHeadingCommand.key, Number(format[1])));
        else editor.current?.action(callCommand(COMMANDS[format].key));
        focus();
      },
      color: (color: string | null) => { editor.current?.action(callCommand(setColorCommand.key, color)); focus(); },
      selection: () => {
        let out = { text: '', href: '' };
        act((ctx) => {
          const { state } = ctx.get(editorViewCtx);
          const { from, to, $from } = state.selection;
          const mark = (from === to ? $from.marks() : state.doc.resolve(from + 1).marks()).find((m) => m.type === linkSchema.type(ctx));
          out = { text: state.doc.textBetween(from, to, ' '), href: toStored(projectId, `](${mark?.attrs.href ?? ''})`).slice(2, -1) };
        });
        return out;
      },
      link: (href: string, text: string) => {
        act((ctx) => {
          const view = ctx.get(editorViewCtx);
          const { state } = view;
          const type = linkSchema.type(ctx);
          let { from, to } = state.selection;
          if (from === to) { // a cursor inside a link changes that whole link
            const { $from } = state.selection;
            const mark = $from.marks().find((m) => m.type === type);
            if (mark) {
              const start = $from.start();
              $from.parent.forEach((node, offset) => {
                const a = start + offset, b = a + node.nodeSize;
                if (a <= $from.pos && $from.pos <= b && mark.isInSet(node.marks)) { from = a; to = b; }
              });
            }
          }
          const address = href ? toEditor(projectId, `](${href})`).slice(2, -1) : '';
          let tr = state.tr;
          if (from !== to) { tr = tr.removeMark(from, to, type); if (address) tr = tr.addMark(from, to, type.create({ href: address })); }
          else if (address) tr = tr.replaceSelectionWith(state.schema.text(text || href, [type.create({ href: address })]), false);
          view.dispatch(tr.scrollIntoView());
          view.focus();
        });
      },
      cite: (key: string) => {
        act((ctx) => {
          const view = ctx.get(editorViewCtx);
          const { state } = view;
          const at = state.selection.to;
          const before = state.doc.textBetween(Math.max(0, at - 1), at, '\n', ' ');
          let tr = state.tr;
          if (before && !/\s/.test(before)) tr = tr.insertText(' ', at);
          const pos = tr.mapping.map(at);
          const node = citationSchema.type(ctx).create({ key });
          tr = tr.insert(pos, node);
          view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(pos + node.nodeSize))).scrollIntoView());
          view.focus();
        });
      },
      file: (id: string, name: string, image: boolean) => {
        act((ctx) => {
          const view = ctx.get(editorViewCtx);
          const { state } = view;
          const address = toEditor(projectId, `](file:${id})`).slice(2, -1);
          const node = image ? imageSchema.type(ctx).create({ src: address, alt: name })
            : state.schema.text(name, [linkSchema.type(ctx).create({ href: address })]);
          const tr = state.tr.replaceSelectionWith(node, false);
          view.dispatch(tr.insertText(' ').scrollIntoView());
          view.focus();
        });
      },
    };
  }, [projectId]);

  return <div ref={root} className="doc-editor" />;
}

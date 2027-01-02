// The tree in which one chooses what is read in a thread or a private chat (Bible, decision log 2026-12-26).
import { tr } from './i18n.ts';
import { useCosts } from './costs.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { choiceTokens, marksOf, toggle, type Choice, type TreeNode } from '../../src/shared/contextTree.ts';
import { formatMoney, type Price } from '../../src/shared/llm.ts';
import type { ContextSizes } from '../../src/llm/context.ts';
import { api } from './api.ts';
import { editionParam } from './edition.ts';
import { FolderIcon } from './icons.tsx';
import { treeMove, type Arrow } from './keys/moves.ts';
import { wrongSound } from './keys/wrong.ts';
import { usePriceBalloon } from './priceBalloon.tsx';
import { errorText } from './ui.tsx';

const tokens = (n: number) => (n < 1000 ? String(Math.round(n)) : n < 100_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`);

const sep = (query: string) => (query ? `${query}&` : '?');

/**
 * The keys of the tree, as in the Library: one stop of Tab, the first row at first and then the last one used; the arrows
 * go through the rows and open and close them, and so does Enter, which ticks a row that holds nothing. Space ticks.
 */
function useTreeKeys() {
  const box = useRef<HTMLDivElement>(null), last = useRef<HTMLInputElement | null>(null);
  const inputs = () => [...(box.current?.querySelectorAll<HTMLInputElement>('.ai-node input') ?? [])];
  const caretOf = (i: HTMLElement | undefined) => i?.closest('.ai-node')?.querySelector<HTMLButtonElement>('button.caret') ?? null;
  const levelOf = (i: HTMLElement) => { let n = -1; for (let u = i.closest('ul'); u && box.current?.contains(u); u = u.parentElement!.closest('ul')) n++; return Math.max(0, n); };
  useLayoutEffect(() => {
    const all = inputs(), one = last.current && all.includes(last.current) ? last.current : all[0];
    for (const i of all) i.tabIndex = i === one ? 0 : -1;
  });
  const onFocus = (e: { target: EventTarget }) => { const all = inputs(), i = e.target as HTMLInputElement; if (!all.includes(i)) return; last.current = i; for (const x of all) x.tabIndex = x === i ? 0 : -1; };
  const onKeyDown = (e: KeyboardEvent) => {
    const all = inputs(), at = all.indexOf(e.target as HTMLInputElement), i = all[at];
    if (!i || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key === 'Enter') { e.preventDefault(); (caretOf(i) ?? i).click(); return; } // it would save the settings
    if (!/^Arrow(Up|Down|Left|Right)$/.test(e.key)) return;
    e.preventDefault();
    const to = treeMove(all.map((x) => { const c = caretOf(x); return { level: levelOf(x), open: c ? c.getAttribute('aria-expanded') === 'true' : null }; }), at, e.key as Arrow);
    if (to === 'toggle') caretOf(i)!.click();
    else if (to === null) wrongSound();
    else { all[to]!.focus({ preventScroll: true }); all[to]!.closest('.ai-node')!.scrollIntoView({ block: 'nearest' }); }
  };
  /** A row just opened: scrolls until all that is in it shows, or until the row is at the top. */
  const showInside = (row: Element | null) => window.setTimeout(() => { row?.lastElementChild?.scrollIntoView({ block: 'nearest' }); row?.firstElementChild?.scrollIntoView({ block: 'nearest' }); }, 30);
  return { bind: { ref: box, onFocus, onKeyDown }, showInside };
}

/** Choosing what the assistants of a talk read, with its size and price. */
export function ContextPicker({ projectId, value, onChange, prices: known, own }: {
  projectId: string; value: Choice; onChange: (c: Choice) => void;
  /** Those of the models that will read it, when known (only the owner has them). */ prices: Price[];
  /** The length of the prompts that come on top. */ own: number;
}) {
  const prices = useCosts() ? known : [], { trigger, balloon } = usePriceBalloon(true);
  const [sizes, setSizes] = useState<ContextSizes | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string[]>([]);
  const keys = useTreeKeys();
  const [hidden] = useState(value.hidden ?? []); // those it came with: unticked, they can still be ticked again
  useEffect(() => { void api<ContextSizes>('GET', `/api/projects/${projectId}/assistants/context${sep(editionParam(projectId))}${hidden.length ? `hidden=${hidden.join(',')}` : ''}`).then(setSizes, (e) => setError(errorText(e))); }, [projectId, hidden]);
  const marks = useMemo(() => marksOf(sizes?.chapters ?? [], value), [sizes, value]);
  if (!sizes) return <div><div className="ai-context-head"><h3 className="ai-context-title">{tr('Context')}</h3></div><div className="ai-label">{tr('What is read')}</div><p className="muted small">{error || tr('Measuring the script…')}</p></div>;
  const notes = choiceTokens(sizes.chapters, [], { ...value, notes: true }) - choiceTokens(sizes.chapters, [], { ...value, notes: false });
  const opened = sizes.opened.filter((x) => value.hidden?.includes(x.id)).reduce((n, x) => n + x.tokens + (value.notes ? x.notes : 0), 0);
  const total = sizes.base + own / 3.3 + opened + choiceTokens(sizes.chapters, sizes.documents, value) + (value.characters === false ? 0 : sizes.characters) + (value.index === false ? 0 : sizes.index);
  const meta = (name: string, size: number, on: boolean, set: (on: boolean) => Partial<Choice>, title: string) => <label className="ai-node top" title={title}><input type="checkbox" checked={on} onChange={(e) => onChange({ ...value, ...set(e.target.checked) })} /><span>{name}</span><span className="muted small ai-num">{tokens(size)}</span></label>;
  const cost = (n: number, rate: (p: Price) => number | null) => formatMoney(prices.reduce((sum, p) => sum + (n * (rate(p) ?? p.input)) / 1e6, 0), prices[0]!.currency);
  const flip = (id: string) => setOpen(open.includes(id) ? open.filter((x) => x !== id) : [...open, id]);
  const caret = (id: string) => <button type="button" className="caret" tabIndex={-1} aria-label={open.includes(id) ? tr('Close') : tr('Open')} aria-expanded={open.includes(id)} onClick={(e) => { if (!open.includes(id)) keys.showInside(e.currentTarget.closest('li')); flip(id); }}>{open.includes(id) ? '▾' : '▸'}</button>;
  const folders = [...new Set(sizes.documents.map((d) => d.group))].map((name) => ({ name, key: `folder:${name}`, documents: sizes.documents.filter((d) => d.group === name) }));
  const setDocuments = (ids: string[], on: boolean) => onChange({ ...value, documents: on ? [...new Set([...value.documents, ...ids])] : value.documents.filter((x) => !ids.includes(x)) });
  const node = (n: TreeNode): ReactNode => {
    const mark = marks.get(n.id), kids = n.segments ?? n.scenes ?? [];
    return (
      <li key={n.id}>
        <div className="ai-node">
          {kids.length ? caret(n.id) : <span className="caret" />}
          <label><input type="checkbox" checked={mark === 'all'} ref={(el) => { if (el) el.indeterminate = mark === 'some'; }} onChange={() => onChange(toggle(sizes.chapters, value, n.id))} /><span>{n.name}</span></label>
          <span className="muted small ai-num">{tokens(n.tokens)}</span>
        </div>
        {kids.length > 0 && open.includes(n.id) && <ul>{kids.map(node)}</ul>}
      </li>);
  };
  return (
    <div className="ai-context" {...keys.bind}>
      <div className="ai-context-head"><h3 className="ai-context-title">{tr('Context')}</h3>
        {/* What it costs at least, while the provider still has it in its cache, and at most, read anew. */}
        {prices.length > 0 ? <button type="button" className="ai-size" tabIndex={-1} {...trigger}>{tr('About {0} tokens', tokens(total))}</button> : <b className="ai-size">{tr('About {0} tokens', tokens(total))}</b>}</div>
      {prices.length > 0 && balloon(<table className="ai-size-cost"><tbody>
        <tr><th>{tr('At least')}</th><td>{cost(total, (p) => p.cached)}</td><td className="muted">{tr('while the provider has it in its cache')}</td></tr>
        <tr><th>{tr('At most')}</th><td>{cost(total, (p) => p.cacheWrite)}</td><td className="muted">{tr('when it is read anew')}</td></tr></tbody></table>)}
      <div className="ai-label">{tr('What is read before each question')}</div>
      {sizes.opened.length > 0 && <><div className="ai-label sub">{(sizes.opened.length === 1 ? tr('Hidden scene this thread was started on') : tr('Hidden scenes this thread was started on'))}</div>
        {sizes.opened.map((x) => <label key={x.id} className="ai-node top"><input type="checkbox" checked={!!value.hidden?.includes(x.id)} onChange={(e) => onChange({ ...value, hidden: e.target.checked ? [...(value.hidden ?? []), x.id] : value.hidden?.filter((y) => y !== x.id) })} /><span>{x.name}</span><span className="muted small ai-num">{tokens(x.tokens)}</span></label>)}
        <div className="ai-label sub">{tr('Script')}</div></>}
      <label className="ai-node top"><input type="checkbox" checked={value.script} onChange={(e) => onChange({ ...value, script: e.target.checked, parts: [] })} /><span>{tr('The whole script, as it grows')}</span><span className="muted small ai-num">{tokens(sizes.chapters.reduce((n, c) => n + c.tokens, 0))}</span></label>
      <ul className="ai-tree">{sizes.chapters.map(node)}</ul>
      {sizes.documents.length > 0 && <><div className="ai-label sub">{tr('Documents')}</div>
        <ul className="ai-tree">{folders.map((f) => {
          const picked = f.documents.filter((d) => value.documents.includes(d.id)).length, ids = f.documents.map((d) => d.id);
          return (
            <li key={f.key}>
              <div className="ai-node">{caret(f.key)}
                <label><input type="checkbox" checked={picked === ids.length} ref={(el) => { if (el) el.indeterminate = picked > 0 && picked < ids.length; }} onChange={() => setDocuments(ids, picked < ids.length)} /><FolderIcon /><span>{f.name}</span></label>
                <span className="muted small ai-num">{tokens(f.documents.reduce((n, d) => n + d.tokens, 0))}</span></div>
              {open.includes(f.key) && <ul>{f.documents.map((d) => (
                <li key={d.id}><div className="ai-node"><span className="caret" /><label><input type="checkbox" checked={value.documents.includes(d.id)} onChange={(e) => setDocuments([d.id], e.target.checked)} /><span>{d.name}</span></label>
                  <span className="muted small ai-num">{tokens(d.tokens)}</span></div></li>))}</ul>}
            </li>);
        })}</ul></>}
      <div className="ai-label sub">{tr('Meta information')}</div>
      {meta(tr("The characters' profiles"), sizes.characters, value.characters !== false, (on) => ({ characters: on ? undefined : false }), tr('Names and descriptions. The names in the script itself stay.'))}
      {meta(tr("Script's index"), sizes.index, value.index !== false, (on) => ({ index: on ? undefined : false }), tr('The titles of all chapters and segments, also of those not read'))}
      {meta(tr('Include notes'), notes, !!value.notes, (on) => ({ notes: on }), tr('The comments and tasks on what is read'))}
    </div>);
}

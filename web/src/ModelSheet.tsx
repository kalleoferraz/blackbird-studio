// Administration: the price table of every known AI model, grouped by provider (Bible, decision log 2026-12-25). It opens
// from the list of AI models. Works like a sheet: Enter and the arrows move between rows, and cells can be pasted from one.
import { tr } from './i18n.ts';
import { Fragment, useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { LLM_PROVIDERS, formatRate, type LlmProviderId, type Price } from '../../src/shared/llm.ts';
import type { ModelView } from '../../src/server/models.ts';
import type { OpenRouterModel } from '../../src/llm/openrouter.ts';
import { api } from './api.ts';
import { formatDate } from './format.ts';
import { Confirm, Dialog, Message, errorText } from './ui.tsx';

const COLUMNS = [
  ['name', tr('Name'), 'text'], ['contextTokens', tr('Context'), 'whole'], ['maxOutput', tr('Longest answer'), 'whole'],
  ['input', tr('Input'), 'money'], ['cached', tr('Cached'), 'money'], ['cacheWrite', tr('Cache write'), 'money'], ['output', tr('Output'), 'money'], ['webSearch', tr('1,000 searches'), 'money'],
  ['longFrom', tr('Long from'), 'whole'], ['longInput', tr('Input'), 'money'], ['longCached', tr('Cached'), 'money'], ['longCacheWrite', tr('Cache write'), 'money'], ['longOutput', tr('Output'), 'money'],
] as const;
type Key = (typeof COLUMNS)[number][0];
type Cells = Record<Key, string>;
interface Row { key: string; id?: string; provider: LlmProviderId; model: string; cells: Cells; was: ModelView | null }

const text = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
function cellsOf(m: Pick<ModelView, 'name' | 'contextTokens' | 'maxOutput'> & { price: Price | null }): Cells {
  const p = m.price;
  return {
    name: m.name, contextTokens: text(m.contextTokens), maxOutput: text(m.maxOutput), input: text(p?.input), cached: text(p?.cached), cacheWrite: text(p?.cacheWrite), output: text(p?.output), webSearch: text(p?.webSearch),
    longFrom: text(p?.longFrom), longInput: text(p?.long?.input), longCached: text(p?.long?.cached), longCacheWrite: text(p?.long?.cacheWrite), longOutput: text(p?.long?.output),
  };
}
const EMPTY = Object.fromEntries(COLUMNS.map(([k]) => [k, ''])) as Cells;
/** A number as typed or pasted: "$1.50", "1,5" and "1,000,000" are understood. Empty is null; anything else stays wrong for the server to name. */
function num(s: string): number | null {
  let t = s.replace(/[$\s]/g, '');
  if (!t) return null;
  t = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.');
  return Number(t);
}
function priceOf(c: Cells): Omit<Price, 'currency'> {
  const n = (k: Key) => num(c[k]);
  return { input: n('input')!, cached: n('cached'), cacheWrite: n('cacheWrite'), output: n('output')!, webSearch: n('webSearch'), longFrom: n('longFrom'),
    long: n('longFrom') === null ? null : { input: n('longInput')!, cached: n('longCached'), cacheWrite: n('longCacheWrite'), output: n('longOutput')! } };
}
const wrong = (kind: string, v: string) => { const n = num(v); return kind !== 'text' && n !== null && (!Number.isFinite(n) || n < 0 || (kind === 'whole' && !Number.isInteger(n))); };

export function ModelSheet({ models, onChanged, onClose }: { models: ModelView[]; onChanged: (m: ModelView[]) => void; onClose: () => void }) {
  const [rows, setRows] = useState<Row[]>(() => rowsOf(models));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [removing, setRemoving] = useState<Row | null>(null);
  const [finding, setFinding] = useState(false);
  const table = useRef<HTMLTableElement>(null), fresh = useRef(0), focusNew = useRef('');
  const order = useMemo(() => LLM_PROVIDERS.map((p) => ({ ...p, rows: rows.filter((r) => r.provider === p.id) })), [rows]);
  const flat = order.flatMap((p) => p.rows);
  const isChanged = (r: Row) => !r.was || COLUMNS.some(([k]) => r.cells[k].trim() !== cellsOf(r.was!)[k]);
  const changed = rows.filter((r) => isChanged(r));
  const put = (key: string, patch: Partial<Cells>) => { setNote(''); setRows((all) => all.map((r) => (r.key === key ? { ...r, cells: { ...r.cells, ...patch } } : r))); };
  const cell = (row: number, col: number) => table.current?.querySelector<HTMLInputElement>(`[data-cell="${row}:${col}"]`);
  useEffect(() => { if (focusNew.current) { table.current?.querySelector<HTMLInputElement>(`[data-model="${focusNew.current}"]`)?.focus(); focusNew.current = ''; } });

  const move = (e: KeyboardEvent, row: number, col: number) => {
    const step = e.key === 'ArrowDown' || e.key === 'Enter' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = cell(row + step, col);
    next?.focus(); next?.select();
  };
  // Cells copied from a spreadsheet fill the sheet from here on, to the right and down.
  const paste = (e: ClipboardEvent, row: number, col: number) => {
    const t = e.clipboardData.getData('text').replace(/\r/g, '').replace(/\n$/, '');
    if (!/[\t\n]/.test(t)) return;
    e.preventDefault();
    setNote('');
    const grid = t.split('\n').map((l) => l.split('\t'));
    setRows((all) => all.map((r) => {
      const line = grid[flat.findIndex((f) => f.key === r.key) - row];
      if (!line) return r;
      const cells = { ...r.cells };
      line.forEach((v, i) => { const c = COLUMNS[col + i]; if (c) cells[c[0]] = v.trim(); });
      return { ...r, cells };
    }));
  };
  const add = (provider: LlmProviderId) => { const key = `new${fresh.current++}`; focusNew.current = key; setRows([...rows, { key, provider, model: '', cells: EMPTY, was: null }]); };
  const save = async () => {
    setBusy(true); setError(''); setNote('');
    try {
      const body = { rows: changed.map((r) => ({ id: r.id, provider: r.provider, model: r.model.trim(), name: r.cells.name.trim(), contextTokens: num(r.cells.contextTokens), maxOutput: num(r.cells.maxOutput), price: priceOf(r.cells) })) };
      const { models: next } = await api<{ models: ModelView[] }>('PUT', '/api/admin/models', body);
      setRows(rowsOf(next)); onChanged(next); setNote(tr('Saved.'));
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  const drop = async (r: Row) => {
    if (!r.id) { setRows(rows.filter((x) => x.key !== r.key)); return; }
    try { const { models: next } = await api<{ models: ModelView[] }>('DELETE', `/api/admin/models/${r.id}`); onChanged(next); setRows(rows.filter((x) => x.key !== r.key)); } catch (e) { setError(errorText(e)); }
  };
  const close = () => { if (changed.length) setLeaving(true); else onClose(); };
  let at = -1;
  return (
    <Dialog title={tr('Price table')} wide onClose={close}>
      <div className="model-sheet">
        <p className="muted small">{tr('US dollars per million tokens. An empty cached or cache write price counts like input. A changed price applies at once, also for models in use; earlier answers keep the price of their day.')}</p>
        <div className="sheet-scroll"><table ref={table}>
          <thead><tr><th rowSpan={2} className="stick">{tr('Model')}</th><th colSpan={3} /><th colSpan={6} className="edge">{tr('Price')}</th><th colSpan={5}>{tr('Long prompts')}</th><th /></tr>
            <tr>{COLUMNS.map(([k, label]) => <Fragment key={k}>{k === 'input' && <th className="edge">{tr('Last update')}</th>}<th className={k === 'longFrom' ? 'edge' : ''}>{label}</th></Fragment>)}<th /></tr></thead>
          {order.map((p) => (
            <tbody key={p.id}>
              <tr className="group"><th className="stick" scope="rowgroup">{p.name}</th><td colSpan={COLUMNS.length + 2}><button type="button" className="linklike small" onClick={() => add(p.id)}>{tr('Add row')}</button>{p.id === 'openrouter' && <button type="button" className="linklike small sheet-find" onClick={() => setFinding(true)}>{tr('Find a model')}</button>}</td></tr>
              {p.rows.map((r) => {
                at += 1;
                const row = at;
                return (
                  <tr key={r.key} className={isChanged(r) ? 'changed' : ''}>
                    <th className="stick" scope="row">{r.was ? <><span className="sheet-model">{r.model}</span>{r.was.enabled && <span className="sheet-used" title={tr('Project owners can use it')}>{tr('available')}</span>}</>
                      : <input data-model={r.key} value={r.model} placeholder={tr('model, as the provider writes it')} aria-label={tr('Model')} onChange={(e) => setRows(rows.map((x) => (x.key === r.key ? { ...x, model: e.target.value } : x)))} />}</th>
                    {COLUMNS.map(([k, label, kind], col) => (
                      <Fragment key={k}>{k === 'input' && <td className="edge when">{r.was?.lastUpdate ? formatDate(r.was.lastUpdate) : ''}</td>}<td className={k === 'longFrom' ? 'edge' : ''}>
                        <input data-cell={`${row}:${col}`} className={kind + (wrong(kind, r.cells[k]) ? ' wrong' : '')} inputMode={kind === 'text' ? 'text' : 'decimal'} value={r.cells[k]} aria-label={`${r.model || tr('New model')}: ${label}`}
                          onChange={(e) => put(r.key, { [k]: e.target.value })} onKeyDown={(e) => move(e, row, col)} onPaste={(e) => paste(e, row, col)} onFocus={(e) => e.currentTarget.select()} /></td></Fragment>))}
                    <td>{!r.was?.enabled && <button type="button" className="icon-x" aria-label={tr('Delete {0}', r.model || tr('the new row'))} title={tr('Delete')} onClick={() => (r.id ? setRemoving(r) : void drop(r))}>×</button>}</td>
                  </tr>);
              })}
            </tbody>))}
        </table></div>
        <Message text={error} onClose={() => setError('')} />
        <div className="sheet-foot"><span className="muted small grow" role="status">{note}</span>
          <button type="button" onClick={close}>{tr('Close')}</button>
          <button type="button" className="primary" disabled={!changed.length || busy || changed.some((r) => COLUMNS.some(([k, , kind]) => wrong(kind, r.cells[k])))} onClick={() => void save()}>{changed.length ? (changed.length === 1 ? tr('Save {0} row', changed.length) : tr('Save {0} rows', changed.length)) : tr('Save')}</button></div>
      </div>
      {finding && <FindModel onClose={() => setFinding(false)} onTake={(m) => {
        setFinding(false); setNote('');
        if (rows.some((x) => x.provider === 'openrouter' && x.model === m.model)) { setError(tr('{0} is already in the table.', m.name)); return; }
        setRows([...rows, { key: `new${fresh.current++}`, provider: 'openrouter', model: m.model, was: null, cells: cellsOf({ name: m.name, contextTokens: m.contextTokens, maxOutput: m.maxOutput, price: m.price }) }]);
      }} />}
      {leaving && <Confirm title={tr('Unsaved changes')} danger confirmLabel={tr('Discard')} message={(changed.length === 1 ? tr('{0} changed row is not saved.', changed.length) : tr('{0} changed rows are not saved.', changed.length))} onConfirm={async () => onClose()} onClose={() => setLeaving(false)} />}
      {removing && <Confirm title={tr('Delete model')} danger confirmLabel={tr('Delete')} message={tr('Delete {0} and its prices from the table?', removing.cells.name || removing.model)} onConfirm={() => drop(removing)} onClose={() => setRemoving(null)} />}
    </Dialog>);
}
const rowsOf = (models: ModelView[]): Row[] => models.map((m) => ({ key: m.id, id: m.id, provider: m.provider, model: m.model, cells: cellsOf(m), was: m }));

/** OpenRouter has hundreds of models: they are searched in its public list, which also gives the prices. */
function FindModel({ onTake, onClose }: { onTake: (m: OpenRouterModel) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<OpenRouterModel[] | null>(null);
  const [error, setError] = useState('');
  const search = async () => { setError(''); try { setFound((await api<{ models: OpenRouterModel[] }>('GET', `/api/admin/models/openrouter?q=${encodeURIComponent(q)}`)).models); } catch (e) { setError(errorText(e)); } };
  return (
    <Dialog title={tr('Find an OpenRouter model')} onClose={onClose}>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void search(); }}><input autoFocus placeholder={tr('Part of its name')} value={q} onChange={(e) => setQ(e.target.value)} /><button className="primary">{tr('Search')}</button></form>
      <Message text={error} onClose={() => setError('')} />
      {found && <div className="found">{found.map((m) => <div key={m.model} className="row"><span className="grow">{m.name} <span className="muted small">{tr('{0} in, {1} out', formatRate(m.price.input), formatRate(m.price.output))}</span></span><button type="button" onClick={() => onTake(m)}>{tr('Use')}</button></div>)}{!found.length && <p className="muted">{tr('No model found.')}</p>}</div>}
      <div className="row end"><button type="button" onClick={onClose}>{tr('Cancel')}</button></div>
    </Dialog>);
}

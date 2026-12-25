// Administration, AI models (Bible, decision log 2026-12-25): the models project owners can choose from, and what they cost.
import { useCallback, useEffect, useState } from 'react';
import { LLM_PROVIDERS, formatMoney, llmProviderName, type LlmProviderId, type Price, type Rates } from '../../src/shared/llm.ts';
import type { DatedPrice, ModelView } from '../../src/server/models.ts';
import type { OpenRouterModel } from '../../src/llm/openrouter.ts';
import { api } from './api.ts';
import { ModelSheet } from './ModelSheet.tsx';
import { Confirm, Dialog, Message, errorText } from './ui.tsx';

/** The price form holds text, so that a field can be empty while it is typed. */
interface RatesText { input: string; cached: string; cacheWrite: string; output: string }
interface PriceText extends RatesText { webSearch: string; longFrom: string; long: RatesText }
const show = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
const ratesText = (r?: Rates | null): RatesText => ({ input: show(r?.input), cached: show(r?.cached), cacheWrite: show(r?.cacheWrite), output: show(r?.output) });
const priceText = (p?: Price | null): PriceText => ({ ...ratesText(p), webSearch: show(p?.webSearch), longFrom: show(p?.longFrom), long: ratesText(p?.long) });
const num = (s: string) => (s.trim() === '' ? null : Number(s.trim().replace(',', '.')));
const readRates = (r: RatesText) => ({ input: num(r.input), cached: num(r.cached), cacheWrite: num(r.cacheWrite), output: num(r.output) });
const readPrice = (p: PriceText) => ({ ...readRates(p), webSearch: num(p.webSearch), longFrom: num(p.longFrom), ...(p.longFrom.trim() ? { long: readRates(p.long) } : {}) });
const day = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
/** The start of a day chosen in the form, in the admin's own time. */
const startOf = (d: string) => (d ? new Date(`${d}T00:00:00`).toISOString() : undefined);

const RATE_FIELDS: [keyof RatesText, string][] = [['input', 'Input'], ['cached', 'Cached input'], ['cacheWrite', 'Cache write'], ['output', 'Output']];
function RatesFields({ value, onChange, required = true }: { value: RatesText; onChange: (r: RatesText) => void; required?: boolean }) {
  return <div className="rate-fields">{RATE_FIELDS.map(([k, label]) => (
    <label key={k}>{label}<input inputMode="decimal" value={value[k]} required={required && (k === 'input' || k === 'output')} placeholder={k === 'cached' || k === 'cacheWrite' ? 'as input' : ''}
      onChange={(e) => onChange({ ...value, [k]: e.target.value })} /></label>))}</div>;
}
function PriceFields({ value, onChange }: { value: PriceText; onChange: (p: PriceText) => void }) {
  return <>
    <div className="rate-fields">
      <label>1,000 web searches, in $<input inputMode="decimal" value={value.webSearch} onChange={(e) => onChange({ ...value, webSearch: e.target.value })} /></label>
      <label>Long prompts, from (tokens)<input inputMode="numeric" value={value.longFrom} placeholder="no other price" onChange={(e) => onChange({ ...value, longFrom: e.target.value })} /></label>
    </div>
    <h3>Per million tokens, in $</h3>
    <RatesFields value={value} onChange={(r) => onChange({ ...value, ...r })} />
    {value.longFrom.trim() && <><h3>Long prompts, per million tokens, in $</h3><RatesFields value={value.long} onChange={(long) => onChange({ ...value, long })} /></>}
  </>;
}

const Rate = ({ p, k }: { p: DatedPrice | null; k: keyof Rates }) => (
  <td className="num" title={p?.long ? `${formatMoney(p.long[k] ?? p.long.input, p.currency)} for prompts over ${p.longFrom!.toLocaleString()} tokens` : undefined}>{!p ? '—' : p[k] === null ? <span className="muted">as input</span> : formatMoney(p[k]!, p.currency)}{p?.long && p[k] !== null ? <span className="muted">*</span> : null}</td>);

export function AdminModels() {
  const [models, setModels] = useState<ModelView[]>([]);
  const [message, setMessage] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ModelView | null>(null);
  const [removing, setRemoving] = useState<ModelView | null>(null);
  const load = useCallback(async () => { try { setModels((await api<{ models: ModelView[] }>('GET', '/api/admin/models')).models); } catch (e) { setMessage(errorText(e)); } }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (fn: () => Promise<unknown>) => { setMessage(''); try { await fn(); await load(); } catch (e) { setMessage(errorText(e)); } };
  return (
    <section className="card">
      <h2 className="card-head"><span>AI models</span></h2>
      <p className="muted">Project owners choose their assistants' models from this list and set the keys themselves. Prices are per million tokens, in US dollars.</p>
      <Message text={message} onClose={() => setMessage('')} />
      {models.length > 0 && <div className="table-scroll"><table className="table models-table">
        <thead><tr><th>Model</th><th>Input</th><th>Cached</th><th>Cache write</th><th>Output</th><th /></tr></thead>
        <tbody>{models.map((m) => (
          <tr key={m.id} className={m.enabled ? '' : 'disabled-row'}>
            <td><strong>{m.name}</strong><div className="muted small">{llmProviderName(m.provider)} · {m.model}</div>
              {m.later.map((p) => <div key={p.id} className="small">From {day(p.validFrom)}: {formatMoney(p.input, p.currency)} in, {formatMoney(p.output, p.currency)} out</div>)}</td>
            <Rate p={m.price} k="input" /><Rate p={m.price} k="cached" /><Rate p={m.price} k="cacheWrite" /><Rate p={m.price} k="output" />
            <td className="actions"><div className="row end">
              <button onClick={() => setEditing(m)}>Edit</button>
              <button onClick={() => void act(() => api('PATCH', `/api/admin/models/${m.id}`, { enabled: !m.enabled }))}>{m.enabled ? 'Disable' : 'Enable'}</button>
              <button className="danger" onClick={() => setRemoving(m)}>Remove</button>
            </div></td>
          </tr>))}</tbody></table></div>}
      {models.some((m) => m.price?.long) && <p className="muted small">* Long prompts cost more: point at the price to see it.</p>}
      <div className="row"><button className="primary" onClick={() => setAdding(true)}>Add model</button></div>
      {adding && <AddModel onPrices={() => void load()} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void load(); }} />}
      {editing && <EditModel model={editing} onClose={() => setEditing(null)} onSaved={(m) => { setEditing(m); void load(); }} />}
      {removing && <Confirm title="Remove model" danger confirmLabel="Remove" message={`Remove ${removing.name} and its prices? To keep it for later, disable it instead.`}
        onConfirm={() => act(() => api('DELETE', `/api/admin/models/${removing.id}`))} onClose={() => setRemoving(null)} />}
    </section>);
}

function AddModel({ onPrices, onClose, onSaved }: { onPrices: () => void; onClose: () => void; onSaved: () => void }) {
  const [provider, setProvider] = useState<LlmProviderId>('anthropic');
  const [model, setModel] = useState('');
  const [name, setName] = useState('');
  const [context, setContext] = useState('');
  const [output, setOutput] = useState('');
  const [price, setPrice] = useState(priceText());
  const [later, setLater] = useState<(Price & { from?: string })[]>([]);
  const [error, setError] = useState('');
  // The known models with their prices come from the price table (ModelSheet.tsx).
  const [table, setTable] = useState<ModelView[] | null>(null);
  const [sheet, setSheet] = useState(false);
  useEffect(() => { void api<{ models: ModelView[] }>('GET', '/api/admin/model-sheet').then((r) => setTable(r.models), (e) => setError(errorText(e))); }, []);
  const known = (table ?? []).filter((s) => s.provider === provider && !s.added);
  const chosen = known.find((s) => s.model === model);
  const fill = (id: string, from = known) => {
    const s = from.find((x) => x.model === id);
    if (!s) return;
    setModel(s.model); setName(s.name); setContext(show(s.contextTokens)); setOutput(show(s.maxOutput));
    setPrice(priceText(s.price)); setLater(s.later.map((p) => ({ ...p, from: p.validFrom })));
  };
  // OpenRouter has hundreds of models: they are searched in its public list, which also gives the prices.
  const [q, setQ] = useState('');
  const [found, setFound] = useState<OpenRouterModel[] | null>(null);
  const search = async () => { setError(''); try { setFound((await api<{ models: OpenRouterModel[] }>('GET', `/api/admin/models/openrouter?q=${encodeURIComponent(q)}`)).models); } catch (e) { setError(errorText(e)); } };
  const take = (m: OpenRouterModel) => { setModel(m.model); setName(m.name); setContext(show(m.contextTokens)); setOutput(show(m.maxOutput)); setPrice(priceText(m.price)); setLater([]); setFound(null); };
  const save = async () => {
    try {
      await api('POST', '/api/admin/models', { provider, model, name, contextTokens: num(context), maxOutput: num(output),
        prices: [readPrice(price), ...later] });
      onSaved();
    } catch (e) { setError(errorText(e)); }
  };
  return (
    <Dialog title="Add model" wide onClose={onClose}>
      <form className="model-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="rate-fields">
          <label>Provider<select value={provider} onChange={(e) => { setProvider(e.target.value as LlmProviderId); setLater([]); }}>{LLM_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          {known.length > 0 && <label>Fill in a known model<select value="" onChange={(e) => fill(e.target.value)}><option value="">Choose…</option>{known.map((s) => <option key={s.model} value={s.model}>{s.name}</option>)}</select></label>}
        </div>
        {provider === 'openrouter' && <>
          <div className="row"><input placeholder="Search OpenRouter's models" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void search(); } }} />
            <button type="button" onClick={() => void search()}>Search</button></div>
          {found && <div className="found">{found.map((m) => <div key={m.model} className="row"><span className="grow">{m.name} <span className="muted small">{formatMoney(m.price.input, 'USD')} in, {formatMoney(m.price.output, 'USD')} out</span></span><button type="button" onClick={() => take(m)}>Use</button></div>)}{!found.length && <p className="muted">No model found.</p>}</div>}
        </>}
        <div className="rate-fields">
          <label>Model, as the provider writes it<input value={model} required onChange={(e) => setModel(e.target.value)} placeholder={known[0]?.model} autoComplete="off" /></label>
          <label>Name shown<input value={name} required maxLength={100} onChange={(e) => setName(e.target.value)} /></label>
        </div>
        <div className="rate-fields">
          <label>Context (tokens)<input inputMode="numeric" value={context} placeholder="not known" onChange={(e) => setContext(e.target.value)} /></label>
          <label>Longest answer (tokens)<input inputMode="numeric" value={output} placeholder="not known" onChange={(e) => setOutput(e.target.value)} /></label>
        </div>
        <PriceFields value={price} onChange={setPrice} />
        {later.map((p, i) => <p key={i} className="small">From {day(p.from!)}: {formatMoney(p.input, p.currency)} in, {formatMoney(p.output, p.currency)} out <button type="button" className="linklike" onClick={() => setLater(later.filter((_, j) => j !== i))}>leave out</button></p>)}
        <p className="muted small">{chosen?.lastUpdate && `Last price update ${day(chosen.lastUpdate)}. `}<button type="button" className="price-link" disabled={!table} onClick={() => setSheet(true)}>Click here to update price table</button></p>
        <Message text={error} onClose={() => setError('')} />
        <div className="row end"><button type="button" onClick={onClose}>Cancel</button><button className="primary">Add model</button></div>
      </form>
      {sheet && table && <ModelSheet models={table} onClose={() => setSheet(false)} onChanged={(next) => { setTable(next); onPrices(); if (model) fill(model, next.filter((s) => s.provider === provider && !s.added)); }} />}
    </Dialog>);
}

function EditModel({ model, onClose, onSaved }: { model: ModelView; onClose: () => void; onSaved: (m: ModelView) => void }) {
  const [name, setName] = useState(model.name);
  const [context, setContext] = useState(show(model.contextTokens));
  const [output, setOutput] = useState(show(model.maxOutput));
  const [price, setPrice] = useState(priceText(model.price));
  const [from, setFrom] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<ModelView>, done: string) => { setError(''); setNote(''); try { onSaved(await fn()); setNote(done); } catch (e) { setError(errorText(e)); } };
  return (
    <Dialog title={model.name} wide onClose={onClose}>
      <p className="muted small">{llmProviderName(model.provider)} · {model.model}</p>
      <form className="model-form" onSubmit={(e) => { e.preventDefault(); void run(() => api('PATCH', `/api/admin/models/${model.id}`, { name, contextTokens: num(context), maxOutput: num(output) }), 'Saved.'); }}>
        <div className="rate-fields">
          <label>Name shown<input value={name} required maxLength={100} onChange={(e) => setName(e.target.value)} /></label>
          <label>Context (tokens)<input inputMode="numeric" value={context} placeholder="not known" onChange={(e) => setContext(e.target.value)} /></label>
          <label>Longest answer (tokens)<input inputMode="numeric" value={output} placeholder="not known" onChange={(e) => setOutput(e.target.value)} /></label>
        </div>
        <div className="row end"><button className="primary">Save</button></div>
      </form>
      <form className="model-form" onSubmit={(e) => { e.preventDefault(); void run(() => api('POST', `/api/admin/models/${model.id}/prices`, { ...readPrice(price), from: startOf(from) }), 'The price was set.'); }}>
        <h3>New price</h3>
        <PriceFields value={price} onChange={setPrice} />
        <label className="price-from">Valid from<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><span className="muted small">Empty: from now on. Earlier answers keep the price of their day.</span></label>
        {model.later.map((p) => <p key={p.id} className="small">Already set, from {day(p.validFrom)}: {formatMoney(p.input, p.currency)} in, {formatMoney(p.output, p.currency)} out <button type="button" className="linklike" onClick={() => void run(() => api('DELETE', `/api/admin/models/${model.id}/prices/${p.id}`), 'The later price was removed.')}>remove</button></p>)}
        <div className="row end"><button className="primary">Set price</button></div>
      </form>
      {note && <p className="muted small" role="status">{note}</p>}
      <Message text={error} onClose={() => setError('')} />
      <div className="row end"><button onClick={onClose}>Close</button></div>
    </Dialog>);
}

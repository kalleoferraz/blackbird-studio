// Administration, AI models (Bible, decision log 2026-12-25): every known model, and which of them project owners can use.
import { tr } from './i18n.ts';
import { useEffect, useState } from 'react';
import { LLM_PROVIDERS, formatRate } from '../../src/shared/llm.ts';
import type { ModelView } from '../../src/server/models.ts';
import { api } from './api.ts';
import { formatDate } from './format.ts';
import { ModelSheet } from './ModelSheet.tsx';
import { Message, errorText } from './ui.tsx';

/** The price table's first group of prices (ModelSheet.tsx), to read only. */
const PRICES = [['input', tr('Input')], ['cached', tr('Cached')], ['cacheWrite', tr('Cache write')], ['output', tr('Output')], ['webSearch', tr('1,000 searches')]] as const;

export function AdminModels() {
  const [models, setModels] = useState<ModelView[] | null>(null);
  const [sheet, setSheet] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => { void api<{ models: ModelView[] }>('GET', '/api/admin/models').then((r) => setModels(r.models), (e) => setMessage(errorText(e))); }, []);
  const allow = async (m: ModelView, enabled: boolean) => {
    setMessage('');
    const mark = (on: boolean) => setModels((all) => all && all.map((x) => (x.id === m.id ? { ...x, enabled: on } : x)));
    mark(enabled);
    try { await api('PATCH', `/api/admin/models/${m.id}`, { enabled }); } catch (e) { mark(!enabled); setMessage(errorText(e)); }
  };
  return (
    <section className="card">
      <h2 className="card-head"><span>{tr('AI models')}</span></h2>
      <p className="muted">{tr('Project owners can use the ticked models for their assistants, with their own keys. Prices are in US dollars per million tokens.')}</p>
      <Message text={message} onClose={() => setMessage('')} />
      {models && <div className="table-scroll"><table className="table models-table">
        <thead><tr><th rowSpan={2}>{tr('Available')}</th><th rowSpan={2}>{tr('Model')}</th><th rowSpan={2}>{tr('Last price update')}</th><th colSpan={PRICES.length} className="group">{tr('Price')}</th></tr>
          <tr>{PRICES.map(([k, label]) => <th key={k} className="amount">{label}</th>)}</tr></thead>
        {LLM_PROVIDERS.map((p) => ({ ...p, mine: models.filter((m) => m.provider === p.id) })).filter((p) => p.mine.length > 0).map((p) => (
          <tbody key={p.id}>
            <tr className="provider"><th colSpan={3 + PRICES.length} scope="rowgroup">{p.name}</th></tr>
            {p.mine.map((m) => (
              <tr key={m.id}>
                <td><input type="checkbox" id={`model-${m.id}`} checked={m.enabled} disabled={!m.price} aria-label={tr('{0} is available', m.name)} onChange={(e) => void allow(m, e.target.checked)} /></td>
                <td><label htmlFor={`model-${m.id}`}>{m.name}</label></td>
                <td>{m.lastUpdate ? formatDate(m.lastUpdate) : ''}</td>
                {PRICES.map(([k]) => <td key={k} className="amount">{m.price && (m.price[k] === null ? <span className="muted" title={k === 'webSearch' ? tr('Not set') : tr('Charged like input')}>–</span> : formatRate(m.price[k]!))}</td>)}
              </tr>))}
          </tbody>))}
      </table></div>}
      <button type="button" className="primary" disabled={!models} onClick={() => setSheet(true)}>{tr('Update pricing…')}</button>
      {sheet && models && <ModelSheet models={models} onChanged={setModels} onClose={() => setSheet(false)} />}
    </section>);
}

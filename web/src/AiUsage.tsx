// What the assistants cost: for the project's owner, whose AI accounts pay (Bible, decision log 2026-12-25).
import { numberLocale, tr } from './i18n.ts';
import { useEffect, useMemo, useState } from 'react';
import { formatMoney } from '../../src/shared/llm.ts';
import type { ProjectCosts, UsageRow, UsageView } from '../../src/server/spending.ts';
import type { Limits } from '../../src/server/prompts.ts';
import { api } from './api.ts';
import { Dialog, Message, errorText } from './ui.tsx';

type By = 'member' | 'assistant' | 'project' | 'model';
const BY: [By, string][] = [['member', tr('Person')], ['assistant', tr('Assistant')], ['project', tr('Project')], ['model', tr('Model')]];
const nameOf = (r: UsageRow, by: By) => (by === 'model' ? r.model : r[by]) ?? (by === 'member' ? tr('Someone who left') : tr('Removed'));
const keyOf = (r: UsageRow, by: By) => (by === 'member' ? r.userId : by === 'assistant' ? r.assistantId : by === 'project' ? r.projectId : r.model) ?? nameOf(r, by);
export const months = () => { const now = new Date(); return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7)); };
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(numberLocale() === 'en-US' ? 'en-GB' : numberLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });

export const MonthSelect = ({ value, onChange }: { value: string; onChange: (month: string) => void }) =>
  <select aria-label={tr('Month')} value={value} onChange={(e) => onChange(e.target.value)}>{months().map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select>;

/** How much of the month's limit is spent; nothing without a limit. */
export function LimitBar({ spent, limit }: { spent: number; limit: number | undefined }) {
  if (limit === undefined) return null;
  const share = limit > 0 ? Math.min(1, spent / limit) : 1;
  return <><p className="muted small">{tr('of your ${0} monthly limit', limit)}</p>
    <div className="ai-costs-bar" role="img" aria-label={tr('{0}% of the limit', Math.round(share * 100))}><i className={share >= 1 ? 'full' : share >= .8 ? 'high' : ''} style={{ width: `${share * 100}%` }} /></div></>;
}

/** The costs in a table, by person, assistant, project or model. */
function UsageTable({ rows: all, ways }: { rows: UsageRow[]; ways: By[] }) {
  const [by, setBy] = useState<By>('member');
  const rows = useMemo(() => {
    const out = new Map<string, { name: string; prompts: number; cost: number }>();
    for (const r of all) { const k = keyOf(r, by), o = out.get(k) ?? { name: nameOf(r, by), prompts: 0, cost: 0 }; o.prompts += r.prompts; o.cost += r.cost; out.set(k, o); }
    return [...out.values()].sort((a, b) => b.cost - a.cost);
  }, [all, by]);
  return <>
    <div className="ai-chips" role="group" aria-label={tr('Show the costs by')}>{BY.filter(([k]) => ways.includes(k)).map(([k, name]) => <button key={k} type="button" className={'ai-chip' + (by === k ? ' on' : '')} aria-pressed={by === k} onClick={() => setBy(k)}>{name}</button>)}</div>
    <table className="table"><thead><tr><th>{BY.find(([k]) => k === by)![1]}</th><th className="amount">{tr('Prompts')}</th><th className="amount">{tr('Cost')}</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><td>{r.name}</td><td className="amount">{r.prompts}</td><td className="amount">{formatMoney(r.cost, 'USD')}</td></tr>)}</tbody></table></>;
}

/** On the Project Overview, for its owner, when chosen in Account settings: what this project cost. */
export function ProjectCostsCard({ projectId }: { projectId: string }) {
  const [month, setMonth] = useState(months()[0]!);
  const [view, setView] = useState<ProjectCosts | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true;
    setError('');
    void api<ProjectCosts>('GET', `/api/projects/${projectId}/ai-costs?month=${month}`).then((v) => { if (on) setView(v); }, (e) => { if (on) setError(errorText(e)); });
    return () => { on = false; };
  }, [projectId, month]);
  const shown = view?.month === month ? view : null;
  return (
    <section className="card ai-costs-card"><h2>{tr('AI costs')}</h2>
      <div className="ai-costs"><section>
        <div className="ai-costs-head"><h3>{tr('Spent in')}</h3><MonthSelect value={month} onChange={setMonth} /><b className="ai-costs-sum">{shown ? formatMoney(shown.spent.USD ?? 0, 'USD') : '…'}</b></div>
        <div className="ai-costs-head muted"><span>{tr('Since the beginning')}</span><span className="ai-costs-ever">{view ? formatMoney(view.total.USD ?? 0, 'USD') : '…'}</span></div>
        {error && <p className="error small">{error}</p>}
        {shown && (shown.rows.length ? <UsageTable rows={shown.rows} ways={['member', 'assistant', 'model']} /> : <p className="muted">{tr('Nobody asked an assistant anything here in {0}.', monthName(month))}</p>)}
        <p className="muted small">{tr("Only you see this, as the project's owner. To hide it, turn off prices in Account settings, under Spending.")}</p>
      </section></div>
    </section>);
}

/** The owner's monthly limit for the assistants. */
export function LimitForm({ limits, onSaved }: { limits: Limits; onSaved: (l: Limits) => void }) {
  const [limit, setLimit] = useState(limits.USD === undefined ? '' : String(limits.USD));
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const save = async () => {
    setError(''); setNote('');
    const t = limit.replace('$', '').trim().replace(',', '.'), body = t ? { USD: Number(t) } : {};
    try { await api('PUT', '/api/me/ai-limits', body); setNote(t ? tr('Limit saved.') : tr('No limit any more.')); onSaved(body); } catch (e) { setError(errorText(e)); }
  };
  return (
    <section>
      <h3>{tr('Monthly limit')}</h3>
      <p className="muted">{tr('When this amount is spent, nobody can ask the assistants anything in your projects until the next month. Leave it empty for no limit.')}</p>
      <form className="ai-costs-limit" onSubmit={(e) => { e.preventDefault(); void save(); }}><span>$</span><input inputMode="decimal" aria-label={tr('Monthly limit in US dollars')} placeholder={tr('no limit')} value={limit} onChange={(e) => { setLimit(e.target.value); setNote(''); }} /><button className="primary">{tr('Save limit')}</button>{note && <span className="muted small" role="status">{note}</span>}</form>
      <Message text={error} onClose={() => setError('')} />
    </section>);
}

export function UsageDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [month, setMonth] = useState(months()[0]!);
  const [view, setView] = useState<UsageView | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    void api<UsageView>('GET', `/api/projects/${projectId}/ai-usage?month=${month}`).then(setView, (e) => setError(errorText(e)));
  }, [projectId, month]);
  const spent = view?.spent.USD ?? 0, cap = view?.limits.USD, now = month === months()[0];
  return (
    <Dialog title={tr('AI costs')} wide onClose={onClose}>
      <div className="ai-costs">
        <p className="muted">{tr('Your AI accounts pay for every prompt in the projects you own, whoever sends it.')}</p>
        <section>
          <div className="ai-costs-head"><h3>{tr('Spent in')}</h3><MonthSelect value={month} onChange={setMonth} />
            <b className="ai-costs-sum">{formatMoney(spent, 'USD')}</b></div>
          {now && <LimitBar spent={spent} limit={cap} />}
          {view && !view.rows.length && <p className="muted">{tr('Nobody asked an assistant anything in {0}.', monthName(month))}</p>}
          {view && view.rows.length > 0 && <UsageTable rows={view.rows} ways={['member', 'assistant', 'project', 'model']} />}
        </section>
        {view && <LimitForm limits={view.limits} onSaved={(limits) => setView({ ...view, limits })} />}
        <Message text={error} onClose={() => setError('')} />
        <div className="row end"><button type="button" onClick={onClose}>{tr('Close')}</button></div>
      </div>
    </Dialog>);
}

// What the assistants cost: for the project's owner, whose AI accounts pay (Bible, decision log 2026-12-25).
import { useEffect, useMemo, useState } from 'react';
import { formatMoney } from '../../src/shared/llm.ts';
import type { UsageRow, UsageView } from '../../src/server/threads.ts';
import { api } from './api.ts';
import { Dialog, Message, errorText } from './ui.tsx';

type By = 'member' | 'assistant' | 'project' | 'model';
const BY: [By, string][] = [['member', 'Person'], ['assistant', 'Assistant'], ['project', 'Project'], ['model', 'Model']];
const nameOf = (r: UsageRow, by: By) => (by === 'model' ? r.model : r[by]) ?? (by === 'member' ? 'Someone who left' : 'Removed');
const keyOf = (r: UsageRow, by: By) => (by === 'member' ? r.userId : by === 'assistant' ? r.assistantId : by === 'project' ? r.projectId : r.model) ?? nameOf(r, by);
const months = () => { const now = new Date(); return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7)); };
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function UsageDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [month, setMonth] = useState(months()[0]!);
  const [by, setBy] = useState<By>('member');
  const [view, setView] = useState<UsageView | null>(null);
  const [limit, setLimit] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    void api<UsageView>('GET', `/api/projects/${projectId}/ai-usage?month=${month}`).then((v) => { setView(v); setLimit(v.limits.USD === undefined ? '' : String(v.limits.USD)); }, (e) => setError(errorText(e)));
  }, [projectId, month]);
  const rows = useMemo(() => {
    const out = new Map<string, { name: string; prompts: number; cost: number }>();
    for (const r of view?.rows ?? []) { const k = keyOf(r, by), o = out.get(k) ?? { name: nameOf(r, by), prompts: 0, cost: 0 }; o.prompts += r.prompts; o.cost += r.cost; out.set(k, o); }
    return [...out.values()].sort((a, b) => b.cost - a.cost);
  }, [view, by]);
  const spent = view?.spent.USD ?? 0, cap = view?.limits.USD, now = month === months()[0], share = cap ? Math.min(1, spent / cap) : 0;
  const save = async () => {
    setError(''); setNote('');
    const t = limit.replace('$', '').trim().replace(',', '.'), body = t ? { USD: Number(t) } : {};
    try { await api('PUT', '/api/me/ai-limits', body); setNote(t ? 'Limit saved.' : 'No limit any more.'); setView((v) => v && { ...v, limits: body }); } catch (e) { setError(errorText(e)); }
  };
  return (
    <Dialog title="AI costs" wide onClose={onClose}>
      <div className="ai-costs">
        <p className="muted">Your AI accounts pay for every prompt in the projects you own, whoever sends it.</p>
        <section>
          <div className="ai-costs-head"><h3>Spent in</h3><select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)}>{months().map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select>
            <b className="ai-costs-sum">{formatMoney(spent, 'USD')}</b>{now && cap !== undefined && <span className="muted">of your ${cap} limit</span>}</div>
          {now && cap !== undefined && <div className="ai-costs-bar" role="img" aria-label={`${Math.round(share * 100)}% of the limit`}><i className={share >= 1 ? 'full' : share >= .8 ? 'high' : ''} style={{ width: `${share * 100}%` }} /></div>}
          {view && !rows.length && <p className="muted">Nobody asked an assistant anything in {monthName(month)}.</p>}
          {rows.length > 0 && <>
            <div className="ai-chips" role="group" aria-label="Show the costs by">{BY.map(([k, name]) => <button key={k} type="button" className={'ai-chip' + (by === k ? ' on' : '')} aria-pressed={by === k} onClick={() => setBy(k)}>{name}</button>)}</div>
            <table className="table"><thead><tr><th>{BY.find(([k]) => k === by)![1]}</th><th className="amount">Prompts</th><th className="amount">Cost</th></tr></thead>
              <tbody>{rows.map((r, i) => <tr key={i}><td>{r.name}</td><td className="amount">{r.prompts}</td><td className="amount">{formatMoney(r.cost, 'USD')}</td></tr>)}</tbody></table></>}
        </section>
        <section>
          <h3>Monthly limit</h3>
          <p className="muted">When this amount is spent, nobody can ask the assistants anything until the next month. Leave it empty for no limit.</p>
          <form className="ai-costs-limit" onSubmit={(e) => { e.preventDefault(); void save(); }}><span>$</span><input inputMode="decimal" aria-label="Monthly limit in US dollars" placeholder="no limit" value={limit} onChange={(e) => { setLimit(e.target.value); setNote(''); }} /><button className="primary">Save limit</button>{note && <span className="muted small" role="status">{note}</span>}</form>
        </section>
        <Message text={error} onClose={() => setError('')} />
        <div className="row end"><button type="button" onClick={onClose}>Close</button></div>
      </div>
    </Dialog>);
}

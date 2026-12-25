// What the assistants cost: for the project's owner, whose accounts pay (Bible, decision log 2026-12-25).
import { useEffect, useMemo, useState } from 'react';
import { CURRENCIES, formatMoney, formatSum, type Currency } from '../../src/shared/llm.ts';
import type { UsageRow, UsageView } from '../../src/server/threads.ts';
import { api } from './api.ts';
import { Dialog, Message, errorText } from './ui.tsx';

type By = 'member' | 'assistant' | 'project' | 'model';
const BY: [By, string][] = [['member', 'Member'], ['assistant', 'Assistant'], ['project', 'Project'], ['model', 'Model']];
const nameOf = (r: UsageRow, by: By) => (by === 'model' ? r.model : r[by]) ?? (by === 'member' ? 'Someone who left' : 'Removed');
const months = () => { const now = new Date(); return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7)); };
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function UsageDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [month, setMonth] = useState(months()[0]!);
  const [all, setAll] = useState(false);
  const [by, setBy] = useState<By>('member');
  const [view, setView] = useState<UsageView | null>(null);
  const [limits, setLimits] = useState<Partial<Record<Currency, string>>>({});
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    void api<UsageView>('GET', `/api/projects/${projectId}/ai-usage?month=${month}`).then((v) => { setView(v); setLimits(Object.fromEntries(Object.entries(v.limits).map(([c, n]) => [c, String(n)]))); }, (e) => setError(errorText(e)));
  }, [projectId, month]);
  const rows = useMemo(() => {
    const out = new Map<string, { name: string; prompts: number; sums: Partial<Record<Currency, number>>; read: number; written: number }>();
    for (const r of view?.rows ?? []) {
      if (!all && r.projectId !== projectId) continue;
      const name = nameOf(r, by), key = (by === 'member' ? r.userId : by === 'assistant' ? r.assistantId : by === 'project' ? r.projectId : r.model) ?? name;
      const o = out.get(key) ?? { name, prompts: 0, sums: {}, read: 0, written: 0 };
      o.prompts += r.prompts; o.read += r.read; o.written += r.written; o.sums[r.currency] = (o.sums[r.currency] ?? 0) + r.cost;
      out.set(key, o);
    }
    return [...out.values()].sort((a, b) => Math.max(0, ...Object.values(b.sums)) - Math.max(0, ...Object.values(a.sums)));
  }, [view, all, by, projectId]);
  const total: Partial<Record<Currency, number>> = {};
  for (const r of rows) for (const [c, n] of Object.entries(r.sums)) total[c as Currency] = (total[c as Currency] ?? 0) + n;
  // The currencies the owner's models charge in, as far as they were used or limited; dollars otherwise.
  const shown = CURRENCIES.filter((c) => c === 'USD' || view?.spent[c] !== undefined || limits[c] !== undefined);
  const save = async () => {
    setError(''); setNote('');
    const body = Object.fromEntries(Object.entries(limits).filter(([, v]) => v?.trim()).map(([c, v]) => [c, Number(v!.replace(',', '.'))]));
    try { await api('PUT', '/api/me/ai-limits', body); setNote('Saved.'); setView((v) => v && { ...v, limits: body }); } catch (e) { setError(errorText(e)); }
  };
  return (
    <Dialog title="Consumption" wide onClose={onClose}>
      <div className="ai-options"><label>Month <select value={month} onChange={(e) => setMonth(e.target.value)}>{months().map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select></label>
        <label>By <select value={by} onChange={(e) => setBy(e.target.value as By)}>{BY.map(([k, n]) => <option key={k} value={k}>{n.toLowerCase()}</option>)}</select></label>
        <label><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> All my projects</label></div>
      {view && (rows.length ? <div className="table-scroll"><table className="table"><thead><tr><th>{BY.find(([k]) => k === by)![1]}</th><th>Prompts</th><th>Tokens read</th><th>Written</th><th>Cost</th></tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}><td>{r.name}</td><td className="ai-num">{r.prompts}</td><td className="ai-num">{r.read.toLocaleString()}</td><td className="ai-num">{r.written.toLocaleString()}</td><td className="ai-num">{formatSum(r.sums)}</td></tr>)}
          <tr><td><b>Total</b></td><td /><td /><td /><td className="ai-num"><b>{formatSum(total)}</b></td></tr></tbody></table></div> : <p className="muted">Nothing was asked in this month.</p>)}
      <form className="ai-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <h3>Monthly limit, for all your projects</h3>
        <div className="rate-fields">{shown.map((c) => <label key={c}>{c}<input inputMode="decimal" placeholder="no limit" value={limits[c] ?? ''} onChange={(e) => setLimits({ ...limits, [c]: e.target.value })} />
          <span className="muted small">{formatMoney(view?.spent[c] ?? 0, c)} spent in {monthName(month)}</span></label>)}</div>
        <p className="muted small">Once a limit is reached, no more prompts are sent to models that charge in this currency until the next month (UTC) begins. Answers under way are finished, so the total can end a little above. What was said, and whether in private, is not shown here.</p>
        <Message text={error} onClose={() => setError('')} />
        <div className="row end">{note && <span className="muted small" role="status">{note}</span>}<button type="button" onClick={onClose}>Close</button><button className="primary">Save limit</button></div>
      </form>
    </Dialog>);
}

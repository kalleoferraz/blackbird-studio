// What was sent for an answer and what came back, for developing the prompts (not in the live app; the project's owner alone).
import { useCosts } from './costs.tsx';
import { Spinner } from './Spinner.tsx';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { InputGuess, OutputCost, TraceView } from '../../src/server/trace.ts';
import { formatMoney } from '../../src/shared/llm.ts';
import { api } from './api.ts';
import { formatDateTime } from './format.ts';
import { Dialog, Message, errorText } from './ui.tsx';

export type Side = 'request' | 'response';

/** Data that came as text, such as the JSON of an answer, as the data it is. One that was cut off stays text. */
function opened(v: unknown): unknown {
  if (typeof v === 'string') {
    if (!/^\s*[{[]/.test(v)) return v;
    try { const x = JSON.parse(v) as unknown; return x && typeof x === 'object' ? opened(x) : v; } catch { return v; }
  }
  if (Array.isArray(v)) return v.map(opened);
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, opened(x)])) : v;
}

/** Data as names and values, with every text as it reads: its line breaks as line breaks. */
function Value({ v }: { v: unknown }): ReactNode {
  if (typeof v === 'string') return v.includes('\n') || v.length > 70 ? <pre className="trace-text">{v}</pre> : <span className="trace-str">{v === '' ? '(empty)' : v}</span>;
  if (v === null || typeof v !== 'object') return <span className="trace-lit">{String(v)}</span>;
  const entries = Array.isArray(v) ? v.map((x, i): [string, unknown] => [String(i + 1), x]) : Object.entries(v);
  if (!entries.length) return <span className="trace-lit">{Array.isArray(v) ? '[ ]' : '{ }'}</span>;
  return <div className={'trace-group' + (Array.isArray(v) ? ' list' : '')}>{entries.map(([k, x]) => <div key={k} className="trace-row"><span className="trace-key">{k}</span><Value v={x} /></div>)}</div>;
}

const count = (n: number) => `${n.toLocaleString('en-US')} tokens`;
type Parts = NonNullable<TraceView['parts']>;
const Texts = ({ parts }: { parts: Parts }) => <>{parts.map((p, i) => <div key={i} className="trace-part"><div className="trace-key">{p.title}<span className="muted"> · {count(p.tokens)}</span></div><pre className="trace-text">{p.text}</pre></div>)}</>;

/** The request in its two halves: what the provider keeps, and what is sent anew each time. */
function Input({ t }: { t: TraceView }) {
  if (!t.parts) return <Value v={t.request} />;
  const kept = t.parts.filter((p) => p.kept), fresh = t.parts.filter((p) => !p.kept);
  return <>
    <details className="trace-settings"><summary>Settings and answer format</summary><Value v={t.settings} /></details>
    {kept.length > 0 && <section className="trace-half kept"><header><b>Likely cached</b><span>{count(t.tokens.kept)}</span></header>
      <p className="small">First request: {count(t.tokens.kept)} written to the cache. Second request: {count(t.tokens.kept)} read from it.</p><Texts parts={kept} /></section>}
    <section className="trace-half"><header><b>Not cached</b><span>{count(t.tokens.fresh)}</span></header>
      <p className="small">First and second request: {count(t.tokens.fresh)} of plain input each.</p><Texts parts={fresh} /></section>
  </>;
}
/** The same in the JSON that was sent: everything up to the last kept text. */
function InputJson({ t, text }: { t: TraceView; text: string }) {
  const last = t.parts?.filter((p) => p.kept).at(-1), quoted = last && JSON.stringify(last.text), at = quoted ? text.indexOf(quoted) : -1, end = at < 0 ? 0 : at + quoted!.length;
  return <pre className="trace-json">{end > 0 && <mark>{text.slice(0, end)}</mark>}{text.slice(end)}</pre>;
}
function Sums({ t, side }: { t: TraceView; side: Side }) {
  const costs = useCosts();
  if (!costs) return null;
  const money = (x: number | null) => (x === null || !t.currency ? 'no price' : formatMoney(x, t.currency));
  if (side === 'response') {
    const line = (name: string, o: OutputCost, note = '') => <tr><th>{name}</th><td>{count(o.tokens)}{note}</td><td>{money(o.cost)}</td></tr>, r = t.output.reported;
    return <table className="trace-sums"><tbody>{line('Estimated output cost', t.output.estimated, ', visible text only')}
      {r && line('Reported output cost', r, r.reasoning === null ? ', with any hidden reasoning' : `, ${r.reasoning.toLocaleString('en-US')} of them hidden reasoning`)}</tbody></table>;
  }
  const row = (name: string, g: InputGuess | null) => g && <tr><th>{name}</th><td>{g.written.toLocaleString('en-US')}</td><td>{g.read.toLocaleString('en-US')}</td><td>{g.fresh.toLocaleString('en-US')}</td><td>{money(g.cost)}</td></tr>;
  if (!t.parts) return null;
  return <table className="trace-sums"><thead><tr><th>Estimated input cost</th><td>Cache, written</td><td>Cache, read</td><td>Not cached</td><td>Cost</td></tr></thead>
    <tbody>{row('First request', t.first)}{row('Second request', t.second)}{row('This one, expected', t.expected)}{row('This one, reported', t.reported)}</tbody></table>;
}

export function TraceDialog({ messageId, name, side, onSide, onClose }: { messageId: string; name: string; side: Side; onSide: (s: Side) => void; onClose: () => void }) {
  const [t, setT] = useState<TraceView | null>(null);
  const [json, setJson] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => { void api<TraceView>('GET', `/api/ai-messages/${messageId}/trace`).then(setT, (e) => setError(errorText(e))); }, [messageId]);
  // What was sent is shown as it was sent.
  const answer = useMemo(() => opened(t?.response), [t]), text = t ? JSON.stringify(side === 'response' ? answer : t.request, null, 2) : '';
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch (e) { setError(errorText(e)); } };
  const pick = (on: boolean, label: string, click: () => void) => <button key={label} type="button" className={'ai-chip' + (on ? ' on' : '')} aria-pressed={on} onClick={click}>{label}</button>;
  return (
    <Dialog title={`${side === 'request' ? 'Input' : 'Output'} · ${name}`} wide onClose={onClose}>
      <div className="trace-bar">{pick(side === 'request', 'Input', () => onSide('request'))}{pick(side === 'response', 'Output', () => onSide('response'))}
        <span className="grow" />{pick(!json, 'Readable', () => setJson(false))}{pick(json, 'JSON', () => setJson(true))}</div>
      <div className="trace-body" key={`${side}${json}`}>
        <Message text={error} onClose={() => { if (t) setError(''); else onClose(); }} />
        {!t && !error && <Spinner />}
        {t && (side === 'request' ? json ? <InputJson t={t} text={text} /> : <Input t={t} /> : json ? <pre className="trace-json">{text}</pre> : <Value v={answer} />)}
      </div>
      {t && <Sums t={t} side={side} />}
      <div className="row end"><span className="muted small grow">{t && `${t.model} · ${formatDateTime(t.at)} · kept for two weeks`}</span>
        <button type="button" disabled={!t} onClick={() => void copy()}>{copied ? 'Copied' : 'Copy JSON'}</button><button type="button" className="primary" onClick={onClose}>Close</button></div>
    </Dialog>);
}

// What was sent for an answer and what came back, for developing the prompts (not in the live app; the project's owner alone).
import { useEffect, useState, type ReactNode } from 'react';
import { api } from './api.ts';
import { formatDateTime } from './format.ts';
import { Dialog, Message, errorText } from './ui.tsx';

interface Trace { provider: string; model: string; at: string; request: unknown; response: unknown }
export type Side = 'request' | 'response';

/** Data as names and values, with every text as it reads: its line breaks as line breaks. */
function Value({ v }: { v: unknown }): ReactNode {
  if (typeof v === 'string') return v.includes('\n') || v.length > 70 ? <pre className="trace-text">{v}</pre> : <span className="trace-str">{v === '' ? '(empty)' : v}</span>;
  if (v === null || typeof v !== 'object') return <span className="trace-lit">{String(v)}</span>;
  const entries = Array.isArray(v) ? v.map((x, i): [string, unknown] => [String(i + 1), x]) : Object.entries(v);
  if (!entries.length) return <span className="trace-lit">{Array.isArray(v) ? '[ ]' : '{ }'}</span>;
  return <div className={'trace-group' + (Array.isArray(v) ? ' list' : '')}>{entries.map(([k, x]) => <div key={k} className="trace-row"><span className="trace-key">{k}</span><Value v={x} /></div>)}</div>;
}

export function TraceDialog({ messageId, name, side, onSide, onClose }: { messageId: string; name: string; side: Side; onSide: (s: Side) => void; onClose: () => void }) {
  const [t, setT] = useState<Trace | null>(null);
  const [json, setJson] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => { void api<Trace>('GET', `/api/ai-messages/${messageId}/trace`).then(setT, (e) => setError(errorText(e))); }, [messageId]);
  const text = t ? JSON.stringify(t[side], null, 2) : '';
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch (e) { setError(errorText(e)); } };
  const pick = (on: boolean, label: string, click: () => void) => <button key={label} type="button" className={'ai-chip' + (on ? ' on' : '')} aria-pressed={on} onClick={click}>{label}</button>;
  return (
    <Dialog title={`${side === 'request' ? 'Input' : 'Output'} · ${name}`} wide onClose={onClose}>
      <div className="trace-bar">{pick(side === 'request', 'Input', () => onSide('request'))}{pick(side === 'response', 'Output', () => onSide('response'))}
        <span className="grow" />{pick(!json, 'Readable', () => setJson(false))}{pick(json, 'JSON', () => setJson(true))}</div>
      <div className="trace-body" key={`${side}${json}`}>
        <Message text={error} onClose={() => { if (t) setError(''); else onClose(); }} />
        {!t && !error && <p className="muted">Loading…</p>}
        {t && (json ? <pre className="trace-json">{text}</pre> : <Value v={t[side]} />)}
      </div>
      <div className="row end"><span className="muted small grow">{t && `${t.model} · ${formatDateTime(t.at)} · kept for two weeks`}</span>
        <button type="button" disabled={!t} onClick={() => void copy()}>{copied ? 'Copied' : 'Copy JSON'}</button><button type="button" className="primary" onClick={onClose}>Close</button></div>
    </Dialog>);
}

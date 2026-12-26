// Pieces shared by the private chat and the shared threads: balloons' text and footers, what a prompt reads, amounts.
import { createPortal } from 'react-dom';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CURRENCIES, formatMoney, formatSum, type Currency } from '../../src/shared/llm.ts';
import type { MessageView } from '../../src/server/prompts.ts';
import type { PartRef } from '../../src/llm/refs.ts';
import { PartLinks, renderMd } from './md.tsx';
import { useNav, useStoreValue } from './playback.ts';
import type { Story } from './types.ts';

export type OpenPart = (p: { segmentId: string; cueId: string | null }) => void;
export type Refs = Record<string, PartRef>;
export const Dot = ({ colour }: { colour: string }) => <span className="ai-dot" style={{ background: colour }} aria-hidden="true" />;
export const LeadIcon = () => <svg className="ai-crown" viewBox="0 0 16 13" role="img" aria-label="Lead"><path d="M1 2.500l3.700 3L8 .8l3.300 4.700 3.700-3L13.600 12H2.400z" /></svg>;
export const pending = (m: Pick<MessageView, 'state'>) => m.state === 'waiting' || m.state === 'running';

/** Asked, but no word of the answer is there yet: a balloon of its own shows instead (Loading). */
export const silent = (m: Pick<MessageView, 'state' | 'text' | 'kind'>) => m.kind === 'assistant' && pending(m) && !m.text;
/** The balloon that stands for an answer until its first words come; then it goes, and the answer's own balloon takes its place. */
export function Loading({ name, colour, by, lead, others, onStop }: { name: string; colour: string; /** Names it above the balloon (not in a private chat). */ by?: boolean; lead?: boolean; /** The lead, while the others still answer. */ others?: boolean; onStop?: () => void }) {
  const [stopping, setStopping] = useState(false);
  const what = stopping ? 'Stopping…' : others ? 'Waiting for the others…' : '';
  return (
    <article className="ai-msg assistant loading" style={{ '--c': colour } as CSSProperties} role="status" aria-label={what || `${name} is answering`}>
      {by && <div className="ai-by small"><Dot colour={colour} /><b>{name}</b>{lead && <LeadIcon />}</div>}
      <div className="ai-bubble"><span className="ai-dots" aria-hidden="true"><i /><i /><i /></span>{what && <span className="small muted">{what}</span>}</div>
      {onStop && !stopping && <div className="ai-foot small muted"><button type="button" className="linklike" onClick={() => { setStopping(true); onStop(); }}>Stop</button></div>}
    </article>);
}

/** An assistant's words, with the parts of the script it names as buttons. */
export function AnswerText({ m, refs, onOpenPart }: { m: MessageView; refs: Refs; onOpenPart: OpenPart }) {
  const link = (code: string): ReactNode => {
    const p = refs[code];
    if (!p) return pending(m) ? <span className="muted">[…]</span> : `[${code}]`;
    return <button type="button" className={`ai-ref ${p.kind}`} title={`Go to this ${p.kind}`} disabled={!p.segmentId} onClick={() => onOpenPart({ segmentId: p.segmentId!, cueId: p.cueId })}>{p.name}</button>;
  };
  return <PartLinks.Provider value={link}><div className="ai-text">{renderMd(m.text)}</div></PartLinks.Provider>;
}

/** What an answer cost. Pointing at it (or tapping it) opens a balloon with what the amount is made of. */
function Cost({ u }: { u: NonNullable<MessageView['used']> }) {
  const [at, setAt] = useState<{ right: number; bottom: number } | null>(null);
  const c = u.parts, money = (x: number) => formatMoney(x, u.currency), shut = () => setAt(null);
  const show = (e: { currentTarget: HTMLElement }) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ right: Math.max(8, window.innerWidth - r.right - 4), bottom: window.innerHeight - r.top + 6 }); };
  const rows: [string, number | null, number | undefined][] = [['Cache, read', u.cached, c?.cacheRead], ['Cache, written', u.cacheWrite, c?.cacheWrite], ['Input', u.input - u.cached - u.cacheWrite, c?.input], ['Output', u.output, c?.output],
    ...(c && c.webSearch > 0 ? [['Web search', null, c.webSearch] as [string, null, number]] : [])];
  // Scrolling the talk would leave the balloon behind.
  useEffect(() => { if (!at) return; window.addEventListener('scroll', shut, true); return () => window.removeEventListener('scroll', shut, true); }, [at]);
  return <>
    <button type="button" className="ai-cost ai-num" aria-label={`Cost ${money(u.cost)}: ${rows.map(([k, n, v]) => `${k} ${v === undefined ? `${n} tokens` : money(v)}`).join(', ')}`}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') show(e); }} onPointerLeave={shut} onFocus={show} onBlur={shut} onClick={show}>{u.guessed ? 'about ' : ''}{money(u.cost)}</button>
    {at && createPortal(<div className="ai-cost-pop" role="tooltip" style={at}>
      <div className="muted">{u.model}</div>
      <table><tbody>
        {rows.map(([k, n, v]) => <tr key={k}><th>{k}:</th><td className="muted">{n === null ? '' : `${n.toLocaleString('en-US')} tokens`}</td><td>{v === undefined ? '' : money(v)}</td></tr>)}
        <tr className="total"><th>Total:</th><td /><td>{money(u.cost)}</td></tr>
      </tbody></table>
      {u.guessed && <div className="muted">Estimated: the answer was cut off.</div>}
    </div>, document.body)}
  </>;
}

export function Foot({ m, onStop, onRetry }: { m: MessageView; onStop?: () => void; onRetry?: () => void }) {
  const [stopping, setStopping] = useState(false);
  if (pending(m)) return onStop ? <div className="ai-foot small muted"><button type="button" className="linklike" disabled={stopping} onClick={() => { setStopping(true); onStop(); }}>{stopping ? 'Stopping…' : 'Stop'}</button></div> : null;
  const why = m.state === 'failed' ? m.error ?? 'It failed.' : m.state === 'stopped' ? 'Stopped.' : m.state === 'interrupted' ? 'The server stopped while this was being answered.'
    : m.ending === 'length' ? 'Cut off: it reached the longest answer allowed.' : m.ending === 'refused' ? 'The provider declined to go on.' : '';
  const u = m.used;
  if (!why && !u) return null;
  return (
    <div className="ai-foot small muted">
      {why && <span className={m.state === 'done' || m.state === 'stopped' ? '' : 'ai-problem'}>{why}</span>}
      {m.state !== 'done' && !m.movedAt && onRetry && <button type="button" className="linklike" onClick={onRetry}>Try again</button>}
      {u && <Cost u={u} />}
    </div>);
}

/** What the answers of a talk cost; empty when nothing did. */
export function spentOn(messages: MessageView[]): string {
  const sums: Partial<Record<Currency, number>> = {};
  for (const m of messages) if (m.used) sums[m.used.currency] = (sums[m.used.currency] ?? 0) + m.used.cost;
  return CURRENCIES.some((c) => sums[c] !== undefined) ? formatSum(sums) : '';
}
/** "$0.010 to $0.040". */
export function rangeText(totals: { currency: Currency; low: number; high: number }[]): string {
  const of = (k: 'low' | 'high') => formatSum(Object.fromEntries(totals.map((t) => [t.currency, t[k]])));
  return totals.length ? `${of('low')} to ${of('high')}` : '';
}

const READS = [['own', 'as set up'], ['scene', 'this scene'], ['segment', 'this segment'], ['chapter', 'this chapter'], ['script', 'the whole script'], ['none', 'only the titles']] as const;
type Reads = (typeof READS)[number][0];
/** What the next prompt reads, by where the playhead is: the choice, its value for the server, and the control. */
export function useReads(story: Story): { context: { kind: string; id?: string } | undefined; cueId: string; control: ReactNode } {
  const [reads, setReads] = useState<Reads>('own');
  const nav = useNav();
  const cueId = useStoreValue(nav?.store, (s) => s.currentCueId(), '');
  const sceneId = useStoreValue(nav?.store, (s) => s.currentSceneId(), '');
  const segmentId = useStoreValue(nav?.store, (s) => s.pos?.segmentId ?? '', '');
  const place: Partial<Record<Reads, string>> = { scene: sceneId, segment: segmentId, chapter: story.chapters.find((c) => c.segments.some((s) => s.id === segmentId))?.id ?? '' };
  const context = reads === 'own' ? undefined : reads === 'script' || reads === 'none' ? { kind: reads } : place[reads] ? { kind: reads, id: place[reads] } : undefined;
  const control = <label>Reads <select value={reads} onChange={(e) => setReads(e.target.value as Reads)}>{READS.map(([k, name]) => <option key={k} value={k} disabled={k in place && !place[k]}>{name}</option>)}</select></label>;
  return { context, cueId, control };
}

/** Keeps a talk scrolled to its end, unless the person scrolled up to read. Call `follow` after each change. */
export function useTail() {
  const box = useRef<HTMLDivElement>(null), atEnd = useRef(true);
  return {
    box, stick: () => { atEnd.current = true; },
    follow: () => { const el = box.current; if (el && atEnd.current) el.scrollTop = el.scrollHeight; },
    onScroll: () => { const el = box.current; if (el) atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; },
  };
}

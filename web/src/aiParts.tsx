// Pieces shared by the private chat and the shared threads: balloons' text and footers, what a prompt reads, amounts.
import { useRef, useState, type ReactNode } from 'react';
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

/** An assistant's words, with the parts of the script it names as buttons. */
export function AnswerText({ m, refs, onOpenPart, waiting = 'Waiting…' }: { m: MessageView; refs: Refs; onOpenPart: OpenPart; waiting?: string }) {
  const link = (code: string): ReactNode => {
    const p = refs[code];
    if (!p) return pending(m) ? <span className="muted">[…]</span> : `[${code}]`;
    return <button type="button" className={`ai-ref ${p.kind}`} title={`Go to this ${p.kind}`} disabled={!p.segmentId} onClick={() => onOpenPart({ segmentId: p.segmentId!, cueId: p.cueId })}>{p.name}</button>;
  };
  return <PartLinks.Provider value={link}><div className="ai-text">{m.text ? renderMd(m.text) : pending(m) ? <span className="ai-thinking">{m.state === 'waiting' ? waiting : 'Thinking…'}</span> : null}</div></PartLinks.Provider>;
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
      {u && <span className="ai-num" title={`${u.model}: ${u.input.toLocaleString()} tokens read (${u.cached.toLocaleString()} from the cache), ${u.output.toLocaleString()} written${u.guessed ? '. Estimated: the answer was cut off' : ''}`}>{u.guessed ? 'about ' : ''}{formatMoney(u.cost, u.currency)}</span>}
    </div>);
}

/** What the answers of a talk cost, one amount per currency; empty when nothing did. */
export function spentOn(messages: MessageView[]): string {
  const sums: Partial<Record<Currency, number>> = {};
  for (const m of messages) if (m.used) sums[m.used.currency] = (sums[m.used.currency] ?? 0) + m.used.cost;
  return CURRENCIES.some((c) => sums[c] !== undefined) ? formatSum(sums) : '';
}
/** "$0.010 to $0.040", or for several currencies "$0.010 + €0.020 to $0.040 + €0.060". */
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

// Pieces shared by the private chat and the shared threads: balloons' text and footers, what a prompt reads, amounts.
import { numberLocale, tr, trx } from './i18n.ts';
import { useCosts } from './costs.tsx';
import { useContext, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CURRENCIES, formatMoney, formatSum, type Currency, type Price } from '../../src/shared/llm.ts';
import type { AssistantView } from '../../src/server/assistants.ts';
import type { ModelView } from '../../src/server/models.ts';
import type { Choice } from '../../src/shared/contextTree.ts';
import type { Estimate, MessageView } from '../../src/server/prompts.ts';
import { CastContext, MiniFace } from './characterArt.tsx';
import { CostsIcon, HeartIcon, TypeIcon } from './icons.tsx';
import { usePriceBalloon } from './priceBalloon.tsx';
import type { PartRef } from '../../src/llm/refs.ts';
import { TraceDialog, type Side } from './AiTrace.tsx';
import { needsOnline, useOnline } from './offline/status.ts';
import { PartLinks, renderMd } from './md.tsx';
import { useNav, useStoreValue } from './playback.ts';
import type { CueType, Story } from './types.ts';

/** `stay`: the script goes there, but on a phone this panel stays in front. */
export type OpenPart = (p: { segmentId: string; cueId: string | null; stay?: boolean }) => void;
export type Refs = Record<string, PartRef>;
/** An assistant where there is no room for its name: full, or only its outline when it is not chosen. */
export const Circle = ({ colour, full = true }: { colour: string; full?: boolean }) => <span className="ai-circle" style={{ borderColor: colour, background: full ? colour : undefined }} aria-hidden="true" />;
export const Dot = ({ colour }: { colour: string }) => <span className="ai-dot" style={{ background: colour }} aria-hidden="true" />;
export const LeadIcon = () => <svg className="ai-crown" viewBox="0 0 16 13" role="img" aria-label={tr('Lead')}><path d="M1 2.500l3.700 3L8 .8l3.300 4.700 3.700-3L13.600 12H2.400z" /></svg>;
export const pending = (m: Pick<MessageView, 'state'>) => m.state === 'waiting' || m.state === 'running';

/** Asked, but no word of the answer is there yet: a balloon of its own shows instead (Loading). */
export const silent = (m: Pick<MessageView, 'state' | 'text' | 'kind'>) => m.kind === 'assistant' && pending(m) && !m.text;
/** The balloon that stands for an answer until its first words come; then it goes, and the answer's own balloon takes its place. */
export function Loading({ name, colour, by, lead, onStop }: { name: string; colour: string; /** Names it above the balloon (not in a private chat). */ by?: boolean; lead?: boolean; onStop?: () => void }) {
  const [stopping, setStopping] = useState(false);
  const what = stopping ? tr('Stopping…') : '';
  return (
    <article className="ai-msg assistant loading" style={{ '--c': colour } as CSSProperties} role="status" aria-label={what || tr('{0} is answering', name)}>
      {by && <div className="ai-by small"><Dot colour={colour} /><b style={{ color: colour }}>{name}</b>{lead && <LeadIcon />}</div>}
      <div className="ai-bubble"><span className="ai-dots" aria-hidden="true"><i /><i /><i /></span>{what && <span className="small muted">{what}</span>}</div>
      {onStop && !stopping && <div className="ai-foot small muted"><button type="button" className="linklike" onClick={() => { setStopping(true); onStop(); }}>{tr('Stop')}</button></div>}
    </article>);
}

const TYPE: Record<string, string> = { speech: tr('Speech'), sfx: tr('Sound effect'), music: tr('Music') };
/** A part of the script named in a talk; a click goes there. A cue shows its type, the face of its character and its first words. */
export function RefLink({ p, onOpenPart }: { p: PartRef; onOpenPart: OpenPart }) {
  const cast = useContext(CastContext), c = p.cue;
  // One who is no longer in the script is still known by name.
  const who = c?.characterId ? cast.find((x) => x.id === c.characterId) ?? (c.who ? { name: c.who, colour: '#8a7d76', pictureAssetId: null } : null) : null;
  return <button type="button" className={`ai-ref ${p.kind}`} title={p.segmentId ? tr(`Go to this ${p.kind}`) : undefined} aria-label={c ? p.name : undefined} disabled={!p.segmentId} onClick={() => onOpenPart({ segmentId: p.segmentId!, cueId: p.cueId })}>
    {c ? <><span className="ai-ref-type" title={c.lyrics ? tr('Lyrics') : TYPE[c.type]}><TypeIcon type={c.type as CueType} /></span>{who && <MiniFace character={who} />}{c.text || tr('empty')}</> : p.name}</button>;
}

/** An assistant's words, with the parts of the script it names as buttons. */
export function AnswerText({ m, refs, onOpenPart }: { m: MessageView; refs: Refs; onOpenPart: OpenPart }) {
  const link = (code: string): ReactNode => {
    const p = refs[code];
    if (!p) return pending(m) ? <span className="muted">[…]</span> : `[${code}]`;
    return <RefLink p={p} onOpenPart={onOpenPart} />;
  };
  return <PartLinks.Provider value={link}><div className="ai-text">{renderMd(m.text)}</div></PartLinks.Provider>;
}

const SEARCHES = tr('Web search'), REASONING = tr('of it hidden reasoning');
const countOf = (row: string, n: number) => (row === SEARCHES ? (n === 1 ? tr('{0} search', n) : tr('{0} searches', n)) : tr('{0} tokens', n.toLocaleString(numberLocale())));
/** What an answer cost. Pointing at it (or tapping it) opens a balloon with what the amount is made of. */
export function Cost({ u }: { u: NonNullable<MessageView['used']> }) {
  const shown = useCosts(), { trigger, balloon } = usePriceBalloon(true);
  if (!shown) return null;
  const c = u.parts, money = (x: number) => formatMoney(x, u.currency);
  const rows: [string, number, number | undefined][] = [[tr('Cache, read'), u.cached, c?.cacheRead], [tr('Cache, written'), u.cacheWrite, c?.cacheWrite], [tr('Input'), u.input - u.cached - u.cacheWrite, c?.input], [tr('Output'), u.output, c?.output],
    ...(u.reasoning ? [[REASONING, u.reasoning, c && u.output > 0 ? (c.output * u.reasoning) / u.output : undefined] as [string, number, number | undefined]] : []), [SEARCHES, u.webSearches, c?.webSearch]];
  return <>
    <button type="button" className="ai-cost ai-num" aria-label={tr('Cost {0}: {1}', money(u.cost), rows.map(([k, n, v]) => `${k} ${v === undefined ? countOf(k, n) : money(v)}`).join(', '))}
      {...trigger}>{u.guessed ? `${tr('about')} ` : ''}{money(u.cost)}</button>
    {balloon(<>
      <div className="muted">{u.model}</div>
      <table><tbody>
        {rows.map(([k, n, v]) => <tr key={k} className={k === REASONING ? 'part' : undefined}><th>{k}:</th><td className="muted">{countOf(k, n)}</td><td>{v === undefined ? '' : money(v)}</td></tr>)}
        <tr className="total"><th>{tr('Total:')}</th><td /><td>{money(u.cost)}</td></tr>
      </tbody></table>
      {u.provider === 'openrouter' && c && <div className="muted">{tr('OpenRouter tells the total only: split by list prices.')}</div>}
      {u.guessed && <div className="muted">{tr('Estimated: the answer was cut off.')}</div>}
    </>)}
  </>;
}

/** Tokens in a few signs: 640, 2.5k, 1.2M. */
export const short = (n: number) => (n >= 999_500 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n < 99_950 ? 1 : 0)}k` : String(n));
/** A bare coin; pointing at it (or tapping it) opens the amounts above it. */
export function Coin({ label, children }: { label: string; children: ReactNode }) {
  const { trigger, balloon } = usePriceBalloon();
  return <>
    <button type="button" className="ai-coin" aria-label={label} {...trigger}><CostsIcon /></button>
    {balloon(children, 'ai-estimate')}
  </>;
}
/** What asking will about cost: only the coin; pointing at it (or tapping it) opens the amounts, by model and kind of tokens, and of each assistant. */
export function EstimateCoin({ each, assistants = [] }: { each: (Estimate & { assistantId?: string })[]; assistants?: AssistantView[] }) {
  if (!useCosts() || !each.length) return null;
  type Each = (typeof each)[number];
  const models = new Map<string, Each[]>();
  const name = (e: Each) => { const a = assistants.find((x) => x.id === e.assistantId); return a && <span style={{ color: a.colour }}>{a.nickname}</span>; };
  for (const e of each) models.set(e.model, [...(models.get(e.model) ?? []), e]);
  const cell = (l: Estimate[], side: 'least' | 'most', k: 'read' | 'written' | 'input' | 'output', part: 'cacheRead' | 'cacheWrite' | 'input' | 'output') => {
    const n = l.reduce((x, e) => x + e[side][k], 0);
    return <td>{n ? <><span className="muted">{short(n)}</span> {formatMoney(l.reduce((x, e) => x + e[side].parts[part], 0), l[0]!.currency)}</> : <span className="muted">–</span>}</td>;
  };
  const ends = (l: Estimate[], name: string) => { const of = (k: 'low' | 'high') => { const sums: Partial<Record<Currency, number>> = {}; for (const e of l) sums[e.currency] = (sums[e.currency] ?? 0) + e[k]; return formatSum(sums); };
    return <tr className="total"><th>{name}</th><td>{of('low')}</td><td>{of('high')}</td></tr>; };
  return (
    <Coin label={tr('Estimated cost: {0}', rangeText(sumUp(each)))}>
      <table><thead><tr><th>{tr('Estimated cost')}</th><td>{tr('At least')}</td><td>{tr('At most')}</td></tr></thead>
        {[...models].map(([model, l]) => <tbody key={model}>
          <tr className="model"><th colSpan={3}>{model}{l.length > 1 ? <span className="muted">{' '}{tr('· {0} assistants', l.length)}</span> : name(l[0]!) && <> · {name(l[0]!)}</>}</th></tr>
          <tr><th>{tr('Cache, read')}</th>{cell(l, 'least', 'read', 'cacheRead')}{cell(l, 'most', 'read', 'cacheRead')}</tr>
          <tr><th>{tr('Cache, written')}</th>{cell(l, 'least', 'written', 'cacheWrite')}{cell(l, 'most', 'written', 'cacheWrite')}</tr>
          <tr><th>{tr('Input')}</th>{cell(l, 'least', 'input', 'input')}{cell(l, 'most', 'input', 'input')}</tr>
          <tr><th>{tr('Output')}</th>{cell(l, 'least', 'output', 'output')}{cell(l, 'most', 'output', 'output')}</tr>
          {l.length > 1 && l.map((e, i) => name(e) && <tr key={e.assistantId} className={i ? 'who' : 'who first'}><th>{name(e)}</th><td>{formatMoney(e.low, e.currency)}</td><td>{formatMoney(e.high, e.currency)}</td></tr>)}
          {ends(l, tr('Total'))}</tbody>)}
        {models.size > 1 && <tbody className="all">{ends(each, tr('All models'))}</tbody>}
      </table>
      <div className="muted ai-estimate-note ai-estimate-ends"><span>{trx('<0>At least:</0> all of it still cached, short answers.', <b />)}</span> <span>{trx('<0>At most:</0> nothing cached yet, long answers.', <b />)}</span></div>
    </Coin>);
}
const sumUp = (each: Estimate[]) => { const m = new Map<Currency, { currency: Currency; low: number; high: number }>(); for (const e of each) { const s = m.get(e.currency) ?? { currency: e.currency, low: 0, high: 0 }; m.set(e.currency, { currency: e.currency, low: s.low + e.low, high: s.high + e.high }); } return [...m.values()]; };

/** At the top of the panel while there is no connection: said once, not at every button. */
export function OfflineNote() {
  return useOnline() ? null : <p className="ai-offline small muted" role="status">{tr('No connection: you can read what was already loaded. The rest comes back with the connection.')}</p>;
}

/** Whether an answer can get a heart: it is finished and there. */
export const canPraise = (m: MessageView) => m.kind === 'assistant' && !pending(m) && !m.removed;
/** The heart in the corner of an answer: well done, or not (any more). One for everyone who reads the talk. */
export function Heart({ m, by, onPraise }: { m: MessageView; /** Who gave it, when someone else reads it too. */ by?: string; onPraise: (on: boolean) => void }) {
  const online = useOnline(), on = !!m.wellDone;
  return <div className="ai-heart"><button type="button" aria-pressed={on} aria-label={tr('Well done')} {...needsOnline(online)} {...(online ? { title: on ? tr('Well done{0}. Click to take it back', by ? tr(', says {0}', by) : '') : tr('Well done') } : {})} onClick={(e) => { e.stopPropagation(); onPraise(!on); }}><HeartIcon on={on} /></button></div>;
}

export function Foot({ m, name, priced, onStop, onRetry }: { m: MessageView; name: string; /** The price stands elsewhere: beside the name. */ priced?: boolean; onStop?: () => void; onRetry?: () => void }) {
  const [stopping, setStopping] = useState(false), online = useOnline(), costs = useCosts();
  const [side, setSide] = useState<Side | null>(null);
  if (pending(m)) return onStop ? <div className="ai-foot small muted"><button type="button" className="linklike" {...needsOnline(online, stopping)} onClick={() => { setStopping(true); onStop(); }}>{stopping ? tr('Stopping…') : tr('Stop')}</button></div> : null;
  const why = m.state === 'failed' ? m.error ?? tr('It failed.') : m.state === 'stopped' ? tr('Stopped.') : m.state === 'interrupted' ? tr('The server stopped while this was being answered.')
    : m.ending === 'length' ? tr('Cut off: it reached the longest answer allowed.') : m.ending === 'refused' ? tr('The provider declined to go on.') : '';
  const u = priced || !costs ? null : m.used;
  if (!why && !u && !m.traced) return null;
  return (
    <div className="ai-foot small muted">
      {why && <span className={m.state === 'done' || m.state === 'stopped' ? '' : 'ai-problem'}>{why}</span>}
      {m.state !== 'done' && !m.movedAt && onRetry && <button type="button" className="linklike" {...needsOnline(online)} onClick={onRetry}>{tr('Try again')}</button>}
      {m.traced && <span className="ai-raw"><button type="button" className="linklike" {...needsOnline(online)} onClick={() => setSide('request')}>{tr('Input')}</button><button type="button" className="linklike" {...needsOnline(online)} onClick={() => setSide('response')}>{tr('Output')}</button></span>}
      {u && <Cost u={u} />}
      {side && <TraceDialog messageId={m.id} name={name} side={side} onSide={setSide} onClose={() => setSide(null)} />}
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
  return totals.length ? tr('{0} to {1}', of('low'), of('high')) : '';
}

const READS = [['own', tr('as set up')], ['scene', tr('this scene')], ['segment', tr('this segment')], ['chapter', tr('this chapter')], ['script', tr('the whole script')], ['none', tr('only the titles')]] as const;
type Reads = (typeof READS)[number][0];
/** What the next prompt reads, by where the playhead is: the choice, its value for the server, and the control. */
export function useReads(story: Story, own = true): { context: { kind: string; id?: string } | undefined; cueId: string; control: ReactNode } {
  // Nothing chosen for this talk yet: the chapter one is in, rather than a script nobody asked to pay for.
  const [picked, setReads] = useState<Reads | null>(null), reads: Reads = picked && (own || picked !== 'own') ? picked : own ? 'own' : 'chapter';
  const nav = useNav();
  const cueId = useStoreValue(nav?.store, (s) => s.currentCueId(), '');
  const sceneId = useStoreValue(nav?.store, (s) => s.currentSceneId(), '');
  const segmentId = useStoreValue(nav?.store, (s) => s.pos?.segmentId ?? '', '');
  const place: Partial<Record<Reads, string>> = { scene: sceneId, segment: segmentId, chapter: story.chapters.find((c) => c.segments.some((s) => s.id === segmentId))?.id ?? '' };
  const context = reads === 'own' ? undefined : reads === 'script' || reads === 'none' ? { kind: reads } : place[reads] ? { kind: reads, id: place[reads] } : undefined;
  const control = <label>{tr('Reads')}{' '}<select value={reads} onChange={(e) => setReads(e.target.value as Reads)}>{READS.map(([k, name]) => <option key={k} value={k} disabled={(k in place && !place[k]) || (k === 'own' && !own)}>{name}</option>)}</select></label>;
  return { context, cueId, control };
}

/** What a new talk reads at first: the chapter one is in, with its notes. */
export function useFirstReads(story: Story): () => Choice {
  const nav = useNav(), segmentId = useStoreValue(nav?.store, (s) => s.pos?.segmentId ?? '', '');
  return () => {
    const c = story.chapters.find((x) => x.segments.some((s) => s.id === segmentId)) ?? story.chapters[0];
    return { script: false, parts: c ? [{ kind: 'chapter', id: c.id }] : [], documents: [], notes: true };
  };
}
/** The prices of these assistants' models, as far as they are known here. */
export const pricesOf = (models: ModelView[], who: AssistantView[]): Price[] => who.flatMap((a) => (models.find((m) => m.id === a.model?.id)?.price as Price | undefined) ?? []);

/** Keeps a talk scrolled to its end, unless the person scrolled up to read. Call `follow` after each change. */
export function useTail() {
  const box = useRef<HTMLDivElement>(null), atEnd = useRef(true);
  return {
    box, stick: () => { atEnd.current = true; }, leave: () => { atEnd.current = false; },
    follow: () => { const el = box.current; if (el && atEnd.current) el.scrollTop = el.scrollHeight; },
    onScroll: () => { const el = box.current; if (el) atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; },
  };
}

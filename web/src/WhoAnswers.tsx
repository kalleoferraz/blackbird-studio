// Above the message field of a thread: who answers. The first names of those chosen, as many as there is room for, and a menu to choose.
import { numberLocale, tr, trd } from './i18n.ts';
import { useCosts } from './costs.tsx';
import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { AssistantView } from '../../src/server/assistants.ts';
import type { MessageView } from '../../src/server/prompts.ts';
import type { ThreadShare, ThreadView } from '../../src/server/threads.ts';
import { formatMoney, formatRate, type Currency } from '../../src/shared/llm.ts';
import { Circle, Dot, LeadIcon } from './aiParts.tsx';
import { ChooseIcon } from './icons.tsx';
import { firstNames } from '../../src/shared/first-names.ts';
import { signOf } from '../../src/shared/suggestions.ts';
import { usePriceBalloon } from './priceBalloon.tsx';
import { Menu } from './ui.tsx';

const LEAST = 44; // px: a last name with less room than this is counted instead of cut
/** How many names stand there. Never "+ 1 assistant": the last name is cut then. */
export function fitNames(names: number[], more: number, room: number): number {
  const n = names.length, sum = (k: number) => names.slice(0, k).reduce((a, b) => a + b, 0);
  if (n < 3 || sum(n) <= room || sum(n - 1) + Math.min(names[n - 1]!, LEAST) <= room) return n;
  for (let k = n - 2; k > 1; k--) if (sum(k) + more <= room) return k;
  return 1;
}

/** What an assistant took and suggested in one thread. */
export type Took = Omit<ThreadShare, 'assistantId'>;
const NOTHING: Took = { input: 0, cached: 0, output: 0, cost: 0, currency: null, answers: 0, liked: 0, made: 0, accepted: 0, rejected: 0 };
export const tookIn = (t: Pick<ThreadView, 'each'>, id: string): Took => t.each?.find((x) => x.assistantId === id) ?? NOTHING;
/** In all these threads together; what was spent, one amount for each currency. */
export function tookInAll(threads: Pick<ThreadView, 'each'>[], id: string) {
  const out = { answers: 0, liked: 0, made: 0, accepted: 0, rejected: 0 }, spent = new Map<Currency, number>();
  for (const t of threads) {
    const x = tookIn(t, id);
    for (const k of ['answers', 'liked', 'made', 'accepted', 'rejected'] as const) out[k] += x[k] ?? 0;
    if (x.currency) spent.set(x.currency, (spent.get(x.currency) ?? 0) + x.cost);
  }
  return { ...out, spent: [...spent].map(([currency, cost]) => ({ currency, cost, text: formatMoney(cost, currency) })) };
}
export function tookOf(messages: MessageView[], id: string): Took {
  const out = { ...NOTHING };
  for (const m of messages) if (m.assistantId === id) {
    if (m.used) { out.input += m.used.input; out.cached += m.used.cached; out.output += m.used.output; out.cost += m.used.cost; out.currency = m.used.currency; }
    if (!m.removed && !m.movedAt && m.state === 'done') { out.answers++; if (m.wellDone) out.liked++; }
    if (!m.removed) for (const s of m.suggestions) { const sign = signOf(s); out.made++; if (sign !== 'open') out[sign]++; }
  }
  return out;
}

/** One assistant: its whole name, model, prices, and what it took in this thread. `unnamed`: without the name, which stands right beside it. */
function Summary({ a, lead = false, unnamed, took, onClose }: { a: AssistantView; lead?: boolean; unnamed?: boolean; took: Took; onClose: () => void }) {
  const count = (n: number) => n.toLocaleString(numberLocale());
  const costs = useCosts(), p = costs ? a.model?.price : null, rate = (x: number | null) => formatRate(x ?? p!.input, p!.currency);
  const model = <div className="ai-who-model">{a.model?.name ?? tr('No model')}</div>;
  return <>
    <div className="ai-who-name">{unnamed ? model : <><Dot colour={a.colour} /><b style={{ color: a.colour }}>{a.nickname}</b>{lead && <LeadIcon />}</>}<button type="button" className="ai-who-close" aria-label={tr('Close')} onClick={onClose}>×</button></div>
    {!unnamed && model}
    {a.problem && <div className="ai-problem">{trd(a.problem)}</div>}
    <table>
      {p && <tbody><tr className="muted"><th colSpan={2}>{tr('Prices per million tokens')}</th></tr>
        <tr><th>{tr('Input')}</th><td>{rate(p.input)}</td></tr><tr><th>{tr('Cache, read')}</th><td>{rate(p.cached)}</td></tr><tr><th>{tr('Cache, written')}</th><td>{rate(p.cacheWrite)}</td></tr><tr><th>{tr('Output')}</th><td>{rate(p.output)}</td></tr>
        {p.longFrom !== null && p.long && <tr><th>{tr('Over {0} tokens', count(p.longFrom))}</th><td>{tr('{0} in, {1} out', rate(p.long.input), rate(p.long.output))}</td></tr>}</tbody>}
      <tbody><tr className="muted"><th colSpan={2}>{tr('In this thread')}</th></tr>
        {!costs ? null : took.currency ? <><tr><th>{tr('Tokens in')}</th><td>{took.cached > 0 && <span className="muted">{tr('({0} from cache)', count(took.cached))}{' '}</span>}{count(took.input)}</td></tr><tr><th>{tr('Tokens out')}</th><td>{count(took.output)}</td></tr>
          <tr className="total"><th>{tr('Spent')}</th><td>{formatMoney(took.cost, took.currency)}</td></tr></> : <tr><th colSpan={2}>{tr('Nothing spent yet')}</th></tr>}</tbody>
      <tbody>{(['accepted', 'rejected'] as const).map((k) => <tr key={k} className={`ai-who-${k}`}><th>{k === 'accepted' ? tr('Suggestions accepted') : tr('Suggestions rejected')}</th><td><span className="ai-who-part">{took[k]}/{took.made}</span> <b>{Math.round((100 * took[k]) / (took.made || 1))}%</b></td></tr>)}
        <tr className="ai-who-liked"><th>{tr('Responses liked')}</th><td><span className="ai-who-part">{took.liked ?? 0}/{took.answers ?? 0}</span> <b>{Math.round((100 * (took.liked ?? 0)) / (took.answers || 1))}%</b></td></tr></tbody>
    </table>
  </>;
}

/** An assistant's name over its words; a click shows the same summary, under it when there is room. */
export function AgentName({ a, messages }: { a: AssistantView; messages: MessageView[] }) {
  const { balloon, pin, shut, pinned } = usePriceBalloon(true, true);
  return <>
    <button type="button" className="ai-agent-name" aria-label={tr('About {0}', a.nickname)} onBlur={shut} onClick={(e) => { e.stopPropagation(); if (pinned.current) shut(); else pin(e); }}><Dot colour={a.colour} /><b style={{ color: a.colour }}>{a.nickname}</b></button>
    {balloon(<Summary a={a} unnamed took={tookOf(messages, a.id)} onClose={shut} />, 'ai-who-pop')}</>;
}

/** What each assistant is called in short, among all of the project's. */
export function shortNames(all: AssistantView[]): Map<string, string> { const names = firstNames(all.map((a) => a.nickname)); return new Map(all.map((a, i) => [a.id, names[i]!])); }

/** Names in one line: whole ones while all fit (`whole`), else first names, as many as there is room for, then how many more. Pointing at one (or a click) shows its summary for the thread. */
export function Names({ all, chosen, whole = false, leadId, took, gray, follows = false, onMore, none }: { /** The project's: a first name that two of them share gets an initial. */ all: AssistantView[]; chosen: AssistantView[]; whole?: boolean; leadId: string | null; took: (id: string) => Took; /** Not in the assistants' colours. */ gray?: boolean; /** The line scrolls with a list. */ follows?: boolean; onMore: () => void; none?: string }) {
  const [seen, setSeen] = useState<AssistantView | null>(null);
  const { trigger, balloon, pin, shut, pinned } = usePriceBalloon(follows, follows);
  const box = useRef<HTMLDivElement>(null), ruler = useRef<HTMLDivElement>(null), short = shortNames(all), firsts = chosen.map((a) => short.get(a.id) ?? a.nickname), full = chosen.map((a) => a.nickname);
  const [{ k: shown, asFull }, setFits] = useState({ k: chosen.length, asFull: false }), key = [...firsts, ...full].join('|'), names = asFull ? full : firsts;
  useLayoutEffect(() => {
    const fit = () => {
      const w = [...ruler.current!.children].map((x) => x.getBoundingClientRect().width), room = box.current!.clientWidth, n = chosen.length, asFull = whole && w.slice(n + 1).reduce((a, b) => a + b, 0) <= room;
      const k = asFull ? n : fitNames(w.slice(0, n), w[n]!, room);
      setFits((was) => (was.k === k && was.asFull === asFull ? was : { k, asFull }));
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(box.current!); watch.observe(ruler.current!);
    return () => watch.disconnect();
  }, [key]);
  const k = Math.min(shown, chosen.length), rest = chosen.length - k;
  return <>
    <div ref={box} className={'ai-who-names' + (gray ? ' gray' : '')}>
      {!chosen.length && none && <button type="button" className="ai-who-more muted" onClick={onMore}>{none}</button>}
      {chosen.slice(0, k).map((a, i) => <button key={a.id} type="button" className={'ai-who-one' + (i === k - 1 || k < 3 ? ' cut' : '')} aria-label={tr('About {0}', a.nickname)}
        onPointerEnter={(e: PointerEvent<HTMLElement>) => { if (e.pointerType === 'mouse' && !pinned.current) { setSeen(a); trigger.onPointerEnter(e); } }} onPointerLeave={trigger.onPointerLeave}
        onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) { setSeen(a); trigger.onFocus(e); } }} onBlur={shut}
        onClick={(e) => { if (pinned.current && seen?.id === a.id) shut(); else { setSeen(a); pin(e); } }}><span style={gray ? undefined : { color: a.colour }}>{names[i]}</span>{i < k - 1 && ','}</button>)}
      {rest > 0 && <button type="button" className="ai-who-more" title={chosen.slice(k).map((a) => a.nickname).join(', ')} onClick={onMore}>{tr('+ {0} assistants', rest)}</button>}
      <div ref={ruler} className="ai-who-ruler" aria-hidden="true">{firsts.map((n, i) => <span key={i} className="ai-who-one">{n}{i < firsts.length - 1 && ','}</span>)}<span className="ai-who-more">{tr('+ {0} assistants', chosen.length)}</span>{whole && full.map((n, i) => <span key={`full ${i}`} className="ai-who-one">{n}{i < full.length - 1 && ','}</span>)}</div>
    </div>
    {seen && balloon(<Summary a={seen} lead={seen.id === leadId} took={took(seen.id)} onClose={shut} />, 'ai-who-pop')}</>;
}

/** Under a message: the assistants it went to, as circles; pointing at one, or a click, shows its name and model. */
export function Receivers({ to }: { to: { id: string; nickname: string; colour: string; model: string }[] }) {
  const [seen, setSeen] = useState<(typeof to)[number] | null>(null), { trigger, balloon, pin, shut, pinned } = usePriceBalloon(true, true);
  if (!to.length) return null;
  return <div className="ai-to"><span>{tr('To:')}</span>{to.map((a) => <button key={a.id} type="button" aria-label={`${a.nickname}, ${a.model}`}
    onPointerEnter={(e: PointerEvent<HTMLElement>) => { if (e.pointerType === 'mouse' && !pinned.current) { setSeen(a); trigger.onPointerEnter(e); } }} onPointerLeave={trigger.onPointerLeave}
    onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) { setSeen(a); trigger.onFocus(e); } }} onBlur={shut}
    onClick={(e) => { e.stopPropagation(); if (pinned.current && seen?.id === a.id) shut(); else { setSeen(a); pin(e); } }}><Circle colour={a.colour} /></button>)}
    {seen && balloon(<><b style={{ color: seen.colour }}>{seen.nickname}</b><div className="ai-who-model">{seen.model}</div></>)}</div>;
}

export function WhoAnswers({ assistants, team, leadId, to, messages, onFlip, children }: { assistants: AssistantView[]; team: string[]; leadId: string | null; to: string[]; messages: MessageView[]; onFlip: (id: string) => void; /** At the end of the row. */ children?: ReactNode }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null), icon = useRef<HTMLButtonElement>(null);
  const inTeam = (a: AssistantView) => team.includes(a.id), chosen = [...assistants.filter(inTeam), ...assistants.filter((a) => !inTeam(a))].filter((a) => to.includes(a.id));
  const open = () => setMenu((was) => (was ? null : icon.current));
  const row = (a: AssistantView) => (
    <button key={a.id} type="button" className="menu-item" role="menuitemcheckbox" aria-checked={to.includes(a.id)} onClick={() => onFlip(a.id)}>
      <span className="menu-check" aria-hidden="true">{to.includes(a.id) ? '✓' : ''}</span><Dot colour={a.colour} /><span style={{ color: a.colour }}>{a.nickname}</span>{a.id === leadId && <LeadIcon />}
      <span className={'menu-hint' + (a.problem ? ' ai-problem' : '')}>{a.problem ? tr('cannot answer now') : a.model?.name}</span></button>);
  const others = assistants.filter((a) => !inTeam(a));
  return (
    <div className="ai-who-bar" role="group" aria-label={tr('Who answers')}>
      <button ref={icon} type="button" className="ai-who-pick" title={tr('Choose who answers')} aria-label={tr('Choose who answers')} aria-haspopup="menu" aria-expanded={!!menu} onClick={open}><ChooseIcon /></button>
      <Names all={assistants} whole chosen={chosen} leadId={leadId} took={(id) => tookOf(messages, id)} onMore={open} none={tr('Nobody: a comment')} />
      {children}
      {menu && <Menu anchor={menu} items={[]} className="ai-who-menu" onClose={() => setMenu(null)}>
        {assistants.filter(inTeam).map(row)}{others.length > 0 && team.length > 0 && <div className="menu-label">{tr('Invite')}</div>}{others.map(row)}</Menu>}
    </div>);
}

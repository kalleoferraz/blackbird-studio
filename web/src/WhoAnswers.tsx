// Above the message field of a thread: who answers. The first names of those chosen, as many as there is room for, and a menu to choose.
import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { AssistantView } from '../../src/server/assistants.ts';
import type { MessageView } from '../../src/server/prompts.ts';
import { formatRate } from '../../src/shared/llm.ts';
import { Dot, LeadIcon, spentOn } from './aiParts.tsx';
import { ChooseIcon } from './icons.tsx';
import { signOf } from './Suggestions.tsx';
import { usePriceBalloon } from './priceBalloon.tsx';
import { Menu } from './ui.tsx';

const LEAST = 44; // px: a last name with less room than this is counted instead of cut
/** First names; two who share one keep their whole name. */
function firstNames(all: AssistantView[]): string[] {
  const first = all.map((a) => a.nickname.trim().split(/\s+/)[0]!);
  return all.map((a, i) => (first.filter((x) => x.toLocaleLowerCase() === first[i]!.toLocaleLowerCase()).length > 1 ? a.nickname : first[i]!));
}

/** How many names stand there. Never "+ 1 assistant": the last name is cut then. */
export function fitNames(names: number[], more: number, room: number): number {
  const n = names.length, sum = (k: number) => names.slice(0, k).reduce((a, b) => a + b, 0);
  if (n < 3 || sum(n) <= room || sum(n - 1) + Math.min(names[n - 1]!, LEAST) <= room) return n;
  for (let k = n - 2; k > 1; k--) if (sum(k) + more <= room) return k;
  return 1;
}

/** One assistant: its whole name, model, prices, and what it took in this thread. `unnamed`: without the name, which stands right beside it. */
function Summary({ a, lead = false, unnamed, messages, onClose }: { a: AssistantView; lead?: boolean; unnamed?: boolean; messages: MessageView[]; onClose: () => void }) {
  const mine = messages.filter((m) => m.assistantId === a.id && m.used), sum = (k: 'input' | 'output' | 'cached') => mine.reduce((n, m) => n + m.used![k], 0), count = (n: number) => n.toLocaleString('en-US');
  const made = messages.filter((m) => m.assistantId === a.id && !m.removed).flatMap((m) => m.suggestions);
  const p = a.model?.price, rate = (x: number | null) => formatRate(x ?? p!.input, p!.currency);
  const model = <div className="ai-who-model">{a.model?.name ?? 'No model'}</div>;
  return <>
    <div className="ai-who-name">{unnamed ? model : <><Dot colour={a.colour} /><b style={{ color: a.colour }}>{a.nickname}</b>{lead && <LeadIcon />}</>}<button type="button" className="ai-who-close" aria-label="Close" onClick={onClose}>×</button></div>
    {!unnamed && model}
    {a.problem && <div className="ai-problem">{a.problem}</div>}
    <table>
      {p && <tbody><tr className="muted"><th colSpan={2}>Prices per million tokens</th></tr>
        <tr><th>Input</th><td>{rate(p.input)}</td></tr><tr><th>Cache, read</th><td>{rate(p.cached)}</td></tr><tr><th>Cache, written</th><td>{rate(p.cacheWrite)}</td></tr><tr><th>Output</th><td>{rate(p.output)}</td></tr>
        {p.longFrom !== null && p.long && <tr><th>Over {count(p.longFrom)} tokens</th><td>{rate(p.long.input)} in, {rate(p.long.output)} out</td></tr>}</tbody>}
      <tbody><tr className="muted"><th colSpan={2}>In this thread</th></tr>
        {mine.length ? <><tr><th>Tokens in</th><td>{count(sum('input'))}{sum('cached') > 0 && <span className="muted"> ({count(sum('cached'))} from cache)</span>}</td></tr><tr><th>Tokens out</th><td>{count(sum('output'))}</td></tr>
          <tr className="total"><th>Spent</th><td>{spentOn(mine)}</td></tr></> : <tr><th colSpan={2}>Nothing spent yet</th></tr>}</tbody>
      <tbody>{(['accepted', 'rejected'] as const).map((k) => { const n = made.filter((s) => signOf(s) === k).length; return <tr key={k} className={`ai-who-${k}`}><th>Suggestions {k}</th><td><span className="ai-who-part">{n}/{made.length}</span> <b>{Math.round((100 * n) / (made.length || 1))}%</b></td></tr>; })}</tbody>
    </table>
  </>;
}

/** An assistant's name over its words; a click shows the same summary, under it when there is room. */
export function AgentName({ a, messages }: { a: AssistantView; messages: MessageView[] }) {
  const { balloon, pin, shut, pinned } = usePriceBalloon(true, true);
  return <>
    <button type="button" className="ai-agent-name" aria-label={`About ${a.nickname}`} onBlur={shut} onClick={(e) => { e.stopPropagation(); if (pinned.current) shut(); else pin(e); }}><Dot colour={a.colour} /><b style={{ color: a.colour }}>{a.nickname}</b></button>
    {balloon(<Summary a={a} unnamed messages={messages} onClose={shut} />, 'ai-who-pop')}</>;
}

export function WhoAnswers({ assistants, team, leadId, to, messages, onFlip, children }: { assistants: AssistantView[]; team: string[]; leadId: string | null; to: string[]; messages: MessageView[]; onFlip: (id: string) => void; /** At the end of the row. */ children?: ReactNode }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null), [seen, setSeen] = useState<AssistantView | null>(null);
  const { trigger, balloon, pin, shut, pinned } = usePriceBalloon();
  const box = useRef<HTMLDivElement>(null), ruler = useRef<HTMLDivElement>(null), icon = useRef<HTMLButtonElement>(null);
  const inTeam = (a: AssistantView) => team.includes(a.id), chosen = [...assistants.filter(inTeam), ...assistants.filter((a) => !inTeam(a))].filter((a) => to.includes(a.id)), names = firstNames(chosen);
  const [shown, setShown] = useState(chosen.length), key = names.join('|');
  useLayoutEffect(() => {
    const fit = () => {
      const w = [...ruler.current!.children].map((x) => x.getBoundingClientRect().width);
      setShown(fitNames(w.slice(0, -1), w.at(-1)!, box.current!.clientWidth));
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(box.current!); watch.observe(ruler.current!);
    return () => watch.disconnect();
  }, [key]);
  const k = Math.min(shown, chosen.length), rest = chosen.length - k;
  const open = () => { shut(); setMenu((was) => (was ? null : icon.current)); };
  const row = (a: AssistantView) => (
    <button key={a.id} type="button" className="menu-item" role="menuitemcheckbox" aria-checked={to.includes(a.id)} onClick={() => onFlip(a.id)}>
      <span className="menu-check" aria-hidden="true">{to.includes(a.id) ? '✓' : ''}</span><Dot colour={a.colour} /><span style={{ color: a.colour }}>{a.nickname}</span>{a.id === leadId && <LeadIcon />}
      <span className={'menu-hint' + (a.problem ? ' ai-problem' : '')}>{a.problem ? 'cannot answer now' : a.model?.name}</span></button>);
  const others = assistants.filter((a) => !inTeam(a));
  return (
    <div className="ai-who-bar" role="group" aria-label="Who answers">
      <button ref={icon} type="button" className="ai-who-pick" title="Choose who answers" aria-label="Choose who answers" aria-haspopup="menu" aria-expanded={!!menu} onClick={open}><ChooseIcon /></button>
      <div ref={box} className="ai-who-names">
        {!chosen.length && <button type="button" className="ai-who-more muted" onClick={open}>Nobody: a comment</button>}
        {chosen.slice(0, k).map((a, i) => <button key={a.id} type="button" className={'ai-who-one' + (i === k - 1 || k < 3 ? ' cut' : '')} aria-label={`About ${a.nickname}`}
          onPointerEnter={(e: PointerEvent<HTMLElement>) => { if (e.pointerType === 'mouse' && !pinned.current) { setSeen(a); trigger.onPointerEnter(e); } }} onPointerLeave={trigger.onPointerLeave}
          onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) { setSeen(a); trigger.onFocus(e); } }} onBlur={shut}
          onClick={(e) => { if (pinned.current && seen?.id === a.id) shut(); else { setSeen(a); pin(e); } }}><span style={{ color: a.colour }}>{names[i]}</span>{i < k - 1 && ','}</button>)}
        {rest > 0 && <button type="button" className="ai-who-more" title={chosen.slice(k).map((a) => a.nickname).join(', ')} onClick={open}>+ {rest} assistants</button>}
        <div ref={ruler} className="ai-who-ruler" aria-hidden="true">{names.map((n, i) => <span key={chosen[i]!.id} className="ai-who-one">{n}{i < names.length - 1 && ','}</span>)}<span className="ai-who-more">+ {chosen.length} assistants</span></div>
      </div>
      {children}
      {seen && balloon(<Summary a={seen} lead={seen.id === leadId} messages={messages} onClose={shut} />, 'ai-who-pop')}
      {menu && <Menu anchor={menu} items={[]} className="ai-who-menu" onClose={() => setMenu(null)}>
        {assistants.filter(inTeam).map(row)}{others.length > 0 && team.length > 0 && <div className="menu-label">Invite</div>}{others.map(row)}</Menu>}
    </div>);
}

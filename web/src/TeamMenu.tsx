// The head of the threads: the assistants as circles on a button, and its menu, where one chooses whose threads are shown and manages them.
import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { AssistantView } from '../../src/server/assistants.ts';
import { LockIcon, PencilIcon } from './icons.tsx';
import { NEEDS_ONLINE, useOnline } from './offline/status.ts';
import { usePriceBalloon } from './priceBalloon.tsx';
import { Menu } from './ui.tsx';
import { firstNames } from './WhoAnswers.tsx';

const Circle = ({ colour, full = true }: { colour: string; full?: boolean }) => <span className="ai-circle" style={{ borderColor: colour, background: full ? colour : undefined }} aria-hidden="true" />;

/** What the menu offers besides choosing. The last four are the owner's; `onNew` is missing without a model to give one. */
export interface TeamActions { canChat: (id: string) => boolean; onChat: (id: string) => void; onEdit?: (a: AssistantView) => void; onNew?: () => void; onPrompts?: () => void; onCosts?: () => void }

const GAP = 12; // px at least between those chosen and the others
/**
 * `only`: whose threads are shown, null for all. Those chosen stand at the left, with a full circle, the others at the right, with an empty one.
 * All have their first name where there is room; else as many of those chosen as fit, from the left, and a + before the circles of the rest of them; and when not even the circles fit, the last are counted: +N.
 * Pointing at one shows its name and model.
 */
export function TeamMenu({ assistants, only, onChange, actions }: { assistants: AssistantView[]; only: string[] | null; onChange: (only: string[] | null) => void; actions: TeamActions }) {
  const online = useOnline(), [menu, setMenu] = useState<HTMLElement | null>(null), [seen, setSeen] = useState<AssistantView[]>([]), { trigger, balloon, shut } = usePriceBalloon();
  const box = useRef<HTMLSpanElement>(null), ruler = useRef<HTMLSpanElement>(null), n = assistants.length, [fits, setFits] = useState({ /** So many have their name. */ names: 0, /** So many are shown. */ k: n });
  const chosen = (id: string) => !only || only.includes(id);
  const first = new Map(firstNames(assistants).map((name, i) => [assistants[i]!.id, name])), yes = assistants.filter((a) => chosen(a.id)), no = assistants.filter((a) => !chosen(a.id)), row = [...yes, ...no];
  useLayoutEffect(() => {
    const fit = () => {
      const [one, more, plus, ...named] = [...ruler.current!.children].map((x) => x.getBoundingClientRect().width) as [number, number, number, ...number[]];
      const room = box.current!.clientWidth - (yes.length && no.length ? GAP : 0), sum = (k: number) => named.slice(0, k).reduce((a, b) => a + b, 0);
      let names = sum(n) <= room ? n : yes.length;
      while (names > 0 && sum(names) + (names < yes.length ? plus : 0) + (n - names) * one > room) names--;
      const k = n * one <= room ? n : Math.max(0, Math.floor((room - more) / one));
      setFits((was) => (was.names === names && was.k === k ? was : { names, k }));
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(box.current!); watch.observe(ruler.current!);
    return () => watch.disconnect();
  }, [row.map((a) => a.id + first.get(a.id)).join(), yes.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const rest = row.slice(fits.k);
  const one = (a: AssistantView, i: number, named: boolean) => <span key={a.id} className={'ai-team-one' + (named ? ' named' : '') + (chosen(a.id) ? '' : ' off') + (i === yes.length ? ' apart' : '')} style={{ '--c': a.colour } as CSSProperties} {...hint([a])}><Circle colour={a.colour} full={chosen(a.id)} />{named && <span>{first.get(a.id)}</span>}</span>;
  const hint = (who: AssistantView[]) => ({ onPointerEnter: (e: PointerEvent<HTMLElement>) => { if (e.pointerType === 'mouse' && !menu) { setSeen(who); trigger.onPointerEnter(e); } }, onPointerLeave: trigger.onPointerLeave });
  const flip = (id: string) => { const next = assistants.map((a) => a.id).filter((x) => (x === id) !== chosen(x)); onChange(next.length === n ? null : next); };
  const close = () => setMenu(null), then = (fn: () => void) => () => { close(); fn(); };
  const off = (ok: boolean, title: string) => ({ disabled: !ok, title: ok ? title : `${title}. ${NEEDS_ONLINE}`, 'aria-label': title });
  return <>
    <button type="button" className="ai-team-open" aria-haspopup="menu" aria-expanded={!!menu} aria-label={`Assistants: ${only ? yes.map((a) => a.nickname).join(', ') || 'none' : 'all'} chosen. Choose and manage`} onClick={(e) => { const el = e.currentTarget; shut(); setMenu((was) => (was ? null : el)); }}>
      <span ref={box} className="ai-team">{row.slice(0, fits.names).map((a, i) => one(a, i, true))}{fits.names > 0 && fits.names < yes.length && <span className="ai-team-plus" aria-hidden="true">+</span>}{row.slice(fits.names, fits.k).map((a, i) => one(a, fits.names + i, false))}
        {rest.length > 0 && <span className="ai-team-more" {...hint(rest)}>+{rest.length}</span>}
        <span ref={ruler} className="ai-team-ruler" aria-hidden="true"><span className="ai-team-one" /><span className="ai-team-more">+{n}</span><span className="ai-team-plus">+</span>{row.map((a) => <span key={a.id} className="ai-team-one named"><Circle colour={a.colour} /><span>{first.get(a.id)}</span></span>)}</span></span>
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg></button>
    {actions.onNew && <button type="button" className="ai-team-add" {...off(online, 'Add new assistant')} onClick={actions.onNew}><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></button>}
    {seen.length > 0 && balloon(seen.map((a) => <div key={a.id} className="ai-team-hint"><b style={{ color: a.colour }}>{a.nickname}</b><div className="ai-who-model">{a.model?.name ?? 'No model'}</div></div>))}
    {menu && <Menu anchor={menu} items={[]} className="ai-who-menu ai-team-menu" onClose={close}>
      <button type="button" className="menu-item muted small" role="menuitem" onClick={() => onChange(only ? null : [])}>{only ? 'Select all' : 'Deselect all'}</button>
      {assistants.map((a) => <div key={a.id} className="ai-team-row">
        <button type="button" className="menu-item" role="menuitemcheckbox" aria-checked={chosen(a.id)} onClick={() => flip(a.id)}><Circle colour={a.colour} full={chosen(a.id)} />
          <span className="ai-team-name"><b style={{ color: a.colour }}>{a.nickname}</b><span className="muted">{a.model?.name ?? 'No model'}</span>{a.problem && <span className="ai-problem">{a.problem}</span>}</span></button>
        <button type="button" className="ai-team-do" {...off(online || actions.canChat(a.id), `Private chat with ${a.nickname}`)} onClick={then(() => actions.onChat(a.id))}><LockIcon /></button>
        {actions.onEdit && <button type="button" className="ai-team-do" {...off(online, `Edit ${a.nickname}`)} onClick={then(() => actions.onEdit!(a))}><PencilIcon /></button>}</div>)}
      {(actions.onNew || actions.onPrompts || actions.onCosts) && <div className="ai-team-foot">
        {actions.onNew && <button type="button" className="linklike" {...off(online, 'New assistant')} onClick={then(actions.onNew)}>New assistant</button>}
        {actions.onPrompts && <button type="button" className="linklike" {...off(online, 'Prompts for all assistants')} onClick={then(actions.onPrompts)}>Shared prompt</button>}
        {actions.onCosts && <button type="button" className="linklike" {...off(online, 'AI costs and monthly limit')} onClick={then(actions.onCosts)}>Costs</button>}</div>}</Menu>}</>;
}

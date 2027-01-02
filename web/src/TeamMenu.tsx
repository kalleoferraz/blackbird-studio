// The head of the threads: the assistants as circles on a button, and its menu, where one chooses whose threads are shown and manages them.
import { tr, trd } from './i18n.ts';
import { useCosts } from './costs.tsx';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { firstNames } from '../../src/shared/first-names.ts';
import type { AssistantView } from '../../src/server/assistants.ts';
import type { ThreadView } from '../../src/server/threads.ts';
import { Circle } from './aiParts.tsx';
import { CostsIcon, DecisionIcon, HeartIcon, NumberPercentIcon } from './icons.tsx';
import { NEEDS_ONLINE, useOnline } from './offline/status.ts';
import { usePriceBalloon } from './priceBalloon.tsx';
import { Menu, useLocalState, type MenuItem } from './ui.tsx';
import { tookInAll } from './WhoAnswers.tsx';


/** What the menu offers besides choosing. All but the chat are the owner's; `onNew` is missing without a model to give one. */
export interface TeamActions { canChat: (id: string) => boolean; onChat: (id: string) => void; owner?: { onDuplicate: (a: AssistantView) => void; onSettings: (a: AssistantView) => void; onRemove: (a: AssistantView) => void }; onNew?: () => void; onPrompts?: () => void; onCosts?: () => void }

const percent = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : '–');
/** A number and what it is in percent; the one that counts is above (`relative`: the percentage), the other under it in dark. */
const Cell = ({ n, share, relative, title }: { n: ReactNode; share: ReactNode; relative: boolean; title: string }) => <span className="ai-team-part" title={title}><span>{relative ? share : n}</span><small>{relative ? n : share}</small></span>;
const Part = ({ n, of, what, relative }: { n: number; of: number; what: string; relative: boolean }) => <Cell n={n} share={percent(n, of)} relative={relative} title={tr(`{0} of {1} ${what}`, n, of)} />;

type Column = 'name' | 'liked' | 'accepted' | 'rejected' | 'spent';
interface Sorting { by: Column; down: boolean }
/** A column's head: a click sorts by it, smallest first, the next one the other way round. */
function Head({ by, label, sorting, onSort, children }: { by: Column; label: string; sorting: Sorting | null; onSort: (s: Sorting) => void; children: ReactNode }) {
  const on = sorting?.by === by, down = on && sorting.down;
  return <button type="button" className={`ai-team-head${on ? ' on' : ''}`} title={tr('{0}. Click to sort', label)} aria-label={tr('Sort by: {0}{1}', label, on ? tr(', now {0}', down ? tr('descending') : tr('ascending')) : '')} onClick={() => onSort({ by, down: on && !down })}>
    {children}{on && <svg className="ai-team-arrow" viewBox="0 0 10 14" width="9" height="13" fill="none" stroke="currentColor" strokeWidth="1.700" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={down ? 'M5 1.500v11M1.500 9L5 12.500 8.500 9' : 'M5 12.500v-11M1.500 5L5 1.500 8.500 5'} /></svg>}</button>;
}

const GAP = 12; // px at least between those chosen and the others
/**
 * `only`: whose threads are shown, null for all. Those chosen stand at the left, with a full circle, the others at the right, with an empty one. Both are in the menu's order.
 * All have their first name where there is room; else only those chosen. Then the others keep as many circles as there is room for, at least one, and +N; then as many of those
 * chosen as fit keep their name, from the left, with a + before the circles of the rest of them; and at last those circles are counted too.
 * Pointing at one shows its name and model.
 */
export function TeamMenu({ assistants, threads, only, onChange, most = Infinity, actions, wanted, onShown }: { /** No more than so many can be chosen. */ most?: number; assistants: AssistantView[]; /** All of them, for the numbers. */ threads: ThreadView[]; only: string[] | null; onChange: (only: string[] | null) => void; /** Missing where one only chooses, as in a thread's settings. */ actions?: TeamActions; /** Open the menu, and say so. */ wanted?: boolean; onShown?: () => void }) {
  const online = useOnline(), [menu, setMenu] = useState<HTMLElement | null>(null), [seen, setSeen] = useState<AssistantView[]>([]), { trigger, balloon, shut } = usePriceBalloon();
  const box = useRef<HTMLSpanElement>(null), ruler = useRef<HTMLSpanElement>(null), n = assistants.length, [fits, setFits] = useState({ /** So many have their name. */ names: 0, /** So many of those chosen are shown, and of the others. */ on: n, off: 0 });
  const chosen = (id: string) => !only || only.includes(id);
  const costs = useCosts(), [kept, setSorting] = useLocalState<Sorting | null>('rs.aiTeamSort', null), sorting = !costs && kept?.by === 'spent' ? null : kept, [relative, setRelative] = useLocalState('rs.aiTeamPercent', false);
  const rows = assistants.map((a) => ({ a, t: tookInAll(threads, a.id) }));
  // What all cost together, those removed since included; in two currencies there is no such sum.
  const paid = threads.flatMap((t) => t.each ?? []).filter((x) => x.currency), total = new Set(paid.map((x) => x.currency)).size === 1 ? paid.reduce((sum, x) => sum + x.cost, 0) : 0;
  /** What a row is sorted by: what stands above in that column. One without any suggestion or answer has no percentage and comes lowest. */
  const weight = ({ t }: (typeof rows)[number], by: Exclude<Column, 'name'>): number => {
    if (by === 'spent') return t.spent.reduce((sum, x) => sum + x.cost, 0);
    const of = by === 'liked' ? t.answers : t.made;
    return !relative ? t[by] : of ? t[by] / of : -1;
  };
  if (sorting) { const { by, down } = sorting; rows.sort((x, y) => (down ? -1 : 1) * (by === 'name' ? x.a.nickname.localeCompare(y.a.nickname) : weight(x, by) - weight(y, by))); }
  const first = new Map(firstNames(assistants.map((a) => a.nickname)).map((name, i) => [assistants[i]!.id, name])), inOrder = rows.map((x) => x.a), yes = inOrder.filter((a) => chosen(a.id)), no = inOrder.filter((a) => !chosen(a.id)), row = [...yes, ...no];
  useLayoutEffect(() => {
    const fit = () => {
      const [one, more, plus, ...named] = [...ruler.current!.children].map((x) => x.getBoundingClientRect().width) as [number, number, number, ...number[]];
      const room = box.current!.clientWidth - (yes.length && no.length ? GAP : 0), sum = (k: number) => named.slice(0, k).reduce((a, b) => a + b, 0), y = yes.length, all = no.length * one;
      const next = (names: number, on: number, off: number) => setFits((was) => (was.names === names && was.on === on && was.off === off ? was : { names, on, off }));
      if (sum(n) <= room) return next(n, y, no.length);
      if (y && sum(y) + all <= room) return next(y, y, no.length);
      // The others need at least one circle and +N; what the chosen ones leave is filled with more of their circles.
      const few = Math.min(all, one + more), left = room - few, others = (used: number) => (used + all <= room ? no.length : Math.max(1, Math.floor((room - used - more) / one)));
      for (let names = y; names > 0; names--) { const used = sum(names) + (names < y ? plus : 0) + (y - names) * one; if (used <= left) return next(names, y, others(used)); }
      if (y * one <= left) return next(0, y, others(y * one));
      const on = Math.max(0, Math.floor((left - more) / one));
      next(0, on, others(on * one + more));
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(box.current!); watch.observe(ruler.current!);
    return () => watch.disconnect();
  }, [row.map((a) => a.id + first.get(a.id)).join(), yes.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (wanted) { setMenu(button.current); onShown?.(); } }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = Math.min(fits.on, yes.length), offs = Math.min(fits.off, no.length), names = Math.min(fits.names, n), restOn = yes.slice(on), restOff = no.slice(offs);
  const counted = (who: AssistantView[]) => who.length > 0 && <span className="ai-team-more" {...hint(who)}>+{who.length}</span>;
  const one = (a: AssistantView, i: number, named: boolean) => <span key={a.id} className={'ai-team-one' + (named ? ' named' : '') + (chosen(a.id) ? '' : ' off') + (i === yes.length ? ' apart' : '')} style={{ '--c': a.colour } as CSSProperties} {...hint([a])}><Circle colour={a.colour} full={chosen(a.id)} />{named && <span>{first.get(a.id)}</span>}</span>;
  const hint = (who: AssistantView[]) => ({ onPointerEnter: (e: PointerEvent<HTMLElement>) => { if (e.pointerType === 'mouse' && !menu) { setSeen(who); trigger.onPointerEnter(e); } }, onPointerLeave: trigger.onPointerLeave });
  const flip = (id: string) => { const next = assistants.map((a) => a.id).filter((x) => (x === id) !== chosen(x)); onChange(next.length === n ? null : next); };
  // All, or as many as may be chosen: those chosen stay, and the next ones in the menu's order join them.
  const full = yes.length >= Math.min(most, n), limit = tr('At most {0} can be chosen', most);
  const all = () => { if (full) return onChange([]); if (n <= most) return onChange(null); const ids = new Set([...yes, ...no].slice(0, most).map((a) => a.id)); onChange(assistants.map((a) => a.id).filter((x) => ids.has(x))); };
  const [more, setMore] = useState<{ a: AssistantView; at: HTMLElement } | null>(null), moreOpen = useRef(false);
  moreOpen.current = !!more;
  // While an assistant's own menu is open, a click in it is not one outside this menu.
  const close = () => { if (!moreOpen.current) setMenu(null); }, then = (fn: () => void) => () => { setMore(null); setMenu(null); fn(); };
  const off = (ok: boolean, title: string) => ({ disabled: !ok, title: ok ? title : `${title}. ${NEEDS_ONLINE}`, 'aria-label': title });
  const itemsOf = (a: AssistantView): MenuItem[] => [
    { label: tr('Open private chat'), disabled: !online && !actions?.canChat(a.id), onClick: then(() => actions?.onChat(a.id)) },
    ...(actions?.owner ? ['sep', { label: tr('Duplicate'), disabled: !online, onClick: then(() => actions.owner!.onDuplicate(a)) }, { label: tr('Settings'), disabled: !online, onClick: then(() => actions.owner!.onSettings(a)) },
      { label: tr('Remove'), danger: true, disabled: !online, onClick: then(() => actions.owner!.onRemove(a)) }] as MenuItem[] : [])];
  return <>
    <button ref={button} type="button" className="ai-team-open" disabled={!n && !actions?.onPrompts} aria-haspopup="menu" aria-expanded={!!menu} aria-label={!n ? tr('No assistants') : tr('Assistants: {0} chosen. Choose{1}', only ? yes.map((a) => a.nickname).join(', ') || tr('none') : tr('all'), actions ? ` ${tr('and manage')}` : '')} onClick={(e) => { const el = e.currentTarget; shut(); setMenu((was) => (was ? null : el)); }}>
      <span ref={box} className="ai-team">{!n && <span className="ai-team-none">{tr('No assistants')}</span>}{row.slice(0, names).map((a, i) => one(a, i, true))}{names > 0 && names < yes.length && <span className="ai-team-plus" aria-hidden="true">+</span>}
        {yes.slice(names, on).map((a, i) => one(a, names + i, false))}{counted(restOn)}{names <= yes.length && <>{no.slice(0, offs).map((a, i) => one(a, yes.length + i, false))}{counted(restOff)}</>}
        <span ref={ruler} className="ai-team-ruler" aria-hidden="true"><span className="ai-team-one" /><span className="ai-team-more">+{n}</span><span className="ai-team-plus">+</span>{row.map((a) => <span key={a.id} className="ai-team-one named"><Circle colour={a.colour} /><span>{first.get(a.id)}</span></span>)}</span></span>
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg></button>
    {actions?.onNew && <button type="button" className="ai-team-add" {...off(online, tr('Add new assistant'))} onClick={actions.onNew}><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></button>}
    {seen.length > 0 && balloon(seen.map((a) => <div key={a.id} className="ai-team-hint"><b style={{ color: a.colour }}>{a.nickname}</b><div className="ai-who-model">{a.model?.name ?? tr('No model')}</div></div>))}
    {menu && <Menu anchor={menu} items={[]} className={'ai-who-menu ai-team-menu' + (costs ? '' : ' no-costs')} style={{ maxHeight: `max(220px, calc(100dvh - ${Math.round(menu.getBoundingClientRect().bottom) + 10}px))` }} onClose={close}>
      {n > 0 && <div className="ai-team-row ai-team-heads"><span className="ai-team-first"><input type="checkbox" ref={(el) => { if (el) el.indeterminate = yes.length > 0 && !full; }} checked={full} aria-label={tr('Select all')} title={full ? tr('Deselect all') : n > most ? tr('Select {0}, the most that can be chosen', most) : tr('Select all')} onChange={all} />
          <Head by="name" label={tr('Name')} sorting={sorting} onSort={setSorting}>{tr('Name/Model')}</Head></span>
        <Head by="liked" label={tr('Answers that were well done')} sorting={sorting} onSort={setSorting}><HeartIcon on /></Head><Head by="accepted" label={tr('Suggestions accepted')} sorting={sorting} onSort={setSorting}><DecisionIcon state="accepted" /></Head>
        <Head by="rejected" label={tr('Suggestions rejected')} sorting={sorting} onSort={setSorting}><DecisionIcon state="rejected" /></Head>{costs && <Head by="spent" label={tr('Spent in the threads')} sorting={sorting} onSort={setSorting}><CostsIcon /></Head>}
        <button type="button" className="ai-team-switch" aria-pressed={relative} title={relative ? tr('Percentages count: click for the numbers') : tr('Numbers count: click for the percentages')} aria-label={tr('Percentages above, and sort by them')} onClick={() => setRelative(!relative)}><NumberPercentIcon relative={relative} /></button></div>}
      <div className="ai-team-list" onScroll={() => setMore(null)}>{rows.map(({ a, t }) => { const name = first.get(a.id)!; return <div key={a.id} className="ai-team-row">
        <button type="button" className="menu-item" role="menuitemcheckbox" aria-checked={chosen(a.id)} {...(yes.length >= most && !chosen(a.id) ? { disabled: true, title: limit } : {})} onClick={() => flip(a.id)}><Circle colour={a.colour} full={chosen(a.id)} />
          <span className="ai-team-name"><b style={{ color: a.colour }}>{a.nickname}</b><span className="muted">{a.model?.name ?? tr('No model')}</span>{a.problem && <span className="ai-problem">{trd(a.problem)}</span>}</span></button>
        <Part n={t.liked} of={t.answers} what={tr('answers were well done')} relative={relative} /><Part n={t.accepted} of={t.made} what={tr('suggestions were accepted')} relative={relative} /><Part n={t.rejected} of={t.made} what={tr('suggestions were rejected')} relative={relative} />
        {costs && <Cell relative={relative && total > 0} title={tr('What {0} cost in the threads{1}', a.nickname, total ? tr(', and its part of what all cost') : '')} n={t.spent.map((x) => x.text).join(' + ') || '–'} share={total ? percent(t.spent[0]?.cost ?? 0, total) : ''} />}
        {actions && <button type="button" className="ai-team-do" aria-haspopup="menu" aria-expanded={more?.a.id === a.id} title={tr('More for {0}', name)} aria-label={tr('More for {0}', name)} onClick={(e) => { const at = e.currentTarget; setMore((was) => (was?.a.id === a.id ? null : { a, at })); }}>⋯</button>}</div>; })}</div>
      {actions && (actions.onNew || actions.onPrompts || actions.onCosts) && <div className="ai-team-foot">
        {actions.onNew && <button type="button" className="linklike" {...off(online, tr('New assistant'))} onClick={then(actions.onNew)}>{tr('New assistant')}</button>}
        {actions.onPrompts && <button type="button" className="linklike" {...off(online, tr('Prompts for all assistants'))} onClick={then(actions.onPrompts)}>{tr('Shared prompt')}</button>}
        {actions.onCosts && <button type="button" className="linklike" {...off(online, tr('AI costs and monthly limit'))} onClick={then(actions.onCosts)}>{tr('Costs')}</button>}</div>}</Menu>}
    {menu && more && <Menu anchor={more.at} items={itemsOf(more.a)} onClose={() => setMore(null)} />}</>;
}

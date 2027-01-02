// Right panel, Assistants: the shared threads (Bible, decision log 2026-12-25). Their list, a thread, and starting one.
import { numberLocale, tr, trd, trx } from './i18n.ts';
import { useCosts } from './costs.tsx';
import { PersonFace } from './PersonFace.tsx';
import { Spinner } from './Spinner.tsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { AssistantView } from '../../src/server/assistants.ts';
import type { MessageView } from '../../src/server/prompts.ts';
import type { ThreadEstimate, ThreadPage as Page, ThreadView } from '../../src/server/threads.ts';
import { AnswerText, Cost, Dot, EstimateCoin, short, Foot, Heart, canPraise, LeadIcon, Loading, pending, silent, spentOn, pricesOf, useFirstReads, useReads, useTail, type OpenPart, OfflineNote } from './aiParts.tsx';
import { ContextPicker } from './ContextPicker.tsx';
import type { Choice } from '../../src/shared/contextTree.ts';
import type { ModelView } from '../../src/server/models.ts';
import { ChatCount, DecisionCount, HeartIcon, SearchIcon } from './icons.tsx';
import { Suggestions } from './Suggestions.tsx';
import { ownNumbers } from '../../src/shared/suggestions.ts';
import { formatMoney, type Currency } from '../../src/shared/llm.ts';
import { AssistantsHelp } from './TimelineHelp.tsx';
import { TeamMenu, type TeamActions } from './TeamMenu.tsx';
import { AgentName, Names, Receivers, shortNames, WhoAnswers, tookIn } from './WhoAnswers.tsx';
import { ThreadEvent, ThreadMark, threadName, useAi, type Aim, type ThreadSeed } from './aiThreads.tsx';
import { api } from './api.ts';
import { editionParam, useEdition } from './edition.ts';
import { ago, formatDateTime } from './format.ts';
import { isOnline, needsOnline, useOnline } from './offline/status.ts';
import { keep, keptOf, threadKey } from './aiKeep.ts';
import type { Edition, Story } from './types.ts';
import { Confirm, Dialog, MenuButton, Message, errorText, useIsMobile, useLocalState, type MenuItem } from './ui.tsx';

const editionOf = (projectId: string) => new URLSearchParams(editionParam(projectId)).get('edition') ?? undefined;
const plural = (n: number, w: string) => tr(`{0} ${w}${n === 1 ? '' : 's'}`, n);

/** A thread in three rows: its name and when it last changed; its first words; who is in it, and how much was said and suggested. */
function ThreadCard({ t, edition, away, assistants, onOpen }: { t: ThreadView; /** Said on the card when threads of several are shown. */ edition?: Edition; /** Opening it changes the edition of the script. */ away: boolean; assistants: AssistantView[]; onOpen: () => void }) {
  const online = useOnline(), counts = t.suggestions ?? { open: 0, accepted: 0, rejected: 0 }, there = online || (!away && !!keptOf(threadKey(t.id)));
  const costs = useCosts(), spent = (t.each ?? []).reduce((n, x) => ({ input: n.input + x.input, output: n.output + x.output, cost: n.cost + x.cost, currency: x.currency ?? n.currency }), { input: 0, output: 0, cost: 0, currency: null as Currency | null });
  return (
    <article className={'ai-thread' + (t.unread ? ' new' : '') + (t.title && t.opening ? '' : ' bare')} onClick={(e) => { if (there && !(e.target as Element).closest('button')) onOpen(); }}>
      {/* The whole card opens the thread; the names and the counters, with their hints, lie above this button. */}
      <button type="button" className="ai-thread-open" data-thread-id={t.id} aria-label={tr('Open {0}', threadName(t))} {...needsOnline(there)} onClick={onOpen} />
      <div className="ai-thread-top"><b>{threadName(t)}</b>{t.unread > 0 && <span className="ai-unread" role="img" aria-label={plural(t.unread, 'unread message')} title={plural(t.unread, 'unread message')}>{t.unread}</span>}<span className="ai-when muted small" title={tr('Last changed {0}', formatDateTime(t.updatedAt))}>{t.answering ? tr('answering…') : ago(t.updatedAt)}</span></div>
      {edition && <div className="ai-thread-edition muted small" title={`${edition.languageLabel} · ${edition.title}${away ? tr('. Opening the thread shows the script in this edition') : ''}`}><span className="flag" aria-hidden="true">{edition.flag}</span> {edition.nickname || edition.title}</div>}
      {t.title && t.opening && <div className="ai-thread-text muted small">{t.opening}</div>}
      {costs && spent.currency && <span className="ai-thread-spent ai-num" title={tr('{0} tokens read and {1} written by the assistants, and what they cost', spent.input.toLocaleString(numberLocale()), spent.output.toLocaleString(numberLocale()))}>{short(spent.input)} / {short(spent.output)} <b>{formatMoney(spent.cost, spent.currency)}</b></span>}
      <div className="ai-thread-names small"><Names all={assistants} chosen={assistants.filter((a) => t.assistantIds.includes(a.id))} leadId={t.leadId} took={(id) => tookIn(t, id)} gray follows onMore={onOpen} /></div>
      <span className="ai-thread-counts"><span className="ai-count" role="img" aria-label={plural(t.messages, 'message')} title={plural(t.messages, 'message')}><ChatCount n={t.messages} /></span>
          {(['open', 'accepted', 'rejected'] as const).map((k) => counts[k] > 0 && <span key={k} className={`ai-count ai-sug-count ${k}`} role="img" aria-label={tr(`{0} ${k}`, counts[k])} title={tr(`{0} suggestion${counts[k] === 1 ? '' : 's'} ${k}`, counts[k])}><DecisionCount state={k} n={counts[k]} /></span>)}</span>
    </article>);
}
export const ThreadCards = ({ threads, editions, here, assistants, onOpen }: { threads: ThreadView[]; /** Given when the cards say their edition. */ editions?: Edition[]; /** The edition shown. */ here?: string; assistants: AssistantView[]; onOpen: (id: string) => void }) => <>{threads.map((t) => <ThreadCard key={t.id} t={t} edition={editions?.find((e) => e.id === t.editionId)} away={!!here && t.editionId !== here} assistants={assistants} onOpen={() => onOpen(t.id)} />)}</>;

const STEP = 20, PAUSE = 2000; // ms without typing after which the search starts by itself
/** How the list was left, to find it so again after a visit to a thread. `found`: what the search for `words` gave. */
interface Left { shown: number; top: number; text: string; found: { words: string; ids: string[] } | null }
const places = new Map<string, Left>();
/** The panel's first page: all threads, more of them as one scrolls down; those of some assistants, or with some words. */
export function AllThreads({ listKey, projectId, assistants, actions, teamWanted, onTeamShown, notice, onOpen, onNew }: { listKey: string; projectId: string; assistants: AssistantView[]; actions: TeamActions; /** Open the assistants' menu. */ teamWanted: boolean; onTeamShown: () => void; /** Above the threads. */ notice?: ReactNode; onOpen: (id: string) => void; onNew: (assistantIds?: string[]) => void }) {
  const online = useOnline(), mobile = useIsMobile(), box = useRef<HTMLDivElement>(null), end = useRef<HTMLDivElement>(null), asked = useRef(0), sought = useRef('');
  const ai = useAi(), several = ai.editions.length > 1, here = useEdition()?.id;
  const [onlyHere, setOnlyHere] = useLocalState(`rs.aiHere.${projectId}`, false), wide = several && !onlyHere; // threads of all editions; kept in this browser
  const all = useMemo(() => (wide ? [...ai.threads, ...ai.others].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id)) : ai.threads), [wide, ai.threads, ai.others]);
  // With all editions the list is the same in each, and so is the place in it.
  const placeKey = wide ? `all:${projectId}` : listKey;
  const [was] = useState(() => places.get(placeKey)), top = useRef(was?.top ?? 0);
  const [shown, setShown] = useState(was?.shown ?? STEP), [picked, setPicked] = useLocalState<string[] | null>(`rs.aiOnly.${projectId}`, null); // whose threads, null for all; kept in this browser
  const [text, setText] = useState(was?.text ?? ''), [found, setFound] = useState(was?.found ?? null), [busy, setBusy] = useState(false), [typing, setTyping] = useState(false), [error, setError] = useState('');
  useLayoutEffect(() => { if (box.current) box.current.scrollTop = top.current; }, []);
  // One that was removed since is no longer chosen; when none of them is left, all are.
  const there = picked?.filter((id) => assistants.some((a) => a.id === id)) ?? null, only = !assistants.length || (picked?.length && !there?.length) ? null : there;
  const threads = all.filter((t) => (!only || t.assistantIds.some((id) => only.includes(id))) && (!found || found.ids.includes(t.id)));
  const left = useRef<Omit<Left, 'top'>>(null!);
  left.current = { shown, text, found };
  useEffect(() => () => { places.set(placeKey, { ...left.current, top: top.current }); }, [placeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const again = () => { setShown(STEP); top.current = 0; if (box.current) box.current.scrollTop = 0; };
  const choose = (next: string[] | null) => { setPicked(next); again(); };
  const search = async () => {
    const words = text.trim(), n = ++asked.current;
    sought.current = words; setTyping(false);
    setError('');
    if (!words) { setBusy(false); if (found) { setFound(null); again(); } return; }
    if (!online) { sought.current = ''; return; }
    setBusy(true);
    try { const r = await api<{ ids: string[] }>('GET', `/api/projects/${projectId}/ai-threads/search?q=${encodeURIComponent(words)}${editionParam(projectId, '&')}`); if (n === asked.current) { setFound({ words, ids: r.ids }); again(); } } catch (e) { if (n === asked.current) setError(errorText(e)); }
    if (n === asked.current) setBusy(false);
  };
  useEffect(() => { sought.current ||= was?.found?.words ?? ''; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!text.trim() || !online) return;
    const t = window.setTimeout(() => { if (sought.current !== text.trim()) void search(); else setTyping(false); }, PAUSE);
    return () => window.clearTimeout(t);
  }, [text, online]); // eslint-disable-line react-hooks/exhaustive-deps
  const sums = new Map<Currency, number>();
  for (const x of threads.flatMap((t) => t.each ?? [])) if (x.currency) sums.set(x.currency, (sums.get(x.currency) ?? 0) + x.cost);
  const spent = useCosts() ? [...sums] : [];
  const more = shown < threads.length;
  useEffect(() => {
    if (!more || !end.current) return;
    const watch = new IntersectionObserver((x) => { if (x.some((e) => e.isIntersecting)) setShown((n) => n + STEP); }, { root: box.current, rootMargin: '400px' });
    watch.observe(end.current);
    return () => watch.disconnect();
  }, [more, shown]);
  return (
    <div className="ai-chat">
      <header className="ai-all-head">
        <TeamMenu assistants={assistants} threads={all} only={only} onChange={choose} actions={actions} wanted={teamWanted} onShown={onTeamShown} />
        {!mobile && all.length > 0 && <AssistantsHelp />}
      </header>
      <form className="ai-search" role="search" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <input type="search" value={text} maxLength={200} enterKeyHint="search" placeholder={assistants.length ? tr('Search in threads with selected assistants') : tr('Search in threads')} aria-label={tr('Search in threads')} title={tr('Finds threads with all these words, in any order, also parts of words')} onChange={(e) => { setText(e.target.value); setTyping(!!e.target.value.trim()); if (!e.target.value) { asked.current++; sought.current = ''; setBusy(false); setError(''); if (found) { setFound(null); again(); } } }} />
        <button className="ai-search-go" aria-label={tr('Search')} aria-busy={busy || typing} {...(online ? { title: tr('Search (Enter)') } : {})} {...needsOnline(online)}>{online && (busy || typing) ? <span className="encoding-spinner" aria-hidden /> : <SearchIcon />}</button>
      </form>
      <div className="ai-all-line"><div className="ai-all-sub"><b>{tr('Threads')}</b>{several && <label className="ai-here"><input type="checkbox" checked={onlyHere} onChange={(e) => { setOnlyHere(e.target.checked); again(); }} />{' '}{tr('only in this edition')}</label>}
        <span className="ai-all-end">{spent.length > 0 && <span className="ai-all-spent" title={tr('What the assistants cost in these threads')}><span>{tr('Spent:')}</span> <b>{spent.map(([currency, cost]) => formatMoney(cost, currency)).join(' + ')}</b></span>}
        <span className="muted small ai-all-count">{threads.length}</span>
        <button type="button" className="primary" aria-label={tr('New Thread')} {...needsOnline(online)} onClick={() => onNew(only?.length ? only : undefined)}>{trx('New<0> Thread</0>', <span />)}</button></span></div></div>
      <OfflineNote />
      <Message text={error} onClose={() => setError('')} />
      <div ref={box} className={'ai-list ai-all' + (busy ? ' busy' : '')} onScroll={(e) => { top.current = e.currentTarget.scrollTop; }}>
        {notice}
        {!threads.length && (ai.failed && !all.length ? <p className="ai-problem small" role="alert">{tr('The threads could not be loaded: {0}', ai.failed)}</p> : <p className="muted small">{only && !only.length ? tr('No assistant is chosen.') : found ? tr('Nothing found for "{0}".', found.words) : all.length ? tr('None with these assistants.') : ai.others.length ? (ai.others.length === 1 ? tr('None in this edition. There is one in others: untick "only in this edition" to see it.') : tr('None in this edition. There are {0} in others: untick "only in this edition" to see them.', ai.others.length)) : tr('None yet. In a thread, everyone who may use the assistants talks with one or more of them. You can also start one from a cue, a scene, a note or the messages of a private chat.')}</p>)}
        <ThreadCards threads={threads.slice(0, shown)} editions={wide ? ai.editions : undefined} here={here} assistants={assistants} onOpen={onOpen} />
        {more && <div ref={end} className="ai-more" />}
      </div>
    </div>);
}

// ---- starting a thread ----------------------------------------------------------------------------

interface Setup { title: string; assistantIds: string[]; leadId: string | null; prompt: string; reads: Choice }

/** So many assistants can take part in one thread. */
const MOST = 8;
/** Name, assistants, lead and prompt of a thread, and what is read in it. */
function SetupFields({ value, onChange, assistants, projectId, models }: { value: Setup; onChange: (s: Setup) => void; assistants: AssistantView[]; projectId: string; models: ModelView[] }) {
  const ai = useAi(), all = useMemo(() => [...ai.threads, ...ai.others], [ai.threads, ai.others]);
  const team = assistants.filter((a) => value.assistantIds.includes(a.id));
  const choose = (only: string[] | null) => { const ids = only ?? assistants.map((a) => a.id); onChange({ ...value, assistantIds: ids, leadId: value.leadId && ids.includes(value.leadId) ? value.leadId : null }); };
  return <>
    <label>{tr('Name')}<input value={value.title} maxLength={200} placeholder={tr('Without one, its first words')} onChange={(e) => onChange({ ...value, title: e.target.value })} /></label>
    {/* Without any assistant in the project it is a talk among people, and the rest has no meaning yet. */}
    {assistants.length > 0 && <div><div className="ai-team-lead">
      <div><div className="ai-label">{tr('Assistants')}{assistants.length > MOST && <span className="small">{' '}{tr('(at most {0})', MOST)}</span>}</div>
        <div className="ai-team-pick"><TeamMenu assistants={assistants} threads={all} only={value.assistantIds} most={MOST} onChange={choose} /></div></div>
      {team.length > 1 && <label><span className="ai-label">{tr('Lead')}</span><select value={value.leadId ?? ''} onChange={(e) => onChange({ ...value, leadId: e.target.value || null })}><option value="">{tr('We lead')}</option>{team.map((a) => <option key={a.id} value={a.id}>{a.nickname}</option>)}</select></label>}</div>
      {team.length > 1 && <p className="muted small">{tr('When several are asked, the lead answers last, having read the others.')}</p>}</div>}
    {assistants.length > 0 && <><label>{tr('Prompt for this thread')}<textarea rows={3} maxLength={15000} value={value.prompt} placeholder={tr("Optional. For example: Quill only judges the others' suggestions.")} onChange={(e) => onChange({ ...value, prompt: e.target.value })} /></label>
    <ContextPicker projectId={projectId} value={value.reads} onChange={(reads) => onChange({ ...value, reads })} prices={pricesOf(models, team)} own={value.prompt.length} /></>}
  </>;
}

export function NewThread({ models, projectId, story, seed, assistants, onClose, onMade }: { models: ModelView[]; projectId: string; story: Story; seed: ThreadSeed; assistants: AssistantView[]; onClose: () => void; onMade: (p: Page) => void }) {
  const first = useFirstReads(story)(), online = useOnline();
  const [setup, setSetup] = useState<Setup>({ title: '', assistantIds: seed.assistantIds?.filter((id) => assistants.some((a) => a.id === id)) ?? (assistants.length === 1 ? [assistants[0]!.id] : []), leadId: null, prompt: '', reads: seed.hiddenSceneId ? { script: false, parts: [], documents: [], notes: true, hidden: [seed.hiddenSceneId] } : first });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const carries = !!(seed.messageIds?.length || seed.noteId || seed.suggestion);
  const base = { cueIds: seed.cueIds, noteId: seed.noteId, messageIds: seed.messageIds, suggestion: seed.suggestion, assistantIds: setup.assistantIds, leadId: setup.leadId, prompt: setup.prompt, title: setup.title, reads: setup.reads, edition: editionOf(projectId) };
  const estimate = useEstimate(`/api/projects/${projectId}/ai-threads/estimate`, { ...base, title: undefined, text, to: setup.assistantIds }, setup.assistantIds.length > 0 && !!text.trim());
  const start = async () => {
    setBusy(true);
    try { onMade(await api<Page>('POST', `/api/projects/${projectId}/ai-threads`, { ...base, text: text.trim() || undefined, to: text.trim() ? setup.assistantIds : undefined })); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog title={tr('New thread')} wide onClose={onClose}>
      <form className="ai-form ai-edit" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <div className="ai-edit-body">
        <p className="muted small">{seed.about ? `${tr('It begins with {0}.', seed.about)} ` : ''}{tr('Everyone who may use the assistants can read it and take part.')}</p>
        <label>{carries ? tr('What next? (optional)') : tr('First message')}<textarea autoFocus rows={4} maxLength={30000} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <SetupFields value={setup} onChange={setSetup} assistants={assistants} projectId={projectId} models={models} />
        </div>
        <Message text={error} onClose={() => setError('')} />
        <div className="row end"><span className="ai-problem small ai-remove">{trd(estimate.note)}</span><EstimateCoin each={estimate.each} assistants={assistants} /><button type="button" onClick={onClose}>{tr('Cancel')}</button><button className="primary" {...needsOnline(online, busy || (!carries && !text.trim()))}>{text.trim() && setup.assistantIds.length ? tr('Start and ask') : tr('Start')}</button></div>
      </form>
    </Dialog>);
}

/** The estimate of a prompt, asked for a moment after the last change. */
function useEstimate(url: string, body: object, on: boolean): { /** Why it cannot be asked like this. */ note: string; each: ThreadEstimate['each'] } {
  const [e, setE] = useState<ThreadEstimate | null>(null);
  const [problem, setProblem] = useState('');
  const key = JSON.stringify(body), online = useOnline();
  useEffect(() => {
    setProblem('');
    if (!on || !online) { setE(null); return; }
    let gone = false;
    const t = window.setTimeout(() => { void api<ThreadEstimate>('POST', url, JSON.parse(key)).then((r) => { if (!gone) setE(r); }, (x) => { if (!gone) { setE(null); setProblem(errorText(x)); } }); }, 700);
    return () => { gone = true; window.clearTimeout(t); };
  }, [url, key, on, online]);
  return { note: problem || (e?.each.some((x) => x.tooLong) ? tr('Too much to read for one of the models: choose less.') : ''), each: problem || !e ? [] : e.each };
}

// ---- a thread -------------------------------------------------------------------------------------

export function ThreadPane({ id, aim, models, projectId, meId, story, assistants, onBack, onOpenPart, onChat }: {
  id: string; /** Goes to this message, again with every new `n`. */ aim: (Aim & { n: number }) | null; models: ModelView[]; projectId: string; meId: string; story: Story; assistants: AssistantView[]; onBack: () => void; onOpenPart: OpenPart; onChat: (assistantId: string) => void;
}) {
  const ai = useAi(), costs = useCosts();
  const [page, setPage] = useState<Page | null>(() => keptOf<Page>(threadKey(id)));
  const [error, setError] = useState('');
  const [gone, setGone] = useState('');
  const [text, setText] = useLocalState(`rs.aiDraft.${id}`, '');
  const [asked, setAsked] = useState<string[] | null>(null);
  const [withCue, setWithCue] = useLocalState('rs.aiCue', true);
  // What is on its way to the server: it shows at once, with a loading balloon for each assistant asked.
  const [sending, setSending] = useState<{ text: string; to: string[] } | null>(null);
  const [settings, setSettings] = useState<Setup | null>(null);
  const [removing, setRemoving] = useState<MessageView | null>(null);
  const [removingAll, setRemovingAll] = useState(false);
  const [picked, setPicked] = useState<string[] | null>(null);
  const { context, cueId, control } = useReads(story);
  const online = useOnline(), mobile = useIsMobile(), tail = useTail();
  const url = `/api/ai-threads/${id}`;
  const take = useCallback((next: Page, whole = true) => setPage((now) => {
    if (whole || !now) return next;
    const fresh = new Map(next.messages.map((m) => [m.id, m]));
    const kept = now.messages.map((m) => { const f = fresh.get(m.id); fresh.delete(m.id); return f ?? m; });
    return { ...next, refs: { ...now.refs, ...next.refs }, messages: [...kept, ...fresh.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)) };
  }), []);
  const { reload } = ai;
  useEffect(() => { if (page) keep(threadKey(id), page); }, [id, page]);
  useEffect(() => {
    if (!online) return;
    setError('');
    void api<Page>('GET', url).then((p) => { take(p); reload(); }, (e) => { if (e.status === 404) setGone(tr('This thread is no longer there.')); else if (isOnline()) setError(errorText(e)); });
  }, [url, take, reload, online]);

  const answering = page?.messages.some(pending) ?? false, since = page?.now;
  useEffect(() => {
    if (!since) return;
    let over = false;
    const t = window.setTimeout(async function again(): Promise<void> {
      if (over) return;
      if (document.hidden || !online) { window.setTimeout(() => void again(), 3000); return; }
      try { const p = await api<Page>('GET', `${url}?since=${encodeURIComponent(since)}`); if (!over) take(p, false); } catch (e) { if (!over && (e as { status?: number }).status === 404) { setGone(tr('This thread was removed.')); reload(); } else if (!over) window.setTimeout(() => void again(), 5000); }
    }, answering ? 900 : 6000);
    return () => { over = true; window.clearTimeout(t); };
  }, [since, answering, url, take, online, reload]);
  useEffect(() => { if (page && !answering) reload(); }, [answering]); // eslint-disable-line react-hooks/exhaustive-deps
  // Asked to go to a message: once it is there, and marked for a moment.
  const [aimed, setAimed] = useState<Aim | null>(null), went = useRef(0);
  useLayoutEffect(() => {
    if (!aim || went.current === aim.n || !page?.messages.some((m) => m.id === aim.messageId)) return;
    went.current = aim.n; tail.leave(); setAimed(aim);
    const at = window.setTimeout(() => {
      const el = tail.box.current?.querySelector(`[data-message-id="${aim.messageId}"]`);
      (el?.querySelector('.ai-suggestion.aimed') ?? el)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 60);
    const done = window.setTimeout(() => setAimed(null), 3000);
    return () => { window.clearTimeout(at); window.clearTimeout(done); setAimed(null); };
  }, [aim?.n, page?.messages.some((m) => m.id === aim?.messageId)]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { tail.follow(); }, [page, sending]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn: () => Promise<unknown>, stick = false): Promise<boolean> => { try { if (stick) tail.stick(); const p = await fn(); if (p && (p as Page).thread) take(p as Page); return true; } catch (e) { setError(errorText(e)); return false; } };
  // Asked next: whoever was asked last here, at first the whole team; the person's own choice goes before both.
  const last = page?.messages.filter((m) => m.kind === 'assistant' && !m.movedAt).at(-1)?.promptId;
  const usual = page ? (last ? page.messages.filter((m) => m.promptId === last).map((m) => m.assistantId!) : page.thread.assistantIds) : [];
  /** Those a message went to, each once; one that was removed since keeps its name and colour. */
  const received = (ids: string[]) => [...new Set(ids)].flatMap((x) => { const a = assistants.find((y) => y.id === x), was = page?.assistants[x]; return a ? [{ id: x, nickname: a.nickname, colour: a.colour, model: a.model?.name ?? tr('No model') }] : was ? [{ id: x, nickname: was.nickname, colour: was.colour, model: tr('Removed') }] : []; });
  const to = (asked ?? usual).filter((x) => assistants.some((a) => a.id === x));
  const estimate = useEstimate(`${url}/estimate`, { text, to, context, focusCueId: withCue && cueId ? cueId : undefined, n: page?.messages.length, reads: page?.thread.reads }, !!page && !answering && to.length > 0);
  const broken = assistants.find((a) => to.includes(a.id) && a.problem);
  const send = async () => {
    const t = text.trim();
    if (!t || sending || !online || (to.length > 0 && (answering || broken))) return;
    tail.stick(); setSending({ text: t, to });
    if (await act(() => api('POST', `${url}/messages`, { text: t, to, context, focusCueId: withCue && cueId ? cueId : undefined }), true)) { setText(''); ai.reload(); }
    setSending(null);
  };
  const events = useMemo(() => (page?.made ?? []).map((m) => ({ ...m, event: true as const })), [page?.made]);
  const number = useMemo(() => ownNumbers(page?.messages ?? []), [page?.messages]);
  if (gone) return <div className="panel-body"><p className="muted">{gone}</p><button type="button" onClick={onBack}>{tr('Back')}</button></div>;
  if (!page) return <div className="panel-body"><Message text={error} onClose={onBack} />{!online ? <><OfflineNote /><p className="muted small">{tr('This thread was not loaded before.')}</p><button type="button" onClick={onBack}>{tr('Back')}</button></> : !error && <Spinner />}</div>;
  const t = page.thread, lead = assistants.find((a) => a.id === t.leadId), spent = costs && spentOn(page.messages), from = t.from;
  const canStop = (m: MessageView) => page.canRemoveAll || page.canSetUp || page.messages.find((x) => x.id === m.promptId)?.userId === meId;
  /** Shown at once; the server's word follows. */
  const praise = (m: MessageView, on: boolean) => { setPage((p) => p && { ...p, messages: p.messages.map((x) => (x.id === m.id ? { ...x, wellDone: on && { by: meId } } : x)) }); void act(async () => { try { await api('POST', `/api/ai-messages/${m.id}/well-done`, { on }); } catch (e) { take(await api<Page>('GET', url)); throw e; } }); };
  const canRemove = (m: MessageView) => page.canRemoveAll || (m.kind === 'user' ? m.userId : page.messages.find((x) => x.id === m.promptId)?.userId) === meId;
  const flip = (x: string) => setAsked(to.includes(x) ? to.filter((y) => y !== x) : [...to, x]);
  const menu: MenuItem[] = [
    ...(page.canSetUp ? [{ label: tr('Thread settings'), disabled: !online, onClick: () => setSettings({ title: t.title ?? '', assistantIds: t.assistantIds, leadId: t.leadId, prompt: t.prompt ?? '', reads: t.reads }) } as MenuItem] : []),
    { label: tr('Fork thread'), disabled: !online, onClick: () => setPicked([]) },
    ...(page.canRemoveThread ? ['sep' as const, { label: tr('Remove'), danger: true, disabled: answering || !online, hint: answering ? tr('still answering') : undefined, onClick: () => setRemovingAll(true) }] : []),
  ];
  const items = [...page.messages.map((m) => ({ ...m, event: false as const })), ...events].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <div className="ai-chat">
      <header>
        <button type="button" className="linklike" aria-label={tr('Back to the threads')} onClick={onBack}>←</button>
        <div className="ai-row-name"><b>{threadName(t)}</b>
          <span className="muted small">{lead ? <span className="ai-who"><LeadIcon />{trx('{0} leads', <span style={{ color: lead.colour }}>{lead.nickname}</span>)}</span> : tr('You all lead')}{t.cueIds.length > 0 && ` ${tr('· about {0}', plural(t.cueIds.length, 'cue'))}`}{t.noteId && ` ${tr('· from a note')}`}
            {from ? <> · <button type="button" className="linklike small" onClick={() => ('threadId' in from ? ai.open(from.threadId) : onChat(from.assistantId))}>{'threadId' in from ? tr('from another thread') : tr('from your private chat')}</button></> : t.origin === 'private' && ` ${tr('· from a private chat')}`}</span></div>
        {spent && <span className="muted small ai-num" title={tr('What this thread cost so far')}>{spent}</span>}
        <MenuButton className="more show" title={tr('Thread')} items={menu}>⋯</MenuButton>
      </header>
      <OfflineNote />
      <div className="ai-talk" ref={tail.box} onScroll={tail.onScroll}>
        {items.map((m) => {
          if (m.event) return <ThreadEvent key={m.id} what={tr('New thread from here')} thread={m} />;
          const bot = m.assistantId ? page.assistants[m.assistantId] : undefined, known = m.assistantId ? assistants.find((a) => a.id === m.assistantId) : undefined, mine = m.kind === 'user' && m.userId === meId;
          const who = bot ? bot.nickname : m.kind === 'user' ? (mine ? tr('You') : page.people[m.userId ?? ''] ?? tr('Someone who left')) : tr('Assistant');
          if (m.removed) return <div key={m.id} className="ai-topic plain">{mine ? tr('A message by you was removed') : <>{tr('A message by {0} was removed', who)}</>}</div>;
          const stop = canStop(m) ? () => void act(() => api('POST', `/api/ai-messages/${m.id}/stop`, {})) : undefined;
          if (silent(m)) return <Loading key={`${m.id}:loading`} name={who} colour={bot?.colour ?? '#8a7d76'} by lead={m.asLead} onStop={picked || !online ? undefined : stop} />;
          const chosen = picked?.includes(m.id);
          const heart = !picked && canPraise(m) && <Heart m={m} by={m.wellDone ? (m.wellDone.by === meId ? 'you' : page.people[m.wellDone.by ?? ''] ?? tr('someone who left')) : undefined} onPraise={(on) => praise(m, on)} />;
          return (
            <article key={m.id} data-message-id={m.id} className={`ai-msg ${m.kind}${mine ? ' mine' : ''}${chosen ? ' chosen' : ''}${aimed?.messageId === m.id ? ' aimed' : ''}`} aria-busy={pending(m)} style={bot ? ({ '--c': bot.colour } as CSSProperties) : undefined}
              onClick={picked && !pending(m) ? () => setPicked(chosen ? picked.filter((x) => x !== m.id) : [...picked, m.id]) : undefined}>
              <div className="ai-by small">
                {picked && <input type="checkbox" checked={!!chosen} disabled={pending(m)} readOnly aria-label={tr('Take this message along')} />}
                {known && !picked ? <AgentName a={known} messages={page.messages} /> : <>{bot ? <Dot colour={bot.colour} /> : m.userId && page.people[m.userId] && <PersonFace name={page.people[m.userId]!} pictureId={page.faces[m.userId]} />}<b style={bot && { color: bot.colour }}>{who}</b></>}{m.asLead && <LeadIcon />}<span className="muted" title={formatDateTime(m.movedAt ?? m.at)}>{ago(m.movedAt ?? m.at)}</span>
                {!picked && !pending(m) && (canPraise(m) || canRemove(m)) && <MenuButton className="more show" title={tr('Message')} items={[
                  ...(canPraise(m) ? [{ label: tr('Well done'), icon: <HeartIcon on={!!m.wellDone} />, disabled: !online, onClick: () => praise(m, !m.wellDone) } as MenuItem] : []),
                  ...(canPraise(m) && canRemove(m) ? ['sep' as const] : []),
                  ...(canRemove(m) ? [{ label: tr('Remove…'), danger: true, disabled: !online, onClick: () => setRemoving(m) } as MenuItem] : [])]}>⋯</MenuButton>}
                {!picked && !pending(m) && m.used && <span className="ai-by-cost"><Cost u={m.used} /></span>}</div>
              {(m.text || (!picked && m.suggestions.length > 0)) && <div className={'ai-bubble' + (heart && !m.suggestions.length ? ' hearted' : '')}>{m.text && (m.kind === 'user' ? <div className="ai-text said">{m.text}</div> : <AnswerText m={m} refs={page.refs} onOpenPart={onOpenPart} />)}
              {!picked && <Suggestions heart={heart} aim={aimed?.messageId === m.id ? aimed.no ?? aimed.code : undefined} m={m} number={number} refs={page.refs} can={page.can} people={{ ...page.people, [meId]: 'you' }} onOpenPart={onOpenPart} onDone={() => act(() => api('GET', url))} />}
              {!picked && !m.suggestions.length && heart}</div>}
              {m.kind === 'user' && !picked && <Receivers to={received(page.messages.filter((x) => x.promptId === m.id).map((x) => x.assistantId!))} />}
              {m.kind === 'assistant' && !picked && <Foot m={m} name={who} priced onStop={stop}
                onRetry={answering || bot?.removed ? undefined : () => void act(async () => { await api('POST', `/api/ai-messages/${m.id}/retry`, {}); return api('GET', url); }, true)} />}
            </article>);
        })}
        {sending && <>
          <article className="ai-msg user mine"><div className="ai-by small"><b>{tr('You')}</b></div><div className="ai-bubble"><div className="ai-text said">{sending.text}</div></div><Receivers to={received(sending.to)} /></article>
          {/* The lead answers last, as it will stand once the server has it. */}
          {[...sending.to].sort((a, b) => Number(a === t.leadId) - Number(b === t.leadId)).map((x) => { const a = assistants.find((y) => y.id === x)!, lead = x === t.leadId && sending.to.length > 1; return <Loading key={x} name={a.nickname} colour={a.colour} by lead={lead} />; })}
        </>}
      </div>
      {picked ? <PickedBar n={picked.length} onCancel={() => setPicked(null)} onStart={() => { const ids = page.messages.filter((m) => picked.includes(m.id)).map((m) => m.id); setPicked(null); ai.start({ messageIds: ids, assistantIds: t.assistantIds, about: plural(ids.length, 'message') }); }} /> : (
      <form className="ai-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Message text={error} onClose={() => setError('')} />
        {broken && <p className="ai-problem small">{broken.nickname}: {trd(broken.problem ?? '')}</p>}
        {to.length > 0 && answering && <p className="muted small">{tr('You can send a comment meanwhile: choose nobody.')}</p>}
        {estimate.note && <p className="ai-problem small">{trd(estimate.note)}</p>}
        {assistants.length > 0 && <WhoAnswers assistants={assistants} team={t.assistantIds} leadId={t.leadId} to={to} messages={page.messages} onFlip={flip}><EstimateCoin each={estimate.each} assistants={assistants} /></WhoAnswers>}
        <textarea rows={3} maxLength={30000} value={sending ? '' : text} readOnly={!!sending} aria-label={tr('Message to the thread')} placeholder={to.length ? tr('Ask, or say what should change') : tr('Write a comment for everyone here')} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !mobile && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
        <div className="ai-bar">{to.length > 0 && <div className="ai-options small">{control}<label title={tr('Tells the assistants which cue you are at')}><input type="checkbox" checked={withCue} onChange={(e) => setWithCue(e.target.checked)} /> <span className="ai-cue-word">{trx('<0>Current </0>cue', <span />)}</span></label></div>}
        <div className="ai-send">
          <button className="primary" {...needsOnline(online, !text.trim() || !!sending || (to.length > 0 && (answering || !!broken)))}>{to.length ? tr('Ask {0}', to.length === 1 ? shortNames(assistants).get(to[0]!) : to.length) : tr('Comment')}</button></div></div>
      </form>)}
      {settings && <Dialog title={tr('Thread settings')} wide onClose={() => setSettings(null)}>
        <form className="ai-form ai-edit" onSubmit={(e) => { e.preventDefault(); void act(() => api('PATCH', url, settings)).then((ok) => { if (ok) { setSettings(null); setAsked(null); ai.reload(); } }); }}>
          <div className="ai-edit-body"><SetupFields value={settings} onChange={setSettings} assistants={assistants} projectId={projectId} models={models} /></div>
          <div className="row end"><button type="button" onClick={() => setSettings(null)}>{tr('Cancel')}</button><button className="primary" {...needsOnline(online)}>{tr('Save')}</button></div></form></Dialog>}
      {removingAll && <Confirm title={tr('Remove thread')} danger confirmLabel={tr('Remove')} message={tr('Remove "{0}" with {1} for everyone? Threads forked from it stay. This cannot be undone.', threadName(t), plural(page.messages.length, 'message'))}
        onConfirm={async () => { try { await api('DELETE', url); ai.reload(); onBack(); } catch (e) { setError(errorText(e)); } }} onClose={() => setRemovingAll(false)} />}
      {removing && <Confirm title={tr('Remove message')} danger confirmLabel={tr('Remove')} message={tr('Remove this message for everyone? A trace stays, and the assistants no longer read it. This cannot be undone.')}
        onConfirm={async () => { await act(() => api('DELETE', `/api/ai-messages/${removing.id}`)); }} onClose={() => setRemoving(null)} />}
    </div>);
}

export function PickedBar({ n, onStart, onCancel }: { n: number; onStart: () => void; onCancel: () => void }) {
  const online = useOnline();
  return <div className="ai-composer ai-picked"><span className="small muted">{n ? tr('{0} chosen', plural(n, 'message')) : tr('Choose the messages to take along')}</span>
    <button type="button" onClick={onCancel}>{tr('Cancel')}</button><button type="button" className="primary" {...needsOnline(online, !n)} onClick={onStart}>{tr('Start a thread')}</button></div>;
}

/** Under a note in the Notes panel: its thread, or a way to start one. */
export function NoteThread({ noteId, about }: { noteId: string; about: string }) {
  const ai = useAi(), have = ai.byNote.get(noteId), online = useOnline();
  if (!ai.on) return null;
  return have ? <ThreadMark threads={have} words /> : <button type="button" className="linklike small" {...needsOnline(online)} onClick={() => ai.start({ noteId, about })}>{tr('Start a thread')}</button>;
}

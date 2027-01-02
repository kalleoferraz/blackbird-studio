// What the whole Script View knows of the shared threads with assistants: their list, the marks on cues and notes, the cues
// chosen for a new one, and opening them in the right panel (Assistants.tsx).
import { tr, trx } from './i18n.ts';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { CueChange, CueMention, ThreadView } from '../../src/server/threads.ts';
import { api } from './api.ts';
import { editionParam } from './edition.ts';
import { formatDateTime } from './format.ts';
import { AssistantIcon, SuggestionIcon } from './icons.tsx';
import { isOnline, needsOnline, onOnlineChange, useOnline } from './offline/status.ts';
import type { Edition } from './types.ts';
import { Menu, errorText, type MenuItem } from './ui.tsx';

/** What a new thread begins with. */
export interface ThreadSeed { cueIds?: string[]; noteId?: string; messageIds?: string[]; /** Suggestions of a private answer: one, or all that are open. */ suggestion?: { messageId: string; no?: number }; assistantIds?: string[]; /** Started on a hidden scene itself: the only way one is read. */ hiddenSceneId?: string; about: string }
/** A message to go to in a thread, and in it the suggestion about the part with this code. */
export interface Aim { messageId: string; code: string; /** This suggestion, rather than all about the part. */ no?: number }
export type AiRequest = { n: number } & ({ threadId: string; aim?: Aim } | { seed: ThreadSeed });
export interface AiInfo {
  /** Whether this person may use the assistants here. */
  on: boolean;
  threads: ThreadView[]; /** Those of the project's other editions, and the editions themselves. */ others: ThreadView[]; editions: Edition[]; /** Why the list could not be read; empty when it was. */ failed: string; /** Shows the script in another edition. */ toEdition: (id: string) => void; byCue: Map<string, ThreadView[]>; byNote: Map<string, ThreadView[]>; unread: number;
  /** The cues ticked in the script for a new thread; null while none are being chosen. */
  picked: ReadonlySet<string> | null;
  pick: (cueId: string) => void; stopPicking: () => void;
  request: AiRequest | null; open: (threadId: string, aim?: Aim) => void; start: (seed: ThreadSeed) => void; reload: () => void; /** Goes to where the cue was last mentioned in a thread. */ openMention: (cueId: string) => void; mentionOf: (cueId: string) => Promise<CueMention>; /** The suggestion the cue is marked for, if there is one. */ changeOf: (cueId: string) => CueChange | undefined;
  /** After the script was changed from a thread: reads again what is on screen. */
  changed: () => void;
}
const NONE: AiInfo = { on: false, threads: [], others: [], editions: [], failed: '', toEdition: () => undefined, byCue: new Map(), byNote: new Map(), unread: 0, picked: null, pick: () => undefined, stopPicking: () => undefined, request: null, open: () => undefined, openMention: () => undefined, mentionOf: () => Promise.reject(new Error('off')), changeOf: () => undefined, start: () => undefined, reload: () => undefined, changed: () => undefined };
export const AiContext = createContext<AiInfo>(NONE);
export const useAi = () => useContext(AiContext);

/** `show`: brings the Assistants panel forward. */
export function useAiThreads(projectId: string, editionId: string | null, on: boolean, show: () => void, onChanged: () => void, editions: Edition[], toEdition: (id: string) => void): AiInfo {
  const [threads, setThreads] = useState<ThreadView[]>([]), [others, setOthers] = useState<ThreadView[]>([]), [failed, setFailed] = useState('');
  const [changes, setChanges] = useState<CueChange[]>([]);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [request, setRequest] = useState<AiRequest | null>(null);
  const changing = useRef(onChanged); changing.current = onChanged;
  const showing = useRef(show); showing.current = show;
  const moving = useRef(toEdition); moving.current = toEdition;
  const seen = useRef('');
  const reload = useCallback(() => {
    if (!on || !editionId || !isOnline()) return;
    void api<{ threads: ThreadView[]; others: ThreadView[]; changes: CueChange[] }>('GET', `/api/projects/${projectId}/ai-threads${editionParam(projectId)}`).then((r) => {
      // The script draws anew only when something changed.
      setFailed('');
      const key = JSON.stringify([r.threads, r.others, r.changes]);
      if (key !== seen.current) { seen.current = key; setThreads(r.threads); setOthers(r.others); setChanges(r.changes); }
    }, (e) => { if (isOnline()) setFailed(errorText(e)); });
  }, [projectId, editionId, on]);
  useEffect(() => {
    seen.current = ''; setThreads([]); setOthers([]); setFailed(''); setChanges([]); setPicked(null); reload();
    const t = window.setInterval(() => { if (!document.hidden) reload(); }, 25_000);
    const back = () => { if (!document.hidden) reload(); };
    document.addEventListener('visibilitychange', back);
    const online = onOnlineChange(reload);
    return () => { online(); window.clearInterval(t); document.removeEventListener('visibilitychange', back); };
  }, [reload]);
  return useMemo<AiInfo>(() => {
    if (!on) return NONE;
    const byCue = new Map<string, ThreadView[]>(), byNote = new Map<string, ThreadView[]>();
    const put = (m: Map<string, ThreadView[]>, k: string, t: ThreadView) => { const l = m.get(k); if (l) l.push(t); else m.set(k, [t]); };
    for (const t of threads) { for (const c of t.cueIds) put(byCue, c, t); if (t.noteId) put(byNote, t.noteId, t); }
    const byCode = new Map(changes.map((c) => [c.code, c])), changeOf = (cueId: string) => byCode.get(cueId.slice(-6));
    const mentionOf = (cueId: string) => api<CueMention>('GET', `/api/projects/${projectId}/ai-threads/mention?cue=${cueId}${editionParam(projectId, '&')}`);
    return {
      changeOf,
      on, threads, others, editions, failed, toEdition: (id) => moving.current(id), byCue, byNote, unread: threads.filter((t) => t.unread).length, picked, request, reload, changed: () => changing.current(),
      pick: (id) => setPicked((now) => { const next = new Set(now ?? []); if (!next.delete(id)) next.add(id); return next.size ? next : null; }),
      stopPicking: () => setPicked(null),
      open: (threadId, aim) => { setRequest({ n: Date.now(), threadId, aim }); showing.current(); },
      mentionOf,
      openMention: (cueId) => {
        // The suggestion it is marked for; without one, where it was last spoken of.
        const made = changeOf(cueId);
        if (made) { setRequest({ n: Date.now(), threadId: made.threadId, aim: { messageId: made.messageId, code: made.code, no: made.no } }); showing.current(); return; }
        const own = byCue.get(cueId)?.[0]?.id;
        const go = (id: string | undefined, messageId: string | null) => { if (id) { setRequest({ n: Date.now(), threadId: id, ...(messageId ? { aim: { messageId, code: cueId.slice(-6) } } : {}) }); showing.current(); } };
        void mentionOf(cueId).then((r) => go(r.threadId, r.messageId), () => go(own, null));
      },
      start: (seed) => { setPicked(null); setRequest({ n: Date.now(), seed }); showing.current(); },
    };
  }, [on, threads, others, editions, failed, changes, picked, request, reload, projectId]);
}

export const threadName = (t: Pick<ThreadView, 'title' | 'opening'>): string => t.title || (t.opening.length > 60 ? `${t.opening.slice(0, 58).trimEnd()}…` : t.opening) || tr('Thread');

/** In a talk, where another thread began or is: its name (without one, its first words) and the way there. */
export function ThreadEvent({ what, thread }: { what: string; thread: { id: string; title: string | null } }) {
  const ai = useAi(), known = ai.threads.find((t) => t.id === thread.id) ?? ai.others.find((t) => t.id === thread.id), name = thread.title || (known ? threadName(known) : tr('without a name'));
  return <div className="ai-event small"><div>{what}: <b>{name}</b></div><button type="button" aria-label={tr('Open the thread {0}', name)} onClick={() => ai.open(thread.id)}>{tr('Open it')}</button></div>;
}

/** The mark on a cue or note that is discussed in threads: opens the thread, or a list of them. */
export function ThreadMark({ threads, words }: { threads: ThreadView[] | undefined; words?: boolean }) {
  const ai = useAi();
  const [at, setAt] = useState<HTMLElement | null>(null);
  if (!threads?.length) return null;
  const label = threads.length === 1 ? tr('Thread: {0}', threadName(threads[0]!)) : tr('{0} threads', threads.length);
  return <>
    <button type="button" className={words ? 'linklike small' : 'notes-btn ind ai-mark' + (threads.some((t) => t.unread) ? ' new' : '')} title={label} aria-label={label}
      onClick={(e) => { e.stopPropagation(); if (threads.length === 1) ai.open(threads[0]!.id); else setAt(at ? null : e.currentTarget); }}>{words ? (threads.length === 1 ? tr('Open thread') : tr('{0} threads', threads.length)) : <AssistantIcon />}</button>
    {at && <Menu anchor={at} onClose={() => setAt(null)} items={threads.map((t): MenuItem => ({ label: threadName(t), onClick: () => ai.open(t.id) }))} />}
  </>;
}

const SUGGESTED = { add: tr('New cue suggested'), edit: tr('Change suggested'), move: tr('Move suggested'), remove: tr('Removal suggested') }, SPOKEN = { named: tr('Mentioned'), seen: tr('Talked about'), about: tr('Thread started') };
const LEFT = tr('someone who left');
/**
 * The mark on a cue: the state of the suggestion about it, or that threads are about it; a click goes there. Pointing at it
 * (or reaching it with the keyboard) shows who, where and why; without a suggestion that is asked for only then.
 */
export function CueMark({ cueId }: { cueId: string }) {
  const ai = useAi(), made = ai.changeOf(cueId), threads = ai.byCue.get(cueId);
  const [at, setAt] = useState<CSSProperties | null>(null), [spoken, setSpoken] = useState<CueMention | null>(null);
  if (!made && !threads?.length) return null;
  const title = (id: string) => { const t = ai.threads.find((x) => x.id === id); return t ? threadName(t) : tr('a thread'); };
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect(), up = r.top > window.innerHeight / 2;
    setAt({ right: Math.max(8, window.innerWidth - r.right), ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }) });
    if (!made) ai.mentionOf(cueId).then(setSpoken, () => undefined);
  };
  const shut = () => setAt(null);
  const lines = (what: string, by: string | null, when: string, thread: string, rest?: ReactNode) => <>
    <p>{trx('{0} by {1} on {2}', <b>{what}</b>, by ?? LEFT, formatDateTime(when))}</p><p>{trx('in {0}', <i>{thread}</i>)}</p>{rest}</>;
  const d = made?.decided;
  return <>
    <button type="button" className={'notes-btn ind ai-mark' + (threads?.some((t) => t.unread) ? ' new' : '')} aria-label={made ? `${SUGGESTED[made.kind]}${made.state === 'open' ? '' : `, ${tr(made.state)}`}` : tr('In threads: {0}', threads!.map(threadName).join(', '))}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') show(e.currentTarget); }} onPointerLeave={shut} onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget); }} onBlur={shut}
      onClick={(e) => { e.stopPropagation(); shut(); ai.openMention(cueId); }}>{made ? <SuggestionIcon state={made.state} /> : <AssistantIcon />}</button>
    {at && createPortal(<div className="ai-mark-pop" role="tooltip" style={at}>
      {made ? lines(SUGGESTED[made.kind], made.by, made.at, title(made.threadId), <>
        {made.reason && <p className="ai-pop-long">{made.reason}</p>}
        {d && <p className={`ai-pop-long ${made.state}`}>{trx('{0} by {1} on {2}', <b>{made.state === 'accepted' ? tr('Accepted') : tr('Rejected')}</b>, d.by ?? LEFT, formatDateTime(d.at))}{d.why && tr('. Reason: {0}', d.why)}</p>}</>)
        : spoken ? lines(SPOKEN[spoken.how], spoken.by, spoken.at, title(spoken.threadId)) : <p>{trx('in {0}', <i>{threadName(threads![0]!)}</i>)}</p>}
    </div>, document.body)}
  </>;
}

/** While cues are being chosen: how many, and what to do with them. */
export function PickBar() {
  const ai = useAi(), n = ai.picked?.size ?? 0, online = useOnline();
  if (!n) return null;
  const about = (n === 1 ? tr('{0} cue', n) : tr('{0} cues', n));
  return (
    <div className="ai-pickbar" role="toolbar" aria-label={tr('Chosen cues')}><span>{tr('{0} chosen', about)}</span>
      <button type="button" className="primary" {...needsOnline(online)} onClick={() => ai.start({ cueIds: [...ai.picked!], about })}>{tr('Start a thread')}</button>
      <button type="button" onClick={ai.stopPicking}>{tr('Cancel')}</button></div>);
}

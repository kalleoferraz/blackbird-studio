// What the whole Script View knows of the shared threads with assistants: their list, the marks on cues and notes, the cues
// chosen for a new one, and opening them in the right panel (Assistants.tsx).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { CueChange, ThreadView } from '../../src/server/threads.ts';
import { api } from './api.ts';
import { editionParam } from './edition.ts';
import { AssistantIcon } from './icons.tsx';
import { isOnline, needsOnline, onOnlineChange, useOnline } from './offline/status.ts';
import { Menu, type MenuItem } from './ui.tsx';

/** What a new thread begins with. */
export interface ThreadSeed { cueIds?: string[]; noteId?: string; messageIds?: string[]; /** Suggestions of a private answer: one, or all that are open. */ suggestion?: { messageId: string; no?: number }; assistantIds?: string[]; /** Started on a hidden scene itself: the only way one is read. */ hiddenSceneId?: string; about: string }
/** A message to go to in a thread, and in it the suggestion about the part with this code. */
export interface Aim { messageId: string; code: string; /** This suggestion, rather than all about the part. */ no?: number }
export type AiRequest = { n: number } & ({ threadId: string; aim?: Aim } | { seed: ThreadSeed });
export interface AiInfo {
  /** Whether this person may use the assistants here. */
  on: boolean;
  threads: ThreadView[]; byCue: Map<string, ThreadView[]>; byNote: Map<string, ThreadView[]>; unread: number;
  /** The cues ticked in the script for a new thread; null while none are being chosen. */
  picked: ReadonlySet<string> | null;
  pick: (cueId: string) => void; stopPicking: () => void;
  request: AiRequest | null; open: (threadId: string, aim?: Aim) => void; start: (seed: ThreadSeed) => void; reload: () => void; /** Goes to where the cue was last mentioned in a thread. */ openMention: (cueId: string) => void; /** What a suggestion did to the cue, if one did. */ changeOf: (cueId: string) => CueChange | undefined;
  /** After the script was changed from a thread: reads again what is on screen. */
  changed: () => void;
}
const NONE: AiInfo = { on: false, threads: [], byCue: new Map(), byNote: new Map(), unread: 0, picked: null, pick: () => undefined, stopPicking: () => undefined, request: null, open: () => undefined, openMention: () => undefined, changeOf: () => undefined, start: () => undefined, reload: () => undefined, changed: () => undefined };
export const AiContext = createContext<AiInfo>(NONE);
export const useAi = () => useContext(AiContext);

/** `show`: brings the Assistants panel forward. */
export function useAiThreads(projectId: string, editionId: string | null, on: boolean, show: () => void, onChanged: () => void): AiInfo {
  const [threads, setThreads] = useState<ThreadView[]>([]);
  const [changes, setChanges] = useState<CueChange[]>([]);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [request, setRequest] = useState<AiRequest | null>(null);
  const changing = useRef(onChanged); changing.current = onChanged;
  const showing = useRef(show); showing.current = show;
  const seen = useRef('');
  const reload = useCallback(() => {
    if (!on || !editionId || !isOnline()) return;
    void api<{ threads: ThreadView[]; changes: CueChange[] }>('GET', `/api/projects/${projectId}/ai-threads${editionParam(projectId)}`).then((r) => {
      // The script draws anew only when something changed.
      const key = JSON.stringify([r.threads, r.changes]);
      if (key !== seen.current) { seen.current = key; setThreads(r.threads); setChanges(r.changes); }
    }, () => undefined);
  }, [projectId, editionId, on]);
  useEffect(() => {
    seen.current = ''; setThreads([]); setChanges([]); setPicked(null); reload();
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
    return {
      changeOf,
      on, threads, byCue, byNote, unread: threads.filter((t) => t.unread).length, picked, request, reload, changed: () => changing.current(),
      pick: (id) => setPicked((now) => { const next = new Set(now ?? []); if (!next.delete(id)) next.add(id); return next.size ? next : null; }),
      stopPicking: () => setPicked(null),
      open: (threadId, aim) => { setRequest({ n: Date.now(), threadId, aim }); showing.current(); },
      openMention: (cueId) => {
        // One that a suggestion added or removed: there. Any other: where it was last spoken of.
        const made = changeOf(cueId);
        if (made?.whole) { setRequest({ n: Date.now(), threadId: made.threadId, aim: { messageId: made.messageId, code: made.code, no: made.no } }); showing.current(); return; }
        const own = byCue.get(cueId)?.[0]?.id;
        const go = (id: string | undefined, messageId: string | null) => { if (id) { setRequest({ n: Date.now(), threadId: id, ...(messageId ? { aim: { messageId, code: cueId.slice(-6) } } : {}) }); showing.current(); } };
        void api<{ threadId: string; messageId: string | null }>('GET', `/api/projects/${projectId}/ai-threads/mention?cue=${cueId}${editionParam(projectId, '&')}`).then((r) => go(r.threadId, r.messageId), () => go(own, null));
      },
      start: (seed) => { setPicked(null); setRequest({ n: Date.now(), seed }); showing.current(); },
    };
  }, [on, threads, changes, picked, request, reload, projectId]);
}

export const threadName = (t: Pick<ThreadView, 'title' | 'opening'>): string => t.title || (t.opening.length > 60 ? `${t.opening.slice(0, 58).trimEnd()}…` : t.opening) || 'Thread';

/** The mark on a cue or note that is discussed in threads: opens the thread, or a list of them. */
export function ThreadMark({ threads, words, cueId }: { threads: ThreadView[] | undefined; words?: boolean; /** On a cue: a click goes to its last mention. */ cueId?: string }) {
  const ai = useAi();
  const [at, setAt] = useState<HTMLElement | null>(null);
  if (!threads?.length) return null;
  const label = threads.length === 1 ? `Thread: ${threadName(threads[0]!)}` : `${threads.length} threads`;
  return <>
    <button type="button" className={words ? 'linklike small' : 'notes-btn ind ai-mark' + (threads.some((t) => t.unread) ? ' new' : '')} title={label} aria-label={label}
      onClick={(e) => { e.stopPropagation(); if (cueId) ai.openMention(cueId); else if (threads.length === 1) ai.open(threads[0]!.id); else setAt(at ? null : e.currentTarget); }}>{words ? (threads.length === 1 ? 'Open thread' : `${threads.length} threads`) : <AssistantIcon />}</button>
    {at && <Menu anchor={at} onClose={() => setAt(null)} items={threads.map((t): MenuItem => ({ label: threadName(t), onClick: () => ai.open(t.id) }))} />}
  </>;
}

const DID = { add: 'Added', edit: 'Changed', move: 'Moved', remove: 'Removed' };
/** The mark on a cue that threads are about, or that a suggestion added, changed or removed: goes to it. */
export function CueMark({ cueId }: { cueId: string }) {
  const ai = useAi(), made = ai.changeOf(cueId), threads = ai.byCue.get(cueId);
  if (threads?.length && !made?.whole) return <ThreadMark threads={threads} cueId={cueId} />;
  if (!made) return null;
  const from = ai.threads.find((t) => t.id === made.threadId), label = `${DID[made.kind]} by a suggestion${from ? ` in: ${threadName(from)}` : ''}`;
  return <button type="button" className={'notes-btn ind ai-mark' + (threads?.some((t) => t.unread) ? ' new' : '')} title={label} aria-label={label} onClick={(e) => { e.stopPropagation(); ai.openMention(cueId); }}><AssistantIcon /></button>;
}

/** While cues are being chosen: how many, and what to do with them. */
export function PickBar() {
  const ai = useAi(), n = ai.picked?.size ?? 0, online = useOnline();
  if (!n) return null;
  const about = `${n} cue${n === 1 ? '' : 's'}`;
  return (
    <div className="ai-pickbar" role="toolbar" aria-label="Chosen cues"><span>{about} chosen</span>
      <button type="button" className="primary" {...needsOnline(online)} onClick={() => ai.start({ cueIds: [...ai.picked!], about })}>Start a thread</button>
      <button type="button" onClick={ai.stopPicking}>Cancel</button></div>);
}

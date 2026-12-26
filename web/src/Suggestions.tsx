// The changes an assistant suggests, under its words: what would change, why, and accepting or rejecting it. In a private
// chat nothing can be accepted: a suggestion is taken to a shared thread.
import { useState, type ReactNode } from 'react';
import type { MessageView } from '../../src/server/prompts.ts';
import { needsOf, withoutCodes, type Needs, type Suggestion } from '../../src/shared/suggestions.ts';
import type { OpenPart, Refs } from './aiParts.tsx';
import { api } from './api.ts';
import { useAi } from './aiThreads.tsx';
import { needsOnline, useOnline } from './offline/status.ts';
import { undoGroup } from './undo/history.ts';
import { errorText } from './ui.tsx';

const PART: Record<string, string> = { chapter: 'chapter', segment: 'segment', scene: 'scene', cue: 'cue', note: 'note', comment: 'comment', task: 'task', speech: 'cue', sfx: 'sound cue', music: 'music cue' };
const KIND: Record<string, string> = { speech: 'Speech', sfx: 'SFX', music: 'Music' };
export const openOnes = (m: Pick<MessageView, 'suggestions'>) => m.suggestions.filter((s) => s.state === 'open');

export function Suggestions({ m, refs, can, people, onOpenPart, onDone, onTake }: {
  m: MessageView; refs: Refs; can?: Record<Needs, boolean>; people?: Record<string, string>; onOpenPart: OpenPart; /** After a decision: reads the talk again. */ onDone?: () => Promise<unknown>; /** In a private chat: takes one, or all, to a thread. */ onTake?: (no?: number) => void;
}) {
  const ai = useAi(), online = useOnline();
  const [busy, setBusy] = useState<number | 'all' | null>(null);
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState<{ no: number; text: string } | null>(null);
  if (!m.suggestions.length) return null;
  const name = (link: string): ReactNode => {
    if (/^N\d+$/.test(link)) { const by = m.suggestions.find((s) => s.newCode === link); return by ? `the new ${by.part} of suggestion ${by.no}` : link; }
    const p = refs[link.slice(1, -1)];
    return p ? <button type="button" className={`ai-ref ${p.kind}`} title={`Go to this ${p.kind}`} disabled={!p.segmentId} onClick={() => onOpenPart({ segmentId: p.segmentId!, cueId: p.cueId })}>{p.name}</button> : 'a part that is gone';
  };
  const place = (s: Suggestion): ReactNode => (s.place === 'none' || !s.beside ? s.part === 'chapter' ? ' at the end' : null : <> {s.part === 'note' ? 'on' : s.place === 'in' ? 'at the end of' : s.place} {name(s.beside)}</>);
  const head = (s: Suggestion): ReactNode => s.action === 'add' ? <>Add a {PART[s.type] ?? PART[s.part]}{place(s)}</>
    : s.action === 'edit' ? <>Change the {s.property === 'title' && s.part === 'scene' ? 'title' : s.property} of {name(s.link)}</> : s.action === 'move' ? <>Move {name(s.link)}{place(s)}</> : <>Remove {name(s.link)}</>;
  const shown = (s: Suggestion, v: string) => (s.property === 'type' ? KIND[v] ?? v : v);
  const allowed = (s: Suggestion) => !!can?.[needsOf(s)], open = openOnes(m), mine = open.filter(allowed);
  const send = async (list: Suggestion[], what: 'accept' | 'reject', key: number | 'all') => {
    setBusy(key); setError(null);
    const group = list.length > 1 ? undoGroup('Accepted suggestions') : undefined;
    let at = list[0]!.no;
    try { for (const s of list) { at = s.no; await api('POST', `/api/ai-messages/${m.id}/suggestions/${s.no}/${what}`, {}, group); } } catch (e) { setError({ no: at, text: errorText(e) }); }
    if (what === 'accept') ai.changed();
    await onDone?.();
    setBusy(null);
  };
  return (
    <section className="ai-suggestions" aria-label="Suggested changes">
      <header className="small">
        <button type="button" className="ai-fold" aria-expanded={opened} onClick={() => setOpened(!opened)}><span className="ai-caret" aria-hidden="true">›</span><b>{m.suggestions.length === 1 ? '1 suggestion' : `${m.suggestions.length} suggestions`}</b>
          {open.length < m.suggestions.length && <span className="muted">{open.length ? `${open.length} open` : 'all decided'}</span>}</button>
        {opened && (onTake ? open.length > 1 && <button type="button" {...needsOnline(online)} onClick={() => onTake()}>Take all to a thread</button>
          : mine.length > 1 && <span><button type="button" disabled={!!busy || !online} onClick={() => void send(mine, 'reject', 'all')}>Reject all</button><button type="button" className="primary" disabled={!!busy || !online} onClick={() => void send(mine, 'accept', 'all')}>{busy === 'all' ? 'Working…' : 'Accept all'}</button></span>)}</header>
      {opened && m.suggestions.map((s) => (
        <article key={s.no} className={`ai-suggestion ${s.state}`}>
          <div className="ai-suggestion-head"><span className="muted ai-num">{s.no}</span><span>{head(s)}</span></div>
          {s.reason && <p>{withoutCodes(s.reason)}</p>}
          {s.action === 'edit' && s.was !== null && <del>{shown(s, s.was) || '(empty)'}</del>}
          {(s.action === 'add' || s.action === 'edit') && <ins>{s.character && <b>{s.character}: </b>}{shown(s, s.value) || (s.part === 'scene' ? '(without a title)' : '(empty)')}</ins>}
          {error?.no === s.no && <p className="ai-problem small" role="alert">{error.text}</p>}
          <div className="ai-suggestion-foot small">
            {s.state === 'open' ? onTake ? <button type="button" {...needsOnline(online)} onClick={() => onTake(s.no)}>Take to a thread</button> : allowed(s) ? <>
              <button type="button" disabled={!!busy || !online} onClick={() => void send([s], 'reject', s.no)}>Reject</button>
              <button type="button" className="primary" disabled={!!busy || !online} onClick={() => void send([s], 'accept', s.no)}>{busy === s.no ? 'Working…' : 'Accept'}</button></> : <span className="muted">Your role cannot make this change.</span>
              : s.state === 'applying' ? <span className="muted">Being made…</span> : s.state === 'invalid' ? <span className="ai-problem">{s.problem ?? 'It cannot be made.'}</span>
                : <span className={s.state === 'accepted' ? 'ai-yes' : 'muted'}>{s.state === 'accepted' ? 'Accepted' : 'Rejected'}{s.by && people?.[s.by] ? ` by ${people[s.by]}` : ''}</span>}
          </div>
        </article>))}
    </section>);
}

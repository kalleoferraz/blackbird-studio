// The changes an assistant suggests, in its balloon under its words: a list with the state and the reason of each; one that
// is clicked expands to what would change, and accepting or rejecting it. In a private
// chat nothing can be accepted: a suggestion is taken to a shared thread.
import { inSentence, tr, trd, trx } from './i18n.ts';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { linePieces } from '../../src/shared/suggestion-line.ts';
import type { MessageView } from '../../src/server/prompts.ts';
import { REJECTION_LABEL, REJECTION_MAX, needsOf, signOf, withoutOwn, type Needs, type Suggestion } from '../../src/shared/suggestions.ts';
import { RefLink, type OpenPart, type Refs } from './aiParts.tsx';
import { api } from './api.ts';
import { useAi } from './aiThreads.tsx';
import { PartLinks, inlineMd } from './md.tsx';
import { DecisionCount, DecisionIcon } from './icons.tsx';
import { needsOnline, useOnline } from './offline/status.ts';
import { useNav } from './playback.ts';
import { SUGGESTION_KEY } from './keys/assistKeys.ts';
import { wrongSound } from './keys/wrong.ts';
import { forgetSteps, undoGroup } from './undo/history.ts';
import { errorText } from './ui.tsx';

const PART: Record<string, string> = { chapter: 'chapter', segment: 'segment', scene: 'scene', cue: 'cue', note: tr('note'), comment: 'comment', task: 'task', speech: 'cue', sfx: tr('sound cue'), music: tr('music cue'), lyrics: tr('lyrics cue') };
const KIND: Record<string, string> = { speech: tr('Speech'), sfx: 'SFX', music: tr('Music'), lyrics: tr('Lyrics') };
const STATE = { open: tr('Open##undecided'), applying: tr('Being made'), accepted: tr('Accepted'), rejected: tr('Rejected'), invalid: tr('Cannot be made') };
const NO = <span className="ai-no-x" aria-hidden="true">{'✖\uFE0E'}</span>;
export const openOnes = (m: Pick<MessageView, 'suggestions'>) => m.suggestions.filter((s) => s.state === 'open');

/** Instead of the buttons while something is being rejected: why, for everyone in the thread. Enter or the arrow rejects, also without a reason; × goes back to the buttons, for one rejected before (`was`) by taking the rejection back. */
function RejectRow({ what, was, busy, online, onReject, onBack, onClose }: { what: string; was?: string; busy: boolean; online: boolean; onReject: (reason: string) => void; onBack: () => void; /** Escape: as it was. */ onClose: () => void }) {
  const [reason, setReason] = useState(was ?? ''), again = was !== undefined, box = useRef<HTMLInputElement>(null);
  useEffect(() => { const el = box.current; el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); }, []);
  return (
    <form className="ai-reject" onSubmit={(e) => { e.preventDefault(); if (!busy && online) onReject(reason.trim()); }}>
      <button type="button" className="ai-reject-x" {...needsOnline(online || !again, busy)} {...(online || !again ? { title: again ? tr('Take the rejection back') : tr('Do not reject') } : {})} aria-label={again ? tr('Take the rejection back') : tr('Do not reject')} onClick={onBack}>×</button>
      <span className="ai-reject-box"><input ref={box} value={reason} maxLength={REJECTION_MAX} readOnly={busy} enterKeyHint="send" placeholder={tr('Reason for rejection')} aria-label={tr('Reason for rejecting {0}', what)}
        onChange={(e) => setReason(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }} />
        <button aria-label={tr('Reject {0}', what)} {...needsOnline(online, busy)} {...(online ? { title: again ? tr('Save the reason (Enter)') : tr('Reject (Enter)') } : {})}>{busy ? '…' : '↵'}</button></span>
    </form>);
}

export function Suggestions({ m, number, aim, refs, can, people, onOpenPart, onDone, onTake, heart }: {
  m: MessageView; /** At the right end of the head. */ heart?: ReactNode; /** What a suggestion is called: its number among those of this assistant. */ number: (messageId: string, no: number) => number; /** The code of a part, or a suggestion's number: opens the list and marks what is suggested about it. */ aim?: string | number; refs: Refs; can?: Record<Needs, boolean>; people?: Record<string, string>; onOpenPart: OpenPart; /** After a decision: reads the talk again. */ onDone?: () => Promise<unknown>; /** In a private chat: takes one, or all, to a thread. */ onTake?: (no?: number) => void;
}) {
  const ai = useAi(), online = useOnline();
  const [busy, setBusy] = useState<number | 'all' | null>(null);
  const [rejecting, setRejecting] = useState<number | 'all' | null>(null);
  const [opened, setOpened] = useState(false);
  const [expanded, setExpanded] = useState<number[]>([]); // the suggestions shown whole, rather than as a line of the list
  const list = useRef<HTMLElement>(null), refocus = useRef<number | null>(null);
  const expand = (no: number) => setExpanded((x) => (x.includes(no) ? x : [...x, no]));
  const flip = (no: number) => { refocus.current = no; if (rejecting === no) setRejecting(null); setExpanded((x) => (x.includes(no) ? x.filter((y) => y !== no) : [...x, no])); };
  useLayoutEffect(() => { // the button that was pressed is gone: the focus goes to the one in its place
    if (refocus.current === null) return;
    list.current?.querySelector<HTMLElement>(`[data-no="${refocus.current}"].ai-sug-line, [data-no="${refocus.current}"] .ai-sug-less`)?.focus({ preventScroll: true });
    refocus.current = null;
  }, [expanded]);
  const [error, setError] = useState<{ no: number; text: string } | null>(null);
  const nav = useNav(), called = (s: Suggestion) => number(m.id, s.no);
  const about = (s: Suggestion) => aim !== undefined && (typeof aim === 'number' ? s.no === aim : [s.link, s.beside, s.created ?? ''].some((x) => x.endsWith(`${aim}]`)));
  useLayoutEffect(() => { const those = m.suggestions.filter(about); if (those.length) { setOpened(true); those.forEach((s) => expand(s.no)); } }, [aim]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The script goes to the cue a suggestion is about, unless it is there (`again`: also then, as it may be scrolled away). */
  const focus = (s: Suggestion, again = false) => {
    const p = refs[(s.action === 'add' ? s.created ?? s.beside : s.link).slice(1, -1)];
    if (p?.cueId && p.segmentId && (again || p.cueId !== nav?.store?.currentCueId())) onOpenPart({ segmentId: p.segmentId, cueId: p.cueId, stay: true });
  };
  // A cue that accepting added is known once the talk is read again.
  const [added, setAdded] = useState<number | null>(null);
  useEffect(() => {
    const s = added === null ? undefined : m.suggestions.find((x) => x.no === added);
    if (!s?.created || !refs[s.created.slice(1, -1)]) return;
    setAdded(null); focus(s);
  }, [added, m, refs]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = (link: string): ReactNode => {
    if (/^N\d+$/.test(link)) { const by = m.suggestions.find((s) => s.newCode === link); return by ? tr('the new {0} of suggestion {1}', tr(by.part), called(by)) : link; }
    const p = refs[link.slice(1, -1)];
    return p ? <RefLink p={p} onOpenPart={onOpenPart} /> : tr('a part that is gone');
  };
  const place = (s: Suggestion): ReactNode => (s.place === 'none' || !s.beside ? s.part === 'chapter' ? ` ${tr('at the end')}` : null : <> {s.part === 'note' ? <>{trx('on {0}', name(s.beside))}</> : s.place === 'in' ? <>{trx('at the end of {0}', name(s.beside))}</> : s.place === 'before' ? <>{trx('before {0}', name(s.beside))}</> : <>{trx('after {0}', name(s.beside))}</>}</>);
  const head = (s: Suggestion): ReactNode => s.action === 'add' ? <>{trx('Add a {0}{1}', tr(PART[s.type] ?? PART[s.part] ?? s.part), place(s))}</>
    : s.action === 'edit' ? <>{trx('Change the {0} of {1}', tr(s.property), name(s.link))}</> : s.action === 'move' ? <>{trx('Move {0}{1}', name(s.link), place(s))}</> : <>{trx('Remove {0}', name(s.link))}</>;
  /** What a part is called in the list's lines. */
  const nameOf = (link: string) => {
    const by = m.suggestions.find((x) => x.newCode && x.newCode === link), p = refs[link.slice(1, -1)];
    return by ? { part: by.part, name: by.value } : p ? { part: p.kind, name: p.cue?.text ?? p.name } : null;
  };
  const shown = (s: Suggestion, v: string) => (s.property === 'type' ? trd(KIND[v] ?? v) : v);
  const by = (s: Suggestion) => (s.by && people?.[s.by] ? ` ${tr('by {0}', people[s.by])}` : '');
  const allowed = (s: Suggestion) => !!can?.[needsOf(s)], open = openOnes(m), mine = open.filter(allowed);
  const send = async (list: Suggestion[], what: 'accept' | 'reject' | 'reopen' | 'unaccept', key: number | 'all', reason = '') => {
    setBusy(key); setError(null);
    if ((what === 'accept' || what === 'unaccept') && list.length === 1) { if (list[0]!.action === 'add') { if (what === 'accept') setAdded(list[0]!.no); } else if (list[0]!.action !== 'remove') focus(list[0]!); }
    const group = list.length > 1 ? undoGroup('Accepted suggestions') : undefined;
    let at = list[0]!.no;
    const done: number[] = [];
    let undone = false; // what an acceptance had made is gone from the script
    try { for (const s of list) { at = s.no; const r = await api<{ took?: { steps: string[]; projectId: string; editionId: string | null } | null }>('POST', `/api/ai-messages/${m.id}/suggestions/${s.no}/${what}`, what === 'reject' ? { reason } : {}, group); if (r.took) { forgetSteps(r.took.projectId, r.took.editionId, r.took.steps); undone = true; } done.push(s.no); } } catch (e) { setError({ no: at, text: errorText(e) }); if (key !== 'all') refocus.current = at; setExpanded((x) => [...x.filter((no) => no !== at), at]); }
    if (what === 'accept' || undone) ai.changed();
    await onDone?.();
    ai.reload();
    setRejecting(null);
    setBusy(null);
    // Decided: back to a line of the list, which shows how.
    if (what !== 'reopen' && what !== 'unaccept' && done.length) { if (key !== 'all') refocus.current = key; setExpanded((x) => x.filter((no) => !done.includes(no))); }
  };
  // A and X on a suggestion: the same key again takes the decision back, the other one turns it round. A rejection asks why first.
  const keys = useRef<(no: number, act: 'accept' | 'reject') => void>(() => undefined);
  keys.current = (no, act) => {
    const s = m.suggestions.find((x) => x.no === no);
    if (!s || onTake || busy || !online || !allowed(s) || s.state === 'applying' || s.state === 'invalid') { wrongSound(); return; }
    if (act === 'accept') void send([s], s.state === 'accepted' ? 'unaccept' : 'accept', no);
    else if (s.state === 'rejected') void send([s], 'reopen', no);
    else { expand(no); setRejecting(no); focus(s); }
  };
  const there = !!m.suggestions.length;
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const on = (e: Event) => { const { no, act } = (e as CustomEvent<{ no: number; act: 'accept' | 'reject' }>).detail; keys.current(no, act); };
    el.addEventListener(SUGGESTION_KEY, on);
    return () => el.removeEventListener(SUGGESTION_KEY, on);
  }, [there]);
  if (!there) return null;
  return (
    <section ref={list} className="ai-suggestions" aria-label={tr('Suggested changes')}>
      <header className={heart ? 'small hearted' : 'small'}>
        <button type="button" className="ai-fold" aria-expanded={opened} onClick={() => setOpened(!opened)}><span className="ai-caret" aria-hidden="true">›</span><b>{m.suggestions.length === 1 ? tr('1 suggestion') : tr('{0} suggestions', m.suggestions.length)}</b>
          {(['open', 'accepted', 'rejected'] as const).map((k) => { const n = m.suggestions.filter((s) => signOf(s) === k).length; return n > 0 && <span key={k} className={`ai-sug-count ${k}`} role="img" aria-label={tr(`{0} ${k}`, n)} title={tr(`{0} ${k}`, n)}><DecisionCount state={k} n={n} /></span>; })}</button>
        {opened && (onTake ? open.length > 1 && <button type="button" {...needsOnline(online)} onClick={() => onTake()}>{tr('Take all to a thread')}</button>
          : mine.length > 1 && rejecting !== 'all' && <span><button type="button" disabled={!!busy || !online} onClick={() => setRejecting('all')}>{tr('Reject all')}</button><button type="button" className="primary" disabled={!!busy || !online} onClick={() => void send(mine, 'accept', 'all')}>{busy === 'all' ? tr('Working…') : tr('Accept all')}</button></span>)}{heart}</header>
      {opened && rejecting === 'all' && <RejectRow what={tr('all {0} open suggestions', mine.length)} busy={busy === 'all'} online={online} onBack={() => setRejecting(null)} onClose={() => setRejecting(null)} onReject={(why) => void send(mine, 'reject', 'all', why)} />}
      {opened && m.suggestions.map((s) => !expanded.includes(s.no) ? (
        <button key={s.no} type="button" data-no={s.no} className={`ai-sug-line ${s.state}`} aria-expanded={false} title={tr('Suggestion {0}: {1}. Click to expand and go to its cue', called(s), inSentence(STATE[s.state]))} onClick={() => { flip(s.no); focus(s, true); }}>
          <span role="img" aria-label={STATE[s.state]}><DecisionIcon state={signOf(s)} /></span>
          <span className="ai-sug-why">{linePieces(s, nameOf, tr).map((x, i) => (x.quoted ? <i key={i}>{x.text}</i> : <b key={i}>{x.text}</b>))}</span></button>
      ) : (
        <article key={s.no} data-no={s.no} className={`ai-suggestion ${s.state}${about(s) ? ' aimed' : ''}`}>
          <div className="ai-suggestion-head"><span className="muted ai-num" title={tr('Suggestion {0} of this assistant in this talk', called(s))}>{called(s)}</span><span>{head(s)}</span>
            <button type="button" className="ai-sug-less" aria-expanded title={tr('Contract')} aria-label={tr('Contract suggestion {0}', called(s))} onClick={() => flip(s.no)}><span className="ai-caret" aria-hidden="true">›</span></button></div>
          {s.reason && <p><PartLinks.Provider value={(code) => name(`[${code}]`)}>{inlineMd(withoutOwn(s.reason, s.link))}</PartLinks.Provider></p>}
          {s.action === 'edit' && s.was !== null && <del>{shown(s, s.was) || tr('(empty)')}</del>}
          {(s.action === 'add' || s.action === 'edit') && <ins>{s.character && <b>{s.character}: </b>}{shown(s, s.value) || (s.part === 'scene' ? tr('(without a title)') : tr('(empty)'))}</ins>}
          {error?.no === s.no && <p className="ai-problem small" role="alert">{error.text}</p>}
          <div className="ai-suggestion-foot small">
            {s.state === 'open' ? onTake ? <button type="button" {...needsOnline(online)} onClick={() => onTake(s.no)}>{tr('Take to a thread')}</button> : allowed(s) ? rejecting === s.no ? <RejectRow what={tr('suggestion {0}', called(s))} busy={busy === s.no} online={online} onBack={() => setRejecting(null)} onClose={() => setRejecting(null)} onReject={(why) => void send([s], 'reject', s.no, why)} /> : <>
              <button type="button" disabled={!!busy || !online} onClick={() => { setRejecting(s.no); focus(s); }}>{tr('Reject')}</button>
              <button type="button" className="primary" disabled={!!busy || !online} onClick={() => void send([s], 'accept', s.no)}>{busy === s.no ? tr('Working…') : tr('Accept')}</button></> : <span className="muted">{tr('Your role cannot make this change.')}</span>
              : s.state === 'applying' ? <span className="muted">{tr('Being made…')}</span> : s.state === 'invalid' ? <span className="ai-problem">{s.problem ? trd(s.problem) : tr('It cannot be made.')}</span>
                : s.state === 'accepted' && rejecting === s.no ? <RejectRow what={tr('suggestion {0}', called(s))} busy={busy === s.no} online={online} onBack={() => setRejecting(null)} onClose={() => setRejecting(null)} onReject={(why) => void send([s], 'reject', s.no, why)} />
                : s.state === 'accepted' ? <span className="ai-yes">{trx('{0} Accepted{1}', <span aria-hidden="true">{'✔\uFE0E'}</span>, by(s))}</span>
                  : rejecting === s.no ? <RejectRow what={tr('suggestion {0}', called(s))} was={s.rejection ?? ''} busy={busy === s.no} online={online} onBack={() => void send([s], 'reopen', s.no)} onClose={() => setRejecting(null)} onReject={(why) => void send([s], 'reject', s.no, why)} />
                    : <>{!onTake && allowed(s) ? <button type="button" className="ai-no" {...needsOnline(online, !!busy)} {...(online ? { title: tr('Change the reason, or take the rejection back') } : {})} onClick={() => { setRejecting(s.no); focus(s); }}>{trx('{0}Rejected{1}', NO, by(s))}</button> : <span className="ai-no">{trx('{0}Rejected{1}', NO, by(s))}</span>}
                      {s.rejection && <p className="ai-why"><b>{trd(REJECTION_LABEL)}</b> {s.rejection}</p>}</>}
          </div>
        </article>))}
    </section>);
}

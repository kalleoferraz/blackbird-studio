import { tr, trd } from './i18n.ts';
import { Fragment } from 'react';
import { REVIEW_LABEL, type Review } from '../../src/shared/review.ts';
import { formatClock, formatSeconds } from './format.ts';
import type { Character, Cue } from './types.ts';
import { Dialog } from './ui.tsx';

/** The cues of a scene that still have a review flag. */
export const flaggedCues = (cues: readonly Cue[]) => cues.filter((c) => c.review);

const WHY: Record<string, string> = { text: tr('the text changed'), voice: tr('the voice changed'), character: tr('the character changed'), type: tr('the type changed'), 'source-take': tr("the source's take changed") };

/** What a cue's flag asks for, in one line: the nature, its cause, and a comment set by hand. */
export function reviewLine(cue: Cue): string {
  if (!cue.review) return '';
  const info = (cue.reviewInfo ?? {}) as { changes?: string[]; why?: string; comment?: string; sourceText?: string };
  const what = cue.review === 'translation' ? tr('To translate')
    : cue.review === 'removed' ? tr('Removed in the source edition')
    : cue.review === 'audio' ? tr('Check the take{0}', info.why ? `: ${WHY[info.why] ?? info.why}` : '')
    : tr('Check consistency{0}', info.changes?.length ? tr(': {0} changed in the source', info.changes.map(trd).join(', ')) : '');
  return info.comment ? `${what} · “${info.comment}”` : what;
}

/** The icon of a review flag: removed (crossed out), translation (!), audio (a sound wave), consistency (arrows). */
export function ReviewIcon({ review, size = 20 }: { review: Review; size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="10" cy="10" r="8.5" strokeWidth="1.8" />
      {review === 'translation' && <><path d="M10 5.2v6.2" strokeWidth="2.2" /><circle cx="10" cy="14.6" r="1.3" fill="currentColor" stroke="none" /></>}
      {review === 'removed' && <path d="M6.5 6.5l7 7M13.5 6.5l-7 7" strokeWidth="2" />}
      {review === 'audio' && <path d="M5.5 10v0M8 7.5v5M10.5 5.5v9M13 7.5v5M15 9.5v1" strokeWidth="1.8" />}
      {review === 'consistency' && <path d="M6 8h8l-2.2-2.2M14 12H6l2.2 2.2" strokeWidth="1.7" />}
    </svg>);
}

/** Shows a cue of the script on screen: scrolled into view and briefly highlighted. */
export function focusCue(id: string) {
  const el = document.querySelector<HTMLElement>(`.cue[data-cue-id="${id}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1600);
}

/** One flagged cue in two lines: the flag, start, length and what it asks; the character and the cue's text. */
export function ReviewEntry({ cue: c, who, onOpen }: { cue: Pick<Cue, 'review' | 'reviewInfo' | 'startMs' | 'lengthMs' | 'text'>; who: string; onOpen: () => void }) {
  return (
    <button type="button" className={'review-entry r-' + c.review} title={tr('Show this cue')} onClick={onOpen}>
      <span className="re-line1"><span className="re-icon"><ReviewIcon review={c.review!} size={16} /></span>
        <span className="re-time">{formatClock(c.startMs)} · {formatSeconds(c.lengthMs)}</span>
        <span className="re-what"><b className="re-nature">{trd(REVIEW_LABEL[c.review!])}:</b> {reviewLine(c as Cue)}</span></span>
      <span className="re-line2"><b>{who}</b> {c.text.replace(/\s+/g, ' ').trim() || tr('(no text)')}</span>
    </button>);
}

/** The most entries listed: an edition just made has all its cues to translate. */
const MOST = 200;

/**
 * Before an export with points still to review: a small table of them (flag, start, length and what it
 * asks; then the character and the cue's text) and whether to go on. A click on an entry closes it and shows the cue.
 * `groups`: the cues, under a title each where there are several segments.
 */
export function ReviewExportDialog({ where, groups, characters, onGo, onClose, onShow }: {
  where: string; groups: readonly { title?: string; segmentId?: string; cues: readonly Cue[] }[]; characters: readonly Character[]; onGo: () => void; onClose: () => void;
  /** Opens the script at a cue that may not be on screen. */ onShow?: (segmentId: string, cueId: string) => void;
}) {
  let room = MOST;
  const all = groups.map((g) => ({ ...g, cues: flaggedCues(g.cues) })).filter((g) => g.cues.length);
  const total = all.reduce((n, g) => n + g.cues.length, 0);
  const listed = all.map((g) => { const cues = g.cues.slice(0, room); room -= cues.length; return { ...g, cues }; }).filter((g) => g.cues.length);
  const who = (c: Cue) => c.type === 'speech' ? characters.find((x) => x.id === c.characterId)?.name ?? tr('No character') : c.type === 'sfx' ? 'SFX' : tr('Music');
  return (
    <Dialog title={tr('Export anyway?')} onClose={onClose}>
      <p>{(total === 1 ? tr('Are you sure? There is a point to review in {0}.', where) : tr('Are you sure? There are {0} points to review in {1}.', total, where))}</p>
      <div className="review-table">{listed.map((g, i) => (
        <Fragment key={g.segmentId ?? i}>
          {g.title && <div className="review-group">{g.title}</div>}
          {g.cues.map((c) => (
            <ReviewEntry key={c.id} cue={c} who={who(c)} onOpen={() => { onClose(); if (onShow && g.segmentId) onShow(g.segmentId, c.id); else setTimeout(() => focusCue(c.id), 50); }} />))}
        </Fragment>))}
        {total > MOST && <div className="review-group">{tr('and {0} more', total - MOST)}</div>}</div>
      <div className="row end"><button onClick={onClose}>{tr('Cancel')}</button><button className="primary" autoFocus onClick={() => { onGo(); onClose(); }}>{tr('Export')}</button></div>
    </Dialog>
  );
}

// The keys of the Assistants panel (Bible, section 13, Keyboard): in the list of threads, and in a thread or a private
// chat. Like the other parts (see useKeyboard.ts) they read the rows and controls from the page and click them.
import { wrongSound } from './wrong.ts';

/** Tells a suggestion that A or X was pressed on it. */
export const SUGGESTION_KEY = 'rs-suggestion-key';
const PANEL = '.right[data-tab="assistants"]';
const $ = (sel: string, from: ParentNode | null = document) => from?.querySelector<HTMLElement>(sel) ?? null;
const $$ = (sel: string, from: ParentNode | null = document) => [...(from?.querySelectorAll<HTMLElement>(sel) ?? [])];

/** The place of the last one for which it holds, or -1. */
export const lastWhere = (list: HTMLElement[], is: (r: HTMLElement) => boolean): number => list.reduce((at, r, i) => (is(r) ? i : at), -1);
/** A thread or a private chat is open, rather than the list. */
export const inTalk = (): boolean => !!$(`${PANEL} .ai-talk`);
/** The threads of the list; in a talk its messages, each followed by its suggestions when they are open. */
export const assistRows = (): HTMLElement[] => $$(inTalk() ? `${PANEL} .ai-talk :is(.ai-msg:not(.loading), .ai-sug-line, .ai-suggestion)` : `${PANEL} .ai-thread-open:not(:disabled)`);
/** What tells a row again after the list was read anew. */
export function assistName(r: HTMLElement): string {
  const no = r.dataset.no;
  return r.dataset.threadId ?? `${r.closest<HTMLElement>('.ai-msg')?.dataset.messageId ?? ''}${no ? `/${no}` : ''}`;
}
/** Where one begins: the newest message, or the first thread. */
export const assistStart = (rows: HTMLElement[]): number => (inTalk() ? lastWhere(rows, (r) => r.matches('.ai-msg')) : 0);
/** What has the focus when there are no rows: the message's field, or the first button. */
export const assistElse = (): HTMLElement | null => $(`${PANEL} .ai-composer textarea`) ?? controls()[0] ?? $(PANEL);

const controls = (): HTMLElement[] => $$('button, input, select, textarea, [tabindex="0"]', $(PANEL))
  .filter((c) => !(c as HTMLButtonElement).disabled && c.getClientRects().length > 0 && !c.closest('.panel-tabs, .panel-strip, .ai-thread, .ai-talk'));

/** Controls that stand together above and below the message's field: one stop of Tab each, and Right and Left go between them. */
const GROUPS = ['.ai-who-bar', '.ai-bar'];
const PICK = '.ai-who-pick';
const groupOf = (c: HTMLElement): HTMLElement | null => GROUPS.map((g) => c.closest<HTMLElement>(g)).find(Boolean) ?? null;
/** The stops of Tab. Of a group only its first; the button that chooses who answers is a stop before the names beside it. */
const stopsOf = (all: HTMLElement[]) => all.filter((c, i) => { const g = groupOf(c), before = all[i - 1]; return !g || !before || groupOf(before) !== g || before.matches(PICK); });
const goTo = (c: HTMLElement | undefined) => { c?.focus({ preventScroll: true }); c?.scrollIntoView({ block: 'nearest' }); };

/** In the menu of who answers Tab goes on to the names of those chosen, above the field, and Shift+Tab back to its button. */
export function whoKey(e: KeyboardEvent, close: () => void, later: (fn: () => void, ms: number) => void): boolean {
  if (e.key !== 'Tab' && e.key !== 'Escape') return false;
  const on = e.key === 'Tab' && !e.shiftKey;
  close();
  later(() => { const all = controls(), at = all.findIndex((c) => c.matches(PICK)); goTo(all[on ? at + 1 : at]); }, 30);
  return true;
}

/** Puts the focus on a row and shows it: the beginning of one taller than the window, or its end when one comes from below. */
function focusRow(r: HTMLElement, up = false) {
  if (r.tabIndex < 0 && !r.hasAttribute('tabindex')) r.tabIndex = -1;
  r.focus({ preventScroll: true });
  const box = r.closest('.ai-talk'), tall = !!box && r.offsetHeight > box.clientHeight;
  (r.closest('.ai-thread') ?? r).scrollIntoView({ block: tall ? (up ? 'end' : 'start') : 'nearest' });
}

let teamRow = '';
/**
 * In the assistants' menu Tab goes from the column of names to the heads of the counters, which sort, then to the
 * buttons below and back to the name one came from. Right and Left go between heads, and from a name to its ⋯ button.
 */
export function teamKey(e: KeyboardEvent, menu: HTMLElement): boolean {
  const t = e.target as HTMLElement, names = $$('.ai-team-list .menu-item:not(:disabled)', menu), row = names.find((n) => n.parentElement!.contains(t));
  const side = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  const to = (el: HTMLElement | null | undefined) => { if (!el) return wrongSound(); el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); };
  if (row) teamRow = row.textContent ?? '';
  if (side && !e.shiftKey) {
    if (row) { to(side > 0 ? (t === row ? $('.ai-team-do', row.parentElement) : null) : t === row ? null : row); return true; }
    const heads = $$('.ai-team-heads button', menu), at = heads.indexOf(t);
    if (at < 0) return false;
    to(heads[at + side]);
    return true;
  }
  const box = t.matches('input'); // the checkbox for all would keep the arrows to itself
  if (box && e.key === 'ArrowDown') { to(names[0]); return true; }
  if (e.key !== 'Tab') return false;
  const first = $$('.ai-team-first :is(input, button)', menu), rest = $$('.ai-team-heads button, .ai-team-foot button:not(:disabled)', menu).filter((b) => !first.includes(b));
  const name = row ?? names.find((n) => n.textContent === teamRow) ?? names[0];
  const ring = [...(name ? [name] : []), ...rest, ...first], at = row ? 0 : ring.indexOf(t), step = e.shiftKey ? -1 : 1;
  to(at < 0 ? name ?? ring[0] : ring[(at + step + ring.length) % ring.length]);
  return true;
}

export function assistKey(e: KeyboardEvent, go: {
  /** The row in use, or the one last used; -1 when there is none. */ place: (rows: HTMLElement[]) => number;
  /** Goes to the panel again, once a thread or the list is there. */ land: () => void; later: (fn: () => void, ms: number) => void;
}): boolean {
  const t = e.target as HTMLElement, talk = inTalk(), rows = assistRows(), at = go.place(rows), row = rows[at] as HTMLElement | undefined;
  const field = !!t.closest('input, textarea, select, [contenteditable="true"]'), inRow = !!row?.contains(t), picking = !!$(`${PANEL} .ai-picked`);
  const wrong = () => { wrongSound(); return true; };

  if (t.closest('.ai-reject')) { // the reason of a rejection has its own keys; afterwards the focus is on the suggestion again
    if (e.key === 'Escape' && row) { const no = assistName(row); go.later(() => { const again = assistRows().find((r) => assistName(r) === no); if (again) focusRow(again); }, 40); }
    return false;
  }
  if (e.key === 'Tab') {
    // Round: the rows as one, then the controls below and above them. In a talk: who answers, the message's field, what is under it, the head.
    const every = controls(), all = stopsOf(every), from = talk ? Math.max(0, all.findIndex((c) => c.closest('.ai-composer'))) : 0;
    const ring = [...all.slice(from), ...all.slice(0, from)], stops = rows.length ? [row ?? rows[Math.max(0, assistStart(rows))]!, ...ring] : ring;
    // Of a group with the focus further in, the place is that of its last stop.
    const held = every.slice(0, every.indexOf(t) + 1).reverse().find((c) => stops.includes(c)), now = inRow ? 0 : held ? stops.indexOf(held) : -1, step = e.shiftKey ? -1 : 1;
    const to = now < 0 ? stops[step > 0 ? 0 : stops.length - 1] : stops[(now + step + stops.length) % stops.length];
    if (!to) return false;
    if (rows.includes(to)) focusRow(to); else goTo(to);
    return true;
  }
  // Backspace does the same where it has no text to delete.
  if (e.key === 'Escape' || (e.key === 'Backspace' && talk && !e.repeat && !t.closest('textarea, input:not([type=checkbox]), [contenteditable="true"]'))) {
    if (!talk) return false;
    if (e.key === 'Escape' && t.closest('.ai-who-bar') && $('.ai-cost-pop')) { goTo($(`${PANEL} .ai-composer textarea`) ?? undefined); return true; } // the balloon about a name closes
    if (picking) { $(`${PANEL} .ai-picked button`)?.click(); go.later(go.land, 30); return true; }
    const back = $(`${PANEL} .ai-chat > header > button`);
    if (!back) return false;
    back.click(); go.land(); // what was being written stays in the field
    return true;
  }
  const group = e.shiftKey ? null : groupOf(t), side = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (group && side) {
    const all = controls().filter((c) => groupOf(c) === group), to = all[all.indexOf(t) + side];
    if (!to) return wrong();
    goTo(to);
    return true;
  }
  if (field || e.shiftKey) return false;

  const down = e.key === 'ArrowDown';
  if (down || e.key === 'ArrowUp') {
    if (!rows.length) return false;
    if (!row || !inRow) { focusRow(row ?? rows[Math.max(0, assistStart(rows))]!); return true; }
    // A message longer than the window is read to its end first.
    const box = t.closest<HTMLElement>('.ai-talk');
    if (box) {
      const r = ($('.ai-text', row.matches('.ai-msg') ? row : null) ?? row).getBoundingClientRect(), b = box.getBoundingClientRect();
      const left = down ? r.bottom - b.bottom : b.top - r.top;
      if (left > 2) { box.scrollTop += (down ? 1 : -1) * Math.min(left + 12, b.height * 0.8); return true; }
    }
    const to = rows[at + (down ? 1 : -1)];
    if (!to) return wrong();
    focusRow(to, !down);
    return true;
  }
  if (!row || !inRow) return false;
  if (!talk) {
    if (e.key !== 'Enter') return false;
    row.click(); go.land();
    return true;
  }

  const message = row.closest<HTMLElement>('.ai-msg')!, fold = $('.ai-fold', message), isMessage = row === message;
  const open = fold?.getAttribute('aria-expanded') === 'true', whole = row.matches('.ai-suggestion');
  /** Scrolls until what was just opened shows, or its beginning when it is taller than the window. */
  const show = (what: () => HTMLElement | null) => go.later(() => { const el = what(), box = el?.closest('.ai-talk'); if (el && box) el.scrollIntoView({ block: el.offsetHeight > box.clientHeight ? 'start' : 'nearest' }); }, 40);
  const self = () => $(`[data-no="${row.dataset.no}"]`, message);
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    const right = e.key === 'ArrowRight';
    if (isMessage) {
      if (!fold) return wrong();
      if (right && open) { const to = rows[at + 1]; if (to) focusRow(to); } else if (right !== open) { row.focus({ preventScroll: true }); fold.click(); show(() => $('.ai-suggestions', message)); } else return wrong();
    } else if (right) { if (whole) return wrong(); row.click(); show(self); } else if (whole) $('.ai-sug-less', row)?.click(); else focusRow(message, true);
    return true;
  }
  if (e.key === 'Enter') {
    if (picking) { message.click(); return true; }
    if (t !== row && t.closest('button, a')) return false; // a button in it
    if (row.matches('.ai-sug-line')) { row.click(); show(self); return true; }
    const named = $(whole ? '.ai-suggestion-head .ai-ref:not(:disabled)' : '.ai-text .ai-ref.cue:not(:disabled)', row) ?? $('.ai-ref:not(:disabled)', isMessage ? $('.ai-text', row) : row);
    if (named) named.click(); else if (isMessage && fold && !open) fold.click(); else return wrong();
    return true;
  }
  if (e.key.toLowerCase() === 'l') { // the heart of the answer, also from one of its suggestions
    const heart = $('.ai-heart button:not(:disabled)', message);
    if (!e.repeat) { if (heart) heart.click(); else wrongSound(); }
    return true;
  }
  const what = e.key.toLowerCase() === 'a' ? 'accept' : e.key.toLowerCase() === 'x' ? 'reject' : null;
  if (!what) return false;
  if (e.repeat) return true;
  if (isMessage) return wrong();
  // The suggestion knows what it was decided, and by whom that may be changed.
  row.dispatchEvent(new CustomEvent(SUGGESTION_KEY, { bubbles: true, detail: { no: Number(row.dataset.no), act: what } }));
  return true;
}

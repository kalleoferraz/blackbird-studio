// The titles and buttons above a script (Bible, section 13, Keyboard). A title reached by the keyboard is chosen first and
// not written in: the arrows then go on to the field or button beside. Enter or Space writes at its end, any character in
// its place. `data-rest` on the field: '1' chosen, '0' written in after that; none when it was clicked.
import { wrongSound } from './wrong.ts';

const HEAD = '.seg-titles';
const itemsOf = (head: ParentNode): HTMLElement[][] => [...head.querySelectorAll<HTMLElement>('.chapter-line, .title-field')]
  .map((row) => [...row.querySelectorAll<HTMLElement>('input, button')].filter((c) => !(c as HTMLButtonElement).disabled && c.getClientRects().length > 0))
  .filter((row) => row.length);

/** Puts the focus on a title, without writing in it, or on a button. */
export function rest(el: HTMLElement) {
  el.focus({ preventScroll: true });
  if (!(el instanceof HTMLInputElement)) return;
  el.dataset.rest = '1';
  el.setSelectionRange(el.value.length, el.value.length);
}
/** Goes to the titles of this script view; false when it has none to go to. */
export function toHeader(view: HTMLElement | null, last = false): boolean {
  const head = view?.querySelector(HEAD), rows = head ? itemsOf(head) : [], el = (last ? rows.at(-1) : rows[0])?.[0];
  if (!head || !el) return false;
  rest(el);
  // The script may still be on its way to the playhead: that is stopped, and then it goes to its top.
  view!.scrollTo({ top: 0, behavior: 'instant' });
  requestAnimationFrame(() => view!.scrollTo({ top: 0, behavior: 'instant' }));
  return true;
}
export const inHeader = (el: Element): boolean => !!el.closest(HEAD);

/** `down`: below the titles the script begins. `out`: back to the script as it was. */
export function headerKey(e: KeyboardEvent, go: { down: () => void; out: () => void }): boolean {
  const t = e.target as HTMLElement, head = t.closest(HEAD)!, field = t instanceof HTMLInputElement ? t : null;
  if (e.metaKey || (e.ctrlKey && !e.getModifierState('AltGraph'))) return false;
  if (field && field.dataset.rest !== '1') {
    if (field.dataset.rest !== '0') return false; // clicked: as before
    if (e.key === 'Enter') { field.blur(); rest(field); return true; } // leaving it saves
    if (e.key === 'Escape') {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, field.dataset.was ?? '');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      rest(field);
      return true;
    }
    return false;
  }
  const rows = itemsOf(head), y = rows.findIndex((r) => r.includes(t)), x = rows[y]?.indexOf(t) ?? -1;
  const to = (el: HTMLElement | undefined) => { if (el) rest(el); else wrongSound(); return true; };
  if (!e.altKey && !e.shiftKey && y >= 0) {
    const all = rows.flat(), at = all.indexOf(t);
    if (e.key === 'ArrowRight') return to(all[at + 1]);
    if (e.key === 'ArrowLeft') return to(all[at - 1]);
    if (e.key === 'ArrowDown' && !rows[y + 1]) { go.down(); return true; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const row = rows[y + (e.key === 'ArrowUp' ? -1 : 1)];
      return to(row && (x === 0 ? row[0] : row.at(-1))); // the title under the title, a button under the button
    }
    if (e.key === 'Home') return to(all[0]);
    if (e.key === 'PageUp') return to(undefined);
    if (e.key === 'PageDown') { go.down(); return true; }
    if (e.key === 'Escape') { go.out(); return true; }
  }
  if (!field) return false; // Enter and Space press a button by themselves
  const write = () => { field.dataset.was = field.value; field.dataset.rest = '0'; };
  if (e.key === 'Enter' || e.key === ' ') { write(); field.setSelectionRange(field.value.length, field.value.length); return true; }
  // A character, also one that is put together by several keys: it replaces what is there.
  if (e.key.length === 1 || e.key === 'Dead' || e.key === 'Process') { write(); field.select(); return false; }
  if (e.key === 'Backspace' || e.key === 'Delete') { wrongSound(); return true; }
  return false;
}

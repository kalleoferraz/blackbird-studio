// The keyboard on the script's page, on a desktop (Bible, section 13, Keyboard). One listener finds the part of the page in
// use and moves the focus in it. The rows and controls are read from the page as they stand; pressing one clicks it, so a
// key does what the mouse does. Text fields, dialogs and a take being recorded keep their own keys.
import { useCallback, useEffect, useRef } from 'react';
import type { PlaybackStore } from '../playback.ts';
import { assistElse, assistKey, assistName, assistRows, assistStart, inTalk, lastWhere, teamKey, whoKey } from './assistKeys.ts';
import { headerKey, inHeader, rest, toHeader } from './headerKeys.ts';
import { wrongSound } from './wrong.ts';
import { cueActOf, gridMove, nextSection, sectionStep, treeMove, type Arrow, type CueAct, type Section } from './moves.ts';

const FIELD = 'input, textarea, select, [contenteditable="true"]';
const ROWS = {
  index: '.story-index .row-item', documents: '.story-index .row-item',
  flagged: '.flagged :is(.fl-head, .review-entry)',
  library: '.library-sections :is(.lib-section-head, .lib-character > summary, .tree-row:not([data-root]))',
  notes: '.notes-body :is(.note-node-row, .note-thread)',
} as const;
type Tree = keyof typeof ROWS;
const isTree = (s: Section): s is Tree => s in ROWS;

let current: Section = 'script';
/** The part of the page in use: the one last clicked, or reached by the keyboard. */
export const currentSection = () => current;
/** The timeline answers its keys itself, true when it took one. */
export const timelineKeys: { current: ((e: KeyboardEvent) => boolean) | null } = { current: null };

const $ = (sel: string, from: ParentNode = document) => from.querySelector<HTMLElement>(sel);
const $$ = (sel: string, from: ParentNode = document) => [...from.querySelectorAll<HTMLElement>(sel)];

function sectionOf(el: Element | null): Section | null {
  if (!el) return null;
  if (el.closest('.timeline')) return 'timeline';
  if (el.closest('.centre, .viewtabs')) return 'script';
  if (el.closest('.story')) return $('.documents-index') ? 'documents' : 'index';
  return (el.closest<HTMLElement>('.right')?.dataset.tab as Section | undefined) ?? null;
}

export type Part = Section | 'audio' | 'document' | 'other';
/** What the list of shortcuts is about: the part the focus is in, or the one last used, as behind a dialog. */
export function partInUse(): Part {
  if (!$('.script')) return 'other';
  const a = document.activeElement, s = sectionOf(a) ?? current;
  if (a?.closest('.tl-audio-panel')) return 'audio';
  if (a?.closest('.topbar, body > .menu:not(.ai-who-menu)')) return 'menu';
  return s === 'script' && (a?.closest('.doc-view') || !$('.centre .script-col:not(.away)')) ? 'document' : s;
}

function focusOn(el: HTMLElement) {
  if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest' });
}

// ---- trees ----
const rowsOf = (s: Tree) => $$(ROWS[s]).filter((r) => {
  const shut = r.closest('details:not([open])');
  return !(shut && r.parentElement !== shut) && !r.querySelector('.title-input');
});
function levelOf(r: HTMLElement): number {
  if (r.matches('.row-item')) return r.matches('.chapter-row') ? 0 : r.matches('.scene-row') ? 2 : 1;
  if (r.matches('.lib-section-head')) return 0;
  if (r.matches('.fl-head')) return r.matches('.l1') ? 0 : r.matches('.l2') ? 1 : 2;
  if (r.matches('.review-entry')) return 3;
  if (r.tagName === 'SUMMARY') return 1;
  if (r.matches('.tree-row')) return 1 + Number(r.dataset.level ?? 0) + (r.closest('.lib-character') ? 1 : 0);
  let n = 0;
  for (let b = r.parentElement?.closest('.note-node-body'); b; b = b.parentElement?.closest('.note-node-body')) n++;
  return n;
}
function openOf(r: HTMLElement): boolean | null {
  if (r.matches('.chapter-row')) return !!r.querySelector('.caret.open');
  if (r.tagName === 'SUMMARY') return (r.parentElement as HTMLDetailsElement).open;
  const said = r.dataset.open ?? (r.matches('.lib-section-head, .fl-head') ? r : r.querySelector('.seg-open, .note-node-row > .caret'))?.getAttribute('aria-expanded');
  return said ? said === 'true' : null;
}
const toggleRow = (r: HTMLElement) => ($('.seg-open, .tree-main, .note-title', r) ?? r).click();
const taskOf = (r: HTMLElement) => (r.matches('.note-thread') ? $('.note-check:not(:disabled)', r) : null);

/**
 * A row just opened, by a click or a key: its list scrolls until all that is in it shows, or, when that is more than fits,
 * until the row is at the top. A folder's files may still be on their way: they are waited for, 2 s at most.
 */
function showInside(row: HTMLElement, rows: () => HTMLElement[]) {
  let tries = 50;
  const look = () => {
    if (!row.isConnected || !openOf(row)) return;
    const list = rows(), at = list.indexOf(row), level = levelOf(row);
    let last = at;
    while (at >= 0 && list[last + 1] && levelOf(list[last + 1]!) > level) last++;
    if (last <= at) { if (--tries > 0) setTimeout(look, 40); return; }
    let box = row.parentElement;
    while (box && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
    if (!box) return;
    const top = box.getBoundingClientRect().top + box.clientTop;
    const by = Math.min(list[last]!.getBoundingClientRect().bottom + 6 - (top + box.clientHeight), row.getBoundingClientRect().top - top);
    if (by > 0) box.scrollBy({ top: by, behavior: 'smooth' });
  };
  setTimeout(look, 30);
}

// ---- a character ----
const cards = () => $$('.right .char-card[tabindex]');
const stopsOf = (editor: HTMLElement) => [
  $(':scope > form input:not([type=file])', editor) ?? $('.char-view-actions button', editor), $('.voice-card', editor),
  $(':scope > .lib-card, :scope > .char-files', editor), $('.char-remove button:not(:disabled)', editor),
].filter((x): x is HTMLElement => !!x);
const controlsOf = (box: HTMLElement) => $$('button, input, select, textarea, summary, a[href]', box)
  .filter((c) => !(c as HTMLButtonElement).disabled && c.getAttribute('tabindex') !== '-1' && c.getClientRects().length > 0);
/** Moves a slider one step, and saves it as letting it go does. */
function nudge(el: HTMLInputElement, dir: 1 | -1) {
  const was = el.value;
  if (dir > 0) el.stepUp(); else el.stepDown();
  const now = el.value;
  if (now === was) return;
  el.value = was; // set anew past React, which would otherwise see no change
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, now);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
}

const topMenu = () => $$('body > .menu').at(-1) ?? null;
const itemsOf = (menu: HTMLElement) => $$('.menu-item:not(:disabled)', menu);
const around = <T,>(list: T[], at: number, step: 1 | -1): T | undefined => (at < 0 ? list.at(step > 0 ? 0 : -1) : list[(at + step + list.length) % list.length]);

export interface KeyboardPage {
  enabled: boolean;
  /** The timeline is on the page. */
  timeline: boolean;
  /** A take is being recorded: its own keys only. */
  busy: () => boolean;
  /** Whether a part can be gone to. */
  there: (s: Section) => boolean;
  /** Brings a side panel's part to the front, unfolded. */
  show: (s: Section) => void;
  /** Goes to the next open script view or document. */
  switchView: (step: 1 | -1) => void;
  /** The playhead when the view in use is a script; null for a document, or while a library sound plays in the bar. */
  store: () => PlaybackStore | null;
  viewId: () => string;
  /** Does it to the cue under the playhead, or says that it cannot. */
  onCue: (act: CueAct) => void;
  /** Esc while a library sound is in the bar: closes it and goes back to its file. False when there is none. */
  leaveSound: () => boolean;
}

/** Gives the way to a part of the page, and in the Library or a character to a file's row there. */
export function useKeyboard(page: KeyboardPage): (s: Section, assetId?: string) => void {
  const ref = useRef(page); ref.current = page;
  const goTo = useRef<(s: Section, assetId?: string) => void>(() => undefined);
  useEffect(() => {
    if (!page.enabled) return;
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    current = 'script';
    // The row or control last used in each part. A list that is read again makes its rows anew: then the one in its place.
    const last: Partial<Record<Section | 'talk', { el: HTMLElement; text: string; at: number }>> = {};
    let burger = false, before: Section = 'script';
    /** The button above the script whose menu is open. */
    let headButton: HTMLElement | null = null;
    const timers = new Set<number>();
    const later = (fn: () => void, ms: number) => { const t = window.setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
    const active = () => document.activeElement as HTMLElement | null;
    const mark = (s: Section | null) => { const root = $('.script'); if (s) root?.setAttribute('data-keys', s); else root?.removeAttribute('data-keys'); };

    const items = (s: Section) => (isTree(s) ? rowsOf(s) : s === 'characters' ? cards() : s === 'assistants' ? assistRows() : []);
    /** Under what the last row is kept: the list of threads has its own, also while one of them is open. */
    const placeOf = (s: Section) => (s === 'assistants' && inTalk() ? 'talk' : s);
    const nameOf = (s: Section, r: HTMLElement) => (s === 'assistants' ? assistName(r) : r.textContent ?? '');
    /** The row that holds it; of a message and a suggestion in it, the suggestion. */
    const holding = (list: HTMLElement[], el: Element | null) => lastWhere(list, (r) => r.contains(el));
    const keep = (s: Section, el: HTMLElement | null) => {
      const list = items(s), at = el ? holding(list, el) : -1;
      if (s === 'assistants' && !inTalk()) delete last.talk; // another thread begins at its end
      if (at >= 0) last[placeOf(s)] = { el: list[at]!, text: nameOf(s, list[at]!), at };
      else if (el && s === 'characters' && el.closest('.char-editor')) last[s] = { el, text: '', at: 0 };
    };
    /** The place in the list: where the focus is, else where it was, else the one shown as open; -1 when there is none. */
    const placeIn = (s: Section, list: HTMLElement[]) => {
      const now = active() ? holding(list, active()) : -1;
      if (now >= 0) return now;
      const was = last[placeOf(s)];
      if (was) {
        const same = list.indexOf(was.el);
        if (same >= 0) return same;
        const alike = list.findIndex((r) => nameOf(s, r) === was.text);
        return alike >= 0 ? alike : Math.min(was.at, list.length - 1);
      }
      if (s === 'assistants') return assistStart(list);
      return list.findIndex((r) => r.matches('.current, .on, .marked, .here, .here > .note-node-row'));
    };

    /** Puts the focus into a part, as soon as it is on the page. */
    const land = (s: Section, tries = 12) => later(() => {
      if (current !== s) return;
      let el: HTMLElement | null = null;
      if (s === 'script') el = $(`.centre [data-view-id="${CSS.escape(ref.current.viewId())}"]`);
      else if (s === 'timeline') el = $('.timeline');
      else if (s === 'assistants') {
        // A thread or the list is read first: its rows are waited for.
        const list = $('.right[data-tab="assistants"]') ? assistRows() : [];
        el = list[Math.max(0, placeIn(s, list))] ?? (tries <= 1 ? assistElse() : null);
      }
      else if ($(`.right[data-tab="${s}"]`) || ((s === 'index' || s === 'documents') && sectionOf($('.story')) === s)) {
        const editor = s === 'characters' ? $('.right .char-editor') : null, list = items(s);
        el = editor ? (last[s]?.el.isConnected && editor.contains(last[s]!.el) ? last[s]!.el : stopsOf(editor)[0] ?? null) : list[Math.max(0, placeIn(s, list))] ?? null;
        if (!el && tries <= 1) el = $(s === 'index' || s === 'documents' ? '.story' : '.right');
      }
      if (el) focusOn(el); else if (tries > 1) land(s, tries - 1);
    }, tries === 12 ? 0 : 40);
    const enter = (s: Section) => { current = s; mark(s); land(s); };
    // A file's row, once its panel is back and has read its folders (2 s at most; any key or press meanwhile ends the wait).
    let waiting = 0;
    const toFile = (s: Section, assetId: string) => {
      const mine = ++waiting;
      current = s; mark(s); ref.current.show(s);
      const look = (tries: number) => later(() => {
        if (mine !== waiting) return;
        const row = $(`.right[data-tab="${s}"] .tree-row[data-asset="${CSS.escape(assetId)}"]`);
        if (row) focusOn(s === 'library' ? row : $('.tree-main', row) ?? row); else if (tries > 1) look(tries - 1); else land(s);
      }, 40);
      look(50);
    };
    goTo.current = (s, assetId) => (assetId ? toFile(s, assetId) : enter(s));

    // ---- the menu at the top right ----
    const burgerItems = () => { const m = topMenu(); return m ? itemsOf(m).filter((i) => !i.querySelector('.copy-hint')) : []; };
    const closeMenu = () => { burger = false; document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); };
    const openBurger = (step: 1 | -1) => {
      if (current !== 'menu') before = current;
      current = 'menu'; mark('menu'); burger = true;
      $('.topbar .m-menu')?.click();
      later(() => { const el = burgerItems().at(step > 0 ? 0 : -1); if (el) focusOn(el); }, 30);
    };
    const go = (step: 1 | -1) => {
      if (burger && topMenu()) {
        const list = burgerItems(), i = list.indexOf(active()!), to = i < 0 ? (step > 0 ? 0 : list.length - 1) : i + step;
        if (list[to]) { focusOn(list[to]!); return; }
      }
      if (topMenu()) closeMenu();
      const to = nextSection(current, step, ref.current.there);
      if (to === 'menu') { openBurger(step); return; }
      if (sectionOf(active()) !== to) active()?.blur(); // a title or a cue being edited is left as with the mouse
      ref.current.show(to);
      enter(to);
    };
    const menuKey = (e: KeyboardEvent, menu: HTMLElement): boolean => {
      const t = e.target as HTMLElement;
      if (menu.matches('.ai-who-menu:not(.ai-team-menu)') && whoKey(e, closeMenu, later)) return true;
      if (e.key === 'Escape') {
        const back = burger ? before : current, button = headButton;
        burger = false; headButton = null;
        if (button?.isConnected && !menu.contains(button)) { later(() => rest(button), 30); return false; }
        later(() => { if (!topMenu() && (active() === document.body || !active())) enter(back); }, 30);
        return false; // the menu closes itself
      }
      if (menu.matches('.ai-team-menu') && teamKey(e, menu)) return true;
      if (t.closest(FIELD)) return false;
      if (e.key === 'Tab' && burger) { go(e.shiftKey ? -1 : 1); return true; }
      const step = e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey) ? 1 : e.key === 'ArrowUp' || e.key === 'Tab' ? -1 : 0;
      if (!step) return false;
      const list = itemsOf(menu), to = around(list, list.indexOf(t), step);
      if (to) focusOn(to);
      return true;
    };

    // ---- each part ----
    const arrow = (e: KeyboardEvent) => (!e.shiftKey && /^Arrow(Up|Down|Left|Right)$/.test(e.key) ? (e.key as Arrow) : null);
    const treeKey = (e: KeyboardEvent, s: Tree): boolean => {
      const t = e.target as HTMLElement, list = rowsOf(s), at = placeIn(s, list), row = list[at], key = arrow(e);
      if (key) {
        if (!list.length) return false;
        if (!row) { focusOn(list[0]!); return true; }
        const to = treeMove(list.map((r) => ({ level: levelOf(r), open: openOf(r) })), at, key);
        if (to === 'toggle') { focusOn(row); toggleRow(row); } else focusOn(to === null ? row : list[to]!);
        return true;
      }
      if (!row || e.shiftKey || (e.key !== 'Enter' && e.key !== ' ') || t.closest('button, a, summary') || !row.contains(t)) return false;
      const task = taskOf(row);
      if (task) { task.click(); return true; }
      if (e.key === ' ') return false; // plays, as everywhere
      if (row.matches('.trash-row')) $('.more', row)?.click();
      else if (!row.matches('.note-thread')) ($('.tree-main, .note-title', row) ?? row).click();
      return true;
    };
    const libraryTab = (step: 1 | -1) => {
      const groups = $$('.library-sections > .lib-section'), list = rowsOf('library'), here = list[placeIn('library', list)];
      const to = around(groups, here ? groups.findIndex((g) => g.contains(here)) : -1, step);
      if (!to) return;
      focusOn(list.find((r) => to.contains(r) && !r.matches('.lib-section-head')) ?? $('.lib-section-head', to)!);
    };
    const notesKey = (e: KeyboardEvent): boolean => {
      const t = e.target as HTMLElement, chips = $$('.note-filters button'), head = t.closest('.notes-head');
      const search = $('.notes-head input[type=search]');
      if (e.key === 'Tab') {
        if (t.closest(FIELD) && t !== search) return false; // a note being written
        const at = t === search ? 1 : head ? 0 : 2, to = (at + (e.shiftKey ? 2 : 1)) % 3;
        if (to === 2) { const list = rowsOf('notes'), el = list[Math.max(0, placeIn('notes', list))]; if (el) focusOn(el); }
        else { const el = to ? search : chips[0]; if (el) focusOn(el); }
        return true;
      }
      if (t.closest(FIELD)) return false;
      if (!head) return treeKey(e, 'notes');
      const key = arrow(e), at = chips.indexOf(t);
      if (!key) return false;
      const to = key === 'ArrowLeft' ? chips[at - 1] : key === 'ArrowRight' ? chips[at + 1] : null;
      if (to) focusOn(to);
      return true;
    };
    const characterKey = (e: KeyboardEvent): boolean => {
      const t = e.target as HTMLElement, key = arrow(e), editor = $('.right .char-editor');
      if (!editor) {
        const list = cards(), at = placeIn('characters', list);
        if (key) {
          if (!list.length) return false;
          const top = list[0]!.offsetTop, below = list.findIndex((c) => c.offsetTop > top);
          const to = at < 0 ? 0 : gridMove(list.length, below < 0 ? list.length : below, at, key) ?? at;
          focusOn(list[to]!);
          return true;
        }
        if (e.key === 'Enter' && list[at]?.contains(t)) {
          delete last.characters;
          later(() => { if (active() === document.body) land('characters'); }, 60);
        }
        return false; // the card opens itself
      }
      if (t.closest('.char-editor > form')) return false; // name, colour and description being edited
      const stops = stopsOf(editor), at = stops.findIndex((s) => s.contains(active()));
      if (e.key === 'Tab') { const to = around(stops, at, e.shiftKey ? -1 : 1); if (to) focusOn(to); return true; }
      if (e.key === 'Escape') {
        if (t.closest('textarea, select, input:not([type=range]):not([type=checkbox])')) return false;
        delete last.characters;
        $('.right [role=tab][aria-selected=true]')?.click(); // back to the list
        land('characters');
        return true;
      }
      const slider = t.matches('input[type=range]') ? (t as HTMLInputElement) : null;
      const by = key === 'ArrowRight' || e.key === '+' || e.key === '=' ? 1 : key === 'ArrowLeft' || e.key === '-' ? -1 : 0;
      if (slider && by) { nudge(slider, by); return true; }
      if (!key) return false;
      if (key === 'ArrowUp' || key === 'ArrowDown') {
        const box = stops[at];
        if (!box) return true;
        const list = controlsOf(box), i = list.indexOf(t), down = key === 'ArrowDown';
        // In a text of several lines they move the caret, and leave it at its beginning or end.
        if (t instanceof HTMLTextAreaElement && t.selectionStart !== (down ? t.value.length : 0)) return false;
        const to = i < 0 ? (down ? list[0] : undefined) : list[i + (down ? 1 : -1)];
        if (to) focusOn(to);
        return true;
      }
      if (t.closest(FIELD)) return false;
      const row = t.closest<HTMLElement>('.tree-row'), open = row ? openOf(row) : null;
      if (row && open === (key === 'ArrowLeft')) { const main = $('.tree-main', row)!; focusOn(main); main.click(); }
      return true;
    };

    const nextView = (e: KeyboardEvent) => { ref.current.switchView(e.shiftKey ? -1 : 1); enter('script'); };
    const take = (e: KeyboardEvent) => { e.preventDefault(); e.stopImmediatePropagation(); };
    const onKey = (e: KeyboardEvent) => {
      const p = ref.current, t = e.target instanceof HTMLElement ? e.target : document.body;
      if (!e.isTrusted || e.isComposing || p.busy() || $('.backdrop') || t.closest('[role=dialog]')) return;
      waiting++;
      const step = sectionStep(e, mac);
      if (step) { take(e); go(step); return; }
      const view = () => $(`.centre [data-view-id="${CSS.escape(p.viewId())}"]`);
      if (inHeader(t) && !topMenu()) {
        const script = () => { t.blur(); enter('script'); };
        const took = headerKey(e, { out: script, down: () => { const d = p.store()?.current(); script(); if (d) p.store()!.seek({ segmentId: d.id, scene: 0, ms: 0 }); } });
        headButton = !took && t instanceof HTMLButtonElement && (e.key === 'Enter' || e.key === ' ') ? t : null;
        if (took) { current = 'script'; mark('script'); take(e); return; }
      }
      const act = cueActOf(e);
      if (act && !inHeader(t) && (sectionOf(t) ?? current) === 'script' && !t.closest(FIELD) && !topMenu() && p.store() && !(act === 'edit' && t.closest('button, a, summary'))) {
        take(e); current = 'script'; mark('script');
        if (!e.repeat || act === 'up' || act === 'down') p.onCue(act);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const menu = topMenu();
      if (menu) { if (menuKey(e, menu)) take(e); return; }
      burger = false;
      const s = sectionOf(t) ?? current, field = !!t.closest(FIELD);
      if (e.key === 'Escape' && !field && p.leaveSound()) { take(e); return; }
      let took = false;
      if (s === 'notes') took = notesKey(e);
      else if (s === 'characters') took = characterKey(e);
      else if (s === 'assistants') took = assistKey(e, { place: (rows) => placeIn('assistants', rows), land: () => { later(() => land('assistants', 50), 30); }, later });
      else if (e.key === 'Tab' && (s === 'script' || s === 'index' || s === 'documents')) {
        // The next view, also from a title or a cue being written (it stays open in its view), and from the panel that opened
        // it. A document's text has the key first, to indent a list or go to the next cell of a table (see onTab).
        if (t.closest('.doc-view') && field) return;
        nextView(e); take(e);
        return;
      } else if (field) {
        // Esc leaves a document's text, so that the page's keys work again; the text stays.
        if (e.key === 'Escape' && s === 'script' && t.closest('.doc-view [contenteditable="true"]')) later(() => { if (active() === t) { t.blur(); enter('script'); } }, 0);
      } else if (s === 'library' && e.key === 'Tab') { libraryTab(e.shiftKey ? -1 : 1); took = true; }
      else if (isTree(s)) took = treeKey(e, s);
      else if (s === 'timeline') took = timelineKeys.current?.(e) ?? false;
      else if (s === 'script') {
        const store = p.store();
        if (store && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { store.move('cue', e.key === 'ArrowUp' ? 'prev' : 'next'); took = true; }
        else if (store && !e.shiftKey && (e.key === 'Home' || e.key === 'PageUp' || e.key === 'PageDown')) {
          const d = store.current(), scene = store.pos?.scene ?? 0;
          if (e.key === 'PageDown') { if (store.can('scene', 'next')) store.move('scene', 'next'); else wrongSound(); }
          else if (e.key === 'PageUp' && d && scene > 0) store.seek({ segmentId: d.id, scene: scene - 1, ms: 0 });
          else if (!toHeader(view())) wrongSound();
          took = true;
        }
      }
      if (took) { current = s; mark(s); take(e); }
    };
    /** Tab in a document's text, when the text had no use for it. */
    const onTab = (e: KeyboardEvent) => {
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (!e.isTrusted || e.defaultPrevented || e.isComposing || e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!t?.closest('.doc-view') || !t.closest(FIELD) || ref.current.busy() || topMenu() || $('.backdrop') || t.closest('[role=dialog]')) return;
      nextView(e); take(e);
    };
    const onPointer = (e: PointerEvent) => {
      if (e.target instanceof HTMLInputElement) delete e.target.dataset.rest;
      const s = sectionOf(e.target as Element);
      waiting++;
      mark(null);
      if (s) { current = s; keep(s, e.target as HTMLElement); }
    };
    const onFocus = (e: FocusEvent) => {
      const s = sectionOf(e.target as Element);
      if (s) { current = s; keep(s, e.target as HTMLElement); }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keydown', onTab);
    window.addEventListener('pointerdown', onPointer, true);
    const onBlur = (e: FocusEvent) => { if (e.target instanceof HTMLInputElement) delete e.target.dataset.rest; };
    window.addEventListener('focusin', onFocus);
    window.addEventListener('focusout', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true); window.removeEventListener('keydown', onTab); window.removeEventListener('pointerdown', onPointer, true); window.removeEventListener('focusin', onFocus); window.removeEventListener('focusout', onBlur);
      for (const x of timers) clearTimeout(x);
      mark(null);
    };
  }, [page.enabled]);
  // Also with the mouse, and on a phone.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const t = e.target as Element, s = sectionOf(t);
      if (!s || (!isTree(s) && s !== 'characters')) return;
      const rows = () => (isTree(s) ? rowsOf(s) : $$('.char-editor .tree-row:not([data-root])'));
      const row = rows().find((r) => r.contains(t));
      if (row && openOf(row) === false) showInside(row, rows);
    };
    window.addEventListener('click', onClick, true); // before the row opens
    return () => window.removeEventListener('click', onClick, true);
  }, []);
  // Closed while in use, the timeline hands the keyboard back to the script.
  useEffect(() => { if (page.enabled && !page.timeline && current === 'timeline') goTo.current('script'); }, [page.enabled, page.timeline]);
  return useCallback((s: Section, assetId?: string) => goTo.current(s, assetId), []);
}

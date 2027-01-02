// The widths of the side panels' tabs (Bible, section 13, Script View), kept in the browser.
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useLocalState } from './ui.tsx';

export const MS = 300;
export const EASE = 'cubic-bezier(.65, 0, .35, 1)';

/** The first width set by hand on a side (`all`), and those set later for one tab. */
export interface Widths { all?: number; tabs?: Record<string, number> }

export const widthOf = (w: Widths, tab: string | null, otherwise: number): number => (tab === null ? undefined : w.tabs?.[tab]) ?? w.all ?? otherwise;
/** The first width goes to every tab of the side; from then on each tab keeps its own. */
export const withWidth = (w: Widths, tab: string, width: number): Widths =>
  (w.all === undefined ? { all: width } : { ...w, tabs: { ...w.tabs, [tab]: width } });

/** The width of a side's open tab. `before` is where the one width of all tabs was kept until 2027-01-02. */
export function usePanelWidth(key: string, before: string, tab: string | null, initial: number): [number, (w: number) => void] {
  const [widths, setWidths] = useLocalState<Widths>(key, {});
  const [old] = useLocalState(before, initial);
  return [widthOf(widths, tab, old), (w) => { if (tab !== null) setWidths(withWidth(widths, tab, w)); }];
}

/** Another tab of an open panel: the panel goes smoothly from the one's width to the other's. */
export function useWidthSlide(body: RefObject<HTMLElement>, prop: '--lw' | '--rw', tab: string | null, width: number, folded: boolean): void {
  const was = useRef({ tab, width, folded });
  const running = useRef<Animation | null>(null);
  const opening = useRef(false); // unfolded in this frame: a tab chosen with it opens at its own width at once
  useLayoutEffect(() => {
    const from = was.current, el = body.current;
    was.current = { tab, width, folded };
    if (from.folded && !folded) { opening.current = true; requestAnimationFrame(() => { opening.current = false; }); }
    if (!el || opening.current || folded || from.folded || from.tab === null || from.tab === tab) return;
    const now = running.current?.playState === 'running' ? getComputedStyle(el).getPropertyValue(prop) : `${from.width}px`;
    running.current?.cancel();
    if (now === `${width}px` || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    running.current = el.animate([{ [prop]: now }, { [prop]: `${width}px` }], { id: 'panel-width', duration: MS, easing: EASE });
  }, [body, prop, tab, width, folded]);
}

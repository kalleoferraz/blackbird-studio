import { useLayoutEffect, useRef, type RefObject } from 'react';

const MS = 450;
/** Starts slowly, is fastest halfway and slows down into place. */
const EASE = 'cubic-bezier(.65, 0, .35, 1)';

/**
 * The items of a grid slide to their new places when their order (`order`) or the number of columns changes, and new ones
 * fade in. Items are told apart by their data-slide. One that is still moving goes on from where it is seen.
 */
export function useSlide(grid: RefObject<HTMLElement>, order: string): void {
  const places = useRef(new Map<string, { x: number; y: number }>());
  const columns = useRef(0);
  const settle = useRef((_slide: boolean) => undefined as void);
  settle.current = (slide) => {
    const el = grid.current;
    if (!el?.offsetParent) return; // not on screen: the places known stay
    const was = places.current, now = new Map<string, { x: number; y: number }>();
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const item of el.querySelectorAll<HTMLElement>(':scope > [data-slide]')) {
      const id = item.dataset.slide!, to = { x: item.offsetLeft, y: item.offsetTop }, from = was.get(id);
      now.set(id, to);
      if (!slide || still || !was.size) continue;
      if (!from) { item.animate([{ opacity: 0 }, { opacity: getComputedStyle(item).opacity }], { duration: MS, easing: EASE }); continue; }
      if (from.x === to.x && from.y === to.y) continue;
      const moved = new DOMMatrix(getComputedStyle(item).transform);
      const dx = from.x - to.x + moved.m41, dy = from.y - to.y + moved.m42;
      for (const a of item.getAnimations()) if (a.id === 'slide') a.cancel();
      item.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { id: 'slide', duration: MS, easing: EASE });
    }
    places.current = now;
  };
  useLayoutEffect(() => settle.current(true), [order]);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (!el.offsetParent) return;
      const n = getComputedStyle(el).gridTemplateColumns.split(' ').length, other = !!columns.current && n !== columns.current;
      columns.current = n;
      settle.current(other); // wider or narrower with the same columns, they just follow
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [grid]);
}

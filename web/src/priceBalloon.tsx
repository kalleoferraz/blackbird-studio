import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type SyntheticEvent } from 'react';

const GRACE = 220; // ms the balloon stays after the mouse has left, long enough to go from the amount to the balloon
const GAP = 6, EDGE = 8; // px to the amount, and to the edge of the window
interface At { right: number; top: number; bottom: number; up: boolean }

/**
 * The balloon with what a price is made of. It opens when the mouse is on the amount (or on a tap, or keyboard focus) and stays while the
 * mouse is on it, so that it can be scrolled. It is above the amount, or below when it fits better there, and never taller than the room it
 * has: longer content gets a scroll bar. `follows`: the amount scrolls with the page, which would leave the balloon behind, so scrolling shuts it.
 */
export function usePriceBalloon(follows = false) {
  const [at, setAt] = useState<At | null>(null);
  const button = useRef<HTMLElement | null>(null), pop = useRef<HTMLDivElement>(null), timer = useRef(0);
  const stay = () => window.clearTimeout(timer.current);
  const shut = () => { stay(); setAt(null); };
  const leave = (e: PointerEvent) => { if (e.pointerType !== 'mouse') return; stay(); timer.current = window.setTimeout(() => setAt(null), GRACE); };
  const show = (e: { currentTarget: HTMLElement }) => {
    stay();
    button.current = e.currentTarget;
    const r = e.currentTarget.getBoundingClientRect();
    setAt((was) => ({ right: Math.max(EDGE, window.innerWidth - r.right - 4), top: r.top, bottom: r.bottom, up: was?.top === r.top ? was.up : true }));
  };
  const above = at ? at.top - GAP - EDGE : 0, below = at ? window.innerHeight - at.bottom - GAP - EDGE : 0;
  useLayoutEffect(() => { // too tall for the room above, and there is more below
    const el = pop.current;
    if (el && at?.up && el.scrollHeight > above && below > above) setAt({ ...at, up: false });
  });
  useEffect(() => stay, []);
  const open = !!at;
  useEffect(() => {
    if (!open) return;
    const inside = (e: Event) => { const t = e.target as Node; return !!pop.current?.contains(t) || !!button.current?.contains(t); };
    const away = (e: Event) => { if (!inside(e)) shut(); };
    const scrolled = (e: Event) => { if (!pop.current?.contains(e.target as Node)) shut(); };
    window.addEventListener('pointerdown', away, true); window.addEventListener('resize', shut);
    if (follows) window.addEventListener('scroll', scrolled, true);
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('resize', shut); window.removeEventListener('scroll', scrolled, true); };
  }, [open, follows]);

  /** For the amount's button. */
  const trigger = { onPointerEnter: (e: PointerEvent<HTMLElement>) => { if (e.pointerType === 'mouse') show(e); }, onPointerLeave: leave, onFocus: show, onBlur: shut, onClick: show };
  const keep = (e: SyntheticEvent) => e.stopPropagation(); // what is under the balloon in React's tree (a dialog, a row) does not get its clicks
  const balloon = (children: ReactNode, className = '') => {
    if (!at) return null;
    const style: CSSProperties = { maxHeight: Math.max(80, at.up ? above : below), ...(at.up ? { bottom: window.innerHeight - at.top + GAP } : { top: at.bottom + GAP }), ...(className && window.innerWidth < 520 ? { left: EDGE, right: EDGE } : { right: at.right }) };
    return createPortal(<div ref={pop} className={'ai-cost-pop' + (className && ` ${className}`)} role="tooltip" style={style} onPointerEnter={stay} onPointerLeave={leave}
      onMouseDown={(e) => { e.preventDefault(); keep(e); /* the focus stays on the amount: losing it shuts the balloon */ }} onPointerDown={keep} onClick={keep}>{children}</div>, document.body);
  };
  return { trigger, balloon };
}

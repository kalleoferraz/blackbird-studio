// The heads of the left and right panels: every tab with its icon and name; when that does not fit, only the open one keeps its name.
import { useLayoutEffect, useRef, type ReactNode } from 'react';

export interface PanelTab<T extends string> { id: T; name: string; icon: ReactNode; /** After the name, or at the icon when the name is hidden. */ mark?: ReactNode }

export function PanelTabs<T extends string>({ tabs, current, onPick, before, after }: { tabs: PanelTab<T>[]; current: T; onPick: (id: T) => void; before?: ReactNode; after?: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  // Measured before it is painted, after each change, and when the panel's width or the font changes: all names; if they
  // do not fit, all names closer together (.snug); only then the icons, with the open one's name (.tight).
  const fit = useRef(() => {
    const el = bar.current;
    if (!el) return;
    const over = () => el.scrollWidth > el.clientWidth + 1; // a pixel may be rounding
    el.classList.remove('snug', 'tight');
    if (!over()) return;
    el.classList.add('snug');
    if (over()) el.classList.replace('snug', 'tight');
  }).current;
  useLayoutEffect(fit);
  useLayoutEffect(() => {
    const seen = new ResizeObserver(fit);
    if (bar.current) seen.observe(bar.current);
    void document.fonts?.ready.then(fit);
    return () => seen.disconnect();
  }, [fit]);
  return (
    <div className="tabs panel-tabs" role="tablist" ref={bar}>
      {before}
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={current === t.id} aria-label={t.name} title={t.name} className={current === t.id ? 'on' : ''} onClick={() => onPick(t.id)}>
          {t.icon}<span className="tab-name">{t.name}</span>{t.mark}</button>))}
      {after}
    </div>);
}

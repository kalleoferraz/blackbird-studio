import { tr, trd } from './i18n.ts';
import { EyeClosedIcon, EyeOpenIcon } from './icons.tsx';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type CSSProperties, type RefObject, type InputHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { holdUpdates } from './updates.ts';
import { PALETTE } from '../../src/shared/palette.ts';

export type MenuItem =
  /** `info`: an (i) at the item's right edge, with a panel beside the item (shown on hover; on touch, by tapping the (i)).*/
  | { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; checked?: boolean; /** The one that is open now: in yolk with its icon, instead of a check mark. */ current?: boolean; hint?: ReactNode; color?: string; info?: (close: () => void) => ReactNode; /** Shown where the check mark goes, when the item is not checked. */ icon?: ReactNode }
  /** A small title above a group of items. */
  | { heading: string }
  /** A submenu: its own content (controls such as sliders) opens beside the item, on hover or click, and the menu stays open while it is used. */
  | { label: string; sub: ReactNode | ((close: () => void) => ReactNode); disabled?: boolean; icon?: ReactNode }
  | 'sep';

/** An entry that does something. */
export type MenuAction = Extract<MenuItem, { onClick: () => void }>;

/** Which of a menu's panels (a submenu, a take's info) is open: one at a time. */
interface FlyState { open: boolean; show: () => void; hide: () => void }

/**
 * A panel of a menu row: to the right of the row, or to the left when the screen ends there. Where neither side has
 * room (a phone), under the row, or above it, so the row stays free to be tapped again.
 */
function Flyout({ host, className, children }: { host: RefObject<HTMLDivElement | null>; className?: string; children: ReactNode }) {
  const pop = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>();
  useLayoutEffect(() => {
    const place = () => {
      if (!host.current || !pop.current) return;
      const h = host.current.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
      let w = pop.current.offsetWidth;
      const ph = pop.current.scrollHeight + 2;
      let x: number, y: number, maxHeight = vh - 16, width: number | undefined;
      const right = h.right + w + 2 <= vw - 8, left = h.left - w - 2 >= 8;
      if (right || left) {
        x = right ? h.right + 2 : h.left - w - 2;
        y = Math.max(8, Math.min(h.top - 5, vh - 8 - ph));
      } else {
        width = w = Math.min(Math.max(w, 250), vw - 16);
        x = Math.max(8, Math.min(h.left + 24, vw - 8 - w));
        const below = vh - h.bottom - 10, above = h.top - 10;
        const under = ph <= below || (ph > above && below >= above);
        maxHeight = under ? below : above;
        y = under ? h.bottom + 2 : h.top - 2 - Math.min(ph, above);
      }
      const next = { left: x - h.left, top: y - h.top, margin: 0, maxHeight, width };
      setStyle((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    place();
    const watch = new ResizeObserver(place); // content that arrives later changes the size
    watch.observe(pop.current!);
    return () => watch.disconnect();
  }, [host]);
  return <div ref={pop} className={'menu menu-sub' + (className ? ' ' + className : '')} style={style}>{children}</div>;
}

/**
 * Opening and closing a row's panel: a mouse opens it by hovering and closes it by moving away; a finger (or the
 * keyboard) opens and closes it by tapping the same control.
 */
function useFlyControls({ open, show, hide }: FlyState) {
  const pointer = useRef('');
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  return {
    /** For the area the mouse may be in while the panel stays open (the row and the panel). */
    area: {
      onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') clearTimeout(leaving.current); },
      onPointerLeave: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') leaving.current = setTimeout(hide, 350); }, // time to cross to the panel
    },
    /** For the element that opens it on hover. */
    hover: { onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') { clearTimeout(leaving.current); show(); } } },
    /** For the button that opens it on a click or tap. */
    press: {
      onPointerDown: (e: React.PointerEvent) => { pointer.current = e.pointerType; },
      onClick: () => { const mouse = pointer.current === 'mouse'; pointer.current = ''; if (open && !mouse) hide(); else show(); },
    },
  };
}

function SubItem({ label, sub, disabled, icon, onClose, ...fly }: { label: string; sub: ReactNode | ((close: () => void) => ReactNode); disabled?: boolean; icon?: ReactNode; onClose: () => void } & FlyState) {
  const host = useRef<HTMLDivElement>(null);
  const { area, hover, press } = useFlyControls(fly);
  return (
    <div ref={host} className="menu-subhost" {...area} onPointerEnter={(e) => { if (!disabled) hover.onPointerEnter(e); }}>
      <button className={'menu-item' + (fly.open ? ' open' : '')} disabled={disabled} aria-expanded={fly.open} {...press}><span className="menu-check">{icon}</span>{label}<span className="menu-hint">▸</span></button>
      {fly.open && <Flyout host={host}>{typeof sub === 'function' ? sub(onClose) : sub}</Flyout>}
    </div>
  );
}

function ItemRow({ item, onClose, ...fly }: { item: Extract<MenuItem, { onClick: () => void }>; onClose: () => void } & FlyState) {
  const host = useRef<HTMLDivElement>(null);
  const { area, hover, press } = useFlyControls(fly);
  return (
    <div ref={host} className="menu-row menu-subhost" {...(item.info ? area : {})}>
      <button className={'menu-item' + (item.danger ? ' danger' : '') + (item.current ? ' current' : '')} aria-current={item.current || undefined} disabled={item.disabled}
        onClick={() => { onClose(); item.onClick(); }}>
        <span className="menu-check">{item.checked ? '✓' : item.icon ?? ''}</span>{item.color ? <span style={{ color: item.color }}>{item.label}</span> : item.label}
        {item.hint && <span className="menu-hint">{item.hint}</span>}
      </button>
      {item.info && <button className={'menu-info' + (fly.open ? ' open' : '')} aria-label={tr('Info: {0}', item.label)} aria-expanded={fly.open} {...hover} {...press}>
        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.3" /><path d="M8 7.4v3.8M8 4.9h.01" /></svg></button>}
      {item.info && fly.open && <Flyout host={host} className="take-pop">{item.info(onClose)}</Flyout>}
    </div>
  );
}

/** A popover menu anchored to an element, or to a point (a right click); closes on outside click or Escape. */
export function Menu({ anchor, items, onClose, children, className, place, style }: { anchor: HTMLElement | { x: number; y: number }; items: MenuItem[]; onClose: () => void; children?: ReactNode; className?: string;
  /** Where it opens, when that is not under the anchor. */
  place?: { x: number; y: number }; style?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [openItem, setOpenItem] = useState<number | null>(null);
  useKeepInView(ref);
  const fly = (i: number): FlyState => ({ open: openItem === i, show: () => setOpenItem(i), hide: () => setOpenItem((was) => (was === i ? null : was)) });
  useLayoutEffect(() => {
    const point = place ?? (anchor instanceof HTMLElement ? null : anchor);
    const a = point ? { left: point.x, right: point.x, top: point.y, bottom: point.y - 2 } : (anchor as HTMLElement).getBoundingClientRect();
    const m = ref.current!.getBoundingClientRect();
    let left = a.left, top = a.bottom + 2;
    if (left + m.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - m.width - 8);
    if (top + m.height > window.innerHeight - 8) top = Math.max(8, a.top - m.height - 2);
    setPos({ left, top });
  }, [anchor, place]);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !(anchor instanceof HTMLElement && anchor.contains(e.target as Node))) onClose(); };
    // In a dialog, Escape closes the menu and not the dialog with it.
    const inDialog = anchor instanceof HTMLElement && !!anchor.closest('.dialog');
    const key = (e: KeyboardEvent) => { if (e.key !== 'Escape') return; if (inDialog) e.preventDefault(); onClose(); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key, inDialog);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key, inDialog); };
  }, [anchor, onClose]);
  return createPortal(
    <div ref={ref} className={'menu' + (className ? ' ' + className : '')} style={{ ...style, left: pos?.left ?? -999, top: pos?.top ?? -999 }}>
      {items.map((it, i) =>
        it === 'sep' ? <div key={i} className="menu-sep" /> : 'heading' in it ? <div key={i} className="menu-label">{it.heading}</div>
          : 'sub' in it ? <SubItem key={i} label={it.label} sub={it.sub} disabled={it.disabled} icon={it.icon} onClose={onClose} {...fly(i)} />
            : <ItemRow key={i} item={it} onClose={onClose} {...fly(i)} />)}
      {children}
    </div>,
    document.body,
  );
}

/** The number of saves since the last snapshot, as a small badge with a pencil (Bible, decision log 2026-11-20). */
export function ChangeCount({ n }: { n: number }) {
  return (
    <span className="change-count" title={(n === 1 ? tr('{0} saved change since the last snapshot', n) : tr('{0} saved changes since the last snapshot', n))} aria-label={tr('{0} changes since the last snapshot', n)}>
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z" /></svg>
      {n > 999 ? '999+' : n}
    </span>);
}

/** A button that opens a Menu on click. */
export function MenuButton({ items, children, className, title }: { items: MenuItem[]; children: ReactNode; className?: string; title?: string }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button className={className} title={title} onClick={(e) => setAnchor(anchor ? null : (e.currentTarget as HTMLElement))}>{children}</button>
      {anchor && <Menu anchor={anchor} items={items} onClose={() => setAnchor(null)} />}
    </>
  );
}

/**
 * One button with two clickable areas: the label does the default action, the "v" beside it opens a menu.
 * `disabled` turns off only the default action; the menu stays reachable.
 */
export function DropdownButton({ label, onClick, items, className, title, disabled, menuTitle = tr('More options') }: {
  label: ReactNode; onClick: () => void; items: MenuItem[]; className?: string; title?: string; disabled?: boolean; menuTitle?: string;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const group = useRef<HTMLSpanElement>(null);
  return (
    <span className={'dropdown-button' + (className ? ' ' + className : '')} ref={group}>
      <button type="button" className={'dropdown-main ' + (className ?? '')} disabled={disabled} title={title} onClick={onClick}>{label}</button>
      <button type="button" className={'dropdown-arrow ' + (className ?? '')} title={menuTitle} aria-label={menuTitle} aria-haspopup="menu" aria-expanded={!!anchor}
        onClick={() => setAnchor(anchor ? null : group.current)}>
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {anchor && <Menu anchor={anchor} items={items} onClose={() => setAnchor(null)} />}
    </span>
  );
}

const openDialogs: object[] = [];

export function Dialog({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  // With one dialog over another (an error over a form), Escape closes only the one on top.
  const me = useRef({});
  useEffect(() => holdUpdates(), []); // a new version of the app waits until the dialog is closed
  useEffect(() => { const it = me.current; openDialogs.push(it); return () => { openDialogs.splice(openDialogs.indexOf(it), 1); }; }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || openDialogs[openDialogs.length - 1] !== me.current) return;
      e.preventDefault(); onClose();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  return createPortal(
    <div className="backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={'dialog' + (wide ? ' wide' : '')} role="dialog" aria-label={title} onKeyDown={(e) => {
        // Left and right move between the dialog's buttons while one has the focus.
        if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || !(e.target instanceof HTMLButtonElement)) return;
        const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const i = buttons.indexOf(e.target);
        if (i < 0) return;
        e.preventDefault();
        buttons[(i + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Confirm({ title, message, confirmLabel, danger, onConfirm, onClose, extra }: {
  title: string; message: ReactNode; confirmLabel: string; danger?: boolean;
  onConfirm: () => void | Promise<void>; onClose: () => void; extra?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{message}</p>
      {extra}
      <div className="row end">
        <button onClick={onClose}>{tr('Cancel')}</button>
        <button className={danger ? 'danger solid' : 'primary'} disabled={busy}
          onClick={async () => { setBusy(true); try { await onConfirm(); } finally { onClose(); } }}>{confirmLabel}</button>
      </div>
    </Dialog>
  );
}

/** A message for the user (an error unless a title says otherwise); nothing while it is empty. */
export function Message({ text, title = tr('Something went wrong'), onClose }: { text: string; title?: string; onClose: () => void }) {
  if (!text) return null;
  // A portal's events still reach the React parents: keep clicks and Escape from acting on what is underneath.
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <div style={{ display: 'contents' }} onClick={stop} onMouseDown={stop} onPointerDown={stop} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <Dialog title={title} onClose={onClose}>
        <p className="message-text" role="alert">{text}</p>
        <div className="row end"><button type="button" className="primary" autoFocus onClick={onClose}>{tr('OK')}</button></div>
      </Dialog>
    </div>
  );
}

/** A named progress bar: a share from 0 to 1, or `busy` when nobody knows how far it is. `note` stands in place of the percentage. */
export function ProgressBar({ label, value, note }: { label: string; value: number | 'busy'; note?: string }) {
  const pct = value === 'busy' ? 0 : Math.round(value * 100);
  return (
    <div className="imp-bar">
      <div className="imp-bar-head"><span>{label}</span><span className="muted small">{note ?? (value === 'busy' ? '' : `${pct}%`)}</span></div>
      <div className={'upload-bar' + (value === 'busy' ? ' busy' : '')} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} {...(value === 'busy' ? {} : { 'aria-valuenow': pct })}><div style={value === 'busy' ? undefined : { width: `${pct}%` }} /></div>
    </div>
  );
}

/** A plus drawn as two strokes in a square box, so it sits exactly at the centre of its circle. */
export function PlusIcon() {
  return <svg className="plus-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 2.5v11M2.5 8h11" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>;
}

export function ColourPicker({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const inPalette = PALETTE.some((p) => p.hex.toLowerCase() === value.toLowerCase());
  return (
    <div className="palette">
      {PALETTE.map((p) => (
        <button key={p.hex} type="button" title={trd(p.name)}
          className={'swatch' + (p.hex.toLowerCase() === value.toLowerCase() ? ' on' : '') + (p.hex === '#000000' ? ' outlined' : '')}
          style={{ background: p.hex }} onClick={() => onChange(p.hex)} />
      ))}
      <label className={'swatch custom' + (!inPalette ? ' on' : '')} title={tr('Custom colour')}
        style={!inPalette ? { background: value } : undefined}>
        <input type="color" value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} />
        {inPalette && <PlusIcon />}
      </label>
    </div>
  );
}

/** A phone: a narrow screen, or a landscape phone (short and touch). Keep in step with the `@media` blocks marked "phone" in styles.css. */
export const MOBILE_QUERY = '(max-width: 720px), (max-height: 500px) and (pointer: coarse)';
export function useIsMobile(): boolean {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia(MOBILE_QUERY); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
    () => window.matchMedia(MOBILE_QUERY).matches,
    () => false,
  );
}

/** The screen is wider than tall (a phone turned sideways shows the timeline instead of the lane levels). */
export function useIsLandscape(): boolean {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia('(orientation: landscape)'); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
    () => window.matchMedia('(orientation: landscape)').matches,
    () => true,
  );
}

export function useLocalState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try { const s = localStorage.getItem(key); return s === null ? initial : (JSON.parse(s) as T); } catch { return initial; }
  });
  return [v, (n: T) => { setV(n); try { localStorage.setItem(key, JSON.stringify(n)); } catch { /* ignore */ } }];
}

export function errorText(e: unknown): string {
  return trd(e instanceof Error ? e.message : String(e));
}

/** Drag type of a character tile from the Characters tab; the data is the character's id. Dropped on a cue it makes the cue that character's speech. */
export const CHARACTER_DRAG = 'application/x-blackbird-character';

/**
 * Keeps a floating panel (position: fixed, placed by `left` and `top`) inside the window: after every render, and whenever the panel changes size
 * (a slider row appears, a list grows) or the window does, it is moved up and to the left just enough to fit, never past `margin` from the edges.
 * Use it on every floating panel; a panel taller than the window is given a scroll bar by its own max-height.
 */
export function useKeepInView(ref: RefObject<HTMLElement | null>, margin = 8) {
  const watched = useRef<{ el: HTMLElement | null; ro: ResizeObserver | null }>({ el: null, ro: null });
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return;
    const dx = Math.min(0, window.innerWidth - margin - r.right), dy = Math.min(0, window.innerHeight - margin - r.bottom);
    if (dx === 0 && dy === 0) return;
    el.style.left = Math.max(margin, r.left + dx) + 'px';
    el.style.top = Math.max(margin, r.top + dy) + 'px';
  };
  useLayoutEffect(() => { // after every render (the panel may have appeared, moved or grown); a new panel element gets watched for size changes
    fit();
    const w = watched.current;
    if (w.el !== ref.current) {
      w.ro?.disconnect();
      w.el = ref.current;
      w.ro = ref.current && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
      if (ref.current) w.ro?.observe(ref.current);
    }
  });
  useEffect(() => {
    window.addEventListener('resize', fit);
    return () => { window.removeEventListener('resize', fit); watched.current.ro?.disconnect(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * A range slider, the same on a desktop and a phone: a long rounded track with a round knob, between two separate buttons, (−) and (+): a tap moves one step,
 * holding repeats. The buttons act through the input itself, so every handler written for the slider (onChange while moving, onPointerUp to
 * save) works for them unchanged. Takes the props of a range input. On a phone it is larger, for a thumb (see styles.css).
 */
export function Slider(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const ref = useRef<HTMLInputElement>(null);
  const timer = useRef<{ wait?: number; rep?: number }>({});
  const stop = () => { clearTimeout(timer.current.wait); clearInterval(timer.current.rep); timer.current = {}; };
  useEffect(() => stop, []);
  const min = Number(props.min ?? 0), max = Number(props.max ?? 100);
  const value = Number(props.value ?? min);
  const frac = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  // From a negative to a positive value, the track is filled between 0 (marked on it) and the knob; otherwise from its left end to the knob.
  const signed = min < 0 && max > 0;
  const zero = signed ? -min / (max - min) : 0;
  const nudge = (dir: -1 | 1) => {
    const el = ref.current;
    if (!el || el.disabled) return;
    const step = Number(el.step) || 1;
    const next = Math.min(max, Math.max(min, Math.round((Number(el.value) + dir * step) / step) * step));
    if (next === Number(el.value)) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, String(+next.toFixed(6)));
    el.dispatchEvent(new Event('input', { bubbles: true })); // React's onChange
  };
  const save = () => ref.current?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); // what the slider's own onPointerUp saves on
  const press = (dir: -1 | 1) => (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button) return; // only the main mouse button
    stop();
    nudge(dir);
    timer.current.wait = window.setTimeout(() => { timer.current.rep = window.setInterval(() => nudge(dir), 70); }, 400);
  };
  const release = () => { if (timer.current.wait !== undefined) { stop(); save(); } };
  const button = (dir: -1 | 1) => (
    <button type="button" className="rng-btn" tabIndex={-1} aria-hidden="true" disabled={props.disabled}
      onPointerDown={press(dir)} onPointerUp={release} onPointerLeave={release} onPointerCancel={release} onContextMenu={(e) => e.preventDefault()}>
      <svg viewBox="0 0 20 20" width="20" height="20"><path d={dir < 0 ? 'M4 10h12' : 'M4 10h12M10 4v12'} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /></svg>
    </button>
  );
  return (
    <span className={'rng' + (signed ? ' signed' : '')} style={{ '--from': Math.min(zero, frac), '--to': signed ? Math.max(zero, frac) : frac, '--zero': zero } as CSSProperties}>
      {button(-1)}<span className="rng-track">{signed && <span className="rng-zero" aria-hidden="true">0</span>}<input {...props} ref={ref} type="range" /></span>{button(1)}
    </span>
  );
}

/** A password field with an eye that shows what was typed while it is on. */
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);
  return (
    <span className="pw-field">
      <input {...props} type={shown ? 'text' : 'password'} />
      <button type="button" className="pw-eye" aria-label={shown ? tr('Hide password') : tr('Show password')} aria-pressed={shown} title={shown ? tr('Hide password') : tr('Show password')}
        onClick={() => setShown(!shown)}>
        {shown ? <EyeOpenIcon /> : <EyeClosedIcon />}
      </button>
    </span>
  );
}

// Undo and redo, right of the cloud in the script's header. Each button has an arrow that opens the list of its steps,
// the newest on top: pointing at one marks it and all above it, and a click undoes (or redoes) them together.
import { tr, trd } from '../i18n.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, api } from '../api.ts';
import { errorText } from '../ui.tsx';
import { historyOf, moved, setHistory, stepsFor, useHistory, without, type Entry } from './history.ts';

type Dir = 'undo' | 'redo';
export interface Undone { segmentIds: string[]; files: boolean; last: Entry }

/** Chapter › segment › scene; a scene without a title is named by its number. */
// Titles stay as written; only the numbered scenes are the app's own words.
const whereText = (where: string) => where.split(' › ').map((w) => /^Scene \d+$/.test(w) ? trd(w) : w).join(' › ');
const WORD = { undo: tr('Undo'), redo: tr('Redo') };
const Icon = ({ dir }: { dir: Dir }) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {dir === 'undo' ? <path d="M8.5 5 4 9.5 8.5 14M4.5 9.5H14a5.5 5.5 0 0 1 0 11h-3" /> : <path d="M15.5 5 20 9.5 15.5 14M19.5 9.5H10a5.5 5.5 0 0 0 0 11h3" />}
  </svg>);

export function UndoButtons({ projectId, editionId, blocked, onDone, onError }: {
  projectId: string; editionId: string | null;
  /** Why nothing can be undone right now (offline, a cue being edited); null when it can. */
  blocked: string | null;
  onDone: (u: Undone) => void; onError: (m: string) => void;
}) {
  const h = useHistory(projectId, editionId);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<{ dir: Dir; anchor: HTMLElement } | null>(null);
  const working = useRef(false);

  const go = async (dir: Dir, n = 1) => {
    const now = historyOf(projectId, editionId);
    const lines = now[dir].slice(-n);
    if (working.current || blocked || !lines.length) return;
    working.current = true; setBusy(true); setOpen(null);
    try {
      const r = await api<{ segmentIds: string[]; files: boolean }>('POST', '/api/undo', { steps: stepsFor(now, dir, n), redo: dir === 'redo' });
      setHistory(projectId, editionId, moved(historyOf(projectId, editionId), dir, n));
      onError('');
      onDone({ ...r, last: lines[0]! });
    } catch (e) {
      const step = e instanceof ApiError ? (e.body?.step as string | undefined) : undefined;
      const line = step ? lines.find((l) => l.steps.includes(step)) : undefined;
      if (step) setHistory(projectId, editionId, without(historyOf(projectId, editionId), step));
      onError(line ? tr('“{0}”: {1} It was taken off the list{2}.', trd(line.text), errorText(e), n > 1 ? tr(', and nothing else was changed') : '') : errorText(e));
    } finally { working.current = false; setBusy(false); }
  };
  const goRef = useRef(go); goRef.current = go;

  // Ctrl+Z (Cmd on a Mac), with Shift (or Ctrl+Y) to redo. In a text field the keys stay the field's own.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return;
      const k = e.key.toLowerCase();
      const dir: Dir | null = k === 'z' ? (e.shiftKey ? 'redo' : 'undo') : k === 'y' && e.ctrlKey && !e.shiftKey ? 'redo' : null;
      if (!dir || (e.target as HTMLElement | null)?.closest?.('input:not([type=range]):not([type=checkbox]), textarea, select, [contenteditable="true"]') || document.querySelector('.backdrop')) return;
      e.preventDefault();
      void goRef.current(dir);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);

  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const button = (dir: Dir) => {
    const last = h[dir][h[dir].length - 1];
    const off = !!blocked || busy || !last;
    const keys = mac ? (dir === 'undo' ? '⌘Z' : '⇧⌘Z') : dir === 'undo' ? 'Ctrl+Z' : 'Ctrl+Shift+Z';
    return (
      <span className="undo-btn" key={dir}>
        <button type="button" disabled={off} aria-label={last ? `${WORD[dir]}: ${trd(last.text)}` : WORD[dir]} title={last && blocked ? blocked : last ? `${WORD[dir]}: ${trd(last.text)} (${keys})` : (dir === 'undo' ? tr('Nothing to undo') : tr('Nothing to redo'))} onClick={() => void go(dir)}><Icon dir={dir} /></button>
        <button type="button" className="undo-arrow" disabled={off} aria-label={(dir === 'undo' ? tr('Undo several steps') : tr('Redo several steps'))} title={(dir === 'undo' ? tr('Undo several steps') : tr('Redo several steps'))} aria-haspopup="menu" aria-expanded={open?.dir === dir}
          onClick={(e) => setOpen(open?.dir === dir ? null : { dir, anchor: e.currentTarget.parentElement! })}>
          <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 9l7 7 7-7" /></svg>
        </button>
      </span>);
  };
  return (
    <span className="undo-tools">{button('undo')}{button('redo')}
      {open && h[open.dir].length > 0 && !blocked && <StepList dir={open.dir} anchor={open.anchor} lines={[...h[open.dir]].reverse()} onPick={(n) => void go(open.dir, n)} onClose={() => setOpen(null)} />}
    </span>);
}

function StepList({ dir, anchor, lines, onPick, onClose }: { dir: Dir; anchor: HTMLElement; lines: Entry[]; onPick: (n: number) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [n, setN] = useState(1);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.getBoundingClientRect(), w = box.current?.offsetWidth ?? 300;
      setPos({ left: Math.max(8, Math.min(a.left, window.innerWidth - w - 8)), top: a.bottom + 6 });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor]);
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose(); };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [anchor, onClose]);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') setN(Math.min(lines.length, n + 1));
    else if (e.key === 'ArrowUp') setN(Math.max(1, n - 1));
    else if (e.key === 'Enter' || e.key === ' ') onPick(n);
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  // A finger cannot point without touching: a tap marks the steps, and the button below applies them.
  const touch = useRef(false);
  return createPortal(
    <div className="undo-list" ref={box} role="menu" tabIndex={-1} aria-label={(dir === 'undo' ? tr('Steps to undo') : tr('Steps to redo'))} style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden' }} onKeyDown={key}>
      <div className="undo-lines">
        {lines.map((l, i) => (
          <button key={l.steps[0]} type="button" role="menuitem" tabIndex={-1} className={i < n ? 'on' : ''} title={l.where ? `${trd(l.text)}\n${whereText(l.where)}` : trd(l.text)}
            onPointerDown={(e) => { touch.current = e.pointerType === 'touch'; }}
            onPointerEnter={(e) => { if (e.pointerType !== 'touch') setN(i + 1); }}
            onClick={() => { if (touch.current) setN(i + 1); else onPick(i + 1); }}>
            <span className="undo-text">{trd(l.text)}</span>{l.where && <span className="undo-where">{whereText(l.where)}</span>}
          </button>))}
      </div>
      <button type="button" className="undo-foot" tabIndex={-1} onClick={() => onPick(n)}>{dir === 'undo' ? <>{(n === 1 ? tr('Undo {0} step', n) : tr('Undo {0} steps', n))}</> : <>{(n === 1 ? tr('Redo {0} step', n) : tr('Redo {0} steps', n))}</>}</button>
    </div>, document.body);
}

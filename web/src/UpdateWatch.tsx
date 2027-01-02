// Shows that a newer version of the app is there, and changes to it: the blackbird spinner over the whole page, then a reload.
import { tr, trx } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { Spinner, spinnerPicture } from './Spinner.tsx';
import { isNewVersion, mustWait, type Version } from './updates.ts';

const EVERY_MS = 5000;
/** The overlay stays at least this long, to be read. */
const SHOWN_MS = 2000;
/** After this long without an answer the page can be reloaded by hand. */
const PATIENCE_MS = 60_000;
/** The version a reload was made for: a page that still gets the old bundle does not reload again and again. */
const TRIED = 'rs.updatedTo';

const nameOf = (v: Version) => `${v.commit ?? ''}:${v.entry ?? ''}`;
/** Null: no answer now. 'no': this person is not told about versions. */
async function ask(): Promise<Version | 'no' | null> {
  try {
    const r = await fetch('/api/version', { cache: 'no-store' });
    if (!r.ok) return null;
    const v = await r.json() as Partial<Version>;
    return v.entry === undefined ? 'no' : { commit: v.commit ?? null, entry: v.entry };
  } catch { return null; }
}

/** `busy`: more reasons to wait, known by the app. */
export function UpdateWatch({ who, busy }: { /** Asked again for someone else: only developers are told in the live app. */ who: string | undefined; busy: () => boolean }) {
  const [next, setNext] = useState<{ from: Version; to: Version } | null>(null);
  const [now, setNow] = useState(false);
  const start = useRef<Version | null>(null);

  useEffect(() => {
    const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')?.src.split('/').pop();
    if (!mine || next) return; // the development server reloads by itself
    let on = true, timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      clearTimeout(timer);
      if (document.hidden) return; // asked again when the page is looked at
      const v = await ask();
      if (!on || v === 'no') return;
      if (v) {
        start.current ??= v;
        let tried: string | null = null;
        try { tried = sessionStorage.getItem(TRIED); } catch { /* not kept */ }
        if (isNewVersion(start.current, v, mine) && tried !== nameOf(v)) { new Image().src = spinnerPicture; setNext({ from: start.current, to: v }); return; }
      }
      clearTimeout(timer);
      timer = setTimeout(() => void look(), EVERY_MS);
    };
    const seen = () => { if (!document.hidden) void look(); };
    void look();
    document.addEventListener('visibilitychange', seen);
    return () => { on = false; clearTimeout(timer); document.removeEventListener('visibilitychange', seen); };
  }, [who, next]);

  // Not while someone is in the middle of something.
  const busyRef = useRef(busy); busyRef.current = busy;
  useEffect(() => {
    if (!next || now) return;
    const free = () => { if (!mustWait() && !busyRef.current()) setNow(true); };
    free();
    const t = setInterval(free, 500);
    return () => clearInterval(t);
  }, [next, now]);

  if (!next) return null;
  return now ? <Updating from={next.from} to={next.to} /> : <div className="update-note" role="status">{tr('New version ready. It opens when you are done here.')}</div>;
}

function Updating({ from, to }: { from: Version; to: Version }) {
  const [target, setTarget] = useState(to);
  const [late, setLate] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus();
    const began = Date.now();
    let on = true, last = '', timer: ReturnType<typeof setTimeout>;
    // The new version may still be on its way: the page is loaded again once two answers in a row are the same.
    const settle = async () => {
      const v = await ask();
      if (!on) return;
      const waited = Date.now() - began;
      if (v && v !== 'no' && v.entry) {
        setTarget(v);
        if (nameOf(v) === last && waited >= SHOWN_MS) { try { sessionStorage.setItem(TRIED, last); } catch { /* not kept */ } location.reload(); return; }
        last = nameOf(v);
      } else last = '';
      if (waited > PATIENCE_MS) setLate(true);
      timer = setTimeout(() => void settle(), 1000);
    };
    void settle();
    // Nothing below takes keys any more.
    const block = (e: KeyboardEvent) => { if (!e.metaKey && !e.ctrlKey && !box.current?.contains(e.target as Node)) { e.preventDefault(); e.stopPropagation(); } };
    window.addEventListener('keydown', block, true);
    return () => { on = false; clearTimeout(timer); window.removeEventListener('keydown', block, true); };
  }, []);
  const same = !from.commit || !target.commit || from.commit === target.commit;
  return (
    <div className="updating" ref={box} tabIndex={-1} role="alertdialog" aria-modal="true" aria-label={tr('Updating')} onKeyDown={(e) => e.stopPropagation()}>
      <Spinner size="page" px={240} />
      <p>{same ? tr('Updating to a new build') : <>{trx('Updating from commit {0} to {1}', <code>{from.commit!.slice(0, 7)}</code>, <code className="new">{target.commit!.slice(0, 7)}</code>)}</>}</p>
      {late && <p className="late">{tr('The server is taking long to answer.')}{' '}<button type="button" onClick={() => location.reload()}>{tr('Reload now')}</button></p>}
    </div>
  );
}

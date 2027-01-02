// The waves of a recording while it is made, drawn in the browser from the microphone's samples: they walk from the left
// to the right and, once the width is full, scroll on. While paused they can be dragged sideways and clicked to mark a
// place: its button plays from there, and what has been heard from the mark on turns red, as it will be recorded over.
import { tr } from './i18n.ts';
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { BAR, GAP, PLAYED, REST } from './WavePlayer.tsx';
import { Icon, ICONS } from './NavBar.tsx';

const STEP = BAR + GAP;
/** What will be recorded over, and the line (twice as thick as a bar). */
const REPLACED = '#F0503C', LINE_WIDTH = BAR * 2;

export interface Review {
  /** The marked bar, and whether it is playing from there. */
  mark: number | null; playing: boolean;
  /** Where listening is, in bars. */
  head: () => number;
  /** A click on the waves: a bar, or null at their end (no mark). */
  onPick: (bar: number | null) => void;
  onPlay: () => void;
}

export function LiveWave({ peaks, height, review }: { peaks: () => readonly number[]; height: number; review?: Review }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const source = useRef(peaks); source.current = peaks;
  const now = useRef(review); now.current = review;
  /** How far the waves are scrolled, in px; `follow` keeps their end in sight. */
  const view = useRef({ left: 0, follow: true, head: 0, mark: null as number | null });
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const end = () => Math.max(0, source.current().length * STEP - GAP - (canvas.current?.clientWidth ?? 0));

  useEffect(() => {
    // Held here: the refs are emptied before the last frame is cancelled.
    const cv = canvas.current!, el = box.current!;
    let frame = 0, drawn = '';
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const all = source.current(), r = now.current, v = view.current;
      // How wide the waves recorded so far would be: on a wide screen the box grows with them (see the styles).
      el.style.setProperty('--len', `${Math.max(0, all.length * STEP - GAP)}px`);
      const w = cv.clientWidth, dpr = window.devicePixelRatio || 1;
      const mark = r?.mark ?? null;
      const head = r && mark !== null ? r.head() : null;
      if (!r) v.follow = true;
      v.left = v.follow ? end() : Math.min(v.left, end());
      // A mark set out of sight (by a key) is brought into view.
      if (mark !== null && mark !== v.mark && (mark * STEP < v.left || mark * STEP > v.left + w)) { v.follow = false; v.left = Math.max(0, Math.min(end(), mark * STEP - 12)); }
      v.mark = mark;
      // Playing past the right edge turns the page.
      if (head !== null && r!.playing && !drag.current) {
        const x = head * STEP, before = v.head * STEP;
        if (x > v.left + w && before <= v.left + w) { v.follow = false; v.left = Math.min(end(), x - 12); }
      }
      v.head = head ?? 0;
      const place = (bar: number) => bar * STEP - GAP / 2 - v.left;
      const b = button.current;
      if (b && mark !== null) {
        const x = place(mark);
        b.style.left = `${Math.max(1, Math.min(w - 1, x))}px`;
        b.style.visibility = x < -2 || x > w + 2 ? 'hidden' : '';
      }
      const sign = `${all.length} ${w} ${dpr} ${v.left} ${mark} ${head}`;
      if (sign === drawn) return;
      drawn = sign;
      cv.width = w * dpr; cv.height = height * dpr;
      const g = cv.getContext('2d')!;
      g.scale(dpr, dpr);
      for (let k = Math.floor(v.left / STEP); k * STEP - v.left < w; k++) {
        const p = all[k];
        // The square root lifts quiet speech (nothing is leveled while recording), so it can still be seen.
        const bar = p === undefined ? BAR : Math.max(BAR + 1, Math.sqrt(Math.min(1, p)) * (height - 2));
        g.fillStyle = p === undefined ? REST : head !== null && k >= mark! && k + 0.5 <= head ? REPLACED : PLAYED;
        g.globalAlpha = p === undefined ? 0.5 : 1;
        g.beginPath();
        g.roundRect(k * STEP - v.left, (height - bar) / 2, BAR, bar, BAR / 2);
        g.fill();
      }
      if (head !== null) {
        const x = place(head);
        if (x >= -2 && x <= w + 2) { g.globalAlpha = 1; g.fillStyle = REPLACED; g.fillRect(Math.max(0, Math.min(w - LINE_WIDTH, x - LINE_WIDTH / 2)), 0, LINE_WIDTH, height); }
      }
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [height]);

  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!review || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, left: view.current.left, moved: false };
  };
  const move = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const by = e.clientX - d.x;
    if (!d.moved && Math.abs(by) < 5) return;
    d.moved = true;
    view.current.follow = false;
    view.current.left = Math.max(0, Math.min(end(), d.left - by));
  };
  const up = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved || !review) return;
    // The waves stay where they are under the pointer.
    view.current.follow = false;
    const bar = Math.max(0, Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left + view.current.left) / STEP));
    review.onPick(bar >= source.current().length - 2 ? null : bar);
  };
  const action = review?.playing ? tr('Pause listening') : tr('Listen from the mark');
  return (
    <div ref={box} className={'record-wave' + (review ? ' review' : '')} style={{ height }}>
      <canvas ref={canvas} aria-hidden="true" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }} />
      {review && review.mark !== null && (
        <button ref={button} type="button" className="record-mark" aria-label={action} title={action} onClick={review.onPlay}>
          <Icon>{review.playing ? ICONS.pause : ICONS.play}</Icon>
        </button>)}
    </div>
  );
}

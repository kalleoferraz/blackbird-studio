// The master level meter beside the timeline: two bars (left, right) for everything that plays together, in dBFS.
// Green is comfortable, yellow is loud, red is past the -1 dBFS ceiling; the square on top lights up when the sum reached 0 dBFS (it clips) until it is clicked.
import { tr } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import type { PlaybackStore } from './playback.ts';

const FLOOR = -60, YELLOW = -12, RED = -1, CLIP = -0.1; // dBFS
const FALL_DB_S = 24, HOLD_MS = 1500;
const W = 54, TOP = 14, BAR = 9;
const LABELS = [0, -6, -12, -24, -36, -48, -60];
const COLOUR = { green: '#6BC46D', yellow: '#E9C23B', red: '#F0503C' };
const toDb = (a: number) => (a > 0 ? Math.max(FLOOR, 20 * Math.log10(a)) : FLOOR);

export function MasterMeterView({ store, showRegions, onShowRegions, note }: { store: PlaybackStore | undefined; showRegions: boolean; note?: string | null; onShowRegions?: (on: boolean) => void }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const clipped = useRef(false);
  const [lit, setLit] = useState(false);
  useEffect(() => {
    const canvas = cv.current; if (!canvas) return;
    const g = canvas.getContext('2d')!;
    const level = [FLOOR, FLOOR], hold = [FLOOR, FLOOR], held = [0, 0];
    let raf = 0, last = performance.now();
    const css = getComputedStyle(canvas);
    const text = css.getPropertyValue('--muted').trim() || '#999';
    const draw = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      const dpr = window.devicePixelRatio || 1, h = Math.max(60, canvas.clientHeight);
      if (canvas.width !== W * dpr || canvas.height !== h * dpr) { canvas.width = W * dpr; canvas.height = h * dpr; }
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, h);
      const peaks = store?.meter?.peaks() ?? [0, 0];
      const top = TOP, span = h - TOP - 4;
      const y = (db: number) => top + (-Math.max(FLOOR, Math.min(0, db)) / -FLOOR) * span;
      peaks.forEach((p, c) => {
        const db = toDb(p);
        level[c] = db >= level[c]! ? db : Math.max(db, level[c]! - FALL_DB_S * dt);
        if (db >= hold[c]!) { hold[c] = db; held[c] = now; } else if (now - held[c]! > HOLD_MS) hold[c] = Math.max(db, hold[c]! - FALL_DB_S * dt);
        if (p >= 0.9995 && !clipped.current) { clipped.current = true; setLit(true); }
      });
      const zones: [number, number, string][] = [[FLOOR, YELLOW, COLOUR.green], [YELLOW, RED, COLOUR.yellow], [RED, 0, COLOUR.red]];
      for (let c = 0; c < 2; c++) {
        const x = 4 + c * (BAR + 2);
        for (const [lo, hi, col] of zones) {
          g.globalAlpha = 0.16; g.fillStyle = col; g.fillRect(x, y(hi), BAR, y(lo) - y(hi)); // the zone, dim
          const top2 = Math.min(hi, level[c]!);
          if (top2 > lo) { g.globalAlpha = 1; g.fillRect(x, y(top2), BAR, y(lo) - y(top2)); } // the level, lit
        }
        if (hold[c]! > FLOOR + 1) { g.globalAlpha = 0.9; g.fillStyle = '#fff'; g.fillRect(x, y(hold[c]!) - 1, BAR, 1.5); }
      }
      g.globalAlpha = 1; g.fillStyle = text; g.font = '9px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
      for (const l of LABELS) g.fillText(String(-l), 4 + 2 * (BAR + 2) + 4, Math.max(top + 4, Math.min(h - 8, y(l) + (l === 0 ? 4 : 0))));
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [store]);
  return (
    <div className={'tl-meter' + (onShowRegions ? '' : ' no-regions')} title={tr('Output level of all lanes together (dBFS)')}>
      <button className={'tl-meter-clip' + (lit ? ' on' : '')} aria-label={tr('Clip indicator')} title={lit ? tr('The sum clipped (reached 0 dBFS). Click to reset') : tr('Lights up when the sum of all lanes clips')}
        onClick={() => { clipped.current = false; setLit(false); }} />
      <canvas ref={cv} />
      {note && <div className="tl-meter-note" role="status">{note}</div>}
      {onShowRegions && <button type="button" role="switch" aria-checked={showRegions} className={'tl-meter-regions' + (showRegions ? ' on' : '')} aria-label={tr('Show where the lanes together may clip')}
        title={showRegions ? tr('Hide the regions where the sum may reach the red zone') : tr('Show on the timeline the regions where the sum of the lanes may reach the red zone (-1 dBFS) (an estimate from the waveforms, with levels, automation and fades)')}
        onClick={() => onShowRegions?.(!showRegions)}>
        <svg viewBox="0 0 24 14" width="24" height="14" aria-hidden="true"><path d="M1 7h3l2-4 3 8 3-10 3 12 2-6h6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>}
    </div>
  );
}

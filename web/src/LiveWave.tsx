// The waves of a recording while it is made, drawn in the browser from the microphone's samples: they walk from the left
// to the right and, once the width is full, scroll on.
import { useEffect, useRef } from 'react';
import { BAR, GAP, PLAYED, REST } from './WavePlayer.tsx';

export function LiveWave({ peaks, height }: { peaks: () => readonly number[]; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const source = useRef(peaks); source.current = peaks;
  useEffect(() => {
    const cv = canvas.current!;
    let frame = 0, drawn = '';
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const all = source.current();
      // How wide the waves recorded so far would be: on a wide screen the box grows with them (see the styles).
      box.current!.style.setProperty('--len', `${Math.max(0, all.length * (BAR + GAP) - GAP)}px`);
      const w = cv.clientWidth, dpr = window.devicePixelRatio || 1;
      const now = `${all.length} ${w} ${dpr}`;
      if (now === drawn) return;
      drawn = now;
      cv.width = w * dpr; cv.height = height * dpr;
      const g = cv.getContext('2d')!;
      g.scale(dpr, dpr);
      const cols = Math.floor((w + GAP) / (BAR + GAP));
      const first = Math.max(0, all.length - cols);
      for (let k = 0; k < cols; k++) {
        const p = all[first + k];
        // The square root lifts quiet speech (nothing is leveled while recording), so it can still be seen.
        const bar = p === undefined ? BAR : Math.max(BAR + 1, Math.sqrt(Math.min(1, p)) * (height - 2));
        g.fillStyle = p === undefined ? REST : PLAYED;
        g.globalAlpha = p === undefined ? 0.5 : 1;
        g.beginPath();
        g.roundRect(k * (BAR + GAP), (height - bar) / 2, BAR, bar, BAR / 2);
        g.fill();
      }
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [height]);
  return <div ref={box} className="record-wave" style={{ height }} aria-hidden="true"><canvas ref={canvas} /></div>;
}

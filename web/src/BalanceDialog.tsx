// Balance audio: levels the chosen takes of a scene or of some lanes to a loudness per cue type (see levels.ts, planBalance).
import { useState } from 'react';
import { Dialog, useLocalState } from './ui.tsx';
import type { SegmentContent } from './types.ts';

export interface BalanceResult { changed: number; unchanged: number; unmeasured: number; limited: number }
export type BalanceRun = (targets: BalanceTargets) => Promise<(SegmentContent & { balanced?: BalanceResult }) | null>;
export interface BalanceTargets { speech: number; sfx: number; music: number }

export const BALANCE_DEFAULTS: BalanceTargets = { speech: -18, sfx: -22, music: -26 };
const MIN = -40, MAX = -6;
const ROWS: { key: keyof BalanceTargets; name: string; hint: string }[] = [
  { key: 'speech', name: 'Speech', hint: 'Narrator and characters' },
  { key: 'sfx', name: 'Sound effects', hint: 'Usually a little under the speech' },
  { key: 'music', name: 'Music', hint: 'Under the speech; the absorber (compression) lowers it further where others play' },
];

export function BalanceDialog({ scope, run, onClose }: { scope: string; run: BalanceRun; onClose: () => void }) {
  const [targets, setTargets] = useLocalState<BalanceTargets>('balance-targets', BALANCE_DEFAULTS);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<BalanceResult | null>(null);
  const valid = ROWS.every((r) => Number.isFinite(targets[r.key]) && targets[r.key] >= MIN && targets[r.key] <= MAX);
  const apply = async () => {
    setBusy(true);
    const r = await run(targets);
    setBusy(false);
    if (r?.balanced) setDone(r.balanced); else if (r) onClose();
  };
  if (done) {
    return (
      <Dialog title="Balance audio" onClose={onClose}>
        <p>{done.changed === 0 ? 'Nothing needed to change.' : `${done.changed} take${done.changed === 1 ? '' : 's'} levelled.`}</p>
        {done.limited > 0 && <p className="muted small">{done.limited} could not reach the target: held back by the boost limit (+12 dB) or the peak ceiling (−1 dBFS).</p>}
        {done.unmeasured > 0 && <p className="muted small">{done.unmeasured} take{done.unmeasured === 1 ? ' has' : 's have'} no measurable loudness yet (still processing, silent or too short) and were left as they are.</p>}
        <div className="row end"><button className="primary" autoFocus onClick={onClose}>Close</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Balance audio" onClose={onClose}>
      <p className="muted small">{scope}. Sets each chosen take's level so that its loudness reaches the target (LUFS). Levels set by hand are replaced; muted cues are skipped.</p>
      {ROWS.map((r) => (
        <label key={r.key} className="as-row bal" title={r.hint}>
          <span className="as-name">{r.name}</span>
          <input type="number" step={0.5} min={MIN} max={MAX} value={targets[r.key]} aria-label={`${r.name} target in LUFS`}
            onChange={(e) => setTargets({ ...targets, [r.key]: Number(e.target.value) })} />
          <span className="muted small">LUFS</span>
        </label>
      ))}
      <div className="row end">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!valid || busy} onClick={() => void apply()}>{busy ? 'Balancing…' : 'Balance'}</button>
      </div>
    </Dialog>
  );
}

export const BalanceIcon = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 2v11M3 13h10M3 5h10M3 5l-1.6 4a1.6 1.6 0 0 0 3.2 0zM13 5l-1.6 4a1.6 1.6 0 0 0 3.2 0z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

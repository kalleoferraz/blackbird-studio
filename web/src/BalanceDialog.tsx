// Balance audio: levels the chosen takes of a scene or of some lanes to a loudness per cue type (see levels.ts, planBalance).
import { useState } from 'react';
import { Dialog, useLocalState } from './ui.tsx';
import type { SegmentContent } from './types.ts';
import { numberText, parseNumberText } from './numberText.ts';

/** A take that stopped short of its target (why: the boost limit, the peak ceiling, or too loud to lower enough). */
export interface BalanceShort { cueId: string; laneTitle: string; scenePosition: number; text: string; targetLufs: number; reachedLufs: number; why: 'boost' | 'peak' | 'cut' }
export interface BalanceResult { changed: number; unchanged: number; unmeasured: number; limited: number; short: BalanceShort[] }
const WHY = { boost: 'the +12 dB boost limit', peak: 'the −1 dBFS peak ceiling', cut: 'the −24 dB lower limit' } as const;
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
  const [saved, setSaved] = useLocalState<BalanceTargets>('balance-targets', BALANCE_DEFAULTS);
  // What is typed stays as typed (an empty field, a lone "-"); only a finished number counts.
  const [text, setText] = useState<Record<keyof BalanceTargets, string>>(() => ({ speech: numberText(saved.speech), sfx: numberText(saved.sfx), music: numberText(saved.music) }));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<BalanceResult | null>(null);
  const targets = { speech: parseNumberText(text.speech), sfx: parseNumberText(text.sfx), music: parseNumberText(text.music) };
  const ok = (k: keyof BalanceTargets) => targets[k] >= MIN && targets[k] <= MAX;
  const valid = ROWS.every((r) => ok(r.key));
  const apply = async () => {
    setBusy(true);
    setSaved(targets);
    const r = await run(targets);
    setBusy(false);
    if (r?.balanced) setDone(r.balanced); else if (r) onClose();
  };
  if (done) {
    return (
      <Dialog title="Balance audio" onClose={onClose}>
        <p>{done.changed === 0 ? 'Nothing needed to change.' : `${done.changed} take${done.changed === 1 ? '' : 's'} levelled.`}</p>
        {done.short.length > 0 && (<>
          <p className="muted small">{done.limited} take{done.limited === 1 ? '' : 's'} could not reach the target:</p>
          <ul className="bal-short">
            {done.short.map((c) => (
              <li key={c.cueId}>
                <b>{c.laneTitle}</b> · scene {c.scenePosition}{c.text ? <> · <span className="bal-text">{c.text}</span></> : null}
                <div className="muted small">reaches {c.reachedLufs} of {c.targetLufs} LUFS, held back by {WHY[c.why]}</div>
              </li>))}
          </ul>
          {done.limited > done.short.length && <p className="muted small">…and {done.limited - done.short.length} more.</p>}
        </>)}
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
          <input type="text" inputMode="text" autoComplete="off" value={text[r.key]} aria-label={`${r.name} target in LUFS`} aria-invalid={!ok(r.key)}
            onChange={(e) => setText({ ...text, [r.key]: e.target.value })} />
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
  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 10h14" /><path d="M6.5 4l3.5 3.5L13.5 4" /><path d="M6.5 16l3.5-3.5L13.5 16" /></svg>
);

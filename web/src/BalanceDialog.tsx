// Balance audio: levels the chosen takes of a scene or of some lanes to a loudness per cue type (see levels.ts, planBalance).
import { tr, trx } from './i18n.ts';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Dialog, useLocalState } from './ui.tsx';
import type { SegmentContent } from './types.ts';
import { numberText, parseNumberText } from './numberText.ts';
import { loadPeaks } from './peaks.ts';
import { envelopeValue } from '../../src/shared/audio-settings.ts';
import { PAUSE_DB, loudBars, takeBars } from '../../src/shared/balance-bars.ts';

/** A take that stopped short of its target (why: the boost limit, the peak ceiling, or too loud to lower enough). */
export interface BalanceShort { cueId: string; laneTitle: string; scenePosition: number; text: string; targetLufs: number; reachedLufs: number; why: 'boost' | 'clip' | 'cut'; overDb: number; assetId: string; offsetMs: number; lengthMs: number; speed: number; gainDb: number; volumePoints: [number, number][] | null }
export interface BalanceResult { changed: number; unchanged: number; unmeasured: number; limited: number; short: BalanceShort[] }
export type BalanceRun = (targets: BalanceTargets) => Promise<(SegmentContent & { balanced?: BalanceResult }) | null>;
/** Writes the envelope that lowers the peaks (and what is around them) of the takes of these cues; answers how many takes got one. */
export interface Skipped { cueId: string; why: 'under' | 'nopeaks' }
export type BalanceAutomate = (cueIds: string[]) => Promise<{ takes: number; skipped: Skipped[] } | string>; // a string is the error text

/** What is wrong with a take after balancing, in a line. */
function problem(c: BalanceShort): string {
  if (c.why === 'clip') return tr('its peaks pass the −1 dBFS ceiling by {0} dB', c.overDb.toFixed(1));
  return tr("reaches {0} of {1} LUFS, held back by the Level slider's {2} limit", c.reachedLufs, c.targetLufs, c.why === 'boost' ? '+30 dB' : '−24 dB');
}
export interface BalanceTargets { speech: number; sfx: number; music: number }

export const BALANCE_DEFAULTS: BalanceTargets = { speech: -18, sfx: -22, music: -26 };
const MIN = -40, MAX = -6;
const ROWS: { key: keyof BalanceTargets; name: string; hint: string }[] = [
  { key: 'speech', name: tr('Speech'), hint: tr('Narrator and characters') },
  { key: 'sfx', name: tr('Sound effects'), hint: tr('Usually a little under the speech') },
  { key: 'music', name: tr('Music'), hint: tr('Under the speech; the absorber (compression) lowers it further where others play') },
];

/** m:ss.t */
const clock = (ms: number) => `${Math.floor(ms / 60000)}:${(Math.floor(ms / 100) % 600 / 10).toFixed(1).padStart(4, '0')}`;
const BAR = 2, GAP = 2, WAVE_H = 36; // the same thin rounded bars as the cues on the timeline
/** The waveform of a take with its level, drawn like the timeline's (bar height on the decibel scale of the peaks), the bars that pass the ceiling in red. Only drawn, not played. */
function Wave({ c }: { c: BalanceShort }) {
  const env = c.volumePoints;
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [raw, setRaw] = useState<{ db: number[]; at: number[] } | null>(null);
  useLayoutEffect(() => { if (box.current) setW(Math.floor(box.current.getBoundingClientRect().width)); }, []);
  useEffect(() => {
    let live = true;
    void loadPeaks(c.assetId).then((p) => {
      if (!live || !p) return;
      setRaw(takeBars(p.data, p.step, { offsetMs: c.offsetMs, lengthMs: c.lengthMs, speed: c.speed, gainDb: c.gainDb }));
    });
    return () => { live = false; };
  }, [c.assetId, c.offsetMs, c.lengthMs, c.speed, c.gainDb]);
  const cols = Math.max(1, Math.floor(w / (BAR + GAP)));
  // The take's envelope moves each window by what it does there: that is what goes to the master.
  const data = raw && { db: raw.db.map((v, i) => v + (env ? envelopeValue(env, raw.at[i]! + ((raw.at[1] ?? raw.at[0]! + 100) - raw.at[0]!) / 2, 'level') : 0)) };
  const loud = data && loudBars(data.db, c.gainDb);
  let body: ReactNode = null;
  if (data && w > 0 && data.db.length > 0) {
    const n = data.db.length, h: number[] = [], red: boolean[] = [], when: number[] = [], level: number[] = [];
    for (let k = 0; k < cols; k++) {
      const from = Math.min(n - 1, Math.floor((k * n) / cols)), to = Math.max(from + 1, Math.floor(((k + 1) * n) / cols));
      let m = -Infinity, r = false;
      for (let i = from; i < to && i < n; i++) { m = Math.max(m, data.db[i]!); r = r || loud![i]!; }
      h.push(m <= PAUSE_DB ? 0 : (m + c.gainDb + 60) / 60); red.push(r); when.push(raw!.at[from]!); level.push(m + c.gainDb); // 1 is full scale; louder is scaled down to fit
    }
    const top = Math.max(1, ...h), full = WAVE_H - 8;
    body = (<>
      {h.map((v, i) => { const bar = v === 0 ? BAR : Math.max(BAR + 1, (v / top) * full); return (
        <rect key={i} className={red[i] ? 'red' : ''} x={i * (BAR + GAP)} y={(WAVE_H - bar) / 2} width={BAR} height={bar} rx={BAR / 2}>
          <title>{clock(Math.max(0, when[i]!))}{Number.isFinite(level[i]!) && h[i]! > 0 ? ` ${tr('· peak {0} dBFS', level[i]!.toFixed(1))}` : ` ${tr('· pause')}`}</title>
        </rect>); })}
    </>);
  }
  return <div ref={box} className="bal-wave-box"><svg className="bal-wave" width={w} height={WAVE_H} aria-hidden="true">{body}</svg></div>;
}

export function BalanceDialog({ scope, run, automate, onClose }: { scope: string; run: BalanceRun; automate: BalanceAutomate; onClose: () => void }) {
  const [saved, setSaved] = useLocalState<BalanceTargets>('balance-targets', BALANCE_DEFAULTS);
  // What is typed stays as typed (an empty field, a lone "-"); only a finished number counts.
  const [text, setText] = useState<Record<keyof BalanceTargets, string>>(() => ({ speech: numberText(saved.speech), sfx: numberText(saved.sfx), music: numberText(saved.music) }));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<BalanceResult | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [lift, setLift] = useState(true);
  const [automated, setAutomated] = useState<number | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [notDone, setNotDone] = useState<Skipped[] | null>(null);
  const targets = { speech: parseNumberText(text.speech), sfx: parseNumberText(text.sfx), music: parseNumberText(text.music) };
  const ok = (k: keyof BalanceTargets) => targets[k] >= MIN && targets[k] <= MAX;
  const valid = ROWS.every((r) => ok(r.key));
  const apply = async () => {
    setBusy(true);
    setSaved(targets);
    const r = await run(targets);
    setBusy(false);
    if (r?.balanced) { setDone(r.balanced); setPicked(new Set(r.balanced.short.map((c) => c.cueId))); } else if (r) onClose();
  };
  const runAutomate = async () => {
    setBusy(true);
    const r = await automate([...picked]);
    setBusy(false);
    if (typeof r === 'string') { setFailed(r); return; }
    setFailed(null);
    if (r.skipped.length === 0) onClose(); // all done: nothing more to show
    else { setAutomated(r.takes); setNotDone(r.skipped); }
  };
  if (done) {
    const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    return (
      <Dialog title={tr('Balance audio')} onClose={onClose} wide>
        <p>{done.changed === 0 ? tr('Nothing needed to change.') : (done.changed === 1 ? tr('{0} take levelled.', done.changed) : tr('{0} takes levelled.', done.changed))}</p>
        {done.short.length > 0 && (<>
          <p className="muted small">{(done.limited === 1 ? tr('{0} take needs attention; the red bars pass the −1 dBFS ceiling at this level:', done.limited) : tr('{0} takes need attention; the red bars pass the −1 dBFS ceiling at this level:', done.limited))}</p>
          <ul className="bal-short">
            {done.short.map((c) => (
              <li key={c.cueId}>
                <input type="checkbox" checked={picked.has(c.cueId)} onChange={() => toggle(c.cueId)} aria-label={tr('Select this cue')} />
                <div className="bal-cue">
                  <div>{trx('{0} · scene {1}', <b>{c.laneTitle}</b>, c.scenePosition)}{c.text ? <> · <span className="bal-text">{c.text}</span></> : null}</div>
                  <Wave c={c} />
                  <div className="muted small">{problem(c)}</div>
                </div>
              </li>))}
          </ul>
          {done.limited > done.short.length && <p className="muted small">{tr('…and {0} more.', done.limited - done.short.length)}</p>}
          <label className="bal-lift"><input type="checkbox" checked={lift} onChange={(e) => setLift(e.target.checked)} /><span>{tr('Automate the level at every point where the sound crosses the ceiling, for the selected cues (lowers the peaks and what is around them so they do not clip)')}</span></label>
          {failed && <p className="error small">{tr('Automate failed: {0}', failed)}</p>}
          {notDone && (
            <div className="muted small">
              <p>{(automated === 1 ? tr('{0} take lowered. Not changed:', automated) : tr('{0} takes lowered. Not changed:', automated))}</p>
              <ul>{notDone.map((n) => { const c = done.short.find((q) => q.cueId === n.cueId); return <li key={n.cueId}>{c ? tr('{0} · scene {1}', c.laneTitle, c.scenePosition) : tr('A cue')}: {n.why === 'under' ? tr('no peak passes the ceiling with its current envelope, so it was left as it is') : tr('its waveform is not ready yet')}.</li>; })}</ul>
            </div>)}
        </>)}
        {done.unmeasured > 0 && <p className="muted small">{(done.unmeasured === 1 ? tr('{0} take has no measurable loudness yet (still processing, silent or too short) and were left as they are.', done.unmeasured) : tr('{0} takes have no measurable loudness yet (still processing, silent or too short) and were left as they are.', done.unmeasured))}</p>}
        <div className="row end">
          {done.short.length > 0 && <button disabled={busy || !lift || picked.size === 0} onClick={() => void runAutomate()}>{busy ? tr('Automating…') : tr('Automate')}</button>}
          <button className="primary" autoFocus onClick={onClose}>{tr('Close')}</button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={tr('Balance audio')} onClose={onClose}>
      <p className="muted small">{tr("{0}. Sets each chosen take's level so that its average loudness (silences left out) reaches the target (LUFS). Peaks that then pass the ceiling are listed, and can be lowered by automation. Levels set by hand are replaced; muted cues are skipped.", scope)}</p>
      {ROWS.map((r) => (
        <label key={r.key} className="as-row bal" title={r.hint}>
          <span className="as-name">{r.name}</span>
          <input type="text" inputMode="text" autoComplete="off" value={text[r.key]} aria-label={tr('{0} target in LUFS', r.name)} aria-invalid={!ok(r.key)}
            onChange={(e) => setText({ ...text, [r.key]: e.target.value })} />
          <span className="muted small">{tr('LUFS')}</span>
        </label>
      ))}
      <div className="row end">
        <button onClick={onClose}>{tr('Cancel')}</button>
        <button className="primary" disabled={!valid || busy} onClick={() => void apply()}>{busy ? tr('Balancing…') : tr('Balance')}</button>
      </div>
    </Dialog>
  );
}

export const BalanceIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 10h14" /><path d="M6.5 4l3.5 3.5L13.5 4" /><path d="M6.5 16l3.5-3.5L13.5 16" /></svg>
);

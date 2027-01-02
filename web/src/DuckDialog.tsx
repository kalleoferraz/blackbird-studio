// Automate Compression: the lane gives way (ducks) while the lanes it listens to play. The result is the gain envelope of the lane's takes.
import { tr } from './i18n.ts';
import { useState } from 'react';
import { Dialog, useLocalState } from './ui.tsx';
import type { Lane, SegmentContent } from './types.ts';
import { numberText, parseNumberText } from './numberText.ts';
import { DUCK_DEFAULTS, DUCK_LIMITS, type DuckSettings } from '../../src/shared/duck.ts';

export interface DuckResult { takes: number; points: number; cleared: number }
export type DuckRun = (listenLaneIds: string[], settings: DuckSettings) => Promise<(SegmentContent & { ducked?: DuckResult }) | null>;

const FIELDS: { key: keyof DuckSettings; name: string; unit: string; hint: string }[] = [
  { key: 'depthDb', name: tr('Reduction'), unit: 'dB', hint: tr('How far this lane is lowered while the others play') },
  { key: 'attackMs', name: tr('Attack'), unit: 'ms', hint: tr('How long it takes to get down, ending where the other sound starts') },
  { key: 'releaseMs', name: tr('Release'), unit: 'ms', hint: tr('How long it takes to come back after the other sound ends') },
  { key: 'mergeMs', name: tr('Bridge gaps'), unit: 'ms', hint: tr('Pauses shorter than this do not let the lane come back up') },
];

export function DuckDialog({ lane, content, sceneId, run, onClose }: { lane: Lane; content: SegmentContent; /** The scene shown in the timeline. */ sceneId: string; run: DuckRun; onClose: () => void }) {
  // The lanes that can be listened to: the other lanes with cues in the scene shown; those with no take playing yet are marked, since ducking only reacts to sound that is there.
  const cues = content.scenes.find((s) => s.id === sceneId)?.cues ?? [];
  const others = content.lanes.filter((l) => l.id !== lane.id && cues.some((c) => c.laneId === l.id));
  const sounds = (l: Lane) => cues.some((c) => c.laneId === l.id && c.clipId && !c.muted);
  const isMusic = (l: Lane) => cues.filter((c) => c.laneId === l.id).every((c) => c.type === 'music');
  const [picked, setPicked] = useState<string[]>(() => others.filter((l) => !isMusic(l) && sounds(l)).map((l) => l.id));
  const [saved, setSaved] = useLocalState<DuckSettings>('duck-settings', DUCK_DEFAULTS);
  const [text, setText] = useState<Record<keyof DuckSettings, string>>(() => ({ depthDb: numberText(saved.depthDb), attackMs: numberText(saved.attackMs), releaseMs: numberText(saved.releaseMs), mergeMs: numberText(saved.mergeMs) }));
  const settings: DuckSettings = { depthDb: parseNumberText(text.depthDb), attackMs: parseNumberText(text.attackMs), releaseMs: parseNumberText(text.releaseMs), mergeMs: parseNumberText(text.mergeMs) };
  const ok = (k: keyof DuckSettings) => settings[k] >= DUCK_LIMITS[k][0] && settings[k] <= DUCK_LIMITS[k][1];
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<DuckResult | null>(null);
  const valid = FIELDS.every((f) => ok(f.key));
  const apply = async () => {
    setBusy(true);
    setSaved(settings);
    const r = await run(picked, settings);
    setBusy(false);
    if (r?.ducked) setDone(r.ducked); else if (r) onClose();
  };
  if (done) {
    return (
      <Dialog title={tr('Automate Compression')} onClose={onClose}>
        <p>{done.takes === 0 ? tr('No take of this lane needed lowering.') : (done.takes === 1 ? tr('{0} take of {1} now give way ({2} envelope points).', done.takes, lane.title, done.points) : tr('{0} takes of {1} now give way ({2} envelope points).', done.takes, lane.title, done.points))}</p>
        {done.cleared > 0 && <p className="muted small">{(done.cleared === 1 ? tr('{0} take has no other sound playing and no envelope now.', done.cleared) : tr('{0} takes have no other sound playing and no envelope now.', done.cleared))}</p>}
        <div className="row end"><button className="primary" autoFocus onClick={onClose}>{tr('Close')}</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title={tr('Automate Compression')} onClose={onClose}>
      <p className="muted small">{tr('{0} gives way while the lanes below play. This replaces the level envelope of its takes.', lane.title)}</p>
      {others.length === 0 ? <p className="muted">{tr('There is no other lane in this scene.')}</p> : (
        <div className="duck-lanes" role="group" aria-label={tr('Lanes to listen to')}>
          {others.map((l) => (
            <label key={l.id} className="duck-lane">
              <input type="checkbox" checked={picked.includes(l.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, l.id] : picked.filter((i) => i !== l.id))} />
              <i style={{ background: l.colour }} />{l.title}{!sounds(l) && <span className="muted small">{' '}{tr('· no audio yet')}</span>}
            </label>
          ))}
        </div>
      )}
      {FIELDS.map((f) => (
        <label key={f.key} className="as-row bal" title={f.hint}>
          <span className="as-name">{f.name}</span>
          <input type="text" autoComplete="off" value={text[f.key]} aria-label={tr('{0} in {1}', f.name, f.unit)} aria-invalid={!ok(f.key)}
            onChange={(e) => setText({ ...text, [f.key]: e.target.value })} />
          <span className="muted small">{f.unit}</span>
        </label>
      ))}
      <div className="row end">
        <button onClick={onClose}>{tr('Cancel')}</button>
        <button className="primary" disabled={!valid || busy || picked.length === 0} onClick={() => void apply()}>{busy ? tr('Working…') : tr('Apply')}</button>
      </div>
    </Dialog>
  );
}

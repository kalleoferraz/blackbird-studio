// Compress lanes to avoid clipping: for a region where the mix reaches the red zone, which lanes are lowered (each in proportion to its signal there).
import { tr } from './i18n.ts';
import { useState } from 'react';
import { Dialog } from './ui.tsx';
import type { Lane } from './types.ts';
import { BIN_MS, toDb, type ClipRegion, type MixAnalysis } from './clip-regions.ts';

const clock = (ms: number) => `${Math.floor(ms / 60000)}:${(ms / 1000 % 60).toFixed(1).padStart(4, '0')}`;
const dbText = (db: number) => (Number.isFinite(db) ? tr('{0} dBFS', db.toFixed(1)) : '−∞');

export function CompressRegionDialog({ region, analysis, lanes, onClose, onApply }: {
  region: ClipRegion; analysis: MixAnalysis; lanes: Lane[]; onClose: () => void; onApply: (laneIds: string[]) => Promise<string | null>;
}) {
  // Each lane with sound in the region: its loudest sample (max) and its average level (RMS over the region), in dBFS.
  const rows = lanes.flatMap((l) => {
    const b = analysis.lanes.get(l.id);
    if (!b) return [];
    let peak = 0, energy = 0, n = 0;
    for (let k = Math.floor(region.startMs / BIN_MS); k * BIN_MS < region.endMs; k++) { peak = Math.max(peak, b.peak[k] ?? 0); energy += b.meanSquare[k] ?? 0; n++; }
    const max = toDb(peak), avg = toDb(Math.sqrt(energy / Math.max(1, n)));
    return max > -50 ? [{ lane: l, max, avg }] : [];
  }).sort((a, b) => b.max - a.max);
  const [picked, setPicked] = useState<string[]>(() => rows.map((r) => r.lane.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apply = async () => {
    setBusy(true); setError(null);
    const e = await onApply(picked);
    setBusy(false);
    if (e) setError(e); else onClose();
  };
  return (
    <Dialog title={tr('Compress lanes to avoid clipping')} onClose={onClose}>
      <p className="muted small">{tr('The mix reaches the red zone (above −1 dBFS) from {0} to {1}. The lanes ticked below are lowered there, each in proportion to its signal (the louder a lane is, the more it gives), until the mix stays under it. The lowering is added to the level automation of their takes.', clock(region.startMs), clock(region.endMs))}</p>
      {rows.length === 0 ? <p className="muted">{tr('No lane has sound in this region.')}</p> : (
        <div className="duck-lanes" role="group" aria-label={tr('Lanes to compress')}>
          {rows.map(({ lane, max, avg }) => (
            <label key={lane.id} className="duck-lane">
              <input type="checkbox" checked={picked.includes(lane.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, lane.id] : picked.filter((i) => i !== lane.id))} />
              <i style={{ background: lane.colour }} />{lane.title}
              <span className="muted small">{' '}{tr('· max {0} · average {1}', dbText(max), dbText(avg))}</span>
            </label>
          ))}
        </div>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
      <div className="row end">
        <button onClick={onClose}>{tr('Cancel')}</button>
        <button className="primary" disabled={busy || picked.length === 0} onClick={() => void apply()}>{busy ? tr('Working…') : tr('Automate Compression')}</button>
      </div>
    </Dialog>
  );
}

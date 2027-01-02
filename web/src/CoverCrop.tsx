import { tr } from './i18n.ts';
import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { api, assetUrl } from './api.ts';
import { Dialog, errorText, Message } from './ui.tsx';
import { CARD_COVER_RATIO, type CoverCrop } from '../../src/shared/cover.ts';

/** Places a picture inside its frame (positioned, overflow hidden) so that the frame shows exactly the cropped part. */
export function cropStyle(c: CoverCrop): CSSProperties {
  return { position: 'absolute', maxWidth: 'none', width: `${100 / c.w}%`, height: `${100 / c.h}%`, left: `${(-c.x / c.w) * 100}%`, top: `${(-c.y / c.h) * 100}%` };
}

// k is the height of a crop per unit of its width, both as fractions of the picture: picture ratio / card ratio.
const widest = (k: number) => Math.min(1, 1 / k);
const between = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
/** What the list shows when nothing was chosen: the largest area, centred. */
function centred(k: number): CoverCrop {
  const w = widest(k), h = w * k;
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}
/** A saved crop fitted to the picture and to the card's proportions. */
function fitted(c: CoverCrop, k: number): CoverCrop {
  const w = between(c.w, 0, widest(k)), h = w * k;
  return { x: between(c.x, 0, 1 - w), y: between(c.y, 0, 1 - h), w, h };
}

const place = (a: CoverCrop): CSSProperties => ({ left: `${a.x * 100}%`, top: `${a.y * 100}%`, width: `${a.w * 100}%`, height: `${a.h * 100}%` });

const CORNERS = ['nw', 'ne', 'sw', 'se'] as const;
type Corner = (typeof CORNERS)[number];

export function CoverCropDialog({ projectId, assetId, crop, onSaved, onClose }: {
  projectId: string; assetId: string; crop: CoverCrop | null; onSaved: () => Promise<void>; onClose: () => void;
}) {
  const [k, setK] = useState<number | null>(null);
  const [area, setArea] = useState<CoverCrop | null>(null);
  const [chosen, setChosen] = useState(crop !== null); // false: save "no crop", the default
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const frame = useRef<HTMLDivElement>(null);
  // The drag in progress: the pointer's start and the area at that moment; corner null moves the area.
  const drag = useRef<{ corner: Corner | null; px: number; py: number; from: CoverCrop } | null>(null);

  const loaded = (img: HTMLImageElement) => {
    const ratio = (img.naturalWidth || img.clientWidth) / (img.naturalHeight || img.clientHeight);
    const next = ratio / CARD_COVER_RATIO;
    setK(next);
    setArea(crop ? fitted(crop, next) : centred(next));
  };
  const point = (e: PointerEvent) => {
    const r = frame.current!.getBoundingClientRect();
    return { px: (e.clientX - r.left) / r.width, py: (e.clientY - r.top) / r.height };
  };
  const start = (e: PointerEvent, corner: Corner | null) => {
    if (!area || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { corner, ...point(e), from: area };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || k === null) return;
    const { px, py } = point(e), c = d.from;
    setChosen(true);
    if (!d.corner) {
      setArea({ ...c, x: between(c.x + px - d.px, 0, 1 - c.w), y: between(c.y + py - d.py, 0, 1 - c.h) });
      return;
    }
    // Resize: the opposite corner stays where it is and the proportions are kept.
    const right = d.corner.endsWith('e'), down = d.corner.startsWith('s');
    const ax = right ? c.x : c.x + c.w, ay = down ? c.y : c.y + c.h;
    // The pointer's offset from the grabbed corner is kept, so the corner does not jump to the pointer.
    const cx = (right ? c.x + c.w : c.x) + px - d.px, cy = (down ? c.y + c.h : c.y) + py - d.py;
    const max = Math.min(right ? 1 - ax : ax, (down ? 1 - ay : ay) / k);
    const wanted = Math.max((right ? cx - ax : ax - cx), (down ? cy - ay : ay - cy) / k);
    const w = between(wanted, Math.min(widest(k) * 0.15, max), max), h = w * k;
    setArea({ x: right ? ax : ax - w, y: down ? ay : ay - h, w, h });
  };
  const end = () => { drag.current = null; };
  const save = async () => {
    if (!area) return;
    setBusy(true);
    // Rounded down, so that rounding never pushes the area past the picture's edge.
    const r = (v: number) => Math.floor(Math.max(0, v) * 1e6) / 1e6;
    try {
      await api('PUT', `/api/projects/${projectId}/cover/crop`, { assetId, crop: chosen ? { x: r(area.x), y: r(area.y), w: r(area.w), h: r(area.h) } : null });
      await onSaved();
      onClose();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };

  return (
    <Dialog title={tr('List view area')} onClose={onClose}>
      <p className="muted small">{tr('Drag the frame to move it, or a corner to resize it. The framed part is shown in the Projects list.')}</p>
      <div className="crop-stage">
        <div className="crop-frame" ref={frame}>
          <img src={assetUrl(assetId, true)} alt={tr('Cover')} draggable={false} onLoad={(e) => loaded(e.currentTarget)} onError={() => setError(tr('The cover could not be loaded.'))} />
          {area && <div className="crop-shade"><div style={place(area)} /></div>}
          {area && <div className="crop-area" style={place(area)}
            onPointerDown={(e) => start(e, null)} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
            {CORNERS.map((c) => <div key={c} className={'crop-handle ' + c} onPointerDown={(e) => start(e, c)} />)}
          </div>}
        </div>
      </div>
      <Message text={error} onClose={() => setError('')} />
      <div className="row end">
        <button className="crop-reset" disabled={k === null || busy} onClick={() => { setArea(centred(k!)); setChosen(false); }}>{tr('Reset')}</button>
        <button onClick={onClose}>{tr('Cancel')}</button>
        <button className="primary" disabled={!area || busy} onClick={() => void save()}>{tr('Save')}</button>
      </div>
    </Dialog>
  );
}

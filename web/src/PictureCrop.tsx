// Chooses the part of an image that becomes the round profile picture. The crop is made here, so only a small square reaches the server.
import { tr } from './i18n.ts';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { uploadFile } from './api.ts';
import type { Me } from './types.ts';
import { Dialog, Message, errorText } from './ui.tsx';

const STAGE = 260, OUT = 384, MAX_ZOOM = 4;
interface View { zoom: number; /** The picture's centre, from the circle's centre, in stage pixels. */ x: number; y: number }

export function PictureCropDialog({ file, onSaved, onClose }: { file: File; onSaved: (me: Me) => void; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unreadable, setUnreadable] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  const drag = useRef<{ px: number; py: number; from: View } | null>(null);
  useEffect(() => { const u = URL.createObjectURL(file); setUrl(u); return () => URL.revokeObjectURL(u); }, [file]);

  /** At zoom 1 the picture's shorter side fills the circle. */
  const fit = size ? STAGE / Math.min(size.w, size.h) : 1;
  /** The circle never shows anything outside the picture. */
  const kept = (v: View): View => {
    if (!size) return v;
    const zoom = Math.min(MAX_ZOOM, Math.max(1, v.zoom)), mx = (size.w * fit * zoom - STAGE) / 2, my = (size.h * fit * zoom - STAGE) / 2;
    return { zoom, x: Math.min(mx, Math.max(-mx, v.x)), y: Math.min(my, Math.max(-my, v.y)) };
  };
  const zoomTo = (zoom: number) => setView((v) => kept({ zoom, x: v.x * (zoom / v.zoom), y: v.y * (zoom / v.zoom) }));
  const start = (e: PointerEvent<HTMLDivElement>) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { px: e.clientX, py: e.clientY, from: view }; };
  const move = (e: PointerEvent) => { const d = drag.current; if (d) setView(kept({ ...d.from, x: d.from.x + e.clientX - d.px, y: d.from.y + e.clientY - d.py })); };
  const end = () => { drag.current = null; };
  const keys = (e: KeyboardEvent) => {
    const by = ({ ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] } as Record<string, [number, number]>)[e.key];
    if (by) { e.preventDefault(); setView((v) => kept({ ...v, x: v.x + by[0], y: v.y + by[1] })); }
  };
  const save = async () => {
    if (!img.current || !size) return;
    setBusy(true); setError('');
    try {
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
      canvas.width = canvas.height = OUT;
      if (!ctx) throw new Error(tr('This browser cannot crop pictures.'));
      const k = OUT / STAGE, w = size.w * fit * view.zoom, h = size.h * fit * view.zoom;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, OUT, OUT); // JPEG has no transparency
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img.current, (STAGE / 2 + view.x - w / 2) * k, (STAGE / 2 + view.y - h / 2) * k, w * k, h * k);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', .9));
      if (!blob) throw new Error(tr('The picture could not be cropped.'));
      onSaved(await uploadFile<Me>('PUT', '/api/me/picture', blob));
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog title={tr('Profile picture')} onClose={onClose}>
      <p className="muted small">{tr('Drag the picture to move it. The circle is what others see.')}</p>
      <div className="face-stage" style={{ width: STAGE, height: STAGE }} tabIndex={0} role="group" aria-label={tr('Move the picture with the arrow keys')}
        onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onKeyDown={keys}>
        {url && <img ref={img} src={url} alt="" draggable={false} style={size ? { width: size.w * fit * view.zoom, height: size.h * fit * view.zoom, transform: `translate(calc(-50% + ${view.x}px), calc(-50% + ${view.y}px))` } : { visibility: 'hidden' }}
          onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={() => setUnreadable(true)} />}
      </div>
      <label>{tr('Zoom')}<input type="range" min={1} max={MAX_ZOOM} step={.01} value={view.zoom} disabled={!size} onChange={(e) => zoomTo(Number(e.target.value))} /></label>
      <Message text={unreadable ? tr('This file could not be read as a picture.') : ''} onClose={onClose} />
      <Message text={error} onClose={() => setError('')} />
      <div className="row end"><button type="button" onClick={onClose}>{tr('Cancel')}</button><button type="button" className="primary" disabled={busy || !size} onClick={() => void save()}>{busy ? tr('Saving…') : tr('Save')}</button></div>
    </Dialog>);
}

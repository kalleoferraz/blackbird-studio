// After a recording: the text, the waveform of the take, and handles to cut some of the beginning or the end. Where
// AI may be used, "Remove background noise" fetches a cleaned copy (ElevenLabs voice isolator); both are then shown to
// listen to and compare, and the one chosen is saved, cut the same way.
import { tr } from './i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { Dialog, errorText } from './ui.tsx';
import { encodeWav, type Take } from './recorder.ts';

/** The part to keep, and the version chosen (the original when absent). */
export interface Kept { fromMs: number; toMs: number; take?: Take }
export interface TrimRequest {
  take: Take; text: string; resolve: (keep: Kept | null) => void;
  /** Sends the recording to have its background noise removed; absent where that is not offered. */
  isolate?: (wav: Blob) => Promise<ArrayBuffer>;
}

type Version = 'original' | 'clean';
const MIN_KEEP_MS = 300;
const H = 120;
const MINI_H = 44;
const sec = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

/** One peak per pixel column. */
function peaksOf(take: Take, w: number): Float32Array {
  const v = new Float32Array(w), n = take.samples.length;
  for (let x = 0; x < w; x++) {
    const a = Math.floor((x / w) * n), b = Math.max(a + 1, Math.floor(((x + 1) / w) * n));
    let m = 0;
    for (let i = a; i < b; i += Math.max(1, (b - a) >> 6)) m = Math.max(m, Math.abs(take.samples[i]!));
    v[x] = m;
  }
  return v;
}

/** The waveform with the kept part in yellow; `top` is the scale, shared so the two versions compare fairly. */
function drawWave(cv: HTMLCanvasElement, v: Float32Array, w: number, h: number, total: number, from: number, to: number, playMs: number | null, top: number) {
  const dpr = window.devicePixelRatio || 1;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d')!;
  g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
  const ax = (from / total) * w, bx = (to / total) * w;
  for (let x = 0; x < w; x++) {
    g.fillStyle = x >= ax && x < bx ? '#F6CF3D' : '#6b605b';
    const bar = Math.max(1, Math.min(1, v[x]! / top) * (h - 6));
    g.fillRect(x, (h - bar) / 2, 1, bar);
  }
  if (playMs !== null) { g.fillStyle = '#EDE4DC'; g.fillRect((playMs / total) * w, 0, 1.5, h); }
}

/** The cleaned audio, decoded to a mono take at the recording's rate. */
async function decodeTake(buf: ArrayBuffer, like: Take): Promise<Take> {
  const a = await new OfflineAudioContext(1, 1, like.rate).decodeAudioData(buf);
  const n = a.length, out = new Float32Array(n);
  for (let c = 0; c < a.numberOfChannels; c++) { const d = a.getChannelData(c); for (let i = 0; i < n; i++) out[i]! += d[i]! / a.numberOfChannels; }
  return { samples: out, rate: like.rate, device: like.device, durationMs: Math.round((n / like.rate) * 1000) };
}

export function TrimDialog({ req, onDone }: { req: TrimRequest; onDone: (keep: Kept | null) => void }) {
  const original = req.take;
  const [clean, setClean] = useState<Take | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [cleanError, setCleanError] = useState('');
  const [use, setUse] = useState<Version>('original');
  const take = use === 'clean' && clean ? clean : original;
  const total = take.durationMs;
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(original.durationMs);
  const [playing, setPlaying] = useState<{ v: Version; ms: number } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const minis = useRef<Record<Version, HTMLCanvasElement | null>>({ original: null, clean: null });
  const [w, setW] = useState(600);
  const audio = useRef<{ ctx: AudioContext; src: AudioBufferSourceNode; t0: number; from: number; v: Version } | null>(null);
  const raf = useRef(0);

  useEffect(() => {
    const el = host.current!;
    const ro = new ResizeObserver(() => setW(Math.max(100, el.clientWidth)));
    ro.observe(el); setW(Math.max(100, el.clientWidth));
    return () => ro.disconnect();
  }, []);

  // Peaks per version, computed once per width.
  const peaks = useRef<{ w: number; original: Float32Array; clean: Float32Array | null; cleanOf: Take | null } | null>(null);
  if (peaks.current?.w !== w || peaks.current.cleanOf !== clean) {
    peaks.current = { w, original: peaks.current?.w === w ? peaks.current.original : peaksOf(original, w), clean: clean ? peaksOf(clean, w) : null, cleanOf: clean };
  }
  const p = peaks.current;
  // Both versions on one scale (the louder one's), so the quieter noise floor shows.
  const top = Math.max(0.05, ...p.original, ...(p.clean ?? []));

  useEffect(() => {
    const v = use === 'clean' && p.clean ? p.clean : p.original;
    drawWave(canvas.current!, v, w, H, total, from, to, playing && playing.v === use ? playing.ms : null, top);
    for (const k of ['original', 'clean'] as const) {
      const cv = minis.current[k], pv = k === 'clean' ? p.clean : p.original, t = k === 'clean' ? clean : original;
      if (cv && pv && t) drawWave(cv, pv, w, MINI_H, t.durationMs, Math.min(from, t.durationMs), Math.min(to, t.durationMs), playing?.v === k ? playing.ms : null, top);
    }
  }, [w, from, to, playing, total, use, clean, top]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = () => {
    cancelAnimationFrame(raf.current);
    const a = audio.current; audio.current = null;
    if (a) { try { a.src.stop(); } catch { /* already ended */ } void a.ctx.close().catch(() => undefined); }
    setPlaying(null);
  };
  useEffect(() => stop, []);
  /** Plays the kept part of a version. */
  const preview = (v: Version) => {
    stop();
    const t = v === 'clean' && clean ? clean : original;
    const a0 = Math.min(from, t.durationMs - MIN_KEEP_MS), a1 = Math.min(to, t.durationMs);
    const ctx = new AudioContext(), buf = ctx.createBuffer(1, t.samples.length, t.rate);
    buf.copyToChannel(t.samples as Float32Array<ArrayBuffer>, 0);
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination);
    src.start(0, Math.max(0, a0) / 1000, (a1 - Math.max(0, a0)) / 1000);
    const a = { ctx, src, t0: ctx.currentTime, from: Math.max(0, a0), v }; audio.current = a;
    src.onended = () => { if (audio.current === a) stop(); };
    const loop = () => { if (audio.current !== a) return; setPlaying({ v, ms: a.from + (ctx.currentTime - a.t0) * 1000 }); raf.current = requestAnimationFrame(loop); };
    loop();
  };

  /** The other version is chosen: the cut stays where it is, within the version's length. */
  const choose = (v: Version) => {
    if (v === use) return;
    stop();
    const t = v === 'clean' && clean ? clean : original;
    const wasWhole = to >= total;
    setUse(v);
    const nextTo = wasWhole ? t.durationMs : Math.min(to, t.durationMs);
    setTo(nextTo);
    setFrom((f) => Math.max(0, Math.min(f, nextTo - MIN_KEEP_MS)));
  };

  const removeNoise = async () => {
    if (!req.isolate) return;
    stop(); setCleaning(true); setCleanError('');
    try {
      const t = await decodeTake(await req.isolate(encodeWav(original, 0, original.durationMs)), original);
      if (t.durationMs < MIN_KEEP_MS) throw new Error(tr('The cleaned audio came back empty.'));
      setClean(t);
      setUse('clean');
      const nextTo = to >= original.durationMs ? t.durationMs : Math.min(to, t.durationMs);
      setTo(nextTo);
      setFrom((f) => Math.max(0, Math.min(f, nextTo - MIN_KEEP_MS)));
    } catch (e) { setCleanError(tr('Background noise could not be removed: {0}', errorText(e))); }
    setCleaning(false);
  };

  const drag = (which: 'from' | 'to') => (e: React.PointerEvent) => {
    e.preventDefault();
    const rect = host.current!.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const ms = Math.round(Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width)) * total);
      if (which === 'from') setFrom((f) => Math.min(ms, to - MIN_KEEP_MS) < 0 ? f : Math.min(ms, to - MIN_KEEP_MS));
      else setTo((t) => Math.max(ms, from + MIN_KEEP_MS) > total ? t : Math.max(ms, from + MIN_KEEP_MS));
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  const finish = (keep: Kept | null) => { stop(); onDone(keep); };
  const row = (v: Version, label: string) => (
    <div className={'nr-row' + (use === v ? ' on' : '')}>
      <label><input type="radio" name="nr-version" checked={use === v} onChange={() => choose(v)} /> {label}</label>
      <canvas ref={(el) => { minis.current[v] = el; }} style={{ width: '100%', height: MINI_H }} onClick={() => choose(v)} />
      <button type="button" onClick={() => (playing?.v === v ? stop() : preview(v))}>{playing?.v === v ? tr('■ Stop') : tr('▶ Play')}</button>
    </div>);
  return (
    <Dialog title={tr('Review the take')} wide onClose={() => finish(null)}>
      {req.text.trim() && <p className="trim-text">{req.text}</p>}
      <div className="trim-wave" ref={host} data-testid="trim-wave">
        <canvas ref={canvas} style={{ width: '100%', height: H }} />
        <div className="trim-handle" data-testid="trim-from" style={{ left: `${(from / total) * 100}%` }} onPointerDown={drag('from')} />
        <div className="trim-handle" data-testid="trim-to" style={{ left: `${(to / total) * 100}%` }} onPointerDown={drag('to')} />
      </div>
      <div className="pk-line">
        <span>{tr('From')}</span><span className="num">{sec(from)}</span>
        <span>{tr('to')}</span><span className="num">{sec(to)}</span>
        <span>{tr('length')}</span><span className="num">{sec(to - from)}</span>
        <span className="grow" />
        <button onClick={() => { setFrom(0); setTo(total); }} disabled={from === 0 && to === total}>{tr('Reset')}</button>
        <button onClick={playing ? stop : () => preview(use)}>{playing ? tr('■ Stop') : tr('▶ Play')}</button>
      </div>
      {req.isolate && !clean && (
        <div className="nr-start">
          <button type="button" disabled={cleaning} onClick={() => void removeNoise()}>{tr('Remove background noise')}</button>
          {cleaning && <div className="cue-progress grow"><span className="muted small">{tr('Removing background noise…')}</span><div className="upload-bar busy" role="progressbar" aria-label={tr('Removing background noise')}><div /></div></div>}
          {!cleaning && <span className="muted small">{tr('ElevenLabs cleans a copy; you then choose which one to keep.')}</span>}
        </div>)}
      {cleanError && <p className="error small">{cleanError}</p>}
      {clean && (
        <div className="nr-compare" role="radiogroup" aria-label={tr('Version to keep')}>
          {row('original', tr('Original'))}
          {row('clean', tr('Noise removed'))}
        </div>)}
      <div className="row end pk-btns">
        <span className="muted small grow">{tr('Drag the handles to cut the beginning or the end. Only the yellow part is kept{0}.', clean ? tr(', from the {0} version', use === 'clean' ? tr('noise-removed') : tr('original')) : '')}</span>
        <button onClick={() => finish(null)}>{tr('Discard take')}</button>
        <button className="primary" disabled={cleaning} onClick={() => finish({ fromMs: from, toMs: to, ...(use === 'clean' && clean ? { take: clean } : {}) })}>{tr('Save take')}</button>
      </div>
    </Dialog>
  );
}

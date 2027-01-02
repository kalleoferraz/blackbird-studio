import { tr, trx } from './i18n.ts';
import { Spinner } from './Spinner.tsx';
import { createContext, useContext, useEffect, useRef, useState, type MouseEvent as RMouseEvent } from 'react';
import { api, assetUrl } from './api.ts';
import { loadPeaks } from './peaks.ts';
import { takePlayer, useTakeState, type TakeSound } from './takePlayer.ts';
import type { Clip } from './types.ts';
import { formatDurationLong, formatTakeTime } from './format.ts';
import { errorText, Message } from './ui.tsx';

/** Shows a file in the Library (provided by the script view, used by a take's info in the audio menus). */
export const ShowFileContext = createContext<(file: FileRef) => void>(() => undefined);

export const takeLabel = (origin: Clip['origin']) => (origin === 'human-recorded' ? tr('Recorded') : origin === 'uploaded' ? tr('Assigned') : tr('Generated'));

export interface FileRef { assetId: string; path: string }
interface Info {
  origin: Clip['origin']; createdAt: string; file: FileRef;
  /** The name of who added the take; null when not known. */
  by: string | null;
  capture: { device: string; sampleRate: number | null } | null;
  generation: { kind: 'speech' | 'sfx' | 'music' | 'voice_change'; textSent: string | null; direction: string | null; source: FileRef | null } | null;
}

/** The piece of the file a take plays. */
export const takeSound = (k: Clip): TakeSound => ({ id: k.id, url: assetUrl(k.assetId, k.light), fromMs: k.offsetMs, toMs: k.offsetMs + k.lengthMs * (k.speed || 1) });

/**
 * The mini player at the top of a take's info (2026-12-02): the take's waveform, compressed to the panel's width, with the
 * part played in yolk; a click on it moves the head there. The play button at the left turns yolk once played and stays
 * so until another take is played.
 */
function TakePlayer({ clip }: { clip: Clip }) {
  const sound = takeSound(clip);
  const state = useTakeState(clip.id);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<{ step: number; data: Uint8Array } | null>(null);
  const [, tick] = useState(0);
  useEffect(() => { let live = true; void loadPeaks(clip.assetId).then((p) => { if (live) setPeaks(p); }); return () => { live = false; }; }, [clip.assetId]);
  // While playing, the drawing follows the head every frame.
  useEffect(() => {
    if (state !== 'playing') return;
    let raf = 0;
    const loop = () => { tick((n) => n + 1); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [state]);
  // Closing the panel (the menu, or the pointer leaving the take) stops the take.
  useEffect(() => () => takePlayer.stop(clip.id), [clip.id]);
  const head = takePlayer.at(clip.id);
  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const w = cv.clientWidth, h = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const css = getComputedStyle(cv);
    const bars = Math.max(1, Math.floor(w / 3));
    for (let i = 0; i < bars; i++) {
      let v = 0.15;
      if (peaks?.data.length) {
        const a = Math.floor((sound.fromMs + (i / bars) * (sound.toMs - sound.fromMs)) / peaks.step);
        const b = Math.max(a + 1, Math.floor((sound.fromMs + ((i + 1) / bars) * (sound.toMs - sound.fromMs)) / peaks.step));
        let m = 0;
        for (let j = a; j < b && j < peaks.data.length; j++) m = Math.max(m, peaks.data[j]!);
        v = Math.max(0.06, m / 255);
      }
      const bh = Math.max(2, v * (h - 2));
      g.fillStyle = state !== 'off' && i / bars < head ? css.getPropertyValue('--primary') || '#EF9B0B' : css.getPropertyValue('--muted') || '#888';
      g.fillRect(i * 3, (h - bh) / 2, 2, bh);
    }
  });
  const seek = (e: RMouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    takePlayer.seek(sound, Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
  };
  return (
    <div className="take-player">
      <button type="button" className={'take-play' + (state !== 'off' ? ' on' : '')} aria-label={state === 'playing' ? tr('Pause') : tr('Play this take')}
        title={state === 'playing' ? tr('Pause') : tr('Play this take')} onClick={() => takePlayer.toggle(sound)}>
        <svg viewBox="0 0 16 16" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6.6" />
          {state === 'playing' ? <path d="M6.4 5.6v4.8M9.6 5.6v4.8" strokeLinecap="round" /> : <path d="M6.6 5.3v5.4L10.8 8z" fill="currentColor" />}
        </svg></button>
      <canvas ref={canvas} className="take-wave" onClick={seek} aria-label={tr('Waveform: click to move the head')} />
    </div>);
}

/**
 * What is known about a take, shown beside it in the audio menu, under a mini player; "Use take" chooses it and "Remove
 * take" removes it from the cue (asking about the file). `onDone` closes the menu.
 */
export function TakeInfo({ clip, chosen, onUse, onRemove, onDone }: { clip: Clip; chosen: boolean; onUse: () => void; onRemove: () => void; onDone: () => void }) {
  const clipId = clip.id, lengthMs = clip.lengthMs;
  const showFile = useContext(ShowFileContext);
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api<Info>('GET', `/api/clips/${clipId}/info`).then((r) => live && setInfo(r)).catch((e) => live && setError(errorText(e)));
    return () => { live = false; };
  }, [clipId]);
  const link = (f: FileRef) => <button type="button" className="link-btn take-file" title={tr('Show in the Library')} onClick={() => { onDone(); showFile(f); }}>{f.path.slice(f.path.lastIndexOf('/') + 1)}</button>;
  const origin = (i: Info) => {
    if (i.origin === 'uploaded') return <>{tr('Chosen from the library')}</>;
    if (i.origin === 'human-recorded') {
      const rate = i.capture?.sampleRate;
      return <>{i.capture ? tr('Microphone: {0}{1}', i.capture.device, rate ? ` ${tr('· {0} kHz', rate / 1000)}` : '') : tr('Microphone not recorded')}</>;
    }
    const g = i.generation;
    if (!g) return <>{tr('No generation details')}</>;
    if (g.kind === 'voice_change') return g.source ? <>{trx('Voice over of {0}', link(g.source))}</> : <>{tr('Voice over; the original file is no longer in the library')}</>;
    return <>{g.kind === 'speech' ? tr('Generated from the text') : tr('Generated from the prompt')}{g.textSent && <blockquote className="take-text">{g.textSent}</blockquote>}</>;
  };
  return (
    <div role="group" aria-label={tr('Take info')}>
      <TakePlayer clip={clip} />
      <div className="menu-label">{tr('Take info')}</div>
      {error ? <Message text={error} onClose={onDone} /> : !info ? <Spinner size="small" /> : (
        <dl className="facts take-facts">
          <dt>{tr('Take')}</dt><dd>{takeLabel(info.origin)} {formatTakeTime(info.createdAt)}</dd>
          {info.by && <><dt>{info.origin === 'human-recorded' ? tr('Recorded by') : info.origin === 'uploaded' ? tr('Assigned by') : tr('Generated by')}</dt><dd>{info.by}</dd></>}
          <dt>{tr('Duration')}</dt><dd>{formatDurationLong(lengthMs)}</dd>
          <dt>{tr('File')}</dt><dd>{link(info.file)}</dd>
          <dt>{tr('Origin')}</dt><dd>{origin(info)}</dd>
          {info.generation?.direction && <><dt>{tr('Custom prompt')}</dt><dd className="take-prompt">{info.generation.direction}</dd></>}
        </dl>)}
      <div className="row end take-acts">
        <button type="button" className="take-remove" onClick={() => { onDone(); onRemove(); }}>{tr('Remove take')}</button>
        <button type="button" className="take-use" disabled={chosen} title={chosen ? tr('The cue plays this take') : undefined} onClick={() => { onDone(); onUse(); }}>{tr('Use take')}</button>
      </div>
    </div>
  );
}

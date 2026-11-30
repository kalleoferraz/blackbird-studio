import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api.ts';
import type { Clip } from './types.ts';
import { formatDurationLong, formatTakeTime } from './format.ts';
import { errorText, Message } from './ui.tsx';

/** Shows a file in the Library (provided by the script view, used by a take's info in the audio menus). */
export const ShowFileContext = createContext<(file: FileRef) => void>(() => undefined);

export const takeLabel = (origin: Clip['origin']) => (origin === 'human-recorded' ? 'Recorded' : origin === 'uploaded' ? 'Uploaded' : 'Generated');

export interface FileRef { assetId: string; path: string }
interface Info {
  origin: Clip['origin']; createdAt: string; file: FileRef;
  capture: { device: string; sampleRate: number | null } | null;
  generation: { kind: 'speech' | 'sfx' | 'music' | 'voice_change'; textSent: string | null; direction: string | null; source: FileRef | null } | null;
}

/** What is known about a take, shown beside it in the audio menu. `onDone` closes the menu. */
export function TakeInfo({ clipId, lengthMs, onDone }: { clipId: string; lengthMs: number; onDone: () => void }) {
  const showFile = useContext(ShowFileContext);
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api<Info>('GET', `/api/clips/${clipId}/info`).then((r) => live && setInfo(r)).catch((e) => live && setError(errorText(e)));
    return () => { live = false; };
  }, [clipId]);
  const link = (f: FileRef) => <button type="button" className="link-btn take-file" title="Show in the Library" onClick={() => { onDone(); showFile(f); }}>{f.path.slice(f.path.lastIndexOf('/') + 1)}</button>;
  const origin = (i: Info) => {
    if (i.origin === 'uploaded') return <>Chosen from the library</>;
    if (i.origin === 'human-recorded') {
      const rate = i.capture?.sampleRate;
      return <>{i.capture ? `Microphone: ${i.capture.device}${rate ? ` · ${rate / 1000} kHz` : ''}` : 'Microphone not recorded'}</>;
    }
    const g = i.generation;
    if (!g) return <>No generation details</>;
    if (g.kind === 'voice_change') return g.source ? <>Voice over of {link(g.source)}</> : <>Voice over; the original file is no longer in the library</>;
    return <>{g.kind === 'speech' ? 'Generated from the text' : 'Generated from the prompt'}{g.textSent && <blockquote className="take-text">{g.textSent}</blockquote>}</>;
  };
  return (
    <div role="group" aria-label="Take info">
      <div className="menu-label">Take info</div>
      {error ? <Message text={error} onClose={onDone} /> : !info ? <p className="muted">Loading…</p> : (
        <dl className="facts take-facts">
          <dt>Take</dt><dd>{takeLabel(info.origin)} {formatTakeTime(info.createdAt)}</dd>
          <dt>Duration</dt><dd>{formatDurationLong(lengthMs)}</dd>
          <dt>File</dt><dd>{link(info.file)}</dd>
          <dt>Origin</dt><dd>{origin(info)}</dd>
          {info.generation?.direction && <><dt>Custom prompt</dt><dd className="take-prompt">{info.generation.direction}</dd></>}
        </dl>)}
    </div>
  );
}

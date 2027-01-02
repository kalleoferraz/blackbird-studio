// The record bar: records straight away, can be paused, listened to and recorded over from a mark. "Record cue" makes a new
// speech cue without a character from the take and has its words written into the cue; a take for an existing cue is only
// added to it. Recording from the timeline runs the playhead along. Every recording ends with the review dialog, to trim
// the take (2026-12-02; before, only one started from the timeline).
import { tr } from './i18n.ts';
import { holdUpdates } from './updates.ts';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { api, uploadFile } from './api.ts';
import { MicRecorder, encodeWav, type Take } from './recorder.ts';
import type { SegmentContent } from './types.ts';
import { formatClock } from './format.ts';
import { errorText, Message, useLocalState } from './ui.tsx';
import { LiveWave } from './LiveWave.tsx';
import { Icon, ICONS } from './NavBar.tsx';
import { useVoiceStatus } from './voiceStatus.ts';
import { TrimDialog, type Kept, type TrimRequest } from './TrimDialog.tsx';
import type { Perms } from './permissions.tsx';

const MIN_TAKE_MS = 300;
const MAX_BYTES = 99 * 1024 * 1024; // the server takes 100 MiB; a mono 24-bit WAV has 3 bytes per sample

export const MicIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
  </svg>
);

export interface Capture {
  /** Opens the recorder for a new cue after `afterCueId` (null: first in the scene). */
  record: (sceneId: string, afterCueId: string | null) => void;
  transcribe: (cueId: string) => void;
  /** The cues whose words are being fetched. */
  transcribing: ReadonlySet<string>;
}
export const CaptureContext = createContext<Capture | null>(null);
export const useCapture = () => useContext(CaptureContext);

/** The playhead beside a take recorded from the timeline; times are into the take. */
export interface Sync {
  /** Plays on from there. */
  run: (ms: number) => void;
  /** Stops where it is. */
  hold: () => void;
  seek: (ms: number) => void;
  end: () => void;
}
/** A take for an existing cue; `timeline` when it was started there. */
export interface TakeTarget { cueId: string; text?: string; timeline?: { text: string; sync: Sync } }
type Target = { sceneId: string; afterCueId: string | null } | TakeTarget;
/** The part of a take to keep, and the version chosen in the review (the recording itself when absent). */
type Keep = Kept;

export function useCaptureController(o: { prepare: () => boolean; onContent: (c: SegmentContent) => void; onError: (m: string) => void;
  /** The member's permissions: the controller lives above the view's permissions provider, so they are passed in. */
  perms: Perms }) {
  const latest = useRef(o); latest.current = o;
  const voice = useVoiceStatus();
  const perms = o.perms;
  const voiceRef = useRef(voice); voiceRef.current = voice;
  // Whether a saved take is sent to ElevenLabs for its words; remembered in this browser.
  const [wanted, setWanted] = useLocalState('rs.recordTranscribe', true);
  const [target, setTarget] = useState<Target | null>(null);
  const [transcribing, setTranscribing] = useState<ReadonlySet<string>>(new Set());

  const transcribe = useCallback((cueId: string) => {
    const mark = (on: boolean) => setTranscribing((was) => { const next = new Set(was); if (on) next.add(cueId); else next.delete(cueId); return next; });
    mark(true);
    api<SegmentContent>('POST', `/api/cues/${cueId}/transcribe`, {})
      .then((c) => { latest.current.onContent(c); if ((c as { renamedTakes?: number }).renamedTakes) window.dispatchEvent(new Event('library-changed')); })
      .catch((e) => latest.current.onError(tr('The recording is saved, but it could not be transcribed: {0}', errorText(e))))
      .finally(() => mark(false));
  }, []);
  const record = useCallback((sceneId: string, afterCueId: string | null) => {
    if (latest.current.prepare()) setTarget({ sceneId, afterCueId });
  }, []);
  const recordTake = useCallback((t: TakeTarget) => setTarget(t), []);
  const context = useMemo<Capture>(() => ({ record, transcribe, transcribing }), [record, transcribe, transcribing]);

  const into = target && 'cueId' in target ? target : null;
  const panel = {
    transcription: into ? undefined : { wanted, available: voice?.enabled !== false, onChange: setWanted },
    sync: into?.timeline?.sync,
    review: {
      text: into ? into.timeline?.text ?? into.text ?? '' : '',
      // "Remove background noise" in the review: for those who may use AI, with an ElevenLabs key.
      isolate: target && voice?.enabled && perms.can('ai.generate') ? async (wav: Blob) => {
        const q = 'cueId' in target ? `cueId=${target.cueId}` : `sceneId=${target.sceneId}`;
        const res = await fetch(`/api/audio-isolation?${q}`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/octet-stream' }, body: wav });
        if (!res.ok) { const b = await res.json().catch(() => null) as { message?: string } | null; throw new Error(b?.message ?? tr('Error {0}', res.status)); }
        return res.arrayBuffer();
      } : undefined,
    },
    onClose: () => setTarget(null),
    save: async (take: Take, keep: Keep) => {
      if (!target) return;
      const wav = encodeWav(take, keep.fromMs, keep.toMs);
      const mic = `device=${encodeURIComponent(take.device ?? '')}&rate=${take.rate}`;
      if ('cueId' in target) {
        latest.current.onContent(await uploadFile<SegmentContent>('POST', `/api/cues/${target.cueId}/recording?${mic}`, wav));
        window.dispatchEvent(new Event('library-changed'));
        return;
      }
      const next = await uploadFile<SegmentContent & { cueId: string }>('POST', `/api/scenes/${target.sceneId}/record-cue?afterCueId=${target.afterCueId ?? ''}&${mic}`, wav);
      latest.current.onContent(next);
      window.dispatchEvent(new Event('library-changed'));
      // Switched off, or without an ElevenLabs key, the take is simply kept; "Transcribe audio" in the cue's audio menu can run later.
      if (wanted && voiceRef.current?.enabled) transcribe(next.cueId);
    },
  };
  return { context, target, panel, recordTake };
}

const STROKE = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const CROSS = <path {...STROKE} d="M6.5 6.5l11 11M17.5 6.5l-11 11" />;
const CHECK = <path {...STROKE} d="M5 12.5l4.5 4.5L19 7.5" />;
// "CC", the captions sign.
const CC = <g {...STROKE} strokeWidth={1.8}><rect x="2.5" y="5" width="19" height="14" rx="3" /><path d="M10.3 10.1a2.6 2.6 0 1 0 0 3.8M17.3 10.1a2.6 2.6 0 1 0 0 3.8" /></g>;

/** Where the player bar is, and how big. Nothing when there is none, or only its fold handle: the bar then sizes itself. */
function playerPlace(): CSSProperties {
  const r = document.querySelector('.navbar:not(.record-bar)')?.getBoundingClientRect();
  return r && r.height >= 60 ? { position: 'fixed', left: r.left, top: r.top, width: r.width, height: r.height } : {};
}

export const CcIcon = () => <Icon>{CC}</Icon>;

type Phase = 'opening' | 'recording' | 'paused' | 'saving' | 'unsaved';

export function RecordCuePanel({ onClose, save, transcription, sync, review }: {
  onClose: () => void; save: (take: Take, keep: Keep) => Promise<void>;
  /** The "CC" switch; absent for a take of an existing cue. */
  transcription?: { wanted: boolean; available: boolean; onChange: (on: boolean) => void };
  sync?: Sync;
  /** Shows the take for trimming before it is saved, with the cue's text. */
  review?: { text: string; isolate?: (wav: Blob) => Promise<ArrayBuffer> };
}) {
  const mic = useRef<MicRecorder | null>(null);
  const take = useRef<Take | null>(null);
  useEffect(() => holdUpdates(), []);
  const [phase, setPhase] = useState<Phase>('opening');
  const [ms, setMs] = useState(0);
  const [message, setMessage] = useState('');
  // While paused: the bar from which resuming records over the take, and whether it is being listened to from there.
  const [mark, setMark] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [trim, setTrim] = useState<TrimRequest | null>(null);
  const along = useRef(sync); along.current = sync;

  // The microphone opens and records at once; it is released however the panel goes away.
  useEffect(() => {
    let gone = false;
    MicRecorder.open().then((m) => {
      if (gone) { m.close(); return; }
      mic.current = m; m.start(); setPhase('recording'); along.current?.run(0);
    }).catch((e) => { if (!gone) setMessage(tr('The microphone is not available: {0}', errorText(e))); });
    const leaving = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', leaving);
    return () => { gone = true; mic.current?.close(); along.current?.end(); window.removeEventListener('beforeunload', leaving); };
  }, []);

  useEffect(() => {
    if (phase !== 'recording') return;
    const t = setInterval(() => {
      const m = mic.current;
      if (!m) return;
      setMs(m.keptMs);
      if ((m.keptMs / 1000) * m.sampleRate * 3 >= MAX_BYTES) { m.pause(); along.current?.hold(); setPhase('paused'); setMessage(tr('This is the longest take the server accepts. Save it and record another.')); }
    }, 200);
    return () => clearInterval(t);
  }, [phase]);

  const pauseResume = () => {
    const m = mic.current;
    if (!m) return;
    if (phase === 'recording') { m.pause(); sync?.hold(); setMs(m.keptMs); setPhase('paused'); return; }
    setMessage('');
    if (mark !== null) { m.cut(mark); setMs(m.keptMs); }
    forget();
    m.resume(); sync?.run(m.keptMs); setPhase('recording');
  };
  // Back to 0:00: while recording the take starts over; while paused the mark goes there, to listen or record over from.
  const restart = () => {
    const m = mic.current;
    if (!m) return;
    setMessage('');
    if (phase === 'recording') { forget(); m.cut(0); setMs(0); sync?.run(0); }
    else { pick(0); sync?.seek(0); }
  };
  const forget = () => { mic.current?.stopPlaying(); setPlaying(false); setMark(null); };
  const pick = (bar: number | null) => { forget(); if (bar !== null) { mic.current?.seek(bar); setMark(bar); } };
  // Listening goes on from where it was paused; once at the end, it starts at the mark again.
  const listen = () => {
    const m = mic.current;
    if (!m || mark === null) return;
    if (playing) { m.stopPlaying(); setPlaying(false); return; }
    setPlaying(m.play(m.head < m.peaks.length ? m.head : mark, () => setPlaying(false)));
  };
  const finish = async () => {
    setPhase('saving'); setMessage(''); forget(); sync?.hold();
    try {
      // Kept until the upload has worked, so a failed save can be tried again.
      take.current ??= await mic.current!.stop();
      if (take.current.durationMs < MIN_TAKE_MS) { take.current = null; setPhase('unsaved'); setMessage(tr('That recording was too short to keep.')); return; }
      const whole = take.current;
      let keep: Keep | null = { fromMs: 0, toMs: whole.durationMs };
      if (review) {
        keep = await new Promise<Keep | null>((resolve) => setTrim({ take: whole, text: review.text, resolve, isolate: review.isolate }));
        setTrim(null);
      }
      if (keep) await save(keep.take ?? whole, keep); // otherwise the take was thrown away in the review
      onClose();
    } catch (e) {
      setPhase('unsaved'); setMessage(tr('The take could not be saved: {0}', errorText(e)));
    }
  };

  const active = phase === 'recording' || phase === 'paused';
  const saveable = active || (phase === 'unsaved' && !!take.current);
  const state = phase === 'opening' ? tr('Waiting for the microphone…') : phase === 'recording' ? tr('Recording') : phase === 'paused' ? tr('Paused') : phase === 'saving' ? tr('Saving…') : tr('Not saved');
  const toggle = phase === 'recording' ? tr('Pause') : mark === null ? tr('Resume') : tr('Record over from the mark');
  // The bar takes the player bar's place and size (measured again when the window changes). The backdrop keeps the script still.
  const [place, setPlace] = useState(playerPlace);
  useEffect(() => {
    const again = () => setPlace(playerPlace());
    window.addEventListener('resize', again);
    return () => window.removeEventListener('resize', again);
  }, []);
  // Keys: Enter saves, Esc discards, Space pauses and resumes, Backspace goes back to 0:00. They act only as those, whatever has the focus; while a
  // message is open the keys are its own.
  const keys = useRef<Record<string, (() => void) | undefined>>({});
  keys.current = message || trim ? {} : {
    Enter: () => { if (saveable) void finish(); },
    Escape: () => { if (phase !== 'saving') onClose(); },
    ' ': () => { if (active) pauseResume(); },
    Backspace: () => { if (active) restart(); },
  };
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      // Ctrl+R starts a recording; pressed again it must not reload the page and lose the take.
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'r') { e.preventDefault(); return; }
      const act = keys.current[e.key];
      if (!act || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      e.preventDefault(); e.stopPropagation(); // no click on a focused button, nothing underneath reacts
      if (!e.repeat) act();
    };
    // Some browsers click a focused button when Space is let go.
    const up = (e: KeyboardEvent) => { if (e.key === ' ' && keys.current[' ']) e.preventDefault(); };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => { window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up, true); };
  }, []);
  const send = !!transcription?.wanted && transcription.available;
  // A phone has no hover, so a tap shows the explanation for a moment too (the count restarts the moment at every tap).
  const [told, setTold] = useState(0);
  useEffect(() => { if (!told) return; const t = setTimeout(() => setTold(0), 2500); return () => clearTimeout(t); }, [told]);
  const toggleText = () => {
    setTold((n) => n + 1);
    if (transcription?.available && phase !== 'saving') transcription.onChange(!transcription.wanted);
  };
  return createPortal(
    <div className="backdrop sheet-backdrop">
      <div className="navbar record-bar" role="dialog" aria-label={transcription ? tr('Record cue') : tr('Record a take')} style={place}>
        <div className={'record-grid' + (transcription ? '' : ' plain')}>
          <div className="record-top">
            {transcription && <div className={'record-cc' + (told ? ' told' : '')}>
              <button type="button" role="switch" aria-checked={send} aria-label={tr('Transcribe the recording')} aria-describedby="record-cc-tip" className={send ? 'on' : ''}
                aria-disabled={!transcription.available || phase === 'saving'} onClick={toggleText} onBlur={() => setTold(0)}><Icon>{CC}</Icon></button>
              <div className="record-tip" id="record-cc-tip" role="tooltip">
                <span className="record-tip-label">
                  <b>{send ? tr('Transcribe speech') : tr('Audio only')}</b>
                  <small>{send ? tr('Sent to ElevenLabs when saved') : transcription.available ? tr('Saved without text, not sent') : tr('No ElevenLabs key: saved without text')}</small>
                </span>
                <span className={'record-check' + (send ? ' on' : '')}><Icon>{send ? CHECK : null}</Icon></span>
              </div>
            </div>}
            <LiveWave peaks={() => mic.current?.peaks ?? []} height={36}
              review={phase === 'paused' ? { mark, playing, head: () => mic.current?.head ?? 0, onPick: pick, onPlay: listen } : undefined} />
          </div>
          <div className="record-state" aria-live="polite">
            <span className={'record-dot' + (phase === 'recording' ? ' on' : '')} />{state}
          </div>
          <div className="nav-ctrls">
            <button type="button" className="side" aria-label={tr('Discard')} title={tr('Discard the recording (Esc)')} disabled={phase === 'saving'} onClick={onClose}><Icon>{CROSS}</Icon></button>
            <button type="button" className="play rec" aria-label={active ? toggle : tr('Record')} title={active ? tr('{0} (Space)', toggle) : state} disabled={!active} onClick={pauseResume}>
              {phase === 'saving' ? <span className="rec-count">…</span> : <Icon>{phase === 'recording' ? ICONS.pause : ICONS.rec}</Icon>}
            </button>
            <button type="button" className="side" aria-label={tr('Save')} title={tr('Save the recording (Enter)')} disabled={!saveable} onClick={() => void finish()}><Icon>{CHECK}</Icon></button>
          </div>
          <div className="record-time">{formatClock(ms)}</div>
        </div>
      </div>
      {trim && <TrimDialog req={trim} onDone={trim.resolve} />}
      <Message text={message} onClose={() => setMessage('')} />
    </div>,
    document.body,
  );
}

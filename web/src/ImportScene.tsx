// "Import scene" in a segment's menu (Bible, decision log 2026-12-31): a new scene from a scene's text export, or from a
// recording whose voices are told apart by ElevenLabs. The author says who speaks; then the scene is added to the segment.
import { tr } from './i18n.ts';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, uploadFile } from './api.ts';
import { asUploadable, needsConversion, tooLarge } from './audioConvert.ts';
import type { Character, ReferenceItem, SegmentContent } from './types.ts';
import { useVoiceStatus } from './voiceStatus.ts';
import { Confirm, Dialog, Message, ProgressBar, errorText, type MenuAction } from './ui.tsx';
import { characterNamed, foldName, parseSceneMarkdown, type TextScene } from '../../src/shared/scene-text.ts';
import { foldKey } from '../../src/shared/documents.ts';
import type { HeardVoice } from '../../src/shared/scene-audio.ts';

type ImportKind = 'audio' | 'text';
/** The segment that gets the scene, and where in it. */
interface Into { id: string; title: string; at: 'start' | 'end' }
/** The two entries of "Import scene" for a segment: the scene goes before its scenes, or after them. */
export type ImportItems = (segment: { id: string; title: string }, at: Into['at']) => MenuAction[];
interface Props { segment: Into; file: File; characters: Character[]; references: ReferenceItem[]; onDone: (c: SegmentContent) => void; onClose: () => void }

/** Opens the file chooser for a scene to import. */
function pickScene(kind: ImportKind, onFile: (f: File) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = kind === 'text' ? '.md,.markdown,.txt,text/markdown,text/plain' : 'audio/*,.wav,.mp3,.flac,.ogg,.oga,.opus,.m4a,.aac,.aif,.aiff,.caf,.webm,.wma,.3gp,.amr';
  input.onchange = () => { const f = input.files?.[0]; if (f) onFile(f); };
  input.click();
}

/** Importing a scene, from a segment's menu in the index or from its title in the script. `dialog` is to be rendered once. */
export function useSceneImport({ characters, references, onDone }: { characters: Character[]; references: ReferenceItem[]; onDone: (segmentId: string, c: SegmentContent) => void }): { items: ImportItems; dialog: ReactNode } {
  const [importing, setImporting] = useState<{ kind: ImportKind; segment: Into; file: File } | null>(null);
  const voice = useVoiceStatus();
  const pick = (kind: ImportKind, segment: Into) => pickScene(kind, (file) => setImporting({ kind, segment, file }));
  const Import = importing?.kind === 'audio' ? ImportAudioDialog : ImportTextDialog;
  return {
    items: ({ id, title }, at) => { const segment = { id, title, at }; return [
      { label: tr('Audio…'), disabled: !voice?.enabled, hint: voice && !voice.enabled ? tr('ElevenLabs is off') : undefined, onClick: () => pick('audio', segment) },
      { label: tr('Text…'), onClick: () => pick('text', segment) },
    ]; },
    dialog: importing && <Import segment={importing.segment} file={importing.file} characters={characters} references={references} onClose={() => setImporting(null)}
      onDone={(c) => { setImporting(null); onDone(importing.segment.id, c); }} />,
  };
}

// ---- who speaks -----------------------------------------------------------------------------------------------------

/** A character's id, a new character's name, or nothing chosen yet. */
type Choice = { characterId: string } | { newName: string } | null;
const NEW = 'new';
const chosen = (c: Choice | undefined): boolean => !!c && ('characterId' in c || !!c.newName.trim());
const castBody = (names: string[], cast: Record<string, Choice>) => names.map((name) => ({ name, ...cast[name] }));

function CharacterChoice({ value, characters, suggest, label, disabled, onChange }: { value: Choice | undefined; characters: Character[]; suggest: string; label: string; disabled: boolean; onChange: (c: Choice) => void }) {
  const narrator = characters.find((c) => c.isNarrator);
  const others = characters.filter((c) => !c.isNarrator).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const isNew = !!value && 'newName' in value;
  return (
    <div className="imp-who">
      <select aria-label={label} className={chosen(value) ? '' : 'todo'} disabled={disabled} value={!value ? '' : 'newName' in value ? NEW : value.characterId}
        onChange={(e) => onChange(e.target.value === NEW ? { newName: suggest } : e.target.value ? { characterId: e.target.value } : null)}>
        <option value="" disabled>{tr('Choose a character')}</option>
        {narrator && <option value={narrator.id}>{narrator.name}</option>}
        {others.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        <option value={NEW}>{tr('New character…')}</option>
      </select>
      {isNew && <input aria-label={tr('Name of the new character')} placeholder={tr('Name')} maxLength={100} disabled={disabled} value={(value as { newName: string }).newName} autoFocus={!suggest} onChange={(e) => onChange({ newName: e.target.value })} />}
    </div>
  );
}

const plural = (n: number, one: string) => tr(`{0} ${one}${n === 1 ? '' : 's'}`, n);
const place = (s: Into) => <p className="muted small">{s.at === 'end' ? <>{tr('A new scene at the end of “{0}”.', s.title)}</> : <>{tr('A new scene at the beginning of “{0}”.', s.title)}</>}</p>;

// ---- text -----------------------------------------------------------------------------------------------------------

function ImportTextDialog({ segment, file, characters, references, onDone, onClose }: Props) {
  const [read, setRead] = useState<{ markdown: string; scene: TextScene } | null>(null);
  const [cast, setCast] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    void file.text().then((markdown) => {
      const keys = new Set(references.map((r) => foldKey(r.refKey)));
      const scene = parseSceneMarkdown(markdown, (k) => keys.has(foldKey(k)));
      if (scene.several) setProblem(tr('This file holds more than one scene. Import the text export of a single scene.'));
      else if (!scene.cues.length) setProblem(tr('No cues were found in this file.'));
      setCast(Object.fromEntries(scene.speakers.map((s) => { const c = characterNamed(s, characters); return [s, c ? { characterId: c.id } : null]; })));
      setRead({ markdown, scene });
    }).catch((e) => setProblem(errorText(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const scene = read?.scene;
  // Those without a pair come first: they are what is left to do.
  const speakers = useMemo(() => {
    const found = (s: string) => !!characterNamed(s, characters);
    return scene ? [...scene.speakers.filter((s) => !found(s)), ...scene.speakers.filter(found)] : [];
  }, [scene]); // eslint-disable-line react-hooks/exhaustive-deps
  const left = speakers.filter((s) => !chosen(cast[s])).length;
  const go = async () => {
    setBusy(true);
    try { onDone(await api<SegmentContent>('POST', `/api/segments/${segment.id}/import-text`, { markdown: read!.markdown, at: segment.at, cast: castBody(speakers, cast) })); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const count = (type: string, lyrics = false) => scene?.cues.filter((c) => c.type === type && c.lyrics === lyrics).length ?? 0;
  const parts = scene ? [[count('speech'), 'speech', 'speeches'], [count('sfx'), tr('sound effect'), tr('sound effects')], [count('music'), tr('music cue'), tr('music cues')], [count('music', true), tr('lyrics cue'), tr('lyrics cues')]]
    .filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(', ') : '';
  return (
    <Dialog title={tr('Import scene from text')} onClose={() => { if (!busy) onClose(); }} wide>
      {place(segment)}
      <p className="imp-file"><b>{scene?.title ?? file.name}</b>{parts && <span className="muted small"> {parts}</span>}</p>
      {problem ? <p className="imp-problem" role="alert">{problem}</p> : speakers.length > 0 && (
        <ul className="imp-list">
          {speakers.map((s) => (
            <li key={s}>
              <div className="imp-voice"><b>{s}</b><span className="muted small">{plural(scene!.cues.filter((c) => c.speaker && foldName(c.speaker) === foldName(s)).length, 'cue')}</span></div>
              <CharacterChoice value={cast[s]} characters={characters} suggest={s} label={tr('Character for {0}', s)} disabled={busy} onChange={(c) => setCast({ ...cast, [s]: c })} />
            </li>))}
        </ul>)}
      {!problem && scene?.cues.some((c) => c.type === 'speech' && !c.speaker) && <p className="muted small">{tr('Text without a name goes to {0}.', characters.find((c) => c.isNarrator)?.name ?? tr('the Narrator'))}</p>}
      <Message text={error} onClose={() => setError('')} />
      <div className="row end">
        {left > 0 && <span className="muted small imp-left" role="status">{(left === 1 ? tr('{0} character to choose', left) : tr('{0} characters to choose', left))}</span>}
        <button type="button" disabled={busy} onClick={onClose}>{tr('Cancel')}</button>
        <button type="button" className="primary" disabled={busy || !scene || !!problem || left > 0} onClick={() => void go()}>{busy ? tr('Importing…') : tr('Import')}</button>
      </div>
    </Dialog>
  );
}

// ---- audio ----------------------------------------------------------------------------------------------------------

interface Heard { id: string; state: 'hearing' | 'ready' | 'failed'; durationMs: number; elapsedMs: number; error: { message: string } | null; voices: HeardVoice[] }

/** ElevenLabs does not say how far it is: a guess from the recording's length that slows down and never reaches the end by itself. */
const guess = (elapsedMs: number, durationMs: number) => 0.95 * (1 - Math.exp(-elapsedMs / (4000 + durationMs * 0.05)));
const SAMPLE_MS = 8000;
const clock = (ms: number) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s} s` : tr('{0} min {1} s', Math.floor(s / 60), s % 60); };
const voiceName = (v: string, i: number) => { const n = /^speaker_(\d+)$/.exec(v); return tr('Voice {0}', n ? Number(n[1]) + 1 : i + 1); };

function ImportAudioDialog({ segment, file, characters, onDone, onClose }: Props) {
  const [sent, setSent] = useState<number | null>(null); // null: being prepared
  const [heard, setHeard] = useState<Heard | null>(null);
  const [progress, setProgress] = useState(0);
  const [cast, setCast] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [error, setError] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const stopAt = useRef(0);
  const [src, setSrc] = useState('');
  const importId = useRef<string | null>(null);
  const gone = useRef(false), started = useRef(false);
  const drop = () => { const id = importId.current; importId.current = null; if (id) void api('DELETE', `/api/scene-imports/${id}`).catch(() => undefined); };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const f = await asUploadable(file, { shrink: true });
        if (gone.current) return;
        setSrc(URL.createObjectURL(f));
        setSent(0);
        const r = await uploadFile<Heard>('POST', `/api/segments/${segment.id}/import-audio?name=${encodeURIComponent(f.name)}`, f, setSent);
        importId.current = r.id;
        if (gone.current) { drop(); return; }
        setHeard(r);
      } catch (e) { if (!gone.current) setProblem(errorText(e)); }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);

  const hearing = heard?.state === 'hearing';
  useEffect(() => {
    if (!hearing || !heard) return;
    const from = Date.now() - heard.elapsedMs;
    const tick = setInterval(() => setProgress(guess(Date.now() - from, heard.durationMs)), 200);
    let on = true, misses = 0, timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try {
        const r = await api<Heard>('GET', `/api/scene-imports/${heard.id}`);
        misses = 0;
        if (!on) return;
        if (r.state === 'failed') setProblem(r.error?.message ?? tr('The recording could not be transcribed.'));
        if (r.state !== 'hearing') { setHeard(r); return; }
      } catch (e) { // a lost connection may come back; anything else is final
        if (!on) return;
        if (++misses > 20 || (e as { status?: number }).status) { setProblem(errorText(e)); return; }
      }
      if (on) timer = setTimeout(() => void ask(), 1500);
    };
    timer = setTimeout(() => void ask(), 1500);
    return () => { on = false; clearTimeout(timer); clearInterval(tick); };
  }, [hearing, heard?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = heard?.state === 'ready';
  const voices = ready ? heard.voices : [];
  const left = voices.filter((v) => !chosen(cast[v.voice])).length;
  const leave = () => { gone.current = true; player.current?.pause(); drop(); onClose(); };
  const play = (v: HeardVoice) => {
    const a = player.current;
    if (!a) return;
    if (playing === v.voice) { a.pause(); setPlaying(null); return; }
    a.currentTime = v.sample.offsetMs / 1000;
    stopAt.current = (v.sample.offsetMs + Math.min(SAMPLE_MS, v.sample.lengthMs)) / 1000;
    setPlaying(v.voice);
    void a.play().catch((e) => { if ((e as Error).name !== 'AbortError') { setPlaying(null); setError(tr('This browser could not play the recording.')); } });
  };
  const go = async () => {
    setBusy(true); player.current?.pause();
    try {
      const c = await api<SegmentContent>('POST', `/api/scene-imports/${heard!.id}/apply`, { at: segment.at, cast: castBody(voices.map((v) => v.voice), cast) });
      importId.current = null;
      onDone(c);
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog title={tr('Import scene from audio')} onClose={() => { if (busy) return; if (ready || hearing) setLeaving(true); else leave(); }} wide>
      {place(segment)}
      <p className="imp-file"><b>{file.name}</b>{heard && <span className="muted small"> {clock(heard.durationMs)}{ready ? `, ${plural(voices.length, 'voice')}` : ''}</span>}</p>
      {src && <audio ref={player} src={src} preload="auto" hidden onPause={() => setPlaying(null)} onTimeUpdate={(e) => { if (e.currentTarget.currentTime >= stopAt.current) e.currentTarget.pause(); }} />}
      {problem ? <p className="imp-problem" role="alert">{problem}</p> : !ready && (
        <div className="imp-bars">
          {sent === null ? <ProgressBar label={needsConversion(file) || tooLarge(file) ? tr('Converting') : tr('Preparing')} value="busy" /> : <ProgressBar label={tr('Uploading')} value={sent} />}
          <ProgressBar label={tr('Transcribing')} value={hearing ? progress : 0} note={hearing ? tr('about {0}%', Math.round(progress * 100)) : sent === 1 ? 'starting' : 'waiting'} />
        </div>)}
      {ready && <>
        <p>{tr('Who is speaking?')}</p>
        <ul className="imp-list">
          {voices.map((v, i) => (
            <li key={v.voice}>
              <button type="button" className={'voice-play' + (playing === v.voice ? ' on' : '')} title={playing === v.voice ? tr('Stop') : tr('Hear this voice')} aria-label={`${playing === v.voice ? tr('Stop') : tr('Hear')} ${voiceName(v.voice, i)}`} onClick={() => play(v)}>
                <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">{playing === v.voice ? <path d="M4 3h3v10H4zM9 3h3v10H9z" /> : <path d="M4 2.5l9 5.5-9 5.5z" />}</svg></button>
              <div className="imp-voice"><span><b>{voiceName(v.voice, i)}</b> <span className="muted small">{plural(v.speeches, 'cue')}, {clock(v.totalMs)}</span></span>
                <span className="muted small imp-words" title={v.sample.text}>“{v.sample.text}”</span></div>
              <CharacterChoice value={cast[v.voice]} characters={characters} suggest="" label={tr('Character for {0}', voiceName(v.voice, i))} disabled={busy} onChange={(c) => setCast({ ...cast, [v.voice]: c })} />
            </li>))}
        </ul>
        <p className="muted small">{tr('If one person was heard as two voices, choose the same character for both.')}</p>
      </>}
      <Message text={error} onClose={() => setError('')} />
      {leaving && <Confirm title={tr('Stop importing')} message={tr('The transcription is discarded. Importing the recording again costs credits again.')} confirmLabel={tr('Discard')} danger onConfirm={leave} onClose={() => setLeaving(false)} />}
      <div className="row end">
        {left > 0 && <span className="muted small imp-left" role="status">{(left === 1 ? tr('{0} voice to choose', left) : tr('{0} voices to choose', left))}</span>}
        <button type="button" disabled={busy} onClick={() => { if (ready || hearing) setLeaving(true); else leave(); }}>{problem ? tr('Close') : tr('Cancel')}</button>
        {!problem && <button type="button" className="primary" disabled={busy || !ready || left > 0} onClick={() => void go()}>{busy ? tr('Importing…') : tr('Import')}</button>}
      </div>
    </Dialog>
  );
}

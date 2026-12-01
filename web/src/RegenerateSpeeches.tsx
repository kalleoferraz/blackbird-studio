// "Regenerate speeches with this voice" (Bible, decision log 2026-11-23): the character's speech cues, chosen with
// checkboxes, are spoken again with the Voice card's current settings; each new take becomes the one its cue plays.
// The browser runs it, a few cues at a time (ElevenLabs allows only so many requests at once per plan).
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from './api.ts';
import { AudioIcon } from './Writing.tsx';
import { LibPlayContext } from './libplayer.ts';
import { takeLabel } from './TakeInfo.tsx';
import { formatTakeTime } from './format.ts';
import { ContentSink } from './contentSink.ts';
import type { Character, Clip, LibFile, SegmentContent, VoiceSettings } from './types.ts';
import { Dialog, MenuButton, errorText, useLocalState, Message, type MenuItem } from './ui.tsx';

interface SpeechCue {
  cueId: string; chapter: { index: string; title: string }; segment: { position: number; title: string }; scene: { position: number; label: string | null };
  text: string; chars: number; takes: number; generatedTakes: number; chosenOrigin: string | null;
  clipId: string | null; clips: TakeRef[];
}
type TakeRef = Pick<Clip, 'id' | 'origin' | 'assetId' | 'createdAt'>;
const isGenerated = (o: string) => o === 'generated' || o === 'voice-converted';
type State = { s: 'queued' } | { s: 'running' } | { s: 'done' } | { s: 'failed'; message: string };

/** Errors that stop the whole run: no credits, a plan limit, the key, voice features off. */
const FATAL = new Set(['voice_quota_exceeded', 'voice_plan', 'voice_key_invalid', 'voice_not_configured', 'no_voice']);

export function RegenerateDialog({ projectId, character, direction, settings, onClose }: {
  projectId: string; character: Character; direction: string | null; settings: VoiceSettings | null; onClose: () => void;
}) {
  const sink = useContext(ContentSink);
  const [cues, setCues] = useState<SpeechCue[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [onlyNew, setOnlyNew] = useState(false);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [played, setPlayed] = useState('');
  const [parallel, setParallel] = useLocalState('rs.regenParallel', 1);
  const playInBar = useContext(LibPlayContext);
  const [context] = useLocalState('rs.genContext', true);
  const [model, setModel] = useState('');
  const [states, setStates] = useState<Record<string, State>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [fatal, setFatal] = useState('');
  const stop = useRef(false);
  // Once a take is played, the player bar comes in front of the backdrop and the dialog shrinks to stay above it.
  useEffect(() => {
    if (!played) return;
    // The bar appears only once the player has the take (after this effect), and can change height: measured as it goes.
    const fit = () => {
      const bar = document.querySelector<HTMLElement>('.navbar');
      document.body.style.setProperty('--rg-bar', `${bar && bar.offsetParent ? bar.getBoundingClientRect().height : 0}px`);
    };
    fit();
    const timer = setInterval(fit, 250);
    document.body.classList.add('rg-playing');
    return () => { clearInterval(timer); document.body.classList.remove('rg-playing'); document.body.style.removeProperty('--rg-bar'); };
  }, [played]);
  useEffect(() => {
    void api<{ cues: SpeechCue[] }>('GET', `/api/characters/${character.id}/speech-cues`).then((r) => { setCues(r.cues); setPicked(new Set(r.cues.map((c) => c.cueId))); }).catch((e) => setError(errorText(e)));
    void api<{ model: string }>('GET', `/api/projects/${projectId}/voices/settings`).then((r) => setModel(r.model)).catch(() => undefined);
  }, [projectId, character.id]);

  const shown = cues ?? [];
  const chapters = useMemo(() => {
    const m = new Map<string, SpeechCue[]>();
    for (const c of shown) { const k = `${c.chapter.index} - ${c.chapter.title}`; (m.get(k) ?? m.set(k, []).get(k)!).push(c); }
    return [...m.entries()];
  }, [cues]);
  const chosen = shown.filter((c) => picked.has(c.cueId));
  const chars = chosen.reduce((s, c) => s + c.chars, 0);
  const credits = Math.ceil(chars * (/turbo|flash/.test(model) ? 0.5 : 1));
  const done = Object.values(states).filter((x) => x.s === 'done').length;
  const failed = Object.values(states).filter((x) => x.s === 'failed').length;
  const total = Object.keys(states).length;
  const setAll = (ids: string[], on: boolean) => setPicked((p) => { const n = new Set(p); for (const id of ids) { if (on) n.add(id); else n.delete(id); } return n; });

  const start = async () => {
    const queue = chosen.map((c) => c.cueId);
    stop.current = false; setFatal(''); setError(''); setRunning(true);
    setStates(Object.fromEntries(queue.map((id) => [id, { s: 'queued' } as State])));
    const set = (id: string, st: State) => setStates((old) => ({ ...old, [id]: st }));
    const worker = async () => {
      for (;;) {
        if (stop.current) return;
        const id = queue.shift();
        if (!id) return;
        set(id, { s: 'running' });
        try {
          const c = await api<SegmentContent>('POST', `/api/cues/${id}/generate/with`, { characterId: character.id, voiceDirection: direction, voiceSettings: settings, context, choose: true });
          sink?.(c);
          const fresh = c.scenes.flatMap((sc) => sc.cues).find((x) => x.id === id);
          if (fresh) setCues((old) => old && old.map((x) => x.cueId !== id ? x : { ...x, clipId: fresh.clipId,
            clips: fresh.clips.map((k) => ({ id: k.id, origin: k.origin, assetId: k.assetId, createdAt: k.createdAt })), takes: fresh.clips.length,
            generatedTakes: fresh.clips.filter((k) => isGenerated(k.origin)).length, chosenOrigin: fresh.clips.find((k) => k.id === fresh.clipId)?.origin ?? null }));
          set(id, { s: 'done' });
        } catch (e) {
          set(id, { s: 'failed', message: errorText(e) });
          if (e instanceof ApiError && FATAL.has(e.code)) { stop.current = true; setFatal(errorText(e)); }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(10, parallel)) }, worker));
    // Cues never reached (stopped) go back to unmarked.
    setStates((old) => Object.fromEntries(Object.entries(old).filter(([, v]) => v.s !== 'queued')));
    setRunning(false);
  };

  const mark = (id: string) => {
    const st = states[id];
    if (!st) return null;
    if (st.s === 'done') return <span className="rg-mark ok" title="New take saved and chosen">✓</span>;
    if (st.s === 'failed') return <span className="rg-mark bad" title={st.message}>✗</span>;
    if (st.s === 'running') return <span className="rg-mark run" title="Generating…">…</span>;
    return <span className="rg-mark wait" title="Waiting">·</span>;
  };
  /** Plays one take in the player bar (only that take: the playhead does not move and nothing follows). */
  const playTake = async (c: SpeechCue, k: TakeRef) => {
    setPlayed(c.cueId);
    try {
      const f = await api<LibFile>('GET', `/api/assets/${k.assetId}`);
      if (playInBar) playInBar(f); else void new Audio(`/api/assets/${k.assetId}/file`).play();
    } catch (e) { setError(errorText(e)); }
  };
  const takesIcon = (c: SpeechCue) => {
    const kind = c.clips.some((k) => isGenerated(k.origin)) ? 'gen' : c.clips.length ? 'rec' : 'none';
    const title = kind === 'gen' ? 'Has a generated take' : kind === 'rec' ? 'Has only recorded or uploaded takes' : 'No audio yet';
    if (!c.clips.length) return <span className={`rg-audio ${kind}`} title={title}><AudioIcon /></span>;
    const items: MenuItem[] = [{ heading: 'Takes' }, ...c.clips.map((k): MenuItem => ({ label: `${takeLabel(k.origin)} ${formatTakeTime(k.createdAt)}`, checked: k.id === c.clipId, onClick: () => void playTake(c, k) }))];
    return <MenuButton className={`rg-audio ${kind}`} items={items} title={`${title} – play a take`}><AudioIcon /></MenuButton>;
  };

  return (
    <Dialog title={`Regenerate speeches with ${character.name}'s voice`} wide onClose={() => { if (!running) onClose(); }}>
      <p className="muted small">Each chosen cue gets a new take with {character.voice?.name ?? 'this voice'} and the settings now in the Voice card (saved or not); the new take becomes the one the cue plays. Earlier takes stay.</p>
      <div className="row rg-tools">
        <label className="vs-check"><input type="checkbox" checked={onlyNew} disabled={running} onChange={(e) => { setOnlyNew(e.target.checked); setAll(shown.filter((c) => c.generatedTakes > 0).map((c) => c.cueId), !e.target.checked); }} /> Only cues without a generated take</label>
        <span className="grow" />
        <button type="button" disabled={running} onClick={() => setAll(shown.map((c) => c.cueId), true)}>All</button>
        <button type="button" disabled={running} onClick={() => setAll(shown.map((c) => c.cueId), false)}>None</button>
      </div>
      {!cues && !error && <p className="muted">Loading…</p>}
      {cues && !shown.length && <p className="muted">{character.name} has no speech cues yet.</p>}
      <ul className="voice-list fill rg-list">
        {chapters.map(([title, list]) => {
          const ids = list.map((c) => c.cueId), on = ids.filter((id) => picked.has(id)).length, open = !folded.has(title);
          const rows = [
            <li key={title} className="rg-chapter">
              <button type="button" className="rg-fold" aria-expanded={open} title={open ? 'Fold' : 'Unfold'}
                onClick={() => setFolded((f) => { const n = new Set(f); if (open) n.add(title); else n.delete(title); return n; })}>{open ? '▾' : '▸'}</button>
              <input type="checkbox" checked={on === ids.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < ids.length; }} disabled={running}
                onChange={(e) => setAll(ids, e.target.checked)} aria-label={`All of ${title}`} />
              <b className="grow">{title}</b><span className="muted small">{on} of {ids.length}</span>
            </li>];
          if (!open) return rows;
          let seg = '', scn = '';
          for (const c of list) {
            const s1 = `${c.segment.position}. ${c.segment.title}`, s2 = `${s1}|${c.scene.position}`;
            if (s1 !== seg) { seg = s1; scn = ''; rows.push(<li key={`g${c.cueId}`} className="rg-seg">{s1}</li>); }
            if (s2 !== scn) { scn = s2; rows.push(<li key={`s${c.cueId}`} className="rg-scene">{c.scene.label ?? `Scene ${c.scene.position}`}</li>); }
            rows.push(
              <li key={c.cueId} className="rg-cue">
                {takesIcon(c)}
                <input type="checkbox" checked={picked.has(c.cueId)} disabled={running} onChange={() => setAll([c.cueId], !picked.has(c.cueId))} aria-label={c.text} />
                <div className={`grow rg-text${played === c.cueId ? ' full' : ''}`}>{c.text || <span className="muted">(no text)</span>}</div>
                {mark(c.cueId)}
              </li>);
          }
          return rows;
        })}
      </ul>
      {total > 0 && <div className="quota rg-progress">
        <div className="quota-head"><span>{running ? 'Generating…' : 'Finished'}</span><span className="muted small">{done} of {total} done{failed ? ` · ${failed} failed` : ''}</span></div>
        <div className="quota-bar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done + failed}><div className="quota-fill" style={{ width: `${((done + failed) / total) * 100}%` }} /></div>
      </div>}
      <Message text={fatal && `Stopped: ${fatal}`} onClose={() => setFatal('')} />
      <Message text={error} onClose={() => { if (cues) setError(''); else onClose(); }} />
      <p className="muted small rg-sum">{chosen.length} cue{chosen.length === 1 ? '' : 's'} · {chars.toLocaleString()} characters · about {credits.toLocaleString()} credits</p>
      <div className="row rg-foot">
        <label className="rg-par" title="How many cues are generated at the same time. ElevenLabs allows 2 on the free plan, 3 Starter, 5 Creator, 10 Pro (other than Flash and Turbo models).">At once
          <select value={parallel} disabled={running} onChange={(e) => setParallel(Number(e.target.value))}>{[1, 2, 3, 5, 10].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        <span className="grow" />
        {running
          ? <button type="button" className="danger" onClick={() => { stop.current = true; }}>Stop</button>
          : <button type="button" onClick={onClose}>Close</button>}
        <button type="button" className="primary" disabled={running || !chosen.length || !character.voice} onClick={() => void start()}>Regenerate selected</button>
      </div>
    </Dialog>);
}

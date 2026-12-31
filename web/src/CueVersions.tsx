// The versions of a cue's text in its menu, removing cues (to be put back, or for good), and putting them back (Bible, decision log 2026-12-26).
import { Spinner } from './Spinner.tsx';
import { useEffect, useRef, useState } from 'react';
import type { CueVersionView, RemovedCueView } from '../../src/server/cue-versions.ts';
import { grouped, wordDiff } from '../../src/shared/wording.ts';
import { CueMark } from './aiThreads.tsx';
import { api } from './api.ts';
import { ago, formatDateTime } from './format.ts';
import { needsOnline, useOnline } from './offline/status.ts';
import { Confirm, Dialog, Message, errorText, useLocalState } from './ui.tsx';

const who = (v: CueVersionView) => (v.assistant ? `${v.assistant}, accepted by ${v.by ?? 'someone who left'}` : v.by ?? 'Before versions were kept');

/** The submenu: the present wording marked, the others with what is different in them; a click goes back to one. */
export function CueVersions({ cueId, onPick }: { cueId: string; onPick: (text: string) => void }) {
  const [list, setList] = useState<CueVersionView[] | null>(null);
  const [error, setError] = useState('');
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => { void api<{ versions: CueVersionView[] }>('GET', `/api/cues/${cueId}/versions`).then((r) => setList(r.versions), (e) => setError(errorText(e))); }, [cueId]);
  if (error) return <div className="cue-versions"><p className="muted small">{error}</p></div>;
  if (!list) return <div className="cue-versions"><Spinner size="small" /></div>;
  if (!list.length) return <div className="cue-versions"><p className="muted small">This cue has no text yet.</p></div>;
  const now = list.find((v) => v.current)?.text ?? '';
  const row = (v: CueVersionView) => {
    return (
      <button key={v.id} type="button" className={'cue-version' + (v.current ? ' now' : '')} aria-current={v.current} title={v.text} onClick={() => { if (!v.current) onPick(v.text); }}>
        <span className="cue-version-text">{v.current ? v.text : wordDiff(v.text, now).map((w, i) => (w.changed ? <mark key={i}>{w.text}</mark> : w.text))}</span>
        <span className="muted small">{v.current && <b>Current · </b>}{who(v)} · <span title={formatDateTime(v.at)}>{ago(v.at)}</span></span>
      </button>);
  };
  return (
    <div className="cue-versions">
      {grouped(list).map(({ shown, others }) => (
        <div key={shown.id} className="cue-version-group">{row(shown)}
          {others.length > 0 && (unfolded.has(shown.id) ? <div className="cue-version-small">{others.map((v) => row(v))}</div>
            : <button type="button" className="linklike small" onClick={() => setUnfolded(new Set([...unfolded, shown.id]))}>+ {others.length} small change{others.length === 1 ? '' : 's'}</button>)}
        </div>))}
    </div>);
}

/** The versions that go with a cue removed for good, to read before deciding. Nothing without a connection. */
function PreviousVersions({ url }: { url: string }) {
  const [list, setList] = useState<CueVersionView[] | null>(null);
  useEffect(() => { void api<{ versions: CueVersionView[] }>('GET', url).then((r) => setList(r.versions), () => undefined); }, [url]);
  if (!list) return null;
  const now = list.find((v) => v.current)?.text ?? '', old = list.filter((v) => !v.current);
  if (!old.length) return <p className="muted small">It has no previous versions.</p>;
  return (
    <section className="previous-versions" aria-label="Previous versions"><b className="small">{old.length === 1 ? '1 previous version' : `${old.length} previous versions`}</b>
      <ul>{old.map((v) => <li key={v.id}>{wordDiff(v.text, now, true).map((w, i) => (w.changed ? <mark key={i}>{w.text}</mark> : w.text))}<span className="muted small">{who(v)} · <span title={formatDateTime(v.at)}>{ago(v.at)}</span></span></li>)}</ul>
    </section>);
}

/** Asks how cues are removed: from the script only, or for good. Without a connection only the first. */
export function RemoveCuesDialog({ n, cueId, onRemove, onClose }: { n: number; /** The one cue, whose versions are listed. */ cueId?: string; onRemove: (forever: boolean) => Promise<unknown>; onClose: () => void }) {
  const [busy, setBusy] = useState(false), online = useOnline(), it = n === 1 ? 'it' : 'them', its = n === 1 ? 'its' : 'their';
  const go = async (forever: boolean) => { setBusy(true); try { await onRemove(forever); } finally { onClose(); } };
  return (
    <Dialog title={n === 1 ? 'Remove cue' : `Remove ${n} cues`} wide onClose={onClose}>
      <p><b>Remove from script</b> keeps {it} with {its} versions, takes and notes. To see {it} in {its} place and restore {it}, uncheck “Hide removed cues” in the scene’s menu.</p>
      <p><b>Remove permanently</b> also deletes {its} versions and notes. This cannot be undone. Audio files stay in the Library, and snapshots already saved keep the text.</p>
      {cueId && <PreviousVersions url={`/api/cues/${cueId}/versions`} />}
      <div className="row end remove-cues">
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="danger solid" {...needsOnline(online, busy)} onClick={() => void go(true)}>Remove permanently</button>
        <button type="button" className="primary" autoFocus disabled={busy} onClick={() => void go(false)}>Remove from script</button>
      </div>
    </Dialog>);
}

const KIND = { speech: 'Speech', sfx: 'SFX', music: 'Music' };
const SHOWN = 'rs.showRemoved', TOLD = 'rs-show-removed';
/** Whether removed cues show in the script: one choice for all segments, kept in this browser. */
export function useShowRemoved(): [boolean, (on: boolean) => void] {
  const [on, set] = useLocalState(SHOWN, false), put = useRef(set); put.current = set;
  useEffect(() => { const h = (e: Event) => put.current((e as CustomEvent<boolean>).detail); window.addEventListener(TOLD, h); return () => window.removeEventListener(TOLD, h); }, []);
  return [on, (next) => { window.dispatchEvent(new CustomEvent(TOLD, { detail: next })); }];
}

/** The cues removed from a segment, read again when its cues change. */
export function useRemovedCues(segmentId: string, cueIds: string, enabled: boolean) {
  const [list, setList] = useState<RemovedCueView[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let over = false;
    void api<{ cues: RemovedCueView[] }>('GET', `/api/segments/${segmentId}/removed-cues`).then((r) => { if (!over) setList(r.cues); }, () => undefined);
    return () => { over = true; };
  }, [segmentId, cueIds, enabled]);
  return { list: enabled ? list : [], setList };
}

/** A removed cue in its place in the script, in red: put it back, or remove it for good. */
export function RemovedCue({ cue: c, segmentId, onRestore, onList }: { cue: RemovedCueView; segmentId: string; onRestore: () => Promise<unknown>; onList: (l: RemovedCueView[]) => void }) {
  const [busy, setBusy] = useState(false), [asking, setAsking] = useState(false), [error, setError] = useState(''), online = useOnline();
  const count = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return (
    <article className="removed-cue" aria-label="Removed cue">
      <div className="removed-text"><b>{c.type === 'speech' ? c.character ?? 'Speech' : c.lyrics ? 'Lyrics' : KIND[c.type]}</b><div>{c.text || '(no text)'}</div>
        <span className="small">Removed{c.by ? ` by ${c.by}` : ''} · <span title={formatDateTime(c.removedAt)}>{ago(c.removedAt)}</span> · {count(c.versions, 'version')}{c.takes ? ` · ${count(c.takes, 'take')}` : ''}</span></div>
      <div className="removed-acts"><CueMark cueId={c.cueId} />
        <button type="button" {...needsOnline(online, busy)} onClick={() => setAsking(true)}>Remove permanently…</button>
        <button type="button" className="primary" {...needsOnline(online, busy)} onClick={() => { setBusy(true); void onRestore().finally(() => setBusy(false)); }}>Restore</button></div>
      <Message text={error} onClose={() => setError('')} />
      {asking && <Confirm title="Remove permanently" danger confirmLabel="Remove permanently" message="Remove this cue with all its versions and notes? This cannot be undone. Snapshots already saved keep the text."
        extra={<PreviousVersions url={`/api/segments/${segmentId}/removed-cues/${c.cueId}/versions`} />}
        onConfirm={async () => { try { onList((await api<{ cues: RemovedCueView[] }>('DELETE', `/api/segments/${segmentId}/removed-cues/${c.cueId}`)).cues); } catch (e) { setError(errorText(e)); } }} onClose={() => setAsking(false)} />}
    </article>);
}

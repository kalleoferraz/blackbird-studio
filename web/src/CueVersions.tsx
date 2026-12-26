// The versions of a cue's text in its menu, removing cues (to be put back, or for good), and putting them back (Bible, decision log 2026-12-26).
import { useEffect, useState } from 'react';
import type { CueVersionView, RemovedCueView } from '../../src/server/cue-versions.ts';
import { grouped, wordDiff } from '../../src/shared/wording.ts';
import { api } from './api.ts';
import { ago, formatDateTime } from './format.ts';
import { NEEDS_ONLINE, needsOnline, useOnline } from './offline/status.ts';
import { Confirm, Dialog, Message, errorText } from './ui.tsx';

const who = (v: CueVersionView) => (v.assistant ? `${v.assistant}, accepted by ${v.by ?? 'someone who left'}` : v.by ?? 'Before versions were kept');

/** The submenu: the present wording marked, the others with what is different in them; a click goes back to one. */
export function CueVersions({ cueId, onPick }: { cueId: string; onPick: (text: string) => void }) {
  const [list, setList] = useState<CueVersionView[] | null>(null);
  const [error, setError] = useState('');
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => { void api<{ versions: CueVersionView[] }>('GET', `/api/cues/${cueId}/versions`).then((r) => setList(r.versions), (e) => setError(errorText(e))); }, [cueId]);
  if (error) return <div className="cue-versions"><p className="muted small">{error}</p></div>;
  if (!list) return <div className="cue-versions"><p className="muted small">Loading…</p></div>;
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

/** Asks how cues are removed: from the script only, or for good. Without a connection only the first. */
export function RemoveCuesDialog({ n, onRemove, onClose }: { n: number; onRemove: (forever: boolean) => Promise<unknown>; onClose: () => void }) {
  const [busy, setBusy] = useState(false), online = useOnline(), it = n === 1 ? 'it' : 'them', its = n === 1 ? 'its' : 'their';
  const go = async (forever: boolean) => { setBusy(true); try { await onRemove(forever); } finally { onClose(); } };
  return (
    <Dialog title={n === 1 ? 'Remove cue' : `Remove ${n} cues`} wide onClose={onClose}>
      <p><b>Remove from script</b> keeps {it} with {its} versions, takes and notes. You can put {it} back from the scene’s menu, “Removed cues…”.</p>
      <p><b>Remove permanently</b> also deletes {its} versions and notes. This cannot be undone. Audio files stay in the Library, and snapshots already saved keep the text.</p>
      <div className="row end remove-cues">
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="danger solid" {...needsOnline(online, busy)} onClick={() => void go(true)}>Remove permanently</button>
        <button type="button" className="primary" autoFocus disabled={busy} onClick={() => void go(false)}>Remove from script</button>
      </div>
    </Dialog>);
}

const KIND = { speech: 'Speech', sfx: 'SFX', music: 'Music' };
/** The cues removed from this segment, to put back or to remove for good. */
export function RemovedCuesDialog({ segmentId, sceneId, sceneName, onRestore, onClose }: { segmentId: string; sceneId: string; sceneName: string; /** False when it failed, which is then told already. */ onRestore: (sceneId: string, cueId: string) => Promise<boolean>; onClose: () => void }) {
  const [list, setList] = useState<RemovedCueView[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [erasing, setErasing] = useState<RemovedCueView | null>(null);
  const online = useOnline(), url = `/api/segments/${segmentId}/removed-cues`;
  useEffect(() => { void api<{ cues: RemovedCueView[] }>('GET', url).then((r) => setList(r.cues), (e) => setError(errorText(e))); }, [url]);
  const back = async (c: RemovedCueView) => {
    setBusy(true);
    if (await onRestore(c.sceneId ?? sceneId, c.cueId)) setList((l) => l?.filter((x) => x !== c) ?? null);
    setBusy(false);
  };
  const count = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return (
    <Dialog title="Removed cues" wide onClose={onClose}>
      <Message text={error} onClose={() => setError('')} />
      {!list && !error && <p className="muted">Loading…</p>}
      {list && !list.length && <p className="muted">No cue removed from this segment is kept.</p>}
      <div className="removed-cues">{list?.map((c) => (
        <article key={c.cueId}><div><p>{c.text || <span className="muted">(no text)</span>}</p>
          <p className="muted small">{c.type === 'speech' ? c.character ?? 'Speech' : KIND[c.type]} · {count(c.versions, 'version')}{c.takes ? ` · ${count(c.takes, 'take')}` : ''} · removed {ago(c.removedAt)}{c.by ? ` by ${c.by}` : ''}{c.sceneId === null ? ` · its scene is gone, it goes to ${sceneName}` : ''}</p></div>
          <button type="button" className="danger" {...needsOnline(online, busy)} onClick={() => setErasing(c)}>Remove permanently</button>
          <button type="button" className="primary" {...(online ? { disabled: busy } : { disabled: true, title: NEEDS_ONLINE })} onClick={() => void back(c)}>Put back</button></article>))}</div>
      <div className="row end"><button type="button" onClick={onClose}>Close</button></div>
      {erasing && <Confirm title="Remove permanently" danger confirmLabel="Remove permanently" message="Remove this cue with all its versions and notes? This cannot be undone. Snapshots already saved keep the text."
        onConfirm={async () => { try { setList((await api<{ cues: RemovedCueView[] }>('DELETE', `${url}/${erasing.cueId}`)).cues); } catch (e) { setError(errorText(e)); } }} onClose={() => setErasing(null)} />}
    </Dialog>);
}

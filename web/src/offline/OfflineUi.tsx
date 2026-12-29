// What the user sees of offline work: the sign after the project's name (online or offline, and the edits waiting to be
// sent), and the dialog for an edit the server refused (changed elsewhere meanwhile, or gone).
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { editionParam } from '../edition.ts';
import type { Character } from '../types.ts';
import { Dialog, errorText } from '../ui.tsx';
import { ago } from '../format.ts';
import { readKept } from './cache.ts';
import { useOnline } from './status.ts';
import { discard, keepMine, retry, sync, useOutbox, type Op } from './outbox.ts';

const openList = () => window.dispatchEvent(new Event('offline-open'));

/** After the project's name: a cloud, crossed out while offline, with the number of edits waiting to be sent. */
export function OnlineSign() {
  const online = useOnline();
  const { ops } = useOutbox();
  const problem = ops.some((o) => o.problem);
  const n = ops.length;
  const title = (online ? 'Online' : 'Offline: edits to the script and documents are saved in this browser')
    + (n ? ` · ${n} edit${n === 1 ? '' : 's'} waiting to be sent${problem ? ', one needs your decision' : ''}` : online ? ' · everything is saved on the server' : '');
  return (
    <button type="button" className={'online-sign' + (online ? '' : ' off') + (problem ? ' problem' : '')} title={title} aria-label={title} onClick={openList}>
      <svg viewBox="0 0 20 16" width="18" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5.5 13.5h9a3.5 3.5 0 0 0 .4-7A5 5 0 0 0 5.3 5.6 4 4 0 0 0 5.5 13.5Z" />
        {!online && <path d="M2.5 1.5l15 13" />}
      </svg>
      {n > 0 && <span className="online-count">{n}</span>}
    </button>
  );
}

/** The waiting edits, and the one the server refused with the choices for it. Opens by itself when an edit is refused. */
export function OfflinePanel() {
  const { ops } = useOutbox();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const problem = ops.find((o) => o.problem);
  const problemKey = problem ? `${problem.seq}:${problem.problem!.kind}` : '';
  // A refused edit opens the dialog; once it is resolved the dialog closes again.
  const hadProblem = useRef(false);
  useEffect(() => {
    if (problemKey) { hadProblem.current = true; setOpen(true); } else if (hadProblem.current) { hadProblem.current = false; setOpen(false); }
  }, [problemKey]);
  useEffect(() => { const h = () => setOpen(true); window.addEventListener('offline-open', h); return () => window.removeEventListener('offline-open', h); }, []);
  if (!open) return null;
  const close = () => setOpen(false);
  if (problem) return <Refused op={problem} onClose={close} />;
  return (
    <Dialog title={online ? 'Online' : 'Offline'} onClose={close}>
      {ops.length ? <>
        <p>{ops.length === 1 ? 'One edit waits' : `${ops.length} edits wait`} to be sent to the server{online ? '.' : ', when the connection is back.'}</p>
        <ul className="offline-list">{ops.map((o) => <li key={o.seq}><span>{o.label}</span><span className="muted small">{ago(new Date(o.createdAt).toISOString())}</span></li>)}</ul>
      </> : <p>{online ? 'Everything is saved on the server.' : 'You are offline. Edits to the script and documents are saved in this browser and sent when the connection is back.'}</p>}
      <div className="row end">
        {ops.length > 0 && <button disabled={!online} onClick={() => void sync()}>Send now</button>}
        <button className="primary" onClick={close}>Close</button>
      </div>
    </Dialog>
  );
}

const FIELD: Record<string, string> = { text: 'Text', textMd: 'Text', title: 'Title', label: 'Title', type: 'Type', lyrics: 'Music', appendix: 'Chapter', characterId: 'Character', hidden: 'Scene' };
const TYPE: Record<string, string> = { speech: 'Speech', sfx: 'Sound effect', music: 'Music' };

function Refused({ op, onClose }: { op: Op; onClose: () => void }) {
  const p = op.problem!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [server, setServer] = useState<Record<string, unknown> | null>(p.kind === 'conflict' ? p.current : null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const fields = p.kind === 'conflict' ? p.fields : [];
  const textField = fields.find((f) => f === 'text' || f === 'textMd' || f === 'title' || f === 'label');
  const [merged, setMerged] = useState<string>(textField ? String(op.body?.[textField] ?? '') : '');
  useEffect(() => {
    // A document's text: the server's current text is read to show it.
    if (p.kind === 'conflict' && fields.includes('textMd') && !('textMd' in p.current)) {
      void api<{ textMd: string }>('GET', op.url).then((d) => setServer({ textMd: d.textMd })).catch(() => undefined);
    }
    if (fields.includes('characterId')) {
      void readKept<{ characters: Character[] }>(`/api/projects/${op.where.projectId}/characters${editionParam(op.where.projectId)}`)
        .then((k) => setNames(new Map((k?.data.characters ?? []).map((c) => [c.id, c.name]))));
    }
  }, [op.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (f: string, v: unknown) => (v === null || v === undefined || v === '' ? '—' : f === 'hidden' ? (v ? 'Hidden' : 'Shown') : f === 'lyrics' ? (v ? 'Lyrics' : 'Music') : f === 'appendix' ? (v ? 'Appendix' : 'Numbered') : f === 'type' ? TYPE[String(v)] ?? String(v) : f === 'characterId' ? names.get(String(v)) ?? 'Another character' : String(v));
  const act = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };

  if (p.kind === 'failed') return (
    <Dialog title="An edit could not be sent" onClose={onClose}>
      <p><b>{op.label}</b>, made {ago(new Date(op.createdAt).toISOString())}: {p.message}</p>
      <p className="muted small">Often what it changed was deleted or moved elsewhere meanwhile. The edits after it wait until you choose.</p>
      {error && <p className="error">{error}</p>}
      <div className="row end">
        <button onClick={onClose}>Later</button>
        <button disabled={busy} onClick={() => void act(() => retry(op))}>Try again</button>
        <button className="danger solid" disabled={busy} onClick={() => void act(() => discard(op))}>Discard this edit</button>
      </div>
    </Dialog>
  );
  return (
    <Dialog title="Changed elsewhere meanwhile" onClose={onClose} wide>
      <p><b>{op.label}</b>: while you were offline, this was also changed on the server. Choose which version to keep.</p>
      <div className="offline-compare">
        <div><h3>Yours (offline)</h3>{fields.map((f) => <div key={f} className="offline-field"><span className="muted small">{FIELD[f] ?? f}</span><div className="offline-value">{show(f, op.body?.[f])}</div></div>)}</div>
        <div><h3>On the server</h3>{fields.map((f) => <div key={f} className="offline-field"><span className="muted small">{FIELD[f] ?? f}</span><div className="offline-value">{server ? show(f, server[f]) : '…'}</div></div>)}</div>
      </div>
      {textField && <label className="offline-merge">Or write the version to keep
        <textarea value={merged} rows={textField === 'textMd' ? 10 : 3} onChange={(e) => setMerged(e.target.value)} /></label>}
      {error && <p className="error">{error}</p>}
      <div className="row end">
        <button onClick={onClose}>Later</button>
        <button disabled={busy} onClick={() => void act(() => discard(op))}>Keep the server's</button>
        {textField && merged !== String(op.body?.[textField] ?? '') && <button disabled={busy} onClick={() => void act(() => keepMine(op, { [textField]: merged }))}>Keep what I wrote here</button>}
        <button className="primary" disabled={busy} onClick={() => void act(() => keepMine(op))}>Keep mine</button>
      </div>
    </Dialog>
  );
}

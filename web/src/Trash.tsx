// The Trash: deleted files wait here, the last section of the Library, and are erased after the time chosen for the project.
import { Spinner } from './Spinner.tsx';
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';
import { formatBytes, formatDateTime, formatDuration } from './format.ts';
import { LIBRARY_CHANGED } from './Library.tsx';
import { Confirm, MenuButton, errorText } from './ui.tsx';

interface TrashItem { id: string; name: string; originalPath: string; size: number; kind: string; durationMs: number | null; deletedAt: string; deletedBy: string | null; expiresAt: string }
export interface TrashList { hours: number; files: TrashItem[] }

const HOURS: [number, string][] = [[1, '1 hour'], [6, '6 hours'], [24, '24 hours'], [72, '3 days'], [168, '7 days'], [720, '30 days']];

export const BinIcon = ({ size = 16 }: { size?: number }) => (
  <svg className="bin-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 6.5h16M9 6.5V4.8A1.3 1.3 0 0 1 10.3 3.5h3.4A1.3 1.3 0 0 1 15 4.8v1.7M6 6.5l.9 12.2a2 2 0 0 0 2 1.8h6.2a2 2 0 0 0 2-1.8L18 6.5M10 10.5v6M14 10.5v6" />
  </svg>);

/** Time left before a file is erased. */
function left(iso: string): string {
  const min = Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / 1440)} days`;
}

/** The folder a file was in, as a path to read. */
const from = (path: string) => path.split('/').slice(0, -1).join(' › ') || 'the top of the library';

/** The files in the Trash, read again whenever the library changes. */
export function useTrash(projectId: string, enabled: boolean, onError: (m: string) => void) {
  const [list, setList] = useState<TrashList | null>(null);
  const load = useCallback(() => { if (enabled) void api<TrashList>('GET', `/api/projects/${projectId}/trash`).then(setList).catch(() => undefined); }, [projectId, enabled]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 60_000);
    window.addEventListener(LIBRARY_CHANGED, load);
    return () => { clearInterval(timer); window.removeEventListener(LIBRARY_CHANGED, load); };
  }, [load]);
  const run = async (method: string, url: string, body?: object) => {
    try { setList(await api<TrashList>(method, url, body)); onError(''); return true; } catch (e) { onError(errorText(e)); load(); return false; }
  };
  return { list, run };
}

export function TrashPanel({ projectId, trash, onRestored }: { projectId: string; trash: ReturnType<typeof useTrash>; onRestored: () => void }) {
  const [erase, setErase] = useState<TrashItem | 'all' | null>(null);
  const { list, run } = trash;
  if (!list) return <Spinner />;
  const restore = async (f: TrashItem) => {
    if (!(await run('POST', `/api/trash/${f.id}/restore`))) return;
    window.dispatchEvent(new Event(LIBRARY_CHANGED));
    onRestored();
  };
  const options = HOURS.some(([h]) => h === list.hours) ? HOURS : [...HOURS, [list.hours, `${list.hours} hours`] as [number, string]].sort((a, b) => a[0] - b[0]);
  return (
    <>
      <div className="trash-bar">
        <label>Erase files after
          <select value={list.hours} onChange={(e) => void run('PUT', `/api/projects/${projectId}/trash`, { hours: Number(e.target.value) })}>
            {options.map(([h, label]) => <option key={h} value={h}>{label}</option>)}</select></label>
        {list.files.length > 0 && <button type="button" onClick={() => setErase('all')}>Empty Trash</button>}
      </div>
      {list.files.length === 0 && <div className="lib-empty">The Trash is empty.</div>}
      {list.files.map((f) => (
        <div key={f.id} className="tree-row trash-row" title={f.originalPath}>
          <span className="trash-text"><span className="lib-name">{f.name}</span>
            <span className="muted small lib-meta">From: {from(f.originalPath)}</span>
            <span className="muted small lib-meta">Deleted: {formatDateTime(f.deletedAt)}{f.deletedBy ? ` by ${f.deletedBy}` : ''}</span>
            <span className="muted small lib-meta">Erased in {left(f.expiresAt)} · {formatBytes(f.size)}{f.durationMs ? ` · ${formatDuration(f.durationMs)}` : ''}</span></span>
          <MenuButton className="more show" title="File in the Trash" items={[
            { label: 'Restore', onClick: () => void restore(f) },
            'sep',
            { label: 'Erase now…', danger: true, onClick: () => setErase(f) },
          ]}>⋯</MenuButton>
        </div>))}
      {erase && <Confirm title={erase === 'all' ? 'Empty Trash' : 'Erase file'} danger confirmLabel="Erase"
        message={erase === 'all' ? `Erase ${list.files.length === 1 ? 'the file' : `all ${list.files.length} files`} in the Trash now? This cannot be undone.` : `Erase ${erase.name} now? This cannot be undone.`}
        onConfirm={async () => { await run('DELETE', erase === 'all' ? `/api/projects/${projectId}/trash` : `/api/trash/${erase.id}`); }} onClose={() => setErase(null)} />}
    </>
  );
}

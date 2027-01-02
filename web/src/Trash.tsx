// The Trash: deleted files wait here, the last section of the Library, and are erased after the time chosen for the project.
import { tr } from './i18n.ts';
import { Spinner } from './Spinner.tsx';
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';
import { formatBytes, formatDateTime, formatDuration } from './format.ts';
import { LIBRARY_CHANGED } from './Library.tsx';
import { Confirm, MenuButton, errorText } from './ui.tsx';

interface TrashItem { id: string; name: string; originalPath: string; size: number; kind: string; durationMs: number | null; deletedAt: string; deletedBy: string | null; expiresAt: string }
export interface TrashList { hours: number; files: TrashItem[] }

const HOURS: [number, string][] = [[1, tr('{0} hour', 1)], [6, tr('{0} hours', 6)], [24, tr('{0} hours', 24)], [72, tr('{0} days', 3)], [168, tr('{0} days', 7)], [720, tr('{0} days', 30)]];

export const BinIcon = ({ size = 16 }: { size?: number }) => (
  <svg className="bin-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 6.5h16M9 6.5V4.8A1.3 1.3 0 0 1 10.3 3.5h3.4A1.3 1.3 0 0 1 15 4.8v1.7M6 6.5l.9 12.2a2 2 0 0 0 2 1.8h6.2a2 2 0 0 0 2-1.8L18 6.5M10 10.5v6M14 10.5v6" />
  </svg>);

/** Time left before a file is erased. */
function left(iso: string): string {
  const min = Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 60_000));
  if (min < 60) return tr('{0} min', min);
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return tr('{0} days', Math.round(min / 1440));
}

/** The folder a file was in, as a path to read. */
const from = (path: string) => path.split('/').slice(0, -1).join(' › ') || tr('the top of the library');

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
  const options = HOURS.some(([h]) => h === list.hours) ? HOURS : [...HOURS, [list.hours, tr('{0} hours', list.hours)] as [number, string]].sort((a, b) => a[0] - b[0]);
  return (
    <>
      <div className="trash-bar">
        <label>{tr('Erase files after')}
          <select value={list.hours} onChange={(e) => void run('PUT', `/api/projects/${projectId}/trash`, { hours: Number(e.target.value) })}>
            {options.map(([h, label]) => <option key={h} value={h}>{label}</option>)}</select></label>
        {list.files.length > 0 && <button type="button" onClick={() => setErase('all')}>{tr('Empty Trash')}</button>}
      </div>
      {list.files.length === 0 && <div className="lib-empty">{tr('The Trash is empty.')}</div>}
      {list.files.map((f) => (
        <div key={f.id} className="tree-row trash-row" title={f.originalPath}>
          <span className="trash-text"><span className="lib-name">{f.name}</span>
            <span className="muted small lib-meta">{tr('From: {0}', from(f.originalPath))}</span>
            <span className="muted small lib-meta">{tr('Deleted: {0}', formatDateTime(f.deletedAt))}{f.deletedBy ? ` ${tr('by {0}', f.deletedBy)}` : ''}</span>
            <span className="muted small lib-meta">{tr('Erased in {0} · {1}', left(f.expiresAt), formatBytes(f.size))}{f.durationMs ? ` · ${formatDuration(f.durationMs)}` : ''}</span></span>
          <MenuButton className="more show" title={tr('File in the Trash')} items={[
            { label: tr('Restore'), onClick: () => void restore(f) },
            'sep',
            { label: tr('Erase now…'), danger: true, onClick: () => setErase(f) },
          ]}>⋯</MenuButton>
        </div>))}
      {erase && <Confirm title={erase === 'all' ? tr('Empty Trash') : tr('Erase file')} danger confirmLabel={tr('Erase')}
        message={erase === 'all' ? (list.files.length === 1 ? tr('Erase the file in the Trash now? This cannot be undone.') : tr('Erase all {0} files in the Trash now? This cannot be undone.', list.files.length)) : tr('Erase {0} now? This cannot be undone.', erase.name)}
        onConfirm={async () => { await run('DELETE', erase === 'all' ? `/api/projects/${projectId}/trash` : `/api/trash/${erase.id}`); }} onClose={() => setErase(null)} />}
    </>
  );
}

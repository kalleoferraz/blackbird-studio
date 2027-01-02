// "From previous editions" in a cue's audio menu (Bible, section 5, Editions): the takes of the linked cues in every
// earlier edition, nearest first, each edition under its "{lang} - {title}" heading; the one each edition plays is marked.
import { tr } from './i18n.ts';
import { Spinner } from './Spinner.tsx';
import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { formatTakeTime } from './format.ts';
import { takeLabel } from './TakeInfo.tsx';
import { errorText } from './ui.tsx';

interface Earlier { edition: string; cueId: string; takes: { id: string; origin: string; createdAt: string; path: string; chosen: boolean }[] }

export function EarlierTakes({ cueId, pick }: { cueId: string; pick: (clipId: string) => void }) {
  const [list, setList] = useState<Earlier[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { void api<{ editions: Earlier[] }>('GET', `/api/cues/${cueId}/earlier-takes`).then((r) => setList(r.editions)).catch((e) => setError(errorText(e))); }, [cueId]);
  if (error) return <div className="menu-label">{error}</div>;
  if (!list) return <Spinner size="small" />;
  if (!list.some((e) => e.takes.length)) return <div className="menu-label">{tr('No takes in earlier editions')}</div>;
  return (
    <div className="earlier-takes">
      {list.filter((e) => e.takes.length).map((e) => (
        <div key={e.cueId}>
          <div className="menu-label">{e.edition}</div>
          {e.takes.map((k) => (
            <button type="button" key={k.id} className="menu-item" title={k.path} onClick={() => pick(k.id)}>
              <span className="menu-check">{k.chosen ? '✓' : ''}</span>{takeLabel(k.origin as never)} {formatTakeTime(k.createdAt)}
            </button>))}
        </div>))}
    </div>
  );
}

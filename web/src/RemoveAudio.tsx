import { tr, trx, trd } from './i18n.ts';
import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { LIBRARY_CHANGED } from './Library.tsx';
import type { Clip, Cue, SegmentContent } from './types.ts';
import { Dialog, errorText } from './ui.tsx';

/**
 * "Remove audio" on a cue, or "Remove take" in a take's info (the cue passed with that take as its clipId): the take comes off the cue, and the person says whether the file should also leave
 * the library (to the Trash). The default is to keep it in the library.
 */
export function RemoveAudioDialog({ cue, onContent, onError, onClose }: {
  cue: Cue; onContent: (c: SegmentContent) => void; onError: (m: string) => void; onClose: () => void;
}) {
  const clip: Clip | undefined = cue.clips.find((k) => k.id === cue.clipId);
  const [busy, setBusy] = useState(false);
  // Editions: a file used by other editions, or a take that only points at an earlier edition's file, stays in the library.
  const [elsewhere, setElsewhere] = useState<{ pointer: boolean; editions: string[] } | null>(null);
  useEffect(() => { if (clip) void api<{ pointer: boolean; editions: string[] }>('GET', `/api/clips/${clip.id}/elsewhere`).then(setElsewhere).catch(() => undefined); }, [clip?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const kept = !!elsewhere && (elsewhere.pointer || elsewhere.editions.length > 0);
  if (!clip) return null;
  const go = async (fromLibrary: boolean) => {
    setBusy(true);
    try {
      const r = await api<SegmentContent & { assetDeleted?: boolean; assetKept?: string[] }>('DELETE', `/api/clips/${clip.id}${fromLibrary ? '?deleteAsset=1' : ''}`);
      onContent(r);
      onError(fromLibrary && r.assetKept ? tr('Removed from the cue. The file stays in the library because it is still used by {0}.', r.assetKept.map(trd).join(', ')) : '');
      if (fromLibrary) window.dispatchEvent(new Event(LIBRARY_CHANGED));
    } catch (e) { onError(errorText(e)); }
    onClose();
  };
  return (
    <Dialog title={tr('Remove take')} onClose={onClose}>
      <p>{trx('Remove {0} from this cue?', <strong>{clip.name}</strong>)}{kept ? '' : ` ${tr('You can also move its file from the library to the Trash.')}`}</p>
      {kept && <p className="muted small">{elsewhere!.pointer
        ? tr('This take uses a file of an earlier edition, so the file stays in the library: the take can only be removed from this cue.')
        : tr('The file stays in the library because other editions use it ({0}): the take can only be removed from this cue.', elsewhere!.editions.join(', '))}</p>}
      <div className="row end">
        <button disabled={busy} onClick={onClose}>{tr('Cancel')}</button>
        <button className="danger solid" disabled={busy || kept} title={kept ? tr('Other editions use this file') : undefined} onClick={() => void go(true)}>{tr('Move file to Trash')}</button>
        <button className="primary" autoFocus disabled={busy} onClick={() => void go(false)}>{tr('Remove only from cue')}</button>
      </div>
    </Dialog>
  );
}

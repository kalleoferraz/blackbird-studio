// The upload in progress for each cue (0 to 1), shared by the script and the timeline so the cue shows its bar wherever the upload started.
import { useSyncExternalStore } from 'react';

const uploads = new Map<string, number>();
const listeners = new Set<() => void>();

/** Sets a cue's upload progress; null when it is over. */
export function setCueUpload(cueId: string, progress: number | null): void {
  if (progress === null) uploads.delete(cueId); else uploads.set(cueId, progress);
  for (const l of listeners) l();
}

/** The cue's upload progress (0 to 1), or null when nothing is being uploaded to it. */
export function useCueUpload(cueId: string): number | null {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => uploads.get(cueId) ?? null,
  );
}

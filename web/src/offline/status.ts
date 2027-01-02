// Whether the server can be reached. The browser's own flag says when there is no network at all; a request that
// cannot reach the server says the same when the network is there but leads nowhere (a train's Wi-Fi without internet).
import { tr } from '../i18n.ts';
import { useSyncExternalStore } from 'react';

let online = typeof navigator === 'undefined' ? true : navigator.onLine;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (next === online) return;
  online = next;
  listeners.forEach((l) => l());
}

/** A request reached the server (true) or could not (false). */
export const reportReach = (reached: boolean) => set(reached);
export const isOnline = () => online;
export function onOnlineChange(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
export const useOnline = () => useSyncExternalStore(onOnlineChange, isOnline);

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => set(false));
  // The network is back: check that the server answers before saying so.
  window.addEventListener('online', () => { void probe(); });
}

/** Asks the server whether it is there; reports the answer. */
export async function probe(): Promise<boolean> {
  try {
    const r = await fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' });
    set(true);
    return r.status < 500;
  } catch { set(false); return false; }
}

// While offline, look again every 20 seconds: the browser's online event does not fire when only the server was out of reach.
if (typeof window !== 'undefined') setInterval(() => { if (!online) void probe(); }, 20_000);

/** The tooltip and hint of a control that needs the server. */
export const NEEDS_ONLINE = tr('Needs a connection to the server');
/** For a button that needs the server: off, with the reason, while there is no connection; otherwise off when `also`. */
export const needsOnline = (online: boolean, also = false): { disabled: boolean; title?: string } => (online ? { disabled: also } : { disabled: true, title: NEEDS_ONLINE });

import { tr } from './i18n.ts';
import { keep, keptOffline, readKept } from './offline/cache.ts';
import { holdUpdates } from './updates.ts';
import { reportReach } from './offline/status.ts';
import { GROUP_HEADER, UNDO_HEADER, noteSteps } from './undo/history.ts';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body: any) {
    super(message);
  }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) { onUnauthorized = fn; }

/** Thrown when the server cannot be reached (no network, or the network leads nowhere). */
export const offlineError = (what = tr('This needs a connection to the server.')) => new ApiError(0, 'offline', what, null);

/** Set by the outbox: whether an edit still waits on a kept address (its kept copy, which has the edit, answers then). */
let keptFirst: (url: string) => boolean = () => false;
export function setKeptFirst(fn: (url: string) => boolean) { keptFirst = fn; }

export async function api<T = any>(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  const kept = method === 'GET' && keptOffline(url);
  // No network at all, or an edit not sent yet: what is kept answers at once.
  if (kept && (!navigator.onLine || keptFirst(url))) {
    const k = await readKept<T>(url);
    if (k) return k.data;
    if (!navigator.onLine) return fromKept<T>(url);
  }
  let res: Response;
  const release = method === 'GET' ? undefined : holdUpdates(); // a change on its way is not cut off
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    reportReach(false);
    if (kept) return fromKept<T>(url);
    throw offlineError();
  } finally { release?.(); }
  reportReach(true);
  let data: any = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/login')) onUnauthorized();
    throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? data?.error ?? tr('Error {0}', res.status), data);
  }
  if (kept) void keep(url, data);
  if (method !== 'GET') noteSteps(res.headers.get(UNDO_HEADER), headers?.[GROUP_HEADER]);
  return data as T;
}

async function fromKept<T>(url: string): Promise<T> {
  reportReach(false);
  const k = await readKept<T>(url);
  if (!k) throw offlineError(tr('This is not available offline: open it once while online, or make the project available offline.'));
  return k.data;
}

/** Sends a file as the raw request body (the library's upload routes). `onProgress` gets the share sent, 0 to 1. */
export function uploadFile<T = any>(method: 'PUT' | 'POST', url: string, file: File | Blob, onProgress?: (done: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.onloadend = holdUpdates();
    x.open(method, url);
    x.withCredentials = true;
    x.setRequestHeader('content-type', 'application/octet-stream');
    if (onProgress) x.upload.onprogress = (e) => { if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total); };
    x.onerror = () => { reportReach(false); reject(new ApiError(0, 'network', tr('The upload could not reach the server.'), null)); };
    x.onload = () => {
      reportReach(true);
      let data: any = null;
      try { data = JSON.parse(x.responseText); } catch { /* no body */ }
      if (x.status >= 200 && x.status < 300) { onProgress?.(1); noteSteps(x.getResponseHeader(UNDO_HEADER)); resolve(data as T); return; }
      if (x.status === 401) onUnauthorized();
      reject(new ApiError(x.status, data?.error ?? 'error', data?.message ?? data?.error ?? tr('Error {0}', x.status), data));
    };
    x.send(file);
  });
}

/** The address of an asset's bytes (the reduced copy for thumbnails, when there is one). */
export const assetUrl = (id: string, light = false, download = false) =>
  `/api/assets/${id}/file${light || download ? '?' : ''}${light ? 'variant=light' : ''}${light && download ? '&' : ''}${download ? 'download=1' : ''}`;

/** Downloads a JSON/other response as a file the user saves (the server names it in Content-Disposition). */
export async function downloadAs(url: string, fallbackName: string): Promise<void> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) {
    if (res.status === 401) onUnauthorized();
    let data: any = null;
    try { data = await res.json(); } catch { /* no body */ }
    throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? data?.error ?? tr('Error {0}', res.status), data);
  }
  const header = res.headers.get('content-disposition') ?? '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  const name = star ? decodeURIComponent(star[1]!) : fallbackName;
  const href = URL.createObjectURL(await res.blob());
  startDownload(href, name);
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

/** Starts a browser download of an address that streams a file (a large zip): the browser saves it as it arrives. */
export function startDownload(href: string, name = ''): void {
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

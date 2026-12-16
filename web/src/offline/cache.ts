// The text and structure kept in the browser for offline use: every answer of the readable routes below is stored
// when it arrives, and given back when the server cannot be reached. Audio is not stored here (the service worker
// keeps the files that were played). Everything is wiped when the user logs out, or when another user logs in.
import { idbClear, idbDelete, idbGet, idbPut } from './idb.ts';

const ID = '[0-9A-HJKMNP-TV-Z]{26}';
const READABLE = [
  /^\/api\/(me|languages|projects)$/,
  new RegExp(`^/api/projects/${ID}(/(story|characters|editions|documents|notes|references|members))?$`),
  new RegExp(`^/api/(segments|documents)/${ID}$`),
];

/** Whether the answer of this GET address is kept for offline use: the routes above, with no query or only the edition. */
export function keptOffline(url: string): boolean {
  const [path, query] = url.split('?', 2) as [string, string | undefined];
  if (query !== undefined && !/^edition=[^&]+$/.test(query)) return false;
  return READABLE.some((r) => r.test(path));
}

interface Stored { data: unknown; at: number }

export async function readKept<T>(url: string): Promise<{ data: T; at: number } | null> {
  try { const s = await idbGet<Stored>('responses', url); return s ? { data: s.data as T, at: s.at } : null; } catch { return null; }
}

export async function keep(url: string, data: unknown): Promise<void> {
  try { await idbPut('responses', { data, at: Date.now() } satisfies Stored, url); } catch { /* storage full or refused: reading online still works */ }
}

export async function forget(url: string): Promise<void> {
  try { await idbDelete('responses', url); } catch { /* nothing to forget */ }
}

/** Wipes the kept text, the waiting edits and the played audio (on logout, or when another user logs in). */
export async function wipeOffline(): Promise<void> {
  await Promise.allSettled([idbClear('responses'), idbClear('outbox'), idbClear('meta')]);
  try { await caches.delete(AUDIO_CACHE); } catch { /* no cache storage */ }
}
export const AUDIO_CACHE = 'blackbird-audio';

/** The kept data belongs to one user: another user logging in in this browser starts from nothing. */
export async function claimFor(userId: string): Promise<void> {
  let owner: string | undefined;
  try { owner = await idbGet<string>('meta', 'owner'); } catch { return; }
  if (owner === userId) return;
  if (owner) await wipeOffline();
  try { await idbPut('meta', userId, 'owner'); } catch { /* storage refused */ }
}

// ---- a whole project, for a trip ---------------------------------------------------------------

/** A project made available offline: when, and the addresses it took (to drop them again). */
export interface OfflineProject { savedAt: number; urls: string[] }

export async function offlineProject(projectId: string): Promise<OfflineProject | null> {
  try { return (await idbGet<OfflineProject>('meta', `project:${projectId}`)) ?? null; } catch { return null; }
}

/**
 * Downloads a project's text and structure for offline use: the project, its editions, characters, story, every
 * segment of every edition, its documents, notes and references. Audio is not downloaded. `get` is the app's GET
 * (which keeps each answer); `progress` gets the share done, 0 to 1.
 */
export async function makeOffline(projectId: string, get: <T>(url: string) => Promise<T>, progress: (done: number) => void): Promise<OfflineProject> {
  const base = `/api/projects/${projectId}`;
  const urls = new Set<string>(['/api/me', '/api/languages', '/api/projects', base, `${base}/documents`, `${base}/notes`, `${base}/references`]);
  const editions = (await get<{ editions: { id: string }[] }>(`${base}/editions`)).editions;
  urls.add(`${base}/editions`);
  const editionQueries = ['', ...editions.map((e) => `?edition=${encodeURIComponent(e.id)}`)];
  for (const q of editionQueries) { urls.add(`${base}/story${q}`); urls.add(`${base}/characters${q}`); }

  // First the lists, then what they name: the segments of every edition's story and every document.
  const first = [...urls].filter((u) => u !== `${base}/editions`);
  let done = 0;
  const total = () => urls.size;
  const answers = new Map<string, unknown>();
  await inBatches(first, async (u) => { answers.set(u, await get(u)); progress(++done / total()); });
  const more: string[] = [];
  for (const q of editionQueries) {
    const story = answers.get(`${base}/story${q}`) as { chapters: { segments: { id: string }[] }[] };
    for (const ch of story.chapters) for (const s of ch.segments) more.push(`/api/segments/${s.id}`);
  }
  const groups = (answers.get(`${base}/documents`) as { groups: { documents: { id: string }[] }[] }).groups;
  for (const g of groups) for (const d of g.documents) more.push(`/api/documents/${d.id}`);
  for (const u of more) urls.add(u);
  await inBatches([...new Set(more)], async (u) => { await get(u); progress(++done / total()); });

  const record: OfflineProject = { savedAt: Date.now(), urls: [...urls] };
  await idbPut('meta', record, `project:${projectId}`);
  progress(1);
  return record;
}

/** Stops keeping a project offline: drops what the download stored. Edits waiting to be sent are kept. */
export async function dropOffline(projectId: string): Promise<void> {
  const p = await offlineProject(projectId);
  if (p) for (const u of p.urls) if (!['/api/me', '/api/languages', '/api/projects'].includes(u)) await forget(u);
  try { await idbDelete('meta', `project:${projectId}`); } catch { /* already gone */ }
}

async function inBatches<T>(items: T[], run: (item: T) => Promise<void>, size = 4): Promise<void> {
  let next = 0;
  const worker = async () => { while (next < items.length) await run(items[next++]!); };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

// The outbox: storyline and document edits that could not reach the server wait here, in order, and are sent when the
// connection is back. While an edit waits, the kept copy shows it (edits.ts applies it) and the changed items are
// highlighted. Sending stops at an edit the server refuses (changed elsewhere meanwhile, or gone) until the user decides.
import { tr } from '../i18n.ts';
import { useSyncExternalStore } from 'react';
import { ApiError, api, offlineError, setKeptFirst } from '../api.ts';
import { idbAll, idbDelete, idbPut } from './idb.ts';
import { keep, readKept } from './cache.ts';
import { isOnline, onOnlineChange } from './status.ts';
import { routeOf, type Body, type Route, type Where } from './edits.ts';
import { newUlid } from './ids.ts';

export interface Op {
  seq?: number;
  /** Sent as x-op-id: the server applies an edit once, however often it is sent. */
  opId: string;
  method: string; url: string; body: Body | undefined;
  /** The values the edit was based on: the server refuses it when they changed meanwhile. */
  base?: Body;
  where: Where; label: string; targets: string[];
  /** The kept addresses the edit changed. */
  kept: string[];
  createdAt: number;
  /** Why sending stopped here: the user decides. */
  problem?: { kind: 'conflict'; fields: string[]; current: Body } | { kind: 'failed'; status: number; message: string };
}

let ops: Op[] = [];
let loaded: Promise<void> | null = null;
let syncing = false;
const listeners = new Set<() => void>();
let snapshot = { ops, targets: new Set<string>() };
const notify = () => {
  // Copies: the views never see an edit change under them while it is being sent or resolved.
  snapshot = { ops: ops.map((o) => ({ ...o })), targets: new Set(ops.flatMap((o) => o.targets)) };
  listeners.forEach((l) => l());
};

function load(): Promise<void> {
  loaded ??= idbAll<Op>('outbox').then((all) => { ops = all.sort((a, b) => a.seq! - b.seq!); notify(); }).catch(() => undefined);
  return loaded;
}

/** The kept copy answers for an address an edit is still waiting on: the server's copy does not have the edit yet. */
const waitingOn = (url: string) => ops.some((o) => o.kept.includes(url));
setKeptFirst(waitingOn);

/**
 * Sends a write. A storyline or document edit (edits.ts) also works offline: it waits in the outbox, shows in the
 * kept copy at once, and goes to the server later. Any other write needs a connection, as before.
 */
export async function save<T = any>(method: string, url: string, body: Body | undefined, where: Where): Promise<T> {
  const route = routeOf(method, url);
  if (!route) return api<T>(method, url, body);
  const b = route.ids ? route.ids(body ?? {}) : body;
  await load();
  const opId = newUlid();
  // Edits already waiting go first: a new one joins the end of the line.
  if (!ops.length && isOnline()) {
    try {
      const r = await api<T>(method, url, b, { 'x-op-id': opId });
      const at = route.kept(where, url)[0];
      if (at && r && typeof r === 'object') void keep(at, r);
      return r;
    } catch (e) {
      // The answer may have been lost on the way back: the same edit id waits, and the server applies it once.
      if (!(e instanceof ApiError && e.code === 'offline')) throw e;
    }
  }
  return enqueue<T>(route, method, url, b, where, opId);
}

async function enqueue<T>(route: Route, method: string, url: string, body: Body | undefined, where: Where, opId: string): Promise<T> {
  const read = async <V,>(u: string) => (await readKept<V>(u))?.data ?? null;
  const applied = await route.apply({ where, read }, url, body ?? {});
  if (!applied) throw offlineError(tr('This change needs a connection to the server.'));
  const kept = [...route.kept(where, url), ...(applied.also ?? []).map(([u]) => u)];
  const last = ops[ops.length - 1];
  // Typing on: a change to the same thing as the edit before it joins that edit (its first base and revision stay).
  if (last && !last.problem && !(syncing && last === ops[0]) && method === 'PATCH' && last.method === 'PATCH' && last.url === url) {
    last.body = { ...last.body, ...body, ...(last.body?.revision !== undefined ? { revision: last.body.revision } : {}) };
    last.base = applied.base || last.base ? { ...applied.base, ...last.base } : undefined;
    last.kept = [...new Set([...last.kept, ...kept])];
    await idbPut('outbox', last);
  } else {
    const op: Op = { opId, method, url, body, ...(applied.base ? { base: applied.base } : {}), where, label: route.label, targets: route.targets(url, body ?? {}, where).filter(Boolean), kept, createdAt: Date.now() };
    op.seq = (await idbPut('outbox', op)) as number;
    ops.push(op);
  }
  await keep(kept[0]!, applied.result);
  for (const [u, v] of applied.also ?? []) await keep(u, v);
  notify();
  return applied.result as T;
}

// ---- sending ---------------------------------------------------------------------------------

/** Sends the waiting edits in order; stops offline, or at an edit the server refuses, until the user decides. */
export async function sync(): Promise<void> {
  await load();
  if (syncing || !isOnline() || !ops.length) return;
  syncing = true;
  const touched = new Set<string>();
  try {
    while (ops.length) {
      const op = ops[0]!;
      if (op.problem) break;
      try {
        await api(op.method, op.url, op.base ? { ...op.body, base: op.base } : op.body, { 'x-op-id': op.opId });
      } catch (e) {
        if (!(e instanceof ApiError) || e.code === 'offline') break;
        const done = e.code === 'already_applied' || (op.method === 'DELETE' && e.status === 404);
        if (!done) {
          op.problem = e.code === 'changed'
            ? { kind: 'conflict', fields: e.body?.fields ?? Object.keys(op.body ?? {}).filter((k) => k !== 'revision'), current: e.body?.current ?? {} }
            : { kind: 'failed', status: e.status, message: e.message };
          await idbPut('outbox', op);
          notify();
          break;
        }
      }
      await drop(op);
      op.kept.forEach((u) => touched.add(u));
    }
  } finally { syncing = false; }
  await refresh([...touched]);
}

async function drop(op: Op) {
  ops = ops.filter((o) => o !== op);
  await idbDelete('outbox', op.seq!);
  notify();
}

/** Reads again from the server what the sent edits changed (once nothing more waits on it), and tells the open views. */
async function refresh(urls: string[]) {
  const fresh = urls.filter((u) => !waitingOn(u));
  await Promise.allSettled(fresh.map((u) => api('GET', u)));
  if (fresh.length) window.dispatchEvent(new CustomEvent('offline-synced', { detail: { urls: fresh } }));
}

// ---- the user's decisions --------------------------------------------------------------------

/** The edit itself, from the copy a view shows. */
const real = (shown: Op) => ops.find((o) => o.seq === shown.seq);

/** Keeps my version (or a merged one): sent again without the base, so it replaces the server's. */
export async function keepMine(shown: Op, merged?: Body): Promise<void> {
  const op = real(shown);
  if (!op) return;
  if (merged) op.body = { ...op.body, ...merged };
  delete op.base;
  // A document's text is sent with the revision the server has now.
  if (op.body?.textMd !== undefined) op.body.revision = (await api<{ revision: number }>('GET', op.url)).revision;
  delete op.problem;
  await idbPut('outbox', op);
  notify();
  await sync();
}

/** Keeps the server's version (or drops an edit that cannot be applied): the edit is forgotten. */
export async function discard(shown: Op): Promise<void> {
  const op = real(shown);
  if (!op) return;
  await drop(op);
  await refresh(op.kept);
  await sync();
}

/** Tries a refused edit again, as it is. */
export async function retry(shown: Op): Promise<void> {
  const op = real(shown);
  if (!op) return;
  delete op.problem;
  await idbPut('outbox', op);
  notify();
  await sync();
}

// ---- for the views ---------------------------------------------------------------------------

/** The tooltip of an item changed offline. */
export const WAITING = tr('Changed offline: saved in this browser, and sent to the server when the connection is back.');

function subscribe(fn: () => void) { listeners.add(fn); void load(); return () => { listeners.delete(fn); }; }
/** The waiting edits, in order, and the ids they change (highlighted until sent). */
export const useOutbox = () => useSyncExternalStore(subscribe, () => snapshot);
export const waitingCount = () => ops.length;

if (typeof window !== 'undefined') {
  // Back online: send. Also every 30 seconds, for edits made during a short drop of the connection.
  onOnlineChange(() => { if (isOnline()) void sync(); });
  setInterval(() => { if (isOnline() && ops.length && !ops[0]!.problem) void sync(); }, 30_000);
  void load().then(() => sync());
}

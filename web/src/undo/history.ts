// The script's history in this browser tab: the last 10 steps to undo and to redo, per project and edition. The server
// keeps what each step changed (src/server/undo.ts) and names it in the `x-undo` header of its answers; here are only
// their order and labels, kept in the tab's session storage, so a reload keeps them and a new session starts empty.
import { useSyncExternalStore } from 'react';
import { chosenEdition } from '../edition.ts';

/** A step as the server tells it. */
interface Told { id: string; projectId: string; editionId: string | null; text: string; where: string; key: string; segmentId: string | null; cueId: string | null }
/** One line of the list: one or more steps undone together. */
export interface Entry { steps: string[]; text: string; where: string; key: string; group?: string; segmentId: string | null; cueId: string | null; at: number }
export interface History { undo: Entry[]; redo: Entry[] } // the newest last

export const MAX_STEPS = 10;
/** The same change to the same item again within this time joins the step before it. */
export const JOIN_MS = 20_000;
export const UNDO_HEADER = 'x-undo';
/** Sent with writes that belong together (deleting several cues): they are one step. */
export const GROUP_HEADER = 'x-undo-group';

const EMPTY: History = { undo: [], redo: [] };
const cache = new Map<string, History>();
const listeners = new Set<() => void>();
const keyOf = (projectId: string, editionId: string | null) => `rs.undo.${projectId}.${editionId ?? ''}`;

export function historyOf(projectId: string, editionId: string | null): History {
  const k = keyOf(projectId, editionId);
  let h = cache.get(k);
  if (!h) {
    try { const s = JSON.parse(sessionStorage.getItem(k) ?? 'null') as History | null; h = s && Array.isArray(s.undo) && Array.isArray(s.redo) ? s : EMPTY; } catch { h = EMPTY; }
    cache.set(k, h);
  }
  return h;
}
export function setHistory(projectId: string, editionId: string | null, h: History): void {
  const k = keyOf(projectId, editionId);
  cache.set(k, h);
  try { sessionStorage.setItem(k, JSON.stringify(h)); } catch { /* storage refused: the history lasts until a reload */ }
  listeners.forEach((l) => l());
}

/** A new step at the end of the list, joined to the last one when they belong together. What was undone can no longer be redone. */
export function added(h: History, e: Entry): History {
  const last = h.undo[h.undo.length - 1];
  const joins = !!last && (e.group ? last.group === e.group : !last.group && !h.redo.length && last.key === e.key && e.at - last.at <= JOIN_MS);
  if (!joins) return { undo: [...h.undo, e].slice(-MAX_STEPS), redo: [] };
  const both: Entry = { ...last!, ...e, steps: [...last!.steps, ...e.steps], ...(e.group ? { text: last!.text } : {}) };
  return { undo: [...h.undo.slice(0, -1), both], redo: [] };
}

const groupNames = new Map<string, string>();
/** Headers that make several writes one step, called `text`. */
export function undoGroup(text: string): Record<string, string> {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  groupNames.set(id, text);
  return { [GROUP_HEADER]: id };
}

/** Called with every answer that carries the header. */
export function noteSteps(header: string | null, group?: string): void {
  if (!header) return;
  let told: Told[];
  try { told = JSON.parse(decodeURIComponent(header)) as Told[]; } catch { return; }
  const last = told[told.length - 1];
  if (!last) return;
  // One request may record two steps (a recorded cue: the cue, then its take): one line.
  const editionId = last.editionId ?? chosenEdition(last.projectId);
  const e: Entry = { steps: told.map((t) => t.id), text: (group && groupNames.get(group)) || last.text, where: last.where, key: last.key, ...(group ? { group } : {}), segmentId: last.segmentId, cueId: last.cueId, at: Date.now() };
  setHistory(last.projectId, editionId, added(historyOf(last.projectId, editionId), e));
}

/** The requests' steps for the newest `n` lines, in the order to apply them. */
export const stepsFor = (h: History, dir: 'undo' | 'redo', n: number): string[] =>
  h[dir].slice(-n).reverse().flatMap((e) => (dir === 'undo' ? [...e.steps].reverse() : e.steps));
/** The list once the newest `n` lines went to the other side. */
export function moved(h: History, dir: 'undo' | 'redo', n: number): History {
  const other = dir === 'undo' ? 'redo' : 'undo';
  const going = h[dir].slice(-n).reverse().map((e) => ({ ...e, at: 0 })); // an undone step is not joined by a later edit
  return { ...h, [dir]: h[dir].slice(0, -n), [other]: [...h[other], ...going] } as History;
}
/** The list without the line that holds a step which can no longer be applied. */
export const without = (h: History, step: string): History => ({ undo: h.undo.filter((e) => !e.steps.includes(step)), redo: h.redo.filter((e) => !e.steps.includes(step)) });

/** Steps that were taken back elsewhere (an accepted suggestion) leave the list; a line with others keeps those. */
export function forgetSteps(projectId: string, editionId: string | null, steps: string[]): void {
  const at = editionId ?? chosenEdition(projectId), h = historyOf(projectId, at);
  const rest = h.undo.map((e) => ({ ...e, steps: e.steps.filter((s) => !steps.includes(s)) })).filter((e) => e.steps.length);
  setHistory(projectId, at, { undo: rest, redo: h.redo });
}

export const useHistory = (projectId: string, editionId: string | null): History =>
  useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => historyOf(projectId, editionId));

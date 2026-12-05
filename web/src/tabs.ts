// The open views of the Script View: views of the script, each with its own place, and documents. Pure, apart from storage.
import type { Pos } from './nav.ts';

/** The scene a script view shows: its number in the segment and its title. */
export interface TabScene { scene: number; label: string | null }
/** `group` is the group of tabs a view is in (0 if not given): while split, each group has its own column. */
export type ViewTab = ({ id: string; kind: 'script'; segmentId?: string; at?: TabScene; /** The edition its segment is in (two views can show two editions). */ editionId?: string } | { id: string; kind: 'doc'; docId: string }) & { group?: number };
export type ScriptTab = Extract<ViewTab, { kind: 'script' }>;
/**
 * `tabs` are in the order of the header, group after group. `active` is the view in use; `lastScript` is the script view
 * used last (there is always at least one); `recent` lists views by last use, so that each group knows which one it shows.
 */
export interface Views { tabs: ViewTab[]; active: string; lastScript: string; recent?: string[] }
/** What is kept in the browser: the views, and each script view's playhead and scroll position. */
export interface SavedViews extends Views { pos: Record<string, Pos>; scroll: Record<string, number> }

export const newTabId = () => Math.random().toString(36).slice(2, 10);
/** Two parts of the script can be compared; more views would only confuse. */
export const MAX_SCRIPT_VIEWS = 2;
export const canAddScript = (v: Views) => v.tabs.filter((t) => t.kind === 'script').length < MAX_SCRIPT_VIEWS;
/** The narrowest a column may be when groups stand side by side, in pixels. */
export const MIN_COLUMN = 320;
export const MAX_GROUPS = 3;

export const groupOf = (t: ViewTab) => t.group ?? 0;
const placed = (t: ViewTab, group: number): ViewTab => { const { group: _, ...rest } = t; return (group ? { ...rest, group } : rest) as ViewTab; };
/** The tabs of each group, from left to right. */
export function groupsOf(v: Views): ViewTab[][] {
  const out: ViewTab[][] = [];
  for (const t of v.tabs) (out[groupOf(t)] ??= []).push(t);
  return out;
}
/** The view a group shows: the one of its views used last. */
export function shownIn(v: Views, group: ViewTab[]): string {
  return v.recent?.find((id) => group.some((t) => t.id === id)) ?? group[0]!.id;
}
const scriptsIn = (tabs: ViewTab[], group: number) => tabs.filter((t) => t.kind === 'script' && groupOf(t) === group);

/**
 * Puts the tabs in order: no empty groups, no more than three, and while split never both script views in one group
 * (the second one moves to the end of the first group without a script).
 */
function normalize(v: Views): Views {
  const used = [...new Set(v.tabs.map(groupOf))].sort((a, b) => a - b);
  let tabs = used.flatMap((g, i) => v.tabs.filter((t) => groupOf(t) === g).map((t) => placed(t, Math.min(i, MAX_GROUPS - 1))));
  const count = Math.min(used.length, MAX_GROUPS);
  if (count > 1) {
    for (let g = 0; g < count; g++) {
      const second = scriptsIn(tabs, g)[1];
      if (!second) continue;
      const to = [...Array(count).keys()].find((x) => !scriptsIn(tabs, x).length)!;
      tabs = insert(tabs.filter((t) => t !== second), placed(second, to), null);
    }
  }
  const recent = v.recent?.filter((id) => tabs.some((t) => t.id === id));
  return { ...v, tabs, ...(recent ? { recent } : {}) };
}
/** Puts a tab before another one of its group, or at that group's end. */
function insert(tabs: ViewTab[], tab: ViewTab, before: string | null): ViewTab[] {
  let at = tabs.findIndex((t) => t.id === before && groupOf(t) === groupOf(tab));
  if (at < 0) { const after = tabs.findIndex((t) => groupOf(t) > groupOf(tab)); at = after < 0 ? tabs.length : after; }
  return [...tabs.slice(0, at), tab, ...tabs.slice(at)];
}

/**
 * Where a group can be split: the views before which a new group may begin. A split falls between the two script views
 * of a group, if it has both; with three groups there is none left.
 */
export function cutsIn(v: Views, group: number): string[] {
  const groups = groupsOf(v), tabs = groups[group];
  if (!tabs || groups.length >= MAX_GROUPS) return [];
  const one = (part: ViewTab[]) => part.filter((t) => t.kind === 'script').length < 2;
  return tabs.flatMap((t, i) => (i && one(tabs.slice(0, i)) && one(tabs.slice(i)) ? [t.id] : []));
}
/** Splits a group before a view: it and those after it become a new group at the right. */
export function splitAt(v: Views, id: string): Views {
  const t = v.tabs.find((x) => x.id === id);
  if (!t || !cutsIn(v, groupOf(t)).includes(id)) return v;
  const own = groupOf(t), from = v.tabs.indexOf(t);
  const tabs = v.tabs.map((x, i) => (groupOf(x) > own || (groupOf(x) === own && i >= from) ? placed(x, groupOf(x) + 1) : x));
  return normalize({ ...v, tabs });
}

/**
 * What the split button does at once, when there is only one thing to do: the one split of a single group, or joining
 * groups that cannot be split further. `room` is the number of columns there is room for; a single split that does not
 * fit, or groups that cannot be shown, leave the choice to the menu, which says why.
 */
export function onlyAction(v: Views, room: number): { split: string } | 'join' | null {
  const groups = groupsOf(v);
  const cuts = groups.length < room ? groups.flatMap((_, g) => cutsIn(v, g)) : [];
  if (groups.length === 1) return cuts.length === 1 ? { split: cuts[0]! } : null;
  return groups.length <= room && !cuts.length ? 'join' : null;
}
/** All views back in one group, in the order they have. */
export const joinGroups = (v: Views): Views => ({ ...v, tabs: v.tabs.map((t) => placed(t, 0)) });

/** Whether a view may be dragged into a group: a split group takes only one script view. */
export function canMove(v: Views, id: string, group: number): boolean {
  const t = v.tabs.find((x) => x.id === id);
  if (!t) return false;
  return t.kind !== 'script' || groupsOf(v).length < 2 || !scriptsIn(v.tabs, group).some((x) => x.id !== id);
}
/** Moves a view before another one of a group, or to the group's end, and uses it. */
export function moveTab(v: Views, id: string, group: number, before: string | null): Views {
  const t = v.tabs.find((x) => x.id === id);
  if (!t || before === id || !canMove(v, id, group)) return v;
  return normalize(activate({ ...v, tabs: insert(v.tabs.filter((x) => x !== t), placed(t, group), before) }, id));
}

/** Adds a second view of the script: at the end, or while split at the end of the last group without a script. */
export function addScript(v: Views, tab: ScriptTab): Views {
  const groups = groupsOf(v).length;
  const free = [...Array(groups).keys()].reverse().find((g) => !scriptsIn(v.tabs, g).length);
  const group = groups > 1 ? free ?? groups - 1 : 0;
  return activate({ ...v, tabs: insert(v.tabs, placed(tab, group) as ScriptTab, null) }, tab.id);
}

export const scriptTab = (v: Views): ScriptTab => v.tabs.find((t): t is ScriptTab => t.id === v.lastScript && t.kind === 'script')!;
export const activeTab = (v: Views): ViewTab => v.tabs.find((t) => t.id === v.active)!;
export const hashOf = (projectId: string, t: ViewTab) => `#/p/${projectId}/${t.kind === 'doc' ? `d/${t.docId}` : `s/${t.segmentId ?? ''}`}`;

export function activate(v: Views, id: string): Views {
  const t = v.tabs.find((x) => x.id === id);
  if (!t) return v;
  const recent = [id, ...(v.recent ?? [v.active, v.lastScript]).filter((x, i, all) => x !== id && all.indexOf(x) === i)];
  return { ...v, active: id, lastScript: t.kind === 'script' ? id : v.lastScript, recent };
}
export function patchScript(v: Views, id: string, patch: Partial<Omit<ScriptTab, 'id' | 'kind'>>): Views {
  return { ...v, tabs: v.tabs.map((t) => (t.id === id && t.kind === 'script' ? { ...t, ...patch } : t)) };
}

/**
 * The views after the address changed: a document gets its view (or shows the one it has); a segment is shown by the
 * script view in use, which from a document is the last one used. An address with neither changes nothing.
 */
export function applyAddress(v: Views, segmentId?: string, docId?: string): Views {
  if (docId) {
    const open = v.tabs.find((t) => t.kind === 'doc' && t.docId === docId);
    if (open) return v.active === open.id ? v : activate(v, open.id);
    const id = newTabId();
    // Beside the document used last; the first one comes after the first view, or while split away from the script in use.
    const docs = v.tabs.filter((t) => t.kind === 'doc');
    const last = [v.active, ...(v.recent ?? [])].map((x) => docs.find((t) => t.id === x)).find(Boolean) ?? docs[docs.length - 1];
    const groups = groupsOf(v);
    const free = groups.length > 1 ? groups.findIndex((g) => !g.some((t) => t.id === v.lastScript)) : -1;
    const after = last ?? (free < 0 ? v.tabs[0] : undefined);
    const tab = placed({ id, kind: 'doc', docId }, after ? groupOf(after) : free);
    const next = after ? v.tabs[v.tabs.indexOf(after) + 1] : undefined;
    return activate({ ...v, tabs: insert(v.tabs, tab, next?.id ?? null) }, id);
  }
  if (!segmentId) return v;
  const target = scriptTab(v);
  if (target.segmentId === segmentId) return v.active === target.id ? v : activate(v, target.id);
  return activate(patchScript(v, target.id, { segmentId, at: undefined }), target.id);
}

export const canClose = (v: Views, t: ViewTab) => t.kind === 'doc' || v.tabs.filter((x) => x.kind === 'script').length > 1;

/**
 * Closes views; the one in use passes to its right neighbour in the group, else to its left one, else to a view of
 * another group. The last script view stays.
 */
export function closeTabs(v: Views, ids: string[]): Views {
  let next = v;
  for (const id of ids) {
    const i = next.tabs.findIndex((t) => t.id === id);
    if (i < 0 || !canClose(next, next.tabs[i]!)) continue;
    const gone = next.tabs[i]!;
    const tabs = next.tabs.filter((t) => t.id !== id);
    const right = tabs[i], left = tabs[i - 1];
    const neighbour = [right, left].find((t) => t && groupOf(t) === groupOf(gone)) ?? right ?? left!;
    const recent = next.recent?.filter((x) => x !== id);
    let lastScript = next.lastScript;
    if (lastScript === id) {
      const script = (x?: string) => tabs.find((t) => t.id === x && t.kind === 'script');
      lastScript = (script(neighbour.id) ?? recent?.map(script).find(Boolean) ?? tabs.find((t) => t.kind === 'script'))!.id;
    }
    let after: Views = { tabs, active: next.active, lastScript, ...(recent ? { recent } : {}) };
    if (next.active === id) after = activate(after, neighbour.id);
    next = normalize(after);
  }
  return next;
}

/** The view before or after the shown one, around the ends. */
export function neighbourId(v: Views, step: 1 | -1): string {
  const i = v.tabs.findIndex((t) => t.id === v.active);
  return v.tabs[(i + step + v.tabs.length) % v.tabs.length]!.id;
}

const isPos = (p: unknown): p is Pos => !!p && typeof (p as Pos).segmentId === 'string' && Number.isFinite((p as Pos).scene) && Number.isFinite((p as Pos).ms);

/** Reads what was saved; anything unusable gives one empty script view. */
export function readViews(raw: string | null): SavedViews {
  const id = newTabId();
  const fresh: SavedViews = { tabs: [{ id, kind: 'script' }], active: id, lastScript: id, pos: {}, scroll: {} };
  try {
    const s = JSON.parse(raw ?? 'null') as SavedViews | null;
    const usable = (s?.tabs ?? []).filter((t) => t && typeof t.id === 'string' && (t.kind === 'script' || (t.kind === 'doc' && typeof t.docId === 'string')));
    const scripts = usable.filter((t) => t.kind === 'script');
    if (!s || !scripts.length) return fresh;
    const lastScript = scripts.some((t) => t.id === s.lastScript) ? s.lastScript : scripts[0]!.id;
    // Script views over the limit are dropped; the one in use stays.
    const kept = new Set([lastScript, ...scripts.map((t) => t.id).filter((x) => x !== lastScript).slice(0, MAX_SCRIPT_VIEWS - 1)]);
    const tabs = usable.filter((t) => t.kind === 'doc' || kept.has(t.id))
      .map((t) => placed(t, Number.isInteger(t.group) && t.group! >= 0 && t.group! < MAX_GROUPS ? t.group! : 0));
    const active = tabs.some((t) => t.id === s.active) ? s.active : lastScript;
    const recent = Array.isArray(s.recent) ? s.recent.filter((x) => tabs.some((t) => t.id === x)) : undefined;
    const views = normalize({ tabs, active, lastScript: tabs.find((t) => t.id === active)!.kind === 'script' ? active : lastScript, ...(recent ? { recent } : {}) });
    return {
      ...views,
      pos: Object.fromEntries(Object.entries(s.pos ?? {}).filter(([, p]) => isPos(p))),
      scroll: Object.fromEntries(Object.entries(s.scroll ?? {}).filter(([, n]) => Number.isFinite(n))),
    };
  } catch { return fresh; }
}

/** The shortcut that goes to the next view (Shift: the one before). Browsers keep Ctrl+Tab for their own tabs. */
export function switchStep(e: { code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, mac: boolean): 1 | -1 | 0 {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== (mac ? 'Tab' : 'KeyQ')) return 0;
  return e.shiftKey ? -1 : 1;
}

/** The widths of side by side columns after the divider before column `at` is moved by `dx`: none gets under `least`. */
export function moveDivider(widths: readonly number[], at: number, dx: number, least: number): number[] {
  const left = widths[at - 1]!, right = widths[at]!;
  // A column that is already narrower can only grow.
  const by = Math.max(Math.min(0, least - left), Math.min(dx, Math.max(0, right - least)));
  return widths.map((w, i) => (i === at - 1 ? w + by : i === at ? w - by : w));
}

// ---- the width of the tabs ------------------------------------------------------

/** What a tab would take to show its content: a script view has several paths, from the shortest to the fullest. */
export type TabNeed = number[];

/**
 * The widths of the tabs of a header `room` wide. When every tab fits with its shortest content, script views take
 * longer paths while there is room, and no tab is wider than what it shows. Otherwise the room is shared evenly: a
 * tab that needs less than its share has what it needs, and the longer ones are cut to the same width, never under
 * `least` (the header then scrolls).
 */
export function fitTabs(needs: readonly TabNeed[], room: number, least: number): number[] {
  const wanted = needs.map((n) => Math.max(least, n[0]!));
  let spare = room - wanted.reduce((a, b) => a + b, 0);
  if (spare < 0) {
    const order = wanted.map((_, i) => i).sort((a, b) => wanted[a]! - wanted[b]!);
    const widths = [...wanted];
    let left = room;
    order.forEach((i, k) => {
      const share = Math.floor(left / (order.length - k));
      widths[i] = Math.max(least, Math.min(wanted[i]!, share));
      left -= widths[i]!;
    });
    return widths;
  }
  // One step longer for each script view in turn.
  const at = needs.map(() => 0);
  for (let grew = true; grew;) {
    grew = false;
    needs.forEach((n, i) => {
      const next = n[at[i]! + 1];
      if (next === undefined) return;
      const w = Math.max(least, next), more = w - wanted[i]!;
      if (more > spare) return;
      spare -= more; wanted[i] = w; at[i] = at[i]! + 1; grew = true;
    });
  }
  return wanted;
}

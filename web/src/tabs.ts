// The open views of the Script View: views of the script, each with its own place, and documents. Pure, apart from storage.
import type { Pos } from './nav.ts';

/** The scene a script view shows: its number in the segment and its title. */
export interface TabScene { scene: number; label: string | null }
export type ViewTab = { id: string; kind: 'script'; segmentId?: string; at?: TabScene } | { id: string; kind: 'doc'; docId: string };
export type ScriptTab = Extract<ViewTab, { kind: 'script' }>;
/** `lastScript` is the script view shown, or the one to go back to from a document. There is always at least one. */
export interface Views { tabs: ViewTab[]; active: string; lastScript: string }
/** What is kept in the browser: the views, and each script view's playhead and scroll position. */
export interface SavedViews extends Views { pos: Record<string, Pos>; scroll: Record<string, number> }

export const newTabId = () => Math.random().toString(36).slice(2, 10);
/** Two parts of the script can be compared; more views would only confuse. */
export const MAX_SCRIPT_VIEWS = 2;
export const canAddScript = (v: Views) => v.tabs.filter((t) => t.kind === 'script').length < MAX_SCRIPT_VIEWS;
/** The order of the views: one script view at the left, the second at the right, the documents between them. */
export function arrange(tabs: ViewTab[]): ViewTab[] {
  const [first, ...rest] = tabs.filter((t) => t.kind === 'script');
  return [...(first ? [first] : []), ...tabs.filter((t) => t.kind === 'doc'), ...rest];
}

export const scriptTab = (v: Views): ScriptTab => v.tabs.find((t): t is ScriptTab => t.id === v.lastScript && t.kind === 'script')!;
export const activeTab = (v: Views): ViewTab => v.tabs.find((t) => t.id === v.active)!;
export const hashOf = (projectId: string, t: ViewTab) => `#/p/${projectId}/${t.kind === 'doc' ? `d/${t.docId}` : `s/${t.segmentId ?? ''}`}`;

export function activate(v: Views, id: string): Views {
  const t = v.tabs.find((x) => x.id === id);
  if (!t) return v;
  return { ...v, active: id, lastScript: t.kind === 'script' ? id : v.lastScript };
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
    const tab: ViewTab = { id: newTabId(), kind: 'doc', docId };
    const after = v.tabs.findIndex((t) => t.id === v.active) + 1;
    return { ...v, tabs: arrange([...v.tabs.slice(0, after), tab, ...v.tabs.slice(after)]), active: tab.id };
  }
  if (!segmentId) return v;
  const target = scriptTab(v);
  if (target.segmentId === segmentId) return v.active === target.id ? v : activate(v, target.id);
  return activate(patchScript(v, target.id, { segmentId, at: undefined }), target.id);
}

export const canClose = (v: Views, t: ViewTab) => t.kind === 'doc' || v.tabs.filter((x) => x.kind === 'script').length > 1;

/** Closes views; the one shown passes to its right neighbour, else to its left one. The last script view stays. */
export function closeTabs(v: Views, ids: string[]): Views {
  let next = v;
  for (const id of ids) {
    const i = next.tabs.findIndex((t) => t.id === id);
    if (i < 0 || !canClose(next, next.tabs[i]!)) continue;
    const tabs = next.tabs.filter((t) => t.id !== id);
    const neighbour = tabs[Math.min(i, tabs.length - 1)]!;
    const active = next.active === id ? neighbour.id : next.active;
    let lastScript = next.lastScript;
    if (lastScript === id) lastScript = (tabs.find((t) => t.id === active && t.kind === 'script') ?? tabs.find((t) => t.kind === 'script'))!.id;
    const shown = tabs.find((t) => t.id === active)!;
    next = { tabs: arrange(tabs), active, lastScript: shown.kind === 'script' ? shown.id : lastScript };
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
    const tabs = arrange(usable.filter((t) => t.kind === 'doc' || kept.has(t.id)));
    const active = tabs.some((t) => t.id === s.active) ? s.active : lastScript;
    return {
      tabs, active, lastScript: tabs.find((t) => t.id === active)!.kind === 'script' ? active : lastScript,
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

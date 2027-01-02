// Where a key leads, with no page and no React in it, so it can be tested on its own (Bible, section 13, Keyboard).
import { sameRow, type SongCue } from '../../../src/shared/lyrics.ts';

/** The parts of the script's page the keyboard goes to, in their order. */
export const SECTIONS = ['index', 'documents', 'script', 'timeline', 'assistants', 'characters', 'flagged', 'library', 'notes', 'menu'] as const;
export type Section = (typeof SECTIONS)[number];
type Step = 1 | -1;

/** The next part (or the one before), around the ends, passing over those not there. */
export function nextSection(from: Section, step: Step, there: (s: Section) => boolean): Section {
  const n = SECTIONS.length, at = SECTIONS.indexOf(from);
  for (let i = 1; i < n; i++) {
    const s = SECTIONS[(at + step * i + n * i) % n]!;
    if (there(s)) return s;
  }
  return from;
}

/**
 * The keys that go from part to part: Ctrl+Tab where the browser lets it through (an app window), since a browser's
 * tab keeps it for itself, and Option+Tab (Alt+Q where there is no Option key) everywhere. Shift goes back.
 */
export function sectionStep(e: { code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, mac: boolean): Step | 0 {
  if (e.metaKey || e.ctrlKey === e.altKey) return 0;
  if (e.code !== (e.ctrlKey || mac ? 'Tab' : 'KeyQ')) return 0;
  return e.shiftKey ? -1 : 1;
}

export type Arrow = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

/** A row of a tree as shown, top to bottom; `open` is null for a row that holds nothing. */
export interface TreeRow { level: number; open: boolean | null }

/**
 * In a tree, Up and Down go through the rows as shown: into an open row, past a closed one, and from a last child on to
 * what follows its parent. Right opens a closed row and enters an open one; Left closes an open row, and from any other
 * goes to its parent. A number is the row to go to.
 */
export function treeMove(rows: readonly TreeRow[], at: number, key: Arrow): number | 'toggle' | null {
  const row = rows[at];
  if (!row) return null;
  if (key === 'ArrowUp' || key === 'ArrowDown') { const to = at + (key === 'ArrowDown' ? 1 : -1); return rows[to] ? to : null; }
  if (key === 'ArrowRight') return row.open === false ? 'toggle' : row.open && (rows[at + 1]?.level ?? -1) > row.level ? at + 1 : null;
  if (row.open) return 'toggle';
  for (let i = at - 1; i >= 0; i--) if (rows[i]!.level < row.level) return i;
  return null;
}

/** In a grid filled row by row. Down from above a gap in the last row goes to its last item. */
export function gridMove(count: number, columns: number, at: number, key: Arrow): number | null {
  const to = at + { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[key];
  if (to >= 0 && to < count) return to;
  return key === 'ArrowDown' && Math.floor(at / columns) < Math.floor((count - 1) / columns) ? count - 1 : null;
}

interface LaneCue { laneId: string; startMs: number; lengthMs: number }
/** The cue of a lane under the playhead. */
export const cueAt = <T extends LaneCue>(cues: readonly T[], laneId: string, ms: number): T | undefined =>
  cues.find((c) => c.laneId === laneId && c.startMs <= ms && ms < c.startMs + c.lengthMs);
/** The cue of a lane that starts next after the playhead, or last before it. */
export function cueBeside<T extends LaneCue>(cues: readonly T[], laneId: string, ms: number, step: Step): T | undefined {
  const side = cues.filter((c) => c.laneId === laneId && (c.startMs - ms) * step > 0).sort((a, b) => (a.startMs - b.startMs) * step);
  return side[0];
}

/** A key that moves the selected cue along the timeline (by ms) or cuts off its beginning or end. Shift moves ten times as far, and changes what , and . write, so the key itself counts, too. */
export function editOf(e: { key: string; code: string; shiftKey: boolean }): number | 'start' | 'end' | null {
  const by = e.key === ',' || e.code === 'Comma' ? -1 : e.key === '.' || e.code === 'Period' ? 1 : 0;
  if (by) return by * (e.shiftKey ? 1000 : 100);
  const k = e.key.toLowerCase();
  return e.shiftKey ? null : k === 'i' ? 'start' : k === 'o' ? 'end' : null;
}

/** How far cues can move together to the left and to the right before one of them runs into a cue that stays. */
export function roomFor(cues: readonly SongCue[], ids: ReadonlySet<string>, maxMs: number): { lo: number; hi: number } {
  const members = cues.filter((c) => ids.has(c.id));
  let lo = -Math.min(...members.map((c) => c.startMs)), hi = maxMs - Math.max(...members.map((c) => c.startMs + c.lengthMs));
  for (const c of members) for (const o of cues) {
    if (ids.has(o.id) || !sameRow(o, c)) continue;
    if (o.startMs >= c.startMs + c.lengthMs) hi = Math.min(hi, o.startMs - (c.startMs + c.lengthMs));
    else if (o.startMs + o.lengthMs <= c.startMs) lo = Math.max(lo, o.startMs + o.lengthMs - c.startMs);
  }
  return { lo, hi };
}

/** What a key does to the cue under the playhead while the script is in use. */
export type CueAct = 'edit' | 'below' | 'above' | 'up' | 'down' | 'take' | 'takeBack' | 'record' | 'generate' | 'mute';
/** Recording and muting are on Ctrl with their letter, too, as on the timeline (not Cmd, whose letters are the system's). */
export function cueActOf(e: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): CueAct | null {
  const k = e.key.toLowerCase(), shift = e.shiftKey;
  if (e.metaKey || (e.altKey && e.ctrlKey)) return null;
  if (e.altKey) return shift ? null : k === 'arrowup' ? 'up' : k === 'arrowdown' ? 'down' : null;
  if (k === 'n' && !e.ctrlKey) return shift ? 'above' : 'below';
  if (k === 't' && !e.ctrlKey) return shift ? 'takeBack' : 'take';
  if (shift) return null;
  if (k === 'r') return 'record';
  if (k === 'm') return 'mute';
  return e.ctrlKey ? null : k === 'enter' ? 'edit' : k === 'g' ? 'generate' : null;
}

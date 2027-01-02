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

/**
 * In a grid, by where its items stand, whatever order fills it: Left and Right stay in the row, Up and Down go to the
 * nearest item of the next row, also from above a gap.
 */
export function gridMove(places: readonly { x: number; y: number }[], at: number, key: Arrow): number | null {
  const from = places[at];
  if (!from) return null;
  const [main, cross] = key === 'ArrowLeft' || key === 'ArrowRight' ? ['x', 'y'] as const : ['y', 'x'] as const;
  const step = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
  let best: number | null = null;
  places.forEach((p, i) => {
    const far = (p[main] - from[main]) * step, off = Math.abs(p[cross] - from[cross]);
    if (far <= 0 || (main === 'x' && off)) return;
    const b = best === null ? null : places[best]!;
    const bFar = b && (b[main] - from[main]) * step;
    if (!b || far < bFar! || (far === bFar && off < Math.abs(b[cross] - from[cross]))) best = i;
  });
  return best;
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

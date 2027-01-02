// Two script views side by side that show linked segments of two editions can be locked: the one not in use then follows the
// playhead of the other, cue by cue and into the next segments (Bible, section 5, Editions).
import { tr } from './i18n.ts';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './api.ts';
import { flatCues, posKey, type NavSegment, type Pos } from './nav.ts';
import type { PlaybackStore } from './playback.ts';

/** A segment (`from`), the one linked to it in the other edition (null: none), and its cues' pairs there. */
interface Pairs { from: string; edition: string; to: string | null; cues: Record<string, string> }

/** Where the other view goes: to the start of the cue paired with `cueId`, or with the nearest that has a pair, those before first. */
export function pairedPos(here: NavSegment, cueId: string, there: NavSegment, pairs: Record<string, string>): Pos | null {
  if (!cueId) return { segmentId: there.id, scene: 0, ms: 0 };
  const own = flatCues(here).map((f) => f.cue.id), theirs = new Map(flatCues(there).map((f) => [f.cue.id, f]));
  const at = own.indexOf(cueId);
  for (const id of at < 0 ? [] : [...own.slice(0, at + 1).reverse(), ...own.slice(at + 1)]) {
    const f = theirs.get(pairs[id] ?? '');
    if (f) return { segmentId: there.id, scene: f.scene, ms: f.cue.startMs };
  }
  return null;
}

export interface LinkedView { store: PlaybackStore; segmentId: string | undefined }

/**
 * Whether the lock is shown, and while it is closed, the following itself. `lead` is the script view in use, `other` the one
 * beside it, of another edition (null: there is none). `version` changes when the links may have.
 */
export function useLinkedViews(lead: LinkedView, other: (LinkedView & { editionId: string }) | null, locked: boolean, version: string): boolean {
  const mine = lead.store, its = other?.store ?? mine;
  const wanted = useSyncExternalStore(mine.subscribe, () => mine.wantedSegment() ?? '');
  const ready = useSyncExternalStore(mine.subscribe, () => mine.current()?.id ?? '');
  const cue = useSyncExternalStore(mine.subscribe, () => mine.currentCueId());
  const itsWanted = useSyncExternalStore(its.subscribe, () => its.wantedSegment() ?? '');
  const itsReady = useSyncExternalStore(its.subscribe, () => its.current()?.id ?? '');
  const edition = other?.editionId;
  // Locked, the playhead leads, also where it is ahead of its view (Follow off).
  const from = (locked && wanted) || lead.segmentId;
  const [pairs, setPairs] = useState<Pairs | null>(null);
  useEffect(() => {
    if (!from || !edition) return;
    let live = true;
    api<{ segmentId: string | null; cues: Record<string, string> }>('GET', `/api/segments/${from}/pairs?edition=${encodeURIComponent(edition)}`)
      .then((r) => { if (live) setPairs({ from, edition, to: r.segmentId, cues: r.cues }); })
      .catch(() => { if (live) setPairs(null); });
    return () => { live = false; };
  }, [from, edition, version]);

  useEffect(() => {
    if (!locked || !edition || !pairs?.to || pairs.edition !== edition || pairs.from !== wanted) return;
    if (itsWanted !== pairs.to) { its.jump(pairs.to); return; }
    const here = mine.current(), there = its.current();
    if (!here || !there) return; // loading
    const to = pairedPos(here, cue, there, pairs.cues);
    if (to && (!its.pos || posKey(its.pos) !== posKey(to))) its.seek(to);
  }, [locked, edition, pairs, wanted, ready, cue, itsWanted, itsReady, mine, its]);

  if (!edition || !pairs?.to || pairs.edition !== edition) return false;
  // While locked views are on their way to the next segments, the lock stays.
  return locked || (pairs.from === lead.segmentId && pairs.to === other?.segmentId);
}

/** The lock on the line between two linked views; `column` is the grid column right of that line. */
export function ViewLock({ column, locked, onToggle }: { column: number; locked: boolean; onToggle: () => void }) {
  const title = locked ? tr('Unlock: each view moves on its own') : tr('Lock: the linked segments move together');
  return (
    <button type="button" className={'view-lock' + (locked ? ' on' : '')} style={{ gridColumn: column }} aria-pressed={locked} aria-label={tr('Move the linked segments together')} title={title}
      onMouseDown={(e) => e.preventDefault() /* the keyboard stays in the script */} onClick={onToggle}>
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor" /><path d={locked ? 'M8 11V7a4 4 0 0 1 8 0v4' : 'M8 11V6a4 4 0 0 1 7.7-1.5'} />
      </svg>
    </button>);
}

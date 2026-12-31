// A new version of the app while it is open (Bible, decision log 2026-12-31): asked for every few seconds outside the live app, and by developers in it.
export interface Version { commit: string | null; /** The bundle the page loads now. */ entry: string | null }

/** Whether `now` is another version than the one the page started with. `mine`: the bundle this page runs. */
export function isNewVersion(start: Version, now: Version, mine: string): boolean {
  if (!now.entry) return false; // a build is being written
  return now.entry !== mine || (!!start.commit && !!now.commit && start.commit !== now.commit);
}

// ---- what an update must wait for --------------------------------------------------------------------------------

let holds = 0;
/** Something that a reload would cut off or lose begins; the answer ends it. */
export function holdUpdates(): () => void {
  holds++;
  let on = true;
  return () => { if (on) { on = false; holds--; } };
}

const TYPED = /^(text|search|email|url|tel|number|password|date|time)$/;
/** Someone is typing, or something holds updates back (a dialog, a recording, an upload). */
export function mustWait(): boolean {
  if (holds > 0) return true;
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.tagName === 'TEXTAREA' || a.isContentEditable || (a instanceof HTMLInputElement && TYPED.test(a.type)));
}

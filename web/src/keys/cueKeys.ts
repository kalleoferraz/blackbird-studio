// A key pressed on the script, on its way to the cue under the playhead (Bible, section 13, Keyboard). The cue answers it
// itself, since it knows what may be done to it and how its own menus do it.
import type { CueAct } from './moves.ts';

const CUE_KEY = 'rs-cue-key';
interface CueKey { act: CueAct; cueId: string; sceneId: string; viewId: string; done: boolean }

/** False when nothing could be done. */
export function sendCueKey(k: Omit<CueKey, 'done'>): boolean {
  const detail: CueKey = { ...k, done: false };
  window.dispatchEvent(new CustomEvent(CUE_KEY, { detail }));
  return detail.done;
}
/** `on` answers whether it took the key. Only the script view in use is asked: two may show the same cue. */
export function onCueKey(box: () => HTMLElement | null, on: (k: CueKey) => boolean): () => void {
  const hear = (e: Event) => {
    const k = (e as CustomEvent<CueKey>).detail;
    if (!k.done && box()?.closest<HTMLElement>('[data-view-id]')?.dataset.viewId === k.viewId) k.done = on(k);
  };
  window.addEventListener(CUE_KEY, hear);
  return () => window.removeEventListener(CUE_KEY, hear);
}

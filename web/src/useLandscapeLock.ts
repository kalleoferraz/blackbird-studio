import { useEffect } from 'react';

/**
 * While `on`, an Android phone is put into fullscreen and locked to landscape (the timeline only exists in landscape); when `on` ends, the lock
 * and the fullscreen are released. iOS/Safari cannot lock the orientation, so nothing happens there (the person rotates the phone as before).
 * The browser only allows this after a tap, so a timeline that was already open when the page loaded simply stays as it is.
 */
export function useLandscapeLock(on: boolean) {
  useEffect(() => {
    if (!on || !/Android/i.test(navigator.userAgent)) return;
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    if (!orientation?.lock) return;
    let locked = false, entered = false;
    (async () => {
      try {
        if (!document.fullscreenElement) { await document.documentElement.requestFullscreen(); entered = true; }
        await orientation.lock!('landscape');
        locked = true;
      } catch { /* not allowed (no recent tap, or unsupported): keep the current behaviour */ }
    })();
    return () => {
      try { if (locked) orientation.unlock(); } catch { /* ignore */ }
      if (entered && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [on]);
}

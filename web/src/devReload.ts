// On a developer's own computer the page reloads itself when a new build is in place, so it never shows an old bundle.
// Only on localhost; the hosted app does not poll. A reload waits while a text field has the focus (a cue being written).
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

export function watchForNewBuild(): void {
  if (!LOCAL.includes(location.hostname)) return;
  const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')?.src.split('/').pop();
  if (!mine) return;
  const editing = () => {
    const a = document.activeElement as HTMLElement | null;
    return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable);
  };
  const check = async () => {
    try {
      const r = await fetch('/build-id', { cache: 'no-store' });
      if (!r.ok) return;
      const { entry } = (await r.json()) as { entry: string | null };
      if (entry && entry !== mine && !editing()) location.reload();
    } catch { /* the server is restarting: try again */ }
  };
  setInterval(() => void check(), 1500);
}

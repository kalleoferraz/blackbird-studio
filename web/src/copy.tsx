// Copying to the clipboard, and its icon.

/** Also where the browser has no clipboard for the page, which is any http address but localhost. */
export async function copyText(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    document.body.removeChild(t);
  }
}

export const CopyIcon = ({ done }: { done?: boolean }) => (
  <svg className="copy-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
    {done ? <path d="m3.500 8.500 3 3 6-7" /> : <><rect x="5.500" y="5.500" width="8" height="9" rx="1.500" /><path d="M10.500 5.500v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h2" /></>}
  </svg>
);

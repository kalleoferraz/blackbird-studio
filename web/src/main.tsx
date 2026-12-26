import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';
import { watchForNewBuild } from './devReload.ts';
import { loadEnv } from './env.ts';

createRoot(document.getElementById('root')!).render(<App />);
watchForNewBuild();
void loadEnv();

// Service worker: lets Chrome install the app (desktop and Android). Skipped in the dev server.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    // Store this build's files now, while online, so the app opens offline later.
    void navigator.serviceWorker.ready.then((r) => r.active?.postMessage('precache'));
  });
}

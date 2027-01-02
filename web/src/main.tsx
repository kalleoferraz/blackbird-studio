import { createRoot } from 'react-dom/client';
import { loadLocale } from './i18n.ts';
import './styles.css';

// The language first: the app's files name their texts as they load.
void loadLocale().then(() => import('./App.tsx')).then(({ App }) => createRoot(document.getElementById('root')!).render(<App />));

// Service worker: lets Chrome install the app (desktop and Android). Skipped in the dev server.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    // Store this build's files now, while online, so the app opens offline later.
    void navigator.serviceWorker.ready.then((r) => r.active?.postMessage('precache'));
  });
}

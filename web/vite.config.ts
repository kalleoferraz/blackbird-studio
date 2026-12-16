import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

// Lists every built bundle file in precache.json, so the service worker can store them all for offline use,
// including the parts the app loads only when needed.
const precacheList = (): Plugin => ({
  name: 'precache-list',
  apply: 'build',
  generateBundle(_options, bundle) {
    const files = Object.keys(bundle).filter((f) => f.startsWith('assets/')).sort();
    this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify({ files }) });
  },
});

// The built app goes to ../public/app; Fastify serves the page at / and its files under /app/.
export default defineConfig({
  base: '/app/',
  plugins: [react(), precacheList()],
  // The audio worklet must stay a real file (a data: address is not allowed to run as a script).
  build: { outDir: '../public/app', emptyOutDir: true, sourcemap: false, assetsInlineLimit: (file) => (file.endsWith('recorder-worklet.js') ? false : undefined) },
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:3000' } },
});

import { readFileSync, readdirSync } from 'node:fs';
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

// The interface's texts in other languages stay files of their own, which the server hands out (src/server/locales.ts).
const localeFiles = (): Plugin => ({
  name: 'locale-files',
  apply: 'build',
  generateBundle() {
    const folder = new URL('./src/locales/', import.meta.url);
    for (const f of readdirSync(folder)) this.emitFile({ type: 'asset', fileName: `locales/${f}`, source: JSON.stringify(JSON.parse(readFileSync(new URL(f, folder), 'utf8'))) });
  },
});

// The built app goes to ../public/app; Fastify serves the page at / and its files under /app/.
export default defineConfig({
  base: '/app/',
  plugins: [react(), precacheList(), localeFiles()],
  // The audio worklet must stay a real file (a data: address is not allowed to run as a script).
  build: { outDir: '../public/app', emptyOutDir: true, sourcemap: false, assetsInlineLimit: (file) => (file.endsWith('recorder-worklet.js') ? false : undefined) },
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:3000', '/app/locales': 'http://127.0.0.1:3000' } },
});

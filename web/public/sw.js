// Blackbird Studio service worker: makes the app installable and lets it open and run offline.
// - The app shell: the page and every built bundle file (the list comes from /app/precache.json, written by the build),
//   so parts loaded on demand (the document editor) are there offline too.
// - Audio: a file (and its waveform) that was played while online is kept, so it plays again offline. Audio is never
//   downloaded ahead of time.
// The script's text and structure are not kept here but in the page's IndexedDB (web/src/offline).
const CACHE = 'blackbird-shell-v3';
const AUDIO = 'blackbird-audio';
const AUDIO_MAX = 400; // files kept; the oldest go first
const AUDIO_PATH = /^\/api\/assets\/[0-9A-HJKMNP-TV-Z]{26}\/(file|peaks)$/;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.add('/')).then(() => precache()).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== AUDIO).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

// The page asks after each load, so a new build's files are stored before the network goes away.
self.addEventListener('message', (event) => {
  if (event.data === 'precache') event.waitUntil(precache().catch(() => {}));
});

/** Stores every built file the list names that is not stored yet, and drops the files of older builds. */
async function precache() {
  const res = await fetch('/app/precache.json', { cache: 'no-store' });
  if (!res.ok) return;
  const files = (await res.json()).files.map((f) => `/app/${f}`);
  const cache = await caches.open(CACHE);
  const have = new Set((await cache.keys()).map((r) => new URL(r.url).pathname));
  await Promise.all(files.filter((f) => !have.has(f)).map((f) => cache.add(f).catch(() => {})));
  // The interface's texts keep their name when they change: the one in use is refreshed as it is loaded, below.
  const locales = ['en', 'es', 'de', 'pt'].map((l) => `/app/locales/${l}.json`);
  await Promise.all(locales.filter((f) => !have.has(f)).map((f) => cache.add(f).catch(() => {})));
  const wanted = new Set(files);
  await Promise.all([...have].filter((p) => p.startsWith('/app/assets/') && !wanted.has(p)).map((p) => cache.delete(p)));
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (AUDIO_PATH.test(url.pathname) && !url.searchParams.has('download')) { event.respondWith(audio(event, req, url)); return; }
  if (url.pathname.startsWith('/api/')) return;
  // Page loads: network first, the cached shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('/', copy)); return res; }).catch(() => caches.match('/').then((r) => r ?? Response.error())));
    return;
  }
  // Built bundle files have hashed names, so cache first is safe.
  if (url.pathname.startsWith('/app/assets/')) {
    event.respondWith(caches.match(req).then((hit) => hit ?? fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; })));
    return;
  }
  // Everything else (icons, logo, manifest) keeps its name when it changes: network first, cache when offline.
  if (url.pathname.startsWith('/app/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; }).catch(() => caches.match(req).then((r) => r ?? Response.error())));
  }
});

// ---- audio ------------------------------------------------------------------------------------

const storing = new Set();

/** Online: the server answers, and the whole file is stored once in the background. Offline: the stored file, cut to the range asked for. */
async function audio(event, req, url) {
  const key = url.pathname + url.search;
  try {
    const res = await fetch(req);
    if (res.ok) event.waitUntil(storeWhole(key, req.headers.has('range') || res.status !== 200 ? null : res.clone()));
    return res;
  } catch {
    const hit = await (await caches.open(AUDIO)).match(key);
    return hit ? withRange(req, hit) : Response.error();
  }
}

async function storeWhole(key, whole) {
  if (storing.has(key)) return;
  storing.add(key);
  try {
    const cache = await caches.open(AUDIO);
    if (await cache.match(key)) return;
    const res = whole ?? (await fetch(key, { credentials: 'same-origin' }));
    if (res.status !== 200) return;
    await cache.put(key, res);
    const keys = await cache.keys();
    for (const old of keys.slice(0, Math.max(0, keys.length - AUDIO_MAX))) await cache.delete(old);
  } catch { /* storage full or the network went away: it is stored on a later play */ } finally { storing.delete(key); }
}

/** An audio element asks for byte ranges: answer from the stored whole file. */
async function withRange(req, hit) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '');
  if (!range) return hit;
  const blob = await hit.blob();
  const size = blob.size;
  let start = range[1] === '' ? size - Number(range[2]) : Number(range[1]);
  let end = range[1] !== '' && range[2] !== '' ? Number(range[2]) : size - 1;
  start = Math.max(0, start); end = Math.min(end, size - 1);
  if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: { 'Content-Type': hit.headers.get('content-type') ?? 'audio/mpeg', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes' },
  });
}

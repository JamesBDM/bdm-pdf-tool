// Datum offline store (v3.49).
//
// Keeps a copy of Datum on the computer so it opens, marks up and saves PDFs
// with no internet. Online, the app itself always comes from the live site
// first, so a deploy still reaches people the next time they open Datum; this
// file does not need changing for a normal release.
//
// Change CACHE only when the library versions in LIBS change (they must match
// the <script> tags in BDM-PDF-Markup-Tool.html; tests/offline.test.mjs checks).
const CACHE = 'datum-offline-1';
const APP = 'BDM-PDF-Markup-Tool.html';
const LIBS = [
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
  'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js',
];
const EXTRAS = ['index.html', 'manifest.json', 'favicon.ico', 'icon-32.png', 'icon-64.png', 'icon-192.png', 'icon-512.png'];
const FONTS = 'https://fonts.googleapis.com/css2?family=Zilla+Slab:wght@500;600;700&family=Archivo:wght@400;500;600;700&family=Spline+Sans+Mono:wght@400;500;600&display=swap';
const SLOW_MS = 4000;   // on a bad connection, open the stored copy after this

const libUrls = new Set(LIBS);
const appUrl = new URL(APP, self.registration.scope).href;

async function store(cache, url, init) {
  const res = await fetch(url, Object.assign({ mode: 'cors', credentials: 'omit' }, init));
  if (!res.ok) throw new Error(url + ' ' + res.status);
  await cache.put(url, res);
}

async function storeFonts(cache) {
  await store(cache, FONTS);
  const css = await (await cache.match(FONTS)).text();
  // Latin only: the css lists a dozen alphabets Datum never shows.
  const latin = css.split('/* latin */').slice(1).map(b => (b.match(/url\((https:[^)]+)\)/) || [])[1]);
  await Promise.all([...new Set(latin.filter(Boolean))].map(u => store(cache, u)));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // All of these or not at all: a partial copy would fail when it's needed.
    const page = await fetch(appUrl, { cache: 'no-cache' });
    if (!page.ok) throw new Error('app page ' + page.status);
    await Promise.all([storePage(page), ...LIBS.map(u => store(cache, u))]);
    // Looks only, so a miss here doesn't stop offline use.
    await Promise.allSettled([storeFonts(cache), ...EXTRAS.map(u => store(cache, new URL(u, self.registration.scope).href))]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('datum-offline-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// The app page has a store of its own per version: datum-page-<time>. A new one
// is written whole before the old one goes, so there is always a complete copy.
// (Overwriting in place failed about half the time after an offline session:
// Chrome refuses the write with "Entry already exists".)
const PAGE = 'datum-page-';
const pageStores = async () => (await caches.keys()).filter(k => k.startsWith(PAGE)).sort();
async function storePage(res) {
  const old = await pageStores();
  const name = PAGE + Date.now();
  try { await (await caches.open(name)).put(appUrl, res); }
  catch (e) { await caches.delete(name); throw e; }
  for (const k of old) if (k !== name) await caches.delete(k);
}
async function storedPage() {
  for (const k of (await pageStores()).reverse()) {
    const hit = await (await caches.open(k)).match(appUrl);
    if (hit) return hit;
  }
  return null;
}

// Newest version first, stored copy if the network is down or slow. Failing to
// store a new version never stops that version being shown.
async function openPage(event, url, stored, keep) {
  const live = fetch(url, { cache: 'no-cache' }).then(res => {
    if (keep && res.ok && !res.redirected) event.waitUntil(keep(res.clone()).catch(e => console.warn('Could not store Datum:', e)));
    return res;
  });
  const settled = live.catch(() => null);
  event.waitUntil(settled);
  const res = await Promise.race([settled, new Promise(r => setTimeout(r, SLOW_MS, null))]);
  if (res && res.ok) return res;
  return (await stored()) || live;
}

async function storedFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request.url);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type !== 'opaque') await cache.put(request.url, res.clone());
  return res;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') {
    const page = url.origin + url.pathname;
    if (page === appUrl) event.respondWith(openPage(event, appUrl, storedPage, storePage));
    else if (page === self.registration.scope) {
      const front = new URL('index.html', page).href;
      event.respondWith(openPage(event, front, () => caches.match(front)));
    }
    return;
  }
  const isFont = url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
  const isCmap = url.href.startsWith('https://unpkg.com/pdfjs-dist@3.11.174/cmaps/');
  const isExtra = EXTRAS.some(f => url.origin + url.pathname === new URL(f, self.registration.scope).href);
  if (libUrls.has(url.href) || isFont || isCmap || isExtra) event.respondWith(storedFirst(request));
});

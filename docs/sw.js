/* Stamped by .github/scripts/pwa-build.py at deploy */
const BUILD = '__BUILD__';

const SHELL_CACHE = 'mommyship-shell-' + BUILD;
const RUNTIME_CACHE = 'mommyship-runtime-' + BUILD;
const GALAXY_CACHE = 'mommyship-galaxy';
const AUDIO_CACHE = 'mommyship-audio';
const KEEP = new Set([SHELL_CACHE, RUNTIME_CACHE, GALAXY_CACHE, AUDIO_CACHE]);

const GALAXY_LIST = '/galaxy/offline.json';
/* GitHub Pages also serves this at /galaxy; both share one saved copy */
const GALAXY_PAGE = '/galaxy.html';

/* The dev server has no precache.json */
const SHELL_FALLBACK = ['/', '/launch.html', '/manifest.webmanifest', '/galaxy.html'];

const PICKED_FONT = '/assets/fonts/OpenDyslexic-Regular.woff2';

const HTML_TIMEOUT_MS = 6000;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    /* Activation needs this list, so any failure but a 404 (dev server) aborts the install */
    const galaxyList = await fetch(GALAXY_LIST, { cache: 'no-store' });
    if (galaxyList.ok) {
      await cache.put(GALAXY_LIST, galaxyList.clone());
      const { build, files } = await galaxyList.json();
      if (build !== BUILD) throw new Error('galaxy list is from another build');
      await fetchReplacements(cache, files);
    } else if (galaxyList.status !== 404) throw new Error('galaxy list unavailable');
    let list = SHELL_FALLBACK;
    try {
      const res = await fetch('/precache.json', { cache: 'no-store' });
      if (res.ok) list = (await res.json()).files;
    } catch (e) { /* dev server */ }
    /* Not addAll: one bad URL fails its whole batch */
    await Promise.all(list.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (res.ok) { await cache.put(url, res); return; }
      } catch (e) { /* fall through */ }
      const previous = await caches.match(url);
      if (previous) await cache.put(url, previous);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    /* Absent from precache.json, so a picked font carries over here */
    const font = await caches.match(PICKED_FONT);
    if (font) await (await caches.open(SHELL_CACHE)).put(PICKED_FONT, font);
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith('mommyship-') && !KEEP.has(n)).map((n) => caches.delete(n)));
    const stale = await sweepGalaxyCache();
    await self.clients.claim();
    for (const client of await self.clients.matchAll()) client.postMessage({ type: 'GALAXY_UPDATED', stale });
  })());
});

/* Mirrored in pwa.js; pwa-build.py writes the same 12 hex digits */
async function contentHash(res) {
  const digest = await crypto.subtle.digest('SHA-256', await res.arrayBuffer());
  return Array.from(new Uint8Array(digest, 0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
}

/* Staged in the shell cache, so activation never waits on downloads */
async function fetchReplacements(shell, files) {
  const galaxy = await caches.open(GALAXY_CACHE);
  const paths = new Set((await galaxy.keys()).map((key) => new URL(key.url).pathname));
  const lastList = await galaxy.match(GALAXY_LIST);
  const complete = !!lastList && (await lastList.json()).files.every((f) => paths.has(f.url));
  /* A complete offline copy takes every new file; a partial one, only scripts its saved code needs to start */
  const wanted = ({ url, map, onDemand }) => complete || (!onDemand && url.endsWith('.js') && paths.has(map ? '/galaxy/galaxy-ui.js' : '/galaxy/galaxy.js'));
  for (const file of files) {
    const { url, hash } = file, saved = await galaxy.match(url);
    if (saved ? await contentHash(saved) === hash : !wanted(file)) continue;
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) await shell.put(url, res);
    } catch (e) { /* sweep evicts old copies */ }
  }
}

/* Returns every stale path the build still lists, replaced or not: an open page may hold the old copy */
async function sweepGalaxyCache() {
  const shell = await caches.open(SHELL_CACHE);
  const saved = await shell.match(GALAXY_LIST);
  if (!saved) return [];
  const listCopy = saved.clone();
  const hashes = new Map((await saved.json()).files.map((f) => [f.url, f.hash]));
  const cache = await caches.open(GALAXY_CACHE);
  const stale = [];
  /* One at a time: a fully downloaded map is about 20 MB */
  for (const key of await cache.keys()) {
    if (key.url.endsWith(GALAXY_LIST)) continue;
    const path = new URL(key.url).pathname;
    const hit = await cache.match(key);
    if (hit && hashes.has(path) && await contentHash(hit) === hashes.get(path)) continue;
    await cache.delete(key);
    if (!hashes.has(path)) continue;
    stale.push(path);
    const replacement = await shell.match(path);
    if (replacement && await contentHash(replacement.clone()) === hashes.get(path)) await cache.put(path, replacement);
  }
  for (const [path, hash] of hashes) {
    if (await cache.match(path)) continue;
    const added = await shell.match(path);
    if (added && await contentHash(added.clone()) === hash) await cache.put(path, added);
  }
  await cache.put(GALAXY_LIST, listCopy);
  return stale;
}

/* Instant navigation fetches pages with a plain Accept, so the path counts too */
const isHTML = (req, path) => req.mode === 'navigate' || /\/$|\.html$/.test(path)
  || (req.headers.get('accept') || '').includes('text/html');
const isAudio = (path) => /\.(ogg|mp3|wav|m4a|opus)$/i.test(path);
const isGalaxyStatic = (path) => (path.startsWith('/galaxy/') && !isAudio(path)) || path.startsWith('/vendor/');
/* Unhashed code goes network-first, so new pages never pair with old code */
const isGalaxyCode = (path) => path.startsWith('/galaxy/') && /\.(js|css|json)$/.test(path);
const isSiteCode = (path) => path.startsWith('/javascripts/') || path.startsWith('/stylesheets/') || path.startsWith('/cuckblox/');
const isPageText = (path) => /\.(md|txt)$/.test(path);
const isImmutable = (path) => path.startsWith('/assets/javascripts/') || path.startsWith('/assets/stylesheets/')
  || path.startsWith('/assets/fonts/') || path.startsWith('/assets/icons/');

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  if (path === '/galaxy') { event.respondWith(networkFirst(event, SHELL_CACHE, true, new Request(GALAXY_PAGE))); return; }
  /* Never cached: a stale latest.zip outlives a version bump */
  if (path.startsWith('/downloads/') || path.startsWith('/assets/rules/')) return;

  if (isAudio(path)) { event.respondWith(audioResponse(event)); return; }
  if (isHTML(req, path)) { event.respondWith(networkFirst(event, SHELL_CACHE, true)); return; }
  if (isGalaxyCode(path)) { event.respondWith(networkFirst(event, GALAXY_CACHE, false).then(mustRevalidate)); return; }
  if (isGalaxyStatic(path)) { event.respondWith(cacheFirst(event, GALAXY_CACHE).then(mustRevalidate)); return; }
  if (isSiteCode(path) || isPageText(path)) { event.respondWith(networkFirst(event, SHELL_CACHE, false).then(mustRevalidate)); return; }
  if (isImmutable(path)) { event.respondWith(cacheFirst(event, SHELL_CACHE)); return; }
  event.respondWith(staleWhileRevalidate(event, RUNTIME_CACHE));
});

/* GitHub Pages lets browsers reuse a file for 10 minutes, which mixes old files into a fresh build */
const fetchFresh = (req, init) => fetch(req, { ...init, cache: req.cache === 'default' ? 'no-cache' : req.cache });

/* Chromium reuses a script from memory without asking the worker unless the response says no-cache */
function mustRevalidate(res) {
  if (!res.ok || res.redirected) return res;
  const headers = new Headers(res.headers);
  headers.set('Cache-Control', 'no-cache');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function cacheKey(req) {
  if (!req.url.includes('?')) return req;
  return new Request(req.url.split('?')[0], { headers: req.headers, mode: 'same-origin' });
}

async function fromAnyCache(req) {
  return (await caches.match(cacheKey(req))) || null;
}

/* waitUntil: the worker may be killed once respondWith settles */
function store(event, cacheName, req, res) {
  event.waitUntil(caches.open(cacheName).then((c) => c.put(cacheKey(req), res)).catch(() => {}));
}

async function networkFirst(event, cacheName, offlinePage, req = event.request) {
  if (!navigator.onLine) {
    const hit = await fromAnyCache(req);
    if (hit) return hit;
  }
  try {
    const res = await fetchWithTimeout(req, HTML_TIMEOUT_MS);
    if (res.ok) store(event, cacheName, req, res.clone());
    return res;
  } catch {
    const hit = await fromAnyCache(req);
    if (hit) return hit;
  }
  /* Timed out with nothing cached: a slow answer beats none */
  try {
    const res = await fetchFresh(req);
    if (res.ok) store(event, cacheName, req, res.clone());
    return res;
  } catch (e) {
    if (offlinePage) return offlineResponse();
    throw e;
  }
}

async function cacheFirst(event, cacheName) {
  const req = event.request;
  /* The offline download asks with no-store to replace a stale copy */
  const hit = req.cache === 'no-store' && navigator.onLine ? null : await fromAnyCache(req);
  if (hit) return hit;
  const res = await fetchFresh(req);
  if (res.ok) store(event, cacheName, req, res.clone());
  return res;
}

async function staleWhileRevalidate(event, cacheName) {
  const req = event.request;
  const hit = await fromAnyCache(req);
  const refresh = fetchFresh(req).then((res) => {
    if (res.ok) store(event, cacheName, req, res.clone());
    return res;
  }).catch(() => null);
  if (hit) { event.waitUntil(refresh); return hit; }
  const res = await refresh;
  if (res) return res;
  return Response.error();
}

function fetchWithTimeout(req, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  return fetchFresh(req, { signal: ctl.signal }).finally(() => clearTimeout(timer));
}

/* <audio> asks in byte ranges, which the Cache API can't store, so one full download answers them all */
const audioFills = new Map();
/* Bytes ahead of the download that a request waits for */
const FILL_REACH = 512 * 1024;

async function audioResponse(event) {
  const req = event.request;
  const url = req.url;
  const range = parseRange(req.headers.get('range'));
  try {
    const cache = await caches.open(AUDIO_CACHE);
    let fill = audioFills.get(url);
    if (!fill) {
      const full = await cache.match(url);
      if (full) return range ? await audioSlice(full, range) : full;
      fill = audioFills.get(url) || startFill(event, cache, url);
    }
    if (!(await fill.ready)) return await passthrough(req);
    const span = range ? resolveRange(range, fill.total) : { start: 0, end: fill.total - 1 };
    if (!span) return unsatisfiable(fill.total);
    if (span.start > fill.received + FILL_REACH) return await passthrough(req);
    const body = fillStream(fill, span.start, span.end);
    if (!range) return new Response(body, { headers: { 'Content-Type': fill.type, 'Content-Length': String(fill.total) } });
    return new Response(body, { status: 206, headers: rangeHeaders(fill.type, span.start, span.end, fill.total) });
  } catch (e) {
    return Response.error();
  }
}

/* `ready` resolves to the fill, or to null when the response isn't a plain 200 of known length */
function startFill(event, cache, url) {
  const fill = { chunks: [], received: 0, total: 0, type: 'audio/ogg', failed: false, wake: [] };
  const wakeAll = () => { for (const wake of fill.wake.splice(0)) wake(); };
  let settle;
  fill.ready = new Promise((resolve) => { settle = resolve; });
  audioFills.set(url, fill);
  event.waitUntil((async () => {
    try {
      const res = await fetch(url);
      const total = Number(res.headers.get('content-length'));
      if (res.status !== 200 || !(total > 0) || res.headers.get('content-encoding')) {
        if (res.body) res.body.cancel().catch(() => {});
        settle(null);
        return;
      }
      fill.total = total;
      fill.type = res.headers.get('content-type') || fill.type;
      settle(fill);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        fill.chunks.push(value);
        fill.received += value.byteLength;
        wakeAll();
      }
      if (fill.received !== total) throw new Error('audio download cut short');
      const blob = new Blob(fill.chunks, { type: fill.type });
      await cache.put(url, new Response(blob, { headers: { 'Content-Type': fill.type, 'Content-Length': String(total) } })).catch(() => {});
    } catch (e) {
      fill.failed = true;
      settle(null);
    } finally {
      audioFills.delete(url);
      wakeAll();
    }
  })());
  return fill;
}

/* One chunk per pull, so a paused element holds nothing extra */
function fillStream(fill, start, end) {
  let at = start;
  let index = 0;
  let base = 0;
  let cancelled = false;
  return new ReadableStream({
    async pull(controller) {
      while (at >= fill.received && !fill.failed && !cancelled) await new Promise((wake) => fill.wake.push(wake));
      if (cancelled) return;
      if (at >= fill.received) {
        controller.error(new Error('audio download failed'));
        return;
      }
      while (base + fill.chunks[index].byteLength <= at) base += fill.chunks[index++].byteLength;
      const chunk = fill.chunks[index];
      const piece = chunk.subarray(at - base, Math.min(chunk.byteLength, end + 1 - base));
      controller.enqueue(piece);
      at += piece.byteLength;
      if (at > end) controller.close();
    },
    cancel() {
      cancelled = true;
    }
  });
}

/* Rewrapped: Chrome refuses a media element whose ranges mix worker responses with network ones */
async function passthrough(req) {
  const res = await fetch(req);
  if (!res.body) return res;
  const headers = new Headers(res.headers);
  /* The body arrives already decoded */
  if (headers.has('content-encoding')) {
    headers.delete('content-encoding');
    headers.delete('content-length');
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/* Either side is null when left open; a null start means a suffix range */
function parseRange(header) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m || (!m[1] && !m[2])) return null;
  return { start: m[1] ? parseInt(m[1], 10) : null, end: m[2] ? parseInt(m[2], 10) : null };
}

function resolveRange(range, total) {
  if (range.start === null) return range.end > 0 ? { start: Math.max(0, total - range.end), end: total - 1 } : null;
  const end = range.end === null ? total - 1 : Math.min(range.end, total - 1);
  return range.start > end ? null : { start: range.start, end };
}

const unsatisfiable = (total) => new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + total } });

/* A Blob slice can stay on disk, so a seek never reads the whole file into memory */
async function audioSlice(full, range) {
  const blob = await full.blob();
  const span = resolveRange(range, blob.size);
  if (!span) return unsatisfiable(blob.size);
  const type = full.headers.get('Content-Type') || 'audio/ogg';
  return new Response(blob.slice(span.start, span.end + 1), { status: 206, headers: rangeHeaders(type, span.start, span.end, blob.size) });
}

function rangeHeaders(type, start, end, total) {
  return {
    'Content-Type': type,
    'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes'
  };
}

function offlineResponse() {
  const html = '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline</title>'
    + '<style>html{background:#0d0d1a;color:#fffaff;font-family:system-ui,sans-serif}'
    + 'body{display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:1rem}'
    + 'a{color:#F679E5}</style></head><body><div><h1>Offline</h1>'
    + '<p>This page isn’t saved on this device yet.</p><p><a href="/">Back to the rules</a></p></div></body></html>';
  return new Response(html, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

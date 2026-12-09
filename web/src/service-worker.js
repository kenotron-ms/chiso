// Only immutable application code and the unpersonalized shell belong here.
// Data, credentials, streams and mutations always go to their real transports.
const manifest = self.__WB_MANIFEST;
const scope = new URL(self.registration.scope);
const entries = manifest.map(entry => ({...entry, url:new URL(entry.url, scope).href}));
const core = new Set(__SHELL_CORE_ASSETS__.map(path => new URL(path, scope).href));
const installEntries = entries.filter(entry => core.has(entry.url));
const shellURL = new URL('index.html', scope).href;
const prefix = `chiso-shell:${scope.pathname}:`;
const cacheNameReady = crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(manifest)))
  .then(bytes => prefix + __SHELL_WORKER_REVISION__ + ':' + Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2,'0')).join(''));
const stateCacheName = `chiso-shell-state:${scope.pathname}`;
const activeKey = new URL('.chiso-shell-active',scope).href;
const pendingKey = new URL('.chiso-shell-pending',scope).href;
const allowed = new Set(entries.map(entry => entry.url));
const marker = '<meta name="chiso-app-shell" content="1"';
function matchesBuild(text) {
  return text.includes(marker) && entries.some(asset =>
    /\/assets\/index-[^/]+\.js$/.test(asset.url) && text.includes(new URL(asset.url).pathname.slice(scope.pathname.length)));
}
function olderAppShell(text, response) {
  // Older published shells predate our marker. Recognize their actual app
  // element and module entry, while preserving redirected/login documents.
  return !response.redirected && /<(?:mux-app|chiso-app)(?:\s|>)/.test(text) &&
    /<script\b[^>]*\btype=["']module["']/.test(text);
}

async function network(request, timeout = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try { return await fetch(request, {signal:controller.signal, cache:'no-store'}); }
  finally { clearTimeout(timer); }
}

async function assetResponse(entry, provided) {
  const response = provided || await network(new Request(entry.url === shellURL ? scope.href : entry.url, {redirect:'error'}));
  if (!response.ok || response.type === 'opaque') throw Error('Shell asset unavailable');
  const html = response.headers.get('content-type')?.includes('text/html');
  if (entry.url === shellURL) {
    const text = await response.clone().text();
    // A login page or HTML from a different deployment cannot install.
    if (!html || !matchesBuild(text)) {
      throw Error('Shell version unavailable');
    }
  } else {
    const type = response.headers.get('content-type') || '';
    if (html || (entry.url.endsWith('.js') ? !/(?:java|ecma)script/.test(type) : !type.includes('text/css'))) throw Error('Asset returned an unexpected content type');
  }
  return response;
}
async function completeShell(cache) {
  try {return (await Promise.all(installEntries.map(entry=>cache.match(entry.url)))).every(Boolean);}
  catch {return false;}
}
async function repairShell(response) {
  let cache;
  try {cache=await caches.open(await cacheNameReady);} catch {return response;}
  await Promise.all(installEntries.map(async entry=>{
    let saved;
    try {saved=await cache.match(entry.url);} catch { /* Network still works without storage. */ }
    if(saved && entry.url!==shellURL)return;
    const asset=await assetResponse(entry,entry.url===shellURL ? response.clone() : undefined);
    await cache.put(entry.url,asset).catch(()=>undefined);
  }));
  await cache.put(new URL('.chiso-shell-ready',scope).href,new Response('ready')).catch(()=>undefined);
  try {
    const state=await caches.open(stateCacheName);
    await state.put(activeKey,new Response(await cacheNameReady));
  } catch { /* Storage limits cannot break an online page. */ }
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cacheName = await cacheNameReady;
    const cache = await caches.open(cacheName);
    try {
      const state = await caches.open(stateCacheName);
      const active = await (await state.match(activeKey))?.text();
      const pending = await (await state.match(pendingKey))?.text();
      // Keep active + prior waiting + this candidate. Older completed or
      // interrupted candidates cannot accumulate across repeated deployments.
      // An older worker without this metadata is preserved until activation.
      if (active || !self.registration.active) {
        for (const key of await caches.keys()) if (key.startsWith(prefix) && ![active,pending,cacheName].includes(key)) await caches.delete(key);
      }
      // Four concurrent requests and a finite manifest bound installation work.
      let next = 0;
      await Promise.all(Array.from({length:4}, async () => {
        while (next < installEntries.length) {
          const entry = installEntries[next++];
          const response = await assetResponse(entry);
          await cache.put(entry.url, response);
        }
      }));
      await cache.put(new URL('.chiso-shell-ready',scope).href, new Response('ready'));
      await state.put(pendingKey,new Response(cacheName));
    } catch (error) {
      // Never remove an active build when an update is interrupted.
      await caches.delete(cacheName);
      throw error;
    }
    // No skipWaiting: existing pages retain their code and unsent drafts.
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cacheName = await cacheNameReady;
    const state = await caches.open(stateCacheName);
    await state.put(activeKey,new Response(cacheName));
    const pending = await (await state.match(pendingKey))?.text();
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName && key !== pending) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

function unavailable() {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Chiso is offline</title><body><main><h1>Chiso is offline</h1><p>A saved copy of Chiso is not available in this browser. Connect, then choose Try again.</p><button onclick="location.reload()">Try again</button></main></body></html>`, {status:503, headers:{'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store'}});
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== scope.origin) return;
  // Match only this mount's document, never /auth, API routes or other mounts.
  if (request.mode === 'navigate' && (url.pathname === scope.pathname || url.href.split('?')[0] === shellURL)) {
    event.respondWith((async () => {
      try {
        const response = await network(request, 3000);
        // An active build must not load a newer schema before its whole shell
        // installs: offline fallback must read the same drafts that page wrote.
        if (response.ok && response.headers.get('content-type')?.includes('text/html')) {
          const text = await response.clone().text();
          if (!text.includes(marker)) {
            if (!olderAppShell(text,response)) return response;
          } else if (matchesBuild(text)) return await repairShell(response);
        } else if (response.status < 500 || response.headers.get('content-type')?.includes('text/html')) {
          // Auth denials, redirects and authentication-backend HTML are authoritative.
          return response;
        }
      } catch { /* A missing network may use this installed build's shell. */ }
      try {const cache=await caches.open(await cacheNameReady);if(await completeShell(cache))return await cache.match(shellURL) || unavailable();} catch { /* Cache denied or removed. */ }
      return unavailable();
    })());
  } else if (allowed.has(url.href) && url.href !== shellURL) {
    event.respondWith((async () => {
      let cache,saved;
      try {cache=await caches.open(await cacheNameReady);saved=await cache.match(url.href);} catch { /* Online requests remain usable without CacheStorage. */ }
      if (saved) return saved;
      const response = await fetch(request);
      // Lazy assets come only from this finite build manifest (at most32MiB).
      // Redirects, login HTML and all API requests remain outside this cache.
      const type = response.headers.get('content-type') || '';
      if (cache && response.ok && !response.redirected && (url.pathname.endsWith('.js') ? /(?:java|ecma)script/.test(type) : type.includes('text/css'))) {
        event.waitUntil(cache.put(url.href,response.clone()).catch(() => undefined));
      }
      return response;
    })());
  }
});

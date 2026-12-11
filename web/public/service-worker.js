const mount = new URL(self.registration.scope).pathname;
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) {
    if (name.startsWith(`chiso-shell:${mount}:`) || name === `chiso-shell-state:${mount}`) await caches.delete(name);
  }
  await self.clients.claim();
})()));
// Intentionally no fetch handler, cache, or background replay. Keep this small
// worker at the legacy URL so already installed clients can upgrade in place.

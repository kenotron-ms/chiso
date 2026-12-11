import { BASE_PATH } from './base-path.js';

// Install the network-only replacement at the legacy URL to retire old workers.
// Ephemeral review tunnels do not accumulate registrations or caches.
export function registerServiceWorker(): void {
  if (BASE_PATH.startsWith('/t/') || !('serviceWorker' in navigator)) return;
  const register = () => {
    void navigator.serviceWorker.register(BASE_PATH + 'service-worker.js', {scope:BASE_PATH, updateViaCache:'none'}).catch(() => {
      // Storage restrictions and unsupported wrappers keep normal network use.
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, {once:true});
}

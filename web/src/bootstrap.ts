import { initializeOfflineScope } from './lib/offline-scope.js';
import { BASE_PATH } from './lib/base-path.js';

// A manifest ID resolves against the origin, unlike its start/scope URLs.
// Pass the browser's mount explicitly when a proxy strips it from requests.
if (BASE_PATH !== '/') {
  const manifest=document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if(manifest) manifest.href=BASE_PATH+'manifest.webmanifest?mount='+encodeURIComponent(BASE_PATH);
}

// Resolve account/host identity before any private view or store is imported.
void initializeOfflineScope().then(async allowed => {
  if (allowed) await import('./app.js');
  else {
    const app = document.querySelector('chiso-app');
    if (!app) return;
    const message = document.createElement('p');
    message.textContent = 'Sign in to read your saved chats.';
    const link = document.createElement('a');
    link.href = BASE_PATH + 'auth/login';
    link.textContent = 'Sign in';
    app.replaceChildren(message, link);
  }
});

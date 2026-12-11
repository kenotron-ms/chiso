import { BASE_PATH } from './lib/base-path.js';

// A manifest ID resolves against the origin, unlike its start/scope URLs.
// Pass the browser's mount explicitly when a proxy strips it from requests.
if (BASE_PATH !== '/') {
  const manifest=document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if(manifest) manifest.href=BASE_PATH+'manifest.webmanifest?mount='+encodeURIComponent(BASE_PATH);
}

void import('./app.js');

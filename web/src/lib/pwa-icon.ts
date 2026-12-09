import { apiPath, BASE_PATH } from './base-path.js';

// Keep in sync with pwaIconArtworkRevision in internal/server/pwa_icon.go.
const artworkRevision = 4;

export function appIconImage(backdrop: string, filename: string, theme = 'neutral'): string {
  const family = backdrop === 'none' ? `themes/${encodeURIComponent(theme)}` : `backdrops/${encodeURIComponent(backdrop)}`;
  return apiPath(`/pwa/${family}/${filename}?art=${artworkRevision}`);
}

/** Refresh the page's identity hints when the server backdrop changes. */
export function applyPWAIconLinks(backdrop: string, theme: string): void {
  const version = encodeURIComponent(`${backdrop}.${theme}.${artworkRevision}`);
  const links: Array<[string, string]> = [
    ['link[rel="manifest"]', `manifest.webmanifest?v=${version}&mount=${encodeURIComponent(BASE_PATH)}`],
    ['link[rel="icon"][type="image/png"]', `favicon-32.png?v=${version}`],
    ['link[rel="apple-touch-icon"]', `apple-touch-icon.png?v=${version}`],
  ];
  for (const [selector, href] of links) {
    document.querySelector<HTMLLinkElement>(selector)?.setAttribute('href', apiPath(`/${href}`));
  }
}

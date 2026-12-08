import { BASE_PATH } from './base-path.js';

const identityKey = `chiso.offline.identity:${BASE_PATH}`;
const prefix = `chiso.offline.data:${BASE_PATH}:`;
let identity = '';
let migrateLegacy = false;
let confirmedThisVisit = false;
const unconfirmed = `unconfirmed-${crypto.randomUUID()}`;
try { identity = localStorage.getItem(identityKey) || ''; } catch { /* Storage is optional. */ }

/** The server has one OS account; its opaque identity also separates host/data roots. */
export function offlineStorageKey(key:string, legacyKey?:string):string {
  const scoped = `${prefix}${identity || unconfirmed}:${key}`;
  // One-time root/local migration preserves drafts from builds predating identity.
  // Remote or prefixed legacy keys are ambiguous and are retained, never adopted.
  if (migrateLegacy && legacyKey) {
    try {
      const previous = localStorage.getItem(legacyKey);
      if (previous !== null && localStorage.getItem(scoped) === null) {
        localStorage.setItem(scoped, previous);
        localStorage.removeItem(legacyKey);
      }
    } catch { /* Keep the original if migration cannot be stored. */ }
  }
  return scoped;
}
export function hasOfflineIdentity():boolean { return !!identity; }
export function isOfflineScopeConfirmed():boolean {return confirmedThisVisit;}

export function clearOfflineState():void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
    localStorage.removeItem(identityKey);
  } catch { /* Storage can be disabled. */ }
  identity = '';
  confirmedThisVisit = false;
}

export async function initializeOfflineScope():Promise<boolean> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch(BASE_PATH + 'api/offline-scope', {cache:'no-store', redirect:'error', signal:controller.signal});
    if (response.status === 401 || response.status === 403) { clearOfflineState(); return false; }
    if (!response.ok) return true;
    const result:unknown = await response.json();
    const next = (result as {scope?:unknown})?.scope;
    if (typeof next !== 'string' || !/^[a-f0-9]{64}$/.test(next)) return true;
    migrateLegacy = !identity && BASE_PATH === '/';
    if (identity && identity !== next) clearOfflineState();
    identity = next;
    confirmedThisVisit = true;
    try { localStorage.setItem(identityKey, identity); } catch { /* Memory-only use remains available. */ }
  } catch { /* Offline may use only its previously confirmed identity. */ }
  finally { window.clearTimeout(timer); }
  return true;
}

// Other tabs must discard in-memory private views after logout or identity change.
window.addEventListener('storage', event => {
  if ((event.key === identityKey && event.newValue !== identity) || event.key === null) window.location.replace(BASE_PATH);
});

import { BASE_PATH } from './base-path.js';

const identityKey = `chiso.offline.identity:${BASE_PATH}`;
const prefix = `chiso.offline.data:${BASE_PATH}:`;
let identity = '';
let migrateLegacy = false;
let confirmedThisVisit = false;
let attempted = false;
let scopeFlight:Promise<boolean> | undefined;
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
  migrateLegacy = false;
  confirmedThisVisit = false;
}

export function initializeOfflineScope():Promise<boolean> {
  scopeFlight ??= probeOfflineScope().finally(()=>{scopeFlight=undefined;});
  return scopeFlight;
}
async function probeOfflineScope():Promise<boolean> {
  const recovering=attempted;
  attempted=true;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 1500);
  const denied = () => {
    clearOfflineState();
    if (recovering) window.location.replace(BASE_PATH);
    return false;
  };
  try {
    const response = await fetch(BASE_PATH + 'api/offline-scope', {cache:'no-store', redirect:'error', signal:controller.signal});
    if (response.status === 401 || response.status === 403) return denied();
    if (response.status === 404 || response.status === 410) {
      // A pre-feature backend cannot confirm the namespace. Its existing
      // protected config route must still authorize this browser before any
      // saved private view can hydrate. Never turn a login response into data.
      const access=await fetch(BASE_PATH+'api/config',{cache:'no-store',redirect:'manual',signal:controller.signal});
      const permanent=['authentication','permission'].includes(access.headers.get('X-Chiso-Error-Code') || '');
      if([401,403].includes(access.status)||access.type==='opaqueredirect'||permanent||
          access.ok&&!access.headers.get('content-type')?.includes('application/json')) return denied();
      await access.body?.cancel();
      return true;
    }
    if (!response.ok) return true;
    const result:unknown = await response.json();
    const next = (result as {scope?:unknown})?.scope;
    if (typeof next !== 'string' || !/^[a-f0-9]{64}$/.test(next)) return true;
    // A document opened without confirmed identity keeps its memory-only
    // namespace. Adopting a later identity would strand its current drafts.
    if (recovering && !identity) return true;
    migrateLegacy ||= !identity && BASE_PATH === '/';
    if (identity && identity !== next) {
      clearOfflineState();
      if(recovering) {
        try {localStorage.setItem(identityKey,next);} catch { /* Reload confirms without storage. */ }
        window.location.replace(BASE_PATH);
        return false;
      }
    }
    // A closing document with no trusted identity may have retained its draft
    // under a nonce. Those keys can never be adopted by another document.
    try {for(const key of Object.keys(localStorage)) if(key.startsWith(prefix+'unconfirmed-'))localStorage.removeItem(key);} catch { /* Storage optional. */ }
    identity = next;
    confirmedThisVisit = true;
    try { localStorage.setItem(identityKey, identity); } catch { /* Memory-only use remains available. */ }
  } catch { /* Offline may use only its previously confirmed identity. */ }
  finally { window.clearTimeout(timer); }
  return true;
}

// Other tabs must discard in-memory private views after logout or identity change.
window.addEventListener('storage', event => {
  // Another tab confirming its first identity cannot discard this tab's
  // unconfirmed in-memory draft; logout/clear still invalidates the document.
  if (!identity && event.key === identityKey && event.newValue) return;
  if ((event.key === identityKey && event.newValue !== identity) || event.key === null) {
    identity='';confirmedThisVisit=false;
    window.location.replace(BASE_PATH);
  }
});

window.addEventListener('offline',()=>{confirmedThisVisit=false;});
const resumeScope=()=>{if(!document.hidden && !confirmedThisVisit)void initializeOfflineScope();};
window.addEventListener('online',resumeScope);
window.addEventListener('focus',resumeScope);
window.addEventListener('chiso-app-reconnected',()=>{if(!document.hidden)void initializeOfflineScope();});

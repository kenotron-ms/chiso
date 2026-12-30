import { BASE_PATH } from './base-path.js';

// The authenticated document supplies this namespace synchronously. Missing
// metadata/storage uses a page nonce and cannot delay live requests or editing.
const value = document.querySelector<HTMLMetaElement>('meta[name="chiso-account-scope"]')?.content || '';
const account = /^[a-f0-9]{64}$/.test(value) ? value : '';
const scope = account || `page-${crypto.randomUUID()}`;
const prefix = `chiso.browser.data:${BASE_PATH}:${scope}:`;
export function hasBrowserStorageScope():boolean { return !!account; }

if (account) {
  try {
    const migrated = `${prefix}legacy-drafts-imported`;
    if (!localStorage.getItem(migrated)) {
      const previous = `chiso.offline.data:${BASE_PATH}:${account}:`;
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(previous)) continue;
        const name = key.slice(previous.length);
        if (!/^(?:chat-draft:|new-chat-draft|last-main-surface$|muxterm:notifications:v2(?:$|:)|chiso-chat-purge:)/.test(name)) continue;
        const target = prefix + name;
        if (localStorage.getItem(target) === null) localStorage.setItem(target,localStorage.getItem(key)!);
      }
      localStorage.setItem(migrated,'1');
    }
  } catch { /* Drafts still work in memory; nothing is sent by migration. */ }
}
// Copy only the current account's persisted keys and former unscoped layout
// preferences. Older tabs may keep writing the old keys, so retain the originals.
try {
  for (const key of Object.keys(localStorage)) {
    const start=key.startsWith(prefix)?prefix.length:0;
    const name=key.slice(start);
    if(!/^muxterm(?:[.:-]|MainSurface)/.test(name))continue;
    const target=key.slice(0,start)+name.replace(/^muxterm/,'chiso');
    if(localStorage.getItem(target)===null)localStorage.setItem(target,localStorage.getItem(key)!);
  }
  if(history.state?.muxtermMainSurface && !history.state.chisoMainSurface){
    history.replaceState({...history.state,chisoMainSurface:history.state.muxtermMainSurface},'');
  }
}catch{/* The app retains its in-memory state when storage is unavailable. */}
export function browserStorageKey(key:string):string { return prefix + key; }

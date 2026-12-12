import { browserStorageKey } from './browser-storage.js';

export type ComposeCreation = { id:string; host:string; draft?:string; attachmentIds?:string[]; superseded?:boolean; recoveryDraft?:string; error?:string };
const memory = new Map<string, ComposeCreation>();
const storageKey = (key:string) => browserStorageKey(`compose-creation:${key}`);

// This receipt owns only draft cleanup and recovery, never request replay.
// Reload may inspect the same chat; it cannot resend its opening message.
export function readComposeCreation(key:string):ComposeCreation | undefined {
  const scoped = storageKey(key);
  if (memory.has(scoped)) return memory.get(scoped);
  try {
    const value = JSON.parse(localStorage.getItem(scoped) || 'null');
    if (value && typeof value.id === 'string' && /^[a-f0-9]{32}$/.test(value.id) && typeof value.host === 'string') return value;
  } catch { /* Keep receipt recovery available in memory when storage fails. */ }
  return undefined;
}
export function saveComposeCreation(key:string, value:ComposeCreation | undefined) {
  const scoped = storageKey(key);
  if (value) memory.set(scoped,value); else memory.delete(scoped);
  try { if (value) localStorage.setItem(scoped,JSON.stringify(value)); else localStorage.removeItem(scoped); } catch { /* Memory remains authoritative in this tab. */ }
}

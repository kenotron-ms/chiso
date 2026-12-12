import { browserStorageKey } from './browser-storage.js';

export type UnifiedCreation = { id:string; host:string; draft:string; attachmentIds:string[]; superseded?:boolean; error?:string };
const memory = new Map<string, UnifiedCreation>();
const storageKey = (key:string) => browserStorageKey(`unified-creation:${key}`);

// This receipt owns only draft cleanup and recovery, never request replay.
// Reload may inspect the same chat; it cannot resend its opening message.
export function readUnifiedCreation(key:string):UnifiedCreation | undefined {
  const scoped = storageKey(key);
  if (memory.has(scoped)) return memory.get(scoped);
  try {
    const value = JSON.parse(localStorage.getItem(scoped) || 'null');
    if (value && typeof value.id === 'string' && /^[a-f0-9]{32}$/.test(value.id) && typeof value.host === 'string' && typeof value.draft === 'string' && Array.isArray(value.attachmentIds) && value.attachmentIds.every((id:unknown) => typeof id === 'string')) return value;
  } catch { /* Keep receipt recovery available in memory when storage fails. */ }
  return undefined;
}
export function saveUnifiedCreation(key:string, value:UnifiedCreation | undefined) {
  const scoped = storageKey(key);
  if (value) memory.set(scoped,value); else memory.delete(scoped);
  try { if (value) localStorage.setItem(scoped,JSON.stringify(value)); else localStorage.removeItem(scoped); } catch { /* Memory remains authoritative in this tab. */ }
}

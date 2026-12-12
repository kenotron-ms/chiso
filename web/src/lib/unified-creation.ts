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
    if (validReceipt(value)) { memory.set(scoped,value); return value; }
  } catch { /* Keep receipt recovery available in memory when storage fails. */ }
  return undefined;
}

function validReceipt(value:unknown):value is UnifiedCreation {
  if (!value || typeof value !== 'object') return false;
  const receipt = value as UnifiedCreation;
  return typeof receipt.id === 'string' && /^[a-f0-9]{32}$/.test(receipt.id) && typeof receipt.host === 'string' && typeof receipt.draft === 'string' && Array.isArray(receipt.attachmentIds) && receipt.attachmentIds.every(id => typeof id === 'string');
}

const savedOpenings = new Map<string,UnifiedCreation[]>();
export function readSavedUnifiedOpenings(key:string):UnifiedCreation[] {
  const scoped = storageKey(`saved:${key}`);
  try {
    const stored:unknown = JSON.parse(localStorage.getItem(scoped) || '[]');
    if (Array.isArray(stored)) {
      const merged = new Map((savedOpenings.get(scoped) || []).map(receipt => [receipt.id,receipt]));
      for (const receipt of stored) if (validReceipt(receipt)) merged.set(receipt.id,receipt);
      savedOpenings.set(scoped,[...merged.values()]);
    }
  } catch { /* Keep saved openings inspectable in this tab. */ }
  return savedOpenings.get(scoped) || [];
}
export function setAsideUnifiedCreation(key:string, receipt:UnifiedCreation) {
  const scoped = storageKey(`saved:${key}`);
  const receipts = [...readSavedUnifiedOpenings(key).filter(item => item.id !== receipt.id),receipt];
  savedOpenings.set(scoped,receipts);
  try { localStorage.setItem(scoped,JSON.stringify(receipts)); } catch { return false; }
  saveUnifiedCreation(key,undefined);
  return true;
}
export function saveUnifiedCreation(key:string, value:UnifiedCreation | undefined) {
  const scoped = storageKey(key);
  if (value) memory.set(scoped,value); else memory.delete(scoped);
  try { if (value) localStorage.setItem(scoped,JSON.stringify(value)); else localStorage.removeItem(scoped); } catch { /* Memory remains authoritative in this tab. */ }
}

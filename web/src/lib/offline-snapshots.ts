import { hasOfflineIdentity, isOfflineScopeConfirmed, offlineStorageKey } from './offline-scope.js';

type Snapshot = {at:number; value:unknown};
type Snapshots = Record<string, Snapshot>;
const maxAge = 7 * 24 * 60 * 60 * 1000;
const maxCharacters = 750_000; // At most 1.5 MB of UTF-16, shared across 48 entries.
const memory = new Map<string, Snapshots>();
function load():Snapshots {
  const key = offlineStorageKey('snapshots:v1');
  let rows = memory.get(key);
  if (!rows) {try { rows = JSON.parse(localStorage.getItem(key) || '{}') as Snapshots; } catch { rows = {}; }}
  if (!rows || Array.isArray(rows) || typeof rows !== 'object') rows = {};
  const now = Date.now();
  return Object.fromEntries(Object.entries(rows).filter(([,row]) => row && Number.isFinite(row.at) && now >= row.at && now-row.at <= maxAge));
}
/** Explicit stale read models only; never creates an HTTP response or an action queue. */
export function readOfflineSnapshot<T>(key:string):{at:number; value:T} | undefined {
  if (!hasOfflineIdentity()) return;
  const row = load()[key];
  return row ? {at:row.at, value:row.value as T} : undefined;
}
export function writeOfflineSnapshot(key:string, value:unknown):boolean {
  if (!isOfflineScopeConfirmed()) return false;
  const rows = load();
  const encodedValue = JSON.stringify(value);
  if (!encodedValue || encodedValue.length > 410_000) return false;
  rows[key] = {at:Date.now(), value};
  const oldest = Object.keys(rows).sort((a,b) => a==='chat-inventory' ? 1 : b==='chat-inventory' ? -1 : rows[a].at-rows[b].at);
  let encoded = JSON.stringify(rows);
  while ((oldest.length > 48 || encoded.length > maxCharacters) && oldest.length) {
    delete rows[oldest.shift()!];
    encoded = JSON.stringify(rows);
  }
  const storageKey = offlineStorageKey('snapshots:v1');
  memory.set(storageKey, rows);
  try {localStorage.setItem(storageKey,encoded);return true;} catch {return false; /* Keep the memory copy; never evict drafts. */ }
}
export function removeOfflineSnapshots(predicate:(key:string)=>boolean):void {
  if (!isOfflineScopeConfirmed()) return;
  const rows = load();
  for (const key of Object.keys(rows)) if (predicate(key)) delete rows[key];
  const storageKey = offlineStorageKey('snapshots:v1');
  memory.set(storageKey, rows);
  try {localStorage.setItem(storageKey, JSON.stringify(rows));} catch { /* Memory fallback. */ }
}

window.addEventListener('storage',event=>{if(event.key)memory.delete(event.key);else memory.clear();});

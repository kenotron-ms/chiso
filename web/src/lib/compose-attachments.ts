import { apiPathForHost } from './base-path.js';
import { hasBrowserStorageScope } from './browser-storage.js';

export type ComposeAttachment = {localId:string;file:File;id?:string;kind?:string;preview?:string;uploading:boolean;error?:string;uploadAttempt?:string};
type Uploaded = {localId:string;id:string;kind:string;name:string;type:string};
const memory = new Map<string, Uploaded[]>();
const storageKey = (draftKey:string) => `${draftKey}:uploaded-files`;

// Keep only references to completed uploads beside their owning draft. File
// bytes already belong to the server; restoring a draft never uploads them again.
export function saveComposeAttachments(draftKey:string, files:ComposeAttachment[]) {
  const key = storageKey(draftKey);
  const rows = files.filter(file => file.id && !file.uploading && !file.error).map(file => ({
    localId:file.localId,id:file.id!,kind:file.kind || '',name:file.file.name,type:file.file.type,
  }));
  memory.set(key,rows);
  if (!hasBrowserStorageScope()) return;
  try { if (rows.length) localStorage.setItem(key,JSON.stringify(rows)); else localStorage.removeItem(key); } catch { /* Retain the same draft references in this tab. */ }
}
export function readComposeAttachments(draftKey:string, host = ''):ComposeAttachment[] {
  const key = storageKey(draftKey);
  let rows:unknown = memory.get(key);
  if (!rows && hasBrowserStorageScope()) { try { rows = JSON.parse(localStorage.getItem(key) || 'null'); } catch { /* Empty when storage is unavailable. */ } }
  if (!Array.isArray(rows)) return [];
  return rows.filter((row):row is Uploaded => !!row && typeof row.id === 'string' && /^[a-f0-9-]{1,80}$/.test(row.id)
    && typeof row.localId === 'string' && typeof row.name === 'string' && typeof row.type === 'string' && typeof row.kind === 'string')
    .map(row => ({localId:row.localId,id:row.id,kind:row.kind,file:new File([],row.name,{type:row.type}),uploading:false,
      ...(row.kind === 'image' ? {preview:apiPathForHost(host,`/api/sdk-chat-attachments/${encodeURIComponent(row.id)}`)} : {})}));
}

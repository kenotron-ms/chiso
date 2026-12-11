import { browserStorageKey } from './browser-storage.js';
// Deliberately document-local: deletion knowledge never crosses an account
// change/reload without another authenticated observation from that host.
import { BASE_PATH } from './base-path.js';
export interface MissingChat { id:string; host:string; key:string }
const missing = new Map<string, MissingChat>();
const listeners = new Set<(target:MissingChat)=>void>();
export function chatTarget(input:string):MissingChat | undefined {
  const url=new URL(input,location.href);
  if(url.origin!==location.origin || !url.pathname.startsWith(BASE_PATH)) return;
  const path=url.pathname.slice(BASE_PATH.length-1);
  const match=/^(?:\/api\/remote-chat\/([^/]+))?\/api\/sdk-chats\/([^/]+)(?:\/|$)/.exec(path);
  if(!match || ['search-content','archive-finished-work'].includes(match[2])) return;
  const host=decodeURIComponent(match[1] || ''), id=decodeURIComponent(match[2]);
  return {id,host,key:browserStorageKey(JSON.stringify([url.origin,BASE_PATH,host,id]))};
}
export function isMissingChat(input:string):boolean {const target=chatTarget(input);return !!target && missing.has(target.key);}
export function markMissingChat(input:string) {
  const target=chatTarget(input);
  if(!target || missing.has(target.key)) return;
  missing.set(target.key,target);
  for(const listener of listeners) listener(target);
}
export function onMissingChat(listener:(target:MissingChat)=>void) {listeners.add(listener);return ()=>{listeners.delete(listener);};}
export function missingChatResponse() {return new Response('This chat is no longer available.',{status:410,headers:{'X-Chiso-Chat-Missing':'true'}});}

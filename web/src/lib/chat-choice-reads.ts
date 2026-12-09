import { notificationFetch } from './app-notifications.js';
import { readOfflineSnapshot, writeOfflineSnapshot, removeOfflineSnapshots } from './offline-snapshots.js';
import { chatTarget, isMissingChat, markMissingChat, missingChatResponse, onMissingChat } from './missing-chats.js';

type Read = { promise: Promise<Response>; controller: AbortController; consumers: number };
const reads = new Map<string, Read>();
onMissingChat(target => {
  removeOfflineSnapshots(key => {if(!key.startsWith('choices:')) return false;const value=chatTarget(key.slice(8));return value?.id===target.id && value.host===target.host;});
  for (const [url, read] of reads) if (isMissingChat(url)) { reads.delete(url); read.controller.abort(); }
});

export function rememberChatChoices(url:string,value:unknown):void {writeOfflineSnapshot('choices:'+url,value);}
export function savedChatChoices<T>(url:string):T | undefined {return readOfflineSnapshot<T>('choices:'+url)?.value;}

// A read failure belongs beside its picker. Never report these as global
// internet loss: an application 502 and a proxy 502 are distinct receipts.
// Share concurrent consumers, retry a transient read at most once, and let
// each consumer cancel without interrupting a still-interested neighbour.
export async function readChatChoices(url: string, signal?: AbortSignal): Promise<Response> {
  if (isMissingChat(url)) return missingChatResponse();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  let read = reads.get(url);
  if (!read) {
    const controller = new AbortController();
    const promise = (async () => {
      for (let attempt = 0; ; attempt++) {
        let delay = 750;
        try {
          const response = await globalThis.fetch(url, {signal:controller.signal, cache:'no-store'});
          if (response.headers.get('X-Chiso-Chat-Missing') === 'true' && [404,410].includes(response.status)) { markMissingChat(url); return missingChatResponse(); }
          if ([404,410].includes(response.status)) {
            const target = new URL(url,location.href);
            target.pathname=target.pathname.replace(/(\/sdk-chats\/[^/]+)\/.*$/,'$1');target.search='';
            const entity=await notificationFetch(target.href,{cache:'no-store'},{reportErrors:false});
            if(isMissingChat(url))return missingChatResponse();
            if([401,403].includes(entity.status))return entity;
          }
          const permanent = ['authentication', 'permission'].includes(response.headers.get('X-Chiso-Error-Code') || '');
          if (attempt || permanent || ![502, 503, 504].includes(response.status)) {
            const body = await response.arrayBuffer();
            if (isMissingChat(url)) return missingChatResponse();
            if(response.ok) {
              try {writeOfflineSnapshot('choices:'+url,JSON.parse(new TextDecoder().decode(body)));} catch { /* Invalid JSON never becomes a snapshot. */ }
            }
            return new Response(body, {status:response.status, statusText:response.statusText, headers:response.headers});
          }
          delay = Math.min(5000, Math.max(750, Number(response.headers.get('Retry-After') || 0) * 1000));
          await response.body?.cancel();
        } catch (error) {
          if (controller.signal.aborted || attempt || !navigator.onLine) throw error;
        }
        await new Promise<void>((resolve, reject) => {
          const abort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
          const timer = window.setTimeout(() => { controller.signal.removeEventListener('abort', abort); resolve(); }, delay);
          controller.signal.addEventListener('abort', abort, {once:true});
        });
      }
    })();
    read = {promise, controller, consumers:0};
    reads.set(url, read);
    const current = read;
    void promise.finally(() => { if (reads.get(url) === current) reads.delete(url); }).catch(() => {});
  }
  const current = read;
  current.consumers++;
  let abort: (() => void) | undefined;
  try {
    const canceled = new Promise<never>((_, reject) => {
      abort = () => reject(new DOMException('Aborted', 'AbortError'));
      signal?.addEventListener('abort', abort, {once:true});
    });
    const response = await Promise.race([current.promise, canceled]);
    return isMissingChat(url) ? missingChatResponse() : response.clone();
  } catch (error) {
    if (isMissingChat(url)) return missingChatResponse();
    throw error;
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    if (--current.consumers === 0) {
      if (reads.get(url) === current) reads.delete(url);
      current.controller.abort();
    }
  }
}

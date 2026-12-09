import { isOfflineScopeConfirmed, offlineStorageKey } from './offline-scope.js';
import { chatTarget, isMissingChat, markMissingChat, missingChatResponse, onMissingChat } from './missing-chats.js';
import { remotesStore } from './remotes-store.js';
import { remoteChatPath } from './remote-chat-routes.js';
import { BASE_PATH } from './base-path.js';

export type NotificationSeverity = 'info' | 'success' | 'warning' | 'error';
export interface AppNotification {
  origin?: {chatId:string; chatTitle:string; harness:string; projectId?:string; projectName?:string; machine:string};
  revision?: number;
  occurrences?: number;
  attentionVersion?: number;
  resolved?: boolean;
  sessionIds?: string[];
  sessionNames?: Record<string,string>;
  id: string;
  type: string;
  severity: NotificationSeverity;
  title: string;
  detail?: string;
  workId?: string;
  sessionId?: string;
  repo?: string;
  sourceId?: string;
  projectId?: string;
  host?: string;
  at?: string;
  actionLabel?: string;
}
export function notificationOriginLabel(n:AppNotification):string {
  return n.origin ? [n.origin.chatTitle || 'Untitled chat', n.origin.harness, n.origin.projectName, n.origin.machine].filter(Boolean).join(' · ') : '';
}
export function notificationDescription(n:AppNotification):string | undefined {
  return [notificationOriginLabel(n),n.detail].filter(Boolean).join('\n') || undefined;
}
export interface NotificationReceipt extends AppNotification { at: string; dismissed?: boolean; presented?: boolean; presenter?: string; read?: boolean }
const key = offlineStorageKey('muxterm:notifications:v2');
const windowIdKey = key + ':window';
let windowId = crypto.randomUUID() as string;
try { windowId=sessionStorage.getItem(windowIdKey) || windowId; sessionStorage.setItem(windowIdKey,windowId); } catch { /* Private browser modes may deny storage. */ }
const listeners = new Set<() => void>();
let memory: NotificationReceipt[] = [];
let storageAvailable = true;
let started = false;
const actions = new Map<string, () => void | Promise<void>>();
// Dismissed events retain only their identity, never their visible content.
let dismissedIds = new Set<string>();
let dismissedOccurrences=new Map<string,number>();
function read(): NotificationReceipt[] {
  if (!storageAvailable) return memory;
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '[]');
    const rows: NotificationReceipt[] = Array.isArray(saved) ? saved : Array.isArray(saved?.rows) ? saved.rows : [];
    dismissedIds = new Set(Array.isArray(saved?.dismissed) ? saved.dismissed.filter((id:unknown) => typeof id === 'string') : []);
    const versions:unknown[]=Array.isArray(saved?.dismissedOccurrences) ? saved.dismissedOccurrences : [];
    dismissedOccurrences=new Map(versions.filter((v):v is [string,number]=>Array.isArray(v)&&v.length===2&&typeof v[0]==='string'&&typeof v[1]==='number'&&Number.isFinite(v[1])&&v[1]>=0));
    for (const row of rows) if (row?.dismissed && typeof row.id === 'string') dismissedIds.add(row.id);
    memory = rows.filter(n => n && typeof n.id === 'string' && typeof n.title === 'string' && ['info','success','warning','error'].includes(n.severity) && !dismissedIds.has(n.id));
    if (Array.isArray(saved) || rows.some(row => row?.dismissed)) {
      localStorage.setItem(key, JSON.stringify({rows:memory, dismissed:[...dismissedIds],dismissedOccurrences:[...dismissedOccurrences]}));
    }
    return memory;
  } catch { storageAvailable=false; return memory; }
}
function emit() { for (const listener of listeners) listener(); }
function write(rows: NotificationReceipt[]) {
  memory = rows;
  try { localStorage.setItem(key, JSON.stringify({rows, dismissed:[...dismissedIds],dismissedOccurrences:[...dismissedOccurrences]})); } catch { storageAvailable=false; }
  emit();
}
async function transaction<T>(fn: () => T): Promise<T> {
  if (navigator.locks) return navigator.locks.request(key, fn);
  return fn();
}
export const appNotifications = {
  get history() { return read().filter(n=>!n.resolved); },
  get windowId() { return windowId; },
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  async publish(n: AppNotification, action?: () => void | Promise<void>) {
    await transaction(() => {
      const rows = read();
      if(!n.workId && n.sessionId && isMissingChat(`${BASE_PATH}${remoteChatPath(n.host || '',`/api/sdk-chats/${encodeURIComponent(n.sessionId)}`).slice(1)}`)) {
        if(!isOfflineScopeConfirmed()) return;
        n={...n,resolved:true};
      }
      if(dismissedIds.has(n.id)) {
        const dismissedAt=dismissedOccurrences.get(n.id);
        if(n.type==='chat.incident'&&!n.resolved&&dismissedAt!==undefined&&(n.attentionVersion ?? n.occurrences ?? 0)>dismissedAt) dismissedIds.delete(n.id);
        else return;
      }
      const existing=rows.find(row=>row.id===n.id);
      if(existing && n.type==='chat.incident' && (n.revision || 0)>(existing.revision || 0)) {
        const newFailure=(n.attentionVersion ?? n.occurrences ?? 0)>(existing.attentionVersion ?? existing.occurrences ?? 0);
        rows[rows.indexOf(existing)]={...n,at:n.at || existing.at,presented:existing.presented,presenter:existing.presenter,read:newFailure ? false : existing.read};
        write(rows);
        return;
      }
      if(existing && existing.occurrences===undefined && n.occurrences!==undefined) {existing.occurrences=n.occurrences;existing.attentionVersion=n.attentionVersion;write(rows);return;}
      if (rows.some(row => row.id === n.id || (n.type==='app.error' && row.severity==='error' && !row.dismissed && (row.detail===n.detail || row.title===n.detail)) || (n.type!=='agent.notification' && n.sourceId && row.sourceId===n.sourceId && n.severity==='error' && !row.dismissed && row.title===n.title))) return;
      if(action) actions.set(n.id,action);
      rows.push({...n, at:n.at || new Date().toISOString()});
      write(rows);
      if(!n.resolved) window.dispatchEvent(new CustomEvent('chiso-notification', {detail:n}));
    });
  },
  async claim(id: string) {
    return transaction(() => {
      const rows = read();
      const row = rows.find(n => n.id === id);
      if (!row || row.resolved || row.presented || row.dismissed) return false;
      row.presented = true;
      row.presenter = windowId;
      write(rows);
      return true;
    });
  },
  async dismiss(id: string) {
    await transaction(() => {
      const rows=read();const row=rows.find(n=>n.id===id);
      if(row?.type==='chat.incident'&&row.occurrences!==undefined) dismissedOccurrences.set(id,row.attentionVersion ?? row.occurrences);
      dismissedIds.add(id);actions.delete(id);write(rows.filter(n=>n.id!==id));
    });
  },
  async dismissAll(snapshot: readonly NotificationReceipt[]) {
    await transaction(() => {
      const rows=read();
      const targets=new Map(snapshot.map(n=>[n.id,n]));
      write(rows.filter(row=>{
        const shown=targets.get(row.id);
        // A newer occurrence received while waiting for the lock still needs attention.
        if(!shown || (row.attentionVersion ?? row.occurrences ?? row.revision ?? 0)>(shown.attentionVersion ?? shown.occurrences ?? shown.revision ?? 0)) return true;
        if(row.type==='chat.incident'&&row.occurrences!==undefined) dismissedOccurrences.set(row.id,row.attentionVersion ?? row.occurrences);
        dismissedIds.add(row.id);
        actions.delete(row.id);
        return false;
      }));
    });
  },
  async markRead(ids: string[]) {
    await transaction(() => { const rows = read(); for (const row of rows) if (ids.includes(row.id)) row.read = true; write(rows); });
  },
  async act(n: AppNotification) {
    await this.markRead([n.id]);
    const action = actions.get(n.id);
    if (action) { await action(); return; }
    window.dispatchEvent(new CustomEvent('chiso-notification-open', {detail:n}));
  },
};
onMissingChat(target => {
  if(!isOfflineScopeConfirmed()) return;
  void transaction(() => {
    const rows=read();
    for(const row of rows) {
      if(row.workId) continue;
      const request=row.sourceId?.match(/^http:(.*):\d+$/)?.[1] ?? row.id.match(/^http:(.*):\d+:[^:]+$/)?.[1];
      const sameRequest=request && chatTarget(request)?.key===target.key;
      const sameSession=(row.host || '')===target.host && (row.sessionId===target.id || row.sessionIds?.length===1 && row.sessionIds[0]===target.id);
      if(sameSession || sameRequest) {
        row.resolved=true; row.read=true; actions.delete(row.id);
      }
    }
    write(rows);
  });
});
window.addEventListener('storage', e => { if (e.key === key) emit(); });

// Legacy inline alerts stringify errors before the notification bridge sees
// them. Retain scoped recovery classification across that conversion,
// including an uncertain mutation acknowledgement while receipts are checked.
const missingChatProbes=new Map<string,Promise<Response>>();
const quietTransportDetails=new Set<string>(['This chat is no longer available.']);
export class ConnectionRecoveryError extends TypeError {
  constructor(message:string,options:ErrorOptions) {super(message,options);quietTransportDetails.add(message);}
}
export function isConnectionRecoveryError(error:unknown):boolean {return error instanceof ConnectionRecoveryError;}
export function isManagedRequestError(error:unknown):boolean {
  if(isConnectionRecoveryError(error))return true;
  const detail=String(error instanceof Error ? error.message : error).replace(/^(?:(?:Error|TypeError): )+/, '').trim();
  // Inline surfaces may prepend action context to a classified transport error.
  // Preserve that classification without guessing from arbitrary error words.
  return [...quietTransportDetails].some(message=>detail===message || detail.endsWith(': '+message));
}
// Transport failures never create attention receipts: polling, reconnect and
// renewed activity remain credible recovery paths, regardless of elapsed time.
// Auth is different: this source cannot proceed until the person corrects access.
interface AccessEpisode {id:string;revision:number;paths:string[];started:number}
interface AccessState {episode?:AccessEpisode;successes:Record<string,number>}
const accessStates=new Map<string,AccessState>();
async function observeAccess(url:string,status:number,requestStarted:number,method:string) {
  const source=new URL(url,location.href);
  const remote=source.pathname.match(/\/api\/remote-chat\/([^/]+)/)?.[1];
  const sourceId=source.origin+':'+(remote || 'local');
  // Read permission does not establish write permission. Keep stable project
  // scope, excluding volatile cursors and any credential query values.
  const resource=method+' '+source.pathname+':'+(source.searchParams.get('project_id') || '');
  const stateKey=key+':access:'+sourceId;
  let notice:AppNotification | undefined;
  await transaction(()=>{
    let state=accessStates.get(sourceId) || {successes:{}};
    try {
      const saved=localStorage.getItem(stateKey);
      if(saved) {const value=JSON.parse(saved);state=value.successes ? value : {episode:value,successes:{}};}
      else state={successes:{}};
    } catch { /* memory fallback */ }
    let episode=state.episode;
    if(status===401 || status===403) {
      // A newer confirmed request wins over a delayed old-credential failure.
      if(requestStarted<(state.successes[resource] || 0)) return;
      if(!episode) {
        episode={id:'access:'+crypto.randomUUID(),revision:1,paths:[],started:Date.now()};
        notice={id:episode.id,type:'chat.incident',severity:'error',
          title:`${source.pathname.includes('/work-inbox') ? 'Inbox' : source.pathname.includes('/notifications') ? 'Notifications' : 'Chiso'} on ${remote || source.host} · ${status===401 ? 'Sign in required' : 'Permission required'}`,
          detail:status===401 ? 'Sign in to this Chiso host, then return to continue.' : 'Ask the host owner to grant access, then return to continue.',
          revision:episode.revision,attentionVersion:1,occurrences:1};
      }
      if(!episode.paths.includes(resource)) episode.paths.push(resource);
    } else if(status>=200 && status<300) {
      state.successes[resource]=Math.max(requestStarted,state.successes[resource] || 0);
      const resources=Object.keys(state.successes);
      if(resources.length>256) for(const path of resources.sort((a,b)=>state.successes[b]-state.successes[a]).slice(256)) delete state.successes[path];
      if(episode && requestStarted>=episode.started) {
        episode.paths=episode.paths.filter(path=>path!==resource);
        if(!episode.paths.length) {
          notice={id:episode.id,type:'chat.incident',severity:'error',title:'Access restored',resolved:true,revision:episode.revision+1};
          episode=undefined;
        }
      }
    }
    state.episode=episode;
    accessStates.set(sourceId,state);
    try {localStorage.setItem(stateKey,JSON.stringify(state));} catch { /* memory fallback */ }
  });
  if(notice) await appNotifications.publish(notice);
}

const readCooldown = new Map<string,{attempts:number;until:number}>();
const readFlights = new Map<string,Promise<Response>>();
function failRead(url:string) {
  const attempts = Math.min(6,(readCooldown.get(url)?.attempts || 0)+1);
  readCooldown.delete(url);
  readCooldown.set(url,{attempts,until:Date.now()+Math.min(30_000,1000 * 2 ** attempts)*(0.8+Math.random()*0.4)});
  while (readCooldown.size > 256) readCooldown.delete(readCooldown.keys().next().value!);
}
async function fetchRead(input:RequestInfo|URL,init?:RequestInit):Promise<Response> {
  for(let attempt=0;;attempt++) {
    let response:Response | undefined;
    try {response=await globalThis.fetch(input,init);} catch(error) {
      if(attempt || navigator.onLine===false || init?.signal?.aborted || (error as Error).name==='AbortError') throw error;
    }
    if(response) {
      const permanent=['authentication','permission'].includes(response.headers.get('X-Chiso-Error-Code') || '');
      const transient=[408,425,429,500,502,503,504].includes(response.status) || response.status===403 && response.headers.has('Retry-After');
      if(attempt || permanent || !transient || navigator.onLine===false) return response;
      await response.body?.cancel();
    }
    // One shared, bounded retry keeps a non-polling view useful after a brief
    // gateway failure; a continued failure enters the per-URL cooldown below.
    await new Promise<void>((resolve,reject)=>{
      const signal=init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const abort=()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'));};
      const timer=window.setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},750*(0.8+Math.random()*0.4));
      if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
    });
  }
}
async function transportFetch(input:RequestInfo|URL,init:RequestInit|undefined,readOnly:boolean):Promise<Response> {
  // Independently canceled requests retain their own signal and transport.
  if(!readOnly)return globalThis.fetch(input,init);
  if(input instanceof Request || init?.signal || init?.headers || init?.credentials || init?.mode)return fetchRead(input,init);
  const key = `${init?.method || 'GET'}:${String(input)}`;
  let flight = readFlights.get(key);
  if (!flight) {
    flight = fetchRead(input,init).finally(()=>readFlights.delete(key));
    readFlights.set(key,flight);
  }
  return (await flight).clone();
}
let lastReadWake=0;
const resetReadCooldown=()=>{if (!document.hidden && Date.now()-lastReadWake > 250) {lastReadWake=Date.now();readCooldown.clear();}};
window.addEventListener('online',resetReadCooldown);
window.addEventListener('focus',resetReadCooldown);
document.addEventListener('visibilitychange',resetReadCooldown);

/** Read-only retries are safe; accepted mutations are never replayed. */
export async function notificationFetch(input: RequestInfo | URL, init?: RequestInit, notification: {reportErrors?:boolean} = {}): Promise<Response> {
  const url=input instanceof Request ? input.url : String(input);
  const method=(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const readOnly=['GET','HEAD'].includes(method);
  if(isMissingChat(url)) {quietTransportDetails.add('This chat is no longer available.');return missingChatResponse();}
  if (readOnly && (!navigator.onLine || (readCooldown.get(url)?.until || 0) > Date.now())) throw new ConnectionRecoveryError('Chiso is reconnecting. The last confirmed state is retained.',{cause:new Error('Read is waiting for connectivity or its bounded retry window')});
  const requestStarted=Date.now();
  let response:Response;
  try {response=await transportFetch(input,init,readOnly);} catch(error) {
    if((error as Error).name==='AbortError' || init?.signal?.aborted) throw error;
    if(readOnly) failRead(url);
    throw new ConnectionRecoveryError(readOnly ? 'Chiso is reconnecting. The last confirmed state is retained.' : 'The acknowledgement was lost. Inspect the current state before retrying; the action may already have been accepted.',{cause:error});
  }
  const target=chatTarget(url);
  const rootChat=target && /\/sdk-chats\/[^/]+\/?$/.test(new URL(url,location.href).pathname);
  if(target && [404,410].includes(response.status) && response.headers.get('X-Chiso-Recovery')!=='checking' && (response.headers.get('X-Chiso-Chat-Missing')==='true' || rootChat)) {
    quietTransportDetails.add('This chat is no longer available.');
    markMissingChat(url);
    return missingChatResponse();
  }
  // Older remotes do not distinguish a missing chat from a missing leaf.
  // Confirm the whole entity once for concurrent consumers before invalidating.
  if(target && !rootChat && [404,410].includes(response.status) && response.headers.get('X-Chiso-Recovery')!=='checking') {
    let probe=missingChatProbes.get(target.key);
    if(!probe) {
      const root=new URL(url,location.href);
      const path=/^(?:\/api\/remote-chat\/[^/]+)?\/api\/sdk-chats\/[^/]+/.exec(root.pathname.slice(BASE_PATH.length-1))![0];
      root.pathname=BASE_PATH.slice(0,-1)+path;root.search='';
      probe=notificationFetch(root.href,{cache:'no-store',headers:init?.headers ?? (input instanceof Request ? input.headers : undefined),credentials:init?.credentials ?? (input instanceof Request ? input.credentials : 'same-origin')},{reportErrors:false}).finally(()=>missingChatProbes.delete(target.key));
      missingChatProbes.set(target.key,probe);
    }
    const entity=await probe;
    if(isMissingChat(url)) return missingChatResponse();
    if([401,403].includes(entity.status)) return entity.clone();
    if(!entity.ok) throw new ConnectionRecoveryError('Chiso is reconnecting. The last confirmed state is retained.',{cause:new Error(`Chat existence is unconfirmed (${entity.status})`)});
  }
  // A response started before confirmed deletion cannot repopulate a cache.
  if(isMissingChat(url)) return missingChatResponse();
  const actionable=['authentication','permission'].includes(response.headers.get('X-Chiso-Error-Code') || '');
  if(!actionable && ([408,425,429,500,502,503,504].includes(response.status) || response.status===403 && response.headers.has('Retry-After'))) {
    if(readOnly) failRead(url);
    if(readOnly) throw new ConnectionRecoveryError('Chiso is reconnecting. The last confirmed state is retained.',{cause:new Error(`HTTP ${response.status}`)});
    const detail=(await response.clone().text()).trim();
    if(detail) quietTransportDetails.add(detail);
  } else {
    if(readOnly) readCooldown.delete(url);
    if([401,403].includes(response.status)) {
      // Inline callers may stringify this response. The source incident has
      // already taken responsibility for the one global announcement.
      const detail=(await response.clone().text()).trim().replace(/^(?:(?:Error|TypeError): )+/, '');
      if(detail) quietTransportDetails.add(detail);
    }
    await observeAccess(url,response.status,requestStarted,method);
    if(notification.reportErrors!==false && response.headers.get('X-Chiso-Recovery')!=='checking' && !response.ok && ![401,403].includes(response.status) && !init?.signal?.aborted) {
      const message=(await response.clone().text()).trim().slice(0,800);
      await reportAppError(`Request failed (${response.status})`,message || response.statusText,`http:${url}:${response.status}`);
    }
  }
  return response;
}

export async function reportAppError(title: string, detail: string, source = title) {
  detail=detail.replace(/^(?:(?:Error|TypeError): )+/, '').trim();
  if(isManagedRequestError(detail)) return;
  // One active receipt per error identity. A dismissed error can occur again.
  const active = read().find(n => n.severity === 'error' && (n.detail === detail || n.title === detail) && !n.dismissed);
  if (active) return;
  await appNotifications.publish({id:`${source}:${crypto.randomUUID()}`, type:'app.error', severity:'error', title, detail, sourceId:source});
}

interface InboxNotice { incidentId?:string;revision?:number;resolved?:boolean;id?:string; kind:string; sourceId:string; projectId?:string; message:string; severity:NotificationSeverity; workId?:string; at?:string }
function receiveInbox(n:InboxNotice, host='') {
  if(n.incidentId) return appNotifications.publish({id:`inbox:${host}:${n.incidentId}`,type:'chat.incident',severity:n.severity,title:n.message,sourceId:n.sourceId,projectId:n.projectId,host,at:n.at,revision:n.revision,resolved:n.resolved,attentionVersion:1,occurrences:1,actionLabel:'Open Inbox'});
  return appNotifications.publish({id:`inbox:${host}:${n.id || `${n.sourceId}:${n.kind}:${n.message}`}`,type:n.kind,severity:n.severity,title:n.message,sourceId:n.sourceId,projectId:n.projectId,workId:n.workId,host,at:n.at,actionLabel:n.workId ? 'View work' : 'Open Inbox'});
}

/** Root lifetime subscription; deliberately independent of selected chat/panel. */
export function startAppNotifications() {
  if (started) return;
  started = true;
  // A pop-out starts with a copy of its opener's sessionStorage. The browsing
  // context name survives reloads and is fresh for a new unnamed window.
  const namePrefix='muxterm-notification-window:';
  try {
    if(window.name.startsWith(namePrefix)) windowId=window.name.slice(namePrefix.length);
    else if(!window.name) { windowId=crypto.randomUUID(); window.name=namePrefix+windowId; }
    sessionStorage.setItem(windowIdKey,windowId);
  } catch { /* Existing storage fallback remains available. */ }

  document.addEventListener('work-inbox-notification', event => { void receiveInbox((event as CustomEvent<InboxNotice>).detail); });
  // Saved Inbox retrieval is server-owned; this reads its durable event ledger
  // and never issues provider requests. Missing endpoints on older remote hosts
  // are ignored while their other notification producers continue to work.
  let inboxPending=false;
  async function pollInbox() {
    if(inboxPending) return;
    inboxPending=true;
    try {
      for (const host of ['', ...remotesStore.hosts.filter(h=>h.state==='connected').map(h=>h.id)]) {
        const cursorKey=key+':inbox-cursor:'+host;
        const cursor=localStorage.getItem(cursorKey) || '';
        const response=await notificationFetch(`${BASE_PATH}${remoteChatPath(host,'/api/work-inbox/events').slice(1)}?after=${encodeURIComponent(cursor)}`,{cache:'no-store'},{reportErrors:false});
        if(response.status===404) continue;
        if(!response.ok) throw new Error(`HTTP ${response.status}`);
        const {events}=await response.json() as {events:InboxNotice[]};
        for(const event of events) { await receiveInbox(event,host); if(event.id) localStorage.setItem(cursorKey,event.id); }
      }
    } catch { /* Automatic polling and wake catch-up retain the cursor. */ }
    finally { inboxPending=false; }
  }
  void pollInbox();
  window.setInterval(()=>{void pollInbox();},15000);

  window.addEventListener('unhandledrejection', e => { if(e.reason instanceof ConnectionRecoveryError) return; void reportAppError('Application error', String(e.reason instanceof Error ? e.reason.message : e.reason)); });
  window.addEventListener('error', e => { if (e.message) void reportAppError('Application error', e.message); });
  // Offline/online transitions are recoverable observations; failed actions
  // retain their own actionable receipts through notificationFetch.
  let pending = false;
  async function poll() {
    if (pending) return;
    pending = true;
    try {
      for (const host of ['', ...remotesStore.hosts.filter(h => h.state === 'connected').map(h => h.id)]) {
        const cursorKey = key + ':cursor:' + host;
        const after = Number(localStorage.getItem(cursorKey) || 0);
        const response = await notificationFetch(`${BASE_PATH}${remoteChatPath(host,'/api/notifications').slice(1)}?after=${after}`, {cache:'no-store'},{reportErrors:false});
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = await response.json() as {events:AppNotification[];cursor:number};
        for (const n of result.events) await appNotifications.publish({...n, host, id:`${host}:${n.id}`});
        localStorage.setItem(cursorKey, String(Math.max(result.cursor, Number(localStorage.getItem(cursorKey) || 0))));
      }
    } catch {
      // Retain the cursor; polling and wake catch-up retry automatically.
    } finally { pending = false; }
  }
  void poll();
  window.setInterval(() => { void poll(); }, 2500);
  let lastWake = 0;
  const catchUp = () => {
    if (document.hidden || Date.now() - lastWake < 250) return;
    lastWake = Date.now();
    void poll();
    void pollInbox();
  };
  window.addEventListener('online', catchUp);
  window.addEventListener('focus', catchUp);
  window.addEventListener('pageshow', catchUp);
  document.addEventListener('visibilitychange', catchUp);
}

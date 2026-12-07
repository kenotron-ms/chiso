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
const key = `muxterm:notifications:v1:${BASE_PATH}`;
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
window.addEventListener('storage', e => { if (e.key === key) emit(); });

// Legacy inline alerts stringify errors before the notification bridge sees
// them. Retain the read-only recovery classification across that conversion.
const quietTransportDetails=new Set<string>();
class ConnectionRecoveryError extends TypeError {
  constructor(message:string,options:ErrorOptions,readOnly:boolean) {super(message,options);if(readOnly) quietTransportDetails.add(message);}
}
export function isConnectionRecoveryError(error:unknown):boolean {return error instanceof ConnectionRecoveryError;}
const connectionEpisodes=new Map<string,{id:string;started:number;revision:number;notified:boolean;lastSuccess?:number}>();
function transportHost(url:string) {
  const parsed=new URL(url,location.href);
  return parsed.origin+':' + (parsed.pathname.match(/\/api\/remote-chat\/([^/]+)/)?.[1] || 'local');
}
// One backend episode spans every polling endpoint and window. A short outage
// creates no notification receipt at all. Only an exhausted 30s reconnect
// window escalates; successful observation retracts that same episode.
async function observeTransport(host:string,failed:boolean,requestStarted:number) {
  let notice:AppNotification | undefined;
  await transaction(()=>{
    const stateKey=key+':connection:'+host;
    let state=connectionEpisodes.get(host);
    try {const saved=localStorage.getItem(stateKey);if(saved) state=JSON.parse(saved);} catch { /* memory fallback */ }
    if(failed) {
      if(state?.lastSuccess && requestStarted<state.lastSuccess) return;
      if(!state || !state.started) state={id:'connection:'+host+':'+crypto.randomUUID(),started:Date.now(),revision:0,notified:false};
      if(Date.now()-state.started>=30000 && !state.notified) {
        state.notified=true;state.revision++;
        notice={id:state.id,type:'chat.incident',severity:'error',title:'Chiso connection needs attention',detail:'Chiso could not reconnect after 30 seconds of read-only checks. Check the host connection before continuing. For any action awaiting acknowledgement, inspect its current state before retrying.',revision:state.revision};
      }
    } else {
      if(state?.started && state.notified) notice={id:state.id,type:'chat.incident',severity:'error',title:'Chiso connection restored',resolved:true,revision:state.revision+1};
      state={id:'',started:0,revision:0,notified:false,lastSuccess:Date.now()};
    }
    connectionEpisodes.set(host,state);
    try {localStorage.setItem(stateKey,JSON.stringify(state));}catch { /* memory fallback */ }
  });
  if(notice) await appNotifications.publish(notice);
}

/** Read-only retries are safe; accepted mutations are never replayed. */
export async function notificationFetch(input: RequestInfo | URL, init?: RequestInit, notification: {reportErrors?:boolean} = {}): Promise<Response> {
  const url=input instanceof Request ? input.url : String(input);
  const host=transportHost(url);
  const method=(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const readOnly=['GET','HEAD'].includes(method);
  const startedAt=Date.now();
  for(let attempt=0;;attempt++) {
    let response:Response;
    try {response=await globalThis.fetch(input,init);} catch(error) {
      if((error as Error).name==='AbortError' || init?.signal?.aborted) throw error;
      if(readOnly && attempt<2) {await new Promise(resolve=>setTimeout(resolve,250*(attempt+1)));continue;}
      await observeTransport(host,true,startedAt);
      throw new ConnectionRecoveryError(readOnly ? 'Chiso is reconnecting. The last confirmed state is retained.' : 'The acknowledgement was lost. Inspect the current state before retrying; the action may already have been accepted.',{cause:error},readOnly);
    }
    if([502,503,504].includes(response.status)) {
      if(readOnly && attempt<2) {await new Promise(resolve=>setTimeout(resolve,250*(attempt+1)));continue;}
      await observeTransport(host,true,startedAt);
      if(readOnly) throw new ConnectionRecoveryError('Chiso is reconnecting. The last confirmed state is retained.',{cause:new Error(`HTTP ${response.status}`)},true);
    } else {
      await observeTransport(host,false,startedAt);
      if(notification.reportErrors!==false && response.headers.get('X-Chiso-Recovery')!=='checking' && !response.ok && !init?.signal?.aborted) {
        const message=(await response.clone().text()).trim().slice(0,800);
        await reportAppError(`Request failed (${response.status})`,message || response.statusText,`http:${url}:${response.status}`);
      }
    }
    return response;
  }
}
export async function reportAppError(title: string, detail: string, source = title) {
  detail=detail.replace(/^(?:(?:Error|TypeError): )+/, '').trim();
  if(quietTransportDetails.has(detail)) return;
  // One active receipt per error identity. A dismissed error can occur again.
  const active = read().find(n => n.severity === 'error' && (n.detail === detail || n.title === detail) && !n.dismissed);
  if (active) return;
  await appNotifications.publish({id:`${source}:${crypto.randomUUID()}`, type:'app.error', severity:'error', title, detail});
}

interface InboxNotice { id?:string; kind:string; sourceId:string; projectId?:string; message:string; severity:NotificationSeverity; workId?:string; at?:string }
function receiveInbox(n:InboxNotice, host='') {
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
  let inboxHost='';
  async function pollInbox() {
    if(inboxPending) return;
    inboxPending=true;
    try {
      for (const host of ['', ...remotesStore.hosts.filter(h=>h.state==='connected').map(h=>h.id)]) {
        inboxHost=host;
        const cursorKey=key+':inbox-cursor:'+host;
        const cursor=localStorage.getItem(cursorKey) || '';
        const response=await notificationFetch(`${BASE_PATH}${remoteChatPath(host,'/api/work-inbox/events').slice(1)}?after=${encodeURIComponent(cursor)}`,{cache:'no-store'},{reportErrors:false});
        if(response.status===404) continue;
        if(!response.ok) throw new Error(`HTTP ${response.status}`);
        const {events}=await response.json() as {events:InboxNotice[]};
        for(const event of events) { await receiveInbox(event,host); if(event.id) localStorage.setItem(cursorKey,event.id); }
      }
    } catch { await observeTransport(transportHost(remoteChatPath(inboxHost,'/api/work-inbox/events')),true,Date.now()); }
    finally { inboxPending=false; }
  }
  void pollInbox();
  window.setInterval(()=>{void pollInbox();},15000);

  window.addEventListener('unhandledrejection', e => { if(e.reason instanceof ConnectionRecoveryError) return; void reportAppError('Application error', String(e.reason instanceof Error ? e.reason.message : e.reason)); });
  window.addEventListener('error', e => { if (e.message) void reportAppError('Application error', e.message); });
  // Offline/online transitions are recoverable observations; failed actions
  // retain their own actionable receipts through notificationFetch.
  let pending = false;
  let deliveryHost='';
  async function poll() {
    if (pending) return;
    pending = true;
    try {
      for (const host of ['', ...remotesStore.hosts.filter(h => h.state === 'connected').map(h => h.id)]) {
        deliveryHost=host;
        const cursorKey = key + ':cursor:' + host;
        const after = Number(localStorage.getItem(cursorKey) || 0);
        const response = await notificationFetch(`${BASE_PATH}${remoteChatPath(host,'/api/notifications').slice(1)}?after=${after}`, {cache:'no-store'},{reportErrors:false});
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = await response.json() as {events:AppNotification[];cursor:number};
        for (const n of result.events) await appNotifications.publish({...n, host, id:`${host}:${n.id}`});
        localStorage.setItem(cursorKey, String(Math.max(result.cursor, Number(localStorage.getItem(cursorKey) || 0))));
      }
    } catch {
      await observeTransport(transportHost(remoteChatPath(deliveryHost,'/api/notifications')),true,Date.now());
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

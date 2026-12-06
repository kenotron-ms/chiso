import { remotesStore } from './remotes-store.js';
import { remoteChatPath } from './remote-chat-routes.js';
import { sdkChats } from './sdk-chats.js';
import { BASE_PATH } from './base-path.js';

export type NotificationSeverity = 'info' | 'success' | 'warning' | 'error';
export interface AppNotification {
  id: string;
  type: string;
  severity: NotificationSeverity;
  title: string;
  detail?: string;
  workId?: string;
  sessionId?: string;
  repo?: string;
  sourceId?: string;
  sourceName?: string;
  projectName?: string;
  sessionName?: string;
  lastAttempt?: string;
  nextSync?: string;
  failures?: number;
  resolved?: boolean;
  incidentId?:string;
  resolvesId?:string;
  projectId?: string;
  host?: string;
  at?: string;
  actionLabel?: string;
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
function read(): NotificationReceipt[] {
  if (!storageAvailable) return memory;
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '[]');
    const rows: NotificationReceipt[] = Array.isArray(saved) ? saved : Array.isArray(saved?.rows) ? saved.rows : [];
    dismissedIds = new Set(Array.isArray(saved?.dismissed) ? saved.dismissed.filter((id:unknown) => typeof id === 'string') : []);
    for (const row of rows) if (row?.dismissed && typeof row.id === 'string') dismissedIds.add(row.id);
    memory = rows.filter(n => n && typeof n.id === 'string' && typeof n.title === 'string' && ['info','success','warning','error'].includes(n.severity) && !dismissedIds.has(n.id));
    if (Array.isArray(saved) || rows.some(row => row?.dismissed)) {
      localStorage.setItem(key, JSON.stringify({rows:memory, dismissed:[...dismissedIds]}));
    }
    return memory;
  } catch { storageAvailable=false; return memory; }
}
function emit() { for (const listener of listeners) listener(); }
function write(rows: NotificationReceipt[]) {
  memory = rows;
  try { localStorage.setItem(key, JSON.stringify({rows, dismissed:[...dismissedIds]})); } catch { storageAvailable=false; }
  emit();
}
async function transaction<T>(fn: () => T): Promise<T> {
  if (navigator.locks) return navigator.locks.request(key, fn);
  return fn();
}
export const appNotifications = {
  get history() { return read(); },
  get windowId() { return windowId; },
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  async publish(n: AppNotification, action?: () => void | Promise<void>) {
    if(n.resolvesId) { await this.dismiss(n.resolvesId); return; }
    n={...n,title:safeNotificationText(n.title),detail:n.detail ? safeNotificationText(n.detail) : undefined};
    await transaction(() => {
      const rows = read();
      if (dismissedIds.has(n.id)) return;
      const existing=rows.findIndex(row=>row.id===n.id || (n.type==='inbox.error' && n.incidentId && row.type===n.type && row.sourceId===n.sourceId && (row.host || '')===(n.host || '') && !row.incidentId));
      if(existing>=0) {
        const old=rows[existing];
        if(old.id!==n.id) dismissedIds.add(old.id);
        rows[existing]={...old,...n,at:n.at || old.at};
        if(JSON.stringify(old)!==JSON.stringify(rows[existing])) write(rows);
        return;
      }
      if (rows.some(row => row.id === n.id || (n.type==='app.error' && row.severity==='error' && !row.dismissed && (row.detail===n.detail || row.title===n.detail)) || (!n.incidentId && n.sourceId && row.sourceId===n.sourceId && (row.host || '')===(n.host || '') && n.type===row.type && n.workId===row.workId && n.sessionId===row.sessionId && n.severity==='error' && !row.dismissed && row.title===n.title))) return;
      if (action) actions.set(n.id, action);
      rows.push({...n, at:n.at || new Date().toISOString()});
      write(rows);
      window.dispatchEvent(new CustomEvent('chiso-notification', {detail:n}));
    });
  },
  async claim(id: string) {
    return transaction(() => {
      const rows = read();
      const row = rows.find(n => n.id === id);
      if (!row || row.presented || row.dismissed) return false;
      row.presented = true;
      row.presenter = windowId;
      write(rows);
      return true;
    });
  },
  async dismiss(id: string) {
    await transaction(() => { const rows = read(); dismissedIds.add(id); actions.delete(id); write(rows.filter(row => row.id !== id)); });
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

/** Shared error boundary for API calls. No automatic replay of mutations. */
export async function notificationFetch(input: RequestInfo | URL, init?: RequestInit, notification: {reportErrors?:boolean} = {}): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  try {
    const response = await globalThis.fetch(input, init);
    if (notification.reportErrors!==false && !response.ok && !init?.signal?.aborted) {
      const message = (await response.clone().text()).trim().slice(0, 800);
      await reportAppError(`Request failed (${response.status})`, message || response.statusText, `http:${url}:${response.status}`);
    }
    return response;
  } catch (error) {
    if (notification.reportErrors===false || (error as Error).name === 'AbortError') throw error;
    const message='The request did not reach Chiso. Check your connection and try again.';
    await reportAppError('Connection failed', message, `network:${url}`);
    throw new TypeError(message,{cause:error});
  }
}
export async function reportAppError(title: string, detail: string, source = title) {
  detail=detail.replace(/^(?:(?:Error|TypeError): )+/, '').trim();
  // One active receipt per error identity. A dismissed error can occur again.
  const active = read().find(n => n.severity === 'error' && (n.detail === detail || n.title === detail) && !n.dismissed);
  if (active) return;
  await appNotifications.publish({id:`${source}:${crypto.randomUUID()}`, type:'app.error', severity:'error', title, detail});
}

export function safeNotificationText(text:string):string {
  return text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi,'$1[redacted]@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g,'[redacted]')
    .replace(/(\b(?:authorization|access_token|refresh_token|api_key|token)\s*[:=]\s*)(?:Bearer\s+)?[^\s&,;]+/gi,'$1[redacted]');
}
const inboxSourceNames=new Map<string,string>();
/** Shared display projection for toast and history. IDs remain the action authority. */
export function notificationDisplay<T extends AppNotification>(n:T):T {
  const host=n.host || '';
  const chat=sdkChats.chats.find(c=>c.id===n.sessionId && (c.remoteHost || '')===host);
  const project=sdkChats.projects.find(p=>p.id===(chat?.workspaceId || n.projectId) && (p.remoteHost || '')===host);
  const machine=host ? remotesStore.hosts.find(h=>h.id===host)?.name || host.replace(/^ssh:/,'') : '';
  const origin=[project?.name || n.projectName, inboxSourceNames.get(`${host}:${n.sourceId}`) || n.sourceName || chat?.title || n.sessionName, machine].filter(Boolean).join(' · ');
  const date=(value?:string)=>value && !value.startsWith('0001') ? new Date(value).toLocaleString() : '';
  const retry=n.type==='inbox.error' ? [date(n.lastAttempt) ? `Last attempted ${date(n.lastAttempt)}.` : '', date(n.nextSync) ? `Retry scheduled ${date(n.nextSync)}${n.failures ? ` (attempt ${n.failures})` : ''}.` : 'Retry automatically scheduled.'].filter(Boolean).join(' ') : '';
  const sessionRetry=n.type==='inbox.session-check' ? `Last attempted ${date(n.lastAttempt) || date(n.at)}. ${n.failures || 1} unsuccessful check(s). Retry the Inbox read after restoring access.` : '';
  return {...n,title:safeNotificationText(origin ? `${origin} — ${n.title}` : n.title),detail:safeNotificationText([n.detail,retry,sessionRetry].filter(Boolean).join('\n'))};
}

interface InboxNotice { id?:string; incidentId?:string; kind:string; sourceId:string; sourceName?:string; projectName?:string; projectId?:string; message:string; severity:NotificationSeverity; workId?:string; at?:string; lastAttempt?:string; nextSync?:string; failures?:number; resolved?:boolean }
async function receiveInbox(n:InboxNotice, host='') {
  const id=`inbox:${host}:${n.incidentId && (n.kind==='inbox.error' || n.resolved) ? n.sourceId+':'+n.incidentId : n.id || `${n.sourceId}:${n.kind}:${n.message}`}`;
  if(n.resolved) {
    if(n.incidentId) await appNotifications.dismiss(id);
    else for(const receipt of read().filter(r=>r.type==='inbox.error' && r.sourceId===n.sourceId && (r.host || '')===host)) await appNotifications.dismiss(receipt.id);
    return;
  }
  const failed=n.kind==='inbox.error';
  return appNotifications.publish({id,incidentId:n.incidentId,type:n.kind,severity:n.severity,title:failed ? 'Inbox check unsuccessful' : n.message,detail:failed ? n.message : undefined,sourceId:n.sourceId,sourceName:n.sourceName,projectName:n.projectName,projectId:n.projectId,workId:n.workId,host,at:n.at,lastAttempt:n.lastAttempt,nextSync:n.nextSync,failures:n.failures,actionLabel:n.workId ? 'View work' : 'Open source'});
}

const deliveryFailures=new Map<string,number>();
const deliveryIncidents=new Map<string,string>();
async function checkNotificationDelivery(host:string, channel:string, check:()=>Promise<void>) {
  const identity=`${channel}:${host}`;
  const incidentKey=key+':delivery-incident:'+identity;
  try {
    await check();
    deliveryFailures.delete(identity);
    deliveryIncidents.delete(identity);
    try { localStorage.removeItem(incidentKey); } catch { /* Memory fallback. */ }
    for(const n of read().filter(n=>n.type===channel && (n.host || '')===host)) await appNotifications.dismiss(n.id);
  } catch {
    const failures=(deliveryFailures.get(identity) || 0)+1;
    deliveryFailures.set(identity,failures);
    // Quiet read-only reconnection first. An ongoing outage gets one receipt
    // for this machine/channel and successful delivery removes it quietly.
    if(failures<3) return;
    let incident=deliveryIncidents.get(identity);
    try { incident=incident || localStorage.getItem(incidentKey) || undefined; } catch { /* Memory fallback. */ }
    incident=incident || `${identity}:${crypto.randomUUID()}`;
    deliveryIncidents.set(identity,incident);
    try { localStorage.setItem(incidentKey,incident); } catch { /* Memory fallback. */ }
    await appNotifications.publish({id:incident,type:channel,host,severity:'warning',title:channel==='inbox.delivery' ? 'Inbox notification delivery interrupted' : 'Notification delivery interrupted',detail:'Saved sources and history are unchanged. Chiso will retry automatically. Check the machine connection if this continues.',at:new Date().toISOString()});
  }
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

  document.addEventListener('work-inbox-notification', event => { const n=(event as CustomEvent<InboxNotice & {host?:string}>).detail; void receiveInbox(n,n.host || ''); });
  // Saved Inbox retrieval is server-owned; this reads its durable event ledger
  // and never issues provider requests. Missing endpoints on older remote hosts
  // are ignored while their other notification producers continue to work.
  sdkChats.subscribe(emit);
  remotesStore.subscribe(emit);
  let inboxPending=false;
  async function pollInbox() {
    if(inboxPending) return;
    inboxPending=true;
    try {
      for (const host of ['', ...remotesStore.hosts.filter(h=>h.state==='connected').map(h=>h.id)]) await checkNotificationDelivery(host,'inbox.delivery',async()=>{
        const cursorKey=key+':inbox-cursor:'+host;
        const cursor=localStorage.getItem(cursorKey) || '';
        const response=await globalThis.fetch(`${BASE_PATH}${remoteChatPath(host,'/api/work-inbox/events').slice(1)}?after=${encodeURIComponent(cursor)}`,{cache:'no-store'});
        if(response.status===404) return;
        if(!response.ok) throw new Error(`HTTP ${response.status}`);
        const {events,origins}=await response.json() as {events:InboxNotice[];origins?:{id:string;name:string}[]};
        for(const source of origins || []) inboxSourceNames.set(`${host}:${source.id}`,source.name);
        emit();
        const settled=new Set(events.filter(e=>e.resolved && e.incidentId).map(e=>e.incidentId));
        for(const event of events.filter(e=>e.resolved || !e.incidentId || !settled.has(e.incidentId))) { await receiveInbox(event,host); if(event.id) localStorage.setItem(cursorKey,event.id); }
      });
    }
    finally { inboxPending=false; }
  }
  void pollInbox();
  window.setInterval(()=>{void pollInbox();},15000);

  window.addEventListener('unhandledrejection', e => { void reportAppError('Application error', String(e.reason instanceof Error ? e.reason.message : e.reason)); });
  window.addEventListener('error', e => { if (e.message) void reportAppError('Application error', e.message); });
  window.addEventListener('offline', () => { void reportAppError('You are offline', 'Chiso will reconnect when your connection returns.', 'offline'); });
  let pending = false;
  async function poll() {
    if (pending) return;
    pending = true;
    try {
      for (const host of ['', ...remotesStore.hosts.filter(h => h.state === 'connected').map(h => h.id)]) await checkNotificationDelivery(host,'notification.delivery',async()=>{
        const cursorKey = key + ':cursor:' + host;
        const after = Number(localStorage.getItem(cursorKey) || 0);
        const response = await globalThis.fetch(`${BASE_PATH}${remoteChatPath(host,'/api/notifications').slice(1)}?after=${after}`, {cache:'no-store'});
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = await response.json() as {events:AppNotification[];cursor:number};
        const settled=new Set(result.events.map(n=>n.resolvesId).filter(Boolean));
        for (const n of result.events) {
          if(!n.resolvesId && settled.has(n.incidentId || n.id)) continue;
          await appNotifications.publish({...n,host,id:`${host}:${n.incidentId || n.id}`,resolvesId:n.resolvesId ? `${host}:${n.resolvesId}` : undefined});
        }
        localStorage.setItem(cursorKey, String(Math.max(result.cursor, Number(localStorage.getItem(cursorKey) || 0))));
      });
    } finally { pending = false; }
  }
  void poll();
  window.setInterval(() => { void poll(); }, 2500);
  window.addEventListener('online', () => { void poll(); });
}

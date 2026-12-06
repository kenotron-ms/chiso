import { remotesStore } from './remotes-store.js';
import { remoteChatPath } from './remote-chat-routes.js';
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
    await transaction(() => {
      const rows = read();
      if (dismissedIds.has(n.id) || rows.some(row => row.id === n.id || (n.type==='app.error' && row.severity==='error' && !row.dismissed && (row.detail===n.detail || row.title===n.detail)) || (n.sourceId && row.sourceId===n.sourceId && n.severity==='error' && !row.dismissed && row.title===n.title))) return;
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
  async function pollInbox() {
    if(inboxPending) return;
    inboxPending=true;
    try {
      for (const host of ['', ...remotesStore.hosts.filter(h=>h.state==='connected').map(h=>h.id)]) {
        const cursorKey=key+':inbox-cursor:'+host;
        const cursor=localStorage.getItem(cursorKey) || '';
        const response=await globalThis.fetch(`${BASE_PATH}${remoteChatPath(host,'/api/work-inbox/events').slice(1)}?after=${encodeURIComponent(cursor)}`,{cache:'no-store'});
        if(response.status===404) continue;
        if(!response.ok) throw new Error(`HTTP ${response.status}`);
        const {events}=await response.json() as {events:InboxNotice[]};
        for(const event of events) { await receiveInbox(event,host); if(event.id) localStorage.setItem(cursorKey,event.id); }
      }
    } catch { void reportAppError('Inbox notifications interrupted','Saved Inbox sources are unchanged. Chiso will retry automatically.','inbox-delivery'); }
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
      for (const host of ['', ...remotesStore.hosts.filter(h => h.state === 'connected').map(h => h.id)]) {
        const cursorKey = key + ':cursor:' + host;
        const after = Number(localStorage.getItem(cursorKey) || 0);
        const response = await globalThis.fetch(`${BASE_PATH}${remoteChatPath(host,'/api/notifications').slice(1)}?after=${after}`, {cache:'no-store'});
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = await response.json() as {events:AppNotification[];cursor:number};
        for (const n of result.events) await appNotifications.publish({...n, host, id:`${host}:${n.id}`});
        localStorage.setItem(cursorKey, String(Math.max(result.cursor, Number(localStorage.getItem(cursorKey) || 0))));
      }
    } catch {
      if (navigator.onLine) void reportAppError('Notification delivery interrupted', 'Your notification history is safe. Chiso will retry automatically.', 'notification-sync');
    } finally { pending = false; }
  }
  void poll();
  window.setInterval(() => { void poll(); }, 2500);
  window.addEventListener('online', () => { void poll(); });
}

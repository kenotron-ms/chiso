import { apiPath } from './base-path.js';

export type InboxIssue = {
  id:number; number:number; title:string; body:string | null; state:'open' | 'closed';
  assignees:{login:string}[]; updated_at?:string;
};
export type InboxEntry = {
  issue:InboxIssue; incoming:boolean; present:boolean; work?:{id:string;reference?:string;title:string;status:string};
  claim:'local' | 'upstream' | 'failed'; claimError?:string;
};
export type InboxSource = {
  id:string; provider:'github'; projectId:string; repository:string; account:string;
  labels:string; assignee:string; claimLabel:string; revision:number;
  lastSync:string; nextSync:string; error?:string; requests:number; notModified:number;
  items:InboxEntry[];
};
/** Typed integration seam for the common toast surface. No dependency on a toast renderer. */
export type WorkInboxNotification = {id?:string;projectId?:string;at?:string} & (
  | { kind:'inbox.source-saved' | 'inbox.source-removed' | 'inbox.synced'; sourceId:string; message:string; severity:'success' }
  | { kind:'inbox.arrivals'; id:string; sourceId:string; projectId:string; message:string; severity:'success'; count:number; at:string }
  | { kind:'inbox.handoff'; sourceId:string; workId:string; message:string; severity:'success' }
  | { kind:'inbox.returned'; sourceId:string; issueId:number; message:string; severity:'success' }
  | { kind:'inbox.error' | 'inbox.claim-failed'; sourceId:string; message:string; severity:'error'; workId?:string });
export function notifyWorkInbox(target:EventTarget, detail:WorkInboxNotification) {
  const identity = 'workId' in detail ? detail.workId : 'issueId' in detail ? detail.issueId : detail.message;
  const event = {...detail,id:detail.id || `${detail.kind}:${detail.sourceId}:${identity}`};
  target.dispatchEvent(new CustomEvent<WorkInboxNotification>('work-inbox-notification', {detail:event,bubbles:true,composed:true}));
}
declare global {
  interface HTMLElementEventMap { 'work-inbox-notification':CustomEvent<WorkInboxNotification> }
  interface DocumentEventMap { 'work-inbox-notification':CustomEvent<WorkInboxNotification> }
}

// One short ledger read per app document every 15s, independent of the
// mounted Work view. Provider retrieval is exclusively the server's job.
let inboxNotificationsStarted = false;
export function startWorkInboxNotifications() {
  if (inboxNotificationsStarted) return;
  inboxNotificationsStarted = true;
  let reading = false;
  const read = async () => {
    if (reading) return;
    reading = true;
    try {
      const cursor = localStorage.getItem('work-inbox-event-cursor') || '';
      const response = await fetch(apiPath(`/api/work-inbox/events?after=${encodeURIComponent(cursor)}`),{cache:'no-store',signal:AbortSignal.timeout(10000)});
      if (!response.ok) return;
      const {events} = await response.json() as {events:WorkInboxNotification[]};
      for (const detail of events) {
        if (!detail.id || !detail.kind.startsWith('inbox.')) continue;
        notifyWorkInbox(document,detail);
        localStorage.setItem('work-inbox-event-cursor',detail.id);
      }
    } catch { /* The next read catches up from the durable cursor after reconnect. */ }
    finally { reading = false; }
  };
  void read();
  window.setInterval(() => void read(),15000);
  window.addEventListener('online',() => void read());
}

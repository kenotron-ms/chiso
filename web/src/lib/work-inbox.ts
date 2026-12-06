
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
  lastAttempt?:string; failures?:number; lastSync:string; nextSync:string; error?:string; requests:number; notModified:number;
  items:InboxEntry[];
};
/** Typed integration seam for the common toast surface. No dependency on a toast renderer. */
export type WorkInboxNotification = {host?:string;sourceName?:string;projectName?:string;id?:string;projectId:string;at?:string} & (
  | { kind:'inbox.source-saved' | 'inbox.source-removed' | 'inbox.synced'; sourceId:string; message:string; severity:'success' }
  | { kind:'inbox.arrivals'; id:string; sourceId:string; projectId:string; message:string; severity:'success'; count:number; at:string }
  | { kind:'inbox.handoff'; sourceId:string; workId:string; message:string; severity:'success' }
  | { kind:'inbox.returned'; sourceId:string; issueId:number; message:string; severity:'success' }
  | { kind:'inbox.error' | 'inbox.claim-failed'; sourceId:string; message:string; severity:'error'; workId?:string });
export function notifyWorkInbox(target:EventTarget, detail:WorkInboxNotification) {
  // Durable server events keep their ID; each completed UI action gets one
  // identity that survives forwarding without suppressing a later action.
  const event = {...detail,id:detail.id || crypto.randomUUID()};
  target.dispatchEvent(new CustomEvent<WorkInboxNotification>('work-inbox-notification', {detail:event,bubbles:true,composed:true}));
}
declare global {
  interface HTMLElementEventMap { 'work-inbox-notification':CustomEvent<WorkInboxNotification> }
  interface DocumentEventMap { 'work-inbox-notification':CustomEvent<WorkInboxNotification> }
}

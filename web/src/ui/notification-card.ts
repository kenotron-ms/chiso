import { css, html, nothing } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert, X } from 'lucide';
import { icon } from '../lib/icons.js';
import { notificationActionLabel, notificationOriginLabel, type NotificationReceipt } from '../lib/app-notifications.js';
import './button.js';

interface CardActions {
  activate(notification:NotificationReceipt):void;
  dismiss(notification:NotificationReceipt):void;
  markRead?(notification:NotificationReceipt):void;
}

/** One semantic primary control, with dismissal and secondary actions as siblings. */
export function notificationCard(n:NotificationReceipt, actions:CardActions, history=false) {
  const label=notificationActionLabel(n);
  const description=n.origin || n.detail || history ? `notification-description-${encodeURIComponent(n.id)}` : nothing;
  const symbol=n.type==='pending' ? LoaderCircle : ({error:CircleAlert,warning:TriangleAlert,success:CircleCheck,info:Info})[n.severity];
  const content=html`<span class="notification-symbol" aria-hidden="true">${icon(symbol,{size:16})}</span><span class="notification-copy"><span class="notification-title">${n.title}</span><span id=${description}>${n.origin ? html`<span class="notification-origin">${notificationOriginLabel(n)}</span>` : nothing}${n.detail ? html`<span class="notification-detail">${n.detail}</span>` : nothing}${history ? html`<time>${new Date(n.at).toLocaleString()}</time>` : nothing}</span></span>`;
  return html`<div class="notification-card ${history ? 'notification-history' : ''} ${history && !n.read ? 'notification-unread' : ''}" data-severity=${n.severity}>
    ${label ? html`<button type="button" class="notification-body" data-notification-action="activate" aria-label=${`${label}: ${n.title}`} aria-describedby=${description} @click=${(event:MouseEvent)=>{
      if(event.detail && window.getSelection()?.toString()) return;
      actions.activate(n);
    }}>${content}</button>` : html`<div class="notification-body">${content}</div>`}
    <chiso-ui-button class="notification-close" data-notification-action="dismiss" icon-only size="large" variant="quiet" accessible-label="Dismiss notification" tooltip="Dismiss" @click=${()=>actions.dismiss(n)}>${icon(X,{size:16})}</chiso-ui-button>
    ${history ? html`<div class="notification-secondary">${(n.sessionIds?.length || 0)>1 ? repeat(n.sessionIds!,sessionId=>sessionId,(sessionId,index)=>html`<chiso-ui-button data-notification-action="activate" data-notification-session-id=${sessionId} size="small" variant="quiet" @click=${()=>actions.activate({...n,workId:undefined,sessionId})}>${n.sessionNames?.[sessionId] || `Chat ${index+1}`}</chiso-ui-button>`) : nothing}${!n.read ? html`<chiso-ui-button data-notification-action="read" size="small" variant="quiet" @click=${()=>actions.markRead?.(n)}>Mark read</chiso-ui-button>` : nothing}</div>` : nothing}
  </div>`;
}

export const notificationCardStyles=css`
  .notification-card { display:grid; grid-template-columns:minmax(0,1fr) var(--ui-control-lg); align-items:start; color:var(--ui-text); }
  .notification-body { box-sizing:border-box; display:flex; align-items:start; gap:var(--ui-space-4); width:100%; min-width:0; min-height:var(--ui-control-lg); margin:0; padding:var(--ui-space-5); border:0; border-radius:var(--ui-radius-sm); background:transparent; color:inherit; font:inherit; text-align:start; -webkit-user-select:text; user-select:text; }
  button.notification-body { cursor:pointer; }
  button.notification-body:hover { background:var(--ui-surface-hover); }
  button.notification-body:focus-visible { outline:var(--ui-space-1) solid var(--ui-focus); outline-offset:calc(-1 * var(--ui-space-1)); }
  .notification-copy { display:block; min-width:0; flex:1; }
  .notification-title { display:block; font-weight:600; overflow-wrap:anywhere; }
  .notification-origin, .notification-detail { display:block; color:var(--ui-text-muted); margin-top:var(--ui-space-2); overflow-wrap:anywhere; white-space:pre-wrap; }
  .notification-detail { max-height:var(--notification-detail-height,8em); overflow:auto; }
  .notification-history .notification-detail { max-height:none; overflow:visible; }
  .notification-symbol { display:flex; flex:none; padding-top:var(--ui-space-1); color:var(--ui-accent); }
  [data-severity='error'] .notification-symbol { color:var(--ui-danger); }
  [data-severity='warning'] .notification-symbol { color:var(--ui-warning); }
  [data-severity='success'] .notification-symbol { color:var(--ui-success); }
  .notification-close { align-self:start; }
  .notification-close::part(button) { border-radius:var(--ui-radius-pill); border-color:var(--ui-border); color:var(--ui-text-muted); }
  .notification-secondary { grid-column:1 / -1; display:flex; flex-wrap:wrap; gap:var(--ui-space-2); padding:0 var(--ui-space-5) var(--ui-space-5); }
  .notification-secondary:empty { display:none; }
  .notification-secondary chiso-ui-button { min-width:0; max-width:100%; }
  .notification-secondary chiso-ui-button::part(button) { white-space:normal; overflow-wrap:anywhere; text-align:start; }
  .notification-card time { display:block; color:var(--ui-text-muted); font-size:var(--ui-text-xs); margin-top:var(--ui-space-2); }
  .notification-unread .notification-title::before { content:''; display:inline-block; width:var(--ui-space-3); height:var(--ui-space-3); margin-right:var(--ui-space-3); border-radius:var(--ui-radius-pill); background:var(--ui-attention); }
`;

import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { Bell, X } from 'lucide';
import { icon } from '../lib/icons.js';
import { appNotifications, reportAppError, type NotificationReceipt } from '../lib/app-notifications.js';
import { phoneNotificationMedia } from '../lib/notification-layout.js';
import { repeat } from 'lit/directives/repeat.js';
import { popupPresence } from '../lib/popup-presence.js';
import { notificationCard, notificationCardStyles } from './notification-card.js';
import './button.js';
import './menu.js';

/** History entry point; app-global toast delivery stays in the host. */
@customElement('chiso-notification-bell')
export class ChisoNotificationBell extends LitElement {
  @property({type:Boolean}) compact = false;
  @state() private open = false;
  @state() private revision = 0;
  private unsubscribe?: () => void;
  private swipe?: {pointer:number;row:HTMLElement;x:number;y:number;dx:number;horizontal:boolean};
  private suppressClickUntil=0;
  private pendingRevision=false;
  private changed=()=>{if(this.swipe)this.pendingRevision=true;else this.revision++;};
  private flushRevision(){if(this.pendingRevision){this.pendingRevision=false;this.revision++;}};
  static override styles = css`
    ${notificationCardStyles}
    :host { display:flex; position:relative; -webkit-app-region:no-drag; app-region:no-drag; }
    .dot { position:absolute; top:20%; right:20%; width:var(--ui-space-3); height:var(--ui-space-3); border-radius:var(--ui-radius-pill); background:var(--ui-attention); pointer-events:none; }
    chiso-ui-menu { --ui-menu-width:var(--ui-notification-history-width); width:min(var(--ui-notification-history-width),calc(100vw - var(--ui-space-8))); padding:var(--ui-space-5); }
    header, .actions { display:flex; align-items:center; gap:var(--ui-space-2); }
    .actions { flex-wrap:wrap; }
    .actions chiso-ui-button { min-width:0; max-width:100%; }
    .actions chiso-ui-button::part(button) { white-space:normal; overflow-wrap:anywhere; text-align:start; }
    header { justify-content:space-between; } h2 { margin:0; font-size:var(--ui-text-lg); }
    ol { margin:0; padding:0; list-style:none; }
    li { padding:0; border-bottom:var(--ui-space-px) solid var(--ui-border); }
    li { touch-action:pan-y pinch-zoom; translate:var(--notification-swipe,0px) 0; transition:translate 160ms ease; }
    li[data-swiping] { transition:none; user-select:none; }
    @media(prefers-reduced-motion:reduce) { li { transition:none; } }
    li:last-child { border-bottom:0; }
    .empty { padding:var(--ui-space-7) 0; }
    @media(max-width:700px) { chiso-ui-menu { width:100vw; } }
  `;
  override connectedCallback() { super.connectedCallback(); this.unsubscribe=appNotifications.subscribe(this.changed); document.addEventListener('pointerdown',this.outside,true); }
  override disconnectedCallback() { this.unsubscribe?.(); document.removeEventListener('pointerdown',this.outside,true); super.disconnectedCallback(); }
  private swipeStart(event:PointerEvent) {
    if(!this.swipe) this.suppressClickUntil=0;
    if(event.pointerType!=='touch' || !event.isPrimary || !matchMedia(phoneNotificationMedia).matches || this.swipe) return;
    const row=event.currentTarget as HTMLElement;
    this.swipe={pointer:event.pointerId,row,x:event.clientX,y:event.clientY,dx:0,horizontal:false};
  }
  private swipeMove(event:PointerEvent) {
    const swipe=this.swipe;
    if(!swipe || swipe.pointer!==event.pointerId) return;
    const dx=event.clientX-swipe.x,dy=event.clientY-swipe.y;
    if(!swipe.horizontal) {
      if(Math.max(Math.abs(dx),Math.abs(dy))<10) return;
      if(Math.abs(dy)>=Math.abs(dx)) {this.suppressClickUntil=performance.now()+500;this.swipe=undefined;this.flushRevision();return;}
      swipe.horizontal=true;
      swipe.row.setPointerCapture(event.pointerId);
      swipe.row.dataset.swiping='';
    }
    event.preventDefault();
    swipe.dx=dx;
    swipe.row.style.setProperty('--notification-swipe',`${dx}px`);
  }
  private swipeEnd(event:PointerEvent) {
    const swipe=this.swipe;
    if(!swipe || swipe.pointer!==event.pointerId) return;
    // Capture transferred from a descendant is still owned by this row.
    if(event.type==='lostpointercapture' && (event.target!==swipe.row || swipe.row.hasPointerCapture(event.pointerId))) return;
    this.swipe=undefined;
    this.flushRevision();
    swipe.row.style.removeProperty('--notification-swipe');
    delete swipe.row.dataset.swiping;
    if(swipe.row.hasPointerCapture(event.pointerId)) swipe.row.releasePointerCapture(event.pointerId);
    if(swipe.horizontal) this.suppressClickUntil=performance.now()+400;
    if(event.type==='pointerup' && Math.abs(swipe.dx)>=Math.min(96,Math.max(56,swipe.row.clientWidth*.25))) {
      // A gesture does not move keyboard focus. The explicit Dismiss control
      // retains its existing focus handoff for keyboard/screen-reader users.
      void appNotifications.dismiss(swipe.row.dataset.notificationId!);
    }
  }
  private swipeClick(event:MouseEvent) {
    if(event.detail!==0 && performance.now()<this.suppressClickUntil) {event.preventDefault();event.stopImmediatePropagation();}
  }
  private outside = (event:PointerEvent) => {
    const panel=this.renderRoot.querySelector('chiso-ui-menu');
    if(this.open && panel && !panel.hasAttribute('data-sheet') && !event.composedPath().includes(this)) this.close(false);
  };
  private close(restore=true) { this.open=false; if(restore) this.renderRoot.querySelector<HTMLElement>('chiso-ui-button')?.focus(); }
  private async markRead(ids:string[]) {
    await appNotifications.markRead(ids);
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('[accessible-label="Close notifications"]')?.focus();
  }
  private async dismissNotice(id:string) {
    await appNotifications.dismiss(id);
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('[accessible-label="Close notifications"]')?.focus();
  }
  private async dismissAll(snapshot:NotificationReceipt[]) {
    if(!this.open) return;
    this.close();
    try { await appNotifications.dismissAll(snapshot); }
    catch(error) {
      // Keep failed receipts available on reopen; never turn a failed write
      // into an unhandled rejection or move focus after acknowledgement.
      await reportAppError('Notifications could not be dismissed',String(error instanceof Error ? error.message : error),'notification-dismiss-all').catch(()=>{ /* Original receipts remain available if storage still rejects writes. */ });
    }
  }
  override render() {
    void this.revision;
    const rows=appNotifications.history;
    const unread=rows.filter(n=>!n.read).length;
    return html`<chiso-ui-button icon-only variant="quiet" size=${this.compact ? 'large' : 'small'} accessible-label=${unread ? `Notifications, ${unread} unread` : 'Notifications'} tooltip="Notifications" haspopup="dialog" .expanded=${this.open} @click=${()=>this.open ? this.close() : this.open=true}>${icon(Bell,{size:17})}${unread ? html`<span class="dot" aria-hidden="true"></span>` : nothing}</chiso-ui-button>
      ${popupPresence(this.open ? html`<chiso-ui-menu content label="Notification history" .reference=${this.renderRoot.querySelector('chiso-ui-button')} @menu-dismiss=${(e:CustomEvent)=>{e.stopPropagation();this.close(e.detail?.restoreFocus !== false);}}><section><header><h2>Notifications</h2><chiso-ui-button icon-only size="small" variant="quiet" accessible-label="Close notifications" @click=${()=>this.close()}>${icon(X,{size:16})}</chiso-ui-button></header>
      ${rows.length ? html`<div class="actions">${unread ? html`<chiso-ui-button size="small" variant="quiet" @click=${()=>void this.markRead(rows.map(n=>n.id))}>Mark all read</chiso-ui-button>` : nothing}<chiso-ui-button size="small" variant="quiet" @click=${()=>void this.dismissAll(rows)}>Dismiss all</chiso-ui-button></div><ol>${repeat([...rows].reverse(),n=>n.id,n=>html`<li @pointerdown=${this.swipeStart} @pointermove=${this.swipeMove} @pointerup=${this.swipeEnd} @pointercancel=${this.swipeEnd} @lostpointercapture=${this.swipeEnd} @click=${{handleEvent:(event:MouseEvent)=>this.swipeClick(event),capture:true}} class=${n.read ? '' : 'unread'} data-notification-id=${n.id}>${notificationCard(n,{
        activate:notice=>{if(!this.open)return;this.close();void appNotifications.act(notice).catch(error=>reportAppError('Notification action failed',String(error),'notification-action'));},
        dismiss:notice=>{void this.dismissNotice(notice.id);},
        markRead:notice=>{void this.markRead([notice.id]);},
      },true)}</li>`)}</ol>` : html`<p class="empty">No notifications yet.</p>`}</section></chiso-ui-menu>` : nothing)}`;
  }
}

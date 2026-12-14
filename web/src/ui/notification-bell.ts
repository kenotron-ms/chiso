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
import type { ChisoUIMenu } from './menu.js';

/** History entry point; app-global toast delivery stays in the host. */
@customElement('chiso-notification-bell')
export class ChisoNotificationBell extends LitElement {
  @property({type:Boolean}) compact = false;
  @property({type:Boolean}) sheet = false;
  @property() placement: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' = 'top-start';
  @state() private open = false;
  @state() private revision = 0;
  private unsubscribe?: () => void;
  private swipe?: {pointer:number;row:HTMLElement;notification:NotificationReceipt;x:number;y:number;dx:number;horizontal:boolean};
  private suppressClick=false;
  private swipeTask?:number;
  private pressed?:NotificationReceipt;
  private pressedAction?:{kind:string;sessionId?:string;control:HTMLElement;pointerType:string};
  private retainedFocus?:HTMLElement;
  private pendingRevision=false;
  private changed=()=>{if(this.swipe)this.pendingRevision=true;else this.refreshHistory();};
  private flushRevision(){if(this.pendingRevision){this.pendingRevision=false;this.refreshHistory();}};
  static override styles = css`
    ${notificationCardStyles}
    :host { display:flex; position:relative; -webkit-app-region:no-drag; app-region:no-drag; }
    .dot { position:absolute; top:20%; right:20%; width:var(--ui-space-3); height:var(--ui-space-3); border-radius:var(--ui-radius-pill); background:var(--ui-attention); pointer-events:none; }
    chiso-ui-menu:not([data-sheet]) { --ui-menu-width:var(--ui-notification-history-width); width:min(var(--ui-notification-history-width),calc(100vw - var(--ui-space-8))); padding:var(--ui-space-5); }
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
  `;
  override connectedCallback() { super.connectedCallback(); this.unsubscribe=appNotifications.subscribe(this.changed); document.addEventListener('pointerdown',this.outside,true); }
  private refreshHistory = () => {
    const panel = this.renderRoot.querySelector('chiso-ui-menu');
    const hadFocus = panel?.matches(':focus-within');
    this.revision++;
    if (hadFocus) void this.updateComplete.then(() => {
      if (this.open && panel?.isConnected && !panel.matches(':focus-within') && document.activeElement === document.body) {
        this.renderRoot.querySelector<HTMLElement>('[accessible-label="Close notifications"]')?.focus();
      }
    });
  };
  protected override willUpdate() {
    this.retainedFocus=undefined;
    for(const control of this.renderRoot.querySelectorAll<HTMLElement>('.notification-secondary chiso-ui-button')) {
      const focused=control.shadowRoot?.activeElement;
      if(focused instanceof HTMLElement) {this.retainedFocus=focused;break;}
    }
  }
  protected override updated() {
    const focused=this.retainedFocus;this.retainedFocus=undefined;
    // Moving a keyed control can clear browser focus. Restore only that same
    // connected control, when the render left focus on the document body.
    if(this.open && focused?.isConnected && document.hasFocus() && document.activeElement===document.body) focused.focus();
  }
  override disconnectedCallback() { this.cancelSwipe();this.pressed=undefined;this.pressedAction=undefined;this.unsubscribe?.(); document.removeEventListener('pointerdown',this.outside,true); super.disconnectedCallback(); }
  private cancelSwipe() {
    window.clearTimeout(this.swipeTask);this.swipeTask=undefined;
    const swipe=this.swipe;this.swipe=undefined;
    if(swipe) {
      swipe.row.style.removeProperty('--notification-swipe');delete swipe.row.dataset.swiping;
      if(swipe.row.hasPointerCapture(swipe.pointer)) swipe.row.releasePointerCapture(swipe.pointer);
      this.suppressClick ||= swipe.horizontal;
    }
    this.flushRevision();
  }
  private swipeStart(event:PointerEvent,notification:NotificationReceipt) {
    if(event.isPrimary && event.button===0 && !this.swipe) {
      this.pressed=notification;
      const control=event.composedPath().find(node=>node instanceof HTMLElement && node.dataset.notificationAction) as HTMLElement|undefined;
      this.pressedAction=control ? {kind:control.dataset.notificationAction!,sessionId:control.dataset.notificationSessionId,control,pointerType:event.pointerType} : undefined;
    }
    if(!this.swipe) this.suppressClick=false;
    if(event.pointerType!=='touch' || !event.isPrimary || !matchMedia(phoneNotificationMedia).matches || this.swipe) return;
    const row=event.currentTarget as HTMLElement;
    this.swipe={pointer:event.pointerId,row,notification,x:event.clientX,y:event.clientY,dx:0,horizontal:false};
  }
  private swipeMove(event:PointerEvent) {
    const swipe=this.swipe;
    if(!swipe || swipe.pointer!==event.pointerId) return;
    const dx=event.clientX-swipe.x,dy=event.clientY-swipe.y;
    if(!swipe.horizontal) {
      if(Math.max(Math.abs(dx),Math.abs(dy))<10) return;
      if(Math.abs(dy)>=Math.abs(dx)) {this.suppressClick=true;this.cancelSwipe();return;}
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
    swipe.row.style.removeProperty('--notification-swipe');
    delete swipe.row.dataset.swiping;
    if(swipe.row.hasPointerCapture(event.pointerId)) swipe.row.releasePointerCapture(event.pointerId);
    if(swipe.horizontal) this.suppressClick=true;
    if(event.type==='pointerup' && Math.abs(swipe.dx)>=Math.min(96,Math.max(56,swipe.row.clientWidth*.25))) {
      // A gesture does not move keyboard focus. The explicit Dismiss control
      // retains its existing focus handoff for keyboard/screen-reader users.
      void appNotifications.dismiss(swipe.notification.id,swipe.notification);
    }
    // Keep the displayed snapshot through the compatibility click as well.
    window.clearTimeout(this.swipeTask);
    this.swipeTask=window.setTimeout(()=>this.cancelSwipe(),0);
  }
  private swipeClick(event:MouseEvent) {
    const pressed=this.pressed,action=this.pressedAction;
    this.pressed=undefined;this.pressedAction=undefined;
    if(event.detail===0) return;
    if(!pressed && !this.suppressClick) return;
    event.preventDefault();event.stopImmediatePropagation();
    if(this.suppressClick || !pressed || (event.currentTarget as HTMLElement).dataset.notificationId!==pressed.id) return;
    if(action && action.pointerType!=='touch' && !event.composedPath().includes(action.control)) return;
    if(action?.kind==='activate' && !action.sessionId && window.getSelection()?.toString()) return;
    if(action?.kind==='activate') this.activateNotice(action.sessionId ? {...pressed,workId:undefined,sessionId:action.sessionId} : pressed);
    else if(action?.kind==='dismiss') void this.dismissNotice(pressed);
    else if(action?.kind==='read') void this.markRead([pressed]);
  }
  private activateNotice(notice:NotificationReceipt) {if(!this.open)return;this.close();void appNotifications.act(notice).catch(error=>reportAppError('Notification action failed',String(error),'notification-action'));}
  private outside = (event:PointerEvent) => {
    const panel=this.renderRoot.querySelector('chiso-ui-menu');
    if(this.open && panel && !panel.hasAttribute('data-sheet') && !event.composedPath().includes(this)) this.close(false);
  };
  private close(restore=true) { this.cancelSwipe();this.renderRoot.querySelector<ChisoUIMenu>('chiso-ui-menu')?.releaseModalBackground();this.open=false; if(restore) this.renderRoot.querySelector<HTMLElement>('chiso-ui-button')?.focus(); }
  private async markRead(snapshot:NotificationReceipt[]) {
    await appNotifications.markRead(snapshot.map(n=>n.id),snapshot);
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('[accessible-label="Close notifications"]')?.focus();
  }
  private async dismissNotice(notification:NotificationReceipt) {
    await appNotifications.dismiss(notification.id,notification);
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
      ${popupPresence(this.open ? html`<chiso-ui-menu content .sheet=${this.sheet} label="Notification history" .placement=${this.placement} .reference=${this.renderRoot.querySelector('chiso-ui-button')} @menu-dismiss=${(e:CustomEvent)=>{e.stopPropagation();this.close(e.detail?.restoreFocus !== false);}}><section><header><h2>Notifications</h2><chiso-ui-button icon-only size="small" variant="quiet" accessible-label="Close notifications" @click=${()=>this.close()}>${icon(X,{size:16})}</chiso-ui-button></header>
      ${rows.length ? html`<div class="actions">${unread ? html`<chiso-ui-button size="small" variant="quiet" @click=${()=>void this.markRead(rows)}>Mark all read</chiso-ui-button>` : nothing}<chiso-ui-button size="small" variant="quiet" @click=${()=>void this.dismissAll(rows)}>Dismiss all</chiso-ui-button></div><ol>${repeat([...rows].reverse(),n=>n.id,n=>html`<li @pointerdown=${(event:PointerEvent)=>this.swipeStart(event,n)} @pointermove=${this.swipeMove} @pointerup=${this.swipeEnd} @pointercancel=${this.swipeEnd} @lostpointercapture=${this.swipeEnd} @click=${{handleEvent:(event:MouseEvent)=>this.swipeClick(event),capture:true}} class=${n.read ? '' : 'unread'} data-notification-id=${n.id}>${notificationCard(n,{
        activate:notice=>{this.activateNotice(notice);},
        dismiss:notice=>{void this.dismissNotice(notice);},
        markRead:notice=>{void this.markRead([notice]);},
      },true)}</li>`)}</ol>` : html`<p class="empty">No notifications yet.</p>`}</section></chiso-ui-menu>` : nothing)}`;
  }
}

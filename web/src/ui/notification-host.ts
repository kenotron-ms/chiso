import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import 'sonner-web-component';
import { ensurePopoverStyles } from '../lib/popover-support.js';
import type { ConfigureOptions, Toast, ToastOptions } from 'sonner-web-component';
interface SonnerElement extends HTMLElement { add(level:string, message:string, options?:ToastOptions):number; dismiss(id:number):void; configure(options:ConfigureOptions):void; getToasts():(Toast & {el:HTMLLIElement;pauseTimer():void;startTimer():void})[] }
import { appNotifications, type NotificationReceipt } from '../lib/app-notifications.js';

function activeModal(root:Document | ShadowRoot = document):HTMLDialogElement | undefined {
  let found:HTMLDialogElement | undefined;
  for(const element of root.querySelectorAll('*')) {
    if(element instanceof HTMLDialogElement && element.open && element.matches(':modal')) found=element;
    if(element.shadowRoot) found=activeModal(element.shadowRoot) || found;
  }
  return found;
}

/** Library owns toast lifecycle; the host scopes announcements and delivery. */
@customElement('chiso-notification-host')
export class ChisoNotificationHost extends LitElement {
  @state() private historyOpen = false;
  @state() private revision = 0;
  @state() private announcement = '';
  @state() private urgentAnnouncement = '';
  private unsubscribe?: () => void;
  private pumping = false;
  private pumpAgain = false;
  private restored = false;
  private visible = new Map<string, {id:number; notification:NotificationReceipt}>();
  private adapted = false;
  private lastQueuedCount = 0;
  private layoutTimer?: number;
  static override styles = css`
    :host { font:var(--ui-text-md)/1.45 var(--ui-font-sans); color:var(--ui-text); }
    .announcer { position:absolute; width:var(--ui-space-px); height:var(--ui-space-px); overflow:hidden; clip-path:inset(50%); }
    .title { font-weight:600; } .detail { color:var(--ui-text-muted); margin:var(--ui-space-1) 0 var(--ui-space-3); overflow-wrap:anywhere; max-height:8em; overflow:auto; }
    button { font:inherit; color:var(--ui-accent); background:transparent; border:var(--ui-space-px) solid transparent; border-radius:var(--ui-radius-sm); cursor:pointer; padding:var(--ui-space-2) var(--ui-space-3); }
    button:focus-visible { outline:var(--ui-space-1) solid var(--ui-accent); outline-offset:var(--ui-space-1); }
    .history-toggle { position:fixed; bottom:calc(var(--ui-space-4) + env(safe-area-inset-bottom)); right:var(--ui-space-6); z-index:var(--ui-z-toast); background:var(--ui-surface-raised); border-color:var(--ui-border); color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    dialog { position:fixed; inset:auto var(--ui-space-6) var(--ui-space-11) auto; width:min(var(--ui-notification-history-width),calc(100vw - var(--ui-space-11))); max-height:65dvh; margin:0; padding:var(--ui-space-6); border:var(--ui-space-px) solid var(--ui-border); border-radius:var(--ui-radius-lg); background:var(--ui-surface-raised); color:var(--ui-text); box-shadow:var(--ui-shadow-menu); }
    header { display:flex; justify-content:space-between; align-items:center; gap:var(--ui-space-5); } h2 { margin:0; font-size:var(--ui-text-lg); }
    ol { padding:0; list-style:none; } li { padding:var(--ui-space-5) 0; border-bottom:var(--ui-space-px) solid var(--ui-border); } time { font-size:var(--ui-text-xs); color:var(--ui-text-muted); }
    @media (max-width:767.98px) { .history-toggle { bottom:calc(var(--notification-history-bottom, var(--ui-space-12)) + env(safe-area-inset-bottom)); right:var(--ui-space-5); } }

  `;
  override connectedCallback() {
    super.connectedCallback();
    this.unsubscribe = appNotifications.subscribe(this.changed);
    document.addEventListener('visibilitychange', this.changed);
    window.addEventListener('focus', this.changed);
    window.visualViewport?.addEventListener('resize', this.viewport);
    this.layoutTimer=window.setInterval(this.viewport,500);
    window.addEventListener('resize',this.changed);
    this.viewport();
    void this.updateComplete.then(this.changed);
  }
  override disconnectedCallback() {
    window.clearInterval(this.layoutTimer);
    window.removeEventListener('resize',this.changed);
    this.renderRoot.querySelector('sonner-toaster')?.shadowRoot?.querySelectorAll<HTMLElement>('[popover]').forEach(n=>{ if(n.matches(':popover-open')) n.hidePopover(); });
    this.unsubscribe?.(); document.removeEventListener('visibilitychange', this.changed); window.removeEventListener('focus', this.changed); window.visualViewport?.removeEventListener('resize', this.viewport); super.disconnectedCallback();
  }
  private viewport = () => {
    const v = window.visualViewport;
    const keyboard=v ? Math.max(0, window.innerHeight-v.height-v.offsetTop) : 0;
    this.style.setProperty('--notification-keyboard',`${keyboard}px`);
    if (window.innerWidth>=768) return;
    const composer=document.querySelector('chiso-app')?.shadowRoot?.querySelector('chiso-sdk-chat')?.shadowRoot?.querySelector('.composer-wrap');
    const rect=composer?.getBoundingClientRect();
    const bottom=Math.max(100+keyboard,rect && rect.width>0 && rect.top>0 ? window.innerHeight-rect.top+12 : 0);
    this.style.setProperty('--notification-bottom',`${bottom}px`);
    const items=this.renderRoot.querySelector('sonner-toaster')?.shadowRoot?.querySelectorAll<HTMLElement>('[data-sonner-toast][data-visible="true"]');
    const height=items ? [...items].reduce((sum,item)=>sum+item.offsetHeight+8,0) : 0;
    this.style.setProperty('--notification-history-bottom',`${height ? bottom+height+8 : bottom}px`);
  };
  private changed = () => { this.revision++; if(this.pumping) { this.pumpAgain=true; return; } void this.pump(); };
  private async pump() {
    if (this.pumping || document.hidden || !document.hasFocus()) return;
    this.pumping = true;
    try {
      await this.updateComplete;
      const stack = this.renderRoot.querySelector('sonner-toaster') as SonnerElement | null;
      if (!stack?.shadowRoot) return;
      if (!this.adapted) {
        this.adapted = true;
        ensurePopoverStyles(stack.shadowRoot);
        // The selected port currently pauses for hover/visibility, but not
        // keyboard focus. Its expand configuration pauses existing timers.
        stack.shadowRoot.addEventListener('focusin', () => stack.configure({expand:true}));
        stack.shadowRoot.addEventListener('focusout', event => {
          const next=(event as FocusEvent).relatedTarget;
          if (!(next instanceof Node) || !stack.shadowRoot?.contains(next)) stack.configure({expand:false});
        });
        stack.shadowRoot.querySelector('section')?.setAttribute('aria-live','off');
        const sheet=new CSSStyleSheet();
        sheet.replaceSync(`
          [data-sonner-toaster][data-sonner-theme] { font-family:var(--ui-font-sans); --normal-bg:var(--ui-surface-raised); --normal-text:var(--ui-text); --normal-border:var(--ui-notification-border); --border-radius:var(--ui-radius-sm); --width:min(var(--ui-notification-width),calc(100vw - var(--ui-space-9))) !important; bottom:calc(var(--ui-space-11) + env(safe-area-inset-bottom) + var(--notification-keyboard,0px)) !important; right:var(--ui-space-6) !important; }
          [data-sonner-toaster] [data-sonner-toast] { background:var(--ui-surface-raised); color:var(--ui-text); border:var(--ui-space-px) solid var(--ui-notification-border); border-radius:var(--ui-radius-sm); box-shadow:var(--ui-notification-shadow); padding:var(--ui-space-5); font-size:var(--ui-text-md); }
          [data-sonner-toast] [data-slot='description'] { color:var(--ui-text-muted); max-height:8em; overflow:auto; overflow-wrap:anywhere; }
          [data-sonner-toast] [data-button] { background:transparent; color:var(--ui-accent); border:0; padding:var(--ui-space-2); font:inherit; }
          [data-sonner-toast] [data-slot='close'] { background:var(--ui-surface-raised); color:var(--ui-text-muted); border-color:var(--ui-border); }
          [data-sonner-toast][data-type='error'] [data-slot='icon'] { color:var(--ui-danger); }
          [data-sonner-toast][data-type='success'] [data-slot='icon'] { color:var(--ui-success); }
          [data-sonner-toast][data-type='info'] [data-slot='icon'] { color:var(--ui-accent); }
          [data-sonner-toast][data-type='warning'] [data-slot='icon'] { color:var(--ui-warning); }
          [data-sonner-toast]:focus-visible, [data-sonner-toast] button:focus-visible { outline:var(--ui-space-1) solid var(--ui-accent); outline-offset:var(--ui-space-3); }
          @media(max-width:767.98px) { [data-sonner-toaster][data-sonner-theme] { --width:calc(100vw - var(--ui-space-8)) !important; width:calc(100vw - var(--ui-space-8)) !important; right:var(--ui-space-5) !important; left:auto !important; bottom:calc(var(--notification-bottom,var(--ui-notification-mobile-bottom)) + env(safe-area-inset-bottom)) !important; } [data-sonner-toaster][data-sonner-theme] [data-sonner-toast] { width:100% !important; left:0 !important; right:0 !important; margin:0 !important; } }
          @media(prefers-reduced-motion:reduce) { [data-sonner-toast] { transition:none !important; animation:none !important; } }
        `);
        stack.shadowRoot.adoptedStyleSheets=[...stack.shadowRoot.adoptedStyleSheets,sheet];
      }
      const limit = matchMedia('(max-width:767.98px)').matches ? 1 : 3;
      stack.configure({visibleToasts:limit});
      const restore = !this.restored;
      this.restored = true;
      const rows=appNotifications.history;
      for (const [id,item] of this.visible) if (rows.find(n=>n.id===id)?.dismissed) { this.visible.delete(id); stack.dismiss(item.id); }
      const pending = rows.filter(n => !n.dismissed && (!n.presented || (restore && n.presenter === appNotifications.windowId && ['error','warning'].includes(n.severity))));
      const latest = new Map<string, NotificationReceipt>();
      for (const n of pending) latest.set(n.type==='work.state' && n.workId ? `work:${n.host || ''}:${n.workId}` : n.id, n);
      for (const n of pending) if (n.type==='work.state' && n.workId && latest.get(`work:${n.host || ''}:${n.workId}`)?.id !== n.id) await appNotifications.claim(n.id);
      this.viewport();
      const announced:NotificationReceipt[]=[];
      const priority={error:0,warning:1,info:2,success:3};
      for (const n of [...latest.values()].sort((a,b)=>priority[a.severity]-priority[b.severity])) {
        for (const [id,old] of this.visible) if (n.type==='work.state' && old.notification.type==='work.state' && n.workId && old.notification.workId===n.workId && old.notification.host===n.host) { this.visible.delete(id); stack.dismiss(old.id); }
        if (this.visible.size >= limit && n.severity==='error' && !stack.shadowRoot.activeElement) {
          const replaceable=[...this.visible].find(([,item])=>['info','success'].includes(item.notification.severity));
          if(replaceable) { this.visible.delete(replaceable[0]); stack.dismiss(replaceable[1].id); }
        }
        if (this.visible.size >= limit) continue;
        if (!(restore && n.presented && n.presenter === appNotifications.windowId) && !await appNotifications.claim(n.id)) continue;
        const finish=() => { this.visible.delete(n.id); void appNotifications.dismiss(n.id); this.changed(); };
        const hasTarget=n.workId || n.sessionId || n.repo || n.sourceId || n.actionLabel;
        const id=stack.add(n.type === 'pending' ? 'loading' : n.severity,n.title,{
          description:n.detail, duration:['error','warning'].includes(n.severity) || n.type==='pending' ? Infinity : 10000,
          closeButton:true, onDismiss:finish, onAutoClose:finish,
          action:hasTarget ? {label:n.actionLabel || (n.workId ? 'View work' : n.repo || n.sourceId ? 'Open Inbox' : 'Open chat'),onClick:event=>{event.preventDefault();void appNotifications.act(n);}} : undefined,
        });
        const element=stack.getToasts().find(t=>t.id===id)?.el;
        if(element) element.dataset.notificationId=n.id;
        this.visible.set(n.id,{id,notification:n});
        if (stack.shadowRoot.activeElement) stack.getToasts().forEach(t=>t.pauseTimer());
        announced.push(n);
      }
      const queued=appNotifications.history.filter(n=>!n.presented && !n.dismissed).length;
      const queueChanged=queued!==this.lastQueuedCount;
      this.lastQueuedCount=queued;
      if(announced.length || queueChanged) {
        const normal=announced.filter(n=>n.severity!=='error').map(n=>`${n.title}. ${n.detail || ''}`);
        if(queued && queueChanged) normal.push(`${queued} more notifications are available in notification history.`);
        const urgent=announced.filter(n=>n.severity==='error').map(n=>`${n.title}. ${n.detail || ''}`).join('. ');
        const modal=activeModal();
        if(modal) {
          this.announcement=''; this.urgentAnnouncement='';
          this.announceWithin(modal,normal.join('. '),false);
          this.announceWithin(modal,urgent,true);
        } else {
          this.announcement=normal.join('. '); this.urgentAnnouncement=urgent;
        }
        // Existing manual popovers keep their original top-layer order. Raise
        // the stack above a newly opened app dialog without moving focus.
        if(announced.length && !this.historyOpen && !stack.shadowRoot.activeElement) {
          for(const popup of stack.shadowRoot.querySelectorAll<HTMLElement>('[popover]')) {
            if(popup.isConnected && popup.matches(':popover-open')) { popup.hidePopover(); popup.showPopover(); }
          }
        }
      }
    } finally { this.pumping=false; if(this.pumpAgain) { this.pumpAgain=false; queueMicrotask(()=>{void this.pump();}); } }
  }
  private announceWithin(modal:HTMLDialogElement,text:string,urgent:boolean) {
    if(!text) return;
    // Live regions outside a modal are inert to assistive technology. Keep one
    // announcement in the active modal while the visual host stays app-global.
    const region=document.createElement('div');
    region.dataset.notificationAnnouncer='';
    region.setAttribute('role',urgent ? 'alert' : 'status');
    region.setAttribute('aria-live',urgent ? 'assertive' : 'polite');
    region.setAttribute('aria-atomic','true');
    region.style.cssText='position:absolute;width:var(--ui-space-px);height:var(--ui-space-px);overflow:hidden;clip-path:inset(50%);pointer-events:none';
    modal.append(region);
    requestAnimationFrame(()=>{if(region.isConnected) region.textContent=text;});
    window.setTimeout(()=>region.remove(),10000);
  }
  private async openHistory() {
    this.historyOpen=true;
    await this.updateComplete;
    const dialog=this.renderRoot.querySelector('dialog'); if (dialog && !dialog.open) dialog.showModal();
  }
  override render() {
    void this.revision;
    const rows = appNotifications.history;
    const queued=rows.filter(n=>!n.presented && !n.dismissed).length;
    return html`<sonner-toaster position="bottom-right" window="false" gap="8" burst-window="0" burst-linger="0" close-button></sonner-toaster><div class="announcer" role="status" aria-live="polite" aria-atomic="true">${this.announcement}</div><div class="announcer" role="alert" aria-live="assertive" aria-atomic="true">${this.urgentAnnouncement}</div>
      ${rows.length ? html`<button class="history-toggle" @click=${this.openHistory}>${queued ? `${queued} more · ` : ''}Notifications (${rows.filter(n=>!n.dismissed).length})</button>` : nothing}
      ${this.historyOpen ? html`<dialog aria-label="Notification history" @close=${() => { this.historyOpen=false; }}><header><h2>Notifications</h2><button @click=${() => this.renderRoot.querySelector('dialog')?.close()}>Close</button></header><ol>${[...rows].reverse().map(n=>html`<li data-notification-id=${n.id}><div class="title">${n.title}</div><div class="detail">${n.detail}</div><time>${new Date(n.at).toLocaleString()}</time>${n.workId || n.sessionId || n.repo || n.sourceId || n.actionLabel ? html`<button @click=${() => { this.renderRoot.querySelector('dialog')?.close(); void appNotifications.act(n); }}>${n.actionLabel || (n.workId ? 'View work' : n.repo || n.sourceId ? 'Open Inbox' : 'Open chat')}</button>` : nothing}${!n.dismissed ? html`<button @click=${() => { void appNotifications.dismiss(n.id); const item=this.visible.get(n.id); if(item) (this.renderRoot.querySelector('sonner-toaster') as SonnerElement)?.dismiss(item.id); }}>Dismiss</button>` : nothing}</li>`)}</ol></dialog>` : nothing}`;
  }
}

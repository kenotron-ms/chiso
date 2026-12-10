import { LitElement, css, html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import 'sonner-web-component';
import { phoneNotificationMedia } from '../lib/notification-layout.js';
import { ensurePopoverStyles } from '../lib/popover-support.js';
import type { ConfigureOptions, Toast, ToastOptions } from 'sonner-web-component';
interface SonnerElement extends HTMLElement { add(level:string, message:string, options?:ToastOptions):number; dismiss(id:number):void; configure(options:ConfigureOptions):void; getToasts():(Toast & {el:HTMLLIElement;pauseTimer():void;startTimer():void})[] }
import { appNotifications, notificationDescription, reportAppError, type NotificationReceipt } from '../lib/app-notifications.js';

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
    this.style.setProperty('--notification-viewport-top',`${v?.offsetTop || 0}px`);
    this.style.setProperty('--notification-viewport-height',`${v?.height || window.innerHeight}px`);
    const phone=matchMedia(phoneNotificationMedia).matches;
    const stack=this.renderRoot.querySelector('sonner-toaster') as SonnerElement | null;
    stack?.configure({swipeDirections:phone ? ['left','right'] : null});
    // Keep the same Sonner group and receipts when rotating/resizing. Its
    // position selectors own stack lift/entry/exit as well as the anchor.
    stack?.shadowRoot?.querySelectorAll<HTMLElement>('[data-sonner-toaster]').forEach(list=>{
      list.dataset.yPosition=phone ? 'top' : 'bottom';
    });

  };
  private changed = () => { this.revision++; if(this.pumping) { this.pumpAgain=true; return; } void this.pump(); };
  private action(stack:SonnerElement, notification:NotificationReceipt):ToastOptions['action'] {
    if(!(notification.workId || notification.sessionId || notification.repo || notification.sourceId || notification.actionLabel)) return null;
    return {label:notification.actionLabel || (notification.workId ? 'View work' : notification.repo || notification.sourceId ? 'Open Inbox' : 'Open chat'),onClick:event=>{
      event.preventDefault();
      const visible=this.visible.get(notification.id);
      if(!visible) return;
      // Release the presentation before Sonner's dismissal callback: an action
      // reads history, whereas the close button durably dismisses its receipt.
      this.visible.delete(notification.id);
      stack.dismiss(visible.id);
      void appNotifications.act(appNotifications.history.find(n=>n.id===notification.id) || notification)
        .catch(error=>reportAppError('Notification action failed',String(error instanceof Error ? error.message : error),'notification-action').catch(()=>{ /* Storage may also reject the error receipt. */ }));
    }};
  }
  private async pump() {
    if (this.pumping || document.hidden || !document.hasFocus()) return;
    this.pumping = true;
    try {
      await this.updateComplete;
      const stack = this.renderRoot.querySelector('sonner-toaster') as SonnerElement | null;
      if (!stack?.shadowRoot) return;
      ensurePopoverStyles(stack.shadowRoot);
      if (!this.adapted) {
        this.adapted = true;
        // The selected port currently pauses for hover/visibility, but not
        // keyboard focus. Its expand configuration pauses existing timers.
        stack.shadowRoot.addEventListener('focusin', () => stack.configure({expand:true}));
        stack.shadowRoot.addEventListener('focusout', event => {
          const next=(event as FocusEvent).relatedTarget;
          if (!(next instanceof Node) || !stack.shadowRoot?.contains(next)) stack.configure({expand:false});
        });
        stack.shadowRoot.addEventListener('pointerdown', event => {
          if(event.composedPath().some(node=>node instanceof HTMLButtonElement)) event.stopPropagation();
        },true);
        stack.shadowRoot.querySelector('section')?.setAttribute('aria-live','off');
        const sheet=new CSSStyleSheet();
        sheet.replaceSync(`
          [data-sonner-toaster][data-sonner-theme] { top:auto !important; font-family:var(--ui-font-sans); --normal-bg:var(--ui-surface-raised); --normal-text:var(--ui-text); --normal-border:var(--ui-notification-border); --border-radius:var(--ui-radius-sm); --width:min(var(--ui-notification-width),calc(100vw - var(--ui-space-9))) !important; bottom:calc(var(--ui-space-11) + env(safe-area-inset-bottom) + var(--notification-keyboard,0px)) !important; right:var(--ui-space-6) !important; }
          [data-sonner-toaster] [data-sonner-toast] { background:var(--ui-surface-raised); color:var(--ui-text); border:var(--ui-space-px) solid var(--ui-notification-border); border-radius:var(--ui-radius-sm); box-shadow:var(--ui-notification-shadow); padding:var(--ui-space-5); font-size:var(--ui-text-md); }
          [data-sonner-toast] [data-slot='description'] { color:var(--ui-text-muted); max-height:8em; overflow:auto; overflow-wrap:anywhere; }
          [data-sonner-toast] [data-button] { background:transparent; color:var(--ui-accent); border:0; padding:var(--ui-space-2); font:inherit; }
          [data-sonner-toast] [data-slot='close'] { background:var(--ui-surface-raised); color:var(--ui-text-muted); border-color:var(--ui-border); }
          [data-sonner-toast][data-type='error'] [data-slot='icon'] { color:var(--ui-danger); }
          [data-sonner-toast][data-type='success'] [data-slot='icon'] { color:var(--ui-success); }
          [data-sonner-toast][data-type='info'] [data-slot='icon'] { color:var(--ui-accent); }
          [data-sonner-toast][data-type='warning'] [data-slot='icon'] { color:var(--ui-warning); }
          [data-sonner-toast]:focus-visible, [data-sonner-toast] button:focus-visible { outline:var(--ui-space-1) solid var(--ui-accent); outline-offset:var(--ui-space-3); }
          @media ${phoneNotificationMedia} {
            [data-sonner-toaster][data-sonner-theme] { --phone-left:max(var(--ui-space-5),env(safe-area-inset-left,0px)); --phone-right:max(var(--ui-space-5),env(safe-area-inset-right,0px)); --width:calc(100vw - var(--phone-left) - var(--phone-right)) !important; width:var(--width) !important; left:var(--phone-left) !important; right:var(--phone-right) !important; top:calc(var(--notification-viewport-top,0px) + env(safe-area-inset-top,0px) + var(--ui-nav-height) + var(--ui-space-4)) !important; bottom:auto !important; }
            [data-sonner-toaster][data-sonner-theme] [data-sonner-toast] { width:100% !important; left:0 !important; right:0 !important; margin:0 !important; touch-action:pan-y pinch-zoom; }
            [data-sonner-toast] [data-slot='description'] { max-height:min(8em,calc(var(--notification-viewport-height,100dvh) - var(--ui-nav-height) - env(safe-area-inset-top,0px) - 140px)); }
          }
          @media(prefers-reduced-motion:reduce) { [data-sonner-toast] { transition:none !important; animation:none !important; } }
        `);
        stack.shadowRoot.adoptedStyleSheets=[...stack.shadowRoot.adoptedStyleSheets,sheet];
      }
      const limit = matchMedia(phoneNotificationMedia).matches ? 1 : 3;
      stack.configure({visibleToasts:limit});
      const restore = !this.restored;
      this.restored = true;
      const rows=appNotifications.history;
      for (const [id,item] of this.visible) {
        const current=rows.find(n=>n.id===id);
        if(!current || current.dismissed) { this.visible.delete(id); stack.dismiss(item.id); }
        else if((current.revision || 0)>(item.notification.revision || 0)) {
          stack.add(current.severity,current.title,{id:item.id,description:notificationDescription(current),action:this.action(stack,current)});
          item.notification=current;
        }
      }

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
        const finish=() => { this.visible.delete(n.id); this.changed(); };
        // Programmatic replacement removes the map entry before asking Sonner
        // to close; only a user dismissal removes the stored notification.
        const dismiss=() => { if(this.visible.has(n.id)) void appNotifications.dismiss(n.id); finish(); };
        const id=stack.add(n.type === 'pending' ? 'loading' : n.severity,n.title,{
          description:notificationDescription(n), duration:['error','warning'].includes(n.severity) || n.type==='pending' ? Infinity : 10000,
          closeButton:true, onDismiss:dismiss, onAutoClose:finish,
          action:this.action(stack,n),
        });
        const element=stack.getToasts().find(t=>t.id===id)?.el;
        if(element) element.dataset.notificationId=n.id;
        this.visible.set(n.id,{id,notification:n});
        if (stack.shadowRoot.activeElement) stack.getToasts().forEach(t=>t.pauseTimer());
        announced.push(n);
      }
      this.viewport();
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
        if(announced.length && !stack.shadowRoot.activeElement) {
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
  override render() {
    void this.revision;
    return html`<sonner-toaster position="bottom-right" window="false" gap="8" burst-window="0" burst-linger="0" close-button></sonner-toaster><div class="announcer" role="status" aria-live="polite" aria-atomic="true">${this.announcement}</div><div class="announcer" role="alert" aria-live="assertive" aria-atomic="true">${this.urgentAnnouncement}</div>`;

  }
}

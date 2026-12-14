import { LitElement, css, html, render as renderTemplate } from 'lit';
import { notificationCard, notificationCardStyles } from './notification-card.js';
import { customElement, state } from 'lit/decorators.js';
import 'sonner-web-component';
import { phoneNotificationMedia } from '../lib/notification-layout.js';
import { ensurePopoverStyles } from '../lib/popover-support.js';
import { containsComposed, nativeRegion, notifyNativeLayers, registerNativeSurface, type NativeRegion } from '../lib/native-browser-layers.js';
import type { ConfigureOptions, Toast, ToastOptions } from 'sonner-web-component';
interface SonnerElement extends HTMLElement { add(level:string, message:string, options?:ToastOptions):number; dismiss(id:number):void; configure(options:ConfigureOptions):void; getToasts():(Toast & {el:HTMLLIElement;pauseTimer():void;startTimer():void;measureHeight():number})[] }
import { appNotifications, reportAppError, type NotificationReceipt } from '../lib/app-notifications.js';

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
  private claimed=new Set<string>();
  private adapted = false;
  private lastQueuedCount = 0;
  private pointers=new Set<number>();
  private interactionTask?:number;
  private phone?:boolean;
  private nativeRoot?:ShadowRoot;
  private nativePaint?:MutationObserver;
  private nativeResize?:ResizeObserver;
  private nativeRows=new Set<HTMLElement>();
  private stopNativeSurface?:()=>void;
  static override styles = css`
    :host { font:var(--ui-text-md)/1.45 var(--ui-font-sans); color:var(--ui-text); }
    .announcer { position:absolute; width:var(--ui-space-px); height:var(--ui-space-px); overflow:hidden; clip-path:inset(50%); }
  `;
  override connectedCallback() {
    super.connectedCallback();
    this.nativeResize=new ResizeObserver(()=>notifyNativeLayers(450));
    this.stopNativeSurface=registerNativeSurface(this,this.nativeRegions);
    this.unsubscribe = appNotifications.subscribe(this.changed);
    document.addEventListener('visibilitychange', this.changed);
    window.addEventListener('focus', this.changed);
    window.addEventListener('blur',this.interactionBlur);
    window.visualViewport?.addEventListener('resize', this.viewport);
    window.visualViewport?.addEventListener('scroll', this.viewport);

    window.addEventListener('resize',this.viewport);
    window.addEventListener('pointerup',this.interactionEnd,true);
    window.addEventListener('pointercancel',this.interactionEnd,true);
    this.viewport();
    void this.updateComplete.then(this.changed);
  }
  override disconnectedCallback() {
    this.stopNativeSurface?.();this.stopNativeSurface=undefined;
    this.nativePaint?.disconnect();this.nativeResize?.disconnect();
    this.nativeRows.clear();this.nativeRoot=undefined;
    window.clearTimeout(this.interactionTask);
    this.interactionTask=undefined;
    this.pointers.clear();
    window.removeEventListener('resize',this.viewport);
    window.removeEventListener('blur',this.interactionBlur);
    window.removeEventListener('pointerup',this.interactionEnd,true);
    window.removeEventListener('pointercancel',this.interactionEnd,true);
    window.visualViewport?.removeEventListener('scroll',this.viewport);
    this.renderRoot.querySelector('sonner-toaster')?.shadowRoot?.querySelectorAll<HTMLElement>('[popover]').forEach(n=>{ if(n.matches(':popover-open')) n.hidePopover(); });
    this.unsubscribe?.(); document.removeEventListener('visibilitychange', this.changed); window.removeEventListener('focus', this.changed); window.visualViewport?.removeEventListener('resize', this.viewport); super.disconnectedCallback();
  }
  private viewport = () => {
    if(this.interacting()) return;
    const v = window.visualViewport;
    const keyboard=v ? Math.max(0, window.innerHeight-v.height-v.offsetTop) : 0;
    this.style.setProperty('--notification-keyboard',`${keyboard}px`);
    this.style.setProperty('--notification-viewport-top',`${v?.offsetTop || 0}px`);
    this.style.setProperty('--notification-viewport-height',`${v?.height || window.innerHeight}px`);
    const phone=matchMedia(phoneNotificationMedia).matches;
    const stack=this.renderRoot.querySelector('sonner-toaster') as SonnerElement | null;
    if(stack && phone!==this.phone) {
      stack.configure({swipeDirections:phone ? ['left','right'] : null,visibleToasts:phone ? 1 : 3});
      this.phone=phone;
      if(!phone) this.changed();
    }
    // Keep the same Sonner group and receipts when rotating/resizing. Its
    // position selectors own stack lift/entry/exit as well as the anchor.
    stack?.shadowRoot?.querySelectorAll<HTMLElement>('[data-sonner-toaster]').forEach(list=>{
      list.dataset.yPosition=phone ? 'top' : 'bottom';
    });
    notifyNativeLayers(450);
  };
  private nativeChanged = () => {
    const rows=new Set(this.nativeRoot?.querySelectorAll<HTMLElement>('[data-sonner-toast]') || []);
    for(const row of this.nativeRows) if(!rows.has(row)) this.nativeResize?.unobserve(row);
    for(const row of rows) if(!this.nativeRows.has(row)) this.nativeResize?.observe(row);
    this.nativeRows=rows;
    // Follow Sonner's existing 400ms CSS motion without taking gesture ownership.
    notifyNativeLayers(450);
  };
  private nativeRegions = ():NativeRegion[] => {
    const regions:NativeRegion[]=[];
    let focused=this.nativeRoot?.activeElement;
    while(focused?.shadowRoot?.activeElement) focused=focused.shadowRoot.activeElement;
    for(const row of this.nativeRows) {
      if(!row.isConnected || row.dataset.visible==='false' || Number(getComputedStyle(row).opacity)===0) continue;
      const region=nativeRegion(row);
      if(!region) continue;
      regions.push(region);
      if(focused instanceof HTMLElement && containsComposed(row,focused)) {
        const ink=nativeRegion(focused);
        if(ink?.PaintOutset) {ink.PaintOnly=true;regions.push(ink);}
      }
    }
    return regions;
  };
  private changed = () => { this.revision++; if(this.pumping) { this.pumpAgain=true; return; } void this.pump(); };
  private interacting() { return this.pointers.size>0 || this.interactionTask!==undefined; }
  private interactionEnd = (event:PointerEvent) => {
    if(!this.pointers.delete(event.pointerId) || this.pointers.size) return;
    this.resumeInteraction();
  };
  private interactionBlur = () => {
    if(!this.interacting()) return;
    this.pointers.clear();this.resumeInteraction();
  };
  private resumeInteraction() {
    // Browser events can run microtasks between capture and target listeners.
    // Let Sonner finish pointerup and its compatibility click before replacing
    // an older Work state with a queued receipt.
    window.clearTimeout(this.interactionTask);
    this.interactionTask=window.setTimeout(()=>{
      this.interactionTask=undefined;
      if(!this.isConnected || this.pointers.size) return;
      const stack=this.renderRoot.querySelector('sonner-toaster') as SonnerElement | null;
      stack?.configure({expand:!!stack.shadowRoot?.activeElement});
      this.viewport();this.changed();
    },0);
  }
  private renderCard(stack:SonnerElement,n:NotificationReceipt,id:number) {
    const toast=stack.getToasts().find(t=>t.id===id);
    const content=toast?.el.querySelector<HTMLElement>('[data-slot="content"]');
    if(!toast || !content) return;
    toast.el.tabIndex=-1;
    renderTemplate(notificationCard(n,{
      activate:notice=>{
        const visible=this.visible.get(notice.id);
        if(!visible) return;
        this.visible.delete(notice.id);
        stack.dismiss(visible.id);
        void appNotifications.act(notice)
          .catch(error=>reportAppError('Notification action failed',String(error),'notification-action'));
      },
      dismiss:()=>stack.dismiss(id),
    }),content);
    toast.measureHeight();
    // Refresh Sonner's measured group height without replacing its content node.
    stack.add(n.type==='pending' ? 'loading' : n.severity,n.title,{id,duration:['error','warning'].includes(n.severity) || n.type==='pending' ? Infinity : 10000});
  }
  private async pump() {
    if(this.interacting()) {this.pumpAgain=true;return;}
    if (this.pumping || document.hidden || !document.hasFocus()) return;
    this.pumpAgain=false;
    this.pumping = true;
    try {
      await this.updateComplete;
      if(this.interacting()) {this.pumpAgain=true;return;}
      const stack = this.renderRoot.querySelector('sonner-toaster') as SonnerElement | null;
      if (!stack?.shadowRoot) return;
      ensurePopoverStyles(stack.shadowRoot);
      if(this.nativeRoot!==stack.shadowRoot) {
        this.nativeRoot=stack.shadowRoot;
        this.nativePaint??=new MutationObserver(this.nativeChanged);
        this.nativePaint.observe(stack.shadowRoot,{subtree:true,childList:true,attributes:true,attributeFilter:['style','class','data-state','data-visible','data-swipe','data-expanded','data-index']});
        this.nativeChanged();
      }
      if(!this.adapted) this.phone=undefined;
      if (!this.adapted) {
        this.adapted = true;
        // The selected port currently pauses for hover/visibility, but not
        // keyboard focus. Its expand configuration pauses existing timers.
        stack.shadowRoot.addEventListener('focusin', () => {stack.configure({expand:true});this.nativeChanged();});
        stack.shadowRoot.addEventListener('focusout', () => {
          queueMicrotask(()=>{if(!this.interacting() && !stack.shadowRoot?.activeElement) stack.configure({expand:false});this.nativeChanged();});
        });
        stack.shadowRoot.addEventListener('pointerdown', event => {
          this.pointers.add((event as PointerEvent).pointerId);
        },true);
        stack.shadowRoot.addEventListener('lostpointercapture', event=>{
          const pointer=event as PointerEvent;
          const row=event.target;
          if(row instanceof HTMLElement && row.hasAttribute('data-sonner-toast') && !row.hasPointerCapture(pointer.pointerId)) this.interactionEnd(pointer);
        },true);
        stack.shadowRoot.querySelector('section')?.setAttribute('aria-live','off');
        const sheet=new CSSStyleSheet();
        sheet.replaceSync(`
          ${notificationCardStyles.cssText}
          [data-sonner-toaster][data-sonner-theme] { top:auto !important; font-family:var(--ui-font-sans); --normal-bg:var(--ui-surface-raised); --normal-text:var(--ui-text); --normal-border:var(--ui-notification-border); --border-radius:var(--ui-radius-sm); --width:min(var(--ui-notification-width),calc(100vw - var(--ui-space-9))) !important; bottom:calc(var(--ui-space-11) + env(safe-area-inset-bottom) + var(--notification-keyboard,0px)) !important; right:var(--ui-space-6) !important; }
          [data-sonner-toaster] [data-sonner-toast] { background:var(--ui-surface-raised); color:var(--ui-text); border:var(--ui-space-px) solid var(--ui-notification-border); border-radius:var(--ui-radius-sm); box-shadow:var(--ui-notification-shadow); padding:0; display:block; font-size:var(--ui-text-md); touch-action:pan-y pinch-zoom; }
          [data-sonner-toast] > [data-slot='icon'] { display:none; }
          [data-sonner-toast] [data-slot='content'] { margin:0; }
          @media ${phoneNotificationMedia} {
            [data-sonner-toaster][data-sonner-theme] { --phone-left:max(var(--ui-space-5),env(safe-area-inset-left,0px)); --phone-right:max(var(--ui-space-5),env(safe-area-inset-right,0px)); --width:calc(100vw - var(--phone-left) - var(--phone-right)) !important; width:var(--width) !important; left:var(--phone-left) !important; right:var(--phone-right) !important; top:calc(var(--notification-viewport-top,0px) + env(safe-area-inset-top,0px) + var(--ui-nav-height) + var(--ui-space-4)) !important; bottom:auto !important; }
            [data-sonner-toaster][data-sonner-theme] [data-sonner-toast] { width:100% !important; left:0 !important; right:0 !important; margin:0 !important; touch-action:pan-y pinch-zoom; }
            .notification-detail { --notification-detail-height:min(8em,calc(var(--notification-viewport-height,100dvh) - var(--ui-nav-height) - env(safe-area-inset-top,0px) - 140px)); }
          }
          @media(prefers-reduced-motion:reduce) { [data-sonner-toast] { transition:none !important; animation:none !important; } }
        `);
        stack.shadowRoot.adoptedStyleSheets=[...stack.shadowRoot.adoptedStyleSheets,sheet];
      }
      const limit = matchMedia(phoneNotificationMedia).matches ? 1 : 3;
      this.viewport();
      const restore = !this.restored;
      this.restored = true;
      const rows=appNotifications.history;
      const announced:NotificationReceipt[]=[];
      for(const id of this.claimed) if(!rows.some(row=>row.id===id && row.presented && row.presenter===appNotifications.windowId)) this.claimed.delete(id);
      if(restore) for(const row of rows) if(row.presented && row.presenter===appNotifications.windowId && ['error','warning'].includes(row.severity)) this.claimed.add(row.id);
      for (const [id,item] of this.visible) {
        const current=rows.find(n=>n.id===id);
        if(!current || current.dismissed) { this.visible.delete(id); stack.dismiss(item.id); }
        else {
          if(!current.presented) {
            if(announced.length) {this.pumpAgain=true;break;}
            if(await appNotifications.claim(id)) this.claimed.add(id);
            this.pumpAgain=true;return;
          }
          if(current.presenter!==appNotifications.windowId) {this.visible.delete(id);stack.dismiss(item.id);continue;}
          if((current.revision || 0)>(item.notification.revision || 0)) {
            this.renderCard(stack,current,item.id);
            if(current.type==='work.attention' && (current.attentionVersion ?? current.occurrences ?? 0)>(item.notification.attentionVersion ?? item.notification.occurrences ?? 0)) announced.push(current);
            item.notification=current;
          }
          this.claimed.delete(id);
        }
      }

      const pending = rows.filter(n => !n.dismissed && !this.visible.has(n.id) && (!n.presented || this.claimed.has(n.id) || (restore && n.presenter === appNotifications.windowId && ['error','warning'].includes(n.severity))));
      const latest = new Map<string, NotificationReceipt>();
      for (const n of pending) latest.set(n.type==='work.state' && n.workId ? `work:${n.host || ''}:${n.workId}` : n.id, n);
      for (const n of pending) if (n.type==='work.state' && n.workId && latest.get(`work:${n.host || ''}:${n.workId}`)?.id !== n.id) {
        this.claimed.delete(n.id);
        if(!n.presented) {
          if(announced.length) {this.pumpAgain=true;break;}
          await appNotifications.claim(n.id);this.pumpAgain=true;return;
        }
      }
      this.viewport();
      const priority={error:0,warning:1,info:2,success:3};
      for (const n of [...latest.values()].sort((a,b)=>priority[a.severity]-priority[b.severity])) {
        // Claim without changing the live stack, then restart from fresh state.
        // A press can begin while navigator.locks is granting this claim.
        if(!this.claimed.has(n.id) && !(restore && n.presented && n.presenter===appNotifications.windowId)) {
          const replaces=[...this.visible.values()].filter(old=>n.type==='work.state' && old.notification.type==='work.state' && n.workId && old.notification.workId===n.workId && old.notification.host===n.host).length;
          const canReplaceInfo=n.severity==='error' && !stack.shadowRoot.activeElement && [...this.visible.values()].some(old=>['info','success'].includes(old.notification.severity));
          if(this.visible.size-replaces>=limit && !canReplaceInfo) continue;
          if(announced.length) {this.pumpAgain=true;break;}
          if(await appNotifications.claim(n.id)) this.claimed.add(n.id);
          this.pumpAgain=true;return;
        }
        for (const [id,old] of this.visible) if (n.type==='work.state' && old.notification.type==='work.state' && n.workId && old.notification.workId===n.workId && old.notification.host===n.host) { this.visible.delete(id); stack.dismiss(old.id); }
        if (this.visible.size >= limit && n.severity==='error' && !stack.shadowRoot.activeElement) {
          const replaceable=[...this.visible].find(([,item])=>['info','success'].includes(item.notification.severity));
          if(replaceable) { this.visible.delete(replaceable[0]); stack.dismiss(replaceable[1].id); }
        }
        if (this.visible.size >= limit) continue;
        let id:number;
        const finish=() => { if(this.visible.get(n.id)?.id===id) this.visible.delete(n.id); this.changed(); };
        // Programmatic replacement removes the map entry before asking Sonner
        // to close; only a user dismissal removes the stored notification.
        const dismiss=() => { const shown=this.visible.get(n.id);if(shown?.id===id) void appNotifications.dismiss(n.id,shown.notification); finish(); };
        id=stack.add(n.type === 'pending' ? 'loading' : n.severity,n.title,{
          html:'<div></div>', duration:['error','warning'].includes(n.severity) || n.type==='pending' ? Infinity : 10000,
          closeButton:false, onDismiss:dismiss, onAutoClose:finish,
        });
        const element=stack.getToasts().find(t=>t.id===id)?.el;
        if(element) element.dataset.notificationId=n.id;
        this.visible.set(n.id,{id,notification:n});
        this.claimed.delete(n.id);
        this.renderCard(stack,n,id);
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
    } finally { this.pumping=false; if(this.pumpAgain && !this.interacting()) { this.pumpAgain=false; queueMicrotask(()=>{void this.pump();}); } }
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
    return html`<sonner-toaster position="bottom-right" window="false" gap="8" burst-window="0" burst-linger="0"></sonner-toaster><div class="announcer" role="status" aria-live="polite" aria-atomic="true">${this.announcement}</div><div class="announcer" role="alert" aria-live="assertive" aria-atomic="true">${this.urgentAnnouncement}</div>`;

  }
}

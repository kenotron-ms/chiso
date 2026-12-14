import { LitElement, css, html, nothing, svg, render } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { createBubbles, type BubbleManager, type BubblesOptions } from '@hyperplexed/bubbles';
import { planCompletion, renderWorkPlan, workPlanStyles } from './work-plan.js';
import { subscribeWorkSnapshot, refreshWorkSnapshot, type WorkSnapshot } from '../lib/work-snapshot.js';
import { bubbleKey, migrateBubbleSelections, selectedBubbles, selectBubble, workBubbleChange } from '../lib/work-bubbles.js';
import { sdkChats } from '../lib/sdk-chats.js';
import { nativeRegion, notifyNativeLayers, registerNativeSurface } from '../lib/native-browser-layers.js';
import '../ui/button.js';
import './work-watch.js';

/** One app host; @hyperplexed/bubbles owns every gesture and motion. */
@customElement('chiso-work-bubbles')
export class ChisoWorkBubbles extends LitElement {
  @property() hostId='';
  @property() projectId='';
  @property({attribute:false}) hostIds?:readonly string[];
  @property({attribute:false}) panelBottom?:()=>number|undefined;
  @state() private items:readonly WorkSnapshot[]=[];
  @state() private ids:string[]=[];
  private sources=new Map<string,{key:string; namespace:string;ready:boolean;items?:readonly WorkSnapshot[];stop?:()=>void}>();
  private rows=new Map<string,{id:string;host:string;key:string;item?:WorkSnapshot}>();
  private manager?:BubbleManager;
  private slots=new Map<string,{icon:HTMLElement;content:HTMLElement;dismissing?:boolean}>();
  private focused='';
  private restorePending=false;
  private resize?:ResizeObserver;
  private paint?:MutationObserver;
  private stopNativeSurface?:()=>void;
  get expanded():boolean {return this.manager?.state()==='open';}
  static override styles=css`
    ${workPlanStyles}
    :host { position:fixed; inset:max(calc(var(--ui-nav-height) + var(--ui-space-4)),env(safe-area-inset-top,0px)) var(--ui-space-4) max(var(--ui-space-4),env(safe-area-inset-bottom,0px)); inset-inline-start:max(var(--ui-space-4),env(safe-area-inset-left,0px)); inset-inline-end:max(var(--ui-space-4),env(safe-area-inset-right,0px)); z-index:var(--ui-z-work-bubbles); pointer-events:none; isolation:isolate; }
    :host([data-no-room]) .library { display:none; }
    .library > [role=button], .library > [role=region] { pointer-events:auto; }
    .library > [role=button] > div { outline-color:transparent!important; }
    .library > [role=button]:focus > div { scale:.933333!important; }
    :host([data-keyboard-focus]) .library > [role=button]:focus-visible > div { outline:2px solid var(--ui-work-bubble-focus)!important; outline-offset:4px; }
    .bubble-icon { position:relative; display:grid; place-items:center; width:100%; height:100%; color:var(--ui-work-bubble-accent); font-size:var(--ui-text-sm); font-weight:700; }
    .bubble-icon svg { position:absolute; inset:var(--ui-space-2); width:var(--ui-work-bubble-ring-size); height:var(--ui-work-bubble-ring-size); fill:none; stroke:currentColor; stroke-width:1.6; transform:rotate(-90deg); }
    .card { min-height:0; max-height:var(--ui-work-bubble-card-height); overflow:auto; overscroll-behavior:contain; padding:var(--ui-space-6); box-sizing:border-box; display:flex; flex-direction:column; color:var(--ui-text); }
    .details { min-height:0; overflow:auto; overscroll-behavior:contain; }
    header,footer { flex:none; display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-3); }
    header { color:var(--ui-work-bubble-accent); font-weight:650; }
    h3 { font-size:var(--ui-text-base); margin:var(--ui-space-4) 0; overflow-wrap:anywhere; }
    p { font-size:var(--ui-text-sm); color:var(--ui-text-muted); overflow-wrap:anywhere; }
    .plan { margin:var(--ui-space-4) 0; padding:0; border:0; background:none; }
    .plan-list .step-state { width:var(--ui-work-bubble-step-width); }
    .plan-list { font-size:var(--ui-text-sm); }
    progress { width:100%; height:var(--ui-space-2); accent-color:var(--ui-accent); }
    footer { flex-wrap:wrap; }
    .action { min-height:var(--ui-control-lg); border:0; background:none; color:var(--ui-accent); padding:var(--ui-space-2); border-radius:var(--ui-radius-sm); }
    .remove { margin-inline-start:auto; }

    .ref-action::part(button) { padding-inline:0; color:var(--ui-work-bubble-accent); }
    .action::part(button) { color:var(--ui-work-bubble-accent); }
  `;
  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener(workBubbleChange,this.selectionChanged);
    document.addEventListener('pointerdown',this.pointer,true);
    document.addEventListener('keydown',this.keyboard,true);
    document.addEventListener('focusin',this.trackFocus,true);
    // Internal focus moves are retargeted away before reaching document.
    this.renderRoot.addEventListener('focusin',this.trackFocus,true);
    window.addEventListener('focus',this.windowFocused);
    window.addEventListener('blur',this.windowBlurred);
    window.visualViewport?.addEventListener('resize',this.viewportChanged);
    window.visualViewport?.addEventListener('scroll',this.viewportChanged);
    this.resize=new ResizeObserver(this.viewportChanged);this.resize.observe(this);
    this.stopNativeSurface=registerNativeSurface(this,()=>[...this.renderRoot.querySelectorAll<HTMLElement>('.library > [role=button] > div,.library > [role=region] > div,.library > [aria-hidden=true] > div')].flatMap(element=>{
      const region=nativeRegion(element);
      if(!region)return[];
      // The library's first panel child is a decorative rotated caret.
      if(element.parentElement?.getAttribute('role')==='region' && element.nextElementSibling){region.PaintOnly=true;region.PaintDiamond=true;}
      return[region];
    }));
    void this.updateComplete.then(()=>{if(this.isConnected)this.syncLibrary();});
  }
  override disconnectedCallback() {
    this.focused='';this.restorePending=false;
    this.stopNativeSurface?.();this.stopNativeSurface=undefined;
    for(const source of this.sources.values())source.stop?.();this.sources.clear();
    this.paint?.disconnect();this.resize?.disconnect();
    this.manager?.destroy();this.manager=undefined;this.slots.clear();
    window.removeEventListener(workBubbleChange,this.selectionChanged);
    document.removeEventListener('pointerdown',this.pointer,true);
    document.removeEventListener('keydown',this.keyboard,true);
    document.removeEventListener('focusin',this.trackFocus,true);
    this.renderRoot.removeEventListener('focusin',this.trackFocus,true);
    window.removeEventListener('focus',this.windowFocused);
    window.removeEventListener('blur',this.windowBlurred);
    window.visualViewport?.removeEventListener('resize',this.viewportChanged);
    window.visualViewport?.removeEventListener('scroll',this.viewportChanged);
    super.disconnectedCallback();
  }
  protected override updated() { this.connectSnapshots();this.syncLibrary(); }
  private readonly pointer=()=>{this.toggleAttribute('data-keyboard-focus',false);notifyNativeLayers(250);};
  private readonly keyboard=(event:KeyboardEvent)=>{if(!event.metaKey&&!event.ctrlKey&&!event.altKey){this.toggleAttribute('data-keyboard-focus',true);notifyNativeLayers(250);}};
  private readonly trackFocus=(event:Event)=>{
    notifyNativeLayers(250);
    const path=event.composedPath();
    // Disabling a pending Unwatch button can return focus to body temporarily.
    if(path[0]===document.body || path[0]===document.documentElement)return;
    this.focused='';
    for(const [id,slot] of this.slots) {
      if(!this.ids.includes(id))continue;
      const bubble=slot.icon.closest('[role=button]');
      if(path.includes(slot.content) || !!bubble && path.includes(bubble)){this.focused=id;this.restorePending=false;return;}
    }
    if(!path.includes(this))this.restorePending=false;
  };
  private focusStranded():boolean {
    let active=document.activeElement;
    while(active?.shadowRoot?.activeElement)active=active.shadowRoot.activeElement;
    const root=this.getRootNode();
    return !active || active===document.body || active===document.documentElement || active===this || root instanceof ShadowRoot && active===root.host && !root.activeElement;
  }
  private readonly windowBlurred=()=>notifyNativeLayers(250);
  private readonly windowFocused=()=>{
    notifyNativeLayers(250);
    if(!this.restorePending)return;
    if(this.shadowRoot?.activeElement || this.focusStranded())this.focusRemaining();
    else this.restorePending=false;
  };
  private focusRemaining() {
    this.focused='';
    if(!document.hasFocus()){this.restorePending=true;return;}
    this.restorePending=false;
    const active=this.manager?.active();
    const order=active ? [active,...this.ids.filter(id=>id!==active)] : this.ids;
    for(const id of order) {
      if(!this.ids.includes(id))continue;
      const bubble=this.slots.get(id)?.icon.closest<HTMLElement>('[role=button]');
      if(bubble?.isConnected && bubble.getClientRects().length && bubble.getAttribute('aria-hidden')!=='true'){bubble.focus({preventScroll:true});return;}
    }
    this.dispatchEvent(new CustomEvent('bubble-focus-return',{bubbles:true,composed:true}));
  }
  private readonly viewportChanged=()=>{
    const viewport=window.visualViewport;
    this.style.marginTop=viewport ? `${Math.max(0,viewport.offsetTop)}px` : '';
    this.style.marginLeft=viewport ? `${Math.max(0,viewport.offsetLeft)}px` : '';
    this.style.marginRight=viewport ? `${Math.max(0,window.innerWidth-viewport.width-viewport.offsetLeft)}px` : '';
    this.style.marginBottom=viewport ? `${Math.max(0,window.innerHeight-viewport.height-viewport.offsetTop)}px` : '';
    const noRoom=this.getBoundingClientRect().height<160;
    this.toggleAttribute('data-no-room',noRoom);
    if(noRoom)this.collapse();
    this.manager?.configure(this.options());
    // The library's resize listener recalculates the current dock and row.
    window.dispatchEvent(new Event('resize'));
    notifyNativeLayers(350);
  };
  private options():BubblesOptions {
    const viewport=this.getBoundingClientRect();
    return {host:this,panelBottom:()=>this.panelBottom?.(),side:'right',vertical:.15,maxBubbles:Math.max(5,this.ids.length),panelWidth:Math.max(1,Math.min(360,viewport.width-24)),panelMaxHeight:360,colors:{
      bubbleSurface:'var(--ui-work-bubble-surface)',bubbleIcon:'var(--ui-work-bubble-accent)',bubbleShadow:'var(--ui-work-bubble-shadow)',focusRing:'transparent',
      panelSurface:'var(--ui-work-bubble-surface)',panelText:'var(--ui-text)',panelShadow:'var(--ui-work-bubble-card-shadow)',
      dismissSurface:'var(--ui-surface-raised)',dismissBorder:'var(--ui-border)',dismissIcon:'var(--ui-text)',
    }};
  }
  private syncLibrary() {
    if(!this.isConnected || !this.renderRoot.querySelector('.library'))return;
    if(!this.manager) {
      const manager=this.manager=createBubbles(this.options());
      manager.on('dismiss',({id})=>{
        if(this.manager!==manager)return;
        // Persist intent before a view change can cancel the visual exit.
        const slot=this.slots.get(id);
        if(slot) {
          slot.dismissing=true;
          const control=slot.icon.closest<HTMLElement>('[role=button]');
          if(control){control.setAttribute('aria-hidden','true');control.removeAttribute('aria-label');control.tabIndex=-1;control.style.pointerEvents='none';}
          const panel=slot.content.closest('[role=region]');panel?.setAttribute('aria-hidden','true');panel?.removeAttribute('aria-label');
        }
        this.dismissBubble(id);
      });
      manager.on('remove',({id,reason})=>{
        if(this.manager!==manager)return;
        const slot=this.slots.get(id);
        if(this.ids.includes(id) && slot?.icon.isConnected)return;
        this.slots.delete(id);
        // A later explicit Watch is reconciled after the committed exit.
        this.requestUpdate();
        if(reason==='user' && !this.ids.length && document.hasFocus() && this.focusStranded())this.focusRemaining();
      });
      // A style mutation starts the library's 150ms CSS hover transition.
      this.paint=new MutationObserver(()=>notifyNativeLayers(200));
      this.paint.observe(this.renderRoot,{subtree:true,attributes:true,attributeFilter:['style']});
    }
    this.manager.configure(this.options());
    const focused=this.shadowRoot?.activeElement;
    let restoreFocus=false;
    for(const [id,slot] of this.slots)if(!this.ids.includes(id)) {
      restoreFocus ||= this.focused===id || !!focused && (focused===slot.icon.closest('[role=button]') || slot.content.contains(focused));
      // Access/root changes must clear content before the library's exit fade.
      render(nothing,slot.content);render(nothing,slot.icon);
      if(!slot.dismissing)this.manager.remove(id);
    }
    for(const id of this.ids) {
      let slot=this.slots.get(id);
      if(!slot) {slot={icon:document.createElement('span'),content:document.createElement('section')};slot.icon.className='bubble-icon';slot.content.className='card';this.slots.set(id,slot);}
      const item=this.items.find(item=>item.id===id),p=item ? planCompletion(item.plan).percent : undefined;
      const machine=this.rows.get(id)?.host;
      const ref=(item?.reference || 'Work unavailable')+(machine ? ` on ${sdkChats.remoteHosts.find(host=>host.id===machine)?.name || machine}` : '');
      render(html`<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" opacity=".15"/>${p===undefined ? nothing : svg`<circle cx="24" cy="24" r="22" pathLength="100" stroke-dasharray=${`${p} 100`}/>`}</svg><span>${item?.reference?.replace(/^Work\s*/,'') || '?'}</span>`,slot.icon);
      render(this.card(id),slot.content);
      if(!slot.dismissing)this.manager.add({id,label:`${ref}: ${this.planLabel(item,p)}`,icon:slot.icon,content:slot.content});
    }
    if(restoreFocus)this.focusRemaining();
  }
  private collapse() {if(this.expanded)this.manager?.toggle();}
  private dismissBubble(id:string) {const row=this.rows.get(id);if(row)selectBubble(row.key,row.id,false);}
  private connectSnapshots() {
    if(!this.isConnected)return;
    const hosts=new Set(this.hostIds || [this.hostId]);
    for(const [host,source] of this.sources)if(!hosts.has(host)){source.stop?.();this.sources.delete(host);}
    for(const host of hosts) {
      let source=this.sources.get(host);
      if(!source){source={key:'',namespace:'',ready:false};this.sources.set(host,source);}
      if(source.stop || (source.ready && (!source.key || !selectedBubbles(source.key).length)))continue;
      const current=source;
      let subscribed=false;
      current.stop=subscribeWorkSnapshot(host,(items,_fresh,namespace)=>{
        if(!subscribed || this.sources.get(host)!==current)return;
        // Never render persisted metadata; each root must authenticate its IDs.
        current.ready=!!items && !!namespace;current.namespace=namespace;
        current.key=namespace ? bubbleKey(host,'',namespace) : '';
        current.items=items;
        if(items && namespace)migrateBubbleSelections(host,namespace,items);
        this.changed();
        if(items && namespace && !this.ids.some(id=>this.rows.get(id)?.host===host))queueMicrotask(()=>{
          if(current.stop && (!current.key || !selectedBubbles(current.key).length)){current.stop();current.stop=undefined;}
        });
      });
      subscribed=true;refreshWorkSnapshot(host);
    }
    if([...this.rows.values()].some(row=>!hosts.has(row.host)))this.changed();
  }
  private readonly selectionChanged=()=>{
    for(const source of this.sources.values()) {
      if(!source.stop)source.ready=false;
      else if(source.key && !selectedBubbles(source.key).length){source.stop();source.stop=undefined;}
    }
    this.connectSnapshots();this.changed();
  };
  private changed() {
    const rows=new Map<string,{id:string;host:string;key:string;item?:WorkSnapshot}>();
    for(const [host,source] of this.sources) {
      if(!source.key)continue;
      for(const id of selectedBubbles(source.key))rows.set(JSON.stringify([host,id]),{id,host,key:source.key,item:source.items?.find(item=>item.id===id)});
    }
    this.rows=rows;
    const ids=[...rows.keys()];
    if(JSON.stringify(ids)!==JSON.stringify(this.ids))this.ids=ids;
    this.items=[...rows].flatMap(([id,row])=>row.item ? [{...row.item,id}] : []);
    this.requestUpdate();
  }
  private navigate(work:WorkSnapshot,ownerOnly=false) {
    this.collapse();
    const row=this.rows.get(work.id);if(!row?.item)return;
    this.dispatchEvent(new CustomEvent('bubble-work-open',{bubbles:true,composed:true,detail:{id:row.id,host:row.host,ownerOnly,ownerSessionId:row.item.ownerSessionId,projectId:row.item.projectIds?.[0] || ''}}));
  }
  private planLabel(item:WorkSnapshot|undefined,percent:number|undefined) {
    if(!item) return 'Plan unavailable';
    if(!item.plan?.length) return 'No plan';
    return percent===undefined ? 'Progress unknown' : `${percent}%`;
  }

  private card(id:string) {
    const activeRow=this.rows.get(id),work=this.items.find(item=>item.id===id);
    const percent=work ? planCompletion(work.plan).percent : undefined;
    const owner=work?.ownerSessionId && sdkChats.chats.find(chat=>chat.id===work.ownerSessionId && (chat.remoteHost||'')===activeRow?.host && !chat.archived);
    return html`<header>${work ? html`<chiso-ui-button class="ref-action" variant="quiet" size="small" accessible-label="Open Work" @click=${()=>this.navigate(work)}>${work.reference}</chiso-ui-button>` : html`<span>Work unavailable</span>`}<span>${this.planLabel(work,percent)}</span></header>
      <div class="details">${work ? html`<h3>${work.title}</h3><p>${work.readiness==='draft' ? 'Draft' : work.heldByHuman || work.readiness==='held' ? 'On hold' : work.status==='active' ? 'In progress' : work.status.charAt(0).toUpperCase()+work.status.slice(1)}${work.needsHuman ? ' · Needs a decision' : ''}</p>${percent===undefined ? nothing : html`<progress aria-label="Plan completion" max="100" .value=${percent}></progress>`}${renderWorkPlan(work.plan,true)}` : html`<p>Work unavailable</p>`}</div>
      <footer>${work ? html`<chiso-ui-button variant="quiet" size="small" class="action" ?disabled=${!owner} @click=${()=>this.navigate(work,true)}>Open chat</chiso-ui-button>` : html`<chiso-ui-button variant="quiet" size="small" @click=${()=>this.dismissBubble(id)}>Unwatch Work</chiso-ui-button>`}<chiso-work-watch ?hidden=${!work} text class="remove" .hostId=${activeRow?.host || ''} .projectId=${work?.projectIds?.[0] || ''} .workId=${activeRow?.id || ''} .scopeIsCurrent=${()=>this.isConnected && this.rows.get(id)?.key===activeRow?.key}></chiso-work-watch></footer>`;
  }
  override render() { return html`<div class="library" aria-label="Selected Work plans"></div>`; }
}

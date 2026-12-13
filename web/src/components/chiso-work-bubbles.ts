import { LitElement, css, html, nothing, svg } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { planCompletion, renderWorkPlan, workPlanStyles } from './work-plan.js';
import { subscribeWorkSnapshot, refreshWorkSnapshot, type WorkSnapshot } from '../lib/work-snapshot.js';
import { bubbleKey, migrateBubbleSelections, selectedBubbles, selectBubble, workBubbleChange } from '../lib/work-bubbles.js';
import '../ui/button.js';
import './work-watch.js';
import { browserStorageKey } from '../lib/browser-storage.js';
import { sdkChats } from '../lib/sdk-chats.js';
import { nativeRegion, notifyNativeLayers, registerNativeSurface } from '../lib/native-browser-layers.js';

/** An app-contained, nonmodal plan surface. Only explicit selections are rendered. */
@customElement('chiso-work-bubbles')
export class ChisoWorkBubbles extends LitElement {
  @property() hostId='';
  @property() projectId=''; // Retained for embedded Storybook consumers.
  @property({attribute:false}) hostIds?:readonly string[];
  @state() private items:readonly WorkSnapshot[]=[];
  @state() private ids:string[]=[];
  @state() private active='';
  private sources=new Map<string,{key:string; namespace:string;ready:boolean;items?:readonly WorkSnapshot[];stop?:()=>void}>();
  private rows=new Map<string,{id:string;host:string;key:string;item?:WorkSnapshot}>();
  @state() private x:number|undefined;
  @state() private y=0;
  @state() private dragging=false;
  @state() private overDrop=false;
  @state() private limited=false;
  private closedPosition?:{x:number|undefined;y:number};
  private placementKey='';
  private resize?:ResizeObserver;
  private gesture?:{id:number;startX:number;startY:number;offsetX:number;offsetY:number;work:string;moved:boolean};
  private suppressClick=false;
  private exitAnimation?:Animation;
  private returnFocus?:HTMLElement;
  private stopNativeSurface?:()=>void;
  get expanded():boolean { return !!this.active; }
  static override styles=css`
    ${workPlanStyles}
    :host { position:fixed; inset:max(calc(var(--ui-nav-height) + var(--ui-space-4)),env(safe-area-inset-top,0px)) var(--ui-space-4) max(var(--ui-space-4),env(safe-area-inset-bottom,0px)); inset-inline-start:max(var(--ui-space-4),env(safe-area-inset-left,0px)); inset-inline-end:max(var(--ui-space-4),env(safe-area-inset-right,0px)); z-index:var(--ui-z-work-bubbles); pointer-events:none; isolation:isolate; }
    .group { position:absolute; pointer-events:auto; width:var(--ui-work-bubble-size); transition:left 220ms ease,top 220ms ease; }
    :host([data-no-room]) .group { display:none; }
    .group.open { width:min(var(--ui-work-bubble-card-width),100%); }
    .group.dragging { transition:none; user-select:none; }
    .bubbles { user-select:none; -webkit-user-drag:none; display:flex; flex-direction:column; flex-wrap:wrap; max-height:100%; max-width:100%; overflow:auto; gap:var(--ui-space-3); width:fit-content; margin-inline-start:auto; }
    .open .bubbles { flex-direction:row; max-width:100%; flex-wrap:wrap; }

    .bubble { position:relative; display:grid; place-items:center; flex:none; width:var(--ui-work-bubble-size); height:var(--ui-work-bubble-size); padding:0; border:0; border-radius:50%; color:var(--ui-work-bubble-accent); background:var(--ui-work-bubble-surface); box-shadow:var(--ui-work-bubble-shadow); touch-action:none; font-size:var(--ui-text-sm); font-weight:700; outline:none; }
    .bubble[aria-expanded='true'] { background:var(--ui-work-bubble-surface); }
    :host([data-keyboard-focus]) .bubble:focus, chiso-ui-button:focus-visible { outline:2px solid var(--ui-work-bubble-focus); outline-offset:3px; }
    :host([data-keyboard-focus]) .bubble:focus { outline-offset:-3px; }
    .bubble svg { position:absolute; inset:var(--ui-space-2); width:var(--ui-work-bubble-ring-size); height:var(--ui-work-bubble-ring-size); fill:none; stroke:currentColor; stroke-width:1.6; transform:rotate(-90deg); pointer-events:none; }
    .bubble span { pointer-events:none; }
    .card { margin-top:var(--ui-space-4); border:1px solid var(--ui-border); border-radius:var(--ui-radius-xl); background:var(--ui-work-bubble-surface); color:var(--ui-text); box-shadow:var(--ui-work-bubble-card-shadow); max-height:min(var(--card-height,var(--ui-work-bubble-card-height)),var(--ui-work-bubble-card-height)); overflow:auto; overscroll-behavior:contain; padding:var(--ui-space-6); box-sizing:border-box; display:flex; flex-direction:column; animation:plan-in 170ms ease-out; }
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
    .drop { position:absolute; bottom:0; left:50%; transform:translateX(-50%); display:grid; place-items:center; width:var(--ui-work-bubble-drop-width); min-height:var(--ui-control-lg); border:1px dashed var(--ui-border); border-radius:var(--ui-radius-pill); color:var(--ui-text); background:var(--ui-surface-raised); box-shadow:var(--ui-shadow-md); }
    .drop.over { background:var(--ui-danger); color:var(--ui-surface-raised); }
    .ref-action::part(button) { padding-inline:0; color:var(--ui-work-bubble-accent); }
    .action::part(button) { color:var(--ui-work-bubble-accent); }
    @keyframes plan-in { from {opacity:0;transform:translateY(-6px) scale(.97)} to {opacity:1;transform:none} }
    @media(prefers-reduced-motion:reduce) { .group {transition:none} .card {animation:none} }
  `;
  override connectedCallback() {
    super.connectedCallback(); window.addEventListener(workBubbleChange,this.selectionChanged);
    document.addEventListener('pointerdown',this.outside,true); document.addEventListener('keydown',this.keyboard,true);
    this.resize=new ResizeObserver(()=>this.clamp()); this.resize.observe(this);
    window.visualViewport?.addEventListener('resize',this.viewportChanged);
    window.visualViewport?.addEventListener('scroll',this.viewportChanged);
    this.stopNativeSurface=registerNativeSurface(this,()=>[...this.renderRoot.querySelectorAll<HTMLElement>('.bubble,.card,.drop')].flatMap(element=>{const region=nativeRegion(element);return region?[region]:[];}));
  }
  override disconnectedCallback() {
    this.stopNativeSurface?.();this.stopNativeSurface=undefined;
    for(const source of this.sources.values())source.stop?.();this.sources.clear();
    if(this.exitAnimation){this.exitAnimation.cancel();this.exitAnimation=undefined;this.closeCard();}
    this.gesture=undefined;this.dragging=false;this.overDrop=false;this.resize?.disconnect();
    window.visualViewport?.removeEventListener('resize',this.viewportChanged);
    window.visualViewport?.removeEventListener('scroll',this.viewportChanged);
    window.removeEventListener(workBubbleChange,this.selectionChanged); document.removeEventListener('pointerdown',this.outside,true); document.removeEventListener('keydown',this.keyboard,true); super.disconnectedCallback();
  }
  protected override updated(changed:Map<PropertyKey,unknown>) {
    this.connectSnapshots();
    this.clamp();
    notifyNativeLayers(['x','y','active','ids','dragging'].some(key=>changed.has(key))?260:0);
  }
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
        if(host===(this.hostIds ? '' : this.hostId))this.restorePlacement(namespace);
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
    const focused=this.shadowRoot?.activeElement as HTMLElement|null;
    const removedFocus=!!focused && (!!this.active && !rows.has(this.active) || focused.classList.contains('bubble') && !rows.has(focused.dataset.work || ''));
    this.rows=rows;
    if(this.gesture && !rows.has(this.gesture.work)){this.gesture=undefined;this.dragging=false;this.overDrop=false;}
    const ids=[...rows.keys()];
    if(JSON.stringify(ids)!==JSON.stringify(this.ids))this.ids=ids;
    this.items=[...rows].flatMap(([id,row])=>row.item ? [{...row.item,id}] : []);
    if(!rows.has(this.active))this.closeCard();
    if(removedFocus)void this.updateComplete.then(()=>this.focusRemaining());
  }
  private restorePlacement(namespace:string) {
    const key=namespace ? browserStorageKey(`work-bubble-position:${namespace}`) : '';
    if(key===this.placementKey)return;
    this.placementKey=key;this.x=undefined;this.y=0;
    try {
      const position=JSON.parse(localStorage.getItem(key)||'null');
      if(position && Number.isFinite(position.x) && Number.isFinite(position.y)){this.x=position.x;this.y=position.y;}
    }catch{/* Default remains reachable. */}
  }
  private savePlacement() {
    if(!this.placementKey)return;
    try{localStorage.setItem(this.placementKey,JSON.stringify({x:this.x,y:this.y}));}catch{/* Movement remains available in memory. */}
  }
  private readonly viewportChanged=()=>this.clamp();
  private collapse() {
    const card=this.renderRoot.querySelector<HTMLElement>('.card');
    if(!this.active || !card || matchMedia('(prefers-reduced-motion: reduce)').matches) {this.closeCard();return;}
    this.exitAnimation?.cancel();
    const animation=this.exitAnimation=card.animate([{opacity:1,transform:'none'},{opacity:0,transform:'translateY(-6px) scale(.97)'}],{duration:130,easing:'ease-in'});
    animation.onfinish=()=>{if(this.exitAnimation===animation){this.closeCard();this.exitAnimation=undefined;}};
  }
  private closeCard() {
    this.active='';
    if(this.closedPosition){this.x=this.closedPosition.x;this.y=this.closedPosition.y;this.closedPosition=undefined;}
  }
  private readonly keyboard=(event:KeyboardEvent)=>{if(!event.metaKey && !event.ctrlKey && !event.altKey)this.toggleAttribute('data-keyboard-focus',true);};
  private readonly outside=(event:PointerEvent)=>{this.toggleAttribute('data-keyboard-focus',false); if(!event.composedPath().includes(this)) this.collapse(); };
  private bounds() { return this.getBoundingClientRect(); }
  private clamp() {
    const viewport=window.visualViewport;
    this.style.marginTop=viewport ? `${Math.max(0,viewport.offsetTop)}px` : '';
    this.style.marginLeft=viewport ? `${Math.max(0,viewport.offsetLeft)}px` : '';
    this.style.marginRight=viewport ? `${Math.max(0,window.innerWidth-viewport.width-viewport.offsetLeft)}px` : '';
    this.style.marginBottom=viewport ? `${Math.max(0,window.innerHeight-viewport.height-viewport.offsetTop)}px` : '';
    const rect=this.bounds(), group=this.renderRoot.querySelector<HTMLElement>('.group');
    if(!group || rect.width<=0) return;
    const noRoom=rect.height<56;
    const bubbles=this.renderRoot.querySelector<HTMLElement>('.bubbles');
    if(bubbles)bubbles.style.maxHeight=`${Math.max(56,rect.height)}px`;
    this.toggleAttribute('data-no-room',noRoom);
    this.limited=rect.height<200;
    if((noRoom || this.limited) && this.active) this.active='';
    if(!this.active) {
      const gap=bubbles ? parseFloat(getComputedStyle(bubbles).rowGap) || 0 : 0, rows=Math.max(1,Math.floor((rect.height+gap)/(56+gap)));
      group.style.width=`${Math.min(rect.width,Math.ceil(this.ids.length/rows)*(56+gap)-gap)}px`;
    }else group.style.width='';
    const width=group.offsetWidth;
    const x=Math.max(0,Math.min(this.x ?? rect.width-width,rect.width-width));
    const height=this.active ? Math.min(360,rect.height) : group.offsetHeight;
    const y=Math.max(0,Math.min(this.y,rect.height-height));
    if(this.x!==x) this.x=x;
    if(this.y!==y) this.y=y;
    group.style.setProperty('--card-height',`${Math.max(80,rect.height-y-(this.renderRoot.querySelector<HTMLElement>('.bubbles')?.offsetHeight || 56)-12)}px`);
  }
  private toggle(id:string,event:MouseEvent) {
    if(this.suppressClick) {this.suppressClick=false;return;}
    this.exitAnimation?.cancel();this.exitAnimation=undefined;
    this.returnFocus=event.currentTarget as HTMLElement;
    if(this.limited) {
      const work=this.items.find(item=>item.id===id);
      if(work) this.navigate(work);
      return;
    }
    if(this.active===id) this.collapse(); else {if(!this.active)this.closedPosition={x:this.x,y:this.y};this.active=id;this.y=Math.min(this.y,Math.max(0,this.bounds().height-360));}
    void this.updateComplete.then(()=>this.clamp());
  }
  private dismissBubble(id:string) {
    const row=this.rows.get(id);if(!row)return;
    selectBubble(row.key,row.id,false); this.closeCard();
    void this.updateComplete.then(()=>this.focusRemaining());
  }
  private focusRemaining() {
    const bubble=this.renderRoot.querySelector<HTMLElement>('.bubble');
    if(bubble)bubble.focus({preventScroll:true});
    else this.dispatchEvent(new CustomEvent('bubble-focus-return',{bubbles:true,composed:true}));
  }
  private down(event:PointerEvent,id:string) {
    if(event.button!==0) return;
    const target=event.currentTarget as HTMLElement;
    // Stop native text selection/drag in the view beneath the floating surface.
    event.preventDefault();target.focus({preventScroll:true});
    const rect=target.getBoundingClientRect();
    this.gesture={id:event.pointerId,startX:event.clientX,startY:event.clientY,offsetX:event.clientX-rect.left,offsetY:event.clientY-rect.top,work:id,moved:false};
    target.setPointerCapture(event.pointerId);
  }
  private move(event:PointerEvent) {
    const gesture=this.gesture;
    if(!gesture || event.pointerId!==gesture.id) return;
    if(Math.hypot(event.clientX-gesture.startX,event.clientY-gesture.startY)<7 && !gesture.moved) return;
    const beginning=!gesture.moved;
    gesture.moved=true; this.dragging=true; this.active='';this.closedPosition=undefined;
    const group=this.renderRoot.querySelector<HTMLElement>('.group')!;
    if(beginning) {
      // Measure the collapsed arrangement before positioning it. Open cards
      // right-align bubbles; the grabbed button must stay under the pointer.
      group.classList.remove('open');group.classList.add('dragging');
      const card=this.renderRoot.querySelector<HTMLElement>('.card');if(card)card.style.display='none';
      this.clamp();
    }
    const origin=group.getBoundingClientRect(), target=(event.currentTarget as HTMLElement).getBoundingClientRect(), bounds=this.bounds();
    this.x=event.clientX-gesture.offsetX-(target.left-origin.left)-bounds.left;
    this.y=event.clientY-gesture.offsetY-(target.top-origin.top)-bounds.top;this.clamp();
    const drop=this.renderRoot.querySelector('.drop')?.getBoundingClientRect();
    this.overDrop=!!drop && event.clientX>=drop.left-20 && event.clientX<=drop.right+20 && event.clientY>=drop.top-20 && event.clientY<=drop.bottom+20;
  }
  private up(event:PointerEvent,cancel=false) {
    const gesture=this.gesture;
    if(!gesture || event.pointerId!==gesture.id) return;
    this.gesture=undefined; this.dragging=false;
    if(gesture.moved) {
      this.suppressClick=true; window.setTimeout(()=>{this.suppressClick=false;},0);
      if(!cancel && this.overDrop) this.dismissBubble(gesture.work);
      else {this.clamp();this.savePlacement();}
    }
    this.overDrop=false;
  }
  private keydown(event:KeyboardEvent,id:string) {
    if(event.key==='Escape') {if(!this.active)return;this.collapse();this.returnFocus?.focus();}
    else if(event.key==='Delete' || event.key==='Backspace') this.dismissBubble(id);
    else if(event.key.startsWith('Arrow')) {
      this.closeCard();
      if(event.key==='ArrowLeft') this.x=(this.x || 0)-32;
      if(event.key==='ArrowRight') this.x=(this.x || 0)+32;
      if(event.key==='ArrowUp') this.y-=32;
      if(event.key==='ArrowDown') this.y+=32;
      this.clamp();this.savePlacement();
    } else return;
    event.preventDefault(); event.stopPropagation();
  }
  private navigate(work:WorkSnapshot,ownerOnly=false) {
    this.closeCard();
    const row=this.rows.get(work.id);if(!row?.item)return;
    this.dispatchEvent(new CustomEvent('bubble-work-open',{bubbles:true,composed:true,detail:{id:row.id,host:row.host,ownerOnly,ownerSessionId:row.item.ownerSessionId,projectId:row.item.projectIds?.[0] || ''}}));
  }
  private planLabel(item:WorkSnapshot|undefined,percent:number|undefined) {
    if(!item) return 'Plan unavailable';
    if(!item.plan?.length) return 'No plan';
    return percent===undefined ? 'Progress unknown' : `${percent}%`;
  }
  override render() {
    if(!this.ids.length) return nothing;
    const activeRow=this.rows.get(this.active);
    const work=this.items.find(item=>item.id===this.active);
    const percent=work ? planCompletion(work.plan).percent : undefined;
    const owner=work?.ownerSessionId && sdkChats.chats.find(chat=>chat.id===work.ownerSessionId && (chat.remoteHost||'')===activeRow?.host && !chat.archived);
    return html`<div @dragstart=${(event:DragEvent)=>event.preventDefault()} class=${`group ${this.active ? 'open' : ''} ${this.dragging ? 'dragging' : ''}`} style=${`left:${this.x??0}px;top:${this.y}px`} @keydown=${(event:KeyboardEvent)=>{if(event.key==='Escape' && this.active){this.collapse();this.returnFocus?.focus();event.preventDefault();event.stopPropagation();}}}>
      <div class="bubbles" role="group" aria-label="Selected Work plans">${this.ids.map(id=>{
        const item=this.items.find(item=>item.id===id), p=item ? planCompletion(item.plan).percent : undefined;
        const machine=this.rows.get(id)?.host;
        const ref=(item?.reference || 'Work unavailable')+(machine ? ` on ${sdkChats.remoteHosts.find(host=>host.id===machine)?.name || machine}` : '');
        const progress=this.planLabel(item,p);
        return html`<button class="bubble" data-work=${id} type="button" aria-label=${`${ref}: ${p===undefined ? progress : `${p}% plan complete`}. ${this.limited ? 'Open Work for plan details' : 'Open plan'}. Arrow keys move; Delete removes bubble.`} aria-expanded=${String(this.active===id)} aria-controls="bubble-plan" @click=${(event:MouseEvent)=>this.toggle(id,event)} @pointerdown=${(event:PointerEvent)=>this.down(event,id)} @pointermove=${this.move} @pointerup=${(event:PointerEvent)=>this.up(event)} @pointercancel=${(event:PointerEvent)=>this.up(event,true)} @keydown=${(event:KeyboardEvent)=>this.keydown(event,id)}><svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" opacity=".15"/>${p===undefined ? nothing : svg`<circle cx="24" cy="24" r="22" pathLength="100" stroke-dasharray=${`${p} 100`}/>`}</svg><span>${item?.reference?.replace(/^Work\s*/,'') || '?'}</span></button>`;
      })}</div>
      ${this.active ? keyed(this.active,html`<section id="bubble-plan" class="card" aria-label=${`${work?.reference || 'Unavailable Work'} plan`}>
        <header>${work ? html`<chiso-ui-button class="ref-action" variant="quiet" size="small" accessible-label="Open Work" @click=${()=>this.navigate(work)}>${work.reference}</chiso-ui-button>` : html`<span>Work unavailable</span>`}<span>${this.planLabel(work,percent)}</span></header>
        <div class="details">${work ? html`<h3>${work.title}</h3><p>${work.readiness==='draft' ? 'Draft' : work.heldByHuman || work.readiness==='held' ? 'On hold' : work.status==='active' ? 'In progress' : work.status.charAt(0).toUpperCase()+work.status.slice(1)}${work.needsHuman ? ' · Needs a decision' : ''}</p>${percent===undefined ? nothing : html`<progress aria-label="Plan completion" max="100" .value=${percent}></progress>`}${renderWorkPlan(work.plan,true)}` : html`<p>The current Work is unavailable. Reconnect or select it again from Work.</p>`}</div>
        <footer>${work ? html`<chiso-ui-button variant="quiet" size="small" class="action" ?disabled=${!owner} @click=${()=>this.navigate(work,true)}>Open chat</chiso-ui-button>` : nothing}${!work ? html`<chiso-ui-button variant="quiet" size="small" @click=${()=>this.dismissBubble(this.active)}>Unwatch Work</chiso-ui-button>` : nothing}<chiso-work-watch ?hidden=${!work} text class="remove" .hostId=${activeRow?.host || ''} .projectId=${work?.projectIds?.[0] || ''} .workId=${activeRow?.id || ''} .scopeIsCurrent=${()=>this.isConnected && this.rows.get(this.active)?.key===activeRow?.key}></chiso-work-watch></footer>
      </section>`) : nothing}
    </div>${this.dragging ? html`<div class=${`drop ${this.overDrop?'over':''}`} aria-label="Remove dragged bubble">Remove bubble</div>` : nothing}`;
  }
}

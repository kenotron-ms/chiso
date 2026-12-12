import { LitElement, css, html, nothing, svg } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { planCompletion, renderWorkPlan, workPlanStyles } from './work-plan.js';
import { subscribeWorkSnapshot, refreshWorkSnapshot, type WorkSnapshot } from '../lib/work-snapshot.js';
import { bubbleKey, inBubbleProject, selectedBubbles, selectBubble, workBubbleChange } from '../lib/work-bubbles.js';
import '../ui/button.js';
import './work-watch.js';
import { sdkChats } from '../lib/sdk-chats.js';

/** An app-contained, nonmodal plan surface. Only explicit selections are rendered. */
@customElement('chiso-work-bubbles')
export class ChisoWorkBubbles extends LitElement {
  @property() hostId='';
  @property() projectId='';
  @state() private items:readonly WorkSnapshot[]=[];
  @state() private ids:string[]=[];
  @state() private active='';
  @state() private available=false;
  @state() private x:number|undefined;
  @state() private y=0;
  @state() private dragging=false;
  @state() private overDrop=false;
  @state() private limited=false;
  private key='';
  private scope='';
  private stop?:()=>void;
  private resize?:ResizeObserver;
  private gesture?:{id:number;startX:number;startY:number;x:number;y:number;work:string;moved:boolean};
  private suppressClick=false;
  private exitAnimation?:Animation;
  private returnFocus?:HTMLElement;
  static override styles=css`
    ${workPlanStyles}
    :host { position:absolute; inset:var(--ui-space-4) var(--ui-space-4) calc(var(--ui-work-bubble-composer-space) + env(safe-area-inset-bottom,0px)); inset-inline-start:max(var(--ui-space-4),env(safe-area-inset-left,0px)); inset-inline-end:max(var(--ui-space-4),env(safe-area-inset-right,0px)); z-index:var(--ui-z-screen); pointer-events:none; isolation:isolate; }
    .group { position:absolute; pointer-events:auto; width:var(--ui-work-bubble-size); transition:left 220ms ease,top 220ms ease; }
    :host([data-no-room]) .group { display:none; }
    .group.open { width:min(var(--ui-work-bubble-card-width),100%); }
    .group.dragging { transition:none; user-select:none; }
    .bubbles { display:flex; flex-direction:column; gap:var(--ui-space-3); width:fit-content; margin-inline-start:auto; }
    .open .bubbles { flex-direction:row; max-width:100%; flex-wrap:wrap; }

    .bubble { position:relative; display:grid; place-items:center; flex:none; width:var(--ui-work-bubble-size); height:var(--ui-work-bubble-size); padding:0; border:0; border-radius:50%; color:var(--ui-work-bubble-accent); background:var(--ui-work-bubble-surface); box-shadow:var(--ui-work-bubble-shadow); touch-action:none; font-size:var(--ui-text-sm); font-weight:700; outline:none; }
    .bubble[aria-expanded='true'] { background:var(--ui-work-bubble-surface); }
    :host([data-keyboard-focus]) .bubble:focus, chiso-ui-button:focus-visible { outline:2px solid var(--ui-work-bubble-focus); outline-offset:3px; }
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
    const composer=this.parentElement?.querySelector('.composer-wrap');if(composer)this.resize.observe(composer);
  }
  override disconnectedCallback() {
    this.stop?.(); this.stop=undefined; this.scope=''; this.exitAnimation?.cancel(); this.resize?.disconnect();
    window.removeEventListener(workBubbleChange,this.selectionChanged); document.removeEventListener('pointerdown',this.outside,true); document.removeEventListener('keydown',this.keyboard,true); super.disconnectedCallback();
  }
  protected override updated() {
    const scope=JSON.stringify([this.hostId,this.projectId]);
    if(scope!==this.scope) {
      this.stop?.(); this.scope=scope; this.key=''; this.ids=[]; this.items=[]; this.active=''; this.x=undefined; this.y=0;
      this.stop=undefined; this.connectSnapshot();
    }
    this.clamp();
  }
  private connectSnapshot() {
    if(this.stop || !this.isConnected) return;
    let subscribed=false;
    this.stop=subscribeWorkSnapshot(this.hostId,(items,_fresh,namespace)=>{
      if(!subscribed) return; // A restored selection must first verify its namespace.
      const key=namespace ? bubbleKey(this.hostId,this.projectId,namespace) : '';
      if(this.key!==key) {this.key=key;this.active='';this.x=undefined;this.y=0;}
      this.available=!!items && !!namespace;
      this.items=items?.filter(item=>inBubbleProject(item,this.projectId)) || [];
      this.changed();
      // An empty watch set performs one identity read, never an ongoing subscription.
      if(!this.ids.length) queueMicrotask(()=>{if(!this.ids.length){this.stop?.();this.stop=undefined;}});
    });
    subscribed=true; refreshWorkSnapshot(this.hostId);
  }
  private readonly selectionChanged=()=>{this.changed();this.connectSnapshot();};
  private readonly changed=()=>{
    this.ids=this.key ? [...selectedBubbles(this.key)] : [];
    if(!this.ids.includes(this.active)) {
      const restore=!!this.renderRoot.querySelector('.card') && !!this.shadowRoot?.activeElement;
      this.active='';
      if(restore)void this.updateComplete.then(()=>(this.renderRoot.querySelector<HTMLElement>('.bubble') || this.parentElement?.querySelector<HTMLElement>('.composer-wrap textarea'))?.focus({preventScroll:true}));
    }
    this.requestUpdate();
  };
  private collapse() {
    const card=this.renderRoot.querySelector<HTMLElement>('.card');
    if(!this.active || !card || matchMedia('(prefers-reduced-motion: reduce)').matches) {this.active='';return;}
    this.exitAnimation?.cancel();
    const animation=this.exitAnimation=card.animate([{opacity:1,transform:'none'},{opacity:0,transform:'translateY(-6px) scale(.97)'}],{duration:130,easing:'ease-in'});
    animation.onfinish=()=>{if(this.exitAnimation===animation){this.active='';this.exitAnimation=undefined;}};
  }
  private readonly keyboard=(event:KeyboardEvent)=>{if(!event.metaKey && !event.ctrlKey && !event.altKey)this.toggleAttribute('data-keyboard-focus',true);};
  private readonly outside=(event:PointerEvent)=>{this.toggleAttribute('data-keyboard-focus',false); if(!event.composedPath().includes(this)) this.collapse(); };
  private bounds() { return this.getBoundingClientRect(); }
  private clamp() {
    const composerElement=this.parentElement?.querySelector('.composer-wrap');
    if(composerElement)this.resize?.observe(composerElement);
    const composer=composerElement?.getBoundingClientRect();
    const parent=this.parentElement?.getBoundingClientRect();
    if(composer && parent) this.style.bottom=`${Math.max(0,parent.bottom-composer.top)+8}px`;
    const rect=this.bounds(), group=this.renderRoot.querySelector<HTMLElement>('.group');
    if(!group || rect.width<=0) return;
    const gap=parseFloat(getComputedStyle(this.renderRoot.querySelector('.bubbles')!).rowGap) || 0;
    const noRoom=rect.height<this.ids.length*56+Math.max(0,this.ids.length-1)*gap;
    this.toggleAttribute('data-no-room',noRoom);
    this.limited=rect.height<200;
    if((noRoom || this.limited) && this.active) this.active='';
    const width=group.offsetWidth;
    const x=Math.max(0,Math.min(this.x ?? rect.width-width,rect.width-width));
    const height=this.active ? Math.min(120,rect.height) : group.offsetHeight;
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
      const work=this.available && this.items.find(item=>item.id===id);
      if(work) this.navigate(work);
      return;
    }
    if(this.active===id) this.collapse(); else {this.active=id;this.y=Math.min(this.y,Math.max(0,this.bounds().height-360));}
    void this.updateComplete.then(()=>this.clamp());
  }
  private dismissBubble(id:string) {
    selectBubble(this.key,id,false); this.active='';
    if(!this.ids.length){this.stop?.();this.stop=undefined;}
    void this.updateComplete.then(()=>(this.renderRoot.querySelector<HTMLElement>('.bubble') || this.parentElement?.querySelector<HTMLElement>('.composer-wrap textarea'))?.focus({preventScroll:true}));
  }
  private down(event:PointerEvent,id:string) {
    if(event.button!==0) return;
    const target=event.currentTarget as HTMLElement;
    this.gesture={id:event.pointerId,startX:event.clientX,startY:event.clientY,x:target.getBoundingClientRect().left-this.bounds().left,y:target.getBoundingClientRect().top-this.bounds().top,work:id,moved:false};
    target.setPointerCapture(event.pointerId);
  }
  private move(event:PointerEvent) {
    const gesture=this.gesture;
    if(!gesture || event.pointerId!==gesture.id) return;
    if(Math.hypot(event.clientX-gesture.startX,event.clientY-gesture.startY)<7 && !gesture.moved) return;
    gesture.moved=true; this.dragging=true; this.active='';
    this.x=gesture.x+event.clientX-gesture.startX; this.y=gesture.y+event.clientY-gesture.startY; this.clamp();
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
      else {const rect=this.bounds();this.x=(this.x||0)<rect.width/2 ? 0 : rect.width-56;this.clamp();}
    }
    this.overDrop=false;
  }
  private keydown(event:KeyboardEvent,id:string) {
    if(event.key==='Escape') {this.collapse();this.returnFocus?.focus();}
    else if(event.key==='Delete' || event.key==='Backspace') this.dismissBubble(id);
    else if(event.key.startsWith('Arrow')) {
      this.active=''; const rect=this.bounds();
      if(event.key==='ArrowLeft') this.x=0;
      if(event.key==='ArrowRight') this.x=rect.width-56;
      if(event.key==='ArrowUp') this.y-=32;
      if(event.key==='ArrowDown') this.y+=32;
      this.clamp();
    } else return;
    event.preventDefault(); event.stopPropagation();
  }
  private navigate(work:WorkSnapshot,ownerOnly=false) {
    this.active='';
    this.dispatchEvent(new CustomEvent('bubble-work-open',{bubbles:true,composed:true,detail:{id:work.id,host:this.hostId,ownerOnly,ownerSessionId:work.ownerSessionId,projectId:this.projectId}}));
  }
  private planLabel(item:WorkSnapshot|undefined,percent:number|undefined) {
    if(!this.available || !item) return 'Plan unavailable';
    if(!item.plan?.length) return 'No plan';
    return percent===undefined ? 'Progress unknown' : `${percent}%`;
  }
  override render() {
    if(!this.ids.length) return nothing;
    const watchKey=this.key;
    const work=this.items.find(item=>item.id===this.active);
    const percent=work && this.available ? planCompletion(work.plan).percent : undefined;
    const owner=work?.ownerSessionId && sdkChats.chats.find(chat=>chat.id===work.ownerSessionId && (chat.remoteHost||'')===this.hostId && !chat.archived);
    return html`<div class=${`group ${this.active ? 'open' : ''} ${this.dragging ? 'dragging' : ''}`} style=${`left:${this.x??0}px;top:${this.y}px`} @keydown=${(event:KeyboardEvent)=>{if(event.key==='Escape'){this.collapse();this.returnFocus?.focus();event.stopPropagation();}}}>
      <div class="bubbles" role="group" aria-label="Selected Work plans">${this.ids.map(id=>{
        const item=this.items.find(item=>item.id===id), p=this.available && item ? planCompletion(item.plan).percent : undefined;
        const ref=item?.reference || 'Work unavailable';
        const progress=this.planLabel(item,p);
        return html`<button class="bubble" type="button" aria-label=${`${ref}: ${p===undefined ? progress : `${p}% plan complete`}. ${this.limited ? 'Open Work for plan details' : 'Open plan'}. Arrow keys move; Delete removes bubble.`} aria-expanded=${String(this.active===id)} aria-controls="bubble-plan" @click=${(event:MouseEvent)=>this.toggle(id,event)} @pointerdown=${(event:PointerEvent)=>this.down(event,id)} @pointermove=${this.move} @pointerup=${(event:PointerEvent)=>this.up(event)} @pointercancel=${(event:PointerEvent)=>this.up(event,true)} @keydown=${(event:KeyboardEvent)=>this.keydown(event,id)}><svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" opacity=".15"/>${p===undefined ? nothing : svg`<circle cx="24" cy="24" r="22" pathLength="100" stroke-dasharray=${`${p} 100`}/>`}</svg><span>${item?.reference?.replace(/^Work\s*/,'') || '?'}</span></button>`;
      })}</div>
      ${this.active ? keyed(this.active,html`<section id="bubble-plan" class="card" aria-label=${`${work?.reference || 'Unavailable Work'} plan`}>
        <header>${work && this.available ? html`<chiso-ui-button class="ref-action" variant="quiet" size="small" accessible-label="Open Work" @click=${()=>this.navigate(work)}>${work.reference}</chiso-ui-button>` : html`<span>Work unavailable</span>`}<span>${this.planLabel(work,percent)}</span></header>
        <div class="details">${work && this.available ? html`<h3>${work.title}</h3><p>${work.readiness==='draft' ? 'Draft' : work.heldByHuman || work.readiness==='held' ? 'On hold' : work.status==='active' ? 'In progress' : work.status.charAt(0).toUpperCase()+work.status.slice(1)}${work.needsHuman ? ' · Needs a decision' : ''}</p>${percent===undefined ? nothing : html`<progress aria-label="Plan completion" max="100" .value=${percent}></progress>`}${renderWorkPlan(work.plan,true)}` : html`<p>The current Work is unavailable. Reconnect or select it again from Work.</p>`}</div>
        <footer>${work && this.available ? html`<chiso-ui-button variant="quiet" size="small" class="action" ?disabled=${!owner} @click=${()=>this.navigate(work,true)}>Open chat</chiso-ui-button>` : nothing}<chiso-work-watch text class="remove" .hostId=${this.hostId} .projectId=${this.projectId} .workId=${this.active} .scopeIsCurrent=${()=>this.isConnected && this.key===watchKey}></chiso-work-watch></footer>
      </section>`) : nothing}
    </div>${this.dragging ? html`<div class=${`drop ${this.overDrop?'over':''}`} aria-label="Remove dragged bubble">Remove bubble</div>` : nothing}`;
  }
}

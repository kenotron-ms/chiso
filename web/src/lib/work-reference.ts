import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { ChevronDown, MessageSquare, Circle, CircleAlert, CircleCheck, CirclePause, CirclePlay, Clock } from 'lucide';
import { icon } from './icons.js';
import { sdkChats } from './sdk-chats.js';
import { isMissingChat } from './missing-chats.js';
import { apiPathForHost } from './base-path.js';
import { chatReferenceHref, isAmbiguousChatReferenceTarget } from './chat-reference.js';
import { popupPresence } from './popup-presence.js';
import { subscribeWorkSnapshot, refreshWorkSnapshot, type WorkSnapshot } from './work-snapshot.js';
import { renderWorkPlan, planCounts, workPlanStyles } from '../components/work-plan.js';
import type { WorkReference } from './chat-markdown-policy.js';
import '../ui/menu.js';
import '../components/work-watch.js';

const statuses = {
  open:{label:'Open',icon:Circle}, active:{label:'In progress',icon:CirclePlay},
  blocked:{label:'Blocked',icon:CircleAlert}, review:{label:'In review',icon:Clock},
  done:{label:'Done',icon:CircleCheck}, cancelled:{label:'Cancelled',icon:CirclePause},
};

/** Shared by authored Markdown and addressed reports. Canonical Work data
 * controls navigation, the current plan and the scoped watch action. */
@customElement('chiso-work-ref')
export class ChisoWorkReference extends LitElement {
  @property({attribute:false}) item!: WorkReference;
  @property() sessionId = '';
  @property() chatHost = '';
  @property({attribute:false}) openWork!: (item:WorkReference, trigger:HTMLElement, ownerOnly?:boolean) => void;
  @state() private current?: WorkSnapshot;
  @state() private availability:'loading'|'ready'|'unavailable' = 'loading';
  @state() private expanded = false;
  private scope = '';
  private infoTrigger?:HTMLElement;
  private namespace?: string;
  private unsubscribe?: () => void;
  private unsubscribeChats?: () => void;

  static override styles = css`
    ${workPlanStyles}
    :host { display:inline-block; vertical-align:baseline; white-space:normal; max-width:100%; }
    .badge { position:relative; display:inline-flex; vertical-align:baseline; white-space:nowrap; border-radius:var(--ui-radius-sm); background:color-mix(in srgb,var(--ui-accent) 10%,transparent); }
    .segment { box-sizing:border-box; position:relative; display:inline-flex; align-items:center; justify-content:center; gap:var(--ui-space-2); margin:0; padding:0 var(--ui-space-3); border:0; border-radius:inherit; color:var(--ui-accent); background:transparent; font:inherit; font-weight:650; line-height:max(1.2em,var(--ui-space-8)); text-decoration:none; cursor:pointer; }
    .action { border-start-start-radius:0; border-end-start-radius:0; min-width:var(--ui-control-sm); }
    .action::before { content:''; position:absolute; inset-inline-start:0; inset-block:var(--ui-space-2); width:var(--ui-divider-thickness); background:color-mix(in srgb,var(--ui-accent) 24%,transparent); }
    .segment::after { content:''; position:absolute; inset-inline:0; top:50%; height:max(100%,var(--ui-control-lg)); transform:translateY(-50%); }
    .action::after { min-width:var(--ui-control-lg); }
    .segment:hover { background:color-mix(in srgb,var(--ui-accent) 14%,transparent); }
    .segment:focus-visible { outline:2px solid var(--ui-focus); outline-offset:2px; z-index:var(--ui-z-local); }
    .segment[aria-disabled='true'] { color:var(--ui-text-muted); cursor:help; }
    .edge { pointer-events:none; position:absolute; inset:auto 0 0; height:var(--ui-space-1); border-radius:0 0 var(--ui-radius-sm) var(--ui-radius-sm); background:color-mix(in srgb,var(--ui-accent) 20%,transparent); overflow:hidden; }
    .edge span { display:block; height:100%; background:var(--ui-accent); }
    .edge[data-blocked] span { background:var(--ui-danger); }
    chiso-ui-menu { --ui-menu-width:var(--ui-picker-width); white-space:normal; }
    .work-plan-popup { padding:var(--ui-space-5); }
    header,footer { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--ui-space-5); }
    h2 { margin:0; font-size:var(--ui-content-font-size); overflow-wrap:anywhere; }
    .title { color:var(--ui-text-muted); overflow-wrap:anywhere; }
    .plan { margin:var(--ui-space-5) 0; padding:0; border:0; border-radius:0; background:none; }
    .plan-list .step-state { width:6em; }
    .popup-action { font:inherit; color:var(--ui-accent); background:transparent; border:0; padding:var(--ui-space-3); cursor:pointer; min-height:var(--ui-control-lg); }
    .popup-action:focus-visible { outline:2px solid var(--ui-focus); }
  `;
  override connectedCallback() { super.connectedCallback(); this.unsubscribeChats=sdkChats.subscribe(()=>this.requestUpdate()); }
  override disconnectedCallback() {
    this.unsubscribe?.(); this.unsubscribe=undefined; this.scope='';
    this.unsubscribeChats?.(); document.removeEventListener('pointerdown',this.outside,true);
    super.disconnectedCallback();
  }
  protected override updated() {

    const scope=JSON.stringify([this.item.remoteHost,this.item.id]);
    if (scope===this.scope) return;
    this.unsubscribe?.(); this.scope=scope; this.namespace=undefined;
    this.current=undefined; this.availability='loading'; this.expanded=false;
    this.unsubscribe=subscribeWorkSnapshot(this.item.remoteHost,(items,_fresh,namespace)=>{
      if (this.namespace!==undefined && namespace!==this.namespace) this.close(false);
      this.namespace=namespace;
      this.current=items?.find(item=>item.id===this.item.id);
      this.availability=this.current ? 'ready' : 'unavailable';
    });
  }
  private owner() {
    const work=this.current;
    if(this.availability!=='ready' || !work?.ownerSessionId) return;
    const host=this.item.remoteHost;
    if (isAmbiguousChatReferenceTarget({sessionId:work.ownerSessionId,host})) return;
    if (host && !sdkChats.remoteHosts.some(remote=>remote.id===host && remote.state==='connected')) return;
    if (isMissingChat(apiPathForHost(host,`/api/sdk-chats/${encodeURIComponent(work.ownerSessionId)}`))) return;
    return sdkChats.chats.find(chat=>chat.id===work.ownerSessionId && (chat.remoteHost || '')===host && !chat.archived);
  }
  private close(restore=true) {
    this.renderRoot.querySelector('chiso-ui-menu')?.releaseModalBackground();
    this.expanded=false; document.removeEventListener('pointerdown',this.outside,true);
    if(restore) (this.infoTrigger?.isConnected ? this.infoTrigger : this.renderRoot.querySelector<HTMLElement>('.action'))?.focus();
  }
  private readonly outside=(event:PointerEvent)=>{
    if (!event.composedPath().includes(this)) this.close(false);
  };
  private navigate(event:MouseEvent,ownerOnly=false) {
    if(event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if(ownerOnly && !this.owner()) { this.close(); return; }
    const item={...this.item,...this.current,remoteHost:this.item.remoteHost,reference:this.current?.reference || this.item.reference};
    this.close(false);
    this.openWork(item,event.currentTarget as HTMLElement,ownerOnly);
  }
  override render() {
    if (!this.item) return nothing;
    const work=this.current;
    const ready=this.availability==='ready';
    const terminal=work?.status==='done' || work?.status==='cancelled';
    const hasPlan=ready && !terminal && !!work?.plan?.length;
    const dropdown=hasPlan || !ready;
    const status=statuses[(work?.status || this.item.status) as keyof typeof statuses] || statuses.open;
    const statusLabel=work?.heldByHuman || work?.readiness==='held' ? 'On hold' : work?.needsHuman ? 'Needs a decision' : status.label;
    const owner=this.owner();
    const reference=work?.reference || this.item.reference;
    const hostLabel=this.item.remoteHost ? ` on ${sdkChats.remoteHosts.find(host=>host.id===this.item.remoteHost)?.name || this.item.remoteHost}` : '';
    const accessibleReference=reference+hostLabel;
    const hash=new URLSearchParams({chat:this.sessionId,work:this.item.id});
    if(this.chatHost) hash.set('host',this.chatHost);
    if(this.item.remoteHost!==this.chatHost) hash.set('workHost',this.item.remoteHost);
    const {done,total,skipped}=planCounts(work?.plan);
    const progress=`${done} of ${total} steps done${skipped ? `, ${skipped} skipped` : ''}`;
    const label=dropdown ? `${accessibleReference}: ${ready ? (hasPlan ? 'Open current plan, '+progress : 'Open Work info') : this.availability==='loading' ? 'Loading current plan' : 'Plan unavailable'}` : owner ? `Open owner chat for ${accessibleReference}: ${owner.title}` : `${accessibleReference}: owner chat unavailable`;
    const project=sdkChats.chats.find(chat=>chat.id===this.sessionId && (chat.remoteHost || '')===this.chatHost)?.workspaceId;
    const watchHost=this.item.remoteHost, watchNamespace=this.namespace, watchSession=this.sessionId;
    const infoLabel=`Open Work info for ${accessibleReference}`;
    const openInfo=(event:Event)=>{event.preventDefault();this.infoTrigger=event.composedPath()[0] as HTMLElement;this.expanded=true;document.addEventListener('pointerdown',this.outside,true);refreshWorkSnapshot(this.item.remoteHost);};
    return html`<span class="badge" @contextmenu=${openInfo} @keydown=${(event:KeyboardEvent)=>{if(event.key==='ContextMenu' || (event.shiftKey && event.key==='F10'))openInfo(event);}}><a class="segment work" href=${`#${hash}`} title=${`${work?.title || this.item.title}${hostLabel}`} aria-label=${`Open ${accessibleReference} in Work pane: ${work?.title || this.item.title}, ${statusLabel}`} @click=${(event:MouseEvent)=>this.navigate(event)}>${icon(status.icon,{size:15})}${reference}</a>${dropdown ? html`<button class="segment action" aria-label=${label} aria-haspopup="dialog" aria-expanded=${String(this.expanded)} @click=${(event:MouseEvent)=>{
      this.infoTrigger=event.currentTarget as HTMLElement;
      this.expanded=!this.expanded;
      if(this.expanded) { document.addEventListener('pointerdown',this.outside,true); refreshWorkSnapshot(this.item.remoteHost); }
      else this.close();
    }}>${icon(ChevronDown,{size:14})}</button>` : html`<a class="segment action" href=${owner ? chatReferenceHref({sessionId:owner.id,host:this.item.remoteHost}) : nothing} role="link" tabindex="0" aria-disabled=${owner ? nothing : 'true'} aria-label=${label} title=${label} @click=${(event:MouseEvent)=>this.navigate(event,true)}>${icon(MessageSquare,{size:14})}</a><button class="segment action info" aria-label=${infoLabel} aria-haspopup="dialog" aria-expanded=${String(this.expanded)} @click=${openInfo}>${icon(ChevronDown,{size:14})}</button>`}${hasPlan ? html`<span class="edge" data-blocked=${work?.status==='blocked' || work?.plan?.some(step=>step.status==='blocked') ? '' : nothing} role="img" aria-label=${`Plan: ${progress}`}><span style=${`width:${total ? done/total*100 : 0}%`}></span></span>` : nothing}</span>${popupPresence(this.expanded ? html`<chiso-ui-menu content .reference=${this.renderRoot.querySelector<HTMLElement>('.info,.action')} placement="bottom-start" label=${`${reference} info`} @menu-dismiss=${(event:CustomEvent)=>{event.stopPropagation();this.close(event.detail?.restoreFocus!==false);}}><div class="work-plan-popup"><header><h2>${reference} ${hasPlan ? 'plan' : 'info'}</h2><button class="popup-action" @click=${()=>this.close()}>Close</button></header>${ready ? html`<p class="title">${work!.title} · ${statusLabel}</p>${work!.blockedReason ? html`<p>${work!.blockedReason}</p>` : nothing}${work!.nextAction && (work!.needsHuman || work!.heldByHuman || work!.status==='blocked') ? html`<p>${work!.nextAction}</p>` : nothing}${renderWorkPlan(work!.plan,true)}` : html`<p role="status">${this.availability==='loading' ? 'Loading current plan…' : 'The current plan is unavailable. Open Work for details or retry when the machine is connected.'}</p>`}<footer>${ready ? html`<chiso-work-watch text .hostId=${this.item.remoteHost} .projectId=${project} .workId=${this.item.id} .scopeIsCurrent=${()=>this.isConnected && this.item.remoteHost===watchHost && this.namespace===watchNamespace && this.sessionId===watchSession && sdkChats.chats.find(chat=>chat.id===this.sessionId && (chat.remoteHost || '')===this.chatHost)?.workspaceId===project}></chiso-work-watch>` : nothing}<button class="popup-action" @click=${(event:MouseEvent)=>this.navigate(event)}>Open Work</button><button class="popup-action" ?disabled=${!owner} @click=${(event:MouseEvent)=>this.navigate(event,true)}>${owner ? 'Open chat' : 'Owner chat unavailable'}</button></footer></div></chiso-ui-menu>` : nothing)}`;
  }
}

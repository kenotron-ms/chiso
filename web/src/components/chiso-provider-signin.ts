import {LitElement,css,html,nothing,type PropertyValues} from 'lit';
import {customElement,property,state} from 'lit/decorators.js';
import {apiPathForHost} from '../lib/base-path.js';
import {notificationFetch as fetch} from '../lib/app-notifications.js';
import '../ui/button.js';
interface SignIn {provider:string;clientRef?:string;state:string;signedIn:boolean;url?:string;code?:string}
@customElement('chiso-provider-signin')
export class ChisoProviderSignin extends LitElement {
 @property() provider='';@property() name='';@property() remoteHost='';
 @state() private status:SignIn|null=null;@state() private busy=false;@state() private error='';
 private timer?:ReturnType<typeof setTimeout>;private generation=0;private autoOpen=false;private opened='';
 static override styles=css`:host{display:block;margin:var(--ui-space-5) 0}.actions{display:flex;gap:var(--ui-space-4);align-items:center;flex-wrap:wrap}.status{color:var(--ui-text-muted);font-size:var(--ui-text-sm)}.error{color:var(--ui-danger-text);font-size:var(--ui-text-sm)}code{font-size:var(--ui-text-lg);user-select:all}`;
 override connectedCallback(){super.connectedCallback();void this.refresh();}
 override disconnectedCallback(){this.generation++;clearTimeout(this.timer);super.disconnectedCallback();}
 protected override updated(changed:PropertyValues<this>){if(changed.has('provider')||changed.has('remoteHost')){this.generation++;this.status=null;this.busy=false;this.error='';this.autoOpen=false;void this.refresh();}}
 private path(){return apiPathForHost(this.remoteHost,`/api/ai/providers/${encodeURIComponent(this.provider)}/auth`);}
 private async refresh(){
  clearTimeout(this.timer);if(!this.provider||!this.isConnected)return;const generation=this.generation;
  try{const r=await fetch(this.path(),{cache:'no-store'});if(!r.ok)throw Error();const next=await r.json() as SignIn;if(generation!==this.generation||!this.isConnected)return;
   const previous=this.status?.state;this.status=next;this.error='';
   if(next.state==='waiting'&&next.url&&!next.code&&this.autoOpen&&this.opened!==next.clientRef){this.opened=next.clientRef||'';this.autoOpen=false;this.open();}
   const pending=['starting','waiting','saving','disconnecting'].includes(next.state);
   this.dispatchEvent(new CustomEvent('provider-auth-pending',{detail:pending,bubbles:true,composed:true}));
   if(previous&&previous!==next.state&&['signed-in','disconnected'].includes(next.state))this.dispatchEvent(new CustomEvent('provider-auth-changed',{bubbles:true,composed:true}));
   if(pending)this.timer=setTimeout(()=>void this.refresh(),1000);
  }catch{if(generation===this.generation){this.error='Could not check sign-in';this.timer=setTimeout(()=>void this.refresh(),3000);}}
 }
 private open(){const url=this.status?.url;if(!url)return;const bridge=(window as Window&{muxtermNative?:{openLink?(url:string):boolean}}).muxtermNative;if(!bridge?.openLink?.(url))window.open(url,'_blank','noopener');}
 private async mutate(action:'start'|'cancel'|'disconnect'){
  if(this.busy)return;this.busy=true;this.error='';const ref=action==='cancel'?this.status?.clientRef:crypto.randomUUID();if(!ref){this.busy=false;return;}
  this.autoOpen=action==='start';const generation=this.generation;
  try{const r=await fetch(this.path()+(action==='disconnect'?'/disconnect':''),{method:action==='cancel'?'DELETE':'POST',headers:{'Content-Type':'application/json','X-Chiso-Connection-Request':'1'},body:JSON.stringify({clientRef:ref})});if(!r.ok)throw Error();if(generation===this.generation)this.status=await r.json() as SignIn;}
  catch{if(generation===this.generation)this.error='Could not confirm sign-in';}
  finally{if(generation===this.generation){this.busy=false;await this.refresh();}}
 }
 override render(){const s=this.status;const pending=!!s&&['starting','waiting','saving','disconnecting'].includes(s.state);
  return html`<div class="actions">${pending?html`<span class="status" role="status">${s.state==='waiting'?'Finish sign-in':'Working…'}</span>${s.url?html`<chiso-ui-button ?disabled=${this.busy} @click=${()=>this.open()}>Open sign-in</chiso-ui-button>`:nothing}${['starting','waiting'].includes(s.state)?html`<chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${()=>void this.mutate('cancel')}>Cancel</chiso-ui-button>`:nothing}`
  :s?.signedIn?html`<span class="status" role="status">Signed in</span><chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${()=>void this.mutate('disconnect')}>Disconnect</chiso-ui-button>`
  :html`<chiso-ui-button ?disabled=${this.busy} @click=${()=>void this.mutate('start')}>Sign in with ${this.name}</chiso-ui-button>`}
  ${s?.code?html`<code>${s.code}</code><chiso-ui-button variant="quiet" @click=${()=>void navigator.clipboard.writeText(s.code||'')}>Copy code</chiso-ui-button>`:nothing}</div>
  ${this.error||s?.state==='failed'||s?.state==='expired'?html`<p class="error" role="alert">${this.error||(s?.state==='expired'?'Sign-in expired':'Sign-in failed')}</p>`:nothing}`;
 }
}

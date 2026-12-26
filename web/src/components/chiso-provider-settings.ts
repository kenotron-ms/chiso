import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { apiPath, apiPathForHost } from '../lib/base-path.js';
import './chiso-provider-signin.js';
import { providerOnlyUI } from '../lib/native-phone.js';
import { parseResolvedConfig, DEFAULT_RESOLVED_CONFIG, type ResolvedConfig } from '../lib/config.js';
import { completeAgentOnboarding } from '../lib/agent-onboarding.js';
import { readChatChoices } from '../lib/chat-choice-reads.js';
import { store } from '../state.js';
import type { ChisoUISelect } from '../ui/select.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import '../ui/select.js';
import '../ui/text-field.js';
import '../ui/button.js';

interface Provider { id:string; name:string; configured:boolean; source:string; saved:boolean;apiKey?:boolean;subscription?:boolean;signedIn?:boolean;subscriptionName?:string }
interface ProviderModel { id:string; label:string; efforts?:string[] }

@customElement('chiso-provider-settings')
export class ChisoProviderSettings extends LitElement {
  @property({attribute:false}) config:ResolvedConfig=DEFAULT_RESOLVED_CONFIG;
  @property({type:Boolean}) onboarding=false;
  @property({type:Boolean}) providerOnly=providerOnlyUI();
  @state() private providers:Provider[]=[];
  @state() private selected='';
  @state() private key='';
  @state() private busy=false;
  @state() private error='';
  @state() private saved=false;
  @state() private models:ProviderModel[]=[];
  @state() private remoteHost='';
  @state() private termuxAvailable=false;
  @state() private recommended='';
  @state() private authPending=false;
  @state() private remoteConfig:ResolvedConfig|undefined;
  @state() private modelsLoading=false;
  @state() private modelSaving=false;
  @state() private modelError='';
  private modelRequest=0;
  private loadRequest=0;

  static override styles=css`
    :host { display:block; color:var(--ui-text); padding:var(--ui-space-6) 0; }
    h3 { margin:0 0 var(--ui-space-5); font-size:var(--ui-text-md); }
    .fields { display:grid; grid-template-columns: minmax(150px,1fr) minmax(180px,2fr); gap:var(--ui-space-5); align-items:end; }
    .actions { display:flex; align-items:center; flex-wrap:wrap; gap:var(--ui-space-4); margin-top:var(--ui-space-5); }
    .status { color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .error { color:var(--ui-danger-text); font-size:var(--ui-text-sm); }
    .models { margin-top:var(--ui-space-8); max-width:var(--ui-agent-library-width); }
    @media(max-width:500px) { .fields { grid-template-columns:1fr; } }
  `;

  override connectedCallback():void {super.connectedCallback();void this.initialize();}

  private path(path:string):string{return apiPathForHost(this.remoteHost,path);}
  private async initialize():Promise<void>{
    if(this.providerOnly){try{const r=await fetch(apiPath('/api/remotes'));if(r.ok){const data=await r.json() as {connected:{id:string}[]};this.termuxAvailable=data.connected.some(h=>h.id==='termux:phone');if(!this.onboarding&&this.termuxAvailable&&typeof store.attached==='string'&&store.attached.startsWith('termux:phone/'))this.remoteHost='termux:phone';}}catch{/* Phone setup remains available. */}}
    await this.load();
  }
  private async workspace(host:string):Promise<void>{this.loadRequest++;this.modelRequest++;this.remoteHost=host;this.key='';this.selected='';this.models=[];this.error='';this.remoteConfig=undefined;this.authPending=false;await this.load();}
  private async load():Promise<void>{
    const request=++this.loadRequest;
    const host=this.remoteHost;
    try {
      const [response,configResponse]=await Promise.all([
        fetch(apiPathForHost(host,'/api/ai/providers')),
        host?fetch(apiPathForHost(host,'/api/config')):Promise.resolve(null),
      ]);
      if(!response.ok||configResponse&&!configResponse.ok)throw new Error();
      const providers=await response.json() as Provider[];
      const config=configResponse?parseResolvedConfig(await configResponse.json()):undefined;
      if(request!==this.loadRequest||host!==this.remoteHost)return;
      this.providers=providers;this.remoteConfig=config;this.error='';
      if(!providers.some(p=>p.id===this.selected))this.selected=providers.find(p=>p.configured)?.id || providers.find(p=>p.id==='openai')?.id || providers[0]?.id || '';
      if(this.providerOnly)void this.loadModels();
    } catch {if(request===this.loadRequest)this.error='Could not load providers';}
  }

  private async loadModels():Promise<void>{
    const request=++this.modelRequest;this.modelsLoading=true;this.modelError='';
    try{
      const params=new URLSearchParams({harness:'crush',provider:'configured'});
      const response=await readChatChoices(this.path('/api/sdk-chat-catalog?'+params));
      if(!response.ok)throw new Error();
      const catalog=await response.json() as {models:ProviderModel[];defaultModel?:string};
      if(request===this.modelRequest){this.models=catalog.models||[];this.recommended=catalog.defaultModel||'';}
    }catch{if(request===this.modelRequest)this.modelError='Could not load models';}
    finally{if(request===this.modelRequest)this.modelsLoading=false;}
  }

  private async saveModel(model:string):Promise<void>{
    if(this.modelSaving)return;this.modelSaving=true;this.modelError='';
    const host=this.remoteHost;
    const before=store.config;
    const adopt=(config:ResolvedConfig)=>{if(host!==this.remoteHost)return;if(host){this.remoteConfig=config;return;}if(store.config===before)store.setConfig(config);this.config=store.config;this.dispatchEvent(new CustomEvent('config-saved',{detail:this.config,bubbles:true,composed:true}));};
    try{
      const response=await fetch(this.path('/api/config'),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({ai:{harness_defaults:{crush:{provider:'',model,effort:''}}}})});
      if(!response.ok)throw new Error();adopt(parseResolvedConfig(await response.json()));
    }catch{
      try{const response=await fetch(this.path('/api/config'),{cache:'no-store'});if(!response.ok)throw new Error();const current=parseResolvedConfig(await response.json());if(current.ai.harnessDefaults.crush?.model!==model)throw new Error();adopt(current);}
      catch{this.modelError='Could not confirm model';}
    }finally{this.modelSaving=false;}
  }

  private async finishSetup():Promise<void>{
    if(this.modelSaving||!this.models.length)return;this.modelSaving=true;this.modelError='';
    try{
      const refresh=await fetch(this.path('/api/ai/library/crush/refresh'),{method:'POST',headers:{'X-Chiso-Connection-Request':'1'}});
      if(!refresh.ok)throw new Error();const state=await refresh.json() as {agents:{id:string;ready:boolean}[]};
      if(!state.agents.some(agent=>agent.id==='crush'&&agent.ready))throw new Error();
      const before=store.config;const config=await completeAgentOnboarding('crush');
      this.dispatchEvent(new CustomEvent('onboarding-complete',{detail:{config,before},bubbles:true,composed:true}));
    }catch{this.modelError='Finish provider setup';}
    finally{this.modelSaving=false;}
  }

  private async save(clear=false):Promise<void>{
    if(this.busy||!this.selected)return;
    this.busy=true;this.error='';this.saved=false;
    try {
      const response=await fetch(this.path(`/api/ai/providers/${encodeURIComponent(this.selected)}/key`),{
        method:clear?'DELETE':'PUT',headers:{'Content-Type':'application/json','X-Chiso-Connection-Request':'1'},
        ...(clear?{}:{body:JSON.stringify({apiKey:this.key})}),
      });
      if(!response.ok)throw new Error();
      this.key='';this.saved=true;await this.load();
      window.dispatchEvent(new Event('chiso-providers-changed'));
    } catch {this.error=clear?'Could not clear key':'Could not save key';}
    finally {this.busy=false;}
  }

  override render(){
    const provider=this.providers.find(p=>p.id===this.selected);
    return html`<h3>Providers</h3>${this.providerOnly&&!this.onboarding&&this.termuxAvailable?html`<chiso-ui-select label="Workspace" .value=${this.remoteHost} ?disabled=${this.busy||this.modelSaving||this.authPending} .options=${[{value:'',label:'This phone'},{value:'termux:phone',label:'Termux'}]} @change=${(event:Event)=>void this.workspace((event.currentTarget as ChisoUISelect).value)}></chiso-ui-select>`:nothing}
      <div class="fields">
        <chiso-ui-select label="Provider" .value=${this.selected} .options=${this.providers.map(p=>({value:p.id,label:p.name}))} ?disabled=${this.busy}
          @change=${(event:Event)=>{this.selected=(event.currentTarget as ChisoUISelect).value;this.key='';this.saved=false;this.error='';this.authPending=false;}}></chiso-ui-select>
        ${provider?.apiKey!==false&&!provider?.signedIn?html`<chiso-ui-text-field label="API key" type="password" autocomplete="off" .value=${this.key} ?disabled=${this.busy}
          @input=${(event:Event)=>{this.key=(event.currentTarget as ChisoUITextField).value;this.saved=false;}}></chiso-ui-text-field>`:nothing}
      </div>
      ${this.providerOnly&&provider?.subscription?html`<chiso-provider-signin .provider=${provider.id} .name=${provider.subscriptionName||provider.name} .remoteHost=${this.remoteHost} @provider-auth-changed=${()=>void this.load()} @provider-auth-pending=${(event:CustomEvent<boolean>)=>{this.authPending=event.detail;}}></chiso-provider-signin>`:nothing}
      <div class="actions">
        ${provider?.apiKey!==false&&!provider?.signedIn?html`<chiso-ui-button ?disabled=${this.busy||this.authPending||!this.key.trim()} @click=${()=>void this.save()}>${this.busy?'Saving…':'Save key'}</chiso-ui-button>`:nothing}
        ${provider?.saved?html`<chiso-ui-button variant="quiet" ?disabled=${this.busy||this.authPending} @click=${()=>void this.save(true)}>Clear saved key</chiso-ui-button>`:nothing}
        <span class="status" role="status">${provider?.signedIn?'Signed in':this.saved?'Saved':provider?.configured?(provider.source==='env'?'From environment':'Key saved'):'Not configured'}</span>
      </div>
      ${this.providerOnly?html`<div class="models"><chiso-ui-select label="Model" .value=${(this.remoteConfig||this.config).ai.harnessDefaults.crush?.model||''}
        .options=${[{value:'',label:this.recommended?`Recommended (${this.recommended})`:'Recommended'},...this.models.map(model=>({value:model.id,label:model.label}))]}
        ?disabled=${this.modelsLoading||this.modelSaving||!this.models.length}
        @change=${(event:Event)=>void this.saveModel((event.currentTarget as ChisoUISelect).value)}></chiso-ui-select>
        ${this.modelError?html`<p class="error" role="alert">${this.modelError}</p>`:nothing}
        ${this.onboarding&&!this.remoteHost?html`<div class="actions"><chiso-ui-button ?disabled=${this.modelsLoading||this.modelSaving||!this.models.length} @click=${()=>void this.finishSetup()}>${this.modelSaving?'Saving…':'Start chatting'}</chiso-ui-button></div>`:nothing}
      </div>`:nothing}
      ${this.error?html`<p class="error" role="alert">${this.error}</p>`:nothing}`;
  }
}

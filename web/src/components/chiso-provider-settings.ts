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

interface Profile { id:string; name:string; provider:string; baseUrl?:string; protocol:string; models?:string[] }
const protocols = [
  {value:'responses',label:'OpenAI Responses'},
  {value:'completions',label:'OpenAI Chat Completions'},
  {value:'messages',label:'Anthropic Messages'},
];
const subscriptions = [
  {value:'openai',label:'ChatGPT'}, {value:'copilot',label:'GitHub Copilot'},
  {value:'grok',label:'Grok'}, {value:'hyper',label:'Charm Hyper'},
];
interface Provider { profile?:Profile; supportsProfiles?:boolean; id:string; name:string; configured:boolean; source:string; saved:boolean;apiKey?:boolean;subscription?:boolean;signedIn?:boolean;subscriptionName?:string }
interface ProviderModel { id:string; label:string; efforts?:string[] }

@customElement('chiso-provider-settings')
export class ChisoProviderSettings extends LitElement {
  @property({attribute:false}) config:ResolvedConfig=DEFAULT_RESOLVED_CONFIG;
  @property({type:Boolean}) onboarding=false;
  @property({type:Boolean}) providerOnly=providerOnlyUI();
  @state() private providers:Provider[]=[];
  @state() private selected='';
  @state() private adding=false;
  @state() private connectionType='custom';
  @state() private connectionName='';
  @state() private connectionProvider='openai';
  @state() private protocol='completions';
  @state() private baseUrl='';
  @state() private modelIDs='';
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
    .status { overflow-wrap:anywhere; color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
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
  private async workspace(host:string):Promise<void>{this.loadRequest++;this.modelRequest++;this.remoteHost=host;this.resetConnection();this.selected='';this.models=[];this.error='';this.remoteConfig=undefined;this.authPending=false;await this.load();}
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

  private resetConnection(){
    this.adding=false;this.key='';this.connectionName='';this.baseUrl='';this.modelIDs='';
    this.error='';this.saved=false;
  }

  private async changeConnection(remove=false){
    if(this.busy||this.authPending)return;
    this.busy=true;this.error='';
    const custom=this.connectionType==='custom', subscription=this.connectionType==='subscription';
    const profile={
      name:this.connectionName,provider:custom?'custom':this.connectionProvider,
      protocol:custom?this.protocol:this.connectionType,
      baseUrl:custom?this.baseUrl:'',models:subscription?[]:this.modelIDs.split(/[,\s]+/).filter(Boolean),
      apiKey:subscription?'':this.key,
    };
    try{
      const url='/api/ai/providers/profiles'+(remove?'/'+encodeURIComponent(this.selected)+'/connection':'');
      const response=await fetch(this.path(url),{method:remove?'DELETE':'POST',
        headers:{'Content-Type':'application/json','X-Chiso-Connection-Request':'1'},
        body:remove?undefined:JSON.stringify(profile)});
      const result=await response.json() as {id:string;error?:string};
      if(!response.ok){this.error=result.error||'Could not save connection';return;}
      this.selected=remove?'':result.id;
      this.resetConnection();
      await this.load();
      window.dispatchEvent(new Event('chiso-providers-changed'));
    }catch{this.error='Could not save connection';}
    finally{this.busy=false;}
  }

  private connectionForm(){
    const custom=this.connectionType==='custom', subscription=this.connectionType==='subscription';
    const choices=subscription?subscriptions:this.providers.filter(p=>p.supportsProfiles).map(p=>({value:p.id,label:p.name}));
    return html`<div class="fields">
      <chiso-ui-text-field label="Connection name" .value=${this.connectionName} ?disabled=${this.busy}
        @input=${(e:Event)=>this.connectionName=(e.currentTarget as ChisoUITextField).value}></chiso-ui-text-field>
      <chiso-ui-select label="Connection type" .value=${this.connectionType} ?disabled=${this.busy}
        .options=${[{value:'custom',label:'Custom endpoint'},{value:'key',label:'API key'},{value:'subscription',label:'Subscription'}]}
        @change=${(e:Event)=>{this.connectionType=(e.currentTarget as ChisoUISelect).value;this.connectionProvider='openai';this.key='';this.modelIDs='';this.error='';}}></chiso-ui-select>
      ${custom?html`
        <chiso-ui-select label="API format" .value=${this.protocol} .options=${protocols} ?disabled=${this.busy}
          @change=${(e:Event)=>this.protocol=(e.currentTarget as ChisoUISelect).value}></chiso-ui-select>
        <chiso-ui-text-field label="Base URL" placeholder="http://localhost:1234/v1" .value=${this.baseUrl} ?disabled=${this.busy}
          @input=${(e:Event)=>this.baseUrl=(e.currentTarget as ChisoUITextField).value}></chiso-ui-text-field>`:html`
        <chiso-ui-select label="Provider" .value=${this.connectionProvider} .options=${choices} ?disabled=${this.busy}
          @change=${(e:Event)=>{this.connectionProvider=(e.currentTarget as ChisoUISelect).value;this.key='';this.modelIDs='';}}></chiso-ui-select>`}
      ${!subscription?html`
        <chiso-ui-text-field label="Model IDs" placeholder=${custom?'model-a, model-b':'Provider defaults'} .value=${this.modelIDs} ?disabled=${this.busy}
          @input=${(e:Event)=>this.modelIDs=(e.currentTarget as ChisoUITextField).value}></chiso-ui-text-field>
        <chiso-ui-text-field label=${custom?'API key (optional)':'API key'} type="password" autocomplete="off" .value=${this.key} ?disabled=${this.busy}
          @input=${(e:Event)=>this.key=(e.currentTarget as ChisoUITextField).value}></chiso-ui-text-field>`:nothing}
    </div><div class="actions">
      <chiso-ui-button variant="secondary" ?disabled=${this.busy} @click=${()=>this.resetConnection()}>Cancel</chiso-ui-button>
      <chiso-ui-button variant="primary" ?disabled=${this.busy||!this.connectionName.trim()||(custom&&(!this.baseUrl.trim()||!this.modelIDs.trim()))||(this.connectionType==='key'&&!this.key.trim())}
        @click=${()=>void this.changeConnection()}>Save connection</chiso-ui-button>
    </div>`;
  }

  override render(){
    const provider=this.providers.find(p=>p.id===this.selected);
    return html`<h3>Providers</h3>${this.providerOnly&&!this.onboarding&&this.termuxAvailable?html`<chiso-ui-select label="Workspace" .value=${this.remoteHost} ?disabled=${this.busy||this.modelSaving||this.authPending} .options=${[{value:'',label:'This phone'},{value:'termux:phone',label:'Termux'}]} @change=${(event:Event)=>void this.workspace((event.currentTarget as ChisoUISelect).value)}></chiso-ui-select>`:nothing}
      ${this.adding?this.connectionForm():html`<div class="fields">
        <chiso-ui-select label="Provider" .value=${this.selected} .options=${this.providers.map(p=>({value:p.id,label:p.name}))} ?disabled=${this.busy}
          @change=${(event:Event)=>{this.selected=(event.currentTarget as ChisoUISelect).value;this.key='';this.saved=false;this.error='';this.authPending=false;}}></chiso-ui-select>
        ${provider?.apiKey!==false&&!provider?.signedIn?html`<chiso-ui-text-field label="API key" type="password" autocomplete="off" .value=${this.key} ?disabled=${this.busy}
          @input=${(event:Event)=>{this.key=(event.currentTarget as ChisoUITextField).value;this.saved=false;}}></chiso-ui-text-field>`:nothing}
        ${provider?.profile?html`<span class="status">${provider.profile.baseUrl ? [protocols.find(p=>p.value===provider.profile?.protocol)?.label,provider.profile.baseUrl].join(' · ') : provider.subscriptionName}</span>`:nothing}
      </div>
      ${(this.providerOnly||provider?.profile)&&provider?.subscription?html`<chiso-provider-signin .provider=${provider.id} .name=${provider.subscriptionName||provider.name} .remoteHost=${this.remoteHost} @provider-auth-changed=${()=>{void this.load();window.dispatchEvent(new Event('chiso-providers-changed'));}} @provider-auth-pending=${(event:CustomEvent<boolean>)=>{this.authPending=event.detail;}}></chiso-provider-signin>`:nothing}
      <div class="actions">
        ${provider?.apiKey!==false&&!provider?.signedIn?html`<chiso-ui-button ?disabled=${this.busy||this.authPending||!this.key.trim()} @click=${()=>void this.save()}>${this.busy?'Saving…':'Save key'}</chiso-ui-button>`:nothing}
        ${provider?.saved?html`<chiso-ui-button variant="quiet" ?disabled=${this.busy||this.authPending} @click=${()=>void this.save(true)}>Clear saved key</chiso-ui-button>`:nothing}
        <chiso-ui-button variant="secondary" ?disabled=${this.busy||this.authPending} @click=${()=>{this.resetConnection();this.connectionType='custom';this.protocol='completions';this.adding=true;}}>Add connection</chiso-ui-button>
        ${provider?.profile&&!provider.signedIn?html`<chiso-ui-button variant="quiet" ?disabled=${this.busy||this.authPending} @click=${()=>void this.changeConnection(true)}>Remove connection</chiso-ui-button>`:nothing}
        <span class="status" role="status">${provider?.signedIn?'Signed in':this.saved?'Saved':provider?.configured&&provider.profile?'Saved':provider?.configured?(provider.source==='env'?'From environment':'Key saved'):'Not configured'}</span>
      </div>`}
      ${this.providerOnly&&!this.adding?html`<div class="models"><chiso-ui-select label="Model" .value=${(this.remoteConfig||this.config).ai.harnessDefaults.crush?.model||''}
        .options=${[{value:'',label:this.recommended?`Recommended (${this.recommended})`:'Recommended'},...this.models.map(model=>({value:model.id,label:model.label}))]}
        ?disabled=${this.modelsLoading||this.modelSaving||!this.models.length}
        @change=${(event:Event)=>void this.saveModel((event.currentTarget as ChisoUISelect).value)}></chiso-ui-select>
        ${this.modelError?html`<p class="error" role="alert">${this.modelError}</p>`:nothing}
        ${this.onboarding&&!this.remoteHost?html`<div class="actions"><chiso-ui-button ?disabled=${this.modelsLoading||this.modelSaving||!this.models.length} @click=${()=>void this.finishSetup()}>${this.modelSaving?'Saving…':'Start chatting'}</chiso-ui-button></div>`:nothing}
      </div>`:nothing}
      ${this.error?html`<p class="error" role="alert">${this.error}</p>`:nothing}`;
  }
}

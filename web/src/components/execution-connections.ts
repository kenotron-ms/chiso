import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import type { ExecutionProvider, ExecutionConnection, ExecutionConnections } from '../lib/execution-connections.js';
import '../ui/button.js';
import '../ui/text-field.js';
import '../ui/select.js';
import '../ui/menu.js';
import '../ui/feedback.js';
import '../ui/status-badge.js';
import { Ellipsis, RefreshCw } from 'lucide';
import { icon } from '../lib/icons.js';
import { popupPresence } from '../lib/popup-presence.js';

type Account = {id:string; name:string; tenantId:string; user:{name:string}};
type Setup = {clientReady:boolean; installSupported:boolean; azureAvailable:boolean; accounts:Account[]};
type Signin = {id:string; state:string; url?:string; code?:string; message?:string;connectionId?:string};
type SigninRequest = {callId:string;tenant:string;audience:string;connectionId?:string;expectedRevision?:number};
type PendingSignin = {id:string;request?:SigninRequest;label?:string};
class ConnectionRequestError extends Error {
  constructor(message:string,readonly status:number){super(message);}
}
type Operation = {id:string; state:string; result?:{outcome:string; issues?:{code:string;message:string}[]}};
type MemberProject = {project_id:string;name:string;archived:boolean};
type ChisoProject = {id:string;name:string;workControlVersion?:number};
const pendingKey = (kind:string) => `chiso-resolve-${kind}:${apiPath('/api/resolve-setup')}`;

@customElement('chiso-execution-connections')
export class ChisoExecutionConnections extends LitElement {
  @state() private rows:ExecutionConnection[]=[];
  @state() private providers:ExecutionProvider[]=[];
  @state() private busy=false;
  @state() private message='';
  @state() private setup?:Setup;
  @state() private adding=false;
  @state() private editing?:ExecutionConnection;
  @state() private name='';
  @state() private endpoint='https://staging-resolve.amplifier.ms';
  @state() private audience='api://amplifier-resolve';
  @state() private subscription='';
  @state() private tenant='';
  @state() private signin?:Signin;
  @state() private installing=false;
  @state() private urlError='';
  @state() private actionsFor='';
  @state() private loadingProjectId='';
  private actionsReference?:HTMLElement;
  @state() private projectConnection?:ExecutionConnection;
  @state() private memberProjects:MemberProject[]=[];
  @state() private chisoProjects:ChisoProject[]=[];
  @state() private chisoProject='';
  @state() private memberProject='';
  private timers=new Set<ReturnType<typeof setTimeout>>();
  static override styles=css`
    :host {display:block;color:var(--ui-text);font:var(--ui-text-md)/1.4 var(--ui-font-sans);}
    h3 {font-size:inherit;margin:0;} p {margin:var(--ui-space-4) 0;color:var(--ui-text-muted);}
    header,.actions {display:flex;align-items:center;gap:var(--ui-space-4);flex-wrap:wrap;}
    header {justify-content:space-between;margin-bottom:var(--ui-space-6);}
    article {padding:var(--ui-space-6) 0;border-top:1px solid var(--ui-border);}
    .identity {display:flex;justify-content:space-between;gap:var(--ui-space-5);flex-wrap:wrap;}
    .name {font-weight:600;overflow-wrap:anywhere;}
    .status {color:var(--ui-text-muted);font-size:var(--ui-text-sm);overflow-wrap:anywhere;}
    .actions {margin-top:var(--ui-space-5);}
    .fields {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--ui-space-5);margin:var(--ui-space-5) 0;}
    .wide {grid-column:1/-1;}
    .account-line {display:grid;grid-template-columns:minmax(0,1fr) auto;gap:var(--ui-space-3);align-items:end;}
    .menu-anchor {position:relative;display:inline-flex;}
    .editor {margin-top:var(--ui-space-6);}
    .checked {font-size:var(--ui-text-xs);}
    chiso-ui-feedback {margin:var(--ui-space-5) 0;}
    [role='alert'] {color:var(--ui-danger);}
    a {color:var(--ui-accent);}
    code {font-size:var(--ui-text-lg);user-select:all;letter-spacing:.12em;}
    @media(max-width:520px){.fields {grid-template-columns:minmax(0,1fr);} header h3 {display:none;} header {justify-content:flex-end;}}
  `;
  override connectedCallback():void {
    super.connectedCallback();void this.load();void this.loadSetup();
    const install=localStorage.getItem(pendingKey('install'));
    if(install){this.installing=true;void this.pollInstall(install);}
    const signin=this.pendingSignin();
    if(signin)void this.pollSignin(signin.id);
  }
  override disconnectedCallback():void {super.disconnectedCallback();for(const timer of this.timers)clearTimeout(timer);this.timers.clear();}
  private later(task:()=>void):void {const timer=setTimeout(()=>{this.timers.delete(timer);if(this.isConnected)task();},1500);this.timers.add(timer);}
  private async request<T>(path:string,method='GET',body?:unknown):Promise<T> {
    let response:Response;
    try {response=await fetch(apiPath(path),{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});}
    catch {throw new Error(method==='GET'?'Connection unavailable':'Check the latest state');}
    if(!response.ok){
      let message=response.status===409?'Connection changed; refresh':'Connection unavailable';
      const text=await response.text();
      try {const data=JSON.parse(text) as {message?:string};if(data.message)message=data.message;}catch {if(text.length<100)message=text.trim();}
      throw new ConnectionRequestError(message,response.status);
    }
    try {return await response.json() as T;}catch {throw new Error(method==='GET'?'Connection unavailable':'Check the latest state');}
  }
  private async load():Promise<void>{
    try {const data=await this.request<ExecutionConnections>('/api/execution-connections');this.rows=data.connections;this.providers=data.providers;
      if(this.editing&&!this.editing.endpoint){const row=this.rows.find(row=>row.id===this.editing?.id);if(row?.endpoint){this.editing=row;this.endpoint=row.endpoint;this.audience=row.audience??'';this.subscription=row.subscription??'';this.tenant=row.tenant??'';}}
    }
    catch {this.message='Could not load connections';}
  }
  private async loadSetup():Promise<void>{
    try {this.setup=await this.request<Setup>('/api/resolve-setup');}
    catch {this.message='Setup unavailable';}
  }
  private async action(path:string,method:string,body?:unknown):Promise<void>{
    if(this.busy)return;this.busy=true;this.message='';
    try {await this.request(path,method,body);await this.load();}
    catch(error){this.message=(error as Error).message;await this.load();}
    finally {this.busy=false;}
  }
  private openForm(row?:ExecutionConnection):void{
    this.editing=row;this.adding=!row;this.projectConnection=undefined;this.message='';this.urlError='';this.actionsFor='';
    this.name=row?.name??'';this.endpoint=row ? (row.endpoint??'') : 'https://staging-resolve.amplifier.ms';
    this.audience=row?.audience??'api://amplifier-resolve';this.subscription=row?.subscription??'';this.tenant=row?.tenant??'';
    void this.loadSetup();
  }
  private async save():Promise<void>{
    if(this.busy)return;this.busy=true;this.message='';
    try {
      if(this.editing && (!this.editing.endpoint||this.editing.auth&&this.editing.auth!=='az'||this.endpoint.trim().replace(/\/$/,'').toLowerCase()===this.editing.endpoint.toLowerCase()&&this.effectiveAudience()===this.editing.audience&&this.subscription===this.editing.subscription)){
        await this.request(`/api/execution-connections/${this.editing.id}`,'PATCH',{expectedRevision:this.editing.revision,name:this.name});
      }else await this.request('/api/execution-connections/resolve','POST',{name:this.name,endpoint:this.endpoint,audience:this.audience,subscription:this.subscription,replaceId:this.editing?.id,expectedRevision:this.editing?.revision});
      this.adding=false;this.editing=undefined;this.message='';await this.load();
    }catch(error){const message=(error as Error).message;if(message==='Use an HTTPS service URL'){this.urlError=message;this.message='';}else this.message=message;await this.load();}
    finally{this.busy=false;}
  }
  private async install():Promise<void>{
    if(this.installing)return;
    const id=localStorage.getItem(pendingKey('install'))??crypto.randomUUID().replaceAll('-','');
    localStorage.setItem(pendingKey('install'),id);this.installing=true;this.message='';
    try{await this.request('/api/resolve-setup/client','POST',{callId:id});void this.pollInstall(id);}
    catch{this.message='Check client installation';this.installing=false;}
  }
  private async pollInstall(id:string):Promise<void>{
    try{
      const op=await this.request<Operation>(`/api/resolve-setup/client/${id}`);
      if(op.state==='running'){this.later(()=>void this.pollInstall(id));return;}
      this.installing=false;localStorage.removeItem(pendingKey('install'));await this.loadSetup();
      if(op.state!=='returned'||op.result?.outcome!=='completed')this.message=op.result?.issues?.[0]?.message??'Client installation interrupted';
    }catch{this.installing=false;this.message='Check client installation';}
  }
  private pendingSignin():PendingSignin|undefined {
    const raw=localStorage.getItem(pendingKey('signin'));if(!raw)return;
    // Older clients retained only the ID; observation still uses that exact ID.
    if(/^[a-f0-9]{32}$/.test(raw))return {id:raw};
    try {const value=JSON.parse(raw) as PendingSignin;if(/^[a-f0-9]{32}$/.test(value.id)&&(!value.request||value.request.callId===value.id))return value;}catch { /* Keep unreadable retained state for explicit recovery. */ }
  }
  private clearSignin(id:string):void {
    if(this.pendingSignin()?.id===id)localStorage.removeItem(pendingKey('signin'));
  }
  private async signIn(row?:ExecutionConnection):Promise<void>{
    if(this.signin?.state==='running'||this.signin?.state==='needs_input')return;
    const pending=this.pendingSignin();
    if(pending){await this.pollSignin(pending.id);return;}
    const id=crypto.randomUUID().replaceAll('-','');
    const request:SigninRequest={callId:id,tenant:row?.tenant??this.tenant,audience:row?.audience??this.effectiveAudience(),connectionId:row?.id,expectedRevision:row?.revision};
    localStorage.setItem(pendingKey('signin'),JSON.stringify({id,request,label:(row?.name??this.name.trim())||'Azure account'} satisfies PendingSignin));
    await this.beginSignin(request);
  }
  private async beginSignin(request:SigninRequest):Promise<void>{
    const id=request.callId;this.message='';this.signin={id,state:'running'};
    try{
      this.signin=await this.request<Signin>('/api/resolve-setup/signin','POST',request);
      void this.pollSignin(id);
    }catch(error){
      // A transport failure may hide admission. Read the same ID before allowing
      // another request; a retry always retains its original scope and ID.
      try {await this.pollSigninResult(id);return;}
      catch(observationError){
        if(error instanceof ConnectionRequestError&&[400,403,409].includes(error.status)&&observationError instanceof ConnectionRequestError&&observationError.status===404){
          this.clearSignin(id);this.signin=undefined;this.message=error.message;await this.load();return;
        }
      }
      this.signin={id,state:'uncertain'};this.message='Check Azure sign-in';
    }
  }
  private async pollSigninResult(id:string):Promise<void>{
    const op=await this.request<Signin>(`/api/resolve-setup/signin/${id}`);
    this.signin=op;
    if(op.state==='running'||op.state==='needs_input'){this.later(()=>void this.pollSignin(id));return;}
    this.clearSignin(id);await this.loadSetup();await this.load();
    const row=this.rows.find(row=>row.id===op.connectionId);
    if((op.state==='completed'||op.state==='reused')&&row&&row.readiness!=='connected'&&!this.busy){
      await this.action(`/api/execution-connections/${row.id}/check`,'POST',{expectedRevision:row.revision});return;
    }
    this.message=(op.state==='completed'||op.state==='reused')?'Signed in':op.message??'Sign-in not completed';
  }
  private async pollSignin(id:string):Promise<void>{
    try {await this.pollSigninResult(id);}
    catch {this.signin={id,state:'uncertain'};this.message='Check Azure sign-in';}
  }
  private async retrySignin():Promise<void>{
    const pending=this.pendingSignin();if(!pending)return;
    if(pending.request)await this.beginSignin(pending.request);
    else await this.pollSignin(pending.id);
  }
  private async cancelSignin():Promise<void>{
    const id=this.signin?.id;if(!id)return;
    try{await this.request(`/api/resolve-setup/signin/${id}`,'DELETE');void this.pollSignin(id);}
    catch(error){this.message=(error as Error).message;}
  }
  private firstParty():boolean {
    try {const value=this.endpoint.trim();const url=new URL(value.includes('://')?value:`https://${value}`);return ['resolve.amplifier.ms','staging-resolve.amplifier.ms'].includes(url.hostname.toLowerCase());}
    catch {return false;}
  }
  private effectiveAudience():string {return this.firstParty()?'api://amplifier-resolve':this.audience;}
  private async openProjects(row:ExecutionConnection):Promise<void>{
    if(this.busy)return;this.busy=true;this.message='';this.projectConnection=undefined;this.loadingProjectId=row.id;
    try{
      const [catalog,projects]=await Promise.all([
        this.request<{revision:number;projects:MemberProject[]}>(`/api/execution-connections/${row.id}/projects`),
        this.request<ChisoProject[]>('/api/sdk-projects'),
      ]);
      if(catalog.revision!==row.revision)throw new Error('Connection changed; refresh');
      this.memberProjects=catalog.projects.filter(project=>!project.archived);this.chisoProjects=projects;
      this.chisoProject='';this.memberProject='';this.projectConnection=row;this.adding=false;this.editing=undefined;this.actionsFor='';
    }catch(error){this.message=(error as Error).message;}
    finally{this.busy=false;this.loadingProjectId='';}
  }
  private async chooseProject():Promise<void>{
    const row=this.projectConnection,project=this.chisoProjects.find(p=>p.id===this.chisoProject);
    if(!row||!project||!this.memberProject||this.busy)return;
    this.busy=true;this.message='';
    try{
      await this.request(`/api/execution-connections/${row.id}/project`,'POST',{expectedRevision:row.revision,chisoProjectId:project.id,expectedVersion:project.workControlVersion||1,projectId:this.memberProject});
      this.projectConnection=undefined;this.message='Saved for new Work';
    }catch(error){this.message=(error as Error).message;}
    finally{this.busy=false;}
  }
  private recovery(row:ExecutionConnection):string {
    if(row.readiness==='connected')return 'Connected';
    if(row.readiness==='unchecked')return 'Not checked';
    switch(row.issueCode){
      case 'client_missing':case 'python_missing':return 'Install Resolve client';
      case 'service_auth':case 'service_auth_token':return 'Sign in to Azure';
      case 'service_auth_policy':return 'Complete Azure sign-in';
      case 'service_auth_context':return 'Check Azure account';
      case 'service_auth_audience':return row.audience==='api://amplifier-resolve'&&['https://resolve.amplifier.ms','https://staging-resolve.amplifier.ms'].includes(row.endpoint??'')?'Check Azure account':'Check audience';
      case 'http_401':case 'http_403':return 'Access denied';
      default:return 'Unavailable';
    }
  }
  private cancelEditor():void {this.adding=false;this.editing=undefined;this.projectConnection=undefined;this.urlError='';this.message='';}
  private needsSignin(row:ExecutionConnection):boolean {return (!row.auth||row.auth==='az')&&['service_auth','service_auth_token','service_auth_policy','service_auth_context'].includes(row.issueCode??'')&&row.readiness==='unavailable';}
  private renderFeedback(){
    if(!this.message)return nothing;
    const kind=['Signed in','Saved for new Work'].includes(this.message)?'success':this.message==='Sign-in closed'?'info':'error';
    const reload=['Could not load connections','Setup unavailable'].includes(this.message);
    return html`<chiso-ui-feedback local kind=${kind} density="compact" appearance="plain" layout="inline">${this.message}${reload?html`<chiso-ui-button slot="action" size="small" variant="quiet" @click=${()=>{this.message='';void this.load();void this.loadSetup();}}>Retry</chiso-ui-button>`:nothing}</chiso-ui-feedback>`;
  }
  private renderForm(){
    const setup=this.setup,legacy=this.editing&&(!this.editing.endpoint||this.editing.auth&&this.editing.auth!=='az');
    const hasAccounts=!!setup?.accounts.length,authNeeded=!!this.editing&&this.needsSignin(this.editing);
    return html`<div class="editor">
      ${!setup?html`<p role="status">Checking setup…</p>`:!setup.clientReady?html`<div class="actions"><chiso-ui-button ?disabled=${this.installing||!setup.installSupported} @click=${()=>void this.install()}>${this.installing?'Installing…':'Install Resolve client'}</chiso-ui-button></div>${!setup.installSupported?html`<p>Client installer unavailable</p>`:nothing}`:nothing}
      <div class="fields">
        <chiso-ui-text-field class="wide" label="Connection name" .value=${this.name} ?disabled=${this.busy} @input=${(e:Event)=>{this.name=(e.target as HTMLInputElement).value;}}></chiso-ui-text-field>
        ${!legacy?html`
          <chiso-ui-text-field class="wide" label="Service URL" type="url" .value=${this.endpoint} .error=${this.urlError} ?disabled=${this.busy} @input=${(e:Event)=>{this.endpoint=(e.target as HTMLInputElement).value;this.urlError='';}}></chiso-ui-text-field>
          ${!this.firstParty()?html`<chiso-ui-text-field class="wide" label="Audience" .value=${this.audience} ?disabled=${this.busy} @input=${(e:Event)=>{this.audience=(e.target as HTMLInputElement).value;}}></chiso-ui-text-field>`:nothing}
          <div class="account-line wide"><chiso-ui-select label="Azure account" .value=${this.subscription} .options=${[{value:'',label:'Choose an account'},...(setup?.accounts??[]).map(a=>({value:a.id,label:`${a.user.name} — ${a.name}`}))]} ?disabled=${this.busy} @change=${(e:Event)=>{this.subscription=(e.target as HTMLSelectElement).value;this.tenant=setup?.accounts.find(a=>a.id===this.subscription)?.tenantId??'';}}></chiso-ui-select><chiso-ui-button icon-only variant="quiet" accessible-label="Refresh accounts" tooltip="Refresh accounts" ?disabled=${this.busy} @click=${()=>void this.loadSetup()}>${icon(RefreshCw,{size:16})}</chiso-ui-button></div>
        `:nothing}
      </div>
      ${!legacy?html`<div class="actions"><chiso-ui-button variant=${!hasAccounts||authNeeded?'secondary':'quiet'} ?disabled=${!setup?.azureAvailable||this.busy} @click=${()=>void this.signIn(authNeeded?this.editing:undefined)}>${!hasAccounts||authNeeded?'Sign in to Azure':'Sign in another account'}</chiso-ui-button></div>${setup&&!setup.azureAvailable?html`<p>Azure CLI unavailable</p>`:nothing}`:nothing}
      <div class="actions"><chiso-ui-button variant="primary" ?disabled=${this.busy||!this.name.trim()||!legacy&&(!setup?.clientReady||!this.subscription||!this.endpoint.trim())} @click=${()=>void this.save()}>${this.busy?'Saving…':'Save connection'}</chiso-ui-button><chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${()=>this.cancelEditor()}>Cancel</chiso-ui-button></div>
      ${!this.editing?html`<div class="actions">${this.providers.filter(provider=>provider.setup.includes('import')).map(provider=>html`<chiso-ui-button variant="quiet" ?disabled=${this.busy||!setup?.clientReady} @click=${()=>void this.action(`/api/execution-connections/import?provider=${encodeURIComponent(provider.id)}`,'POST')}>Import existing connections</chiso-ui-button>`)}</div>`:nothing}
    </div>`;
  }
  private renderProjects(){
    return html`<div class="editor"><h3>Use for new Work</h3><div class="fields">
      <chiso-ui-select class="wide" label="Chiso project" .value=${this.chisoProject} .options=${[{value:'',label:'Choose a project'},...this.chisoProjects.map(p=>({value:p.id,label:p.name}))]} @change=${(e:Event)=>{this.chisoProject=(e.target as HTMLSelectElement).value;}}></chiso-ui-select>
      <chiso-ui-select class="wide" label="Resolve project" .value=${this.memberProject} .options=${[{value:'',label:'Choose a project'},...this.memberProjects.map(p=>({value:p.project_id,label:p.name}))]} @change=${(e:Event)=>{this.memberProject=(e.target as HTMLSelectElement).value;}}></chiso-ui-select>
      </div>${!this.memberProjects.length?html`<p>No accessible projects</p>`:nothing}<div class="actions"><chiso-ui-button variant="primary" ?disabled=${this.busy||!this.chisoProject||!this.memberProject} @click=${()=>void this.chooseProject()}>Use for new Work</chiso-ui-button><chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${()=>this.cancelEditor()}>Cancel</chiso-ui-button></div></div>`;
  }
  private menuAction(action:()=>void):void {this.actionsFor='';action();}
  private renderActions(row:ExecutionConnection,editingAny:boolean){
    const auth=this.needsSignin(row),missing=['client_missing','python_missing'].includes(row.issueCode??'')&&!this.setup?.clientReady;
    return html`<div class="actions">
      ${missing?html`<chiso-ui-button ?disabled=${this.installing||!this.setup?.installSupported} @click=${()=>void this.install()}>${this.installing?'Installing…':'Install Resolve client'}</chiso-ui-button>`:auth?html`<chiso-ui-button variant="primary" ?disabled=${this.busy||editingAny||!this.setup?.azureAvailable} @click=${()=>void this.signIn(row)}>Sign in</chiso-ui-button>`:row.readiness==='connected'?html`<chiso-ui-button ?disabled=${this.busy||editingAny} @click=${()=>void this.openProjects(row)}>Use for project</chiso-ui-button>`:html`<chiso-ui-button ?disabled=${this.busy||editingAny} @click=${()=>void this.action(`/api/execution-connections/${row.id}/check`,'POST',{expectedRevision:row.revision})}>Check</chiso-ui-button>`}
      <span class="menu-anchor"><chiso-ui-button variant="quiet" haspopup="menu" .expanded=${this.actionsFor===row.id} ?disabled=${this.busy||editingAny} @click=${(event:Event)=>{this.actionsReference=event.currentTarget as HTMLElement;this.actionsFor=this.actionsFor===row.id?'':row.id;}}>Actions ${icon(Ellipsis,{size:16})}</chiso-ui-button>
        ${popupPresence(this.actionsFor===row.id?html`<chiso-ui-menu label="Sandbox actions" .reference=${this.actionsReference??null} @menu-dismiss=${()=>{if(this.actionsFor===row.id)this.actionsFor='';}}>
          <chiso-ui-menu-item @click=${()=>this.menuAction(()=>this.openForm(row))}>Edit</chiso-ui-menu-item>
          <chiso-ui-menu-item @click=${()=>this.menuAction(()=>void this.action(`/api/execution-connections/${row.id}/check`,'POST',{expectedRevision:row.revision}))}>Check</chiso-ui-menu-item>
          ${row.readiness!=='connected'?html`<chiso-ui-menu-item @click=${()=>this.menuAction(()=>void this.openProjects(row))}>Use for project</chiso-ui-menu-item>`:nothing}
          ${!auth&&(!row.auth||row.auth==='az')?html`<chiso-ui-menu-item ?disabled=${!this.setup?.azureAvailable} @click=${()=>this.menuAction(()=>void this.signIn(row))}>Sign in</chiso-ui-menu-item>`:nothing}
          <chiso-ui-menu-item tone="danger" @click=${()=>this.menuAction(()=>void this.action(`/api/execution-connections/${row.id}`,'PATCH',{expectedRevision:row.revision,disconnected:true}))}>Forget</chiso-ui-menu-item>
        </chiso-ui-menu>`:nothing)}
      </span>
    </div>`;
  }
  override render(){
    const editingAny=this.adding||!!this.editing||!!this.projectConnection||!!this.loadingProjectId;
    return html`
      <header><h3>Sandboxes</h3>${!editingAny?html`<chiso-ui-button ?disabled=${this.busy} @click=${()=>this.openForm()}>Add connection</chiso-ui-button>`:nothing}</header>
      ${this.renderFeedback()}
      ${this.signin?.state==='running'?html`<p role="status">Opening Azure sign-in…</p>`:nothing}
      ${this.signin?.state==='uncertain'?html`<div class="actions"><chiso-ui-button variant="quiet" @click=${()=>void this.pollSignin(this.signin!.id)}>Check sign-in</chiso-ui-button>${this.pendingSignin()?.request?html`<chiso-ui-button variant="quiet" @click=${()=>void this.retrySignin()}>Retry sign-in</chiso-ui-button>`:nothing}</div>`:nothing}
      ${this.signin?.state==='needs_input'?html`<article aria-label="Azure sign-in"><h3>Sign in to Azure</h3><p class="status">${this.pendingSignin()?.label??this.rows.find(row=>row.id===this.signin?.connectionId)?.name??'Azure account'}</p><div class="actions"><chiso-ui-button variant="primary" href=${this.signin.url} target="_blank" rel="noopener noreferrer">Open Microsoft sign-in</chiso-ui-button></div><p><code>${this.signin.code}</code></p><p role="status">Waiting for sign-in…</p><chiso-ui-button variant="quiet" @click=${()=>void this.cancelSignin()}>Cancel sign-in</chiso-ui-button></article>`:nothing}
      ${this.adding?html`<article><h3>Connect Resolve</h3>${this.renderForm()}</article>`:nothing}
      ${!this.rows.length&&!this.adding?html`<p>No sandboxes connected</p>`:nothing}
      ${this.rows.filter(row=>!row.disconnected).map(row=>html`<article>
        <div class="identity"><div><div class="name">${row.name}</div><div class="status">${row.endpoint??this.providers.find(p=>p.id===row.provider)?.name??row.provider}</div>${row.account?html`<div class="status">${row.account.startsWith('azure-cli:')?'Azure account':row.account}</div>`:nothing}</div><chiso-ui-status-badge class="status" appearance="plain" tone=${row.readiness==='connected'?'success':row.readiness==='unavailable'?'warning':'neutral'} wrap>${this.recovery(row)}</chiso-ui-status-badge></div>
        ${row.checkedAt?html`<p class="status checked">Checked ${new Date(row.checkedAt).toLocaleString()}</p>`:nothing}
        ${this.editing?.id===row.id?this.renderForm():this.projectConnection?.id===row.id?this.renderProjects():this.loadingProjectId===row.id?html`<chiso-ui-feedback local kind="loading" density="compact">Loading projects…</chiso-ui-feedback>`:this.renderActions(row,editingAny)}
      </article>`)}
    `;
  }
}

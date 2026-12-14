import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import type { ExecutionProvider, ExecutionConnection, ExecutionConnections } from '../lib/execution-connections.js';
import '../ui/button.js';
import '../ui/text-field.js';
import '../ui/select.js';

type Account = {id:string; name:string; tenantId:string; user:{name:string}};
type Setup = {clientReady:boolean; installSupported:boolean; azureAvailable:boolean; accounts:Account[]};
type Signin = {id:string; state:string; url?:string; code?:string; message?:string};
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
    [role='alert'] {color:var(--ui-danger);}
    a {color:var(--ui-accent);}
    code {font-size:var(--ui-text-lg);user-select:all;letter-spacing:.12em;}
    @media(max-width:520px){.fields {grid-template-columns:minmax(0,1fr);}}
  `;
  override connectedCallback():void {
    super.connectedCallback();void this.load();void this.loadSetup();
    const install=localStorage.getItem(pendingKey('install'));
    if(install){this.installing=true;void this.pollInstall(install);}
    const signin=localStorage.getItem(pendingKey('signin'));
    if(signin)void this.pollSignin(signin);
  }
  override disconnectedCallback():void {super.disconnectedCallback();for(const timer of this.timers)clearTimeout(timer);this.timers.clear();}
  private later(task:()=>void):void {const timer=setTimeout(()=>{this.timers.delete(timer);if(this.isConnected)task();},1500);this.timers.add(timer);}
  private async request<T>(path:string,method='GET',body?:unknown):Promise<T> {
    const response=await fetch(apiPath(path),{method,headers:body===undefined?undefined:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    if(!response.ok){
      let message=response.status===409?'Connection changed; refresh':'Connection unavailable';
      const text=await response.text();
      try {const data=JSON.parse(text) as {message?:string};if(data.message)message=data.message;}catch {if(text.length<100)message=text.trim();}
      throw new Error(message);
    }
    return await response.json() as T;
  }
  private async load():Promise<void>{
    try {const data=await this.request<ExecutionConnections>('/api/execution-connections');this.rows=data.connections;this.providers=data.providers;}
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
    this.editing=row;this.adding=true;this.projectConnection=undefined;this.message='';
    this.name=row?.name??'';this.endpoint=row ? (row.endpoint??'') : 'https://staging-resolve.amplifier.ms';
    this.audience=row?.audience??'api://amplifier-resolve';this.subscription=row?.subscription??'';this.tenant=row?.tenant??'';
    void this.loadSetup();
  }
  private async save():Promise<void>{
    if(this.busy)return;this.busy=true;this.message='';
    try {
      if(this.editing && !this.editing.endpoint){
        await this.request(`/api/execution-connections/${this.editing.id}`,'PATCH',{expectedRevision:this.editing.revision,name:this.name});
      }else await this.request('/api/execution-connections/resolve','POST',{name:this.name,endpoint:this.endpoint,audience:this.audience,subscription:this.subscription,replaceId:this.editing?.id,expectedRevision:this.editing?.revision});
      this.adding=false;this.editing=undefined;this.message='';await this.load();
    }catch(error){this.message=(error as Error).message;await this.load();}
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
  private async signIn(row?:ExecutionConnection):Promise<void>{
    if(this.signin?.state==='running'||this.signin?.state==='needs_input')return;
    const id=localStorage.getItem(pendingKey('signin'))??crypto.randomUUID().replaceAll('-','');localStorage.setItem(pendingKey('signin'),id);this.message='';
    this.signin={id,state:'running'};
    try{
      this.signin=await this.request<Signin>('/api/resolve-setup/signin','POST',{callId:id,tenant:row?.tenant??this.tenant,audience:row?.audience??this.effectiveAudience(),connectionId:row?.id,expectedRevision:row?.revision});
      void this.pollSignin(id);
    }catch(error){this.message=(error as Error).message;}
  }
  private async pollSignin(id:string):Promise<void>{
    try {
      this.signin=await this.request<Signin>(`/api/resolve-setup/signin/${id}`);
      if(this.signin.state==='running'||this.signin.state==='needs_input'){this.later(()=>void this.pollSignin(id));return;}
      localStorage.removeItem(pendingKey('signin'));await this.loadSetup();
      this.message=(this.signin.state==='completed'||this.signin.state==='reused')?'Signed in':this.signin.message??'Sign-in not completed';
    }catch{this.message='Check Azure sign-in';}
  }
  private async cancelSignin():Promise<void>{
    const id=this.signin?.id;if(!id)return;
    try{await this.request(`/api/resolve-setup/signin/${id}`,'DELETE');void this.pollSignin(id);}
    catch(error){this.message=(error as Error).message;}
  }
  private effectiveAudience():string {return /^https:\/\/(staging-resolve|resolve)\.amplifier\.ms\/?$/.test(this.endpoint.trim())?'api://amplifier-resolve':this.audience;}
  private async openProjects(row:ExecutionConnection):Promise<void>{
    if(this.busy)return;this.busy=true;this.message='';this.projectConnection=undefined;
    try{
      const [catalog,projects]=await Promise.all([
        this.request<{revision:number;projects:MemberProject[]}>(`/api/execution-connections/${row.id}/projects`),
        this.request<ChisoProject[]>('/api/sdk-projects'),
      ]);
      if(catalog.revision!==row.revision)throw new Error('Connection changed; refresh');
      this.memberProjects=catalog.projects.filter(project=>!project.archived);this.chisoProjects=projects;
      this.chisoProject='';this.memberProject='';this.projectConnection=row;this.adding=false;
    }catch(error){this.message=(error as Error).message;}
    finally{this.busy=false;}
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
  private renderForm(){
    const setup=this.setup,firstParty=this.effectiveAudience()==='api://amplifier-resolve'&&/^https:\/\/(staging-resolve|resolve)\.amplifier\.ms\/?$/.test(this.endpoint.trim());
    return html`<article><h3>${this.editing?'Edit Resolve':'Connect Resolve'}</h3>
      ${this.editing&&!this.editing.endpoint?html`<div class="fields"><chiso-ui-text-field class="wide" label="Connection name" .value=${this.name} @input=${(e:Event)=>{this.name=(e.target as HTMLInputElement).value;}}></chiso-ui-text-field></div><div class="actions"><chiso-ui-button ?disabled=${this.busy||!this.name.trim()} @click=${()=>void this.save()}>Save connection</chiso-ui-button><chiso-ui-button variant="quiet" @click=${()=>{this.adding=false;this.message='';}}>Cancel</chiso-ui-button></div>`:html`
      ${!setup?html`<p role="status">Checking setup…</p>`:!setup.clientReady?html`<div class="actions"><chiso-ui-button ?disabled=${this.installing||!setup.installSupported} @click=${()=>void this.install()}>${this.installing?'Installing…':'Install Resolve client'}</chiso-ui-button></div>${!setup.installSupported?html`<p>Client installer unavailable</p>`:nothing}`:nothing}
      <div class="fields">
        <chiso-ui-text-field class="wide" label="Connection name" .value=${this.name} ?disabled=${this.busy} @input=${(e:Event)=>{this.name=(e.target as HTMLInputElement).value;}}></chiso-ui-text-field>
        <chiso-ui-text-field class="wide" label="Service URL" type="url" .value=${this.endpoint} ?disabled=${this.busy} @input=${(e:Event)=>{this.endpoint=(e.target as HTMLInputElement).value;}}></chiso-ui-text-field>
        ${!firstParty?html`<chiso-ui-text-field class="wide" label="Audience" .value=${this.audience} ?disabled=${this.busy} @input=${(e:Event)=>{this.audience=(e.target as HTMLInputElement).value;}}></chiso-ui-text-field>`:nothing}
        <chiso-ui-select class="wide" label="Azure account" .value=${this.subscription} .options=${[{value:'',label:'Choose an account'},...(setup?.accounts??[]).map(a=>({value:a.id,label:`${a.user.name} — ${a.name}`}))]} ?disabled=${this.busy} @change=${(e:Event)=>{this.subscription=(e.target as HTMLSelectElement).value;this.tenant=setup?.accounts.find(a=>a.id===this.subscription)?.tenantId??'';}}></chiso-ui-select>
      </div>
      <div class="actions">
        <chiso-ui-button variant="quiet" ?disabled=${!setup?.azureAvailable||this.busy} @click=${()=>void this.signIn()}>Sign in to Azure</chiso-ui-button>
        <chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${()=>void this.loadSetup()}>Refresh accounts</chiso-ui-button>
      </div>
      ${setup&&!setup.azureAvailable?html`<p>Azure CLI unavailable</p>`:nothing}
      <div class="actions"><chiso-ui-button ?disabled=${this.busy||!setup?.clientReady||!this.name.trim()||!this.subscription||!this.endpoint.trim()} @click=${()=>void this.save()}>${this.busy?'Saving…':'Save connection'}</chiso-ui-button><chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${()=>{this.adding=false;this.editing=undefined;this.message='';}}>Cancel</chiso-ui-button></div>
      ${!this.editing?html`<div class="actions">${this.providers.filter(p=>p.setup.includes('import')).map(p=>html`<chiso-ui-button variant="quiet" ?disabled=${this.busy||!setup?.clientReady} @click=${()=>void this.action(`/api/execution-connections/import?provider=${encodeURIComponent(p.id)}`,'POST')}>Import existing connections</chiso-ui-button>`)}</div>`:nothing}
    `}
    </article>`;
  }
  override render(){
    return html`
      <header><h3>Sandboxes</h3><chiso-ui-button ?disabled=${this.busy} @click=${()=>this.openForm()}>Add connection</chiso-ui-button></header>
      ${this.message?html`<p role="status">${this.message}</p>`:nothing}
      ${this.signin?.state==='running'?html`<p role="status">Opening Azure sign-in…</p>`:nothing}
      ${this.signin?.state==='needs_input'?html`<article aria-label="Azure sign-in"><h3>Sign in to Azure</h3><p><a href=${this.signin.url} target="_blank" rel="noopener noreferrer">Open Microsoft sign-in</a></p><p><code>${this.signin.code}</code></p><p role="status">Waiting for sign-in…</p><chiso-ui-button variant="quiet" @click=${()=>void this.cancelSignin()}>Cancel sign-in</chiso-ui-button></article>`:nothing}
      ${this.adding?this.renderForm():nothing}
      ${this.projectConnection?html`<article><h3>Use for new Work</h3><div class="fields"><chiso-ui-select class="wide" label="Chiso project" .value=${this.chisoProject} .options=${[{value:'',label:'Choose a project'},...this.chisoProjects.map(p=>({value:p.id,label:p.name}))]} @change=${(e:Event)=>{this.chisoProject=(e.target as HTMLSelectElement).value;}}></chiso-ui-select><chiso-ui-select class="wide" label="Resolve project" .value=${this.memberProject} .options=${[{value:'',label:'Choose a project'},...this.memberProjects.map(p=>({value:p.project_id,label:p.name}))]} @change=${(e:Event)=>{this.memberProject=(e.target as HTMLSelectElement).value;}}></chiso-ui-select></div>${!this.memberProjects.length?html`<p>No accessible projects</p>`:nothing}<div class="actions"><chiso-ui-button ?disabled=${this.busy||!this.chisoProject||!this.memberProject} @click=${()=>void this.chooseProject()}>Use for new Work</chiso-ui-button><chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${()=>{this.projectConnection=undefined;this.message='';}}>Cancel</chiso-ui-button></div></article>`:nothing}
      ${!this.rows.length?html`<p>No sandboxes connected</p>`:nothing}
      ${this.rows.filter(row=>!row.disconnected).map(row=>html`<article>
        <div class="identity"><div><div class="name">${row.name}</div><div class="status">${row.endpoint??this.providers.find(p=>p.id===row.provider)?.name??row.provider}</div>${row.account?html`<div class="status">${row.account.startsWith('azure-cli:')?'Azure account':row.account}</div>`:nothing}</div><span class="status">${this.recovery(row)}</span></div>
        ${row.checkedAt?html`<p class="status">Checked ${new Date(row.checkedAt).toLocaleString()}</p>`:nothing}
        <div class="actions">
          <chiso-ui-button ?disabled=${this.busy} @click=${()=>this.openForm(row)}>Edit</chiso-ui-button>
          <chiso-ui-button ?disabled=${this.busy} @click=${()=>void this.action(`/api/execution-connections/${row.id}/check`,'POST',{expectedRevision:row.revision})}>Check</chiso-ui-button>
          <chiso-ui-button ?disabled=${this.busy} @click=${()=>void this.openProjects(row)}>Use for project</chiso-ui-button>
          <chiso-ui-button variant="quiet" ?disabled=${this.busy||!this.setup?.azureAvailable} @click=${()=>void this.signIn(row)}>Sign in</chiso-ui-button>
          <chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${()=>void this.action(`/api/execution-connections/${row.id}`,'PATCH',{expectedRevision:row.revision,disconnected:true})}>Forget</chiso-ui-button>
        </div>
      </article>`)}
    `;
  }
}

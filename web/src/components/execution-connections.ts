import { LitElement, css, html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import '../ui/button.js';
import '../ui/text-field.js';
import '../ui/select.js';

import type { ExecutionProvider, ExecutionConnection, ExecutionConnections } from '../lib/execution-connections.js';

@customElement('chiso-execution-connections')
export class ChisoExecutionConnections extends LitElement {
  @state() private rows: ExecutionConnection[] = [];
  @state() private busy = false;
  @state() private providers: ExecutionProvider[] = [];
  @state() private message = '';
  @state() private editing: string | null = null;
  @state() private name = '';
  @state() private adding = false;
  @state() private docker = {name:'Docker',context:'default',image:'',network:'none',credential:'',memoryMB:1024,cpus:1,pids:128,seconds:300};
  static override styles = css`
    :host { display:block; color:var(--ui-text); font:var(--ui-text-md)/1.4 var(--ui-font-sans); }
    h3 { font-size:inherit; margin:0; } p { margin:var(--ui-space-4) 0; color:var(--ui-text-muted); }
    header,.actions { display:flex; align-items:center; gap:var(--ui-space-4); flex-wrap:wrap; }
    header { justify-content:space-between; margin-bottom:var(--ui-space-6); }
    article { padding:var(--ui-space-6) 0; border-top:1px solid var(--ui-border); }
    .identity { display:flex; justify-content:space-between; gap:var(--ui-space-5); flex-wrap:wrap; }
    .name { font-weight:600; overflow-wrap:anywhere; }
    .status { color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .actions { margin-top:var(--ui-space-5); }
    chiso-ui-text-field { max-width:100%; margin:var(--ui-space-5) 0; }
    [role='alert'] { color:var(--ui-danger); }
  `;
  override connectedCallback(): void { super.connectedCallback(); void this.load(); }
  private async load(): Promise<void> {
    try {
      const response = await fetch(apiPath('/api/execution-connections'));
      if (!response.ok) throw new Error('Could not load connections');
      const data = await response.json() as ExecutionConnections;
      this.rows = data.connections;
      this.providers = data.providers;
    } catch { this.message = 'Could not load connections'; }
  }
  private async action(path: string, method: string, body?: unknown): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.message = '';
    try {
      const response = await fetch(apiPath(path), {method, headers:{'Content-Type':'application/json'}, body:body === undefined ? undefined : JSON.stringify(body)});
      if (!response.ok) {
        this.message = response.status === 409 ? 'Connection changed; refresh' : (await response.text()).trim().slice(0,120) || 'Connection unavailable';
      } else { this.editing = null; this.adding = false; }
      await this.load();
    } catch { this.message = 'Connection unavailable'; }
    finally { this.busy = false; }
  }
  private saveConnection(row: ExecutionConnection, values: object): void {
    void this.action(`/api/execution-connections/${row.id}`, 'PATCH', {expectedRevision:row.revision, ...values});
  }
  private dockerFields() {
    const change=(key:string,value:string|number)=>{this.docker={...this.docker,[key]:value};};
    return html`<div class="docker-fields">
      ${[['name','Name'],['context','Docker context'],['image','Worker image']].map(([key,label])=>html`<chiso-ui-text-field .label=${label} .value=${String(this.docker[key as 'name'|'context'|'image'])} @input=${(e:Event)=>change(key,(e.target as HTMLInputElement).value)}></chiso-ui-text-field>`)}
      <chiso-ui-select label="Network" .value=${this.docker.network} .options=${[{value:'none',label:'No network'},{value:'egress',label:'Outbound access'}]} @change=${(e:Event)=>change('network',(e.target as HTMLInputElement).value)}></chiso-ui-select>
      <chiso-ui-select label="Credential" .value=${this.docker.credential} .options=${[{value:'',label:'Choose a credential'},{value:'codex-api-key',label:'Existing Codex API key'}]} @change=${(e:Event)=>change('credential',(e.target as HTMLInputElement).value)}></chiso-ui-select>
      ${[['memoryMB','Memory (MiB)'],['cpus','CPUs'],['pids','Process limit'],['seconds','Time limit (seconds)']].map(([key,label])=>html`<chiso-ui-text-field .label=${label} .value=${String(this.docker[key as 'memoryMB'|'cpus'|'pids'|'seconds'])} @input=${(e:Event)=>change(key,Number((e.target as HTMLInputElement).value))}></chiso-ui-text-field>`)}
      <div class="actions"><chiso-ui-button ?disabled=${this.busy || !this.docker.image || !this.docker.credential} @click=${()=>void this.action('/api/execution-connections/docker','POST',this.docker)}>Save sandbox</chiso-ui-button></div>
    </div>`;
  }
  override render() {
    const rows = this.rows.filter(row => !row.disconnected);
    return html`
      <header><h3>Sandboxes</h3><chiso-ui-button ?disabled=${this.busy} @click=${() => {this.adding = !this.adding;}}>Add connection</chiso-ui-button></header>
      ${this.message ? html`<p role="alert">${this.message}</p>` : ''}
      ${this.adding ? html`<article>${this.providers.map(provider => html`<h3>${provider.name}</h3><div class="actions">${provider.setup.includes('import') ? html`<chiso-ui-button ?disabled=${this.busy} @click=${() => void this.action(`/api/execution-connections/import?provider=${encodeURIComponent(provider.id)}`,'POST')}>Import existing connections</chiso-ui-button>` : ''}</div>${provider.id==='docker' ? this.dockerFields() : ''}`)}<div class="actions"><chiso-ui-button variant="quiet" @click=${() => {this.adding=false;}}>Cancel</chiso-ui-button></div></article>` : ''}
      ${!rows.length ? html`<p>No sandboxes connected</p>` : ''}
      ${rows.map(row => html`<article>
        <div class="identity"><div><div class="name">${row.name}</div><span class="status">${this.providers.find(provider => provider.id === row.provider)?.name ?? row.provider}</span></div><span class="status">${row.readiness === 'connected' ? 'Connected' : row.readiness === 'unavailable' ? 'Unavailable' : 'Not checked'}</span></div>
        ${row.checkedAt ? html`<p class="status">Checked ${new Date(row.checkedAt).toLocaleString()}</p>` : ''}
        ${row.docker ? html`<p class="status">${row.docker.context} · ${row.docker.memoryMB} MiB · ${row.docker.seconds}s</p>` : ''}
        ${row.readinessReason ? html`<p role="status">${row.readinessReason}</p>` : ''}
        ${this.editing === row.id ? html`<chiso-ui-text-field label="Connection name" .value=${this.name} @input=${(event: Event) => {this.name=(event.target as HTMLInputElement).value;}}></chiso-ui-text-field><div class="actions"><chiso-ui-button ?disabled=${this.busy || !this.name.trim()} @click=${() => this.saveConnection(row,{name:this.name})}>Save</chiso-ui-button><chiso-ui-button variant="quiet" @click=${() => {this.editing=null;}}>Cancel</chiso-ui-button></div>` : html`
        <div class="actions">
          <chiso-ui-button ?disabled=${this.busy} @click=${() => {this.editing=row.id;this.name=row.name;}}>Edit</chiso-ui-button>
          <chiso-ui-button ?disabled=${this.busy} @click=${() => void this.action(`/api/execution-connections/${row.id}/check`,'POST',{expectedRevision:row.revision})}>Check</chiso-ui-button>
          <chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${() => this.saveConnection(row,{disconnected:true})}>Forget</chiso-ui-button>
        </div>`}
      </article>`)}
    `;
  }
}

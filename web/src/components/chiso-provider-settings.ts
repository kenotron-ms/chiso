import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { apiPath } from '../lib/base-path.js';
import type { ChisoUISelect } from '../ui/select.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import '../ui/select.js';
import '../ui/text-field.js';
import '../ui/button.js';

interface Provider { id:string; name:string; configured:boolean; source:string; saved:boolean }

@customElement('chiso-provider-settings')
export class ChisoProviderSettings extends LitElement {
  @state() private providers:Provider[]=[];
  @state() private selected='';
  @state() private key='';
  @state() private busy=false;
  @state() private error='';
  @state() private saved=false;

  static override styles=css`
    :host { display:block; color:var(--ui-text); padding:var(--ui-space-6) 0; }
    h3 { margin:0 0 var(--ui-space-5); font-size:var(--ui-text-md); }
    .fields { display:grid; grid-template-columns: minmax(150px,1fr) minmax(180px,2fr); gap:var(--ui-space-5); align-items:end; }
    .actions { display:flex; align-items:center; flex-wrap:wrap; gap:var(--ui-space-4); margin-top:var(--ui-space-5); }
    .status { color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .error { color:var(--ui-danger-text); font-size:var(--ui-text-sm); }
    @media(max-width:500px) { .fields { grid-template-columns:1fr; } }
  `;

  override connectedCallback():void {super.connectedCallback();void this.load();}

  private async load():Promise<void>{
    try {
      const response=await fetch(apiPath('/api/ai/providers'));
      if(!response.ok)throw new Error();
      this.providers=await response.json() as Provider[];
      this.selected ||= this.providers.find(p=>p.configured)?.id || this.providers[0]?.id || '';
    } catch {this.error='Could not load providers';}
  }

  private async save(clear=false):Promise<void>{
    if(this.busy||!this.selected)return;
    this.busy=true;this.error='';this.saved=false;
    try {
      const response=await fetch(apiPath(`/api/ai/providers/${encodeURIComponent(this.selected)}/key`),{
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
    return html`<h3>Providers</h3>
      <div class="fields">
        <chiso-ui-select label="Provider" .value=${this.selected} .options=${this.providers.map(p=>({value:p.id,label:p.name}))} ?disabled=${this.busy}
          @change=${(event:Event)=>{this.selected=(event.currentTarget as ChisoUISelect).value;this.key='';this.saved=false;this.error='';}}></chiso-ui-select>
        <chiso-ui-text-field label="API key" type="password" autocomplete="off" .value=${this.key} ?disabled=${this.busy}
          @input=${(event:Event)=>{this.key=(event.currentTarget as ChisoUITextField).value;this.saved=false;}}></chiso-ui-text-field>
      </div>
      <div class="actions">
        <chiso-ui-button ?disabled=${this.busy||!this.key.trim()} @click=${()=>void this.save()}>${this.busy?'Saving…':'Save key'}</chiso-ui-button>
        ${provider?.saved?html`<chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${()=>void this.save(true)}>Clear saved key</chiso-ui-button>`:nothing}
        <span class="status" role="status">${this.saved?'Saved':provider?.configured?(provider.source==='env'?'From environment':'Key saved'):'Not configured'}</span>
      </div>
      ${this.error?html`<p class="error" role="alert">${this.error}</p>`:nothing}`;
  }
}

import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import type { ChisoUISelect } from '../ui/select.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import '../ui/button.js';
import '../ui/select.js';
import '../ui/text-field.js';

interface Connection {id:string; module:string; model:string; models:string[]}
const modules = [
  ['openai','OpenAI'], ['anthropic','Anthropic'], ['chat-completions','OpenAI compatible'],
  ['gemini','Gemini'], ['ollama','Ollama'], ['vllm','vLLM'], ['github-copilot','GitHub Copilot'],
].map(([id,label])=>({value:'provider-'+id,label}));

@customElement('chiso-unified-providers')
export class ChisoUnifiedProviders extends LitElement {
  @state() private expanded=false;
  @state() private rows:Connection[]=[];
  @state() private selected='';
  @state() private adding=false;
  @state() private removing=false;
  @state() private busy=false;
  @state() private error='';
  @state() private model='';
  @state() private moduleID='provider-openai';
  @state() private name='';
  @state() private key='';
  @state() private url='';
  private host='';

  static override styles=css`
    :host{display:block}
    section{display:grid;gap:var(--ui-space-4);margin-top:var(--ui-space-4)}
    .actions{display:flex;gap:var(--ui-space-3);flex-wrap:wrap;align-items:center}
    .error{color:var(--ui-danger-text)}
  `;

  private select(id:string){
    this.selected=id;
    this.model=this.rows.find(row=>row.id===id)?.model||'';
    this.adding=false;
    this.removing=false;
    this.key=this.name=this.url=this.error='';
  }

  private async command(action:string){
    if(this.busy)return;
    this.busy=true;this.error='';
    const row=this.rows.find(item=>item.id===this.selected);
    const id=this.adding?this.name.trim():this.selected;
    const input=this.adding?{id,module:this.moduleID,apiKey:this.key,baseURL:this.url.trim(),model:this.model.trim()}
      :{id,module:row?.module,model:this.model.trim(),expectedModel:row?.model};
    try{
      const response=await fetch(apiPath('/api/ai/unified/providers'),{
        method:'POST',headers:{'Content-Type':'application/json','X-Chiso-Connection-Request':'1'},
        body:JSON.stringify({action:'providers.'+action,host:this.host,...input}),
      });
      const result=await response.json() as {providers:Connection[];host:string;error?:string};
      if(!response.ok){this.error=result.error||'Check Amplifier Unified';return;}
      this.rows=result.providers;this.host=result.host;
      this.select(this.rows.some(item=>item.id===id)?id:this.rows[0]?.id||'');
      if(action!=='list')window.dispatchEvent(new Event('chiso-providers-changed'));
    }catch{this.error='Refresh Unified providers to check the result';}
    finally{this.busy=false;}
  }

  private field(label:string,key:'model'|'name'|'url'|'key'){
    return html`<chiso-ui-text-field label=${label} type=${key==='key'?'password':'text'} autocomplete="off"
      ?disabled=${this.busy} .value=${this[key]} @input=${(e:Event)=>this[key]=(e.currentTarget as ChisoUITextField).value}></chiso-ui-text-field>`;
  }

  override render(){
    const row=this.rows.find(item=>item.id===this.selected);
    return html`<chiso-ui-button variant="quiet" size="small" ?disabled=${this.busy} @click=${()=>{
      this.expanded=!this.expanded;
      this.select('');
      if(this.expanded){this.rows=[];this.host='';void this.command('list');}
    }}>${this.expanded?'Close providers':'Manage Unified providers'}</chiso-ui-button>
    ${this.expanded?html`<section aria-label="Unified providers" aria-busy=${this.busy}>
      ${this.adding?html`
        <chiso-ui-select label="Provider type" .options=${modules} .value=${this.moduleID} ?disabled=${this.busy}
          @change=${(e:Event)=>{this.moduleID=(e.currentTarget as ChisoUISelect).value;this.key=this.url=this.model='';}}></chiso-ui-select>
        ${this.field('Connection ID','name')}${this.field('Base URL (optional)','url')}
        ${this.field('API key (optional)','key')}${this.field('Default model (optional)','model')}
        <div class="actions">
          <chiso-ui-button variant="primary" ?disabled=${!this.name.trim()||this.busy} @click=${()=>void this.command('save')}>Save globally in Unified</chiso-ui-button>
          <chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${()=>this.select(this.selected)}>Cancel</chiso-ui-button>
        </div>`:html`
        ${row?html`<chiso-ui-select label="Unified connection" .options=${this.rows.map(r=>({value:r.id,label:r.id}))}
          .value=${row.id} ?disabled=${this.busy} @change=${(e:Event)=>this.select((e.currentTarget as ChisoUISelect).value)}></chiso-ui-select>
          ${row.models.length?html`<chiso-ui-select label="Unified default model"
            .options=${[...new Set([row.model,...row.models].filter(Boolean))].map(value=>({value,label:value}))}
            .value=${this.model} ?disabled=${this.busy} @change=${(e:Event)=>this.model=(e.currentTarget as ChisoUISelect).value}></chiso-ui-select>`
            :this.field('Unified default model','model')}
          <div class="actions">
            <chiso-ui-button size="small" variant="secondary" ?disabled=${this.busy} @click=${()=>void this.command('models')}>Refresh models</chiso-ui-button>
            <chiso-ui-button size="small" variant="primary" ?disabled=${this.busy||!this.model.trim()||this.model===row.model} @click=${()=>void this.command('finishSetup')}>Save default</chiso-ui-button>
            <chiso-ui-button size="small" variant="quiet" ?disabled=${this.busy} @click=${()=>{if(this.removing)void this.command('remove');else this.removing=true;}}>${this.removing?'Confirm global removal':'Remove from Unified'}</chiso-ui-button>
          </div>`:nothing}
        <div class="actions">
          <chiso-ui-button variant="secondary" size="small" ?disabled=${!this.host||this.busy} @click=${()=>{this.select(this.selected);this.adding=true;this.model='';}}>Add Unified provider</chiso-ui-button>
          <chiso-ui-button variant="quiet" size="small" ?busy=${this.busy} @click=${()=>void this.command('list')}>Refresh providers</chiso-ui-button>
        </div>`}
      ${this.error?html`<span class="error" role="alert">${this.error}</span>`:nothing}
    </section>`:nothing}`;
  }
}

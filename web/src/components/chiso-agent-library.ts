import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { apiPath } from '../lib/base-path.js';
import { icon } from '../lib/icons.js';
import { RefreshCw, Sparkles, Star, X } from 'lucide';
import { agentLibrary, type AgentFavorite, type LibraryAgent } from '../lib/agent-library-store.js';
import { DEFAULT_RESOLVED_CONFIG, newChatDefaultHarness, parseResolvedConfig, type AIHarnessDefault, type ResolvedConfig } from '../lib/config.js';
import { store } from '../state.js';
import type { ChisoUISelect } from '../ui/select.js';
import type { ChisoUIRangeField } from '../ui/range-field.js';
import '../ui/select.js';
import '../ui/range-field.js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import xtermCSS from '@xterm/xterm/css/xterm.css?inline';
import '../ui/dialog.js';
import '../ui/button.js';
import '../ui/switch.js';
import codex from '../assets/agent-library/icons/codex.png?url';
import claude from '../assets/agent-library/icons/claude.png?url';
import antigravity from '../assets/agent-library/icons/antigravity.png?url';
import copilot from '../assets/agent-library/icons/copilot.svg?url';
import opencode from '../assets/agent-library/icons/opencode.svg?url';
import pi from '../assets/agent-library/icons/pi.svg?url';
import deepseek from '../assets/agent-library/icons/deepseek.png?url';
import amplifier from '../assets/agent-library/icons/amplifier.png?url';

export type { LibraryAgent } from '../lib/agent-library-store.js';
interface AgentModel { id:string; label:string; efforts?:string[]; defaultEffort?:string; unlisted?:boolean }
interface AgentCatalog { models:AgentModel[]; provider?:string; providers?:string[]; model?:string; defaultModel?:string }
export const AGENT_LIBRARY_NAMES: Record<string,string> = {codex:'Codex',claude:'Claude Code',antigravity:'Antigravity',copilot:'GitHub Copilot',opencode:'OpenCode',pi:'Pi',deepseek:'DeepSeek Harness','amplifier-unified':'Amplifier'};
const marks: Record<string, string> = { codex, claude, antigravity, copilot, opencode, pi, deepseek, 'amplifier-unified': amplifier };
const tileColors: Record<string,string> = Object.fromEntries(Object.keys(AGENT_LIBRARY_NAMES).map(id=>[id,`var(--ui-agent-tile-${id})`]));
const contexts: Record<string, string> = { codex: 'ChatGPT', claude: 'Claude', antigravity: 'Google' };
function description(a: LibraryAgent): string {
  const parts = [a.name, a.installation === 'absent' ? 'Not installed' : a.installation === 'present' ? 'Installed' : 'Installation unknown'];
  if (a.installation === 'present') parts.push(a.enabled ? 'Enabled' : 'Disabled');
  if (a.operation && !a.operation.authConfirmed && ['running', 'uncertain'].includes(a.operation.state)) parts.push(a.operation.kind === 'auth' ? 'Official sign-in' : a.operation.kind === 'update' ? 'Updating' : 'Installing');
  if (a.runtime === 'running' || a.runtime === 'starting') parts.push(a.runtime);
  if (a.error) parts.push(a.error);
  if (a.uncertainty) parts.push(a.uncertainty);
  if (a.id === 'deepseek') parts.push('DeepSeek vendor icon');
  return parts.join('. ');
}

@customElement('chiso-agent-library')
export class ChisoAgentLibrary extends LitElement {
  @property({attribute:false}) config:ResolvedConfig = DEFAULT_RESOLVED_CONFIG;
  @state() private agents: LibraryAgent[] = Object.entries(AGENT_LIBRARY_NAMES).map(([id,name])=>({id,name,installation:'unknown',enabled:false,auth:'unknown',runtime:'unknown',revision:0,updateAvailable:false}));
  @state() private selected = '';
  @state() private busy: ReadonlySet<string> = new Set();
  @state() private error = '';
  @state() private actionErrors: ReadonlyMap<string,string> = new Map();
  @state() private pendingDefault = '';
  @state() private favorite?:AgentFavorite|null;
  private favoriteConfigID='';
  @state() private configSaving = false;
  @state() private models?:AgentCatalog;
  @state() private modelsLoading = false;
  @state() private modelsError = '';
  @state() private preferenceError = '';
  @state() private preferenceSaved = false;
  @state() private draft:AIHarnessDefault = {provider:'',model:'',effort:''};
  private unsubscribe?:()=>void;
  private modelRequest = 0;
  private modelKey = '';
  private preferenceSignature = '';
  private readonly libraryChanged=():void=>{
    const terminalHadFocus=!!this.renderRoot.querySelector('chiso-agent-terminal')?.matches(':focus-within');
    if(agentLibrary.ready)this.agents=agentLibrary.agents;
    this.favorite=agentLibrary.favorite;
    if(this.favorite?.state==='complete'&&this.favoriteConfigID!==this.favorite.id){this.favoriteConfigID=this.favorite.id;void this.loadFavoriteConfig();}
    if(terminalHadFocus)void this.updateComplete.then(async()=>{
      if(this.renderRoot.querySelector('chiso-agent-terminal'))return;
      const control=this.renderRoot.querySelector<LitElement>('.row chiso-ui-switch, .row chiso-ui-button:not([disabled])');
      if(control)await control.updateComplete;
      control?.shadowRoot?.querySelector<HTMLElement>('button:not(:disabled),input:not(:disabled)')?.focus({preventScroll:true});
    });
    void this.ensureModels();
  };
  static override styles = css`
    :host { display:block; }
    h2 { margin:0 0 var(--ui-space-4); font-size:var(--ui-text-4xl); letter-spacing:-.035em; }
    .intro { margin:0; color:var(--ui-text-muted); line-height:1.5; }
    .grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:var(--ui-space-10) var(--ui-space-8); max-width:var(--ui-agent-library-width); padding:var(--ui-space-11) 0 var(--ui-space-8); }
    .agent-cell { position:relative; min-width:0; }
    .agent-cell .agent { width:100%; }
    .favorite { position:absolute; z-index:var(--ui-z-local); top:var(--ui-space-3); left:calc(50% - var(--ui-agent-icon-size)/2 - var(--ui-space-4)); opacity:0; transform:rotate(-12deg) scale(.9); transition:opacity var(--ui-motion-fast),transform var(--ui-motion-fast); }
    .favorite::part(button) { border:var(--ui-divider-thickness) dashed var(--ui-text-muted); background:var(--ui-surface-overlay); border-radius:var(--ui-radius-lg); color:var(--ui-text-muted); }
    .agent-cell:hover .favorite,.agent-cell:focus-within .favorite,.favorite.selected,.favorite.pending { opacity:1; transform:rotate(-12deg) scale(1); }
    .favorite.selected::part(button) { background:var(--ui-agent-sticker-paper); border-style:solid; border-color:var(--ui-agent-sticker-paper); box-shadow:var(--ui-shadow-control); color:var(--ui-agent-star-outline); }
    .favorite.selected svg { fill:var(--ui-agent-star-fill); }
    .preferences { display:grid; gap:var(--ui-space-6); margin-top:var(--ui-space-8); padding-top:var(--ui-space-7); border-top:var(--ui-divider-thickness) solid var(--ui-border); }
    .preferences chiso-ui-range-field { padding:0; }
    .thinking-heading { display:flex; align-items:center; gap:var(--ui-space-3); color:var(--ui-agent-magic-start); }
    .preference-status { margin:0; color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    @media(hover:none) { .favorite { opacity:1; } }
    @media(prefers-reduced-motion:reduce) { .favorite { transition:none; } }
    .agent { appearance:none; display:flex; flex-direction:column; align-items:center; gap:var(--ui-space-6); padding:var(--ui-space-5) var(--ui-space-2); background:transparent; border:0; color:var(--ui-text); font:inherit; cursor:pointer; border-radius:var(--ui-radius-xl); }
    .agent:focus-visible { outline:var(--ui-space-1) solid var(--ui-focus); outline-offset:var(--ui-space-3); }
    .tile { position:relative; display:grid; place-items:center; width:var(--ui-agent-icon-size); height:var(--ui-agent-icon-size); border-radius:var(--ui-agent-icon-radius); box-shadow:var(--ui-shadow-control); }
    .tile::before { content:''; position:absolute; inset:0; border-radius:inherit; background:var(--tile-color,var(--ui-agent-mark-surface)); }
    .tile img { position:relative; color-scheme:light; width:var(--ui-agent-mark-size); height:var(--ui-agent-mark-size); object-fit:contain; border-radius:var(--ui-radius-lg); }
    img.native-size { object-fit:scale-down; }
    .absent::before,.absent img { filter:grayscale(1); }
    .installing::before,.installing img { animation:installation 1.6s ease-in-out infinite alternate; }
    .name { font-size:var(--ui-text-lg); font-weight:550; text-align:center; overflow-wrap:anywhere; }
    .dot { position:absolute; top:calc(-1 * var(--ui-space-2)); right:calc(-1 * var(--ui-space-2)); width:var(--ui-agent-dot-size); height:var(--ui-agent-dot-size); border-radius:var(--ui-radius-pill); background:var(--ui-agent-running); border:var(--ui-space-1) solid var(--ui-surface-overlay); }
    .dot.failure { background:var(--ui-danger); }
    .dot.starting { animation:connecting 1.2s ease-in-out infinite alternate; }
    chiso-ui-dialog { --ui-dialog-compact-width:var(--ui-agent-dialog-width); --ui-dialog-compact-max-height:90dvh; }
    .details { padding:var(--ui-space-8); overflow:auto; max-height:82dvh; box-sizing:border-box; }
    header { display:flex; gap:var(--ui-space-6); align-items:center; padding-bottom:var(--ui-space-8); border-bottom:var(--ui-divider-thickness) solid var(--ui-border); }
    header img { background:var(--ui-agent-mark-surface); color-scheme:light; width:var(--ui-agent-header-mark-size); height:var(--ui-agent-header-mark-size); border-radius:var(--ui-radius-xl); object-fit:contain; }
    header img.native-size { object-fit:scale-down; }
    h3 { margin:0; font-size:var(--ui-text-3xl); letter-spacing:-.025em; }
    .context { color:var(--ui-text-muted); font-size:var(--ui-text-sm); margin-top:var(--ui-space-2); }
    header .icon-button { margin-left:auto; align-self:flex-start; }
    .row { display:flex; align-items:center; gap:var(--ui-space-6); min-height:var(--ui-agent-row-size); padding-top:var(--ui-space-7); }
    .row .refresh { margin-left:auto; }
    .installed { font-size:var(--ui-text-lg); }
    .versions { margin:var(--ui-space-4) 0 0; color:var(--ui-text-muted); font-size:var(--ui-text-sm); line-height:1.5; }
    .error { color:var(--ui-danger); font-size:var(--ui-text-md); line-height:1.5; }
    .uncertain { color:var(--ui-text-muted); font-size:var(--ui-text-md); }
    .spinner { display:inline-block; width:1em; height:1em; border:var(--ui-space-1) solid var(--ui-border); border-top-color:var(--ui-text); border-radius:var(--ui-radius-pill); animation:spin .8s linear infinite; }
    @keyframes spin { to { transform:rotate(360deg); } }
    @keyframes installation { from { filter:grayscale(1); } to { filter:grayscale(0); } }
    @keyframes connecting { from { opacity:.3; } to { opacity:1; } }
    @media (prefers-reduced-motion:reduce) { .spinner,.installing::before,.installing img,.dot.starting { animation:none; } }
    @media (max-width:500px) { .grid { gap:var(--ui-space-8) var(--ui-space-5); padding-top:var(--ui-space-8); } .tile { width:var(--ui-agent-icon-size-phone); height:var(--ui-agent-icon-size-phone); border-radius:var(--ui-radius-2xl); } .tile img { width:var(--ui-agent-mark-size-phone); height:var(--ui-agent-mark-size-phone); } .name { font-size:var(--ui-text-sm); } .details { padding:var(--ui-space-7); } }
  `;
  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe=agentLibrary.subscribe(this.libraryChanged);
    this.libraryChanged();
  }
  override disconnectedCallback(): void {
    this.modelRequest++;
    this.unsubscribe?.();
    super.disconnectedCallback();
  }
  private async load(): Promise<void> {
    await agentLibrary.refresh();
    this.libraryChanged();
  }
  protected override updated(changed:PropertyValues<this>):void {
    if(changed.has('config')&&this.selected&&!this.configSaving){
      const saved=this.config.ai.harnessDefaults[this.selected]||{provider:'',model:'',effort:''};
      if(JSON.stringify(saved)!==this.preferenceSignature){this.draft={...saved};this.preferenceSignature=JSON.stringify(saved);this.modelKey='';void this.ensureModels();}
    }
  }
  private acceptConfig(next:ResolvedConfig,before:ResolvedConfig):void {
    // Ordered config broadcasts may already contain a newer write from another
    // tab. Never replace that observation with a delayed HTTP response.
    const current=store.config!==before?store.config:next;
    this.config=current;
    if(store.config===before)store.setConfig(current);
    this.dispatchEvent(new CustomEvent('config-saved',{detail:current,bubbles:true,composed:true}));
  }
  private async setDefault(a:LibraryAgent):Promise<void> {
    if(this.configSaving||this.favorite?.state==='running'&&this.favorite.harness===a.id)return;
    if(a.installation==='present'&&a.enabled&&newChatDefaultHarness(this.config.ai.defaultHarness)===a.id)return;
    this.configSaving=true;this.pendingDefault=a.id;this.error='';
    if(a.installation!=='present'||!a.enabled||a.operation&&!a.operation.authConfirmed&&['running','uncertain'].includes(a.operation.state))this.openAgent(a,false);
    try{
      const response=await fetch(apiPath(`/api/ai/library/${a.id}/favorite`),{method:'POST',headers:{'X-Chiso-Connection-Request':'1'}});
      if(!response.ok)throw Error((await response.text()).trim());
      agentLibrary.adopt(await response.json());
      this.libraryChanged();
    }catch(error){this.error=error instanceof Error?error.message:'Could not save default agent';}
    finally{this.configSaving=false;this.pendingDefault='';}
  }
  private async loadFavoriteConfig():Promise<void> {
    const before=store.config;
    try{
      const response=await fetch(apiPath('/api/config'),{cache:'no-store'});
      if(response.ok)this.acceptConfig(parseResolvedConfig(await response.json()),before);
    }catch{/* The ordered config broadcast and next connection also catch up. */}
  }
  private async ensureModels(force=false):Promise<void> {
    const a=this.agents.find(a=>a.id===this.selected);
    if(!a||a.installation!=='present'||!a.enabled||a.operation&&!a.operation.authConfirmed&&['running','uncertain'].includes(a.operation.state)){
      if(this.modelsLoading){this.modelRequest++;this.modelsLoading=false;}
      return;
    }
    const key=JSON.stringify([a.id,a.revision,this.draft.provider,this.draft.model]);
    if(!force&&(key===this.modelKey||this.modelsLoading))return;
    this.modelKey=key;
    const request=++this.modelRequest,id=a.id;
    this.modelsLoading=true;this.modelsError='';
    const params=new URLSearchParams({harness:id,provider:this.draft.provider,model:this.draft.model});
    try{
      const response=await fetch(apiPath('/api/sdk-chat-catalog?'+params));
      if(!response.ok)throw Error((await response.text()).trim());
      const catalog=await response.json() as AgentCatalog;
      catalog.models=catalog.models.filter(m=>!m.unlisted);
      if(this.isConnected&&this.selected===id&&request===this.modelRequest)this.models=catalog;
    }catch(error){if(this.selected===id&&request===this.modelRequest)this.modelsError=error instanceof Error?error.message:'Could not load models';}
    finally{if(request===this.modelRequest)this.modelsLoading=false;}
  }
  private async savePreferences():Promise<void> {
    if(this.configSaving)return;
    const id=this.selected,draft={...this.draft};
    const provider=id==='amplifier-unified'&&draft.model?this.models?.provider||draft.provider:'';
    this.configSaving=true;this.preferenceError='';this.preferenceSaved=false;
    const before=store.config;
    try{
      const response=await fetch(apiPath('/api/config'),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({ai:{harness_defaults:{[id]:{...draft,provider}}}})});
      if(!response.ok)throw Error((await response.text()).trim());
      const persisted=parseResolvedConfig(await response.json());
      const saved=persisted.ai.harnessDefaults[id];
      if(this.selected===id){this.preferenceSignature=JSON.stringify(saved||{provider:'',model:'',effort:''});this.preferenceSaved=true;}
      this.acceptConfig({...this.config,ai:{...this.config.ai,harnessDefaults:{...this.config.ai.harnessDefaults,[id]:saved||{provider:'',model:'',effort:''}}}},before);
    }catch(error){if(this.selected===id)this.preferenceError=error instanceof Error?error.message:'Could not save defaults';}
    finally{this.configSaving=false;}
  }
  private renderPreferences(a:LibraryAgent) {
    const model=this.models?.models.find(m=>m.id===(this.draft.model||this.models?.defaultModel||this.models?.model));
    const efforts=model?.efforts||[];
    const unavailable=!!this.models&&!!this.draft.model&&!model;
    const labels=['Model default',...efforts.map(e=>({low:'Low',medium:'Medium',high:'High',xhigh:'Very high',max:'Maximum',ultra:'Ultra'})[e]||e)];
    return html`<section class="preferences" aria-label=${`${a.name} defaults`}>
      ${a.id==='amplifier-unified'&&this.models?.providers?.length?html`<chiso-ui-select label="Provider" .value=${this.models.provider||this.draft.provider} ?disabled=${this.configSaving} .options=${this.models.providers.map(value=>({value,label:value}))} @change=${(e:Event)=>{this.draft={provider:(e.target as ChisoUISelect).value,model:'',effort:''};void this.ensureModels(true);}}></chiso-ui-select>`:nothing}
      <chiso-ui-select label="Default model" .value=${this.draft.model} ?disabled=${this.configSaving||this.modelsLoading||!this.models}
        .options=${[{value:'',label:this.models?.defaultModel||this.models?.model?`Harness default (${this.models.defaultModel||this.models.model})`:'Harness default'},...(this.models?.models||[]).map(m=>({value:m.id,label:m.label||m.id})),...(this.draft.model&&!this.models?.models.some(m=>m.id===this.draft.model)?[{value:this.draft.model,label:`${this.draft.model} (unavailable)`}]:[])]}
        @change=${async(e:Event)=>{this.draft={...this.draft,model:(e.target as ChisoUISelect).value,effort:''};this.preferenceSaved=false;if(['antigravity','opencode'].includes(a.id))await this.ensureModels(true);await this.savePreferences();}}></chiso-ui-select>
      ${this.modelsLoading?html`<p class="preference-status" role="status">Loading models…</p>`:nothing}
      ${efforts.length?html`<div class="thinking-heading">${icon(Sparkles,{size:16})}<span>Thinking</span></div><chiso-ui-range-field appearance="magic" label="Default thinking level" accessible-label="Default thinking level" .min=${0} .max=${efforts.length} .value=${this.draft.effort?efforts.indexOf(this.draft.effort)+1:0} .valueLabels=${labels} min-label="Model default" .maxLabel=${labels[labels.length-1]} ?disabled=${this.configSaving||this.modelsLoading}
        @input=${(e:Event)=>{const level=(e.target as ChisoUIRangeField).value;this.draft={...this.draft,model:level?(this.draft.model||model?.id||''):this.draft.model,effort:level?efforts[level-1]:''};this.preferenceSaved=false;}}
        @change=${()=>void this.savePreferences()}></chiso-ui-range-field>`:this.models&&!this.modelsLoading&&!unavailable?html`<p class="preference-status">This model manages thinking automatically.</p>`:nothing}
      ${unavailable?html`<p class="error" role="alert">The saved model is unavailable. Choose a model to update this default.</p>`:nothing}
      ${this.modelsError||this.preferenceError?html`<p class="error" role="alert">${this.preferenceError||this.modelsError}</p>`:html`<p class="preference-status" role="status">${this.configSaving?'Saving…':this.preferenceSaved?'Saved':nothing}</p>`}
    </section>`;
  }
  private async action(a: LibraryAgent, action: string): Promise<void> {
    if (this.busy.has(a.id)) return;
    this.busy = new Set([...this.busy, a.id]);
    try {
      const response = await fetch(apiPath(`/api/ai/library/${a.id}/${action}`), { method: 'POST', headers: { 'X-Chiso-Connection-Request': '1' } });
      if (!response.ok) throw new Error((await response.text()).trim() || 'Agent operation failed');
      agentLibrary.adopt(await response.json());
      const errors = new Map(this.actionErrors); errors.delete(a.id); this.actionErrors = errors;
      if(action==='refresh')this.modelKey='';
      await this.load();
    } catch (error) { this.actionErrors = new Map([...this.actionErrors, [a.id, error instanceof Error ? error.message : 'Agent operation failed']]); }
    finally { this.busy = new Set([...this.busy].filter(id => id !== a.id)); }
  }
  private openAgent(a: LibraryAgent,refresh=true): void {
    this.modelRequest++;this.modelKey='';this.models=undefined;this.modelsLoading=false;this.modelsError='';this.preferenceError='';this.preferenceSaved=false;
    this.selected = a.id;
    this.draft={...(this.config.ai.harnessDefaults[a.id]||{provider:'',model:'',effort:''})};
    this.preferenceSignature=JSON.stringify(this.draft);
    if (refresh&&(!a.operation || (!['running','uncertain'].includes(a.operation.state) || a.operation.authConfirmed))) void this.action(a, 'refresh');
    void this.ensureModels();
  }
  private details(a: LibraryAgent) {
    const operation = a.operation && !a.operation.authConfirmed && ['running', 'uncertain'].includes(a.operation.state) ? a.operation : undefined;
    const busy = this.busy.has(a.id) || a.checking || !!operation;
    const installed = a.installation === 'present';
    const terminal = operation && ['install','update','auth'].includes(operation.kind);
    return html`<chiso-ui-dialog open size="compact" label=${a.name} @dismiss=${(event: Event) => { event.stopPropagation(); this.selected = ''; }}>
      <div class="details">
        <header><img class=${a.id === 'amplifier-unified' ? 'native-size' : ''} src=${marks[a.id]} alt=""><div><h3>${a.name}</h3>${contexts[a.id] ? html`<div class="context">${contexts[a.id]}</div>` : nothing}</div><chiso-ui-button class="icon-button" variant="quiet" icon-only accessible-label="Close" @click=${() => { this.selected = ''; }}>${icon(X, { size: 18 })}</chiso-ui-button></header>
        <div class="row" aria-busy=${busy ? 'true' : 'false'}>
          ${operation?.kind === 'install' || operation?.kind === 'update'
            ? html`<span>${operation.kind === 'install' ? 'Installing…' : 'Updating…'}</span>`
            : installed ? a.updateAvailable ? html`<chiso-ui-button variant="primary" ?disabled=${busy} @click=${() => void this.action(a, 'update')}>Update</chiso-ui-button>` : html`<span class="installed">Installed</span>`
            : a.installation === 'absent' ? html`<chiso-ui-button variant="primary" ?disabled=${busy} @click=${() => void this.action(a, 'install')}>Install</chiso-ui-button>` : html`<span>Installation unknown</span>`}
          ${busy ? html`<span class="spinner" role="status" aria-label=${operation?.kind === 'auth' ? 'Awaiting official sign-in' : 'Loading'}></span>` : installed ? html`<chiso-ui-switch label=${a.enabled ? 'Enabled' : 'Disabled'} .checked=${a.enabled} @change=${(e: CustomEvent<{ checked: boolean }>) => void this.action(a, e.detail.checked ? 'enable' : 'disable')}></chiso-ui-switch>` : nothing}
          <chiso-ui-button class="icon-button refresh" variant="quiet" icon-only accessible-label=${`Refresh ${a.name}`} ?disabled=${busy} @click=${() => void this.action(a, 'refresh')}>${icon(RefreshCw, { size: 18 })}</chiso-ui-button>
        </div>
        <p class="versions">${installed ? `Installed version ${a.version || 'unknown'} · ` : ''}Latest version ${a.latestVersion || 'not checked'}</p>
        ${this.favorite?.harness===a.id&&this.favorite.state==='running'?html`<p class="preference-status" role="status">Setting up as default…</p>`:nothing}
        ${this.favorite?.harness===a.id&&this.favorite.state==='failed'&&this.favorite.error!==(a.error||this.actionErrors.get(a.id))?html`<p class="error" role="alert">${this.favorite.error}</p>`:nothing}
        ${a.error || this.actionErrors.has(a.id) ? html`<p class="error" role="alert">${a.error || this.actionErrors.get(a.id)}</p>` : nothing}
        ${a.uncertainty || operation?.error ? html`<p class="uncertain">${a.uncertainty || operation?.error}</p>` : nothing}
        ${terminal && operation.workspace ? keyed(operation.id, html`<chiso-agent-terminal .agent=${a.id} .operation=${operation.id}></chiso-agent-terminal>`) : nothing}
        ${installed&&a.enabled&&!terminal?this.renderPreferences(a):nothing}
      </div>
    </chiso-ui-dialog>`;
  }
  override render() {
    const selected = this.agents.find(a => a.id === this.selected);
    const savedDefault=newChatDefaultHarness(this.config.ai.defaultHarness);
    const defaultId=this.agents.some(a=>a.id===savedDefault&&a.installation==='present'&&a.enabled)?savedDefault:'';
    return html`<h2>Agents</h2><p class="intro">Choose an agent to set it up or manage it.</p>
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
      ${this.favorite?.state==='failed'&&this.selected!==this.favorite.harness?html`<p class="error" role="alert">${this.favorite.error}</p>`:nothing}
      <div class="grid" aria-label="Agent library">${this.agents.map(a => {
        const installing = a.operation && !a.operation.authConfirmed && ['running', 'uncertain'].includes(a.operation.state) && a.operation.kind === 'install';
        const state = description(a);
        const favoriting=this.pendingDefault===a.id||this.favorite?.harness===a.id&&this.favorite.state==='running';
        return html`<div class="agent-cell"><button class="agent" data-agent=${a.id} title=${state} aria-label=${state+(defaultId===a.id?'. Default agent':'')} @click=${() => this.openAgent(a)}>
          <span style=${`--tile-color:${tileColors[a.id] || 'var(--ui-agent-mark-surface)'}`} class=${`tile ${installing ? 'installing' : a.installation === 'absent' ? 'absent' : ''}`}>
            <img class=${a.id === 'amplifier-unified' ? 'native-size' : ''} src=${marks[a.id]} alt="">
            ${a.error || !this.error && (a.runtime === 'running' || a.runtime === 'starting') ? html`<span class=${`dot ${a.error ? 'failure' : a.runtime === 'starting' ? 'starting' : ''}`} aria-hidden="true"></span>` : nothing}
          </span><span class="name">${a.name}</span>
        </button><chiso-ui-button class=${`favorite ${defaultId===a.id?'selected':''} ${favoriting?'pending':''}`} variant="quiet" size="small" icon-only toggle ?pressed=${defaultId===a.id} ?disabled=${this.configSaving||favoriting} accessible-label=${favoriting?`Setting up ${a.name} as default`:defaultId===a.id?`${a.name} is the default agent`:`Make ${a.name} the default agent`} .tooltip=${favoriting?'Setting up as default…':defaultId===a.id?'Default for new chats':a.installation!=='present'?'Install, enable and make default':!a.enabled?'Enable and make default':'Make default for new chats'} @click=${()=>void this.setDefault(a)}>${favoriting?html`<span class="spinner" aria-hidden="true"></span>`:icon(Star,{size:22})}</chiso-ui-button></div>`;
      })}</div>${selected ? this.details(selected) : nothing}`;
  }
}

const xtermStyles = new CSSStyleSheet();
xtermStyles.replaceSync(xtermCSS);

@customElement('chiso-agent-terminal')
export class ChisoAgentTerminal extends LitElement {
  @property() agent = '';
  @property() operation = '';
  private terminal?: Terminal;
  private socket?: WebSocket;
  private observer?: ResizeObserver;
  private reconnect?: number;
  @state() private connected = false;
  static override styles = [xtermStyles, css`
    :host { position:relative; display:block; padding:var(--ui-space-5); margin-top:var(--ui-space-7); border-radius:var(--ui-radius-lg); background:var(--ui-agent-terminal-background); }
    .connection { position:absolute; top:var(--ui-space-7); right:var(--ui-space-7); padding:var(--ui-space-3) var(--ui-space-4); background:var(--ui-agent-terminal-background); color:var(--ui-agent-terminal-foreground); font:var(--ui-text-sm) var(--ui-font-mono,monospace); pointer-events:none; }
    #terminal { height:var(--ui-agent-terminal-height); min-height:var(--ui-agent-terminal-min-height); }
    @media(max-width:500px) { :host { padding:var(--ui-space-4); } }
  `];
  protected override firstUpdated(): void {
    const terminal = new Terminal({ disableStdin:true, fontSize: matchMedia('(max-width:500px)').matches ? 10 : 10.5, fontFamily: 'ui-monospace,monospace', cursorBlink: !matchMedia('(prefers-reduced-motion:reduce)').matches, theme: { background: getComputedStyle(this).getPropertyValue('--ui-agent-terminal-background').trim() }, scrollback: 3000 });
    // sessiond's VTBuffer owns these exact queries. Never send duplicate replies.
    terminal.parser.registerCsiHandler({ final: 'n' }, params => params.length === 1 && params[0] === 6);
    terminal.parser.registerOscHandler(11, value => value === '?');
    this.terminal = terminal;
    const fit = new FitAddon(); terminal.loadAddon(fit);
    terminal.loadAddon(new WebLinksAddon());
    terminal.open(this.renderRoot.querySelector('#terminal') as HTMLElement);
    const resize = (): void => { fit.fit(); this.send({ cols: terminal.cols, rows: terminal.rows }); };
    terminal.onData(input => this.send({ input }));
    this.observer = new ResizeObserver(resize); this.observer.observe(this);
    if (this.agent && this.operation) this.connect(resize);
  }
  private send(value: unknown): void { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(value)); }
  private connect(resize: () => void): void {
    const url = new URL(apiPath(`/api/ai/library/${this.agent}/terminal`), location.href); url.searchParams.set('operation',this.operation); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url); this.socket = socket; socket.binaryType = 'arraybuffer';
    socket.onopen = () => { this.connected = true; if (this.terminal) this.terminal.options.disableStdin = false; this.terminal?.reset(); resize(); this.terminal?.focus(); };
    socket.onmessage = event => { if (event.data instanceof ArrayBuffer) this.terminal?.write(new Uint8Array(event.data)); };
    socket.onclose = () => { this.connected = false; if (this.terminal) this.terminal.options.disableStdin = true; if (this.isConnected) this.reconnect = window.setTimeout(() => this.connect(resize), 2000); };
  }
  override disconnectedCallback(): void { window.clearTimeout(this.reconnect); this.observer?.disconnect(); if (this.socket) this.socket.onclose = null; this.socket?.close(); this.terminal?.dispose(); super.disconnectedCallback(); }
  override render() { return html`<div id="terminal" role="region" aria-label="Official agent setup terminal" aria-busy=${this.connected ? 'false' : 'true'}></div>${!this.connected ? html`<span class="connection" role="status">Connecting…</span>` : nothing}`; }
}

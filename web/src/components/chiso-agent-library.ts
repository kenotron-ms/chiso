import './chiso-unified-providers.js';
import policySource from '../../../sdk-chat/unified-policy.json?raw';
import { isUnifiedLoopbackOrigin } from '../../../sdk-chat/unified-loopback.mjs';
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { apiPath } from '../lib/base-path.js';
import { readRuntime, runtimeRecovery, type RuntimeStatus } from '../lib/runtime-recovery.js';
import { icon } from '../lib/icons.js';
import { ChevronDown, RefreshCw, Sparkles, Star, Wrench, X } from 'lucide';
import { agentLibrary, type AgentFavorite, type AgentRecovery, type LibraryAgent } from '../lib/agent-library-store.js';
import { DEFAULT_RESOLVED_CONFIG, newChatDefaultHarness, parseResolvedConfig, type AIHarnessDefault, type ResolvedConfig } from '../lib/config.js';
import { store } from '../state.js';
import { completeAgentOnboarding } from '../lib/agent-onboarding.js';
import { readChatChoices } from '../lib/chat-choice-reads.js';
import type { ChisoUISelect } from '../ui/select.js';
import type { ChisoUIRangeField } from '../ui/range-field.js';
import '../ui/select.js';
import '../ui/range-field.js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { TerminalActionsAddon } from '../lib/terminal-actions.js';
import xtermCSS from '@xterm/xterm/css/xterm.css?inline';
import '../ui/dialog.js';
import '../ui/menu.js';
import { popupPresence } from '../lib/popup-presence.js';
import '../ui/button.js';
import '../ui/switch.js';
import '../ui/feedback.js';
import '../ui/text-field.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import crush from '../assets/agent-library/icons/crush.png?url';
import codex from '../assets/agent-library/icons/codex.png?url';
import claude from '../assets/agent-library/icons/claude.png?url';
import antigravity from '../assets/agent-library/icons/antigravity.png?url';
import copilot from '../assets/agent-library/icons/copilot.svg?url';
import opencode from '../assets/agent-library/icons/opencode.svg?url';
import pi from '../assets/agent-library/icons/pi.svg?url';
import deepseek from '../assets/agent-library/icons/deepseek.png?url';
import amplifier from '../assets/agent-library/icons/amplifier.png?url';

const unifiedPolicy=JSON.parse(policySource) as {loopbackHosts:string[]};

export type { LibraryAgent } from '../lib/agent-library-store.js';
interface AgentModel { id:string; label:string; efforts?:string[]; defaultEffort?:string; unlisted?:boolean }
interface AgentCatalog { models:AgentModel[]; provider?:string; providers?:string[]; model?:string; defaultModel?:string }
export const AGENT_LIBRARY_NAMES: Record<string,string> = {crush:'Crush',codex:'Codex',claude:'Claude Code',antigravity:'Antigravity',copilot:'GitHub Copilot',opencode:'OpenCode',pi:'Pi',deepseek:'DeepSeek Harness','amplifier-unified':'Amplifier'};
const marks: Record<string, string> = { crush, codex, claude, antigravity, copilot, opencode, pi, deepseek, 'amplifier-unified': amplifier };
const tileColors: Record<string,string> = Object.fromEntries(Object.keys(AGENT_LIBRARY_NAMES).map(id=>[id,`var(--ui-agent-tile-${id})`]));
const contexts: Record<string, string> = { codex: 'ChatGPT', claude: 'Claude', antigravity: 'Google' };
function description(a: LibraryAgent): string {
  const parts = [a.name, a.installation === 'absent' ? 'Not installed' : a.installation === 'present' ? 'Installed' : 'Installation unknown'];
  if (a.installation === 'present') parts.push(a.enabled ? 'Enabled' : 'Disabled');
  if (a.operation && !a.operation.authConfirmed && ['running', 'uncertain'].includes(a.operation.state)) parts.push(a.operation.state==='uncertain'?'Setup needs checking':a.operation.kind === 'auth' ? 'Official sign-in' : a.operation.kind === 'update' ? 'Updating' : a.operation.kind==='reinstall'?'Reinstalling':'Installing');
  if (a.runtime === 'running' || a.runtime === 'starting') parts.push(a.runtime);
  if (a.error) parts.push('Needs attention');
  if (a.uncertainty) parts.push('Check status');
  if (a.id === 'deepseek') parts.push('DeepSeek vendor icon');
  return parts.join('. ');
}

@customElement('chiso-agent-library')
export class ChisoAgentLibrary extends LitElement {
  @property({attribute:false}) config:ResolvedConfig = DEFAULT_RESOLVED_CONFIG;
  @property({type:Boolean}) onboarding = false;
  @state() private onboardingSaving = false;
  @state() private onboardingError = '';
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
  @state() private preferenceSaveUncertain=false;
  @state() private draft:AIHarnessDefault = {provider:'',model:'',effort:''};
  @state() private runtimeMenu=false;
  @state() private restartAgent='';
  @state() private restartStatus?:RuntimeStatus;
  @state() private restartChecking=false;
  @state() private recovery=runtimeRecovery.state;
  @state() private restartImpactError='';
  private restartRequest=0;
  private unsubscribeRecovery?:()=>void;
  private readonly runtimeOutside=(event:PointerEvent):void=>{
    if(!this.runtimeMenu)return;
    const path=event.composedPath();
    if(path.includes(this.renderRoot.querySelector('chiso-ui-menu')!)||path.includes(this.renderRoot.querySelector('.runtime-menu-trigger')!))return;
    this.closeRuntimeMenu();
  };
  private get restarting():boolean {return this.recovery.pending;}
  private get restartUncertain():boolean {return this.recovery.uncertain;}
  private get restartResult():string {return this.recovery.result;}
  private get restartError():string {return this.restartImpactError||this.recovery.error;}
  private readonly recoveryChanged=():void=>{
    const previous=this.recovery;this.recovery=runtimeRecovery.state;
    if(this.recovery.result)this.restartAgent='';
    if(previous.pending&&!this.recovery.pending&&this.recovery.result){
      const a=this.agents.find(a=>a.id===this.recovery.target);
      if(a)void this.action(a,'refresh');
      void this.ensureModels(true);
    }
  };
  private readonly providersChanged=():void=>{
    const selected=this.agents.find(a=>a.id===this.selected);
    if(selected)void this.action(selected,'refresh');
    void this.ensureModels(true);
  };
  private unsubscribe?:()=>void;
  private modelRequest = 0;
  private modelsController?:AbortController;
  private modelKey = '';
  private preferenceSignature = '';
  private pendingPreference?:{id:string;value:AIHarnessDefault};
  @state() private antigravityAuth?:{mode:string;apiKeyDetected:boolean;apiKeySaved:boolean};
  @state() private antigravityKey='';
  @state() private antigravityBusy=false;
  @state() private antigravityError='';
  private antigravityRequest=0;
  private get antigravityNeedsKey():boolean {return this.antigravityAuth?.mode==='api-key'&&!this.antigravityAuth.apiKeyDetected;}
  @state() private connectionError='';
  @state() private outputOperation='';
  @state() private activeSetupOperation='';
  @state() private showConnection=false;
  @state() private connectionMode='existing';
  @state() private connectionURL='';
  @state() private connectionToken='';
  @state() private connectionHasToken=false;
  private connectionSavedURL='';
  private connectionSavedMode='';
  private connectionSavedTools=true;
  @state() private connectionBusy=false;
  @state() private connectionSessionMcp=true;
  @state() private connectionSaveError='';
  private actionStatuses=new Map<string,number>();
  private actionKinds=new Map<string,string>();
  private readonly libraryChanged=():void=>{
    const terminalHadFocus=!!this.renderRoot.querySelector('chiso-agent-terminal')?.matches(':focus-within');
    if(agentLibrary.ready)this.agents=agentLibrary.agents;
    this.favorite=agentLibrary.favorite;
    this.connectionError=agentLibrary.connectionError;
    if(this.favorite?.state==='complete'&&this.favoriteConfigID!==this.favorite.id){this.favoriteConfigID=this.favorite.id;void this.loadFavoriteConfig();}
    if(terminalHadFocus)void this.updateComplete.then(async()=>{
      if(this.renderRoot.querySelector('chiso-agent-terminal'))return;
      const control=this.renderRoot.querySelector<LitElement>('.row chiso-ui-switch, .row chiso-ui-button:not([disabled])');
      if(control)await control.updateComplete;
      control?.shadowRoot?.querySelector<HTMLElement>('button:not(:disabled),input:not(:disabled)')?.focus({preventScroll:true});
    });
    if(!this.connectionError)void this.ensureModels();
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
    .preferences { position:relative; display:grid; gap:var(--ui-space-6); margin-top:var(--ui-space-8); padding-top:var(--ui-space-7); border-top:var(--ui-divider-thickness) solid var(--ui-border); }
    .models-progress { position:absolute; top:var(--ui-space-7); right:0; color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .thinking-control { min-height:var(--ui-agent-thinking-height); }
    .preferences chiso-ui-range-field { padding:0; }
    .thinking-heading { display:flex; align-items:center; gap:var(--ui-space-3); color:var(--ui-text); }
    .thinking-heading svg { color:var(--ui-agent-magic-start); }
    .preference-status { margin:0; color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .recovery { margin-top:var(--ui-space-7); }
    .recovery-title { display:flex; align-items:center; gap:var(--ui-space-3); margin:0; font-size:var(--ui-text-md); color:var(--ui-text); }
    .recovery-title svg { flex:none; color:var(--ui-warning); }
    .recovery p { margin:var(--ui-space-3) 0 0; }
    .recovery .diagnostic { color:var(--ui-text-muted); font-size:var(--ui-text-sm); overflow-wrap:anywhere; }
    .recovery-actions { display:flex; flex-wrap:wrap; gap:var(--ui-space-4); }
    .runtime-chats { overflow-wrap:anywhere; max-height:20dvh; overflow:auto; padding-left:var(--ui-space-7); }
    .connection-form { display:grid; gap:var(--ui-space-5); margin-top:var(--ui-space-7); padding:var(--ui-space-6); border:var(--ui-divider-thickness) solid var(--ui-border); border-radius:var(--ui-radius-lg); }
    .connection-form h4 { margin:0; }
    .output-heading { display:flex; justify-content:space-between; align-items:center; margin-top:var(--ui-space-7); color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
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
    .details { padding:var(--ui-space-8); overflow:auto; max-height:78dvh; box-sizing:border-box; }
    header { display:flex; gap:var(--ui-space-6); align-items:center; padding-bottom:var(--ui-space-8); border-bottom:var(--ui-divider-thickness) solid var(--ui-border); }
    header img { background:var(--ui-agent-mark-surface); color-scheme:light; width:var(--ui-agent-header-mark-size); height:var(--ui-agent-header-mark-size); border-radius:var(--ui-radius-xl); object-fit:contain; }
    header img.native-size { object-fit:scale-down; }
    h3 { margin:0; font-size:var(--ui-text-3xl); letter-spacing:-.025em; }
    .context { color:var(--ui-text-muted); font-size:var(--ui-text-sm); margin-top:var(--ui-space-2); }
    header .icon-button { margin-left:auto; align-self:flex-start; }
    .row { display:flex; align-items:center; gap:var(--ui-space-6); min-height:var(--ui-agent-row-size); padding-top:var(--ui-space-7); }
    .refresh-actions { display:flex; margin-left:auto; flex:none; }
    .runtime-scope { display:flex; flex-wrap:wrap; gap:var(--ui-space-3); padding:0; list-style:none; color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .runtime-scope li { padding:var(--ui-space-2) var(--ui-space-3); border:var(--ui-divider-thickness) solid var(--ui-border); border-radius:var(--ui-radius-sm); }
    .installed { font-size:var(--ui-text-lg); }
    .versions { margin:var(--ui-space-4) 0 0; color:var(--ui-text-muted); font-size:var(--ui-text-sm); line-height:1.5; }
    .error { color:var(--ui-danger); font-size:var(--ui-text-md); line-height:1.5; }
    .uncertain { color:var(--ui-text-muted); font-size:var(--ui-text-md); }
    .spinner { display:inline-block; width:1em; height:1em; border:var(--ui-space-1) solid var(--ui-border); border-top-color:var(--ui-text); border-radius:var(--ui-radius-pill); animation:spin .8s linear infinite; }
    @keyframes spin { to { transform:rotate(360deg); } }
    @keyframes installation { from { filter:grayscale(1); } to { filter:grayscale(0); } }
    @keyframes connecting { from { opacity:.3; } to { opacity:1; } }
    @media (prefers-reduced-motion:reduce) { .spinner,.installing::before,.installing img,.dot.starting { animation:none; } }
    @media (max-width:500px) { .row { flex-wrap:wrap; gap:var(--ui-space-4); } .row chiso-ui-switch { flex:none; } .grid { gap:var(--ui-space-8) var(--ui-space-5); padding-top:var(--ui-space-8); } .tile { width:var(--ui-agent-icon-size-phone); height:var(--ui-agent-icon-size-phone); border-radius:var(--ui-radius-2xl); } .tile img { width:var(--ui-agent-mark-size-phone); height:var(--ui-agent-mark-size-phone); } .name { font-size:var(--ui-text-sm); } .details { padding:var(--ui-space-7); } }
  `;
  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('chiso-providers-changed',this.providersChanged);
    document.addEventListener('pointerdown',this.runtimeOutside);
    this.unsubscribeRecovery=runtimeRecovery.subscribe(this.recoveryChanged);
    this.recovery=runtimeRecovery.state;
    if(this.recovery.pending||this.recovery.uncertain)this.selected=this.recovery.target;
    this.unsubscribe=agentLibrary.subscribe(this.libraryChanged);
    this.libraryChanged();
  }
  override disconnectedCallback(): void {
    document.removeEventListener('pointerdown',this.runtimeOutside);
    this.antigravityKey='';this.antigravityRequest++;
    this.modelRequest++;
    this.modelsController?.abort();
    this.unsubscribe?.();
    this.unsubscribeRecovery?.();
    super.disconnectedCallback();
    window.removeEventListener('chiso-providers-changed',this.providersChanged);
  }
  private async load(): Promise<void> {
    await agentLibrary.refresh();
    this.libraryChanged();
  }
  protected override updated(changed:PropertyValues<this>):void {
    if(changed.has('config')&&this.selected&&!this.configSaving&&!this.preferenceError){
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
      this.actionStatuses.set(a.id,response.status);this.actionKinds.set(a.id,'favorite');
      if(!response.ok)throw Error((await response.text()).trim());
      agentLibrary.adopt(await response.json());
      this.libraryChanged();
    }catch(error){this.actionErrors=new Map([...this.actionErrors,[a.id,error instanceof Error?error.message:'Could not request the default agent']]);this.openAgent(a,false);}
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
    if(this.restarting||this.restartUncertain)return;
    const a=this.agents.find(a=>a.id===this.selected);
    if(a?.id==='antigravity'&&(!this.antigravityAuth||this.antigravityNeedsKey))return;
    if(!a||a.installation!=='present'||!a.enabled||a.operation&&!a.operation.authConfirmed&&['running','uncertain'].includes(a.operation.state)){
      if(this.modelsLoading){this.modelRequest++;this.modelsController?.abort();this.modelsLoading=false;}
      return;
    }
    const key=JSON.stringify([a.id,a.revision,this.draft.provider,this.draft.model]);
    if(!force&&(key===this.modelKey||this.modelsLoading))return;
    this.modelKey=key;
    const request=++this.modelRequest,id=a.id;
    this.modelsController?.abort();
    const controller=this.modelsController=new AbortController();
    this.modelsLoading=true;this.modelsError='';
    const params=new URLSearchParams({harness:id,provider:this.draft.provider,model:this.draft.model});
    try{
      const response=await readChatChoices(apiPath('/api/sdk-chat-catalog?'+params),controller.signal);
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
    this.pendingPreference={id,value:{...draft,provider}};
    this.configSaving=true;this.preferenceError='';this.preferenceSaveUncertain=false;
    const before=store.config;
    try{
      const response=await fetch(apiPath('/api/config'),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({ai:{harness_defaults:{[id]:{...draft,provider}}}})});
      if(!response.ok)throw Error((await response.text()).trim());
      const persisted=parseResolvedConfig(await response.json());
      const saved=persisted.ai.harnessDefaults[id];
      if(this.selected===id){this.draft={...(saved||{provider:'',model:'',effort:''})};this.preferenceSignature=JSON.stringify(this.draft);this.pendingPreference=undefined;}
      this.acceptConfig({...this.config,ai:{...this.config.ai,harnessDefaults:{...this.config.ai.harnessDefaults,[id]:saved||{provider:'',model:'',effort:''}}}},before);
    }catch(error){
      const confirmed=await this.checkPreferenceSave(id,{...draft,provider});
      if(this.selected===id&&confirmed!==true){this.preferenceError=error instanceof Error?error.message:'Could not confirm preferences';this.preferenceSaveUncertain=confirmed===undefined;}
    }
    finally{this.configSaving=false;}
  }
  private async checkPreferenceSave(id=this.selected,target:AIHarnessDefault=this.pendingPreference?.id===id?this.pendingPreference.value:this.draft):Promise<boolean|undefined> {
    const before=store.config;
    try{
      const response=await fetch(apiPath('/api/config'),{cache:'no-store'});
      if(!response.ok)return undefined;
      const persisted=parseResolvedConfig(await response.json());
      const actual=persisted.ai.harnessDefaults[id]||{provider:'',model:'',effort:''};
      const matches=actual.provider===target.provider&&actual.model===target.model&&actual.effort===target.effort;
      if(matches&&this.selected===id){this.draft={...actual};this.preferenceSignature=JSON.stringify(actual);this.preferenceError='';this.preferenceSaveUncertain=false;this.pendingPreference=undefined;}
      this.acceptConfig(persisted,before);
      return matches;
    }catch{return undefined;}
  }
  private renderPreferences(a:LibraryAgent) {
    if(a.id==='antigravity'&&this.antigravityNeedsKey)return nothing;
    const model=this.models?.models.find(m=>m.id===(this.draft.model||this.models?.defaultModel||this.models?.model));
    const efforts=model?.efforts||[];
    const unavailable=!!this.models&&!!this.draft.model&&!model;
    const labels=['Auto',...efforts.map(e=>({low:'Low',medium:'Medium',high:'High',xhigh:'Very high',max:'Maximum',ultra:'Ultra'})[e]||e)];
    return html`<section class="preferences" aria-label=${`${a.name} defaults`} aria-busy=${this.modelsLoading?'true':'false'}>
      ${a.id==='amplifier-unified'&&this.models?.providers?.length?html`<chiso-ui-select label="Provider" .value=${this.models.provider||this.draft.provider} ?disabled=${this.configSaving} .options=${this.models.providers.map(value=>({value,label:value}))} @change=${(e:Event)=>{this.draft={provider:(e.target as ChisoUISelect).value,model:'',effort:''};void this.ensureModels(true);}}></chiso-ui-select>`:nothing}
      <chiso-ui-select label="Default model" .value=${this.draft.model} ?disabled=${this.configSaving||this.modelsLoading||!this.models?.models.length}
        .options=${[{value:'',label:this.models?.defaultModel||this.models?.model?`Harness default (${this.models.defaultModel||this.models.model})`:'Harness default'},...(this.models?.models||[]).map(m=>({value:m.id,label:m.label||m.id})),...(this.draft.model&&!this.models?.models.some(m=>m.id===this.draft.model)?[{value:this.draft.model,label:`${this.draft.model} (unavailable)`}]:[])]}
        @change=${async(e:Event)=>{this.draft={...this.draft,model:(e.target as ChisoUISelect).value,effort:''};if(['antigravity','opencode'].includes(a.id))await this.ensureModels(true);await this.savePreferences();}}></chiso-ui-select>
      ${this.modelsLoading?html`<span class="models-progress" role="status">Loading models…</span>`:nothing}
      <div class="thinking-control">${efforts.length?html`<chiso-ui-range-field appearance="magic" label="Thinking" accessible-label="Thinking" .min=${0} .max=${efforts.length} .value=${this.draft.effort?efforts.indexOf(this.draft.effort)+1:0} .valueLabels=${labels} ?disabled=${this.configSaving||this.modelsLoading}
        @input=${(e:Event)=>{const level=(e.target as ChisoUIRangeField).value;this.draft={...this.draft,model:level?(this.draft.model||model?.id||''):this.draft.model,effort:level?efforts[level-1]:''};}}
        @change=${()=>void this.savePreferences()}><span slot="label" class="thinking-heading">${icon(Sparkles,{size:16})}Thinking</span></chiso-ui-range-field>`:model&&!unavailable?html`<p class="preference-status">Automatic thinking</p>`:nothing}</div>
    </section>`;
  }
  private async openRestart(a:LibraryAgent):Promise<void> {
    if(this.restarting||this.restartUncertain)return;
    const request=++this.restartRequest;
    this.restartAgent=a.id;this.restartStatus=undefined;this.restartChecking=true;this.restartImpactError='';runtimeRecovery.clearSettled();
    try{const status=await readRuntime(a.id);if(request===this.restartRequest)this.restartStatus=status;}
    catch(error){if(request===this.restartRequest)this.restartImpactError=error instanceof Error?error.message:'Runtime status is unavailable';}
    finally{if(request===this.restartRequest)this.restartChecking=false;}
  }
  private cancelRestart():void {if(this.restarting)return;this.restartRequest++;this.restartAgent='';this.restartChecking=false;}
  private async forceRestart():Promise<void> {
    const id=this.restartAgent;
    if(!id||!this.restartStatus||this.restarting||this.restartUncertain||this.restartChecking)return;
    this.modelRequest++;this.modelsController?.abort();this.modelsLoading=false;
    this.restartImpactError='';
    const recovered=await runtimeRecovery.restart(id,this.restartStatus);
    if(!recovered&&!runtimeRecovery.state.uncertain)this.restartStatus=undefined;
  }
  private async reconcileRestart():Promise<void> {
    this.restartImpactError='';
    const recovered=await runtimeRecovery.check();
    if(!recovered&&!runtimeRecovery.state.uncertain)this.restartStatus=undefined;
  }
  private closeRuntimeMenu(restoreFocus=false):void {
    this.runtimeMenu=false;
    if(restoreFocus)this.renderRoot.querySelector<HTMLElement>('.runtime-menu-trigger')?.focus();
  }
  private renderRefresh(a:LibraryAgent,busy:boolean) {
    return html`<div class="refresh-actions" role="group" aria-label="Runtime actions">
      <chiso-ui-button class="icon-button refresh" variant="quiet" icon-only accessible-label=${`Refresh ${a.name} status`} tooltip="Refresh status" ?disabled=${busy} @click=${() => void this.action(a, 'refresh')}>${icon(RefreshCw, { size: 18 })}</chiso-ui-button>
      ${!['amplifier-unified','crush'].includes(a.id)?html`<chiso-ui-button class="runtime-menu-trigger" variant="quiet" ?disabled=${this.onboardingSaving} icon-only accessible-label="Runtime actions" tooltip="Runtime actions" haspopup="menu" .expanded=${this.runtimeMenu} @click=${()=>{this.runtimeMenu=!this.runtimeMenu;}} @keydown=${(event:KeyboardEvent)=>{if(event.key==='ArrowDown'){event.preventDefault();this.runtimeMenu=true;}}}>${icon(ChevronDown,{size:16})}</chiso-ui-button>
      ${popupPresence(this.runtimeMenu?html`<chiso-ui-menu label="Runtime actions" .reference=${this.renderRoot.querySelector('.runtime-menu-trigger')} @menu-dismiss=${(event:CustomEvent<{restoreFocus:boolean}>)=>{event.stopPropagation();this.closeRuntimeMenu(event.detail.restoreFocus);}}>
        <chiso-ui-menu-item ?disabled=${busy} @click=${()=>{this.closeRuntimeMenu(true);void this.action(a,'refresh');}}>Refresh status</chiso-ui-menu-item>
        <chiso-ui-menu-item class="force-restart" tone="danger" ?disabled=${this.onboardingSaving||this.restarting||this.restartUncertain} @click=${()=>{this.closeRuntimeMenu();void this.openRestart(a);}}>Force restart…</chiso-ui-menu-item>
      </chiso-ui-menu>`:nothing)}`:nothing}
    </div>`;
  }
  private renderRuntime(a:LibraryAgent) {
    if(a.id==='amplifier-unified')return html`<p class="versions">Externally managed host</p>`;
    return html`${this.restarting&&!this.restartAgent?html`<p role="status">Restarting shared runtime…</p>`:nothing}
      ${this.restartResult?html`<chiso-ui-feedback kind="success" local role="status">${this.restartResult}</chiso-ui-feedback>`:nothing}
      ${this.restartUncertain&&!this.restartAgent?html`<chiso-ui-button ?disabled=${this.restarting} @click=${()=>void this.reconcileRestart()}>Check runtime status</chiso-ui-button>`:nothing}
      ${this.restartError&&!this.restartAgent?html`<chiso-ui-feedback kind="warning" local>${this.restartError}</chiso-ui-feedback>`:nothing}`;
  }
  private renderRestartConfirmation() {
    if(!this.restartAgent)return nothing;
    const status=this.restartStatus;
    return html`<chiso-ui-dialog open size="compact" label="Restart shared runtime?" .dismissable=${!this.restarting} @dismiss=${(event:Event)=>{event.stopPropagation();this.cancelRestart();}}>
      <div class="details"><h3>Restart shared runtime?</h3>
        <ul class="runtime-scope" aria-label="Shared runtime on this computer">${Object.entries(AGENT_LIBRARY_NAMES).map(([id,name])=>html`<li>${id==='amplifier-unified'?'Amplifier connection':name}</li>`)}</ul>
        <p class="preference-status">This computer · All shared agents</p>
        <p role="status">${this.restartChecking?'Checking impact…':status?`${status.activeChatsExact?'Interrupts':'At least'} ${status.activeChats} active chat${status.activeChats===1?'':'s'}`:this.restartError||'Impact unavailable'}</p>
        <p class="preference-status">Launched commands may continue</p>
        ${status?.activeChatIds?.length?html`<ul class="runtime-chats" aria-label="Known affected chats">${status.activeChatIds.map(id=>html`<li><chiso-ui-button variant="quiet" size="small" @click=${()=>{this.cancelRestart();this.closeAgent();this.dispatchEvent(new CustomEvent('chat-open',{detail:{sessionId:id},bubbles:true,composed:true}));}}>Chat ${id.slice(0,8)}</chiso-ui-button></li>`)}</ul>`:nothing}
        ${this.restartError&&(status||this.restartUncertain)?html`<chiso-ui-feedback kind="warning" local role="alert">${this.restartError}</chiso-ui-feedback>`:nothing}
        <div class="recovery-actions">
          <chiso-ui-button variant="quiet" ?disabled=${this.restarting} @click=${()=>this.cancelRestart()}>Cancel</chiso-ui-button>
          ${!this.restartStatus&&!this.restartChecking?html`<chiso-ui-button class="retry-runtime-impact" variant="primary" @click=${()=>{const a=this.agents.find(a=>a.id===this.restartAgent);if(a)void this.openRestart(a);}}>Check runtime impact</chiso-ui-button>`:nothing}
          ${this.restartUncertain&&!this.restarting?html`<chiso-ui-button variant="primary" ?disabled=${this.restarting} @click=${()=>void this.reconcileRestart()}>Check runtime status</chiso-ui-button>`:html`<chiso-ui-button class="confirm-force-restart" variant="danger" ?disabled=${this.restarting||this.restartChecking||!this.restartStatus} @click=${()=>void this.forceRestart()}>${this.restarting?'Restarting…':'Restart'}</chiso-ui-button>`}
        </div>
      </div>
    </chiso-ui-dialog>`;
  }
  private async action(a: LibraryAgent, action: string, options:{signal?:AbortSignal;selectedOnly?:boolean}={}): Promise<boolean> {
    if (this.busy.has(a.id)||(action==='repair-runtime'&&(this.restarting||this.restartUncertain))) return false;
    this.busy = new Set([...this.busy, a.id]);
    this.outputOperation='';
    this.actionStatuses.delete(a.id);this.actionKinds.set(a.id,action);
    try {
      const path=action==='repair-runtime'?`/api/ai/agents/${a.id}/runtime/restart`:`/api/ai/library/${a.id}/${action}`;
      let response = await fetch(apiPath(path), { method: 'POST', signal:options.signal, headers: { 'X-Chiso-Connection-Request': '1','X-Chiso-Operation':a.operation?.id||'',...(a.id==='codex'&&action==='update'?{'X-Chiso-Update-Target':a.updateTarget||''}:{}) } });
      this.actionStatuses.set(a.id,response.status);
      if (!response.ok) throw new Error((await response.text()).trim() || 'Agent operation failed');
      if(action==='repair-runtime')response=await fetch(apiPath(`/api/ai/library/${a.id}/refresh`),{method:'POST',headers:{'X-Chiso-Connection-Request':'1'}});
      if(!response.ok)throw Error((await response.text()).trim()||'Agent status could not be refreshed');
      agentLibrary.adopt(await response.json());
      const errors = new Map(this.actionErrors); errors.delete(a.id); this.actionErrors = errors;
      this.modelKey='';this.modelsError='';
      if(!options.selectedOnly)await this.load();
      return true;
    } catch (error) { this.actionErrors = new Map([...this.actionErrors, [a.id, error instanceof Error ? error.message : 'Agent operation failed']]); return false; }
    finally { this.busy = new Set([...this.busy].filter(id => id !== a.id)); }
  }
  private openAgent(a: LibraryAgent,refresh=true): void {
    if(this.onboardingSaving)return;
    this.onboardingError='';
    this.outputOperation='';this.activeSetupOperation='';this.showConnection=false;this.connectionToken='';this.connectionSaveError='';this.pendingPreference=undefined;
    this.modelRequest++;this.modelsController?.abort();this.modelKey='';this.models=undefined;this.modelsLoading=false;this.modelsError='';this.preferenceError='';this.preferenceSaveUncertain=false;
    this.antigravityKey='';this.antigravityAuth=undefined;this.antigravityError='';
    this.selected = a.id;
    if(a.id==='antigravity')void this.readAntigravityAuth();
    this.draft={...(this.config.ai.harnessDefaults[a.id]||{provider:'',model:'',effort:''})};
    this.preferenceSignature=JSON.stringify(this.draft);
    if (refresh&&a.id!=='antigravity'&&(!a.operation || (!['running','uncertain'].includes(a.operation.state) || a.operation.authConfirmed))) void this.action(a, 'refresh');
    void this.ensureModels();
  }
  private async reconnectLibrary():Promise<void> {
    await agentLibrary.refresh();this.libraryChanged();
    if(agentLibrary.connectionAuthRequired)location.reload();
  }
  private async recoveryAction(a:LibraryAgent,kind:string):Promise<void> {
    if(kind==='reconnect-app'){await this.reconnectLibrary();return;}
    if(kind==='favorite'){await this.setDefault(a);return;}
    if(kind==='output'){this.outputOperation=this.outputOperation?'':a.operation?.id||'';return;}
    if(kind==='resume-setup'){this.activeSetupOperation=a.operation?.id||'';return;}
    if(['setup','enable'].includes(kind)&&a.enabled&&a.operation?.authConfirmed&&['running','uncertain'].includes(a.operation.state)){
      this.activeSetupOperation=a.operation.id;return;
    }
    if(kind==='view-active-work'){
      const response=await fetch(apiPath('/api/sdk-chats'),{cache:'no-store'});
      if(response.ok){
        const chats=await response.json() as {id:string;harness:string;state:string}[];
        const active=chats.filter(c=>['starting','working'].includes(c.state));
        const chat=active.find(c=>c.harness===a.id)||active[0];
        if(chat){this.closeAgent();this.dispatchEvent(new CustomEvent('close',{bubbles:true,composed:true}));this.dispatchEvent(new CustomEvent('chat-open',{detail:{sessionId:chat.id},bubbles:true,composed:true}));return;}
      }
      await this.action(a,'refresh');return;
    }
    if(kind==='reconnect'){
      await this.action(a,'refresh');
      (this.renderRoot.querySelector('chiso-agent-terminal') as ChisoAgentTerminal|null)?.reconnectNow();return;
    }
    if(kind==='choose-model'){this.renderRoot.querySelector<ChisoUISelect>('.preferences chiso-ui-select[label="Default model"]')?.focus();return;}
    if(kind==='choose-provider'){this.renderRoot.querySelector<ChisoUISelect>('.preferences chiso-ui-select[label="Provider"]')?.focus();return;}
    if(kind==='save-preferences'){await this.savePreferences();return;}
    if(kind==='check-preferences'){
      this.configSaving=true;
      try{const confirmed=await this.checkPreferenceSave();if(confirmed===false)this.preferenceSaveUncertain=false;}finally{this.configSaving=false;}
      return;
    }
    if(kind==='connection'){await this.openConnection(a);return;}
    if(kind==='retry-models') {if(await this.action(a,'refresh'))await this.ensureModels(true);return;}
    await this.action(a,kind);
  }
  private recoveryPanel(a:LibraryAgent,recovery:AgentRecovery,diagnostic='') {
    const unavailable=this.busy.has(a.id)||this.configSaving||this.connectionBusy||this.modelsLoading;
    return html`<chiso-ui-feedback class="recovery" kind="warning" appearance="panel" local>
      <h4 class="recovery-title">${icon(Wrench,{size:17})}${recovery.title}</h4>
      ${a.id==='amplifier-unified'&&diagnostic?html`<p class="diagnostic">${diagnostic}</p>`:nothing}
      <div slot="action" class="recovery-actions">${recovery.actions.map((item,index)=>html`<chiso-ui-button size="small" variant=${index===0?'primary':'quiet'} ?disabled=${unavailable||(item.kind==='repair-runtime'&&(this.restarting||this.restartUncertain))} @click=${()=>void this.recoveryAction(a,item.kind)}>${item.label}</chiso-ui-button>`)}</div>
    </chiso-ui-feedback>`;
  }
  private renderRecovery(a:LibraryAgent) {
    if(a.id==='antigravity'&&this.antigravityNeedsKey)return nothing;
    if(this.connectionError)return this.recoveryPanel(a,{code:'offline',title:'Reconnect to your agents',message:this.connectionError,actions:[{kind:'reconnect-app',label:'Reconnect'}]});
    const pending=a.operation&&!a.operation.authConfirmed&&['running','uncertain'].includes(a.operation.state);
    const failed=this.actionErrors.get(a.id);
    if(failed&&!pending&&a.recovery?.code!=='unconfirmed'){
      const protectedWork=this.actionStatuses.get(a.id)===409&&['reinstall','update','repair-runtime'].includes(this.actionKinds.get(a.id)||'');
      const hasNative=a.operation?.authConfirmed&&['running','uncertain'].includes(a.operation.state);
      const actions=protectedWork?[{kind:hasNative?'resume-setup':'view-active-work',label:hasNative?'Open active setup':'View active chats'},{kind:'refresh',label:'Check status'}]:[{kind:'refresh',label:'Check status'}];
      return this.recoveryPanel(a,{code:'action-failed',title:protectedWork?'This agent is in use':'Check the action status',message:protectedWork?'Finish the active work before retrying this action. Your running agents are kept.':'Chiso couldn’t confirm the outcome. Check the latest status before trying again. Your existing work is kept.',actions},protectedWork?'':failed);
    }
    if(this.models?.models.length&&this.draft.model&&!this.models.models.some(m=>m.id===this.draft.model))return this.recoveryPanel(a,{code:'model-unavailable',title:'Choose an available model',message:'The saved model is no longer offered by this agent. Choose a supported model to continue.',actions:[{kind:'choose-model',label:'Choose model'},{kind:'retry-models',label:'Retry models'}]});
    if(this.preferenceError)return this.recoveryPanel(a,this.preferenceSaveUncertain?{code:'save-unconfirmed',title:'Check whether preferences were saved',message:'Chiso couldn’t confirm this save. Check the latest settings before trying again.',actions:[{kind:'check-preferences',label:'Check status'}]}:{code:'save-failed',title:'Preferences weren’t saved',message:'Your previous settings are still in use. Try saving this selection again.',actions:[{kind:'save-preferences',label:'Try again'}]},this.preferenceError);
    if(a.recovery)return this.recoveryPanel(a,a.recovery,a.error||this.modelsError||a.operation?.error||this.favorite?.harness===a.id&&this.favorite.state==='failed'&&this.favorite.error||'');
    if(this.modelsError&&!pending)return this.recoveryPanel(a,{code:'models-failed',title:'Models couldn’t be loaded',message:'Try the connection again, or continue this agent’s setup.',actions:[{kind:'retry-models',label:'Retry models'},{kind:a.id==='amplifier-unified'?'connection':'setup',label:a.id==='amplifier-unified'?'Connection settings':'Finish setup'}]},this.modelsError);
    if(this.models&&!this.models.models.length&&!this.modelsLoading)return this.recoveryPanel(a,{code:'no-models',title:'No models are available yet',message:'Finish configuring the provider, then load its available models.',actions:[{kind:this.models.providers?.length?'choose-provider':a.id==='amplifier-unified'?'connection':'setup',label:this.models.providers?.length?'Choose provider':a.id==='amplifier-unified'?'Connection settings':'Finish setup'},{kind:'retry-models',label:'Retry models'}]});
    return nothing;
  }
  private closeAgent():void {if(this.onboardingSaving)return;this.antigravityKey='';this.antigravityRequest++;this.runtimeMenu=false;this.selected='';this.outputOperation='';this.activeSetupOperation='';this.showConnection=false;this.connectionToken='';this.modelRequest++;this.modelsController?.abort();this.modelsLoading=false;}
  private async openConnection(a:LibraryAgent):Promise<void> {
    this.connectionBusy=true;this.connectionSaveError='';this.showConnection=true;
    try{
      const response=await fetch(apiPath('/api/ai/unified/connection'),{cache:'no-store'});
      if(!response.ok)throw Error('The saved connection could not be read');
      const value=await response.json() as {mode:string;url:string;tokenConfigured:boolean;sessionMcp:boolean};
      this.connectionMode=value.mode==='local'&&a.recovery?.code==='connect-host'?'existing':value.mode;this.connectionURL=value.url;this.connectionHasToken=value.mode==='existing'&&value.tokenConfigured;this.connectionSavedURL=value.mode==='existing'?value.url:'';this.connectionToken='';this.connectionSessionMcp=value.sessionMcp;this.connectionSavedMode=value.mode;this.connectionSavedTools=value.sessionMcp;
    }catch(error){this.connectionSaveError=String(error instanceof Error?error.message:error);}
    finally{this.connectionBusy=false;}
  }
  private async saveConnection(a:LibraryAgent):Promise<void> {
    if(this.connectionBusy)return;this.connectionBusy=true;this.connectionSaveError='';
    let savedConnection=false;
    try{
      const response=await fetch(apiPath('/api/ai/unified/connection'),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:this.connectionMode,url:this.connectionURL,token:this.connectionToken,sessionMcp:this.connectionLocal()?this.connectionSessionMcp:false})});
      if(!response.ok)throw Error((await response.text()).trim()||'The connection could not be saved');
      const saved=await response.json() as {mode:string;url:string;sessionMcp:boolean};
      this.connectionMode=saved.mode;this.connectionURL=saved.url;
      this.connectionSavedURL=saved.mode==='existing'?saved.url:'';this.connectionSavedMode=saved.mode;
      this.connectionSessionMcp=saved.sessionMcp;this.connectionSavedTools=saved.sessionMcp;
      savedConnection=true;this.connectionToken='';
      const checked=await fetch(apiPath('/api/ai/unified/check'),{method:'POST'});
      if(!checked.ok)throw Error((await checked.text()).trim()||'The host could not be reached. Check its address and token.');
      this.connectionToken='';this.showConnection=false;
      await this.action(a,'refresh');
    }catch(error){const detail=error instanceof Error?error.message:String(error);this.connectionSaveError=savedConnection?`Connection saved; host check failed: ${detail}`:detail;}
    finally{this.connectionBusy=false;}
  }
  private resetToolsForConnectionHost():void {
    this.connectionSessionMcp=this.connectionMode===this.connectionSavedMode&&
      (this.connectionMode==='local'||this.connectionURL===this.connectionSavedURL)?this.connectionSavedTools:true;
  }
  private connectionLocal():boolean {
    if(this.connectionMode==='local')return true;
    return isUnifiedLoopbackOrigin(this.connectionURL,unifiedPolicy.loopbackHosts);
  }
  private renderConnection(a:LibraryAgent) {
    if(!this.showConnection||a.id!=='amplifier-unified')return nothing;
    return html`<section class="connection-form" aria-label="Amplifier connection settings"><h4>Connection settings</h4>
      <chiso-ui-select label="Amplifier host" .value=${this.connectionMode} .options=${[{value:'local',label:'This computer'},{value:'existing',label:'Existing host'}]} ?disabled=${this.connectionBusy} @change=${(e:Event)=>{this.connectionMode=(e.target as ChisoUISelect).value;this.resetToolsForConnectionHost();}}></chiso-ui-select>
      ${this.connectionMode==='existing'?html`<chiso-ui-text-field label="Host URL" type="url" .value=${this.connectionURL} ?disabled=${this.connectionBusy} @input=${(e:Event)=>{this.connectionURL=(e.target as ChisoUITextField).value;this.resetToolsForConnectionHost();}}></chiso-ui-text-field>
      <chiso-ui-text-field label="Control token" type="password" .value=${this.connectionToken} .placeholder=${this.connectionHasToken&&this.connectionURL===this.connectionSavedURL?'Leave blank to keep the saved token':'Enter the host’s control token'} ?disabled=${this.connectionBusy} @input=${(e:Event)=>{this.connectionToken=(e.target as ChisoUITextField).value;}}></chiso-ui-text-field>`:nothing}
      <chiso-ui-switch label="Chiso session tools" .checked=${this.connectionLocal()&&this.connectionSessionMcp} ?disabled=${this.connectionBusy||!this.connectionLocal()} @change=${(e:CustomEvent<{checked:boolean}>)=>{this.connectionSessionMcp=e.detail.checked;}}></chiso-ui-switch>
      ${this.connectionLocal()?nothing:html`<p class="preference-status">Local hosts only</p>`}
      ${this.connectionSaveError?html`<chiso-ui-feedback kind="error" local>${this.connectionSaveError}</chiso-ui-feedback>`:nothing}
      <div class="recovery-actions"><chiso-ui-button size="small" variant="primary" ?disabled=${this.connectionBusy} @click=${()=>void this.saveConnection(a)}>Save and check</chiso-ui-button>${this.connectionMode==='existing'&&this.connectionURL===this.connectionSavedURL&&this.connectionSavedURL?html`<chiso-ui-button size="small" variant="quiet" @click=${()=>window.open(this.connectionSavedURL,'_blank','noopener,noreferrer')}>Open host</chiso-ui-button>`:nothing}<chiso-ui-button size="small" variant="quiet" ?disabled=${this.connectionBusy} @click=${()=>{this.showConnection=false;this.connectionToken='';}}>Cancel</chiso-ui-button></div>
    </section>`;
  }
  private async readAntigravityAuth():Promise<void> {
    const request=++this.antigravityRequest;
    try {
      const response=await fetch(apiPath('/api/ai/antigravity/auth'),{cache:'no-store'});
      if(!response.ok)throw Error('Sign-in settings unavailable');
      const auth=await response.json();
      if(request===this.antigravityRequest&&this.selected==='antigravity') {
        this.antigravityAuth=auth;
        const agent=this.agents.find(a=>a.id==='antigravity');
        if(agent&&!this.antigravityNeedsKey)void this.action(agent,'refresh');
        void this.ensureModels();
      }
    }catch {if(request===this.antigravityRequest)this.antigravityError='Sign-in settings unavailable';}
  }
  private async saveAntigravityAuth(a:LibraryAgent,mode:string,removeKey=false):Promise<void> {
    if(this.antigravityBusy)return;
    this.antigravityBusy=true;this.antigravityError='';
    const request=++this.antigravityRequest;
    const apiKey=mode==='api-key'?this.antigravityKey.trim():'';
    this.antigravityKey='';
    try {
      const response=await fetch(apiPath('/api/ai/antigravity/auth'),{method:'PUT',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({mode,...(removeKey?{removeKey:true}:apiKey?{apiKey}:{})})});
      if(!response.ok)throw Error((await response.text()).trim()||'Couldn’t save sign-in method');
      const auth=await response.json();
      if(request!==this.antigravityRequest||this.selected!==a.id)return;
      this.antigravityAuth=auth;
      this.modelRequest++;this.modelsController?.abort();this.modelKey='';this.models=undefined;this.modelsError='';this.modelsLoading=false;
      // Discovery refreshes configuration; it does not validate model access.
      if(!this.antigravityNeedsKey){void this.action(a,'refresh');void this.ensureModels(true);}
    }catch(error){if(request===this.antigravityRequest)this.antigravityError=error instanceof Error?error.message:'Couldn’t save sign-in method';}
    finally {this.antigravityBusy=false;}
  }
  private renderAntigravityAuth(a:LibraryAgent) {
    if(a.id!=='antigravity')return nothing;
    const auth=this.antigravityAuth;
    const pending=!!a.operation&&['running','uncertain'].includes(a.operation.state);
    return html`<section class="connection-form" aria-label="Antigravity sign-in">
      ${auth?html`<chiso-ui-select label="Sign-in method" .value=${auth.mode} .options=${[{value:'google',label:'Google sign-in'},{value:'api-key',label:'Gemini API key'}]} ?disabled=${this.antigravityBusy} @change=${(e:Event)=>void this.saveAntigravityAuth(a,(e.target as ChisoUISelect).value)}></chiso-ui-select>
      ${auth.mode==='api-key'?html`<p class="preference-status">${auth.apiKeySaved?'API key saved':auth.apiKeyDetected?'Existing API key detected':'Enter a Gemini API key'}</p>
      <chiso-ui-text-field label="Gemini API key" type="password" autocomplete="off" .value=${this.antigravityKey} .placeholder=${auth.apiKeyDetected?'Enter a replacement key':'Enter API key'} ?disabled=${this.antigravityBusy} @input=${(e:Event)=>{this.antigravityKey=(e.target as ChisoUITextField).value;}}></chiso-ui-text-field>
      <div class="recovery-actions"><chiso-ui-button size="small" variant="primary" ?disabled=${this.antigravityBusy||!this.antigravityKey.trim()} @click=${()=>void this.saveAntigravityAuth(a,'api-key')}>Save</chiso-ui-button>
      ${auth.apiKeySaved?html`<chiso-ui-button size="small" variant="quiet" ?disabled=${this.antigravityBusy} @click=${()=>void this.saveAntigravityAuth(a,'api-key',true)}>Remove key</chiso-ui-button>`:nothing}
      <chiso-ui-button size="small" variant="quiet" ?disabled=${this.antigravityBusy||!auth.apiKeyDetected||this.busy.has(a.id)} @click=${()=>void this.action(a,'refresh')}>Check connection</chiso-ui-button></div>`:html`<chiso-ui-button size="small" variant="primary" ?disabled=${this.antigravityBusy||this.busy.has(a.id)||a.installation!=='present'||pending&&!a.operation?.canRestartAuth} @click=${()=>void this.action(a,a.operation?.canRestartAuth?'restart-auth':'setup')}>Sign in with Google</chiso-ui-button>`}`:nothing}
      ${this.antigravityError?html`<chiso-ui-feedback kind="error" local>${this.antigravityError}</chiso-ui-feedback>`:nothing}
    </section>`;
  }
  private details(a: LibraryAgent) {
    const operation = a.operation && (!a.operation.authConfirmed||this.activeSetupOperation===a.operation.id) && ['running', 'uncertain'].includes(a.operation.state) ? a.operation : undefined;
    const uncertain=operation?.state==='uncertain';
    const busy = this.onboardingSaving || this.busy.has(a.id) || a.checking || !!operation&&!operation.authConfirmed&&!uncertain;
    const installed = a.installation === 'present';
    const terminal = operation && !operation.canRestartAuth && ['install','reinstall','update','auth'].includes(operation.kind);
    return html`<chiso-ui-dialog open .dismissable=${!this.onboardingSaving} size="compact" label=${a.name} @dismiss=${(event: Event) => { event.stopPropagation(); this.closeAgent(); }}>
      <div class="details">
        <header><img class=${a.id === 'amplifier-unified' ? 'native-size' : ''} src=${marks[a.id]} alt=""><div><h3>${a.name}</h3>${contexts[a.id] ? html`<div class="context">${contexts[a.id]}</div>` : nothing}</div><chiso-ui-button class="icon-button" variant="quiet" icon-only accessible-label="Close" @click=${() => this.closeAgent()}>${icon(X, { size: 18 })}</chiso-ui-button></header>
        <div class="row" aria-busy=${busy ? 'true' : 'false'}>
          ${!uncertain&&(operation?.kind === 'install' || operation?.kind === 'reinstall' || operation?.kind === 'update')
            ? html`<span>${operation.kind === 'install' ? 'Installing…' : operation.kind==='reinstall'?'Reinstalling…':'Updating…'}</span>`
            : installed ? a.updateAvailable ? html`<chiso-ui-button variant="primary" ?disabled=${busy||uncertain} @click=${() => void this.action(a, 'update')}>Update</chiso-ui-button>` : html`<span class="installed">Installed</span>`
            : a.installation === 'absent' ? a.recovery?.code==='connect-host'?html`<span>Not connected</span>`:a.recovery?html`<span>Not installed</span>`:html`<chiso-ui-button variant="primary" ?disabled=${busy} @click=${() => void this.action(a, 'install')}>Install</chiso-ui-button>` : html`<span>Installation unknown</span>`}
          ${busy ? html`<span class="spinner" role="status" aria-label=${operation?.kind === 'auth' ? 'Awaiting official sign-in' : 'Loading'}></span>` : uncertain?html`<span class="preference-status">Setup paused</span>`:installed ? html`<chiso-ui-switch label=${a.enabled ? 'Enabled' : 'Disabled'} .checked=${a.enabled} @change=${(e: CustomEvent<{ checked: boolean }>) => void this.action(a, e.detail.checked ? 'enable' : 'disable')}></chiso-ui-switch>` : nothing}
          ${this.renderRefresh(a,!!busy)}
        </div>
        <p class="versions">${installed ? `Installed version ${a.version || 'unknown'} · ` : ''}Latest version ${a.latestVersion || 'not checked'}</p>
        ${a.updateError?html`<chiso-ui-feedback kind="warning" local>Update check unavailable</chiso-ui-feedback>`:nothing}
        ${this.favorite?.harness===a.id&&this.favorite.state==='running'?html`<p class="preference-status" role="status">Setting up as default…</p>`:nothing}
        ${this.renderRuntime(a)}
        ${this.renderAntigravityAuth(a)}
        ${this.renderRecovery(a)}
        ${a.id==='amplifier-unified'&&!this.showConnection?html`<chiso-ui-button size="small" variant="quiet" ?disabled=${this.onboardingSaving} @click=${()=>void this.openConnection(a)}>Connection settings</chiso-ui-button>`:nothing}
        ${this.renderConnection(a)}
        ${a.id==="amplifier-unified"&&!this.showConnection&&installed?html`<chiso-unified-providers></chiso-unified-providers>`:nothing}
        ${terminal && operation.workspace ? keyed(operation.id, html`<chiso-agent-terminal .agent=${a.id} .operation=${operation.id}></chiso-agent-terminal>`) : nothing}
        ${!terminal&&this.outputOperation&&a.operation?.id===this.outputOperation?html`<div class="output-heading">Setup output<chiso-ui-button size="small" variant="quiet" @click=${()=>{this.outputOperation='';}}>Hide output</chiso-ui-button></div>${a.operation.outputAvailable?keyed('output-'+this.outputOperation,html`<chiso-agent-terminal .agent=${a.id} .operation=${this.outputOperation} read-only></chiso-agent-terminal>`):html`<p class="preference-status">Setup output unavailable</p>`}`:nothing}
        ${installed&&a.enabled&&!terminal&&(a.ready||this.models?.models.length||!a.recovery)?this.renderPreferences(a):nothing}
        ${this.onboarding ? html`<div class="preferences">
          ${this.onboardingError ? html`<chiso-ui-feedback kind="error" local>${this.onboardingError}</chiso-ui-feedback>` : nothing}
          <p class="preference-status">${this.draft.provider&&!this.draft.model&&JSON.stringify(this.draft)!==this.preferenceSignature?'Choose a model':'Default for new chats'}</p>
          <chiso-ui-button variant="primary" ?disabled=${!this.canCompleteOnboarding(a) || this.onboardingSaving} @click=${()=>void this.completeOnboarding(a)}>${this.onboardingSaving ? 'Saving…' : 'Start chatting'}</chiso-ui-button>
        </div>` : nothing}
      </div>
    </chiso-ui-dialog>`;
  }
  override render() {
    const selected = this.agents.find(a => a.id === this.selected);
    const savedDefault=newChatDefaultHarness(this.config.ai.defaultHarness);
    const defaultId=this.agents.some(a=>a.id===savedDefault&&a.installation==='present'&&a.enabled)?savedDefault:'';
    return html`<h2>Agents</h2><p class="intro">${this.onboarding ? 'Choose your first agent' : 'Choose an agent'}</p>
      ${this.error ? html`<p class="error" role="alert">Couldn’t load agents</p>` : nothing}
      ${this.connectionError&&!selected?html`<chiso-ui-feedback class="recovery" kind="warning" appearance="panel" local><strong>Reconnect to your agents</strong><p>Connection interrupted</p><chiso-ui-button slot="action" size="small" variant="primary" @click=${()=>void this.reconnectLibrary()}>Reconnect</chiso-ui-button></chiso-ui-feedback>`:nothing}
      ${!selected&&(this.restarting||this.restartUncertain)?html`<chiso-ui-feedback kind="warning" local><p role="status">${this.restarting?'Restarting the shared runtime…':'Restart unconfirmed'}</p><chiso-ui-button slot="action" ?disabled=${this.restarting} @click=${()=>void this.reconcileRestart()}>Check runtime status</chiso-ui-button></chiso-ui-feedback>`:nothing}
      <div class="grid" aria-label="Agent library">${this.agents.map(a => {
        const installing = a.operation && !a.operation.authConfirmed && ['running', 'uncertain'].includes(a.operation.state) && ['install','reinstall'].includes(a.operation.kind);
        const state = description(a);
        const favoriting=this.pendingDefault===a.id||this.favorite?.harness===a.id&&this.favorite.state==='running';
        return html`<div class="agent-cell"><button class="agent" data-agent=${a.id} title=${state} aria-label=${state+(defaultId===a.id?'. Default agent':'')} @click=${() => this.openAgent(a)}>
          <span style=${`--tile-color:${tileColors[a.id] || 'var(--ui-agent-mark-surface)'}`} class=${`tile ${installing ? 'installing' : a.installation === 'absent' ? 'absent' : ''}`}>
            <img class=${a.id === 'amplifier-unified' ? 'native-size' : ''} src=${marks[a.id]} alt="">
            ${a.error || !this.error && (a.runtime === 'running' || a.runtime === 'starting') ? html`<span class=${`dot ${a.error ? 'failure' : a.runtime === 'starting' ? 'starting' : ''}`} aria-hidden="true"></span>` : nothing}
          </span><span class="name">${a.name}</span>
        </button>${this.onboarding ? nothing : html`<chiso-ui-button class=${`favorite ${defaultId===a.id?'selected':''} ${favoriting?'pending':''}`} variant="quiet" size="small" icon-only toggle ?pressed=${defaultId===a.id} ?disabled=${this.configSaving||favoriting} accessible-label=${favoriting?`Setting up ${a.name} as default`:defaultId===a.id?`${a.name} is the default agent`:`Make ${a.name} the default agent`} .tooltip=${favoriting?'Setting up as default…':defaultId===a.id?'Default for new chats':a.installation!=='present'?'Install, enable and make default':!a.enabled?'Enable and make default':'Make default for new chats'} @click=${()=>void this.setDefault(a)}>${favoriting?html`<span class="spinner" aria-hidden="true"></span>`:icon(Star,{size:22})}</chiso-ui-button>`}</div>`;
      })}</div>${selected ? this.details(selected) : nothing}${this.renderRestartConfirmation()}`;
  }

  private canCompleteOnboarding(a:LibraryAgent):boolean {
    const pending=a.operation&&!a.operation.authConfirmed&&['running','uncertain'].includes(a.operation.state);
    return a.installation==='present' && a.enabled && !pending && !a.uncertainty && !a.error
      && !!this.models?.models.length && !this.modelsLoading && !this.modelsError
      && !this.restarting && !this.restartUncertain && !this.connectionBusy && !this.busy.has(a.id) && !a.checking
      && !this.connectionError && !this.configSaving && !this.preferenceError && !this.preferenceSaveUncertain
      && JSON.stringify(this.draft)===this.preferenceSignature
      && (!this.draft.model || this.models.models.some(model=>model.id===this.draft.model));
  }

  private async completeOnboarding(a:LibraryAgent):Promise<void> {
    if(this.onboardingSaving||!this.canCompleteOnboarding(a))return;
    this.onboardingSaving=true;this.configSaving=true;this.onboardingError='';
    try {
      // Saving preferences invalidates cached readiness. Recheck this selected
      // agent through the library before recording it as the first default.
      if(!await this.action(a,'refresh',{signal:AbortSignal.timeout(60000),selectedOnly:true}) || !this.agents.find(agent=>agent.id===a.id)?.ready)
        throw new Error('Finish agent setup');
      const before=store.config;
      const config=await completeAgentOnboarding(a.id as ResolvedConfig['ai']['defaultHarness']);
      this.acceptConfig(config,before);
      this.dispatchEvent(new CustomEvent('onboarding-complete',{detail:{config:this.config,before,harness:a.id as ResolvedConfig['ai']['defaultHarness']},bubbles:true,composed:true}));
    } catch(error) { this.onboardingError=error instanceof Error ? error.message : 'Couldn’t save setup'; }
    finally { this.onboardingSaving=false;this.configSaving=false; }
  }
}

const xtermStyles = new CSSStyleSheet();
xtermStyles.replaceSync(xtermCSS);

@customElement('chiso-agent-terminal')
export class ChisoAgentTerminal extends LitElement {
  @property() agent = '';
  @property() operation = '';
  @property({type:Boolean,attribute:'read-only'}) readOnly=false;
  private terminal?: Terminal;
  private socket?: WebSocket;
  private observer?: ResizeObserver;
  private reconnect?: number;
  private resizeTerminal?:()=>void;
  @state() private connected = false;
  @state() private attempted = false;
  @state() private googleSignInURL = '';
  private readonly decoder = new TextDecoder();
  private signInOutput = '';
  static override styles = [xtermStyles, css`
    :host { position:relative; display:block; padding:var(--ui-space-5); margin-top:var(--ui-space-7); border-radius:var(--ui-radius-lg); background:var(--ui-agent-terminal-background); }
    .connection { position:absolute; top:var(--ui-space-7); right:var(--ui-space-7); padding:var(--ui-space-3) var(--ui-space-4); background:var(--ui-agent-terminal-background); color:var(--ui-agent-terminal-foreground); font:var(--ui-text-sm) var(--ui-font-mono,monospace); }
    .google-sign-in { display:inline-block; margin-bottom:var(--ui-space-5); color:var(--ui-agent-terminal-foreground); }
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
    terminal.loadAddon(new TerminalActionsAddon(this.renderRoot.querySelector<HTMLElement>('#terminal')!));
    terminal.open(this.renderRoot.querySelector('#terminal') as HTMLElement);
    const resize = (): void => { fit.fit(); this.send({ cols: terminal.cols, rows: terminal.rows }); };
    this.resizeTerminal=resize;
    terminal.onData(input => this.send({ input }));
    this.observer = new ResizeObserver(resize); this.observer.observe(this);
    if (this.agent && this.operation) this.connect(resize);
  }
  private send(value: unknown): void { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(value)); }
  private connect(resize: () => void): void {
    const url = new URL(apiPath(`/api/ai/library/${this.agent}/terminal`), location.href); url.searchParams.set('operation',this.operation); if(this.readOnly)url.searchParams.set('readonly','true'); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url); this.socket = socket; socket.binaryType = 'arraybuffer';
    socket.onopen = () => { this.connected = true;this.attempted=true;this.googleSignInURL='';this.signInOutput='';this.decoder.decode(); if (this.terminal) this.terminal.options.disableStdin = this.readOnly; this.terminal?.reset(); resize(); if(!this.readOnly)this.terminal?.focus(); };
    socket.onmessage = event => {
      if (!(event.data instanceof ArrayBuffer)) return;
      const bytes=new Uint8Array(event.data);
      this.terminal?.write(bytes);
      if(this.agent==='antigravity'&&!this.readOnly){
        this.signInOutput=(this.signInOutput+this.decoder.decode(bytes,{stream:true})).slice(-16384);
        // Only expose Google's official OAuth URL from the current setup PTY.
        const clean=this.signInOutput.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g,'');
        const match=clean.match(/https:\/\/accounts\.google\.com\/o\/oauth2\/(?:v2\/)?auth\?[^\s\x00-\x20\x1b<>]+(?=[\s\x1b<])/);
        if(match)this.googleSignInURL=match[0];
      }
    };
    socket.onclose = () => { this.connected = false;this.attempted=true; if (this.terminal) this.terminal.options.disableStdin = true; if (this.isConnected&&!this.readOnly) this.reconnect = window.setTimeout(() => this.connect(resize), 2000); };
  }
  reconnectNow():void {
    window.clearTimeout(this.reconnect);
    if(this.socket){this.socket.onclose=null;this.socket.close();}
    this.connected=false;this.attempted=false;
    if(this.resizeTerminal)this.connect(this.resizeTerminal);
  }
  override disconnectedCallback(): void { window.clearTimeout(this.reconnect); this.observer?.disconnect(); if (this.socket) this.socket.onclose = null; this.socket?.close(); this.terminal?.dispose(); super.disconnectedCallback(); }
  override render() { return html`${this.connected&&this.googleSignInURL?html`<a class="google-sign-in" href=${this.googleSignInURL} target="_blank" rel="noopener noreferrer">Open Google sign-in ↗</a>`:nothing}<div id="terminal" role="region" aria-label=${this.readOnly?'Setup output':'Official agent setup terminal'} aria-busy=${this.connected ? 'false' : 'true'}></div>${!this.connected ? html`<span class="connection" role="status">${this.readOnly&&this.attempted?'Output couldn’t be reached.':'Connecting…'}${this.attempted?html`<chiso-ui-button size="small" variant="quiet" @click=${()=>this.reconnectNow()}>Reconnect</chiso-ui-button>`:nothing}</span>` : nothing}`; }
}

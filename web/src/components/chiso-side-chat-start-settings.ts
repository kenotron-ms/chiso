import { composeReadinessStyles, composeChoiceRows } from '../lib/compose-readiness.js';
import { readChatChoices } from '../lib/chat-choice-reads.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';
import { agentLibraryFor } from '../lib/agent-library-store.js';
import { remoteChatPath } from '../lib/remote-chat-routes.js';
import { sdkHarnessLabel, type SDKChat, type SDKHarnessName } from '../lib/sdk-chats.js';
import type { ChisoUIRangeField } from '../ui/range-field.js';
import '../ui/choice-item.js';
import '../ui/choice-list.js';
import '../ui/choice-picker.js';
import '../ui/choice-section.js';
import '../ui/feedback.js';
import '../ui/button.js';
import '../ui/range-field.js';

export type SideChatSelection = { harness: SDKHarnessName; provider: string; bundle: string; model: string; effort: string };
type StartOption = { harness: SDKHarnessName; provider: string };
type ModelOption = { id: string; label: string; efforts: string[]; defaultEffort?: string };
type Catalog = { model: string; effort: string; defaultModel?: string; models: ModelOption[]; provider?: string; providers?: string[] };
const storageKey = (parentId: string, tabId: string) => `muxterm-side-chat-selection:v1:${parentId}:${tabId}`;
const providerLabel = (value: string) => ({ openai:'OpenAI', anthropic:'Anthropic', github:'GitHub', configured:'Configured', 'provider-openai':'OpenAI', 'provider-anthropic':'Anthropic' })[value] || value.replace(/^provider-/, '');

@customElement('chiso-side-chat-start-settings')
export class ChisoSideChatStartSettings extends LitElement {
  @property() parentId = '';
  @property() remoteHost = '';
  @property() tabId = '';
  @state() private options: StartOption[] = [];
  @state() private catalog?: Catalog;
  @state() private selection?: SideChatSelection;
  @state() private loading = true;
  @state() private error = '';
  private requestVersion = 0;
  private catalogController?: AbortController;
  private loadedKey = '';
  private parent?: SDKChat;
  private stopAgents?:()=>void;
  private agentHost?:string;
  private agentKey='';
  private optionsVersion=0;
  private catalogHarness='';
  private observeAgents():void {
    if(this.stopAgents&&this.agentHost===this.remoteHost)return;
    this.stopAgents?.();this.agentHost=this.remoteHost;this.agentKey='';
    const library=agentLibraryFor(this.remoteHost);
    this.stopAgents=library.subscribe(()=>{
      if(!library.ready||this.agentKey===library.availabilityKey)return;
      this.agentKey=library.availabilityKey;void this.refreshOptions();
    });
  }
  private async refreshOptions():Promise<void> {
    const version=++this.optionsVersion,host=this.remoteHost;
    try{
      const options=(await agentLibraryFor(host).startOptions()).filter(a=>a.harness!=='amplifier');
      if(!this.isConnected||host!==this.remoteHost||version!==this.optionsVersion)return;
      this.options=options;
      if(options.some(a=>a.harness===(this.loading?this.catalogHarness:this.selection?.harness)))return;
      if(!this.parent)return;
      this.requestVersion++;
      if(options[0])await this.loadCatalog({harness:options[0].harness,provider:options[0].provider,bundle:'',model:'',effort:''});
      else{this.catalogHarness='';this.selection=undefined;this.catalog=undefined;this.loading=false;this.error='Enable an agent in AI Settings. Available agents update automatically.';this.announce(null);}
    }catch{/* Preserve known choices while the host reconnects. */}
  }

  static styles = css`
    ${composeReadinessStyles}
    :host { min-height:var(--ui-control-md); display:flex; flex:1 1 auto; min-width:0; align-items:center; flex-wrap:wrap; gap:var(--ui-space-1); font:var(--ui-text-sm)/1.4 var(--ui-font-sans); }
    .picker { min-width:0; max-width:100%; }
    .agent-picker { flex:0 1 auto; }
    .model-picker { flex:1 1 145px; }
    .picker::part(summary) { min-height:var(--ui-control-md); padding:0 var(--ui-space-3); }
    .error { flex:1 1 100%; }
    @media(pointer:coarse) { :host { min-height:var(--ui-control-lg); } .picker::part(summary) { min-height:var(--ui-control-lg); } }
    @media(max-width:390px) { :host { min-height:calc(var(--ui-control-md) * 2 + var(--ui-space-1)); } .model-picker { flex-basis:100%; } }
    @media(max-width:390px) and (pointer:coarse) { :host { min-height:calc(var(--ui-control-lg) * 2 + var(--ui-space-1)); } }
    ${composeChoiceRows}
  `;

  override connectedCallback() { super.connectedCallback(); this.observeAgents(); void this.load(); }
  override updated(changed: Map<string, unknown>) {
    this.observeAgents();
    if ((changed.has('parentId') || changed.has('remoteHost') || changed.has('tabId')) && this.loadedKey !== `${this.remoteHost}:${this.parentId}:${this.tabId}`) void this.load();
  }
  override disconnectedCallback() { this.catalogController?.abort();this.requestVersion++;this.optionsVersion++;this.stopAgents?.();this.stopAgents=undefined;this.loadedKey="";super.disconnectedCallback(); }
  requestReady() { if (!this.loading) { this.loadedKey = ''; void this.load(); } }
  private changeIntent() { this.dispatchEvent(new CustomEvent('side-settings-intent', {bubbles:true,composed:true})); }
  private announce(selection: SideChatSelection | null) {
    this.dispatchEvent(new CustomEvent<SideChatSelection | null>('side-start-selection', { detail:selection, bubbles:true, composed:true }));
  }
  private savedSelection(): SideChatSelection | undefined {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey(this.parentId, this.tabId)) || 'null') as SideChatSelection | null;
      return value && typeof value.harness === 'string' && typeof value.provider === 'string' && typeof value.bundle === 'string' && typeof value.model === 'string' && typeof value.effort === 'string' ? value : undefined;
    } catch { return undefined; }
  }
  private persist(selection: SideChatSelection) {
    try { localStorage.setItem(storageKey(this.parentId, this.tabId), JSON.stringify(selection)); } catch { /* Selection remains in memory. */ }
  }
  private async load() {
    if (!this.isConnected || !this.parentId || !this.tabId) return;
    const key = `${this.remoteHost}:${this.parentId}:${this.tabId}`;
    if (this.loadedKey === key) return;
    this.loadedKey = key;
    this.catalogController?.abort();
    const version = ++this.requestVersion;
    this.loading = true; this.error = ''; this.announce(null);
    try {
      const [parentResponse, optionsResponse] = await Promise.all([
        fetch(apiPath(remoteChatPath(this.remoteHost, `/api/sdk-chats/${encodeURIComponent(this.parentId)}`))),
        agentLibraryFor(this.remoteHost).startOptions(),
      ]);
      if (!parentResponse.ok) throw new Error((await parentResponse.text()).trim() || 'Main chat unavailable');
      const parent = await parentResponse.json() as SDKChat;
      const options = (agentLibraryFor(this.remoteHost).choices||optionsResponse).filter(option => option.harness !== 'amplifier');
      if (!this.isConnected || version !== this.requestVersion) return;
      this.parent = parent;
      this.options = options;
      if (!options.length) throw new Error('Enable an agent in AI Settings. Available agents update automatically.');
      const saved = this.savedSelection();
      const preferred = saved || parent;
      const harness = preferred.harness === 'amplifier' ? 'amplifier-unified' : preferred.harness;
      const choice = options.find(option => option.harness === harness)
        || options.find(option => option.harness === parent.harness)
        || options[0];
      const settings = preferred.harness === choice.harness ? preferred : parent.harness === choice.harness ? parent : undefined;
      await this.loadCatalog({
        harness:choice.harness, provider:settings?.provider || choice.provider,
        bundle:'', model:settings?.model || '', effort:settings?.effort || '',
      }, version);
    } catch (error) {
      if (this.isConnected && version === this.requestVersion) { this.loadedKey = ''; this.error = error instanceof Error ? error.message : String(error); this.loading = false; this.announce(null); }
    }
  }
  private async loadCatalog(requested: SideChatSelection, version = ++this.requestVersion) {
    this.catalogHarness=requested.harness;
    this.catalogController?.abort();
    const controller = this.catalogController = new AbortController();
    this.loading = true; this.error = ''; this.announce(null);
    try {
      const params = new URLSearchParams({ harness:requested.harness, projectPath:this.parent?.projectPath || '', provider:requested.harness === 'amplifier-unified' && requested.provider !== 'configured' ? requested.provider : '' });
      const response = await readChatChoices(apiPath(remoteChatPath(this.remoteHost, `/api/sdk-chat-catalog?${params}`)), controller.signal);
      if (!response.ok) throw new Error((await response.text()).trim() || 'Model catalog unavailable');
      const catalog = await response.json() as Catalog;
      if (!this.isConnected || version !== this.requestVersion) return;
      const unified = requested.harness === 'amplifier-unified';
      const provider = unified ? catalog.provider || 'configured' : requested.provider;
      const candidate = catalog.models.find(item => item.id === requested.model);
      const model = requested.model || (unified && provider === 'configured' ? '' : catalog.model || catalog.defaultModel || '');
      const modelOption = catalog.models.find(item => item.id === model);
      const efforts = modelOption?.efforts || [];
      const effort = efforts.includes(requested.effort) ? requested.effort : unified ? '' : modelOption?.defaultEffort || (efforts.includes(catalog.effort) ? catalog.effort : efforts[0] || '');
      this.catalog = catalog;
      this.selection = { harness:requested.harness, provider, bundle:'', model, effort };
      if (requested.model && !candidate || requested.effort && !efforts.includes(requested.effort)) {
        this.error = 'The selected model or thinking effort is unavailable. Choose an available setting before sending.';
        this.loading = false; this.announce(null); return;
      }
      this.persist(this.selection);
      this.announce(unified && provider !== 'configured' && !model ? null : this.selection);
      this.loading = false;
    } catch (error) {
      if (this.isConnected && version === this.requestVersion) { this.error = error instanceof Error ? error.message : String(error); this.loading = false; this.announce(null); }
    }
  }
  private chooseModel(item: ModelOption) {
    this.changeIntent();
    if (!this.selection) return;
    const effort = item.efforts.includes(this.selection.effort) ? this.selection.effort : this.selection.harness === 'amplifier-unified' ? '' : item.defaultEffort || item.efforts[0] || '';
    this.error = ''; this.selection = { ...this.selection, model:item.id, effort };
    this.persist(this.selection); this.announce(this.selection);
  }
  private chooseEffort(effort: string) {
    this.changeIntent();
    if (!this.selection) return;
    this.error = ''; this.selection = { ...this.selection, effort };
    this.persist(this.selection); this.announce(this.selection);
  }
  override render() {
    const selection = this.selection;
    const catalog = this.catalog;
    if (!selection || !catalog) return this.error ? html`<chiso-ui-feedback local class="error" kind="error" density="compact">${this.error}<chiso-ui-button slot="action" size="small" @click=${() => this.requestReady()}>Retry</chiso-ui-button></chiso-ui-feedback>` : nothing;
    const selectedModel = catalog.models.find(item => item.id === selection.model);
    const efforts = selectedModel?.efforts || [];
    const effortIndex = Math.max(0, efforts.indexOf(selection.effort));
    return html`
      <chiso-ui-choice-picker class="picker agent-picker" label="Side chat agent" .summary=${sdkHarnessLabel(selection.harness)} placement="above" appearance="plain" panel-align="left">
        <chiso-ui-choice-section heading="Available agents"><chiso-ui-choice-list>
          ${this.options.map(option => html`<chiso-ui-choice-item .label=${sdkHarnessLabel(option.harness)} .description=${option.provider} ?selected=${selection.harness === option.harness && selection.provider === option.provider} ?disabled=${this.loading} @click=${() => { this.changeIntent(); void this.loadCatalog({ harness:option.harness, provider:option.provider, bundle:'', model:'', effort:'' }); }}></chiso-ui-choice-item>`)}
        </chiso-ui-choice-list></chiso-ui-choice-section>
      </chiso-ui-choice-picker>
      <chiso-ui-choice-picker class="picker model-picker" label="Side chat model and thinking" .summary=${`${selectedModel?.label || selection.model || catalog.defaultModel || 'Default'}${selection.effort ? ` · ${selection.effort}` : ''}`} placement="above" appearance="plain" panel-align="right">
        <chiso-ui-choice-section heading="Provider" .description=${selection.harness === 'amplifier-unified' ? '' : providerLabel(selection.provider)}>
          ${selection.harness === 'amplifier-unified' ? (catalog.providers || []).map(provider => html`<chiso-ui-choice-item .label=${providerLabel(provider)} ?selected=${selection.provider === provider} ?disabled=${this.loading} @click=${() => { this.changeIntent(); void this.loadCatalog({ ...selection, provider, model:'', effort:'' }); }}></chiso-ui-choice-item>`) : nothing}
        </chiso-ui-choice-section>
        <chiso-ui-choice-section heading="Model" separated><chiso-ui-choice-list>
          ${selection.harness === 'amplifier-unified' ? html`<chiso-ui-choice-item label="Harness default" ?selected=${!selection.model && selection.provider === 'configured'} ?disabled=${this.loading} @click=${() => { this.changeIntent(); void this.loadCatalog({ ...selection, provider:'configured', model:'', effort:'' }); }}></chiso-ui-choice-item>` : nothing}
          ${catalog.models.map(item => html`<chiso-ui-choice-item .label=${item.label} .description=${item.id} ?selected=${selection.model === item.id} ?disabled=${this.loading} @click=${() => this.chooseModel(item)}></chiso-ui-choice-item>`)}
        </chiso-ui-choice-list></chiso-ui-choice-section>
        ${selection.harness === 'amplifier-unified' && efforts.length ? html`<chiso-ui-choice-section heading="Thinking" separated>
          ${['', ...efforts].map(effort => html`<chiso-ui-choice-item .label=${effort || 'Default'} ?selected=${selection.effort === effort} ?disabled=${this.loading} @click=${() => this.chooseEffort(effort)}></chiso-ui-choice-item>`)}
        </chiso-ui-choice-section>` : efforts.length > 1 ? html`<chiso-ui-choice-section heading="Thinking" separated><chiso-ui-range-field label="Thinking" accessible-label="Side chat thinking effort" .min=${0} .max=${efforts.length - 1} .value=${effortIndex} .valueLabels=${efforts} .minLabel=${efforts[0]} .maxLabel=${efforts[efforts.length - 1]} ?disabled=${this.loading} @change=${(event:Event) => this.chooseEffort(efforts[(event.target as ChisoUIRangeField).value])}></chiso-ui-range-field></chiso-ui-choice-section>` : nothing}
        ${this.error ? html`<chiso-ui-feedback local kind="error" density="compact">${this.error}</chiso-ui-feedback>` : nothing}
      </chiso-ui-choice-picker>
    `;
  }
}

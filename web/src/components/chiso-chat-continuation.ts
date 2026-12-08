import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';
import { agentLibrary } from '../lib/agent-library-store.js';
import { sdkHarnessLabel, type SDKChat } from '../lib/sdk-chats.js';
import type { ChisoUISelect } from '../ui/select.js';
import '../ui/button.js';
import '../ui/dialog.js';
import '../ui/feedback.js';
import '../ui/select.js';

export const CONTINUATION_HARNESSES = ['codex', 'opencode', 'claude', 'amplifier-unified'] as const;
type Destination = (typeof CONTINUATION_HARNESSES)[number];
export type ContinuationCatalog = { model: string; effort: string; provider?: string; providers?: string[]; models: { id: string; label: string; efforts: string[]; defaultEffort: string }[] };

@customElement('chiso-chat-continuation')
export class ChisoChatContinuation extends LitElement {
  @property({ attribute: false }) chat!: SDKChat;
  @property({ attribute: false }) catalog?: ContinuationCatalog;
  @property() error = '';
  @property({ type: Boolean }) blocked = false;
  @property({ type: Boolean }) switching = false;
  @state() private loading = false;
  @state() private destinations: Destination[] = [];
  @state() private selectedDestination?: Destination;
  @state() private provider = '';
  @state() private model = '';
  @state() private effort = '';
  private source?: SDKChat;
  private stopAgents?:()=>void;
  private agentKey='';
  private optionsVersion=0;
  private loadVersion=0;
  override connectedCallback():void {
    super.connectedCallback();
    this.stopAgents=agentLibrary.subscribe(()=>{
      if(!agentLibrary.ready||this.agentKey===agentLibrary.availabilityKey)return;
      this.agentKey=agentLibrary.availabilityKey;void this.refreshDestinations();
    });
  }
  override disconnectedCallback():void {this.optionsVersion++;this.loadVersion++;this.stopAgents?.();super.disconnectedCallback();}
  private async refreshDestinations():Promise<void> {
    const version=++this.optionsVersion;
    try{
      const choices=await agentLibrary.startOptions();
      if(!this.isConnected||version!==this.optionsVersion)return;
      this.destinations=CONTINUATION_HARNESSES.filter(h=>h!==this.chat.harness&&choices.some(c=>c.harness===h));
      if(this.selectedDestination&&this.destinations.includes(this.selectedDestination))return;
      this.loadVersion++;this.loading=false;
      this.selectedDestination=this.destinations[0];this.catalog=undefined;
      if(!this.blocked&&!this.switching)void this.load();
    }catch{/* Keep existing choices during a transport outage. */}
  }

  static override styles = css`
    .content { box-sizing:border-box; display:grid; gap:var(--ui-space-5); min-width:0; padding:var(--ui-space-7); max-height:72dvh; overflow:auto; }
    h2, p { margin:0; }
    h2 { font-size:var(--ui-text-lg); }
    p { color:var(--ui-text-muted); }
    .handoff { display:flex; gap:var(--ui-space-3); align-items:center; font-weight:600; }
    .arrow { color:var(--ui-text-muted); }
    footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:var(--ui-space-2); }
  `;

  private get destination(): Destination {
    return this.selectedDestination || (this.chat.harness === 'codex' ? 'opencode' : 'codex');
  }
  private get endpoint() { return apiPath(`/api/sdk-chats/${encodeURIComponent(this.chat.id)}`); }

  protected override updated(changed: PropertyValues<this>) {
    if (changed.has('blocked') && !this.catalog && !this.error && !this.blocked && !this.switching && !this.loading)
      void this.load();
  }

  private async load() {
    const version=++this.loadVersion;
    this.loading = true;
    this.error = '';
    try {
      const choices = await agentLibrary.startOptions();
      if(!this.isConnected||version!==this.loadVersion)return;
      this.destinations = CONTINUATION_HARNESSES.filter(harness => harness !== this.chat.harness &&
        choices.some(choice => choice.harness === harness));
      this.selectedDestination = this.destinations[0];
      if (!this.selectedDestination) throw new Error('No other compatible harness is available. Check AI Settings and retry.');
      const source = await fetch(this.endpoint, {cache:'no-store'});
      if (!source.ok) throw new Error('Could not read the current chat.');
      this.source = await source.json() as SDKChat;
      if(!this.isConnected||version!==this.loadVersion)return;
      if (this.source.harness !== this.chat.harness) throw new Error('The active harness changed. Reopen this dialog to refresh.');
      await this.loadCatalog('',this.provider,version);
    } catch (error) { if(version===this.loadVersion)this.error = (error as Error).message; }
    finally { if(version===this.loadVersion)this.loading = false; }
  }

  private async loadCatalog(model = '', provider = this.provider, version=this.loadVersion) {
    const source = this.source;
    const destination=this.destination;
    if (!source) return;
    const read = async (provider: string) => {
      const params = new URLSearchParams({harness:destination, projectPath:source.projectPath, model, provider});
      const response = await fetch(apiPath(`/api/sdk-chat-catalog?${params}`), {cache:'no-store'});
      if (!response.ok) throw new Error((await response.text()).trim() || 'Could not load destination models.');
      return await response.json() as ContinuationCatalog;
    };
    let catalog = await read(provider);
    if (destination === 'amplifier-unified' && !provider && catalog.providers?.length)
      catalog = await read(catalog.providers[0]);
    if(!this.isConnected||version!==this.loadVersion||destination!==this.destination)return;
    if (!catalog.models.length) throw new Error('The destination returned no available models.');
    this.provider = catalog.provider || provider;
    this.catalog = catalog;
    this.model = catalog.models.some(option => option.id === catalog.model) ? catalog.model : catalog.models[0].id;
    this.effort = '';
  }

  private async chooseDestination(destination: Destination) {
    this.selectedDestination = destination;
    this.provider = '';
    this.catalog = undefined;
    await this.changeCatalog();
  }

  private async changeCatalog(model = '', provider = this.provider) {
    const version=++this.loadVersion;
    this.loading = true;
    this.error = '';
    try { await this.loadCatalog(model, provider,version); }
    catch (error) {
      if(version!==this.loadVersion)return;
      this.catalog = undefined;
      this.error = (error as Error).message;
    } finally { if(version===this.loadVersion)this.loading = false; }
  }

  private async chooseModel(model: string) {
    if (this.destination !== 'opencode' || !this.source) {
      this.model = model;
      this.effort = '';
      return;
    }
    await this.changeCatalog(model);
  }

  private async apply() {
    const source = this.source;
    if (!source || this.switching || this.blocked) return;
    this.switching = true;
    this.error = '';
    try {
      const response = await fetch(`${this.endpoint}/continue`, {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({harness:this.destination, expectedHarness:source.harness,
          expectedNativeId:source.nativeId, provider:this.provider, model:this.model, effort:this.effort}),
      });
      if (!response.ok) throw new Error((await response.text()).trim() || 'Could not switch harness.');
      this.complete(await response.json() as SDKChat);
    } catch (error) {
      // Reconcile the durable pointer before inviting another attempt.
      try {
        const response = await fetch(this.endpoint, {cache:'no-store'});
        if (response.ok) {
          const chat = await response.json() as SDKChat;
          if (chat.harness === this.destination && chat.nativeId !== source.nativeId) {
            this.complete(chat);
            return;
          }
        }
      } catch { /* Keep the original error if the check also failed. */ }
      this.error = (error as Error).message;
    } finally { this.switching = false; }
  }

  private complete(chat: SDKChat) {
    this.dispatchEvent(new CustomEvent('harness-continued', {detail:chat, bubbles:true, composed:true}));
  }

  private dismiss() {
    this.dispatchEvent(new CustomEvent('continuation-dismissed', {bubbles:true, composed:true}));
  }

  override render() {
    const model = this.model || this.catalog?.model || '';
    const selected = this.catalog?.models.find(option => option.id === model);
    const enabled = !this.blocked && !this.loading && !this.switching;
    return html`<chiso-ui-dialog size="compact" presentation="adaptive" label="Continue with another harness" open
      .dismissable=${!this.switching} @dismiss=${() => this.dismiss()}>
      <div class="content">
        <h2>Continue with another harness</h2>
        <div class="handoff"><span>${sdkHarnessLabel(this.chat.harness)}</span><span class="arrow" aria-label="to">→</span><span>${sdkHarnessLabel(this.destination)}</span></div>
        <p>Your chat and workspace stay in place. ${sdkHarnessLabel(this.destination)} receives recent messages as context for your next turn.</p>
        ${this.blocked ? html`<chiso-ui-feedback kind="info" appearance="panel">Finish the current turn and resolve any active goal before switching.</chiso-ui-feedback>` : nothing}
        ${this.loading ? html`<chiso-ui-feedback kind="loading">Loading destination models…</chiso-ui-feedback>` : nothing}
        ${this.destinations.length ? html`<chiso-ui-select label="Destination" aria-label="Destination" .value=${this.destination}
          .options=${this.destinations.map(harness => ({value:harness,label:sdkHarnessLabel(harness)}))}
          ?disabled=${!enabled} @change=${(event: Event) => void this.chooseDestination((event.target as ChisoUISelect).value as Destination)}></chiso-ui-select>` : nothing}
        ${this.catalog ? html`
          ${this.destination === 'amplifier-unified' && this.catalog.providers?.length ? html`
            <chiso-ui-select label="Provider" aria-label="Provider" .value=${this.provider}
              .options=${this.catalog.providers.map(value => ({value,label:value}))} ?disabled=${!enabled}
              @change=${(event: Event) => void this.changeCatalog('', (event.target as ChisoUISelect).value)}></chiso-ui-select>` : nothing}
          <chiso-ui-select label="Model" aria-label="Model" .value=${model} .options=${this.catalog.models.map(option => ({value:option.id,label:option.label}))}
            ?disabled=${!enabled} @change=${(event: Event) => void this.chooseModel((event.target as ChisoUISelect).value)}></chiso-ui-select>
          ${selected?.efforts.length ? html`<chiso-ui-select label="Effort" aria-label="Effort" .value=${this.effort}
            .options=${[{value:'',label:'Model default'}, ...selected.efforts.filter(value => value !== 'default').map(value => ({value,label:value}))]} ?disabled=${!enabled}
            @change=${(event: Event) => { this.effort = (event.target as ChisoUISelect).value; }}></chiso-ui-select>` : nothing}
        ` : nothing}
        ${this.error ? html`<chiso-ui-feedback kind="error" appearance="panel">${this.error}</chiso-ui-feedback>` : nothing}
        <footer>
          <chiso-ui-button variant="quiet" ?disabled=${this.switching} @click=${() => this.dismiss()}>Cancel</chiso-ui-button>
          ${this.error && !this.catalog && !this.blocked ? html`<chiso-ui-button variant="secondary" @click=${() => void this.load()}>Retry</chiso-ui-button>` : nothing}
          <chiso-ui-button variant="primary" ?busy=${this.switching} ?disabled=${!enabled || !selected} @click=${() => void this.apply()}>${this.switching ? 'Switching…' : 'Switch harness'}</chiso-ui-button>
        </footer>
      </div>
    </chiso-ui-dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { 'chiso-chat-continuation': ChisoChatContinuation }
}

import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';
import { sdkHarnessLabel, type SDKChat } from '../lib/sdk-chats.js';
import type { MuxUISelect } from '../ui/select.js';
import '../ui/button.js';
import '../ui/dialog.js';
import '../ui/feedback.js';
import '../ui/select.js';

type Destination = 'codex' | 'opencode';
export type ContinuationCatalog = { model: string; effort: string; models: { id: string; label: string; efforts: string[]; defaultEffort: string }[] };

@customElement('mux-chat-continuation')
export class MuxChatContinuation extends LitElement {
  @property({ attribute: false }) chat!: SDKChat;
  @property({ attribute: false }) catalog?: ContinuationCatalog;
  @property() error = '';
  @property({ type: Boolean }) blocked = false;
  @property({ type: Boolean }) switching = false;
  @state() private loading = false;
  @state() private model = '';
  @state() private effort = '';
  private source?: SDKChat;

  static override styles = css`
    .content { box-sizing:border-box; display:grid; gap:var(--ui-space-5); min-width:0; padding:var(--ui-space-7); max-height:72dvh; overflow:auto; }
    h2, p { margin:0; }
    h2 { font-size:var(--ui-text-lg); }
    p { color:var(--ui-text-muted); }
    .handoff { display:flex; gap:var(--ui-space-3); align-items:center; font-weight:600; }
    .arrow { color:var(--ui-text-muted); }
    footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:var(--ui-space-2); }
  `;

  private get destination(): Destination { return this.chat.harness === 'codex' ? 'opencode' : 'codex'; }
  private get endpoint() { return apiPath(`/api/sdk-chats/${encodeURIComponent(this.chat.id)}`); }

  protected override updated(changed: PropertyValues<this>) {
    if (changed.has('blocked') && !this.catalog && !this.error && !this.blocked && !this.switching && !this.loading)
      void this.load();
  }

  private async load() {
    this.loading = true;
    this.error = '';
    try {
      const options = await fetch(apiPath('/api/sdk-chat-start-options'), {cache:'no-store'});
      if (!options.ok) throw new Error('Could not check available harnesses.');
      const choices = await options.json() as { harness: string }[];
      if (!choices.some(choice => choice.harness === this.destination))
        throw new Error(`${sdkHarnessLabel(this.destination)} is unavailable on this machine. Check AI Settings and retry.`);
      const source = await fetch(this.endpoint, {cache:'no-store'});
      if (!source.ok) throw new Error('Could not read the current chat.');
      this.source = await source.json() as SDKChat;
      if (this.source.harness !== this.chat.harness) throw new Error('The active harness changed. Reopen this dialog to refresh.');
      await this.loadCatalog();
    } catch (error) { this.error = (error as Error).message; }
    finally { this.loading = false; }
  }

  private async loadCatalog(model = '') {
    if (!this.source) return;
    const params = new URLSearchParams({harness:this.destination, projectPath:this.source.projectPath, model});
    const response = await fetch(apiPath(`/api/sdk-chat-catalog?${params}`), {cache:'no-store'});
    if (!response.ok) throw new Error((await response.text()).trim() || 'Could not load destination models.');
    const catalog = await response.json() as ContinuationCatalog;
    if (!catalog.models.length) throw new Error('The destination returned no available models.');
    this.catalog = catalog;
    this.model = catalog.models.some(option => option.id === catalog.model) ? catalog.model : catalog.models[0].id;
    this.effort = '';
  }

  private async chooseModel(model: string) {
    if (this.destination !== 'opencode' || !this.source) {
      this.model = model;
      this.effort = '';
      return;
    }
    this.loading = true;
    this.error = '';
    try { await this.loadCatalog(model); }
    catch (error) {
      this.catalog = undefined;
      this.error = (error as Error).message;
    } finally { this.loading = false; }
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
          expectedNativeId:source.nativeId, model:this.model, effort:this.effort}),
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
    return html`<mux-ui-dialog size="compact" presentation="adaptive" label="Continue with another harness" open
      .dismissable=${!this.switching} @dismiss=${() => this.dismiss()}>
      <div class="content">
        <h2>Continue with another harness</h2>
        <div class="handoff"><span>${sdkHarnessLabel(this.chat.harness)}</span><span class="arrow" aria-label="to">→</span><span>${sdkHarnessLabel(this.destination)}</span></div>
        <p>Your chat and workspace stay in place. ${sdkHarnessLabel(this.destination)} receives recent messages as context for your next turn.</p>
        ${this.blocked ? html`<mux-ui-feedback kind="info" appearance="panel">Finish the current turn and resolve any active goal before switching.</mux-ui-feedback>` : nothing}
        ${this.loading ? html`<mux-ui-feedback kind="loading">Loading destination models…</mux-ui-feedback>` : nothing}
        ${this.catalog ? html`
          <mux-ui-select label="Model" aria-label="Model" .value=${model} .options=${this.catalog.models.map(option => ({value:option.id,label:option.label}))}
            ?disabled=${!enabled} @change=${(event: Event) => void this.chooseModel((event.target as MuxUISelect).value)}></mux-ui-select>
          ${selected?.efforts.length ? html`<mux-ui-select label="Effort" aria-label="Effort" .value=${this.effort}
            .options=${[{value:'',label:'Model default'}, ...selected.efforts.filter(value => value !== 'default').map(value => ({value,label:value}))]} ?disabled=${!enabled}
            @change=${(event: Event) => { this.effort = (event.target as MuxUISelect).value; }}></mux-ui-select>` : nothing}
        ` : nothing}
        ${this.error ? html`<mux-ui-feedback kind="error" appearance="panel">${this.error}</mux-ui-feedback>` : nothing}
        <footer>
          <mux-ui-button variant="quiet" ?disabled=${this.switching} @click=${() => this.dismiss()}>Cancel</mux-ui-button>
          ${this.error && !this.catalog && !this.blocked ? html`<mux-ui-button variant="secondary" @click=${() => void this.load()}>Retry</mux-ui-button>` : nothing}
          <mux-ui-button variant="primary" ?busy=${this.switching} ?disabled=${!enabled || !selected} @click=${() => void this.apply()}>${this.switching ? 'Switching…' : 'Switch harness'}</mux-ui-button>
        </footer>
      </div>
    </mux-ui-dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { 'mux-chat-continuation': MuxChatContinuation }
}

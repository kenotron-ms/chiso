import { composeReadinessStyles, composeChoiceRows } from '../lib/compose-readiness.js';
import { chatTarget, onMissingChat } from '../lib/missing-chats.js';
import { readChatChoices, savedChatChoices, rememberChatChoices } from '../lib/chat-choice-reads.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { apiPathForHost } from '../lib/base-path.js';
import { subtleScrollbars } from '../lib/subtle-scrollbars.js';
import '../ui/choice-item.js';
import '../ui/choice-list.js';
import '../ui/choice-picker.js';
import '../ui/choice-section.js';
import '../ui/feedback.js';
import '../ui/button.js';
import type { ChisoUIRangeField } from '../ui/range-field.js';
import '../ui/range-field.js';

type ModelOption = { id: string; label: string; efforts: string[]; defaultEffort?: string; vision?: boolean };
type ModeOption = { name: string; description?: string; source?: string };
type UnifiedAccess = { mode: string; source: string; revision: string; overrides: { session: { mode: string } } };
type UnifiedConfiguration = { bundle?: string; nextBundle?: string; model?: string; nextModel?: string; blockedReason?: string };
type UnifiedModes = { available: boolean; active?: string; modes: ModeOption[] };
type Settings = { model: string; effort: string; models: ModelOption[]; bundle?: string; provider?: string; bundles?: string[]; providers?: string[]; permission: string; mode: string; permissions: string[]; modes: string[]; modeOptions?: ModeOption[]; configurationRevision?: number; admissionConfiguration?: string;
  unifiedAccess?: UnifiedAccess | null; unifiedConfiguration?: UnifiedConfiguration;
  unifiedModes?: UnifiedModes; unifiedBundles?: Array<{ value: string; label: string }>;
};
const permissionLabels: Record<string, string> = { 'read-only':'Read only', 'workspace-write':'Workspace write', 'full-permission':'Full access' };
const permissionHints: Record<string, string> = { 'read-only':'Inspect and plan without writing files', 'workspace-write':'Edit files in this workspace', 'full-permission':'Access the full environment' };
// Amplifier mode names are file stems (plan, careful, explore), so they arrive
// lowercase and are capitalised here to sit alongside the other picker entries.
const modeLabel = (value: string) => value ? value.charAt(0).toUpperCase() + value.slice(1) : 'Default';
const providerLabel = (value: string) => value === 'provider-anthropic' ? 'Anthropic' : value === 'provider-openai' ? 'OpenAI' : value.replace(/^provider-/, '');

@customElement('chiso-sdk-chat-settings')
export class ChisoSDKChatSettings extends LitElement {
  @property() sessionId = '';
  @property({attribute:false}) deferLoad = false;
  @property() remoteHost = '';
  @property() harness = '';
  @property({ type:Boolean }) turnBusy = false;
  @state() private settings?: Settings;
  @state() private loading = false;
  @state() private error = '';
  @state() private savedSettings = false;
  private requestVersion = 0;
  private readController?: AbortController;
  private confirmedAt = 0;
  private confirmedTarget = '';
  private target() { return JSON.stringify([this.remoteHost,this.sessionId,this.harness]); }
  private previewingProvider = false;
  private requestedProvider = '';
  private failedChange?: Record<string, string>;
  get intendedSelection():Record<string,string> | undefined {
    const settings = this.settings;
    if (!settings || (this.confirmedTarget !== this.target() && !this.savedSettings)) return undefined;
    const selection:Record<string,string> = {};
    for (const key of ['model','effort','permission','mode','bundle','provider'] as const) {
      if (typeof settings[key] === 'string') selection[key] = settings[key];
    }
    if (this.previewingProvider && this.requestedProvider) selection.provider = this.requestedProvider;
    if (settings.unifiedConfiguration) selection.unifiedBundle = settings.unifiedConfiguration.nextBundle || settings.unifiedConfiguration.bundle || '';
    if (settings.unifiedModes) selection.unifiedMode = settings.unifiedModes.active || '';
    if (settings.unifiedAccess) selection.unifiedAccess = settings.unifiedAccess.overrides?.session?.mode || 'inherit';
    const change = this.failedChange;
    if (change?.executionSetting) {
      const key = {bundle:'unifiedBundle',mode:'unifiedMode',access:'unifiedAccess'}[change.executionSetting];
      if (key) selection[key] = change.value || '';
    } else if (change) Object.assign(selection,change);
    return selection;
  }
  get requiresEffectiveConfirmation() { return !this.loading && this.previewingProvider && !this.error && !this.savedSettings; }
  get readinessIssue() { return !this.loading && (!!this.error || this.savedSettings); }
  get admission() {
    if (this.confirmedTarget !== this.target() || !this.settings || this.loading || this.savedSettings || this.error || this.previewingProvider || !this.settings.admissionConfiguration) return undefined;
    return { admissionConfiguration:this.settings.admissionConfiguration, configurationRevision:this.settings.configurationRevision,
      accessRevision:this.settings.unifiedAccess?.revision, effectiveModel:this.settings.model, effectiveEffort:this.settings.effort };
  }
  requestReady(refresh = false) { if (!this.loading && (refresh || !this.admission)) void this.load(this.sessionId); }
  private announceReadiness() {
    this.pending(!this.admission);
    this.dispatchEvent(new CustomEvent('settings-readiness', { bubbles:true, composed:true }));
  }
  private refreshIfStale = () => {
    if (this.settings && !this.loading && !this.turnBusy && Date.now() - this.confirmedAt > 30_000) void this.load(this.sessionId);
  };
  private stopMissing?: () => void;
  private markOffline = () => {if(this.settings)this.savedSettings=true;};
  private retryRead = () => { if (this.isConnected && !this.deferLoad && (this.error || this.savedSettings) && !this.loading) void this.load(this.sessionId); };
  override connectedCallback() {
    super.connectedCallback(); window.addEventListener('offline', this.markOffline); window.addEventListener('online', this.retryRead); window.addEventListener('focus', this.retryRead); window.addEventListener('chiso-app-reconnected', this.retryRead); this.addEventListener('click', this.refreshIfStale);
    this.stopMissing = onMissingChat(target => {
      const url = apiPathForHost(this.remoteHost, `/api/sdk-chats/${encodeURIComponent(this.sessionId)}/settings`);
      if (chatTarget(url)?.key !== target.key) return;
      this.requestVersion++; this.readController?.abort(); this.settings = undefined;
      this.loading = false; this.error = 'This chat is no longer available.'; this.pending(false);
    });
  }
  override disconnectedCallback() { this.removeEventListener('click', this.refreshIfStale); this.stopMissing?.(); this.requestVersion++; this.readController?.abort(); window.removeEventListener('offline', this.markOffline); window.removeEventListener('online', this.retryRead); window.removeEventListener('focus', this.retryRead); window.removeEventListener('chiso-app-reconnected', this.retryRead); super.disconnectedCallback(); }
  static styles = css`
    ${subtleScrollbars}
    ${composeReadinessStyles}
    :host { min-height:var(--ui-control-md); display:flex; flex-wrap:wrap; align-items:center; flex:0 1 auto; min-width:0; justify-content:flex-start; gap:var(--ui-space-1); font:var(--ui-text-sm)/1.4 var(--ui-font-sans); }
    .saved-hint { flex:0 0 100%; color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .picker { flex:0 1 auto; min-width:0; }
    .picker::part(summary) { min-height:var(--ui-control-md); padding:0 var(--ui-space-4); gap:var(--ui-space-2); }
    @media(pointer:coarse) { :host { min-height:var(--ui-control-lg); } .picker::part(summary) { min-height:var(--ui-control-lg); } }
    .group { margin:var(--ui-space-1) var(--ui-space-2) var(--ui-space-4); }
    .load-feedback { flex:1; }
    ${composeChoiceRows}
  `;
  override updated(changed: Map<string, unknown>) {
    if (changed.has('deferLoad') && this.deferLoad) { this.requestVersion++; this.readController?.abort(); this.loading = false; this.pending(false); }
    if (changed.has('sessionId') || changed.has('remoteHost')) {
      this.readController?.abort();
      this.requestVersion++;
      this.settings = undefined; this.savedSettings = false; this.failedChange = undefined; this.previewingProvider = false;
      this.pending(false);
      this.loading = false;
      this.error = '';
    }
    if (this.sessionId && !this.deferLoad && !this.settings && (changed.has('sessionId') || changed.has('remoteHost') || changed.has('deferLoad'))) {
      void this.load(this.sessionId);
    }
    if (!this.deferLoad && this.harness === 'amplifier-unified' && this.settings && changed.get('turnBusy') === true && !this.turnBusy) {
      void this.load(this.sessionId);
    }
  }
  private pending(value: boolean) { this.dispatchEvent(new CustomEvent('settings-pending', { detail:value, bubbles:true, composed:true })); }
  private async load(sessionId: string, provider = '') {
    this.readController?.abort();
    const controller = this.readController = new AbortController();
    const version = ++this.requestVersion;
    this.loading = true; this.error = ''; this.previewingProvider = !!provider; this.requestedProvider = provider; this.announceReadiness();
    const url = apiPathForHost(this.remoteHost, `/api/sdk-chats/${encodeURIComponent(sessionId)}/settings${provider ? `?${new URLSearchParams({ provider })}` : ''}`);
    const candidate = savedChatChoices<Settings>(url);
    const saved = candidate && typeof candidate.model === 'string' && Array.isArray(candidate.models) ? candidate : undefined;
    if (saved && !this.settings) {this.settings = saved; this.savedSettings = true;}
    let status = 0;
    let permanent = false;
    try {
      if (!navigator.onLine) throw new Error('Saved controls · Reconnect to change settings.');
      const response = await readChatChoices(url, controller.signal);
      status = response.status;
      permanent=['authentication','permission'].includes(response.headers.get('X-Chiso-Error-Code') || '');
      if (!response.ok) throw new Error(await response.text());
      const settings = await response.json() as Settings;
      if (typeof settings.admissionConfiguration !== 'string' || !settings.admissionConfiguration) throw new Error('This server cannot confirm the selected settings. Update it before sending.');
      if (this.isConnected && this.sessionId === sessionId && this.requestVersion === version) {
        this.confirmedTarget = this.target(); this.settings = settings; this.savedSettings = false; this.confirmedAt = Date.now();
        if (this.failedChange) {
          const intended = this.failedChange;
          const confirmed = !intended.executionSetting && Object.entries(intended).every(([key,value]) => String(settings[key as keyof Settings] ?? '') === value);
          if (confirmed) this.failedChange = undefined;
          else this.error = 'The selected setting is not confirmed. Choose it again or cancel the queued send.';
        }
        if (!provider) this.dispatchEvent(new CustomEvent('settings-changed', { detail:settings, bubbles:true, composed:true }));
      }
    } catch (error) {
      if (this.isConnected && this.sessionId === sessionId && this.requestVersion === version) {
        if (saved && !permanent && (!status || status >= 500)) {this.settings = saved;this.savedSettings = true;this.error = '';}
        else {this.savedSettings=!!this.settings; if(status===401 || status===403 || status===404 || status===410) this.settings=undefined;this.error = error instanceof Error ? error.message : String(error);}
      }
    }
    finally { if (this.requestVersion === version) { this.loading = false; this.announceReadiness(); } }
  }
  private async select(change: Record<string, string>) {
    if (this.savedSettings || !navigator.onLine || this.loading || this.turnBusy || !this.settings) return;
    this.dispatchEvent(new CustomEvent('settings-intent', { bubbles:true, composed:true }));
    const version = ++this.requestVersion;
    this.readController?.abort();
    this.failedChange = change; this.loading = true; this.error = ''; this.announceReadiness();
    try {
      const response = await fetch(apiPathForHost(this.remoteHost, `/api/sdk-chats/${encodeURIComponent(this.sessionId)}/settings`), { method:'PATCH', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ ...change, ...(this.settings.configurationRevision !== undefined ? { configurationRevision:String(this.settings.configurationRevision) } : {}) }) }, {reportErrors:false});
      if (!response.ok) throw new Error(await response.text());
      const settings = await response.json() as Settings;
      if (typeof settings.admissionConfiguration !== 'string' || !settings.admissionConfiguration) throw new Error('This server cannot confirm the selected settings. Update it before sending.');
      if (!this.isConnected || version !== this.requestVersion) return;
      this.confirmedTarget = this.target(); this.settings = settings; this.savedSettings = false; this.previewingProvider = false; this.requestedProvider = ''; this.failedChange = undefined; this.confirmedAt = Date.now();
      rememberChatChoices(apiPathForHost(this.remoteHost, `/api/sdk-chats/${encodeURIComponent(this.sessionId)}/settings`),settings);
      if (!change.executionSetting) this.dispatchEvent(new CustomEvent('settings-changed', { detail:this.settings, bubbles:true, composed:true }));
    } catch (error) { if (version === this.requestVersion) this.error = error instanceof Error ? error.message : String(error); }
    finally { if (version === this.requestVersion) { this.loading = false; this.announceReadiness(); } }
  }
  /** Amplifier has no permission switch to offer -- its tool access comes from
   *  the composed bundle. What it does have, and nothing else exposed, is its
   *  own mode system, so that takes this slot. */
  private modePicker(s: Settings) {
    const active = s.mode || '';
    const options = s.modeOptions || [];
    return html`
      <chiso-ui-choice-picker class="picker permission-picker" label="Amplifier mode" .summary=${modeLabel(active)} placement="above" appearance="plain" panel-align="left">
        <chiso-ui-choice-section heading="Mode" .description=${options.length ? '' : 'This bundle composes no modes.'}>
          ${this.choice('Default', 'No overlay — the bundle exactly as composed', active === '', true, () => void this.select({ mode:'' }))}
          ${options.map(option => this.choice(modeLabel(option.name), option.description || '', active === option.name, true, () => void this.select({ mode:option.name })))}
        </chiso-ui-choice-section>
        ${this.error ? html`<chiso-ui-feedback local kind="error" density="compact">${this.error}</chiso-ui-feedback>` : nothing}
      </chiso-ui-choice-picker>`;
  }
  private choice(name: string, hint: string, selected: boolean, available: boolean, action: () => void) {
    return html`<chiso-ui-choice-item .label=${name} .description=${available ? hint : 'Unavailable for this harness'} ?selected=${selected} ?disabled=${this.savedSettings || !available || this.loading || this.turnBusy} @click=${action}></chiso-ui-choice-item>`;
  }
  private unifiedExecution(settings: Settings) {
    const config = settings.unifiedConfiguration;
    const access = settings.unifiedAccess;
    const modes = settings.unifiedModes;
    const bundles = settings.unifiedBundles;
    const selectedBundle = config?.nextBundle || config?.bundle;
    const accessLabels: Record<string, string> = { inherit:'Inherit', ask:'Ask when needed', full:'Full access' };
    const change = (executionSetting: string, value = '') =>
      void this.select({ executionSetting, value, ...(access ? { accessRevision:access.revision } : {}) });
    return html`
      <chiso-ui-choice-picker class="picker execution-picker" label="Unified execution settings" .summary=${modes?.active ? modeLabel(modes.active) : 'Execution'} placement="above" appearance="plain" panel-align="left">
        <chiso-ui-choice-section heading="Bundle" .description=${config?.bundle ? `Current conversation bundle: ${config.bundle}` : 'Unified chooses the default bundle.'}>
          ${config?.nextBundle ? html`<chiso-ui-feedback local kind="empty" density="compact">Saved for next message: ${config.nextBundle}</chiso-ui-feedback>` : nothing}
          ${config?.blockedReason ? html`<chiso-ui-feedback local kind="empty" density="compact">The host is holding bundle changes for this conversation.</chiso-ui-feedback>` : nothing}
          ${bundles?.map(row => this.choice(row.label, 'Save for the next message', selectedBundle === row.value, !config?.blockedReason, () => change('bundle', row.value)))}
          ${bundles?.length === 0 ? html`<chiso-ui-feedback local kind="empty" density="compact">Unified reports no registered bundle choices.</chiso-ui-feedback>` : nothing}
          <chiso-ui-button variant="quiet" size="small" ?disabled=${this.savedSettings || this.loading || this.turnBusy} @click=${() => change('loadBundles')}>${bundles ? 'Refresh bundles' : 'Load bundles'}</chiso-ui-button>
        </chiso-ui-choice-section>
        <chiso-ui-choice-section heading="Mode" separated .description=${modes?.available && modes.modes.length ? `Active: ${modeLabel(modes.active || '')}` : 'Modes are defined by the current bundle. Plan is available when the bundle provides it.'}>
          ${modes?.available && modes.modes.length ? [
            this.choice('Default', 'Clear the active mode', !modes.active, true, () => change('mode')),
            ...modes.modes.map(row => this.choice(modeLabel(row.name), row.description || '', modes.active === row.name, true, () => change('mode', row.name))),
          ] : nothing}
          ${modes && (!modes.available || !modes.modes.length) ? html`<chiso-ui-feedback local kind="empty" density="compact">The current bundle reports no modes.</chiso-ui-feedback>` : nothing}
          <chiso-ui-button variant="quiet" size="small" ?disabled=${this.savedSettings || this.loading || this.turnBusy} @click=${() => change('loadModes')}>${modes ? 'Refresh modes' : 'Load modes'}</chiso-ui-button>
        </chiso-ui-choice-section>
        <chiso-ui-choice-section heading="Access policy" separated .description=${access ? `Effective: ${accessLabels[access.mode] || access.mode} · ${access.source}` : 'The connected host did not report an access policy.'}>
          ${access ? [
            this.choice('Inherit', 'Use the access policy resolved by Unified', access.overrides?.session?.mode === 'inherit', true, () => change('access', 'inherit')),
            this.choice('Ask when needed', 'Unified requests approval when needed', access.overrides?.session?.mode === 'ask', true, () => change('access', 'ask')),
            this.choice('Full access', 'Preauthorize tool and configuration approvals for this chat', access.overrides?.session?.mode === 'full', true, () => {
              if (globalThis.confirm('Allow Unified to preauthorize tool and configuration approvals for this chat?')) change('access', 'full');
            }),
          ] : nothing}
        </chiso-ui-choice-section>
        ${this.error ? html`<chiso-ui-feedback local kind="error" density="compact">${this.error}<chiso-ui-button slot="action" size="small" @click=${() => void this.load(this.sessionId)}>Reload options</chiso-ui-button></chiso-ui-feedback>` : nothing}
      </chiso-ui-choice-picker>`;
  }
  private renderUnified(settings: Settings) {
    const model = settings.models.find(row => row.id === settings.model);
    const providerAvailable = (settings.providers || []).includes(settings.provider || '');
    const unavailable = (settings.provider && !providerAvailable) || (settings.model && !model);
    const summary = [model?.label || settings.model || 'Unified model', settings.effort].filter(Boolean).join(' · ');
    return html`${this.unifiedExecution(settings)}<chiso-ui-choice-picker class="picker model-picker" label="Provider, model and thinking" .summary=${summary} placement="above" appearance="plain" panel-align="right">
      <chiso-ui-choice-section heading="Provider">
        ${(settings.providers || []).map(value => this.choice(providerLabel(value), '', settings.provider === value, true, () => void this.load(this.sessionId, value)))}
      </chiso-ui-choice-section>
      <chiso-ui-choice-section heading="Model" separated>
        <chiso-ui-choice-list>
          ${settings.models.map(row => this.choice(row.label, row.id, settings.model === row.id, true, () => void this.select({ provider:settings.provider || '', model:row.id, effort:'' })))}
          ${!settings.models.length ? html`<chiso-ui-feedback local kind="empty" density="compact">${providerAvailable ? 'No available models for this provider.' : 'Choose an available provider.'}</chiso-ui-feedback>` : nothing}
        </chiso-ui-choice-list>
      </chiso-ui-choice-section>
      ${model?.efforts.length ? html`<chiso-ui-choice-section heading="Thinking" separated>
        ${['', ...model.efforts].map(value => this.choice(value || 'Default', '', settings.effort === value, true, () => void this.select({ provider:settings.provider || '', model:model.id, effort:value })))}
      </chiso-ui-choice-section>` : nothing}
      ${settings.unifiedConfiguration?.nextModel ? html`<chiso-ui-feedback local kind="empty" density="compact">Saved for next message: ${settings.unifiedConfiguration.nextModel}</chiso-ui-feedback>` : nothing}
      ${unavailable ? html`<chiso-ui-feedback local kind="error" density="compact">The saved Unified choice is unavailable.</chiso-ui-feedback>` : nothing}
      ${this.error ? html`<chiso-ui-feedback local kind="error" density="compact">${this.error}<chiso-ui-button slot="action" size="small" @click=${() => void this.load(this.sessionId)}>Reload options</chiso-ui-button></chiso-ui-feedback>` : nothing}
    </chiso-ui-choice-picker>`;
  }
  override render() {
    const s = this.settings;
    if (!s) return this.error ? html`<chiso-ui-feedback local class="load-feedback" kind="error" density="compact">${this.error}<chiso-ui-button slot="action" size="small" @click=${() => void this.load(this.sessionId)}>Retry</chiso-ui-button></chiso-ui-feedback>` : nothing;
    if (this.harness === 'amplifier-unified') return html`${this.savedSettings && !this.loading ? html`<span class="saved-hint" role="status">Saved controls · Reconnect to change settings.</span>` : nothing}${this.renderUnified(s)}`;
    const model = s.models.find(item => item.id === s.model);
    const models = model ? s.models : s.model ? [{ id:s.model, label:s.model, efforts:[] }, ...s.models] : s.models;
    const efforts = model?.efforts || [];
    const effortIndex = Math.max(0, efforts.indexOf(s.effort || model?.defaultEffort || efforts[0]));
    const permission = s.permission || 'full-permission';
    const mode = s.mode || 'agent';
    return html`${this.savedSettings && !this.loading ? html`<span class="saved-hint" role="status">Saved controls · Reconnect to change settings.</span>` : nothing}
      ${this.harness === 'amplifier' ? this.modePicker(s) : html`
      <chiso-ui-choice-picker class="picker permission-picker" label="Permission and mode" .summary=${`${permissionLabels[permission]}${mode === 'plan' ? ' · Plan' : ''}`} placement="above" appearance="plain" panel-align="left">
        <chiso-ui-choice-section heading="Permission">
          ${(['read-only','workspace-write','full-permission'] as const).map(value => this.choice(permissionLabels[value], permissionHints[value], permission === value, s.permissions.includes(value), () => void this.select({ permission:value, ...(this.harness === 'claude' ? { mode:value === 'read-only' ? 'plan' : 'agent' } : {}) })))}
        </chiso-ui-choice-section>
        <chiso-ui-choice-section heading="Mode" separated>
          ${this.choice('Agent', 'Work with the selected permission', mode === 'agent', s.modes.includes('agent') && (this.harness !== 'claude' || permission !== 'read-only'), () => void this.select({ mode:'agent' }))}
          ${this.choice('Plan', 'Explore and prepare a plan', mode === 'plan', s.modes.includes('plan') && (this.harness !== 'claude' || permission === 'read-only'), () => void this.select({ mode:'plan' }))}
        </chiso-ui-choice-section>
        ${this.error ? html`<chiso-ui-feedback local kind="error" density="compact">${this.error}</chiso-ui-feedback>` : nothing}
      </chiso-ui-choice-picker>`}
      <chiso-ui-choice-picker class="picker model-picker" label="Provider, model and thinking" .summary=${model?.label || s.model || this.harness} placement="above" appearance="plain" panel-align="right">
        ${this.harness === 'amplifier' ? html`
          <chiso-ui-choice-section heading="Bundle">${(s.bundles || []).map(value => this.choice(value, '', s.bundle === value, true, () => void this.select({ bundle:value })))}</chiso-ui-choice-section>
          <chiso-ui-choice-section heading="Provider" separated>${(s.providers || []).map(value => this.choice(providerLabel(value), '', s.provider === value, true, () => void this.select({ provider:value })))}</chiso-ui-choice-section>
        ` : html`<chiso-ui-choice-section heading="Provider" .description=${`${this.harness === 'codex' ? 'OpenAI' : this.harness === 'claude' ? 'Anthropic' : 'Configured in agent'} · managed by ${this.harness}`}></chiso-ui-choice-section>`}
        <chiso-ui-choice-section heading="Model" separated>
          <chiso-ui-choice-list>${models.length ? models.map(item => this.choice(item.label, item.id, s.model === item.id, true, () => void this.select({ model:item.id, effort:item.defaultEffort || '' }))) : html`<chiso-ui-feedback local kind="empty" density="compact">No models advertised by this harness.</chiso-ui-feedback>`}</chiso-ui-choice-list>
        </chiso-ui-choice-section>
        ${efforts.length > 1 ? html`<chiso-ui-choice-section separated><chiso-ui-range-field label="Thinking" accessible-label="Thinking effort" .min=${0} .max=${efforts.length - 1} .value=${effortIndex} .valueLabels=${efforts} .minLabel=${efforts[0]} .maxLabel=${efforts[efforts.length - 1]} ?disabled=${this.savedSettings || this.loading || this.turnBusy} @change=${(event:Event) => void this.select({ effort:efforts[(event.target as ChisoUIRangeField).value] })}></chiso-ui-range-field></chiso-ui-choice-section>` : nothing}
        ${this.error ? html`<chiso-ui-feedback local kind="error" density="compact">${this.error}</chiso-ui-feedback>` : nothing}
      </chiso-ui-choice-picker>`;
  }
}

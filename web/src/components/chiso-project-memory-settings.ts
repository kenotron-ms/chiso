import { NotificationErrors } from '../lib/notification-errors.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import '../ui/switch.js';
import '../ui/select.js';
import '../ui/button.js';
import '../ui/text-field.js';
import { apiPath } from '../lib/base-path.js';

type LensSpec = { id:string; name:string; purpose:string; audience:string; keep:string[]; skip:string[]; pageTypes:string[]; updateRules:string[]; parentPreset?:string };
type CaptureSettings = { enabled: boolean; lens: string; revision: number; processor?:string; lensSpec?:LensSpec };
type ProcessorState = { defaultAI:{harness:string; provider:string; model?:string; effort?:string}; lenses:LensSpec[]; adopted:boolean; learningQualified:boolean; reason:string; runs:{status:string; harness:string; model?:string; finishedAt?:string}[] };
type DreamRun = {
  id: string; at: string; status: string; error?: string; revision?: number;
  processor?:{harness:string; provider:string; model:string; effort?:string};
  diff: { baseRevision: number; lensRevision: number; edits: {path: string; before: string; after: string}[] };
};
type DreamState = { enabled: boolean; provider: string; intervalHours: number; next: string; runs: DreamRun[] };
type ChatSettings = { excluded: boolean };

async function memorySettings<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const request: RequestInit = { method };
  if (body) {
    request.headers = { 'Content-Type': 'application/json' };
    request.body = JSON.stringify(body);
  }
  const response = await fetch(apiPath(path), request);
  if (response.status === 409) throw new Error('Settings changed elsewhere. Reload before saving.');
  if (!response.ok) throw new Error('Could not access memory settings. Try again.');
  return response.json() as Promise<T>;
}

@customElement('chiso-project-memory-settings')
export class ChisoProjectMemorySettings extends LitElement {
  private readonly notificationErrors = new NotificationErrors(this);
  static styles = css`
    :host { display: block; overflow: auto; height: 100%; }
    section { padding: var(--ui-space-6); }
    h2 { margin-top: 0; font-size: var(--ui-text-xl); }
    .fields { display: grid; gap: var(--ui-space-5); justify-items: start; }
    chiso-ui-select { justify-self: stretch; max-width: 68ch; }
    .lens-purpose { max-width: 68ch; margin: 0; }
    .outline { margin: 0; padding-inline-start: var(--ui-space-6); }
    .processor { max-width: 68ch; }
    .chat { margin-top: var(--ui-space-7); }
    .heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--ui-space-5); }
    a { color: inherit; }
    .dream { margin-top: var(--ui-space-7); border-top: 1px solid var(--ui-border); padding-top: var(--ui-space-5); }
    .actions { display: flex; flex-wrap: wrap; gap: var(--ui-space-3); }
    .run { width: 100%; min-width: 0; }
    summary { cursor: pointer; overflow-wrap: anywhere; }
    pre { white-space: pre-wrap; overflow-wrap: anywhere; padding: var(--ui-space-3); margin: 0; }
    .diff-label { margin: var(--ui-space-3) 0 0; font-weight: 600; }
    .before { border-inline-start: 3px solid var(--ui-text-muted); }
    .after { border-inline-start: 3px solid var(--ui-accent); }

  `;

  @property() projectId = '';
  @property() sessionId = '';
  @state() private settings?: CaptureSettings;
  @state() private dream?: DreamState;
  @state() private processor?: ProcessorState;
  @state() private chat?: ChatSettings;
  @state() private pending = true;
  @state() private error = '';
  @state() private notice = '';
  @state() private hasLearnedPages = false;
  private dreamPoll?: ReturnType<typeof setTimeout>;

  override disconnectedCallback() {
    clearTimeout(this.dreamPoll);
    super.disconnectedCallback();
  }

  private pollDream() {
    clearTimeout(this.dreamPoll);
    if (!this.isConnected || !this.dream?.runs.some(run=>run.status==='running')) return;
    this.dreamPoll=setTimeout(()=>{
      void memorySettings<DreamState>(this.dreamURL).then(dream=>{
        this.dream=dream;
        this.pollDream();
      }).catch(()=>{ this.error='Could not refresh dreaming. Reload settings to check the existing run.'; });
    },2000);
  }

  private get projectURL() {
    return `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory-settings`;
  }

  private get dreamURL() {
    return `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory-dream`;
  }

  private get processorURL() {
    return `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory-processor`;
  }

  private updateDream(body: object) {
    return this.saveSettings(async () => {
      this.dream = await memorySettings<DreamState>(this.dreamURL, 'POST', body);
      this.pollDream();
    });
  }

  private get learnedURL() {
    return apiPath(`/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory/learned`);
  }

  private get chatURL() {
    return `/api/sdk-chats/${encodeURIComponent(this.sessionId)}/memory-settings`;
  }

  protected firstUpdated() {
    void this.load();
  }

  private async load() {
    this.pending = true;
    this.error = '';
    try {
      [this.settings, this.chat, this.hasLearnedPages, this.dream, this.processor] = await Promise.all([
        memorySettings<CaptureSettings>(this.projectURL),
        this.sessionId ? memorySettings<ChatSettings>(this.chatURL) : undefined,
        fetch(this.learnedURL, { method: 'HEAD' }).then(response => response.ok, () => false),
        memorySettings<DreamState>(this.dreamURL),
        memorySettings<ProcessorState>(this.processorURL),
      ]);
      this.pollDream();
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.pending = false;
    }
  }

  private async saveSettings(save: () => Promise<void>) {
    this.pending = true;
    this.error = '';
    this.notice = '';
    try {
      await save();
      this.notice = 'Saved';
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.pending = false;
    }
  }

  private renderDream(dream: DreamState) {
    return html`<div class="dream fields">
      <h3>Dreaming</h3>
      <chiso-ui-switch label="Enable dreaming" .checked=${dream.enabled} ?disabled=${this.pending}
        @change=${(event: CustomEvent<{checked: boolean}>) => { this.dream = {...dream, enabled: event.detail.checked}; }}></chiso-ui-switch>
      <p>Reviews up to 128 eligible pages with your default AI and project lens. Changes stay in a proposal until you promote them.</p>
      ${dream.enabled && dream.provider !== 'default' ? html`<p>Save dreaming settings to use your default AI. Your previous local-only schedule is paused.</p>` : nothing}
      <chiso-ui-text-field label="Schedule interval in hours" description="Enter 0 for manual runs only."
        .value=${String(dream.intervalHours)} ?disabled=${this.pending}
        @input=${(event: Event) => {
          this.dream = {...dream, intervalHours: Number((event.currentTarget as HTMLElement & {value: string}).value)};
        }}></chiso-ui-text-field>
      <div class="actions">
        <chiso-ui-button size="small" ?disabled=${this.pending}
          @click=${() => void this.updateDream({action: 'configure', enabled: dream.enabled, provider: 'default', intervalHours: dream.intervalHours})}>Save dreaming settings</chiso-ui-button>
        <chiso-ui-button size="small" variant="secondary" ?disabled=${this.pending || !dream.enabled || dream.provider !== 'default' || dream.runs.some(run=>run.status==='running')}
          @click=${() => void this.updateDream({action: 'run'})}>Run now</chiso-ui-button>
      </div>
      ${dream.runs.map(run => html`<details class="run">
        <summary>${new Date(run.at).toLocaleString()} · ${run.status.replaceAll('-', ' ')} · ${run.diff.edits?.length ?? 0} ${(run.diff.edits?.length ?? 0)===1 ? 'change' : 'changes'}</summary>
        ${run.error ? html`<p role="alert">${run.error}</p>` : nothing}
        ${run.processor ? html`<p>AI: ${run.processor.harness}${run.processor.model ? ` · ${run.processor.model}` : ''}${run.processor.effort ? ` · ${run.processor.effort}` : ''}</p>` : nothing}
        <p>Knowledge revision ${run.diff.baseRevision} · Lens revision ${run.diff.lensRevision}
          ${run.revision ? html` · Committed revision ${run.revision}` : nothing}</p>
        ${(run.diff.edits ?? []).map(edit => html`<details><summary>${edit.path}</summary>
          <p class="diff-label">Before</p>
          <pre class="before" aria-label="Before">${edit.before}</pre>
          <p class="diff-label">After</p>
          <pre class="after" aria-label="After">${edit.after}</pre>
        </details>`)}
        ${run.status === 'ready' || run.status === 'promoted' ? html`
          <chiso-ui-button size="small" variant="secondary" ?disabled=${this.pending}
            @click=${() => void this.updateDream({action: run.status === 'ready' ? 'promote' : 'rollback', runId: run.id})}
            >${run.status === 'ready' ? 'Promote changes' : 'Roll back changes'}</chiso-ui-button>` : nothing}
      </details>`)}
    </div>`;
  }

  protected render() {
    const settings = this.settings;
    const chat = this.chat;
    const currentDefinition = !!settings?.lensSpec && !this.processor?.lenses.some(lens=>JSON.stringify(lens)===JSON.stringify(settings.lensSpec));
    return html`<section aria-labelledby="memory-heading">
      <div class="heading">
        <h2 id="memory-heading">Project memory</h2>
        ${this.hasLearnedPages ? html`<a href=${this.learnedURL} download>Download learned pages</a>` : nothing}
      </div>
      ${this.error ? html`<p role="alert">${this.error}</p>
        <chiso-ui-button size="small" variant="secondary" ?disabled=${this.pending}
          @click=${() => void this.load()}>Reload settings</chiso-ui-button>` : nothing}
      ${!settings && this.pending ? html`<p role="status">Loading settings…</p>` : nothing}
      ${settings ? html`<div class="fields">
        <chiso-ui-switch label="Capture from completed sessions" .checked=${settings.enabled} ?disabled=${this.pending}
          @change=${(event: CustomEvent<{ checked: boolean }>) => {
            this.settings = {...settings, enabled: event.detail.checked};
          }}></chiso-ui-switch>
        ${this.processor ? html`
          <chiso-ui-select label="Knowledge lens" .value=${currentDefinition ? 'current-definition' : settings.lensSpec?.id || 'legacy-custom'}
            description="Choose what this project's knowledge base should remember and how it should organize it."
            .options=${[
              ...this.processor.lenses.map(lens => ({value:lens.id, label:lens.name})),
              ...(currentDefinition || !settings.lensSpec ? [{value:currentDefinition ? 'current-definition' : 'legacy-custom',label:settings.lensSpec ? `Current: ${settings.lensSpec.name}` : 'Existing custom lens'}] : []),
            ]} ?disabled=${this.pending} @change=${(event:Event) => {
              const id=(event.currentTarget as HTMLElement & {value:string}).value;
              const lens=this.processor?.lenses.find(entry=>entry.id===id);
              if (lens) this.settings={...settings,lensSpec:lens};
            }}></chiso-ui-select>
          <p class="lens-purpose">${settings.lensSpec?.purpose || 'Your existing custom lens is preserved. Selecting a preset replaces it only when you save.'}</p>
          ${settings.lensSpec ? html`<ul class="outline" aria-label="Knowledge page outline">${settings.lensSpec.pageTypes.map(page=>html`<li>${page}</li>`)}</ul>` : nothing}
          <chiso-ui-button size="small" variant="secondary" ?disabled=${this.pending}
            @click=${()=>this.dispatchEvent(new CustomEvent('kb-lens-chat',{bubbles:true,composed:true,detail:{projectId:this.projectId,prompt:`Help me customize this project's knowledge lens, starting from ${settings.lensSpec?.name || 'my existing custom lens'}. Review the available presets and saved lenses with me. Work with me on what to keep, who the KB is for, what to exclude, and the page outline. Show a small example using selected KB pages before saving. Save a custom version only when I ask; keep capture and the active lens unchanged. This design chat is excluded from project memory.`}}))}>Customize in chat</chiso-ui-button>
          <div class="processor">
            <p>Using your default AI: <strong>${this.processor.defaultAI.harness}${this.processor.defaultAI.model ? ` · ${this.processor.defaultAI.model}` : ''}</strong>.</p>
            <p>Change the default in AI settings. Saving uses that choice for future learning jobs.</p>
            ${this.processor.reason ? html`<p role="status">${this.processor.reason}</p>` : nothing}
            ${this.processor.runs?.[0] ? html`<p role="status">Last learning: ${this.processor.runs[0].status.replaceAll('-',' ')}${this.processor.runs[0].model ? ` · ${this.processor.runs[0].model}` : ''}.</p>` : nothing}
          </div>` : nothing}
        <chiso-ui-button size="small" ?disabled=${this.pending || !settings.lens.trim()}
          @click=${() => void this.saveSettings(async () => {
            this.settings = await memorySettings<CaptureSettings>(this.projectURL, 'PUT', {...settings, processor:'default'});
            this.processor = await memorySettings<ProcessorState>(this.processorURL);
          })}>Save project settings</chiso-ui-button>
      </div>` : nothing}
      ${chat ? html`<chiso-ui-switch class="chat" label="Do not remember this chat" .checked=${chat.excluded}
        ?disabled=${this.pending}
        @change=${(event: CustomEvent<{checked: boolean}>) => {
          const control = event.currentTarget as HTMLElement & {checked: boolean};
          const excluded = event.detail.checked;
          void this.saveSettings(async () => {
            try {
              this.chat = await memorySettings<ChatSettings>(this.chatURL, 'PATCH', { excluded });
            } catch (error) {
              control.checked = chat.excluded;
              throw error;
            }
          });
        }}></chiso-ui-switch>` : nothing}
      ${this.dream ? this.renderDream(this.dream) : nothing}
      <p role="status">${this.notice}</p>
    </section>`;
  }
}

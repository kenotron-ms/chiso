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
    h3 { margin: 0; font-size: var(--ui-text-lg); }
    p { margin: 0; line-height: 1.5; }
    .helper { color: var(--ui-text-muted); font-size: var(--ui-text-sm); max-width: 68ch; }
    .group { display: grid; gap: var(--ui-space-5); margin-top: var(--ui-space-8); }
    .group > chiso-ui-button { justify-self: start; }
    .scope { border-top: 1px solid var(--ui-border); padding-top: var(--ui-space-6); }
    .setting-row { display: flex; flex-wrap: wrap; gap: var(--ui-space-4); align-items: baseline; }
    details { min-width: 0; }
    details > summary { padding-block: var(--ui-space-3); }
    .project-actions { margin-top: var(--ui-space-6); }
    .fields { display: grid; gap: var(--ui-space-5); justify-items: start; }
    chiso-ui-select { justify-self: stretch; max-width: 68ch; }
    .lens-purpose { max-width: 68ch; margin: 0; }
    .outline { margin: 0; padding-inline-start: var(--ui-space-6); }
    .processor { max-width: 68ch; }
    .heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--ui-space-5); }
    a { color: inherit; }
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
  private savedProject = '';
  private savedDream = '';
  private dreamGeneration = 0;

  private get projectDirty() { return !!this.settings && JSON.stringify(this.settings) !== this.savedProject; }
  private dreamConfiguration(dream: DreamState) {
    return JSON.stringify({enabled:dream.enabled,provider:dream.provider,intervalHours:dream.intervalHours});
  }
  private get dreamDirty() { return !!this.dream && this.dreamConfiguration(this.dream) !== this.savedDream; }
  private harnessName(id: string) {
    return ({claude:'Claude Code',codex:'Codex','amplifier-unified':'Amplifier',opencode:'OpenCode',deepseek:'DeepSeek Harness',copilot:'GitHub Copilot',antigravity:'Antigravity'} as Record<string,string>)[id] || id;
  }
  private learningStatus(status: string) {
    return ({committed:'Learning completed',running:'Learning in progress','blocked-default-capability':'Learning paused','model-failed':'Learning could not finish','publication-rejected':'Learning needs a fresh snapshot','input-too-large':'Learning source exceeded its size limit'} as Record<string,string>)[status] || status.replaceAll('-',' ');
  }
  private prose(markdown: string) { return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim(); }

  override disconnectedCallback() {
    clearTimeout(this.dreamPoll);
    this.dreamGeneration++;
    super.disconnectedCallback();
  }

  private pollDream() {
    clearTimeout(this.dreamPoll);
    if (!this.isConnected || !this.dream?.runs.some(run=>run.status==='running')) return;
    this.dreamPoll=setTimeout(()=>{
      const generation=this.dreamGeneration;
      void memorySettings<DreamState>(this.dreamURL).then(dream=>{
        if (!this.isConnected || generation!==this.dreamGeneration) return;
        const draft=this.dream;
        const dirty=this.dreamDirty;
        this.dream=dirty && draft ? {...dream,enabled:draft.enabled,provider:draft.provider,intervalHours:draft.intervalHours} : dream;
        if (!dirty) this.savedDream=this.dreamConfiguration(dream);
        this.pollDream();
      }).catch(()=>{ if (this.isConnected && generation===this.dreamGeneration) this.error='Could not refresh dreaming. Reload settings to check the existing run.'; });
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
    clearTimeout(this.dreamPoll);
    this.dreamGeneration++;
    return this.saveSettings(async () => {
      this.dream = await memorySettings<DreamState>(this.dreamURL, 'POST', body);
      if ('action' in body && body.action==='configure') this.savedDream=this.dreamConfiguration(this.dream);
      this.pollDream();
    }, 'action' in body && body.action==='configure' ? 'Dreaming settings saved' : 'Dreaming request recorded');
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
    clearTimeout(this.dreamPoll);
    this.dreamGeneration++;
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
      this.savedProject=JSON.stringify(this.settings);
      this.savedDream=this.dream ? this.dreamConfiguration(this.dream) : '';
      this.pollDream();
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.pending = false;
    }
  }

  private async saveSettings(save: () => Promise<void>, success = 'Project settings saved') {
    this.pending = true;
    this.error = '';
    this.notice = '';
    try {
      await save();
      this.notice = success;
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.pending = false;
    }
  }

  private renderRun(run: DreamRun) {
    const stale=run.status==='ready' && run.diff.lensRevision!==this.settings?.revision;
    const count=run.diff.edits?.length ?? 0;
    return html`<details class="run">
      <summary>${run.status==='ready' ? stale ? 'Outdated Dreaming proposal' : 'Dreaming proposal' : run.status.replaceAll('-',' ')} · ${count} ${count===1 ? 'change' : 'changes'}${run.status==='ready' && !stale ? ' to review' : ''}</summary>
      <p class="helper">${new Date(run.at).toLocaleString()}</p>
      ${run.error ? html`<p role="alert">${run.error}</p>` : nothing}
      ${stale ? html`<p class="helper">Project settings changed after this proposal. Run dreaming again before promoting changes.</p>` : nothing}
      ${(run.diff.edits ?? []).map(edit=>html`<details><summary>${edit.path}</summary>
        <p class="diff-label">Before</p><pre class="before" aria-label="Before">${this.prose(edit.before)}</pre>
        <p class="diff-label">After</p><pre class="after" aria-label="After">${this.prose(edit.after)}</pre>
        <details><summary>Full Markdown and metadata</summary><pre>${edit.after}</pre></details>
      </details>`)}
      <details><summary>Run details</summary>
        ${run.processor ? html`<p>AI: ${this.harnessName(run.processor.harness)}${run.processor.model ? ` · ${run.processor.model}` : ''}${run.processor.effort ? ` · ${run.processor.effort}` : ''}</p>` : nothing}
        <p>Knowledge revision ${run.diff.baseRevision} · Lens revision ${run.diff.lensRevision}${run.revision ? ` · Published revision ${run.revision}` : ''}</p>
      </details>
      ${run.status==='ready' || run.status==='promoted' ? html`<chiso-ui-button size="small" variant="secondary" ?disabled=${this.pending || stale}
        @click=${()=>void this.updateDream({action:run.status==='ready' ? 'promote' : 'rollback',runId:run.id})}>${run.status==='ready' ? 'Promote changes' : 'Roll back changes'}</chiso-ui-button>` : nothing}
    </details>`;
  }

  private renderDream(dream: DreamState) {
    const featured=dream.runs.find(run=>run.status==='running' || run.status==='ready' && run.diff.lensRevision===this.settings?.revision) || dream.runs[0];
    const history=dream.runs.filter(run=>run!==featured);
    const needsAdoption=dream.enabled && dream.provider!=='default';
    return html`<div class="group scope">
      <h3>Dreaming</h3>
      <chiso-ui-switch label="Enable dreaming" .checked=${dream.enabled} ?disabled=${this.pending}
        @change=${(event:CustomEvent<{checked:boolean}>)=>{this.dream={...dream,enabled:event.detail.checked};}}></chiso-ui-switch>
      <p class="helper">Consolidate project knowledge into changes you review before applying.</p>
      ${needsAdoption ? html`<p>Save dreaming settings to use your default AI. Your previous local-only schedule is paused.</p>` : nothing}
      <details><summary>${dream.intervalHours===0 ? 'Manual only' : `Every ${dream.intervalHours} hours`} · Edit schedule</summary>
        <chiso-ui-text-field label="Schedule interval in hours" description="Enter 0 for manual runs only."
          .value=${String(dream.intervalHours)} ?disabled=${this.pending} @input=${(event:Event)=>{
            this.dream={...dream,intervalHours:Number((event.currentTarget as HTMLElement & {value:string}).value)};
          }}></chiso-ui-text-field>
      </details>
      <div class="actions">
        <chiso-ui-button size="small" ?disabled=${this.pending || !this.dreamDirty && !needsAdoption}
          @click=${()=>void this.updateDream({action:'configure',enabled:dream.enabled,provider:'default',intervalHours:dream.intervalHours})}>Save dreaming settings</chiso-ui-button>
        <chiso-ui-button size="small" variant="secondary" ?disabled=${this.pending || this.dreamDirty || !dream.enabled || dream.provider!=='default' || dream.runs.some(run=>run.status==='running')}
          @click=${()=>void this.updateDream({action:'run'})}>Run now</chiso-ui-button>
        ${this.dreamDirty ? html`<chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending}
          @click=${()=>{this.dream={...dream,...JSON.parse(this.savedDream)};}}>Discard dreaming changes</chiso-ui-button>` : nothing}
      </div>
      ${this.dreamDirty ? html`<p class="helper" role="status">Unsaved dreaming settings</p>` : nothing}
      ${dream.runs[0]?.error ? html`<p role="alert">Latest dreaming attempt: ${dream.runs[0].error}</p>` : nothing}
      ${featured ? this.renderRun(featured) : nothing}
      ${history.length ? html`<details><summary>Run history (${history.length})</summary>${history.map(run=>this.renderRun(run))}</details>` : nothing}
    </div>`;
  }

  protected render() {
    const settings = this.settings;
    const chat = this.chat;
    const currentDefinition = !!settings?.lensSpec && !this.processor?.lenses.some(lens=>JSON.stringify(lens)===JSON.stringify(settings.lensSpec));
    return html`<section aria-labelledby="memory-heading">
      <div class="heading">
        <h2 id="memory-heading">Memory settings</h2>
        ${this.hasLearnedPages ? html`<a href=${this.learnedURL} download>Download learned pages</a>` : nothing}
      </div>
      ${this.error ? html`<p role="alert">${this.error}</p>
        <chiso-ui-button size="small" variant="secondary" ?disabled=${this.pending}
          @click=${() => void this.load()}>Reload settings</chiso-ui-button>` : nothing}
      ${!settings && this.pending ? html`<p role="status">Loading settings…</p>` : nothing}
      ${settings ? html`<div>
        <div class="group"><h3>Learning</h3>
        <chiso-ui-switch label="Learn from this project" .checked=${settings.enabled} ?disabled=${this.pending}
          @change=${(event: CustomEvent<{ checked: boolean }>) => {
            this.settings = {...settings, enabled: event.detail.checked};
          }}></chiso-ui-switch>
        <p class="helper">Learn from eligible feedback and Work outcomes. Chat exclusions apply.</p></div>
        ${this.processor ? html`<div class="group">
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
          ${settings.lensSpec ? html`<details><summary>Example pages</summary><ul class="outline" aria-label="Knowledge page outline">${settings.lensSpec.pageTypes.map(page=>html`<li>${page}</li>`)}</ul></details>` : nothing}
          <chiso-ui-button size="small" variant="secondary" ?disabled=${this.pending || this.projectDirty || this.dreamDirty}
            @click=${()=>this.dispatchEvent(new CustomEvent('kb-lens-chat',{bubbles:true,composed:true,detail:{projectId:this.projectId,prompt:`Help me customize this project's knowledge lens, starting from ${settings.lensSpec?.name || 'my existing custom lens'}. Review the available presets and saved lenses with me. Work with me on what to keep, who the KB is for, what to exclude, and the page outline. Show a small example using selected KB pages before saving. Save a custom version only when I ask; keep capture and the active lens unchanged. This design chat is excluded from project memory.`}}))}>Customize in chat</chiso-ui-button>
          ${this.projectDirty || this.dreamDirty ? html`<p class="helper">Save or discard pending changes before customizing in chat.</p>` : nothing}
          </div><div class="group processor scope">
            <div class="setting-row"><h3>Default AI</h3><span>${this.harnessName(this.processor.defaultAI.harness)}${this.processor.defaultAI.model ? ` · ${this.processor.defaultAI.model}` : ''}</span></div>
            <p class="helper">Learning and dreaming use your default AI. Change it in AI settings.</p>
            ${this.processor.reason ? html`<p role="status">${this.processor.reason}</p>` : nothing}
            ${this.processor.runs?.[0] ? html`<details><summary>${this.learningStatus(this.processor.runs[0].status)}</summary>
              <p>${this.processor.runs[0].model || 'No model response recorded'}${this.processor.runs[0].finishedAt ? ` · ${new Date(this.processor.runs[0].finishedAt!).toLocaleString()}` : ''}</p>
            </details>` : nothing}
          </div>` : nothing}
        <div class="actions project-actions">
        <chiso-ui-button size="small" ?disabled=${this.pending || !settings.lens.trim() || !this.projectDirty && !!this.processor?.adopted}
          @click=${() => void this.saveSettings(async () => {
            this.settings = await memorySettings<CaptureSettings>(this.projectURL, 'PUT', {...settings, processor:'default'});
            this.savedProject=JSON.stringify(this.settings);
            this.processor = await memorySettings<ProcessorState>(this.processorURL);
          })}>Save project settings</chiso-ui-button>
          ${this.projectDirty ? html`<chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending}
            @click=${()=>{this.settings=JSON.parse(this.savedProject) as CaptureSettings;}}>Discard changes</chiso-ui-button>` : nothing}
        </div>
        ${this.projectDirty ? html`<p class="helper" role="status">Unsaved project settings</p>` : nothing}
      </div>` : nothing}
      ${chat ? html`<div class="group scope"><h3>This chat</h3><chiso-ui-switch label="Do not remember this chat" .checked=${chat.excluded}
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
          }, 'Chat privacy saved');
        }}></chiso-ui-switch><p class="helper">Only this conversation. Changes are saved immediately.</p></div>` : nothing}
      ${this.dream ? this.renderDream(this.dream) : nothing}
      <p role="status">${this.notice}</p>
    </section>`;
  }
}

import { NotificationErrors } from '../lib/notification-errors.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import '../ui/switch.js';
import '../ui/text-area.js';
import '../ui/button.js';
import '../ui/text-field.js';
import { apiPath } from '../lib/base-path.js';

type CaptureSettings = { enabled: boolean; lens: string; revision: number; learningModel?: string };
type DreamRun = {
  id: string; at: string; status: string; error?: string; revision?: number;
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
    chiso-ui-text-area { justify-self: stretch; }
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
  @state() private chat?: ChatSettings;
  @state() private pending = true;
  @state() private error = '';
  @state() private notice = '';
  @state() private hasLearnedPages = false;

  private get projectURL() {
    return `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory-settings`;
  }

  private get dreamURL() {
    return `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory-dream`;
  }

  private updateDream(body: object) {
    return this.saveSettings(async () => {
      this.dream = await memorySettings<DreamState>(this.dreamURL, 'POST', body);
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
      [this.settings, this.chat, this.hasLearnedPages, this.dream] = await Promise.all([
        memorySettings<CaptureSettings>(this.projectURL),
        this.sessionId ? memorySettings<ChatSettings>(this.chatURL) : undefined,
        fetch(this.learnedURL, { method: 'HEAD' }).then(response => response.ok, () => false),
        memorySettings<DreamState>(this.dreamURL),
      ]);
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
      <p>Processor: Local. Reviews up to 128 learned pages using the project lens.</p>
      <chiso-ui-text-field label="Schedule interval in hours" description="Enter 0 for manual runs only."
        .value=${String(dream.intervalHours)} ?disabled=${this.pending}
        @input=${(event: Event) => {
          this.dream = {...dream, intervalHours: Number((event.currentTarget as HTMLElement & {value: string}).value)};
        }}></chiso-ui-text-field>
      <div class="actions">
        <chiso-ui-button size="small" ?disabled=${this.pending}
          @click=${() => void this.updateDream({action: 'configure', enabled: dream.enabled, provider: 'local', intervalHours: dream.intervalHours})}>Save dreaming settings</chiso-ui-button>
        <chiso-ui-button size="small" variant="secondary" ?disabled=${this.pending || !dream.enabled || dream.provider !== 'local'}
          @click=${() => void this.updateDream({action: 'run'})}>Run now</chiso-ui-button>
      </div>
      ${dream.runs.map(run => html`<details class="run">
        <summary>${new Date(run.at).toLocaleString()} · ${run.status.replaceAll('-', ' ')} · ${run.diff.edits?.length ?? 0} changes</summary>
        ${run.error ? html`<p role="alert">${run.error}</p>` : nothing}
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
        <chiso-ui-text-field label="Learning model (Claude Code)" .value=${settings.learningModel || ''}
          description="Background extraction uses your Claude Code connection. Leave empty to pause learning."
          ?disabled=${this.pending} @input=${(event: Event) => {
            this.settings = {...settings, learningModel: (event.currentTarget as HTMLElement & {value: string}).value};
          }}></chiso-ui-text-field>
        <chiso-ui-text-area label="Lens (Markdown)" .rows=${10} .value=${settings.lens} ?disabled=${this.pending}
          description="Describe what to learn, what to skip, and how evidence should guide future agents."
          @input=${(event: Event) => {
            this.settings = {...settings, lens: (event.currentTarget as HTMLElement & {value: string}).value};
          }}></chiso-ui-text-area>
        <chiso-ui-button size="small" ?disabled=${this.pending || !settings.lens.trim()}
          @click=${() => void this.saveSettings(async () => {
            this.settings = await memorySettings<CaptureSettings>(this.projectURL, 'PUT', settings);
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

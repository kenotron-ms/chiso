import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import '../ui/switch.js';
import '../ui/text-area.js';
import '../ui/button.js';
import { apiPath } from '../lib/base-path.js';

type CaptureSettings = { enabled: boolean; lens: string; revision: number };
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

@customElement('mux-project-memory-settings')
export class MuxProjectMemorySettings extends LitElement {
  static styles = css`
    :host { display: block; overflow: auto; height: 100%; }
    section { padding: var(--ui-space-6); }
    h2 { margin-top: 0; font-size: var(--ui-text-xl); }
    .fields { display: grid; gap: var(--ui-space-5); justify-items: start; }
    mux-ui-text-area { justify-self: stretch; }
    .chat { margin-top: var(--ui-space-7); }
    .heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--ui-space-5); }
    a { color: inherit; }
  `;

  @property() projectId = '';
  @property() sessionId = '';
  @state() private settings?: CaptureSettings;
  @state() private chat?: ChatSettings;
  @state() private pending = true;
  @state() private error = '';
  @state() private notice = '';
  @state() private hasLearnedPages = false;

  private get projectURL() {
    return `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory-settings`;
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
      [this.settings, this.chat, this.hasLearnedPages] = await Promise.all([
        memorySettings<CaptureSettings>(this.projectURL),
        this.sessionId ? memorySettings<ChatSettings>(this.chatURL) : undefined,
        fetch(this.learnedURL, { method: 'HEAD' }).then(response => response.ok, () => false),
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

  protected render() {
    const settings = this.settings;
    const chat = this.chat;
    return html`<section aria-labelledby="memory-heading">
      <div class="heading">
        <h2 id="memory-heading">Project memory</h2>
        ${this.hasLearnedPages ? html`<a href=${this.learnedURL} download>Download learned pages</a>` : nothing}
      </div>
      ${this.error ? html`<p role="alert">${this.error}</p>
        <mux-ui-button size="small" variant="secondary" ?disabled=${this.pending}
          @click=${() => void this.load()}>Reload settings</mux-ui-button>` : nothing}
      ${!settings && this.pending ? html`<p role="status">Loading settings…</p>` : nothing}
      ${settings ? html`<div class="fields">
        <mux-ui-switch label="Capture from completed sessions" .checked=${settings.enabled} ?disabled=${this.pending}
          @change=${(event: CustomEvent<{ checked: boolean }>) => {
            this.settings = {...settings, enabled: event.detail.checked};
          }}></mux-ui-switch>
        <mux-ui-text-area label="Lens (Markdown)" .rows=${10} .value=${settings.lens} ?disabled=${this.pending}
          description="List one phrase per bullet under Keep and Skip. Choose a type under Page type."
          @input=${(event: Event) => {
            this.settings = {...settings, lens: (event.currentTarget as HTMLElement & {value: string}).value};
          }}></mux-ui-text-area>
        <mux-ui-button size="small" ?disabled=${this.pending || !settings.lens.trim()}
          @click=${() => void this.saveSettings(async () => {
            this.settings = await memorySettings<CaptureSettings>(this.projectURL, 'PUT', settings);
          })}>Save project settings</mux-ui-button>
      </div>` : nothing}
      ${chat ? html`<mux-ui-switch class="chat" label="Do not remember this chat" .checked=${chat.excluded}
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
        }}></mux-ui-switch>` : nothing}
      <p role="status">${this.notice}</p>
    </section>`;
  }
}

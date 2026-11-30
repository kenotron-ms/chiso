import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';

type CaptureSettings = { enabled: boolean; lens: string; revision: number };
type ChatSettings = { excluded: boolean };

async function memorySettings<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(apiPath(path), {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 409) throw new Error('Settings changed elsewhere. Reload before saving.');
  if (!response.ok) throw new Error('Could not access memory settings. Try again.');
  return response.json() as Promise<T>;
}

@customElement('mux-project-memory-settings')
export class MuxProjectMemorySettings extends LitElement {
  static styles = css`
    :host { display: block; overflow: auto; height: 100%; }
    section { max-width: 44rem; margin: 0 auto; padding: 1rem; }
    h2 { margin-top: 0; font-size: 1rem; }
    label { display: block; margin-bottom: .75rem; }
    textarea {
      display: block; box-sizing: border-box; width: 100%; resize: vertical;
      min-height: 14rem; margin-top: .4rem; padding: .6rem;
      color: inherit; background: transparent; border: 1px solid var(--border, currentColor);
      border-radius: .35rem; font: inherit; line-height: 1.5;
    }
    fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
    .chat { margin-top: 1.25rem; }
    .heading { display: flex; align-items: baseline; justify-content: space-between; gap: .75rem; }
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
      ${settings ? html`<fieldset ?disabled=${this.pending}>
        <label><input type="checkbox" .checked=${settings.enabled}
          @change=${(event: Event) => { this.settings = {...settings, enabled: (event.target as HTMLInputElement).checked}; }}>
          Capture from completed sessions</label>
        <label>Lens (Markdown)
          <span>List one phrase per bullet under Keep and Skip. Choose a type under Page type.</span>
          <textarea spellcheck="false" .value=${settings.lens}
            @input=${(event: Event) => { this.settings = {...settings, lens: (event.target as HTMLTextAreaElement).value}; }}></textarea>
        </label>
        <mux-ui-button size="small" ?disabled=${this.pending || !settings.lens.trim()}
          @click=${() => void this.saveSettings(async () => {
            this.settings = await memorySettings<CaptureSettings>(this.projectURL, 'PUT', settings);
          })}>Save project settings</mux-ui-button>
      </fieldset>` : nothing}
      ${chat ? html`<label class="chat"><input type="checkbox" .checked=${chat.excluded} ?disabled=${this.pending}
        @change=${(event: Event) => {
          const input = event.target as HTMLInputElement;
          const excluded = input.checked;
          input.checked = chat.excluded;
          void this.saveSettings(async () => {
            this.chat = await memorySettings<ChatSettings>(this.chatURL, 'PATCH', { excluded });
          });
        }}> Do not remember this chat</label>` : nothing}
      <p role="status">${this.notice}</p>
    </section>`;
  }
}

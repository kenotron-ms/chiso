import { NotificationErrors } from '../lib/notification-errors.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { popupPresence } from '../lib/popup-presence.js';
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { BookOpen, Folder, X } from 'lucide';
import { apiPath } from '../lib/base-path.js';
import { icon } from '../lib/icons.js';
import type { MemorySource } from './chiso-memory.js';
import '../ui/button.js';
import '../ui/menu.js';

type LibrarySelection = { sources:string[]; useDefaults:boolean; hasProject:boolean };

@customElement('chiso-chat-library')
export class ChisoChatLibrary extends LitElement {
  private readonly notificationErrors = new NotificationErrors(this);
  @property() sessionId = '';
  @property({type:Boolean}) compact = false;
  @state() private open = false;
  private opening = 0;
  @state() private pending = false;
  @state() private ready = false;
  @state() private error = '';
  @state() private sources: MemorySource[] = [];
  @state() private selection: LibrarySelection = {sources:[],useDefaults:true,hasProject:false};

  static override styles = css`
    :host { display:flex; }
    chiso-ui-menu { --ui-menu-width:var(--ui-notification-history-width); width:min(var(--ui-notification-history-width),calc(100vw - var(--ui-space-8))); padding:var(--ui-space-5); }
    @media(max-width:700px) { chiso-ui-menu { width:100vw; } }
    .heading { display:flex; justify-content:space-between; align-items:center; }
    .description { color:var(--ui-text-muted); margin:0 0 var(--ui-space-3); }
    h2 { margin:0; font-size:var(--ui-text-lg); }
    ul { list-style:none; padding:0; margin:0; }
    li { border-bottom:1px solid var(--ui-border); }
    label { display:flex; align-items:center; min-height:var(--ui-control-lg); gap:var(--ui-space-3); cursor:pointer; }
    label span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    footer { display:flex; justify-content:space-between; flex-wrap:wrap; gap:var(--ui-space-2); margin-top:var(--ui-space-4); }
  `;

  private get selectionPath() { return apiPath(`/api/sdk-chats/${encodeURIComponent(this.sessionId)}/library`); }

  override connectedCallback() {
    super.connectedCallback();
    document.addEventListener('pointerdown', this.outside, true);
  }

  override disconnectedCallback() {
    document.removeEventListener('pointerdown', this.outside, true);
    super.disconnectedCallback();
  }

  private outside = (event: PointerEvent) => {
    const panel = this.renderRoot.querySelector('chiso-ui-menu');
    if (this.open && panel && !panel.hasAttribute('data-sheet') && !event.composedPath().includes(this)) {
      this.close(false);
    }
  };

  protected override willUpdate(changes: PropertyValues) {
    if (changes.has('sessionId')) this.close(false);
  }

  private async show() {
    const opening = this.opening;
    this.open = true;
    this.pending = true;
    this.ready = false;
    this.error = '';
    try {
      const [catalog, selection] = await Promise.all([fetch(apiPath('/api/sdk-memory')), fetch(this.selectionPath)]);
      if (!catalog.ok || !selection.ok) throw new Error('Library could not be loaded.');
      const [sources, selected] = await Promise.all([catalog.json(), selection.json()]);
      if (this.opening === opening) {
        this.sources = sources;
        this.selection = selected;
        this.ready = true;
      }
    } catch {
      if (this.opening === opening) this.error = 'Library could not be loaded.';
    } finally {
      if (this.opening === opening) this.pending = false;
    }
  }

  private toggle(id: string, event: Event) {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    const sources = this.selection.sources.filter(source => source !== id);
    if (checked) sources.push(id);
    this.selection = {...this.selection,sources,useDefaults:false};
  }

  private async save(useDefaults: boolean) {
    const opening = this.opening;
    this.pending = true;
    this.error = '';
    try {
      const response = await fetch(this.selectionPath, {
        method:'PUT',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({sources:useDefaults ? null : this.selection.sources}),
      });
      if (!response.ok) throw new Error('Selection could not be saved.');
      if (this.opening === opening) this.close();
    } catch {
      if (this.opening === opening) this.error = 'Selection could not be saved.';
    } finally {
      if (this.opening === opening) this.pending = false;
    }
  }

  private close(restoreFocus = true) {
    this.renderRoot.querySelector('chiso-ui-menu')?.releaseModalBackground();
    this.open = false;
    this.opening++;
    if (restoreFocus) this.renderRoot.querySelector('chiso-ui-button')?.focus();
  }

  protected override render() {
    const sources = this.selection.hasProject ? [{id:'project-memory',title:'Project memory'}, ...this.sources] : this.sources;
    return html`
      <chiso-ui-button icon-only variant="quiet" size=${this.compact ? 'large' : 'small'} accessible-label="Library" tooltip="Library" haspopup="dialog" .expanded=${this.open} @click=${() => this.open ? this.close() : void this.show()}>${icon(BookOpen,{size:this.compact ? 20 : 17})}</chiso-ui-button>
      ${popupPresence(this.open ? html`
        <chiso-ui-menu content label="Library" .reference=${this.renderRoot.querySelector('chiso-ui-button')} @menu-dismiss=${(event: CustomEvent) => {
          event.stopPropagation();
          this.close(event.detail?.restoreFocus !== false);
        }}>
          <section aria-busy=${String(this.pending)}>
            <div class="heading"><h2>Library</h2><chiso-ui-button icon-only variant="quiet" size="small" accessible-label="Close Library" @click=${() => this.close()}>${icon(X,{size:16})}</chiso-ui-button></div>
            <p class="description">Read access for this chat</p>
            ${this.error ? html`<p role="alert">${this.error}</p>` : nothing}
            ${!this.ready && this.pending ? html`<p role="status">Loading sources…</p>` : nothing}
            ${this.ready ? html`
              ${!sources.length ? html`<p>Add sources in Memory to use them in this chat.</p>` : nothing}
              <ul>
                ${sources.map(source => html`
                  <li><label>
                    <input type="checkbox" .checked=${this.selection.sources.includes(source.id)} ?disabled=${this.pending} @change=${(event: Event) => this.toggle(source.id,event)}>
                    <span title=${source.title || source.id}>${source.title || source.id}</span>${icon(source.id === 'project-memory' ? Folder : BookOpen,{size:16})}
                  </label></li>
                `)}
              </ul>
              <footer>
                <chiso-ui-button variant="quiet" ?disabled=${this.pending || this.selection.useDefaults} @click=${() => void this.save(true)}>Use defaults</chiso-ui-button>
                <chiso-ui-button variant="primary" ?disabled=${this.pending} @click=${() => void this.save(this.selection.useDefaults)}>Apply to chat</chiso-ui-button>
              </footer>
            ` : nothing}
          </section>
        </chiso-ui-menu>
      ` : nothing)}
    `;
  }
}

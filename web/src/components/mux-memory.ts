import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { BookOpen, FileText, Plus } from 'lucide';
import { apiPath } from '../lib/base-path.js';
import { icon } from '../lib/icons.js';
import '../ui/button.js';
import '../ui/screen-header.js';
import './mux-project-memory-settings.js';

export type MemorySource = { id:string; title:string; formatVersion:string; revision:number; pages?: {path:string; title:string}[] };

@customElement('mux-memory')
export class MuxMemory extends LitElement {
  @property({type:Boolean}) project = false;
  @property() projectId = '';
  @property() sessionId = '';
  @state() private settingsOpen = false;
  @property() remoteHost = '';
  @state() private sources: MemorySource[] = [];
  @state() private selected = '';
  @state() private pending = true;
  @state() private error = '';
  private request = 0;

  static override styles = css`
    :host { display:flex; flex-direction:column; height:100%; min-height:0; min-width:0; overflow:auto; }
    section { box-sizing:border-box; width:100%; max-width:var(--ui-page-content-width); margin-inline:auto; padding:var(--ui-space-6); }
    h2 { margin:0 0 var(--ui-space-4); font-size:var(--ui-text-lg); }
    .heading { display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-3); margin-bottom:var(--ui-space-3); }
    .heading h2 { margin:0; }
    ul { margin:0; padding:0; list-style:none; }
    li { border-bottom:1px solid var(--ui-border); }
    .source { display:flex; align-items:center; gap:var(--ui-space-3); width:100%; min-height:var(--ui-control-lg); color:inherit; background:none; border:0; text-align:start; font:inherit; cursor:pointer; }
    mux-ui-button.source::part(button) { justify-content:space-between; min-height:var(--ui-control-lg); }
    .name { text-align:start; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .source span { flex:1; }
    a.source { box-sizing:border-box; padding-inline:var(--ui-space-3); text-decoration:none; }
    .details { padding:var(--ui-space-4); }
    p { color:var(--ui-text-muted); }
    a { color:inherit; }
    input { display:none; }
  `;

  private get path() { return this.project ? `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory` : '/api/sdk-memory'; }

  protected override updated(changes: PropertyValues) {
    if (changes.has('project') || changes.has('projectId') || changes.has('remoteHost')) void this.load();
  }

  private async load() {
    const request = ++this.request;
    this.sources = [];
    this.error = '';
    this.pending = true;
    try {
      if (this.project && (!this.projectId || this.remoteHost)) return;
      const response = await fetch(apiPath(this.path));
      if (!response.ok) throw new Error('Memory sources could not be loaded.');
      const sources: MemorySource[] = await response.json();
      if (this.request === request) this.sources = sources;
    } catch (error) {
      if (this.request === request) this.error = String(error instanceof Error ? error.message : error);
    } finally {
      if (this.request === request) this.pending = false;
    }
  }

  private async addSource(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const id = crypto.randomUUID();
    this.pending = true;
    this.error = '';
    try {
      const response = await fetch(apiPath(`${this.path}/${id}?expected=0`), {method:'PUT', body:file});
      if (!response.ok) throw new Error((await response.text()).trim() || 'The source could not be added.');
      this.selected = id;
      await this.load();
    } catch (error) {
      this.error = String(error instanceof Error ? error.message : error);
      this.pending = false;
    }
  }

  protected override render() {
    if (this.project && this.settingsOpen) return html`
      <section><mux-ui-button size="small" variant="quiet" @click=${() => { this.settingsOpen = false; void this.load(); }}>Back to project memory</mux-ui-button></section>
      <mux-project-memory-settings .projectId=${this.projectId} .sessionId=${this.sessionId}></mux-project-memory-settings>
    `;
    const selected = this.sources.find(source => source.id === this.selected);
    const pages = this.sources.flatMap(source => (source.pages ?? []).map(page => ({source,page})));
    return html`
      ${this.project ? nothing : html`<mux-ui-screen-header heading="Memory" show-on-phone></mux-ui-screen-header>`}
      <section aria-busy=${String(this.pending)}>
        <div class="heading">
          <h2>${this.project ? 'Project memory' : 'Installed sources'}</h2>
          ${this.project ? this.projectId && !this.remoteHost ? html`
            <mux-ui-button size="small" variant="quiet" @click=${() => { this.settingsOpen = true; }}>Capture settings</mux-ui-button>
          ` : nothing : html`
            <mux-ui-button size="small" ?disabled=${this.pending} @click=${() => this.renderRoot.querySelector('input')?.click()}>${icon(Plus,{size:16})} Add source</mux-ui-button>
            <input type="file" accept=".zip,application/zip" @change=${this.addSource}>
          `}
        </div>
        ${this.error ? html`<p role="alert">${this.error}</p>` : nothing}
        ${this.pending ? html`<p role="status">Loading memory…</p>` : nothing}
        ${!this.pending && !this.error && !(this.project ? pages.length : this.sources.length) ? html`<p>${this.project ? this.remoteHost ? 'Open this project on its host to view its memory.' : 'No project memory pages yet.' : 'Add an OKF archive to start your library.'}</p>` : nothing}
        <ul>
          ${this.project ? pages.map(({source,page}) => html`
            <li><a class="source" href=${apiPath(`${this.path}/${encodeURIComponent(source.id)}?${new URLSearchParams({revision:String(source.revision),page:page.path})}`)} target="_blank" rel="noopener">
              ${icon(FileText,{size:16})}<span class="name" title=${page.title || page.path}>${page.title || page.path}</span>
            </a></li>
          `) : this.sources.map(source => html`
            <li><mux-ui-button class="source" variant="quiet" full-width toggle .pressed=${source.id === this.selected} @click=${() => { this.selected = source.id; }}>
              <span class="name" title=${source.title || source.id}>${source.title || source.id}</span>${icon(BookOpen,{size:16})}
            </mux-ui-button></li>
          `)}
        </ul>
        ${selected ? html`<div class="details">
          <p>Revision ${selected.revision}${selected.formatVersion ? ` · OKF ${selected.formatVersion}` : ''}</p>
          <a href=${apiPath(`${this.path}/${encodeURIComponent(selected.id)}?revision=${selected.revision}`)}>Download archive</a>
        </div>` : nothing}
      </section>
    `;
  }
}

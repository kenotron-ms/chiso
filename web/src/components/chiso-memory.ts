import { NotificationErrors } from '../lib/notification-errors.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { popupPresence } from '../lib/popup-presence.js';
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { BookOpen, ChevronDown, FileText, Folder, GitFork, Package, Plus, X } from 'lucide';
import { apiPath } from '../lib/base-path.js';
import { icon } from '../lib/icons.js';
import '../ui/button.js';
import '../ui/dialog.js';
import '../ui/menu.js';
import '../ui/switch.js';
import '../ui/text-field.js';
import '../ui/screen-header.js';
import './chiso-project-memory-settings.js';
import './chiso-knowledge-bases.js';
import './chiso-folder-picker.js';

export type MemorySource = { id:string; title:string; formatVersion:string; revision:number; pages?: {path:string; title:string}[] };

type SourceReview = {
  createIndex?: boolean;
  file: File;
  source: MemorySource & { digest: string; markdown?: {path:string; text:string}[] };
  location?: string;
  revision?: string;
  id?: string;
  expected?: number;
  unchanged?: boolean;
};

type CatalogEntry = { title: string; version: string; url: string; digest: string };

@customElement('chiso-memory')
export class ChisoMemory extends LitElement {
  private readonly notificationErrors = new NotificationErrors(this);
  @property({type:Boolean}) project = false;
  @property() projectId = '';
  @property() sessionId = '';
  @state() private settingsOpen = false;
  @property() remoteHost = '';
  @property() reviewFolder = '';
  @state() private sources: MemorySource[] = [];
  @state() private selected = '';
  @state() private pending = true;
  @state() private error = '';
  @state() private preview?: SourceReview;
  @state() private addingSource = false;
  @state() private localFolder = '';
  @state() private sourceKind?: 'local' | 'github' | 'advanced';
  @state() private sharing = false;
  @state() private shareBundle = '';
  @state() private shareReview?: { url: string; digest: string; source: MemorySource; pages: string[] };
  @state() private publication?: { url: string; digest: string };
  @state() private catalog?: CatalogEntry[];
  @state() private updatingSource?: MemorySource;
  @state() private removeSource?: MemorySource;
  private request = 0;
  private sourceTrigger?: HTMLElement;
  private readonly closeMenuOutside = (event: PointerEvent) => {
    const menuAnchor = this.renderRoot.querySelector('.add-source');
    if (this.addingSource && !this.sourceKind && menuAnchor && !event.composedPath().includes(menuAnchor)) {
      this.cancelSource(false);
    }
  };

  override connectedCallback() {
    super.connectedCallback();
    document.addEventListener('pointerdown', this.closeMenuOutside);
  }

  override disconnectedCallback() {
    document.removeEventListener('pointerdown', this.closeMenuOutside);
    super.disconnectedCallback();
  }

  static override styles = css`
    :host { display:flex; flex-direction:column; height:100%; min-height:0; min-width:0; overflow:auto; }
    section { box-sizing:border-box; width:100%; max-width:var(--ui-page-content-width); margin-inline:auto; padding:var(--ui-space-6); }
    h2 { margin:0 0 var(--ui-space-4); font-size:var(--ui-text-lg); }
    .heading { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:var(--ui-space-3); margin-bottom:var(--ui-space-3); }
    .heading h2 { margin:0; }
    ul { margin:0; padding:0; list-style:none; }
    li { border-bottom:1px solid var(--ui-border); }
    .source { display:flex; align-items:center; gap:var(--ui-space-3); width:100%; min-height:var(--ui-control-lg); color:inherit; background:none; border:0; text-align:start; font:inherit; cursor:pointer; }
    chiso-ui-button.source::part(button) { justify-content:space-between; min-height:var(--ui-control-lg); }
    .name { text-align:start; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .source span { flex:1; }
    a.source { box-sizing:border-box; padding-inline:var(--ui-space-3); text-decoration:none; }
    .details { padding:var(--ui-space-4); }
    p { color:var(--ui-text-muted); }
    a { color:inherit; }
    input[type=file] { display:none; }
    form, label { display:grid; gap:var(--ui-space-2); }
    form { margin-block:var(--ui-space-4); }
    .add-source { position:relative; }
    chiso-ui-dialog::part(surface) { overflow:auto; overscroll-behavior:contain; }
    .acquisition { padding:var(--ui-space-6); }
    .acquisition [role=alert] { color:var(--ui-danger-text); overflow-wrap:anywhere; }
    .source-options summary { cursor:pointer; padding-block:var(--ui-space-3); }
    .source-options chiso-ui-switch { margin-top:var(--ui-space-3); }
    @media (max-width:700px) {
      .acquisition { padding-bottom:calc(var(--ui-space-6) + env(safe-area-inset-bottom)); }
    }
    .acquisition .heading { flex-wrap:nowrap; margin-bottom:var(--ui-space-6); }
    .acquisition .heading h2 { font-size:var(--ui-text-xl); }
    .source-identity {
      display:flex; align-items:center; gap:var(--ui-space-4);
      padding-block:var(--ui-space-4); border-bottom:1px solid var(--ui-border);
    }
    .source-identity p { margin:var(--ui-space-1) 0 0; }
    .source-icon {
      display:grid; place-items:center; flex:none;
      width:var(--ui-control-lg); height:var(--ui-control-lg);
      border-radius:var(--ui-radius-lg); color:var(--ui-accent);
      background:color-mix(in srgb,var(--ui-accent) 12%,var(--ui-surface-raised));
    }
    .acquisition chiso-folder-picker { margin-bottom:var(--ui-space-5); }
    .repository-location { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--ui-space-2); }
    .source-actions { display:flex; justify-content:flex-end; flex-wrap:wrap; gap:var(--ui-space-3); margin-top:var(--ui-space-5); }
    .review-file summary { padding-block:var(--ui-space-2); cursor:pointer; overflow-wrap:anywhere; }
    .source-location, .source-identity strong, pre { overflow-wrap:anywhere; }
    .name { min-width:0; }
    .source .source-glyph { flex:none; color:var(--ui-text-muted); }
    pre { white-space:pre-wrap; }
    .page-choice { display:flex; align-items:center; }
  `;

  private get path() { return this.project ? `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory` : '/api/sdk-memory'; }

  protected override updated(changes: PropertyValues) {
    if (changes.has('preview') && this.preview) {
      this.renderRoot.querySelector<HTMLElement>('.acquisition h2')?.focus();
    }
    const fromFiles = changes.has('reviewFolder') && !!this.reviewFolder && !this.project;
    if (fromFiles) {
      this.localFolder = this.reviewFolder;
      this.addingSource = true;
      this.sourceKind = 'local';
    }
    if (changes.has('project') || changes.has('projectId') || changes.has('remoteHost')) {
      this.sharing = false;
      this.shareReview = undefined;
      this.shareBundle = '';
      void this.load().then(() => { if (fromFiles && !this.error) void this.resolveFolder(); });
    } else if (fromFiles) {
      void this.resolveFolder();
    }
  }

  private async load(preserveSources = false) {
    const request = ++this.request;
    if (!preserveSources) this.sources = [];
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

  private async resolveGitHub(event: SubmitEvent) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget as HTMLFormElement);
    const repo = String(fields.get('repo')).trim();
    const ref = String(fields.get('ref')).trim() || 'main';
    const folder = String(fields.get('folder')).trim();
    const query = new URLSearchParams({repo, ref, folder, connected:String(!!this.renderRoot.querySelector('chiso-ui-switch')?.checked)});
    const location = folder ? `${repo}/${folder}` : repo;
    await this.resolveSource('github', query, location, `${repo.toLowerCase()}/${folder.replace(/^\/+|\/+$/g, '')}`);
  }

  private async resolveFolder() {
    if (!this.localFolder) return;
    await this.resolveSource('folder', new URLSearchParams({path:this.localFolder}), this.localFolder, this.localFolder.replace(/\/+$/, ''));
  }

  private async resolveSource(kind: 'folder' | 'github', query: URLSearchParams, location: string, identity: string) {
    if (this.pending) return;
    this.error = '';
    this.pending = true;
    try {
      const response = await fetch(apiPath(`/api/sdk-memory/${kind}?${query}`), {method:'POST'});
      if (!response.ok) throw new Error((await response.text()).trim());
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${kind}:${identity}`));
      const id = `source-${kind}-` + Array.from(new Uint8Array(digest).slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
      const expected = this.sources.find(source => source.id === id)?.revision ?? 0;
      await this.previewArchive(new File([await response.blob()], location), {
        location, id, expected, createIndex: kind === 'folder' && response.headers.get('X-Chiso-Create-Index') === 'true', revision:response.headers.get('X-Memory-Revision') ?? undefined,
      });
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.pending = false;
    }
  }

  private async previewSource(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) await this.previewArchive(file);
  }

  private async previewReference(event: Event) {
    event.preventDefault();
    if (this.pending) return;
    const fields = new FormData(event.currentTarget as HTMLFormElement);
    await this.loadReference(String(fields.get('url')), String(fields.get('digest')), fields.has('connectedGitHub'));
  }

  private async loadReference(url: string, digest: string, connectedGitHub = false) {
    this.preview = undefined;
    this.pending = true;
    this.error = '';
    try {
      const response = await fetch(apiPath('/api/sdk-memory/reference'), {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({url, digest, connectedGitHub}),
      });
      if (!response.ok) throw new Error((await response.text()).trim());
      await this.previewArchive(new File([await response.blob()], 'Referenced archive.zip'));
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.pending = false;
    }
  }

  private async loadCatalog(event: Event) {
    event.preventDefault();
    if (this.pending) return;
    const fields = new FormData(event.currentTarget as HTMLFormElement);
    this.catalog = undefined;
    this.pending = true;
    this.error = '';
    try {
      const response = await fetch(apiPath('/api/sdk-memory/catalog'), {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({url:fields.get('catalog')}),
      });
      if (!response.ok) throw new Error((await response.text()).trim());
      this.catalog = await response.json();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.pending = false;
    }
  }

  private async previewArchive(file: File, details?: Omit<SourceReview, 'file' | 'source' | 'unchanged'>) {
    this.preview = undefined;
    this.pending = true;
    this.error = '';
    try {
      const response = await fetch(apiPath(details ? '/api/sdk-memory/preview?markdown=true' : '/api/sdk-memory/preview'), {method:'POST', body:file});
      if (!response.ok) throw new Error((await response.text()).trim() || 'The archive could not be previewed.');
      const source = await response.json() as SourceReview['source'];
      let unchanged = false;
      if (details?.id && details.expected && !details.createIndex) {
        const installed = await fetch(apiPath(`${this.path}/${details.id}?revision=${details.expected}&digest=true`), {method:'HEAD'});
        unchanged = installed.ok && installed.headers.get('X-Chiso-Memory-Digest') === source.digest;
      }
      this.preview = {file, source, ...details, unchanged};
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.pending = false;
    }
  }

  private async addSource() {
    const preview = this.preview;
    if (!preview || preview.unchanged || this.pending) return;
    const id = this.updatingSource?.id ?? preview.id ?? crypto.randomUUID();
    const expected = this.updatingSource?.revision ?? preview.expected ?? 0;
    this.pending = true;
    this.error = '';
    try {
      if (preview.createIndex && preview.location) {
        const query = new URLSearchParams({path:preview.location, initialize:preview.source.digest});
        const init = await fetch(apiPath(`/api/sdk-memory/folder?${query}`), {method:'POST'});
        if (!init.ok) throw new Error((await init.text()).trim() || 'Could not create index.md');
      }
      const response = await fetch(apiPath(`${this.path}/${id}?expected=${expected}&digest=${encodeURIComponent(preview.source.digest)}`), {method:'PUT', body:preview.file});
      if (!response.ok) throw new Error((await response.text()).trim() || 'The source could not be added.');
      this.selected = id;
      await this.load(true);
      const refreshError = this.error;
      this.cancelSource();
      this.error = refreshError;
    } catch (error) {
      this.error = String(error instanceof Error ? error.message : error);
      this.pending = false;
    }
  }

  private async uninstallSource() {
    const source = this.removeSource;
    if (!source || this.pending) return;
    this.pending = true;
    this.error = '';
    try {
      const response = await fetch(apiPath(`${this.path}/${encodeURIComponent(source.id)}?expected=${source.revision}`), {method:'DELETE'});
      if (!response.ok) throw new Error((await response.text()).trim() || 'The source could not be removed.');
      this.removeSource = undefined;
      this.selected = '';
      await this.load();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.pending = false;
    }
  }

  private async reviewShare(event: Event) {
    event.preventDefault();
    if (this.pending) return;
    const source = this.sources.find(entry => entry.id === this.shareBundle);
    if (!source) return;
    const pages = new FormData(event.currentTarget as HTMLFormElement).getAll('page').map(String);
    if (pages.length === 0) {
      this.error = 'Select at least one page.';
      return;
    }
    const request = this.request;
    const query = new URLSearchParams({revision:String(source.revision)});
    for (const page of pages) query.append('select', page);
    const url = apiPath(`${this.path}/${encodeURIComponent(source.id)}?${query}`);
    this.pending = true;
    this.error = '';
    this.shareReview = undefined;
    this.publication = undefined;
    try {
      const response = await fetch(url, {method:'HEAD'});
      const digest = response.headers.get('X-Chiso-Memory-Digest');
      if (!response.ok || !digest) throw new Error('The selected archive could not be prepared.');
      if (request === this.request) this.shareReview = {url, digest, source, pages};
    } catch (error) {
      if (request === this.request) this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (request === this.request) this.pending = false;
    }
  }

  private async publishShare(event: Event) {
    event.preventDefault();
    const review = this.shareReview;
    if (!review || this.pending) return;
    const fields = new FormData(event.currentTarget as HTMLFormElement);
    const request = this.request;
    this.pending = true;
    this.error = '';
    this.publication = undefined;
    try {
      const response = await fetch(apiPath(`${this.path}/${encodeURIComponent(review.source.id)}/publish`), {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          repository:fields.get('repository'), visibility:fields.get('visibility'), branch:fields.get('branch') ?? '',
          revision:review.source.revision, pages:review.pages, digest:review.digest,
        }),
      });
      if (!response.ok) throw new Error((await response.text()).trim());
      const receipt = await response.json();
      if (request === this.request) this.publication = receipt;
    } catch (error) {
      if (request === this.request) this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (request === this.request) this.pending = false;
    }
  }

  private renderShare() {
    const source = this.sources.find(entry => entry.id === this.shareBundle);
    const review = this.shareReview;
    return html`
      <form @submit=${this.reviewShare} @change=${() => { this.shareReview = undefined; }}>
        <label>Bundle
          <select .value=${this.shareBundle} ?disabled=${this.pending} @change=${(event: Event) => {
            this.shareBundle = (event.currentTarget as HTMLSelectElement).value;
          }}>
            <option value="">Choose a bundle</option>
            ${this.sources.filter(entry => entry.pages?.length).map(entry => html`
              <option value=${entry.id} ?selected=${entry.id === this.shareBundle}>${entry.title || entry.id}</option>
            `)}
          </select>
        </label>
        ${source ? html`
          <fieldset ?disabled=${this.pending}>
            <legend>Pages to share</legend>
            ${source.pages?.map(page => html`<label class="page-choice"><input type="checkbox" name="page" .value=${page.path}> ${page.title || page.path}</label>`)}
          </fieldset>
          <div><button type="submit" ?disabled=${this.pending}>Review selection</button></div>
        ` : nothing}
      </form>
      ${review ? html`<div class="details">
        <h2>Selected archive</h2>
        <p>${review.source.title || review.source.id} · Revision ${review.source.revision}</p>
        <p style="overflow-wrap:anywhere">${review.digest}</p>
        <ul>${review.pages.map(page => html`<li>${page}</li>`)}</ul>
        <a href=${review.url}>Download selected archive</a>
        <form @submit=${this.publishShare}>
          <label>GitHub repository <input name="repository" placeholder="owner/repository" required></label>
          <label>GitHub branch <input name="branch" placeholder="Default branch"></label>
          <label>Repository visibility
            <select name="visibility" required>
              <option value="">Choose visibility</option>
              <option value="private">Private</option>
              <option value="public">Public</option>
            </select>
          </label>
          <div><button type="submit" ?disabled=${this.pending}>Publish selected archive to GitHub</button></div>
        </form>
        <form @submit=${this.publishShare}>
          <input type="hidden" name="repository" value="s3">
          <input type="hidden" name="visibility" value="private">
          <div><button type="submit" ?disabled=${this.pending}>Publish to configured private S3 storage</button></div>
        </form>
        ${this.publication ? html`<p role="status">Published. Share this reference and its SHA-256 receipt.</p>
          <p style="overflow-wrap:anywhere">${this.publication.url}</p>` : nothing}
      </div>` : nothing}
    `;
  }

  private cancelSource(restoreFocus = true) {
    this.preview = undefined;
    this.addingSource = false;
    this.sourceKind = undefined;
    this.localFolder = '';
    this.catalog = undefined;
    this.updatingSource = undefined;
    this.error = '';
    const trigger = this.sourceTrigger;
    this.sourceTrigger = undefined;
    if (restoreFocus) void this.updateComplete.then(() => trigger?.focus({preventScroll:true}));
  }

  private sourceHeading(title: string) {
    return html`<div class="heading">
      <h2 tabindex="-1">${title}</h2>
      <chiso-ui-button size="small" variant="quiet" icon-only accessible-label="Close source" ?disabled=${this.pending} @click=${() => this.cancelSource()}>${icon(X,{size:16})}</chiso-ui-button>
    </div>`;
  }

  protected override render() {
    if(this.project)return html`<chiso-knowledge-bases .projectId=${this.projectId} .remoteHost=${this.remoteHost}></chiso-knowledge-bases>`;
    if (this.project && this.settingsOpen) return html`
      <section><chiso-ui-button size="small" variant="quiet" @click=${() => { this.settingsOpen = false; void this.load(); }}>Back to project memory</chiso-ui-button></section>
      ${keyed(`${this.projectId}:${this.sessionId}`, html`<chiso-project-memory-settings .projectId=${this.projectId} .sessionId=${this.sessionId}></chiso-project-memory-settings>`)}
    `;
    const fileCount = this.preview?.source.markdown?.length ?? this.preview?.source.pages?.length ?? 0;
    const sourceStage = !this.project && this.addingSource && !!this.sourceKind;
    const title = this.preview ? 'Review source'
      : this.sourceKind === 'local' ? 'Add local folder'
      : this.sourceKind === 'github' ? 'Add GitHub repository'
      : this.updatingSource ? `Update ${this.updatingSource.title || this.updatingSource.id}`
      : 'Advanced sources';
    const selected = this.sources.find(source => source.id === this.selected);
    const pages = this.sources.flatMap(source => (source.pages ?? []).map(page => ({source,page})));
    return html`
      ${this.project ? nothing : html`<chiso-ui-screen-header context="screen" heading="Memory" with-title-icon><span slot="title-icon">${icon(BookOpen, {size:18})}</span></chiso-ui-screen-header>`}
      <section aria-busy=${String(this.pending)}>
        <div class="heading">
          <h2>${this.project ? 'Project memory' : 'Installed sources'}</h2>
          ${this.project ? this.projectId && !this.remoteHost ? html`
            <div>
              ${pages.length ? html`<chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => {
                this.sharing = !this.sharing;
                this.shareReview = undefined;
              }}>Share pages</chiso-ui-button>` : nothing}
              <chiso-ui-button size="small" variant="quiet" @click=${() => { this.settingsOpen = true; }}>Capture settings</chiso-ui-button>
            </div>
          ` : nothing : html`
            <div class="add-source">
              <chiso-ui-button size="small" haspopup="menu" expandable .expanded=${this.addingSource && !this.sourceKind} ?disabled=${this.pending} @click=${(event: Event) => {
                this.sourceTrigger = event.currentTarget as HTMLElement;
                this.addingSource = !this.addingSource;
                this.sourceKind = undefined;
                this.preview = undefined;
                this.updatingSource = undefined;
              }}>${icon(Plus,{size:16})} Add source ${icon(ChevronDown,{size:14})}</chiso-ui-button>
              ${popupPresence(this.addingSource && !this.sourceKind ? html`
                <chiso-ui-menu label="Source type" @menu-dismiss=${(event: CustomEvent<{restoreFocus:boolean}>) => {
                  this.cancelSource(event.detail.restoreFocus);
                }}>
                  <chiso-ui-menu-item @click=${() => { this.sourceKind = 'local'; }}>${icon(Folder,{size:16})} Local folder</chiso-ui-menu-item>
                  <chiso-ui-menu-item @click=${() => { this.sourceKind = 'github'; }}>${icon(GitFork,{size:16})} GitHub repository</chiso-ui-menu-item>
                  <chiso-ui-menu-item @click=${() => { this.sourceKind = 'advanced'; }}>Advanced sources</chiso-ui-menu-item>
                </chiso-ui-menu>
              ` : nothing)}
            </div>

          `}
        </div>
        ${!sourceStage && this.error ? html`<p role="alert">${this.error}</p>` : nothing}
        ${this.project && this.sharing ? this.renderShare() : nothing}
        ${!sourceStage && this.pending ? html`<p role="status">Loading memory…</p>` : nothing}
        ${(sourceStage || (!this.pending && !this.error)) && !(this.project ? pages.length : this.sources.length) ? html`<p>${this.project ? this.remoteHost ? 'Open this project on its host to view its memory.' : 'No project memory pages yet.' : 'Add a source to start your library.'}</p>` : nothing}
        <ul>
          ${this.project ? pages.map(({source,page}) => html`
            <li><a class="source" href=${apiPath(`${this.path}/${encodeURIComponent(source.id)}?${new URLSearchParams({revision:String(source.revision),page:page.path})}`)} target="_blank" rel="noopener">
              ${icon(FileText,{size:16})}<span class="name" title=${page.title || page.path}>${page.title || page.path}</span>
            </a></li>
          `) : this.sources.map(source => html`
            <li><chiso-ui-button class="source" variant="quiet" full-width toggle .pressed=${source.id === this.selected} @click=${() => { this.selected = source.id; }}>
              <span class="name" title=${source.title || source.id}>${source.title || source.id}</span>
              <span class="source-glyph">${icon(source.id.startsWith('source-folder-') ? Folder : source.id.startsWith('source-github-') ? GitFork : Package,{size:16})}</span>
            </chiso-ui-button></li>
          `)}
        </ul>
        ${selected ? html`<div class="details">
          <p>Revision ${selected.revision}${selected.formatVersion ? ` · OKF ${selected.formatVersion}` : ''}</p>
          <a href=${apiPath(`${this.path}/${encodeURIComponent(selected.id)}?revision=${selected.revision}`)}>Download archive</a>
          ${!this.project ? html`
            <chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${(event: Event) => {
              this.sourceTrigger = event.currentTarget as HTMLElement;
              this.updatingSource = selected;
              this.sourceKind = 'advanced';
              this.preview = undefined;
              this.addingSource = true;
              this.removeSource = undefined;
            }}>Update source</chiso-ui-button>
            <chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => { this.removeSource = selected; }}>Remove source</chiso-ui-button>
          ` : nothing}
          ${this.removeSource?.id === selected.id ? html`
            <p>Remove ${selected.title || selected.id} from the library?</p>
            <chiso-ui-button size="small" ?disabled=${this.pending} @click=${this.uninstallSource}>Confirm removal</chiso-ui-button>
            <chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => { this.removeSource = undefined; }}>Cancel</chiso-ui-button>
          ` : nothing}
        </div>` : nothing}
      </section>
      ${popupPresence(sourceStage ? html`
        <chiso-ui-dialog open size="compact" presentation="adaptive" .label=${title}
          .dismissable=${!this.pending} @dismiss=${() => this.cancelSource()}>
          <div class="acquisition">
            ${this.sourceHeading(title)}
            ${this.error ? html`<p role="alert">${this.error}</p>` : nothing}
            ${this.pending ? html`<p role="status">${this.preview ? 'Adding source…' : 'Preparing source…'}</p>` : nothing}
            ${this.sourceKind === 'local' && !this.preview ? html`
                <chiso-folder-picker inline .value=${this.localFolder} @folder-selected=${(event: CustomEvent<{path: string}>) => {
                  this.localFolder = event.detail.path;
                }}></chiso-folder-picker>
                <div class="source-actions">
                  <chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => this.cancelSource()}>Cancel</chiso-ui-button>
                  <chiso-ui-button size="small" variant="primary" ?disabled=${!this.localFolder || this.pending} @click=${this.resolveFolder}>Preview source</chiso-ui-button>
                </div>
            ` : nothing}
            ${this.sourceKind === 'github' && !this.preview ? html`
                <form class="source-form" id="memory-github-form" @submit=${this.resolveGitHub}>
                  <chiso-ui-text-field name="repo" label="Repository" placeholder="owner/repository" required></chiso-ui-text-field>
                  <details class="source-options">
                    <summary>Repository options</summary>
                    <div class="repository-location">
                      <chiso-ui-text-field name="ref" label="Branch or ref" value="main"></chiso-ui-text-field>
                      <chiso-ui-text-field name="folder" label="Folder" placeholder="Repository root"></chiso-ui-text-field>
                    </div>
                    <chiso-ui-switch label="Use GitHub connection"></chiso-ui-switch>
                  </details>
                  <div class="source-actions">
                    <chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => this.cancelSource()}>Cancel</chiso-ui-button>
                    <chiso-ui-button size="small" variant="primary" ?disabled=${this.pending} @click=${() => this.renderRoot.querySelector<HTMLFormElement>('#memory-github-form')?.requestSubmit()}>Preview source</chiso-ui-button>
                  </div>
                </form>
            ` : nothing}
            ${!this.preview && this.sourceKind === 'advanced' ? html`
              <form @submit=${this.previewReference}>
                <label>Archive, manifest, GitHub or S3 reference <input type="text" name="url" required></label>
                <label>SHA-256 receipt (required for archives) <input name="digest" placeholder="sha256:…"></label>
                <label class="page-choice"><input type="checkbox" name="connectedGitHub"> Use GitHub connection for a private repository</label>
                <div>
                  <button type="submit" ?disabled=${this.pending}>Preview reference</button>
                  <chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => this.renderRoot.querySelector<HTMLInputElement>('input[type=file]')?.click()}>Choose archive</chiso-ui-button>
                  <input type="file" accept=".zip,application/zip" @change=${this.previewSource}>
                </div>
              </form>
              <form @submit=${this.loadCatalog}>
                <label>Team catalog URL <input type="url" name="catalog" required></label>
                <div><button type="submit" ?disabled=${this.pending}>Browse catalog</button></div>
              </form>
              ${this.catalog?.length === 0 ? html`<p>No bundles in this catalog.</p>` : nothing}
              ${this.catalog?.map(entry => html`
                <chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => this.loadReference(entry.url, entry.digest)}>
                  ${entry.title} · ${entry.version}
                </chiso-ui-button>
              `)}
            ` : nothing}
            ${this.preview ? html`
              <div class="source-identity">
                <span class="source-icon" aria-hidden="true">${icon(this.sourceKind === 'local' ? Folder : this.sourceKind === 'github' ? GitFork : Package,{size:20})}</span>
                <div>
                  <strong>${this.preview.source.title || this.preview.file.name}</strong>
                  <p class="source-location">${this.preview.location ?? 'OKF ' + this.preview.source.formatVersion}</p>
                  ${this.preview.revision ? html`<p class="source-location">Revision ${this.preview.revision}</p>` : nothing}
                </div>
              </div>
              ${this.preview.unchanged ? html`<p>This snapshot is already in Memory.</p>` : this.preview.expected ? html`<p>Updating this source keeps existing chat pins on their current revision.</p>` : nothing}
              <ul aria-label="Included pages">${this.preview.source.markdown?.map(page => html`
                <li class="review-file"><details><summary>${icon(FileText,{size:16})} ${page.path}</summary><pre>${page.text}</pre></details></li>
              `) ?? this.preview.source.pages?.map(page => html`<li>${icon(FileText,{size:16})} ${page.path}</li>`)}</ul>
              <p>${fileCount} Markdown ${fileCount === 1 ? 'file' : 'files'} · ${this.preview.createIndex ? "Creates index.md" : "Read only"}</p>
              <div class="source-actions">
                <chiso-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => this.cancelSource()}>Cancel</chiso-ui-button>
                <chiso-ui-button size="small" variant="primary" ?disabled=${this.pending || this.preview.unchanged} @click=${this.addSource}>${this.updatingSource || this.preview.expected ? 'Install new revision' : 'Add to Memory'}</chiso-ui-button>
              </div>
            ` : nothing}
          </div>
        </chiso-ui-dialog>
      ` : nothing)}
    `;
  }
}

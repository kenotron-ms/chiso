import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { BookOpen, FileText, Plus } from 'lucide';
import { apiPath } from '../lib/base-path.js';
import { icon } from '../lib/icons.js';
import '../ui/button.js';
import '../ui/screen-header.js';
import './mux-project-memory-settings.js';

export type MemorySource = { id:string; title:string; formatVersion:string; revision:number; pages?: {path:string; title:string}[] };

type CatalogEntry = { title: string; version: string; url: string; digest: string };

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
  @state() private preview?: { file: File; source: MemorySource & { digest: string } };
  @state() private addingSource = false;
  @state() private sharing = false;
  @state() private shareBundle = '';
  @state() private shareReview?: { url: string; digest: string; source: MemorySource; pages: string[] };
  @state() private publication?: { url: string; digest: string };
  @state() private catalog?: CatalogEntry[];
  @state() private updatingSource?: MemorySource;
  @state() private removeSource?: MemorySource;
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
    input[type=file] { display:none; }
    form, label { display:grid; gap:var(--ui-space-2); }
    form { margin-block:var(--ui-space-4); }
    .page-choice { display:flex; align-items:center; }
  `;

  private get path() { return this.project ? `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory` : '/api/sdk-memory'; }

  protected override updated(changes: PropertyValues) {
    if (changes.has('project') || changes.has('projectId') || changes.has('remoteHost')) {
      this.sharing = false;
      this.shareReview = undefined;
      this.shareBundle = '';
      void this.load();
    }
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

  private async previewArchive(file: File) {
    this.preview = undefined;
    this.pending = true;
    this.error = '';
    try {
      const response = await fetch(apiPath('/api/sdk-memory/preview'), {method:'POST', body:file});
      if (!response.ok) throw new Error((await response.text()).trim() || 'The archive could not be previewed.');
      this.preview = {file, source:await response.json()};
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.pending = false;
    }
  }

  private async addSource() {
    const preview = this.preview;
    if (!preview || this.pending) return;
    const id = this.updatingSource?.id ?? crypto.randomUUID();
    const expected = this.updatingSource?.revision ?? 0;
    this.pending = true;
    this.error = '';
    try {
      const response = await fetch(apiPath(`${this.path}/${id}?expected=${expected}&digest=${encodeURIComponent(preview.source.digest)}`), {method:'PUT', body:preview.file});
      if (!response.ok) throw new Error((await response.text()).trim() || 'The source could not be added.');
      this.preview = undefined;
      this.addingSource = false;
      this.updatingSource = undefined;
      this.selected = id;
      await this.load();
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
      const digest = response.headers.get('X-Muxterm-Memory-Digest');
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
            <div>
              ${pages.length ? html`<mux-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => {
                this.sharing = !this.sharing;
                this.shareReview = undefined;
              }}>Share pages</mux-ui-button>` : nothing}
              <mux-ui-button size="small" variant="quiet" @click=${() => { this.settingsOpen = true; }}>Capture settings</mux-ui-button>
            </div>
          ` : nothing : html`
            <mux-ui-button size="small" ?disabled=${this.pending} @click=${() => { this.addingSource = !this.addingSource; this.preview = undefined; this.updatingSource = undefined; }}>${icon(Plus,{size:16})} Add source</mux-ui-button>

          `}
        </div>
        ${this.error ? html`<p role="alert">${this.error}</p>` : nothing}
        ${this.project && this.sharing ? this.renderShare() : nothing}
        ${this.pending ? html`<p role="status">Loading memory…</p>` : nothing}
        ${!this.pending && !this.error && !(this.project ? pages.length : this.sources.length) ? html`<p>${this.project ? this.remoteHost ? 'Open this project on its host to view its memory.' : 'No project memory pages yet.' : 'Add an OKF archive to start your library.'}</p>` : nothing}
        ${!this.project && this.addingSource ? html`
          ${this.updatingSource ? html`<h2>Update ${this.updatingSource.title || this.updatingSource.id}</h2>` : nothing}
          <form @submit=${this.previewReference}>
            <label>Archive, manifest, GitHub or S3 reference <input type="text" name="url" required></label>
            <label>SHA-256 receipt (required for archives) <input name="digest" placeholder="sha256:…"></label>
            <label class="page-choice"><input type="checkbox" name="connectedGitHub"> Use GitHub connection for a private repository</label>
            <div>
              <button type="submit" ?disabled=${this.pending}>Preview reference</button>
              <mux-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => this.renderRoot.querySelector<HTMLInputElement>('input[type=file]')?.click()}>Choose archive</mux-ui-button>
              <input type="file" accept=".zip,application/zip" @change=${this.previewSource}>
            </div>
          </form>
          <form @submit=${this.loadCatalog}>
            <label>Team catalog URL <input type="url" name="catalog" required></label>
            <div><button type="submit" ?disabled=${this.pending}>Browse catalog</button></div>
          </form>
          ${this.catalog?.length === 0 ? html`<p>No bundles in this catalog.</p>` : nothing}
          ${this.catalog?.map(entry => html`
            <mux-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => this.loadReference(entry.url, entry.digest)}>
              ${entry.title} · ${entry.version}
            </mux-ui-button>
          `)}
        ` : nothing}
        ${this.preview ? html`<div class="details">
          <h2>${this.preview.source.title || this.preview.file.name}</h2>
          <p>OKF ${this.preview.source.formatVersion}</p>
          <p style="overflow-wrap:anywhere">${this.preview.source.digest}</p>
          <ul>${(this.preview.source.pages ?? []).map(page => html`<li>${page.title || page.path}</li>`)}</ul>
          <mux-ui-button size="small" ?disabled=${this.pending} @click=${this.addSource}>${this.updatingSource ? 'Install new revision' : 'Install archive'}</mux-ui-button>
          <mux-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => { this.preview = undefined; }}>Cancel</mux-ui-button>
        </div>` : nothing}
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
          ${!this.project ? html`
            <mux-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => {
              this.updatingSource = selected;
              this.preview = undefined;
              this.addingSource = true;
              this.removeSource = undefined;
            }}>Update source</mux-ui-button>
            <mux-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => { this.removeSource = selected; }}>Remove source</mux-ui-button>
          ` : nothing}
          ${this.removeSource?.id === selected.id ? html`
            <p>Remove ${selected.title || selected.id} from the library?</p>
            <mux-ui-button size="small" ?disabled=${this.pending} @click=${this.uninstallSource}>Confirm removal</mux-ui-button>
            <mux-ui-button size="small" variant="quiet" ?disabled=${this.pending} @click=${() => { this.removeSource = undefined; }}>Cancel</mux-ui-button>
          ` : nothing}
        </div>` : nothing}
      </section>
    `;
  }
}

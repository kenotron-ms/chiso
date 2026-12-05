import { popupPresence } from '../lib/popup-presence.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { ArrowLeft, Check, ChevronRight, Folder, Plus, X } from 'lucide';
import { icon } from '../lib/icons.js';
import { sdkChats, type FolderListing, type SDKProject } from '../lib/sdk-chats.js';
import '../ui/button.js';
import '../ui/dialog.js';
import '../ui/feedback.js';

// The folder API returns a cleaned path, or the closest existing parent.
function matchesFolderPath(requested: string, returned: string) {
  const parts: string[] = [];
  for (const part of requested.trim().split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return returned === `/${parts.join('/')}`;
}

@customElement('chiso-project-folder-dialog')
export class ChisoProjectFolderDialog extends LitElement {
  @property({ attribute: false }) onProject: (project: SDKProject) => void = () => {};
  @state() private selecting = false;
  private remoteHost = '';
  private returnFocus?: HTMLElement;
  @state() private folderDialogOpen = false;
  @state() private folderDialogListing?: FolderListing;
  @state() private folderDialogPath = '';
  @state() private folderDialogLoading = false;
  @state() private folderDialogError = '';
  private folderBrowseVersion = 0;
  @state() private showHiddenFolders = false;
  @state() private newFolderOpen = false;
  @state() private newFolderName = '';
  @state() private pendingFolder?: { path: string; name: string };

  static override styles = css`
    :host { display: contents; }
    chiso-ui-dialog::part(surface) { overflow:auto; }
    .folder-dialog { box-sizing:border-box; display:grid; grid-template-rows:auto auto auto minmax(0,1fr); gap:var(--ui-space-4); width:100%; max-height:min(80dvh,var(--ui-dialog-compact-max-height)); padding:var(--ui-space-6); color:var(--ui-text); }
    .folder-dialog h2 { margin:0; font-size:var(--ui-text-xl); font-weight:600; }
    .folder-dialog .folder-path { display:flex; gap:var(--ui-space-2); align-items:center; }
    .folder-dialog .folder-path input { box-sizing:border-box; flex:1; min-width:0; height:var(--ui-control-md); padding:0 var(--ui-space-4); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); color:var(--ui-text); font:inherit; font-size:var(--ui-text-sm); }
    .folder-dialog .folder-path input:focus-visible,.folder-dialog button:focus-visible { outline:2px solid var(--ui-focus); outline-offset:2px; }
    .folder-dialog .folder-up { display:grid; place-items:center; width:var(--ui-control-md); height:var(--ui-control-md); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); color:var(--ui-text); cursor:pointer; }
    .folder-dialog .folder-list-toolbar { display:flex; align-items:center; justify-content:space-between; min-height:var(--ui-control-sm); color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .folder-dialog .folder-new { display:flex; align-items:center; gap:var(--ui-space-2); min-height:var(--ui-control-sm); padding:0 var(--ui-space-3); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); color:var(--ui-text); font:inherit; font-size:var(--ui-text-sm); cursor:pointer; }
    .folder-dialog .folder-new:hover { background:var(--ui-surface-hover); }
    .folder-dialog .folder-new:disabled { opacity:.5; cursor:default; }
    .folder-dialog .folder-list { min-height:min(20dvh,var(--ui-folder-dialog-list-min-height)); max-height:min(46dvh,var(--ui-folder-dialog-list-max-height)); overflow:auto; padding:var(--ui-space-2); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-base); }
    .folder-dialog .folder-row { display:flex; align-items:center; gap:var(--ui-space-3); width:100%; min-height:var(--ui-control-md); padding:var(--ui-space-2) var(--ui-space-3); border:0; border-radius:var(--ui-radius-md); background:transparent; color:var(--ui-text); font:inherit; text-align:left; cursor:pointer; }
    .folder-dialog .folder-row:hover { background:var(--ui-surface-hover); }
    .folder-dialog .folder-row span { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .folder-dialog .folder-row svg { color:var(--ui-text-muted); }
    .folder-dialog .folder-row.editing { background:var(--ui-surface-hover); cursor:default; }
    .folder-dialog .folder-row.editing input { box-sizing:border-box; flex:1; min-width:0; height:var(--ui-control-sm); padding:0 var(--ui-space-2); border:1px solid var(--ui-focus); border-radius:var(--ui-radius-sm); background:var(--ui-surface-raised); color:var(--ui-text); font:inherit; }
    .folder-dialog .folder-row.editing input:focus { outline:0; }
    .folder-dialog .folder-row.editing button { display:grid; place-items:center; flex:none; width:var(--ui-control-sm); height:var(--ui-control-sm); padding:0; border:0; border-radius:var(--ui-radius-sm); background:transparent; color:var(--ui-text-muted); cursor:pointer; }
    .folder-dialog .folder-row.editing button:hover { background:var(--ui-surface-raised); color:var(--ui-text); }
    .folder-dialog .folder-empty { padding:var(--ui-space-5); color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .folder-dialog .folder-options { display:flex; align-items:center; min-height:var(--ui-control-sm); color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .folder-dialog .folder-options label { display:flex; flex-direction:row; align-items:center; gap:var(--ui-space-2); cursor:pointer; }
    .folder-dialog .folder-actions { display:flex; align-items:center; justify-content:flex-end; gap:var(--ui-space-3); padding-top:var(--ui-space-2); }
    @media (max-width:700px) {
      .folder-dialog { max-height:calc(100dvh - env(safe-area-inset-top) - var(--ui-space-8) - var(--ui-space-5)); padding:var(--ui-space-5); }
    }
  `;

  show(path = '', host = '', returnFocus?: HTMLElement) {
    if (this.folderDialogOpen) return;
    this.remoteHost = host;
    this.returnFocus = returnFocus;
    this.folderDialogOpen = true;
    this.folderDialogPath = path;
    this.showHiddenFolders = false;
    this.newFolderOpen = false;
    this.pendingFolder = undefined;
    void this.browseFolder(path, false);
  }

  private close() {
    const trigger = this.returnFocus;
    this.returnFocus = undefined;
    this.folderBrowseVersion++;
    this.folderDialogOpen = false;
    void this.updateComplete.then(() => trigger?.focus());
  }

  private validNewFolderName(name: string) {
    return !!name && name.length <= 80 && name !== '.' && name !== '..' && !/[\\/]/.test(name);
  }

  private async browseFolder(path: string, strict = true) {
    const version = ++this.folderBrowseVersion;
    const inputAtStart = this.folderDialogPath;
    this.pendingFolder = undefined;
    this.newFolderOpen = false;
    this.folderDialogListing = undefined;
    this.folderDialogLoading = true;
    this.folderDialogError = '';
    try {
      const listing = await sdkChats.folders(path.trim(), this.remoteHost);
      if (!this.folderDialogOpen || version !== this.folderBrowseVersion) return;
      if (strict && path && !matchesFolderPath(path, listing.path)) {
        this.folderDialogError = 'That folder does not exist. Choose an existing folder.';
        return;
      }
      this.folderDialogListing = listing;
      if (this.folderDialogPath === inputAtStart) this.folderDialogPath = listing.path;
    } catch (error) {
      if (this.folderDialogOpen && version === this.folderBrowseVersion) this.folderDialogError = error instanceof Error ? error.message : String(error);
    } finally {
      if (version === this.folderBrowseVersion) this.folderDialogLoading = false;
    }
  }
  private async confirmFolder() {
    if (this.folderDialogLoading || this.selecting) return;
    const path = this.folderDialogPath.trim();
    if (!path) return;
    this.selecting = true;
    this.folderDialogError = '';
    try {
      const pending = this.pendingFolder;
      if (pending?.path === path) {
        this.onProject(await sdkChats.createProject(path, pending.name, [], true, false, this.remoteHost));
      } else {
        const listing = path === this.folderDialogListing?.path
          ? this.folderDialogListing
          : await sdkChats.folders(path, this.remoteHost);
        if (!matchesFolderPath(path, listing.path)) {
          this.folderDialogError = 'That folder does not exist. Choose an existing folder.';
          return;
        }
        this.onProject(await sdkChats.useFolderProject(listing.path, this.remoteHost));
      }
      this.close();
    } catch (error) {
      this.folderDialogError = error instanceof Error ? error.message : String(error);
    } finally {
      this.selecting = false;
    }
  }
  private openNewFolder() {
    this.newFolderName = '';
    this.folderDialogError = '';
    this.newFolderOpen = true;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('.folder-row.editing input')?.focus());
  }
  private cancelNewFolder() {
    this.newFolderOpen = false;
    this.folderDialogError = '';
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('.folder-new')?.focus());
  }

  private onNewFolderKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault();
      void this.stageNewFolder();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.cancelNewFolder();
    }
  }

  private async stageNewFolder() {
    const listing = this.folderDialogListing;
    if (!listing) return;
    let name = this.newFolderName.trim();
    if (!name) {
      name = 'New folder';
      for (let number = 2; listing.folders.includes(name); number++) name = `New folder ${number}`;
    }
    if (!this.validNewFolderName(name)) {
      this.folderDialogError = 'Choose a folder name without slashes (up to 80 characters).';
      return;
    }
    if (listing.folders.includes(name)) {
      this.folderDialogError = 'A folder with that name already exists.';
      return;
    }
    const path = `${listing.path.replace(/\/$/, '')}/${name}`;
    this.pendingFolder = { path, name };
    this.folderDialogPath = path;
    this.newFolderOpen = false;
    this.folderDialogError = '';
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('.folder-actions [variant="primary"]')?.focus();
  }

  override render() {
    return html`
      ${popupPresence(this.folderDialogOpen ? html`<chiso-ui-dialog open size="compact" presentation="adaptive" label="Choose a folder" .dismissable=${!this.selecting} @dismiss=${this.close}><div class="folder-dialog">
        <h2>Choose a folder</h2>
        <div class="folder-path"><button class="folder-up" type="button" aria-label="Parent folder" ?disabled=${this.selecting || !this.folderDialogListing || this.folderDialogListing.path === this.folderDialogListing.parent} @click=${() => void this.browseFolder(this.folderDialogListing?.parent || '')}>${icon(ArrowLeft,{size:17})}</button><input autofocus aria-label="Folder path" ?disabled=${this.selecting} .value=${this.folderDialogPath} @input=${(event:Event) => { this.folderDialogPath = (event.target as HTMLInputElement).value; }} @keydown=${(event:KeyboardEvent) => { if (event.key === 'Enter') void this.browseFolder(this.folderDialogPath); }}><chiso-ui-button size="small" variant="secondary" ?disabled=${this.selecting} @click=${() => void this.browseFolder(this.folderDialogPath)}>Go</chiso-ui-button></div>
        <div class="folder-list-toolbar"><span>Folders</span><button class="folder-new" type="button" ?disabled=${!this.folderDialogListing || this.folderDialogLoading || this.selecting || this.newFolderOpen} @click=${this.openNewFolder}>${icon(Plus,{size:15})}<span>New folder</span></button></div>
        <div class="folder-list">
          ${this.newFolderOpen ? html`<div class="folder-row editing">${icon(Folder,{size:17})}<input aria-label="New folder name" placeholder="New folder" .value=${this.newFolderName} ?disabled=${this.selecting} @input=${(event:Event) => { this.newFolderName = (event.target as HTMLInputElement).value; }} @keydown=${this.onNewFolderKeydown}><button type="button" aria-label="Select new folder" title="Select new folder" ?disabled=${this.selecting} @click=${() => void this.stageNewFolder()}>${icon(Check,{size:16})}</button><button type="button" aria-label="Cancel new folder" title="Cancel" ?disabled=${this.selecting} @click=${this.cancelNewFolder}>${icon(X,{size:16})}</button></div>` : nothing}
          ${this.folderDialogLoading ? html`<div class="folder-empty">Loading folders…</div>` : this.folderDialogListing?.folders.filter(name => this.showHiddenFolders || !name.startsWith('.')).length ? this.folderDialogListing.folders.filter(name => this.showHiddenFolders || !name.startsWith('.')).sort((a,b) => a.localeCompare(b)).map(name => html`<button class="folder-row" type="button" ?disabled=${this.selecting} @click=${() => void this.browseFolder(`${this.folderDialogListing!.path.replace(/\/$/,'')}/${name}`)}>${icon(Folder,{size:17})}<span>${name}</span>${icon(ChevronRight,{size:16})}</button>`) : this.newFolderOpen ? nothing : html`<div class="folder-empty">No folders here</div>`}
        </div>
        <div class="folder-options"><label><input type="checkbox" .checked=${this.showHiddenFolders} @change=${(event:Event) => { this.showHiddenFolders = (event.target as HTMLInputElement).checked; }}>Show hidden folders</label></div>
        ${this.folderDialogError ? html`<chiso-ui-feedback kind="error" density="compact">${this.folderDialogError}</chiso-ui-feedback>` : nothing}
        <div class="folder-actions"><chiso-ui-button variant="quiet" ?disabled=${this.selecting} @click=${this.close}>Cancel</chiso-ui-button><chiso-ui-button variant="primary" ?disabled=${!this.folderDialogPath.trim() || this.folderDialogLoading || this.selecting || this.newFolderOpen} @click=${() => void this.confirmFolder()}>${this.pendingFolder?.path === this.folderDialogPath.trim() ? 'Create and use folder' : 'Use this folder'}</chiso-ui-button></div>
      </div></chiso-ui-dialog>` : nothing)}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap { 'chiso-project-folder-dialog': ChisoProjectFolderDialog }
}

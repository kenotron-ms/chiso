import { providerOnlyUI, phoneWorkspaceConnected } from '../lib/native-phone.js';
import { composeDraftMemory as promptMemory, composeDraftFailures as promptStorageFailures, retainedComposeFiles, saveAuthoredDraft } from '../lib/compose-drafts.js';
import { readComposeAttachments, saveComposeAttachments } from '../lib/compose-attachments.js';
import { composeReadinessStyles, composePickerStyles } from '../lib/compose-readiness.js';
import { readChatChoices } from '../lib/chat-choice-reads.js';
import { browserStorageKey } from '../lib/browser-storage.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { popupPresence } from '../lib/popup-presence.js';
import { chatActivity, chatActivityStyles } from './chat-activity.js';
import { subtleScrollbars } from '../lib/subtle-scrollbars.js';
import { floatPopup } from '../lib/floating-popup.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sdkChats, sdkHarnessLabel, SDKOpeningRefusalError, type FolderListing, type SDKProject, type SDKHarnessName } from '../lib/sdk-chats.js';
import { apiPath, apiPathForHost } from '../lib/base-path.js';
import { agentLibraryFor } from '../lib/agent-library-store.js';
import { store } from '../state.js';
import { appIconImage } from '../lib/pwa-icon.js';
import { remoteChatPath } from '../lib/remote-chat-routes.js';
import { ArrowLeft, ArrowUp, Check, Clock, ChevronDown, Folder, MessageCircle, Network, Plus } from 'lucide';
import { icon } from '../lib/icons.js';
import { chatComposerAttachment } from './chat-composer-attachment.js';
import '../ui/button.js';
import './chiso-phone-workspace.js';
import '../ui/attachment.js';
import '../ui/choice-item.js';
import '../ui/choice-list.js';
import '../ui/choice-picker.js';
import '../ui/choice-section.js';
import '../ui/dialog.js';
import './chiso-project-folder-dialog.js';
import '../ui/feedback.js';
import '../ui/screen-header.js';
import '../ui/folder-browser.js';
import type { ChisoUIRangeField } from '../ui/range-field.js';
import '../ui/range-field.js';
import '../ui/switch.js';
import '../ui/text-field.js';
import '../ui/menu-item.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import { nativeTextareaSizing, syncTextareaSizing } from '../lib/textarea-sizing.js';
import { pastedImageFiles, readClipboardImageFiles } from '../lib/clipboard-images.js';
import './chiso-folder-picker.js';
import { rememberAcceptedOpening, type OpeningMessage } from './chiso-sdk-chat.js';

type ProviderName = 'openai' | 'anthropic' | 'github' | 'configured';
type StartOption = { harness: SDKHarnessName; provider: ProviderName };
window.addEventListener('storage',event=>{if(event.key){promptMemory.delete(event.key);promptStorageFailures.delete(event.key);}else{promptMemory.clear();promptStorageFailures.clear();}});
type ModelOption = { id: string; label: string; efforts: string[]; defaultEffort?: string; vision?: boolean };
type ChatCatalog = { model: string; effort: string; defaultModel?: string; savedDefaultError?: string; models: ModelOption[]; provider?: string; providers?: string[] };
const providerLabel = (value: string) => {
  const provider = value.replace(/^provider-/, '');
  return { openai:'OpenAI', anthropic:'Anthropic' }[provider] || provider;
};
type Attachment = { localId: string; file: File; id?: string; kind?: string; preview?: string; uploading: boolean; error?: string };

const retainedStartAttachments = new Map<string, Attachment[]>();
@customElement('chiso-new-chat')
export class ChisoNewChat extends LitElement {
  @property() backdrop = 'none';
  @property() appTheme = 'neutral';
  @property({ type: Boolean, reflect: true }) compact = false;
  @property() initialHarness: SDKHarnessName = 'antigravity';
  @property() initialFolder = '';
  @property() initialProject = '';
  @property() initialRemoteHost = '';
  @property() initialPrompt = '';
  @property({type:Boolean}) initialMemoryExcluded = false;
  @state() private projectId = 'ungrouped';
  @state() private remoteHost = '';
  @state() private nodePickerOpen = false;
  @state() private folder = '';
  @state() private workMode: 'local' | 'worktree' = 'local';
  @state() private projectName = '';
  @state() private projectParent = '';
  @state() private projectFolderName = '';
  @state() private projectDialogOpen = false;
  @state() private projectCreating = false;
  @state() private projectError = '';
  @state() private folderSelecting = false;
  @state() private folderError = '';
  @state() private harness: SDKHarnessName = 'codex';
  @state() private provider = 'openai';
  @state() private model = '';
  @state() private effort = '';
  @state() private useHarnessDefault = false;
  private explicitChoice = false;
  @state() private savedDefaultError = '';
  @state() private customModel = false;
  @state() private catalog?: ChatCatalog;
  @state() private catalogLoading = false;
  @state() private creationUncertain = false;
  private creationId = '';
  private creationHost = '';
  private startTarget() { return JSON.stringify([this.remoteHost,this.projectId,this.folder,this.workMode]); }
  @state() private openingMessage?:OpeningMessage;
  private creationAttempt?: {key:string;id:string;host:string;attachmentIds:string[];prompt:string;files:Attachment[];refusedRestored?:boolean};
  @state() private waitingForAgent = false;
  @state() private catalogError = '';
  private catalogVersion = 0;
  private catalogController?: AbortController;
  private startOptionsVersion = 0;
  @state() private discoveryFailed = false;
  private discoveryFailures = 0;
  private discoveryRetry?: number;
  private discoveryTask?: {host:string;version:number;promise:Promise<void>};
  private discoveryFailureHost = '';
  private userSelectedHarness = false;
  private catalogHarness = '';
  private catalogPath = '';
  private catalogTimer?: number;
  @state() private startOptions?: StartOption[];
  @state() private prompt = '';
  @state() private promptHasContent = false;
  private promptTimer?: number;
  private pendingPrompt?: string;
  private pendingFolderChoose?: () => void;
  @state() private listing?: FolderListing;
  @state() private pickerOpen = false;
  private stopLocationFloating?: () => void;
  @state() private busy = false;
  @state() private error = '';
  @state() private clipboardError = '';
  @state() private attachments: Attachment[] = [];
  @state() private dropActive = false;
  private dragDepth = 0;
  private hasFiles(event: DragEvent) { return Array.from(event.dataTransfer?.types || []).includes('Files'); }
  private preventFileNavigation = (event: DragEvent) => { if (this.hasFiles(event)) event.preventDefault(); };
  private resetDrop = () => { this.dragDepth = 0; this.dropActive = false; };
  private unsub?: () => void;
  private unsubscribeAgents?:()=>void;
  private unsubscribeDefaults?:()=>void;
  private availabilityKey='';
  private savedDefaultsKey='';
  private catalogAttemptKey='';
  private agentCatalogKey(harness=this.harness):string {
    const a=agentLibraryFor(this.remoteHost).agents.find(a=>a.id===harness);
    return JSON.stringify([this.remoteHost,harness,a?.revision,a?.ready,a?.auth,a?.operation?.id,a?.operation?.state,a?.operation?.authConfirmed]);
  }
  private observeAgents():void {
    this.unsubscribeAgents?.();this.availabilityKey='';
    const library=agentLibraryFor(this.remoteHost);
    this.unsubscribeAgents=library.subscribe(()=>{
      if(!library.ready||this.availabilityKey===library.availabilityKey)return;
      this.availabilityKey=library.availabilityKey;
      void this.loadStartOptions();
    });
  }
  private readonly closeDropdowns = (event: PointerEvent) => {
    const path = event.composedPath();
    const inside = (selector: string) => {
      const element = this.renderRoot.querySelector(selector);
      return element !== null && path.includes(element);
    };
    if (this.pickerOpen && !inside('.project-picker')) this.pickerOpen = false;
  };

  static styles = css`
    ${composeReadinessStyles}
    ${chatActivityStyles}
    ${subtleScrollbars}
    :host { position:absolute; inset:0; z-index:var(--ui-z-screen); display:flex; flex-direction:column; background:var(--ui-surface-base); color:var(--ui-text); font:var(--ui-text-md)/1.5 var(--ui-font-sans); }
    chiso-ui-screen-header { --ui-screen-header-background:transparent; }
    .main { flex:1; min-height:0; display:flex; flex-direction:column; justify-content:center; align-items:center; padding:var(--ui-space-8); overflow:auto; }
    .main.setup { justify-content:flex-start; }
    .identity { position:relative; width:var(--ui-space-14); height:var(--ui-space-14); margin:0 auto var(--ui-space-11); }
    .stamp-layer { position:absolute; inset:0; mask-position:center; mask-repeat:no-repeat; mask-size:contain; }
    .stamp-ink { background:color-mix(in srgb, var(--ui-accent) 45%, transparent); }
    .stamp-paper { background:color-mix(in srgb, var(--ui-accent) 20%, transparent); }
    @media (forced-colors:active) { .stamp-ink { background:CanvasText; } .stamp-paper { background:GrayText; } }
    .content { width:min(100%,var(--ui-chat-content-width)); }
    .opening-composer { width:min(100%,var(--ui-chat-transcript-width)); margin:auto; }
    h1 { font-size:var(--ui-text-4xl); font-weight:600; margin:0 0 var(--ui-space-7); }
    .controls { display:flex; align-items:center; flex-wrap:wrap; gap:var(--ui-space-3); padding-bottom:var(--ui-space-4); border-bottom:1px solid var(--ui-border); }
    label { display:flex; flex-direction:column; gap:var(--ui-space-2); color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .controls label { display:block; }
    .controls .project { min-width:0; }
    .controls .harness { min-width:0; }
    .chat-picker .custom-model { width:calc(100% - var(--ui-space-8)); margin:var(--ui-space-3) var(--ui-space-5); }
    .controls chiso-ui-switch { margin-left:auto; }
    .composer-actions { display:flex; align-items:center; gap:var(--ui-space-3); padding-top:var(--ui-space-4); border-top:1px solid var(--ui-border); }
    .composer-actions .send { margin-left:auto; }
    .project chiso-ui-select-combobox { max-width:var(--ui-picker-trigger-compact-width); }
    .folder { display:grid; gap:var(--ui-space-3); color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .folder-line { display:flex; align-items:center; gap:var(--ui-space-3); }
    .folder-line chiso-ui-text-field { flex:1; min-width:0; }
    chiso-ui-folder-browser { margin-bottom:var(--ui-space-4); }
    .composer { position:relative; display:flex; flex-direction:column; gap:var(--ui-space-4); border:1px solid var(--ui-border); border-radius:var(--ui-radius-2xl); background:var(--ui-surface-raised); padding:var(--ui-space-6) var(--ui-space-6) var(--ui-space-5); transition:border-color var(--ui-motion-fast),box-shadow var(--ui-motion-fast); }
    .textarea-sizing { position:relative; width:100%; min-width:0; min-height:var(--ui-composer-input-min-height); max-height:var(--ui-composer-input-max-height); font:var(--ui-text-xl)/1.55 var(--ui-font-sans); }
    textarea { box-sizing:border-box; display:block; width:100%; min-width:0; min-height:var(--ui-composer-input-min-height); max-height:var(--ui-composer-input-max-height); resize:none; border:0; outline:0; padding:var(--ui-space-1) 0; color:inherit; background:transparent; font:inherit; overflow-y:auto; }
    .native-textarea-sizing textarea { field-sizing:content; height:auto; }
    .legacy-textarea-sizing textarea { position:absolute; inset:0; height:100%; min-height:0; max-height:none; }
    .textarea-mirror { box-sizing:border-box; width:100%; min-height:var(--ui-composer-input-min-height); max-height:var(--ui-composer-input-max-height); padding:var(--ui-space-1) 0; visibility:hidden; white-space:pre-wrap; overflow-wrap:break-word; overflow-y:auto; }
    .native-textarea-sizing .textarea-mirror { display:none; }
    textarea::placeholder { color:var(--ui-text-muted); opacity:.8; }
    .attachments { display:flex; flex-wrap:wrap; gap:var(--ui-space-4); }
    .file-input { display:none; }
    .drop-overlay { position:absolute; inset:var(--ui-space-4); z-index:var(--ui-z-drag-overlay); display:grid; place-items:center; border:2px dashed var(--ui-accent); border-radius:var(--ui-radius-xl); background:color-mix(in srgb, var(--ui-surface-base) 92%, transparent); color:var(--ui-text); font-size:var(--ui-text-2xl); pointer-events:none; }
    .setup-intro { margin:0 0 var(--ui-space-7); color:var(--ui-text-muted); font-size:var(--ui-text-lg); }
    .setup-refresh { margin-top:var(--ui-space-6); }
    .location-settings { min-width:0; }
    .location-trigger { min-width:0; max-width:var(--ui-new-chat-location-width); }
    .location-trigger::part(button) { min-width:0; justify-content:flex-start; }
    .location-settings .folder-symbol { display:flex; flex:none; color:var(--ui-accent); }
    .location-settings .folder-label { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .location-fields { display:grid; gap:var(--ui-space-5); box-sizing:border-box; max-height:min(80dvh,var(--ui-dialog-compact-max-height)); overflow:auto; padding:var(--ui-space-6); }
    .location-head { display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-5); }
    .location-head h2 { margin:0; color:var(--ui-text); font-size:var(--ui-text-xl); }
    .location-actions { display:flex; justify-content:flex-end; border-top:1px solid var(--ui-border); padding-top:var(--ui-space-5); }
    .location-note { margin:0; color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    @media(max-width:550px) {
      .main { padding:var(--ui-space-6); }
      .identity { margin-bottom:var(--ui-space-8); }
      .identity img { width:var(--ui-space-12); height:var(--ui-space-12); }
      h1 { font-size:var(--ui-text-3xl); }
      .controls { position:relative; gap:var(--ui-space-3); }
      .location-trigger::part(button) { min-height:var(--ui-control-lg); }
      .location-fields { padding-bottom:max(var(--ui-space-6),env(safe-area-inset-bottom)); }
    }
    .content { width:min(100%,var(--ui-chat-transcript-width)); }
    h1 { margin-bottom:var(--ui-space-6); }
    .composer { gap:var(--ui-space-3); padding:var(--ui-space-5) var(--ui-space-5) var(--ui-space-3); border-radius:var(--ui-radius-2xl) var(--ui-radius-2xl) 0 0; box-shadow:var(--ui-shadow-control); }
    .composer-actions { gap:var(--ui-space-2); min-height:var(--ui-control-md); padding:0; border:0; }
    .composer { container-type:inline-size; container-name:compose-controls; }
    .compose-choices { display:flex; flex:1 1 0%; flex-wrap:nowrap; align-items:center; min-width:0; min-height:var(--ui-control-md); gap:var(--ui-space-2); }
    ${composePickerStyles}
    @media(pointer:coarse) {
      .composer-actions,.compose-choices { min-height:var(--ui-control-lg); }
    }
    .composer-actions .attach-picker,.composer-actions .send { width:var(--ui-control-md); height:var(--ui-control-md); }
    .composer-actions .send::part(button) { width:var(--ui-control-sm); height:var(--ui-control-sm); min-height:var(--ui-control-sm); margin:auto; border-radius:50%; }
    .composer-actions .agent-picker { max-width:var(--ui-new-chat-harness-width); }
    .composer-actions .chat-picker { flex:1 1 auto; max-width:var(--ui-picker-trigger-compact-width); }
    @media(pointer:coarse) {
      .composer-actions .attach-picker,.composer-actions .send { width:var(--ui-control-lg); height:var(--ui-control-lg); }
      .composer-actions .send::part(button) { width:var(--ui-control-md); height:var(--ui-control-md); min-height:var(--ui-control-md); }
    }
    .composer-actions .loading-models { color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .context-bar { display:flex; align-items:center; gap:var(--ui-space-2); min-height:var(--ui-control-md); padding:var(--ui-space-1) var(--ui-space-2); border:1px solid var(--ui-border); border-top:0; border-radius:0 0 var(--ui-radius-2xl) var(--ui-radius-2xl); background:var(--ui-surface-raised); }
    .context-bar .spacer { flex:1; }
    .project-picker { position:relative; min-width:0; }
    .project-trigger { display:flex; align-items:center; gap:var(--ui-space-2); max-width:var(--ui-new-chat-location-width); min-height:var(--ui-control-sm); padding:0 var(--ui-space-2); border:0; border-radius:var(--ui-radius-md); background:transparent; color:var(--ui-text-muted); font:inherit; font-size:var(--ui-text-sm); cursor:pointer; }
    .project-trigger:hover,.project-trigger[aria-expanded="true"] { background:var(--ui-surface-hover); color:var(--ui-text); }
    .project-trigger:focus-visible { outline:2px solid var(--ui-focus); }
    .project-trigger span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .project-options { position:absolute; z-index:var(--ui-z-menu); top:0; left:0; box-sizing:border-box; width:min(var(--ui-mobile-drawer-width),calc(100vw - var(--ui-control-lg))); max-height:min(var(--ui-dialog-height),75dvh); overflow:auto; padding:var(--ui-space-2); border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg); background:var(--ui-surface-overlay); box-shadow:var(--ui-shadow-menu); --folder-list-height:var(--ui-new-chat-location-width); }
    .project-options chiso-folder-picker { display:block; width:100%; }
    .project-options chiso-folder-picker::part(menu) { border:0; }
    .project-option { display:flex; align-items:center; gap:var(--ui-space-3); width:100%; min-height:var(--ui-control-md); padding:var(--ui-space-2); border:0; border-radius:var(--ui-radius-md); background:transparent; color:var(--ui-text); text-align:left; font:inherit; cursor:pointer; }
    .project-option:hover,.project-option[selected] { background:var(--ui-surface-hover); }
    .project-option .option-copy { display:grid; gap:var(--ui-space-px); flex:1; min-width:0; }
    .project-option .option-copy small { color:var(--ui-text-muted); }
    .project-option .selected-icon { margin-left:auto; color:var(--ui-accent); }
    .project-options chiso-ui-menu-item .option-copy { display:grid; gap:var(--ui-space-px); flex:1; min-width:0; }
    .project-options chiso-ui-menu-item .option-copy small { color:var(--ui-text-muted); }
    .remote-status { width:var(--ui-status-dot-size); height:var(--ui-status-dot-size); flex:none; border-radius:50%; background:var(--ui-text-muted); }
    .remote-status.connected { background:var(--ui-success); }
    .project-divider { height:var(--ui-divider-thickness); margin:var(--ui-space-2) 0; background:var(--ui-border); }
    .new-folder-form { display:grid; gap:var(--ui-space-5); padding:var(--ui-space-6); color:var(--ui-text); }
    .new-folder-form h2 { margin:0; font-size:var(--ui-text-xl); }
    .new-folder-form .field-label { display:grid; gap:var(--ui-space-2); color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .new-folder-form .optional { color:var(--ui-text-muted); font-weight:400; }
    .new-folder-form .actions { display:flex; justify-content:flex-end; gap:var(--ui-space-3); }
    .context-bar chiso-ui-switch { margin-left:auto; }
    @media(max-width:550px) {
      .composer-actions { flex-wrap:nowrap; }
      .composer-actions .chat-picker { max-width:var(--ui-dock-rename-max-width); }
      .context-bar { min-height:var(--ui-control-lg); }
      .project-trigger,.project-option { min-height:var(--ui-control-lg); }
    }
  `;

  private creationRetry?:number;
  private creationChecks = 0;
  private scheduleCreationCheck() {
    window.clearTimeout(this.creationRetry);
    if (this.isConnected && this.creationUncertain && this.creationChecks++ < 12) this.creationRetry=window.setTimeout(() => void this.reconcileCreatedChat(),2000);
  }
  private readonly retryChoices = () => {
    if (this.creationUncertain) {this.creationChecks=0;void this.reconcileCreatedChat();}
    if (this.isConnected && (this.catalogError || this.error)) {
      if (this.startOptions?.length) void this.loadCatalog(); else void this.loadStartOptions();
    }
  };
  private phoneWorkspaceChanged = ():void => {
    this.requestUpdate();
    if (phoneWorkspaceConnected()) {
      void sdkChats.folders('', this.remoteHost).then(listing=>{this.listing=listing;if(!this.folder)this.folder=listing.base;void this.loadStartOptions();}).catch(()=>{});
    }
  };
  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener('chiso-phone-workspace',this.phoneWorkspaceChanged);
    window.addEventListener('online',this.retryChoices);
    window.addEventListener('focus',this.retryChoices);
    window.addEventListener('dragover', this.preventFileNavigation);
    window.addEventListener('drop', this.preventFileNavigation);
    window.addEventListener('drop', this.resetDrop);
    window.addEventListener('dragend', this.resetDrop);
    this.harness = this.initialHarness;
    if (!this.initialPrompt) {try {this.prompt=promptMemory.get(this.promptKey()) ?? localStorage.getItem(this.promptKey()) ?? '';this.promptHasContent=!!this.prompt.trim();} catch { /* Storage unavailable. */ }}
    window.addEventListener('pagehide',this.flushPromptOnHide);
    if (this.initialPrompt) {
      this.prompt = this.initialPrompt;
      this.promptHasContent = !!this.initialPrompt.trim();
    }
    this.attachments = retainedStartAttachments.get(this.promptKey()) || readComposeAttachments(this.promptKey(),this.initialRemoteHost); retainedStartAttachments.delete(this.promptKey());
    this.remoteHost = this.initialRemoteHost;
    this.observeAgents();
    this.savedDefaultsKey=JSON.stringify(store.config.ai.harnessDefaults[this.harness]);
    this.unsubscribeDefaults=store.subscribe(()=>{
      const key=JSON.stringify(store.config.ai.harnessDefaults[this.harness]);
      if(key!==this.savedDefaultsKey){this.savedDefaultsKey=key;if(!this.explicitChoice)void this.loadCatalog();}
    });
    void this.loadStartOptions();
    if (this.initialFolder) this.folder = this.initialFolder;
    if (this.initialProject) this.projectId = this.initialProject;
    document.addEventListener('pointerdown', this.closeDropdowns);
    this.unsub = sdkChats.subscribe(() => this.requestUpdate());
    void sdkChats.refresh().then(() => { const project = sdkChats.projects.find(p => p.id === this.projectId && (p.remoteHost || '') === this.remoteHost); if (project && this.folder !== project.path) { this.folder = project.path; void this.loadCatalog(); } });
    const bootHost = this.remoteHost;
    void sdkChats.folders('', bootHost).then(listing => {
      if(this.remoteHost !== bootHost) return;
      this.listing = listing; if (!this.folder) { this.folder = listing.base; void this.loadCatalog(); }
    }).catch(() => {
      if(this.remoteHost !== bootHost) return;
      this.folderError='Choose another folder';
    });
  }
  override disconnectedCallback() {
    window.removeEventListener('chiso-phone-workspace',this.phoneWorkspaceChanged);

    window.removeEventListener('online',this.retryChoices);
    window.removeEventListener('focus',this.retryChoices);
    window.clearTimeout(this.creationRetry);
    window.clearTimeout(this.discoveryRetry);
    this.catalogVersion++;
    this.catalogController?.abort();
    window.removeEventListener('pagehide',this.flushPromptOnHide);
    this.stopLocationFloating?.();
    this.stopLocationFloating = undefined;
    this.flushPrompt();
    this.pendingFolderChoose?.();
    this.unsub?.();
    this.unsubscribeAgents?.();this.unsubscribeDefaults?.();
    document.removeEventListener('pointerdown', this.closeDropdowns);
    window.removeEventListener('dragover', this.preventFileNavigation);
    window.removeEventListener('drop', this.preventFileNavigation);
    window.removeEventListener('drop', this.resetDrop);
    window.removeEventListener('dragend', this.resetDrop);
    if (this.attachments.length) retainedStartAttachments.set(this.promptKey(),this.attachments);
    this.attachments = [];
    if (this.catalogTimer) window.clearTimeout(this.catalogTimer);
    super.disconnectedCallback();
  }
  override firstUpdated() {
    const textarea = this.shadowRoot?.querySelector('textarea');
    if (textarea) { syncTextareaSizing(textarea); textarea.focus(); }
  }
  protected override updated(changed: Map<string, unknown>) {
    if (changed.has('openingMessage') && this.isConnected) this.shadowRoot?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    if (this.isConnected && changed.has('attachments')) saveComposeAttachments(this.promptKey(),this.attachments);
    if (!this.isConnected || !this.pickerOpen) {
      this.stopLocationFloating?.();
      this.stopLocationFloating = undefined;
    } else if (!this.stopLocationFloating) {
      const trigger = this.renderRoot.querySelector('.project-trigger');
      const menu = this.renderRoot.querySelector<HTMLElement>('.project-options');
      if (trigger && menu) this.stopLocationFloating = floatPopup(trigger, menu, 'bottom-start', 6, false);
    }
    if (changed.has('initialHarness') && !this.userSelectedHarness && !this.explicitChoice && this.startOptions?.some(option => option.harness === this.initialHarness) && this.harness !== this.initialHarness) {
      this.onHarnessChange(this.initialHarness);
    }
  }
  private onPromptInput(event: InputEvent) {

    const textarea = event.currentTarget as HTMLTextAreaElement;
    const value = textarea.value;
    this.pendingPrompt = value;
    this.promptHasContent = !!value.trim();
    if (this.promptTimer) window.clearTimeout(this.promptTimer);
    this.promptTimer = window.setTimeout(() => this.flushPrompt(), 700);
    syncTextareaSizing(textarea);
  }
  private promptKey() {return browserStorageKey(`new-chat-draft${this.initialMemoryExcluded ? ":memory-design" : ""}:${JSON.stringify([this.initialRemoteHost,this.initialProject,this.initialFolder])}`);}
  private readonly flushPromptOnHide = () => {this.flushPrompt();};
  private flushPrompt(): string {
    if (this.pendingPrompt === undefined) return this.prompt;
    const value = this.pendingPrompt;
    if (this.promptTimer) window.clearTimeout(this.promptTimer);
    this.promptTimer = undefined;
    this.pendingPrompt = undefined;
    this.prompt = value;
    saveAuthoredDraft(this.promptKey(),value);
    return value;
  }
  private selectChat() {
    if (this.remoteHost) {
      for (const item of this.attachments) if (item.preview) URL.revokeObjectURL(item.preview);
      this.attachments = [];
    }
    this.catalogVersion++;
    this.startOptionsVersion++;
    this.catalog = undefined;
    this.startOptions = undefined;
    this.remoteHost = '';
    this.observeAgents();
    this.projectId = 'ungrouped';
    this.folder = '';
    this.listing = undefined;
    this.workMode = 'local';
    this.pickerOpen = false;
    this.nodePickerOpen = false;
    void sdkChats.folders().then(listing => { if (!this.remoteHost) { this.listing = listing; this.folder = listing.base; void this.loadStartOptions(); } });
  }
  private async selectFolder(path: string) {
    if (this.folderSelecting) return;
    this.folderSelecting = true;
    this.folderError = '';
    try {
      const project = await sdkChats.useFolderProject(path, this.remoteHost);
      this.selectFolderProject(project);
    } catch { this.folderError = 'Choose another folder'; this.pickerOpen = true; }
    finally { this.folderSelecting = false; }
  }
  private selectExistingProject(project: {id:string;path:string}) {
    this.workMode = 'local';
    this.selectFolderProject(project);
  }
  private selectFolderProject(project: {id:string;path:string}) {
    this.folderError = '';
    this.projectId = project.id;
    this.folder = project.path;
    this.pickerOpen = false;
    void this.loadCatalog();
  }
  private openFolderDialog() {
    this.renderRoot.querySelector('chiso-project-folder-dialog')?.show(
      this.folder || this.listing?.base || '',
      this.remoteHost,
      this.renderRoot.querySelector<HTMLElement>('.project-trigger') ?? undefined,
    );
  }
  private async addLocalFolder() {
    this.pickerOpen = false;
    const desktop = (window as Window & { __muxtermDesktopBrowser?: { chooseChatFolder?: boolean; send: (message: unknown) => void } }).__muxtermDesktopBrowser;
    if (desktop?.chooseChatFolder && !this.remoteHost) {
      if (this.pendingFolderChoose) return;
      const id = crypto.randomUUID();
      const result = await new Promise<{path?:string;error?:string;fallback?:boolean}>(resolve => {
        const receive = (event: Event) => {
          const detail = (event as CustomEvent<{id:string;path?:string;error?:string;fallback?:boolean}>).detail;
          if (detail.id !== id) return;
          window.removeEventListener('muxterm-folder-chosen', receive);
          this.pendingFolderChoose = undefined;
          resolve(detail);
        };
        this.pendingFolderChoose = () => {
          window.removeEventListener('muxterm-folder-chosen', receive);
          this.pendingFolderChoose = undefined;
          resolve({});
        };
        window.addEventListener('muxterm-folder-chosen', receive);
        desktop.send({type:'choose-chat-folder', id});
      });
      if (result.path) { await this.selectFolder(result.path); return; }
      if (result.error) { this.openFolderDialog(); return; }
      if (!result.fallback) return;
    }
    this.openFolderDialog();
  }
  private openProjectDialog() {
    this.pickerOpen = false;
    this.projectParent = this.listing?.base || this.folder || '';
    this.projectFolderName = '';
    this.projectName = '';
    this.projectError = '';
    this.projectDialogOpen = true;
  }
  private closeProjectDialog() { if (!this.projectCreating) this.projectDialogOpen = false; }
  private validNewFolderName(name: string) { return !!name && name.length <= 80 && name !== '.' && name !== '..' && !/[\\/]/.test(name); }
  private async createProject() {
    if (this.projectCreating) return;
    const name = this.projectFolderName.trim();
    if (!this.validNewFolderName(name) || !this.projectParent.startsWith('/')) {
      this.projectError = 'Choose a parent folder and a folder name without slashes.';
      return;
    }
    this.projectCreating = true;
    this.projectError = '';
    try {
      const parent = this.projectParent.replace(/\/+$/, '') || '/';
      const path = `${parent === '/' ? '' : parent}/${name}`;
      const project = await sdkChats.createProject(path, this.projectName.trim() || name, [], true, false, this.remoteHost);
      this.projectId = project.id;
      this.folder = project.path;
      this.projectDialogOpen = false;
      void this.loadCatalog();
    } catch (error) { this.projectError = error instanceof Error ? error.message : String(error); }
    finally { this.projectCreating = false; }
  }
  private async chooseRemoteHost(host: string) {
    this.nodePickerOpen = false;
    if (host === this.remoteHost) { this.pickerOpen = false; return; }
    this.catalogVersion++;
    this.startOptionsVersion++;
    this.remoteHost = host; this.observeAgents();
    this.projectId = 'ungrouped';
    this.folder = '';
    this.listing = undefined;
    this.workMode = 'local';
    this.pickerOpen = false;
    for (const item of this.attachments) if (item.preview) URL.revokeObjectURL(item.preview);
    this.attachments = [];
    this.catalog = undefined;
    this.startOptions = undefined;
    try {
      const listing = await sdkChats.folders('', host);
      if (this.remoteHost !== host) return;
      this.listing = listing;
      this.folder = listing.base;
      await this.loadStartOptions();
    } catch { if (this.remoteHost === host) { this.folderError = 'Choose another folder'; this.pickerOpen = true; } }
  }
  private openRemoteSettings() {
    this.pickerOpen = false;
    this.nodePickerOpen = false;
    this.dispatchEvent(new CustomEvent('launcher-action', { detail:{action:'settings',section:'terminal'}, bubbles:true, composed:true }));
  }
  private onHarnessChange(value: SDKHarnessName) {
    const option = this.startOptions?.find(item => item.harness === value);
    if (!option) return;
    this.harness = option.harness;
    this.savedDefaultsKey=JSON.stringify(store.config.ai.harnessDefaults[this.harness]);
    this.provider = option.provider;
    this.model = '';
    this.effort = '';
    this.customModel = false;
    this.useHarnessDefault = false;
    this.explicitChoice = false;
    this.savedDefaultError = '';
    void this.loadCatalog();
  }
  private async loadCatalog() {
    if (!this.startOptions?.some(item => item.harness === this.harness)) return;
    this.catalogAttemptKey=this.agentCatalogKey();
    this.catalogController?.abort();
    const controller = this.catalogController = new AbortController();
    const version = ++this.catalogVersion;
    const path = this.folder || this.listing?.base || '';
    const previous = this.catalogHarness === `${this.remoteHost}:${this.harness}` && this.catalogPath === path ? this.catalog : undefined;
    const previousModel = this.model;
    const previousEffort = this.effort;
    this.catalogLoading = true;
    this.catalogError = '';
    this.catalog = previous;
    const params = new URLSearchParams({ harness:this.harness, projectPath:path, savedDefaults:String(!this.explicitChoice), model:this.explicitChoice && !this.customModel ? this.model : '', provider:this.explicitChoice && this.harness === 'amplifier-unified' && this.provider !== 'configured' ? this.provider : '' });
    const url=apiPath(remoteChatPath(this.remoteHost, `/api/sdk-chat-catalog?${params}`));
    try {

      const response = await readChatChoices(url, controller.signal);
      if (!response.ok) throw new Error((await response.text()).trim());
      const catalog = await response.json() as ChatCatalog;
      if (!this.isConnected || version !== this.catalogVersion) return;
      this.catalog = catalog;
      this.waitingForAgent = false;
      this.catalogHarness = `${this.remoteHost}:${this.harness}`;
      this.catalogPath = path;
      if(this.harness === 'amplifier-unified') {
        // A provider picked for browsing is not a pinned execution choice.
        // Keep the default sendable until a person selects a provider/model.
        const defaultSelection=this.explicitChoice?this.provider==='configured'&&!this.model:!catalog.model;
        this.provider=defaultSelection?'configured':catalog.provider||'configured';
      }
      if (!this.explicitChoice) {
        this.model = catalog.model || '';
        this.effort = catalog.effort || '';
        this.customModel = false;
        this.savedDefaultError = catalog.savedDefaultError || '';
      }
    } catch (error) {
      if (this.isConnected && version === this.catalogVersion) {
        this.catalog = previous;
        this.model = previousModel;
        this.effort = previousEffort;
        this.catalogError = error instanceof Error ? error.message : String(error);
      }
    } finally { if (version === this.catalogVersion) this.catalogLoading = false; }
  }
  private get unifiedChoiceIncomplete() {
    return this.harness === 'amplifier-unified' && this.provider !== 'configured' && !this.model;
  }
  private onModelChange(value: string) {

    this.savedDefaultError = '';
    this.useHarnessDefault = !value;
    this.explicitChoice = true;
    this.customModel = value === '__custom__';
    this.model = this.customModel ? '' : value;
    this.effort = '';
    if (this.model && ['antigravity', 'opencode'].includes(this.harness)) void this.loadCatalog();
  }
  private pickerChoice(name: string, hint: string, selected: boolean, action: () => void) {
    return html`<chiso-ui-choice-item .label=${name} .description=${hint} ?selected=${selected} ?disabled=${this.catalogLoading} @click=${() => { action(); }}></chiso-ui-choice-item>`;
  }
  private renderModelPicker(models: ModelOption[], selectedModel: ModelOption | undefined, efforts: string[]) {
    const unified = this.harness === 'amplifier-unified';
    const effortIndex = Math.max(0, efforts.indexOf(this.effort || selectedModel?.defaultEffort || efforts[0]));
    const modelLabel = selectedModel?.label || this.model || (this.catalog?.defaultModel ? `Default (${this.catalog.defaultModel})` : unified&&this.provider==='configured'?(providerOnlyUI()?'Recommended':'Harness default'):'Model');
    const providerDescription = this.harness === 'codex' ? 'OpenAI' : this.harness === 'claude' ? 'Anthropic' : 'Configured in agent';
    return html`<chiso-ui-choice-picker class="chat-picker settings-picker" label="Provider, model and thinking" .summary=${`${modelLabel}${this.effort ? ` · ${this.effort}` : ''}`} placement="above" panel-align="right">
      <chiso-ui-choice-section heading="Provider" .description=${providerOnlyUI() ? '' : unified ? '' : `${providerDescription} · managed by ${sdkHarnessLabel(this.harness)}`} >
        ${unified ? (this.catalog?.providers || []).map(value => this.pickerChoice(providerLabel(value), '', this.provider === value, () => { this.onModelChange(''); this.provider = value; void this.loadCatalog(); })) : nothing}
      </chiso-ui-choice-section>
      <chiso-ui-choice-section heading="Model" separated>
        <chiso-ui-choice-list>
          ${this.pickerChoice(this.catalog?.defaultModel ? `${providerOnlyUI()?'Recommended':'Harness default'} (${this.catalog.defaultModel})` : (providerOnlyUI()?'Recommended':'Harness default'), '', !this.customModel && !this.model, () => { this.onModelChange(''); if (unified) this.provider = 'configured'; })}
          ${this.model && !selectedModel && !this.customModel && !this.savedDefaultError ? this.pickerChoice(this.model, '', true, () => this.onModelChange(this.model)) : nothing}
          ${models.map(item => this.pickerChoice(item.label, item.id, !this.customModel && this.model === item.id, () => this.onModelChange(item.id)))}
          ${unified ? nothing : this.pickerChoice('Other model ID…', '', this.customModel, () => this.onModelChange('__custom__'))}
        </chiso-ui-choice-list>
        ${this.customModel ? html`<chiso-ui-text-field class="custom-model" aria-label="Model ID" placeholder="Model ID" .value=${this.model} @input=${(event:Event) => { this.model = (event.target as ChisoUITextField).value; }}></chiso-ui-text-field>` : nothing}
      </chiso-ui-choice-section>
      ${unified && efforts.length ? html`<chiso-ui-choice-section heading="Thinking" separated>${['', ...efforts].map(value => this.pickerChoice(value || 'Default', '', value === this.effort, () => { this.effort = value; this.explicitChoice = true; }))}</chiso-ui-choice-section>` : efforts.length > 1 ? html`<chiso-ui-choice-section separated><chiso-ui-range-field label="Thinking" accessible-label="Thinking effort" .min=${0} .max=${efforts.length - 1} .value=${effortIndex} .valueLabels=${efforts} .minLabel=${efforts[0]} .maxLabel=${efforts[efforts.length - 1]} @input=${(event:Event) => { this.effort = efforts[(event.target as ChisoUIRangeField).value]; this.explicitChoice = true; }}></chiso-ui-range-field></chiso-ui-choice-section>` : nothing}

    </chiso-ui-choice-picker>`;
  }
  private loadStartOptions(): Promise<void> {
    const host = this.remoteHost;
    if (this.discoveryTask?.host === host && this.discoveryTask.version === this.startOptionsVersion) return this.discoveryTask.promise;
    const promise = this.discoverStartOptions(host);
    this.discoveryTask = {host,version:this.startOptionsVersion,promise};
    void promise.finally(() => { if (this.discoveryTask?.promise === promise) this.discoveryTask = undefined; });
    return promise;
  }
  private async discoverStartOptions(host:string) {
    const version = ++this.startOptionsVersion;
    if (host !== this.discoveryFailureHost) { this.discoveryFailureHost = host; this.discoveryFailures = 0; this.discoveryFailed = false; }
    window.clearTimeout(this.discoveryRetry);
    try {

      const options = (await agentLibraryFor(host).startOptions()).filter(option => option.harness !== 'amplifier');
      if (!this.isConnected || version !== this.startOptionsVersion || host !== this.remoteHost) return;
      this.discoveryFailed = false;
      this.discoveryFailures = 0;
      this.startOptions = options;
      const selected = options.find(item => item.harness === (this.userSelectedHarness || this.explicitChoice ? this.harness : this.initialHarness)) || options[0];
      if (selected) {
        // A checking pulse or another agent changing must not turn an auth or
        // model error into an automatic retry loop. Relevant setup changes may
        // retry; the explicit model Retry control remains available as well.
        if(selected.harness===this.harness&&this.catalogError&&this.catalogAttemptKey===this.agentCatalogKey(selected.harness))return;
        const facts=agentLibraryFor(host).agents.find(a=>a.id===selected.harness);
        const pending=facts&&(facts.checking&&!facts.ready||facts.operation&&!facts.operation.authConfirmed&&['running','uncertain'].includes(facts.operation.state));
        if(pending&&!this.catalog){if(!this.catalogLoading){this.waitingForAgent=true;this.catalogLoading=true;}return;}
        if(this.waitingForAgent||selected.harness!==this.harness||!this.catalog&&!this.catalogLoading){this.waitingForAgent=false;this.onHarnessChange(selected.harness);}
      } else {
        this.catalogVersion++;this.catalog=undefined;this.catalogLoading=false;this.waitingForAgent=false;this.error='';
      }
    } catch (error) {
      if (this.isConnected && version === this.startOptionsVersion && host === this.remoteHost) {
        this.error = error instanceof Error ? error.message : String(error);
        this.discoveryFailed = true;
        // Retry discovery only; no message is captured, queued or resent.
        if (this.discoveryFailures++ < 2) this.discoveryRetry = window.setTimeout(() => {
          if (this.isConnected && host === this.remoteHost) void this.loadStartOptions();
        }, 1200);
      }
    }
  }
  private openAgentSettings() {
    this.dispatchEvent(new CustomEvent('launcher-action', { detail:{action:'settings',section:'ai'}, bubbles:true, composed:true }));
  }
  private onDragEnter(event: DragEvent) { if (!this.hasFiles(event)) return; event.preventDefault(); this.dragDepth++; this.dropActive = true; }
  private onDragOver(event: DragEvent) { if (!this.hasFiles(event)) return; event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; this.dropActive = true; }
  private onDragLeave(event: DragEvent) { if (!this.hasFiles(event)) return; event.preventDefault(); this.dragDepth = Math.max(0, this.dragDepth - 1); if (!this.dragDepth) this.dropActive = false; }
  private onDrop(event: DragEvent) { if (!this.hasFiles(event)) return; event.preventDefault(); event.stopPropagation(); this.resetDrop(); this.addFiles(Array.from(event.dataTransfer?.files || [])); }
  private onPick(event: Event) { const input = event.target as HTMLInputElement; this.addFiles(Array.from(input.files || [])); input.value = ''; }
  private get acceptsImages() {
    return this.harness !== 'amplifier-unified'
      || this.catalog?.models.find(model => model.id === (this.model || this.catalog?.model))?.vision !== false;
  }
  private onPaste(event: ClipboardEvent) {
    const images = pastedImageFiles(event);
    if (!images.length) return;
    event.preventDefault();
    this.clipboardError = '';
    this.addFiles(images);
  }
  private async pasteImageFromClipboard() {
    this.clipboardError = '';
    try { this.addFiles(await readClipboardImageFiles()); }
    catch (error) { this.clipboardError = error instanceof Error ? error.message : String(error); }
  }
  private addFiles(files: File[]) {
    for (const file of files) {
      if (!this.acceptsImages && file.type.startsWith('image/')) {
        this.clipboardError = 'Choose a vision-capable Amplifier model to attach images.';
        continue;
      }
      const item: Attachment = { localId:crypto.randomUUID(), file, preview:file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined, uploading:true };
      this.attachments = [...this.attachments, item];
      void this.upload(item);
    }
  }
  private async upload(item: Attachment) {
    const form = new FormData(); form.append('file', item.file);
    try {
      const response = await fetch(apiPath(remoteChatPath(this.remoteHost, '/api/sdk-chat-attachments')), { method:'POST', headers:{'X-Chiso-Chat-Attachment':'1'}, body:form });
      const body = await response.text();
      let payload: { id?: string; kind?: string; reason?: string } = {};
      try { payload = JSON.parse(body) as typeof payload; } catch { /* Preserve server text for errors. */ }
      if (!response.ok) throw new Error(payload.reason || body.trim() || `Upload failed (${response.status})`);
      if (!payload.id || !payload.kind) throw new Error('Upload response lacked attachment details');
      if (!this.attachments.some(a => a.localId === item.localId)) return;
      if (payload.kind !== 'image' && item.preview) URL.revokeObjectURL(item.preview);
      this.attachments = this.attachments.map(a => a.localId === item.localId
        ? { ...a, id:payload.id, kind:payload.kind, preview:payload.kind === 'image' ? item.preview : undefined, uploading:false } : a);
    } catch (error) {
      if (!this.attachments.some(a => a.localId === item.localId)) return;
      this.attachments = this.attachments.map(a => a.localId === item.localId
        ? { ...a, uploading:false, error:error instanceof Error ? error.message : String(error) } : a);
    }
  }
  private removeAttachment(localId: string) {

    const item = this.attachments.find(a => a.localId === localId);
    if (item?.preview) URL.revokeObjectURL(item.preview);
    this.attachments = this.attachments.filter(a => a.localId !== localId);
  }
  private async send() {
    const draft = this.flushPrompt();
    const prompt = draft;
    if (this.creationUncertain) {this.creationChecks=0;await this.reconcileCreatedChat();return;}
    if ((!prompt.trim() && !this.attachments.length) || this.busy || this.folderSelecting || this.attachments.some(a => a.uploading || a.error)) return;
    if (!this.startOptions?.some(item => item.harness === this.harness)) {
      await this.loadStartOptions();
      return;
    }
    if (this.catalogLoading || !this.catalog || this.catalogError) {
      this.error = 'Choose an available agent and confirm its settings, then send again.';
      if (!this.catalogLoading) void this.loadCatalog();
      return;
    }
    if (this.savedDefaultError || this.unifiedChoiceIncomplete || (this.customModel && !this.model.trim())) return;
    const prior = this.creationAttempt?.key === this.promptKey() ? this.creationAttempt : undefined;
    if (prior) { this.creationId = prior.id; this.creationHost = prior.host; this.creationUncertain = true; this.creationChecks=0;void this.reconcileCreatedChat();return; }
    this.busy = true; this.error = '';
    this.creationId = crypto.randomUUID().replaceAll('-', ''); this.creationHost = this.remoteHost;
    const target = this.startTarget(), key = this.promptKey(), sent = [...this.attachments];
    const request = { memoryExcluded:this.initialMemoryExcluded, creationId:this.creationId, remoteHost:this.remoteHost, workspaceId:this.projectId === 'ungrouped' ? undefined : this.projectId, projectPath:this.folder, workMode:this.workMode, harness:this.harness, provider:this.provider, model:this.model.trim(), effort:this.effort, useHarnessDefault:this.useHarnessDefault, prompt, attachments:sent.map(a => a.id!) };
    this.creationAttempt = {key,id:this.creationId,host:this.creationHost,attachmentIds:sent.flatMap(item => item.id ? [item.id] : []),prompt:draft,files:sent};
    this.openingMessage = {id:this.creationId+':opening',text:prompt,at:new Date().toISOString(),attachments:sent.map(file=>({id:file.id!,name:file.file.name,kind:file.kind || ''}))};
    this.attachments = this.attachments.filter(file=>!sent.includes(file));
    this.prompt = ''; this.pendingPrompt = undefined; this.promptHasContent = false; saveAuthoredDraft(key,'');
    try {
      const chat = await sdkChats.create(request);
      this.completeCreatedChat(chat,key,target);
    } catch (error) {
      if(error instanceof SDKOpeningRefusalError) {this.restoreRefusedOpening(error.chat,key,target);return;}
      this.creationUncertain = !!(error && typeof error === 'object' && 'creationUncertain' in error);
      if (!this.creationUncertain) {
        this.creationAttempt = undefined; this.openingMessage = undefined;
        if(target===this.startTarget()) {const newer=this.flushPrompt();this.prompt=[draft,newer].filter(Boolean).join('\n\n');this.promptHasContent=!!this.prompt.trim();saveAuthoredDraft(key,this.prompt);const retained=new Set(this.attachments.map(file=>file.localId));this.attachments=[...sent.filter(file=>!retained.has(file.localId)),...this.attachments];}
        else saveAuthoredDraft(key,[draft,promptMemory.get(key) || ''].filter(Boolean).join('\n\n'));
      }
      this.error = this.creationUncertain ? '' : error instanceof Error ? error.message.trim() : String(error);
    } finally { this.busy = false; this.scheduleCreationCheck(); }
  }
  private restoreRefusedOpening(chat:Awaited<ReturnType<typeof sdkChats.create>>,key:string,target:string) {
    const receipt=this.creationAttempt?.key===key?this.creationAttempt:undefined;
    if(!receipt)return;
    this.creationUncertain=false;
    if(!receipt.refusedRestored) {
      receipt.refusedRestored=true;
      if(this.isConnected&&target===this.startTarget()) {
        const newer=this.flushPrompt();this.prompt=[receipt.prompt,newer].filter(Boolean).join('\n\n');this.promptHasContent=!!this.prompt.trim();saveAuthoredDraft(key,this.prompt);
        const retained=new Set(this.attachments.map(file=>file.localId));this.attachments=[...receipt.files.filter(file=>!retained.has(file.localId)),...this.attachments];
      } else {
        const host=chat.remoteHost || receipt.host;
        const draftKey=browserStorageKey(`chat-draft:message:${JSON.stringify([host,chat.id])}`);
        saveAuthoredDraft(draftKey,[receipt.prompt,promptMemory.get(draftKey) || ''].filter(Boolean).join('\n\n'));
        const composeTarget=apiPathForHost(host,`/api/sdk-chats/${encodeURIComponent(chat.id)}`),newerFiles=retainedComposeFiles.get(composeTarget) || readComposeAttachments(draftKey);
        const retained=new Set(newerFiles.map(file=>file.localId)),files=[...receipt.files.filter(file=>!retained.has(file.localId)),...newerFiles];
        retainedComposeFiles.set(composeTarget,files);saveComposeAttachments(draftKey,files);
        this.creationAttempt=undefined;return;
      }
    }
    this.completeCreatedChat(chat,key,target,true);
  }
  private completeCreatedChat(chat:Awaited<ReturnType<typeof sdkChats.create>>,key:string,target:string,unadmitted=false) {
    const receipt=this.creationAttempt?.key === key ? this.creationAttempt : undefined;
    if (!this.isConnected || target !== this.startTarget()) return;
    this.flushPrompt();
    // Finish any newer uploads in their owning composer before handoff.
    if(this.attachments.some(file=>file.uploading)) {this.creationUncertain=true;return;}
    const newer=!!this.prompt;
    const host=chat.remoteHost || receipt?.host || this.remoteHost;
    const draftKey=browserStorageKey(`chat-draft:message:${JSON.stringify([host,chat.id])}`);
    if(newer && this.prompt) saveAuthoredDraft(draftKey,this.prompt);
    const accepted=new Set(unadmitted?[]:receipt?.attachmentIds || []);
    const files=this.attachments.filter(file=>!file.id || !accepted.has(file.id));
    retainedComposeFiles.set(apiPathForHost(host,`/api/sdk-chats/${encodeURIComponent(chat.id)}`),files);
    saveComposeAttachments(draftKey,files);
    for (const file of [...this.attachments,...receipt?.files || []]) if (file.id && accepted.has(file.id) && file.preview) URL.revokeObjectURL(file.preview);
    this.attachments=[]; this.prompt=''; this.promptHasContent=false; saveAuthoredDraft(key,'');
    if(!unadmitted && this.openingMessage) rememberAcceptedOpening(chat,this.openingMessage);
    this.openingMessage=undefined;this.creationAttempt=undefined;this.creationUncertain=false;
    this.dispatchEvent(new CustomEvent('chat-created',{detail:{sessionId:chat.id},bubbles:true,composed:true}));
  }
  private async reconcileCreatedChat() {
    if (this.busy) return;
    const key = this.promptKey(), target = this.startTarget();
    const receipt = this.creationAttempt?.key === key ? this.creationAttempt : undefined;
    if (!receipt) return;
    this.busy = true;
    try {
      const chat = await sdkChats.reconcileCreation(receipt.id,receipt.host);
      if (chat) this.completeCreatedChat(chat,key,target);
    } catch(error) {if(error instanceof SDKOpeningRefusalError)this.restoreRefusedOpening(error.chat,key,target); /* Reconciliation never resends input. */ }
    finally { this.busy = false; this.scheduleCreationCheck(); }
  }

  private composeActivity() {
    const errors = [this.catalogError,this.savedDefaultError,this.clipboardError,
      promptStorageFailures.has(this.promptKey()) ? 'This draft could not be saved. Keep this window open.' : '',
      ...this.attachments.flatMap(file => file.error ? [`${file.file.name}: ${file.error}`] : [])].filter(Boolean);
    return chatActivity({errors:[...new Set(errors)],pending:this.creationUncertain || this.busy,
      parts:html`<span class="activity-chip-part">${icon(Clock,{size:13})}Activity</span>`,
      content:html`<section aria-label="Activity"><strong>Activity</strong>
        <div class="activity-actions">
        ${promptStorageFailures.has(this.promptKey()) ? html`<chiso-ui-button size="small" variant="quiet" @click=${() => {saveAuthoredDraft(this.promptKey(),this.flushPrompt());this.requestUpdate();}}>Retry saving draft</chiso-ui-button>` : nothing}
        ${this.catalogError || this.savedDefaultError ? html`<chiso-ui-button size="small" variant="quiet" @click=${() => {if(!this.catalogLoading){if(this.startOptions?.length)void this.loadCatalog();else void this.loadStartOptions();}}}>Retry settings</chiso-ui-button>` : nothing}
        </div></section>`});
  }
  private renderTopbar(projectName: string) {
    return html`<chiso-ui-screen-header context="screen" .section=${projectName} heading="New chat" label="New chat" with-section-icon><span slot="section-icon">${icon(this.remoteHost ? Network : this.projectId === 'ungrouped' ? MessageCircle : Folder,{size:14})}</span></chiso-ui-screen-header>`;
  }

  private renderComposer(selectedProject:SDKProject | undefined,models:ModelOption[],selectedModel:ModelOption | undefined,efforts:string[]) {
    return html`      ${this.composeActivity()}
      <div class="composer" @paste=${this.onPaste} @dragenter=${this.onDragEnter} @dragover=${this.onDragOver} @dragleave=${this.onDragLeave} @drop=${this.onDrop}>
        ${this.attachments.length ? html`<div class="attachments" role="list" aria-label="Attached files">${this.attachments.map(a => html`<chiso-ui-attachment role="listitem" file-name=${a.file.name} preview-url=${a.preview ?? ''} state=${a.error ? 'error' : a.uploading ? 'uploading' : 'ready'} ?hide-status=${!!a.error} @attachment-remove=${() => this.removeAttachment(a.localId)}></chiso-ui-attachment>`)}</div>` : nothing}
        <div class="textarea-sizing ${nativeTextareaSizing ? 'native-textarea-sizing' : 'legacy-textarea-sizing'}"><textarea aria-label="First message" placeholder="Describe what you want to work on…" .value=${this.prompt} @input=${this.onPromptInput} @keydown=${(e:KeyboardEvent) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void this.send(); } }}></textarea><div class="textarea-mirror" aria-hidden="true"></div></div>
        <div class="composer-actions">
          <input class="file-input" type="file" multiple aria-label="Choose files to attach" @change=${this.onPick}>
          ${chatComposerAttachment(() => this.shadowRoot?.querySelector<HTMLInputElement>('.file-input')?.click(), this.acceptsImages ? () => void this.pasteImageFromClipboard() : undefined)}
          <div class="compose-choices">${providerOnlyUI() ? nothing : html`<chiso-ui-choice-picker class="agent-picker" label="Agent" .summary=${sdkHarnessLabel(this.harness)} placement="above" appearance="plain" panel-align="left">
            <chiso-ui-choice-section heading="Available agents"><chiso-ui-choice-list>${(this.startOptions || []).map(option => html`<chiso-ui-choice-item .label=${sdkHarnessLabel(option.harness)} ?selected=${this.harness === option.harness} @click=${(event:Event) => { this.userSelectedHarness = true; this.onHarnessChange(option.harness); (event.currentTarget as HTMLElement).closest('chiso-ui-choice-picker')?.close(); }}></chiso-ui-choice-item>`)}</chiso-ui-choice-list></chiso-ui-choice-section>
            ${this.discoveryFailed ? html`<chiso-ui-choice-section separated><chiso-ui-choice-item label="Retry settings" @click=${(event:Event) => { (event.currentTarget as HTMLElement).closest('chiso-ui-choice-picker')?.close(); void this.loadStartOptions(); }}></chiso-ui-choice-item></chiso-ui-choice-section>` : nothing}
            <chiso-ui-choice-section separated><chiso-ui-choice-item label="Add or manage agents…" @click=${(event:Event) => { (event.currentTarget as HTMLElement).closest('chiso-ui-choice-picker')?.close(); this.openAgentSettings(); }}></chiso-ui-choice-item></chiso-ui-choice-section>
          </chiso-ui-choice-picker>`}
          ${this.catalog ? this.renderModelPicker(models, selectedModel, efforts) : nothing}</div>
          <chiso-ui-button class="send" size="small" icon-only variant="primary" accessible-label="Send message" ?disabled=${(!this.promptHasContent && !this.attachments.length) || this.busy || this.folderSelecting || (!this.catalogLoading && !!this.catalog && (this.savedDefaultError || this.unifiedChoiceIncomplete || (this.customModel && !this.model.trim()))) || this.attachments.some(a => a.uploading || !!a.error)} @click=${() => void this.send()}>${icon(ArrowUp,{size:16})}</chiso-ui-button>
        </div>

        ${this.dropActive ? html`<div class="drop-overlay" role="status">Drop files to attach</div>` : nothing}
      </div>
      <div class="context-bar">
        <div class="project-picker"><button class="project-trigger" type="button" aria-label="Session location" aria-haspopup="menu" aria-expanded=${this.pickerOpen} @click=${() => { this.pickerOpen = !this.pickerOpen; this.nodePickerOpen = false; }}>
          ${icon(this.remoteHost ? Network : this.projectId === 'ungrouped' ? MessageCircle : Folder,{size:15})}<span>${selectedProject?.name || (this.remoteHost ? sdkChats.remoteHosts.find(host => host.id === this.remoteHost)?.name || 'Remote chat' : 'Chat')}</span>${icon(ChevronDown,{size:14})}
        </button>
        ${this.pickerOpen ? html`<div class="project-options" role="menu" aria-label="Session location">
          ${this.folderError ? html`<chiso-ui-feedback kind="error" density="compact">${this.folderError}</chiso-ui-feedback>` : nothing}
          ${this.nodePickerOpen ? html`
            <chiso-ui-menu-item @click=${() => { this.nodePickerOpen = false; }}>${icon(ArrowLeft,{size:16})}<strong>Choose machine</strong></chiso-ui-menu-item>
            <div class="project-divider"></div>
            <chiso-ui-menu-item @click=${this.selectChat}>${icon(MessageCircle,{size:16})}<span class="option-copy"><strong>This machine</strong><small>Home Chiso server</small></span>${!this.remoteHost ? icon(Check,{size:15}) : nothing}</chiso-ui-menu-item>
            ${sdkChats.remoteHosts.map(host => html`<chiso-ui-menu-item ?disabled=${host.state !== 'connected'} @click=${() => void this.chooseRemoteHost(host.id)}>${icon(Network,{size:16})}<span class="option-copy"><strong>${host.name}</strong><small>${host.state === 'connected' ? 'Available for chats' : 'Unavailable'}</small></span><span class="remote-status ${host.state}" aria-label=${host.state}></span></chiso-ui-menu-item>`)}
            <div class="project-divider"></div>
            <chiso-ui-menu-item @click=${this.openRemoteSettings}>${icon(Plus,{size:16})}<span>Set up SSH machine…</span></chiso-ui-menu-item>
          ` : html`
            <button class="project-option" role="menuitemradio" aria-checked=${this.projectId === 'ungrouped' && !this.remoteHost} ?selected=${this.projectId === 'ungrouped' && !this.remoteHost} @click=${this.selectChat}>${icon(MessageCircle,{size:16})}<span class="option-copy">Chat</span>${this.projectId === 'ungrouped' && !this.remoteHost ? html`<span class="selected-icon">${icon(Check,{size:15})}</span>` : nothing}</button>
            ${sdkChats.projects.filter(project => (project.remoteHost || '') === this.remoteHost).map(project => html`<button class="project-option" role="menuitemradio" aria-checked=${this.projectId === project.id} ?selected=${this.projectId === project.id} title=${project.path} @click=${() => this.selectExistingProject(project)}>${icon(Folder,{size:16})}<span class="option-copy">${project.name}</span>${this.projectId === project.id ? html`<span class="selected-icon">${icon(Check,{size:15})}</span>` : nothing}</button>`)}
            <div class="project-divider"></div>
            <chiso-ui-menu-item @click=${() => void this.addLocalFolder()}>${icon(Plus,{size:16})}<span class="option-copy">${this.remoteHost ? 'Add folder on this machine…' : 'Add local folder…'}</span></chiso-ui-menu-item>
            ${!providerOnlyUI() && sdkChats.remoteHosts.length ? html`<chiso-ui-menu-item @click=${() => { this.nodePickerOpen = true; }}>${icon(Network,{size:16})}<span class="option-copy">Choose machine…</span></chiso-ui-menu-item>` : nothing}
            ${!providerOnlyUI() && !sdkChats.remoteHosts.length ? html`<chiso-ui-menu-item @click=${this.openRemoteSettings}>${icon(Network,{size:16})}<span class="option-copy">Set up SSH machine…</span></chiso-ui-menu-item>` : nothing}
          `}
        </div>` : nothing}</div>
        <div class="spacer"></div>
        <chiso-ui-switch label="Worktree" accessible-label="Use a separate Git worktree" .checked=${this.workMode === 'worktree'} .tooltip=${this.projectId === 'ungrouped' || selectedProject?.managedFolder ? 'Choose a project with a Git folder to use a worktree' : 'Start this chat in a separate Git worktree'} ?disabled=${this.projectId === 'ungrouped' || !!selectedProject?.managedFolder} @change=${(event:CustomEvent<{checked:boolean}>) => { this.workMode = event.detail.checked ? 'worktree' : 'local'; }}></chiso-ui-switch>
      </div>

      <chiso-project-folder-dialog .onProject=${(project: SDKProject) => this.selectFolderProject(project)}></chiso-project-folder-dialog>
      ${popupPresence(this.projectDialogOpen ? html`<chiso-ui-dialog open size="compact" presentation="adaptive" label="New project folder" .dismissable=${!this.projectCreating} @dismiss=${this.closeProjectDialog}><div class="new-folder-form">
        <h2>New project folder${this.remoteHost ? ` on ${sdkChats.remoteHosts.find(host => host.id === this.remoteHost)?.name || 'remote machine'}` : ''}</h2>
        <label class="field-label">Parent folder<chiso-folder-picker inline label="Parent folder" .remoteHost=${this.remoteHost} .value=${this.projectParent} .base=${this.listing?.base || ''} @folder-selected=${(event:CustomEvent<{path:string}>) => { this.projectParent = event.detail.path; }}></chiso-folder-picker></label>
        <chiso-ui-text-field label="New folder name" aria-label="New folder name" placeholder="Folder name" .value=${this.projectFolderName} @input=${(event:Event) => { this.projectFolderName = (event.target as ChisoUITextField).value; }}></chiso-ui-text-field>
        <chiso-ui-text-field label="Project name (optional)" aria-label="Project name" placeholder="Use folder name" .value=${this.projectName} @input=${(event:Event) => { this.projectName = (event.target as ChisoUITextField).value; }}></chiso-ui-text-field>
        ${this.projectError ? html`<chiso-ui-feedback kind="error" appearance="panel" density="compact">${this.projectError}</chiso-ui-feedback>` : nothing}
        <div class="actions"><chiso-ui-button variant="quiet" ?disabled=${this.projectCreating} @click=${this.closeProjectDialog}>Cancel</chiso-ui-button><chiso-ui-button variant="primary" ?disabled=${this.projectCreating || !this.projectParent || !this.validNewFolderName(this.projectFolderName.trim())} @click=${() => void this.createProject()}>${this.projectCreating ? 'Creating…' : 'Create project'}</chiso-ui-button></div>
      </div></chiso-ui-dialog>` : nothing)}`;
  }

  override render() {
    if (!phoneWorkspaceConnected()) return html`<chiso-phone-workspace></chiso-phone-workspace>`;
    const selectedProject = sdkChats.projects.find(project => project.id === this.projectId && (project.remoteHost || '') === this.remoteHost);
    const projectName = selectedProject?.name || (this.remoteHost ? sdkChats.remoteHosts.find(host => host.id === this.remoteHost)?.name || 'Remote chat' : 'Chat');
    const models = this.catalog?.models || [];
    const selectedModel = models.find(item => item.id === this.model);
    const efforts = selectedModel ? selectedModel.efforts || [] : !this.savedDefaultError && this.harness === 'codex' && this.model ? ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] : [];
    if (this.openingMessage) return html`<chiso-sdk-chat .openingMessage=${this.openingMessage} .remoteHost=${this.creationHost} .compact=${this.compact}>
      <div slot="header">${this.renderTopbar(projectName)}</div>
      <div slot="composer" class="opening-composer">${this.renderComposer(selectedProject,models,selectedModel,efforts)}</div>
    </chiso-sdk-chat>`;
    if (this.startOptions?.length === 0) return html`
      ${this.renderTopbar(projectName)}
      <div class="main setup"><div class="content">
        <h1>Choose your coding agent</h1>
        <p class="setup-intro">Add an agent in Settings</p>
        ${this.composeActivity()}
        <chiso-ui-button variant="primary" @click=${this.openAgentSettings}>Open agent settings</chiso-ui-button>
      </div></div>`;
    return html`
    ${this.renderTopbar(projectName)}
    <div class="main"><div class="content">
      <div class="identity" role="img" aria-label="Chiso">
        <span class="stamp-layer stamp-ink" aria-hidden="true" style=${`mask-image:url("${appIconImage(this.backdrop, 'stamp-ink.png', this.appTheme)}")`}></span>
        <span class="stamp-layer stamp-paper" aria-hidden="true" style=${`mask-image:url("${appIconImage(this.backdrop, 'stamp-paper.png', this.appTheme)}")`}></span>
      </div>
      ${this.renderComposer(selectedProject,models,selectedModel,efforts)}
    </div></div>
  `; }
}

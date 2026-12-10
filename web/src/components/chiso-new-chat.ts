import { readComposeAttachments, saveComposeAttachments } from '../lib/compose-attachments.js';
import { readComposeCreation, saveComposeCreation } from '../lib/compose-creation.js';
import { composeReadinessStyles } from '../lib/compose-readiness.js';
import { readOfflineSnapshot, writeOfflineSnapshot } from '../lib/offline-snapshots.js';
import { readChatChoices, savedChatChoices } from '../lib/chat-choice-reads.js';
import { hasOfflineIdentity, offlineStorageKey } from '../lib/offline-scope.js';
import { notificationFetch as fetch, isConnectionRecoveryError } from '../lib/app-notifications.js';
import { popupPresence } from '../lib/popup-presence.js';
import { chatActivity, chatActivityStyles } from './chat-activity.js';
import { subtleScrollbars } from '../lib/subtle-scrollbars.js';
import { floatPopup } from '../lib/floating-popup.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sdkChats, sdkHarnessLabel, type FolderListing, type SDKProject, type SDKHarnessName } from '../lib/sdk-chats.js';
import { apiPath } from '../lib/base-path.js';
import { agentLibraryFor } from '../lib/agent-library-store.js';
import { store } from '../state.js';
import { appIconImage } from '../lib/pwa-icon.js';
import { remoteChatPath } from '../lib/remote-chat-routes.js';
import { ArrowLeft, ArrowUp, Check, ChevronDown, Folder, MessageCircle, Network, Plus } from 'lucide';
import { icon } from '../lib/icons.js';
import { chatComposerAttachment } from './chat-composer-attachment.js';
import '../ui/button.js';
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

type ProviderName = 'openai' | 'anthropic' | 'github' | 'configured';
type StartOption = { harness: SDKHarnessName; provider: ProviderName };
const promptMemory=new Map<string,string>();
const promptStorageFailures=new Set<string>();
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
  @state() private queuedStart?: { draft:string; target:string; attachments:Attachment[]; harness:string; selection?:string };
  @state() private queuedNotice = '';
  @state() private creationUncertain = false;
  private creationId = '';
  private creationHost = '';
  private startSelection() { return JSON.stringify([this.provider,this.model,this.effort,this.useHarnessDefault]); }
  private startTarget() { return JSON.stringify([this.remoteHost,this.projectId,this.folder,this.workMode]); }
  private cancelQueuedStart(message = 'Queued send cancelled. Your draft is ready to edit.') {
    if (!this.queuedStart) return;
    this.queuedStart = undefined; this.queuedNotice = message;
  }
  private flushQueuedStart() {
    const intent = this.queuedStart;
    if (!intent || !this.isConnected) return;
    if (intent.target !== this.startTarget() || intent.draft !== this.flushPrompt() || intent.attachments.length !== this.attachments.length || intent.attachments.some((a,i) => a !== this.attachments[i])) { this.cancelQueuedStart(); return; }
    if (intent.harness !== this.harness) { this.cancelQueuedStart('Agent changed. Review the controls and send again.'); return; }
    if (this.catalogLoading || !this.catalog || this.savedCatalog || this.catalogError || !this.startOptions?.some(option => option.harness === this.harness)) return;
    if (intent.selection && intent.selection !== this.startSelection()) { this.cancelQueuedStart('Chat settings changed. Review the controls and send again.'); return; }
    if (!navigator.onLine || this.busy || this.folderSelecting || this.creationUncertain || this.savedDefaultError || this.unifiedChoiceIncomplete ||
        (this.customModel && !this.model.trim()) || this.attachments.some(file => file.uploading || file.error)) return;
    this.queuedStart = undefined;
    void this.send();
  }
  @state() private waitingForAgent = false;
  @state() private catalogError = '';
  @state() private savedCatalog = false;
  private catalogVersion = 0;
  private catalogController?: AbortController;
  private startOptionsVersion = 0;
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
    .main > .content > chiso-ui-feedback { margin:var(--ui-space-5) 0; }
    .setup-intro { margin:0 0 var(--ui-space-7); color:var(--ui-text-muted); font-size:var(--ui-text-lg); }
    .setup-refresh { margin-top:var(--ui-space-6); }
    .receipt { display:flex; align-items:center; gap:var(--ui-space-4); margin:var(--ui-space-5) var(--ui-space-1) 0; color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .receipt::before { content:''; width:var(--ui-attention-mark-size); height:var(--ui-attention-mark-size); border-radius:50%; background:var(--ui-accent); animation:receipt-pulse var(--ui-motion-pulse) ease-in-out infinite; }
    @keyframes receipt-pulse { 50% { opacity:.35; transform:scale(.7); } }
    @media (prefers-reduced-motion:reduce) { .receipt::before { animation:none; } }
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
    .composer { container-type:inline-size; container-name:new-chat-compose; }
    .compose-choices { display:flex; flex:1 1 0%; flex-wrap:nowrap; align-items:center; min-width:0; min-height:var(--ui-control-md); gap:var(--ui-space-2); }
    .compose-choices > .agent-picker,.compose-choices > .settings-picker { flex:0 1 auto; min-width:0; }
    @container new-chat-compose (max-width:380px) {
      .compose-choices { flex-direction:column; align-items:flex-start; gap:var(--ui-space-1); min-height:calc(var(--ui-control-md) * 2 + var(--ui-space-1)); }
      .compose-choices > .settings-picker { align-self:stretch; }
    }
    @media(pointer:coarse) {
      .composer-actions,.compose-choices { min-height:var(--ui-control-lg); }
      @container new-chat-compose (max-width:380px) {
        .compose-choices { min-height:calc(var(--ui-control-lg) * 2 + var(--ui-space-1)); }
      }
    }
    .composer-actions .attach-picker,.composer-actions .send { width:var(--ui-control-md); height:var(--ui-control-md); }
    .composer-actions .send::part(button) { width:var(--ui-control-sm); height:var(--ui-control-sm); min-height:var(--ui-control-sm); margin:auto; border-radius:50%; }
    .composer-actions .agent-picker { max-width:var(--ui-new-chat-harness-width); }
    .composer-actions .agent-picker::part(summary) { min-height:var(--ui-control-md); }
    .composer-actions .chat-picker { flex:1 1 0; min-width:var(--ui-control-md); max-width:var(--ui-picker-trigger-compact-width); }
    .composer-actions .chat-picker::part(summary) { width:100%; min-height:var(--ui-control-md); }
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

  private readonly markOffline = () => {if(this.catalog)this.savedCatalog=true;this.requestUpdate();};
  private readonly resumeSavedChoices = () => {if(this.isConnected && (this.savedCatalog || this.catalogError || this.error)) {if(this.startOptions?.length)void this.loadCatalog();else void this.loadStartOptions();}};
  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener('offline',this.markOffline); window.addEventListener('online',this.resumeSavedChoices);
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
    const creation = readComposeCreation(this.promptKey());
    if (creation) { this.creationId = creation.id; this.creationHost = creation.host; this.creationUncertain = true; }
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
      writeOfflineSnapshot(`new-chat-location:${bootHost}`,listing);
      this.listing = listing; if (!this.folder) { this.folder = listing.base; void this.loadCatalog(); }
    }).catch(error => {
      if(this.remoteHost !== bootHost) return;
      const saved=isConnectionRecoveryError(error) ? readOfflineSnapshot<FolderListing>(`new-chat-location:${bootHost}`)?.value : undefined;
      if(saved) {this.listing=saved;if(!this.folder)this.folder=saved.base;void this.loadCatalog();}
      else this.error=String(error);
    });
  }
  override disconnectedCallback() {
    this.cancelQueuedStart();
    window.removeEventListener('offline',this.markOffline); window.removeEventListener('online',this.resumeSavedChoices);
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
    if (this.isConnected && changed.has('attachments')) saveComposeAttachments(this.promptKey(),this.attachments);
    this.flushQueuedStart();
    if (!this.pickerOpen) {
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
    if (!this.queuedStart) this.queuedNotice = '';
    this.cancelQueuedStart();
    const receipt = readComposeCreation(this.promptKey());
    if (receipt) saveComposeCreation(this.promptKey(),{...receipt,superseded:true,recoveryDraft:(event.currentTarget as HTMLTextAreaElement).value});
    const textarea = event.currentTarget as HTMLTextAreaElement;
    const value = textarea.value;
    this.pendingPrompt = value;
    this.promptHasContent = !!value.trim();
    if (this.promptTimer) window.clearTimeout(this.promptTimer);
    this.promptTimer = window.setTimeout(() => this.flushPrompt(), 700);
    syncTextareaSizing(textarea);
  }
  private promptKey() {return offlineStorageKey(`new-chat-draft:${JSON.stringify([this.initialRemoteHost,this.initialProject,this.initialFolder])}`);}
  private readonly flushPromptOnHide = () => {this.flushPrompt();};
  private flushPrompt(): string {
    if (this.pendingPrompt === undefined) return this.prompt;
    const value = this.pendingPrompt;
    if (this.promptTimer) window.clearTimeout(this.promptTimer);
    this.promptTimer = undefined;
    this.pendingPrompt = undefined;
    this.prompt = value;
    const key=this.promptKey();promptMemory.set(key,value);
    if (!hasOfflineIdentity()) {promptStorageFailures.add(key); return value;}
    try {if(value)localStorage.setItem(key,value);else localStorage.removeItem(key);if(hasOfflineIdentity())promptStorageFailures.delete(key);else promptStorageFailures.add(key);} catch {promptStorageFailures.add(key);}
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
    this.error = '';
    try {
      const project = await sdkChats.useFolderProject(path, this.remoteHost);
      this.selectFolderProject(project);
    } catch (error) { this.error = error instanceof Error ? error.message : String(error); }
    finally { this.folderSelecting = false; }
  }
  private selectExistingProject(project: {id:string;path:string}) {
    this.workMode = 'local';
    this.selectFolderProject(project);
  }
  private selectFolderProject(project: {id:string;path:string}) {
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
      if (result.error) { this.error = result.error; return; }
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
    } catch (error) { if (this.remoteHost === host) this.error = error instanceof Error ? error.message : String(error); }
  }
  private openRemoteSettings() {
    this.pickerOpen = false;
    this.nodePickerOpen = false;
    this.dispatchEvent(new CustomEvent('launcher-action', { detail:{action:'settings',section:'remotes'}, bubbles:true, composed:true }));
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
    const params = new URLSearchParams({ harness:this.harness, projectPath:path, savedDefaults:String(!this.explicitChoice), model:this.explicitChoice && !this.customModel ? this.model : '', provider:this.harness === 'amplifier-unified' && this.provider !== 'configured' ? this.provider : '' });
    const url=apiPath(remoteChatPath(this.remoteHost, `/api/sdk-chat-catalog?${params}`));
    let status=0;
    let permanent=false;
    try {
      if(!navigator.onLine) throw new Error('Offline');
      const response = await readChatChoices(url, controller.signal);
      status=response.status;
      permanent=['authentication','permission'].includes(response.headers.get('X-Chiso-Error-Code') || '');
      if (!response.ok) throw new Error((await response.text()).trim());
      const catalog = await response.json() as ChatCatalog;
      if (!this.isConnected || version !== this.catalogVersion) return;
      this.catalog = catalog;
      this.waitingForAgent = false;
      this.savedCatalog = false;
      this.catalogHarness = `${this.remoteHost}:${this.harness}`;
      this.catalogPath = path;
      this.provider = this.harness === 'amplifier-unified' ? catalog.provider || 'configured' : this.provider;
      if (!this.explicitChoice) {
        this.model = catalog.model || '';
        this.effort = catalog.effort || '';
        this.customModel = false;
        this.savedDefaultError = catalog.savedDefaultError || '';
      }
    } catch (error) {
      if (this.isConnected && version === this.catalogVersion) {
        const candidate = !permanent && (!status || status >= 500) ? savedChatChoices<ChatCatalog>(url) : undefined;
        const saved=candidate && typeof candidate.model==='string' && Array.isArray(candidate.models) ? candidate : undefined;
        if(saved) {this.catalog=saved;this.model=saved.model;this.effort=saved.effort;this.savedCatalog=true;}
        else if (previous) {
          this.savedCatalog=true;
          this.catalog = previous;
          this.provider = previous.provider || this.provider;
          this.model = previousModel;
          this.effort = previousEffort;
        }
        this.catalogError = this.savedCatalog && !permanent ? '' : error instanceof Error ? error.message : String(error);
      }
    } finally { if (version === this.catalogVersion) this.catalogLoading = false; }
  }
  private get unifiedChoiceIncomplete() {
    return this.harness === 'amplifier-unified' && this.provider !== 'configured' && !this.model;
  }
  private onModelChange(value: string) {
    this.cancelQueuedStart();
    this.savedDefaultError = '';
    this.useHarnessDefault = !value;
    this.explicitChoice = true;
    this.customModel = value === '__custom__';
    this.model = this.customModel ? '' : value;
    this.effort = '';
    if (this.model && ['antigravity', 'opencode'].includes(this.harness)) void this.loadCatalog();
  }
  private pickerChoice(name: string, hint: string, selected: boolean, action: () => void) {
    return html`<chiso-ui-choice-item .label=${name} .description=${hint} ?selected=${selected} ?disabled=${this.savedCatalog || this.catalogLoading} @click=${() => { this.cancelQueuedStart(); action(); }}></chiso-ui-choice-item>`;
  }
  private renderModelPicker(models: ModelOption[], selectedModel: ModelOption | undefined, efforts: string[]) {
    const unified = this.harness === 'amplifier-unified';
    const effortIndex = Math.max(0, efforts.indexOf(this.effort || selectedModel?.defaultEffort || efforts[0]));
    const modelLabel = selectedModel?.label || this.model || (this.catalog?.defaultModel ? `Default (${this.catalog.defaultModel})` : 'Model');
    const providerDescription = this.harness === 'codex' ? 'OpenAI' : this.harness === 'claude' ? 'Anthropic' : 'Configured in agent';
    return html`<chiso-ui-choice-picker class="chat-picker settings-picker" label="Provider, model and thinking" .summary=${`${modelLabel}${this.effort ? ` · ${this.effort}` : ''}`} placement="above" panel-align="right">
      <chiso-ui-choice-section heading="Provider" .description=${unified ? '' : `${providerDescription} · managed by ${sdkHarnessLabel(this.harness)}`}>
        ${unified ? (this.catalog?.providers || []).map(value => this.pickerChoice(providerLabel(value), '', this.provider === value, () => { this.onModelChange(''); this.provider = value; void this.loadCatalog(); })) : nothing}
      </chiso-ui-choice-section>
      <chiso-ui-choice-section heading="Model" separated>
        <chiso-ui-choice-list>
          ${this.pickerChoice(this.catalog?.defaultModel ? `Harness default (${this.catalog.defaultModel})` : 'Harness default', '', !this.customModel && !this.model, () => { this.onModelChange(''); if (unified) this.provider = 'configured'; })}
          ${this.model && !selectedModel && !this.customModel && !this.savedDefaultError ? this.pickerChoice(this.model, '', true, () => this.onModelChange(this.model)) : nothing}
          ${models.map(item => this.pickerChoice(item.label, item.id, !this.customModel && this.model === item.id, () => this.onModelChange(item.id)))}
          ${unified ? nothing : this.pickerChoice('Other model ID…', '', this.customModel, () => this.onModelChange('__custom__'))}
        </chiso-ui-choice-list>
        ${this.customModel ? html`<chiso-ui-text-field class="custom-model" aria-label="Model ID" placeholder="Model ID" .value=${this.model} @input=${(event:Event) => { this.model = (event.target as ChisoUITextField).value; }}></chiso-ui-text-field>` : nothing}
      </chiso-ui-choice-section>
      ${unified && efforts.length ? html`<chiso-ui-choice-section heading="Thinking" separated>${['', ...efforts].map(value => this.pickerChoice(value || 'Default', '', value === this.effort, () => { this.cancelQueuedStart(); this.effort = value; this.explicitChoice = true; }))}</chiso-ui-choice-section>` : efforts.length > 1 ? html`<chiso-ui-choice-section separated><chiso-ui-range-field label="Thinking" accessible-label="Thinking effort" .min=${0} .max=${efforts.length - 1} .value=${effortIndex} .valueLabels=${efforts} .minLabel=${efforts[0]} .maxLabel=${efforts[efforts.length - 1]} ?disabled=${this.savedCatalog} @input=${(event:Event) => { this.cancelQueuedStart(); this.effort = efforts[(event.target as ChisoUIRangeField).value]; this.explicitChoice = true; }}></chiso-ui-range-field></chiso-ui-choice-section>` : nothing}

    </chiso-ui-choice-picker>`;
  }
  private async loadStartOptions() {
    const version = ++this.startOptionsVersion;
    const host = this.remoteHost;
    const key=`start-options:${host}`;
    try {
      if (!navigator.onLine) throw new TypeError('Offline');
      const options = (await agentLibraryFor(host).startOptions()).filter(option => option.harness !== 'amplifier');
      if (!this.isConnected || version !== this.startOptionsVersion || host !== this.remoteHost) return;
      writeOfflineSnapshot(key,options);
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
        const status=(error as {status?:number})?.status;
        const candidate=(status ? status>=500 : error instanceof TypeError || isConnectionRecoveryError(error)) ? readOfflineSnapshot<StartOption[]>(key)?.value : undefined;
        const saved=Array.isArray(candidate) && candidate.every(option=>option && typeof option.harness==='string' && typeof option.provider==='string') ? candidate : undefined;
        if(saved) {this.startOptions=saved;this.savedCatalog=true;const selected=saved.find(item=>item.harness===this.initialHarness)||saved[0];if(selected)this.onHarnessChange(selected.harness);}
        else this.error = error instanceof Error ? error.message : String(error);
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
    this.cancelQueuedStart();
    const item = this.attachments.find(a => a.localId === localId);
    if (item?.preview) URL.revokeObjectURL(item.preview);
    this.attachments = this.attachments.filter(a => a.localId !== localId);
  }
  private async send() {
    const draft = this.flushPrompt();
    const prompt = this.harness === 'amplifier-unified' ? draft : draft.trim();
    if (!navigator.onLine || this.creationUncertain) return;
    if ((!prompt.trim() && !this.attachments.length) || this.busy || this.folderSelecting || this.attachments.some(a => a.uploading || a.error)) return;
    if (this.catalogLoading || !this.catalog || this.savedCatalog || this.catalogError || !this.startOptions?.some(item => item.harness === this.harness)) {
      if (!this.queuedStart) { this.queuedNotice = ''; this.queuedStart = {draft,target:this.startTarget(),attachments:[...this.attachments],harness:this.harness,selection:this.catalog && this.catalogHarness === `${this.remoteHost}:${this.harness}` ? this.startSelection() : undefined}; }
      return;
    }
    if (this.savedDefaultError || this.unifiedChoiceIncomplete || (this.customModel && !this.model.trim())) return;
    const prior = readComposeCreation(this.promptKey());
    if (prior) { this.creationId = prior.id; this.creationHost = prior.host; this.creationUncertain = true; return; }
    this.busy = true; this.error = ''; this.queuedNotice = '';
    this.creationId = crypto.randomUUID().replaceAll('-', ''); this.creationHost = this.remoteHost;
    const target = this.startTarget(), key = this.promptKey(), sent = [...this.attachments];
    const request = { creationId:this.creationId, remoteHost:this.remoteHost, workspaceId:this.projectId === 'ungrouped' ? undefined : this.projectId, projectPath:this.folder, workMode:this.workMode, harness:this.harness, provider:this.provider, model:this.model.trim(), effort:this.effort, useHarnessDefault:this.useHarnessDefault, prompt, attachments:sent.map(a => a.id!) };
    saveComposeCreation(key,{id:this.creationId,host:this.creationHost,draft,attachmentIds:sent.flatMap(item => item.id ? [item.id] : [])});
    try {
      const chat = await sdkChats.create(request);
      const submittedReceipt = readComposeCreation(key);
      saveComposeCreation(key,undefined);
      this.flushPrompt();
      let savedDraft = promptMemory.get(key);
      if (savedDraft === undefined) { try { savedDraft = localStorage.getItem(key) ?? undefined; } catch { /* Optional storage. */ } }
      if (!submittedReceipt?.superseded && target === this.startTarget() && this.prompt === draft && (savedDraft === undefined || savedDraft === draft)) {
        this.prompt = ''; this.promptHasContent = false;
        promptMemory.delete(key); promptStorageFailures.delete(key);
        try {localStorage.removeItem(key);} catch { /* Storage unavailable. */ }
      }
      this.attachments = this.attachments.filter(item => !sent.includes(item));
      const retained = retainedStartAttachments.get(key);
      const remaining = retained ? retained.filter(item => !sent.includes(item)) : this.attachments;
      if (retained) retainedStartAttachments.set(key,remaining);
      saveComposeAttachments(key,remaining);
      for (const item of sent) if (item.preview) URL.revokeObjectURL(item.preview);
      if (target === this.startTarget() && this.isConnected) this.dispatchEvent(new CustomEvent('chat-created', { detail:{sessionId:chat.id}, bubbles:true, composed:true }));
      else this.queuedNotice = 'Message sent to the original chat. Your current draft is preserved.';
    } catch (error) { this.creationUncertain = !!(error && typeof error === 'object' && 'creationUncertain' in error); if (!this.creationUncertain) saveComposeCreation(key,undefined); this.error = error instanceof Error ? error.message.trim() : String(error); }
    finally { this.busy = false; }
  }
  private async reconcileCreatedChat() {
    if (this.busy) return;
    const key = this.promptKey(), target = this.startTarget();
    const receipt = readComposeCreation(key);
    if (!receipt) return;
    this.busy = true;
    try {
      const chat = await sdkChats.reconcileCreation(receipt.id,receipt.host);
      if (!chat) { this.error = 'Opening message acceptance is still unconfirmed. It has not been sent again.'; return; }
      const currentReceipt = readComposeCreation(key) || receipt;
      if (this.isConnected && target === this.startTarget()) {
        this.flushPrompt();
        if (!currentReceipt.superseded && currentReceipt.draft !== undefined && this.prompt === currentReceipt.draft) {
          this.prompt = ''; this.promptHasContent = false;
          promptMemory.delete(key); promptStorageFailures.delete(key);
          try {localStorage.removeItem(key);} catch { /* Memory retains the cleanup. */ }
        }
        const ids = new Set(currentReceipt.attachmentIds || []);
        this.attachments = this.attachments.filter(item => {
          if (!item.id || !ids.has(item.id)) return true;
          if (item.preview) URL.revokeObjectURL(item.preview); return false;
        });
        saveComposeAttachments(key,this.attachments);
      }
      saveComposeCreation(key,undefined); this.creationUncertain = false;
      if (this.isConnected && target === this.startTarget()) this.dispatchEvent(new CustomEvent('chat-created', {detail:{sessionId:chat.id},bubbles:true,composed:true}));
      else this.queuedNotice = 'The opening message was confirmed in the original chat.';
    } catch (error) { if (target === this.startTarget()) this.error = error instanceof Error ? error.message : String(error); }
    finally { this.busy = false; }
  }
  private renderTopbar(projectName: string) {
    return html`<chiso-ui-screen-header .section=${projectName} heading="New chat" label="New chat" with-section-icon><span slot="section-icon">${icon(this.remoteHost ? Network : this.projectId === 'ungrouped' ? MessageCircle : Folder,{size:14})}</span></chiso-ui-screen-header>`;
  }

  override render() {
    const selectedProject = sdkChats.projects.find(project => project.id === this.projectId && (project.remoteHost || '') === this.remoteHost);
    const projectName = selectedProject?.name || (this.remoteHost ? sdkChats.remoteHosts.find(host => host.id === this.remoteHost)?.name || 'Remote chat' : 'Chat');
    const models = this.catalog?.models || [];
    const selectedModel = models.find(item => item.id === this.model);
    const efforts = selectedModel ? selectedModel.efforts || [] : !this.savedDefaultError && this.harness === 'codex' && this.model ? ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] : [];
    if (this.startOptions?.length === 0) return html`
      ${this.renderTopbar(projectName)}
      <div class="main setup"><div class="content">
        <h1>Choose your coding agent</h1>
        <p class="setup-intro">Install and enable an agent in Settings to start a chat. Available agents appear automatically.</p>
        <chiso-ui-button variant="primary" @click=${this.openAgentSettings}>Open agent settings</chiso-ui-button>
        ${this.error ? html`<chiso-ui-feedback local kind="error" appearance="panel">${this.error}</chiso-ui-feedback>` : nothing}
      </div></div>`;
    return html`
    ${this.renderTopbar(projectName)}
    <div class="main"><div class="content">
      <div class="identity" role="img" aria-label="Chiso">
        <span class="stamp-layer stamp-ink" aria-hidden="true" style=${`mask-image:url("${appIconImage(this.backdrop, 'stamp-ink.png', this.appTheme)}")`}></span>
        <span class="stamp-layer stamp-paper" aria-hidden="true" style=${`mask-image:url("${appIconImage(this.backdrop, 'stamp-paper.png', this.appTheme)}")`}></span>
      </div>
      ${chatActivity()}
      ${promptStorageFailures.has(this.promptKey()) ? html`<chiso-ui-feedback local kind="empty" density="compact">Keep this window open: this draft couldn’t be saved.</chiso-ui-feedback>` : nothing}
      ${this.savedCatalog ? html`<p role="status">Saved models · Reconnect before starting a chat.</p>` : nothing}
      ${this.creationUncertain ? html`<chiso-ui-feedback local kind="empty" density="compact">Opening message needs confirmation.<chiso-ui-button slot="action" size="small" ?disabled=${this.busy} @click=${() => void this.reconcileCreatedChat()}>Check status</chiso-ui-button></chiso-ui-feedback>` : nothing}
      ${this.queuedStart ? html`<chiso-ui-feedback local kind="empty" density="compact"><span role="status">Send queued. Edit or cancel.</span>${this.catalogError || this.savedCatalog ? html`<chiso-ui-button slot="action" size="small" @click=${() => { if (!this.catalogLoading) { if (this.startOptions?.length) void this.loadCatalog(); else void this.loadStartOptions(); } }}>Retry settings</chiso-ui-button>` : nothing}<chiso-ui-button slot="action" size="small" @click=${() => this.cancelQueuedStart()}>Cancel</chiso-ui-button></chiso-ui-feedback>` : this.queuedNotice ? html`<span role="status">${this.queuedNotice}</span>` : nothing}
      <div class="composer" @paste=${this.onPaste} @dragenter=${this.onDragEnter} @dragover=${this.onDragOver} @dragleave=${this.onDragLeave} @drop=${this.onDrop}>
        ${this.attachments.length ? html`<div class="attachments" role="list" aria-label="Attached files">${this.attachments.map(a => html`<chiso-ui-attachment role="listitem" file-name=${a.file.name} preview-url=${a.preview ?? ''} state=${a.error ? 'error' : a.uploading ? 'uploading' : 'ready'} error=${a.error ?? ''} @attachment-remove=${() => this.removeAttachment(a.localId)}></chiso-ui-attachment>`)}</div>` : nothing}
        ${this.clipboardError ? html`<chiso-ui-feedback kind="error" density="compact">${this.clipboardError}</chiso-ui-feedback>` : nothing}
        <div class="textarea-sizing ${nativeTextareaSizing ? 'native-textarea-sizing' : 'legacy-textarea-sizing'}"><textarea aria-label="First message" placeholder="Describe what you want to work on…" .value=${this.prompt} @input=${this.onPromptInput} @keydown=${(e:KeyboardEvent) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void this.send(); } }}></textarea><div class="textarea-mirror" aria-hidden="true"></div></div>
        <div class="composer-actions">
          <input class="file-input" type="file" multiple aria-label="Choose files to attach" @change=${this.onPick}>
          ${chatComposerAttachment(() => this.shadowRoot?.querySelector<HTMLInputElement>('.file-input')?.click(), this.acceptsImages ? () => void this.pasteImageFromClipboard() : undefined)}
          <div class="compose-choices">${this.startOptions?.length ? html`<chiso-ui-choice-picker class="agent-picker" label="Agent" .summary=${sdkHarnessLabel(this.harness)} placement="above" appearance="plain" panel-align="left">
            <chiso-ui-choice-section heading="Available agents"><chiso-ui-choice-list>${this.startOptions.map(option => html`<chiso-ui-choice-item .label=${sdkHarnessLabel(option.harness)} ?selected=${this.harness === option.harness} @click=${(event:Event) => { this.cancelQueuedStart(); this.userSelectedHarness = true; this.onHarnessChange(option.harness); (event.currentTarget as HTMLElement).closest('chiso-ui-choice-picker')?.close(); }}></chiso-ui-choice-item>`)}</chiso-ui-choice-list></chiso-ui-choice-section>
            <chiso-ui-choice-section separated><chiso-ui-choice-item label="Add or manage agents…" @click=${(event:Event) => { (event.currentTarget as HTMLElement).closest('chiso-ui-choice-picker')?.close(); this.openAgentSettings(); }}></chiso-ui-choice-item></chiso-ui-choice-section>
          </chiso-ui-choice-picker>` : nothing}
          ${this.catalog ? this.renderModelPicker(models, selectedModel, efforts) : nothing}</div>
          <chiso-ui-button class="send" size="small" icon-only variant="primary" accessible-label="Send message" ?disabled=${!navigator.onLine || this.creationUncertain || !!this.queuedStart || (!this.promptHasContent && !this.attachments.length) || this.busy || this.folderSelecting || (!this.catalogLoading && !!this.catalog && (this.savedDefaultError || this.unifiedChoiceIncomplete || (this.customModel && !this.model.trim()))) || this.attachments.some(a => a.uploading || !!a.error)} @click=${() => void this.send()}>${icon(ArrowUp,{size:16})}</chiso-ui-button>
        </div>

        ${this.dropActive ? html`<div class="drop-overlay" role="status">Drop files to attach</div>` : nothing}
      </div>
      <div class="context-bar">
        <div class="project-picker"><button class="project-trigger" type="button" aria-label="Session location" aria-haspopup="menu" aria-expanded=${this.pickerOpen} @click=${() => { this.pickerOpen = !this.pickerOpen; this.nodePickerOpen = false; }}>
          ${icon(this.remoteHost ? Network : this.projectId === 'ungrouped' ? MessageCircle : Folder,{size:15})}<span>${selectedProject?.name || (this.remoteHost ? sdkChats.remoteHosts.find(host => host.id === this.remoteHost)?.name || 'Remote chat' : 'Chat')}</span>${icon(ChevronDown,{size:14})}
        </button>
        ${this.pickerOpen ? html`<div class="project-options" role="menu" aria-label="Session location">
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
            ${sdkChats.remoteHosts.length ? html`<chiso-ui-menu-item @click=${() => { this.nodePickerOpen = true; }}>${icon(Network,{size:16})}<span class="option-copy">Choose machine…</span></chiso-ui-menu-item>` : nothing}
            ${!sdkChats.remoteHosts.length ? html`<chiso-ui-menu-item @click=${this.openRemoteSettings}>${icon(Network,{size:16})}<span class="option-copy">Set up SSH machine…</span></chiso-ui-menu-item>` : nothing}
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
      </div></chiso-ui-dialog>` : nothing)}
      ${this.busy ? html`<div class="receipt" role="status">Message received · Creating chat…</div>` : nothing}
      ${this.savedDefaultError ? html`<chiso-ui-feedback kind="error" appearance="panel">${this.savedDefaultError}. Choose another model or update AI Settings.</chiso-ui-feedback>` : nothing}
      ${this.catalogError ? html`<chiso-ui-feedback local kind="error" appearance="panel">Could not load models: ${this.catalogError}<chiso-ui-button slot="action" size="small" @click=${() => void this.loadCatalog()}>Retry</chiso-ui-button></chiso-ui-feedback>` : nothing}
      ${this.error ? html`<chiso-ui-feedback local kind="error" appearance="panel">${this.error}</chiso-ui-feedback>` : nothing}
    </div></div>
  `; }
}

import { inertWhen } from '../lib/inert-background.js';
import { NotificationErrors } from '../lib/notification-errors.js';
import { nativeBrowserLayers, nativeLayerChange } from '../lib/native-browser-layers.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { popupPresence } from '../lib/popup-presence.js';
import { goalControl } from '../lib/goal-controls.js';
import { fileReferenceOpen, type FileReferenceContext, type FileReferenceNavigation } from '../lib/file-reference.js';
import './chiso-memory.js';
import './chiso-remote-browser.js';
import type {ChisoRemoteBrowser} from './chiso-remote-browser.js';
import type {BrowserTabState,BrowserClientState,BrowserCapabilities} from '../lib/browser/types.js';
import { LitElement, html, nothing, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { customElement, property, state } from 'lit/decorators.js';
import { Activity, ArrowLeft, ArrowUp, AudioLines, BookOpen, Bot, CircleUserRound, MousePointer2, Monitor, Check, ChevronDown, ChevronRight, ChevronsDownUp, CircleDot, Code2, Copy, Download, Ellipsis, ExternalLink, File, FilePlus, FileImage, FileJson, FileText, Folder, FolderOpen, FolderPlus, GitCompare, Globe2, Maximize2, MessageCircleQuestionMark, Minimize2, NotebookPen, PanelRight, Pause, Play, Plus, RefreshCw, RotateCcw, Search, Sparkles, Target, Trash2, Upload, X, type IconNode } from 'lucide';
import { apiPath } from '../lib/base-path.js';
import { browserStorageKey } from '../lib/browser-storage.js';
import { rememberChatHost, remoteChatPath } from '../lib/remote-chat-routes.js';
import type { SDKChat } from '../lib/sdk-chats.js';
import { pointReference, type PopupReference } from '../lib/floating-popup.js';
import { icon } from '../lib/icons.js';
import { parseMarkdown } from '../lib/markdown-stream.js';
import { renderSegments } from '../lib/markdown-view.js';
import type { PartialBlock } from '@blocknote/core';
import './chiso-sdk-pdf-preview.js';
import './chiso-markdown-document.js';
import './chiso-monaco-source.js';
import './chiso-monaco-diff.js';
import './chiso-chat-coordination.js';
import './chiso-side-chat.js';
import './chiso-voice-companion.js';
import type { ChisoVoiceCompanion, VoiceEntry } from './chiso-voice-companion.js';
import type { SDKVoiceState } from '../lib/sdk-voice-session.js';
import type { ChisoSideChat } from './chiso-side-chat.js';
import type { ChisoUITabStrip } from '../ui/tab-strip.js';
import './chiso-meetings.js';
import './chiso-chat-meta.js';
import '../ui/action-tile.js';
import '../ui/breadcrumb.js';
import '../ui/button.js';
import '../ui/command-search.js';
import '../ui/dialog.js';
import '../ui/empty-state.js';
import '../ui/feedback.js';
import '../ui/pane-divider.js';
import '../ui/menu.js';
import '../ui/rail-row.js';
import '../ui/select.js';
import '../ui/tab-strip.js';
import type { TabStripItem } from '../ui/tab-strip.js';
import '../ui/text-field.js';
import '../ui/text-area.js';
import type { ChisoUITextArea } from '../ui/text-area.js';
import type { ChisoUISelect } from '../ui/select.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import type { ChisoUIRailRow } from '../ui/rail-row.js';
import type { ChisoUIButton } from '../ui/button.js';
import type { FeedbackKind } from '../ui/feedback.js';
type Artifact = {
  path: string; name: string; size: number; modified: number;
  kind: 'markdown' | 'text' | 'image' | 'download'; contentType: string;
  text: string; tooLarge: boolean; maxBytes: number; binary: boolean; revision?: string;
};

type FileDraft = { text: string; revision: string };
const fileDrafts = new Map<string, FileDraft>();
const fileSaves = new Set<string>();

window.addEventListener('beforeunload', (event: BeforeUnloadEvent) => {
  if (!fileDrafts.size) return;
  event.preventDefault();
  event.returnValue = '';
});

type Entry = { name: string; dir: boolean; size: number; modified: number };
type Listing = { root: string; path: string; entries: Entry[]; truncated: boolean };
type FileSnapshot = { artifact: Artifact; localSource: string; pdfBytes: Uint8Array<ArrayBuffer> | null };
const MAX_FILE_SNAPSHOTS = 4;
type ChangeRepo = { root: string; name: string; branch: string };
type ChangedFile = { repo: string; path: string; status: string };
type ChangeDetail = { repo: string; path: string; before: string; after: string; binary?: boolean; tooLarge?: boolean };
type PageBlockType = 'text' | 'heading' | 'heading2' | 'heading3' | 'bullet' | 'numbered' | 'check' | 'code' | 'quote' | 'divider' | 'instructions' | 'image' | 'file' | 'page';
type PageBlock = { id: string; type: PageBlockType; text: string; checked?: boolean; attachmentId?: string; childPageId?: string };
type NotePage = { id: string; parentId?: string; title: string; blocks: PageBlock[]; content?: PartialBlock[]; createdAt?: string; updatedAt?: string; revision?: number };
type NoteConflictDraft = { page: NotePage; capturedAt: string; reason?: 'conflict' | 'save-error' };

function legacyPageContent(blocks: PageBlock[], remoteHost = ''): PartialBlock[] {
  const converted = blocks.map((block): PartialBlock => {
    const attachment = block.attachmentId ? apiPath(remoteChatPath(remoteHost, `/api/sdk-chat-attachments/${encodeURIComponent(block.attachmentId)}`)) : '';
    if (block.type === 'image' && attachment) return { type:'image', props:{url:attachment, caption:block.text} };
    if (block.type === 'file' && attachment) return { type:'file', props:{url:attachment, caption:block.text, name:block.text} };
    if (block.type === 'divider') return { type:'divider' };
    if (block.type === 'page' && block.childPageId) return { type:'paragraph', content:[{type:'link', href:`#chiso-page-${block.childPageId}`, content:`↗ ${block.text || 'Untitled'}`}] };
    if (block.type.startsWith('heading')) return { type:'heading', props:{level:block.type === 'heading' ? 1 : block.type === 'heading2' ? 2 : 3}, content:block.text };
    if (block.type === 'bullet') return { type:'bulletListItem', content:block.text };
    if (block.type === 'numbered') return { type:'numberedListItem', content:block.text };
    if (block.type === 'check') return { type:'checkListItem', props:{checked:!!block.checked}, content:block.text };
    if (block.type === 'code') return { type:'codeBlock', content:block.text };
    if (block.type === 'quote') return { type:'quote', content:block.text };
    return { type:'paragraph', content:block.type === 'instructions' ? `Assistant instructions: ${block.text}` : block.text };
  });
  return converted.length ? converted : [{type:'paragraph'}];
}
type UtilityTabId = 'new' | 'side' | 'voice' | 'files' | 'coordination' | 'changes' | 'pages' | 'meetings' | 'browser' | 'goal' | 'meta' | 'memory';
type UtilityTab = { id: string; kind: UtilityTabId; pageId?: string; filePath?: string; fileLine?: number; fileContext?: FileReferenceContext; url?: string; title?: string; browserHost?:string; sideChatId?: string; draft?: string };
type BrowserState = {closed?:string[];host?:string; tabs?: (BrowserTabState & {stream?:BrowserTabState;nativeDirect?:boolean})[]; error?:string };
type BrowserBridge = { streaming?:boolean; platform?: 'android'|'mac'; chatPopout?: boolean; send: (message: Record<string, unknown>) => void };
declare global { interface Window { __chisoChatPopout?: () => void; __chisoDesktopBrowser?: BrowserBridge; __chisoPendingBrowserOpens?: {id:string;url:string;sessionId?:string;background?:boolean}[]; __chisoBrowserUtilityReady?: boolean } }
const TABS_KEY = 'chiso.sdk.utility.tabs.';
const BROWSER_RECENT_KEY = 'chiso.desktop.browser.recent';
const TAB_GLYPHS: Record<UtilityTabId, IconNode> = { new:Plus, side:MessageCircleQuestionMark, voice:AudioLines, changes:GitCompare, files:Folder, coordination:CircleDot, pages:NotebookPen, meetings:AudioLines, browser:Globe2, goal:Target, meta:Activity, memory:BookOpen };

function readableSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileGlyph(name: string, directory = false, open = false): IconNode {
  if (directory) return open ? FolderOpen : Folder;
  if (/\.(png|jpe?g|gif|webp|avif|svg|ico)$/i.test(name)) return FileImage;
  if (/\.(json|jsonc|toml|ya?ml)$/i.test(name)) return FileJson;
  if (/\.(tsx?|jsx?|go|py|rs|sh|css|html?)$/i.test(name)) return Code2;
  if (/\.(md|txt|csv|tsv|log)$/i.test(name)) return FileText;
  return File;
}

function fileLanguage(name: string): string {
  const extension = name.split('.').pop()?.toLowerCase() || '';
  return ({ ts:'TypeScript', tsx:'TypeScript React', js:'JavaScript', jsx:'JavaScript React', go:'Go', py:'Python', rs:'Rust', md:'Markdown', json:'JSON', css:'CSS', html:'HTML', svg:'SVG', sh:'Shell', yaml:'YAML', yml:'YAML', toml:'TOML', csv:'CSV', tsv:'TSV', pdf:'PDF', png:'Image', jpg:'Image', jpeg:'Image', webp:'Image' } as Record<string,string>)[extension] || 'Plain Text';
}

function tableRows(source: string, separator: string): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const pushCell = () => { if (row.length < 30) row.push(cell); cell = ''; };
  const pushRow = () => { pushCell(); if (row.some(value => value !== '')) rows.push(row); row = []; };
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { if (cell.length < 4000) cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else if (cell.length < 4000) cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === separator) pushCell();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      pushRow();
      if (rows.length >= 201) return { rows, truncated: i < source.length - 1 };
    } else if (cell.length < 4000) cell += char;
  }
  if (cell !== '' || row.length) pushRow();
  return { rows, truncated: false };
}

@customElement('chiso-sdk-utility')
export class ChisoSDKUtility extends LitElement {
  private readonly notificationErrors = new NotificationErrors(this);
  @property() sessionId = '';
  @property() projectId = '';
  @property({ type:Boolean, reflect:true, attribute:'project-mode' }) projectMode = false;
  @property({ attribute:false }) voiceEntries: VoiceEntry[] = [];
  @property() voiceState: SDKVoiceState = 'idle';
  @property({ type:Number }) voiceStartedAt = 0;
  @property({ type:Boolean }) voiceAvailable = false;
  @property({ type:Boolean }) voiceCanStart = true;
  @property() voiceError = '';
  @property() remoteHost = '';
  @property() projectPath = '';
  @property() goalText = '';
  @state() private goalEditing = false;
  @state() private goalDraft = '';
  private goalSaveRequested = false;
  private goalEditSessionId = '';
  @property() goalState = '';
  @property() goalLabel = 'No goal set';
  @property() goalSummary = '';
  @property({ attribute:false }) goalTransitions: {at:string;label:string}[] = [];
  @property({ attribute:false }) goalHistory: {revision:number;condition:string;at:string;provenance?:string}[] = [];
  @property({ type:Boolean }) goalHumanPaused = false;
  @property({ type:Boolean }) goalControlPending = false;
  @property({ type:Boolean }) goalClearSupported = true;
  @property({ type:Boolean }) goalRefinePending = false;
  @property({ type:Boolean }) goalRefineDisabled = false;
  @property() goalFeedback = '';
  @property({ attribute:false }) goalResumeReceipt?: {source:string;status:string;detail?:string};
  @property({ type:Boolean }) goalFeedbackError = false;
  @property({ type: Boolean, reflect: true, attribute: 'terminal-mode' }) terminalMode = false;
  @property({ type: Boolean }) focused = false;
  @property({ attribute: false }) touched: string[] = [];
  private tabs: UtilityTab[] = [];
  private activeTabId = '';
  private tabSheetOpen = false;
  private get activeTab(): UtilityTabId { return this.tabs.find(tab => tab.id === this.activeTabId)?.kind || 'new'; }
  private get currentTab(): UtilityTab { return this.tabs.find(tab => tab.id === this.activeTabId) || {id:'',kind:'new'}; }
  private railWidths = { files: 240, changes: 240, pages: 240 };
  private resizingRail: keyof typeof this.railWidths | null = null;
  private listing?: Listing;
  private directoryCache = new Map<string, Listing>();
  private expandedDirs = new Set<string>(['.']);
  private fileSnapshots = new Map<string, FileSnapshot>();
  private fileModes = new Map<string, 'preview' | 'source'>();
  private directoryRequest = 0;
  private treeEpoch = 0;
  private explorerRoot = '.';
  private recoveryFolder = '';
  private treeRefreshing = false;
  private treeRefreshPending = false;
  private treeRefreshPendingBackground = true;
  private directoryLoading = false;
  private filesPollTimer?: number;
  private filesChannel?: BroadcastChannel;
  private readonly receiveFileMutation = (event: Event) => {
    const detail = (event as CustomEvent<{host:string;path:string}>).detail;
    if (!detail || (detail.host !== this.remoteHost && detail.host !== this.fileContext.remoteHost)) return;
    this.reconcileRemovedPath(detail.path, detail.host);
    void this.refreshTree();
  };
  private selected = '';
  private uploadFolder?: {path:string; scope:string};
  private browsedUploadFile?: {path:string; scope:string};
  private uploadSelection = 0;
  private uploadDragDepth = 0;
  private uploadingFiles = false;
  private uploadMessage = '';
  private uploadMessageScope = '';

  private lastBrowsedFile = '';
  private mobileTreeScrollTop = 0;
  private compactFiles?: boolean;
  private compactChanges?: boolean;
  private utilityWidthObserver?: ResizeObserver;
  private artifact?: Artifact;
  private fileQuery = '';
  private fileSort: 'name' | 'recent' | 'size' = 'name';
  private filesRailOpen = true;
  private fileMode: 'preview' | 'source' = 'preview';
  private fileSaveErrors = new Map<string, string>();
  private newEntry?: { folder: string; kind: 'file' | 'folder'; name: string; error: string; saving: boolean };
  private fileMenuOpen = false;
  private clipboardEntry?: {path: string; url: string; operation: "copy" | "move"};
  private entryMutation?: {path: string; name: string; deleting: boolean; busy: boolean; error: string};
  private folderSearch?: {path: string; query: string; results: {name: string; path: string}[]; pending: boolean; error: string; request?: AbortController};
  private treeMenu?: {row: ChisoUIRailRow; reference: PopupReference};
  private treePress?: {timer: number; x: number; y: number};
  private treePressedRow?: ChisoUIRailRow;
  private fileActionNotice = '';
  private fileActionTimer?: number;
  private interactivePreview = false;
  private localSource = '';
  private pdfBytes: Uint8Array<ArrayBuffer> | null = null;
  private fileAbort?: AbortController;
  private changes?: { repos: ChangeRepo[]; changes: ChangedFile[]; truncated: boolean };
  private changesError = '';
  private selectedChange?: ChangedFile;
  private changeDetail?: ChangeDetail;
  private changeError = '';
  private changeAbort?: AbortController;
  private compactChangeOpen = false;
  private compactChangesScrollTop = 0;
  private pages?: NotePage[];
  private pagesVersion = 0;
  private pagesLoadRequest = 0;
  private pagesRenderEpoch = 0;
  private pagesPollTimer?: number;
  private pagesError = '';
  private pageQuery = '';
  private pageId = '';
  private pageSaveTimer?: number;
  private pageSaveQueue: Promise<void> = Promise.resolve();
  private pageSaving = false;
  private pagesConflict = false;
  private conflictDraft?: NoteConflictDraft;
  private browserOpened = new Set<string>();
  private browserRestoring = new Set<string>();
  private browserStates = new Map<string, {canGoBack:boolean;canGoForward:boolean;stream?:BrowserTabState;clientID?:string;connected?:boolean;nativeDirect?:boolean}>();
  private browserError = '';
  private browserMenuOpen = false;
  private browserPollTimer?: number;
  private browserObserver?: ResizeObserver;
  private browserRecent: {url:string; title:string}[] = [];
  private browserReady = false;
  private browserSources = new Map<string,BrowserCapabilities>();
  private browserCatalog = new Map<string,BrowserTabState[]>();
  private browserSelections = new Map<string,number>();
  private browserDiscoveryBusy = false;
  private browserNativeHost='';
  private browserNativeCatalog: BrowserState['tabs']=[];
  private browserCreating=new Set<string>();
  private browserAutoControl=new Set<string>();
  private browserDismissed=new Set<string>();
  private pagesRailOpen = true;
  private pendingPageDeletion?: { id:string; message:string };
  private error = '';
  private fileError = '';
  private pendingFile = 0;
  private readonly onSideChatCreated = (tabId: string, chat: SDKChat) => this.sideChatCreated({tabId,chat});
  private pathKey() { return `chiso.sdk.utility.path.${this.remoteHost}.${this.projectMode ? this.projectId : this.terminalMode ? 'terminal' : this.sessionId}`; }
  private fileKey() { return `chiso.sdk.utility.file.${this.sessionId}`; }
  private pageKey() { return `chiso.sdk.utility.page.${this.sessionId}`; }
  private conflictKey() { return `chiso.sdk.utility.note-conflict.${this.sessionId}`; }
  private closedSideChatsKey() { return `${TABS_KEY}${this.sessionId}.closed-side-chats`; }
  private closedSideChats(): Set<string> {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(this.closedSideChatsKey()) || '[]');
      return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []);
    } catch { return new Set(); }
  }
  private rememberClosedSideChat(id: string) {
    const closed = this.closedSideChats();
    closed.add(id);
    try { localStorage.setItem(this.closedSideChatsKey(), JSON.stringify([...closed])); } catch { /* private browsing */ }
  }

  override createRenderRoot() { return this; }
  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener(nativeLayerChange,this.nativeLayersChanged);
    this.addEventListener(fileReferenceOpen, this.openFileReference);
    window.addEventListener('chiso-file-removed', this.receiveFileMutation);
    if (typeof BroadcastChannel !== 'undefined') {
      this.filesChannel = new BroadcastChannel('chiso-file-mutations');
      this.filesChannel.onmessage = event => this.receiveFileMutation(new CustomEvent('chiso-file-removed', {detail:event.data}));
    }
    this.filesPollTimer = window.setInterval(() => {
      if (!document.hidden && !this.error && !this.directoryLoading && (this.terminalMode || this.projectMode || this.activeTab === 'files')) void this.refreshTree(true);
    }, 5000);
    document.addEventListener('pointerdown', this.dismissTreeMenuOnOutsidePress, true);
    document.addEventListener('click', this.suppressTreeLongPressClick, true);
    void this.updateComplete.then(() => {
      const body = this.querySelector<HTMLElement>('.utility-body');
      if (!this.isConnected || !body || this.utilityWidthObserver) return;
      const updateCompactUtility = (width: number) => {
        const compact = width < 768;
        if (compact === this.compactChanges && compact === this.compactFiles) return;
        if (compact && !this.compactChanges && this.selectedChange) {
          this.compactChangesScrollTop = this.querySelector<HTMLElement>('.changes-list')?.scrollTop ?? this.compactChangesScrollTop;
          this.compactChangeOpen = true;
        }
        if (compact && !this.compactFiles && this.selected) {
          this.mobileTreeScrollTop = this.querySelector<HTMLElement>('.files-panel .file-list')?.scrollTop ?? this.mobileTreeScrollTop;
          this.lastBrowsedFile = this.selected;
        }
        this.compactChanges = compact;
        this.compactFiles = compact;
        this.toggleAttribute('compact-files', compact);
        this.paintAll();
      };
      this.utilityWidthObserver = new ResizeObserver(([entry]) => {
        updateCompactUtility(entry.contentRect.width);
      });
      this.utilityWidthObserver.observe(body);
      updateCompactUtility(body.getBoundingClientRect().width);
    });
    if (this.terminalMode || this.projectMode) {
      this.tabs = [{ id:crypto.randomUUID(), kind:'files' }];
      this.activeTabId = this.tabs[0].id;
      void this.restoreExplorer('.');
      return;
    }
    try {
      const saved = JSON.parse(localStorage.getItem(TABS_KEY + this.sessionId) || 'null') as { tabs?: { id: string; kind: string; pageId?: string; filePath?: string; fileLine?: number; fileContext?: FileReferenceContext; url?:string; title?:string; browserHost?:string; sideChatId?:string; draft?:string }[]; activeTabId?: string } | null;
      const valid = new Set<string>(['new','side','voice','files','status','coordination','changes','terminal','pages','meetings','web','browser','goal','meta']);
      if (saved?.tabs && saved.tabs.length <= 50 && saved.tabs.every(tab => typeof tab.id === 'string' && valid.has(tab.kind))) {
        const active = saved.tabs.find(tab => tab.id === saved.activeTabId);
        const restored = saved.tabs.filter(tab => !['new','web','terminal','status'].includes(tab.kind));
        this.tabs = restored.map(tab => ({ id:tab.id, kind:tab.kind as UtilityTabId, pageId:tab.pageId, filePath:tab.filePath, fileLine:tab.fileLine, fileContext:tab.fileContext, url:tab.url, title:tab.title, browserHost:tab.browserHost, sideChatId:tab.sideChatId, draft:tab.draft }));
        this.browserRestoring = new Set(this.tabs.filter(tab => tab.kind === 'browser'&&tab.browserHost===undefined).map(tab => tab.id));
        this.activeTabId = active && !['new','web','terminal','status'].includes(active.kind) ? (this.tabs[restored.indexOf(active)]?.id || '') : saved.activeTabId === '' || active ? '' : (this.tabs[0]?.id || '');
        if (saved.tabs.length !== this.tabs.length) this.saveTabs();
      }
      for (const key of ['files','changes','pages'] as const) {
        const width = Number(localStorage.getItem(`chiso.sdk.utility.rail.${key}.${this.sessionId}`));
        if (Number.isFinite(width) && width >= 160 && width <= 900) this.railWidths[key] = width;
      }
    } catch { /* storage unavailable */ }
    let folder = '.';
    try { folder = localStorage.getItem(this.pathKey()) || '.'; } catch { /* private browsing */ }
    try { this.pageId = localStorage.getItem(this.pageKey()) || ''; } catch { /* private browsing */ }
    try {
      const draft = localStorage.getItem(this.conflictKey());
      if (draft) { this.conflictDraft = JSON.parse(draft) as NoteConflictDraft; this.pagesConflict = true; }
    } catch { /* private browsing */ }
    void this.restoreExplorer(folder);
    void this.restoreSideChats();
    if (this.currentTab.kind === 'files' && this.currentTab.filePath) void this.loadFile(this.currentTab.filePath);
    if (this.activeTab === 'changes') void this.loadChanges();
    if (this.activeTab === 'pages') void this.loadPages();
    window.addEventListener('chiso-browser-ready', this.enableBrowser);
    window.addEventListener('chiso-browser-reset',this.resetBrowser);
    this.enableBrowser();
    this.pagesPollTimer = window.setInterval(() => { if (this.activeTab === 'pages' && this.pages && !this.pageSaving && !this.pagesConflict) void this.refreshPages(); }, 2500);
  }
  override disconnectedCallback() {
    window.removeEventListener(nativeLayerChange,this.nativeLayersChanged);
    this.removeEventListener(fileReferenceOpen, this.openFileReference);
    window.removeEventListener('chiso-file-removed', this.receiveFileMutation);
    this.filesChannel?.close();
    if (this.filesPollTimer) window.clearInterval(this.filesPollTimer);
    this.treeEpoch++;
    this.directoryRequest++;
    this.utilityWidthObserver?.disconnect();
    this.utilityWidthObserver = undefined;
    this.fileAbort?.abort();
    this.changeAbort?.abort();
    if (this.pageSaveTimer) { window.clearTimeout(this.pageSaveTimer); void this.savePages(); }
    if (this.pagesPollTimer) window.clearInterval(this.pagesPollTimer);
    if (this.fileActionTimer) window.clearTimeout(this.fileActionTimer);
    if (this.browserPollTimer) window.clearInterval(this.browserPollTimer);
    this.browserReady = false;
    if (!this.terminalMode) window.__chisoBrowserUtilityReady = false;
    window.removeEventListener('chiso-browser-ready', this.enableBrowser);
    window.removeEventListener('chiso-browser-reset',this.resetBrowser);
    window.removeEventListener('chiso-browser-state', this.receiveBrowserState);
    window.removeEventListener('chiso-browser-open', this.receiveBrowserOpen as EventListener);
    this.browserObserver?.disconnect();
    this.browserOpened.clear();
    this.browserRestoring.clear();
    if (!this.terminalMode) this.browserSend({type:'layout', visible:false, rect:{X:0,Y:0,Width:0,Height:0}});
    document.removeEventListener('pointerdown', this.dismissTreeMenuOnOutsidePress, true);
    document.removeEventListener('click', this.suppressTreeLongPressClick, true);
    this.cancelTreePress();
    this.folderSearch?.request?.abort();
    super.disconnectedCallback();
  }
  override render() {
    if (this.terminalMode) return html`<style>${this.surfaceCSS}</style><div class="terminal-files-header"><strong>Files</strong><chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Close file explorer" tooltip="Close file explorer" @click=${() => this.dispatchEvent(new CustomEvent('close',{bubbles:true,composed:true}))}>${icon(X,{size:16})}</chiso-ui-button></div><div class="utility-body" aria-label="Files">${this.filesView()}</div>`;
    if (this.projectMode) return html`<style>${this.surfaceCSS}</style><div class="terminal-files-header"><strong>${this.projectPath.split('/').filter(Boolean).at(-1) || 'Project'}</strong><chiso-ui-button variant="quiet" size="small" @click=${() => this.showPanel('files')}>Files</chiso-ui-button><chiso-ui-button variant="quiet" size="small" @click=${() => this.showPanel('coordination')}>Work</chiso-ui-button><chiso-ui-button icon-only size="small" variant="quiet" accessible-label="Search and launch" @click=${() => this.dispatchEvent(new CustomEvent('palette-open',{detail:{scope:'all'},bubbles:true,composed:true}))}>${icon(Search,{size:16})}</chiso-ui-button><chiso-ui-button icon-only size="small" variant="quiet" accessible-label="Close project" @click=${() => this.dispatchEvent(new CustomEvent('close',{bubbles:true,composed:true}))}>${icon(X,{size:16})}</chiso-ui-button></div>${this.currentTab.kind === 'files' ? this.mobileFileHeader() : nothing}<div class="utility-body" aria-label=${this.currentTab.kind === 'coordination' ? 'Work' : 'Files'}>${this.currentTab.kind === 'coordination' ? this.workPanel() : this.filesView()}</div>`;
    const tab = this.currentTab;
    return html`<style>${this.surfaceCSS}</style><chiso-ui-tab-strip accessible-label="Chat tools" .tabs=${this.tabs.map((item):TabStripItem => ({id:item.id,label:this.tabTitle(item),title:item.filePath || this.tabTitle(item),icon:icon(item.kind === 'files' && item.filePath ? fileGlyph(item.filePath) : TAB_GLYPHS[item.kind],{size:14})}))} .activeId=${tab.id} @tab-select=${(event:CustomEvent<{id:string}>) => this.selectTab(event.detail.id)} @tab-close=${(event:CustomEvent<{id:string}>) => this.closeTab(event.detail.id)} @tab-add=${() => this.openNewTabView()}></chiso-ui-tab-strip>${this.mobileTabs(tab)}${this.mobileFileHeader()}<div class="utility-body" role="tabpanel" aria-label=${tab.kind === 'new' ? 'Open a tool' : this.tabTitle(tab)}>${tab.kind === 'meetings' ? nothing : tab.kind === 'new' ? this.newTabView() : tab.kind === 'side' ? html`<chiso-side-chat .sessionId=${this.sessionId} .remoteHost=${this.remoteHost} .tabId=${tab.id} .chatId=${tab.sideChatId || ''} .draft=${tab.draft || ''} .onChatCreated=${this.onSideChatCreated} @side-chat-draft=${(event:CustomEvent<{tabId:string;draft:string}>) => this.updateSideDraft(event.detail)} @side-chat-close=${(event:CustomEvent<{tabId:string}>) => { event.stopPropagation(); this.closeTab(event.detail.tabId); void this.updateComplete.then(() => {
      const mobile = this.querySelector<HTMLButtonElement>('.mobile-tab-trigger');
      if (mobile?.getClientRects().length) mobile.focus({preventScroll:true});
      else this.querySelector<ChisoUITabStrip>('chiso-ui-tab-strip')?.focusActiveTab();
    }); }}></chiso-side-chat>` : tab.kind === 'voice' ? html`<chiso-voice-companion .entries=${this.voiceEntries} .voiceState=${this.voiceState} .startedAt=${this.voiceStartedAt} .available=${this.voiceAvailable} .canStart=${this.voiceCanStart} .error=${this.voiceError}></chiso-voice-companion>` : tab.kind === 'memory' ? this.memoryView() : tab.kind === 'files' ? this.filesView() : tab.kind === 'coordination' ? this.workPanel() : tab.kind === 'changes' ? this.changesView() : tab.kind === 'meta' ? html`<chiso-chat-meta .sessionId=${this.sessionId} .remoteHost=${this.remoteHost}></chiso-chat-meta>` : tab.kind === 'goal' ? this.goalView() : tab.kind === 'browser' ? this.browserView(tab) : this.pagesView()}<chiso-meetings .sessionId=${this.sessionId} ?hidden=${tab.kind !== 'meetings'} @meeting-open-note=${(event:CustomEvent<{id:string}>) => void this.showNote(event.detail.id)}></chiso-meetings></div>`;
  }
  private workPanel() {
    const host = this.workHost ?? this.remoteHost;
    return html`<chiso-chat-coordination .sessionId=${this.sessionId} .projectId=${host === this.remoteHost ? this.projectId : ''} .remoteHost=${host}></chiso-chat-coordination>`;
  }
  private mobileTabs(tab: UtilityTab): TemplateResult {
    return html`<div class="mobile-tab-picker">
      <button class="mobile-tab-trigger" type="button" aria-label=${`Choose tab, current ${tab.id ? this.tabTitle(tab) : 'Open a tool'}`} aria-haspopup="dialog" aria-expanded=${String(this.tabSheetOpen)} @click=${() => { this.tabSheetOpen = true; this.paintAll(); }}>
        ${icon(tab.id ? TAB_GLYPHS[tab.kind] : Plus,{size:16})}<span>${tab.id ? this.tabTitle(tab) : 'Open a tool'}</span>${icon(ChevronDown,{size:16})}
      </button>
      ${tab.id ? html`<button class="mobile-tab-action muted" type="button" aria-label=${`Close ${this.tabTitle(tab)} tab`} @click=${() => this.closeTab(tab.id)}>${icon(X,{size:16})}</button>` : nothing}
      <button class="mobile-tab-action muted" type="button" aria-label="New tab" @click=${() => this.openNewTabView()}>${icon(Plus,{size:16})}</button>
      <button class="mobile-tab-action" type="button" aria-label="Close utility pane" @click=${() => this.dispatchEvent(new CustomEvent('close',{bubbles:true,composed:true}))}>${icon(PanelRight,{size:18})}</button>
    </div>
    ${popupPresence(this.tabSheetOpen ? html`<chiso-ui-dialog class="mobile-tab-sheet-dialog" open size="compact" presentation="adaptive" label="Choose a tab" @dismiss=${() => this.closeTabSheet()}>
      <div class="mobile-tab-sheet">
        <div class="mobile-tab-sheet-heading"><h2>Tabs</h2><button type="button" aria-label="Close tab list" @click=${() => this.closeTabSheet()}>${icon(X,{size:20})}</button></div>
        <div class="mobile-tab-sheet-list">
          <button class="mobile-tab-choice" type="button" aria-pressed=${String(!tab.id)} @click=${() => this.chooseMobileTab('')}>${icon(Plus,{size:18})}<span>Open a tool</span>${!tab.id ? icon(Check,{size:18}) : nothing}</button>
          ${this.tabs.map(item => html`<button class="mobile-tab-choice" type="button" aria-pressed=${String(item.id === tab.id)} @click=${() => this.chooseMobileTab(item.id)}>${icon(item.kind === 'files' && item.filePath ? fileGlyph(item.filePath) : TAB_GLYPHS[item.kind],{size:18})}<span>${this.tabTitle(item)}</span>${item.id === tab.id ? icon(Check,{size:18}) : nothing}</button>`)}
        </div>
      </div>
    </chiso-ui-dialog>` : nothing)}`;
  }
  private closeTabSheet() {
    this.tabSheetOpen = false;
    this.paintAll();
    void this.updateComplete.then(() => requestAnimationFrame(() => this.querySelector<HTMLButtonElement>('.mobile-tab-trigger')?.focus()));
  }
  private chooseMobileTab(id: string) {
    this.tabSheetOpen = false;
    if (id) this.selectTab(id);
    else this.openNewTabView();
    void this.updateComplete.then(() => requestAnimationFrame(() => this.querySelector<HTMLButtonElement>('.mobile-tab-trigger')?.focus()));
  }
  private mobileFileHeader(): TemplateResult | typeof nothing {
    if (this.currentTab.kind !== 'files' || !this.compactFiles) return nothing;
    const projectName = (this.projectPath || this.listing?.root || 'Project').split('/').filter(Boolean).pop() || 'Project';
    // This heading is a sibling of utility-body, so key events here do not reach files-panel.
    return html`<div class="mobile-files-heading" @keydown=${(event:KeyboardEvent) => { if (event.key === 'Escape' && this.selected && !this.fileMenuOpen) { event.preventDefault(); this.backToMobileFiles(); } }}>
      ${this.selected ? html`<chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Back to files" @click=${() => this.backToMobileFiles()}>${icon(ArrowLeft,{size:18})}</chiso-ui-button>` : nothing}
      <div class="mobile-files-title"><strong>${this.selected ? this.selected.split('/').pop() : 'Files'}</strong><span>${this.selected ? this.selected : projectName}</span></div>
      ${this.selected ? html`<chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="File actions" haspopup="dialog" .expanded=${this.fileMenuOpen} @click=${() => { this.fileMenuOpen = true; this.paintAll(); }}>${icon(Ellipsis,{size:18})}</chiso-ui-button>` : html`<chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Refresh file tree" @click=${() => void this.refreshTree()}>${icon(RefreshCw,{size:17})}</chiso-ui-button>`}
    </div>`;
  }
  private tabTitle(tab: UtilityTab): string {
    if (tab.kind === 'new') return 'New tab';
    if (tab.kind === 'side') return tab.title || 'Side chat';
    if (tab.kind === 'voice') return 'Voice';
    if (tab.kind === 'files') return tab.filePath?.split('/').pop() || 'Files';
    if (tab.kind === 'pages') return 'Notes';
    if (tab.kind === 'meetings') return 'Meetings';
    if (tab.kind === 'browser') return tab.title || (tab.url ? new URL(tab.url).hostname : 'Browser');
    return ({ coordination:'Work', changes:'Changes', goal:'Goal', meta:'Meta', memory:'Memory' } as Record<string,string>)[tab.kind] || 'Tab';
  }
  private saveTabs() {
    // Detached elements no longer have a measurable viewport. Capture the
    // outgoing side conversation while it still has its live layout.
    const side = this.querySelector<ChisoSideChat>('chiso-side-chat');
    if (side && side.tabId !== this.activeTabId) side.prepareForDetach();
    if (this.terminalMode) return;
    try { localStorage.setItem(TABS_KEY + this.sessionId, JSON.stringify({tabs:this.tabs, activeTabId:this.activeTabId})); }
    catch { /* private browsing */ }
  }
  private async restoreSideChats() {
    const parent = this.sessionId;
    if (!parent) return;
    const migrationKey = `${TABS_KEY}${parent}.side-chat-migrated`;
    const retryKey = `${migrationKey}.retry-after`;
    let retryAfter = 0;
    try {
      if (localStorage.getItem(migrationKey) === '1') return;
      retryAfter = Number(localStorage.getItem(retryKey) || 0);
    } catch { /* Private browsing can still load side chats for this session. */ }
    if (Date.now() < retryAfter) return;
    try {
      const response = await fetch(apiPath(remoteChatPath(this.remoteHost, `/api/sdk-chats?sideParentId=${encodeURIComponent(parent)}&archived=false`)));
      if (!response.ok) throw new Error('Side chats are unavailable');
      const chats = await response.json() as SDKChat[];
      if (this.sessionId !== parent || !this.isConnected) return;
      const closed = this.closedSideChats();
      let changed = false;
      let skipped = false;
      for (const chat of chats) {
        if (closed.has(chat.id)) continue;
        rememberChatHost(chat.id, this.remoteHost);
        const tab = this.tabs.find(item => item.kind === 'side' && item.sideChatId === chat.id);
        if (tab) {
          if (tab.title !== chat.title) { tab.title = chat.title; changed = true; }
        } else if (this.tabs.length < 50) {
          this.tabs.push({id:crypto.randomUUID(), kind:'side', sideChatId:chat.id, title:chat.title});
          changed = true;
        } else skipped = true;
      }
      if (changed) { this.saveTabs(); this.paintAll(); }
      try {
        if (skipped) localStorage.setItem(retryKey, String(Date.now() + 5 * 60_000));
        else { localStorage.setItem(migrationKey, '1'); localStorage.removeItem(retryKey); }
      } catch { /* private browsing */ }
    } catch {
      // Preserve legacy chats for a later migration without fetching on every reload.
      try { localStorage.setItem(retryKey, String(Date.now() + 5 * 60_000)); } catch { /* private browsing */ }
    }
  }
  private updateSideDraft({tabId,draft}: {tabId:string;draft:string}) {
    const tab = this.tabs.find(item => item.id === tabId && item.kind === 'side');
    if (!tab || tab.sideChatId) return;
    tab.draft = draft;
    this.saveTabs();
  }
  private sideChatCreated({tabId,chat}: {tabId:string;chat:SDKChat}) {
    const tab = this.tabs.find(item => item.id === tabId && item.kind === 'side');
    if (!tab) { this.rememberClosedSideChat(chat.id); return; }
    tab.sideChatId = chat.id;
    tab.title = chat.title;
    tab.draft = '';
    this.saveTabs();
    this.paintAll();
  }
  private migrateLegacyFile(): boolean {
    if (this.terminalMode) return false;
    if (!this.sessionId) return false;
    let path = '';
    try { path = localStorage.getItem(this.fileKey()) || ''; } catch { return false; }
    if (!path) return false;
    if (path.startsWith('/')) {
      const root = this.projectPath.replace(/\/+$/, '');
      if (!root || !path.startsWith(`${root}/`)) return false;
      path = path.slice(root.length + 1);
    }
    const inserted = !this.tabs.some(tab => tab.kind === 'files' && tab.filePath === path);
    if (inserted) {
      const emptyFileTab = this.tabs.find(tab => tab.kind === 'files' && !tab.filePath);
      if (emptyFileTab) emptyFileTab.filePath = path;
      else this.tabs = [...this.tabs, { id:crypto.randomUUID(), kind:'files', filePath:path }];
      this.saveTabs();
    }
    try { localStorage.removeItem(this.fileKey()); } catch { /* private browsing */ }
    return inserted;
  }
  private openNewTabView() {
    if (this.activeTab === 'browser') this.hideBrowser();
    this.activeTabId = ''; this.saveTabs(); this.resetFileView(); this.paintAll();
  }
  private addTab(kind: Exclude<UtilityTabId, 'new'>, draft = ''): UtilityTab {
    if (this.activeTab === 'browser') this.hideBrowser();
    const tab: UtilityTab = { id:kind==='browser'?this.browserID():crypto.randomUUID(), kind, ...(draft ? {draft} : {}) };
    this.tabs = [...this.tabs,tab]; this.activeTabId = tab.id; this.saveTabs();
    void this.activateTab(tab); this.paintAll(); return tab;
  }
  private selectTab(id: string) {
    const tab = this.tabs.find(item => item.id === id); if (!tab) return;
    if (this.activeTab === 'browser' && id !== this.activeTabId) this.hideBrowser();
    this.activeTabId = id; this.saveTabs(); void this.activateTab(tab); this.paintAll();
  }
  private closeTab(id: string) {
    const index = this.tabs.findIndex(tab => tab.id === id); if (index < 0) return;
    if (this.tabs[index].kind === 'side' && this.tabs[index].sideChatId) this.rememberClosedSideChat(this.tabs[index].sideChatId);
    if (this.tabs[index].kind === 'browser') {
      if (this.activeTabId === id) this.hideBrowser();
      this.browserOpened.delete(id);
      const item=this.tabs[index];this.browserDismissed.add((item.browserHost??'native')+'|'+id);
    }
    const wasActive = this.activeTabId === id;
    this.tabs = this.tabs.filter(tab => tab.id !== id);
    if (wasActive) this.activeTabId = this.tabs[Math.min(index,this.tabs.length-1)]?.id || '';
    this.saveTabs(); if (wasActive) void this.activateTab(this.currentTab); this.paintAll();
  }
  private activateTab(tab: UtilityTab, refreshFile = false) {
    const fileLoad = tab.kind === 'files' && tab.filePath ? this.loadFile(tab.filePath, refreshFile) : undefined;
    if (!fileLoad) this.resetFileView();
    if (tab.kind === 'pages' && tab.pageId) this.pageId = tab.pageId;
    if (tab.kind === 'changes' && !this.changes) void this.loadChanges();
    if (tab.kind === 'pages' && !this.pages) void this.loadPages();
    if (tab.kind === 'browser') this.activateBrowser(tab);
    return fileLoad;
  }
  private readonly openFileReference = (event: Event) => {
    if (!(event instanceof CustomEvent) || !event.cancelable || this.terminalMode || this.projectMode) return;
    const reference = event.detail as FileReferenceNavigation;
    event.preventDefault();
    event.stopPropagation();
    void this.showCitation(reference.path, reference.line, reference);
  };
  private get fileContext(): FileReferenceContext {
    return this.currentTab.fileContext || {sessionId:this.sessionId, remoteHost:this.remoteHost, projectPath:this.projectPath};
  }
  private fileIdentity(path: string, context = this.fileContext): string {
    const absolute = path.startsWith('/') ? path : `${context.projectPath.replace(/\/$/, '')}/${path}`;
    return JSON.stringify([context.remoteHost, absolute]);
  }
  private endpoint(kind: string, path?: string, useFileContext = false) {
    const query = new URLSearchParams(path ? {path} : {});
    if (['files','file','raw','search','markdown','create','entry','terminal-directory','upload'].includes(kind)) query.set('browse', 'filesystem');
    const suffix = query.size ? `?${query}` : '';
    if ((['file','raw','markdown'].includes(kind) || useFileContext) && this.currentTab.fileContext) {
      const context = this.fileContext;
      return apiPath(remoteChatPath(context.remoteHost, `/api/sdk-chats/${encodeURIComponent(context.sessionId)}/utility/${kind}`)) + suffix;
    }
    if (this.projectMode) return apiPath(remoteChatPath(this.remoteHost, `/api/sdk-projects/${encodeURIComponent(this.projectId)}/utility/${kind}`)) + suffix;
    const base = this.terminalMode ? `/api/terminal/${kind}` : `/api/sdk-chats/${encodeURIComponent(this.sessionId)}/utility/${kind}`;
    return apiPath(remoteChatPath(this.remoteHost, base)) + suffix;
  }
  showPanel(id: UtilityTabId): void {
    if (id === 'new') { this.openNewTabView(); return; }
    if(id==='browser'&&!this.tabs.some(t=>t.kind==='browser')){this.newBrowser();return;}
    const existing = this.tabs.find(tab => tab.kind === id);
    if (existing) this.selectTab(existing.id);
    else this.addTab(id);
  }
  @state() private workHost?: string;

  async showWorkItem(id: string, host?: string, notice?: string, goalRevision?: number, signal?:AbortSignal): Promise<void> {
    if(signal?.aborted)return;
    this.workHost = host;
    this.showPanel('coordination');
    await this.updateComplete;
    if(signal?.aborted)return;
    const work = this.querySelector<import('./chiso-chat-coordination.js').ChisoChatCoordination>('chiso-chat-coordination');
    await work?.updateComplete;
    if(signal?.aborted)return;
    await work?.showWorkItem(id,notice,goalRevision,signal);
  }

  setVoiceLevels(levels: readonly number[]): void {
    this.querySelector<ChisoVoiceCompanion>('chiso-voice-companion')?.setLevels(levels);
  }
  async showSideChat(prompt = ''): Promise<void> {
    this.addTab('side', prompt);
    await this.updateComplete;
    this.renderRoot.querySelector<ChisoSideChat>('chiso-side-chat')?.focusQuestion();
  }
  async showNote(id: string): Promise<void> {
    this.showPanel('pages');
    await this.loadPages();
    if (!this.pages?.some(page => page.id === id)) {
      this.pagesError = `Note ${id} is unavailable`;
      this.paintAll();
      return;
    }
    this.selectPage(id);
  }
  private chooseTool(kind: Exclude<UtilityTabId, 'new'>) {
    if(kind==='browser'){this.newBrowser();return;}
    if (kind === 'voice' || kind === 'meta') this.showPanel(kind);
    else this.addTab(kind);
    if (kind === 'side') void this.updateComplete.then(() => this.querySelector<ChisoSideChat>('chiso-side-chat')?.focusQuestion());
  }
  private memoryView(): TemplateResult {
    const sessionId = this.projectMode ? '' : this.sessionId;
    return html`${keyed(JSON.stringify([this.projectId, sessionId]), html`
      <chiso-memory project .projectId=${this.projectId} .sessionId=${sessionId} .remoteHost=${this.remoteHost}></chiso-memory>
    `)}`;
  }

  private newTabView(): TemplateResult {
    return html`<section class="new-tab-surface"><div class="new-tab-home"><h2>Open a tool</h2><div class="new-tab-tools">
      <chiso-ui-action-tile label="Side chat" description="Work in a separate chat without interrupting this one" @click=${() => this.chooseTool('side')}><span slot="icon">${icon(MessageCircleQuestionMark,{size:18})}</span></chiso-ui-action-tile>
      ${this.voiceAvailable ? html`<chiso-ui-action-tile label="Voice" description="Talk with the voice companion" @click=${() => this.chooseTool('voice')}><span slot="icon">${icon(AudioLines,{size:18})}</span></chiso-ui-action-tile>` : nothing}
      <chiso-ui-action-tile label="Goal" description="Read and control the current goal" @click=${() => this.chooseTool('goal')}><span slot="icon">${icon(Target,{size:18})}</span></chiso-ui-action-tile>
      <chiso-ui-action-tile label="Meta" description="Inspect turn timing, token usage and tool calls" @click=${() => this.chooseTool('meta')}><span slot="icon">${icon(Activity,{size:18})}</span></chiso-ui-action-tile>
      <chiso-ui-action-tile label="Files" description="Browse and edit project files" @click=${() => this.chooseTool('files')}><span slot="icon">${icon(Folder,{size:18})}</span></chiso-ui-action-tile>
      <chiso-ui-action-tile label="Memory" description="Browse this project’s memory" @click=${() => this.chooseTool('memory')}><span slot="icon">${icon(BookOpen,{size:18})}</span></chiso-ui-action-tile>
      <chiso-ui-action-tile label="Work" description="See this project's queue and progress" @click=${() => this.chooseTool('coordination')}><span slot="icon">${icon(CircleDot,{size:18})}</span></chiso-ui-action-tile>
      <chiso-ui-action-tile label="Changes" description="Review edits in this project" @click=${() => this.chooseTool('changes')}><span slot="icon">${icon(GitCompare,{size:18})}</span></chiso-ui-action-tile>
      <chiso-ui-action-tile label="Meetings" description="Record or invite someone to a call" @click=${() => this.chooseTool('meetings')}><span slot="icon">${icon(AudioLines,{size:18})}</span></chiso-ui-action-tile>
      ${html`<chiso-ui-action-tile label="Browser" description="Open a web page" @click=${() => this.chooseTool('browser')}><span slot="icon">${icon(Globe2,{size:18})}</span></chiso-ui-action-tile>`}
    </div></div></section>`;
  }
  private editGoal() {
    this.goalDraft = this.goalText;
    this.goalEditSessionId = this.sessionId;
    this.goalEditing = true;
    this.goalSaveRequested = false;
    void this.updateComplete.then(() => this.querySelector<ChisoUITextArea>('.goal-editor-field')?.focus());
  }
  private cancelGoalEdit() {
    this.goalEditing = false;
    this.goalSaveRequested = false;
    void this.updateComplete.then(() => this.querySelector<ChisoUIButton>('.goal-edit-button')?.focus());
  }
  private saveGoal() {
    const condition = this.goalDraft.trim();
    if (!condition || this.goalControlPending) return;
    this.goalSaveRequested = true;
    this.dispatchEvent(new CustomEvent('goal-edit',{detail:{condition},bubbles:true,composed:true}));
  }
  private goalView(): TemplateResult {
    const {action,label} = goalControl(this.goalState,this.goalHumanPaused);
    const glyph = label === 'Reset' ? RotateCcw : action === 'resume' ? Play : Pause;
    return html`<div class="viewer goal-viewer">
      <div class="goal-toolbar"><div class="goal-toolbar-title"><strong>${this.goalLabel}</strong></div>
        ${this.goalText ? html`<div class="goal-toolbar-actions" role="group" aria-label="Goal actions">
          <chiso-ui-button class="goal-edit-button" size="small" variant="secondary" ?disabled=${this.goalControlPending} @click=${() => this.editGoal()}>Edit</chiso-ui-button>
          <chiso-ui-button size="small" variant="secondary" ?busy=${this.goalRefinePending} ?disabled=${this.goalRefineDisabled || this.goalRefinePending || this.goalControlPending} @click=${() => this.dispatchEvent(new CustomEvent('goal-refine',{bubbles:true,composed:true}))}>${icon(Sparkles,{size:14})} Refine with AI</chiso-ui-button>
          <chiso-ui-button size="small" variant="secondary" ?disabled=${this.goalControlPending} @click=${() => this.dispatchEvent(new CustomEvent('goal-control',{detail:{action},bubbles:true,composed:true}))}>${icon(glyph,{size:14})} ${label}</chiso-ui-button>
          ${this.goalClearSupported ? html`<chiso-ui-button size="small" variant="danger" ?disabled=${this.goalControlPending} @click=${() => this.dispatchEvent(new CustomEvent('goal-control',{detail:{action:'clear'},bubbles:true,composed:true}))}>${icon(Trash2,{size:14})} Clear</chiso-ui-button>` : nothing}
        </div>` : nothing}
      </div>
      ${this.goalFeedback ? html`<chiso-ui-feedback class="goal-feedback" .kind=${this.goalFeedbackError ? 'error' : 'info'} density="compact">${this.goalFeedback}</chiso-ui-feedback>` : nothing}
      <div class="viewer-body"><article class="document-view" aria-label="Goal details">
        ${this.goalResumeReceipt ? html`<p role="status">${this.goalResumeReceipt.status === 'acknowledged'
          ? `Your ${this.goalResumeReceipt.source === 'voice' ? 'voice' : 'chat'} instruction resumed this goal.`
          : this.goalResumeReceipt.status === 'dispatching' ? 'Your resume instruction was received. Waiting for the runtime to acknowledge it.'
          : this.goalResumeReceipt.status === 'blocked' ? 'The covered blocker was resolved. Other blockers still need attention.'
          : this.goalResumeReceipt.status === 'observed' ? 'The current native state was observed after the resume acknowledgement was lost.'
          : 'Resume was not confirmed. Inspect its receipt before trying again.'}</p>
          ` : nothing}
        ${this.goalHistory.at(-1)?.provenance?.startsWith('native-harness:') ? html`<p class="goal-summary">Current condition observed from the native harness.</p>` : nothing}
        ${this.goalSummary ? html`<p class="goal-summary">${this.goalSummary}</p>` : nothing}
        ${this.goalEditing && this.goalEditSessionId === this.sessionId ? html`<section class="goal-editor" aria-label="Edit goal">
          <chiso-ui-text-area class="goal-editor-field" label="Goal" .rows=${10} .value=${this.goalDraft}
            description=${this.goalHumanPaused || this.goalState === 'paused' ? 'The goal will remain paused.' : 'The updated goal will keep running. Linked Work updates with it.'}
            ?disabled=${this.goalControlPending} @input=${(event:Event) => { this.goalDraft = (event.target as ChisoUITextArea).value; }}
            @keydown=${(event:KeyboardEvent) => { if (event.key === 'Escape' && !this.goalControlPending) { event.preventDefault(); event.stopPropagation(); this.cancelGoalEdit(); } }}></chiso-ui-text-area>
          <div class="goal-toolbar-actions">
            <chiso-ui-button size="small" ?disabled=${this.goalControlPending || !this.goalDraft.trim() || this.goalDraft.trim() === this.goalText.trim()} ?busy=${this.goalSaveRequested && this.goalControlPending} @click=${() => this.saveGoal()}>${this.goalHumanPaused || this.goalState === 'paused' ? 'Save goal' : 'Save and continue'}</chiso-ui-button>
            <chiso-ui-button size="small" variant="secondary" ?disabled=${this.goalControlPending} @click=${() => this.cancelGoalEdit()}>Cancel</chiso-ui-button>
          </div>
        </section>` : this.goalText ? renderSegments(parseMarkdown(this.goalText)) : html`<p>Use <code>/goal</code> in chat to add a goal.</p>`}
        ${this.goalTransitions.length ? html`<details><summary>Goal history</summary><ul>
          ${this.goalTransitions.map(item => html`<li>${item.label} <time datetime=${item.at}>${new Date(item.at).toLocaleString()}</time></li>`)}
        </ul></details>` : nothing}
        ${this.goalHistory.length > 1 ? html`<details><summary>Previous revisions</summary>
          ${this.goalHistory.slice(0,-1).reverse().map(item => html`<section><h4>Revision ${item.revision}</h4><p>${item.provenance?.startsWith('native-harness:') ? 'Observed from native harness' : 'Requested in Chiso'}</p>${renderSegments(parseMarkdown(item.condition))}</section>`)}
        </details>` : nothing}
      </article></div>
    </div>`;
  }
  private browserScope(){return /^[a-f\d]{32}$/i.test(this.sessionId)?'chat-'+this.sessionId:/^[a-f\d]{32}$/i.test(this.projectId)?'project-'+this.projectId:'desktop';}
  private browserID(){const scope=this.browserScope();return (scope.startsWith('chat-')?scope.slice(5):scope==='desktop'?'browser':scope)+':'+crypto.randomUUID();}
  private browserEndpoint(tab:UtilityTab){return apiPath(remoteChatPath(tab.browserHost||'',`/api/sdk-browser/${this.browserScope()}`));}
  private browserChoices(){return [...this.browserSources].filter(([,v])=>v.available);}
  private newBrowser(host?:string,choose=true){
    if(this.activeTab==='browser')this.hideBrowser();
    const choices=this.browserChoices(),native=!!window.__chisoDesktopBrowser;
    const source=choose?(native&&choices.length===0?undefined:!native&&choices.length===1?choices[0][0]:'@choose'):host;
    const tab:UtilityTab={id:this.browserID(),kind:'browser',browserHost:source};this.tabs=[...this.tabs,tab];this.activeTabId=tab.id;this.saveTabs();void this.activateTab(tab);this.paintAll();
  }
  private async refreshBrowserCatalog(){
    if(this.browserDiscoveryBusy||!this.isConnected||document.hidden)return;this.browserDiscoveryBusy=true;
    const session=this.sessionId;let changed=false,select='';
    try{for(const host of new Set(['',this.remoteHost])){
      const base=apiPath(remoteChatPath(host,'/api/sdk-browser'));
      const response=await globalThis.fetch(base);if(!response.ok)continue;const caps=await response.json() as BrowserCapabilities;if(!this.isConnected||this.sessionId!==session)return;
      const previous=this.browserSources.get(host);this.browserSources.set(host,caps);if(JSON.stringify(previous)!==JSON.stringify(caps))changed=true;
      if(!caps.available)continue;
      const list=await globalThis.fetch(base+'/'+this.browserScope());if(!list.ok)continue;
      const data=await list.json() as {tabs:BrowserTabState[];selection?:{id:string;revision:number}};
      if(!this.isConnected||this.sessionId!==session)return;
      this.browserCatalog.set(host,data.tabs);
      for(const row of data.tabs){
        const localTwin=!!window.__chisoDesktopBrowser&&caps.backend==='native'&&(!this.browserNativeHost||caps.host===this.browserNativeHost);
        if(this.browserDismissed.has(host+'|'+row.id)||localTwin&&this.browserDismissed.has('native|'+row.id))continue;
        const tab=this.tabs.find(t=>t.kind==='browser'&&t.id===row.id&&(t.browserHost===host||localTwin&&t.browserHost===undefined));
        if(!tab){this.tabs.push({id:row.id,kind:'browser',url:row.url==='about:blank'?'':row.url,title:row.title,browserHost:host});changed=true;}
        else if(tab.browserHost!==undefined){if(row.url&&row.url!=='about:blank'&&tab.url!==row.url){tab.url=row.url;changed=true;}if(row.title&&tab.title!==row.title){tab.title=row.title;changed=true;}}
      }
      const intent=data.selection;if(intent?.id&&intent.revision>(this.browserSelections.get(host)||0)){this.browserSelections.set(host,intent.revision);if(this.tabs.some(t=>t.id===intent.id))select=intent.id;}
    }}catch{/* A disconnected host is retried without changing the active page. */}finally{this.browserDiscoveryBusy=false;}
    if(changed){this.saveTabs();this.paintAll();}if(select)this.selectTab(select);
  }
  private browserClientState(id:string,endpoint:string,detail:BrowserClientState){
    const tab=this.tabs.find(t=>t.id===id);if(!tab||this.browserEndpoint(tab)!==endpoint)return;
    const previous=this.browserStates.get(id);this.browserStates.set(id,{canGoBack:detail.tab.canGoBack,canGoForward:detail.tab.canGoForward,stream:detail.tab,clientID:detail.clientID,connected:detail.connected});
    let changed=JSON.stringify(previous?.stream?.owner)!==JSON.stringify(detail.tab.owner)||previous?.connected!==detail.connected;
    if(detail.tab.url&&detail.tab.url!=='about:blank'&&tab.url!==detail.tab.url){tab.url=detail.tab.url;changed=true;}
    if(detail.tab.title&&tab.title!==detail.tab.title){tab.title=detail.tab.title;changed=true;}
    if(changed){this.saveTabs();this.paintAll();}
    if(detail.connected&&this.browserAutoControl.delete(id))void this.updateComplete.then(()=>this.querySelector<ChisoRemoteBrowser>('chiso-remote-browser')?.takeControl());
  }
  private browserMine(tab:UtilityTab){
    if(tab.browserHost==='@choose')return false;
    const state=this.browserStates.get(tab.id);
    if(tab.browserHost!==undefined)return !tab.url||!!state?.connected&&state.stream?.owner?.id===state.clientID;
    return !window.__chisoDesktopBrowser?.streaming||!state?.stream||!!state.stream.owner?.native||!state.stream.owner&&state.nativeDirect!==false;
  }
  private browserHostLabel(tab:UtilityTab){return tab.browserHost===undefined?'Local':tab.browserHost==='@choose'?'Browser':this.browserStates.get(tab.id)?.stream?.host||this.browserSources.get(tab.browserHost)?.host||tab.browserHost||'Remote';}
  private browserControlLabel(tab:UtilityTab){const mine=this.browserMine(tab),host=this.browserHostLabel(tab),owner=this.browserStates.get(tab.id)?.stream?.owner;return mine?'Release control of '+host:owner?'Take control from '+owner.name:'Take control of '+host;}
  private toggleBrowserControl(tab:UtilityTab){this.browserError='';if(tab.browserHost===undefined){this.browserSend({type:'stream-control',id:tab.id,control:!this.browserMine(tab)});}else{void this.querySelector<ChisoRemoteBrowser>('chiso-remote-browser')?.takeControl();}this.paintAll();}
  private browserCommand(tab:UtilityTab,action:string){this.browserError='';if(tab.browserHost!==undefined){void this.querySelector<ChisoRemoteBrowser>('chiso-remote-browser')?.action(action);}else this.browserSend({type:action,id:tab.id});}
  private resumeBrowser(host:string|undefined,row:{id:string;url:string;title:string}){
    this.browserDismissed.delete((host??'native')+'|'+row.id);const existing=this.tabs.find(t=>t.id===row.id&&t.kind==='browser');if(existing){this.selectTab(existing.id);return;}
    if(this.activeTab==='browser')this.hideBrowser();this.tabs.push({id:row.id,kind:'browser',url:row.url==='about:blank'?'':row.url,title:row.title,browserHost:host});this.activeTabId=row.id;this.saveTabs();void this.activateTab(this.currentTab);this.paintAll();
  }
  private async closeBrowserSource(tab:UtilityTab){
    this.browserMenuOpen=false;
    if(tab.browserHost===undefined){this.browserSend({type:'close',id:tab.id});this.closeTab(tab.id);return;}
    const path=this.browserEndpoint(tab)+'/'+encodeURIComponent(tab.id);
    try{const response=await fetch(path,{method:'DELETE'});if(!response.ok&&response.status!==404)throw Error();this.closeTab(tab.id);}
    catch{this.browserError='Close unconfirmed';this.paintAll();}
  }
  private browserSend(message: Record<string, unknown>) { window.__chisoDesktopBrowser?.send(message); }
  private enableBrowser = () => {
    if (this.terminalMode || this.browserReady || !this.isConnected) return;
    this.browserReady = true;
    try { this.browserRecent = JSON.parse(localStorage.getItem(BROWSER_RECENT_KEY) || '[]').filter((entry: {url?:string;title?:string}) => typeof entry.url === 'string' && typeof entry.title === 'string').slice(0, 8); } catch { /* storage unavailable */ }
    window.addEventListener('chiso-browser-state', this.receiveBrowserState);
    window.addEventListener('chiso-browser-open', this.receiveBrowserOpen as EventListener);
    window.__chisoBrowserUtilityReady = true;
    for (const detail of window.__chisoPendingBrowserOpens || []) this.receiveBrowserOpen(new CustomEvent('chiso-browser-open', {detail}));
    this.browserPollTimer = window.setInterval(() => {
      if (this.activeTab === 'browser'&&this.currentTab.browserHost===undefined) this.layoutBrowser();
      else if (this.tabs.some(tab => tab.kind === 'browser'&&tab.browserHost===undefined)) this.browserSend({type:'status'});
      void this.refreshBrowserCatalog();
    }, 800);
    if (this.browserRestoring.size) this.browserSend({type:'status'});
    else if (this.activeTab === 'browser') this.activateBrowser(this.currentTab);
    else this.browserSend({type:'status'});
    void this.refreshBrowserCatalog();this.paintAll();
  };
  private readonly resetBrowser=()=>{this.browserRestoring=new Set(this.tabs.filter(tab=>tab.kind==='browser'&&tab.browserHost===undefined).map(tab=>tab.id));this.browserOpened.clear();this.browserSend({type:'status'});};
  private hideBrowser() { this.browserSend({type:'layout', visible:false, rect:{X:0,Y:0,Width:0,Height:0}}); }
  private readonly nativeLayersChanged=()=>this.layoutBrowser();
  private activateBrowser(tab: UtilityTab) {
    if(tab.browserHost!==undefined){this.hideBrowser();this.browserRestoring.delete(tab.id);return;}
    this.browserError = '';
    if (this.browserRestoring.has(tab.id)) { this.browserSend({type:'status'}); return; }
    if (!this.browserOpened.has(tab.id)) {
      this.browserOpened.add(tab.id);
      this.browserSend({type:'open', id:tab.id, url:tab.url || ''});
    } else this.browserSend({type:'select', id:tab.id});
    void this.updateComplete.then(() => this.layoutBrowser());
  }
  private layoutBrowser() {
    if (this.activeTab !== 'browser' || !this.isConnected || this.browserRestoring.has(this.currentTab.id)) return;
    const viewport = this.querySelector<HTMLElement>('.native-browser-viewport');
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const layers=nativeBrowserLayers(viewport);
    if(this.currentTab.browserHost!==undefined)return;
    this.browserSend({type:'layout', scale:devicePixelRatio, visible:!!this.currentTab.url&&!layers.blocked, rect:{X:rect.x,Y:rect.y,Width:rect.width,Height:rect.height},exclusions:layers.regions});
  }
  private receiveBrowserState = (event: Event) => {
    const state = (event as CustomEvent<BrowserState>).detail;
    if(state.host)this.browserNativeHost=state.host;
    for(const id of state.closed||[])if(this.tabs.some(t=>t.id===id&&t.kind==='browser'&&t.browserHost===undefined))this.closeTab(id);
    this.browserNativeCatalog=(state.tabs||[]).filter(t=>t.id.startsWith(this.sessionId+':')||this.tabs.some(x=>x.id===t.id)||this.browserDismissed.has('native|'+t.id));
    let changed = false;
    const restoreActive = this.browserRestoring.has(this.activeTabId);
    const live = new Set((state.tabs || []).map(tab => tab.id));
    for (const tab of this.tabs) {
      if (!this.browserRestoring.has(tab.id) || live.has(tab.id)) continue;
      // A remounted pane can reuse a live native view. After native restart,
      // use a fresh ID so stale references cannot address a recreated view.
      const previous = tab.id;
      tab.id = this.browserID();
      if (this.activeTabId === previous) this.activeTabId = tab.id;
      changed = true;
    }
    this.browserRestoring.clear();
    for (const native of state.tabs || []) {
      const tab = this.tabs.find(item => item.id === native.id && item.kind === 'browser');
      if (!tab||tab.browserHost!==undefined) continue;
      this.browserOpened.add(tab.id);
      if (native.url && tab.url !== native.url) { tab.url = native.url; changed = true; }
      if (native.title && tab.title !== native.title) { tab.title = native.title; changed = true; }
      const previous = this.browserStates.get(native.id);
      if (!previous || previous.canGoBack !== native.canGoBack || previous.canGoForward !== native.canGoForward||JSON.stringify(previous.stream?.owner)!==JSON.stringify(native.stream?.owner)||previous.nativeDirect!==native.nativeDirect||previous.stream?.generation!==native.stream?.generation) {
        this.browserStates.set(native.id, {canGoBack:native.canGoBack,canGoForward:native.canGoForward,stream:native.stream,nativeDirect:native.nativeDirect}); changed = true;
      }
      if (native.url) this.rememberBrowserPage(native.url, native.title || tab.title || native.url, false);
    }
    if (state.error && state.error !== this.browserError) { this.browserError = state.error; changed = true; }
    if (changed) { this.saveTabs(); this.paintAll(); }
    if (restoreActive && this.activeTab === 'browser') this.activateBrowser(this.currentTab);
  };
  private receiveBrowserOpen = (event: CustomEvent<{id:string;url:string;sessionId?:string;background?:boolean}>) => {
    if (this.terminalMode || (event.detail.sessionId && event.detail.sessionId !== this.sessionId)) return;
    window.__chisoPendingBrowserOpens = window.__chisoPendingBrowserOpens?.filter(item => item.id !== event.detail.id);
    const existing=this.tabs.find(tab=>tab.id===event.detail.id);
    if(existing){if(!event.detail.background)this.selectTab(existing.id);if(window.__chisoDesktopBrowser?.platform==='android')this.browserSend({type:'ack-open',id:existing.id});return;}
    if (!event.detail.background && this.activeTab === 'browser') this.hideBrowser();
    this.browserDismissed.delete('native|'+event.detail.id);
    const tab: UtilityTab = {id:event.detail.id, kind:'browser', url:event.detail.url};
    this.tabs = [...this.tabs, tab];
    if (!event.detail.background) this.activeTabId = tab.id;
    this.browserOpened.add(tab.id);
    this.saveTabs(); this.paintAll();
    if(window.__chisoDesktopBrowser?.platform==='android')this.browserSend({type:'ack-open',id:tab.id});
    if (!event.detail.background) {
      this.browserSend({type:'select',id:tab.id});
      void this.updateComplete.then(() => this.layoutBrowser());
    }
  };
  private rememberBrowserPage(url: string, title: string, repaint = true) {
    if (!/^https?:\/\//.test(url)) return;
    const previous = this.browserRecent.find(entry => entry.url === url);
    if (previous && previous.title === title && this.browserRecent[0] === previous) return;
    this.browserRecent = [{url,title}, ...this.browserRecent.filter(entry => entry.url !== url)].slice(0,8);
    try { localStorage.setItem(BROWSER_RECENT_KEY, JSON.stringify(this.browserRecent)); } catch { /* private browsing */ }
    if (repaint) this.paintAll();
  }
  private browserAddress(raw: string): string {
    const value = raw.trim();
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(value)) return `http://${value}`;
    if (/^[\w-]+(\.[\w-]+)+(\/|:|$)/.test(value)) return `https://${value}`;
    return `https://www.google.com/search?q=${encodeURIComponent(value)}`;
  }
  private navigateBrowser(tab: UtilityTab, raw: string) {
    const url = this.browserAddress(raw);
    if (!url) return;
    if(tab.browserHost!==undefined){void this.navigateServerBrowser(tab,url);return;}
    tab.url = url; tab.title = '';
    this.browserError = ''; this.browserMenuOpen = false;
    this.saveTabs(); this.paintAll();
    this.browserSend({type:'navigate',id:tab.id,url});
    this.rememberBrowserPage(url, url);
    void this.updateComplete.then(() => this.layoutBrowser());
  }
  private async navigateServerBrowser(tab:UtilityTab,url:string){
    if(tab.browserHost==='@choose')return;
    this.browserError='';this.browserMenuOpen=false;
    const viewer=this.querySelector<ChisoRemoteBrowser>('chiso-remote-browser');
    if(tab.url&&viewer){const result=await viewer.navigate(url);if(!result.confirmed){this.browserError='Navigation unconfirmed';this.paintAll();}return;}
    tab.url=url;this.browserCreating.add(tab.id);this.browserAutoControl.add(tab.id);this.saveTabs();this.paintAll();
    try{const response=await fetch(this.browserEndpoint(tab),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:tab.id,url})});if(!response.ok)throw Error((await response.text()).trim().slice(0,180)||'Browser unavailable');const state=await response.json() as BrowserTabState;this.browserStates.set(tab.id,{canGoBack:state.canGoBack,canGoForward:state.canGoForward,stream:state});}
    catch(e){this.browserError=e instanceof Error?e.message:'Browser unavailable';this.browserAutoControl.delete(tab.id);}
    finally{this.browserCreating.delete(tab.id);if(this.tabs.some(t=>t===tab)){this.saveTabs();this.paintAll();}}
  }
  private browserHome(tab:UtilityTab):TemplateResult{
    if(tab.browserHost==='@choose')return html`<div class="native-browser-home"><h2>Open browser</h2><div class="native-browser-tool-grid">${window.__chisoDesktopBrowser?html`<chiso-ui-button size="small" variant="secondary" @click=${()=>{tab.browserHost=undefined;this.saveTabs();this.activateBrowser(tab);this.paintAll();}}>${icon(Monitor,{size:16})}Local</chiso-ui-button>`:nothing}${this.browserChoices().map(([host,caps])=>html`<chiso-ui-button size="small" variant="secondary" @click=${()=>{tab.browserHost=host;this.saveTabs();this.paintAll();}}>${icon(Monitor,{size:16})}${caps.host}</chiso-ui-button>`)}</div>${!window.__chisoDesktopBrowser&&!this.browserChoices().length?html`<p>Install Chrome or Chromium</p><chiso-ui-button size="small" @click=${()=>void this.refreshBrowserCatalog()}>Refresh</chiso-ui-button>`:nothing}</div>`;
    const open=tab.browserHost===undefined?this.browserNativeCatalog||[]:this.browserCatalog.get(tab.browserHost)||[];
    return html`<div class="native-browser-home"><h2>Tools</h2><div class="native-browser-tool-grid">
      <chiso-ui-button size="small" variant="secondary" full-width @click=${()=>this.chooseTool('changes')}>${icon(GitCompare,{size:16})}<span>Changes</span></chiso-ui-button>
      <chiso-ui-button size="small" variant="secondary" full-width @click=${()=>this.chooseTool('files')}>${icon(Folder,{size:16})}<span>Files</span></chiso-ui-button>
      <chiso-ui-button size="small" variant="secondary" full-width @click=${()=>this.chooseTool('pages')}>${icon(NotebookPen,{size:16})}<span>New page</span></chiso-ui-button>
    </div>${open.filter(t=>t.id!==tab.id).length?html`<h2>Open tabs</h2><div class="native-browser-open-tabs">${open.filter(t=>t.id!==tab.id).map(row=>html`<chiso-ui-button align="start" variant="quiet" full-width @click=${()=>this.resumeBrowser(tab.browserHost,row)}>${icon(Globe2,{size:16})}${row.title||row.url||'Browser'}</chiso-ui-button>`)}</div>`:nothing}${this.browserRecent.length?html`<h2>Recent pages</h2><div class="native-browser-recent">${this.browserRecent.slice(0,4).map(entry=>html`<chiso-ui-button variant="quiet" full-width tooltip=${entry.url} @click=${()=>this.navigateBrowser(tab,entry.url)}>${icon(Globe2,{size:23})}<span>${entry.title}</span></chiso-ui-button>`)}</div>`:nothing}</div>`;
  }
  private async copyBrowserURL(url: string) {
    this.browserMenuOpen = false;
    try { await navigator.clipboard.writeText(url); }
    catch { this.browserError = 'Could not copy the URL'; }
    this.paintAll();
  }
  private browserView(tab: UtilityTab): TemplateResult {
    const state=this.browserStates.get(tab.id),mine=this.browserMine(tab),owner=state?.stream?.owner,host=this.browserHostLabel(tab),remote=tab.browserHost!==undefined&&tab.browserHost!=='@choose';
    const control=mine?MousePointer2:owner?.kind==='agent'?Bot:owner?CircleUserRound:MousePointer2;
    const hint=this.browserControlLabel(tab),nativeCapable=!!window.__chisoDesktopBrowser?.streaming;
    const endpoint=remote?this.browserEndpoint(tab):'';
    return html`<section class="native-browser"><div class="native-browser-toolbar">
      <div class="native-browser-history"><chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Back" tooltip="Back" ?disabled=${!mine||!state?.canGoBack} @click=${()=>this.browserCommand(tab,'back')}>${icon(ArrowLeft,{size:16})}</chiso-ui-button><chiso-ui-button class="browser-forward" icon-only size="small" variant="quiet" tone="muted" accessible-label="Forward" tooltip="Forward" ?disabled=${!mine||!state?.canGoForward} @click=${()=>this.browserCommand(tab,'forward')}>${icon(ChevronRight,{size:16})}</chiso-ui-button><chiso-ui-button class="browser-reload" icon-only size="small" variant="quiet" tone="muted" accessible-label="Reload" tooltip="Reload" ?disabled=${!mine||!tab.url} @click=${()=>this.browserCommand(tab,'reload')}>${icon(RefreshCw,{size:15})}</chiso-ui-button></div>
      <div class="native-browser-addressbox">${tab.browserHost==='@choose'?html`<span class="native-browser-location">${icon(Monitor,{size:15})}</span>`:tab.url&&(remote||nativeCapable)?html`<chiso-ui-button class="native-browser-owner" size="small" variant="quiet" toggle .pressed=${mine} accessible-label=${`Browser on ${host}. ${mine?'You are controlling':owner?owner.name+' is controlling':'Viewing'}. ${hint}`} tooltip=${hint} @click=${()=>this.toggleBrowserControl(tab)}>${icon(control,{size:15})}<span>${host}</span></chiso-ui-button>`:html`<span class="native-browser-location">${icon(Monitor,{size:15})}${host}</span>`}<span class="native-browser-address-divider"></span><chiso-ui-text-field class="native-browser-address" size="small" type="text" aria-label="Search or enter a URL" placeholder="Search or enter a URL" .readonly=${!mine} .value=${tab.url||''} @keydown=${(event:KeyboardEvent)=>{if(event.key==='Enter'&&mine){this.navigateBrowser(tab,(event.target as ChisoUITextField).liveValue);(event.target as ChisoUITextField).blur();}}}></chiso-ui-text-field></div>
      <div class="native-browser-actions"><chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Browser options" tooltip="Browser options" haspopup="menu" .expanded=${this.browserMenuOpen} @click=${()=>{this.browserMenuOpen=!this.browserMenuOpen;this.paintAll();}}>${icon(Ellipsis,{size:17})}</chiso-ui-button>${popupPresence(this.browserMenuOpen?html`<chiso-ui-menu class="native-browser-menu" label="Browser options" @menu-dismiss=${()=>{this.browserMenuOpen=false;this.paintAll();}}><chiso-ui-menu-item ?disabled=${!mine||!tab.url} @click=${()=>{this.browserMenuOpen=false;this.browserCommand(tab,'reload');this.paintAll();}}>Reload</chiso-ui-menu-item>${window.__chisoDesktopBrowser?html`<chiso-ui-menu-item @click=${()=>{this.browserMenuOpen=false;this.newBrowser(undefined,false);}}>New local browser tab</chiso-ui-menu-item>`:nothing}${this.browserChoices().map(([source,caps])=>html`<chiso-ui-menu-item @click=${()=>{this.browserMenuOpen=false;this.newBrowser(source,false);}}>New browser tab on ${caps.host}</chiso-ui-menu-item>`)}${tab.url?html`<chiso-ui-menu-item @click=${()=>void this.copyBrowserURL(tab.url||'')}>Copy URL</chiso-ui-menu-item><chiso-ui-menu-item @click=${()=>void this.closeBrowserSource(tab)}>Close browser tab</chiso-ui-menu-item>`:nothing}</chiso-ui-menu>`:nothing)}</div>
    </div>${this.browserError?html`<div class="native-browser-error" role="alert">${this.browserError}<chiso-ui-button icon-only size="small" variant="quiet" accessible-label="Dismiss browser error" @click=${()=>{this.browserError='';this.paintAll();}}>${icon(X,{size:13})}</chiso-ui-button></div>`:nothing}<div class="native-browser-viewport">${this.browserCreating.has(tab.id)?html`<div class="browser-working" role="status">Working…</div>`:remote&&tab.url?keyed(tab.id,html`<chiso-remote-browser .endpoint=${endpoint} .tabId=${tab.id} .initial=${state?.stream} @browser-client-state=${(e:CustomEvent<BrowserClientState>)=>this.browserClientState(tab.id,endpoint,e.detail)} @browser-operation-error=${(e:CustomEvent<{error:string}>)=>{this.browserError=e.detail.error;this.paintAll();}}></chiso-remote-browser>`):!tab.url?this.browserHome(tab):nothing}</div></section>`;
  }
  private async loadChanges() {
    this.changesError = '';
    this.paintAll();
    try {
      const response = await fetch(this.endpoint('changes'));
      if (!response.ok) throw new Error(`Changes unavailable (${response.status})`);
      this.changes = await response.json() as { repos: ChangeRepo[]; changes: ChangedFile[]; truncated: boolean };
      if (this.selectedChange && !this.changes.changes.some(row => row.repo === this.selectedChange?.repo && row.path === this.selectedChange?.path)) {
        this.selectedChange = undefined; this.changeDetail = undefined; this.changeError = ''; this.compactChangeOpen = false;
      }
    } catch (error) { this.changesError = error instanceof Error ? error.message : String(error); }
    this.paintAll();
  }
  private async openChange(change: ChangedFile) {
    this.changeAbort?.abort();
    if (this.compactChanges && !this.compactChangeOpen) {
      this.compactChangesScrollTop = this.querySelector<HTMLElement>('.changes-list')?.scrollTop ?? this.compactChangesScrollTop;
      this.compactChangeOpen = true;
    }
    const controller = new AbortController();
    this.changeAbort = controller;
    this.selectedChange = change; this.changeDetail = undefined; this.changeError = '';
    this.paintAll();
    if (this.compactChanges) void this.updateComplete.then(() => this.querySelector<ChisoUIButton>('.compact-change-back')?.focus());
    try {
      const query = new URLSearchParams({ repo: change.repo, path: change.path });
      const response = await fetch(`${this.endpoint('change')}?${query}`, { signal: controller.signal });
      if (!response.ok) throw new Error(`Diff unavailable (${response.status})`);
      const detail = await response.json() as ChangeDetail;
      if (!controller.signal.aborted) this.changeDetail = detail;
    } catch (error) { if (!controller.signal.aborted) this.changeError = error instanceof Error ? error.message : String(error); }
    this.paintAll();
  }
  private retryChange() {
    if (this.selectedChange) void this.openChange(this.selectedChange);
  }
  private backToChangesList() {
    if (!this.compactChangeOpen) return;
    this.compactChangeOpen = false;
    this.paintAll();
    void this.updateComplete.then(() => {
      const list = this.querySelector<HTMLElement>('.changes-list');
      if (list) list.scrollTop = this.compactChangesScrollTop;
      const change = this.selectedChange;
      if (change) [...this.querySelectorAll<ChisoUIRailRow>('.changes-list chiso-ui-rail-row')]
        .find(row => row.dataset.repo === change.repo && row.dataset.path === change.path)?.focus({ preventScroll: true });
    });
  }
  async showFile(path: string): Promise<void> {
    await this.revealFile(path);
  }
  async showCitation(path: string, line?: number, context?: FileReferenceContext): Promise<void> {
    if (line) this.fileModes.set(path, 'source');
    await this.openFile(path, false, line, context, true);
    await this.updateComplete;
    if (this.selected === path && this.currentTab.fileLine === line) {
      const source = this.querySelector('chiso-monaco-source');
      if (source) source.line = line;
    }
  }
  private previewURL(path: string, maxBytes: number): string {
    return `${this.endpoint('raw', path)}&max_bytes=${maxBytes}`;
  }
  private parentFolder(path: string): string {
    if (path === '/') return '/';
    return path.split('/').slice(0, -1).join('/') || (path.startsWith('/') ? '/' : '.');
  }
  private childPath(folder: string, name: string): string {
    return folder === '.' ? name : `${folder.replace(/\/$/, '')}/${name}`;
  }
  private async restoreExplorer(folder: string) {
    await this.loadDirectory(folder, true, true, false, false);
  }
  private async revealFile(path: string) {
    await this.loadDirectory(this.parentFolder(path), false, true);
    await this.openFile(path);
  }
  private reconcileRemovedPath(path: string, host = this.remoteHost) {
    const removed = (candidate: string, base = this.projectPath) => {
      const absolute = this.filePathOnHost(candidate, base).replace(/\/$/, '');
      return absolute === path || absolute.startsWith(`${path}/`);
    };
    const context = this.fileContext;
    const selectedRemoved = !!this.selected && context.remoteHost === host && removed(this.selected, context.projectPath || this.projectPath);
    // Invalidate before awaits. A citation may belong to another host; only
    // invalidate that host's file tabs, preserving the directory being browsed.
    if (host === this.remoteHost) {
      this.treeEpoch++;
      this.directoryRequest++;
      for (const [key, listing] of this.directoryCache) {
        if (removed(key)) this.directoryCache.delete(key);
        else listing.entries = listing.entries.filter(entry => !removed(this.childPath(key, entry.name)));
      }
      for (const key of this.expandedDirs) if (removed(key)) this.expandedDirs.delete(key);
      if (this.uploadFolder?.scope === this.uploadScope() && removed(this.uploadFolder.path)) this.uploadFolder = undefined;
      if (this.browsedUploadFile?.scope === this.uploadScope() && removed(this.browsedUploadFile.path)) this.browsedUploadFile = undefined;
      if (this.clipboardEntry && removed(this.clipboardEntry.path)) this.clipboardEntry = undefined;
      if (this.folderSearch && removed(this.folderSearch.path)) { this.folderSearch.request?.abort(); this.folderSearch = undefined; }
      if (removed(this.explorerRoot)) this.explorerRoot = this.parentFolder(path);
      if (this.listing && removed(this.listing.path)) { this.listing = undefined; this.recoveryFolder = this.parentFolder(path); }
      this.treeMenu = undefined;
      this.error = '';
    }
    if (selectedRemoved) { this.fileAbort?.abort(); this.pendingFile++; }
    for (const key of this.fileSnapshots.keys()) if (removed(key, context.projectPath || this.projectPath)) this.fileSnapshots.delete(key);
    for (const tab of this.tabs) {
      const target = tab.fileContext || {remoteHost:this.remoteHost, projectPath:this.projectPath};
      if (tab.filePath && target.remoteHost === host && removed(tab.filePath, target.projectPath)) {
        tab.filePath = undefined; tab.fileLine = undefined;
      }
    }
    if (selectedRemoved) {
      this.selected = ''; this.artifact = undefined; this.localSource = ''; this.pdfBytes = null; this.fileError = '';
    }
    if (selectedRemoved || (host === this.remoteHost && removed(this.lastBrowsedFile))) this.lastBrowsedFile = '';
    this.saveTabs();
    this.paintAll();
  }
  private async refreshSelectedFile(epoch: number, refresh: boolean) {
    const path = this.selected;
    if (!path || (!this.artifact && !refresh)) return;
    const context = this.fileContext;
    const url = this.endpoint('file', path);
    const current = () => epoch === this.treeEpoch && path === this.selected && url === this.endpoint('file', path);
    const response = await fetch(url, {method:'HEAD'}, {reportErrors:false});
    if (!current()) return;
    if (response.status === 404) {
      // Another browser/device has no shared BroadcastChannel. Find the
      // missing ancestor so every cached child/tab is invalidated together.
      let missing = this.filePathOnHost(path, context.projectPath || this.projectPath);
      let parent = this.parentFolder(missing);
      while (parent !== missing) {
        const ancestor = await fetch(this.endpoint('files', parent, true), undefined, {reportErrors:false});
        if (!current()) return;
        if (ancestor.status !== 404) break;
        if (parent === '/') throw new Error('The file’s chat or machine is unavailable. Retry after reconnecting.');
        missing = parent;
        parent = this.parentFolder(missing);
      }
      this.reconcileRemovedPath(missing, context.remoteHost);
      if (this.recoveryFolder) await this.loadDirectory(this.recoveryFolder, true, true, true);
      return;
    }
    if (!response.ok) {
      this.artifact = undefined;
      this.fileSnapshots.delete(path);
      this.fileError = response.status === 403 ? 'You do not have permission to read this file.' : `File unavailable (${response.status})`;
      return;
    }
    if (refresh) await this.openFile(path, true);
  }
  private async refreshTree(background = false) {
    if (!this.isConnected) return;
    if (this.treeRefreshing) { this.treeRefreshPending = true; this.treeRefreshPendingBackground &&= background; return; }
    this.treeRefreshing = true;
    const epoch = this.treeEpoch;
    const expanded = new Set([...this.expandedDirs].filter(path => path !== this.explorerRoot));
    if (this.uploadFolder?.scope === this.uploadScope()) expanded.add(this.uploadFolder.path);
    const current = this.recoveryFolder || this.listing?.path || this.explorerRoot;
    try {
      await this.loadDirectory(current, true, false, !!this.recoveryFolder);
      if (epoch !== this.treeEpoch) return;
      // Missing expansions are pruned locally; they must never become the
      // current folder again or produce a notification during reconciliation.
      for (const path of expanded) {
        if ((!this.expandedDirs.has(path) && path !== this.uploadFolder?.path) || path === this.listing?.path) continue;
        const response = await fetch(this.endpoint('files', path), undefined, {reportErrors:false});
        if (epoch !== this.treeEpoch) return;
        if (response.status === 404) { this.reconcileRemovedPath(this.filePathOnHost(path).replace(/\/$/, '')); continue; }
        if (!response.ok) continue;
        const listing = await response.json() as Listing;
        if (epoch !== this.treeEpoch) return;
        this.directoryCache.set(listing.path, listing);
      }
      if (!this.error) await this.refreshSelectedFile(epoch, !background);
    } catch (error) {
      if (epoch === this.treeEpoch) this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.treeRefreshing = false;
      this.paintAll();
      if (this.treeRefreshPending) {
        const background = this.treeRefreshPendingBackground;
        this.treeRefreshPending = false; this.treeRefreshPendingBackground = true;
        void this.refreshTree(background);
      }
    }
  }
  private async loadDirectory(path: string, refresh = false, navigate = false, recovering = false, pinUpload = navigate,
    uploadIntent = {selection:pinUpload ? ++this.uploadSelection : this.uploadSelection, scope:this.uploadScope()}) {
    if (this.terminalMode && this.selected && navigate) this.backToTerminalFiles();
    const request = ++this.directoryRequest;
    const {selection, scope:uploadScope} = uploadIntent;
    this.directoryLoading = true;
    const epoch = this.treeEpoch;
    this.error = '';
    try {
      let listing = !refresh ? this.directoryCache.get(path) : undefined;
      while (!listing) {
        const response = await fetch(this.endpoint('files', path), undefined, {reportErrors:false});
        if (request !== this.directoryRequest || epoch !== this.treeEpoch || uploadScope !== this.uploadScope()) return;
        if (response.status === 404 || (recovering && response.status === 403)) {
          const absolute = this.filePathOnHost(path).replace(/\/$/, '');
          const parent = this.parentFolder(absolute || path);
          if (parent !== path && parent !== absolute) {
            this.reconcileRemovedPath(absolute);
            await this.loadDirectory(parent, true, true, true, pinUpload, uploadIntent);
            return;
          }
        }
        if (!response.ok) throw new Error(response.status === 403 ? 'You do not have permission to read this folder.' : (await response.text()).trim() || `Folder unavailable (${response.status})`);
        listing = await response.json() as Listing;
        if (request !== this.directoryRequest || epoch !== this.treeEpoch || uploadScope !== this.uploadScope()) return;
        this.directoryCache.set(listing.path, listing);
      }
      if (request !== this.directoryRequest || epoch !== this.treeEpoch || uploadScope !== this.uploadScope()) return;
      if (navigate || this.explorerRoot === '.') {
        this.explorerRoot = listing.path;
        this.expandedDirs = new Set([listing.path]);
      }
      this.listing = listing;
      if (pinUpload && selection === this.uploadSelection && uploadScope === this.uploadScope()) this.uploadFolder = {path:listing.path, scope:this.uploadScope()};
      this.recoveryFolder = '';
      this.expandAncestors(listing.path);
      this.expandedDirs.add(listing.path);
      try { localStorage.setItem(this.pathKey(), this.explorerRoot); } catch { /* private browsing */ }
    } catch (error) { if (request === this.directoryRequest && epoch === this.treeEpoch) this.error = error instanceof Error ? error.message : String(error); }
    finally { if (request === this.directoryRequest) this.directoryLoading = false; }
    this.paintAll();
  }
  private async navigateFileBreadcrumb(path: string) {
    this.filesRailOpen = true;
    await this.loadDirectory(path, false, true);
  }
  private expandAncestors(path: string) {
    this.expandedDirs.add(this.explorerRoot);
    let parent = path;
    while (parent !== this.explorerRoot && parent !== '.' && parent !== '/') {
      if (parent.startsWith(`${this.explorerRoot.replace(/\/$/, '')}/`)) this.expandedDirs.add(parent);
      parent = this.parentFolder(parent);
    }
  }
  private async toggleDirectory(path: string) {
    this.uploadSelection++;
    this.uploadFolder = {path, scope:this.uploadScope()};
    if (this.expandedDirs.has(path)) {
      this.expandedDirs.delete(path);
      this.paintAll();
      return;
    }
    this.expandedDirs.add(path);
    await this.loadDirectory(path);
  }
  private async openFile(path: string, refresh = false, line?: number, context?: FileReferenceContext, citation = false) {
    this.lastBrowsedFile = path;
    if (this.terminalMode) {
      this.tabs[0].filePath = path;
      await this.loadFile(path, refresh);
      return;
    }
    const current = this.currentTab;
    if (!citation && this.compactFiles && current.kind === 'files') {
      this.mobileTreeScrollTop = this.querySelector<HTMLElement>('.files-panel .file-list')?.scrollTop ?? this.mobileTreeScrollTop;
      if (current.filePath !== path || line !== undefined) current.fileLine = line;
      current.filePath = path;
      this.saveTabs();
      const loading = this.loadFile(path, refresh);
      this.focusMobileFilesBack();
      await loading;
      return;
    }
    const hostContext = {sessionId:this.sessionId, remoteHost:this.remoteHost, projectPath:this.projectPath};
    const identity = this.fileIdentity(path, context || hostContext);
    let tab = this.tabs.find(item => item.kind === 'files' && item.filePath &&
      this.fileIdentity(item.filePath, item.fileContext || hostContext) === identity);
    if (!tab) tab = current.kind === 'files' && !current.filePath ? current : this.tabs.find(item => item.kind === 'files' && !item.filePath);
    if (tab) { tab.filePath = path; if (line !== undefined) tab.fileLine = line; }
    else { tab = { id:crypto.randomUUID(), kind:'files', filePath:path, fileLine:line }; this.tabs = [...this.tabs,tab]; }
    tab.fileContext = context || tab.fileContext;
    this.activeTabId = tab.id;
    if (citation) this.filesRailOpen = false;
    this.saveTabs();
    const loading = this.activateTab(tab, refresh);
    if (this.compactFiles) this.focusMobileFilesBack();
    await loading;
  }
  private focusMobileFilesBack() {
    void this.updateComplete.then(() => this.querySelector<ChisoUIButton>('.mobile-files-heading chiso-ui-button[accessible-label="Back to files"]')?.focus({preventScroll:true}));
  }
  private async loadFile(path: string, refresh = false) {
    this.browsedUploadFile = undefined;
    if (!refresh || path !== this.selected) { this.uploadSelection++; this.uploadFolder = undefined; }
    const wasOpen = this.selected === path && !!this.artifact;
    const context = this.fileContext;
    this.fileAbort?.abort();
    this.fileMenuOpen = false;
    const controller = new AbortController();
    this.fileAbort = controller;
    this.selected = path; this.fileError = '';
    this.fileMode = this.fileModes.get(path) || (this.currentTab.fileLine ? 'source' : 'preview'); this.interactivePreview = false;
    const absolute = path.startsWith('/');
    const snapshot = !refresh ? this.fileSnapshots.get(path) : undefined;
    if (snapshot) this.rememberFileSnapshot(path, snapshot);
    this.artifact = snapshot?.artifact;
    this.localSource = snapshot?.localSource || '';
    this.pdfBytes = snapshot?.pdfBytes || null;
    if (!absolute) this.expandAncestors(path.split('/').slice(0, -1).join('/') || '.');
    const current = ++this.pendingFile;
    this.paintAll();
    try {
      const response = await fetch(this.endpoint('file', path), { signal: controller.signal });
      if (current !== this.pendingFile || controller.signal.aborted) return;
      if (!response.ok) {
        if (refresh && wasOpen && response.status === 404) {
          this.reconcileRemovedPath(this.filePathOnHost(path, context.projectPath || this.projectPath), context.remoteHost);
          void this.refreshTree(true);
          return;
        }
        if (absolute) {
          throw new Error(response.status === 403
            ? 'Files cannot open this path. Check that your user on this machine has permission to read it.'
            : response.status === 409 && this.fileContext.remoteHost
              ? 'Reconnect the chat’s machine in Connections, then open this citation again.'
              : 'Files could not open this path. Check that the file still exists and is readable on the chat’s machine.');
        }
        throw new Error(`File unavailable (${response.status})`);
      }
      const result = await response.json() as Artifact;
      if (current !== this.pendingFile || controller.signal.aborted) return;
      if (absolute) result.path = path;
      this.artifact = result;
      this.rememberFileSnapshot(path, { artifact: result, localSource: '', pdfBytes: null });
      this.paintAll();
      const ext = result.name.toLowerCase().split('.').pop();
      if (!result.tooLarge && result.size <= 2 * 1024 * 1024 && (ext === 'html' || ext === 'htm' || ext === 'svg')) {
        const raw = await fetch(this.previewURL(path, 2 * 1024 * 1024), { signal: controller.signal });
        if (!raw.ok) throw new Error(`Preview unavailable (${raw.status})`);
        const bytes = await raw.arrayBuffer();
        if (current === this.pendingFile && !controller.signal.aborted) {
          try { this.localSource = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
          catch { this.fileError = 'This file is not UTF-8 text.'; }
          this.rememberFileSnapshot(path, { artifact: result, localSource: this.localSource, pdfBytes: null });
        }
      } else if (!result.tooLarge && result.size <= 8 * 1024 * 1024 && ext === 'pdf') {
        const raw = await fetch(this.previewURL(path, 8 * 1024 * 1024), { signal: controller.signal });
        if (!raw.ok) throw new Error(`Preview unavailable (${raw.status})`);
        const bytes = new Uint8Array(await raw.arrayBuffer());
        if (current === this.pendingFile && !controller.signal.aborted) {
          this.pdfBytes = bytes;
          this.rememberFileSnapshot(path, { artifact: result, localSource: '', pdfBytes: bytes });
        }
      }
    } catch (error) { if (current === this.pendingFile && !controller.signal.aborted) this.fileError = error instanceof Error ? error.message : String(error); }
    this.paintAll();
  }
  private rememberFileSnapshot(path: string, snapshot: FileSnapshot) {
    if (path.startsWith('/')) return;
    this.fileSnapshots.delete(path);
    this.fileSnapshots.set(path, snapshot);
    if (this.fileSnapshots.size > MAX_FILE_SNAPSHOTS) {
      const oldest = this.fileSnapshots.keys().next().value;
      if (oldest) this.fileSnapshots.delete(oldest);
    }
  }
  private resetFileView() {
    this.fileAbort?.abort(); this.pendingFile++;
    this.selected = ''; this.artifact = undefined; this.localSource = ''; this.pdfBytes = null; this.fileError = '';
  }
  private backToTerminalFiles() {
    this.tabs[0].filePath = undefined;
    this.resetFileView();
    this.paintAll();
  }
  private backToMobileFiles() {
    if (this.currentTab.kind !== 'files') return;
    if (this.selected) this.browsedUploadFile = {path:this.selected, scope:this.uploadScope()};
    this.lastBrowsedFile = this.selected;
    this.currentTab.filePath = undefined;
    this.fileMenuOpen = false;
    this.saveTabs();
    this.resetFileView();
    this.paintAll();
    void this.updateComplete.then(() => {
      const list = this.querySelector<HTMLElement>('.files-panel .file-list');
      if (list) list.scrollTop = this.mobileTreeScrollTop;
      [...this.querySelectorAll<ChisoUIRailRow>('.file-list chiso-ui-rail-row[data-path]')].find(row => row.dataset.path === this.lastBrowsedFile)?.focus({preventScroll:true});
    });
  }
  private showQuickOpen() {
    this.dispatchEvent(new CustomEvent('palette-open',{detail:{scope:'files'},bubbles:true,composed:true}));
  }
  private paintAll() { this.requestUpdate(); }
  private startRailResize(event: PointerEvent, key: keyof typeof this.railWidths) {
    if (event.button !== 0) return;
    event.preventDefault();
    this.resizingRail = key;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  private moveRailResize(event: PointerEvent) {
    if (!this.resizingRail) return;
    const panel = (event.currentTarget as HTMLElement).closest<HTMLElement>('.split-panel');
    if (!panel) return;
    const box = panel.getBoundingClientRect();
    const distance = box.right - event.clientX;
    const width = Math.round(Math.max(160, Math.min(box.width - 230, distance)));
    this.railWidths[this.resizingRail] = width;
    panel.style.setProperty('--rail-width', `${width}px`);
    (event.currentTarget as HTMLElement).setAttribute('aria-valuenow', String(width));
  }
  private endRailResize(event: PointerEvent) {
    const key = this.resizingRail;
    if (!key) return;
    this.resizingRail = null;
    const target = event.currentTarget as HTMLElement;
    if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
    try { localStorage.setItem(`chiso.sdk.utility.rail.${key}.${this.sessionId}`, String(this.railWidths[key])); } catch { /* private browsing */ }
  }
  private keyRailResize(event: KeyboardEvent, key: keyof typeof this.railWidths) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const direction = event.key === 'ArrowRight' ? 20 : -20;
    this.railWidths[key] = Math.max(160, Math.min(900, this.railWidths[key] - direction));
    (event.currentTarget as HTMLElement).closest<HTMLElement>('.split-panel')?.style.setProperty('--rail-width', `${this.railWidths[key]}px`);
    (event.currentTarget as HTMLElement).setAttribute('aria-valuenow', String(this.railWidths[key]));
    try { localStorage.setItem(`chiso.sdk.utility.rail.${key}.${this.sessionId}`, String(this.railWidths[key])); } catch { /* private browsing */ }
  }
  private askAboutFile() {
    if (!this.selected) return;
    this.dispatchEvent(new CustomEvent('sdk-file-reference', { bubbles: true, composed: true, detail: {
      path: this.selected, modified: this.artifact?.modified,
      selected: this.querySelector('chiso-monaco-source')?.getSelectedText()
        || window.getSelection()?.toString().trim().slice(0, 600) || '',
    } }));
  }
  private get fileUploadEnabled(): boolean {
    return !this.remoteHost && !this.fileContext.remoteHost && (this.terminalMode || this.fileEditingEnabled);
  }
  private uploadScope() {
    const context = this.fileContext;
    return JSON.stringify([browserStorageKey('file-upload'),this.endpoint('upload'),this.projectPath,context.sessionId,context.projectPath,context.remoteHost]);
  }
  private uploadDestination() {
    const folder = this.uploadFolder?.scope === this.uploadScope() ? this.uploadFolder.path : '';
    const file = this.selected || (this.browsedUploadFile?.scope === this.uploadScope() ? this.browsedUploadFile.path : '');
    const path = folder || (file ? this.parentFolder(file) : this.recoveryFolder || this.listing?.path || this.explorerRoot);
    const fileContext = !folder && !!file;
    return {path, fileContext, scope:this.endpoint('upload', path, fileContext), context:this.uploadScope()};
  }
  private chooseUpload() {
    if (!this.fileUploadEnabled || this.uploadingFiles) return;
    const destination = this.uploadDestination();
    const picker = document.createElement('input');
    picker.type = 'file'; picker.multiple = true; picker.hidden = true;
    picker.addEventListener('change', () => {
      const files = [...(picker.files || [])]; picker.remove();
      if (files.length) void this.uploadFiles(files, destination);
    }, {once:true});
    picker.addEventListener('cancel', () => picker.remove(), {once:true});
    document.body.append(picker); picker.click();
  }
  private onFileDrag(event: DragEvent, entering = false) {
    if (!event.dataTransfer?.types.includes('Files') || !this.fileUploadEnabled) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer.dropEffect = this.uploadingFiles ? 'none' : 'copy';
    if (entering) { this.uploadDragDepth++; this.paintAll(); }
  }
  private onFileDragLeave(event: DragEvent) {
    if (!this.uploadDragDepth) return;
    event.preventDefault(); event.stopPropagation();
    this.uploadDragDepth = Math.max(0, this.uploadDragDepth - 1); this.paintAll();
  }
  private onFileDrop(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files') || !this.fileUploadEnabled) return;
    event.preventDefault(); event.stopPropagation(); this.uploadDragDepth = 0;
    if (this.uploadingFiles) { this.paintAll(); return; }
    if ([...event.dataTransfer.items].some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      this.uploadMessage = 'Choose files to upload; folder drops are not supported.';
      this.uploadMessageScope = this.uploadScope(); this.paintAll(); return;
    }
    void this.uploadFiles([...event.dataTransfer.files], this.uploadDestination());
  }
  private async uploadFiles(files: globalThis.File[], destination: {path:string; fileContext:boolean; scope:string; context:string}) {
    if (!files.length || this.uploadingFiles || !this.fileUploadEnabled || this.uploadScope() !== destination.context || this.endpoint('upload', destination.path, destination.fileContext) !== destination.scope) return;
    const context = destination.context;
    const current = () => this.isConnected && context === this.uploadScope();
    const requests = files.map(file => ({file, url:this.endpoint('upload', this.childPath(destination.path, file.name), destination.fileContext)}));
    this.uploadingFiles = true; this.uploadMessageScope = context;
    let uploaded = 0, attempted = 0;
    const errors:string[] = [];
    try {
      for (const {file,url} of requests) {
        if (!current()) break;
        attempted++;
        this.uploadMessage = `Uploading ${attempted} of ${files.length} to ${destination.path}…`; this.paintAll();
        if (!file.name || file.name === '.' || file.name === '..' || file.name.includes('/') || file.name.includes('\\') || file.name.includes('\0')) { errors.push(`${file.name}: choose a filename without path separators`); continue; }
        if (file.size > 100 * 1024 * 1024) { errors.push(`${file.name}: exceeds 100 MB`); continue; }
        try {
          const response = await fetch(url, {method:'POST', headers:{'Content-Type':'application/octet-stream'}, body:file}, {reportErrors:false});
          if (response.ok) uploaded++;
          else errors.push(`${file.name}: ${(await response.text()).trim() || `Upload failed (${response.status})`}`);
        } catch { errors.push(`${file.name}: upload could not be confirmed. Refresh the folder before uploading again.`); }
      }
      const skipped = requests.slice(attempted).map(({file}) => file.name);
      this.uploadMessage = `${uploaded} ${uploaded === 1 ? 'file' : 'files'} uploaded to ${destination.path}.${errors.length ? ' ' + errors.join('; ') : ''}${skipped.length ? ` ${skipped.length} not attempted because the Files context changed: ${skipped.join(', ')}.` : ''}`;
      if (current()) { this.fileSnapshots.clear(); await this.refreshTree(); }
    } finally { this.uploadingFiles = false; if (this.isConnected) this.paintAll(); }
  }
  private uploadFeedback() {
    if (!this.uploadMessage || this.uploadMessageScope !== this.uploadScope()) return nothing;
    return html`<div class="file-upload-feedback"><span role="status">${this.uploadMessage}</span>${!this.uploadingFiles ? html`<chiso-ui-button icon-only size="small" variant="quiet" accessible-label="Dismiss upload status" @click=${() => { this.uploadMessage = ''; this.paintAll(); }}>${icon(X,{size:14})}</chiso-ui-button>` : nothing}</div>`;
  }
  private get fileEditingEnabled(): boolean {
    return !this.terminalMode && !this.fileContext.remoteHost && Boolean(this.fileContext.sessionId || this.projectId);
  }
  private fileWriteURL(path = this.selected): string {
    return this.endpoint('markdown', path);
  }
  private get fileDraft(): FileDraft | undefined {
    return this.fileEditingEnabled && this.selected ? fileDrafts.get(this.fileIdentity(this.selected)) : undefined;
  }
  private changeFileDraft(text: string) {
    const revision = this.fileDraft?.revision || this.artifact?.revision;
    if (!revision) return;
    const key = this.fileIdentity(this.selected);
    if (!fileSaves.has(key) && revision === this.artifact?.revision && text === this.artifact.text) {
      fileDrafts.delete(key);
      this.fileSaveErrors.delete(key);
    } else {
      fileDrafts.set(key, {text, revision});
    }
    this.paintAll();
  }
  private async writeTextFile(url: string, text: string, revision?: string): Promise<string> {
    const headers = new Headers({'Content-Type':'application/json'});
    if (revision) headers.set('If-Match', revision);
    const response = await fetch(url, {method:revision ? 'PUT' : 'POST', headers, body:JSON.stringify({text})});
    if (!response.ok) throw new Error((await response.text()).trim() || `Could not save file (${response.status})`);
    return (await response.json() as {revision:string}).revision;
  }
  private async saveFileDraft() {
    const draft = this.fileDraft;
    const path = this.selected;
    const url = this.fileWriteURL(path);
    const key = this.fileIdentity(path);
    if (!draft || draft.revision !== this.artifact?.revision || fileSaves.has(key)) return;
    fileSaves.add(key);
    this.fileSaveErrors.delete(key);
    this.paintAll();
    try {
      const revision = await this.writeTextFile(url, draft.text, draft.revision);
      const current = fileDrafts.get(key);
      if (current === draft || current?.text === draft.text) fileDrafts.delete(key);
      else if (current) fileDrafts.set(key, {...current, revision});
      if (this.fileIdentity(path) === key) {
        this.fileSnapshots.delete(path);
        if (this.selected === path) await this.loadFile(path, true);
      }
    } catch (error) {
      this.fileSaveErrors.set(key, error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      fileSaves.delete(key);
      this.paintAll();
    }
  }
  private async createEntry() {
    const dialog = this.newEntry;
    if (!dialog || dialog.saving) return;
    const name = dialog.name.trim();
    if (!name || name.startsWith('.') || /[/\\]/.test(name)) {
      dialog.error = 'Enter a name without slashes or a leading dot.';
      this.paintAll();
      return;
    }
    const path = this.childPath(dialog.folder, name);
    const url = this.endpoint('create', path);
    dialog.saving = true;
    dialog.error = '';
    this.paintAll();
    try {
      const response = await fetch(`${url}&kind=${dialog.kind}`, {method:'POST'});
      if (!response.ok) throw new Error((await response.text()).trim());
      this.newEntry = undefined;
      if (this.endpoint('create', path) !== url) return;
      this.expandAncestors(dialog.folder);
      await this.loadDirectory(dialog.folder, true);
      if (dialog.kind === 'file' && this.endpoint('create', path) === url) {
        this.fileModes.delete(path);
        await this.revealFile(path);
      }
    } catch (error) {
      dialog.error = error instanceof Error ? error.message : 'Could not create file. Try again.';
    } finally {
      dialog.saving = false;
      this.paintAll();
    }
  }
  private entryCreateDialog() {
    const dialog = this.newEntry;
    if (!dialog) return nothing;
    const title = dialog.kind === 'folder' ? 'New folder' : 'New file';
    const close = () => { if (!dialog.saving) { this.newEntry = undefined; this.paintAll(); } };
    return html`<chiso-ui-dialog open size="compact" presentation="adaptive" label=${title} .dismissable=${!dialog.saving} @dismiss=${close}>
      <div class="page-delete-dialog markdown-create">
        <h2>${title}</h2>
        <chiso-ui-text-field label="Name" required .value=${dialog.name}
          .error=${dialog.error} ?disabled=${dialog.saving}
          @input=${(event: Event) => { dialog.name = (event.target as ChisoUITextField).liveValue; }}
          @keydown=${(event: KeyboardEvent) => {
            if (event.key !== 'Enter' || event.isComposing) return;
            event.preventDefault();
            void this.createEntry();
          }}></chiso-ui-text-field>
        <div class="page-delete-actions">
          <chiso-ui-button variant="secondary" ?disabled=${dialog.saving} @click=${close}>Cancel</chiso-ui-button>
          <chiso-ui-button ?disabled=${dialog.saving} @click=${() => void this.createEntry()}>${dialog.saving ? 'Creating…' : `Create ${dialog.kind}`}</chiso-ui-button>
        </div>
      </div>
    </chiso-ui-dialog>`;
  }
  private fileEditingToolbar() {
    const draft = this.fileDraft;
    if (!this.fileEditingEnabled || (!this.artifact?.revision && !draft)) return nothing;
    const key = this.fileIdentity(this.selected);
    const saving = fileSaves.has(key);
    const error = this.fileSaveErrors.get(key);
    const stale = draft && draft.revision !== this.artifact?.revision;
    return html`<div class="markdown-toolbar">
      <div class="markdown-actions">
        ${this.artifact?.kind === 'markdown' ? html`<chiso-ui-button size="small" variant="secondary" @click=${() => this.toggleFileMode()}>${this.fileMode === 'source' ? 'Preview' : 'Edit source'}</chiso-ui-button>` : nothing}
        <chiso-ui-button size="small" ?disabled=${!draft || saving || !!stale} @click=${() => void this.saveFileDraft()}>${saving ? 'Saving…' : 'Save'}</chiso-ui-button>
        <span role="status">${draft ? this.artifact?.kind === 'markdown' && this.fileMode === 'preview' ? 'Previewing unsaved draft' : 'Unsaved draft' : 'Saved file'}</span>
      </div>
      ${error || stale ? html`<chiso-ui-feedback kind="warning" density="compact">${stale ? 'The file changed on disk. Copy your draft before reopening the saved file.' : error}
        <chiso-ui-button slot="action" size="small" variant="secondary" @click=${() => this.setFileMode('source')}>View draft</chiso-ui-button>
        <chiso-ui-button slot="action" size="small" variant="secondary" @click=${() => {
          if (!window.confirm('Discard this draft and reopen the saved file?')) return;
          fileDrafts.delete(key);
          this.fileSaveErrors.delete(key);
          void this.loadFile(this.selected, true);
        }}>Discard draft</chiso-ui-button>
      </chiso-ui-feedback>` : nothing}
    </div>`;
  }
  private sourceView(source: string, editable = false): TemplateResult {
    return html`<chiso-monaco-source .scope=${this.fileIdentity(this.selected)} .path=${this.selected} .source=${source} .editable=${editable} .line=${this.currentTab.fileLine}
      aria-label=${`Source of ${this.artifact?.name || this.selected}`}
      @source-change=${(event: CustomEvent<string>) => this.changeFileDraft(event.detail)}
      @source-save=${() => void this.saveFileDraft()}></chiso-monaco-source>`;
  }
  private fileFeedback(kind: FeedbackKind, message: string, retry = false): TemplateResult {
    return html`<chiso-ui-feedback class="file-empty" .kind=${kind} align="center">${message}${retry ? html`<chiso-ui-button slot="action" size="small" variant="secondary" @click=${() => void this.openFile(this.selected,true)}>Retry</chiso-ui-button>` : nothing}</chiso-ui-feedback>`;
  }
  private fileBody(): TemplateResult {
    const file = this.artifact;
    const draft = this.fileDraft;
    if (draft && (this.fileMode === 'source' || file?.kind === 'text')) return this.sourceView(draft.text, true);
    if (draft && file?.kind === 'markdown') return html`<chiso-markdown-document .source=${draft.text} .name=${this.selected} .viewKey=${this.fileIdentity(this.selected)}></chiso-markdown-document>`;
    if (!file && this.fileError && this.selected.startsWith('/')) return html`<chiso-ui-feedback class="file-empty" kind="error" align="center">
      <div>${this.fileError}</div><code style="overflow-wrap:anywhere">${this.selected}</code>
      <chiso-ui-button slot="action" size="small" variant="secondary" @click=${() => void this.copyFilePath()}>Copy file path</chiso-ui-button>
      <div role="status">${this.fileActionNotice}</div>
    </chiso-ui-feedback>`;
    if (!file) return this.fileFeedback(this.fileError ? 'error' : this.selected ? 'loading' : 'empty', this.fileError || (this.selected ? 'Opening file…' : 'Choose a file to preview it here.'), !!this.fileError);
    if (file.tooLarge) return this.fileFeedback('warning', 'This file is too large to preview. Download it to inspect the full contents.');
    const extension = file.name.toLowerCase().split('.').pop();
    const line = this.currentTab.fileLine;
    if (line && !file.binary && (file.kind === 'text' || (file.kind === 'markdown' && this.fileMode === 'source'))) {
      return line <= file.text.split('\n').length ? this.sourceView(file.text)
        : html`<div role="status">Line ${line} is beyond the end of this file.</div>${this.sourceView(file.text)}`;
    }
    if (this.fileMode === 'source' || (file.kind === 'text' && this.fileEditingEnabled && file.revision)) {
      if ((extension === 'html' || extension === 'htm' || extension === 'svg') && this.fileError && !this.localSource) return this.fileFeedback('error', this.fileError, true);
      return this.sourceView(!file.revision && (extension === 'html' || extension === 'htm' || extension === 'svg') ? this.localSource : file.text, this.fileEditingEnabled && !!file.revision);
    }
    if (extension === 'pdf') return this.pdfBytes ? html`<chiso-sdk-pdf-preview .bytes=${this.pdfBytes}></chiso-sdk-pdf-preview>` : this.fileFeedback(this.fileError ? 'error' : 'loading', this.fileError || 'Loading PDF preview…', !!this.fileError);
    if (extension === 'html' || extension === 'htm' || extension === 'svg') {
      if (!this.localSource) return this.fileFeedback(this.fileError ? 'error' : 'loading', this.fileError || 'Loading preview…', !!this.fileError);
      const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src ${this.interactivePreview ? "'unsafe-inline'" : "'none'"}; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">`;
      return html`<div class="sandbox-note">${this.interactivePreview ? 'Scripts enabled for this preview' : 'Static preview · scripts disabled'}${!this.interactivePreview ? html`<chiso-ui-button size="small" variant="secondary" @click=${() => { this.interactivePreview = true; this.paintAll(); }}>Run preview</chiso-ui-button>` : nothing}</div><iframe class="document-frame" title=${`Preview of ${file.name}`} sandbox=${this.interactivePreview ? 'allow-scripts' : ''} .srcdoc=${policy + this.localSource}></iframe>`;
    }
    if (file.kind === 'image') return html`<div class="image-view"><img src=${this.endpoint('raw', this.selected)} alt=${file.name}></div>`;
    if (file.binary || file.kind === 'download') return this.fileFeedback('info', 'Preview unavailable for this file type.');
    if (extension === 'csv' || extension === 'tsv') {
      const data = tableRows(file.text, extension === 'tsv' ? '\t' : ',');
      return html`<div class="table-view"><table><tbody>${data.rows.map((row, index) => html`<tr>${row.map(value => index === 0 ? html`<th>${value}</th>` : html`<td>${value}</td>`)}</tr>`)}</tbody></table>${data.truncated ? html`<p class="empty">Showing the first 200 rows.</p>` : nothing}</div>`;
    }
    if (file.kind === 'markdown') return html`<chiso-markdown-document .source=${file.text} .name=${file.name} .viewKey=${this.fileIdentity(this.selected)}></chiso-markdown-document>`;
    return this.sourceView(draft?.text ?? file.text, this.fileEditingEnabled && !!file.revision);
  }
  private treeRows(folder: string, depth = 0): TemplateResult[] {
    const listing = this.directoryCache.get(folder);
    if (!listing) return [];
    const query = this.fileQuery.toLowerCase().trim();
    const entries = [...listing.entries].sort((a, b) => Number(b.dir) - Number(a.dir) || (this.fileSort === 'recent' ? b.modified - a.modified : this.fileSort === 'size' ? b.size - a.size : a.name.localeCompare(b.name)));
    const rows: TemplateResult[] = [];
    for (const entry of entries) {
      const path = this.childPath(folder, entry.name);
      const expanded = entry.dir && this.expandedDirs.has(path);
      if (query && !entry.name.toLowerCase().includes(query) && !(entry.dir && this.treeContainsMatch(path, query))) continue;
      rows.push(html`<chiso-ui-rail-row tree ?directory=${entry.dir} ?selected=${this.uploadFolder?.scope === this.uploadScope() ? this.uploadFolder.path === path : this.selected === path || (!this.selected && (this.browsedUploadFile?.scope === this.uploadScope() ? this.browsedUploadFile.path === path : entry.dir && this.listing?.path === path))} .expanded=${expanded} .level=${depth + 1} .depth=${depth} label=${entry.name} detail=${entry.dir ? '' : readableSize(entry.size)} tooltip=${path} data-path=${path} @click=${() => void (entry.dir ? this.toggleDirectory(path) : this.openFile(path))}>
        ${entry.dir ? html`<span slot="chevron">${icon(expanded ? ChevronDown : ChevronRight, { size: 13 })}</span>` : nothing}
        <span slot="icon">${icon(fileGlyph(entry.name, entry.dir, expanded), { size: 16 })}</span>
      </chiso-ui-rail-row>`);
      if (expanded) rows.push(...this.treeRows(path, depth + 1));
    }
    return rows;
  }
  private treeContainsMatch(path: string, query: string): boolean {
    const listing = this.directoryCache.get(path);
    return !!listing?.entries.some(entry => entry.name.toLowerCase().includes(query) || (entry.dir && this.treeContainsMatch(`${path}/${entry.name}`, query)));
  }
  private dismissTreeMenuOnOutsidePress = (event: PointerEvent) => {
    this.treePressedRow = undefined;
    const menu = this.querySelector('.tree-context-menu');
    if (!this.treeMenu || (menu && event.composedPath().includes(menu))) return;
    this.treeMenu = undefined;
    this.paintAll();
  };
  private suppressTreeLongPressClick = (event: MouseEvent) => {
    if (!this.treePressedRow || !(event instanceof PointerEvent) || event.pointerType !== 'touch') return;
    this.treePressedRow = undefined;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  private openTreeMenu(event: MouseEvent | KeyboardEvent | PointerEvent) {
    const row = (event.target as HTMLElement).closest<ChisoUIRailRow>('chiso-ui-rail-row[data-path]');
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    const reference = event instanceof MouseEvent && (event.clientX || event.clientY) ? pointReference(event, row) : row;
    this.treeMenu = {row, reference};
    this.paintAll();
  }
  private startTreePress(event: PointerEvent) {
    this.treePressedRow = undefined;
    this.cancelTreePress();
    if (event.pointerType !== 'touch') return;
    const row = (event.target as HTMLElement).closest<ChisoUIRailRow>('chiso-ui-rail-row[data-path]');
    if (!row) return;
    this.treePress = {x: event.clientX, y: event.clientY, timer: window.setTimeout(() => {
      this.treePress = undefined;
      this.treePressedRow = row;
      this.treeMenu = {row, reference:pointReference(event, row)};
      this.paintAll();
    }, 550)};
  }
  private cancelTreePress() {
    if (this.treePress) window.clearTimeout(this.treePress.timer);
    this.treePress = undefined;
  }
  private async searchFolder(query: string) {
    const search = this.folderSearch;
    if (!search) return;
    search.request?.abort();
    search.query = query;
    search.results = [];
    search.error = '';
    search.pending = query.trim().length >= 2;
    this.paintAll();
    if (!search.pending) return;
    const request = new AbortController();
    search.request = request;
    try {
      const response = await fetch(`${this.endpoint('search', search.path)}&q=${encodeURIComponent(query)}`, {signal:request.signal});
      if (!response.ok) throw new Error((await response.text()).trim());
      const result = await response.json() as {results: typeof search.results};
      if (!request.signal.aborted) search.results = result.results;
    } catch (error) {
      if (!request.signal.aborted) search.error = error instanceof Error ? error.message : 'Search failed';
    } finally {
      if (!request.signal.aborted) {
        search.pending = false;
        this.paintAll();
      }
    }
  }
  private folderSearchDialog() {
    const search = this.folderSearch;
    if (!search) return nothing;
    const close = () => {
      search.request?.abort();
      this.folderSearch = undefined;
      this.paintAll();
    };
    return html`<chiso-ui-dialog open size="compact" presentation="adaptive" label="Find in Folder" @dismiss=${close}>
      <div class="page-delete-dialog">
        <h2>Find in Folder</h2>
        <chiso-ui-text-field type="search" label="File name" placeholder=${search.path} .value=${search.query}
          @input=${(event: Event) => void this.searchFolder((event.target as ChisoUITextField).liveValue)}></chiso-ui-text-field>
        <div role="status">${search.error || (search.pending ? 'Searching…' : search.query.trim().length >= 2 && !search.results.length ? 'No matching files' : '')}</div>
        ${search.results.map(result => html`<chiso-ui-rail-row label=${result.name} detail=${result.path} @click=${() => { close(); void this.revealFile(result.path); }}></chiso-ui-rail-row>`)}
      </div>
    </chiso-ui-dialog>`;
  }
  private async changeEntry() {
    const entry = this.entryMutation;
    if (!entry || entry.busy) return;
    const name = entry.name.trim();
    const parent = this.parentFolder(entry.path);
    const target = this.childPath(parent, name);
    if (!entry.deleting && (!name || name.startsWith('.') || /[/\\]/.test(name) || target === entry.path)) {
      entry.error = 'Enter a different name without slashes or a leading dot.';
      this.paintAll();
      return;
    }
    const url = this.endpoint('entry', entry.path);
    entry.busy = true;
    entry.error = '';
    this.paintAll();
    try {
      const response = await fetch(entry.deleting ? url : `${url}&to=${encodeURIComponent(target)}`, {
        method: entry.deleting ? 'DELETE' : 'PATCH',
      });
      if (!response.ok) throw new Error((await response.text()).trim());
      this.entryMutation = undefined;
      if (this.endpoint('entry', entry.path) !== url) return;
      this.fileSnapshots.clear();
      const path = this.filePathOnHost(entry.path).replace(/\/$/, '');
      const detail = {host:this.remoteHost, path};
      window.dispatchEvent(new CustomEvent('chiso-file-removed', {detail}));
      this.filesChannel?.postMessage(detail);
      await this.refreshTree();
    } catch (error) {
      entry.error = error instanceof Error ? error.message : 'File operation failed';
    } finally {
      entry.busy = false;
      this.paintAll();
    }
  }
  private entryMutationDialog() {
    const entry = this.entryMutation;
    if (!entry) return nothing;
    const title = entry.deleting ? 'Delete Permanently' : 'Rename';
    const close = () => {
      if (!entry.busy) {
        this.entryMutation = undefined;
        this.paintAll();
      }
    };
    return html`<chiso-ui-dialog open size="compact" presentation="adaptive" label=${title} @dismiss=${close}>
      <div class="page-delete-dialog markdown-create">
        <h2>${title}</h2>
        ${entry.deleting ? html`<p>Permanently delete <strong>${entry.path}</strong> and all its contents?</p>` : html`
          <chiso-ui-text-field label="Name" .value=${entry.name} ?disabled=${entry.busy}
            @input=${(event: Event) => { entry.name = (event.target as ChisoUITextField).liveValue; }}
            @keydown=${(event: KeyboardEvent) => { if (event.key === 'Enter' && !event.isComposing) void this.changeEntry(); }}></chiso-ui-text-field>`}
        ${entry.error ? html`<chiso-ui-feedback kind="error">${entry.error}</chiso-ui-feedback>` : nothing}
        <div class="page-delete-actions">
          <chiso-ui-button variant="secondary" ?disabled=${entry.busy} @click=${close}>Cancel</chiso-ui-button>
          <chiso-ui-button tone=${entry.deleting ? 'danger' : 'default'} ?disabled=${entry.busy} @click=${() => void this.changeEntry()}>${title}</chiso-ui-button>
        </div>
      </div>
    </chiso-ui-dialog>`;
  }
  private async pasteEntry(folder: string) {
    const entry = this.clipboardEntry;
    if (!entry || this.endpoint('entry', entry.path) !== entry.url) return;
    const name = entry.path.split('/').pop() || entry.path;
    const target = folder === '.' ? name : `${folder}/${name}`;
    this.clipboardEntry = undefined;
    this.paintAll();
    try {
      const response = await fetch(`${entry.url}&to=${encodeURIComponent(target)}`, {method:entry.operation === 'copy' ? 'POST' : 'PATCH'});
      if (!response.ok) throw new Error((await response.text()).trim());
      if (this.endpoint('entry', entry.path) !== entry.url) return;
      this.fileSnapshots.clear();
      await this.refreshTree();
      if (entry.operation === 'copy') this.clipboardEntry ??= entry;
      this.showFileActionNotice(entry.operation === 'copy' ? 'Entry copied' : 'Entry moved');
    } catch (error) {
      this.clipboardEntry ??= entry;
      this.showFileActionNotice(error instanceof Error ? error.message : 'Could not paste entry');
    }
  }
  private async openFolderTerminal(path: string) {
    const url = this.endpoint('terminal-directory', path);
    try {
      const response = await fetch(url, {method:'POST'});
      if (!response.ok) throw new Error((await response.text()).trim());
      const {directory} = await response.json() as {directory: string};
      if (this.endpoint('terminal-directory', path) !== url || !this.isConnected) return;
      this.dispatchEvent(new CustomEvent('sdk-file-terminal', {bubbles:true, composed:true, detail:{directory}}));
    } catch (error) {
      this.showFileActionNotice(error instanceof Error ? error.message : 'Could not open terminal');
    }
  }
  private treeContextMenu() {
    const menu = this.treeMenu;
    const path = menu?.row.dataset.path;
    if (!menu || !path) return nothing;
    const directory = menu.row.directory;
    const name = path.split('/').pop() || path;
    const close = (restoreFocus: boolean) => {
      this.treeMenu = undefined;
      this.paintAll();
      if (restoreFocus) queueMicrotask(() => menu.row.focus());
    };
    const copy = async (value: string) => {
      try { await navigator.clipboard.writeText(value); }
      catch { this.showFileActionNotice('Could not copy path'); }
    };
    const absolute = this.filePathOnHost(path);
    const download = this.endpoint('raw', path) + (directory ? '&archive=zip' : '');
    const image = /\.(avif|gif|jpe?g|png|webp)$/i.test(name);
    return html`<chiso-ui-menu class="tree-context-menu" label=${directory ? 'Folder actions' : 'File actions'}
      .reference=${menu.reference} placement="bottom-start"
      @menu-dismiss=${(event: CustomEvent<{restoreFocus: boolean}>) => close(event.detail.restoreFocus)}>
      ${this.fileEditingEnabled && directory ? html`
        <chiso-ui-menu-item @click=${() => { close(true); this.newEntry = {folder:path, kind:'file', name:'', error:'', saving:false}; this.paintAll(); }}>New File</chiso-ui-menu-item>
        <chiso-ui-menu-item @click=${() => { close(true); this.newEntry = {folder:path, kind:'folder', name:'', error:'', saving:false}; this.paintAll(); }}>New Folder</chiso-ui-menu-item>
        <div role="separator"></div>` : nothing}
      ${this.fileEditingEnabled ? html`<chiso-ui-menu-item @click=${() => {
        close(false);
        void this.openFolderTerminal(directory ? path : path.split('/').slice(0, -1).join('/') || '.');
      }}>Open in Integrated Terminal</chiso-ui-menu-item>` : nothing}
      <chiso-ui-menu-item @click=${() => {
        close(true);
        void copy(new URL(download, location.origin).href);
      }}>Share</chiso-ui-menu-item>
      ${directory && absolute && !this.remoteHost ? html`<chiso-ui-menu-item @click=${() => {
        close(false);
        this.dispatchEvent(new CustomEvent('memory-add-folder', {bubbles:true, composed:true, detail:{path:absolute}}));
      }}>Add to Memory</chiso-ui-menu-item>` : nothing}
      ${directory && this.sessionId && !this.projectMode && !this.terminalMode ? html`<chiso-ui-menu-item @click=${() => {
        close(false);
        this.dispatchEvent(new CustomEvent('sdk-file-reference', {bubbles:true, composed:true, detail:{path}}));
      }}>Add Folder to Chat</chiso-ui-menu-item>` : nothing}
      ${directory ? html`<chiso-ui-menu-item @click=${() => {
        close(true);
        this.folderSearch = {path, query:'', results:[], pending:false, error:''};
        this.paintAll();
      }}>Find in Folder</chiso-ui-menu-item>` : nothing}
      ${!directory && image ? html`<chiso-ui-menu-item @click=${() => { close(false); void this.openFile(path); }}>Open in Images Preview</chiso-ui-menu-item>` : nothing}
      ${this.fileEditingEnabled && path !== '.' && path !== '/' ? html`<chiso-ui-menu-item @click=${() => {
        this.clipboardEntry = {path, url:this.endpoint('entry', path), operation:'move'};
        close(true);
      }}>Cut</chiso-ui-menu-item>` : nothing}
      ${this.fileEditingEnabled && path !== '.' && path !== '/' ? html`<chiso-ui-menu-item @click=${() => {
        this.clipboardEntry = {path, url:this.endpoint('entry', path), operation:'copy'};
        close(true);
      }}>Copy</chiso-ui-menu-item>` : nothing}
      ${this.fileEditingEnabled && directory && this.clipboardEntry && this.endpoint('entry', this.clipboardEntry.path) === this.clipboardEntry.url &&
        path !== this.clipboardEntry.path && !path.startsWith(`${this.clipboardEntry.path}/`) ? html`
        <chiso-ui-menu-item @click=${() => { close(true); void this.pasteEntry(path); }}>Paste</chiso-ui-menu-item>` : nothing}
      <chiso-ui-menu-item href=${download} download=${directory ? `${name === '.' ? 'files' : name}.zip` : name} @click=${() => close(true)}>Download</chiso-ui-menu-item>
      ${absolute ? html`<chiso-ui-menu-item @click=${() => { close(true); void copy(absolute); }}>Copy Path</chiso-ui-menu-item>` : nothing}
      <chiso-ui-menu-item @click=${() => { close(true); void copy(path); }}>Copy Relative Path</chiso-ui-menu-item>
      ${this.fileEditingEnabled && path !== '.' && path !== '/' ? html`
        <div role="separator"></div>
        <chiso-ui-menu-item @click=${() => { close(true); this.entryMutation = {path, name, deleting:false, busy:false, error:''}; this.paintAll(); }}>Rename</chiso-ui-menu-item>
        <chiso-ui-menu-item @click=${() => { close(true); this.entryMutation = {path, name, deleting:true, busy:false, error:''}; this.paintAll(); }}>Delete Permanently</chiso-ui-menu-item>
      ` : nothing}
    </chiso-ui-menu>`;
  }
  private onTreeKey(event: KeyboardEvent) {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      this.openTreeMenu(event);
      return;
    }
    if (!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)) return;
    const target = (event.target as HTMLElement).closest<ChisoUIRailRow>('chiso-ui-rail-row[tree]');
    if (!target) return;
    const items = [...this.querySelectorAll<ChisoUIRailRow>('.file-list chiso-ui-rail-row[tree]')];
    const index = items.indexOf(target);
    if (index < 0) return;
    event.preventDefault();
    if (event.key === 'ArrowDown') items[Math.min(items.length - 1, index + 1)]?.focus();
    else if (event.key === 'ArrowUp') items[Math.max(0, index - 1)]?.focus();
    else if (event.key === 'ArrowRight' && target.directory && !target.expanded) void this.toggleDirectory(target.dataset.path || '');
    else if (event.key === 'ArrowLeft') {
      if (target.directory && target.expanded) void this.toggleDirectory(target.dataset.path || '');
      else {
        const parent = target.dataset.path?.split('/').slice(0, -1).join('/');
        items.find(item => item.dataset.path === (parent || '.'))?.focus();
      }
    }
  }
  private setFileMode(mode: 'preview' | 'source') {
    this.fileMode = mode;
    this.fileModes.set(this.selected, mode);
    this.paintAll();
  }
  private toggleFileMode() {
    this.setFileMode(this.fileMode === 'preview' ? 'source' : 'preview');
  }
  private filePathOnHost(path = this.selected, projectPath = this.projectPath): string {
    if (path.startsWith('/')) return path;
    if (!projectPath.startsWith('/') || !path || path.split('/').includes('..')) return '';
    return `${projectPath.replace(/\/+$/, '')}/${path === '.' ? '' : path}`;
  }
  private vsCodeURL(): string {
    if (this.fileContext.remoteHost || !['localhost','127.0.0.1','[::1]'].includes(window.location.hostname)) return '';
    const path = this.filePathOnHost();
    return path ? `vscode://file${path.split('/').map(encodeURIComponent).join('/')}` : '';
  }
  private showFileActionNotice(message: string) {
    this.fileActionNotice = message;
    if (this.fileActionTimer) window.clearTimeout(this.fileActionTimer);
    this.fileActionTimer = window.setTimeout(() => { this.fileActionNotice = ''; this.paintAll(); }, 2400);
    this.paintAll();
  }
  private async copyFilePath() {
    const path = this.filePathOnHost();
    if (!path) return;
    try { await navigator.clipboard.writeText(path); this.showFileActionNotice('File path copied'); }
    catch { this.showFileActionNotice('Could not copy file path'); }
  }
  private openFileInBrowser() {
    const file = this.artifact;
    if (!file) return;
    if (file.kind === 'image') { window.open(this.endpoint('raw', this.selected), '_blank', 'noopener'); return; }
    if (file.kind === 'download' && !file.name.toLowerCase().endsWith('.pdf')) return;
    const bytes = this.pdfBytes;
    const text = file.name.toLowerCase().endsWith('.pdf') ? null : /\.(html?|svg)$/i.test(file.name) ? this.localSource || file.text : file.text;
    if (!bytes && (file.tooLarge || file.binary || text === null)) return;
    // Keep source text inert in a new tab; rich HTML/SVG rendering stays in the sandboxed preview.
    const blob = bytes ? new Blob([bytes], { type:'application/pdf' }) : new Blob([text || ''], { type:'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener');
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  private fileHeader(projectName: string, segments: string[], file: Artifact | undefined, hasAlternateView: boolean): TemplateResult {
    const canOpenInBrowser = !!file && (file.kind === 'image' || !!this.pdfBytes || (!file.tooLarge && !file.binary && (file.kind === 'markdown' || file.kind === 'text')));
    const vsCodeURL = this.vsCodeURL();
    const pathItems = this.selected.startsWith('/')
      ? [{ id:this.selected, label:this.selected }]
      : [{ id:'.', label:projectName, actionLabel:'Show project files' },
      ...segments.map((part,index) => ({id:segments.slice(0,index+1).join('/'),label:part,actionLabel:index < segments.length-1 ? `Show ${part} in file browser` : undefined})),
    ];
    const showMenu = this.fileMenuOpen && (this.terminalMode || !this.compactFiles);
    return html`<div class="viewer-header">
      ${this.terminalMode ? html`<chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Back to files" tooltip="Back to files" @click=${() => this.backToTerminalFiles()}>${icon(ArrowLeft,{size:15})}</chiso-ui-button>` : nothing}
      ${this.selected ? html`<chiso-ui-breadcrumb label="Open file path" .items=${pathItems} @breadcrumb-navigate=${(event:CustomEvent<{id:string}>) => void this.navigateFileBreadcrumb(event.detail.id)}></chiso-ui-breadcrumb>` : nothing}
      <div class="file-header-actions">
        ${this.terminalMode && this.selected && this.fileUploadEnabled ? html`<chiso-ui-button icon-only size="small" variant="quiet" accessible-label="Upload files" tooltip=${`Upload files to ${this.uploadDestination().path}`} ?disabled=${this.uploadingFiles} @click=${() => this.chooseUpload()}>${icon(Upload,{size:15})}</chiso-ui-button>` : nothing}
        ${file && !this.terminalMode ? html`<chiso-ui-button class="file-ask-button" icon-only size="small" variant="quiet" tone="muted" accessible-label="Ask about file" tooltip="Ask about file" @click=${() => this.askAboutFile()}>${icon(MessageCircleQuestionMark,{size:15})}</chiso-ui-button>` : nothing}
        ${hasAlternateView && !(this.fileEditingEnabled && file?.revision) ? html`<chiso-ui-button class="file-action-button" size="small" variant="secondary" accessible-label=${this.fileMode === 'preview' ? 'View source' : 'View preview'} @click=${() => this.toggleFileMode()}>${icon(Code2,{size:14})}<span>${this.fileMode === 'preview' ? 'View source' : 'View preview'}</span></chiso-ui-button>` : nothing}
        ${!this.terminalMode ? html`<chiso-ui-button icon-only size="small" variant="quiet" tone="muted" toggle .pressed=${this.filesRailOpen} accessible-label=${this.filesRailOpen ? 'Hide file browser' : 'Show file browser'} tooltip=${this.filesRailOpen ? 'Hide file browser' : 'Show file browser'} @click=${() => { this.filesRailOpen = !this.filesRailOpen; this.fileMenuOpen = false; this.paintAll(); }}>${icon(Folder,{size:15})}</chiso-ui-button>` : nothing}
        ${file ? html`<div class="file-open-wrap">
          <chiso-ui-button class="file-open-button" size="small" variant="secondary" accessible-label="Open file options" tooltip="Open file options" haspopup="menu" .expanded=${this.fileMenuOpen} @click=${() => { this.fileMenuOpen = !this.fileMenuOpen; this.paintAll(); }}>${icon(ExternalLink,{size:14})}<span>Open</span>${icon(ChevronDown,{size:13})}</chiso-ui-button>
          ${popupPresence(showMenu ? html`<chiso-ui-menu class="file-open-menu" label="Open file" @menu-dismiss=${(event:CustomEvent<{restoreFocus:boolean}>) => { this.fileMenuOpen = false; this.paintAll(); if (event.detail.restoreFocus) queueMicrotask(() => this.querySelector<ChisoUIButton>('.file-open-button')?.focus()); }}>
            ${canOpenInBrowser ? html`<chiso-ui-menu-item @click=${() => { this.fileMenuOpen = false; this.openFileInBrowser(); }}>${icon(ExternalLink,{size:14})}Open in browser tab</chiso-ui-menu-item>` : nothing}
            ${vsCodeURL ? html`<chiso-ui-menu-item href=${vsCodeURL} @click=${() => { this.fileMenuOpen = false; }}>${icon(Code2,{size:14})}Open with VS Code</chiso-ui-menu-item>` : nothing}
            <div role="separator"></div>
            <chiso-ui-menu-item @click=${() => { this.fileMenuOpen = false; void this.copyFilePath(); }}>${icon(Copy,{size:14})}Copy file path</chiso-ui-menu-item>
            <chiso-ui-menu-item href=${this.endpoint('raw', this.selected)} download=${file.name} @click=${() => { this.fileMenuOpen = false; }}>${icon(Download,{size:14})}Download file</chiso-ui-menu-item>
            <div role="separator"></div>
            <chiso-ui-menu-item @click=${() => { this.fileMenuOpen = false; void this.openFile(this.selected, true); }}>${icon(RefreshCw,{size:14})}Refresh file</chiso-ui-menu-item>
            ${!this.terminalMode ? html`<chiso-ui-menu-item @click=${() => { this.fileMenuOpen = false; this.dispatchEvent(new CustomEvent('sdk-file-focus',{bubbles:true,composed:true})); }}>${icon(this.focused ? Minimize2 : Maximize2,{size:14})}${this.focused ? 'Show chat beside files' : 'Focus file viewer'}</chiso-ui-menu-item>` : nothing}
            <chiso-ui-menu-item @click=${() => { this.fileMenuOpen = false; if (this.terminalMode) this.backToTerminalFiles(); else this.closeTab(this.currentTab.id); }}>${icon(X,{size:14})}Close file</chiso-ui-menu-item>
          </chiso-ui-menu>` : nothing)}
        </div>` : nothing}
      </div>
    </div>`;
  }
  private mobileFileActions(file: Artifact, hasAlternateView: boolean): TemplateResult {
    const canOpenInBrowser = file.kind === 'image' || !!this.pdfBytes || (!file.tooLarge && !file.binary && (file.kind === 'markdown' || file.kind === 'text'));
    const vsCodeURL = this.vsCodeURL();
    const close = (restoreFocus = false) => {
      this.fileMenuOpen = false;
      this.paintAll();
      if (restoreFocus) void this.updateComplete.then(() => this.querySelector<ChisoUIButton>('.mobile-files-heading chiso-ui-button[accessible-label="File actions"]')?.focus());
    };
    return html`<chiso-ui-dialog class="mobile-file-actions-dialog" open size="compact" presentation="adaptive" label="File actions" @dismiss=${() => close(true)}>
      <div class="mobile-file-actions"><strong>File actions</strong><span>${this.selected}</span>
        <chiso-ui-button full-width align="start" variant="quiet" size="large" @click=${() => { close(); this.askAboutFile(); }}>${icon(MessageCircleQuestionMark,{size:18})}Ask about file</chiso-ui-button>
        ${hasAlternateView ? html`<chiso-ui-button full-width align="start" variant="quiet" size="large" @click=${() => { close(); this.toggleFileMode(); }}>${icon(Code2,{size:18})}${this.fileMode === 'preview' ? 'View source' : 'View preview'}</chiso-ui-button>` : nothing}
        ${canOpenInBrowser ? html`<chiso-ui-button full-width align="start" variant="quiet" size="large" @click=${() => { close(); this.openFileInBrowser(); }}>${icon(ExternalLink,{size:18})}Open in browser tab</chiso-ui-button>` : nothing}
        ${vsCodeURL ? html`<chiso-ui-button full-width align="start" variant="quiet" size="large" href=${vsCodeURL} @click=${() => close()}>${icon(Code2,{size:18})}Open with VS Code</chiso-ui-button>` : nothing}
        <chiso-ui-button full-width align="start" variant="quiet" size="large" @click=${() => { close(); void this.copyFilePath(); }}>${icon(Copy,{size:18})}Copy file path</chiso-ui-button>
        <chiso-ui-button full-width align="start" variant="quiet" size="large" href=${this.endpoint('raw', this.selected)} download=${file.name} @click=${() => close()}>${icon(Download,{size:18})}Download file</chiso-ui-button>
        <chiso-ui-button full-width align="start" variant="quiet" size="large" @click=${() => { close(); void this.openFile(this.selected, true); }}>${icon(RefreshCw,{size:18})}Refresh file</chiso-ui-button>
      </div>
    </chiso-ui-dialog>`;
  }
  private filesView() {
    if (!this.terminalMode && this.compactFiles === undefined) return html``;
    const file = this.artifact;
    const mobile = !this.terminalMode && !!this.compactFiles;
    const hasAlternateView = !!file && !file.binary && !file.tooLarge && (file.kind === 'markdown' || /\.(csv|tsv|html?|svg)$/i.test(file.name));
    const projectName = (this.projectPath || this.listing?.root || 'Project').split('/').filter(Boolean).pop() || 'Project';
    const segments = this.selected.split('/').filter(Boolean);
    const tree = this.treeRows(this.explorerRoot, 1);
    return html`<section @dragenter=${(event:DragEvent) => this.onFileDrag(event, true)} @dragover=${(event:DragEvent) => this.onFileDrag(event)} @dragleave=${(event:DragEvent) => this.onFileDragLeave(event)} @drop=${(event:DragEvent) => this.onFileDrop(event)} class="files-panel split-panel ${this.filesRailOpen ? '' : 'rail-closed'} ${this.terminalMode && this.selected ? 'terminal-preview' : ''} ${mobile ? 'mobile-files' : ''} ${mobile && this.selected ? 'mobile-preview' : ''}" style=${`--rail-width:${this.railWidths.files}px`} @click=${(event: MouseEvent) => { if (this.fileMenuOpen && !mobile && !(event.target as HTMLElement).closest(".file-open-wrap")) { this.fileMenuOpen = false; this.paintAll(); } }} @keydown=${(event: KeyboardEvent) => {
      if (event.key === 'Escape' && !mobile && this.fileMenuOpen) { this.fileMenuOpen = false; this.paintAll(); queueMicrotask(() => this.querySelector<ChisoUIButton>('.file-open-button')?.focus()); }
      if (event.key === 'Escape' && mobile && this.selected && !this.fileMenuOpen) { event.preventDefault(); this.backToMobileFiles(); }
    }}>
      ${!this.terminalMode && !mobile && (this.selected || !this.filesRailOpen) ? this.fileHeader(projectName, segments, file, hasAlternateView) : nothing}
      <div class="viewer">
        ${this.terminalMode ? this.fileHeader(projectName, segments, file, hasAlternateView) : nothing}
        ${this.selected ? this.fileEditingToolbar() : nothing}
        <div class="viewer-body">${this.selected ? this.fileBody() : html`<chiso-ui-empty-state heading="Explore this project"><span slot="icon">${icon(FolderOpen,{size:24})}</span>Choose a file from the explorer or search by name across the project.<chiso-ui-button slot="action" variant="secondary" @click=${() => this.showQuickOpen()}>${icon(Search,{size:15})} Quick Open <kbd>Ctrl P</kbd></chiso-ui-button></chiso-ui-empty-state>`}</div>
        ${file ? html`<div class="file-status"><span>${fileLanguage(file.name)}</span>${!file.binary && !file.tooLarge && file.text ? html`<span>${file.text.split('\n').length} lines</span>` : nothing}<span class="status-spacer"></span><span class="file-action-notice" role="status">${this.fileActionNotice}</span><span>${readableSize(file.size)}</span><span>${this.fileEditingEnabled && file.revision ? 'Editable' : 'Read only'}</span></div>` : nothing}
      </div>
      ${this.filesRailOpen && !mobile ? html`<chiso-ui-pane-divider class="vertical-resizer" role="separator" aria-label="Resize file explorer" aria-orientation="vertical" tabindex="0" @pointerdown=${(event: PointerEvent) => this.startRailResize(event,'files')} @pointermove=${(event: PointerEvent) => this.moveRailResize(event)} @pointerup=${(event: PointerEvent) => this.endRailResize(event)} @lostpointercapture=${(event: PointerEvent) => this.endRailResize(event)} @keydown=${(event: KeyboardEvent) => this.keyRailResize(event,'files')}></chiso-ui-pane-divider>` : nothing}
      ${this.filesRailOpen || mobile ? html`<div class="browser">
        <div class="browser-heading"><div class="explorer-actions">
          <chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Up to parent folder" tooltip="Up to parent folder" ?disabled=${(this.listing?.path || this.explorerRoot) === '/'} @click=${() => void this.loadDirectory(this.parentFolder(this.listing?.path || this.explorerRoot), true, true)}>${icon(ArrowUp,{size:15})}</chiso-ui-button>
          <chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Project folder" tooltip="Project folder" @click=${() => void this.loadDirectory('.', true, true)}>${icon(Folder,{size:15})}</chiso-ui-button>
          ${this.fileEditingEnabled ? html`<chiso-ui-button icon-only size="small" variant="quiet" accessible-label="New file" tooltip="New file" @click=${() => { this.newEntry = {folder:this.listing?.path || this.explorerRoot, kind:'file', name:'', error:'', saving:false}; this.paintAll(); }}>${icon(FilePlus,{size:15})}</chiso-ui-button><chiso-ui-button icon-only size="small" variant="quiet" accessible-label="New folder" tooltip="New folder" @click=${() => { this.newEntry = {folder:this.listing?.path || this.explorerRoot, kind:'folder', name:'', error:'', saving:false}; this.paintAll(); }}>${icon(FolderPlus,{size:15})}</chiso-ui-button>` : nothing}
          ${this.fileUploadEnabled && !mobile ? html`<chiso-ui-button icon-only size="small" variant="quiet" accessible-label="Upload files" tooltip=${`Upload files to ${this.uploadDestination().path}`} ?disabled=${this.uploadingFiles} @click=${() => this.chooseUpload()}>${icon(Upload,{size:15})}</chiso-ui-button>` : nothing}
          <chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Quick open file" tooltip="Quick Open · Ctrl+P" @click=${() => this.showQuickOpen()}>${icon(Search,{size:15})}</chiso-ui-button>
          <chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Refresh file tree" tooltip="Refresh file tree" @click=${() => void this.refreshTree()}>${icon(RefreshCw,{size:15})}</chiso-ui-button>
          <chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Collapse folders" tooltip="Collapse folders" @click=${() => { this.expandedDirs = new Set([this.explorerRoot]); this.paintAll(); }}>${icon(ChevronsDownUp,{size:15})}</chiso-ui-button>
        </div></div>
        <chiso-ui-text-field class="folder-location" size="small" aria-label="Folder location" .value=${this.listing?.path || (this.explorerRoot === '.' ? this.projectPath : this.explorerRoot)} @keydown=${(event:KeyboardEvent) => { if (event.key === 'Enter' && !event.isComposing) void this.loadDirectory((event.target as ChisoUITextField).liveValue, true, true); }}></chiso-ui-text-field>
        <div class="browser-tools"><chiso-ui-text-field size="small" type="search" aria-label="Filter visible files" placeholder="Filter files…" .value=${this.fileQuery} @input=${(event: InputEvent) => { this.fileQuery = (event.target as ChisoUITextField).value; this.paintAll(); }}></chiso-ui-text-field><chiso-ui-select size="small" aria-label="Sort files" .value=${this.fileSort} .options=${[{value:'name',label:'Name'},{value:'recent',label:'Recent'},{value:'size',label:'Size'}]} @change=${(event: Event) => { this.fileSort = (event.target as ChisoUISelect).value as typeof this.fileSort; this.paintAll(); }}></chiso-ui-select></div>
        ${this.touched.length ? html`<div class="touched-files"><h3>Changed files <span>${this.touched.length}</span></h3>${this.touched.map(path => html`<chiso-ui-rail-row reserve-chevron label=${path} tooltip=${path} @click=${() => void this.revealFile(path)}><span slot="icon">${icon(fileGlyph(path),{size:14})}</span></chiso-ui-rail-row>`)}</div>` : nothing}
        <div class="file-list" role="tree" aria-label=${this.terminalMode ? 'Home files' : 'Project files'} @keydown=${(event: KeyboardEvent) => this.onTreeKey(event)}
          @contextmenu=${(event: MouseEvent) => this.openTreeMenu(event)}
          @pointerdown=${(event: PointerEvent) => this.startTreePress(event)}
          @pointermove=${(event: PointerEvent) => { const press = this.treePress; if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) this.cancelTreePress(); }}
          @pointerup=${() => this.cancelTreePress()} @pointercancel=${() => this.cancelTreePress()}>
          <chiso-ui-rail-row class="project-heading" variant="root" tree directory ?selected=${this.uploadFolder?.scope === this.uploadScope() && this.uploadFolder.path === this.explorerRoot} .expanded=${this.expandedDirs.has(this.explorerRoot)} .level=${1} label=${this.explorerRoot === '/' ? '/' : this.explorerRoot.split('/').pop() || 'Files'} tooltip=${this.explorerRoot} data-path=${this.explorerRoot} @click=${() => { this.uploadSelection++; this.uploadFolder = {path:this.explorerRoot, scope:this.uploadScope()}; if (this.expandedDirs.has(this.explorerRoot)) this.expandedDirs.delete(this.explorerRoot); else this.expandedDirs.add(this.explorerRoot); this.paintAll(); }}><span slot="chevron">${icon(this.expandedDirs.has(this.explorerRoot) ? ChevronDown : ChevronRight,{size:13})}</span><span slot="icon">${icon(Folder,{size:16})}</span></chiso-ui-rail-row>
          ${this.expandedDirs.has(this.explorerRoot) ? tree : nothing}${this.error ? html`<chiso-ui-feedback class="rail-feedback" kind="error" density="compact">${this.error}<chiso-ui-button slot="action" size="small" variant="secondary" @click=${() => void this.refreshTree()}>Retry</chiso-ui-button></chiso-ui-feedback>` : nothing}${this.listing && !tree.length ? html`<chiso-ui-feedback class="rail-feedback" kind="empty" density="compact">${this.fileQuery ? 'No files match this filter.' : 'This folder is empty.'}</chiso-ui-feedback>` : nothing}${[...this.directoryCache.values()].some(item => item.truncated) ? html`<chiso-ui-feedback class="rail-feedback" kind="warning" density="compact">Some folders show only their first 500 entries.</chiso-ui-feedback>` : nothing}</div>
      </div>` : nothing}
      ${this.uploadFeedback()}
      ${mobile ? html`<div class="mobile-files-footer">
        ${this.fileUploadEnabled ? html`<chiso-ui-button variant="secondary" size="small" accessible-label="Upload files" ?disabled=${this.uploadingFiles} @click=${() => this.chooseUpload()}>${icon(Upload,{size:16})}Upload</chiso-ui-button>` : nothing}
        ${this.selected ? html`<chiso-ui-button variant="secondary" size="small" @click=${() => this.backToMobileFiles()}>${icon(Folder,{size:16})}Browse files</chiso-ui-button>` : nothing}
        <chiso-ui-button variant="secondary" size="small" accessible-label="Quick open file" @click=${() => this.showQuickOpen()}>${icon(Search,{size:16})}Quick Open</chiso-ui-button>
      </div>` : nothing}
      ${this.uploadDragDepth && this.fileUploadEnabled ? html`<div class="file-drop-target" aria-hidden="true">${icon(Upload,{size:28})}<strong>Drop files to upload</strong><span>${this.uploadDestination().path}</span></div>` : nothing}
      ${popupPresence(this.treeContextMenu())}
      ${popupPresence(this.entryCreateDialog())}
      ${popupPresence(this.entryMutationDialog())}
      ${popupPresence(this.folderSearchDialog())}
      ${popupPresence(mobile && this.fileMenuOpen && file ? this.mobileFileActions(file, hasAlternateView) : nothing)}
    </section>`;
  }
  private changeStatusLabel(status: string): string {
    const code = status.trim();
    if (code === '??') return 'Untracked';
    if (code === 'AA' || code === 'DD' || code.includes('U')) return 'Conflict';
    if (code.includes('D')) return 'Deleted';
    if (code.includes('R')) return 'Renamed';
    if (code.includes('C')) return 'Copied';
    if (code.includes('A')) return 'Added';
    if (code.includes('M')) return 'Modified';
    return code || 'Modified';
  }
  private changesView(): TemplateResult {
    const changes = this.changes;
    const detail = this.changeDetail;
    const compact = this.compactChanges;
    if (compact === undefined) return html``;
    return html`<section class="changes-panel split-panel ${compact ? 'compact-changes' : ''} ${compact && this.compactChangeOpen && this.selectedChange ? 'compact-diff' : ''}" style=${`--rail-width:${this.railWidths.changes}px`} @keydown=${(event:KeyboardEvent) => { if (event.key === 'Escape' && compact && this.compactChangeOpen) { event.preventDefault(); this.backToChangesList(); } }}><div class="changes-list" ${inertWhen(compact && this.compactChangeOpen)}><header><div><strong>CHANGES</strong><span>${changes?.changes.length ?? 0}</span></div><chiso-ui-button variant="quiet" size="small" icon-only accessible-label="Refresh changes" tooltip="Refresh changes" @click=${() => void this.loadChanges()}>${icon(RefreshCw,{size:15})}</chiso-ui-button></header>
      ${this.changesError ? html`<chiso-ui-feedback class="rail-feedback" kind="error" density="compact">${this.changesError}<chiso-ui-button slot="action" size="small" variant="secondary" @click=${() => void this.loadChanges()}>Retry</chiso-ui-button></chiso-ui-feedback>` : !changes ? html`<chiso-ui-feedback class="rail-feedback" kind="loading" density="compact">Loading Git changes…</chiso-ui-feedback>` : changes.repos.length ? changes.repos.map(repo => html`<div class="change-repo"><div class="change-repo-title"><strong>${repo.name}</strong><span>${repo.branch || 'detached HEAD'}</span></div>${changes.changes.filter(change => change.repo === repo.root).length ? changes.changes.filter(change => change.repo === repo.root).map(change => html`<chiso-ui-rail-row label=${change.path} detail=${change.status.trim() || 'M'} detail-tone="accent" tooltip=${change.path} data-repo=${change.repo} data-path=${change.path} ?selected=${this.selectedChange?.repo === change.repo && this.selectedChange?.path === change.path} @click=${() => void this.openChange(change)}><span slot="icon">${icon(fileGlyph(change.path),{size:15})}</span></chiso-ui-rail-row>`) : html`<chiso-ui-feedback class="rail-feedback" kind="empty" density="compact">No changes</chiso-ui-feedback>`}</div>`) : html`<chiso-ui-feedback class="rail-feedback" kind="empty" density="compact">No Git repository in this chat’s project folders.</chiso-ui-feedback>`}
      ${changes?.truncated ? html`<chiso-ui-feedback class="rail-feedback" kind="warning" density="compact">Showing the first changes. Refresh after narrowing the project.</chiso-ui-feedback>` : nothing}
    </div><chiso-ui-pane-divider class="vertical-resizer" role="separator" aria-label="Resize changes list" aria-orientation="vertical" tabindex="0" @pointerdown=${(event: PointerEvent) => this.startRailResize(event,'changes')} @pointermove=${(event: PointerEvent) => this.moveRailResize(event)} @pointerup=${(event: PointerEvent) => this.endRailResize(event)} @lostpointercapture=${(event: PointerEvent) => this.endRailResize(event)} @keydown=${(event: KeyboardEvent) => this.keyRailResize(event,'changes')}></chiso-ui-pane-divider><div class="change-viewer" ${inertWhen(compact && !this.compactChangeOpen)}><header class="desktop-change-header"><span>${this.selectedChange?.path || 'Select a changed file'}</span>${this.selectedChange ? html`<small>${this.selectedChange.status.trim() || 'Modified'}</small>` : nothing}</header>${compact && this.selectedChange ? html`<header class="compact-change-header"><chiso-ui-button class="compact-change-back" icon-only size="large" variant="quiet" accessible-label="Back to changes" tooltip="Back to changes" @click=${() => this.backToChangesList()}>${icon(ArrowLeft,{size:20})}</chiso-ui-button><div class="compact-change-path"><strong title=${this.selectedChange.path}>${this.selectedChange.path}</strong><small>${this.changeStatusLabel(this.selectedChange.status)} · Read only</small></div></header>` : nothing}${!this.selectedChange ? html`<chiso-ui-empty-state heading="Review project changes"><span slot="icon">${icon(GitCompare,{size:24})}</span>Select a file to compare it with HEAD.</chiso-ui-empty-state>` : this.changeError ? html`<chiso-ui-feedback class="change-feedback" kind="error" align="center">${this.changeError}<chiso-ui-button slot="action" variant="secondary" size="small" @click=${() => this.retryChange()}>Retry</chiso-ui-button></chiso-ui-feedback>` : !detail ? html`<chiso-ui-feedback class="change-feedback" kind="loading" align="center">Loading diff…</chiso-ui-feedback>` : detail.tooLarge ? html`<chiso-ui-feedback class="change-feedback" kind="warning" align="center">This file is too large for the diff viewer.</chiso-ui-feedback>` : detail.binary ? html`<chiso-ui-feedback class="change-feedback" kind="info" align="center">Binary changes cannot be shown as text.</chiso-ui-feedback>` : html`<chiso-monaco-diff .repo=${detail.repo} .path=${detail.path} .originalText=${detail.before} .modifiedText=${detail.after}></chiso-monaco-diff>`}</div></section>`;
  }
  private async loadPages() {
    const request = ++this.pagesLoadRequest;
    this.pagesError = '';
    try {
      await import('./chiso-blocknote-page.js');
      const response = await fetch(this.endpoint('pages'));
      if (!response.ok) throw new Error(`Notes unavailable (${response.status})`);
      const doc = await response.json() as { pages: NotePage[]; version?: number };
      if (request !== this.pagesLoadRequest || this.pageSaving || (doc.version || 0) < this.pagesVersion) return;
      this.pages = doc.pages || [];
      this.pagesVersion = doc.version || 0;
      this.pagesConflict = !!this.conflictDraft;
      if (!this.pages.some(page => page.id === this.pageId)) this.pageId = '';
    } catch (error) { this.pagesError = error instanceof Error ? error.message : String(error); }
    this.paintAll();
  }
  private async refreshPages() {
    try {
      const response = await fetch(this.endpoint('pages'));
      if (!response.ok) return;
      const doc = await response.json() as { pages: NotePage[]; version?: number };
      if ((doc.version || 0) <= this.pagesVersion || this.pageSaving) return;
      this.pages = doc.pages || [];
      this.pagesVersion = doc.version || 0;
      this.pagesRenderEpoch++;
      if (!this.pages.some(page => page.id === this.pageId)) this.pageId = '';
      this.paintAll();
    } catch { /* refresh on next poll */ }
  }
  private schedulePageSave() {
    if (this.pageSaveTimer) window.clearTimeout(this.pageSaveTimer);
    this.pageSaving = true;
    this.pageSaveTimer = window.setTimeout(() => { this.pageSaveTimer = undefined; void this.savePages(); }, 500);
  }
  private savePages() {
    this.pageSaveQueue = this.pageSaveQueue.catch(() => {}).then(async () => {
      const snapshot = JSON.stringify({ version:this.pagesVersion, pages:this.pages || [] });
      const response = await fetch(this.endpoint('pages'), { method:'PUT', headers:{'Content-Type':'application/json'}, body:snapshot });
      if (!response.ok) {
        this.pagesConflict = true;
        const page = this.pages?.find(item => item.id === this.pageId);
        if (page) {
          this.conflictDraft = {page:structuredClone(page), capturedAt:new Date().toISOString(), reason:response.status === 409 ? 'conflict' : 'save-error'};
          try { localStorage.setItem(this.conflictKey(), JSON.stringify(this.conflictDraft)); } catch { /* draft stays in memory */ }
        }
        throw new Error(response.status === 409 ? 'This note changed elsewhere. Recover your edit as a separate note or discard it.' : `Could not save notes (${response.status})`);
      }
      const result = await response.json() as { version?: number };
      this.pagesVersion = result.version || 0;
      this.pagesError = '';
      this.pageSaving = false;
      this.conflictDraft = undefined;
      this.pagesConflict = false;
      try { localStorage.removeItem(this.conflictKey()); } catch { /* private browsing */ }
      this.paintAll();
    }).catch(error => {
      if (!this.conflictDraft) {
        const page = this.pages?.find(item => item.id === this.pageId);
        if (page) {
          this.conflictDraft = {page:structuredClone(page), capturedAt:new Date().toISOString(), reason:'save-error'};
          try { localStorage.setItem(this.conflictKey(), JSON.stringify(this.conflictDraft)); } catch { /* draft stays in memory */ }
        }
      }
      this.pagesConflict = !!this.conflictDraft;
      this.pagesError = String(error); this.pageSaving = false; this.paintAll();
    });
    return this.pageSaveQueue;
  }
  private async recoverNoteDraft() {
    const draft = this.conflictDraft;
    if (!draft) return;
    try {
      const latestResponse = await fetch(this.endpoint('pages'));
      if (!latestResponse.ok) throw new Error(`Could not load latest notes (${latestResponse.status})`);
      const latest = await latestResponse.json() as { version:number; pages:NotePage[] };
      const id = crypto.randomUUID();
      const copy: NotePage = {...structuredClone(draft.page), id, parentId:undefined, title:`${draft.page.title || 'Untitled'} (recovered)`};
      const response = await fetch(this.endpoint('pages'), {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({version:latest.version, pages:[...latest.pages, copy]})});
      if (!response.ok) throw new Error(response.status === 409 ? 'Notes changed again. Retry recovery.' : `Could not recover note (${response.status})`);
      const saved = await response.json() as { version:number; pages:NotePage[] };
      this.pages = saved.pages;
      this.pagesVersion = saved.version;
      this.pagesConflict = false;
      this.conflictDraft = undefined;
      this.pagesError = '';
      this.pagesRenderEpoch++;
      try { localStorage.removeItem(this.conflictKey()); } catch { /* private browsing */ }
      this.selectPage(id);
    } catch (error) { this.pagesError = String(error); this.paintAll(); }
  }
  private async discardNoteDraft() {
    this.conflictDraft = undefined;
    this.pagesConflict = false;
    this.pagesError = '';
    try { localStorage.removeItem(this.conflictKey()); } catch { /* private browsing */ }
    await this.loadPages();
  }
  private newPage(parentId = '') {
    const page: NotePage = { id:crypto.randomUUID(), parentId:parentId || undefined, title:'Untitled', blocks:[], content:[{type:'paragraph'}] };
    this.pages = [...(this.pages || []), page];
    this.selectPage(page.id);
    this.schedulePageSave();
    this.paintAll();
    void this.updateComplete.then(() => this.querySelector<HTMLTextAreaElement>('.page-title')?.focus());
    return page;
  }
  private requestDeletePage(page: NotePage) {
    if (!this.pages || this.pagesConflict) return;
    const deleted = new Set([page.id]);
    for (let size = -1; size !== deleted.size;) {
      size = deleted.size;
      for (const child of this.pages) if (child.parentId && deleted.has(child.parentId)) deleted.add(child.id);
    }
    const descendants = deleted.size - 1;
    const title = page.title || 'Untitled';
    const message = descendants
      ? `Delete “${title}” and its ${descendants} subpage${descendants === 1 ? '' : 's'}? This cannot be undone.`
      : `Delete “${title}”? This cannot be undone.`;
    this.pendingPageDeletion = { id:page.id, message };
    this.paintAll();
  }
  private deletePage() {
    const page = this.pages?.find(item => item.id === this.pendingPageDeletion?.id);
    if (!page || !this.pages || this.pagesConflict) return;
    this.pendingPageDeletion = undefined;
    const deleted = new Set([page.id]);
    for (let size = -1; size !== deleted.size;) {
      size = deleted.size;
      for (const child of this.pages) if (child.parentId && deleted.has(child.parentId)) deleted.add(child.id);
    }
    this.pages = this.pages.filter(item => !deleted.has(item.id));
    const next = page.parentId && this.pages.some(item => item.id === page.parentId)
      ? page.parentId : this.pages[0]?.id || '';
    if (deleted.has(this.pageId)) this.pageId = next;
    for (const tab of this.tabs) if (tab.kind === 'pages' && tab.pageId && deleted.has(tab.pageId)) tab.pageId = next;
    this.saveTabs();
    try { localStorage.setItem(this.pageKey(), this.pageId); } catch { /* private browsing */ }
    this.pagesRenderEpoch++;
    this.schedulePageSave();
    this.paintAll();
  }
  private pageRows(parentId = '', depth = 0): TemplateResult[] {
    if (depth > 8) return [];
    const rows: TemplateResult[] = [];
    for (const page of (this.pages || []).filter(item => (item.parentId || '') === parentId)) {
      const searchText = `${page.title} ${JSON.stringify(page.content || page.blocks)}`.toLowerCase();
      if (!this.pageQuery || searchText.includes(this.pageQuery.toLowerCase())) rows.push(html`<chiso-ui-rail-row label=${page.title || 'Untitled'} tooltip=${page.title || 'Untitled'} .depth=${depth} ?selected=${page.id === this.pageId} @click=${() => this.selectPage(page.id)}><span slot="icon">${icon(NotebookPen,{size:15})}</span></chiso-ui-rail-row>`);
      rows.push(...this.pageRows(page.id, depth + 1));
    }
    return rows;
  }
  private selectPage(id: string) {
    this.pageId = id;
    if (this.currentTab.kind === 'pages') { this.currentTab.pageId = id; this.saveTabs(); }
    try { localStorage.setItem(this.pageKey(),id); } catch { /* private browsing */ }
    this.paintAll();
  }
  private openPageLink(event: MouseEvent) {
    const link = event.composedPath().find(node => node instanceof HTMLAnchorElement && node.getAttribute('href')?.startsWith('#chiso-page-')) as HTMLAnchorElement | undefined;
    const id = link?.getAttribute('href')?.slice('#chiso-page-'.length);
    if (id && this.pages?.some(page => page.id === id)) { event.preventDefault(); this.selectPage(id); }
  }
  private pageCommand(page: NotePage, kind: 'page' | 'generate' | 'visualize') {
    if (kind === 'page') { this.newPage(page.id); return; }
    this.dispatchEvent(new CustomEvent('sdk-page-prompt', { detail:{pageId:page.id,title:page.title,kind}, bubbles:true, composed:true }));
  }
  override updated() {
    if (this.goalEditing && this.goalEditSessionId !== this.sessionId) { this.goalEditing = false; this.goalSaveRequested = false; }
    if (this.goalEditing && this.goalSaveRequested && !this.goalControlPending && !this.goalFeedbackError && this.goalText.trim() === this.goalDraft.trim()) {
      this.goalEditing = false;
      this.goalSaveRequested = false;
    }
    if (this.migrateLegacyFile()) {
      if (this.currentTab.kind === 'files' && this.currentTab.filePath) void this.loadFile(this.currentTab.filePath);
      this.paintAll();
    }
    this.browserObserver?.disconnect();
    if (this.activeTab === 'browser') {
      const viewport = this.querySelector<HTMLElement>('.native-browser-viewport');
      if (viewport) {
        this.browserObserver ??= new ResizeObserver(() => this.layoutBrowser());
        this.browserObserver.observe(viewport);
        this.layoutBrowser();
      }
    }
    if (this.activeTab !== 'pages') return;
    for (const field of this.querySelectorAll<HTMLTextAreaElement>('.page-title')) {
      this.sizePageTitle(field);
    }
  }
  private sizePageTitle(field: HTMLTextAreaElement) {
    field.style.height = 'auto';
    const minHeight = Number.parseFloat(getComputedStyle(field).minHeight) || 0;
    field.style.height = `${Math.max(field.scrollHeight, minHeight)}px`;
  }
  private growPageField(event: InputEvent) {
    this.sizePageTitle(event.target as HTMLTextAreaElement);
  }
  private pagesView(): TemplateResult {
    const page = this.pages?.find(item => item.id === this.pageId);
    const parent = page?.parentId ? this.pages?.find(item => item.id === page.parentId) : undefined;
    return html`<section class="pages-panel split-panel ${this.pagesRailOpen ? '' : 'rail-closed'}" style=${`--rail-width:${this.railWidths.pages}px`}>
      ${this.pagesRailOpen ? html`<div class="pages-list"><div class="browser-heading"><div class="explorer-label">NOTES</div><div class="explorer-actions"><chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="New note" tooltip="New note" ?disabled=${!this.pages} @click=${() => this.newPage()}>${icon(Plus,{size:15})}</chiso-ui-button></div></div><chiso-ui-text-field class="notes-search" size="small" type="search" aria-label="Search notes" placeholder="Search notes" .value=${this.pageQuery} @input=${(event:Event) => { this.pageQuery = (event.target as ChisoUITextField).liveValue; this.paintAll(); }}></chiso-ui-text-field><div class="page-list-rows">${this.pagesError ? html`<chiso-ui-feedback class="rail-feedback" kind="error" density="compact">${this.pagesError}${!this.pages ? html`<chiso-ui-button slot="action" size="small" variant="secondary" @click=${() => void this.loadPages()}>Retry</chiso-ui-button>` : nothing}</chiso-ui-feedback>` : nothing}${!this.pages && !this.pagesError ? html`<chiso-ui-feedback class="rail-feedback" kind="loading" density="compact">Loading notes…</chiso-ui-feedback>` : this.pages?.length ? this.pageRows() : !this.pagesError ? html`<chiso-ui-feedback class="rail-feedback" kind="empty" density="compact">No notes yet. Create one when you are ready to write.</chiso-ui-feedback>` : nothing}</div></div>` : nothing}
      ${this.pagesRailOpen ? html`<chiso-ui-pane-divider class="vertical-resizer" role="separator" aria-label="Resize notes list" aria-orientation="vertical" tabindex="0" @pointerdown=${(event: PointerEvent) => this.startRailResize(event,'pages')} @pointermove=${(event: PointerEvent) => this.moveRailResize(event)} @pointerup=${(event: PointerEvent) => this.endRailResize(event)} @lostpointercapture=${(event: PointerEvent) => this.endRailResize(event)} @keydown=${(event: KeyboardEvent) => this.keyRailResize(event,'pages')}></chiso-ui-pane-divider>` : nothing}
      <div class="page-editor"><div class=${parent ? 'page-toolbar nested' : 'page-toolbar'}><div>
        <chiso-ui-button appearance="document" icon-only size="small" variant="quiet" tone="muted" toggle .pressed=${this.pagesRailOpen} accessible-label=${this.pagesRailOpen ? 'Hide notes list' : 'Show notes list'} tooltip=${this.pagesRailOpen ? 'Hide notes list' : 'Show notes list'} @click=${() => { this.pagesRailOpen = !this.pagesRailOpen; this.paintAll(); }}>${icon(NotebookPen,{size:15})}</chiso-ui-button>
        <chiso-ui-breadcrumb appearance="document" label="Note path" .items=${parent ? [{id:parent.id,label:parent.title,actionLabel:`Open parent note ${parent.title}`},{id:page?.id || '',label:page?.title || 'Notes'}] : [{id:page?.id || '',label:page?.title || 'Notes'}]} @breadcrumb-navigate=${(event:CustomEvent<{id:string}>) => this.selectPage(event.detail.id)}></chiso-ui-breadcrumb>
      </div><div class="page-toolbar-actions">${page ? html`<span class="page-save-state" ?data-saving=${this.pageSaving}>${this.pageSaving ? 'Saving…' : this.pagesError ? 'Save failed' : 'Saved'}</span>` : nothing}${page ? html`<chiso-ui-button class="page-delete" appearance="document" icon-only size="small" variant="quiet" tone="danger" accessible-label=${`Delete note ${page.title || 'Untitled'}`} tooltip=${this.pagesConflict ? 'Resolve note conflict before deleting' : 'Delete note'} ?disabled=${this.pagesConflict} @click=${() => this.requestDeletePage(page)}>${icon(Trash2,{size:15})}</chiso-ui-button>` : nothing}</div></div>
      ${this.conflictDraft ? html`<div class="note-conflict-banner" role="alert"><strong>Unsaved note recovered</strong><span>${this.conflictDraft.reason === 'save-error' ? 'The last save did not complete. Preserve your draft as a separate note or discard it.' : 'Another editor saved first. Keep both versions by saving your draft as a new note.'}</span><chiso-ui-button size="small" variant="secondary" @click=${() => void this.recoverNoteDraft()}>Save recovered copy</chiso-ui-button><chiso-ui-button size="small" variant="quiet" @click=${() => void this.discardNoteDraft()}>Discard my draft</chiso-ui-button></div>` : nothing}
      ${page ? html`<div class="page-canvas" ${inertWhen(this.pagesConflict)}><div class="page-paper"><textarea class="page-title" aria-label="Note title" placeholder="Untitled" rows="1" .value=${page.title} @input=${(event: InputEvent) => { page.title = (event.target as HTMLTextAreaElement).value; this.growPageField(event); this.schedulePageSave(); }}></textarea><chiso-blocknote-page .remoteHost=${this.remoteHost} .content=${page.content?.length ? page.content : legacyPageContent(page.blocks, this.remoteHost)} .pageId=${page.id} .documentEpoch=${this.pagesRenderEpoch} @click=${(event: MouseEvent) => this.openPageLink(event)} @page-content-change=${(event: CustomEvent<PartialBlock[]>) => { page.content = event.detail; this.schedulePageSave(); }} @page-command=${(event: CustomEvent<'page' | 'generate' | 'visualize'>) => this.pageCommand(page,event.detail)}></chiso-blocknote-page><chiso-ui-button class="page-subpage" appearance="document" size="small" variant="quiet" tone="muted" @click=${() => this.newPage(page.id)}>${icon(Plus,{size:14})}<span>New subpage</span></chiso-ui-button></div></div>` : this.pagesError && !this.pages ? html`<chiso-ui-empty-state heading="Notes unavailable" appearance="document"><span slot="icon">${icon(NotebookPen,{size:24})}</span>Use Retry in the Notes list.</chiso-ui-empty-state>` : html`<chiso-ui-empty-state heading="Notes" appearance="document"><span slot="icon">${icon(NotebookPen,{size:24})}</span>Select a note to edit, or create a new one.<chiso-ui-button slot="action" appearance="document" size="small" variant="secondary" @click=${() => this.newPage()}>New note</chiso-ui-button></chiso-ui-empty-state>`}</div>
      <chiso-ui-dialog size="compact" presentation="adaptive" label="Delete note" ?open=${!!this.pendingPageDeletion} @dismiss=${() => { this.pendingPageDeletion = undefined; this.paintAll(); }}><div class="page-delete-dialog"><h2>Delete note?</h2><p>${this.pendingPageDeletion?.message || ''}</p><div class="page-delete-actions"><chiso-ui-button variant="secondary" @click=${() => { this.pendingPageDeletion = undefined; this.paintAll(); }}>Cancel</chiso-ui-button><chiso-ui-button variant="danger" @click=${() => this.deletePage()}>Delete note</chiso-ui-button></div></div></chiso-ui-dialog>
    </section>`;
  }
  private surfaceCSS = `
    chiso-sdk-utility { display:flex; flex-direction:column; min-width:0; height:100%; background:var(--ui-surface-base); color:var(--ui-text); font:var(--ui-text-md)/1.5 var(--ui-font-sans); }
    chiso-sdk-utility chiso-ui-tab-strip { --ui-tab-strip-background:transparent; }
    chiso-sdk-utility * { scrollbar-width:thin; scrollbar-color:color-mix(in srgb,var(--ui-text-muted) 34%,transparent) transparent; }
    chiso-sdk-utility *::-webkit-scrollbar { width:var(--ui-utility-scrollbar-size); height:var(--ui-utility-scrollbar-size); }
    chiso-sdk-utility *::-webkit-scrollbar-track { background:transparent; }
    chiso-sdk-utility *::-webkit-scrollbar-thumb { background:color-mix(in srgb,var(--ui-text-muted) 34%,transparent); border-radius:var(--ui-radius-pill); }
    chiso-sdk-utility *::-webkit-scrollbar-thumb:hover { background:color-mix(in srgb,var(--ui-text-muted) 58%,transparent); }
    chiso-sdk-utility .mobile-tab-picker { -webkit-app-region:no-drag; app-region:no-drag; display:none; }
    chiso-sdk-utility button { -webkit-user-select:none; user-select:none; }
    @media(max-width:767.98px) {
      chiso-sdk-utility chiso-ui-tab-strip { display:none; }
      chiso-sdk-utility .mobile-tab-picker { -webkit-app-region:no-drag; app-region:no-drag; box-sizing:border-box; display:flex; align-items:center; flex:none; gap:var(--ui-space-1); height:var(--ui-nav-height); padding:0 var(--ui-space-2); }
      chiso-sdk-utility .mobile-tab-trigger { box-sizing:border-box; display:flex; align-items:center; flex:1; gap:var(--ui-space-3); min-width:0; height:100%; padding:0 var(--ui-space-2); border:0; border-radius:var(--ui-radius-md); background:transparent; color:var(--ui-text); font:600 var(--ui-text-sm) var(--ui-font-sans); text-align:left; cursor:pointer; }
      chiso-sdk-utility .mobile-tab-action { box-sizing:border-box; display:grid; place-items:center; flex:none; width:var(--ui-control-md); height:var(--ui-control-md); padding:0; border:0; border-radius:var(--ui-radius-md); background:transparent; color:var(--ui-text); cursor:pointer; }
      chiso-sdk-utility .mobile-tab-action.muted { color:var(--ui-text-muted); }
      chiso-sdk-utility .mobile-tab-trigger:hover, chiso-sdk-utility .mobile-tab-trigger[aria-expanded='true'], chiso-sdk-utility .mobile-tab-action:hover { background:var(--ui-surface-hover); }
      chiso-sdk-utility .mobile-tab-picker button:focus-visible, chiso-sdk-utility .mobile-tab-sheet button:focus-visible { outline:2px solid var(--ui-focus); outline-offset:-2px; }
      chiso-sdk-utility .mobile-tab-trigger > svg { flex:none; color:var(--ui-text-muted); }
      chiso-sdk-utility .mobile-tab-trigger > span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      chiso-sdk-utility .mobile-tab-sheet { box-sizing:border-box; display:flex; flex-direction:column; max-height:min(78dvh,var(--ui-dialog-height)); padding:0 var(--ui-space-5) calc(var(--ui-space-5) + env(safe-area-inset-bottom)); }
      chiso-sdk-utility .mobile-tab-sheet-heading { display:flex; align-items:center; justify-content:space-between; flex:none; min-height:var(--ui-control-lg); padding:0 var(--ui-space-2) var(--ui-space-2); }
      chiso-sdk-utility .mobile-tab-sheet-heading h2 { margin:0; font:650 var(--ui-text-lg) var(--ui-font-sans); }
      chiso-sdk-utility .mobile-tab-sheet-heading button { display:grid; place-items:center; width:var(--ui-control-lg); height:var(--ui-control-lg); border:0; border-radius:var(--ui-radius-md); background:transparent; color:var(--ui-text-muted); cursor:pointer; }
      chiso-sdk-utility .mobile-tab-sheet-list { min-height:0; overflow-y:auto; }
      chiso-sdk-utility .mobile-tab-choice { box-sizing:border-box; display:flex; align-items:center; gap:var(--ui-space-4); width:100%; min-height:var(--ui-control-lg); padding:var(--ui-space-3) var(--ui-space-4); border:0; border-radius:var(--ui-radius-md); background:transparent; color:var(--ui-text); font:500 var(--ui-text-sm) var(--ui-font-sans); text-align:left; cursor:pointer; }
      chiso-sdk-utility .mobile-tab-choice:hover { background:var(--ui-surface-hover); }
      chiso-sdk-utility .mobile-tab-choice[aria-pressed='true'] { background:var(--ui-surface-hover); color:var(--ui-accent); font-weight:650; }
      chiso-sdk-utility .mobile-tab-choice > span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      chiso-sdk-utility .mobile-tab-choice > svg { flex:none; }
      chiso-sdk-utility .mobile-tab-choice > svg:first-child { color:var(--ui-text-muted); }
    }
    chiso-sdk-utility .new-tab-surface { box-sizing:border-box; width:100%; height:100%; padding:var(--ui-space-9) 0; background:var(--ui-surface-base); container-type:inline-size; }
    chiso-sdk-utility .new-tab-home { width:min(var(--ui-utility-home-width),calc(100% - var(--ui-utility-home-gutter))); margin:0 auto; }
    chiso-sdk-utility .new-tab-home h2 { margin:0 0 var(--ui-space-6); color:var(--ui-text); font:600 var(--ui-text-lg)/1.3 var(--ui-font-sans); }
    chiso-sdk-utility .new-tab-tools { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--ui-space-4); }
    @container(max-width:560px) { chiso-sdk-utility .new-tab-tools { grid-template-columns:minmax(0,1fr); } }
    chiso-sdk-utility .native-browser { display:flex; flex-direction:column; height:100%; min-width:0; background:var(--ui-surface-base); }
    chiso-sdk-utility .native-browser-toolbar { position:relative; z-index:var(--ui-z-local); display:flex; align-items:center; gap:var(--ui-space-3); box-sizing:border-box; min-height:var(--ui-control-lg); padding:var(--ui-space-2) var(--ui-space-4); }
    chiso-sdk-utility .native-browser-history, chiso-sdk-utility .native-browser-actions { display:flex; align-items:center; flex:none; gap:var(--ui-space-1); }
    chiso-sdk-utility .native-browser-addressbox { display:flex; align-items:center; flex:1; min-width:0; gap:var(--ui-space-1); padding:var(--ui-space-1); border:1px solid var(--ui-border); border-radius:var(--ui-radius-pill); }
    chiso-sdk-utility .native-browser-owner { flex:none; }
    chiso-sdk-utility .native-browser-owner::part(button) { border-radius:var(--ui-radius-pill); }
    chiso-sdk-utility .native-browser-owner[pressed] svg { fill:currentColor; stroke-width:1; }
    chiso-sdk-utility .native-browser-owner span { max-width:10em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    chiso-sdk-utility .native-browser-location { display:inline-flex; align-items:center; gap:var(--ui-space-2); padding-inline:var(--ui-space-3); color:var(--ui-text-muted); font-size:var(--ui-text-sm); white-space:nowrap; }
    chiso-sdk-utility .native-browser-address-divider { height:var(--ui-icon-sm); width:var(--ui-border-width,thin); flex:none; background:var(--ui-border); }
    chiso-sdk-utility .browser-working { display:grid; place-items:center; height:100%; color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    chiso-sdk-utility .native-browser-error { display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-4); }
    chiso-sdk-utility .native-browser-open-tabs { display:flex; flex-direction:column; margin-bottom:var(--ui-space-7); }
    chiso-sdk-utility .native-browser-address { flex:1; min-width:0; }
    chiso-sdk-utility .native-browser-address::part(input) { border:0; box-shadow:none; background:var(--ui-surface-base); }
    chiso-sdk-utility .native-browser-viewport { flex:1; min-width:0; min-height:0; overflow:auto; background:var(--ui-surface-base); }
    chiso-sdk-utility .native-browser-error { padding:var(--ui-space-3) var(--ui-space-5); color:var(--ui-danger); border-bottom:1px solid var(--ui-border); font-size:var(--ui-text-sm); }
    chiso-sdk-utility .native-browser-home { box-sizing:border-box; max-width:var(--ui-utility-home-width); margin:0 auto; padding:var(--ui-space-9) var(--ui-space-7); }
    chiso-sdk-utility .native-browser-home h2 { margin:0 0 var(--ui-space-5); font:600 var(--ui-text-sm)/1.4 var(--ui-font-sans); color:var(--ui-text-muted); }
    chiso-sdk-utility .native-browser-home h2:not(:first-child) { margin-top:var(--ui-space-9); }
    chiso-sdk-utility .native-browser-tool-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--ui-space-3); }
    chiso-sdk-utility .native-browser-tool-grid chiso-ui-button { min-width:0; }
    chiso-sdk-utility .native-browser-recent { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:var(--ui-space-4); }
    chiso-sdk-utility .native-browser-recent chiso-ui-button { min-width:0; }
    chiso-sdk-utility .native-browser-recent chiso-ui-button svg { color:var(--ui-text-muted); }
    chiso-sdk-utility .native-browser-recent chiso-ui-button span { display:block; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    @container(max-width:570px) { chiso-sdk-utility .native-browser-toolbar { gap:var(--ui-space-1); padding-inline:var(--ui-space-2); } chiso-sdk-utility .native-browser-home { padding:var(--ui-space-7) var(--ui-space-5); } chiso-sdk-utility .native-browser-recent { grid-template-columns:repeat(2,minmax(0,1fr)); } }
    @container(max-width:390px) { chiso-sdk-utility .native-browser-tool-grid { grid-template-columns:1fr; } chiso-sdk-utility .native-browser-history .browser-forward { display:none; } chiso-sdk-utility .native-browser-history .browser-reload { display:none; } }
    chiso-sdk-utility chiso-side-chat { display:flex; height:100%; }
    chiso-sdk-utility .utility-body { flex:1; min-height:0; min-width:0; overflow:hidden; container-type:inline-size; }
    chiso-sdk-utility chiso-meetings { display:block; height:100%; }
    chiso-sdk-utility chiso-meetings[hidden] { display:none; }
    chiso-sdk-utility .utility-placeholder { display:flex; align-items:center; justify-content:center; width:100%; height:100%; color:var(--ui-text-muted); }
    chiso-sdk-utility .empty { color:var(--ui-text-muted); line-height:1.6; } chiso-sdk-utility a { color:var(--ui-accent); }
    chiso-sdk-utility .files-panel, chiso-sdk-utility .changes-panel, chiso-sdk-utility .pages-panel { display:grid; grid-template-columns:minmax(0,1fr) var(--ui-utility-rail-resizer-width) clamp(var(--ui-utility-rail-min-width),var(--rail-width),45%); height:100%; min-width:0; overflow:hidden; position:relative; background:var(--ui-surface-base); }
    chiso-sdk-utility .files-panel { grid-template-columns:minmax(0,1fr) var(--ui-utility-rail-resizer-width) clamp(180px,var(--rail-width),45%); grid-template-rows:auto minmax(0,1fr); }
    chiso-sdk-utility .files-panel.rail-closed { grid-template-columns:minmax(0,1fr); }
    chiso-sdk-utility .files-panel > .viewer-header { grid-column:1 / -1; grid-row:1; }
    chiso-sdk-utility .files-panel > .viewer { grid-column:1; grid-row:2; }
    chiso-sdk-utility .files-panel > .vertical-resizer { grid-column:2; grid-row:2; }
    chiso-sdk-utility .files-panel > .browser { grid-column:3; grid-row:2; }
    chiso-sdk-utility .browser { display:flex; flex-direction:column; min-width:0; min-height:0; background:color-mix(in srgb,var(--ui-surface-base) 78%,var(--ui-surface-raised)); }
    chiso-sdk-utility .files-panel .browser { background:var(--ui-surface-base); }
    chiso-sdk-utility .files-panel .browser-heading { height:auto; min-height:var(--ui-utility-file-header-height); flex:none; justify-content:flex-end; }
    chiso-sdk-utility .browser-heading { display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-4); height:auto; min-height:var(--ui-utility-browser-heading-height); padding:0 var(--ui-space-4) 0 var(--ui-space-6); }
    chiso-sdk-utility .explorer-label { color:var(--ui-text-muted); font:600 var(--ui-text-xs) var(--ui-font-sans); letter-spacing:.13em; }
    chiso-sdk-utility .folder-location { display:block; margin:0 var(--ui-space-3) var(--ui-space-3); }
    chiso-sdk-utility .explorer-actions { display:flex; flex-wrap:wrap; max-width:100%; align-items:center; gap:var(--ui-space-1); }
    chiso-sdk-utility .browser-tools { display:flex; align-items:stretch; gap:var(--ui-space-3); margin:0 var(--ui-space-4) var(--ui-space-3); }
    chiso-sdk-utility .files-panel .browser-tools { margin-top:var(--ui-space-2); margin-bottom:var(--ui-space-5); }
    chiso-sdk-utility .browser-tools chiso-ui-text-field { flex:1; min-width:0; }
    chiso-sdk-utility .browser-tools chiso-ui-select { flex:none; width:var(--ui-dock-tab-min-width); }
    chiso-sdk-utility .file-drop-target { position:absolute; inset:var(--ui-space-2); z-index:var(--ui-z-drag-overlay); pointer-events:none; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:var(--ui-space-3); border:2px dashed var(--ui-accent); border-radius:var(--ui-radius-lg); background:var(--ui-surface-base); color:var(--ui-text); padding:var(--ui-space-4); text-align:center; overflow-wrap:anywhere; }
    chiso-sdk-utility .file-upload-feedback { box-sizing:border-box; max-height:35%; overflow:auto; position:absolute; bottom:var(--ui-space-3); left:var(--ui-space-3); right:var(--ui-space-3); z-index:var(--ui-z-local); display:flex; align-items:center; gap:var(--ui-space-2); padding:var(--ui-space-3); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-base); color:var(--ui-text); overflow-wrap:anywhere; font-size:var(--ui-text-sm); }
    chiso-sdk-utility .file-upload-feedback span { flex:1; min-width:0; }
    chiso-sdk-utility[compact-files]:not([terminal-mode]) .file-upload-feedback { position:static; inset:auto; flex:none; margin:var(--ui-space-2) var(--ui-space-3); max-height:35%; overflow:auto; }
    chiso-sdk-utility .file-list { flex:1; min-height:0; overflow:auto; padding:var(--ui-space-1) 0 var(--ui-space-5); }
    chiso-sdk-utility .tree-chevron, chiso-sdk-utility .file-glyph { display:flex; align-items:center; justify-content:center; flex:none; width:var(--ui-icon-xs); color:var(--ui-text-muted); }
    chiso-sdk-utility .file-glyph { width:var(--ui-utility-file-glyph-width); color:var(--ui-accent); }
    chiso-sdk-utility .file-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    chiso-sdk-utility .touched-files { max-height:25%; min-height:var(--ui-utility-touched-files-min-height); overflow:auto; border-bottom:1px solid var(--ui-border); padding:var(--ui-space-1) 0 var(--ui-space-4); }
    chiso-sdk-utility .touched-files h3 { display:flex; justify-content:space-between; margin:0 var(--ui-space-5) var(--ui-space-3); font:600 var(--ui-text-xs) var(--ui-font-sans); color:var(--ui-text-muted); }
    chiso-sdk-utility chiso-ui-feedback.rail-feedback { margin:var(--ui-space-1) var(--ui-space-2); }
    chiso-sdk-utility .viewer { display:flex; flex-direction:column; min-width:0; min-height:0; background:var(--ui-surface-base); }
    chiso-sdk-utility .goal-viewer { height:100%; }
    chiso-sdk-utility .goal-toolbar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--ui-space-3) var(--ui-space-5); padding:var(--ui-space-4) var(--ui-space-6); }
    chiso-sdk-utility .goal-toolbar-title { display:flex; align-items:baseline; gap:var(--ui-space-3); min-width:0; }
    chiso-sdk-utility .goal-toolbar-title strong { font:650 var(--ui-text-sm) var(--ui-font-sans); }
    chiso-sdk-utility .goal-viewer time { color:var(--ui-text-muted); }
    chiso-sdk-utility .goal-editor { display:grid; gap:var(--ui-space-5); }
    chiso-sdk-utility .goal-toolbar-actions { display:flex; flex-wrap:wrap; gap:var(--ui-space-2); }
    chiso-sdk-utility chiso-ui-feedback.goal-feedback { margin:var(--ui-space-3) var(--ui-space-6) 0; }
    chiso-sdk-utility .viewer-header { display:flex; align-items:center; gap:var(--ui-space-4); flex:none; min-height:var(--ui-utility-file-header-height); box-sizing:border-box; padding:var(--ui-space-1) var(--ui-space-4) var(--ui-space-1) var(--ui-space-6); background:transparent; }
    chiso-sdk-utility .mobile-files-heading, chiso-sdk-utility .mobile-files-footer { display:none; }
    chiso-sdk-utility .file-header-actions { display:flex; align-items:center; gap:var(--ui-space-3); flex:none; margin-left:auto; }
    chiso-sdk-utility .file-open-wrap { position:relative; }
    chiso-sdk-utility .file-open-menu { --ui-menu-width:var(--ui-toast-min-width); }
    chiso-sdk-utility .file-open-menu svg { flex:none; color:var(--ui-text-muted); }
    chiso-sdk-utility .status-spacer { flex:1; }
    chiso-sdk-utility .viewer-body { flex:1; min-height:0; overflow:auto; display:flex; flex-direction:column; }
    chiso-sdk-utility chiso-ui-feedback.file-empty { margin:auto; max-width:var(--ui-empty-state-width); }
    chiso-sdk-utility .tree-context-menu { --ui-menu-min-width: min(240px, 100vw); --ui-menu-max-height: 80dvh; }
    chiso-sdk-utility .markdown-toolbar { flex:none; padding:var(--ui-space-2) var(--ui-space-4); border-bottom:1px solid var(--ui-shell-divider); }
    chiso-sdk-utility .markdown-actions { display:flex; align-items:center; flex-wrap:wrap; gap:var(--ui-space-2); }
    chiso-sdk-utility .markdown-actions [role=status] { color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    chiso-sdk-utility .markdown-create chiso-ui-text-field { margin:var(--ui-space-4) 0; }
    chiso-sdk-utility chiso-monaco-source { display:block; flex:1; min-height:0; min-width:0; }
    chiso-sdk-utility chiso-monaco-source .monaco-host { width:100%; height:100%; }
    chiso-sdk-utility .file-status { display:flex; align-items:center; gap:var(--ui-space-6); flex:none; min-height:var(--ui-utility-status-height); padding:0 var(--ui-space-5); border-top:1px solid var(--ui-border); background:var(--ui-surface-raised); color:var(--ui-text-muted); font:var(--ui-text-xs) var(--ui-font-sans); }
    chiso-sdk-utility .file-status span:first-child { color:var(--ui-accent); }
    chiso-sdk-utility kbd { border:1px solid var(--ui-border); border-radius:var(--ui-radius-sm); padding:calc(var(--ui-space-1) / 2) var(--ui-space-2); color:var(--ui-text-muted); font:var(--ui-text-xs) var(--ui-font-mono); }
    chiso-sdk-utility .document-view { box-sizing:border-box; width:100%; max-width:var(--ui-utility-document-width); margin:0 auto; padding:clamp(var(--ui-space-7),4vw,var(--ui-space-11)) clamp(var(--ui-space-7),5vw,var(--ui-space-12)) var(--ui-space-13); color:var(--ui-text); font:var(--ui-text-xl)/1.65 var(--ui-font-sans); overflow-wrap:break-word; }
    chiso-sdk-utility chiso-markdown-document { display:block; width:100%; }
    chiso-sdk-utility chiso-markdown-chunk { display:block; contain:layout style paint; content-visibility:auto; contain-intrinsic-size:auto 300px; }
    chiso-sdk-utility chiso-markdown-chunk[data-preview-visible] { content-visibility:visible; }
    chiso-sdk-utility .markdown-more { display:flex; justify-content:center; padding:var(--ui-space-5); }
    chiso-sdk-utility .document-view > :first-child { margin-top:0; }
    chiso-sdk-utility .document-view > :last-child { margin-bottom:0; }
    chiso-sdk-utility .document-view .md-p { margin:0 0 var(--ui-space-7); }
    chiso-sdk-utility .document-view .md-h { margin:var(--ui-space-9) 0 var(--ui-space-5); color:var(--ui-text); font-weight:700; line-height:1.3; overflow-wrap:break-word; }
    chiso-sdk-utility .document-view h1.md-h { margin-top:0; font-size:var(--ui-text-4xl); letter-spacing:-.025em; white-space:normal; overflow:visible; text-overflow:clip; }
    chiso-sdk-utility .document-view h2.md-h { font-size:var(--ui-text-3xl); letter-spacing:-.015em; }
    chiso-sdk-utility .document-view h3.md-h { font-size:var(--ui-text-2xl); }
    chiso-sdk-utility .document-view h4.md-h { font-size:var(--ui-text-xl); }
    chiso-sdk-utility .document-view h5.md-h, chiso-sdk-utility .document-view h6.md-h { font-size:var(--ui-text-xl); }
    chiso-sdk-utility .document-view strong { font-weight:700; }
    chiso-sdk-utility .document-view .md-link { color:var(--ui-accent); text-decoration:underline; text-underline-offset:3px; }
    chiso-sdk-utility .document-view .md-link:hover { color:var(--ui-text); }
    chiso-sdk-utility .document-view .md-code { padding:calc(var(--ui-space-1) / 2) var(--ui-space-1); border:1px solid var(--ui-border); border-radius:var(--ui-radius-sm); background:var(--ui-surface-raised); font:var(--ui-text-lg)/1.45 var(--ui-font-mono); }
    chiso-sdk-utility .document-view .md-pre { box-sizing:border-box; max-width:100%; margin:0 0 var(--ui-space-8); padding:var(--ui-space-6) var(--ui-space-7); overflow:auto; border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg); background:var(--ui-surface-raised); }
    chiso-sdk-utility .document-view .md-pre[data-lang]:not([data-lang=""])::before { content:attr(data-lang); display:block; margin:0 0 var(--ui-space-4); color:var(--ui-text-muted); font:var(--ui-text-xs)/1.4 var(--ui-font-sans); text-transform:uppercase; letter-spacing:.07em; }
    chiso-sdk-utility .document-view .md-pre code { font:var(--ui-text-lg)/1.6 var(--ui-font-mono); white-space:pre; }
    chiso-sdk-utility .document-view .md-ul, chiso-sdk-utility .document-view .md-ol { margin:0 0 var(--ui-space-7); padding-left:var(--ui-space-9); }
    chiso-sdk-utility .document-view .md-li { padding-left:var(--ui-space-1); margin:var(--ui-space-2) 0; }
    chiso-sdk-utility .document-view .md-li .md-p { margin:0; }
    chiso-sdk-utility .document-view .md-li > .md-ul, chiso-sdk-utility .document-view .md-li > .md-ol { margin:var(--ui-space-1) 0 var(--ui-space-2); }
    chiso-sdk-utility .document-view .md-quote { margin:0 0 var(--ui-space-7); padding:var(--ui-space-1) 0 var(--ui-space-1) var(--ui-space-6); border-left:3px solid var(--ui-accent); color:var(--ui-text-muted); }
    chiso-sdk-utility .document-view .md-quote > :last-child { margin-bottom:0; }
    chiso-sdk-utility .document-view .md-hr { margin:var(--ui-space-4) 0; border:0; border-top:1px solid var(--ui-border); }
    chiso-sdk-utility .document-view .md-tablewrap { max-width:100%; overflow-x:auto; margin:0 0 var(--ui-space-4); border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg); }
    chiso-sdk-utility .document-view .md-table { width:100%; border-collapse:collapse; font-size:var(--ui-text-lg); line-height:1.5; }
    chiso-sdk-utility .document-view .md-th, chiso-sdk-utility .document-view .md-td { padding:var(--ui-space-4) var(--ui-space-5); border-bottom:1px solid var(--ui-border); text-align:left; vertical-align:top; overflow-wrap:normal; }
    chiso-sdk-utility .document-view .md-th + .md-th, chiso-sdk-utility .document-view .md-td + .md-td { border-left:1px solid var(--ui-border); }
    chiso-sdk-utility .document-view .md-table tr:last-child .md-td { border-bottom:0; }
    chiso-sdk-utility .document-view .md-th { background:var(--ui-surface-raised); font-weight:650; white-space:nowrap; }
    chiso-sdk-utility .document-view .md-img { display:block; max-width:100%; height:auto; margin:0 0 var(--ui-space-4); border-radius:var(--ui-radius-md); }
    chiso-sdk-utility .image-view { display:flex; justify-content:center; align-items:flex-start; padding:var(--ui-space-7); }
    chiso-sdk-utility .image-view img { max-width:100%; max-height:calc(100vh - var(--ui-utility-image-viewport-inset)); object-fit:contain; }
    chiso-sdk-utility .table-view { flex:1; overflow:auto; padding:var(--ui-space-5); } chiso-sdk-utility .table-view table { border-collapse:collapse; font:var(--ui-text-xs)/1.5 var(--ui-font-sans); }
    chiso-sdk-utility .table-view th, chiso-sdk-utility .table-view td { border:1px solid var(--ui-border); padding:var(--ui-space-3) var(--ui-space-4); max-width:var(--ui-utility-table-cell-max-width); min-width:var(--ui-utility-table-cell-min-width); text-align:left; vertical-align:top; overflow-wrap:anywhere; }
    chiso-sdk-utility .table-view th { position:sticky; top:0; background:var(--ui-surface-raised); font-weight:650; }
    chiso-sdk-utility .sandbox-note { display:flex; align-items:center; gap:var(--ui-space-4); padding:var(--ui-space-4) var(--ui-space-5); border-bottom:1px solid var(--ui-border); color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    chiso-sdk-utility .document-frame { display:block; box-sizing:border-box; flex:1; width:100%; min-height:var(--ui-utility-document-frame-min-height); border:0; background:var(--ui-document-surface); }
    chiso-sdk-utility chiso-sdk-pdf-preview { display:block; flex:1; min-height:0; }
    chiso-sdk-utility .vertical-resizer { position:relative; }
    chiso-sdk-utility .changes-list { grid-column:3; grid-row:1; min-width:0; min-height:0; overflow:auto; background:var(--ui-surface-base); }
    chiso-sdk-utility .changes-panel > .vertical-resizer { grid-column:2; grid-row:1; }
    chiso-sdk-utility .changes-list > header { display:flex; justify-content:space-between; align-items:center; height:var(--ui-utility-section-header-height); padding:0 var(--ui-space-4) 0 var(--ui-space-6); color:var(--ui-text-muted); font:600 var(--ui-text-xs) var(--ui-font-sans); letter-spacing:.1em; }
    chiso-sdk-utility .changes-list > header div { display:flex; align-items:center; gap:var(--ui-space-4); }
    chiso-sdk-utility .changes-list > header span { border-radius:var(--ui-radius-lg); padding:calc(var(--ui-space-1) / 2) var(--ui-space-3); background:var(--ui-surface-hover); }
    chiso-sdk-utility .change-repo-title { display:flex; flex-direction:column; gap:var(--ui-space-1); padding:var(--ui-space-5) var(--ui-space-5) var(--ui-space-4); color:var(--ui-text); font:var(--ui-text-xs) var(--ui-font-sans); }
    chiso-sdk-utility .change-repo-title span { color:var(--ui-text-muted); font:var(--ui-text-xs) var(--ui-font-mono); }
    chiso-sdk-utility .change-viewer { grid-column:1; grid-row:1; display:flex; flex-direction:column; min-width:0; min-height:0; }
    chiso-sdk-utility .change-viewer > header { display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-5); min-height:var(--ui-utility-section-header-height); padding:0 var(--ui-space-5); font:var(--ui-text-xs) var(--ui-font-mono); }
    chiso-sdk-utility .change-viewer > header span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    chiso-sdk-utility .change-viewer > header small { color:var(--ui-accent); }
    chiso-sdk-utility .change-viewer > .compact-change-header { display:none; }
    chiso-sdk-utility chiso-ui-feedback.change-feedback { margin:auto; max-width:var(--ui-empty-state-width); }
    chiso-sdk-utility chiso-monaco-diff { display:block; flex:1; min-height:0; min-width:0; }
    chiso-sdk-utility chiso-monaco-diff .monaco-diff-host { width:100%; height:100%; }
    chiso-sdk-utility .pages-list { grid-column:3; grid-row:1; display:flex; flex-direction:column; min-width:0; min-height:0; overflow:hidden; background:var(--ui-surface-base); }
    chiso-sdk-utility .pages-panel > .vertical-resizer { grid-column:2; grid-row:1; }
    chiso-sdk-utility .pages-list .browser-heading { flex:none; }
    chiso-sdk-utility .notes-search { display:block; margin:0 var(--ui-space-4) var(--ui-space-3); }
    chiso-sdk-utility .page-list-rows { flex:1; min-height:0; overflow:auto; padding:var(--ui-space-1) 0 var(--ui-space-5); }
    chiso-sdk-utility .page-editor { grid-column:1; grid-row:1; display:flex; flex-direction:column; min-width:0; min-height:0; overflow:auto; }
    chiso-sdk-utility .note-conflict-banner { display:flex; flex-wrap:wrap; align-items:center; gap:var(--ui-space-2); padding:var(--ui-space-3) var(--ui-space-5); border-bottom:1px solid var(--ui-warning-border,var(--ui-border)); background:var(--ui-surface-raised); font-size:var(--ui-text-xs); }
    chiso-sdk-utility .note-conflict-banner span { flex:1 1 180px; color:var(--ui-text-muted); }
    chiso-sdk-utility .page-editor-top { display:flex; align-items:center; justify-content:space-between; min-height:var(--ui-utility-section-header-height); padding:0 var(--ui-space-7); color:var(--ui-text-muted); font:var(--ui-text-xs) var(--ui-font-sans); }
    chiso-sdk-utility .page-editor-top span:first-child { display:flex; align-items:center; gap:var(--ui-space-4); }
    chiso-sdk-utility .page-paper { width:min(var(--ui-utility-page-width),100%); box-sizing:border-box; margin:0 auto; padding:var(--ui-space-11) clamp(var(--ui-space-7),8%,var(--ui-space-14)) var(--ui-space-15); }
    chiso-sdk-utility .page-title { display:block; width:100%; min-height:var(--ui-utility-page-title-min-height); resize:none; overflow:hidden; border:0; outline:0; margin-bottom:var(--ui-space-8); background:transparent; color:var(--ui-text); font:700 clamp(var(--ui-text-3xl),3vw,var(--ui-text-5xl))/1.3 var(--ui-font-sans); }
    chiso-sdk-utility .page-new-button { margin-top:var(--ui-space-5); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); padding:var(--ui-space-4) var(--ui-space-5); background:var(--ui-surface-raised); color:var(--ui-text); cursor:pointer; }
    chiso-sdk-utility .pages-panel { background:var(--ui-document-surface); color:var(--ui-document-text); }
    chiso-sdk-utility .pages-panel.rail-closed { grid-template-columns:minmax(0,1fr); }
    chiso-sdk-utility .page-editor { background:var(--ui-document-surface); color:var(--ui-document-text); }
    chiso-sdk-utility .page-toolbar { display:flex; justify-content:space-between; align-items:center; flex:none; min-height:var(--ui-utility-page-toolbar-height); padding:0 var(--ui-space-6); color:var(--ui-document-muted); font:var(--ui-text-xs) var(--ui-font-sans); }
    chiso-sdk-utility .page-toolbar > div { display:flex; align-items:center; gap:var(--ui-space-4); min-width:0; }
    chiso-sdk-utility .page-toolbar-actions { flex:none; }
    @container(max-width:430px) { chiso-sdk-utility .page-toolbar.nested .page-save-state:not([data-saving]) { display:none; } }
    chiso-sdk-utility .page-canvas { flex:1; overflow:auto; min-height:0; }
    chiso-sdk-utility .page-paper { width:min(var(--ui-utility-page-width),100%); margin:0 auto; padding:var(--ui-space-10) clamp(var(--ui-space-6),6%,var(--ui-space-14)) var(--ui-space-16) clamp(var(--ui-space-13),8%,var(--ui-space-14)); }
    chiso-sdk-utility .page-title { min-height:var(--ui-utility-page-title-compact-min-height); margin:0 0 var(--ui-space-11); color:var(--ui-document-text); font:700 var(--ui-text-4xl)/1.28 var(--ui-font-sans); }
    chiso-sdk-utility .page-subpage { margin-top:var(--ui-space-7); }
    chiso-sdk-utility .page-delete-dialog { box-sizing:border-box; padding:var(--ui-space-7); background:var(--ui-surface-overlay); color:var(--ui-text); font:var(--ui-text-md)/1.5 var(--ui-font-sans); }
    chiso-sdk-utility .page-delete-dialog h2 { margin:0; font-size:var(--ui-text-xl); }
    chiso-sdk-utility .page-delete-dialog p { margin:var(--ui-space-4) 0 var(--ui-space-7); color:var(--ui-text-muted); }
    chiso-sdk-utility .page-delete-actions { display:flex; justify-content:flex-end; gap:var(--ui-space-4); }
    @container(max-width:430px) { chiso-sdk-utility .viewer-header { flex-wrap:wrap; padding-top:var(--ui-space-2); padding-bottom:var(--ui-space-2); } chiso-sdk-utility .viewer-header chiso-ui-breadcrumb { flex:1 1 100%; } chiso-sdk-utility .viewer-header .file-header-actions { margin-left:auto; } }
    @container(max-width:430px) { chiso-sdk-utility .file-action-button span { display:none; } }
    @media(pointer:coarse) { chiso-sdk-utility .browser-heading, chiso-sdk-utility .files-panel .browser-heading { height:auto; min-height:var(--ui-control-lg); } }
    @container(max-width:420px) { chiso-sdk-utility .pages-panel { grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr) minmax(170px,38%); } chiso-sdk-utility .pages-panel { grid-template-rows:minmax(0,1fr) minmax(96px,min(18%,144px)); } chiso-sdk-utility .pages-panel.rail-closed { grid-template-rows:minmax(0,1fr); } chiso-sdk-utility .pages-list { grid-column:1; grid-row:2; border-top:1px solid var(--ui-shell-divider); } chiso-sdk-utility .page-editor { grid-column:1; grid-row:1; } chiso-sdk-utility .pages-panel .page-paper { padding:var(--ui-space-8) var(--ui-space-6) var(--ui-space-13); } chiso-sdk-utility .pages-panel .page-title { margin-bottom:var(--ui-space-8); font-size:var(--ui-text-3xl); } chiso-sdk-utility .pages-panel .vertical-resizer { display:none; } }
    chiso-sdk-utility[terminal-mode] .terminal-files-header, chiso-sdk-utility[project-mode] .terminal-files-header { box-sizing:border-box; min-height:var(--ui-nav-height); flex:none; display:flex; align-items:center; gap:var(--ui-space-3); padding:0 max(var(--ui-space-4),var(--wco-right-inset,0px)) 0 var(--ui-space-6); font:650 var(--ui-text-sm) var(--ui-font-sans); }
    chiso-sdk-utility[project-mode] .terminal-files-header strong { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    chiso-sdk-utility[terminal-mode] .files-panel { display:block; }
    chiso-sdk-utility[terminal-mode] .files-panel > .vertical-resizer { display:none; }
    chiso-sdk-utility[terminal-mode] .files-panel > .browser { height:100%; border:0; }
    chiso-sdk-utility[terminal-mode] .files-panel > .viewer { display:none; height:100%; }
    chiso-sdk-utility[terminal-mode] .files-panel.terminal-preview > .browser { display:none; }
    chiso-sdk-utility[terminal-mode] .files-panel.terminal-preview > .viewer { display:flex; }
    chiso-sdk-utility .changes-panel.compact-changes { display:flex; flex-direction:column; min-width:0; }
    chiso-sdk-utility .changes-panel.compact-changes > .changes-list, chiso-sdk-utility .changes-panel.compact-changes > .change-viewer { flex:1; min-height:0; min-width:0; width:100%; border:0; }
    chiso-sdk-utility .changes-panel.compact-changes > .change-viewer { display:none; }
    chiso-sdk-utility .changes-panel.compact-changes.compact-diff > .changes-list { display:none; }
    chiso-sdk-utility .changes-panel.compact-changes.compact-diff > .change-viewer { display:flex; }
    chiso-sdk-utility .changes-panel.compact-changes > .vertical-resizer { display:none; }
    chiso-sdk-utility .changes-panel.compact-changes .desktop-change-header { display:none; }
    chiso-sdk-utility .changes-panel.compact-changes .change-viewer > .compact-change-header { box-sizing:border-box; display:flex; align-items:center; gap:var(--ui-space-2); flex:none; min-height:var(--ui-nav-height); padding:var(--ui-space-2) var(--ui-space-4); border-bottom:1px solid var(--ui-shell-divider); color:var(--ui-text); }
    chiso-sdk-utility .compact-change-path { display:flex; flex-direction:column; min-width:0; flex:1; gap:var(--ui-space-1); }
    chiso-sdk-utility .compact-change-path strong { overflow-wrap:anywhere; font:600 var(--ui-text-sm)/1.25 var(--ui-font-sans); }
    chiso-sdk-utility .compact-change-path small { color:var(--ui-text-muted); font:var(--ui-text-xs) var(--ui-font-sans); }
      chiso-sdk-utility[compact-files] .mobile-files-heading { box-sizing:border-box; display:flex; align-items:center; flex:none; gap:var(--ui-space-3); min-height:var(--ui-nav-height); padding:var(--ui-space-2) var(--ui-space-4); border-bottom:1px solid var(--ui-shell-divider); }
      chiso-sdk-utility[compact-files] .mobile-files-title { display:flex; flex:1; flex-direction:column; min-width:0; line-height:1.2; }
      chiso-sdk-utility[compact-files] .mobile-files-title strong, chiso-sdk-utility[compact-files] .mobile-files-title span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      chiso-sdk-utility[compact-files] .mobile-files-title strong { font-size:var(--ui-text-sm); }
      chiso-sdk-utility[compact-files] .mobile-files-title span { color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
      chiso-sdk-utility[compact-files] .files-panel > .viewer-header { display:none; }
      chiso-sdk-utility[compact-files] .files-panel.mobile-files { display:flex; flex-direction:column; min-width:0; }
      chiso-sdk-utility[compact-files] .files-panel.mobile-files > .viewer, chiso-sdk-utility[compact-files] .files-panel.mobile-files > .browser { flex:1; min-height:0; min-width:0; width:100%; border:0; }
      chiso-sdk-utility[compact-files] .files-panel.mobile-files > .viewer { display:none; }
      chiso-sdk-utility[compact-files] .files-panel.mobile-files.mobile-preview > .viewer { display:flex; }
      chiso-sdk-utility[compact-files] .files-panel.mobile-files.mobile-preview > .browser { display:none; }
      chiso-sdk-utility[compact-files] .files-panel.mobile-files .vertical-resizer { display:none; }
      chiso-sdk-utility[compact-files] .files-panel.mobile-files .browser-heading { justify-content:flex-end; }
      chiso-sdk-utility[compact-files] .files-panel.mobile-files .document-view { padding:var(--ui-space-7) var(--ui-space-6) var(--ui-space-12); }
      chiso-sdk-utility[compact-files] .files-panel.mobile-files .file-status { gap:var(--ui-space-3); min-width:0; padding:0 var(--ui-space-4); }
      chiso-sdk-utility[compact-files] .files-panel.mobile-files .file-status > span:nth-child(2), chiso-sdk-utility[compact-files] .files-panel.mobile-files .file-status > span:last-child { display:none; }
      chiso-sdk-utility[compact-files] .mobile-files-footer { box-sizing:border-box; display:flex; flex:none; gap:var(--ui-space-2); padding:var(--ui-space-2) var(--ui-space-3) calc(var(--ui-space-2) + env(safe-area-inset-bottom)); border-top:1px solid var(--ui-shell-divider); background:var(--ui-surface-raised); }
      chiso-sdk-utility[compact-files] .mobile-files-footer chiso-ui-button { flex:1; min-width:0; }
      chiso-sdk-utility[compact-files] .mobile-files-footer chiso-ui-button::part(button) { width:100%; justify-content:center; }
      chiso-sdk-utility[compact-files] .mobile-file-actions { display:flex; flex-direction:column; padding:var(--ui-space-2) var(--ui-space-4) calc(var(--ui-space-5) + env(safe-area-inset-bottom)); }
      chiso-sdk-utility[compact-files] .mobile-file-actions strong { font-size:var(--ui-text-md); }
      chiso-sdk-utility[compact-files] .mobile-file-actions > span { margin-bottom:var(--ui-space-3); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
      chiso-sdk-utility[compact-files] .mobile-file-actions chiso-ui-button { width:100%; }
  `;
}

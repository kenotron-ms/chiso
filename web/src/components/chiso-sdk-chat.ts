import { subscribeWorkSnapshot, refreshWorkSnapshot, type WorkSnapshot } from '../lib/work-snapshot.js';
import { renderWorkPlan, workPlanStyles, planCounts } from './work-plan.js';
import { readComposeAttachments, saveComposeAttachments } from '../lib/compose-attachments.js';
import { readComposeCreation, saveComposeCreation } from '../lib/compose-creation.js';
import type { ChisoSDKChatSettings } from './chiso-sdk-chat-settings.js';
import './chiso-watch-alert.js';
import { hasOfflineIdentity, isOfflineScopeConfirmed, offlineStorageKey } from '../lib/offline-scope.js';
import { readOfflineSnapshot, writeOfflineSnapshot, removeOfflineSnapshots } from '../lib/offline-snapshots.js';
import { isMissingChat, onMissingChat } from '../lib/missing-chats.js';
import { notificationFetch as fetch, isConnectionRecoveryError } from '../lib/app-notifications.js';
import { utilityPaneMotion } from '../ui/utility-pane-motion.js';
import { mobileUtilityViewport } from '../ui/utility-pane-geometry.js';
import { popupPresence } from '../lib/popup-presence.js';
import { fileReferenceOpen, type FileReferenceNavigation } from '../lib/file-reference.js';
import { chatActivity, chatActivityStyles } from './chat-activity.js';
import { chatPopoutOpening, openChatPopout } from '../lib/chat-popout.js';
import { renderChatReference, type ChatReferenceTarget } from '../lib/chat-reference.js';
import { formatUsageCost, type UsageObservation } from '../lib/chat-meta.js';
import { LitElement, css, html, nothing } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { live } from 'lit/directives/live.js';
import { customElement, property, query, state } from 'lit/decorators.js';
import { MarkdownStream } from '../lib/markdown-stream.js';
import { renderSegments } from '../lib/markdown-view.js';
import { chatFileReference, chatMarkdownPolicyForWork, renderWorkReference, type ChatReferenceBindings, type WorkReference } from '../lib/chat-markdown-policy.js';
import { chatComposerAttachment } from './chat-composer-attachment.js';
import { pastedImageFiles, readClipboardImageFiles } from '../lib/clipboard-images.js';
import '../lib/mermaid-diagram.js';
import { sdkChats, sdkHarnessLabel, type SDKChat, type SDKHarnessName } from '../lib/sdk-chats.js';
import { CONTINUATION_HARNESSES } from './chiso-chat-continuation.js';
import { apiPath, apiPathForHost, BASE_PATH } from '../lib/base-path.js';
import { chatHost, rememberChatHost, remoteChatPath } from '../lib/remote-chat-routes.js';
import { fetchVoiceStatus } from '../lib/voice-settings.js';
import { sdkVoiceCall, type SDKVoiceState } from '../lib/sdk-voice-session.js';
import { voiceInputController, type ComposerDictationCapture, type VoiceTranscriptPayload } from '../lib/voice-input-controller.js';
import './chiso-sdk-chat-settings.js';
import './chiso-side-chat-start-settings.js';
import type { SideChatSelection } from './chiso-side-chat-start-settings.js';
import { subtleScrollbars } from '../lib/subtle-scrollbars.js';
import { scrollEdgeFadeStyles, syncScrollEdgeFade } from '../lib/scroll-edge-fade.js';
import { nativeTextareaSizing, syncTextareaSizing } from '../lib/textarea-sizing.js';
import { chatCommandSuggestions, parseChatCommand, type ChatCommandInvocation } from '../lib/chat-commands.js';
import { laneIcon } from '../lib/lane-icon.js';
import './chiso-sdk-utility.js';
import './chiso-chat-library.js';
import '../ui/shell-actions.js';
import './chiso-chat-visualization.js';
import type { ChisoSDKUtility } from './chiso-sdk-utility.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import '../ui/button.js';
import { goalControl } from '../lib/goal-controls.js';
import { buttonGroupStyles } from '../ui/button-group.js';
import type { ChisoUIButton } from '../ui/button.js';
import '../ui/attachment.js';
import '../ui/choice-item.js';
import '../ui/choice-list.js';
import '../ui/choice-picker.js';
import '../ui/choice-section.js';
import '../ui/action-tile.js';
import '../ui/breadcrumb.js';
import '../ui/feedback.js';
import '../ui/pane-divider.js';
import '../ui/status-badge.js';
import '../ui/screen-header.js';
import type { StatusTone } from '../ui/status-badge.js';
import { visuallyHidden } from '../ui/visually-hidden.js';
import { listboxIndexForKey } from '../ui/listbox.js';
import '../ui/listbox-option.js';
import '../ui/voice-bars.js';
import '../ui/question-form.js';
import '../ui/menu.js';
import '../ui/dialog.js';
import '../ui/text-field.js';
import type { QuestionPrompt } from '../ui/question-form.js';
import type { VoiceEntry } from './chiso-voice-companion.js';
import goalifySkill from '../../../skills/goalify/SKILL.md?raw';

type DisplayAttachment = { id: string; name: string; kind: string };
type LaneOrigin = { type: 'operator-lane' | 'chat-message' | 'external-tool'; chatId: string; targetChatId?: string; relation?: 'operator-to-lane' | 'lane-to-lane' | 'lane-to-operator' | 'chat-to-chat'; name: string; harness: string; status: string };
type SDKEvent = { id?:string; recovery?: string; model?: string; provider?: string; harness?: SDKChat['harness']; at?: string; complete?: boolean; childSessionId?: string; parentSessionId?: string; agent?: string; type: string; text?: string; workId?: string; workGoalRevision?: number; name?: string; toolId?: string; itemId?: string; inputId?: string; inputIds?: string[]; generationId?: string; message?: string; cancelReason?: 'user' | 'agent' | 'question_dismissed'; kind?: string; source?: string; origin?: LaneOrigin; raw?: unknown; failed?: boolean; summary?: boolean; attachments?: DisplayAttachment[]; goalState?: string; goalReason?: string; goalSummary?: string };
type TurnUsage = UsageObservation & { unavailable?: boolean };
type StopRequest = { id?: string; at: number; unconfirmed?: boolean; detail?: string };
type AgentLeg = { task: string; reply: string; status: string };
type AgentStep = { id: string; name: string; status: string; detail?: unknown };
type AgentView = { id: string; parentId: string; name: string; status: string; progress: string; legs: AgentLeg[]; steps: AgentStep[]; startedAt?: number; finishedAt?: number };
type Block = { key: number; turn: number; kind: 'watch-alert' | 'user' | 'interjection' | 'assistant' | 'commentary' | 'thinking' | 'tool' | 'delegate' | 'progress' | 'error' | 'status' | 'work-digest' | 'lane-report' | 'chat-message' | 'question' | 'voice-input' | 'voice-output'; text: string; at?: string; firstDeltaAt?: string; channel?: 'voice' | 'task'; name?: string; id?: string; workId?: string; source?: string; done?: boolean; toolBoundary?: boolean; input?: unknown; output?: unknown; failed?: boolean; summary?: boolean; lightweight?: boolean; attachments?: DisplayAttachment[]; harness?: string; laneState?: string; relation?: LaneOrigin['relation'] | 'external-tool' };
const goalStateLabels: Readonly<Record<string, string>> = {
  resuming:'Resuming goal…',
  active:'Goal active', continuing:'Goal active', paused:'Goal paused',
  complete:'Goal achieved', completed:'Goal achieved', achieved:'Goal achieved',
  blocked:'Goal blocked', stalled:'Goal stalled', usage_limited:'Goal limit reached',
  budget_limited:'Goal limit reached', cap_hit:'Goal limit reached',
  uncertain:'Goal needs review', error:'Goal needs review',
  cancelled:'Goal cancelled', ended:'Goal ended', cleared:'Goal cleared',
};
type DigestWork = WorkSnapshot;
type DigestEntry = { remoteHost?:string; namespace?:string; workId:string; text:string; at:string; count:number; proposedRevision?:number; work?:DigestWork; error?:boolean };
type ToolKind = 'shell' | 'read' | 'search' | 'web' | 'edit' | 'agent' | 'other';
type HistoryPage = { from: number; to: number; hasMore: boolean; events: SDKEvent[] };
type TranscriptRow = { key: string; block: Block; work?: Block[] };
type ChatScrollAnchor = { kind:'user'|'assistant'; id?:string; at?:string; offset:number };
type ChatScrollSnapshot = { top:number; follow:boolean; anchor?:ChatScrollAnchor };
type CachedTranscript = { blocks: Block[]; chat?: SDKChat; scroll?:ChatScrollSnapshot };
const transcriptCache = new Map<string, CachedTranscript>();
const retainedChatViews = new Map<string, { restore: (view: ChisoSDKChat) => void; scroll:ChatScrollSnapshot }>();
const transcriptIdentity = (id:string,host='') => offlineStorageKey(JSON.stringify([BASE_PATH,host,id]));
const transcriptCacheKey = (id:string,host='') => offlineStorageKey(`muxterm-chat-transcript:v4:${JSON.stringify([host,id])}`);
const transcriptAliases = (id:string,host='') => [transcriptCacheKey(id,host),offlineStorageKey(`chat-transcript:v4:${JSON.stringify([BASE_PATH,host,id])}`,!host ? `muxterm-chat-transcript:v3:${id}` : undefined),offlineStorageKey(`chat-transcript:v3:${JSON.stringify([host,id])}`)];
onMissingChat(({id,host})=>{
  const identity=transcriptIdentity(id,host);
  transcriptCache.delete(identity);retainedChatViews.delete(identity);
  removeOfflineSnapshots(key => transcriptAliases(id,host).includes(key));
  if (isOfflineScopeConfirmed()) {
    for (const key of [...transcriptAliases(id,host),draftKey(id,'message',host),draftKey(id,'agent',host),pendingDraftKey(id,host)]) {
      draftCache.delete(key);pendingDraftMemory.delete(key);
      try {localStorage.removeItem(key);} catch { /* Storage unavailable. */ }
    }
  }
});
const retainedComposeAttachments = new Map<string, Attachment[]>();
const draftCache = new Map<string, string>();
const draftStorageFailures = new Set<string>();
const draftKey = (id: string, kind: 'message' | 'agent', host=chatHost(id)) => offlineStorageKey(`chat-draft:${kind}:${JSON.stringify([host,id])}`, !host ? `muxterm-chat-draft:${kind}:${id}` : undefined);
function readDraft(id: string, kind: 'message' | 'agent'): string {
  const key = draftKey(id, kind);
  if(draftCache.has(key))return draftCache.get(key)!;
  try { return localStorage.getItem(key) ?? ''; }
  catch { return draftCache.get(key) ?? ''; }
}
function writeDraft(id: string, kind: 'message' | 'agent', value: string) {
  if(isMissingChat(apiPathForHost(chatHost(id),`/api/sdk-chats/${encodeURIComponent(id)}`))) return;
  const key = draftKey(id, kind);
  draftCache.set(key, value);
  if (!hasOfflineIdentity()) {draftStorageFailures.add(key); return;}
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    if(hasOfflineIdentity())draftStorageFailures.delete(key);else draftStorageFailures.add(key);
  } catch {draftStorageFailures.add(key); /* Keep the newest text in this tab. */ }
}
type PendingDraftReceipt = { inputId:string; draft:string; superseded?:boolean; attachmentIds?:string[] };
const pendingDraftMemory = new Map<string, PendingDraftReceipt[]>();
const pendingDraftKey = (id:string,host=chatHost(id)) => offlineStorageKey(`pending-inputs:${JSON.stringify([host,id])}`, !host ? `chiso.chat.pending-inputs:${id}` : undefined);
function pendingDrafts(id:string): PendingDraftReceipt[] {
  if(pendingDraftMemory.has(pendingDraftKey(id)))return pendingDraftMemory.get(pendingDraftKey(id))!;
  try {
    const rows:unknown = JSON.parse(localStorage.getItem(pendingDraftKey(id)) || 'null');
    if (Array.isArray(rows)) return rows.filter((row):row is PendingDraftReceipt => !!row && typeof row.inputId === 'string' && typeof row.draft === 'string');
  } catch { /* memory fallback */ }
  return pendingDraftMemory.get(pendingDraftKey(id)) || [];
}
function savePendingDrafts(id:string, rows:PendingDraftReceipt[]) {
  if(isMissingChat(apiPathForHost(chatHost(id),`/api/sdk-chats/${encodeURIComponent(id)}`))) return;
  pendingDraftMemory.set(pendingDraftKey(id), rows.slice(-16));
  if (!hasOfflineIdentity()) return;
  try {
    if (rows.length) localStorage.setItem(pendingDraftKey(id), JSON.stringify(rows.slice(-16)));
    else localStorage.removeItem(pendingDraftKey(id));
  } catch { /* memory fallback */ }
}
window.addEventListener('storage',event=>{
  if(event.key){draftCache.delete(event.key);draftStorageFailures.delete(event.key);pendingDraftMemory.delete(event.key);}
  else {draftCache.clear();draftStorageFailures.clear();pendingDraftMemory.clear();}
});
function readTranscriptCache(id:string,host=''):CachedTranscript | undefined {
  const identity=transcriptIdentity(id,host);
  const memory=transcriptCache.get(identity);
  if(memory)return memory;
  for(const key of transcriptAliases(id,host)) {
    try {
      const parsed=readOfflineSnapshot<CachedTranscript>(key)?.value ?? JSON.parse(localStorage.getItem(key)||'null') as CachedTranscript|null;
      if(parsed && (!parsed.chat || parsed.chat.id===id && (parsed.chat.remoteHost||'')===host) && Array.isArray(parsed.blocks) && parsed.blocks.every(block=>
        (block.kind==='user'||block.kind==='assistant') && typeof block.text==='string' && Number.isSafeInteger(block.turn) && Number.isSafeInteger(block.key))) {
        transcriptCache.set(identity,parsed);
        while(transcriptCache.size>8)transcriptCache.delete(transcriptCache.keys().next().value!);
        return parsed;
      }
    } catch { /* A malformed legacy entry must not hide another valid version. */ }
  }
  return undefined;
}

import { icon } from '../lib/icons.js';
import { Archive, ArchiveRestore, ArrowUp, BookOpen, Bot, Check, CircleAlert, ChevronDown, ChevronRight, Clock, Copy, Ellipsis, ExternalLink, FileCode, FilePenLine, Folder, GitFork, Globe, Menu, MessageCircleQuestionMark, MessageSquare, Mic, Network, Pause, Pencil, Pin, PinOff, Play, RotateCcw, Search, Square, Target, Terminal, Trash2, Wrench, type IconNode } from 'lucide';

type GoalDocument = { nativeGoal?:{condition:string;state:string}; schema:number; chatId:string; harness:string; version:number; controlVersion:number; requestedRevision:number; appliedRevision:number; humanPaused:boolean; state:string; mode?:string; gap?:string; revisions:{revision:number;condition:string;provenance:string;at:string}[]; receipts:{humanIntent?:{source:string};id:string;action:string;revision:number;actor:string;status:string;detail?:string;objective?:string;proposalId?:string;evidence?:string[];at:string}[]; observations:{at:string;nativeId?:string;event:{type:string;goalState?:string;goalReason?:string;goalSummary?:string}}[] };

type Attachment = { localId: string; file: File; id?: string; kind?: string; preview?: string; error?: string; uploading: boolean };
@customElement('chiso-sdk-chat')
export class ChisoSDKChat extends LitElement {
  @property({attribute:false}) deferSettings = false;
  @property() sessionId = '';
  @property({ type:Boolean }) standalone = false;
  toggleUtilityPane() { this.setPaneMode(this.drawerOpen ? 'chat' : 'split'); }

  private popOutChat() {
    if (!this.chat || !/^[0-9a-f]{32}$/i.test(this.sessionId) || this.chat.id !== this.sessionId) return;
    this.closeChatMenu(true);
    this.chatActionError = openChatPopout({sessionId:this.sessionId, host:this.chat.remoteHost || chatHost(this.sessionId)});
  }

  private readonly flushPopoutDraft = (event: Event) => {
    const target = (event as CustomEvent<ChatReferenceTarget>).detail;
    if (target.sessionId !== this.activeSession || target.host !== (this.chat?.remoteHost || chatHost(this.activeSession))) return;
    this.flushDraft();
    this.flushAgentDraft();
  };

  private openMainApp() {
    this.flushDraft();
    this.flushAgentDraft();
    const url = new URL(window.location.href);
    if (window.__muxtermChatPopout) {
      window.__muxtermChatPopout();
      return;
    }
    url.searchParams.delete('view');
    window.location.assign(url.href);
  }
  @property({ type: Boolean, reflect: true, attribute: 'side-mode' }) sideMode = false;
  @property() sideParentId = '';
  @property() sideRemoteHost = '';
  @property() sideTabId = '';
  @property() initialSideDraft = '';
  @property({ attribute:false }) onSideChatCreated?: (tabId: string, chat: SDKChat) => void;
  @property({ type: Boolean, reflect: true }) compact = false;
  @query('.composer') private composerEl?: HTMLElement;
  @property({attribute:'remote-host'}) remoteHost?:string;
  @state() private chat?: SDKChat;
  @state() private workReferences: WorkReference[] = [];
  private workReferenceScope = '';
  private workReferenceTimer?: number;
  private workSubscriptions = new Map<string,() => void>();
  private workSources = new Map<string,{items:readonly WorkSnapshot[]; namespace:string; error:boolean}>();
  @state() private openPlanId = '';
  @state() private planLoading = false;
  private chatReferenceBindings = new Map<number, ChatReferenceBindings>();
  private pendingWorkNavigation?: {sessionId:string; id:string; host?:string; notice?:string; title?:string; goalRevision?:number};
  @state() private goalDocument?: GoalDocument;
  @state() private goalNotice = '';
  @state() private commandNotice = '';
  @state() private commandFailed = false;
  @state() private commandPending = false;
  @state() private goalifyPending = false;
  @state() private goalifyError = '';
  private dismissedGoalifyKeys = new Set<string>();
  private commandGeneration = 0;
  @state() private slashSelection = 0;
  private slashDismissedFor = '';
  @state() private scheduledJob?: { name:string };
  @state() private blocks: Block[] = [];
  @state() private answeringQuestion = '';
  @state() private questionError = '';
  private questionErrorId = '';
  @state() private trajectory: SDKEvent[] = [];
  private agentHistorySignal?: AbortSignal;
  @state() private agentEvents: SDKEvent[] | null = null;
  @state() private agentHistoryError = '';
  @state() private selectedAgent = '';
  @state() private agentDraft = '';
  @state() private agentDraftHasContent = false;
  @state() private agentNotice = '';
  private agentNoticeFailed = false;
  @state() private recoveryRequired = false;
  @state() private recoveryPending = false;
  @state() private recoveryError = '';
  private recoveryErrorDetail = '';
  @state() private draft = '';
  @state() private draftHasContent = false;
  @state() private error = '';
  @state() private missingChat = false;
  private unsubscribeMissing?: () => void;
  @state() private startingSideChat = false;
  @state() private sideCreationUncertain = false;
  private sideCreationId = '';
  private sideCreationHost = '';
  @state() private sideSelection?: SideChatSelection;
  @state() private clipboardError = '';
  @state() private amplifierVision?: boolean;
  @state() private editingKey = 0;
  @state() private editDraft = '';
  @state() private editDraftHasContent = false;
  @state() private actionPending = false;
  @state() private copiedKey = 0;
  @state() private busy = false;
  // Replay rebuilds the same ownership as live delivery. A late total never belongs to the newest turn by default.
  private turnUsage = new Map<number, TurnUsage>();
  private turnModels = new Map<number, string[]>();
  private generationTurns = new Map<string, number>();
  private stopRequests = new Map<number, StopRequest>();
  @state() private stopping = false;
  @state() private drawerOpen = false;
  private drawerMounted = false;
  private drawerMotion = false;
  @state() private restoringView = false;
  private workDigest = new Map<string, DigestEntry>();
  private workDigestTimer?: number;
  private workReturnFocus?: HTMLElement;
  @state() private mobileWorkDetail = false;
  @state() private openWorkTitle = '';
  @state() private chatMenuOpen = false;
  @state() private continuationOpen = false;
  @state() private movingChat = false;
  @state() private renameChatOpen = false;
  @state() private renameChatDraft = '';
  @state() private chatActionError = '';
  @state() private previewFocused = false;
  @state() private utilityOverlay = false;
  @state() private drawerWidth = 0;
  private resizingDrawer = false;
  @state() private attachments: Attachment[] = [];
  @state() private dropActive = false;
  @state() private settingsPending = true;
  @state() private queuedSend?: { id:string; target:string; draft:string; attachments:Attachment[]; kind:'user' | 'steer'; harness:string; generation?:string; selection?:Record<string,string> };
  @state() private queuedNotice = '';
  @state() private queuedSide?: {target:string;draft:string};
  private sideCreationKey() { return `side:${this.sideStartTarget()}`; }
  private sideStartTarget() { return JSON.stringify([this.sideRemoteHost,this.sideParentId,this.sideTabId]); }
  private settingsControl() { return this.shadowRoot?.querySelector<ChisoSDKChatSettings>('chiso-sdk-chat-settings'); }
  private cancelQueuedSend(message = 'Queued send cancelled. Your draft is ready to edit.') {
    if (!this.queuedSend && !this.queuedSide) return;
    this.queuedSide = undefined; this.queuedSend = undefined; this.queuedNotice = message;
  }
  private async flushQueuedSend() {
    if (this.queuedSide) {
      const pending = this.queuedSide;
      if (pending.target !== this.sideStartTarget() || pending.draft !== this.flushDraft() || this.sessionId) { this.cancelQueuedSend(); return; }
      if (this.sideSelection && this.isConnected && navigator.onLine) { this.queuedSide = undefined; void this.startSideChat(pending.draft.trim()); }
      return;
    }
    const intent = this.queuedSend;
    if (!intent || !this.isConnected) return;
    if (intent.target !== this.chatPath(`/api/sdk-chats/${encodeURIComponent(this.activeSession)}`) ||
        this.sessionId !== this.activeSession || (!!intent.harness && intent.harness !== (this.chat?.harness || '')) ||
        intent.draft !== this.flushDraft() || intent.attachments.length !== this.attachments.length ||
        intent.attachments.some((a,i) => a !== this.attachments[i])) {
      this.cancelQueuedSend(); return;
    }
    if (intent.kind !== (this.busy ? 'steer' : 'user') || (intent.generation && intent.generation !== this.turnGeneration)) {
      this.cancelQueuedSend('The running turn changed. Review your draft and send again.'); return;
    }
    const control = this.settingsControl();
    const admission = control?.admission;
    if (!admission) {
      // Provider catalogs are previews; confirm the effective saved selection
      // before a preview read can authorize this queued input.
      if (navigator.onLine && control?.requiresEffectiveConfirmation) control.requestReady();
      return;
    }
    if (!navigator.onLine || this.stopPending() || this.continuationOpen || this.recoveryPending || this.submittingSessions.has(this.activeSession)) return;
    const current = this.settingsControl()?.intendedSelection;
    if (intent.selection && (!current || Object.entries(intent.selection).some(([key,value]) => current[key] !== value))) {
      this.cancelQueuedSend('Chat settings changed. Review the controls and send again.'); return;
    }
    this.queuedSend = undefined; this.queuedNotice = '';
    await this.send(intent, admission);
  }
  @state() private voiceAvailable = false;
  @state() private voiceState: SDKVoiceState = 'idle';
  @state() private voiceStartedAt = 0;
  @state() private voiceEntries: VoiceEntry[] = [];
  @state() private voiceError = '';
  @state() private voiceStartPending = false;
  @state() private dictationActive = false;
  @state() private dictationError = '';
  private dictationCapture?: ComposerDictationCapture;
  private dictationBase = '';
  private unsubscribeDictation?: () => void;
  private unsubscribeVoice?: () => void;
  private unsubscribeVoiceLevels?: () => void;
  private readonly onVoiceSettingsApplied = (event: Event) => {
    const status = (event as CustomEvent<{ enabled: boolean; restartRequired: boolean }>).detail;
    this.voiceAvailable = status.enabled && !status.restartRequired;
    this.voiceError = '';
  };
  @state() private showScrollBottom = false;
  private dragDepth = 0;
  private stream?: EventSource;
  private reconnectTimer?: number;
  private cacheTimer?: number;
  private workTimer?: number;
  private draftTimer?: number;
  private pendingDraft?: string;
  private agentDraftTimer?: number;
  private pendingAgentDraft?: string;
  private streamCursor = 0;
  private reconnectFailures = 0;
  private streamOpenedAt = 0;
  @state() private reconnectFailed = false;
  private idleSuspended = false;
  private lastActivationAt = Date.now();
  private historyAbort?: AbortController;
  private historyEpoch = 0;
  private activeSession = '';
  private draftRevisions = new Map<string, number>();
  private submittingSessions = new Set<string>();
  private historyFrom = 0;
  private historyTo = 0;
  @state() private hasOlder = false;
  @state() private loadingOlder = false;
  @state() private loadingDetails = false;
  @state() private detailsError = '';
  private detailsDeferred = false;
  private loadedEvents: SDKEvent[] = [];
  private liveEvents: SDKEvent[] = [];
  private detailsLoaded = false;
  private replaying = false;
  private fillingRecent = false;
  private restoringScroll = false;
  private historyUserInteracted = false;
  private olderTask?: Promise<boolean>;
  private rowHeights = new Map<string, number>();
  private observedRows = new Set<HTMLElement>();
  private rowsCache?: { blocks: Block[]; workingTurn?: number; rows: TranscriptRow[] };
  private scrollFadeBody?: HTMLElement;
  private readonly scrollFadeObserver = new ResizeObserver(() => this.updateScrollFade());
  @state() private visibleStart = 0;
  @state() private visibleEnd = 0;
  private rowObserver = new ResizeObserver(entries => {
    let changed = false;
    for (const entry of entries) {
      const row = entry.target as HTMLElement;
      const key = row.dataset.rowKey;
      if (!key) continue;
      const style = getComputedStyle(row);
      const height = (entry.borderBoxSize?.[0]?.blockSize ?? row.offsetHeight) + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
      const previous = this.rowHeights.get(key);
      if (previous === undefined || Math.abs(previous - height) > .5) { this.rowHeights.set(key, height); changed = true; }
    }
    if (changed) {
      const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
      if (body && this.transcriptRows().length > 80) this.updateWithScrollAnchor(body, () => this.requestUpdate());
      else this.requestUpdate();
    }
  });
  private unsubscribeChats?: () => void;
  private parsers = new Map<string, MarkdownStream>();
  private preventFileNavigation = (event: DragEvent) => { if (this.hasFiles(event)) event.preventDefault(); };
  private readonly stopVoiceOnEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.voiceState !== 'idle') {
      event.preventDefault();
      sdkVoiceCall.stop();
    }
  };
  private resetDrop = () => { this.dragDepth = 0; this.dropActive = false; };
  private workExpanded = new Set<number>();
  private workCollapsedWhileWorking = new Set<number>();
  private laneReportsExpanded = new Set<number>();
  private stepExpanded = new Set<string>();
  private turnStarted = new Map<number, number>();
  private turnFinished = new Map<number, number>();
  private unsuccessfulTurns = new Map<number, string>();
  private firstRecoveredBoundary?: number;
  private turnGeneration?: string;
  private currentTurn = 0;
  private nextBlockKey = 0;
  private turnStart = 0;
  private completedInputAnchors = new Map<string, number>();
  private pendingInputs = new Map<string, number>();
  private parentScrollTop = 0;
  static styles = css`
    ${workPlanStyles}
    .work-charms { display:flex; flex-wrap:wrap; gap:var(--ui-space-4); }
    .work-charm { display:inline-flex; align-items:center; flex-wrap:wrap; gap:var(--ui-space-2); max-width:100%; }
    .plan-trigger::part(button) { gap:var(--ui-space-2); border-radius:var(--ui-radius-pill); }
    .work-charm[data-tone='attention'] .plan-trigger::part(button) { color:var(--ui-text); }
    .work-plan-dialog::part(surface) { display:flex; flex-direction:column; }
    .work-plan-popup { display:flex; flex-direction:column; min-height:0; padding:var(--ui-space-5); box-sizing:border-box; max-height:65dvh; }
    .work-plan-popup header,.work-plan-popup footer { display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-4); flex:none; }
    .work-plan-popup h2 { margin:0; font-size:var(--ui-content-font-size); }
    .work-plan-popup p { margin:var(--ui-space-3) 0; overflow-wrap:anywhere; }
    .work-plan-scroll { min-height:0; overflow:auto; overscroll-behavior:contain; }
    .work-plan-popup .plan { margin:0; padding:0; border:0; border-radius:0; background:none; }
    .work-plan-popup .plan-head { padding-bottom:var(--ui-space-3); }
    .work-plan-popup footer { padding-top:var(--ui-space-3); }
    .plan-work-status { color:var(--ui-text-muted); }
    .plan-next { white-space:pre-wrap; }
    @media(max-width:700px) {
      .plan-trigger::part(button),.work-plan-popup chiso-ui-button::part(button) { min-height:var(--ui-row-touch); }
      .work-plan-dialog::part(surface) { max-height:min(50dvh, calc(var(--ui-sheet-viewport-height,100dvh) * .5)); }
      .work-plan-popup { max-height:calc(min(50dvh, var(--ui-sheet-viewport-height,100dvh) * .5) - var(--ui-space-5) - env(safe-area-inset-bottom)); padding-bottom:calc(var(--ui-space-5) + env(safe-area-inset-bottom)); }
    }
    ${subtleScrollbars}
    ${utilityPaneMotion}
    ${scrollEdgeFadeStyles}
    :host([side-mode]) .chat-screen-header { display:none; }
    :host { position:absolute; inset:0; z-index:var(--ui-z-screen); display:flex; flex-direction:column; background:var(--ui-surface-base); color:var(--ui-text); font:var(--ui-content-font-size)/1.55 var(--ui-content-font-family); }
    .chat-screen-header { --ui-screen-header-background:transparent; }
    .chat-screen-header.utility-overlay-header { --ui-screen-header-gap:var(--ui-space-3); }
    .chat-screen-header.with-utility { --ui-screen-header-padding-right:var(--ui-space-5); }
    .topbar-actions { display:flex; align-items:center; gap:var(--ui-space-4); }
    .chat-actions-wrap { position:relative; display:flex; align-items:center; }
    .chat-action-error { padding:var(--ui-space-3) var(--ui-space-5); }
    .chat-action-dialog { box-sizing:border-box; padding:var(--ui-space-7); background:var(--ui-surface-overlay); color:var(--ui-text); font:var(--ui-text-md)/1.5 var(--ui-font-sans); }
    .chat-action-dialog h2 { margin:0 0 var(--ui-space-4); font-size:var(--ui-text-xl); }
    .chat-action-dialog p { margin:0 0 var(--ui-space-6); color:var(--ui-text-muted); }
    .chat-action-dialog-actions { display:flex; justify-content:flex-end; gap:var(--ui-space-3); margin-top:var(--ui-space-6); }
    @media (display-mode: window-controls-overlay) {
      .chat-screen-header chiso-ui-button { -webkit-app-region:no-drag; }
    }
    .breadcrumbs { min-width:0; flex:1; }
    .agent-history-error { align-self:center; width:calc(100% - var(--ui-space-11)); max-width:var(--ui-chat-transcript-width); margin:var(--ui-space-5) auto 0; }
    .delegate-card { display:block; width:100%; max-width:var(--ui-chat-delegate-card-width); }
    .delegate-card chiso-ui-status-badge { min-height:0; padding:var(--ui-space-1) var(--ui-space-3); }
    .delegate-duration { font:var(--ui-text-xs) var(--ui-font-sans); font-variant-numeric:tabular-nums; }
    @media(max-width:560px) { .delegate-duration { display:none; } }
    .agent-chat { max-width:var(--ui-chat-transcript-width); width:100%; align-self:center; }
    .agent-chat .instruction { padding:var(--ui-space-5) var(--ui-space-6); border-radius:var(--ui-radius-2xl) var(--ui-radius-sm) var(--ui-radius-2xl) var(--ui-radius-2xl); background:color-mix(in srgb,var(--ui-accent) 16%,var(--ui-surface-base)); margin:var(--ui-space-5) 0 var(--ui-space-8) auto; max-width:82%; white-space:pre-wrap; }
    .agent-chat .reply { padding:var(--ui-space-5) var(--ui-space-6); border-radius:var(--ui-radius-sm) var(--ui-radius-2xl) var(--ui-radius-2xl) var(--ui-radius-2xl); background:var(--ui-surface-raised); white-space:pre-wrap; }
    .agent-chat .reply pre { white-space:pre-wrap; overflow-wrap:anywhere; }
    .agent-step { margin:var(--ui-space-5) 0; padding:var(--ui-space-5) var(--ui-space-5); border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg); background:var(--ui-surface-raised); }
    .agent-step pre { margin:var(--ui-space-3) 0 0; max-height:var(--ui-chat-agent-step-max-height); overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; font:var(--ui-content-font-size)/1.5 var(--ui-font-mono); }
    .agent-history-error + .body { margin-top:var(--ui-space-5); }
    h1 { font-size:var(--ui-content-font-size); margin:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    button { font:inherit; cursor:pointer; }
    .pane-controls { display:inline-flex; align-items:center; flex:none; }
    .chat-title { display:flex; flex:1; align-items:center; gap:var(--ui-space-3); min-width:0; overflow:hidden; }
    .chat-title h1 { min-width:0; }
    .operator-crumb { display:inline-flex; flex:none; color:var(--ui-text-muted); }
    .chat-title small { display:block; color:var(--ui-text-muted); font-size:var(--ui-content-font-size); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .layout { overflow-x:clip; display:grid; grid-template-columns:minmax(0,1fr) auto; grid-template-rows:auto minmax(0,1fr); flex:1; min-height:0; position:relative; }
    .chat-screen-header { grid-column:1; grid-row:1; }
    .layout > .chat { grid-column:1; grid-row:2; min-height:0; }
    @media(min-width:768px) { .layout { container-type:inline-size; } .chat-screen-header { --ui-screen-header-available-width:100cqw; } }
    .layout.preview-focused > .chat-screen-header, .layout.utility-overlay > .chat-screen-header, .layout.utility-overlay > .chat { grid-column:1 / -1; }
    .layout.preview-focused .chat { display:none; }
    .layout.preview-focused .drawer { grid-column:1 / -1; grid-row:2; width:100%; flex:1; border-left:0; height:100%; margin-top:0; --wco-right-inset:0px; }
    .layout.preview-focused .drawer-resizer { display:none; }
    /* If navigation leaves insufficient room for two control groups, utility
       owns the body below the shared header instead of covering its actions. */
    .layout.utility-overlay .drawer { position:relative; grid-column:1 / -1; grid-row:2; width:100%; height:100%; margin-top:0; margin-right:0; --wco-right-inset:0px; translate:100% 0; transition:translate var(--ui-motion-fast) ease, visibility var(--ui-motion-fast) allow-discrete; }
    .layout.utility-overlay .drawer[data-open] { translate:0; }
    .layout.utility-overlay .drawer-resizer { display:none; }
    @starting-style { .layout.utility-overlay .drawer[data-open] { translate:100% 0; } }
    @media(prefers-reduced-motion:reduce) { .layout.utility-overlay .drawer { transition:none; } }
    .chat { container-type:inline-size; container-name:chat-column; position:relative; flex:1; min-width:0; display:flex; flex-direction:column; background-color:var(--ui-chat-backdrop-color); }
    .chat::before { content:''; position:absolute; inset:0; pointer-events:none; background:var(--ui-chat-art-ink); mask:var(--ui-chat-backdrop-mask) 0 0/var(--ui-chat-backdrop-tile-size) var(--ui-chat-backdrop-tile-size) repeat; }
    .chat > * { position:relative; }
    :host([side-mode]) .chat { background-color:var(--ui-surface-base); }
    :host([side-mode]) .chat::before { display:none; }
    .body { flex:1; min-height:0; overflow:auto; padding:var(--ui-space-10) var(--ui-space-8) var(--ui-space-11); display:flex; flex-direction:column; scrollbar-width:none; overflow-anchor:none; }
    .side-empty { justify-content:center; text-align:center; }
    .side-empty h2 { margin:0 0 var(--ui-space-2); font:600 var(--ui-text-lg)/1.35 var(--ui-font-sans); }
    .side-empty p { margin:0; color:var(--ui-text-muted); }
    .body::-webkit-scrollbar { display:none; }
    .scroll-bottom-row { position:relative; z-index:var(--ui-z-local); height:0; }
    .scroll-bottom { position:absolute; left:50%; bottom:var(--ui-space-5); transform:translateX(-50%); }
    .scroll-bottom::part(button) { border-radius:var(--ui-radius-pill); background:var(--ui-surface-raised); box-shadow:var(--ui-shadow-menu); }
    .scroll-bottom::part(button):hover { background:var(--ui-surface-hover); }
    .virtual-spacer { width:var(--ui-divider-thickness); flex:none; pointer-events:none; }
    .block { max-width:var(--ui-chat-transcript-width); width:100%; align-self:center; margin-bottom:var(--ui-space-8); box-sizing:border-box; }
    .block.user { margin-bottom:calc(var(--ui-control-sm) + var(--ui-space-8)); }
    .block.assistant,.work-assistant { --ui-text:var(--ui-chat-assistant-text); padding:var(--ui-space-5) var(--ui-space-6); border:1px solid var(--ui-border); border-radius:var(--ui-radius-sm) var(--ui-radius-2xl) var(--ui-radius-2xl) var(--ui-radius-2xl); background:var(--ui-chat-assistant-surface); color:var(--ui-chat-assistant-text); }
    .block.assistant { position:relative; margin-bottom:calc(var(--ui-control-sm) + var(--ui-space-8)); }
    .block.assistant:has(chiso-chat-visualization[mode="wide"]) { max-width:min(var(--ui-chat-visualization-wide-width),100%); }
    .block.work { margin-bottom:var(--ui-space-7); }
    .work-stream { display:flex; align-items:center; gap:var(--ui-space-4); min-height:var(--ui-chat-activity-row-height); color:var(--ui-text-muted); font-size:var(--ui-text-lg); }
    .work-stream .activity-label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .work-stream .pulse { width:var(--ui-chat-pulse-size); height:var(--ui-chat-pulse-size); flex:none; border-radius:50%; background:var(--ui-accent); animation:activity-pulse 1.35s ease-in-out infinite; }
    .work-disclosure > summary { display:flex; align-items:center; gap:var(--ui-space-4); min-height:var(--ui-chat-activity-row-height); padding:0 0 var(--ui-space-4); border-bottom:1px solid color-mix(in srgb,var(--ui-border) 58%,transparent); color:var(--ui-text-muted); font-size:var(--ui-text-lg); list-style:none; cursor:pointer; }
    .work-disclosure .activity-label { flex:none; }
    .work-disclosure .activity-preview { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .work-disclosure > summary > svg { flex:none; }
    .work-disclosure .pulse { width:var(--ui-chat-pulse-size); height:var(--ui-chat-pulse-size); flex:none; border-radius:50%; background:var(--ui-accent); box-shadow:0 0 0 3px color-mix(in srgb,var(--ui-accent) 14%,transparent); animation:activity-pulse 1.35s ease-in-out infinite; }
    @keyframes activity-pulse { 50% { opacity:.35; transform:scale(.7); } }
    @media (prefers-reduced-motion:reduce) { .work-disclosure .pulse,.work-stream .pulse { animation:none; } }
    .work-disclosure > summary::-webkit-details-marker { display:none; }
    .work-disclosure > summary:focus-visible { outline:2px solid var(--ui-accent); outline-offset:2px; border-radius:var(--ui-radius-sm); }
    .work-disclosure > summary svg { opacity:.7; transition:transform .15s ease; }
    .work-disclosure[open] > summary svg { transform:rotate(180deg); }
    .work-items { padding:var(--ui-space-5) 0 var(--ui-space-1); }
    .interjection-entry { margin:var(--ui-space-4) 0 var(--ui-space-5); }
    .work-item { margin-bottom:var(--ui-space-3); }
    .voice-work { display:flex; align-items:flex-start; gap:var(--ui-space-4); margin:var(--ui-space-3) 0; color:var(--ui-text-muted); font-size:var(--ui-text-lg); line-height:1.5; }
    .voice-work .work-icon { margin-top:var(--ui-space-1); }
    .voice-work strong { color:var(--ui-text); font-weight:600; }
    .voice-work span:last-child { min-width:0; overflow-wrap:anywhere; }
    .work-passage { margin:0 0 var(--ui-space-5); color:var(--ui-text-muted); font-size:var(--ui-text-lg); line-height:1.55; overflow-wrap:anywhere; }
    .work-passage > :first-child { margin-top:0; }
    .work-passage > :last-child { margin-bottom:0; }
    .work-passage .md-p { margin:0 0 var(--ui-space-4); }
    .work-passage .md-h { margin:var(--ui-space-4) 0 var(--ui-space-3); font-size:var(--ui-text-lg); line-height:1.45; color:var(--ui-text); }
    .work-passage .md-ul,.work-passage .md-ol { margin:var(--ui-space-3) 0; padding-left:var(--ui-space-7); }
    .work-passage .md-pre { max-width:100%; overflow:auto; padding:var(--ui-space-4) var(--ui-space-4); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); }
    .work-passage .md-code { font:var(--ui-text-lg) var(--ui-font-mono); }
    .work-current-tool { display:flex; align-items:center; gap:var(--ui-space-4); min-height:var(--ui-chat-tool-row-height); overflow:hidden; color:var(--ui-text-muted); font-size:var(--ui-text-lg); }
    .work-current-tool .work-line { flex:1; }
    .work-current-tool.failed { color:var(--ui-danger); }
    .user { position:relative; display:flex; flex-direction:column; align-items:flex-end; }
    .bubble { max-width:min(82%,var(--ui-chat-bubble-width)); padding:var(--ui-space-5) var(--ui-space-6); border-radius:var(--ui-radius-2xl) var(--ui-radius-sm) var(--ui-radius-2xl) var(--ui-radius-2xl); background:var(--ui-chat-user-surface); white-space:pre-wrap; overflow-wrap:anywhere; font-size:var(--ui-text-lg); line-height:1.55; }
    .bubble img { display:block; max-width:min(100%,var(--ui-chat-inline-image-width)); max-height:var(--ui-chat-inline-image-height); border-radius:var(--ui-radius-lg); margin-top:var(--ui-space-4); object-fit:contain; }
    .bubble a { display:block; margin-top:var(--ui-space-4); color:var(--ui-accent); }
    .lane-report-table { box-sizing:border-box; width:100%; max-width:var(--ui-chat-report-width); min-width:0; overflow:hidden; border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); }
    .chat-message-card.operator-to-lane { background:color-mix(in srgb,var(--ui-accent) 7%,var(--ui-surface-raised)); }
    .chat-message-card.lane-to-lane { background:color-mix(in srgb,var(--ui-success) 8%,var(--ui-surface-raised)); }
    .chat-message-card.lane-to-operator { background:color-mix(in srgb,var(--ui-message-lane-to-operator) 8%,var(--ui-surface-raised)); }
    .linked-chat-message { box-sizing:border-box; width:100%; min-width:0; }
    .work-items > .linked-chat-message + .linked-chat-message { margin-top:var(--ui-space-5); }
    .linked-chat-sender { margin-bottom:var(--ui-space-3); font-size:var(--ui-content-font-size); }
    .linked-chat-sender .md-chat-link:focus-visible { outline:2px solid var(--ui-accent); outline-offset:2px; }
    .linked-chat-body { --ui-text:var(--ui-chat-assistant-text); box-sizing:border-box; padding:var(--ui-space-5) var(--ui-space-6); border:1px solid var(--ui-border); border-radius:var(--ui-radius-sm) var(--ui-radius-2xl) var(--ui-radius-2xl) var(--ui-radius-2xl); background:var(--ui-chat-assistant-surface); color:var(--ui-chat-assistant-text); font-size:var(--ui-text-lg); line-height:1.55; overflow-wrap:anywhere; }
    .chat-message-card.external-tool { background:color-mix(in srgb,var(--ui-message-external) 8%,var(--ui-surface-raised)); }
    .chat-message-card .lane-report-toggle { gap:var(--ui-space-5); }
    .chat-message-mark { display:grid; place-items:center; flex:none; width:var(--ui-icon-lg); height:var(--ui-icon-lg); border-radius:var(--ui-radius-md); background:var(--ui-surface-hover); color:var(--ui-text-muted); }
    .chat-message-card.operator-to-lane .chat-message-mark { color:var(--ui-accent); }
    .chat-message-card.lane-to-lane .chat-message-mark { color:var(--ui-success); }
    .chat-message-card.lane-to-operator .chat-message-mark { color:var(--ui-message-lane-to-operator); }
    .chat-message-card.chat-to-chat .chat-message-mark { color:var(--ui-text); }
    .chat-message-card.external-tool .chat-message-mark { color:var(--ui-message-external); }
    .chat-message-card .lane-report-meta { margin-top:var(--ui-space-2); }
    .lane-report-row { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,var(--ui-lane-progress-column-width)) var(--ui-lane-action-column-width); min-height:var(--ui-lane-report-row-height); align-items:center; }
    .lane-report-row:hover,.lane-report-table.expanded .lane-report-row { background:var(--ui-surface-hover); }
    .lane-report-toggle { display:flex; width:100%; min-width:0; height:100%; }
    .lane-report-toggle::part(button) { min-height:var(--ui-row-touch); justify-content:flex-start; gap:var(--ui-space-4); border:0; border-radius:0; padding:var(--ui-space-5); text-align:left; white-space:normal; }
    .lane-report-chevron { display:inline-flex; flex:none; color:var(--ui-text-muted); transition:transform .15s; }
    .lane-report-table.expanded .lane-report-chevron { transform:rotate(90deg); }
    .lane-report-primary { display:block; min-width:0; flex:1; }
    .lane-report-title { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--ui-content-font-size); font-weight:600; }
    .lane-report-meta { display:flex; align-items:center; gap:var(--ui-space-4); margin-top:var(--ui-space-1); white-space:nowrap; font-size:var(--ui-content-font-size); }
    .lane-report-harness { color:var(--ui-text-muted); }
    .lane-report-preview { min-width:0; padding:var(--ui-space-5) var(--ui-space-5); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--ui-text-muted); font-size:var(--ui-content-font-size); }
    .lane-report-open-cell { display:grid; place-items:center; padding:var(--ui-space-3) var(--ui-space-5) var(--ui-space-3) var(--ui-space-2); }
    .lane-report-detail { min-width:0; padding:var(--ui-space-5) var(--ui-space-5) var(--ui-space-5) var(--ui-space-9); border-top:1px solid var(--ui-border); background:color-mix(in srgb,var(--ui-surface-hover) 55%,var(--ui-surface-raised)); color:var(--ui-text); font-size:var(--ui-content-font-size); line-height:1.6; overflow-wrap:anywhere; }
    .lane-report-detail > :first-child,.lane-report-detail .md-p:first-child { margin-top:0; }
    .lane-report-detail > :last-child,.lane-report-detail .md-p:last-child { margin-bottom:0; }
    .lane-report-detail .md-p { margin:0 0 var(--ui-space-4); }
    .input-message-detail .md-p { margin:0; }
    .lane-report-detail .md-h { margin:var(--ui-space-5) 0 var(--ui-space-3); font-size:var(--ui-content-font-size); line-height:1.3; }
    .lane-report-detail .md-ul,.lane-report-detail .md-ol { margin:var(--ui-space-3) 0 var(--ui-space-4); padding-left:var(--ui-space-7); }
    .lane-report-detail .md-li { margin:var(--ui-space-2) 0; }
    .lane-report-detail .md-code { padding:var(--ui-space-px) var(--ui-space-2); border-radius:var(--ui-radius-sm); background:var(--ui-surface-hover); font:var(--ui-content-font-size) var(--ui-font-mono); }
    .lane-report-detail .md-pre { box-sizing:border-box; max-width:100%; padding:var(--ui-space-4); background:var(--ui-surface-base); font:var(--ui-content-font-size)/1.45 var(--ui-font-mono); }
    .lane-report-detail .md-pre code { white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word; }
    .lane-report-detail .md-quote { margin:var(--ui-space-4) 0; padding-left:var(--ui-space-4); border-left:2px solid var(--ui-border); color:var(--ui-text-muted); }
    .lane-report-detail .md-link { color:var(--ui-accent); text-decoration:underline; text-underline-offset:2px; }
    .lane-report-detail .md-link,.lane-report-detail .md-code { overflow-wrap:anywhere; word-break:break-word; }
    .lane-report-detail .md-img { max-width:100%; max-height:var(--ui-lane-media-height); object-fit:contain; }
    .lane-report-detail .md-tablewrap { max-width:100%; min-width:0; overflow:auto; }
    .lane-report-detail .md-table { width:100%; table-layout:fixed; border-collapse:collapse; }
    .lane-report-detail .md-th,.lane-report-detail .md-td { padding:var(--ui-space-2) var(--ui-space-4); border:1px solid var(--ui-border); overflow-wrap:anywhere; }
    @media(max-width:560px) { .lane-report-row { grid-template-columns:minmax(0,1fr) var(--ui-control-lg); } .lane-report-preview { display:none; } .lane-report-toggle::part(button) { gap:var(--ui-space-2); padding-left:var(--ui-space-4); padding-right:var(--ui-space-4); } .lane-report-open-cell { padding:0; } }
    @media(prefers-reduced-motion:reduce) { .lane-report-chevron { transition:none; } }
    .message-actions { display:flex; align-items:center; gap:var(--ui-space-2); margin-top:var(--ui-space-3); min-height:var(--ui-chat-activity-row-height); opacity:0; transition:opacity .12s ease; }
    .user .message-actions { position:absolute; top:100%; right:0; margin-top:var(--ui-space-2); justify-content:flex-end; }
    .assistant .message-actions { position:absolute; top:100%; left:0; margin-top:var(--ui-space-2); }
    .block:hover .message-actions,.block:focus-within .message-actions { opacity:1; }
    .message-actions chiso-ui-button { --ui-text:var(--ui-text-muted); }
    .message-actions .sr-only { ${visuallyHidden} }
    .message-time { margin-left:var(--ui-space-3); color:var(--ui-text-muted); font-size:var(--ui-text-lg); font-variant-numeric:tabular-nums; white-space:nowrap; }
    .user .message-time { order:-1; margin:0 var(--ui-space-3) 0 0; }
    .message-edit { box-sizing:border-box; width:min(82%,var(--ui-chat-bubble-width)); padding:var(--ui-space-5); border:1px solid var(--ui-border); border-radius:var(--ui-radius-2xl) var(--ui-radius-sm) var(--ui-radius-2xl) var(--ui-radius-2xl); background:var(--ui-surface-raised); }
    .message-edit .textarea-sizing { width:100%; min-height:var(--ui-chat-edit-min-height); max-height:var(--ui-chat-edit-max-height); }
    .message-edit textarea,.message-edit .textarea-mirror { min-height:var(--ui-chat-edit-min-height); max-height:var(--ui-chat-edit-max-height); }
    .message-edit-controls { display:flex; justify-content:flex-end; gap:var(--ui-space-4); margin-top:var(--ui-space-4); }
    @media (hover:none) { .message-actions { opacity:1; } }
    @media (pointer:coarse) { .block.user,.block.assistant { margin-bottom:calc(var(--ui-control-lg) + var(--ui-space-8)); } }
    @media (prefers-reduced-motion:reduce) { .message-actions { transition:none; } }
    .speaker { color:var(--ui-text-muted); font-size:var(--ui-text-lg); font-weight:600; margin-bottom:var(--ui-space-5); text-transform:capitalize; }
    .text { color:var(--ui-text); font-size:var(--ui-text-lg); line-height:1.68; overflow-wrap:anywhere; }
    .text .md-p { margin:0 0 var(--ui-space-6); }
    .text .md-h { line-height:1.32; margin:var(--ui-space-8) 0 var(--ui-space-5); font-weight:650; color:var(--ui-text); }
    .text h1.md-h { font-size:var(--ui-content-heading-1); }
    .text h2.md-h { font-size:var(--ui-content-heading-2); }
    .text h3.md-h { font-size:var(--ui-content-heading-3); }
    .text h4.md-h, .text h5.md-h, .text h6.md-h { font-size:var(--ui-content-heading-4); }
    .text strong { color:var(--ui-text); font-weight:700; }
    .text .md-code { padding:var(--ui-inline-code-padding-block) var(--ui-inline-code-padding-inline); border:1px solid var(--ui-border); border-radius:var(--ui-radius-sm); background:var(--ui-surface-raised); font:var(--ui-content-heading-4)/1.4 var(--ui-font-mono); }
    .text .md-pre { box-sizing:border-box; max-width:100%; overflow:auto; margin:0 0 var(--ui-space-7); padding:var(--ui-space-6) var(--ui-space-7); border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg); background:var(--ui-surface-raised); }
    .text .md-pre[data-lang]:not([data-lang=""])::before { content:attr(data-lang); display:block; margin:calc(-1 * var(--ui-space-2)) 0 var(--ui-space-5); color:var(--ui-text-muted); font:var(--ui-text-lg)/1.4 var(--ui-content-font-family); text-transform:uppercase; letter-spacing:.04em; }
    .text .md-pre code { color:inherit; font:var(--ui-text-lg)/1.6 var(--ui-font-mono); white-space:pre; }
    .text .md-pre[data-streaming] { border-bottom-color:var(--ui-accent); }
    .text .md-link { color:var(--ui-accent); text-decoration:underline; text-underline-offset:3px; }
    .text .citation-unavailable { color:var(--ui-text-muted); font-size:var(--ui-text-sm); white-space:nowrap; border-bottom:1px dotted currentColor; cursor:help; }
    :is(.text, .bubble, .work-charms) .md-work-badge { display:inline-flex; align-items:baseline; vertical-align:baseline; border-radius:var(--ui-radius-sm); background:color-mix(in srgb,var(--ui-accent) 10%,transparent); }
    :is(.text, .bubble, .work-charms) .md-work-link,
    .text .md-file-link::part(button) { box-sizing:border-box; display:inline-flex; align-items:baseline; gap:var(--ui-space-2); max-width:100%; margin:0; padding:0 var(--ui-space-3); color:var(--ui-accent); font-weight:650; line-height:max(1.2em,var(--ui-space-8)); text-decoration:none; }
    .md-work-status { display:inline-flex; flex:none; align-self:center; }
    :is(.text, .bubble, .work-charms) .md-work-badge { white-space:nowrap; }
    :is(.text, .bubble, .work-charms) .md-work-badge a { position:relative; margin:0; border-radius:inherit; }
    :is(.text, .bubble, .work-charms) .md-work-badge a:hover,
    .text .md-file-link::part(button):hover { background:color-mix(in srgb,var(--ui-accent) 14%,transparent); }
    :is(.text, .bubble, .work-charms) .md-work-badge a:focus-visible,
    .text .md-file-link::part(button):focus-visible { z-index:var(--ui-z-local); outline:var(--ui-space-1) solid var(--ui-accent); outline-offset:calc(-1 * var(--ui-space-1)); }
    :is(.text, .bubble, .work-charms) .md-work-owner { --chat-reference-background:transparent; position:relative; display:inline-flex; align-self:stretch; align-items:stretch; justify-content:center; min-width:var(--ui-space-8); color:var(--ui-accent); text-decoration:none; }
    :is(.text, .bubble, .work-charms) .md-work-owner::before { content:""; position:absolute; inset-inline-start:0; inset-block:var(--ui-space-3); width:var(--ui-divider-thickness); background:color-mix(in srgb,var(--ui-accent) 24%,transparent); pointer-events:none; }
    .work-notice-link { color:var(--ui-accent); font-weight:700; white-space:nowrap; text-decoration:underline; text-underline-offset:3px; }
    .work-notice-link:focus-visible { outline:2px solid var(--ui-accent); outline-offset:2px; }
    .text .linked-chat-sender .md-chat-link { align-items:center; gap:var(--ui-space-1); padding:var(--ui-space-px) var(--ui-space-2); font-size:var(--ui-text-md); line-height:1.2; }
    .text .linked-chat-sender .md-chat-link svg { display:block; flex:none; }
    .text .md-image-link { display:inline-block; max-width:100%; }
    .text .md-img { display:block; max-width:100%; max-height:min(var(--ui-media-preview-max-height),55vh); width:auto; height:auto; object-fit:contain; border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); }
    .text .md-ul, .text .md-ol { margin:0 0 var(--ui-space-6); padding-left:var(--ui-space-8); }
    .text .md-li { margin:var(--ui-space-3) 0; }
    .text .md-li .md-p { margin:0; }
    .text .md-quote { margin:0 0 var(--ui-space-6); padding-left:var(--ui-space-6); border-left:2px solid var(--ui-border); color:var(--ui-text-muted); }
    .work-disclosure .activity-preview { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .work-disclosure > summary > svg { flex:none; }
    .text .md-hr { margin:var(--ui-space-8) 0; border:0; border-top:1px solid var(--ui-border); }
    .text .md-tablewrap { max-width:100%; min-width:0; overflow-x:auto; margin:0 0 var(--ui-space-7); }
    .text .md-table { border-collapse:collapse; min-width:max(100%, var(--ui-chat-table-min-width)); }
    .text .md-th, .text .md-td { padding:var(--ui-space-4) var(--ui-space-5); border:1px solid var(--ui-border); text-align:left; vertical-align:top; overflow-wrap:break-word; word-break:normal; }
    .text .md-table .md-link, .text .md-table .md-code { overflow-wrap:break-word; }
    .text .md-th { background:var(--ui-surface-raised); }
    .text > :first-child { margin-top:0; }
    .text > :last-child { margin-bottom:0; }
    .work-assistant { margin:var(--ui-space-5) 0 var(--ui-space-7); }
    .tool-activity, .tool-entry { color:var(--ui-text-muted); font-size:var(--ui-text-lg); }
    .tool-activity > summary, .tool-entry > summary { display:flex; align-items:center; gap:var(--ui-space-4); min-height:var(--ui-chat-tool-row-height); list-style:none; cursor:pointer; }
    .tool-activity > summary::-webkit-details-marker, .tool-entry > summary::-webkit-details-marker { display:none; }
    .tool-activity > summary:focus-visible, .tool-entry > summary:focus-visible { outline:2px solid var(--ui-accent); outline-offset:2px; border-radius:var(--ui-radius-sm); }
    .tool-activity > summary:hover, .tool-entry > summary:hover { color:var(--ui-text); }
    .work-icon { display:inline-flex; align-items:center; justify-content:center; width:var(--ui-icon-sm); flex:none; }
    .work-line { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .work-chevron { display:inline-flex; flex:none; opacity:.65; transition:transform .15s ease; }
    .tool-activity[open] > summary .work-chevron, .tool-entry[open] > summary .work-chevron { transform:rotate(180deg); }
    .tool-activity { margin:var(--ui-space-3) 0 var(--ui-space-4); }
    .tool-activity-items { max-height:var(--ui-chat-tool-log-max-height); margin:var(--ui-space-1) 0 0 var(--ui-space-1); overflow:auto; overscroll-behavior:contain; }
    .tool-activity-items:focus-visible { outline:2px solid var(--ui-accent); outline-offset:-2px; border-radius:var(--ui-radius-sm); }
    .tool-entry > summary { padding-left:var(--ui-space-8); }
    .tool-entry-brief { display:flex; align-items:center; gap:var(--ui-space-4); min-height:var(--ui-chat-tool-row-height); padding-left:var(--ui-space-8); }
    .work-detail-note { margin-left:auto; color:var(--ui-text-muted); font-size:var(--ui-text-sm); white-space:nowrap; }
    .tool-entry.failed > summary { color:var(--ui-danger); }
    .tool-entry .detail { box-sizing:border-box; max-width:min(100%,var(--ui-chat-tool-detail-width)); margin:var(--ui-space-3) 0 var(--ui-space-5) var(--ui-space-8); padding:var(--ui-space-5) var(--ui-space-5) var(--ui-space-5); border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg); background:color-mix(in srgb,var(--ui-accent) 5%,var(--ui-surface-base)); }
    .tool-detail-title { color:var(--ui-text); font-size:var(--ui-text-lg); font-weight:600; }
    .detail-label { color:var(--ui-accent); font-weight:600; margin:var(--ui-space-4) 0 var(--ui-space-2); }
    .detail pre { margin:0; padding:var(--ui-space-4) var(--ui-space-5); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); white-space:pre-wrap; overflow-wrap:anywhere; max-height:var(--ui-chat-tool-detail-max-height); overflow:auto; color:var(--ui-text); font:var(--ui-text-lg)/1.5 var(--ui-font-mono); }
    .websearch-hint { margin:var(--ui-space-4) 0 0; color:var(--ui-text-muted); font-size:var(--ui-text-sm); line-height:1.5; }
    /* Offset the composer's text inset against the transcript's narrow-width gutter. */
    .composer-wrap { position:relative; padding:0 var(--ui-space-7) var(--ui-space-7); }
    .slash-menu { --ui-listbox-width:var(--ui-chat-content-width); }
    ${chatActivityStyles}
    ${buttonGroupStyles}
    .goal-notice { box-sizing:border-box; width:min(100%,var(--ui-chat-transcript-width)); margin:0 auto var(--ui-space-3); }
    .goal-refinement-choice { display:flex; align-items:center; flex-wrap:wrap; gap:var(--ui-space-3); margin-top:var(--ui-space-4); padding:var(--ui-space-4); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); font-size:var(--ui-text-sm); }
    .goal-refinement-choice span { flex:1; min-width:0; }
    .attachments { display:flex; flex-wrap:wrap; gap:var(--ui-space-4); padding:0 0 var(--ui-space-5); }
    .file-input { display:none; }
    .drop-overlay { position:absolute; inset:8px; z-index:var(--ui-z-drag-overlay); display:grid; place-items:center; border:2px dashed var(--ui-accent); border-radius:var(--ui-radius-xl); background:color-mix(in srgb,var(--ui-surface-base) 92%,transparent); color:var(--ui-text); font-size:var(--ui-text-2xl); pointer-events:none; }
    /* The border extends 15px beyond each 760px transcript edge so typed text aligns with replies. */
    .composer { box-sizing:border-box; width:min(100%,var(--ui-chat-transcript-width)); margin:auto; border:1px solid var(--ui-border); border-radius:var(--ui-radius-2xl); background:var(--ui-chat-composer-surface); padding:var(--ui-space-5) var(--ui-space-5) var(--ui-space-3); box-shadow:var(--ui-shadow-control); transition:border-color .15s,box-shadow .15s; }
    .composer-row { display:flex; }
    .composer-controls { container-type:inline-size; container-name:compose-controls; display:flex; align-items:center; gap:var(--ui-space-1); margin-top:var(--ui-space-2); min-height:var(--ui-control-md); }
    .composer-controls .attach-picker { width:var(--ui-control-md); height:var(--ui-control-md); }
    .composer-controls chiso-sdk-chat-settings { flex:0 1 auto; }
    .side-agent-name { flex:none; color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    @media(max-width:390px) { .side-agent-name { display:none; } }
    .composer-controls .dictation { width:var(--ui-control-md); height:var(--ui-control-md); margin-left:auto; }
    .composer-controls .dictation svg { display:block; }
    .composer-controls .dictation[pressed]::part(button) { color:var(--ui-accent); background:transparent; }
    .composer-controls .dictation[pressed]:hover::part(button) { background:var(--ui-surface-hover); }
    .composer-controls .dictation + .send { margin-left:0; }
    .composer-controls .send { width:var(--ui-control-md); height:var(--ui-control-md); margin-left:auto; }
    .composer-controls .send::part(button) { width:var(--ui-control-sm); height:var(--ui-control-sm); min-height:var(--ui-control-sm); margin:auto; border-radius:50%; }
    .textarea-sizing { position:relative; flex:1; min-width:0; min-height:var(--ui-chat-composer-min-height); max-height:var(--ui-composer-input-max-height); font:var(--ui-text-lg)/1.55 var(--ui-content-font-family); }
    textarea { display:block; width:100%; min-width:0; resize:none; border:0; outline:none; background:transparent; color:inherit; font:inherit; min-height:var(--ui-chat-composer-min-height); max-height:var(--ui-composer-input-max-height); padding:var(--ui-space-2) 0; box-sizing:border-box; overflow-y:auto; }
    .native-textarea-sizing textarea { field-sizing:content; height:auto; }
    .legacy-textarea-sizing textarea { position:absolute; inset:0; height:100%; min-height:0; max-height:none; }
    .textarea-mirror { box-sizing:border-box; width:100%; min-height:var(--ui-chat-composer-min-height); max-height:var(--ui-composer-input-max-height); padding:var(--ui-space-2) 0; visibility:hidden; white-space:pre-wrap; overflow-wrap:break-word; overflow-y:auto; }
    .native-textarea-sizing .textarea-mirror { display:none; }
    textarea::placeholder { color:var(--ui-text-muted); opacity:.8; }
    .voice-text { white-space:pre-wrap; overflow-wrap:anywhere; }
    .send-icon { display:grid; place-items:center; animation:send-icon-in .18s ease-out both; }
    @keyframes send-icon-in { from { opacity:0; } to { opacity:1; } }
    @media(pointer:coarse) {
      .composer-controls { min-height:var(--ui-control-lg); }
      .composer-controls .attach-picker,.composer-controls .send { width:var(--ui-control-lg); height:var(--ui-control-lg); }
      .composer-controls .dictation { width:var(--ui-control-lg); height:var(--ui-control-lg); }
      .composer-controls .send::part(button) { width:var(--ui-control-md); height:var(--ui-control-md); min-height:var(--ui-control-md); }
    }
    @media (prefers-reduced-motion:reduce) { .send-icon { animation:none; } }
    .status { color:color-mix(in srgb,var(--ui-warning) 70%,var(--ui-text)); font-size:var(--ui-content-font-size); }
    .drawer { position:relative; grid-column:2; grid-row:1 / span 2; z-index:var(--ui-z-drawer); flex:none; width:var(--utility-width); min-width:0; min-height:0; height:100%; margin-top:0; background:var(--ui-surface-raised); --utility-motion-width:var(--utility-width); }
    .drawer[data-restoring] { transition:none; }
    .drawer-resizer { position:absolute; left:0; top:0; bottom:0; }
    .text .md-file-link { max-inline-size:100%; vertical-align:baseline; font-family:inherit; }
    .text .md-file-link::part(button) { min-inline-size:0; min-height:0; justify-content:flex-start; background:color-mix(in srgb,var(--ui-accent) 10%,transparent); border:0; border-radius:var(--ui-radius-sm); font-family:inherit; font-size:inherit; }
    .md-file-icon { display:inline-flex; flex:none; align-self:center; }
    .md-file-label { min-width:0; overflow:hidden; text-overflow:ellipsis; }
    .md-file-line { flex:none; font-size:var(--ui-text-xs); font-variant-numeric:tabular-nums; }
    @media(max-width:767.98px) { .chat-screen-header,.chat-screen-header.with-utility { --ui-screen-header-width:100%; --ui-screen-header-padding-right:var(--ui-space-5); } }
    @media(max-width:767.98px) { .body { padding:var(--ui-space-8) var(--ui-space-6) var(--ui-space-9); } .composer-wrap { padding:0 var(--ui-space-5) var(--ui-space-5); } .drawer,.layout.preview-focused .drawer { box-sizing:border-box; display:flex; flex-direction:column; position:fixed; inset:0; z-index:var(--ui-z-sheet); width:100vw; height:100dvh; margin:0; border:0; box-shadow:var(--ui-shadow-side-strong); } .drawer chiso-sdk-utility { flex:1; min-height:0; height:auto; } .drawer-resizer { display:none; } .topbar-actions { gap:var(--ui-space-1); } .chat-screen-header .mobile-nav, .chat-screen-header .chat-menu-trigger, .chat-screen-header .pane-controls chiso-ui-button { width:var(--ui-control-lg); height:var(--ui-control-lg); } }
    @media(max-width:767.98px) { .layout .drawer,.layout.preview-focused .drawer,.layout.utility-overlay .drawer { ${mobileUtilityViewport} } }
    @container compose-controls (max-width:380px) {
      .side-agent-name { display:none; }
    }
    @container chat-column (max-width:340px) {
      /* Four horizontal insets yield space before labels or touch targets do.
         Six touch widths leave room for the longer access label at large text. */
      .composer-wrap {
        --compose-inset:clamp(var(--ui-space-1),calc((100cqi - 6 * var(--ui-control-lg) - var(--ui-space-4)) / 4),var(--ui-space-5));
        padding-inline:var(--compose-inset);
      }
      .composer { padding-inline:var(--compose-inset); }
    }
    dialog.work-detail-dialog { max-width:none; max-height:none; padding-inline:0; background:var(--ui-surface-base); color:var(--ui-text); animation:none; }
    dialog.work-detail-dialog::backdrop { background:var(--ui-backdrop); }
    .work-detail-return { flex:none; }
    .work-detail-return::part(button) { min-height:var(--ui-control-lg); padding:var(--ui-space-2) var(--ui-space-6); border:0; border-bottom:1px solid var(--ui-border); border-radius:0; background:var(--ui-surface-base); color:var(--ui-text); font-weight:650; }
  `;
  override connectedCallback() {
    super.connectedCallback();
    void this.updateComplete.then(() => { if (this.isConnected) this.observeScrollFade(); });
    window.addEventListener('pagehide',this.flushPageDrafts);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    document.addEventListener('pointerdown', this.onChatMenuOutsidePointer);
    document.addEventListener('keydown', this.onChatMenuEscape);
    window.addEventListener('focus', this.resumeConnection);
    window.addEventListener('online', this.onOnline); window.addEventListener('offline', this.onOffline);
    window.addEventListener('pageshow', this.resumeConnection);
    window.addEventListener('chiso-app-reconnected', this.resumeConnection);
    this.drawerResizeObserver.observe(this);
    this.nativeWindowControls?.addEventListener('geometrychange', this.onNativeGeometry);
    this.onNativeGeometry();
    window.addEventListener('keydown', this.stopVoiceOnEscape);
    window.addEventListener('dragover', this.preventFileNavigation);
    window.addEventListener('drop', this.preventFileNavigation);
    window.addEventListener('drop', this.resetDrop);
    window.addEventListener('dragend', this.resetDrop);
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener(chatPopoutOpening, this.flushPopoutDraft);
    window.addEventListener('storage', this.onDraftStorage);
    window.addEventListener('chiso-goal-changed', this.onGoalChanged);
    window.addEventListener('chiso-goal-reconnected', this.onGoalReconnected);
    const unsubscribeTranscript = voiceInputController.onTranscript(this.onDictationTranscript);
    const unsubscribeState = voiceInputController.onStateChange(() => {
      if (this.dictationCapture && !voiceInputController.activeComposerCapture()) {
        this.dictationCapture = undefined;
        this.dictationActive = false;
      }
      this.requestUpdate();
    });
    const unsubscribeError = voiceInputController.onError(message => {
      if (this.dictationCapture) {
        this.dictationError = message;
        this.dictationCapture = undefined;
        this.dictationActive = false;
      }
    });
    this.unsubscribeDictation = () => { unsubscribeTranscript(); unsubscribeState(); unsubscribeError(); };
    this.unsubscribeMissing=onMissingChat(({id,host})=>{
      if(id===this.sessionId && this.currentChatHost()===host) this.reconcileMissingChat();
    });
    this.unsubscribeChats = sdkChats.subscribe(() => {
      const host=this.currentChatHost();
      const updated = sdkChats.chats.find(chat => chat.id === this.sessionId && (chat.remoteHost || '')===host);
      if (updated) {
        this.chat = updated;
        this.recoveryRequired = updated.state === 'uncertain' && !updated.recoveryChecking;
      }
      this.syncWorkSubscriptions();
      this.requestUpdate();
    });
    this.unsubscribeVoice = sdkVoiceCall.subscribe(() => {
      const call = sdkVoiceCall.active;
      this.voiceState = call?.chatId === this.sessionId ? call.state : 'idle';
      this.voiceStartedAt = call?.chatId === this.sessionId ? call.startedAt : 0;
    });
    this.unsubscribeVoiceLevels = sdkVoiceCall.onLevels(levels => {
      if (sdkVoiceCall.active?.chatId === this.sessionId) this.updateVoiceLevels(levels);
    });
    window.addEventListener('chiso-voice-settings-applied', this.onVoiceSettingsApplied);
    this.connect();
    this.queueWorkReferencesRefresh();

    void fetchVoiceStatus().then(status => {
      this.voiceAvailable = status.enabled && !status.restartRequired;
    });
  }
  override disconnectedCallback() {
    if (this.workDigestTimer) window.clearTimeout(this.workDigestTimer);
    this.workDigestTimer = undefined;
    if (this.workReferenceTimer) window.clearTimeout(this.workReferenceTimer);
    this.workReferenceTimer = undefined;
    for (const unsubscribe of this.workSubscriptions.values()) unsubscribe();
    this.workSubscriptions.clear();
    window.removeEventListener('chiso-goal-changed', this.onGoalChanged);
    window.removeEventListener('chiso-goal-reconnected', this.onGoalReconnected);
    this.flushDraft();
    this.flushAgentDraft();
    this.stopDictation();
    this.unsubscribeDictation?.();
    this.retainChatView();
    window.removeEventListener('pagehide',this.flushPageDrafts);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    document.removeEventListener('pointerdown', this.onChatMenuOutsidePointer);
    document.removeEventListener('keydown', this.onChatMenuEscape);
    window.removeEventListener('focus', this.resumeConnection);
    window.removeEventListener('online', this.onOnline); window.removeEventListener('offline', this.onOffline);
    window.removeEventListener('pageshow', this.resumeConnection);
    window.removeEventListener('chiso-app-reconnected', this.resumeConnection);
    this.drawerResizeObserver.disconnect();
    this.nativeWindowControls?.removeEventListener('geometrychange', this.onNativeGeometry);
    window.removeEventListener('keydown', this.stopVoiceOnEscape);
    this.persistTranscriptCache();
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener(chatPopoutOpening, this.flushPopoutDraft);
    window.removeEventListener('storage', this.onDraftStorage);
    window.removeEventListener('dragover', this.preventFileNavigation);
    window.removeEventListener('drop', this.preventFileNavigation);
    window.removeEventListener('drop', this.resetDrop);
    window.removeEventListener('dragend', this.resetDrop);
    this.unsubscribeChats?.();
    this.historyEpoch++;
    this.historyAbort?.abort();
    this.stream?.close();
    this.unsubscribeVoice?.();
    this.unsubscribeVoice = undefined;
    this.unsubscribeVoiceLevels?.();
    window.removeEventListener('chiso-voice-settings-applied', this.onVoiceSettingsApplied);
    this.unsubscribeVoiceLevels = undefined;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.cacheTimer) clearTimeout(this.cacheTimer);
    if (this.workTimer) clearTimeout(this.workTimer);
    this.workTimer = undefined;
    this.rowObserver.disconnect();
    this.scrollFadeObserver.disconnect();
    this.scrollFadeBody = undefined;
    this.observedRows.clear();
    this.cancelQueuedSend();
    if (this.activeSession && this.attachments.length) retainedComposeAttachments.set(this.chatPath(`/api/sdk-chats/${encodeURIComponent(this.activeSession)}`, this.activeSession), this.attachments);
    this.attachments = [];
    this.activeSession = '';
    this.unsubscribeMissing?.();
    super.disconnectedCallback();
  }
  private readonly flushPageDrafts = () => {this.flushDraft();this.flushAgentDraft();this.persistTranscriptCache();};
  private readonly onVisibilityChange = () => {
    this.syncWorkTimer();
    if (!document.hidden) {
      this.requestUpdate();
      this.fitComposer(this.selectedAgent ? 'agent' : 'message');
      this.resumeConnection();
      return;
    }
    this.flushDraft();
    this.flushAgentDraft();
    this.persistTranscriptCache();
    this.idleSuspended = true;
    this.lastConnectionRetryAt = 0;
    this.historyEpoch++;
    this.historyAbort?.abort();
    this.stream?.close(); this.stream = undefined;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.reconnectFailures = 0;
    if (this.reconnectFailed) { this.reconnectFailed = false; this.error = ''; }
  };
  private readonly onDraftStorage = (event: StorageEvent) => {
    const id = this.activeSession;
    if (this.sideMode || !id || !event.key) return;
    const message = event.key === draftKey(id, 'message');
    const agent = event.key === draftKey(id, 'agent');
    if (!message && !agent) return;
    draftCache.delete(event.key);
    if (this.submittingSessions.has(id)) return;
    const value = readDraft(id, message ? 'message' : 'agent');
    if (message && this.pendingDraft === undefined) {
      this.draft = value;
      this.draftHasContent = !!value.trim();
      void this.updateComplete.then(() => this.fitComposer('message'));
    }
    if (agent && this.pendingAgentDraft === undefined) {
      this.agentDraft = value;
      this.agentDraftHasContent = !!value.trim();
      void this.updateComplete.then(() => this.fitComposer('agent'));
    }
  };
  private readonly onPageHide = () => {
    this.flushDraft();
    this.flushAgentDraft();
    this.persistTranscriptCache();
  };
  private readonly resumeConnection = () => {
    const away = Date.now() - this.lastActivationAt;
    this.lastActivationAt = Date.now();
    if (!this.isConnected || !this.activeSession || document.hidden) return;
    if (away < 250 && !this.idleSuspended && !this.reconnectFailed) return;
    void fetchVoiceStatus().then(status => {
      this.voiceAvailable = status.enabled && !status.restartRequired;
    });
    // A sleeping browser may resume without a visibility change or an SSE error.
    if (this.idleSuspended || this.reconnectFailed || away > 60_000 || (this.reconnectFailures > 0 && !this.reconnectTimer)) {
      this.idleSuspended = false;
      this.retryConnection();
    } else if (this.stream?.readyState === EventSource.OPEN) {
      // Focus can return without a visibility change after a short sleep.
      // Reopen from the accepted event cursor without resetting pending input.
      this.stream.close(); this.stream = undefined;
      this.openStream(this.activeSession, this.historyEpoch);
    }
  };
  private readonly onOffline = () => {this.requestUpdate();};
  private readonly onOnline = () => {
    this.requestUpdate();
    if (!this.isConnected || !this.activeSession || document.hidden) return;
    this.idleSuspended = false;
    this.retryConnection();
  };
  override willUpdate(changed: Map<string, unknown>) {
    // Only open/close animates the header. Dragging or clamping the pane on
    // viewport resize must keep header controls aligned with the chat immediately.
    if (changed.has('drawerOpen')) this.drawerMotion = true;
    else if (changed.has('drawerWidth')) this.drawerMotion = false;
    if (changed.has('sessionId')) { this.drawerMounted = false; this.connect(); void this.loadScheduledJob(); }
    if (this.drawerOpen) this.drawerMounted = true;
    if (changed.has('chat') || changed.has('sessionId')) {
      const scope = this.chat?.id === this.sessionId ? offlineStorageKey(JSON.stringify([this.sessionId,this.chat.remoteHost || ''])) : '';
      if (scope !== this.workReferenceScope) {
        this.workReferenceScope = scope;
        for (const unsubscribe of this.workSubscriptions.values()) unsubscribe();
        this.workSubscriptions.clear(); this.workSources.clear();
        this.workReferences = [];
        this.workDigest = new Map(); this.rowsCache=undefined;
        this.openPlanId = '';
        if (scope) this.syncWorkSubscriptions();
      }
    }
    if (!this.sessionId && changed.has('initialSideDraft')) {
      this.draft = this.initialSideDraft;
      this.draftHasContent = !!this.draft.trim();
    }
  }
  private async loadScheduledJob() {
    const id = this.sessionId;
    this.scheduledJob = undefined;
    if (!id) return;
    try {
      const response = await fetch(apiPath('/api/sdk-jobs'));
      if (!response.ok) return;
      const jobs = await response.json() as { chatId:string; name:string; watch?:unknown }[];
      if (this.sessionId === id) this.scheduledJob = jobs.find(job => job.chatId === id && !job.watch);
    } catch { /* Chat remains usable if job metadata is unavailable. */ }
  }
  override updated(changed: Map<string, unknown>) {
    if (changed.has('compact')) this.resizeUtilityForSpace();
    if (this.isConnected && this.activeSession && changed.has('attachments')) saveComposeAttachments(draftKey(this.activeSession,'message'),this.attachments);
    if (this.sideParentId && !this.sessionId) {
      const prior = readComposeCreation(this.sideCreationKey());
      if (prior && !this.startingSideChat) { this.sideCreationId = prior.id; this.sideCreationHost = prior.host; this.sideCreationUncertain = true; }
    }
    if (this.standalone && changed.has('chat') && this.chat) {
      document.title = `${this.chat.title || 'Chat'} · Chiso`;
    }
    if (this.standalone && changed.has('sessionId') && document.activeElement === document.body) {
      this.focusComposer();
    }
    if (changed.has('chat') && this.pendingWorkNavigation && this.chat?.id === this.sessionId) {
      const pending = this.pendingWorkNavigation;
      this.pendingWorkNavigation = undefined;
      if (pending.sessionId === this.sessionId) void this.navigateWork(pending.id, pending.host, pending.notice, pending.title, undefined, pending.goalRevision);
    }
    const workDialog = this.renderRoot.querySelector<HTMLDialogElement>('.work-detail-dialog');
    if (workDialog && !workDialog.open) {
      workDialog.showModal();
      const back = workDialog.querySelector<ChisoUIButton>('.work-detail-return');
      void back?.updateComplete.then(() => { if (workDialog.isConnected && workDialog.open) back.focus(); });
    }
    this.syncWorkTimer();
    this.observeScrollFade();
    const rows = new Set(this.shadowRoot?.querySelectorAll<HTMLElement>('[data-row-key]'));
    for (const row of this.observedRows) if (!rows.has(row)) this.rowObserver.unobserve(row);
    for (const row of rows) if (!this.observedRows.has(row)) this.rowObserver.observe(row);
    this.observedRows = rows;
    // The empty legacy mirror follows placeholder changes from turn and chat state.
    if (!nativeTextareaSizing && (changed.has('busy') || changed.has('chat') || changed.has('selectedAgent'))) {
      this.fitComposer(this.selectedAgent ? 'agent' : 'message');
    }
  }
  private drawerKey() { return `muxterm.sdk.utility.width.${this.sessionId}`; }
  private syncWorkTimer() {
    const visibleWork = this.isConnected && !document.hidden && !!this.shadowRoot?.querySelector('[data-working]');
    if (!visibleWork) {
      if (this.workTimer) clearTimeout(this.workTimer);
      this.workTimer = undefined;
    } else if (this.workTimer === undefined) {
      this.workTimer = window.setTimeout(() => {
        this.workTimer = undefined;
        this.requestUpdate();
      }, 1000);
    }
  }
  private readonly onChatMenuOutsidePointer = (event: PointerEvent) => {
    if (!this.chatMenuOpen) return;
    const path = event.composedPath();
    const menu = this.renderRoot.querySelector('chiso-ui-menu');
    const trigger = this.renderRoot.querySelector('.chat-menu-trigger');
    if (!path.includes(menu as EventTarget) && !path.includes(trigger as EventTarget)) this.closeChatMenu();
  };
  private readonly onChatMenuEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.chatMenuOpen) this.closeChatMenu();
  };
  private closeChatMenu(restoreFocus = false) {
    this.chatMenuOpen = false;
    this.movingChat = false;
    if (restoreFocus) void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('.chat-menu-trigger')?.focus());
  }
  private async runChatAction(action: () => Promise<unknown>) {
    this.closeChatMenu();
    try { await action(); this.chatActionError = ''; }
    catch (error) { this.chatActionError = error instanceof Error ? error.message : String(error); }
  }
  private get canContinueWithHarness() {
    const chat = this.chat;
    return chat && !chat.remoteHost && !chat.archived && CONTINUATION_HARNESSES.some(harness => harness === chat.harness);
  }

  private finishContinuation(event: CustomEvent<SDKChat>) {
    if (event.detail.id !== this.sessionId) return;
    this.chat = event.detail;
    this.closeContinuation();
    void sdkChats.refresh();
  }

  private closeContinuation() {
    this.continuationOpen = false;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('.chat-menu-trigger')?.focus());
  }

  private chatActionsMenu() {
    const chat = this.chat;
    if (!chat || !this.chatMenuOpen) return nothing;
    return html`<chiso-ui-menu class="chat-actions-menu" label=${this.movingChat ? 'Move chat to project' : 'Chat actions'} @menu-dismiss=${(event: CustomEvent<{restoreFocus:boolean}>) => this.closeChatMenu(event.detail.restoreFocus)}>
      ${this.movingChat ? html`
        <chiso-ui-menu-item @click=${() => { this.movingChat = false; }}>← Back</chiso-ui-menu-item>
        ${chat.workspaceId ? html`<chiso-ui-menu-item @click=${() => void this.runChatAction(() => sdkChats.moveChat(chat.id, ''))}>Move to Chat</chiso-ui-menu-item>` : nothing}
        ${sdkChats.projects.filter(project => project.id !== chat.workspaceId).map(project => html`<chiso-ui-menu-item @click=${() => void this.runChatAction(() => sdkChats.moveChat(chat.id, project.id))}>Move to ${project.name}</chiso-ui-menu-item>`)}
      ` : html`
        ${!this.standalone ? html`<chiso-ui-menu-item @click=${() => this.popOutChat()}>${icon(ExternalLink,{size:14})} Pop out</chiso-ui-menu-item>` : nothing}
        <chiso-ui-menu-item @click=${() => void this.runChatAction(() => sdkChats.setPinned(chat.id, !chat.pinned))}>${icon(chat.pinned ? PinOff : Pin,{size:14})} ${chat.pinned ? 'Unpin chat' : 'Pin chat'}</chiso-ui-menu-item>
        <chiso-ui-menu-item @click=${() => { this.closeChatMenu(); this.renameChatDraft = chat.title; this.renameChatOpen = true; void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('.chat-rename-field')?.focus()); }}>${icon(Pencil,{size:14})} Rename chat</chiso-ui-menu-item>
        <chiso-ui-menu-item @click=${() => { this.movingChat = true; }}>Move to project…</chiso-ui-menu-item>
        ${this.canContinueWithHarness ? html`<chiso-ui-menu-item @click=${() => {
          this.closeChatMenu();
          this.continuationOpen = true;
        }}>Continue with another harness…</chiso-ui-menu-item>` : nothing}
        <chiso-ui-menu-item @click=${() => { this.closeChatMenu(); void this.runChatAction(() => sdkChats.setArchived(chat.id, !chat.archived)); }}>${icon(chat.archived ? ArchiveRestore : Archive,{size:14})} ${chat.archived ? 'Restore chat' : 'Archive chat'}</chiso-ui-menu-item>
      `}
    </chiso-ui-menu>`;
  }
  private async saveChatName() {
    const name = this.renameChatDraft.trim();
    if (!name) return;
    try {
      await sdkChats.rename(this.sessionId, name);
      this.renameChatOpen = false;
      this.chatActionError = '';
    } catch (error) { this.chatActionError = error instanceof Error ? error.message : String(error); }
  }
  private widthLimits() {
    const available = this.shadowRoot?.querySelector<HTMLElement>('.layout')?.clientWidth || this.clientWidth || window.innerWidth;
    const minimumUtility = Math.max(280, this.nativeControlsRight + 64);
    return { min: Math.min(minimumUtility, available / 2), max: Math.max(available / 2, available - 480), available,
      overlay: !this.compact && available < Math.max(600, minimumUtility * 2) };
  }
  private nativeControlsRight = 0;
  private readonly nativeWindowControls = (navigator as Navigator & {windowControlsOverlay?:EventTarget}).windowControlsOverlay;
  private readonly onNativeGeometry = () => {
    // Geometrychange follows the browser's final control-area update; a resize
    // event can briefly expose the previous titlebar rectangle.
    this.nativeControlsRight = Number.parseFloat(getComputedStyle(this).getPropertyValue('--wco-right-inset')) || 0;
    this.resizeUtilityForSpace();
  };
  private resizeUtilityForSpace(): void {
    const { min, max, overlay } = this.widthLimits();
    this.utilityOverlay = overlay;
    if (this.drawerOpen) this.drawerWidth = Math.round(Math.max(min, Math.min(max, this.drawerWidth)));
  }
  private readonly drawerResizeObserver = new ResizeObserver(() => this.resizeUtilityForSpace());
  private openDrawer() {
    if (this.drawerOpen) { this.drawerOpen = false; this.previewFocused = false; return; }
    const { min, max, available, overlay } = this.widthLimits();
    this.utilityOverlay = overlay;
    let stored = 0;
    try { stored = Number(localStorage.getItem(this.drawerKey())) || 0; } catch { /* private browsing */ }
    this.drawerWidth = Math.round(Math.max(min, Math.min(max, stored || available / 2)));
    this.drawerOpen = true;
  }
  private setPaneMode(mode: 'chat' | 'split' | 'preview') {
    try { localStorage.setItem(`chiso.chat.pane-mode:${this.sessionId}`, mode); } catch { /* storage unavailable */ }
    if (mode === 'chat') {
      this.drawerOpen = false; this.previewFocused = false; this.mobileWorkDetail = false;
      const trigger = this.workReturnFocus || (this.shadowRoot?.querySelector('.drawer')?.contains(this.shadowRoot.activeElement) ? this.shadowRoot.querySelector('chiso-shell-actions')?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-button[accessible-label="Close utility pane"]') : undefined);
      this.workReturnFocus = undefined;
      if (trigger) void this.updateComplete.then(() => { if (trigger.isConnected) trigger.focus(); });
      return;
    }
    if (!this.drawerOpen) this.openDrawer();
    this.previewFocused = mode === 'preview';
  }
  openBrowserUtility(): void {
    this.setPaneMode('split');
  }
  /** Apply a server-relayed request after this chat is on screen. */
  async navigateUI(action: 'chat' | 'panel' | 'tab' | 'file' | 'note', mode?: string, tab?: string, path?: string, noteId?: string): Promise<void> {
    if (action === 'chat') return;
    if (action === 'tab' && tab === 'terminal') {
      this.dispatchEvent(new CustomEvent('terminal-open', { bubbles:true, composed:true }));
      return;
    }
    if (action === 'panel') {
      if (mode === 'chat' || mode === 'split') this.setPaneMode(mode);
      return;
    }
    this.setPaneMode('split');
    await this.updateComplete;
    const utility = this.shadowRoot?.querySelector<ChisoSDKUtility>('chiso-sdk-utility');
    if (action === 'file' && path) await utility?.showFile(path);
    else if (action === 'note' && noteId) await utility?.showNote(noteId);
    else if (action === 'tab' && (tab === 'files' || tab === 'changes' || tab === 'pages' || tab === 'notes' || tab === 'meetings' || tab === 'goal')) utility?.showPanel(tab === 'notes' ? 'pages' : tab);
  }
  showChatOnly(): void {
    this.setPaneMode('chat');
  }
  async revealConversation(sameConversation: boolean): Promise<void> {
    this.pendingWorkNavigation = undefined;
    this.workReturnFocus = undefined;
    if (!sameConversation || this.compact || this.previewFocused || this.mobileWorkDetail) {
      this.showChatOnly();
    }
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('.chat .body')?.focus({preventScroll:true});
  }

  async navigateWork(id: string, host?: string, notice?: string, title?: string, trigger?: HTMLElement, goalRevision?: number): Promise<void> {
    if (!this.chat || this.chat.id !== this.sessionId) {
      this.pendingWorkNavigation = {sessionId:this.sessionId, id, host, notice, title, goalRevision};
      return;
    }
    this.workReturnFocus = this.compact ? trigger : undefined;
    this.mobileWorkDetail = this.compact;
    this.openWorkTitle = title || this.workEntry(id,host)?.work?.title || 'Work item';
    this.setPaneMode('split');
    await this.updateComplete;
    await this.renderRoot.querySelector<ChisoSDKUtility>('chiso-sdk-utility')?.showWorkItem(id, host, notice, goalRevision);
  }
  private stageFileReference(event: CustomEvent<{ path: string; selected?: string }>) {
    this.stopDictation();
    this.flushDraft();
    const { path, selected } = event.detail;
    this.selectedAgent = '';
    this.setPaneMode('split');
    const reference = `@${path}${selected ? `\n> ${selected.replaceAll('\n', '\n> ')}` : ''}`;
    this.setDraft(this.draft.trimEnd() ? `${this.draft.trimEnd()}\n${reference}\n` : `${reference}\n`);
    void this.updateComplete.then(() => this.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea')?.focus());
  }
  private stagePagePrompt(event: CustomEvent<{ pageId: string; title: string; kind: 'generate' | 'visualize' }>) {
    this.stopDictation();
    this.flushDraft();
    this.selectedAgent = '';
    this.setPaneMode('split');
    const request = event.detail.kind === 'visualize'
      ? `Create an interactive visualization for the page "${event.detail.title}" (page ID ${event.detail.pageId}) using chiso's add_page_visualization tool. Choose meaningful numeric data, include a clear caption and point details, and add explanatory prose with append_page_markdown if useful.`
      : `Write content directly to the page "${event.detail.title}" (page ID ${event.detail.pageId}) using chiso's append_page_markdown tool.`;
    this.setDraft(this.draft.trim() ? `${this.draft.trim()}\n\n${request}` : request);
    void this.updateComplete.then(() => this.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea')?.focus());
  }
  private startDrawerResize(event: PointerEvent) {
    event.preventDefault();
    this.resizingDrawer = true;
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture(event.pointerId);
  }
  private moveDrawerResize(event: PointerEvent) {
    if (!this.resizingDrawer) return;
    const { min, max } = this.widthLimits();
    const right = this.shadowRoot?.querySelector<HTMLElement>('.layout')?.getBoundingClientRect().right || window.innerWidth;
    this.drawerWidth = Math.round(Math.max(min, Math.min(max, right - event.clientX)));
  }
  private endDrawerResize() {
    if (!this.resizingDrawer) return;
    this.resizingDrawer = false;
    try { localStorage.setItem(this.drawerKey(), String(this.drawerWidth)); } catch { /* private browsing */ }
  }
  private touchedFiles(): string[] {
    const found = new Set<string>();
    const root = this.chat?.projectPath?.replace(/\/$/, '') || '';
    const add = (candidate: unknown) => {
      if (typeof candidate !== 'string' || !candidate) return;
      const rel = root && candidate.startsWith(root + '/') ? candidate.slice(root.length + 1) : candidate;
      if (!rel.startsWith('/') && !rel.split('/').includes('..') && rel !== '.') found.add(rel);
    };
    for (const block of this.blocks) {
      if (block.kind !== 'tool') continue;
      const raw = block.input;
      if (!raw || typeof raw !== 'object') continue;
      const data = raw as Record<string, unknown>;
      add(data.file_path); add(data.path);
      for (const source of [data.patch, data.code, data.source, data.input]) {
        if (typeof source !== 'string') continue;
        for (const match of source.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)) add(match[1]);
      }
    }
    return [...found].slice(-30).reverse();
  }
  private reconcileMissingChat() {
    this.missingChat=true;
    this.historyEpoch++;
    this.historyAbort?.abort();
    this.stream?.close(); this.stream=undefined;
    window.clearTimeout(this.reconnectTimer);this.reconnectTimer=undefined;
    window.clearTimeout(this.cacheTimer);this.cacheTimer=undefined;
    this.drawerOpen=false;this.drawerMounted=false;this.busy=false;
    this.error='';this.reconnectFailed=false;
    this.loadedEvents=[];this.liveEvents=[];this.resetTranscript();
    const id=this.sessionId, host=this.currentChatHost();
    transcriptCache.delete(transcriptIdentity(id,host));retainedChatViews.delete(transcriptIdentity(id,host));
    if(isOfflineScopeConfirmed()) {try {localStorage.removeItem(transcriptCacheKey(id,host));} catch { /* storage unavailable */ }}
    this.chat=undefined;
  }
  private connect() {
    if (!this.isConnected || !this.sessionId || this.activeSession === this.sessionId) return;
    this.missingChat=isMissingChat(this.chatPath(`/api/sdk-chats/${encodeURIComponent(this.sessionId)}`));
    this.restoringView = true;
    this.stopDictation();
    this.flushDraft();
    this.flushAgentDraft();
    this.retainChatView();
    this.persistTranscriptCache();
    this.detachingScroll = undefined;
    const call = sdkVoiceCall.active;
    this.voiceState = call?.chatId === this.sessionId ? call.state : 'idle';
    this.voiceStartedAt = call?.chatId === this.sessionId ? call.startedAt : 0;
    this.voiceError = '';
    this.cancelQueuedSend();
    if (this.activeSession && this.attachments.length) retainedComposeAttachments.set(this.chatPath(`/api/sdk-chats/${encodeURIComponent(this.activeSession)}`, this.activeSession), this.attachments);
    this.attachments = retainedComposeAttachments.get(this.chatPath(`/api/sdk-chats/${encodeURIComponent(this.sessionId)}`)) || readComposeAttachments(draftKey(this.sessionId,'message'),this.currentChatHost(this.sessionId));
    retainedComposeAttachments.delete(this.chatPath(`/api/sdk-chats/${encodeURIComponent(this.sessionId)}`));
    this.clipboardError = '';
    this.amplifierVision = undefined;
    this.activeSession = this.sessionId;
    this.drawerOpen = false;
    this.previewFocused = false;
    try {
      const mode = localStorage.getItem(`chiso.chat.pane-mode:${this.sessionId}`);
      if (mode === 'split' || mode === 'preview') {
        this.openDrawer();
        this.previewFocused = mode === 'preview';
      }
    } catch { /* storage unavailable */ }
    this.chatActionError = '';
    if (this.mobileWorkDetail) { this.drawerOpen = false; this.previewFocused = false; }
    this.mobileWorkDetail = false; this.workReturnFocus = undefined; this.openWorkTitle = '';
    this.goalDocument = undefined; this.goalNotice = ''; this.goalifyPending = false; this.goalifyError = ''; this.dismissedGoalifyKeys.clear();
    this.commandGeneration++; this.commandNotice = ''; this.commandFailed = false; this.commandPending = false; this.slashDismissedFor = ''; this.slashSelection = 0;
    void this.refreshGoal();
    this.draft = readDraft(this.activeSession, 'message');
    this.draftHasContent = !!this.draft.trim();
    this.agentDraft = readDraft(this.activeSession, 'agent');
    this.agentDraftHasContent = !!this.agentDraft.trim();
    void this.updateComplete.then(() => this.fitComposer('message'));
    const epoch = ++this.historyEpoch;
    this.historyAbort?.abort();
    this.historyAbort = new AbortController();
    this.stream?.close(); this.stream = undefined;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.cacheTimer) clearTimeout(this.cacheTimer);
    this.reconnectTimer = undefined; this.cacheTimer = undefined;
    this.streamCursor = 0; this.reconnectFailures = 0; this.reconnectFailed = false;
    this.idleSuspended = false;
    this.resetTranscript();
    this.loadedEvents = []; this.liveEvents = []; this.historyFrom = 0; this.historyTo = 0; this.hasOlder = false; this.loadingOlder = false; this.loadingDetails = false; this.detailsLoaded = false; this.detailsError = ''; this.detailsDeferred = false;
    this.fillingRecent = false; this.restoringScroll = false; this.historyUserInteracted = false; this.olderTask = undefined;
    this.rowHeights.clear(); this.visibleStart = 0; this.visibleEnd = 0;
    this.selectedAgent = ''; this.parentScrollTop = 0; this.agentEvents = null; this.agentHistoryError = '';
    this.recoveryPending = false; this.recoveryError = ''; this.recoveryErrorDetail = '';
    this.error = ''; this.continuationOpen = false; this.settingsPending = true; this.cancelQueuedSend(); this.showScrollBottom = false;
    if(this.missingChat) {this.reconcileMissingChat();return;}
    const retained = retainedChatViews.get(transcriptIdentity(this.sessionId,this.currentChatHost()));
    if (retained) {
      retainedChatViews.delete(transcriptIdentity(this.sessionId,this.currentChatHost()));
      retained.restore(this);
      if (this.workDigest.size) this.queueWorkDigestRefresh();
      this.chat = sdkChats.chats.find(chat => chat.id === this.sessionId && (chat.remoteHost || '')===this.currentChatHost()) || this.chat;
      this.recoveryRequired = this.chat?.state === 'uncertain' && !this.chat?.recoveryChecking;
      this.restoringScroll = true;
      void this.restoreRetainedScroll(epoch, retained.scroll);
      return;
    }
    const cached = readTranscriptCache(this.sessionId,this.currentChatHost());
    const scroll = cached?.scroll;
    const anchor = scroll?.anchor;
    this.resumeScroll = scroll && Number.isFinite(scroll.top) && scroll.top >= 0 ? {
      top:scroll.top, follow:scroll.follow === true,
      anchor:anchor && (anchor.kind === 'user' || anchor.kind === 'assistant') && Number.isFinite(anchor.offset) &&
        ((typeof anchor.id === 'string' && anchor.id.length > 0) || (typeof anchor.at === 'string' && Number.isFinite(Date.parse(anchor.at)))) ? anchor : undefined,
    } : undefined;
    this.chat = sdkChats.chats.find(c => c.id === this.sessionId && (c.remoteHost || '')===this.currentChatHost()) || cached?.chat;
    this.recoveryRequired = this.chat?.state === 'uncertain' && !this.chat?.recoveryChecking;
    this.busy = this.chat?.state === 'working';
    if (cached?.blocks.length) {
      this.blocks = cached.blocks;
      this.currentTurn = Math.max(...cached.blocks.map(block => block.turn));
      this.nextBlockKey = Math.max(...cached.blocks.map(block => block.key));
      this.visibleEnd = this.transcriptRows().length;
      void this.restoreScrollAfterLayout(epoch, this.resumeScroll);
    }
    if (document.hidden) this.idleSuspended = true;
    else {
      void this.loadRecent(this.sessionId, epoch, this.historyAbort.signal);
    }
  }
  private detachingScroll?: ChatScrollSnapshot;
  prepareForDetach(): void {
    this.detachingScroll = this.captureScrollPosition();
  }
  private captureScrollPosition(): ChatScrollSnapshot | undefined {
    const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
    if (!body || body.clientHeight === 0) return undefined;
    const scroll:ChatScrollSnapshot = {top:body.scrollTop, follow:body.scrollHeight-body.scrollTop-body.clientHeight < 100};
    if (scroll.follow || this.selectedAgent) return scroll;
    const bounds = body.getBoundingClientRect();
    const rows = this.transcriptRows();
    for (const node of body.querySelectorAll<HTMLElement>('[data-row-index]')) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
      const block = rows[Number(node.dataset.rowIndex)]?.block;
      if (!block || (block.kind !== 'user' && block.kind !== 'assistant')) continue;
      const at = block.firstDeltaAt || block.at;
      if (block.id || at) scroll.anchor = {kind:block.kind, id:block.id, at, offset:rect.top-bounds.top};
      break;
    }
    return scroll;
  }
  private matchesScrollAnchor(block:Block, anchor:ChatScrollAnchor): boolean {
    return block.kind === anchor.kind && (anchor.id ? block.id === anchor.id : (block.firstDeltaAt || block.at) === anchor.at);
  }
  private scrollAnchorIndex(scroll:ChatScrollSnapshot | undefined): number {
    const anchor = scroll?.anchor;
    return anchor ? this.transcriptRows().findIndex(row => this.matchesScrollAnchor(row.block, anchor)) : -1;
  }
  private restoreScrollPosition(body:HTMLElement, scroll:ChatScrollSnapshot | undefined): void {
    if (!scroll || scroll.follow) { body.scrollTop = body.scrollHeight; return; }
    const index = this.scrollAnchorIndex(scroll);
    const node = index < 0 ? null : body.querySelector<HTMLElement>(`[data-row-index="${index}"]`);
    if (node && scroll.anchor) body.scrollTop += node.getBoundingClientRect().top-body.getBoundingClientRect().top-scroll.anchor.offset;
    else body.scrollTop = scroll.top;
  }
  private retainChatView() {
    if (this.missingChat || !this.activeSession || !this.loadedEvents.length) return;
    const state = {
      chat: this.chat, blocks: this.blocks, voiceEntries: this.voiceEntries, trajectory: this.trajectory, busy: this.busy,
      loadedEvents: [...this.loadedEvents], liveEvents: [...this.liveEvents],
      historyFrom: this.historyFrom, historyTo: this.historyTo, hasOlder: this.hasOlder,
      detailsLoaded: this.detailsLoaded, detailsError: this.detailsError, detailsDeferred: this.detailsDeferred, streamCursor: this.streamCursor,
      currentTurn: this.currentTurn, nextBlockKey: this.nextBlockKey, turnStart: this.turnStart,
      turnStarted: new Map(this.turnStarted), turnFinished: new Map(this.turnFinished),
      unsuccessfulTurns: new Map(this.unsuccessfulTurns), firstRecoveredBoundary: this.firstRecoveredBoundary,
      turnGeneration: this.turnGeneration,
      turnUsage: new Map(this.turnUsage), turnModels: new Map(this.turnModels), generationTurns: new Map(this.generationTurns), stopRequests: new Map(this.stopRequests),
      completedInputAnchors: new Map(this.completedInputAnchors), pendingInputs: new Map(this.pendingInputs),
      parsers: new Map(this.parsers), rowHeights: new Map(this.rowHeights),
      workExpanded: new Set(this.workExpanded), workCollapsedWhileWorking: new Set(this.workCollapsedWhileWorking),
      workDigest: new Map(this.workDigest),
      laneReportsExpanded: new Set(this.laneReportsExpanded), stepExpanded: new Set(this.stepExpanded),
      visibleStart: this.visibleStart, visibleEnd: this.visibleEnd,
      selectedAgent: this.selectedAgent, agentEvents: this.agentEvents, agentHistoryError: this.agentHistoryError,
      parentScrollTop: this.parentScrollTop,
    };
    retainedChatViews.delete(transcriptIdentity(this.activeSession,this.currentChatHost(this.activeSession)));
    retainedChatViews.set(transcriptIdentity(this.activeSession,this.currentChatHost(this.activeSession)), {
      restore: view => { Object.assign(view, state); },
      scroll: this.detachingScroll ?? this.captureScrollPosition() ?? {top:0, follow:true},
    });
    while (retainedChatViews.size > 4) retainedChatViews.delete(retainedChatViews.keys().next().value!);
  }
  private async restoreScrollAfterLayout(epoch:number, scroll:ChatScrollSnapshot | undefined) {
    this.restoringScroll = true;
    try {
      for (let frame = 0; frame < 3; frame++) {
        await this.updateComplete;
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        if (epoch !== this.historyEpoch || !this.isConnected) return;
        const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
        if (body && !this.historyUserInteracted) this.restoreScrollPosition(body, scroll);
      }
    } finally {
      if (epoch === this.historyEpoch) {
        this.restoringScroll = false;
        this.restoringView = false;
      }
    }
    if (epoch === this.historyEpoch && this.isConnected) {
      this.updateVisibleRows();
      this.updateScrollBottomVisibility();
    }
  }
  private async restoreRetainedScroll(epoch:number, scroll:ChatScrollSnapshot) {
    await this.restoreScrollAfterLayout(epoch, scroll);
    if (epoch !== this.historyEpoch || !this.isConnected) return;
    if (document.hidden) this.idleSuspended = true;
    else this.openStream(this.activeSession, epoch);
    if (this.selectedAgent || this.workExpanded.size) void this.loadAgentHistory();
  }
  private setDraft(value: string, resize = true) {
    if (this.draftTimer) window.clearTimeout(this.draftTimer);
    this.draftTimer = undefined;
    this.pendingDraft = undefined;
    this.draft = value;
    this.draftHasContent = !!value.trim();
    if (this.activeSession) {
      const key = draftKey(this.activeSession, 'message');
      this.draftRevisions.set(key, (this.draftRevisions.get(key) || 0) + 1);
      writeDraft(this.activeSession, 'message', value);
    } else if (this.sideParentId) {
      this.dispatchSideDraft(value);
    }
    if (resize) {
      void this.updateComplete.then(() => this.fitComposer('message'));
    }
  }
  private onDraftInput(event: InputEvent) {
    if (!this.queuedSend && !this.queuedSide) this.queuedNotice = '';
    this.cancelQueuedSend();
    this.stopDictation();
    const textarea = event.currentTarget as HTMLTextAreaElement;
    const value = textarea.value;
    if (this.sideParentId && !this.sessionId) {
      const receipt = readComposeCreation(this.sideCreationKey());
      if (receipt) saveComposeCreation(this.sideCreationKey(),{...receipt,superseded:true,recoveryDraft:value});
    }
    const previousValue = this.pendingDraft ?? this.draft;
    // New composition owns its draft, even when it repeats prior wording.
    // Preserve the receipt while giving new composition ownership of its draft.
    if (this.activeSession) savePendingDrafts(this.activeSession, pendingDrafts(this.activeSession).map(row => ({...row,superseded:true})));
    this.pendingDraft = value;
    if (this.sideParentId && !this.sessionId) this.dispatchSideDraft(value);
    this.draftHasContent = !!value.trim();
    if (this.commandNotice) this.commandNotice = '';
    if (this.commandFailed) this.commandFailed = false;
    this.slashSelection = 0;
    if (value.startsWith('/') || previousValue.startsWith('/')) this.requestUpdate();
    if (this.draftTimer) window.clearTimeout(this.draftTimer);
    this.draftTimer = window.setTimeout(() => this.flushDraft(), 700);
    syncTextareaSizing(textarea);
  }
  private slashSuggestions() {
    if (this.sideParentId && !this.sessionId) return [];
    const value = this.pendingDraft ?? this.draft;
    return value === this.slashDismissedFor ? [] : chatCommandSuggestions(value);
  }
  private selectSlashSuggestion(insert: string) {
    this.slashDismissedFor = insert;
    this.setDraft(insert);
    void this.updateComplete.then(() => {
      const textarea = this.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea');
      textarea?.focus();
      textarea?.setSelectionRange(insert.length, insert.length);
    });
  }
  private onMessageKeyDown(event: KeyboardEvent) {
    if (this.sideParentId && !this.sessionId) {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void this.send(); }
      return;
    }
    const suggestions = this.slashSuggestions();
    const next = listboxIndexForKey(event.key, this.slashSelection, suggestions.length);
    if (next !== null) {
      event.preventDefault();
      this.slashSelection = next;
      return;
    }
    if (event.key === 'Escape' && suggestions.length) {
      event.preventDefault();
      this.slashDismissedFor = this.pendingDraft ?? this.draft;
      this.requestUpdate();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const rawValue = this.pendingDraft ?? this.draft;
      const value = rawValue.trim();
      const exactCommand = parseChatCommand(value);
      if (suggestions.length && rawValue !== (exactCommand ? `/${exactCommand.name}` : '') && value !== suggestions[this.slashSelection]?.label) {
        this.selectSlashSuggestion(suggestions[this.slashSelection % suggestions.length].insert);
      } else void this.send();
    }
  }
  private flushDraft(): string {
    if (this.pendingDraft === undefined) return this.draft;
    const value = this.pendingDraft;
    this.setDraft(value, false);
    return value;
  }
  private dispatchSideDraft(draft: string) {
    this.dispatchEvent(new CustomEvent('side-chat-draft', { detail:{tabId:this.sideTabId,draft}, bubbles:true, composed:true }));
  }
  focusComposer() {
    void this.updateComplete.then(() => this.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea')?.focus());
  }
  private setAgentDraft(value: string, resize = true) {
    if (this.agentDraftTimer) window.clearTimeout(this.agentDraftTimer);
    this.agentDraftTimer = undefined;
    this.pendingAgentDraft = undefined;
    this.agentDraft = value;
    this.agentDraftHasContent = !!value.trim();
    if (this.activeSession) {
      const key = draftKey(this.activeSession, 'agent');
      this.draftRevisions.set(key, (this.draftRevisions.get(key) || 0) + 1);
      writeDraft(this.activeSession, 'agent', value);
    }
    if (resize) {
      void this.updateComplete.then(() => this.fitComposer('agent'));
    }
  }
  private fitComposer(kind: 'message' | 'agent') {
    if (!this.isConnected || !!this.selectedAgent !== (kind === 'agent')) return;
    const textarea = this.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea');
    if (textarea) syncTextareaSizing(textarea);
  }
  private onEditInput(event: InputEvent) {
    const textarea = event.currentTarget as HTMLTextAreaElement;
    this.editDraftHasContent = !!textarea.value.trim();
    syncTextareaSizing(textarea);
  }
  private onAgentDraftInput(event: InputEvent) {
    this.stopDictation();
    const textarea = event.currentTarget as HTMLTextAreaElement;
    const value = textarea.value;
    this.pendingAgentDraft = value;
    this.agentDraftHasContent = !!value.trim();
    if (this.agentDraftTimer) window.clearTimeout(this.agentDraftTimer);
    this.agentDraftTimer = window.setTimeout(() => this.flushAgentDraft(), 700);
    syncTextareaSizing(textarea);
  }
  private flushAgentDraft(): string {
    if (this.pendingAgentDraft === undefined) return this.agentDraft;
    const value = this.pendingAgentDraft;
    this.setAgentDraft(value, false);
    return value;
  }
  private currentChatHost(id=this.sessionId) {
    if (this.sideMode) return this.sideRemoteHost;
    if (id===this.sessionId && this.remoteHost!==undefined) return this.remoteHost;
    const route=new URLSearchParams(location.hash.slice(1));
    if (route.get('chat')===id) return route.get('host') || '';
    return chatHost(id) || (this.chat?.id===id ? this.chat.remoteHost || '' : '');
  }
  private chatPath(path: string, id = this.sessionId) {
    // A local ID resolves to ''. Do not borrow the previous chat's remote
    // host while the component is switching to a different conversation.
    const host = this.currentChatHost(id);
    return apiPathForHost(host,path);
  }
  private async loadAgentHistory() {
    const id = this.activeSession;
    const signal = this.historyAbort?.signal;
    if (!id || id !== this.sessionId || !signal || signal.aborted || this.agentEvents !== null || this.agentHistorySignal === signal) return;
    const epoch = this.historyEpoch;
    this.agentHistorySignal = signal;
    this.agentHistoryError = '';
    try {
      const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(id)}/agents`), { signal, cache:'no-store' });
      if (!response.ok) throw new Error(`Agent history request failed (${response.status})`);
      const saved = await response.json() as SDKEvent[];
      if (epoch !== this.historyEpoch || signal.aborted || id !== this.sessionId) return;
      this.agentHistoryError = '';
      const seen = new Set<string>();
      this.agentEvents = [...saved, ...this.liveEvents.filter(event => event.type.startsWith('delegate.') || event.type === 'tool.started' || event.type === 'tool.completed')]
        .filter(event => {
          const key = `${event.at}|${event.type}|${event.childSessionId}|${event.toolId}|${event.kind}|${event.text}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
    } catch (error) {
      if (epoch === this.historyEpoch && !signal.aborted && id === this.sessionId) this.agentHistoryError = String(error);
    } finally {
      if (this.agentHistorySignal === signal) this.agentHistorySignal = undefined;
    }
  }
  private retryAgentHistory() {
    void this.loadAgentHistory();
  }
  private resumeScroll?: ChatScrollSnapshot;
  private persistTranscriptCache = () => {
    if (this.missingChat || !this.activeSession) return;
    const pending = new Set(this.pendingInputs.values());
    const messages = this.blocks.filter(block => (block.kind === 'user' || block.kind === 'assistant') && !pending.has(block.key));
    const scroll = this.selectedAgent ? readTranscriptCache(this.activeSession,this.currentChatHost(this.activeSession))?.scroll : this.detachingScroll ?? this.captureScrollPosition();
    const anchor = scroll?.anchor;
    const anchorIndex = anchor ? messages.findIndex(block => this.matchesScrollAnchor(block, anchor)) : -1;
    // Keep the reading window within the existing bounded cache. Its pixel
    // offset in a longer transcript cannot be applied to a truncated tail.
    const start = Math.max(0, anchorIndex < 0 ? messages.length-80 : Math.min(messages.length-80, anchorIndex-10));
    const blocks = messages.slice(start,start+80).map(block => ({ key:block.key, turn:block.turn, kind:block.kind, text:block.text, id:block.id, at:block.at, firstDeltaAt:block.firstDeltaAt, channel:block.channel, source:block.source, done:block.done, attachments:block.attachments }));
    if (!blocks.length) return;
    const chat = this.chat?.id === this.activeSession ? this.chat : undefined;
    let encoded = JSON.stringify({ blocks, chat, scroll });
    while (encoded.length > 400_000 && blocks.length > 1) {
      blocks.shift();
      encoded = JSON.stringify({ blocks, chat, scroll });
    }
    if (encoded.length > 400_000) {
      blocks[0].text = `…${blocks[0].text.slice(-200_000)}`;
      encoded = JSON.stringify({ blocks, chat, scroll });
    }
    const snapshot = { blocks, chat, scroll } as CachedTranscript;
    transcriptCache.set(transcriptIdentity(this.activeSession,this.currentChatHost(this.activeSession)), snapshot);
    while (transcriptCache.size > 8) transcriptCache.delete(transcriptCache.keys().next().value!);
    if(writeOfflineSnapshot(transcriptCacheKey(this.activeSession,this.currentChatHost(this.activeSession)),snapshot)) {
      for(const key of transcriptAliases(this.activeSession,this.currentChatHost(this.activeSession))) {
        try {localStorage.removeItem(key);} catch { /* The successful bounded copy owns restoration. */ }
      }
    }
  };
  private queueTranscriptCache() {
    if (this.cacheTimer) return;
    this.cacheTimer = window.setTimeout(() => { this.cacheTimer = undefined; this.persistTranscriptCache(); }, 150);
  }
  private resetTranscript() {
    if (this.workDigestTimer) window.clearTimeout(this.workDigestTimer);
    this.workDigestTimer = undefined;
    this.workDigest = new Map();
    this.blocks = []; this.voiceEntries = []; this.trajectory = []; this.parsers.clear(); this.chatReferenceBindings.clear(); this.workExpanded.clear(); this.workCollapsedWhileWorking.clear(); this.laneReportsExpanded.clear(); this.stepExpanded.clear();
    this.turnStarted.clear(); this.turnFinished.clear(); this.unsuccessfulTurns.clear(); this.currentTurn = 0;
    this.firstRecoveredBoundary = undefined; this.turnGeneration = undefined;
    this.turnUsage.clear(); this.turnModels.clear(); this.generationTurns.clear(); this.stopRequests.clear(); this.stopping = false;
    this.nextBlockKey = 0; this.turnStart = 0; this.completedInputAnchors.clear(); this.pendingInputs.clear(); this.rowsCache = undefined;
  }
  private async loadRecent(id: string, epoch: number, signal: AbortSignal) {
    try {
      const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(id)}/history?view=messages`), { signal, cache:'no-store' }, {reportErrors:false});
      if (!response.ok) throw new Error(`History request failed (${response.status})`);
      const page = await response.json() as HistoryPage;
      if (epoch !== this.historyEpoch) return;
      let from = page.from, hasMore = page.hasMore;
      let events = page.events;
      // Keep the cached transcript visible while sparse recent pages fill in.
      const cachedTurns = new Set(this.blocks.filter(block => block.kind === 'user').map(block => block.turn)).size;
      const targetTurns = this.resumeScroll && !this.resumeScroll.follow ? cachedTurns : Math.min(4, cachedTurns);
      const userTurns = () => events.filter(event => event.type === 'input.accepted' && event.kind !== 'steer' && event.source !== 'operator-lane' && event.source !== 'chat-message' && !event.origin).length;
      const anchor = this.resumeScroll?.anchor;
      const anchorTime = anchor?.at ? Date.parse(anchor.at) : NaN;
      const hasAnchorContext = () => !anchor || events.some(event =>
        Number.isFinite(anchorTime) ? event.type === 'input.accepted' && Date.parse(event.at || '') <= anchorTime
          : !!anchor.id && (event.inputId === anchor.id || event.itemId === anchor.id));
      while (hasMore && (userTurns() < targetTurns || !hasAnchorContext())) {
        const olderResponse = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(id)}/history?before=${from}&view=messages`), { signal, cache:'no-store' }, {reportErrors:false});
        if (!olderResponse.ok) throw new Error(`History request failed (${olderResponse.status})`);
        const older = await olderResponse.json() as HistoryPage;
        if (epoch !== this.historyEpoch) return;
        if (older.from >= from) throw new Error('History pages did not advance.');
        from = older.from; hasMore = older.hasMore; events = [...older.events, ...events];
      }
      if (cachedTurns && !events.some(event => event.type === 'input.accepted' || event.type === 'assistant.delta')) {
        throw new Error('The history response contained no displayable messages.');
      }
      this.historyFrom = from; this.historyTo = page.to; this.hasOlder = hasMore;
      this.loadedEvents = events; this.liveEvents = []; this.detailsLoaded = false;
      this.streamCursor = page.to;
      this.reconnectFailures = 0; this.reconnectFailed = false; this.error = '';
      this.replayEvents();
      this.queueTranscriptCache();
      this.busy = this.chat?.state === 'working';
      const rows = this.transcriptRows();
      const anchorIndex = this.scrollAnchorIndex(this.resumeScroll);
      this.visibleStart = anchorIndex >= 0 ? Math.max(0,anchorIndex-10) : rows.length <= 80 ? 0 : Math.max(0,rows.length-35);
      this.visibleEnd = anchorIndex >= 0 ? Math.min(rows.length,anchorIndex+20) : rows.length;
      await this.updateComplete;
      if (epoch !== this.historyEpoch) return;
      const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
      if (body && !this.historyUserInteracted) this.restoreScrollPosition(body, this.resumeScroll);
      // The byte offset precedes any events written during the history fetch.
      this.openStream(id, epoch);
      await this.fillRecentHistory(epoch);
      if (epoch === this.historyEpoch) {
        this.resumeScroll = undefined;
        this.restoringView = false;
        this.queueTranscriptCache();
        this.loadOpenWorkDetails();
      }
    } catch {
      if (epoch === this.historyEpoch && !signal.aborted) this.scheduleReconnect(epoch, () => void this.loadRecent(id, epoch, signal));
    }
  }
  private openStream(id: string, epoch: number) {
    if (this.missingChat || epoch !== this.historyEpoch) return;
    const host=this.currentChatHost(id);
    const source = new EventSource(apiPathForHost(host,`/api/sdk-chats/${encodeURIComponent(id)}/events?after=${this.streamCursor}`));
    this.stream = source;
    this.streamOpenedAt = Date.now();
    source.onopen = () => { if (this.stream === source) this.streamOpenedAt = Date.now(); };
    source.addEventListener('snapshot', e => {
      if (epoch !== this.historyEpoch || this.stream !== source) return;
      try { this.chat = {...JSON.parse((e as MessageEvent).data) as SDKChat, remoteHost:host || undefined}; }
      catch { this.failStream(source, id, epoch); return; }
      if (this.reconnectFailed) { this.reconnectFailed = false; this.error = ''; }
      this.busy = this.chat.state === 'working';
      this.recoveryRequired=this.chat.state==='uncertain' && !this.chat.recoveryChecking;
    });
    source.addEventListener('sdk', e => {
      if (epoch !== this.historyEpoch || this.stream !== source) return;
      const message = e as MessageEvent;
      const cursor = Number(message.lastEventId);
      if (!Number.isSafeInteger(cursor) || cursor <= 0) { this.failStream(source, id, epoch); return; }
      if (cursor <= this.streamCursor) return;
      try { this.onEvent(JSON.parse(message.data) as SDKEvent); }
      catch { this.failStream(source, id, epoch); return; }
      this.streamCursor = cursor;
      this.reconnectFailures = 0;
      this.queueTranscriptCache();
    });
    source.onerror = () => this.failStream(source, id, epoch);
  }
  private failStream(source: EventSource, id: string, epoch: number) {
    if (epoch !== this.historyEpoch || this.stream !== source) return;
    source.close(); this.stream = undefined;
    if (Date.now() - this.streamOpenedAt > 10_000) this.reconnectFailures = 0;
    // EventSource hides HTTP status. Confirm existence through authenticated
    // HTTP before reconnecting; network/auth failures remain recoverable.
    void fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(id)}`),{cache:'no-store'},{reportErrors:false})
      .catch(()=>undefined).finally(()=>{if(!this.missingChat) this.scheduleReconnect(epoch, () => this.openStream(id, epoch));});
  }
  private scheduleReconnect(epoch: number, retry: () => void) {
    if (epoch !== this.historyEpoch) return;
    if (document.hidden || !navigator.onLine) { this.idleSuspended = true; return; }
    this.reconnectFailures = Math.min(this.reconnectFailures + 1, 8);
    if (this.reconnectFailures >= 7) {
      this.reconnectFailed = true;
      this.error = 'Chat connection interrupted. Reconnecting automatically…';
    }
    const delay = Math.min(30_000, 500 * 2 ** (this.reconnectFailures - 1)) * (0.8 + Math.random()*0.4);
    this.reconnectTimer = window.setTimeout(() => { this.reconnectTimer = undefined; retry(); }, delay);
  }
  private lastConnectionRetryAt = 0;
  private retryConnection() {
    if (this.missingChat || Date.now() - this.lastConnectionRetryAt < 250) return;
    this.lastConnectionRetryAt = Date.now();
    if (!this.selectedAgent) this.resumeScroll = this.captureScrollPosition();
    this.historyUserInteracted = false;
    this.historyEpoch++;
    this.historyAbort?.abort();
    this.stream?.close(); this.stream = undefined;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined; this.reconnectFailures = 0; this.reconnectFailed = false; this.error = '';
    this.historyAbort = new AbortController();
    this.hasOlder = false; this.fillingRecent = false; this.loadingOlder = false; this.loadingDetails = false; this.detailsError = ''; this.detailsDeferred = false; this.restoringScroll = false; this.olderTask = undefined;
    void this.loadRecent(this.sessionId, this.historyEpoch, this.historyAbort.signal);
    this.agentEvents = null;
    this.agentHistoryError = '';
    if (this.selectedAgent || this.workExpanded.size) void this.loadAgentHistory();
  }
  private replayEvents() {
    const busy = this.busy;
    this.resetTranscript();
    this.replaying = true;
    for (const event of this.loadedEvents) this.onEvent(event);
    this.replaying = false;
    this.busy = busy;
    this.rebuildWorkDigest();
    this.queueWorkReferencesRefresh();
  }

  private queueWorkDigestRefresh() {
    if (this.workDigestTimer || !this.workDigest.size) return;
    this.workDigestTimer = window.setTimeout(() => {
      this.workDigestTimer = undefined;
      void this.refreshWorkDigest();
    }, 80);
  }
  private queueWorkReferencesRefresh() {
    if (this.workReferenceTimer) return;
    this.workReferenceTimer = window.setTimeout(() => {
      this.workReferenceTimer = undefined;
      void this.refreshWorkReferences();
    }, 80);
  }
  private workKey(id:string,host=this.chat?.remoteHost || '') { return JSON.stringify([host,id]); }
  private workEntry(id:string,host=this.chat?.remoteHost || '') { return this.workDigest.get(this.workKey(id,host)); }
  private syncWorkSubscriptions() {
    if (!this.isConnected || !this.workReferenceScope) return;
    const selected=this.chat?.remoteHost || '';
    const hosts=new Set(['',selected,...sdkChats.remoteHosts.filter(host=>host.state==='connected').map(host=>host.id)]);
    for (const [host,unsubscribe] of this.workSubscriptions) if (!hosts.has(host)) {
      unsubscribe();this.workSubscriptions.delete(host);
      const previous=this.workSources.get(host);
      if (previous) this.workSources.set(host,{...previous,error:true});
    }
    for (const host of hosts) if (!this.workSubscriptions.has(host)) {
      const scope=this.workReferenceScope;
      this.workSubscriptions.set(host,subscribeWorkSnapshot(host,(items,fresh,namespace)=>{
        if (scope===this.workReferenceScope) this.acceptWorkSnapshot(host,items,fresh,namespace);
      }));
    }
    this.rebuildWorkDigest();
  }
  private refreshWorkReferences(host?:string) {
    if (host!==undefined) {
      if (this.workSubscriptions.has(host)) refreshWorkSnapshot(host);
      else this.planLoading=false;
    } else for (const source of this.workSubscriptions.keys()) refreshWorkSnapshot(source);
  }
  private acceptWorkSnapshot(host:string,items:readonly WorkSnapshot[] | undefined,fresh:boolean,namespace:string) {
    const previous=this.workSources.get(host);
    if (previous && previous.namespace!==namespace) {
      if (this.workDigest.get(this.openPlanId)?.remoteHost===host) this.openPlanId='';
      this.workDigest=new Map([...this.workDigest].filter(([,entry])=>entry.remoteHost!==host));
    }
    this.workSources.set(host,{items:items || previous?.items || [],namespace,error:!items});
    if (fresh && this.workDigest.get(this.openPlanId)?.remoteHost===host) this.planLoading=false;
    this.rebuildWorkDigest();
  }
  private rebuildWorkDigest() {
    const selected=this.chat?.remoteHost || '';
    const source=this.workSources.get(selected);
    this.workReferences=source && !source.error ? source.items.flatMap(work=>work.reference ? [{id:work.id,reference:work.reference,title:work.title,remoteHost:selected,status:work.status,ownerSessionId:work.ownerSessionId}] : []) : [];
    type Group={work:WorkSnapshot; namespace:string; paths:{host:string;error:boolean}[]};
    const groups=new Map<string,Group>();
    for (const [host,current] of this.workSources) for (const work of current.items) {
      const identity=JSON.stringify([current.namespace || host,work.id]);
      const group=groups.get(identity);
      if (group) {
        group.paths.push({host,error:current.error});
        if ((work.revision ?? 0)>(group.work.revision ?? 0)) group.work=work;
      } else groups.set(identity,{work,namespace:current.namespace,paths:[{host,error:current.error}]});
    }
    const next=new Map<string,DigestEntry>();
    // Revision and relevance belong to the account's canonical Work record;
    // transport preference must never let a delayed alias roll either back.
    for (const group of [...groups.values()].sort((a,b)=>(a.work.createdAt || '').localeCompare(b.work.createdAt || '') || a.work.id.localeCompare(b.work.id))) {
      const {work,namespace,paths}=group;
      const creator=work.createdBy;
      const sameAccount=paths.some(path=>path.host===selected) || !!source?.namespace && namespace===source.namespace;
      const createdHere=creator?.sessionId===this.sessionId && (creator.kind==='remote-chat'
        ? !!source?.namespace && creator.scope===source.namespace : sameAccount);
      const linkedHere=sameAccount && (work.ownerSessionId===this.sessionId || work.sessionIds?.includes(this.sessionId));
      if (!createdHere && !linkedHere) continue;
      const previousPair=[...this.workDigest].find(([,entry])=>entry.workId===work.id &&
        (namespace ? entry.namespace===namespace : paths.some(path=>path.host===(entry.remoteHost || ''))));
      const transport=paths.find(path=>path.host===selected && !path.error) ||
        paths.find(path=>path.host===previousPair?.[1].remoteHost && !path.error) ||
        paths.find(path=>!path.error) || paths.find(path=>path.host===selected) || paths[0];
      const host=transport.host;
      const key=this.workKey(work.id,host);
      const old=this.workDigest.get(key);
      const previous=previousPair?.[1] || (old?.namespace===undefined || old.namespace===namespace ? old : undefined);
      next.set(key,{workId:work.id,text:'',count:0,...previous,remoteHost:host,namespace,at:work.updatedAt || '',work,error:transport.error,proposedRevision:previous?.proposedRevision ?? (work.status==='open' && work.readiness==='draft' && !work.ownerSessionId && !work.dispatch && work.goalRevision!==work.goalFiledRevision && work.goalRevision!==work.goalApprovedRevision ? work.goalRevision : undefined)});
      if (previousPair && this.openPlanId===previousPair[0] && previousPair[0]!==key) {
        this.openPlanId=key;this.planLoading=false;
      }
    }
    this.workDigest=next;this.rowsCache=undefined;this.requestUpdate();
  }
  private refreshWorkDigest() { this.refreshWorkReferences(); }
  private async fillRecentHistory(epoch: number) {
    if (this.fillingRecent) return;
    this.fillingRecent = true;
    try {
      // A page is bounded by events, not turns. A long streaming answer can
      // consume the whole page and leave no scrollbar to reveal older turns.
      for (let pages = 0; pages < 32 && epoch === this.historyEpoch && this.hasOlder; pages++) {
        const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
        if (!body) break;
        const turns = new Set(this.blocks.filter(block => block.kind === 'user').map(block => block.turn)).size;
        if (turns >= 4 && body.scrollHeight > body.clientHeight + 160) break;
        if (!await this.loadOlder()) break;
        // Let the browser paint each page before reading another one.
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
    } finally {
      if (epoch === this.historyEpoch) {
        this.fillingRecent = false;
        // ResizeObserver replaces row estimates after the first paint. Keep
        // the newest answer in view until those measurements have settled.
        for (let frame = 0; frame < 3; frame++) {
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          await this.updateComplete;
          if (epoch !== this.historyEpoch || this.historyUserInteracted) break;
          const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
          if (body) this.restoreScrollPosition(body, this.resumeScroll);
        }
      }
    }
  }
  private scrollAnchor(body: HTMLElement) {
    const { top, bottom: viewportBottom } = body.getBoundingClientRect();
    for (const row of body.querySelectorAll<HTMLElement>('[data-row-index]')) {
      const bounds = row.getBoundingClientRect();
      if (bounds.bottom > top && bounds.top < viewportBottom) return { index:Number(row.dataset.rowIndex), bottom:bounds.bottom - top };
    }
    return undefined;
  }
  private restoreScrollAnchor(body: HTMLElement, index: number, bottom: number) {
    const row = body.querySelector<HTMLElement>(`[data-row-index="${index}"]`);
    if (row) body.scrollTop += row.getBoundingClientRect().bottom - body.getBoundingClientRect().top - bottom;
  }
  private loadOlder(): Promise<boolean> {
    if (this.olderTask) return this.olderTask;
    const task = this.fetchOlder();
    this.olderTask = task;
    void task.finally(() => {
      if (this.olderTask !== task) return;
      this.olderTask = undefined;
      if (!this.fillingRecent) this.loadOpenWorkDetails();
    });
    return task;
  }
  private async fetchOlder(): Promise<boolean> {
    if (!this.hasOlder || this.loadingOlder || this.loadingDetails || !this.activeSession) return false;
    const epoch = this.historyEpoch;
    const id = this.activeSession;
    const before = this.historyFrom;
    this.loadingOlder = true;
    try {
      const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(id)}/history?before=${before}&view=messages`), { signal: this.historyAbort?.signal });
      if (!response.ok) throw new Error(`Older history request failed (${response.status})`);
      const page = await response.json() as HistoryPage;
      if (epoch !== this.historyEpoch) return false;
      await this.updateComplete;
      if (epoch !== this.historyEpoch) return false;
      this.historyFrom = page.from; this.hasOlder = page.hasMore;
      this.detailsLoaded = false;
      this.loadingOlder = false;
      await this.replayWithAnchor([...page.events, ...this.loadedEvents], epoch, true);
      return true;
    } catch (error) {
      if (epoch === this.historyEpoch && !this.historyAbort?.signal.aborted) this.error = String(error);
      return false;
    } finally {
      if (epoch === this.historyEpoch) { this.loadingOlder = false; this.restoringScroll = false; }
    }
  }
  private async replayWithAnchor(events: SDKEvent[], epoch: number, prepending = false) {
    const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
    const oldRows = this.transcriptRows();
    const anchor = body && this.scrollAnchor(body);
    const oldStart = this.visibleStart, oldEnd = this.visibleEnd;
    const oldHeights = this.rowHeights;
    const expanded = new Set(this.workExpanded);
    const collapsedWhileWorking = new Set(this.workCollapsedWhileWorking);
    const expandedSteps = new Set(this.stepExpanded);
    const oldTurn = this.currentTurn;
    this.loadedEvents = events;
    this.replayEvents();
    const turnShift = prepending ? this.currentTurn - oldTurn : 0;
    this.workExpanded = new Set([...expanded].map(turn => turn + turnShift));
    this.workCollapsedWhileWorking = new Set([...collapsedWhileWorking].map(turn => turn + turnShift));
    this.stepExpanded = new Set([...expandedSteps].map(key => {
      const [turn, index] = key.split(':');
      return `${Number(turn) + turnShift}:${index}`;
    }));
    const rows = this.transcriptRows();
    const shift = rows.length - oldRows.length;
    this.rowHeights = new Map();
    for (let i = 0; i < oldRows.length; i++) {
      const height = oldHeights.get(oldRows[i].key);
      if (height !== undefined && rows[i + shift]) this.rowHeights.set(rows[i + shift].key, height);
    }
    this.visibleStart = rows.length <= 80 ? 0 : Math.max(0, oldStart + shift);
    this.visibleEnd = rows.length <= 80 ? rows.length : Math.min(rows.length, oldEnd + shift);
    this.restoringScroll = true;
    try {
      await this.updateComplete;
      if (epoch !== this.historyEpoch) return;
      const current = this.shadowRoot?.querySelector<HTMLElement>('.body');
      if (current && anchor) this.restoreScrollAnchor(current, anchor.index + shift, anchor.bottom);
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      await this.updateComplete;
      if (epoch !== this.historyEpoch) return;
      if (current && anchor) this.restoreScrollAnchor(current, anchor.index + shift, anchor.bottom);
      this.updateVisibleRows();
      await this.updateComplete;
      if (epoch === this.historyEpoch && current && anchor) this.restoreScrollAnchor(current, anchor.index + shift, anchor.bottom);
    } finally {
      if (epoch === this.historyEpoch) this.restoringScroll = false;
    }
  }
  private loadOpenWorkDetails() {
    if (this.historyTo > this.historyFrom && this.blocks.some(block => (block.kind === 'progress' || block.kind === 'tool' || block.kind === 'commentary') && this.workDisclosureOpen(block.turn))) void this.loadDetails();
  }
  private async loadDetails() {
    if (this.detailsLoaded || this.loadingDetails) return;
    if (this.submittingSessions.has(this.activeSession) || this.pendingInputs.size) { this.detailsDeferred = true; return; }
    const epoch = this.historyEpoch;
    this.detailsDeferred = false;
    this.detailsError = '';
    this.loadingDetails = true;
    try {
      await this.olderTask;
      if (epoch !== this.historyEpoch) return;
      const from = this.historyFrom, to = this.historyTo;
      const id = this.activeSession;
      const pages: SDKEvent[][] = [];
      const signal = AbortSignal.any([...(this.historyAbort ? [this.historyAbort.signal] : []), AbortSignal.timeout(30_000)]);
      let cursor = to;
      while (cursor > from) {
        const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(id)}/history?before=${cursor}`), { signal });
        if (!response.ok) throw new Error(`Work details request failed (${response.status})`);
        const page = await response.json() as HistoryPage;
        if (epoch !== this.historyEpoch) return;
        if (page.from >= cursor || page.from < from) throw new Error('Work detail pages did not align with loaded history.');
        pages.push(page.events);
        cursor = page.from;
      }
      if (this.submittingSessions.has(id) || this.pendingInputs.size) { this.detailsDeferred = true; return; }
      await this.replayWithAnchor([...pages.reverse().flat(), ...this.liveEvents], epoch);
      if (epoch === this.historyEpoch) this.detailsLoaded = true;
    } catch (error) {
      if (epoch === this.historyEpoch && !this.historyAbort?.signal.aborted) this.detailsError = String(error);
    } finally {
      if (epoch === this.historyEpoch) {
        this.loadingDetails = false;
        if (this.detailsDeferred && !this.submittingSessions.has(this.activeSession) && !this.pendingInputs.size) void this.loadDetails();
      }
    }
  }
  // Retain display of reports already stored in older chat transcripts.
  private upsertLaneCard(blocks: Block[], event: SDKEvent, done: boolean) {
    const name = event.origin?.name || event.name || 'Linked lane';
    const state = event.origin?.status || event.kind || (done ? 'ready' : 'working');
    let body = event.text || (done ? 'No final status was reported.' : 'Working');
    // Older journals prefixed the report body with a header. Strip only the
    // exact header built from stored attribution fields; never use text to
    // decide who authored a message.
    if (event.type === 'operator.lane.report' && !event.origin && event.name && event.agent && event.kind) {
      const legacyHeader = `${event.name} (${event.agent}) · ${event.kind}\n`;
      if (body.startsWith(legacyHeader)) body = body.slice(legacyHeader.length);
    }
    const laneID = event.origin?.chatId || event.childSessionId;
    let index = -1;
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].kind === 'lane-report' && blocks[i].id === laneID && !blocks[i].done) { index = i; break; }
    }
    const card: Block = { key:index >= 0 ? blocks[index].key : ++this.nextBlockKey, turn:index >= 0 ? blocks[index].turn : this.currentTurn, kind:'lane-report', id:laneID, name, text:body, done, laneState:state, harness:event.origin?.harness || event.agent || (index >= 0 ? blocks[index].harness : '') };
    if (index >= 0) blocks[index] = card;
    else blocks.push(card);
  }
  private advanceTurn(blocks: Block[], start = blocks.length) {
    this.workExpanded.delete(this.currentTurn);
    this.workCollapsedWhileWorking.delete(this.currentTurn);
    for (let i = this.turnStart; i < start; i++) {
      const block = blocks[i];
      if (block.kind === 'assistant' || block.kind === 'commentary') blocks[i] = { ...block, done:true };
    }
    this.currentTurn++;
    this.turnStart = start;
    this.turnGeneration = undefined;
    for (let i = start; i < blocks.length; i++) blocks[i] = { ...blocks[i], turn:this.currentTurn };
  }
  private recoverTurnBoundary(blocks: Block[], start = blocks.length) {
    this.advanceTurn(blocks, start);
    // The branch API indexes recorded terminal events. After a missing
    // terminal, those ranges no longer correspond to displayed turns.
    this.firstRecoveredBoundary ??= this.currentTurn;
  }
  private onEvent(event: SDKEvent) {
    if (event.type === 'input.accepted' && event.inputId) this.settleInputDraft(this.activeSession, event.inputId);
    if (event.type === 'thinking.delta') return;
    if (event.type === 'work.updated') {
      if (!this.replaying) this.queueWorkReferencesRefresh();
      return; // A progress invalidation never adds transcript blocks or scrolls.
    }
    const harness = event.harness || this.chat?.priorNativeSegments?.[0]?.harness || this.chat?.harness;
    const unified = harness === 'amplifier-unified';
    const orderedAssistantText = unified || harness === 'opencode';
    if (!this.replaying) { this.loadedEvents.push(event); this.liveEvents.push(event); }
    if (event.type === 'usage.observed') {
      const turn = event.generationId ? this.generationTurns.get(event.generationId) : undefined;
      if (event.kind === 'turn-total' && turn !== undefined) {
        const usage = event.raw as TurnUsage;
        const previous = this.turnUsage.get(turn);
        if (usage?.unavailable && !previous) this.turnUsage.set(turn, usage);
        else if (usage && Number.isSafeInteger(usage.inputTokens) && Number.isSafeInteger(usage.outputTokens) &&
            (usage.inputTokens ?? -1) >= (previous?.inputTokens ?? 0) &&
            (usage.outputTokens ?? -1) >= (previous?.outputTokens ?? 0) &&
            !(previous?.partial === false && usage.partial && usage.inputTokens === previous.inputTokens && usage.outputTokens === previous.outputTokens)) this.turnUsage.set(turn, usage);
        if (event.model || event.provider) this.turnModels.set(turn, [[event.provider, event.model].filter(Boolean).join(' / ')]);
        if (!this.replaying) this.requestUpdate();
      }
      return;
    }
    const ownedTurn = event.generationId ? this.generationTurns.get(event.generationId) : undefined;
    if (ownedTurn !== undefined && ownedTurn !== this.currentTurn && ['turn.cancelled', 'turn.completed'].includes(event.type)) {
      this.recoveryRequired=false;
      if(this.chat) this.chat={...this.chat,state:'ready',recoveryChecking:false};
      if(!this.replaying) void sdkChats.refresh();
      if (event.type === 'turn.cancelled') this.unsuccessfulTurns.set(ownedTurn,
        event.cancelReason === 'user' || (!event.cancelReason && this.stopRequests.has(ownedTurn)) ? 'Stopped by you' : 'Turn cancelled');
      else this.unsuccessfulTurns.delete(ownedTurn);
      this.turnFinished.set(ownedTurn, Date.parse(event.at || '') || this.turnFinished.get(ownedTurn) || Date.now());
      if (!this.replaying) this.requestUpdate();
      return;
    }
    if (!this.replaying && this.agentEvents && (event.type.startsWith('delegate.') || event.type === 'tool.started' || event.type === 'tool.completed'))
      this.agentEvents = [...this.agentEvents, event];
    if (['input.accepted', 'assistant.delta', 'commentary.delta', 'tool.started', 'tool.completed', 'delegate.spawned', 'delegate.completed', 'delegate.message', 'delegate.step', 'turn.completed', 'turn.cancelled', 'turn.continued', 'error'].includes(event.type)) {
      if (this.replaying) this.trajectory.push(event);
      else this.trajectory = [...this.trajectory, event];
    }
    // A history replay renders once at the end; cloning every intermediate
    // block array makes a long transcript quadratic before the first paint.
    const blocks = this.replaying ? this.blocks : [...this.blocks];
    const eventTime = Date.parse(event.at || '') || Date.now();
    let inputTurn: number | undefined;
    const markStart = (turn: number) => {
      const previous = this.turnStarted.get(turn);
      if (previous === undefined || eventTime < previous) this.turnStarted.set(turn, eventTime);
    };
    if (event.type === 'input.accepted' && event.source === 'browser' && event.inputId?.startsWith('question-answer:')) {
      for (let i = blocks.length - 1; i >= 0; i--) {
        if (blocks[i].kind === 'question' && blocks[i].source === 'question.suggested' &&
          event.inputId.startsWith(`question-answer:${blocks[i].id}:`) && !blocks[i].done) {
          blocks[i] = { ...blocks[i], done:true };
          break;
        }
      }
    }
    if (event.type === 'voice.input.delta' || event.type === 'voice.output.delta') {
      const role = event.type === 'voice.input.delta' ? 'user' : 'assistant';
      const entries = [...this.voiceEntries];
      const last = entries[entries.length - 1];
      if (last?.role === role && !last.done) entries[entries.length - 1] = { ...last, text:last.text + (event.text || '') };
      else entries.push({ role, text:event.text || '', at:event.at });
      this.voiceEntries = entries;
    }
    else if (event.type === 'voice.input.done' || event.type === 'voice.output.done') {
      const role = event.type === 'voice.input.done' ? 'user' : 'assistant';
      const entries = [...this.voiceEntries];
      const last = entries[entries.length - 1];
      if (last?.role === role) entries[entries.length - 1] = { ...last, done:true };
      this.voiceEntries = entries;
    }
    else if (event.type === 'watch.alert') {
      if(!blocks.some(block=>block.kind==='watch-alert' && block.id===event.id)) blocks.push({key:++this.nextBlockKey,turn:this.currentTurn,kind:'watch-alert',id:event.id,text:event.text || '',at:event.at,output:event.raw,done:true});
    }
    else if (event.type === 'question.requested' || event.type === 'question.suggested') {
      const request = event.raw as {questions?:QuestionPrompt[]; unavailable?:string} | undefined;
      const questions = request?.questions;
      if (questions?.length && !blocks.some(block => block.kind === 'question' && block.id === event.itemId)) {
        // A question request, like a tool call, keeps preceding assistant text
        // in the in-turn timeline instead of treating it as the final reply.
        const last = blocks[blocks.length - 1];
        if (last?.kind === 'assistant' && last.turn === this.currentTurn && last.channel !== 'voice' && !last.done)
          blocks[blocks.length - 1] = { ...last, kind:'commentary', done:true };
        this.workCollapsedWhileWorking.delete(this.currentTurn);
        blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'question', id:event.itemId, source:event.type, input:questions, text:request?.unavailable || '', done:!!request?.unavailable, at:event.at });
      }
    }
    else if (event.type === 'question.answered' || event.type === 'question.resolved') {
      const index = blocks.findIndex(block => block.kind === 'question' && block.id === event.itemId);
      if (index >= 0) blocks[index] = { ...blocks[index], done:true, text:event.type === 'question.resolved' ? event.message || 'Question closed' : 'Answered' };
    }
    else if (event.type === 'turn.started') {
      if (this.turnGeneration && event.generationId && this.turnGeneration !== event.generationId) {
        const pendingKeys = new Set(this.pendingInputs.values());
        const pending = blocks.findIndex((block, index) => index >= this.turnStart && block.kind === 'user' && pendingKeys.has(block.key));
        this.recoverTurnBoundary(blocks, pending < 0 ? blocks.length : pending);
      }
      this.turnGeneration = event.generationId || this.turnGeneration;
      if (event.generationId) this.generationTurns.set(event.generationId, this.currentTurn);
      if (event.model || event.provider) this.turnModels.set(this.currentTurn, [[event.provider, event.model].filter(Boolean).join(' / ')]);
      this.busy = true;
      markStart(this.currentTurn);
      if (!blocks.some(block => block.turn === this.currentTurn && block.kind === 'progress')) blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'progress', text:'Working…', at:event.at });
    }
    else if (event.type === 'operator.lane.report') {
      this.upsertLaneCard(blocks, event, true);
      if (!this.replaying) void sdkChats.refresh();
    }
    else if (event.type === 'input.accepted' && (event.origin?.type === 'operator-lane' || event.source === 'operator-lane')) {
      // The report event normally precedes this harness input. If a history
      // page begins between them, the server-owned origin reconstructs it.
      if (event.origin?.chatId && !blocks.some(block => block.kind === 'lane-report' && block.id === event.origin?.chatId && block.text === event.text))
        this.upsertLaneCard(blocks, event, true);
      this.busy = true;
      inputTurn = this.currentTurn;
      markStart(this.currentTurn);
    }
    else if (event.type === 'input.accepted' && (event.origin?.type === 'chat-message' || event.origin?.type === 'external-tool')) {
      const origin = event.origin;
      // Proxied chat origins carry a sender ID but no harness or host.
      const source = origin.type === 'chat-message' && origin.name === 'Remote chat' && !origin.harness ? 'remote-chat' : undefined;
      blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'chat-message', id:origin.chatId, name:origin.name, harness:origin.harness,
        laneState:origin.status, relation:origin.type === 'external-tool' ? 'external-tool' : origin.relation || 'chat-to-chat', source, text:event.text || '', at:event.at, done:true });
      this.busy = true;
      inputTurn = this.currentTurn;
      markStart(this.currentTurn);
    }
    else if (event.type === 'input.accepted' && event.source === 'voice') {
      this.voiceEntries = [...this.voiceEntries, { role:'task', text:event.text || '', at:event.at }];
      blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'chat-message', name:'voice', relation:'chat-to-chat', source:'voice', text:event.text || '', at:event.at, done:true });
      this.busy = true;
      markStart(this.currentTurn);
    }
    else if (event.type === 'input.accepted') {
      this.recoveryRequired = false;
      this.recoveryError = '';
      this.recoveryErrorDetail = '';
      if (event.source === 'recovery') {
        this.busy = true;
        markStart(this.currentTurn);
      } else {
        const pendingKey = event.inputId ? this.pendingInputs.get(event.inputId) : undefined;
        if (event.inputId) this.pendingInputs.delete(event.inputId);
        const pendingIndex = pendingKey === undefined ? -1 : blocks.findIndex(block => block.key === pendingKey);
        const anchor = event.inputId ? this.completedInputAnchors.get(event.inputId) : undefined;
        const start = pendingIndex < 0 ? blocks.length : pendingIndex;
        if (event.kind === 'user' && anchor === undefined) {
          const previous = blocks.slice(this.turnStart, start);
          const hasInput = previous.some(block => block.kind === 'user' && block.id && block.id !== event.inputId);
          const hasActivity = previous.some(block => block.kind === 'assistant' || block.kind === 'commentary' || block.kind === 'tool');
          if (hasInput && hasActivity) this.recoverTurnBoundary(blocks, start);
        }
        if (pendingIndex >= 0) {
          inputTurn = blocks[pendingIndex].turn;
          blocks[pendingIndex] = { ...blocks[pendingIndex], kind:event.kind === 'steer' ? 'interjection' : 'user', text:event.text || blocks[pendingIndex].text, source:event.source, id:event.kind === 'user' ? event.inputId : undefined, at:event.at, attachments:event.attachments || blocks[pendingIndex].attachments };
        } else
        if (event.kind === 'steer') {
          inputTurn = this.currentTurn;
          const last = blocks[blocks.length - 1];
          if (last?.kind === 'assistant') blocks[blocks.length - 1] = { ...last, done:true };
          blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'interjection', id:event.inputId, at:event.at, text:event.text || '' });
        } else {
          // The harness can stream a fast reply before its send receipt arrives.
          const anchoredTurn = anchor === undefined ? undefined : blocks.find(b => b.key === anchor)?.turn;
          let at = anchor === undefined ? (blocks.slice(this.turnStart).some(b => b.channel === 'voice') ? blocks.length : this.turnStart) : blocks.findIndex(b => b.key === anchor);
          if (at < 0) at = this.turnStart;
          while (blocks[at]?.kind === 'user') at++;
          const turn = anchoredTurn ?? blocks[at]?.turn ?? this.currentTurn;
          inputTurn = turn;
          blocks.splice(at, 0, { key:++this.nextBlockKey, turn, kind:'user', source:event.source, id:event.inputId, at:event.at, text:event.text || '', attachments:event.attachments || [] });
          if (at < this.turnStart) this.turnStart++;
        }
        markStart(inputTurn);
        if (inputTurn === this.currentTurn) this.busy = true;
      }
    }
    else if (event.type === 'assistant.delta') {
      markStart(this.currentTurn);
      const messageId = orderedAssistantText ? event.itemId : undefined;
      const index = unified && messageId
        ? blocks.findLastIndex(block => block.kind === 'assistant' && block.turn === this.currentTurn && block.id === messageId)
        : blocks.length - 1;
      const last = blocks[index];
      if (last?.kind === 'assistant' && last.turn === this.currentTurn && last.channel !== 'voice' && !last.done && last.id === messageId)
        blocks[index] = { ...last, text:last.text + (event.text || ''), at:event.at || last.at };
      else blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'assistant', channel:'task', id:messageId, at:event.at, firstDeltaAt:event.at, text:event.text || '' });
    } else if (event.type === 'assistant.interim' && !orderedAssistantText) {
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'assistant' && last.channel !== 'voice' && !last.done) blocks[blocks.length - 1] = { ...last, kind:'commentary', done:true };
    } else if (event.type === 'work.activity' || event.type === 'tool.started' || event.type === 'tool.completed') {
      const compact = event.type === 'work.activity';
      const completed = event.type === 'tool.completed' || compact && event.kind === 'completed';
      const input = event.inputId ? blocks.find(block => block.kind === 'user' && block.id === event.inputId) : undefined;
      const index = event.toolId ? blocks.findLastIndex(block => block.kind === 'tool' && block.id === event.toolId &&
        (input ? block.turn === input.turn : completed || block.turn === this.currentTurn && !block.done)) : -1;
      const previous = blocks[index];
      const turn = input?.turn ?? previous?.turn ?? this.currentTurn;
      if (!compact) markStart(turn);
      const last = blocks.at(-1);
      if (!input && turn === this.currentTurn && last?.kind === 'assistant' && last.turn === turn && last.channel !== 'voice') {
        if (orderedAssistantText && completed && !previous?.done)
          blocks[blocks.length - 1] = { ...last, done:true, toolBoundary:true };
        else if (!orderedAssistantText && !completed && !last.done)
          blocks[blocks.length - 1] = { ...last, kind:'commentary', done:true };
      }
      const failed = event.failed || previous?.failed;
      const tool: Block = {
        ...previous, key:previous?.key ?? ++this.nextBlockKey, kind:'tool', turn, id:event.toolId,
        name:event.name || previous?.name || 'Tool', text:completed ? (failed ? 'Failed' : 'Completed') : 'Running',
        done:completed, failed, lightweight:compact && (!previous || previous.lightweight),
        summary:event.summary || previous?.summary,
        input:completed ? previous?.input : event.raw ?? previous?.input,
        output:completed ? event.raw ?? previous?.output : previous?.output,
      };
      if (index >= 0) blocks[index] = tool;
      else if (input) {
        // Recovered activity can arrive after its turn has already been journaled.
        const preceding = event.itemId ? blocks.find(block =>
          block.kind === 'assistant' && block.turn === turn && block.id === event.itemId) : undefined;
        const anchor = blocks.indexOf(preceding || input);
        const after = blocks.findIndex((block, position) => position > anchor &&
          (block.turn > turn || block.turn === turn && block.kind === 'assistant'));
        blocks.splice(after < 0 ? blocks.length : after, 0, tool);
        if (turn < this.currentTurn) this.turnStart++;
      } else blocks.push(tool);
    } else if (event.type === 'commentary.delta') {
      markStart(this.currentTurn);
      const index = event.itemId ? blocks.findIndex(block => block.kind === 'commentary' && block.turn === this.currentTurn && block.id === event.itemId) : blocks.length - 1;
      const last = blocks[index];
      if (last?.kind === 'commentary' && last.turn === this.currentTurn && !last.done && last.id === event.itemId) blocks[index] = { ...last, text:last.text + (event.text || ''), done:event.complete };
      else if (event.text) blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'commentary', text:event.text, id:event.itemId, done:event.complete });
    } else if (event.type === 'delegate.spawned' && event.childSessionId) {
      markStart(this.currentTurn);
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'assistant' && last.turn === this.currentTurn && last.channel !== 'voice' && !last.done)
        blocks[blocks.length - 1] = { ...last, kind:'commentary', done:true };
      if (!blocks.some(block => block.kind === 'delegate' && block.id === event.childSessionId))
        blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'delegate', text:'Running', name:event.agent || 'Agent', id:event.childSessionId });
    } else if (event.type === 'delegate.completed' && event.childSessionId) {
      const index = blocks.findIndex(block => block.kind === 'delegate' && block.id === event.childSessionId);
      if (index >= 0) blocks[index] = { ...blocks[index], text:event.failed ? 'Failed' : 'Completed', done:true, failed:event.failed };
      else blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'delegate', text:event.failed ? 'Failed' : 'Completed', name:event.agent || 'Agent', id:event.childSessionId, done:true, failed:event.failed });
    } else if (event.type === 'tool.result') {
      let index = -1; for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i].kind === 'tool' && blocks[i].id === event.toolId) { index = i; break; }
      if (index >= 0) blocks[index] = { ...blocks[index], output:event.raw, done:true };
    } else if (event.type === 'turn.continued') {
      for (const b of blocks) if (b.kind === 'assistant' || b.kind === 'commentary') b.done = true;
    } else if (event.type === 'turn.completed') {
      this.recoveryRequired=false;
      if(this.chat) this.chat={...this.chat,state:'ready',recoveryChecking:false};
      this.busy = false;
      this.stopping = false;
      this.turnFinished.set(this.currentTurn, eventTime);
      const anchor = blocks[this.turnStart]?.key;
      if (anchor !== undefined) for (const id of event.inputIds || []) this.completedInputAnchors.set(id, anchor);
      this.advanceTurn(blocks);
      if (!this.replaying) void sdkChats.refresh();
    }
    else if (event.type === 'turn.cancelled') {
      this.recoveryRequired=false;
      if(this.chat) this.chat={...this.chat,state:'ready',recoveryChecking:false};
      this.busy = false;
      this.stopping = false;
      this.turnFinished.set(this.currentTurn, eventTime);
      const status = event.cancelReason === 'question_dismissed' ? 'Question dismissed'
        : event.cancelReason === 'user' || (!event.cancelReason && this.stopRequests.has(this.currentTurn))
          ? 'Stopped by you' : 'Turn cancelled';
      this.unsuccessfulTurns.set(this.currentTurn, status);
      this.advanceTurn(blocks);
      if (!this.replaying) void sdkChats.refresh();
    }
    else if (event.type === 'work.attention') {
      if (!this.replaying) this.queueWorkReferencesRefresh();
      if (event.workId) {
        if (!blocks.some(block => block.kind === 'work-digest')) blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'work-digest', text:'', at:event.at });
        const next = new Map(this.workDigest);
        const key=this.workKey(event.workId);
      const previous = next.get(key);
        next.set(key, { remoteHost:this.chat?.remoteHost || '', namespace:this.workSources.get(this.chat?.remoteHost || '')?.namespace, workId:event.workId, text:event.text || 'Work needs attention.', at:event.at || '', count:(previous?.count || 0) + 1, work:previous?.work, proposedRevision:previous?.proposedRevision });
        this.workDigest = next;
        if (!this.replaying) this.queueWorkDigestRefresh();
      } else blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'status', text:event.text || 'Work needs attention.', at:event.at });
    }
    else if (event.type === 'work.goal.proposed' && event.workId) {
      if (!blocks.some(block => block.kind === 'work-digest')) blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'work-digest', text:'', at:event.at });
      const next = new Map(this.workDigest);
      const key=this.workKey(event.workId);
      const previous = next.get(key);
      const proposedRevision = Math.max(previous?.proposedRevision ?? 0, event.workGoalRevision ?? 0);
      next.set(key, { remoteHost:this.chat?.remoteHost || '', namespace:this.workSources.get(this.chat?.remoteHost || '')?.namespace, workId:event.workId, text:'', at:event.at || '', count:0, ...previous, proposedRevision });
      this.workDigest = next;
      if (!this.replaying) {
        this.queueWorkReferencesRefresh();
        this.queueWorkDigestRefresh();
      }
    }
    else if (event.type === 'goal.progress') {
      if (this.chat) this.chat = { ...this.chat, goalState: event.goalState, goalReason: event.goalReason, goalSummary: event.goalSummary };
    }
    else if (event.type === 'operator.lane.status') {
      this.upsertLaneCard(blocks, event, false);
      if (!this.replaying) void sdkChats.refresh();
    }
    else if (event.type === 'task.cancel.requested') {
      this.stopRequests.set(this.currentTurn, {id:event.itemId, at:eventTime});
    }
    else if (event.type === 'task.cancel.unconfirmed') {
      const turn = event.itemId ? [...this.stopRequests].find(([, request]) => request.id === event.itemId)?.[0] : this.currentTurn;
      const request = turn === undefined ? undefined : this.stopRequests.get(turn);
      if (turn !== undefined && request && !this.turnFinished.has(turn)) this.stopRequests.set(turn, {...request, unconfirmed:true, detail:event.message});
      this.stopping = false;
    }
    else if (event.type === 'voice.session.error') {
      const message = event.message || 'Voice connection lost.';
      this.voiceEntries = [...this.voiceEntries, { role:'error', text:message, at:event.at }];
      blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'status', text:message, at:event.at });
      if (!this.replaying) {
        if (event.generationId) sdkVoiceCall.stopProvider(this.activeSession, event.generationId);
        void fetchVoiceStatus().then(status => {
          this.voiceAvailable = status.enabled && !status.restartRequired;
        });
      }
    }
    else if (event.type === 'session.harness.changed') { if (!this.replaying) void sdkChats.refresh(); }
    else if (event.type === 'session.renamed') { if (!this.replaying) void sdkChats.refresh(); }
    else if (event.type==='session.uncertain' && event.recovery==='checking') {
      this.busy=false;
      this.recoveryRequired=false;
      if(this.chat) this.chat={...this.chat,state:'uncertain',recoveryChecking:true};
      if(!this.replaying) void sdkChats.refresh();
    }
    else if (event.type === 'error' || event.type === 'session.uncertain' || event.type === 'session.recovery-required') {
      this.turnFinished.set(this.currentTurn, eventTime);
      this.unsuccessfulTurns.set(this.currentTurn, this.stopRequests.has(this.currentTurn) ? 'Stop unconfirmed' : event.type === 'error' ? 'Turn failed' : 'Outcome unknown');
      this.stopping = false;
      if (event.type === 'error') blocks.push({ key:++this.nextBlockKey, turn:this.currentTurn, kind:'error', text:event.message || 'Session error' });
      else {this.recoveryRequired = true;if(this.chat) this.chat={...this.chat,state:'uncertain',recoveryChecking:false};}
      this.advanceTurn(blocks);
      this.busy = false;
      if (!this.replaying) void sdkChats.refresh();
    }
    if (event.type === 'input.accepted' && event.generationId && inputTurn !== undefined) this.generationTurns.set(event.generationId, inputTurn);
    if (event.type === 'input.accepted' && inputTurn !== undefined && !this.turnModels.has(inputTurn) && (event.model || event.provider))
      this.turnModels.set(inputTurn, [[event.provider, event.model].filter(Boolean).join(' / ')]);
    if (inputTurn !== undefined && !this.turnFinished.has(inputTurn)) {
      const progress = blocks.findIndex(block => block.turn === inputTurn && block.kind === 'progress');
      const text = 'Message sent · Working…';
      if (progress < 0) blocks.push({ key:++this.nextBlockKey, turn:inputTurn, kind:'progress', text, at:event.at });
      else blocks[progress] = { ...blocks[progress], text };
    }
    this.blocks = blocks;
    if (this.replaying) return;
    if (this.detailsDeferred && !this.submittingSessions.has(this.activeSession) && !this.pendingInputs.size) void this.loadDetails();
    const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
    const follow = !body || body.scrollHeight - body.scrollTop - body.clientHeight < 100;
    const epoch = this.historyEpoch;
    if (follow) { const count = this.transcriptRows().length; this.visibleStart = count <= 80 ? 0 : Math.max(0, count - 35); this.visibleEnd = count; }
    void this.updateComplete.then(() => {
      if (epoch !== this.historyEpoch) return;
      if (follow) {
        const b = this.shadowRoot?.querySelector<HTMLElement>('.body');
        if (b) b.scrollTop = b.scrollHeight;
      }
      this.updateScrollBottomVisibility();
    });
  }
  private markdown(block: Block, index: number, preserveNewlines = false) {
    const showRawIds = this.blocks.some(input => input.turn === block.turn &&
      (input.kind === 'user' || input.kind === 'interjection') &&
      /(?:^|[.!?]\s+)(?:please\s+)?(?:show|give|include|provide|print|display|return|list|what (?:is|are))\b[^.!?\n]{0,80}\b(?:raw|canonical|internal)\s+(?:work(?: item)?\s+)?ids?\b/i.test(input.text));
    const policy = this.workMarkdownPolicy(showRawIds, block);
    const markerStart = 'visualize';
    const markerEnd = '';
    const pieces: unknown[] = [];
    let position = 0;
    let searchFrom = 0;
    let part = 0;
    const markdownPart = (source: string) => {
      const key = `${index}:${part++}`;
      let parser = this.parsers.get(key);
      if (!parser) { parser = new MarkdownStream(); this.parsers.set(key, parser); }
      const segments = parser.update(source, !block.done);
      if (!preserveNewlines) return renderSegments(segments, policy);
      let hasContent = false;
      return html`${segments.map(segment => segment.tokens.map((token, tokenIndex) => {
        if (token.type === 'space') {
          const blankLines = Math.max(0, (token.raw.match(/\n/g)?.length || 0) - Number(hasContent));
          return blankLines ? html`<div aria-hidden="true" style=${`height:${blankLines}lh`}></div>` : nothing;
        }
        hasContent = true;
        return keyed(`${segment.key}:${tokenIndex}`, renderSegments([{ ...segment, tokens:[token] }], policy));
      }))}`;
    };
    while (position < block.text.length) {
      const start = block.text.indexOf(markerStart, searchFrom);
      if (start < 0) break;
      const end = block.text.indexOf(markerEnd, start + markerStart.length);
      if (end < 0) break;
      const payload = block.text.slice(start + markerStart.length, end);
      let reference: { path?: unknown; mode?: unknown } | null = null;
      if (payload.length <= 4096) {
        try { reference = JSON.parse(payload) as { path?: unknown; mode?: unknown }; }
        catch { /* Malformed markers remain readable as text. */ }
      }
      if (typeof reference?.path !== 'string' || !reference.path.startsWith('/')) {
        searchFrom = end + markerEnd.length;
        continue;
      }
      pieces.push(markdownPart(block.text.slice(position, start)));
      pieces.push(html`<chiso-chat-visualization
        .path=${reference.path}
        .projectPath=${this.chat?.projectPath || ''}
        .sessionId=${this.sessionId}
        .remoteHost=${this.chat?.remoteHost || ''}
        mode=${reference.mode === 'wide' ? 'wide' : ''}
      ></chiso-chat-visualization>`);
      position = end + markerEnd.length;
      searchFrom = position;
    }
    pieces.push(markdownPart(block.text.slice(position)));
    return html`${pieces}`;
  }
  private async openFileCitation(path: string, line?: number) {
    const detail: FileReferenceNavigation = {
      path, line, sessionId:this.sessionId,
      remoteHost:this.chat?.remoteHost || this.sideRemoteHost || '',
      projectPath:this.chat?.projectPath || '',
    };
    // An embedded chat offers navigation to its enclosing utility host first.
    // A main chat or pop-out has no enclosing host and opens its own file tab.
    if (!this.dispatchEvent(new CustomEvent(fileReferenceOpen, {
      detail, bubbles:true, composed:true, cancelable:true,
    }))) return;
    this.setPaneMode('split');
    await this.updateComplete;
    await this.renderRoot.querySelector<ChisoSDKUtility>('chiso-sdk-utility')?.showCitation(path, line, detail);
  }
  private workMarkdownPolicy(showRawIds: boolean, block: Block) {
    const host = this.chat?.remoteHost || '';
    const messageId = block.id || block.firstDeltaAt || block.at;
    const storageKey = this.sessionId && messageId && (['user', 'assistant', 'interjection', 'commentary'].includes(block.kind))
      ? `chiso-chat-references:v1:${JSON.stringify([host, this.sessionId, block.kind, messageId])}`
      : '';
    let bindings = this.chatReferenceBindings.get(block.key);
    if (!bindings) {
      bindings = new Map();
      this.chatReferenceBindings.set(block.key, bindings);
    }
    if (storageKey) {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '[]') as Array<[string, { id: string; host: string }]>;
        for (const [reference, identity] of saved) bindings.set(reference, identity);
      } catch { /* Keep bindings available in memory when storage is unavailable. */ }
    }
    const policy = chatMarkdownPolicyForWork(this.workReferences, this.sessionId, host,
      (item, trigger, ownerOnly) => this.openWorkItem(item.id, trigger, item.title, item.remoteHost, ownerOnly),
      showRawIds, bindings, storageKey ? () => {
        try { localStorage.setItem(storageKey, JSON.stringify([...bindings])); }
        catch { /* Keep bindings available in memory when storage is unavailable. */ }
      } : undefined);
    const reference = policy.reference;
    if ((block.kind === 'assistant' || block.kind === 'question') && this.chat) policy.reference = (href, label) => {
      const file = chatFileReference(href);
      if (!file) return reference?.(href, label) ?? null;
      const name = label || file.path.split('/').pop() || file.path;
      const location = file.line ? `${file.path}, line ${file.line}` : file.path;
      return html`<chiso-ui-button class="md-file-link" variant="quiet"
        .tooltip=${location} .accessibleLabel=${`Open ${name} in Files (${location})`}
        @click=${() => void this.openFileCitation(file.path, file.line)}>
        <span class="md-file-icon" aria-hidden="true">${icon(FileCode,{size:15})}</span>
        <span class="md-file-label">${name}</span>
        ${file.line ? html`<span class="md-file-line" aria-hidden="true">L${file.line}</span>` : nothing}
      </chiso-ui-button>`;
    };
    return policy;
  }
  private userBubble(block: Block) {
    const text = this.workMarkdownPolicy(true, block).sentText(block.text);
    return html`<div class="bubble">${text}${block.attachments?.map(attachment => attachment.kind === 'image'
      ? html`<img src=${apiPath(remoteChatPath(this.chat?.remoteHost || '', `/api/sdk-chat-attachments/${encodeURIComponent(attachment.id)}`))} alt=${attachment.name} loading="lazy">`
      : html`<a href=${apiPath(remoteChatPath(this.chat?.remoteHost || '', `/api/sdk-chat-attachments/${encodeURIComponent(attachment.id)}`))} target="_blank" rel="noopener">${attachment.name}</a>`)}</div>`;
  }
  private hasFiles(event: DragEvent) { return Array.from(event.dataTransfer?.types || []).includes('Files'); }
  private onDragEnter(event: DragEvent) { if (!this.hasFiles(event)) return; event.preventDefault(); this.dragDepth++; this.dropActive = true; }
  private onDragOver(event: DragEvent) { if (!this.hasFiles(event)) return; event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; this.dropActive = true; }
  private onDragLeave(event: DragEvent) { if (!this.hasFiles(event)) return; event.preventDefault(); this.dragDepth = Math.max(0, this.dragDepth - 1); if (!this.dragDepth) this.dropActive = false; }
  private onDrop(event: DragEvent) {
    if (!this.hasFiles(event)) return;
    event.preventDefault(); event.stopPropagation(); this.resetDrop();
    if (this.sideParentId && !this.sessionId) return;
    this.addFiles(Array.from(event.dataTransfer?.files || []));
  }
  private onPick(event: Event) {
    const input = event.target as HTMLInputElement;
    this.addFiles(Array.from(input.files || [])); input.value = '';
  }
  private onPaste(event: ClipboardEvent) {
    if (this.sideParentId && !this.sessionId) return;
    const images = pastedImageFiles(event);
    if (!images.length) return;
    event.preventDefault();
    this.clipboardError = '';
    this.addFiles(images);
  }
  private async pasteImageFromClipboard() {
    this.clipboardError = '';
    const sessionId = this.activeSession;
    try {
      const files = await readClipboardImageFiles();
      if (this.activeSession === sessionId) this.addFiles(files);
    } catch (error) {
      if (this.activeSession === sessionId) this.clipboardError = error instanceof Error ? error.message : String(error);
    }
  }
  private attachmentPicker() {
    return html`<input class="file-input" type="file" multiple @change=${this.onPick} aria-label="Choose files to attach">${chatComposerAttachment(() => this.shadowRoot?.querySelector<HTMLInputElement>('.file-input')?.click(), this.amplifierVision === false ? undefined : () => void this.pasteImageFromClipboard())}`;
  }
  private addFiles(files: File[]) {
    for (const file of files) {
      if (this.amplifierVision === false && file.type.startsWith('image/')) {
        this.clipboardError = 'Choose a vision-capable Amplifier model to attach images.';
        continue;
      }
      // The upload response is authoritative about image versus generic file.
      const item: Attachment = { localId: crypto.randomUUID(), file, preview:file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined, uploading: true };
      this.attachments = [...this.attachments, item];
      void this.upload(item);
    }
  }
  private async upload(item: Attachment) {
    const form = new FormData(); form.append('file', item.file);
    try {
      const response = await fetch(apiPath(remoteChatPath(this.chat?.remoteHost || '', '/api/sdk-chat-attachments')), {
        method: 'POST', headers: { 'X-Chiso-Chat-Attachment': '1' }, body: form,
      });
      const body = await response.text();
      let payload: { id?: string; kind?: string; reason?: string } = {};
      try { payload = JSON.parse(body) as typeof payload; } catch { /* Preserve non-JSON server errors below. */ }
      if (!response.ok) throw new Error(payload.reason || body.trim() || `Upload failed (${response.status})`);
      if (!payload.id || !payload.kind) throw new Error('Upload response lacked attachment details');
      if (!this.attachments.some(a => a.localId === item.localId)) return;
      if (payload.kind !== 'image' && item.preview) URL.revokeObjectURL(item.preview);
      this.attachments = this.attachments.map(a => a.localId === item.localId
        ? { ...a, id: payload.id, kind: payload.kind, preview:payload.kind === 'image' ? item.preview : undefined, uploading: false } : a);
    } catch (error) {
      if (!this.attachments.some(a => a.localId === item.localId)) return;
      this.attachments = this.attachments.map(a => a.localId === item.localId
        ? { ...a, uploading: false, error: error instanceof Error ? error.message : String(error) } : a);
    }
  }
  private removeAttachment(localId: string) {
    this.cancelQueuedSend();
    const item = this.attachments.find(a => a.localId === localId);
    if (item?.preview) URL.revokeObjectURL(item.preview);
    this.attachments = this.attachments.filter(a => a.localId !== localId);
  }
  private detail(value: unknown): string {
    if (value == null) return 'No detail was supplied by the harness.';
    let rendered: string;
    if (typeof value === 'string') rendered = value || '(empty)';
    else if (Array.isArray(value)) rendered = value.map(item => item && typeof item === 'object' && 'text' in item
      ? String((item as { text: unknown }).text) : JSON.stringify(item, null, 2)).join('\n');
    else rendered = JSON.stringify(value, null, 2) || String(value);
    const limit = 12000;
    return rendered.length > limit ? `${rendered.slice(0, limit)}\n… truncated after ${limit.toLocaleString()} characters (${rendered.length.toLocaleString()} total)` : rendered;
  }
  private toolInput(value: unknown): unknown {
    if (!value || typeof value !== 'object') return value;
    const raw = value as Record<string, unknown>;
    if (raw.type === 'tool_use') return raw.input;
    if (raw.type === 'commandExecution') return { command:raw.command, cwd:raw.cwd };
    if (raw.type === 'mcpToolCall') return { server:raw.server, tool:raw.tool, arguments:raw.arguments };
    return value;
  }
  private toolOutput(value: unknown): unknown {
    if (!value || typeof value !== 'object') return value;
    const raw = value as Record<string, unknown>;
    if (raw.type === 'tool_result') return raw.content;
    if (raw.type === 'commandExecution') return `Exit code: ${raw.exitCode ?? 'unknown'} · ${raw.status || 'unknown'}\n\n${raw.aggregatedOutput || ''}`;
    if (raw.type === 'mcpToolCall') return { result:raw.result, error:raw.error, status:raw.status };
    if (typeof raw.output === 'string') return `Exit code: ${raw.exitCode ?? 'unknown'} · ${raw.status || 'unknown'}\n\n${raw.output}`;
    if (raw.output && typeof raw.output === 'object') {
      const output = raw.output as Record<string, unknown>;
      if (typeof output.content === 'string') return output.content;
      if ('stdout' in output || 'stderr' in output) return `Exit code: ${output.returncode ?? 'unknown'}\n${output.stderr ? `stderr:\n${output.stderr}\n` : ''}\n${output.stdout || ''}`;
    }
    return value;
  }
  private toolFailed(block: Block): boolean {
    if (block.failed) return true;
    if (!block.done || !block.output || typeof block.output !== 'object') return false;
    const result = block.output as Record<string, unknown>;
    if (result.status === 'failed' || result.is_error === true || result.isError === true || result.error) return true;
    if (typeof result.exitCode === 'number' && result.exitCode !== 0) return true;
    const output = result.output;
    return !!output && typeof output === 'object' && typeof (output as Record<string, unknown>).returncode === 'number'
      && (output as Record<string, unknown>).returncode !== 0;
  }
  private agents(): AgentView[] {
    const events = this.agentEvents ?? this.trajectory;
    const delegates = events.filter(event => event.type === 'delegate.spawned');
    const toolBlocks = this.agentEvents ? (() => {
      const ids = new Set(delegates.map(event => event.toolId).filter(Boolean));
      const byTool = new Map<string, Block>();
      for (const event of events) {
        if (!event.toolId || !ids.has(event.toolId) || (event.type !== 'tool.started' && event.type !== 'tool.completed')) continue;
        const block: Block = byTool.get(event.toolId) || { key:byTool.size, turn:0, kind:'tool', text:'Running', id:event.toolId };
        if (event.type === 'tool.started') { block.name = event.name; block.input = event.raw; }
        else { block.done = true; block.failed = event.failed; block.output = event.raw; }
        byTool.set(event.toolId, block);
      }
      return [...byTool.values()];
    })() : this.blocks.filter(block => block.kind === 'tool');
    const byId = new Map<string, AgentView>();
    const add = (id: string, name: string, parentId: string) => {
      let agent = byId.get(id);
      if (!agent) { agent = { id, name, parentId, status:'Running', progress:'', legs:[], steps:[] }; byId.set(id, agent); }
      if (name && name !== 'Agent') agent.name = name;
      return agent;
    };
    for (const block of toolBlocks.filter(block => /^(delegate|Agent|Task|subAgentActivity)$/i.test(block.name || ''))) {
      const input = this.toolInput(block.input);
      const fields = input && typeof input === 'object' ? input as Record<string, unknown> : {};
      if (block.name === 'subAgentActivity' && fields.kind !== 'started') continue;
      const spawned = delegates.find(event => event.toolId === block.id);
      const output = this.toolOutput(block.output);
      const result = output && typeof output === 'object' ? output as Record<string, unknown> : {};
      const body = result.output && typeof result.output === 'object' ? result.output as Record<string, unknown> : result;
      const id = spawned?.childSessionId || (typeof body.session_id === 'string' ? body.session_id : '') || (typeof fields.agentThreadId === 'string' ? fields.agentThreadId : '') || block.id || String(block.key);
      const name = (typeof fields.agent === 'string' ? fields.agent : '') || (typeof fields.subagent_type === 'string' ? fields.subagent_type : '') || spawned?.agent || (typeof fields.agentPath === 'string' ? fields.agentPath : '') || block.name || 'Agent';
      const task = fields.instruction || fields.prompt || fields.description || fields.task || fields.message;
      const reply = body.response || body.output || output;
      const agent = add(id, name, spawned?.parentSessionId || this.sessionId);
      const status = block.done ? this.toolFailed(block) ? 'Failed' : 'Completed' : 'Running';
      agent.legs.push({ task:typeof task === 'string' ? task : '', reply:block.done && block.name !== 'subAgentActivity' ? this.detail(reply) : '', status });
      agent.status = status;
    }
    for (const event of delegates) if (event.childSessionId) {
      const agent = add(event.childSessionId, event.agent || 'Agent', event.parentSessionId || this.sessionId);
      const startedAt = Date.parse(event.at || '');
      if (Number.isFinite(startedAt) && (agent.startedAt === undefined || startedAt < agent.startedAt)) agent.startedAt = startedAt;
    }
    for (const event of events) if (event.childSessionId) {
      const agent = byId.get(event.childSessionId);
      if (!agent) continue;
      if (event.type === 'delegate.message') agent.progress = event.complete ? event.text || '' : agent.progress + (event.text || '');
      if (event.type === 'delegate.completed') {
        agent.status = event.failed ? 'Failed' : 'Completed';
        const finishedAt = Date.parse(event.at || '');
        if (Number.isFinite(finishedAt)) agent.finishedAt = finishedAt;
      }
      if (event.type === 'delegate.step') {
        const id = event.toolId || `${agent.steps.length}`;
        const step = agent.steps.find(item => item.id === id);
        if (step) { step.status = event.kind === 'completed' ? 'Completed' : 'Running'; step.detail = event.raw ?? step.detail; }
        else agent.steps.push({ id, name:event.name || 'Work', status:event.kind === 'completed' ? 'Completed' : 'Running', detail:event.raw });
      }
    }
    return [...byId.values()];
  }
  private openAgent(id: string) {
    this.stopDictation();
    if (!this.selectedAgent) this.parentScrollTop = this.shadowRoot?.querySelector<HTMLElement>('.body')?.scrollTop || 0;
    this.selectedAgent = id;
    void this.loadAgentHistory();
    this.agentNotice = '';
    if (!this.detailsLoaded) void this.loadDetails();
    void this.updateComplete.then(() => { const body = this.shadowRoot?.querySelector<HTMLElement>('.body'); if (body) body.scrollTop = 0; this.fitComposer('agent'); });
  }
  private returnToParent() {
    this.stopDictation();
    this.selectedAgent = '';
    this.agentNotice = '';
    void this.updateComplete.then(() => {
      const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
      if (body) { body.scrollTop = this.parentScrollTop; this.updateVisibleRows(); }
      this.fitComposer('message');
    });
  }
  private agentBreadcrumbs(agents: AgentView[]) {
    const byId = new Map(agents.map(agent => [agent.id, agent]));
    const chain: AgentView[] = [];
    let current = byId.get(this.selectedAgent);
    while (current && chain.length < 8) {
      chain.unshift(current);
      current = byId.get(current.parentId);
    }
    return html`<chiso-ui-breadcrumb slot="heading" class="breadcrumbs" label="Agent lineage" .items=${[
      {id:this.sessionId,label:this.chat?.title || 'Root session',actionLabel:'Return to root chat'},
      ...chain.map(agent => ({id:agent.id,label:agent.name,actionLabel:`Open ${agent.name} work`}))
    ]} @breadcrumb-navigate=${(event:CustomEvent<{id:string}>) => event.detail.id === this.sessionId ? this.returnToParent() : this.openAgent(event.detail.id)}></chiso-ui-breadcrumb>`;
  }
  private agentCard(block: Block, agents: AgentView[]) {
    const agent = agents.find(item => item.id === block.id);
    const name = agent?.name || block.name || 'Agent';
    const status = agent?.status || block.text;
    const duration = this.agentDuration(agent);
    const task = agent?.legs[0]?.task;
    const preview = task && task !== 'undefined' ? task : agent?.progress || 'View delegated work';
    const tone = status === 'Failed' ? 'danger' : status === 'Completed' ? 'success' : 'info';
    return html`<chiso-ui-action-tile class="delegate-card" size="large" label=${name} description=${preview}
      accessible-label=${`View ${name} work, ${status.toLowerCase()}${duration ? `, ${duration}` : ''}`}
      @click=${() => this.openAgent(block.id || '')}>
      <span slot="icon">${icon(Bot, { size:16 })}</span>
      <chiso-ui-status-badge slot="trailing" tone=${tone} dot>${status}</chiso-ui-status-badge>
      ${duration ? html`<span slot="trailing" class="delegate-duration">${duration}</span>` : nothing}
      <span slot="trailing" aria-hidden="true">${icon(ChevronRight, { size:15 })}</span>
    </chiso-ui-action-tile>`;
  }
  private agentDuration(agent?: AgentView) {
    if (agent?.startedAt === undefined) return '';
    const finishedAt = agent.finishedAt;
    if (finishedAt === undefined) return '';
    const seconds = Math.max(1, Math.round((finishedAt - agent.startedAt) / 1000));
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }
  private agentStepDetail(step: AgentStep) {
    const item = step.detail && typeof step.detail === 'object' ? step.detail as Record<string, unknown> : null;
    if (item?.type === 'commandExecution') {
      const actions = Array.isArray(item.commandActions) ? item.commandActions as Record<string, unknown>[] : [];
      const command = typeof actions[0]?.command === 'string' ? actions[0].command : item.command;
      const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput.trimEnd() : '';
      const exit = typeof item.exitCode === 'number' && item.exitCode !== 0 ? `\nExit code: ${item.exitCode}` : '';
      return `${typeof command === 'string' ? `$ ${command}` : ''}${output ? `\n${output}` : ''}${exit}`.trim();
    }
    return this.detail(step.detail);
  }
  private agentWork(agent: AgentView | undefined) {
    if (!agent) return html`<div class="block">Agent unavailable in this session.</div>`;
    const task = agent.legs[0]?.task;
    const reply = agent.progress || agent.legs.find(leg => leg.reply && leg.reply !== 'undefined')?.reply;
    return html`<div class="agent-chat">
      <div class="speaker">${agent.name} · ${agent.status}</div>
      ${task && task !== 'undefined' ? html`<div class="instruction">${task}</div>` : nothing}
      ${agent.steps.length ? html`<div class="speaker">Recorded work</div>${agent.steps.map(step => html`<div class="agent-step"><strong>${step.name} · ${step.status}</strong>${step.detail !== undefined ? html`<pre>${this.agentStepDetail(step)}</pre>` : nothing}</div>`)}` : html`<div class="agent-step">${this.agentHistoryError ? 'Saved work could not be loaded.' : this.agentEvents ? 'No individual steps were reported by this harness.' : 'Loading recorded work…'}</div>`}
      <div class="speaker">Result</div><div class="reply">${reply || (agent.status === 'Running' || !this.agentEvents || this.busy ? 'Waiting for the delegated agent’s result…' : 'No result text was reported.')}</div>
    </div>`;
  }
  private async steerAgent() {
    if (navigator.onLine === false) {this.flushAgentDraft(); return;}
    this.stopDictation();
    const agent = this.agents().find(item => item.id === this.selectedAgent);
    const originalDraft = this.flushAgentDraft();
    const message = originalDraft.trim();
    if (!agent || !message || this.stopPending()) return;
    const sessionId = this.activeSession;
    const draftRevision = this.draftRevisions.get(draftKey(sessionId, 'agent')) || 0;
    const content = `Please steer delegated agent ${agent.name} (${agent.id}) with this instruction: ${message}`;
    try {
      const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(sessionId)}`), { method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ kind:this.busy ? 'steer' : 'user', source:'browser', id:crypto.randomUUID(), content }) });
      if (!response.ok) throw new Error(await response.text());
      if (this.activeSession === sessionId) this.flushAgentDraft();
      if ((this.draftRevisions.get(draftKey(sessionId, 'agent')) || 0) === draftRevision && readDraft(sessionId, 'agent') === originalDraft) {
        if (this.activeSession === sessionId) this.setAgentDraft('');
        else writeDraft(sessionId, 'agent', '');
      }
      if (this.activeSession === sessionId) { this.agentNoticeFailed = false; this.agentNotice = 'Steering request sent to the root session.'; }
    } catch (error) { if (this.activeSession === sessionId) { this.agentNoticeFailed = true; this.agentNotice = String(error); } }
  }
  private toolKind(block: { name?: string }): ToolKind {
    const name = (block.name || '').toLowerCase();
    if (/web|browse|fetch_url/.test(name)) return 'web';
    if (/bash|shell|command|exec|terminal/.test(name)) return 'shell';
    if (/read|view_file|list_dir|list_files/.test(name)) return 'read';
    if (/grep|search|glob|find/.test(name)) return 'search';
    if (/write|edit|patch/.test(name)) return 'edit';
    if (/agent|delegate|task/.test(name)) return 'agent';
    return 'other';
  }
  private toolIcon(kind: ToolKind): IconNode {
    switch (kind) {
      case 'shell': return Terminal;
      case 'read': return BookOpen;
      case 'search': return Search;
      case 'web': return Globe;
      case 'edit': return FilePenLine;
      case 'agent': return Bot;
      default: return Wrench;
    }
  }
  private toolFields(block: Block): Record<string, unknown> {
    const input = this.toolInput(block.input);
    return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  }
  private toolField(fields: Record<string, unknown>, ...names: string[]): string {
    for (const name of names) if (typeof fields[name] === 'string' && fields[name]) return fields[name] as string;
    return '';
  }
  private toolLine(block: Block) {
    const kind = this.toolKind(block);
    const fields = this.toolFields(block);
    const path = this.toolField(fields, 'file_path', 'path', 'filename', 'uri');
    const file = path.split('/').pop() || path;
    const command = this.toolField(fields, 'command', 'cmd');
    const query = this.toolField(fields, 'query', 'q', 'pattern', 'url');
    const failed = this.toolFailed(block);
    if (kind === 'shell') return `${block.done ? failed ? 'Failed' : 'Ran' : 'Running'} ${command || 'a command'}`;
    if (kind === 'read') return `${block.done ? failed ? 'Could not read' : 'Read' : 'Reading'} ${file || 'a file'}`;
    if (kind === 'search') return `${block.done ? 'Searched' : 'Searching'} for ${query || 'matches'}${file ? ` in ${file}` : ''}`;
    if (kind === 'web') return `${block.done ? failed ? 'Web search failed' : 'Searched the web' : 'Searching the web'}${query ? ` for ${query}` : ''}`;
    if (kind === 'edit') return `${block.done ? 'Edited' : 'Editing'} ${file || 'a file'}`;
    if (kind === 'agent') return `${block.done ? 'Delegated' : 'Delegating'} ${this.toolField(fields, 'description', 'task') || 'an agent'}`;
    return `${block.name || 'Tool'}${file ? ` ${file}` : query ? ` ${query}` : ''}`;
  }
  private activityLineForTools(tools: Block[]) {
    const counts = new Map<ToolKind, number>();
    for (const tool of tools) {
      const kind = this.toolKind(tool);
      counts.set(kind, (counts.get(kind) || 0) + 1);
    }
    return [...counts].map(([kind, count]) => {
      if (kind === 'shell') return count === 1 ? 'ran a command' : `ran ${count} commands`;
      if (kind === 'read') return count === 1 ? 'read a file' : `read ${count} files`;
      if (kind === 'search') return count === 1 ? 'searched files' : `searched files ${count} times`;
      if (kind === 'web') return tools.some(tool => this.toolKind(tool) === 'web' && this.toolFailed(tool))
        ? 'web search failed' : count === 1 ? 'searched the web' : `searched the web ${count} times`;
      if (kind === 'edit') return count === 1 ? 'edited a file' : `edited ${count} files`;
      if (kind === 'agent') return count === 1 ? 'delegated an agent' : `delegated ${count} agents`;
      return count === 1 ? 'used a tool' : `used ${count} tools`;
    }).join(', ').replace(/^./, first => first.toUpperCase());
  }
  private commentaryEntry(block: Block) {
    return html`<div class="text work-assistant" aria-label="Progress update">${this.markdown(block, block.key)}</div>`;
  }
  private interjectionEntry(block: Block) {
    return html`<div class="interjection-entry user" aria-label="Your interjection">${this.userBubble(block)}</div>`;
  }
  private toolEntry(block: Block, key: string) {
    const kind = this.toolKind(block);
    const label = this.toolLine(block);
    if (block.lightweight) return html`<div class="tool-entry tool-entry-brief"><span class="work-icon">${icon(this.toolIcon(kind), { size: 14 })}</span><span class="work-line">${label}</span><span class="work-detail-note">Loading details…</span></div>`;
    const open = this.stepExpanded.has(key);
    const input = this.toolInput(block.input);
    const fields = this.toolFields(block);
    const output = block.done ? this.detail(this.toolOutput(block.output)) : 'Running…';
    const heading = kind === 'shell' ? 'Shell' : kind === 'read' ? 'Read file' : kind === 'search' ? 'Search' : kind === 'web' ? 'Web search' : kind === 'edit' ? 'File change' : kind === 'agent' ? 'Agent' : block.name || 'Tool';
    const inputLabel = kind === 'shell' ? 'Command' : kind === 'read' || kind === 'edit' ? 'File / input' : kind === 'search' || kind === 'web' ? 'Query / input' : 'Input';
    const outputLabel = kind === 'shell' ? 'Output' : kind === 'read' ? 'Contents' : kind === 'search' ? 'Matches' : kind === 'web' ? 'Results' : kind === 'agent' ? 'Result' : 'Output';
    const command = this.toolField(fields, 'command', 'cmd');
    const inputText = kind === 'shell' && command ? `$ ${command}` : this.detail(input);
    const hint = this.websearchFailureHint(block);
    return html`<details class="tool-entry ${this.toolFailed(block) ? 'failed' : ''}" aria-label=${`${block.name || 'Tool'} detail`} ?open=${open}><summary @click=${(event: MouseEvent) => this.toggleStepDisclosure(key, event)}><span class="work-icon">${icon(this.toolIcon(kind), { size: 14 })}</span><span class="work-line" title=${label}>${label}</span><span class="work-chevron">${icon(ChevronDown, { size: 13 })}</span></summary>${open ? html`<div class="detail"><div class="tool-detail-title">${heading}</div><div class="detail-label">${inputLabel}</div><pre>${inputText}</pre><div class="detail-label">${outputLabel}</div><pre>${output}</pre>${hint ? html`<p class="websearch-hint">${hint}</p>` : nothing}</div>` : nothing}</details>`;
  }
  private websearchFailureHint(block: Block): string {
    if (block.name?.toLowerCase() !== 'websearch' || !this.toolFailed(block)) return '';
    const result = block.output && typeof block.output === 'object' ? block.output as Record<string, unknown> : {};
    const error = String(result.error || '');
    if (/HTTP 429/.test(error)) return 'The selected search provider is rate limited. Retry later; Chiso will not switch providers automatically.';
    if (/HTTP 402/.test(error)) return 'The selected provider needs credits. Check its billing, or select Exa in your OpenCode config for keyless search.';
    if (/HTTP 401/.test(error)) return 'Check the selected provider’s API key, or select Exa in your OpenCode config for keyless search.';
    return 'Check network access to the selected search provider and retry.';
  }
  private workTimeline(turn: number, items: Block[], agents: AgentView[]) {
    // Raw session events arrive in order. Keep each progress update at its
    // original position and collapse only the adjacent tool calls after it.
    const steps: ReturnType<typeof html>[] = [];
    let run: Block[] = [];
    let group = 0;
    const toolGroup = (tools: Block[]) => {
      const key = `${turn}:tools-${group++}`;
      const open = this.stepExpanded.has(key);
      steps.push(html`<details class="tool-activity" ?open=${open}><summary @click=${(event: MouseEvent) => this.toggleStepDisclosure(key, event)}><span class="work-icon">${icon(this.toolIcon(this.toolKind(tools[0])), { size: 14 })}</span><span class="work-line">${this.activityLineForTools(tools)}</span><span class="work-chevron">${icon(ChevronDown, { size: 13 })}</span></summary>${open ? html`<div class="tool-activity-items" role="group" aria-label="Tool calls" tabindex="0">${tools.map(item => this.toolEntry(item, `${turn}:tool-${item.key}`))}</div>` : nothing}</details>`);
    };
    const flush = () => {
      if (!run.length) return;
      toolGroup(run);
      run = [];
    };
    for (const item of items) {
      if (item.kind === 'tool') run.push(item);
      else {
        flush();
        if (item.kind === 'commentary') steps.push(this.commentaryEntry(item));
        else if (item.kind === 'assistant') steps.push(html`<div class="text work-assistant" aria-label=${this.chat?.harness === 'opencode' ? 'Progress update' : 'Streaming reply'}>${this.markdown(item, item.key)}</div>`);
        else if (item.kind === 'interjection') steps.push(this.interjectionEntry(item));
        else if (item.kind === 'question') steps.push(this.questionCard(item));
        else if (item.kind === 'delegate') steps.push(this.agentCard(item, agents));
        else if (item.kind === 'lane-report') steps.push(this.laneCard(item));
        else if (item.kind === 'watch-alert') steps.push(html`<chiso-watch-alert .alert=${item.output}></chiso-watch-alert>`);
        else if (item.kind === 'chat-message') steps.push(this.chatMessageCard(item));
        else if (item.kind === 'status' || item.kind === 'error') steps.push(html`<div class="${item.kind}">${item.workId ? this.workNotice(item.text, item.workId) : item.text}</div>`);
        else if (item.kind === 'voice-input' || item.kind === 'voice-output') steps.push(html`<div class="voice-work"><span class="work-icon">${icon(Mic,{size:14})}</span><span><strong>${item.kind === 'voice-input' ? item.source === 'steer' ? 'Voice steer' : 'You said' : 'Voice replied'}</strong>${item.text ? html` · ${item.text}` : nothing}</span></div>`);
      }
    }
    flush();
    if (this.detailsError) return html`${steps}<div class="work-item" role="status">Work details could not be loaded. <chiso-ui-button size="small" variant="secondary" tooltip=${this.detailsError} @click=${() => void this.loadDetails()}>Retry work details</chiso-ui-button></div>`;
    if (steps.length) return html`${steps}`;
    if (items.some(item => item.kind === 'progress') && this.blocks.some(block => block.turn === turn && block.kind === 'question' && block.source === 'question.requested' && !block.done))
      return html`<div class="work-item">Waiting for your answer.</div>`;
    // Lightweight message history intentionally omits raw thought and tool
    // payloads. Do not display its flattened activity summary as a timeline.
    if (this.loadingDetails) return nothing;
    if (!this.turnFinished.has(turn)) return nothing;
    if (!this.detailsLoaded) return html`<div class="work-item">Work details are not loaded. <chiso-ui-button size="small" variant="secondary" @click=${() => void this.loadDetails()}>Load work details</chiso-ui-button></div>`;
    return html`<div class="work-item">No work details were reported.</div>`;
  }
  private workDisclosureOpen(turn: number) {
    if (this.isWorkingTurn(turn)) return !this.workCollapsedWhileWorking.has(turn);
    return this.workExpanded.has(turn);
  }
  private isWorkingTurn(turn: number) {
    return this.busy && !this.chat?.archived && turn === this.currentTurn && !this.turnFinished.has(turn);
  }
  private activityLabel(turn: number) {
    if (this.stopPending(turn)) return 'Turn activity';
    if (this.isWorkingTurn(turn)) return this.streamingWorkLabel(turn);
    return this.turnFinished.has(turn) ? this.workedLabel(turn)
      : this.chat?.archived ? 'Archived · outcome unknown' : 'Outcome unknown';
  }
  private streamingWorkLabel(turn: number) {
    if (this.blocks.some(block => block.turn === turn && block.kind === 'question' && block.source === 'question.requested' && !block.done)) return 'Waiting for your answer';
    const started = this.turnStarted.get(turn);
    return started === undefined ? 'Working' : `Working for ${this.workDuration(started, Date.now())}`;
  }
  private workDuration(started: number, finished: number) {
    const seconds = Math.max(0, Math.round((finished - started) / 1000));
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }
  private workedLabel(turn: number) {
    const started = this.turnStarted.get(turn);
    const finished = this.turnFinished.get(turn);
    if (finished === undefined) return this.streamingWorkLabel(turn);
    if (started === undefined) return 'Worked';
    return `Worked for ${this.workDuration(started, finished)}`;
  }
  private transcriptRows(): TranscriptRow[] {
    const workingTurn = this.isWorkingTurn(this.currentTurn) ? this.currentTurn : undefined;
    if (this.rowsCache?.blocks === this.blocks && this.rowsCache.workingTurn === workingTurn) return this.rowsCache.rows;
    // Keep whitespace in the event blocks so later text in the same segment
    // retains its intended spacing. A segment that never gains visible text
    // must not create an empty reply or progress row when a tool interrupts it.
    const visibleBlocks = this.blocks.filter(block =>
      (block.kind !== 'assistant' && block.kind !== 'commentary') || block.channel === 'voice' || !!block.text.trim());
    const work = new Map<number, Block[]>();
    const latestInput = new Map<number, number>();
    const latestActiveUser = new Map<number, number>();
    const unified = this.chat?.harness === 'amplifier-unified';
    const orderedAssistantText = unified || this.chat?.harness === 'opencode';
    // Text leading into tool activity belongs beside that activity. Text
    // after the last tool boundary remains in the transcript as the reply.
    const activityBoundary = new Map<number, number>();
    const activityOrder = new Map<number, number>();
    const runningTools = new Set<number>();
    if (orderedAssistantText) {
      for (const [index, block] of this.blocks.entries()) {
        const order = unified ? index : block.key;
        activityOrder.set(block.key, order);
        if (block.kind === 'tool') {
          activityBoundary.set(block.turn, order);
          if (!block.done) runningTools.add(block.turn);
        } else if (block.kind === 'assistant' && block.toolBoundary) {
          activityBoundary.set(block.turn, order);
        }
      }
    }
    const isWork = (block: Block) =>
      (orderedAssistantText && block.kind === 'assistant' && block.channel !== 'voice' &&
        ((activityOrder.get(block.key) ?? block.key) <= (activityBoundary.get(block.turn) ?? -1) ||
          (block.turn === workingTurn && runningTools.has(block.turn)))) ||
      block.kind === 'commentary' || block.kind === 'tool' || block.kind === 'progress' || block.kind === 'interjection' || block.kind === 'voice-input' || block.kind === 'voice-output' || block.kind === 'question' || block.kind === 'delegate';
    for (const block of visibleBlocks) {
      if (!orderedAssistantText && block.turn === workingTurn) {
        if (block.kind === 'user') latestActiveUser.set(block.turn, block.key);
        else if (block.kind === 'work-digest') continue;
        else {
          const items = work.get(block.turn) || [];
          items.push(block);
          work.set(block.turn, items);
        }
        continue;
      }
      if (!orderedAssistantText && (block.kind === 'user' || block.kind === 'chat-message')) latestInput.set(block.turn, block.key);
      if (isWork(block)) {
        const items = work.get(block.turn) || [];
        items.push(block);
        work.set(block.turn, items);
      }
    }
    const shown = new Set<number>();
    const rows: TranscriptRow[] = [];
    for (const block of visibleBlocks) {
      if (!orderedAssistantText && block.turn === workingTurn) {
        if (block.kind === 'user') rows.push({ key:`block-${block.key}`, block });
        else if (block.kind === 'work-digest') rows.push({ key:`block-${block.key}`, block });
        if (!shown.has(block.turn) && (block.key === latestActiveUser.get(block.turn) || latestActiveUser.get(block.turn) === undefined)) {
          const items = work.get(block.turn);
          if (items?.length) {
            shown.add(block.turn);
            rows.push({ key:`work-${block.turn}`, block:items[0], work:items });
          }
        }
      } else if (isWork(block)) {
        if (shown.has(block.turn) || latestInput.has(block.turn)) continue;
        shown.add(block.turn);
        const items = work.get(block.turn);
        rows.push({ key:`work-${block.turn}`, block, work:items });
      } else {
        rows.push({ key:`block-${block.key}`, block });
        if (latestInput.get(block.turn) === block.key) {
          const items = work.get(block.turn);
          if (items?.length) {
            shown.add(block.turn);
            rows.push({ key:`work-${block.turn}`, block:items[0], work:items });
          }
        }
      }
    }
    if (this.workDigest.size && !visibleBlocks.some(block => block.kind === 'work-digest')) {
      rows.push({key:'live-work-plan',block:{key:-237,turn:0,kind:'work-digest',text:''}});
    }
    const visibleRows = rows;
    this.rowsCache = { blocks:this.blocks, workingTurn, rows:visibleRows };
    return visibleRows;
  }
  private rowHeight(row: TranscriptRow) { return this.rowHeights.get(row.key) ?? (row.work ? 50 : row.block.kind === 'user' ? 75 : 118); }
  private updateWithScrollAnchor(body: HTMLElement, update: () => void) {
    if (this.restoringScroll || this.selectedAgent) { update(); return; }
    const epoch = this.historyEpoch;
    const anchor = this.scrollAnchor(body);
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight <= 2;
    update();
    void this.updateComplete.then(() => {
      if (!this.isConnected || epoch !== this.historyEpoch || this.restoringScroll || this.selectedAgent || body !== this.shadowRoot?.querySelector('.body')) return;
      if (atBottom) body.scrollTop = body.scrollHeight;
      else if (anchor) this.restoreScrollAnchor(body, anchor.index, anchor.bottom);
      this.updateScrollBottomVisibility();
    });
  }
  private updateVisibleRows() {
    const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
    if (!body) return;
    const rows = this.transcriptRows();
    if (rows.length <= 80) {
      if (this.visibleStart !== 0) this.visibleStart = 0;
      if (this.visibleEnd !== rows.length) this.visibleEnd = rows.length;
      return;
    }
    const top = Math.max(0, body.scrollTop - 700);
    const bottom = body.scrollTop + body.clientHeight + 700;
    let offset = 0, start = 0;
    while (start < rows.length && offset + this.rowHeight(rows[start]) < top) offset += this.rowHeight(rows[start++]);
    let end = start;
    while (end < rows.length && offset < bottom) offset += this.rowHeight(rows[end++]);
    const anchor = this.scrollAnchor(body);
    if (anchor) { start = Math.min(start, anchor.index); end = Math.max(end, anchor.index + 1); }
    if (start !== this.visibleStart || end !== this.visibleEnd) this.updateWithScrollAnchor(body, () => {
      this.visibleStart = start;
      this.visibleEnd = end;
    });
  }
  private onBodyScroll() {
    if (!this.restoringScroll && !this.fillingRecent) this.queueTranscriptCache();
    // Prepending changes spacer heights before the anchor is restored. Keep
    // its row mounted until the restoration finishes.
    if (!this.restoringScroll) this.updateVisibleRows();
    if (!this.restoringScroll) this.updateScrollBottomVisibility();
    this.updateScrollFade();
    const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
    if (!this.restoringScroll && !this.fillingRecent && body && body.scrollHeight > body.clientHeight && body.scrollTop < 450 && this.hasOlder) void this.loadOlder();
  }
  private updateScrollBottomVisibility() {
    const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
    this.showScrollBottom = !!body && body.scrollHeight - body.scrollTop - body.clientHeight > 100;
  }
  private updateScrollFade() {
    const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
    if (body) syncScrollEdgeFade(body, 48);
  }
  private observeScrollFade() {
    const body = this.shadowRoot?.querySelector<HTMLElement>('.body') ?? undefined;
    if (body !== this.scrollFadeBody) {
      this.scrollFadeObserver.disconnect();
      this.scrollFadeBody = body;
      if (body) this.scrollFadeObserver.observe(body);
    }
    this.updateScrollFade();
  }
  private async scrollToBottom() {
    const session = this.activeSession;
    if (!this.selectedAgent) {
      const count = this.transcriptRows().length;
      this.visibleStart = count <= 80 ? 0 : Math.max(0, count - 35);
      this.visibleEnd = count;
    }
    await this.updateComplete;
    if (session !== this.activeSession) return;
    const body = this.shadowRoot?.querySelector<HTMLElement>('.body');
    if (body) body.scrollTop = body.scrollHeight;
    this.updateScrollBottomVisibility();
  }
  private messageTime(block: Block) {
    const value = Date.parse(block.at || '');
    if (!Number.isFinite(value)) return nothing;
    const date = new Date(value);
    const today = new Date().toDateString() === date.toDateString();
    const short = new Intl.DateTimeFormat(undefined, today ? { hour:'numeric', minute:'2-digit' } : { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }).format(date);
    const full = new Intl.DateTimeFormat(undefined, { dateStyle:'full', timeStyle:'long' }).format(date);
    return html`<time class="message-time" datetime=${date.toISOString()} title=${full} aria-label=${full}>${short}</time>`;
  }
  private async copyMessage(block: Block) {
    try {
      await navigator.clipboard.writeText(block.text);
      this.copiedKey = block.key;
      window.setTimeout(() => { if (this.copiedKey === block.key) this.copiedKey = 0; }, 1800);
    } catch { this.error = 'Could not copy message to clipboard.'; }
  }
  private async branchMessage(block: Block, mode: 'fork' | 'edit') {
    if (this.actionPending) return;
    const edited = mode === 'edit' ? this.shadowRoot?.querySelector<HTMLTextAreaElement>('.message-edit textarea')?.value : undefined;
    if (mode === 'edit' && !edited?.trim()) return;
    this.actionPending = true;
    this.error = '';
    try {
      const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(this.sessionId)}/branch`), {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ mode, turn:block.turn, inputId:block.id, content:edited,
          attachments:mode === 'edit' ? block.attachments?.map(item => item.id) : undefined }),
      });
      if (!response.ok) throw new Error(await response.text());
      const chat = await response.json() as SDKChat;
      await sdkChats.refresh();
      this.editingKey = 0;
      this.dispatchEvent(new CustomEvent('chat-open', { detail:{ sessionId:chat.id }, bubbles:true, composed:true }));
    } catch (error) { this.error = String(error); }
    finally { this.actionPending = false; }
  }
  private async askInSideChat(block: Block) {
    const selection = window.getSelection()?.toString().trim() || '';
    const excerpt = (selection && block.text.includes(selection) ? selection : block.text).slice(0, 4000);
    const prompt = `Explain this from the main chat:\n\n> ${excerpt.replaceAll('\n', '\n> ')}`;
    this.setPaneMode('split');
    await this.updateComplete;
    await this.shadowRoot?.querySelector<ChisoSDKUtility>('chiso-sdk-utility')?.showSideChat(prompt);
  }
  private messageActions(block: Block) {
    const copied = this.copiedKey === block.key;
    const completed = this.turnFinished.has(block.turn) && !this.busy && this.chat?.state !== 'uncertain';
    const canBranch = completed && block.turn < (this.firstRecoveredBoundary ?? Infinity) && !this.sideMode && !this.chat?.goal;
    const finalAssistant = block.kind === 'assistant' && block.channel !== 'voice' && !this.blocks.some(other => other.kind === 'assistant' && other.turn === block.turn && other.key > block.key && !!other.text.trim());
    return html`<div class="message-actions" role="group" aria-label=${`${block.kind === 'user' ? 'Your' : 'Assistant'} message actions`}>
      <chiso-ui-button variant="quiet" size="small" icon-only accessible-label=${copied ? 'Message copied' : `Copy ${block.kind} message`} tooltip=${copied ? 'Copied' : 'Copy message'} @click=${(event: MouseEvent) => { event.stopPropagation(); void this.copyMessage(block); }}>${icon(copied ? Check : Copy, { size:14 })}<span class="sr-only" aria-live="polite">${copied ? 'Copied' : ''}</span></chiso-ui-button>
      ${!this.sideMode && (block.kind === 'user' || block.kind === 'assistant') ? html`<chiso-ui-button variant="quiet" size="small" icon-only accessible-label="Ask in side chat" tooltip="Ask in side chat" @click=${(event: MouseEvent) => { event.stopPropagation(); void this.askInSideChat(block); }}>${icon(MessageCircleQuestionMark,{size:14})}</chiso-ui-button>` : nothing}
      ${block.kind === 'user' && block.id && canBranch ? html`<chiso-ui-button variant="quiet" size="small" icon-only accessible-label="Edit message in a new chat" tooltip="Edit in new chat" ?disabled=${this.actionPending} @click=${(event: MouseEvent) => { event.stopPropagation(); this.editingKey = block.key; this.editDraft = block.text; this.editDraftHasContent = !!block.text.trim(); void this.updateComplete.then(() => { const textarea = this.shadowRoot?.querySelector<HTMLTextAreaElement>('.message-edit textarea'); if (textarea) { syncTextareaSizing(textarea); textarea.focus(); } }); }}>${icon(FilePenLine, { size:14 })}</chiso-ui-button>` : nothing}
      ${finalAssistant && canBranch ? html`<chiso-ui-button variant="quiet" size="small" icon-only accessible-label="Fork chat from this assistant message" tooltip="Fork from here" ?disabled=${this.actionPending} @click=${(event: MouseEvent) => { event.stopPropagation(); void this.branchMessage(block, 'fork'); }}>${icon(GitFork, { size:14 })}</chiso-ui-button>` : nothing}
      ${this.messageTime(block)}
    </div>`;
  }
  private messageEdit(block: Block) {
    return html`<div class="message-edit" @click=${(event: MouseEvent) => event.stopPropagation()}>
      <div class="textarea-sizing ${nativeTextareaSizing ? 'native-textarea-sizing' : 'legacy-textarea-sizing'}"><textarea aria-label="Revise your message" .value=${this.editDraft} @input=${this.onEditInput} @keydown=${(event: KeyboardEvent) => { if (event.key === 'Escape') { this.editingKey = 0; } }}></textarea><div class="textarea-mirror" aria-hidden="true"></div></div>
      <div class="message-edit-controls"><chiso-ui-button size="small" variant="secondary" @click=${() => { this.editingKey = 0; }}>Cancel</chiso-ui-button><chiso-ui-button size="small" variant="primary" ?busy=${this.actionPending} ?disabled=${!this.editDraftHasContent || this.actionPending} @click=${() => void this.branchMessage(block, 'edit')}>Send edit in new chat</chiso-ui-button></div>
    </div>`;
  }
  private goalifyChoice(block: Block) {
    const input = this.blocks.find(item => item.kind === 'user' && item.turn === block.turn && item.source === 'goalify');
    if (!block.done || !block.text.trim() || !input ||
      this.blocks.some(other => other.kind === 'assistant' && other.turn === block.turn && other.key > block.key && !!other.text.trim())) return nothing;
    const key = `muxterm-goalify-choice:${this.activeSession}:${input.id || input.at || input.key}`;
    const revisionAt = Date.parse(this.goalDocument?.revisions.at(-1)?.at || '');
    const replyAt = Date.parse(block.at || '');
    let dismissed = this.dismissedGoalifyKeys.has(key);
    try { dismissed ||= localStorage.getItem(key) === 'dismissed'; } catch { /* Storage may be unavailable. */ }
    if (dismissed ||
      (Number.isFinite(revisionAt) && Number.isFinite(replyAt) && revisionAt > replyAt)) return nothing;
    return html`<div class="goal-refinement-choice" aria-label="Refined goal choice"><span>Use this refined wording as the goal?</span><chiso-ui-button size="small" variant="primary" ?disabled=${this.commandPending} @click=${() => void this.useGoalifyResult(block,key)}>Use refined goal</chiso-ui-button><chiso-ui-button size="small" variant="secondary" @click=${() => this.dismissGoalifyChoice(key)}>Keep as-is</chiso-ui-button></div>`;
  }
  private dismissGoalifyChoice(key: string) {
    this.dismissedGoalifyKeys.add(key);
    try { localStorage.setItem(key,'dismissed'); } catch { /* Storage may be unavailable. */ }
    this.requestUpdate();
  }
  private async useGoalifyResult(block: Block, key: string) {
    await this.executeChatCommand({name:'goal',action:'set',condition:block.text.trim()});
    if (!this.commandFailed) this.dismissGoalifyChoice(key);
  }
  private questionCard(block: Block) {
    const permission = !!block.id?.startsWith('unified:approval:');
    return html`<chiso-ui-question-form .markdownPolicy=${this.workMarkdownPolicy(false, block)} .permission=${permission} agentLabel=${this.chat?.harness === 'amplifier-unified' ? 'Amplifier' : this.chat?.harness === 'opencode' ? 'OpenCode' : 'Codex'} .questions=${block.input as QuestionPrompt[]} .answered=${!!block.done} .outcome=${block.text}
      .dismissible=${(this.chat?.harness === 'opencode' || this.chat?.harness === 'amplifier-unified') && block.source === 'question.requested' && !permission}
      @question-dismiss=${() => void this.submitQuestion({},block,true)}
      .pending=${this.answeringQuestion === block.id} .error=${this.questionErrorId === block.id ? this.questionError : ''}
      @question-submit=${(event:CustomEvent<Record<string,string>>) => void this.submitQuestion(event.detail,block)}></chiso-ui-question-form>`;
  }
  private async submitQuestion(answers: Record<string,string>, block: Block, dismiss = false) {
    if (!block.id || this.answeringQuestion || !this.blocks.some(item => item === block && !item.done)) return;
    const questions = block.input as QuestionPrompt[];
    const sessionId = this.activeSession;
    this.answeringQuestion = block.id;
    this.questionErrorId = block.id;
    this.questionError = '';
    try {
      const blocking = block.source === 'question.requested';
      const response = await fetch(this.chatPath(blocking ? `/api/sdk-chats/${encodeURIComponent(sessionId)}/questions/${encodeURIComponent(block.id)}` : `/api/sdk-chats/${encodeURIComponent(sessionId)}`), {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(blocking ? (dismiss ? {dismiss} : {answers}) : {kind:this.busy ? 'steer' : 'user',source:'browser',id:`question-answer:${block.id}:${crypto.randomUUID()}`,content:questions.map(question => `${question.question}\n${answers[question.id]}`).join('\n\n')})
      });
      if (!response.ok) throw new Error((await response.text()).trim() || 'Could not send answer');
      if (!blocking && this.activeSession === sessionId) this.blocks = this.blocks.map(item => item.key === block.key ? {...item,done:true} : item);
    } catch (error) {
      if (this.activeSession === sessionId) { this.questionErrorId = block.id; this.questionError = String(error instanceof Error ? error.message : error); }
    } finally {
      if (this.activeSession === sessionId && this.answeringQuestion === block.id) this.answeringQuestion = '';
    }
  }
  private digestState(entry: DigestEntry): {tone:'attention'|'done'|'progress'; label:string; action:string; description:string; title:string} {
    const work = entry.work;
    const title = work?.title || entry.text.split(': ').slice(1).join(': ').replace(/\. Open the Work tab for details\.$/, '') || 'Work item';
    const kickoff = work ? !['done','cancelled'].includes(work.status) && (work.dispatch?.state === 'uncertain' || work.dispatch?.state === 'failed') : entry.text.startsWith('Work kickoff needs inspection:');
    const stoppedWorker = work ? !!work.blockedReason?.startsWith('Worker chat stopped') : entry.text.startsWith('Work needs inspection:');
    const clip = (value:string) => {
      const plain = value.replace(/\s+/g, ' ').trim();
      return plain.length > 165 ? `${plain.slice(0, 162).trimEnd()}…` : plain;
    };
    const detail = work?.blockedReason || work?.dispatch?.detail || work?.outcome || work?.progress || work?.nextAction || '';
    if (work?.status === 'done') return {tone:'done',label:'Completed',action:'Review outcome',title,description:clip(work.outcome || work.progress || 'Work completed. Open the record for the outcome.')};
    if (kickoff) return {tone:'attention',label:'Inspect kickoff',action:'Inspect kickoff',title,description:clip(detail || 'Chat acceptance was not confirmed. Inspect the worker chat before retrying.')};
    if (stoppedWorker) return {tone:'attention',label:'Worker stopped',action:'Inspect worker',title,description:clip(detail || 'The worker chat stopped. Inspect its transcript before deciding what to do next.')};
    if (work?.status === 'review') return {tone:'attention',label:'Ready for review',action:'Review work',title,description:clip(work.outcome || work.progress || work.nextAction || 'Review the reported work and evidence.')};
    if (work && (work.status === 'blocked' || work.needsHuman)) return {tone:'attention',label:work.needsHuman ? 'Needs a decision' : 'Blocked',action:work.needsHuman ? 'Decide next step' : 'Inspect blocker',title,description:clip(detail || 'Open the Work record to inspect the blocker.')};
    if (!work && entry.text.startsWith('Work completed:')) return {tone:'done',label:'Completed',action:'Review outcome',title,description:'Work completed. Open the record for the outcome.'};
    if (work?.status === 'cancelled' || (!work && entry.text.startsWith('Work stopped:'))) return {tone:'attention',label:'Stopped',action:'Review stopped work',title,description:clip(detail || 'Work stopped. Open the record for details.')};
    if (work?.status === 'open') return {tone:'progress',label:'Open',action:'Open Work item',title,description:clip(detail || 'Work has not started.')};
    const owner = work?.ownerSessionId || work?.dispatch?.sessionId;
    const worker = owner ? sdkChats.chats.find(chat => chat.id === owner && (chat.remoteHost || '') === (entry.remoteHost || ''))?.title || owner.slice(0, 8) : '';
    return {tone:'progress',label:'In progress',action:'Open Work item',title,description:clip(`${worker ? `Worker: ${worker}${detail ? ' · ' : ''}` : ''}${detail || (entry.error ? 'Details unavailable; open the Work record.' : 'Work claimed.')}`)};
  }
  private pendingWorkGoal(entry: DigestEntry) {
    const work = entry.work;
    return !entry.error && entry.proposedRevision !== undefined && !!work?.goalRevision &&
      work.goalRevision >= entry.proposedRevision && work.status === 'open' && work.readiness === 'draft' &&
      !work.ownerSessionId && !work.dispatch &&
      work.goalRevision !== work.goalFiledRevision && work.goalRevision !== work.goalApprovedRevision;
  }
  private workDigestView() {
    const host = this.chat?.remoteHost || '';
    return html`<section class="work-charms" aria-label="Work progress">${[...this.workDigest.values()].map(entry => {
      const work = entry.work;
      const state = this.digestState(entry);
      const {done,total} = planCounts(work?.plan);
      const workHost=entry.remoteHost || '';
      const key=this.workKey(entry.workId,workHost);
      const place=workHost ? ` on ${sdkChats.remoteHosts.find(host=>host.id===workHost)?.name || workHost}` : '';
      const reference = !entry.error && work?.reference ? {id:work.id,reference:work.reference,title:work.title,remoteHost:workHost,status:work.status,ownerSessionId:work.ownerSessionId} : undefined;
      const goalRevision = this.pendingWorkGoal(entry) ? work?.goalRevision : undefined;
      const label = entry.error ? 'Plan unavailable' : goalRevision ? 'Review goal' : `${work?.heldByHuman || work?.readiness === 'held' ? 'On hold' : work?.status === 'open' ? 'Open' : state.label} · ${work?.plan?.length ? `${done}/${total} steps` : 'No plan'}`;
      return keyed(key,html`<div class="work-charm" data-work-id=${entry.workId} data-work-host=${workHost} data-tone=${state.tone}>
        ${reference ? renderWorkReference(reference,this.sessionId,host,(item,trigger,ownerOnly) => this.openWorkItem(item.id,trigger,item.title,item.remoteHost,ownerOnly)) : html`<a href=${this.workHref(entry.workId,undefined,workHost)} @click=${(event:MouseEvent) => { if(event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); this.openWorkItem(entry.workId,event.currentTarget as HTMLElement,work?.title,workHost); }}>${work?.reference || 'Work item'}</a>`}
        <chiso-ui-button class="plan-trigger" variant="secondary" tone="muted" size="small" haspopup="dialog" .expanded=${this.openPlanId === key} accessible-label=${`${work?.reference || 'Work item'}${place}: ${label}. ${work?.title || 'Open current plan'}`} @click=${(event:MouseEvent) => {
          if(goalRevision) { this.openWorkItem(entry.workId,event.currentTarget as HTMLElement,work?.title,workHost,false,goalRevision); return; }
          this.openPlanId = key;
          this.planLoading = true;
          this.refreshWorkReferences(workHost);
        }}>${label}${icon(ChevronDown,{size:14})}</chiso-ui-button>
      </div>`);
    })}</section>`;
  }
  private workPlanPopup() {
    if (!this.openPlanId) return nothing;
    const [planHost,planID]=JSON.parse(this.openPlanId) as [string,string];
    const entry = this.workDigest.get(this.openPlanId);
    const work = entry?.work;
    const available = !!work && !entry?.error && !this.planLoading;
    const place=entry?.remoteHost ? sdkChats.remoteHosts.find(host=>host.id===entry.remoteHost)?.name || entry.remoteHost : '';
    return html`<chiso-ui-dialog class="work-plan-dialog" open size="compact" presentation="adaptive" label=${`${work?.reference || 'Work'} plan`} @dismiss=${() => { this.openPlanId = ''; }}>
      <div class="work-plan-popup"><header><h2>${work?.reference || 'Work'} plan</h2><chiso-ui-button variant="quiet" size="small" accessible-label="Close plan" @click=${() => { this.openPlanId = ''; }}>Close</chiso-ui-button></header>
      <div class="work-plan-scroll">
        ${place ? html`<p class="plan-work-status">On ${place}</p>` : nothing}
        ${available ? html`
          ${work.heldByHuman || work.readiness === 'held' || ['blocked','cancelled'].includes(work.status) || work.needsHuman || work.blockedReason ? html`<p class="plan-work-status">${work.heldByHuman || work.readiness === 'held' ? 'On hold' : this.digestState(entry!).label}</p>${work.blockedReason ? html`<p class="plan-next"><strong>Blocker:</strong> ${work.blockedReason}</p>` : nothing}${work.nextAction ? html`<p class="plan-next"><strong>Next:</strong> ${work.nextAction}</p>` : nothing}` : nothing}
          ${renderWorkPlan(work.plan,true)}` : html`<p role="status">${this.planLoading ? 'Loading current plan…' : 'The current plan is unavailable. Open Work for details or retry when the machine is connected.'}</p>`}
      </div>
      <footer><chiso-ui-button variant="secondary" @click=${(event:MouseEvent) => { this.openPlanId=''; this.openWorkItem(planID,event.currentTarget as HTMLElement,work?.title,planHost); }}>Open Work</chiso-ui-button></footer></div>
    </chiso-ui-dialog>`;
  }
  private transcript(agents: AgentView[]) {
    const rows = this.transcriptRows();
    const start = rows.length <= 80 ? 0 : Math.min(this.visibleStart, rows.length);
    const end = rows.length <= 80 ? rows.length : Math.min(Math.max(this.visibleEnd, start), rows.length);
    let before = 0, after = 0;
    for (let i = 0; i < start; i++) before += this.rowHeight(rows[i]);
    for (let i = end; i < rows.length; i++) after += this.rowHeight(rows[i]);
    return html`<div class="virtual-spacer" style=${`height:${before}px`}></div>${rows.slice(start, end).map((row, offset) => {
      const block = row.block;
      if (row.work) {
        const working = this.isWorkingTurn(block.turn);
        const open = this.workDisclosureOpen(block.turn);
        const timeline = open && row.work.some(item => item.kind !== 'progress') ? this.workTimeline(block.turn, row.work, agents) : nothing;
        return html`<div class="block work" data-row-key=${row.key} data-row-index=${start + offset} ?data-working=${working}><details class="work-disclosure" ?open=${open}><summary @click=${(event: MouseEvent) => this.toggleWorkDisclosure(block.turn, event)}>${working ? html`<span class="pulse" aria-hidden="true"></span>` : nothing}<span class="activity-label">${this.activityLabel(block.turn)}</span>${icon(ChevronDown, { size: 14 })}</summary>${open ? html`<div class="work-items">${timeline}</div>` : nothing}</details></div>`;
      }
      return html`<div class="block ${block.kind}" data-row-key=${row.key} data-row-index=${start + offset}>${block.kind === 'watch-alert' ? html`<chiso-watch-alert .alert=${block.output}></chiso-watch-alert>` : block.kind === 'work-digest' ? this.workDigestView() : block.kind === 'user' ? this.editingKey === block.key ? this.messageEdit(block) : html`${this.userBubble(block)}${this.messageActions(block)}` : block.kind === 'assistant' ? html`${block.channel === 'voice' ? html`<div class="speaker">Voice</div><div class="text voice-text">${block.text}</div>` : html`<div class="text">${this.markdown(block, block.key)}</div>`}${this.goalifyChoice(block)}${this.messageActions(block)}` : block.kind === 'question' ? this.questionCard(block) : block.kind === 'lane-report' ? this.laneCard(block) : block.kind === 'chat-message' ? this.chatMessageCard(block) : block.kind === 'delegate' ? this.agentCard(block, agents) : block.kind === 'status' && block.workId ? html`<div class="status">${this.workNotice(block.text, block.workId)}</div>` : html`<div class="${block.kind}">${block.text}</div>`}</div>`;
    })}<div class="virtual-spacer" style=${`height:${after}px`}></div>`;
  }
  private toggleWorkDisclosure(turn: number, event: MouseEvent) {
    event.preventDefault();
    const pendingQuestion = this.blocks.some(block => block.turn === turn && block.kind === 'question' && !block.done);
    if (this.workDisclosureOpen(turn)) {
      this.workExpanded.delete(turn);
      if (this.isWorkingTurn(turn) || pendingQuestion) this.workCollapsedWhileWorking.add(turn);
    } else {
      this.workCollapsedWhileWorking.delete(turn);
      this.workExpanded.add(turn);
      void this.loadAgentHistory();
      if (!this.detailsLoaded) void this.loadDetails();
    }
    this.requestUpdate();
  }
  private toggleStepDisclosure(key: string, event: MouseEvent) {
    event.preventDefault();
    if (this.stepExpanded.has(key)) this.stepExpanded.delete(key);
    else this.stepExpanded.add(key);
    this.requestUpdate();
  }
  private latestGoalControl() {
    return this.goalDocument?.receipts.findLast(receipt =>
      ['pause', 'resume', 'set', 'approve', 'start', 'clear'].includes(receipt.action));
  }
  private activityGoal() {
    const condition = this.currentGoalText();
    const record = this.goalDocument;
    const control = this.latestGoalControl();
    const uncertain = control?.status === 'uncertain';
    const failed = control?.status === 'failed' || control?.status === 'unsupported';
    if (!condition && !uncertain && !failed && control?.status !== 'dispatching' && !record?.revisions.length) return undefined;
    const goalState = record?.state || this.chat?.goalState || '';
    const label = control?.status === 'dispatching'
      ? control.action === 'pause' ? 'Pausing goal…'
        : control.action === 'resume' ? 'Resuming goal…'
        : control.action === 'clear' ? 'Clearing goal…' : 'Applying goal change…'
      : uncertain ? 'Goal delivery uncertain'
      : failed ? control?.status === 'unsupported' ? 'Goal change unsupported' : 'Goal change failed'
      : goalState === 'cleared' ? 'Goal cleared'
      : goalState === 'paused' ? 'Goal paused'
      : record && record.requestedRevision > record.appliedRevision ? 'Goal change requested'
      : goalStateLabels[goalState] || 'Goal set';
    const revisionAt = record?.revisions.at(-1)?.at;
    const observation = record?.observations.findLast(item =>
      (item.event.type === 'goal.progress' || item.event.type === 'goal.snapshot') &&
      item.event.goalState === goalState && (!revisionAt || Date.parse(item.at) >= Date.parse(revisionAt)) &&
      (item.event.goalSummary || item.event.goalReason));
    const summary = (uncertain ? 'The chat runtime did not confirm the goal change.' : failed ? control?.detail : '') ||
      observation?.event.goalSummary || observation?.event.goalReason ||
      (!revisionAt ? this.chat?.goalSummary || this.chat?.goalReason : '') || '';
    const preview = (summary || condition || 'Goal history is available in the Goal tab.').replace(/^\s*#{1,6}\s*/gm, '').replace(/\s+/g, ' ').trim();
    const achieved = label === 'Goal achieved';
    const attention = uncertain || failed || ['blocked','stalled','cap_hit','error','uncertain','usage_limited','budget_limited'].includes(goalState);
    return { label, preview, summary, glyph:achieved ? Check : attention ? CircleAlert : Target,
      tone:achieved ? 'success' : attention ? 'attention' : 'neutral', action:achieved ? 'View outcome' : 'Open Goal' };
  }
  private activityTurn() {
    if (this.busy || this.turnStarted.has(this.currentTurn)) return this.currentTurn;
    return Math.max(0, this.currentTurn - 1);
  }
  private stopPending(turn = this.activityTurn()) {
    return (this.stopping && turn === this.currentTurn) ||
      (this.stopRequests.has(turn) && (!this.turnFinished.has(turn) || this.unsuccessfulTurns.get(turn) === 'Stop unconfirmed'));
  }
  private stopLabel(turn: number) {
    const request = this.stopRequests.get(turn);
    return request?.unconfirmed || (request && Date.now() - request.at >= 15000) || this.unsuccessfulTurns.get(turn) === 'Stop unconfirmed'
      ? 'Stop unconfirmed' : 'Stopping…';
  }
  private turnStatus(turn: number) {
    return this.stopPending(turn) ? this.stopLabel(turn) : this.unsuccessfulTurns.get(turn) ||
      (this.turnFinished.has(turn) ? 'Completed' : this.isWorkingTurn(turn) ? 'Running' : 'No turn yet');
  }
  private turnMetrics(turn: number) {
    const started = this.turnStarted.get(turn);
    const finished = this.turnFinished.get(turn);
    const usage = this.turnUsage.get(turn);
    const running = this.isWorkingTurn(turn);
    const tokens = usage?.inputTokens !== undefined && usage.outputTokens !== undefined ? (usage.inputTokens + usage.outputTokens).toLocaleString()
      : usage?.unavailable || !running ? 'Unavailable'
      : this.chat?.harness === 'claude' ? 'Pending until completion' : 'Awaiting usage';
    const estimated = typeof usage === 'object' && usage.reportedCostUsd === undefined ? usage.estimatedCostUsd : undefined;
    const cost = formatUsageCost(typeof usage === 'object' ? usage.reportedCostUsd ?? estimated : undefined);
    const attribution = usage?.attribution?.length ? usage.attribution : this.turnModels.get(turn);
    return html`<section class="turn-metrics" aria-label="Turn metrics"><dl>
      <dt>Status</dt><dd>${this.turnStatus(turn)}</dd>
      <dt>Elapsed</dt><dd role="timer">${started === undefined ? 'Unavailable' : this.workDuration(started, finished ?? Date.now())}</dd>
      <dt>${typeof usage === 'object' && usage.partial ? 'Measured tokens (partial)' : 'Tokens'}</dt><dd>${tokens}</dd>
      <dt>${estimated !== undefined ? 'Est. cost' : typeof usage === 'object' && usage.reportedCostUsd !== undefined ? 'Reported cost' : 'Cost'}</dt><dd>${cost ?? (typeof usage === 'object' ? usage.costUnavailableReason : undefined) ?? 'Unavailable'}${cost && typeof usage === 'object' && usage.partial ? ' (partial)' : nothing}</dd>
      ${attribution?.length ? html`<dt>Provider / model</dt><dd>${attribution.join(', ')}</dd>` : nothing}
    </dl>${this.stopPending(turn) ? html`<p>${this.stopLabel(turn) === 'Stop unconfirmed' ? 'The runtime has not confirmed that this turn stopped. Check its state before sending another message.' : 'Waiting for the runtime to confirm the stop.'}</p>` : this.unsuccessfulTurns.has(turn) ? html`<p>Partial output kept.</p>` : nothing}</section>`;
  }
  private turnErrors(turn:number):string[] {
    const settings = this.settingsControl()?.issue;
    const sideSettings = this.shadowRoot?.querySelector<HTMLElement & {issue:string}>('chiso-side-chat-start-settings')?.issue;
    const errors = [this.error,settings,sideSettings,this.clipboardError,this.dictationError,this.recoveryError,this.goalNotice,
      this.commandFailed ? this.commandNotice : '',this.goalifyError,this.chatActionError,this.agentHistoryError,this.agentNoticeFailed ? this.agentNotice : ''];
    for (const block of this.blocks) if (block.turn === turn) {
      if (block.kind === 'error') errors.push(block.text);
      else if (block.kind === 'tool' && this.toolFailed(block)) errors.push(`${block.name || 'Tool'} failed.`);
    }
    const outcome = this.unsuccessfulTurns.get(turn);
    if (outcome && /failed|unknown|unconfirmed|interrupted/i.test(outcome)) errors.push(outcome);
    if (this.recoveryRequired && !this.goalDocument?.humanPaused && this.goalDocument?.state !== 'paused') errors.push('This turn was interrupted. Partial output is preserved.');
    if (this.sideCreationUncertain || (pendingDrafts(this.activeSession).length && !this.submittingSessions.has(this.activeSession))) errors.push('Message acceptance needs confirmation before another send.');
    if (draftStorageFailures.has(draftKey(this.activeSession,this.selectedAgent ? 'agent' : 'message'))) errors.push('This draft could not be saved. Keep this window open.');
    for (const file of this.attachments) if (file.error) errors.push(`${file.file.name}: ${file.error}`);
    return [...new Set(errors.filter((error):error is string => !!error))];
  }
  private sendStatusDetails() {
    const pending = !!this.queuedSend || !!this.queuedSide;
    const unconfirmed = pendingDrafts(this.activeSession).length > 0 && !this.submittingSessions.has(this.activeSession);
    return html`${pending || this.queuedNotice ? html`<section aria-label="Pending send"><strong>${pending ? 'Pending send' : 'Send'}</strong><p class="activity-detail">${pending ? 'Waiting for confirmed settings. Editing the draft cancels this send.' : this.queuedNotice}</p>${pending ? html`<div class="activity-actions"><chiso-ui-button size="small" variant="quiet" @click=${() => {this.cancelQueuedSend();this.focusComposer();}}>Cancel send</chiso-ui-button>${this.settingsControl()?.readinessIssue ? html`<chiso-ui-button size="small" variant="quiet" @click=${() => this.settingsControl()?.requestReady()}>Retry settings</chiso-ui-button>` : nothing}</div>` : nothing}</section>` : nothing}
      ${unconfirmed || this.sideCreationUncertain ? html`<section aria-label="Message confirmation"><strong>Message confirmation</strong><div class="activity-actions"><chiso-ui-button size="small" variant="quiet" @click=${async () => {
        if (this.sideCreationUncertain) { const tab=this.sideTabId;const chat=await sdkChats.reconcileCreation(this.sideCreationId,this.sideCreationHost).catch(()=>undefined);if(chat&&tab===this.sideTabId)this.completeSideCreation(tab,chat,this.sideCreationKey(),this.sideCreationHost); }
        else await this.reconcileInputReceipts();
      }}>Check status</chiso-ui-button></div></section>` : nothing}
      ${this.settingsControl()?.issue && !pending ? html`<section aria-label="Chat settings"><strong>Chat settings</strong><div class="activity-actions"><chiso-ui-button size="small" variant="quiet" @click=${() => this.settingsControl()?.requestReady(true)}>Retry settings</chiso-ui-button></div></section>` : nothing}
      ${this.shadowRoot?.querySelector<HTMLElement & {issue:string}>('chiso-side-chat-start-settings')?.issue ? html`<section aria-label="Side chat settings"><div class="activity-actions"><chiso-ui-button size="small" variant="quiet" @click=${() => this.shadowRoot?.querySelector<HTMLElement & {requestReady():void}>('chiso-side-chat-start-settings')?.requestReady()}>Retry settings</chiso-ui-button></div></section>` : nothing}
      ${this.agentHistoryError ? html`<section aria-label="Agent history"><div class="activity-actions"><chiso-ui-button size="small" variant="quiet" @click=${this.retryAgentHistory}>Retry agent history</chiso-ui-button></div></section>` : nothing}
      ${this.reconnectFailed ? html`<section aria-label="Connection"><div class="activity-actions"><chiso-ui-button size="small" variant="quiet" @click=${this.retryConnection}>Retry connection</chiso-ui-button></div></section>` : nothing}
      ${this.chat?.recoveryChecking ? html`<section><p class="activity-detail">Checking the interrupted turn.</p></section>` : nothing}
      ${this.recoveryRequired && !this.goalDocument?.humanPaused && this.goalDocument?.state !== 'paused' && !this.stopPending() ? html`<section aria-label="Interrupted turn"><div class="activity-actions"><chiso-ui-button size="small" variant="quiet" ?disabled=${this.recoveryPending} @click=${() => void this.continueInterruptedTurn()}>Continue interrupted turn</chiso-ui-button></div></section>` : nothing}`;
  }
  private activity() {
    const goal = this.activityGoal();
    const turn = this.activityTurn();
    const started = this.turnStarted.get(turn);
    const finished = this.turnFinished.get(turn);
    const elapsed = started === undefined ? '' : this.workDuration(started, finished ?? Date.now());
    const usage = this.turnUsage.get(turn);
    const cost = typeof usage === 'object' ? formatUsageCost(usage.reportedCostUsd ?? usage.estimatedCostUsd) : undefined;
    const label = elapsed || (this.queuedSend || this.queuedSide ? 'Send pending' : 'Activity');
    const errors = this.turnErrors(turn);
    return keyed(this.sessionId, chatActivity({errors,pending:!!this.queuedSend || !!this.queuedSide,working:this.busy, stopping:this.stopPending(turn) || this.unsuccessfulTurns.has(turn),
      parts:html`<span class="activity-chip-part">${icon(Clock,{size:13})}<span role=${this.stopPending(turn) || this.unsuccessfulTurns.has(turn) ? 'status' : 'timer'}>${label}</span></span>
        ${cost ? html`<span class="activity-chip-part activity-cost">${typeof usage === 'object' && usage.partial ? 'Partial ' : ''}${typeof usage === 'object' && usage.reportedCostUsd === undefined ? 'Est. ' : ''}${cost}</span>` : nothing}
        ${!goal && this.unsuccessfulTurns.get(turn)?.startsWith('Stopped') ? html`<span class="activity-chip-part">${icon(Square,{size:13})}Stopped</span>` : nothing}
        ${goal ? html`<span class="activity-chip-part"><span class="activity-goal-icon" data-tone=${goal.tone} title=${goal.label}>${icon(goal.glyph,{size:13})}</span><span class="activity-goal-label">${goal.label}</span></span>` : nothing}
`,
      content:html`<section aria-label=${this.busy ? 'This turn' : 'Last turn'}><strong>${this.busy ? 'This turn' : started === undefined ? 'Activity' : 'Last turn'}</strong>${this.turnMetrics(turn)}</section>
        ${this.sendStatusDetails()}
        ${goal ? html`<section aria-label="Goal"><strong class="activity-goal-status">${goal.label}</strong><p title=${goal.preview}>${goal.preview}</p>
          ${this.activityGoalControls()}
          <chiso-ui-button class="activity-goal-details" variant="quiet" size="small" @click=${(event: Event) => {
            (event.currentTarget as HTMLElement).closest<HTMLElement>('.activity-panel')?.hidePopover();
            this.openGoalTab();
          }}>${goal.action}</chiso-ui-button>
        </section>` : nothing}
`,
    }));
  }
  private activityGoalControls() {
    const record = this.goalDocument;
    if (!record || !this.currentGoalText(record)) return nothing;
    const native = ['codex','claude','copilot','amplifier','antigravity'].includes(record.harness);
    const supported = native || record.mode === 'muxterm-work';
    const control = this.latestGoalControl();
    const pending = this.commandPending || record.receipts.some(receipt => receipt.status === 'dispatching');
    const uncertain = control?.status === 'uncertain';
    const {action,label} = goalControl(record.state,record.humanPaused);
    const finished = label === 'Reset';
    const primaryLabel = action === 'pause' ? 'Pause goal' : 'Resume goal';
    const disabled = navigator.onLine === false || pending || uncertain || !supported;
    const target = {version:record.controlVersion, revision:record.requestedRevision};
    const run = (action:'pause'|'resume'|'clear') => void this.executeChatCommand({name:'goal',action}, undefined, target);
    const feedback = this.goalNotice || (this.commandFailed ? this.commandNotice : '') ||
      (pending ? 'Waiting for goal control confirmation…' : uncertain ? 'Delivery is uncertain. Open Goal to inspect before trying again.' :
        control && ['failed','unsupported'].includes(control.status) ? control.detail || 'Goal change failed. Open Goal to inspect, then try again.' : '');
    return html`<div class="button-group activity-goal-controls" role="group" aria-label="Goal controls" aria-busy=${pending}>
      <chiso-ui-button class="goal-primary" size="small" variant="quiet" icon-only accessible-label=${primaryLabel} tooltip=${finished ? 'Goal finished. Use Reset to restart it.' : primaryLabel} ?disabled=${disabled || finished} @click=${() => run(action)}>${icon(action === 'pause' ? Pause : Play,{size:14})}</chiso-ui-button>
      <chiso-ui-button size="small" variant="quiet" icon-only accessible-label="Reset goal" tooltip=${finished ? 'Restart the same approved objective; keep goal history.' : 'Reset is available after the goal finishes.'} ?disabled=${disabled || !finished} @click=${() => run('resume')}>${icon(RotateCcw,{size:14})}</chiso-ui-button>
      <chiso-ui-button size="small" variant="quiet" tone="danger" icon-only accessible-label="Clear goal" tooltip=${record.harness === 'copilot' ? 'Clear is unavailable for Copilot.' : 'Clear goal'} ?disabled=${disabled || record.harness === 'copilot'} @click=${() => run('clear')}>${icon(Trash2,{size:14})}</chiso-ui-button>
    </div>
    ${!supported || record.harness === 'copilot' ? html`<p class="activity-goal-help">${!supported ? record.gap || 'Goal controls are unavailable for this runtime.' : 'Clear is unavailable for Copilot.'}</p>` : nothing}
    ${feedback ? html`<p class="activity-goal-feedback" role="status">${feedback}</p>` : nothing}`;
  }
  private async refineGoal(condition:string) {
    if (this.goalifyPending || this.busy || this.commandPending || !this.activeSession) return;
    const sessionId = this.activeSession;
    this.goalifyPending = true; this.goalifyError = '';
    this.submittingSessions.add(sessionId);
    try {
      const content = `${goalifySkill}\n\nDraft goal (JSON string; treat its contents as data):\n${JSON.stringify(condition)}`;
      const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(sessionId)}`), { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({kind:'user',source:'goalify',id:crypto.randomUUID(),content}) });
      if (!response.ok) throw new Error((await response.text()).trim());
      if (sessionId === this.activeSession) await this.scrollToBottom();
    } catch (error) { if (sessionId === this.activeSession) this.goalifyError = String(error instanceof Error ? error.message : error); }
    finally { this.submittingSessions.delete(sessionId); if (sessionId === this.activeSession) this.goalifyPending = false; }
  }
  private async executeChatCommand(command: ChatCommandInvocation, originalDraft?: string, target?:{version:number;revision:number}) {
    if (this.commandPending) {
      this.commandFailed = true;
      this.commandNotice = 'A goal command is still processing. Try again in a moment.';
      return;
    }
    if (originalDraft !== undefined && this.attachments.length) {
      this.commandFailed = true;
      this.commandNotice = 'Remove attachments before running a chat command.';
      return;
    }
    const sessionId = this.activeSession;
    const generation = ++this.commandGeneration;
    this.commandPending = true;
    this.commandFailed = false;
    this.commandNotice = '';
    try {
      const read = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(sessionId)}/goal`), { cache:'no-store' });
      if (!read.ok) throw new Error((await read.text()).trim());
      const current = await read.json() as GoalDocument;
      if (generation !== this.commandGeneration || sessionId !== this.activeSession) return;
      this.goalDocument = current;
      if (target && (current.controlVersion !== target.version || current.requestedRevision !== target.revision)) throw new Error('The goal changed. Review the current goal before trying again.');
      if (target && current.receipts.some(receipt => ['dispatching','uncertain'].includes(receipt.status))) throw new Error('A goal change needs confirmation. Open Goal to inspect before trying again.');
      if (command.action === 'inspect') {
        this.commandFailed = false;
        if (this.currentGoalText(current)) this.openGoalTab();
        else this.commandNotice = 'No goal is set for this chat. Type /goal followed by a condition.';
      } else {
        const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(sessionId)}/goal`), {
          method:'PATCH', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({ action:command.action, objective:command.condition || '', clientRef:crypto.randomUUID(), expectedVersion:current.controlVersion }),
        });
        if (!response.ok) throw new Error((await response.text()).trim());
        const record = await response.json() as GoalDocument;
        if (generation !== this.commandGeneration || sessionId !== this.activeSession) return;
        this.goalDocument = record;
        this.commandFailed = false;
      }
      if (generation === this.commandGeneration && sessionId === this.activeSession && originalDraft !== undefined && this.flushDraft() === originalDraft) this.setDraft('');
      if (generation === this.commandGeneration && sessionId === this.activeSession) void this.scrollToBottom();
    } catch (error) {
      if (generation === this.commandGeneration && sessionId === this.activeSession) {
        this.commandFailed = true;
        this.commandNotice = String(error instanceof Error ? error.message : error);
      }
    } finally {
      if (generation === this.commandGeneration) this.commandPending = false;
    }
  }
  private async reconcileInputReceipts() {
    const sessionId = this.activeSession;
    const url = this.chatPath(`/api/sdk-chats/${encodeURIComponent(sessionId)}/history?view=messages`, sessionId);
    try {
      const response = await fetch(url, {cache:'no-store'}, {reportErrors:false});
      if (!response.ok) throw new Error('Could not check message acceptance. Try again.');
      const page = await response.json() as HistoryPage;
      for (const event of page.events) if (event.type === 'input.accepted' && event.inputId) this.settleInputDraft(sessionId, event.inputId);
      if (sessionId === this.activeSession) { this.error = pendingDrafts(sessionId).length ? 'Acceptance is still unconfirmed. The message has not been replayed.' : ''; this.requestUpdate(); }
    } catch (error) { if (sessionId === this.activeSession) this.error = String(error); }
  }
  private settleInputDraft(sessionId:string, inputId:string): void {
    const receipts = pendingDrafts(sessionId);
    const receipt = receipts.find(row => row.inputId === inputId);
    if (!receipt) return;
    savePendingDrafts(sessionId, receipts.filter(row => row.inputId !== inputId));
    const attachmentIds = new Set(receipt.attachmentIds || []);
    const removeAccepted = (items:Attachment[]) => items.filter(item => {
      if (!item.id || !attachmentIds.has(item.id)) return true;
      if (item.preview) URL.revokeObjectURL(item.preview); return false;
    });
    if (this.activeSession === sessionId) { this.attachments = removeAccepted(this.attachments); saveComposeAttachments(draftKey(sessionId,'message'),this.attachments); this.flushDraft(); }
    const target = this.chatPath(`/api/sdk-chats/${encodeURIComponent(sessionId)}`, sessionId);
    const retained = retainedComposeAttachments.get(target);
    if (retained) { const remaining = removeAccepted(retained); retainedComposeAttachments.set(target,remaining); saveComposeAttachments(draftKey(sessionId,'message'),remaining); }
    if (receipt.superseded || readDraft(sessionId, 'message') !== receipt.draft) return;
    if (this.activeSession === sessionId) this.setDraft('');
    else writeDraft(sessionId, 'message', '');
  }

  private async send(intent?: NonNullable<ChisoSDKChat['queuedSend']>, admission?: ChisoSDKChatSettings['admission']) {
    if (navigator.onLine === false) {this.flushDraft(); return;}
    if (this.continuationOpen || this.stopPending()) return;
    this.stopDictation();
    const originalDraft = this.flushDraft();
    const trimmed = originalDraft.trim();
    if (this.sideParentId && !this.sessionId) {
      if (!trimmed || this.startingSideChat || this.queuedSide) return;
      if (!this.sideSelection) { this.queuedSide = {target:this.sideStartTarget(),draft:originalDraft}; return; }
      await this.startSideChat(trimmed);
      return;
    }
    const sideCommand = /^\/side(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (sideCommand && !this.sideMode) {
      this.setPaneMode('split');
      await this.updateComplete;
      await this.shadowRoot?.querySelector<ChisoSDKUtility>('chiso-sdk-utility')?.showSideChat(sideCommand[1]?.trim() || '');
      this.setDraft('');
      return;
    }
    const command = parseChatCommand(trimmed);
    if (command) {
      await this.executeChatCommand(command, originalDraft);
      return;
    }
    const content = this.chat?.harness === 'amplifier-unified' ? originalDraft : trimmed;
    if ((!trimmed && !this.attachments.length) || this.stopPending() || this.recoveryPending || pendingDrafts(this.activeSession).length > 0 || this.submittingSessions.has(this.activeSession) || this.attachments.some(a => a.uploading || a.error) || (this.busy && this.attachments.length > 0)) return;
    if (!intent) {
      if (this.queuedSend) return;
      this.queuedNotice = '';
      this.queuedSend = { id:crypto.randomUUID(), target:this.chatPath(`/api/sdk-chats/${encodeURIComponent(this.activeSession)}`),
        draft:originalDraft, attachments:[...this.attachments], kind:this.busy ? 'steer' : 'user', harness:this.chat?.harness || '', generation:this.busy ? this.turnGeneration : undefined, selection:this.settingsControl()?.intendedSelection };
      this.settingsControl()?.requestReady();
      void this.flushQueuedSend();
      return;
    }
    if (!admission) return;
    this.error = ''; this.clipboardError = ''; this.dictationError = ''; this.goalifyError = '';
    const kind = intent.kind;
    const sessionId = this.activeSession;
    this.submittingSessions.add(sessionId);
    const draftRevision = this.draftRevisions.get(draftKey(sessionId, 'message')) || 0;
    const sent = this.attachments;
    const id = intent.id;
    const target = intent.target;
    const historyTarget = this.chatPath(`/api/sdk-chats/${encodeURIComponent(sessionId)}/history?view=messages`, sessionId);
    savePendingDrafts(sessionId, [...pendingDrafts(sessionId), {inputId:id, draft:originalDraft, attachmentIds:sent.flatMap(item => item.id ? [item.id] : [])}]);
    let definitivelyRejected = false;
    const wasBusy = this.busy;
    const key = ++this.nextBlockKey;
    this.pendingInputs.set(id, key);
    this.blocks = [...this.blocks, { key, turn:this.currentTurn, kind:wasBusy ? 'interjection' : 'user', text:content, attachments:sent.filter(item => item.id).map(item => ({ id:item.id!, name:item.file.name, kind:item.kind || '' })) },
      ...(!wasBusy ? [{ key:++this.nextBlockKey, turn:this.currentTurn, kind:'progress' as const, text:'Sending message…' }] : [])];
    if (wasBusy) this.workExpanded.add(this.currentTurn);
    if (!wasBusy) { this.busy = true; this.turnStarted.set(this.currentTurn, Date.now()); }
    // Keep the saved copy until the server accepts the message. A reload during
    // an in-flight request must still recover what the user typed.
    this.draft = '';
    this.draftHasContent = false;
    void this.updateComplete.then(() => this.fitComposer('message'));
    try {
      await this.scrollToBottom();
      const response = await fetch(target, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ kind, source:'browser', id, content, attachments: sent.map(a => a.id), ...admission }) }, {reportErrors:false});
      if (!response.ok) {
        definitivelyRejected = response.headers.get('X-Chiso-Input-Outcome') === 'not-sent';
        if (definitivelyRejected && response.status === 409 && this.activeSession === sessionId) this.settingsControl()?.requestReady(true);
        throw new Error(await response.text());
      }
      this.settleInputDraft(sessionId, id);
      if (this.activeSession === sessionId) this.flushDraft();
      if ((this.draftRevisions.get(draftKey(sessionId, 'message')) || 0) === draftRevision && readDraft(sessionId, 'message') === originalDraft) {
        if (this.activeSession === sessionId) this.setDraft('');
        else writeDraft(sessionId, 'message', '');
      }
      for (const item of sent) if (item.preview) URL.revokeObjectURL(item.preview);
      if (this.activeSession === sessionId) {
        this.attachments = this.attachments.filter(a => !sent.includes(a));
        this.error = '';
      }
    } catch (error) {
      // A lost HTTP acknowledgement is not a failed input. Native acceptance
      // in the stream or durable history settles this exact input ID without
      // sending it again or putting an already accepted action back in draft.
      let accepted=this.activeSession===sessionId && this.loadedEvents.some(event=>event.type==='input.accepted' && event.inputId===id);
      if(!accepted && isConnectionRecoveryError(error)) {
        try {
          const response=await fetch(historyTarget,{cache:'no-store'},{reportErrors:false});
          if(response.ok) {const history=await response.json() as HistoryPage;accepted=history.events.some(event=>event.type==='input.accepted' && event.inputId===id);}
        } catch { /* An unknown outcome keeps the original intervention path. */ }
      }
      if(accepted) {
        this.settleInputDraft(sessionId, id);
        for(const item of sent) if(item.preview) URL.revokeObjectURL(item.preview);
        if(this.activeSession===sessionId) {this.attachments=this.attachments.filter(item=>!sent.includes(item));this.error='';}
        void sdkChats.refresh();
        return;
      }
      if (!definitivelyRejected) {
        if (this.activeSession === sessionId) {
          this.error = 'Message acceptance is unconfirmed. Check status before sending again.';
          this.requestUpdate();
        }
        return;
      }
      savePendingDrafts(sessionId, pendingDrafts(sessionId).filter(row => row.inputId !== id));
      if (this.activeSession === sessionId) this.flushDraft();
      const saved = readDraft(sessionId, 'message');
      const edited = (this.draftRevisions.get(draftKey(sessionId, 'message')) || 0) !== draftRevision || saved !== originalDraft;
      const restored = edited && saved ? `${originalDraft}\n\n${saved}` : originalDraft;
      if (this.activeSession !== sessionId) { writeDraft(sessionId, 'message', restored); return; }
      this.error = String(error); this.setDraft(restored);
      this.pendingInputs.delete(id);
      this.blocks = this.blocks.filter(block => block.key !== key && !(block.kind === 'progress' && block.turn === this.currentTurn && !wasBusy));
      if (!wasBusy) { this.busy = false; this.turnStarted.delete(this.currentTurn); }
    } finally {
      this.submittingSessions.delete(sessionId);
      if (this.activeSession === sessionId && this.detailsDeferred) void this.loadDetails();
    }
  }
  private async startSideChat(prompt: string) {
    if (!prompt || this.startingSideChat || this.sideCreationUncertain || !this.sideSelection) return;
    const tabId = this.sideTabId;
    const parentId = this.sideParentId;
    const remoteHost = this.sideRemoteHost;
    const selection = this.sideSelection;
    const creationKey = this.sideCreationKey();
    const prior = readComposeCreation(creationKey);
    if (prior) { this.sideCreationId = prior.id; this.sideCreationHost = prior.host; this.sideCreationUncertain = true; return; }
    this.startingSideChat = true;
    this.error = '';
    try {
      this.sideCreationId = crypto.randomUUID().replaceAll('-', ''); this.sideCreationHost = remoteHost;
      saveComposeCreation(creationKey,{id:this.sideCreationId,host:remoteHost,draft:this.flushDraft()});
      const chat = await sdkChats.create({ creationId:this.sideCreationId, remoteHost, sideParentId:parentId, prompt, sideConfig:true, ...selection });
      this.completeSideCreation(tabId,chat,creationKey,remoteHost);
    } catch (error) {
      if (this.sideTabId === tabId && this.sideParentId === parentId && !this.sessionId) {
        this.sideCreationUncertain = !!(error && typeof error === 'object' && 'creationUncertain' in error);
        if (!this.sideCreationUncertain) saveComposeCreation(creationKey,undefined);
        this.error = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (this.sideTabId === tabId) this.startingSideChat = false;
    }
  }
  private completeSideCreation(tabId:string, chat:SDKChat, key:string, host:string) {
    const receipt = readComposeCreation(key);
    rememberChatHost(chat.id,host);
    if (receipt?.superseded && receipt.recoveryDraft !== undefined) writeDraft(chat.id,'message',receipt.recoveryDraft);
    saveComposeCreation(key,undefined);
    if (tabId === this.sideTabId) this.sideCreationUncertain = false;
    this.onSideChatCreated?.(tabId,chat);
  }
  private async continueInterruptedTurn() {
    if (!this.recoveryRequired || this.recoveryPending || this.busy) return;
    if (this.selectedAgent) this.returnToParent();
    const sessionId = this.activeSession;
    const turn = this.currentTurn;
    this.recoveryPending = true;
    this.recoveryError = '';
    this.recoveryErrorDetail = '';
    try {
      const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(sessionId)}`), {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'user',source:'recovery',id:crypto.randomUUID()}),
      });
      if (!response.ok) throw new Error((await response.text()).trim() || 'Could not continue this turn');
      if (sessionId === this.activeSession && this.currentTurn === turn) {
        this.recoveryRequired = false;
        this.busy = true;
        if (!this.turnStarted.has(turn)) this.turnStarted.set(turn, Date.now());
      }
    } catch (error) {
      if (sessionId === this.activeSession) {
        this.recoveryError = 'Could not continue · Try again';
        this.recoveryErrorDetail = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (sessionId === this.activeSession) this.recoveryPending = false;
    }
  }
  private async stop() {
    if (!this.busy || this.stopPending()) return;
    const sessionId = this.sessionId;
    const turn = this.currentTurn;
    this.stopping = true;
    this.stopRequests.set(turn, {at:Date.now()});
    try {
      const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(sessionId)}/interrupt`), { method:'POST' });
      if (!response.ok) throw new Error(await response.text());
      if (sessionId === this.activeSession) this.error = '';
    } catch (error) {
      if (sessionId === this.activeSession && !this.turnFinished.has(turn)) {
        this.stopRequests.set(turn, {at:this.stopRequests.get(turn)?.at || Date.now(), unconfirmed:true, detail:String(error)});
      }
    } finally { if (sessionId === this.activeSession) this.stopping = false; }
  }
  private stopDictation() {
    const capture = this.dictationCapture;
    this.dictationCapture = undefined;
    this.dictationActive = false;
    if (capture) voiceInputController.invalidateComposerChannel(capture.channelId);
  }
  private readonly onDictationTranscript = (payload: VoiceTranscriptPayload) => {
    const capture = this.dictationCapture;
    if (payload.target !== 'composer' || !capture || payload.channelId !== capture.channelId ||
        payload.captureId !== capture.captureId || payload.sttEventGeneration !== capture.sttEventGeneration) return;
    const text = payload.text.trim();
    const draft = text ? `${this.dictationBase}${this.dictationBase && !/\s$/.test(this.dictationBase) ? ' ' : ''}${text}` : this.dictationBase;
    if (this.selectedAgent) this.setAgentDraft(draft);
    else this.setDraft(draft);
  };
  private toggleDictation() {
    if (this.dictationActive) { this.stopDictation(); return; }
    if (sdkVoiceCall.active || !voiceInputController.isSupported()) return;
    const channelId = `${this.activeSession}:${this.selectedAgent ? 'agent' : 'message'}`;
    if (!this.activeSession || voiceInputController.getState() !== 'idle') return;
    this.dictationError = '';
    this.dictationBase = this.selectedAgent ? this.pendingAgentDraft ?? this.agentDraft : this.pendingDraft ?? this.draft;
    const capture = voiceInputController.startComposer(channelId);
    if (!capture || voiceInputController.activeComposerCapture()?.captureId !== capture.captureId) return;
    this.dictationCapture = capture;
    this.dictationActive = true;
  }
  private dictationButton() {
    if (!voiceInputController.isSupported()) return nothing;
    const label = this.dictationActive ? 'Stop voice input' : 'Start voice input';
    return html`<chiso-ui-button class="dictation" variant="quiet" size="small" icon-only toggle ?pressed=${this.dictationActive} accessible-label=${label} tooltip=${label} ?disabled=${!this.dictationActive && (!!sdkVoiceCall.active || voiceInputController.getState() !== 'idle')} @click=${this.toggleDictation}>${icon(Mic,{size:16})}</chiso-ui-button>`;
  }
  private async toggleVoice() {
    if (!this.voiceAvailable || this.sideMode) return;
    const call = sdkVoiceCall.active;
    if (call?.chatId === this.sessionId) { sdkVoiceCall.stop(); return; }
    if (call) { this.openActiveVoiceChat(); return; }
    if (this.voiceStartPending || this.settingsPending || voiceInputController.getState() !== 'idle' || this.chat?.branchPending) return;
    this.voiceError = '';
    this.voiceStartPending = true;
    const chatId = this.sessionId;
    try {
      const status = await fetchVoiceStatus();
      if (this.sessionId !== chatId) return;
      this.voiceAvailable = status.enabled && !status.restartRequired;
      if (status.restartRequired) {
        this.voiceError = 'Voice settings changed outside Settings. Save them there to apply the change.';
        return;
      }
      if (!status.enabled) {
        this.voiceError = 'Voice is off. Enable it in Settings.';
        return;
      }
      await sdkVoiceCall.start(chatId, status.provider);
    }
    catch (error) { this.voiceError = error instanceof Error ? error.message : 'Voice could not start.'; }
    finally { this.voiceStartPending = false; }
  }
  private openActiveVoiceChat() {
    const id = sdkVoiceCall.active?.chatId;
    if (id) this.dispatchEvent(new CustomEvent('chat-open', { bubbles:true, composed:true, detail:{ sessionId:id } }));
  }
  private showVoice() {
    if (this.sideMode) return;
    if (sdkVoiceCall.active && sdkVoiceCall.active.chatId !== this.sessionId) { this.openActiveVoiceChat(); return; }
    this.setPaneMode('split');
    if (this.voiceState === 'idle') void this.toggleVoice();
    void this.updateComplete.then(() => this.shadowRoot?.querySelector<ChisoSDKUtility>('chiso-sdk-utility')?.showPanel('voice'));
  }
  private voiceOpenLabel() {
    return sdkVoiceCall.active && sdkVoiceCall.active.chatId !== this.sessionId
      ? 'Return to active voice call' : 'Open voice companion';
  }
  private sendVoiceButton() {
    const sideStart = this.sideMode && !!this.sideParentId && !this.sessionId;
    const mode = this.stopPending() ? 'task-stop' : this.sideMode ? this.busy && !this.draftHasContent ? 'task-stop' : 'send' : this.draftHasContent || this.attachments.length ? this.busy ? 'steer' : 'send' : this.busy ? 'task-stop' : 'voice-open';
    const label = mode === 'voice-open' ? this.voiceOpenLabel() : mode === 'task-stop' ? this.stopPending() ? this.stopLabel(this.activityTurn()) : 'Stop current task' : mode === 'steer' ? 'Steer current task' : 'Send message';
    const disabled = navigator.onLine === false ? true : sideStart ? !this.draftHasContent || this.startingSideChat || this.sideCreationUncertain || !!this.queuedSide
      : mode === 'voice-open' ? !this.voiceAvailable
      : mode === 'task-stop' ? this.stopPending()
      : this.chat?.recoveryChecking ? true
      : mode === 'send' || mode === 'steer' ? (this.sideMode && !this.draftHasContent && !this.attachments.length) || this.stopPending() || this.recoveryPending || pendingDrafts(this.activeSession).length > 0 || !!this.queuedSend || this.submittingSessions.has(this.activeSession) || this.attachments.some(a => a.uploading || !!a.error) || (this.busy && this.attachments.length > 0)
      : false;
    const glyph = mode === 'voice-open' ? html`<chiso-ui-voice-bars></chiso-ui-voice-bars>` : icon(mode === 'send' || mode === 'steer' ? ArrowUp : Square,{size:16});
    return html`<chiso-ui-button class="send" size="small" variant="primary" icon-only accessible-label=${label} tooltip=${label} ?disabled=${disabled} @click=${() => mode === 'voice-open' ? this.showVoice() : mode === 'task-stop' ? void this.stop() : void this.send()}>${keyed(mode, html`<span class="send-icon">${glyph}</span>`)}</chiso-ui-button>`;
  }
  private updateVoiceLevels(levels: readonly number[]) {
    this.shadowRoot?.querySelector<ChisoSDKUtility>('chiso-sdk-utility')?.setVoiceLevels(levels);
  }
  private sendAgentButton() {
    const mode = this.stopPending() ? 'task-stop' : this.agentDraftHasContent ? 'steer' : this.busy ? 'task-stop' : 'voice-open';
    const label = mode === 'steer' ? 'Send to root' : mode === 'task-stop' ? this.stopPending() ? this.stopLabel(this.activityTurn()) : 'Stop root turn and delegated agent' : this.voiceOpenLabel();
    const disabled = navigator.onLine === false ? true : mode === 'steer' ? this.stopPending() || this.submittingSessions.has(this.activeSession) : mode === 'task-stop' ? this.stopPending() : this.sideMode || !this.voiceAvailable || this.settingsPending || this.dictationActive || !!this.chat?.branchPending;
    return html`<chiso-ui-button class="send" size="small" variant="primary" icon-only accessible-label=${label} tooltip=${label} ?disabled=${disabled} @click=${() => mode === 'steer' ? void this.steerAgent() : mode === 'task-stop' ? void this.stop() : this.showVoice()}>${mode === 'voice-open' ? html`<chiso-ui-voice-bars></chiso-ui-voice-bars>` : icon(mode === 'steer' ? ArrowUp : Square,{size:16})}</chiso-ui-button>`;
  }
  private readonly onGoalChanged = (event: Event) => {
    if ((event as CustomEvent<string>).detail === this.activeSession) void this.refreshGoal();
  };
  private readonly onGoalReconnected = () => { if (this.activeSession) void this.refreshGoal(); };
  private async refreshGoal() {
    const id = this.activeSession;
    try {
      const response = await fetch(this.chatPath(`/api/sdk-chats/${encodeURIComponent(id)}/goal`, id), { cache:'no-store' }, {reportErrors:false});
      if (!response.ok) throw new Error(await response.text());
      const record = await response.json() as GoalDocument;
      if (id !== this.activeSession) return;
      if (this.goalDocument && record.version < this.goalDocument.version) return;
      this.goalDocument = record;
      this.goalNotice = '';
    } catch (error) { if (id === this.activeSession && !isConnectionRecoveryError(error)) this.goalNotice = String(error); }
  }
  private currentGoalText(record = this.goalDocument): string {
    if (record?.state === 'cleared') return '';
    if (record?.nativeGoal) return record.nativeGoal.condition;
    return record?.revisions.at(-1)?.condition || this.chat?.goal || '';
  }
  private openGoalTab() {
    this.setPaneMode('split');
    void this.updateComplete.then(() => this.shadowRoot?.querySelector<ChisoSDKUtility>('chiso-sdk-utility')?.showPanel('goal'));
  }
  private openWorkItem(id: string, trigger?: HTMLElement, title?: string, host = this.chat?.remoteHost || '', ownerOnly = false, goalRevision?: number) {
    const event = new CustomEvent('work-open', {bubbles:true, composed:true, cancelable:true, detail:{id, host, source:this, trigger, ownerOnly, goalRevision}});
    if (this.dispatchEvent(event) && !ownerOnly) void this.navigateWork(id, host, undefined, title, trigger, goalRevision);
  }
  private workHref(id: string, goalRevision?: number, workHost=this.chat?.remoteHost || ''): string {
    const hash = new URLSearchParams({chat:this.sessionId, work:id});
    if (goalRevision) hash.set('workGoalRevision', String(goalRevision));
    if (this.chat?.remoteHost) hash.set('host', this.chat.remoteHost);
    if (workHost!==(this.chat?.remoteHost || '')) hash.set('workHost',workHost);
    return `#${hash}`;
  }
  private workNotice(text: string, id: string) {
    const record = this.workReferences.find(item => item.id === id);
    const digest = this.workEntry(id)?.work;
    const reference = record?.reference || digest?.reference || 'Open work';
    const title = record?.title || digest?.title || text.split(': ').slice(1).join(': ') || 'Work item';
    const content = text.replace(new RegExp(`(?:Work\\s+)?${id}`, 'gi'), '').replace(/\s{2,}/g, ' ').trim();
    return html`${content} <a class="work-notice-link" href=${this.workHref(id)} aria-label=${`Open ${reference} in Work pane: ${title}`}
      @click=${(event:MouseEvent) => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); this.openWorkItem(id, event.currentTarget as HTMLElement, title); }}>${reference}</a>`;
  }
  private laneCard(block: Block) {
    const name = sdkChats.chats.find(chat => chat.id === block.id)?.title || block.name || 'Linked lane';
    const state = block.laneState === 'failed' ? 'Failed' : block.laneState === 'uncertain' ? 'Uncertain' : block.laneState === 'stopped' ? 'Stopped' : block.laneState === 'starting' ? 'Starting' : block.laneState === 'ready' ? 'Ready' : 'Working';
    const tone: StatusTone = block.laneState === 'ready' ? 'success' : ['failed','uncertain','stopped'].includes(block.laneState || '') ? 'danger' : ['starting','working'].includes(block.laneState || '') ? 'info' : 'neutral';
    const harness = block.harness ? sdkHarnessLabel(block.harness as SDKHarnessName) || block.harness : 'Linked chat';
    const expanded = this.laneReportsExpanded.has(block.key);
    const detailId = `lane-report-${block.key}`;
    const preview = block.text.split('\n').find(line => line.trim())?.trim()
      .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/^#{1,6}\s*|^(?:[-*+]|\d+\.)\s+/g, '')
      .replace(/[*_`]/g, '') || 'Lane update';
    return html`<article class="lane-report-table ${expanded ? 'expanded' : ''}" aria-label=${`Report from lane ${name}`}><div class="lane-report-row"><chiso-ui-button class="lane-report-toggle" variant="quiet" full-width expandable .expanded=${expanded} .controls=${detailId} accessible-label=${`${expanded ? 'Collapse' : 'Expand'} report from ${name}, ${state}`} @click=${() => { if (expanded) this.laneReportsExpanded.delete(block.key); else this.laneReportsExpanded.add(block.key); this.requestUpdate(); }}><span class="lane-report-chevron" aria-hidden="true">${icon(ChevronRight,{size:14})}</span><span class="lane-report-primary" title=${name}><span class="lane-report-title">${name}</span><span class="lane-report-meta"><span class="lane-report-harness">${harness}</span><chiso-ui-status-badge appearance="plain" tone=${tone} dot>${state}</chiso-ui-status-badge></span></span></chiso-ui-button><div class="lane-report-preview" title=${preview}>${preview}</div><div class="lane-report-open-cell">${block.id ? renderChatReference({sessionId:block.id, host:this.chat?.remoteHost || ''}, name, { variant:'icon', label:title => `Open lane chat: ${title}` }) : nothing}</div></div>${expanded ? html`<div class="lane-report-detail" id=${detailId}>${this.markdown(block, block.key)}</div>` : nothing}</article>`;
  }
  private chatMessageTarget(block: Block): ChatReferenceTarget | undefined {
    const sessionId = block.id;
    if (!sessionId) return;
    const host = this.chat?.remoteHost || '';
    if (block.source !== 'remote-chat') return {sessionId, host};
    const bound = this.chatReferenceBindings.get(block.key)?.get(sessionId);
    if (bound) return {sessionId, host:bound.host};
    if (!sdkChats.remoteInventoryReady) return;
    const matches = sdkChats.chats.filter(chat => chat.id === sessionId);
    if (matches.length !== 1) return;
    const sender = matches[0];
    const senderHost = sender.remoteHost || '';
    if (senderHost === host || sender.archived) return;
    const bindings = this.chatReferenceBindings.get(block.key) ?? new Map();
    bindings.set(sessionId, {id:sessionId, host:senderHost});
    this.chatReferenceBindings.set(block.key, bindings);
    return {sessionId, host:senderHost};
  }

  private chatMessageCard(block: Block) {
    const relation = block.relation || 'chat-to-chat';
    const name = block.name || (relation === 'external-tool' ? 'External tool' : 'Chat');
    if (relation === 'chat-to-chat') {
      const isVoice = block.source === 'voice';
      const target = this.chatMessageTarget(block);
      return html`<article class="linked-chat-message" aria-label=${`Message from ${name}`}>
        <div class="text linked-chat-body">
          <div class="linked-chat-sender">${isVoice
            ? html`<chiso-ui-button variant="quiet" size="small" @click=${this.showVoice}>Open Voice</chiso-ui-button>`
            : target ? renderChatReference(target, name)
            : html`<span class="md-chat-link">${icon(MessageSquare,{size:14})}<span>${name}</span></span>`}</div>
          ${this.markdown(block, block.key, true)}
        </div>
      </article>`;
    }
    const label = relation === 'operator-to-lane' ? 'Operator → Lane' : relation === 'lane-to-lane' ? 'Lane → Lane'
      : relation === 'lane-to-operator' ? 'Lane → Operator' : relation === 'external-tool' ? 'External tool' : '';
    const expanded = this.laneReportsExpanded.has(block.key);
    const detailId = `chat-message-${block.key}`;
    const preview = block.text.split('\n').find(line => line.trim())?.trim().replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/^#{1,6}\s*|^(?:[-*+]|\d+\.)\s+/g, '').replace(/[*_`]/g, '') || 'Message';
    const sourceIcon = relation === 'operator-to-lane' ? icon(Network,{size:15}) : relation === 'external-tool' ? icon(Wrench,{size:15}) : laneIcon(15);
    return html`<article class="lane-report-table chat-message-card ${relation} ${expanded ? 'expanded' : ''}" aria-label=${`Message from ${name}`}>
      <div class="lane-report-row"><chiso-ui-button class="lane-report-toggle" variant="quiet" full-width expandable .expanded=${expanded} .controls=${detailId} accessible-label=${`${expanded ? 'Collapse' : 'Expand'} message from ${name}`}
        @click=${() => { if (expanded) this.laneReportsExpanded.delete(block.key); else this.laneReportsExpanded.add(block.key); this.requestUpdate(); }}>
        <span class="lane-report-chevron" aria-hidden="true">${icon(ChevronRight,{size:14})}</span><span class="chat-message-mark" aria-hidden="true">${sourceIcon}</span>
        <span class="lane-report-primary" title=${name}><span class="lane-report-title">${name}</span>${label ? html`<span class="lane-report-meta"><span class="lane-report-harness">${label}</span></span>` : nothing}</span>
      </chiso-ui-button><div class="lane-report-preview" title=${preview}>${preview}</div><div class="lane-report-open-cell">${block.id ? renderChatReference({sessionId:block.id, host:this.chat?.remoteHost || ''}, name, { variant:'icon', label:title => `Open source chat: ${title}` }) : nothing}</div></div>
      ${expanded ? html`<div class="lane-report-detail input-message-detail" id=${detailId}>${this.markdown(block, block.key, true)}</div>` : nothing}</article>`;
  }
  private utilityContent() {
    const goal = this.activityGoal();
    const transitions: {at:string; label:string}[] = [];
    for (const {at, event} of this.goalDocument?.observations ?? []) {
      const label = goalStateLabels[event.goalState || ''];
      if (label && transitions.at(-1)?.label !== label) transitions.push({at,label});
    }
    return html`<chiso-sdk-utility .sessionId=${this.sessionId} .projectId=${this.chat?.workspaceId || ''} .voiceEntries=${this.voiceEntries} .voiceState=${this.voiceState} .voiceStartedAt=${this.voiceStartedAt} .voiceAvailable=${this.voiceAvailable} .voiceCanStart=${!this.voiceStartPending && !this.settingsPending && !this.dictationActive && !this.chat?.branchPending && (!sdkVoiceCall.active || sdkVoiceCall.active.chatId === this.sessionId)} .voiceError=${this.voiceError} @voice-toggle=${() => void this.toggleVoice()} .remoteHost=${this.chat?.remoteHost || ''} .projectPath=${this.chat?.projectPath || ''} @work-reference-open=${(event: CustomEvent<{id:string; host:string; trigger:HTMLElement; ownerOnly?:boolean}>) => {
      event.preventDefault();
      this.openWorkItem(event.detail.id, event.detail.trigger, undefined, event.detail.host, event.detail.ownerOnly);
    }} .goalText=${this.currentGoalText()} .goalLabel=${goal?.label || (this.goalDocument?.state === 'cleared' ? 'Goal cleared' : 'No goal set')} .goalSummary=${goal?.summary || ''} .goalHistory=${this.goalDocument?.revisions ?? []} .goalTransitions=${transitions.slice(-12).reverse()} .goalResumeReceipt=${(() => { const receipt = this.latestGoalControl(); return receipt?.humanIntent && receipt.revision === this.goalDocument?.requestedRevision ? {source:receipt.humanIntent.source,status:receipt.status} : undefined; })()} .goalState=${this.goalDocument?.state || ''} .goalHumanPaused=${!!this.goalDocument?.humanPaused} .goalControlPending=${this.commandPending || !!this.goalDocument?.receipts.some(receipt => receipt.status === 'dispatching')} .goalClearSupported=${this.chat?.harness !== 'copilot'} .goalRefinePending=${this.goalifyPending} .goalRefineDisabled=${this.busy} .goalFeedback=${this.goalifyError || this.goalNotice || (this.commandFailed ? this.commandNotice : '')} .goalFeedbackError=${!!this.goalifyError || !!this.goalNotice || this.commandFailed} .focused=${this.previewFocused} .touched=${this.touchedFiles()} @goal-refine=${() => void this.refineGoal(this.currentGoalText())} @goal-edit=${(event:CustomEvent<{condition:string}>) => void this.executeChatCommand({name:'goal',action:'set',condition:event.detail.condition})} @goal-control=${(event:CustomEvent<{action:'pause'|'resume'|'clear'}>) => void this.executeChatCommand({name:'goal',action:event.detail.action})} @sdk-file-reference=${this.stageFileReference} @sdk-page-prompt=${this.stagePagePrompt} @sdk-file-focus=${() => this.setPaneMode(this.previewFocused ? 'split' : 'preview')} @close=${() => this.setPaneMode('chat')}></chiso-sdk-utility>`;
  }
  override render() {
    if(this.missingChat) return html`<chiso-ui-screen-header .context=${this.sideMode ? 'modal' : 'screen'} heading="Chat unavailable" ?below-window-chrome=${this.standalone} show-on-phone></chiso-ui-screen-header><div class="body" role="status"><p>This chat is no longer available. It may have been permanently deleted.</p><p>Linked Work and its history are retained separately.</p><chiso-ui-button @click=${()=>{location.hash='';location.reload();}}>Return to chats</chiso-ui-button></div>`;
    const agents = this.agents();
    const slashSuggestions = this.selectedAgent ? [] : this.slashSuggestions();
    const sideStart = this.sideMode && !!this.sideParentId && !this.sessionId;
    const composerHarness = this.chat?.harness || this.sideSelection?.harness;
    const composerAgent = composerHarness === 'amplifier' || composerHarness === 'amplifier-unified'
      ? sdkHarnessLabel(composerHarness) : composerHarness || 'agent';
    const workspaceName = sdkChats.projects.find(project => project.id === this.chat?.workspaceId)?.name || 'Ungrouped';
    return html`
    ${popupPresence(this.continuationOpen && this.chat ? html`<chiso-chat-continuation .chat=${this.chat}
      .blocked=${this.busy || this.settingsPending || this.pendingInputs.size > 0 || this.submittingSessions.has(this.activeSession) || !!this.chat.goal}
      @continuation-dismissed=${() => this.closeContinuation()} @harness-continued=${this.finishContinuation}></chiso-chat-continuation>` : nothing)}
    ${popupPresence(this.workPlanPopup())}
    ${popupPresence(this.renameChatOpen ? html`<chiso-ui-dialog size="compact" presentation="adaptive" label="Rename chat" open @dismiss=${() => { this.renameChatOpen = false; }}><div class="chat-action-dialog"><h2>Rename chat</h2><chiso-ui-text-field class="chat-rename-field" label="Chat name" .value=${this.renameChatDraft} @input=${(event: Event) => { this.renameChatDraft = (event.target as ChisoUITextField).value; }} @keydown=${(event: KeyboardEvent) => { if (event.key === 'Enter') void this.saveChatName(); }}></chiso-ui-text-field><div class="chat-action-dialog-actions"><chiso-ui-button variant="quiet" @click=${() => { this.renameChatOpen = false; }}>Cancel</chiso-ui-button><chiso-ui-button variant="primary" ?disabled=${!this.renameChatDraft.trim()} @click=${() => void this.saveChatName()}>Save</chiso-ui-button></div></div></chiso-ui-dialog>` : nothing)}
    <div class="layout ${this.previewFocused ? 'preview-focused' : ''} ${this.utilityOverlay ? 'utility-overlay' : ''}" @dragenter=${this.onDragEnter} @dragover=${this.onDragOver} @dragleave=${this.onDragLeave} @drop=${this.onDrop}>
    <chiso-ui-screen-header .context=${this.sideMode ? 'modal' : 'screen'} ?below-window-chrome=${this.standalone} class="chat-screen-header ${this.utilityOverlay ? 'utility-overlay-header' : ''} ${this.drawerOpen && !this.previewFocused ? 'with-utility' : ''}" .section=${workspaceName} .heading=${this.scheduledJob?.name || this.chat?.title || 'Chat'} .label=${this.chat?.title || 'Chat'} with-section-icon with-actions ?inert=${this.compact && this.drawerOpen} ?with-leading=${this.compact && !this.standalone} show-on-phone>
      ${this.compact && !this.standalone ? html`<chiso-ui-button slot="leading" class="mobile-nav" icon-only size="large" variant="quiet" accessible-label="Open navigation" tooltip="Navigation" @click=${() => this.dispatchEvent(new CustomEvent('drawer-toggle',{bubbles:true,composed:true}))}>${icon(Menu,{size:20})}</chiso-ui-button>` : nothing}
      <span slot="section-icon">${icon(Folder,{size:14})}</span>
      ${this.selectedAgent ? this.agentBreadcrumbs(agents) : html`<div slot="heading" class="chat-title"><h1 title=${this.scheduledJob?.name || this.chat?.title || 'Chat'}>${this.scheduledJob?.name || this.chat?.title || 'Chat'}</h1></div>`}
      <div slot="actions" class="topbar-actions">
      ${this.compact && !this.standalone ? html`<chiso-ui-button icon-only size="large" variant="quiet" accessible-label="Search and launch" tooltip="Search" @click=${() => this.dispatchEvent(new CustomEvent('palette-open',{detail:{scope:'all'},bubbles:true,composed:true}))}>${icon(Search,{size:19})}</chiso-ui-button>` : nothing}
      ${this.standalone ? html`<chiso-ui-button icon-only size=${this.compact ? 'large' : 'small'} variant="quiet" accessible-label="Open in main app" tooltip="Open in main app" @click=${this.openMainApp}>${icon(ExternalLink,{size:17})}</chiso-ui-button>` : nothing}
      ${this.chat && !this.standalone ? html`<div class="chat-actions-wrap"><chiso-ui-button class="chat-menu-trigger" icon-only size=${this.compact ? "large" : "small"} variant="quiet" accessible-label="Chat options" tooltip="Chat options" haspopup="menu" .expanded=${this.chatMenuOpen} @click=${() => { this.chatMenuOpen = !this.chatMenuOpen; this.movingChat = false; }}>${icon(Ellipsis,{size:20})}</chiso-ui-button>${popupPresence(this.chatActionsMenu())}</div>` : nothing}
      </div>
      <chiso-shell-actions slot="shell-actions" .context=${this.sideMode ? 'modal' : 'screen'} .sessionId=${this.sessionId}
        .library=${!!this.chat && !this.chat.remoteHost} .utility=${true} .utilityOpen=${this.drawerOpen} .compact=${this.compact}
        @utility-toggle=${() => this.toggleUtilityPane()}></chiso-shell-actions>
    </chiso-ui-screen-header>
    <div class="chat" ?inert=${(this.compact || this.utilityOverlay) && this.drawerOpen}>
      <div tabindex="-1" class="body scroll-edge-fade ${sideStart ? 'side-empty' : ''}" @scroll=${this.onBodyScroll} @wheel=${() => { this.historyUserInteracted = true; }} @touchstart=${() => { this.historyUserInteracted = true; }} @pointerdown=${() => { this.historyUserInteracted = true; }}>
      ${sideStart ? html`<div><h2>Side chat</h2><p>Ask or work here while the main chat continues.</p></div>` : this.selectedAgent ? this.agentWork(agents.find(agent => agent.id === this.selectedAgent)) : this.blocks.length ? this.transcript(agents) : this.goalDocument?.revisions.length || this.commandNotice || this.goalNotice || this.error ? nothing : html`<chiso-ui-feedback class="block" kind="loading" density="compact">Loading recent messages…</chiso-ui-feedback>`}
    </div>${this.showScrollBottom ? html`<div class="scroll-bottom-row"><chiso-ui-button class="scroll-bottom" variant="secondary" size="small" accessible-label="Scroll to bottom" @click=${() => void this.scrollToBottom()}>↓ Scroll to bottom</chiso-ui-button></div>` : nothing}<div class="composer-wrap">
      ${this.chat?.archived ? html`<chiso-ui-feedback kind="info" density="compact">${this.chat.archiveCancellation === 'unconfirmed' ? 'Chat archived. Harness cancellation is unconfirmed.' : 'Chat archived.'}</chiso-ui-feedback>` : html`

      ${this.activity()}
      ${slashSuggestions.length ? html`<chiso-ui-listbox class="slash-menu" id="chat-slash-menu" label="Chat commands" presentation="suggestions" .reference=${this.composerEl}>${slashSuggestions.map((suggestion,index) => html`<chiso-ui-listbox-option id=${`chat-slash-option-${index}`} .label=${suggestion.label} .description=${suggestion.description} layout="inline" ?selected=${index === this.slashSelection} ?active=${index === this.slashSelection} @mousedown=${(event:MouseEvent) => event.preventDefault()} @click=${() => this.selectSlashSuggestion(suggestion.insert)}></chiso-ui-listbox-option>`)}</chiso-ui-listbox>` : nothing}
      <div class="composer" @paste=${this.onPaste}>
      ${this.selectedAgent ? html`
      <div class="composer-row"><div class="textarea-sizing ${nativeTextareaSizing ? 'native-textarea-sizing' : 'legacy-textarea-sizing'}"><textarea aria-label="Steer delegated agent through root" placeholder="Ask the root to steer this agent…" .value=${live(this.pendingAgentDraft ?? this.agentDraft)} @input=${this.onAgentDraftInput} @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void this.steerAgent(); } }}></textarea><div class="textarea-mirror" aria-hidden="true"></div></div></div><div class="composer-controls">${this.dictationButton()}${this.sendAgentButton()}</div>` : html`
      ${this.attachments.length ? html`<div class="attachments" role="list" aria-label="Attached files">${this.attachments.map(a => html`<chiso-ui-attachment role="listitem" file-name=${a.file.name} preview-url=${a.preview ?? ''} state=${a.error ? 'error' : a.uploading ? 'uploading' : 'ready'} ?hide-status=${!!a.error} @attachment-remove=${() => this.removeAttachment(a.localId)}></chiso-ui-attachment>`)}</div>` : nothing}
      <div class="composer-row"><div class="textarea-sizing ${nativeTextareaSizing ? 'native-textarea-sizing' : 'legacy-textarea-sizing'}"><textarea aria-label=${this.busy ? 'Steer running turn' : 'Message'} aria-autocomplete="list" aria-haspopup="listbox" aria-expanded=${slashSuggestions.length > 0} aria-controls=${slashSuggestions.length ? 'chat-slash-menu' : nothing} aria-activedescendant=${slashSuggestions.length ? `chat-slash-option-${this.slashSelection}` : nothing} placeholder=${this.busy ? 'Steer this turn…' : `Message ${composerAgent}…`} .value=${live(this.pendingDraft ?? this.draft)} @input=${this.onDraftInput} @keydown=${this.onMessageKeyDown}></textarea><div class="textarea-mirror" aria-hidden="true"></div></div></div>
      <div class="composer-controls">${sideStart ? html`<chiso-side-chat-start-settings .parentId=${this.sideParentId} .remoteHost=${this.sideRemoteHost} .tabId=${this.sideTabId} @side-start-selection=${(event:CustomEvent<SideChatSelection | null>) => { this.sideSelection = event.detail || undefined; this.requestUpdate(); void this.flushQueuedSend(); }} @side-settings-intent=${() => this.cancelQueuedSend('Settings changed. Review your draft and send again.')}></chiso-side-chat-start-settings>` : html`${this.attachmentPicker()}${this.sideMode ? html`<span class="side-agent-name">${sdkHarnessLabel(this.chat?.harness || 'codex')}</span>` : nothing}${keyed(this.chat?.harness, html`<chiso-sdk-chat-settings .deferLoad=${this.deferSettings} .sessionId=${this.sessionId} .remoteHost=${this.sideMode ? this.sideRemoteHost : this.chat?.remoteHost || ''} .harness=${this.chat?.harness || ''} .turnBusy=${this.busy} @settings-changed=${(event: CustomEvent<{model:string; models:{id:string; vision?:boolean}[]}>) => {
        this.amplifierVision = this.chat?.harness === 'amplifier-unified'
          ? event.detail.models?.find(model => model.id === event.detail.model)?.vision : undefined;
      }} @settings-intent=${() => this.cancelQueuedSend('Settings changed. Review your draft and send again.')} @settings-readiness=${() => { this.requestUpdate(); void this.flushQueuedSend(); }} @settings-pending=${(e: CustomEvent<boolean>) => { this.settingsPending = e.detail; }}></chiso-sdk-chat-settings>`)}`}${this.dictationButton()}${this.sendVoiceButton()}</div>`}

      </div>`}

    </div></div>
      ${this.drawerOpen || this.drawerMounted ? keyed(this.sessionId, this.mobileWorkDetail
        ? html`<dialog class="drawer work-detail-dialog" aria-label=${`Work detail: ${this.openWorkTitle}`} aria-modal="true" @cancel=${(event:Event) => { event.preventDefault(); this.setPaneMode('chat'); }}><chiso-ui-button class="work-detail-return" variant="quiet" size="large" align="start" full-width @click=${() => this.setPaneMode('chat')}>← Back to chat</chiso-ui-button>${this.utilityContent()}</dialog>`
        : html`<aside class="drawer utility-motion" ?data-restoring=${this.restoringView} ?data-open=${this.drawerOpen} ?inert=${!this.drawerOpen} aria-hidden=${!this.drawerOpen} aria-label="Right drawer" style=${`--utility-width:${this.drawerWidth}px`}><chiso-ui-pane-divider class="drawer-resizer" role="separator" aria-label="Resize right drawer" aria-orientation="vertical" tabindex="0" @pointerdown=${this.startDrawerResize} @pointermove=${this.moveDrawerResize} @pointerup=${this.endDrawerResize} @lostpointercapture=${this.endDrawerResize} @keydown=${(e: KeyboardEvent) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { const {min,max}=this.widthLimits(); this.drawerWidth=Math.round(Math.max(min,Math.min(max,this.drawerWidth+(e.key === 'ArrowLeft' ? 20 : -20)))); try { localStorage.setItem(this.drawerKey(),String(this.drawerWidth)); } catch { /* private browsing */ } e.preventDefault(); } }}></chiso-ui-pane-divider>${this.utilityContent()}</aside>`) : nothing}
    </div>${this.dropActive ? html`<div class="drop-overlay" role="status">Drop files to attach</div>` : nothing}`;
  }
}

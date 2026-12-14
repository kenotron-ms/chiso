import './work-watch.js';
import type { ExecutionConnection } from '../lib/execution-connections.js';
import { visuallyHidden } from '../ui/visually-hidden.js';
import { planCompletion, renderWorkPlan, workPlanStyles, type WorkStep } from './work-plan.js';
import { isConnectionRecoveryError } from '../lib/app-notifications.js';
import { NotificationErrors } from '../lib/notification-errors.js';
import { notificationFetch as fetch, isManagedRequestError } from '../lib/app-notifications.js';
import { notifyWorkInbox, type InboxEntry, type InboxSource } from '../lib/work-inbox';
import { popupPresence } from '../lib/popup-presence.js';
import { openChatReference, readChatReference, renderChatReference } from '../lib/chat-reference.js';
import { LitElement, css, html, nothing, noChange, svg, type PropertyValues } from 'lit';
import { live } from 'lit/directives/live.js';
import { customElement, property, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';
import { chatHost, remoteChatPath } from '../lib/remote-chat-routes.js';
import { sdkChats } from '../lib/sdk-chats.js';
import { parseMarkdown } from '../lib/markdown-stream.js';
import { renderSegments } from '../lib/markdown-view.js';
import '../ui/button.js';
import '../ui/menu.js';
import '../ui/range-field.js';
import '../ui/select.js';
import '../ui/text-area.js';
import '../ui/text-field.js';
import './work-goal-review.js';
import type { ChisoUIRangeField } from '../ui/range-field.js';
import type { ChisoUISelect } from '../ui/select.js';
import type { ChisoUITextArea } from '../ui/text-area.js';
import type { ChisoUITextField } from '../ui/text-field.js';


type WorkExecution = {connectionId?:string;target:'native'|'resolve'|'docker';service?:string;projectId?:string;allowed?:string[]};
type ResolveProject = {project_id:string;name:string;archived?:boolean};
type ResolveOperation = {id:string;state:string;error?:string;result?:{capability:string;outcome:string;data:Record<string,unknown>;issues?:{id?:string;code?:string;message?:string;question?:unknown}[]}};
type ResolveRun = {operationId:string;stateDirectory:string;phase:string;reference?:{instance_id?:string;project_id?:string};snapshot?:string;lifecycle?:string;reportedOutcome?:string;receivedPath?:string;verification?:string;tool?:{source:{repository:string;revision:string};model?:{provider?:string;model?:string};calls?:{id:string;capability:string}[]}};
type WorkActor = { kind: 'chat' | 'remote-chat' | 'human' | 'external-tool'; sessionId?: string };
type WorkDispatch = { clientRef: string; sessionId: string; state: string; detail?: string; selectionReason?: string; choiceSource?: string; goalMode?: 'native' | 'muxterm-work'; contextWorkId?: string; fallback?: string; configuration?: { harness: string; provider: string; bundle?: string; model?: string; effort?: string } };
type WorkCompletion = {reason: string; resolutions?: {id: string; status: string; reason: string}[]; reviewedUnreadComments?: boolean};
type WorkUpdate = { completion?: WorkCompletion; id: string; at: string; actor?: WorkActor; sessionId?: string; linkedSessionId?: string; summary?: string; text: string; harness?: string; comment?: boolean; commentPriority?: 'normal' | 'high'; commentSource?: string; commentReadThrough?: string; commentNoticeState?: string; title?: string; brief?: string; acceptanceCriteria?: string; goalCondition?: string; goalApproved?: boolean; status?: string; readiness?: string; progress?: string; nextAction?: string; outcome?: string; evidence?: string[]; ownerSessionId?: string; blockedReason?: string; needsHuman?: boolean; planBefore?: WorkStep[]; planAfter?: WorkStep[]; planReason?: string; stepUpdates?: {id:string;status:WorkStep['status']}[] };
type WorkChatGoal = { requestedRevision:number; appliedRevision:number; controlVersion:number; state:string; humanPaused:boolean; receipts:{id:string; action:string; status:string; detail?:string}[] };
type GitHubWorkSource = {id:number; owner:string; repo:string; number:number};
type WorkItem = { dockerRun?:{phase:string;cleaned:boolean;receivedPath?:string;reportedOutcome?:string;retainedOwner?:string;cleanupAction?:string}; executionSource?:string; execution?:WorkExecution; resolveRun?:ResolveRun; purgedSessionIds?: string[]; githubSource?: GitHubWorkSource; githubResultUrl?: string; id: string; reference?: string; title: string; brief: string; harness?: string; source?: string; status: string; readiness?: string; heldByHuman?: boolean; needsHuman?: boolean; progress?: string; nextAction?: string; outcome?: string; createdBy: WorkActor; ownerSessionId: string; reviewerSessionId?: string; acceptanceCriteria?: string; goalCondition?: string; goalRevision?: number; goalFiledRevision?: number; goalReplacement?: { clientRef:string; condition:string; workRevision:number; controlVersion:number }; goalObservation?: { eventId:string; state:string; summary?:string; at:string }; goalApprovedRevision?: number; blockedReason?: string; completionGate?: string; plan?: WorkStep[]; planRevision?: number; planProtocol?: string; dependsOn: string[]; waitingOn: string[]; graphId?: string; graphIntegrationId?: string; graphLinks?: string[]; labels: string[]; dispatch?: WorkDispatch; commentReadBy?: Record<string,string>; commentNotice?: {ownerSessionId:string; anchorId:string; state:string}; commentBoundary?: {ownerSessionId:string; anchorId:string; state:string}; revision: number; sessionIds: string[]; projectIds: string[]; updatedAt: string; createdAt: string; updates?: WorkUpdate[] };
type WorkControl = { execution?:WorkExecution; resolveExecution?:WorkExecution; projectId: string; paused: boolean; parallelism: number; version: number; active: number };
const detailTabs = [
  { id: 'overview', label: 'Overview' },
  { id: 'plan', label: 'Plan' },
  { id: 'execution', label: 'Execution' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'activity', label: 'Activity' },
] as const;
type DetailTab = typeof detailTabs[number]['id'];
const workHarnesses = ['codex', 'claude', 'copilot', 'amplifier-unified', 'opencode', 'antigravity'];

function activityPreview(value: string): string {
  const plain = value.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(^|\n)\s*(?:#{1,6}\s+|[-*]\s+)/g, '$1')
    .replace(/[`*_~]/g, '').replace(/\s+/g, ' ').trim();
  const end = plain.search(/[.!?](?=\s|$)/);
  const sentence = end >= 0 && end < 160 ? plain.slice(0, end + 1) : plain;
  const characters = [...sentence];
  if (characters.length <= 160) return sentence;
  return characters.slice(0, 157).join('').replace(/\s+\S*$/, '').trimEnd() + '…';
}

const icon = (name: 'work' | 'folder' | 'play' | 'pause' | 'chevron' | 'back' | 'clock' | 'check' | 'chat' | 'wait' | 'alert' | 'flag' | 'github' | 'refresh' | 'more' | 'edit' | 'remove') => {
  const paths = {
    refresh: svg`<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.5-2L20 8M4 16l2.4 3A7 7 0 0 0 18 17"/>`,
    more: svg`<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>`,
    edit: svg`<path d="m16 3 5 5-12 12H4v-5ZM14 5l5 5"/>`,
    remove: svg`<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>`,
    github: svg`<path fill="currentColor" stroke="none" d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.86c-2.78.6-3.37-1.18-3.37-1.18-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.89 1.53 2.34 1.09 2.91.83.09-.64.35-1.09.64-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.99 1.03-2.69-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.03A9.6 9.6 0 0 1 12 6.82a9.6 9.6 0 0 1 2.5.34c1.91-1.3 2.75-1.03 2.75-1.03.55 1.38.2 2.4.1 2.65.64.7 1.03 1.6 1.03 2.69 0 3.84-2.34 4.69-4.57 4.94.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/>`,
    work: svg`<path d="M13 5h8M13 12h8M13 19h8m-18-2 2 2 4-4"/><rect x="3" y="4" width="6" height="6" rx="1"/>`,
    folder: svg`<path d="M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z"/>`,
    play: svg`<path d="M6 4.5a1 1 0 0 1 1.5-.86l12 7a1.6 1.6 0 0 1 0 2.72l-12 7A1 1 0 0 1 6 19.5z"/>`,
    pause: svg`<rect x="5" y="3" width="5" height="18" rx="1"/><rect x="14" y="3" width="5" height="18" rx="1"/>`,
    chevron: svg`<path d="m6 9 6 6 6-6"/>`,
    back: svg`<path d="m15 18-6-6 6-6"/>`,
    clock: svg`<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>`,
    check: svg`<path d="m4 12 5 5L20 6"/>`,
    chat: svg`<path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8A8.5 8.5 0 0 1 12.5 3a8.5 8.5 0 0 1 8.5 8.5z"/>`,
    wait: svg`<path d="M7 4h10M7 20h10M8 4c0 4 4 4 4 8s-4 4-4 8m8-16c0 4-4 4-4 8s4 4 4 8"/>`,
    alert: svg`<path d="m10.3 3.9-8.1 14a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3l-8.1-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 4h.01"/>`,
    flag: svg`<path d="M5 21V4m0 1c5-3 9 3 14 0v11c-5 3-9-3-14 0"/>`,
  };
  return html`<svg class="icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
};

@customElement('chiso-chat-coordination')
export class ChisoChatCoordination extends LitElement {
  private readonly notificationErrors = new NotificationErrors(this);
  @property() sessionId = '';
  @property() projectId = '';
  @property() remoteHost = '';
  @state() private labelProjectId = '';
  private get workProjectId() { return this.projectId || this.labelProjectId; }
  @state() private work: WorkItem[] = [];
  @state() private sandboxConnections: ExecutionConnection[] = [];
  @state() private detail?: WorkItem;
  @state() private chatGoal?: { path:string; document:WorkChatGoal };
  @state() private unmatchedGoalPath = '';
  @state() private goalSending = false;
  @state() private goalError = '';
  @state() private replacementDraft?: { workId:string; revision:number; controlVersion:number; condition:string; clientRef:string };
  @state() private dependencyReferences: Record<string,WorkItem> = {};
  private loadingDependencies = new Set<string>();
  @state() private control?: WorkControl;
  @state() private pendingControl?: {paused?: boolean; parallelism?: number};
  @state() private workTab: 'local' | 'github' = 'local';
  @state() private filter: 'open' | 'all' | 'finished' = 'open';
  @state() private labelFilter = '';
  @state() private collapsed: Record<string, boolean> = {};
  @state() private error = '';
  @state() private commentDraft = '';
  @state() private commentPriority: 'normal' | 'high' = 'normal';
  @state() private commentSending = false;
  @state() private ackSending = false;
  @state() private harnessSaving = false;
  @state() private executionEditor?: {workId:string;revision:number;value:WorkExecution;clientRef:string};
  @state() private executionSaving = false;
  @state() private dockerBusy = false;
  @state() private itemExecutionControls?: {workId:string;projects:string;controls:WorkControl[];loading:boolean};
  private itemExecutionRequest=0;
  @state() private resolveResponse?: {workId:string;callId:string;operation?:ResolveOperation;error?:string};
  @state() private resolveResponseLoading = false;
  @state() private projectExecutionSaving = false;
  @state() private resolveProjects?: {projectId:string;version:number;projects?:ResolveProject[];loading:boolean;error?:string};
  @state() private selectedTab: DetailTab = 'overview';
  private selectedTabKey = '';
  private commentRef = '';
  private commentRefBody = '';
  private ackRef = '';
  private ackThrough = '';
  private poll?: number;
  private loading = false;
  private refreshKey = 0;
  private detailRequest=0;
  private refreshFailures = 0;
  private nextRefreshAt = 0;
  private readonly resumeWorkReads = () => {this.nextRefreshAt = 0; void this.refresh();};

  static styles = css`
    .visually-hidden { ${visuallyHidden} }
    :host { display:block; container-type:inline-size; height:100%; overflow:auto; box-sizing:border-box; background:var(--ui-surface-base); color:var(--ui-text); font:var(--ui-text-lg)/1.55 var(--ui-font-sans); }
    * { box-sizing:border-box; }

    .wrap { max-width:var(--ui-chat-content-width); margin:0 auto; padding:var(--ui-space-9) var(--ui-space-9) var(--ui-space-13); }
    .detail-wrap { max-width:var(--ui-work-wrap-width); }
    h2,h3,p { margin:0; }
    h2 { font-size:var(--ui-text-3xl); line-height:1.15; letter-spacing:-.035em; }
    h3 { font-size:var(--ui-text-md); line-height:1.35; }
    .top { display:flex; align-items:flex-start; justify-content:space-between; gap:var(--ui-space-7); }
    .project { display:flex; align-items:center; gap:var(--ui-space-4); margin-top:var(--ui-space-4); color:var(--ui-text-muted); font-size:var(--ui-text-md); }
    .icon { flex:none; }
    .top .icon { color:var(--ui-accent); }
    .top > div:first-child { min-width:0; }
    .project-name { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .controls { display:flex; flex:none; align-items:center; border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg); }
    .play { color:var(--ui-accent); }
    .play::part(button) { border:0; }
    .capacity { anchor-name:--work-capacity; display:flex; align-items:center; gap:var(--ui-space-3); min-height:var(--ui-control-md); padding-inline:var(--ui-space-4); border:0; border-inline-start:1px solid var(--ui-border); background:none; color:inherit; font:inherit; font-size:var(--ui-text-sm); cursor:pointer; white-space:nowrap; }
    @media (pointer:coarse) { .capacity { min-height:var(--ui-control-lg); } }
    .capacity:hover { background:var(--ui-surface-hover); }
    .capacity:focus-visible { outline:2px solid var(--ui-focus); outline-offset:-2px; }
    .capacity:has(+ :is(:popover-open, .\\:popover-open)) .icon { transform:rotate(180deg); }
    .parallel { max-height:calc(100dvh - 2 * var(--ui-space-7)); overflow-y:auto; position:fixed; position-anchor:--work-capacity; inset:auto; top:calc(anchor(bottom) + var(--ui-space-2)); right:anchor(right); margin:0; width:min(calc(var(--ui-work-parallel-width) + 3 * var(--ui-control-md)), calc(100vw - 2 * var(--ui-space-7))); padding:var(--ui-space-4); border:1px solid var(--ui-border-strong); border-radius:var(--ui-radius-lg); background:var(--ui-surface-raised); color:var(--ui-text); }
    .parallel p { padding:0 var(--ui-space-5) var(--ui-space-2); color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .work-tabs,.filters { display:flex; align-items:center; gap:var(--ui-space-4); border-bottom:1px solid var(--ui-border); }
    .work-tabs { margin-top:var(--ui-space-6); }
    .work-tabs chiso-ui-button { border-bottom:2px solid transparent; }
    .work-tabs chiso-ui-button:not([selected])::part(button) { color:var(--ui-text-muted); }
    .work-tabs chiso-ui-button[selected] { border-bottom-color:var(--ui-accent); }
    .filters { flex-wrap:wrap; gap:var(--ui-space-2); padding-block:var(--ui-space-3); }
    .filter::part(button) { padding-inline:var(--ui-space-3); }
    .filter::part(button) { color:var(--ui-text-muted); }
    .filter[selected]::part(button) { color:var(--ui-accent); }
    .label-filter { flex:1 1 12rem; min-width:0; margin-left:auto; max-width:100%; }
    .group { margin-top:var(--ui-space-5); }
    .group-head { display:block; width:100%; }
    .group-head::part(button) { display:flex; justify-content:flex-start; gap:var(--ui-space-3); padding-inline:0; font-size:var(--ui-text-lg); font-weight:700; }
    .group-head .count { margin-left:auto; color:var(--ui-text-muted); font-size:var(--ui-text-sm); font-weight:500; }
    .group-head .chevron { color:var(--ui-text-muted); }
    .group-head:not([expanded]) .chevron { transform:rotate(-90deg); }
    .row { display:grid; grid-template-columns:minmax(0,1fr) 4ch var(--ui-control-md); align-items:start; gap:var(--ui-space-2); border-top:1px solid var(--ui-border); padding-block:var(--ui-space-5); }
    .row:hover { background:var(--ui-surface-hover); }
    .row-detail { display:block; grid-column:1; min-width:0; }
    .row-detail::part(button) { display:block; width:100%; padding:0; min-height:0; font-size:inherit; text-align:start; white-space:normal; }
    .row-main { display:grid; grid-template-columns:auto minmax(0,1fr); align-items:baseline; column-gap:var(--ui-space-5); }
    .row-ref { white-space:nowrap; color:var(--ui-accent); font-weight:650; }
    .row-title,.row-preview,.row-meta { overflow-wrap:anywhere; }
    .row-title { font-weight:650; }
    .row-percent { grid-column:2; padding-top:var(--ui-space-2); text-align:right; color:var(--ui-text-muted); font-size:var(--ui-text-sm); font-variant-numeric:tabular-nums; white-space:nowrap; }
    .row-owner { grid-column:3; }
    .row-preview,.row-meta { grid-column:2; display:block; margin-top:var(--ui-space-2); color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .row-preview,.row-meta { font-weight:400; }
    .row-meta { font-size:var(--ui-text-xs); }
    .work-reference { display:inline-flex; flex:none; width:max-content; max-width:100%; align-items:center; white-space:nowrap; border-radius:var(--ui-radius-sm); padding:0 var(--ui-space-2); background:color-mix(in srgb,var(--ui-accent) 10%,transparent); color:var(--ui-accent); font-size:var(--ui-text-sm); font-weight:700; text-decoration:underline; text-underline-offset:2px; }
    .work-dependency-reference { overflow-wrap:anywhere; }
    .work-links { display:grid; gap:var(--ui-space-4); margin:0; padding:0; list-style:none; }
    .work-links li { display:flex; align-items:baseline; flex-wrap:wrap; gap:var(--ui-space-2) var(--ui-space-5); }
    .work-links li span { font-size:85%; }
    .work-reference-host { margin-left:var(--ui-space-3); color:var(--ui-text-muted); font-size:var(--ui-text-sm); overflow-wrap:anywhere; }
    .empty { padding:var(--ui-space-8) 0; color:var(--ui-text-muted); }
    .empty strong { display:block; color:var(--ui-text); }
    .detail-header,.detail-identity { display:flex; align-items:center; flex-wrap:wrap; gap:var(--ui-space-2) var(--ui-space-5); min-width:0; }
    .detail-header { margin-bottom:var(--ui-space-7); }
    .back::part(button) { padding-inline:0; }
    .detail-project { margin:0 0 0 auto; min-width:0; }
    .detail-owner { display:inline-flex; align-items:center; padding:var(--ui-space-3) 0 var(--ui-space-3) var(--ui-space-3); }
    .detail-identity { margin-bottom:var(--ui-space-4); }
    .work-actions-trigger { display:inline-flex; align-items:center; gap:var(--ui-space-2); margin-inline-start:auto; padding-inline:var(--ui-space-3); min-height:var(--ui-control-md); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); font:inherit; font-size:var(--ui-text-sm); color:var(--ui-text); background:none; cursor:pointer; }
    .work-actions-trigger[aria-expanded="true"] .icon { transform:rotate(180deg); }
    .work-actions-trigger:hover { background:var(--ui-surface-hover); }
    .status { display:flex; align-items:center; gap:var(--ui-space-3); color:var(--ui-accent); font-size:var(--ui-text-md); font-weight:700; }
    .status.waiting { color:var(--ui-warning); }
    .status.blocked { color:var(--ui-danger); }
    .status.done { color:var(--ui-success); }
    .detail-view { min-width:0; max-width:var(--ui-work-detail-width); overflow-wrap:anywhere; }
    .detail-view h2 { font-size:var(--ui-text-2xl); line-height:1.25; }
    .detail-tabs { display:flex; overflow-x:auto; gap:var(--ui-space-2); margin-top:var(--ui-space-5); border-bottom:1px solid var(--ui-border); }
    .detail-tab { flex:none; }
    .detail-tab::part(button) { min-height:var(--ui-control-lg); padding-inline:var(--ui-space-4); border:0; border-bottom:2px solid transparent; border-radius:0; color:var(--ui-text-muted); font:600 var(--ui-text-sm)/1.25 var(--ui-font-sans); white-space:nowrap; }
    .detail-tab:first-child::part(button) { padding-inline-start:0; }
    .detail-tab[tab-selected]::part(button) { color:var(--ui-accent); border-bottom-color:var(--ui-accent); }
    .overview > * + * { margin-top:var(--ui-space-6); padding-top:var(--ui-space-6); border-top:1px solid var(--ui-border); }
    .overview > :first-child { margin-top:0; }
    .overview > .section p { color:var(--ui-text); }
    .github-row,.github-actions { display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-4); }
    .github-row h3 { display:flex; align-items:center; flex:none; gap:var(--ui-space-3); margin:0; }
    .github-row a { min-width:0; text-align:end; }
    #work-github-publish::part(button) { color:var(--ui-accent); padding-inline-end:0; }
    .overview:has(.github-panel) #work-github-publish .icon { transform:rotate(180deg); }
    .github-panel { display:grid; gap:var(--ui-space-4); margin-top:var(--ui-space-3); padding:var(--ui-space-5); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); }
    .github-actions { padding-top:var(--ui-space-4); border-top:1px solid var(--ui-border); }
    .detail-panel { min-width:0; padding-top:var(--ui-space-7); }
    .detail-panel > .plan:first-child,.detail-panel > .next:first-child,.detail-panel > .section:first-child { margin-top:0; }
    .detail-panel:focus { outline:none; }
    .detail-panel:focus-visible { outline:var(--ui-space-1) solid var(--ui-accent); outline-offset:var(--ui-space-2); }
    .next { margin-top:var(--ui-space-9); padding:var(--ui-space-7) var(--ui-space-8); border-radius:var(--ui-radius-xl); background:color-mix(in srgb,var(--ui-accent) 9%,var(--ui-surface-raised)); }
    .next h3 { color:var(--ui-accent); }
    .next.blocked { background:color-mix(in srgb,var(--ui-danger) 8%,var(--ui-surface-raised)); }
    .next.blocked h3 { color:var(--ui-danger); }
    .next p { margin-top:var(--ui-space-4); font-size:var(--ui-text-lg); white-space:pre-wrap; overflow-wrap:anywhere; }
    ${workPlanStyles}
    .plan-protocol { margin-top:var(--ui-space-5); color:var(--ui-text-muted); font-size:var(--ui-text-sm); white-space:pre-wrap; }
    chiso-work-goal-review { display:block; min-width:0; }
    .project-execution { border-top:1px solid var(--ui-border); margin-top:var(--ui-space-5); padding-top:var(--ui-space-5); }
    .project-execution h3 { margin-block:0 var(--ui-space-4); }
    .execution chiso-ui-text-field, .execution chiso-ui-select { margin-bottom:var(--ui-space-5); }
    .section { margin-top:var(--ui-space-9); }
    .github-sync form { display:grid; grid-template-columns:minmax(0,1fr); justify-items:start; gap:var(--ui-space-3); margin-bottom:var(--ui-space-4); }
    .inbox-heading { display:flex; align-items:start; justify-content:space-between; flex-wrap:wrap; gap:var(--ui-space-4); }
    .inbox-heading h3 { margin:0; overflow-wrap:anywhere; }
    .inbox-heading p { margin:var(--ui-space-2) 0; }
    .github-sync { margin-top:var(--ui-space-6); }
    .inbox-count { margin-inline-start:var(--ui-space-3); color:var(--ui-text-muted); font-size:var(--ui-text-md); font-weight:400; }
    .inbox-actions { display:flex; flex-wrap:wrap; gap:var(--ui-space-2); align-items:center; }
    .inbox-source { border-top:1px solid var(--ui-border); margin-top:var(--ui-space-7); padding-top:var(--ui-space-6); }
    .inbox-source:first-of-type { border-top:0; margin-top:0; padding-top:var(--ui-space-5); }
    .inbox-source .inbox-heading { flex-wrap:nowrap; gap:var(--ui-space-3); }
    .inbox-source .inbox-heading > div:first-child { min-width:0; }
    .inbox-source h3 { font-size:var(--ui-text-lg); margin:0; }
    .inbox-source .inbox-actions { flex:none; flex-wrap:nowrap; }
    .inbox-source .inbox-context { margin:var(--ui-space-2) 0 0; font-size:var(--ui-text-sm); }
    .inbox-sync { margin-block:var(--ui-space-2) var(--ui-space-4); color:var(--ui-text-muted); font-size:var(--ui-text-sm); line-height:1.6; }
    .inbox-sync summary { width:fit-content; max-width:100%; cursor:pointer; }
    .inbox-sync dl { display:grid; grid-template-columns:auto minmax(0,1fr); gap:var(--ui-space-2) var(--ui-space-5); margin:var(--ui-space-4) 0; }
    .inbox-sync dd { margin:0; overflow-wrap:anywhere; }
    .inbox-sync p { margin:var(--ui-space-3) 0; }
    .inbox-empty { padding-block:var(--ui-space-7); color:var(--ui-text-muted); }
    .inbox-items { list-style:none; padding:0; margin:0; }
    .inbox-items li { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:var(--ui-space-4); padding-block:var(--ui-space-5); border-top:1px solid var(--ui-border); }
    .inbox-issue { flex:1 1 240px; min-width:0; display:grid; gap:var(--ui-space-2); overflow-wrap:anywhere; }
    .inbox-issue small { color:var(--ui-text-muted); }
    .inbox-work-link { justify-self:start; }
    .github-sync .inbox-editor { margin-top:var(--ui-space-6); padding:var(--ui-space-6); border:1px solid var(--ui-border); }
    .inbox-editor chiso-ui-text-field { width:100%; }
    .inbox-editor p { max-width:65ch; }
    .github-sync chiso-ui-button { max-width:100%; }
    .github-sync chiso-ui-button::part(button) { white-space:normal; overflow-wrap:anywhere; text-align:start; }
    .section h3 { margin-bottom:var(--ui-space-4); }
    .section p { color:var(--ui-text-muted); white-space:pre-wrap; overflow-wrap:anywhere; }
    .session-roles { display:grid; grid-template-columns:max-content minmax(0,1fr); gap:var(--ui-space-3) var(--ui-space-5); margin:0; }
    .session-roles dt { font-weight:650; line-height:max(1.5em,var(--ui-space-8)); }
    .execution .session-roles dd { overflow-wrap:anywhere; display:block; }
    .resolve-response { margin-block:var(--ui-space-5); }
    .resolve-response pre { white-space:pre-wrap; overflow-wrap:anywhere; font-size:var(--ui-text-sm); }
    .session-roles dd { display:flex; flex-wrap:wrap; align-items:baseline; gap:var(--ui-space-3); min-width:0; margin:0; color:var(--ui-text-muted); line-height:max(1.5em,var(--ui-space-8)); }
    .facts { display:flex; flex-wrap:wrap; gap:var(--ui-space-5) var(--ui-space-7); margin-top:var(--ui-space-9); color:var(--ui-text-muted); font-size:var(--ui-text-md); }
    .facts span { display:inline-flex; align-items:center; gap:var(--ui-space-2); }
    .facts .icon { width:var(--ui-icon-sm); height:var(--ui-icon-sm); }
    a { color:var(--ui-accent); text-decoration:underline; text-underline-offset:var(--ui-space-2); }
    a[href^='#chat='],.work-dependency-reference { -webkit-user-select:none; user-select:none; }
    .tags { display:flex; flex-wrap:wrap; gap:var(--ui-space-4); margin-block:var(--ui-space-6); }
    .tag { flex:none; max-width:100%; }
    .tag::part(button) { background:var(--ui-surface-raised); white-space:nowrap; max-width:100%; }
    .label-filter-active { outline:1px solid var(--ui-accent); border-radius:var(--ui-radius-md); }

    .timeline { position:relative; list-style:none; margin:var(--ui-space-6) 0 0; padding:0; }
    .timeline:before { content:''; position:absolute; left:var(--ui-space-5); top:var(--ui-space-6); bottom:var(--ui-space-8); width:var(--ui-space-px); background:var(--ui-border); }
    .timeline > li { position:relative; display:grid; grid-template-columns:var(--ui-space-8) minmax(0,1fr); gap:var(--ui-space-5); padding:0 0 var(--ui-space-7); }
    .timeline-icon { display:grid; place-items:center; width:var(--ui-space-8); height:var(--ui-space-8); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); color:var(--ui-accent); }
    .timeline-icon .icon { width:var(--ui-space-6); height:var(--ui-space-6); }
    .timeline time { color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .timeline > li > div > strong { display:block; margin-top:var(--ui-space-1); font-weight:650; }
    .timeline p { margin-top:var(--ui-space-2); color:var(--ui-text-muted); overflow-wrap:anywhere; }
    .activity-summary { max-width:65ch; line-height:1.5; }
    .activity-full { margin-top:var(--ui-space-2); }
    .activity-full > summary { width:max-content; max-width:100%; color:var(--ui-accent); font-size:var(--ui-text-md); font-weight:600; cursor:pointer; -webkit-user-select:none; user-select:none; }
    .activity-full > summary:hover { text-decoration:underline; text-underline-offset:var(--ui-space-2); }
    .activity-markdown { max-width:70ch; margin-top:var(--ui-space-3); color:var(--ui-text-muted); overflow-wrap:anywhere; }
    .activity-markdown > :first-child { margin-top:0; }
    .activity-markdown .md-p { margin:var(--ui-space-3) 0 0; white-space:normal; }
    .activity-markdown .md-ul,.activity-markdown .md-ol { margin:var(--ui-space-3) 0; padding-left:var(--ui-space-7); }
    .activity-markdown .md-li + .md-li { margin-top:var(--ui-space-2); }
    .activity-markdown .md-li .md-p { margin:0; }
    .activity-markdown .md-code { padding:var(--ui-space-px) var(--ui-space-2); border-radius:var(--ui-radius-sm); background:var(--ui-surface-raised); color:var(--ui-text); font:var(--ui-text-md) var(--ui-font-mono); }
    .activity-markdown .md-pre { max-width:100%; padding:var(--ui-space-4); overflow:auto; border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); font:var(--ui-text-md) var(--ui-font-mono); }
    .activity-markdown .md-quote { margin:var(--ui-space-3) 0; padding-left:var(--ui-space-4); border-left:var(--ui-space-px) solid var(--ui-border); }
    .activity-markdown .md-tablewrap { max-width:100%; overflow:auto; }
    .activity-markdown .md-table { border-collapse:collapse; }
    .activity-markdown .md-th,.activity-markdown .md-td { padding:var(--ui-space-2) var(--ui-space-3); border-bottom:var(--ui-space-px) solid var(--ui-border); text-align:left; }
    .activity-markdown .md-h { margin:var(--ui-space-4) 0 var(--ui-space-2); font-size:var(--ui-text-lg); }
    .activity-evidence { margin-top:var(--ui-space-3); font-size:var(--ui-text-md); }
    .comment-form { margin-top:var(--ui-space-6); display:grid; gap:var(--ui-space-3); }
    .comment-form chiso-ui-text-area { width:100%; }
    .comment-form chiso-ui-button { justify-self:start; }
    .comment-body { white-space:pre-wrap; overflow-wrap:anywhere; }
    .comment-meta { display:flex; flex-wrap:wrap; gap:var(--ui-space-2); margin-top:var(--ui-space-2); color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .comment-priority { color:var(--ui-accent); font-weight:700; }
    .comment-priority.high { color:var(--ui-danger); }
    .comment-attention { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:var(--ui-space-3); margin-top:var(--ui-space-4); padding:var(--ui-space-4); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); }
    .comment-attention strong { font-size:var(--ui-text-sm); }
    .comment-priority-field { display:flex; align-items:center; gap:var(--ui-space-3); flex-wrap:wrap; font-size:var(--ui-text-sm); }
    .comment-priority-field chiso-ui-select { min-width:var(--ui-work-filter-width); }
    @media (max-width:390px) { .comment-attention chiso-ui-button, .comment-form > chiso-ui-button { width:100%; justify-self:stretch; } }
    .error { margin:var(--ui-space-5) 0; color:var(--ui-danger); }
    :focus-visible { outline:var(--ui-space-1) solid var(--ui-accent); outline-offset:var(--ui-space-2); }
    @media(max-width:560px) { .wrap { padding:var(--ui-space-8) var(--ui-space-7) var(--ui-control-lg); } .detail-tab::part(button) { padding-inline:var(--ui-space-2); } }
    @container (max-width:340px) {
      .wrap:not(.detail-wrap) { padding-inline:var(--ui-space-5); }
      .detail-wrap { padding-inline:var(--ui-space-6); }
      .detail-tab::part(button) { padding-inline:var(--ui-space-2); }
      .top { gap:var(--ui-space-3); }
      .project { gap:var(--ui-space-2); }
      .row-main { column-gap:var(--ui-space-3); }
    }
    @media(prefers-reduced-motion:reduce) { .group-head .chevron { transition:none; } }
  `;

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener('online', this.resumeWorkReads);
    document.addEventListener('click', this.onWorkActionsOutsideClick, true);
    document.addEventListener('click', this.onInboxActionsOutsideClick, true);
    void this.refresh();
    this.poll = window.setInterval(() => { if (!document.hidden) void this.refresh(); }, 3000);
  }
  override disconnectedCallback() {
    window.removeEventListener('online', this.resumeWorkReads);
    if (this.poll) window.clearInterval(this.poll);
    this.refreshKey++;
    this.loading = false;
    this.pendingControl = undefined;
    document.removeEventListener('click', this.onWorkActionsOutsideClick, true);
    document.removeEventListener('click', this.onInboxActionsOutsideClick, true);
    this.closeInboxActions();
    this.closeWorkActions();
    super.disconnectedCallback();
  }
  protected override updated(changed: PropertyValues<this>) {
    if (changed.has('sessionId') || changed.has('projectId') || changed.has('remoteHost')) {
      this.refreshKey++;
      this.nextRefreshAt = 0;
      this.refreshFailures = 0;
      this.loading = false;
      this.work = [];
      this.executionEditor=undefined;
      this.itemExecutionControls=undefined;
      this.itemExecutionRequest++;
      this.executionSaving=false;
      this.resolveResponse=undefined;
      this.resolveResponseLoading=false;
      this.projectExecutionSaving=false;
      this.resolveProjects=undefined;
      this.closeWorkActions();
      this.detail = undefined;
      this.control = undefined;
      this.pendingControl = undefined;
      this.labelProjectId = '';
      this.labelFilter = '';
      this.githubRepo = localStorage.getItem(`work-github-repo:${this.workProjectId}`) ?? '';
      this.closeInboxActions();
      this.inboxSources = [];
      this.inboxEditing = undefined;
      this.githubError = '';
      this.githubSyncing = false;
      void this.refresh();
    }
    if(this.control && this.renderRoot.querySelector('.parallel')?.matches(':popover-open'))void this.loadResolveProjects(this.control);
  }
  private path(path: string) { return apiPath(remoteChatPath(this.remoteHost, path)); }
  private async request<T>(path: string, init?: RequestInit, reportErrors = true): Promise<T> {
    const response = await fetch(this.path(path), { cache:'no-store', ...init }, {reportErrors});
    if (!response.ok) throw new Error((await response.text()).trim() || `HTTP ${response.status}`);
    return await response.json() as T;
  }

  private workChatGoalPath(item?: WorkItem) {
    if (!item?.ownerSessionId || !['active', 'blocked'].includes(item.status)) return '';
    return `/api/sdk-chats/${encodeURIComponent(item.ownerSessionId)}/goal?workId=${encodeURIComponent(item.id)}`;
  }
  private async refreshWorkChatGoal() {
    const path = this.workChatGoalPath(this.detail);
    if (!path) {
      this.chatGoal = undefined;
      return;
    }
    try {
      const response = await fetch(this.path(path), { cache: 'no-store' });
      const document = response.ok ? await response.json() as WorkChatGoal : undefined;
      if (!this.goalSending && path === this.workChatGoalPath(this.detail)) {
        this.chatGoal = document ? { path, document } : undefined;
        this.unmatchedGoalPath = response.status === 409 ? path : '';
      }
    } catch {
      if (!this.goalSending && path === this.workChatGoalPath(this.detail)) this.chatGoal = undefined;
    }
  }
  private async controlWorkChatGoal(action: 'pause' | 'resume') {
    const goal = this.chatGoal;
    if (!goal || this.goalSending || goal.path !== this.workChatGoalPath(this.detail)) return;
    this.goalSending = true;
    this.navigationNotice = '';
    try {
      const document = await this.request<WorkChatGoal>(goal.path, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, clientRef: crypto.randomUUID(), expectedVersion: goal.document.controlVersion, workRevision: this.detail?.revision }),
      });
      if (goal.path === this.workChatGoalPath(this.detail)) this.chatGoal = { path: goal.path, document };
    } catch (error) {
      if (goal.path === this.workChatGoalPath(this.detail)) this.navigationNotice = String(error);
    } finally {
      this.goalSending = false;
      void this.refreshWorkChatGoal();
    }
  }
  private async approveGoalReplacement() {
    const draft = this.replacementDraft;
    if (!draft || this.detail?.id !== draft.workId || this.goalSending) return;
    this.goalSending = true;
    this.goalError = '';
    try {
      const item = await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(draft.workId)}/goal-replace`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientRef: draft.clientRef, condition: draft.condition, workRevision: draft.revision, controlVersion: draft.controlVersion }),
      });
      if (this.detail?.id === draft.workId) this.detail = item;
      this.replacementDraft = undefined;
    } catch (error) {
      if (this.detail?.id === draft.workId) this.goalError = String(error);
    } finally {
      this.goalSending = false;
      void this.refreshWorkChatGoal();
    }
  }
  private renderWorkChatGoal(item: WorkItem) {
    const goal = this.chatGoal;
    const path = this.workChatGoalPath(item);
    if (!path) return nothing;
    const reservedResolve = item.execution?.target==='resolve' && Boolean(item.resolveRun) || Boolean(item.dockerRun);
    if (item.goalReplacement && !reservedResolve) {
      const intent = item.goalReplacement;
      return html`<section class="section">
        <h3>Approved replacement</h3>
        <p>${intent.condition}</p>
        <p>The goal remains paused. Finish filing the approved condition before resuming.</p>
        <chiso-ui-button variant="secondary" ?disabled=${this.goalSending} @click=${() => {
          this.replacementDraft = { workId:item.id, revision:intent.workRevision, controlVersion:intent.controlVersion, condition:intent.condition, clientRef:intent.clientRef };
          void this.approveGoalReplacement();
        }}>Finish replacement</chiso-ui-button>
        ${this.goalError ? html`<p role="status">${this.goalError}</p>` : nothing}
      </section>`;
    }
    if (!goal || goal.path !== path) {
      return this.unmatchedGoalPath === path ? html`<p role="status">The owning chat has no current goal matching this Work condition.</p>` : nothing;
    }
    const latest = goal.document.receipts.findLast(receipt => ['pause', 'resume', 'set', 'approve', 'start', 'clear'].includes(receipt.action));
    const pending = goal.document.receipts.some(receipt => receipt.status === 'dispatching');
    const paused = goal.document.humanPaused;
    const uncertain = latest?.status === 'uncertain';
    const detail = this.goalError || (uncertain ? latest?.detail : '');
    const applied = goal.document.appliedRevision === goal.document.requestedRevision;
    const draft = !reservedResolve && this.replacementDraft?.workId === item.id ? this.replacementDraft : undefined;
    return html`<section class="section" aria-labelledby="work-chat-goal">
      <h3 id="work-chat-goal">Chat goal</h3>
      ${pending || uncertain || paused || goal.document.state !== (item.status === 'done' ? 'complete' : item.status) ? html`<p role="status">${pending ? latest?.action === 'pause' ? 'Pausing…' : latest?.action === 'resume' ? 'Resuming…' : 'Awaiting confirmation' : uncertain ? 'Delivery uncertain' : paused ? 'Paused by you' : goal.document.state}</p>` : nothing}
      ${paused && reservedResolve ? html`<p>Create new Work to use a different goal.</p>` : nothing}
      ${!reservedResolve && paused && applied && !pending && !uncertain && item.dispatch && !draft ? html`
        <chiso-ui-button variant="quiet" size="small" @click=${() => {
          this.goalError = '';
          this.replacementDraft = { workId:item.id, revision:item.revision, controlVersion:goal.document.controlVersion, condition:'', clientRef:crypto.randomUUID() };
        }}>Replace goal</chiso-ui-button>` : nothing}
      ${draft ? html`<form class="section" @submit=${(event: SubmitEvent) => { event.preventDefault(); void this.approveGoalReplacement(); }}>
        <chiso-ui-text-area label="Replacement goal condition" .rows=${8} .maxLength=${4000} required .value=${draft.condition}
          @input=${(event: Event) => { this.replacementDraft = { ...draft, condition:(event.target as ChisoUITextArea).value }; }}></chiso-ui-text-area>
        <p>The owning chat and Work history are retained. The new condition stays paused until you resume it.</p>
        <chiso-ui-button variant="secondary" ?disabled=${this.goalSending || !draft.condition.trim()} @click=${() => void this.approveGoalReplacement()}>Approve replacement</chiso-ui-button>
        <chiso-ui-button variant="quiet" ?disabled=${this.goalSending} @click=${() => { this.replacementDraft = undefined; }}>Cancel</chiso-ui-button>
      </form>` : nothing}
      ${detail ? html`<p role="status">${detail}</p>` : nothing}
    </section>`;
  }

  private async refresh() {
    if (this.loading || Date.now() < this.nextRefreshAt || (!this.workProjectId && !this.detail)) return;
    const key = this.refreshKey;
    this.loading = true;
    try {
      if (!this.workProjectId) {
        const selected = this.detail;
        if (!selected) return;
        const detail = await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(selected.id)}`);
        if (key !== this.refreshKey || this.detail?.id !== detail.id) return;
        this.detail = detail;
      } else {
        const [items, control] = await Promise.all([
          this.request<{work: WorkItem[]}>(`/api/sdk-work?project_id=${encodeURIComponent(this.workProjectId)}`),
          this.request<WorkControl>(`/api/sdk-projects/${encodeURIComponent(this.workProjectId)}/work-control`).catch(error => {if (isConnectionRecoveryError(error)) return undefined; throw error;}),
        ]);
        if (key !== this.refreshKey) return;
        this.work = items.work;
        if (!control || !this.control || control.version >= this.control.version) this.control = control;
        if (this.detail) {
          const detail = await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(this.detail.id)}`);
          if (key !== this.refreshKey) return;
          this.detail = detail;
        }
      }
      if (!this.remoteHost) { const saved=await this.request<{connections:ExecutionConnection[]}>('/api/execution-connections').catch(()=>undefined); if(key===this.refreshKey && saved)this.sandboxConnections=saved.connections; }
      if (!this.remoteHost && this.workTab === 'github') await this.loadInbox();
      await this.refreshWorkChatGoal();
      this.error = '';
    } catch (error) { if (key === this.refreshKey) this.error = String(error); }
    finally {
      if (key === this.refreshKey) {
        this.loading = false;
        if (this.error) {
          this.refreshFailures++;
          this.nextRefreshAt = Date.now() + Math.min(30_000, 1500 * 2 ** Math.min(this.refreshFailures,5)) * (0.8 + Math.random()*0.4);
        } else {this.refreshFailures = 0; this.nextRefreshAt = 0;}
      }
    }
  }
  private async changeControl(changes: {paused?: boolean; parallelism?: number}) {
    if (!this.workProjectId || !this.control) return;
    const busy = !!this.pendingControl;
    this.pendingControl = {...this.pendingControl, ...changes};
    if (busy) return;

    const key = this.refreshKey;
    try {
      while (key === this.refreshKey && this.pendingControl && this.control) {
        const pending: {paused?: boolean; parallelism?: number} = this.pendingControl;
        const saved: WorkControl = await this.request<WorkControl>(`/api/sdk-projects/${encodeURIComponent(this.workProjectId)}/work-control`, {
          method: 'PATCH', headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({...pending, expectedVersion: this.control.version}),
        });
        if (key !== this.refreshKey) return;
        if (saved.version >= this.control.version) this.control = saved;
        if (this.pendingControl === pending) this.pendingControl = undefined;
        this.error = '';
      }
    } catch (error) {
      if (key !== this.refreshKey) return;
      this.pendingControl = undefined;
      this.error = String(error);
      void this.refresh();
    }
  }
  private editExecution(item:WorkItem) {
    this.executionEditor = {workId:item.id,revision:item.revision,clientRef:crypto.randomUUID(),value:item.execution ? {...item.execution,allowed:[...(item.execution.allowed || [])]} : {target:'native'}};
    void this.loadItemExecutionControls(item);
  }
  private async loadItemExecutionControls(item:WorkItem) {
    const ids=[...new Set(item.projectIds || [])].sort(), projects=JSON.stringify(ids);
    if(this.itemExecutionControls?.workId===item.id && this.itemExecutionControls.projects===projects && this.itemExecutionControls.loading)return;
    const request=++this.itemExecutionRequest, scope=this.refreshKey;
    this.itemExecutionControls={workId:item.id,projects,controls:[],loading:true};
    try{
      const controls=await Promise.all(ids.map(id=>this.request<WorkControl>(`/api/sdk-projects/${encodeURIComponent(id)}/work-control`)));
      if(request!==this.itemExecutionRequest || scope!==this.refreshKey || this.detail?.id!==item.id)return;
      this.itemExecutionControls={workId:item.id,projects,controls,loading:false};
    }catch{
      if(request===this.itemExecutionRequest && scope===this.refreshKey && this.detail?.id===item.id)this.itemExecutionControls=undefined;
    }
  }
  private updateExecution(changes:Partial<WorkExecution>) {
    if (!this.executionEditor || this.executionSaving) return;
    this.executionEditor = {...this.executionEditor,clientRef:crypto.randomUUID(),value:{...this.executionEditor.value,...changes}};
  }
  private async saveExecution() {
    const draft=this.executionEditor;
    if (!draft || this.executionSaving) return;
    this.executionSaving=true;
    const scope=this.refreshKey;
    try {
      const execution=draft.value.target==='native' ? {target:'native'} : {...draft.value,service:draft.value.service?.trim(),projectId:draft.value.projectId?.trim() || undefined};
      const updated=await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(draft.workId)}/updates`,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({clientRef:draft.clientRef,expectedRevision:draft.revision,execution,summary:execution.target==='docker' ? 'Selected Docker execution' : execution.target==='resolve' ? 'Selected Amplifier Resolve execution' : 'Selected native goal execution'}),
      });
      if (scope!==this.refreshKey) return;
      if (this.detail?.id===draft.workId) this.detail=updated;
      if (this.executionEditor===draft) this.executionEditor=undefined;
      this.error='';
      void this.refresh();
    } catch(error) {if(scope===this.refreshKey) {this.error=String(error); void this.refresh();}}
    finally {if(scope===this.refreshKey) this.executionSaving=false;}
  }
  private async readResolveResponse(item:WorkItem,callId:string) {
    if(this.resolveResponseLoading)return;
    this.resolveResponseLoading=true;
    const scope=this.refreshKey;
    try{
      const operation=await this.request<ResolveOperation>(`/api/sdk-work/${encodeURIComponent(item.id)}/resolve?call_id=${encodeURIComponent(callId)}`);
      if(scope!==this.refreshKey)return;
      this.resolveResponse={workId:item.id,callId,operation};
      void this.refresh();
    }catch(error){
      if(scope===this.refreshKey)this.resolveResponse={workId:item.id,callId,error:String(error)};
    }finally{if(scope===this.refreshKey)this.resolveResponseLoading=false;}
  }
  private renderResolveResponse(item:WorkItem) {
    const call=item.resolveRun?.tool?.calls?.at(-1);
    if(!call)return nothing;
    const response=this.resolveResponse?.workId===item.id && this.resolveResponse.callId===call.id ? this.resolveResponse : undefined;
    const result=response?.operation?.result;
    const verified=item.resolveRun?.phase==='verified' && !!item.resolveRun.verification?.trim();
    return html`<div class="resolve-response">
      <p>Latest Smart Tool call: ${call.capability}.</p>
      <chiso-ui-button variant="quiet" size="small" ?disabled=${this.resolveResponseLoading} @click=${()=>void this.readResolveResponse(item,call.id)}>${this.resolveResponseLoading ? 'Reading Resolve response…' : 'Read Resolve response'}</chiso-ui-button>
      ${response?.error ? html`<p role="status">${response.error}</p>` : nothing}
      ${response?.operation ? html`<p role="status">Local invocation: ${response.operation.state}.${result ? ` Client outcome: ${result.outcome}.` : ''}</p>
        ${response.operation.error ? html`<p>${response.operation.error}</p>` : nothing}
        ${(result?.issues || []).map(issue=>html`<p>${issue.id ? html`<strong>Question ${issue.id}: </strong>` : nothing}${typeof issue.question==='string' ? issue.question : issue.question ? JSON.stringify(issue.question) : issue.message || issue.code}</p>`)}
        ${result ? html`<details><summary>Exact Resolve response</summary><pre>${JSON.stringify(result,null,2)}</pre></details>` : nothing}
        ${verified ? nothing : html`<p>Awaiting independent verification.</p>`}` : nothing}
    </div>`;
  }
  private linkedResolveExecution(item?:WorkItem,control=this.control):WorkExecution|undefined {
    const linked=(value?:WorkControl)=>value?.resolveExecution || (value?.execution?.target==='resolve' ? value.execution : undefined);
    let execution=item?.execution?.target==='resolve' ? item.execution : !item ? linked(control) : undefined;
    const cached=item && this.itemExecutionControls?.workId===item.id && this.itemExecutionControls.projects===JSON.stringify([...new Set(item.projectIds || [])].sort()) ? this.itemExecutionControls : undefined;
    if(item && !execution && cached && !cached.loading && cached.controls.length){
      const connections=cached.controls.map(linked), first=connections[0];
      const key=(value?:WorkExecution)=>value ? JSON.stringify([value.connectionId,value.service,value.projectId,[...(value.allowed || [])].sort()]) : '';
      if(first && connections.every(value=>key(value)===key(first)))execution=first;
    }
    return execution?.service ? {...execution,allowed:[...(execution.allowed || [])]} : undefined;
  }
  private executionValue(execution?:WorkExecution):string { return execution?.target==='docker' ? `docker:${execution.connectionId}` : execution?.target || 'native'; }
  private dockerOptions(selected?:WorkExecution) {
    const options:{value:string;label:string;disabled?:boolean}[]=this.sandboxConnections.filter(row=>row.provider==='docker' && !row.disconnected).map(row=>({value:`docker:${row.id}`,label:row.name}));
    if(selected?.target==='docker' && !options.some(option=>option.value===this.executionValue(selected)))options.push({value:this.executionValue(selected),label:'Docker unavailable',disabled:true});
    return options;
  }
  private chosenExecution(value:string,linked?:WorkExecution):WorkExecution|undefined {
    if(value.startsWith('docker:')){const row=this.sandboxConnections.find(row=>row.id===value.slice(7) && row.provider==='docker');return row ? {target:'docker',connectionId:row.id,service:row.service} : undefined;}
    return value==='resolve' ? linked : {target:'native'};
  }
  private executionFields(draft:WorkExecution,change:(value:Partial<WorkExecution>)=>void,busy:boolean,item?:WorkItem) {
    const linked=this.linkedResolveExecution(item);
    return html`<chiso-ui-select label="Run Work with" .value=${this.executionValue(draft)}
      .options=${[{value:'native',label:'Chiso'},{value:'resolve',label:'Amplifier Resolve',disabled:!linked},...this.dockerOptions(draft)]}
      ?disabled=${busy} @change=${(event:Event)=>{
        const target=(event.target as ChisoUISelect).value;
        const execution=this.chosenExecution(target,linked);if(execution)change({...execution,allowed:execution.allowed,projectId:execution.projectId,connectionId:execution.connectionId,service:execution.service});
      }}></chiso-ui-select>
      ${!linked && !this.dockerOptions().length ? html`<p>${this.itemExecutionControls?.workId===item?.id && this.itemExecutionControls?.loading ? 'Loading project connection…' : 'Add a sandbox in Settings.'}</p>` : nothing}`;
  }
  private async changeProjectExecution(control:WorkControl,target:string) {
    if(this.projectExecutionSaving)return;
    const execution=this.chosenExecution(target,this.linkedResolveExecution(undefined,control));
    if(!execution)return;
    this.projectExecutionSaving=true;
    const scope=this.refreshKey;
    try{
      const updated=await this.request<WorkControl>(`/api/sdk-projects/${encodeURIComponent(control.projectId)}/work-control`,{
        method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedVersion:control.version,execution}),
      });
      if(scope!==this.refreshKey)return;
      this.control=updated;this.error='';
      if(target==='resolve')void this.loadResolveProjects(updated);
    }catch(error){if(scope===this.refreshKey){this.error=String(error);void this.refresh();}}
    finally{if(scope===this.refreshKey)this.projectExecutionSaving=false;}
  }
  private projectExecutionSettings(control:WorkControl) {
    const linked=this.linkedResolveExecution(undefined,control);
    // Keep the pending choice visible; after settlement, reconcile the select
    // against persisted state even when a failed save left that value unchanged.
    return html`<section class="execution project-execution">
      <chiso-ui-select label="Run new Work with" .value=${this.projectExecutionSaving ? noChange : live(this.executionValue(control.execution))}
        .options=${[{value:'native',label:'Chiso'},{value:'resolve',label:'Amplifier Resolve',disabled:!linked},...this.dockerOptions(control.execution)]}
        ?disabled=${this.projectExecutionSaving} @change=${(event:Event)=>void this.changeProjectExecution(control,(event.target as ChisoUISelect).value as WorkExecution['target'])}></chiso-ui-select>
      <p>${linked || this.dockerOptions().length ? 'Applies to new Work.' : 'Add a sandbox in Settings.'}</p>
      ${control.execution?.target==='resolve' && linked ? this.resolveProjectPicker(control) : nothing}
    </section>`;
  }
  private async loadResolveProjects(control:WorkControl,force=false) {
    if(control.execution?.target!=='resolve')return;
    if(!force && this.resolveProjects?.projectId===control.projectId && this.resolveProjects.version===control.version)return;
    const scope=this.refreshKey;
    this.resolveProjects={projectId:control.projectId,version:control.version,loading:true};
    try{
      const catalog=await this.request<{version:number;projects:ResolveProject[]}>(`/api/sdk-projects/${encodeURIComponent(control.projectId)}/resolve-projects`);
      if(scope!==this.refreshKey || this.control?.projectId!==control.projectId || this.control.version!==control.version || this.control.execution?.target!=='resolve' || catalog.version!==control.version)return;
      this.resolveProjects={projectId:control.projectId,version:control.version,projects:catalog.projects,loading:false};
    }catch{
      if(scope===this.refreshKey && this.control?.projectId===control.projectId && this.control.version===control.version)this.resolveProjects={projectId:control.projectId,version:control.version,loading:false,error:'Couldn’t load Resolve projects. Your selection is unchanged.'};
    }
  }
  private async chooseResolveProject(control:WorkControl,projectId:string) {
    const linked=this.linkedResolveExecution(undefined,control);
    if(!linked || this.projectExecutionSaving)return;
    this.projectExecutionSaving=true;const scope=this.refreshKey;
    try{
      const updated=await this.request<WorkControl>(`/api/sdk-projects/${encodeURIComponent(control.projectId)}/work-control`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedVersion:control.version,execution:{...linked,projectId:projectId || undefined}})});
      if(scope!==this.refreshKey)return;
      this.control=updated;this.error='';
      if(this.resolveProjects?.projectId===control.projectId)this.resolveProjects={...this.resolveProjects,version:updated.version};
    }catch(error){if(scope===this.refreshKey){this.error=String(error);void this.refresh();}}
    finally{if(scope===this.refreshKey)this.projectExecutionSaving=false;}
  }
  private resolveProjectPicker(control:WorkControl) {
    const catalog=this.resolveProjects?.projectId===control.projectId && this.resolveProjects.version===control.version ? this.resolveProjects : undefined;
    const selected=control.execution?.projectId || '';
    const projects=(catalog?.projects || []).filter(project=>!project.archived);
    const options=[{value:'',label:'Use default project'},...projects.map(project=>({value:project.project_id,label:project.name}))];
    if(selected && !options.some(option=>option.value===selected))options.push({value:selected,label:'Current project'});
    return html`<chiso-ui-select label="Resolve project" .value=${this.projectExecutionSaving ? noChange : live(selected)} .options=${options} ?disabled=${this.projectExecutionSaving || catalog?.loading || !catalog?.projects}
      @change=${(event:Event)=>void this.chooseResolveProject(control,(event.target as ChisoUISelect).value)}></chiso-ui-select>
      ${catalog?.loading ? html`<p role="status">Loading projects…</p>` : catalog?.error ? html`<p role="status">${catalog.error}</p><chiso-ui-button variant="quiet" size="small" @click=${()=>void this.loadResolveProjects(control,true)}>Retry</chiso-ui-button>` : nothing}`;
  }
  private async dockerAction(item:WorkItem,capability:string) {
    if(this.dockerBusy)return;
    this.dockerBusy=true;
    try {
      await this.request(`/api/sdk-work/${encodeURIComponent(item.id)}/docker`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientRef:crypto.randomUUID(),capability})});
      this.detail=await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(item.id)}`);
      this.error='';
    } catch {this.error='Docker action unavailable';void this.refresh();}
    finally {this.dockerBusy=false;}
  }
  private renderDockerRun(item:WorkItem) {
    const run=item.dockerRun;if(!run)return nothing;
    const labels:Record<string,string>={preparing:'Preparing',submitted:'Submitted',running:'Running',finished:'Ready to receive',received:'Awaiting verification',verified:'Verified',blocked:'Needs attention',unsupported:'Unavailable',failed:'Failed',uncertain:'Inspect original run',cancelled:'Cancelled',cancelling:'Cancelling'};
    return html`<p role="status">${labels[run.phase] || 'Needs attention'}</p>
      <div class="actions">
        <chiso-ui-button variant="quiet" ?disabled=${this.dockerBusy} @click=${()=>void this.dockerAction(item,'observe')}>Refresh</chiso-ui-button>
        ${!run.cleaned && !run.receivedPath && ['finished','blocked','failed','cancelled','unsupported'].includes(run.phase) ? html`<chiso-ui-button ?disabled=${this.dockerBusy} @click=${()=>void this.dockerAction(item,'receive')}>Receive files</chiso-ui-button>` : nothing}
        ${!run.cleaned && ['preparing','submitted','running','uncertain'].includes(run.phase) ? html`<chiso-ui-button variant="quiet" ?disabled=${this.dockerBusy} @click=${()=>void this.dockerAction(item,'cancel')}>Cancel run</chiso-ui-button>` : nothing}
        ${!run.cleaned && ['failed','blocked','unsupported','cancelled','received'].includes(run.phase) ? html`<chiso-ui-button ?disabled=${this.dockerBusy} @click=${()=>void this.dockerAction(item,'cleanup')}>Clean up</chiso-ui-button>` : nothing}
      </div><p>${run.cleaned ? 'Resources removed' : 'Resources owned by this Work'}</p>`;
  }
  private renderExecution(item:WorkItem) {
    const execution=item.execution;
    const remote=execution?.target==='resolve';
    const editable=!item.ownerSessionId && !item.dispatch && !item.resolveRun && !item.dockerRun && (item.status==='open' || item.status==='blocked');
    const editor=this.executionEditor?.workId===item.id ? this.executionEditor : undefined;
    const draft=editor?.value;
    const run=item.resolveRun;
    return html`<section class="section execution"><h3>Execution</h3>
      ${draft && editable ? html`
        ${this.executionFields(draft,changes=>this.updateExecution(changes),this.executionSaving,item)}
        <div class="actions"><chiso-ui-button ?disabled=${this.executionSaving || draft.target==='resolve' && !draft.service?.trim()} @click=${() => void this.saveExecution()}>${this.executionSaving ? 'Saving…' : 'Save execution'}</chiso-ui-button>
          <chiso-ui-button variant="quiet" ?disabled=${this.executionSaving} @click=${() => {this.executionEditor=undefined;}}>Cancel</chiso-ui-button></div>
      ` : html`<p>${execution?.target==='docker' ? this.sandboxConnections.find(row=>row.id===execution.connectionId)?.name || 'Docker' : remote ? 'Amplifier Resolve' : 'Chiso'}</p>
        ${item.executionSource==='project default' ? html`<p>Project default.</p>` : nothing}
        ${editable ? html`<chiso-ui-button variant="quiet" size="small" @click=${() => this.editExecution(item)}>Change execution</chiso-ui-button>` : nothing}`}
      ${remote ? this.renderResolveResponse(item) : nothing}
      ${execution?.target==='docker' ? this.renderDockerRun(item) : nothing}
      ${run ? html`<dl class="session-roles"><dt>Resolve handoff</dt><dd>${run.phase.replaceAll('_',' ')}</dd>
        ${run.tool?.source.repository ? html`<dt>Source repository</dt><dd>${run.tool.source.repository}</dd><dt>Source revision</dt><dd>${run.tool.source.revision}</dd>` : nothing}
        ${run.tool?.model?.model ? html`<dt>Preparation model</dt><dd>${run.tool.model.provider} · ${run.tool.model.model}</dd>` : nothing}
        ${run.reference?.instance_id ? html`<dt>Hosted job</dt><dd>${run.reference.instance_id}</dd>` : nothing}
        ${run.lifecycle ? html`<dt>Reported lifecycle</dt><dd>${run.lifecycle}</dd>` : nothing}
        ${run.reportedOutcome ? html`<dt>Reported outcome</dt><dd>${run.reportedOutcome}</dd>` : nothing}
        ${run.receivedPath ? html`<dt>Received files</dt><dd>${run.receivedPath}</dd>` : nothing}
        <dt>Caller verification</dt><dd>${run.phase==='verified' ? run.verification : 'Pending'}</dd></dl>
        <p>Hosted jobs continue independently.</p>` : nothing}
    </section>`;
  }
  private async changeHarness(item: WorkItem, harness: string) {
    if (this.harnessSaving || item.harness === harness) return;
    this.harnessSaving = true;
    try {
      const updated = await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(item.id)}/updates`, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({clientRef: crypto.randomUUID(), expectedRevision: item.revision, harness,
          summary: harness ? `Selected ${harness} for Work` : 'Use AI default for Work'}),
      });
      if (this.detail?.id === item.id) this.detail = updated;
      this.error = '';
      void this.refresh();
    } catch (error) { this.error = String(error); void this.refresh(); }
    finally { this.harnessSaving = false; }
  }
  private async postComment() {
    const item = this.detail;
    const body = this.commentDraft.trim();
    if (!item || !body || this.commentSending) return;
    const commentKey = `${this.commentPriority}:${body}`;
    if (this.commentRefBody !== commentKey) {
      this.commentRef = crypto.randomUUID();
      this.commentRefBody = commentKey;
    }
    const commentRef = this.commentRef;
    this.commentSending = true;
    try {
      const posted = await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(item.id)}/comments`, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({clientRef: commentRef, text: body, priority: this.commentPriority}),
      });
      if (this.detail?.id === item.id) {
        this.detail = posted;
        if (this.commentDraft.trim() === body) {
          this.commentDraft = '';
          this.commentPriority = 'normal';
          this.commentRef = '';
          this.commentRefBody = '';
        }
        this.error = '';
      }
      void this.refresh();
    } catch (error) { this.error = String(error); }
    finally { this.commentSending = false; }
  }
  private comments(item: WorkItem) { return (item.updates || []).filter(update => update.comment); }
  private unreadComments(item: WorkItem) {
    const comments = this.comments(item);
    const cursor = item.commentReadBy?.[item.ownerSessionId];
    const index = comments.findIndex(comment => comment.id === cursor);
    return comments.slice(index + 1);
  }
  private async acknowledgeComments(item: WorkItem) {
    const unread = this.unreadComments(item);
    const through = unread.at(-1)?.id;
    if (!through || this.ackSending) return;
    if (this.ackThrough !== through) { this.ackRef = crypto.randomUUID(); this.ackThrough = through; }
    this.ackSending = true;
    try {
      const updated = await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(item.id)}/comments/ack`, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({clientRef: this.ackRef, throughCommentId: through}),
      });
      if (this.detail?.id === item.id) this.detail = updated;
      this.ackRef = '';
      this.ackThrough = '';
      this.error = '';
      void this.refresh();
    } catch (error) { this.error = String(error); }
    finally { this.ackSending = false; }
  }
  private projectName() { return sdkChats.projects.find(project => project.id === this.workProjectId && (project.remoteHost || '') === this.remoteHost)?.name || 'This project'; }
  private workProjectName(item: WorkItem) {
    const names = (item.projectIds || []).map(id => sdkChats.projects.find(project => project.id === id && (project.remoteHost || '') === this.remoteHost)?.name || id.slice(0, 8));
    return names.join(', ') || 'No project';
  }
  private chatLink(id: string, iconOnly = false) {
    if ([...this.work,...(this.detail ? [this.detail] : [])].some(item => item.purgedSessionIds?.includes(id))) return html`<span title=${id}>Purged chat ${id.slice(0,8)}</span>`;
    return renderChatReference({sessionId:id, host:this.remoteHost}, '', {
      variant:iconOnly ? 'icon' : 'inline', className:iconOnly ? 'detail-owner' : undefined,
    });
  }

  private actor(actor?: WorkActor) { return actor?.kind === 'chat' && actor.sessionId ? this.chatLink(actor.sessionId) : actor?.kind === 'remote-chat' && actor.sessionId ? `Remote chat ${actor.sessionId.slice(0, 8)}` : actor?.kind === 'human' ? 'You' : 'Chiso'; }
  private date(value: string) { return new Date(value).toLocaleString(undefined, {dateStyle:'medium', timeStyle:'short'}); }
  private goalReady(item: WorkItem) { return !!item.goalCondition && !!item.goalRevision && (item.goalFiledRevision === item.goalRevision || item.goalApprovedRevision === item.goalRevision); }
  private attention(item: WorkItem) { return item.status !== 'done' && item.status !== 'cancelled' && (!!item.needsHuman || (item.status === 'review' && !item.reviewerSessionId) || (item.status === 'blocked' && !!item.needsHuman) || (item.status === 'open' && item.readiness !== 'draft' && !!item.goalCondition && !this.goalReady(item)) || item.dispatch?.state === 'uncertain' || item.dispatch?.state === 'failed'); }
  private status(item: WorkItem) {
    if (item.status === 'done') return 'Finished';
    if (item.status === 'cancelled') return 'Cancelled';
    if (item.status === 'review') return 'Ready for review';
    if (item.needsHuman) return 'Needs a decision';
    if (item.status === 'blocked') return 'Blocked';
    if (item.dispatch?.state === 'uncertain' || item.dispatch?.state === 'failed') return 'Worker needs inspection';
    if (item.waitingOn?.length) return 'Waiting for other work';
    if (item.readiness === 'held') return 'On hold';
    if (item.status === 'open' && item.readiness === 'draft') return 'Draft';
    if (item.status === 'open' && (!item.goalCondition || !this.goalReady(item))) return item.goalCondition ? 'Goal needs attention' : 'Needs goal';
    if (item.readiness !== 'ready') return 'Draft';
    if (item.dispatch?.state === 'starting' || item.dispatch?.state === 'preparing') return 'Starting worker';
    if (item.completionGate) return 'Completion pending';
    if (item.status === 'active' && item.graphIntegrationId && item.goalObservation?.state === 'complete') return 'Awaiting Work evidence';
    if (item.status === 'active' || item.ownerSessionId || item.dispatch) return 'In motion';
    return 'Ready to start';
  }
  private statusIcon(item: WorkItem): 'play' | 'wait' | 'alert' | 'check' | 'clock' | 'flag' {
    if (item.status === 'done' || item.status === 'cancelled' || item.status === 'review') return 'check';
    if (item.needsHuman || item.status === 'blocked' || item.dispatch?.state === 'uncertain' || item.dispatch?.state === 'failed') return 'alert';
    if (item.waitingOn?.length || item.readiness === 'held') return 'wait';
    if (item.status === 'active' || item.ownerSessionId || item.dispatch) return 'play';
    return item.readiness === 'ready' ? 'flag' : 'clock';
  }
  private kickoffProgress(item: WorkItem) {
    return item.dispatch?.state === 'starting' && item.status === 'open' ? 'Chiso is checking that the selected chat received the kickoff.' : '';
  }
  private detailKey(item: WorkItem) { return `muxterm:work-detail-tab:${this.remoteHost || 'local'}:${this.workProjectId || item.projectIds?.[0] || 'all'}:${item.id}`; }
  private restoreTab(item: WorkItem) {
    const key = this.detailKey(item);
    if (key === this.selectedTabKey) return;
    this.selectedTabKey = key;
    try {
      const stored = localStorage.getItem(key);
      const saved = stored === 'people' || stored === 'ownership' ? 'sessions' : stored === 'description' ? 'overview' : stored;
      this.selectedTab = detailTabs.find(tab => tab.id === saved)?.id ?? 'overview';
    } catch { this.selectedTab = 'overview'; }
  }
  private selectTab(tab: DetailTab) {
    this.selectedTab = tab;
    void this.updateComplete.then(() => this.renderRoot.querySelector(`#work-tab-${tab}`)?.scrollIntoView({block:'nearest',inline:'nearest'}));
    if (this.selectedTabKey) { try { localStorage.setItem(this.selectedTabKey, tab); } catch { /* Storage may be disabled. */ } }
  }
  private onDetailTabKeydown(event: KeyboardEvent, tab: DetailTab) {
    const index = detailTabs.findIndex(entry => entry.id === tab);
    const next = event.key === 'ArrowRight' ? (index + 1) % detailTabs.length : event.key === 'ArrowLeft' ? (index + detailTabs.length - 1) % detailTabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? detailTabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    const nextTab = detailTabs[next].id;
    this.selectTab(nextTab);
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>(`#work-tab-${nextTab}`)?.focus());
  }
  @state() private navigationNotice = '';

  private openDetail(item: WorkItem, notice = '', goalRevision?: number) {
    this.detailRequest++;
    this.navigationNotice = notice;
    this.error = '';
    if (this.detail?.id !== item.id) {
      this.itemExecutionControls=undefined;
      this.itemExecutionRequest++;
      this.closeWorkActions();
      this.githubPublishOpen = false;
      this.githubPublishError = '';
      this.commentDraft = '';
      this.commentPriority = 'normal';
      this.commentRef = '';
      this.commentRefBody = '';
      this.ackRef = '';
      this.ackThrough = '';
    }
    this.detail = item;
    this.restoreTab(item);
    if (goalRevision) this.selectedTab = 'overview';
    if (goalRevision && goalRevision !== item.goalRevision) this.navigationNotice = `Goal revision ${goalRevision} has been superseded. Showing the current revision.`;
    this.loadDependencyReferences([...(item.dependsOn || []), ...(item.graphLinks || [])]);
    void this.refresh();
  }
  private showLabel(label: string, item: WorkItem) {
    const projectId = this.projectId || item.projectIds?.[0] || '';
    if (projectId !== this.workProjectId) {
      this.work = [];
      this.control = undefined;
      this.pendingControl = undefined;
      this.githubRepo = localStorage.getItem(`work-github-repo:${projectId}`) ?? '';
    }
    this.labelProjectId = projectId;
    this.executionEditor=undefined;
    this.executionSaving=false;
    this.resolveResponse=undefined;
    this.resolveResponseLoading=false;
    this.projectExecutionSaving=false;
    this.resolveProjects=undefined;
    this.refreshKey++;
    this.loading = false;
    this.closeWorkActions();
    this.detail = undefined;
    this.githubPublishOpen = false;
    this.workTab = 'local';
    this.filter = 'all';
    this.labelFilter = label;
    this.collapsed = {};
    void this.refresh();
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('.label-filter')?.focus());
  }
  showWorkItem(id: string, notice?: string, goalRevision?: number, signal?:AbortSignal):Promise<void> {
    return this.openDependency(id,notice,goalRevision,signal);
  }
  private async openDependency(id: string, notice?: string, goalRevision?: number, signal?:AbortSignal) {
    if(signal?.aborted)return;
    const request=++this.detailRequest, key=this.refreshKey;
    const current=()=>this.isConnected && !signal?.aborted && request===this.detailRequest && key===this.refreshKey;
    const found = this.work.find(item => item.id === id);
    if (found && !goalRevision) { this.openDetail(found, notice); return; }
    try {
      const item = await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(id)}`,{signal});
      if(current())this.openDetail(item,notice,goalRevision);
    } catch (error) { if(current())this.error=String(error); }
  }

  private loadDependencyReferences(ids: string[]) {
    for (const id of ids) {
      if (this.work.some(item => item.id === id) || this.dependencyReferences[id] || this.loadingDependencies.has(id)) continue;
      this.loadingDependencies.add(id);
      void this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(id)}`).then(item => {
        this.dependencyReferences = {...this.dependencyReferences, [id]:item};
      }).catch(() => {}).finally(() => this.loadingDependencies.delete(id));
    }
  }
  private workLink(id: string) {
    const target = this.work.find(item => item.id === id) || this.dependencyReferences[id];
    const reference = target?.reference || 'Work item';
    const hash = new URLSearchParams({chat:this.sessionId, work:id});
    const sourceHost = chatHost(this.sessionId);
    if (sourceHost) hash.set('host', sourceHost);
    if (this.remoteHost !== sourceHost) hash.set('workHost', this.remoteHost);
    return html`<a class="work-dependency-reference" href=${`#${hash}`} @click=${(event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const link = new CustomEvent('work-reference-open', {
        bubbles:true, composed:true, cancelable:true, detail:{id, host:this.remoteHost, trigger:event.currentTarget},
      });
      if (this.dispatchEvent(link)) void this.openDependency(id);
    }}>${reference}${target ? ` · ${target.title}` : ''}</a>`;
  }
  private graphProgress(item: WorkItem) {
    if (item.graphIntegrationId !== item.id || !item.graphLinks?.length) return nothing;
    const children = item.graphLinks.flatMap(id => {
      const child = this.work.find(row => row.id === id) || this.dependencyReferences[id];
      return child ? [child] : [];
    });
    const completed = children.filter(child => child.status === 'done').length;
    const frontier = children.filter(child => child.status !== 'done' && !child.waitingOn?.length);
    return html`<section class="section"><h3>Epic progress</h3>
      <p>${completed} of ${item.graphLinks.length} prerequisites complete</p>
      ${frontier.length ? html`<ul class="work-links">${frontier.map(child => {
        const recovering = ['starting', 'uncertain'].includes(child.dispatch?.state || '');
        const state = child.status === 'blocked' && child.needsHuman ? 'Decision needed'
          : recovering ? 'Recovering worker'
          : this.status(child);
        return html`<li>${this.workLink(child.id)}<span>${state}</span>
          ${child.blockedReason ? html`<p>${child.blockedReason}</p>` : nothing}</li>`;
      })}</ul>` : nothing}
    </section>`;
  }
  private dependencies(item: WorkItem) {
    const related = (item.graphLinks || []).filter(id => !item.dependsOn?.includes(id) && id !== item.graphIntegrationId);
    const integration = item.graphIntegrationId && item.graphIntegrationId !== item.id ? item.graphIntegrationId : '';
    return html`
      <section class="section"><h3>Dependencies</h3>
        ${item.dependsOn?.length ? html`<ul class="work-links">${item.dependsOn.map(id => {
          const target = this.work.find(row => row.id === id) || this.dependencyReferences[id];
          const state = item.waitingOn?.includes(id) ? target?.status === 'blocked' ? 'Blocked' : target?.status === 'cancelled' ? 'Cancelled' : 'Awaiting completion' : 'Done';
          return html`<li>${this.workLink(id)}<span>${state}</span></li>`;
        })}</ul>` : html`<p>None</p>`}
      </section>
      ${integration || related.length ? html`<section class="section"><h3>Linked work</h3>
        <ul class="work-links">
          ${integration ? html`<li>${this.workLink(integration)}<span>Integration and release</span></li>` : nothing}
          ${related.map(id => html`<li>${this.workLink(id)}</li>`)}
        </ul>
      </section>` : nothing}
    `;
  }
  private controls() {
    const control = this.control;
    if (!control) return nothing;
    const paused = this.pendingControl?.paused ?? control.paused;
    const parallelism = this.pendingControl?.parallelism ?? control.parallelism;
    const action = paused ? 'Resume project work' : 'Pause project work';
    return html`<div class="controls" role="group" aria-label="Project work scheduler">
      <chiso-ui-button class="play" icon-only variant="quiet" accessible-label=${action} title=${action}
        @click=${() => void this.changeControl({paused: !paused})}>${icon(paused ? 'play' : 'pause')}</chiso-ui-button>
      <button class="capacity" type="button" popovertarget="parallel-work"
        title="Work settings" aria-label=${`Work settings, ${control.active} of ${parallelism} running${paused ? ', paused' : ''}`}>
        Work settings ${icon('chevron')}
      </button>
      <div class="parallel" id="parallel-work" popover
        @keydown=${(event: KeyboardEvent) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          (event.currentTarget as HTMLElement).hidePopover();
          this.renderRoot.querySelector<HTMLButtonElement>('.capacity')?.focus();
        }}
        @toggle=${(event: ToggleEvent) => {
          if (event.newState === 'open') {
            (event.target as HTMLElement).querySelector('chiso-ui-range-field')?.focus();
            void this.loadResolveProjects(control);
          }
        }}>
        <h3>Work settings</h3><p>${control.active} of ${parallelism} running</p>
        <chiso-ui-range-field label="Parallel work" .min=${1} .max=${8} .value=${parallelism} unit=" at once"
          min-label="1" max-label="8" @change=${(event: Event) => void this.changeControl({parallelism: (event.target as ChisoUIRangeField).value})}>
        </chiso-ui-range-field>
        <p>Parallelism changes apply to new starts.</p>
        ${this.projectExecutionSettings(control)}
      </div>
    </div>`;
  }

  private async openOwner(id: string, trigger: HTMLElement) {
    const link = new CustomEvent('work-reference-open', {
      bubbles:true, composed:true, cancelable:true, detail:{id, host:this.remoteHost, trigger, ownerOnly:true},
    });
    if (!this.dispatchEvent(link)) return;
    const key = this.refreshKey;
    try {
      const item = await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(id)}`);
      if (key !== this.refreshKey) return;
      const ownerId = item.ownerSessionId;
      const target = {sessionId:ownerId || '', host:this.remoteHost};
      const owner = ownerId ? await readChatReference(target) : undefined;
      if (key !== this.refreshKey) return;
      if (!owner || owner.archived) {
        void this.refresh();
        this.error = 'The current owner chat is unavailable.';
        return;
      }
      openChatReference(this, target);
    } catch (error) {
      if (key === this.refreshKey) this.error = String(error);
    }
  }

  private row(item: WorkItem, group: string) {
    const reference = item.reference || 'Work item';
    const {done,total,skipped,percent:completion} = planCompletion(item.plan);
    const percent = completion === undefined ? '—' : `${completion}%`;
    const planLabel = completion !== undefined ? `${reference} plan: ${percent}, ${done} of ${total} steps done${skipped ? `, ${skipped} skipped` : ''}` : `${reference}: ${!item.plan?.length ? 'No plan steps filed' : skipped === item.plan.length ? 'All plan steps skipped' : 'Plan progress unavailable'}`;
    const preview = this.kickoffProgress(item) || item.blockedReason || item.nextAction || item.progress || item.outcome;
    const status = this.status(item);
    const state = ['In motion', 'Ready to start', 'Finished'].includes(status) || (group === 'waiting' && status === 'Waiting for other work') ? '' : status;
    const project = item.projectIds?.some(id => id !== this.workProjectId) ? this.workProjectName(item) : '';
    const metadata = [state, project].filter(Boolean).join(' · ');
    const owner = item.ownerSessionId && sdkChats.chats.find(chat =>
      chat.id === item.ownerSessionId && (chat.remoteHost || '') === this.remoteHost && !chat.archived);
    return html`<div class="row">
      <chiso-ui-button class="row-detail" variant="quiet" accessible-label=${`Open ${reference}: ${item.title}`} @click=${() => this.openDetail(item)}>
        <span class="row-main">
          <span class="row-ref">${reference}</span><span class="row-title">${item.title}</span>
          ${preview ? html`<span class="row-preview">${preview}</span>` : nothing}
          ${metadata ? html`<span class="row-meta">${metadata}</span>` : nothing}
        </span>
      </chiso-ui-button>
      <span class="row-percent" title=${planLabel}><span aria-hidden="true">${percent}</span><span class="visually-hidden">${planLabel}</span></span>
      ${owner ? renderChatReference({sessionId:owner.id, host:this.remoteHost}, owner.title, {
        variant:'icon', className:'row-owner', label:title => `Open owner chat for ${reference}: ${title}`,
        activate:source => void this.openOwner(item.id, source),
      }) : nothing}
    </div>`;
  }

  private group(title: string, key: string, items: WorkItem[]) {
    if (!items.length) return nothing;
    const open = !this.collapsed[key];
    return html`<section class="group">
      <chiso-ui-button class="group-head" variant="quiet" expandable ?expanded=${open}
        @click=${() => { this.collapsed = {...this.collapsed, [key]: open}; }}>
        <span class="chevron">${icon('chevron')}</span>${title}<span class="count">${items.length}</span>
      </chiso-ui-button>
      ${open ? items.map(item => this.row(item, key)) : nothing}
    </section>`;
  }

  private list() {
    const labels = [...new Set([...this.work.flatMap(item => item.labels || []), ...(this.labelFilter ? [this.labelFilter] : [])])].sort();
    const selected = this.work.filter(item => (!this.labelFilter || item.labels?.includes(this.labelFilter)) && (this.filter === 'all' || (this.filter === 'finished' ? item.status === 'done' || item.status === 'cancelled' : item.status !== 'done' && item.status !== 'cancelled')));
    const attention = selected.filter(item => this.attention(item));
    const other = selected.filter(item => !this.attention(item));
    const motion = other.filter(item => item.status === 'active' || (item.status === 'open' && (item.ownerSessionId || item.dispatch)));
    const ready = other.filter(item => item.status === 'open' && item.readiness === 'ready' && this.goalReady(item) && !item.waitingOn?.length && !item.ownerSessionId && !item.dispatch);
    const waiting = other.filter(item => !motion.includes(item) && !ready.includes(item) && item.status !== 'done' && item.status !== 'cancelled');
    const finished = other.filter(item => item.status === 'done' || item.status === 'cancelled');
    return html`<nav class="filters" aria-label="Work filter">${(['open','all','finished'] as const).map(filter => html`<chiso-ui-button class="filter" variant="quiet" size="small" ?selected=${this.filter === filter} @click=${() => { this.filter = filter; }}>${filter === 'open' ? 'Open' : filter === 'all' ? 'All' : 'Finished'}</chiso-ui-button>`)}${labels.length ? html`<chiso-ui-select class=${`label-filter ${this.labelFilter ? 'label-filter-active' : ''}`} size="small" aria-label="Filter by label" .value=${this.labelFilter} .options=${[{value:"",label:"All labels"},...labels.map(label => ({value:label,label}))]} @change=${(event: Event) => { this.labelFilter = (event.target as ChisoUISelect).value; }}></chiso-ui-select>` : nothing}${this.labelFilter ? html`<chiso-ui-button variant="quiet" size="small" accessible-label=${`Clear label filter: ${this.labelFilter}`} @click=${() => { this.labelFilter = ''; }}>Clear label filter</chiso-ui-button>` : nothing}</nav>${this.group('Needs your attention','attention',attention)}${this.group('In motion','motion',motion)}${this.group('Ready to start','ready',ready)}${this.group('Waiting & blocked','waiting',waiting)}${this.group('Finished','finished',finished)}${!selected.length ? html`<div class="empty"><strong>${this.work.length ? 'Nothing in this view' : 'No work here yet'}</strong><p>${this.work.length ? 'Try another filter.' : 'Ask a chat to capture an item for this project.'}</p></div>` : nothing}`;
  }
  @state() private completing = false;

  private async completeWork(item: WorkItem) {
    if (this.completing) return;
    this.completing = true;
    this.navigationNotice = 'Completing…';
    try {
      const updated = await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(item.id)}/complete`, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({clientRef: crypto.randomUUID(), expectedRevision: item.revision}),
      });
      if (this.detail?.id === item.id) {
        this.closeWorkActions();
        this.detail = updated;
        this.navigationNotice = '';
        this.selectTab('activity');
      }
      void this.refresh();
    } catch (error) {
      this.navigationNotice = String(error);
      void this.refresh();
    } finally {
      this.completing = false;
    }
  }

  private timelineEntry(update: WorkUpdate, item: WorkItem) {
    if (update.comment) {
      const unread = this.unreadComments(item).some(comment => comment.id === update.id);
      const notice = item.commentNotice?.anchorId === update.id ? item.commentNotice.state : '';
      const boundary = item.commentBoundary?.anchorId === update.id ? item.commentBoundary.state : '';
      const source = update.commentSource === 'side-chat' ? 'via side chat' : update.commentSource === 'chat' ? 'via chat' : update.commentSource === 'work-pane' ? 'in Work' : update.commentSource === 'remote-chat' ? 'via remote chat' : '';
      return html`<li><span class="timeline-icon">${icon('chat')}</span><div><time>${this.date(update.at)}</time><strong>Comment from ${this.actor(update.actor)} ${source}</strong><div class="comment-meta"><span class=${`comment-priority ${update.commentPriority === 'high' ? 'high' : ''}`}>${update.commentPriority === 'high' ? 'High priority' : 'Normal priority'}</span><span>${!item.ownerSessionId ? 'Awaiting owner' : unread ? 'Unread by owner' : 'Read by owner'}</span>${notice ? html`<span>Check-comments steer ${notice}</span>` : nothing}${boundary ? html`<span>${boundary === 'pending' ? 'Notice pending for next owner turn' : 'Next-turn notice sent'}</span>` : nothing}</div><p class="comment-body">${update.text}</p></div></li>`;
    }
    const mark = update.status === 'done' || update.status === 'review' || update.goalApproved ? 'check' : update.status === 'blocked' ? 'alert' : update.status === 'active' ? 'play' : update.readiness === 'ready' ? 'flag' : update.linkedSessionId || update.ownerSessionId ? 'chat' : 'clock';
    const title = update.completion ? 'Marked complete by a human' : update.planAfter ? `Plan revised by ${this.actor(update.actor)}` : update.commentReadThrough ? 'Comments marked read' : update.commentNoticeState === 'next-turn-sent' || update.commentNoticeState === 'routine-sent' ? 'Next-turn comment notice delivered' : update.commentNoticeState ? `Check-comments steer ${update.commentNoticeState}` : update.goalApproved ? 'Goal approved' : update.goalCondition ? 'Goal drafted' : update.status === 'done' ? update.completion ? 'Marked complete by a human' : 'Work completed' : update.status === 'blocked' ? 'Blocked' : update.status === 'review' ? 'Ready for review' : update.status === 'active' ? 'Work started' : update.status ? 'Work updated' : update.readiness === 'ready' ? 'Marked ready' : update.readiness === 'held' ? 'Put on hold' : html`Update from ${this.actor(update.actor)}`;
    const body = update.text || update.progress || update.outcome || update.blockedReason || '';
    const summary = update.summary?.trim() || activityPreview(body);
    const expanded = !!body && !update.completion && (!!update.summary && update.summary.trim() !== body.trim() || body.length > 160 || body.includes('\n'));
    const fallback = update.goalCondition ? 'Condition ready for review.' : update.ownerSessionId ? html`Claimed by ${this.chatLink(update.ownerSessionId)}` : update.linkedSessionId ? html`Linked ${this.chatLink(update.linkedSessionId)}` : update.readiness ? `Readiness: ${update.readiness}` : 'Record updated';
    const evidence = update.evidence?.length ? html`<p class="activity-evidence">${update.completion ? 'New verification evidence' : 'Evidence'}: ${update.evidence.join(', ')}</p>` : nothing;
    const content = expanded
      ? html`<p class="activity-summary">${summary}</p><details class="activity-full"><summary>Read full update</summary><div class="activity-markdown">${renderSegments(parseMarkdown(body))}${evidence}</div></details>`
      : body ? html`<div class="activity-markdown">${renderSegments(parseMarkdown(body))}${evidence}</div>`
        : html`<p class="activity-summary">${summary || fallback}</p>${evidence}`;
    const planChange = update.completion ? html`
      ${update.planAfter ? html`<p>Unfinished steps skipped: ${update.planAfter.filter(step => update.planBefore?.some(before => before.id === step.id && before.status !== 'done' && before.status !== 'skipped')).map(step => step.title).join(', ')}</p>` : nothing}
      ${update.completion.resolutions?.map(resolution => html`<p>${item.plan?.find(step => step.id === resolution.id)?.title || resolution.id} · ${resolution.status === 'done' ? 'Done' : 'Skipped'}<br>${resolution.reason}</p>`)}
      ${update.completion.reviewedUnreadComments ? html`<p>Human reviewed comments still unread by the owner.</p>` : nothing}
    ` : update.planAfter ? html`<p>Reason: ${update.planReason}</p><p>Before: ${(update.planBefore || []).map(step => `${step.title} (${step.status})`).join(' · ') || 'No plan'}</p><p>After: ${update.planAfter.map(step => `${step.title} (${step.status})`).join(' · ')}</p>` : update.stepUpdates?.length ? html`<p>Steps: ${update.stepUpdates.map(change => `${change.id} → ${change.status.replace('_',' ')}`).join(' · ')}</p>` : nothing;
    return html`<li><span class="timeline-icon">${icon(mark)}</span><div><time>${this.date(update.at)}</time><strong>${title}</strong>${content}${planChange}</div></li>`;
  }
  @state() private workActionsTrigger?: HTMLButtonElement;

  private closeWorkActions(restoreFocus = false) {
    const trigger = this.workActionsTrigger;
    this.workActionsTrigger = undefined;
    if (restoreFocus) trigger?.focus();
  }

  private onWorkActionsOutsideClick = (event: MouseEvent) => {
    if (!this.workActionsTrigger) return;
    const path = event.composedPath();
    const menu = this.renderRoot.querySelector('.work-actions-menu');
    if (!path.includes(this.workActionsTrigger) && (!menu || !path.includes(menu))) this.closeWorkActions();
  };

  private onWorkActionsKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !this.workActionsTrigger) return;
    event.preventDefault();
    event.stopPropagation();
    this.closeWorkActions(true);
  }

  private renderWorkActions(item: WorkItem) {
    if (item.status === 'done' || item.status === 'cancelled') return nothing;
    const path = this.workChatGoalPath(item);
    const goal = path && this.chatGoal?.path === path && !item.goalReplacement ? this.chatGoal.document : undefined;
    const paused = goal?.humanPaused;
    const goalUnavailable = this.goalSending || this.replacementDraft?.workId === item.id
      || goal?.receipts.some(receipt => receipt.status === 'dispatching')
      || (goal?.humanPaused && goal.appliedRevision !== goal.requestedRevision);

    return html`
      <button type="button" class="work-actions-trigger" aria-haspopup="menu" aria-expanded=${!!this.workActionsTrigger} @click=${(event: MouseEvent) => {
        if (this.workActionsTrigger) this.closeWorkActions(true);
        else this.workActionsTrigger = event.currentTarget as HTMLButtonElement;
      }}>Actions ${icon('chevron')}</button>
      ${popupPresence(this.workActionsTrigger ? html`<chiso-ui-menu class="work-actions-menu" .reference=${this.workActionsTrigger}
        @menu-dismiss=${(event: CustomEvent<{restoreFocus: boolean}>) => {
          event.stopPropagation();
          this.closeWorkActions(event.detail.restoreFocus);
        }}>
        ${goal ? html`
          <chiso-ui-menu-item ?disabled=${goalUnavailable} @click=${() => {
            this.closeWorkActions(true);
            void this.controlWorkChatGoal(paused ? 'resume' : 'pause');
          }}>${icon(paused ? 'play' : 'pause')}${paused ? 'Resume goal' : 'Pause goal'}</chiso-ui-menu-item>
        ` : nothing}
        ${goal ? html`<div role="separator"></div>` : nothing}
        <chiso-ui-menu-item ?disabled=${this.completing || !Array.isArray(item.updates)} @click=${() => {
          this.closeWorkActions(true);
          void this.completeWork(item);
        }}>${icon('check')}${this.completing ? 'Completing…' : 'Mark complete'}</chiso-ui-menu-item>
      </chiso-ui-menu>` : nothing)}
    `;
  }

  private detailView() {
    const item = this.detail;
    if (!item) return nothing;
    const watchHost=this.remoteHost, watchProject=this.workProjectId;
    const planSteps = item.plan || [];

    const updates = [...(item.updates || [])].reverse();
    const unreadCount = item.ownerSessionId ? this.unreadComments(item).length : 0;
    const state = this.status(item);
    const observedGoal = item.goalObservation;
    const goalDiffers = observedGoal?.state !== (item.status === 'done' ? 'complete' : item.status);
    const stateClass = item.status === 'blocked' ? 'blocked' : item.status === 'done' ? 'done' : item.waitingOn?.length ? 'waiting' : '';
    const move = this.kickoffProgress(item) || (item.status === 'blocked' ? item.blockedReason : '') || item.nextAction || item.blockedReason;
    const tab = this.selectedTab;
    const owner = item.ownerSessionId;
    const project = this.workProjectName(item);
    return html`<article class="detail-view">
      <header class="detail-header">
        ${this.workProjectId ? html`<chiso-ui-button class="back" variant="quiet" size="small" accessible-label="Back to work" @click=${() => { this.closeWorkActions(); this.detail = undefined; this.githubPublishOpen = false; }}>${icon('back')}Work</chiso-ui-button>` : nothing}
        <div class="project detail-project"><span class="project-name" title=${project}>${project}</span></div>
        ${owner ? this.chatLink(owner, true) : nothing}
      </header>
      <div class="detail-identity" @keydown=${this.onWorkActionsKeydown}>
        ${item.reference ? html`<span class="work-reference">${item.reference}</span>` : nothing}
        <div class=${`status ${stateClass}`}>${icon(this.statusIcon(item))}${state}</div>
        <chiso-work-watch .hostId=${this.remoteHost} .projectId=${this.workProjectId} .workId=${item.id} .scopeIsCurrent=${()=>this.isConnected && this.remoteHost===watchHost && this.workProjectId===watchProject}></chiso-work-watch>
        ${this.renderWorkActions(item)}
        ${this.remoteHost ? html`<span class="work-reference-host">on ${this.remoteHost}</span>` : nothing}
      </div>
      <h2>${item.title}</h2>
      ${this.graphProgress(item)}
      ${this.navigationNotice ? html`<p role="status">${this.navigationNotice}</p>` : nothing}
      ${item.completionGate ? html`<p><strong>Automatic completion</strong> · ${item.completionGate}</p>` : nothing}
      ${item.labels?.length ? html`<nav class="tags" aria-label="Work labels">${[...new Set(item.labels)].map(label => html`<chiso-ui-button class="tag" size="small" accessible-label=${`Show work labeled ${label}`} ?disabled=${!this.workProjectId && !item.projectIds?.length} @click=${() => this.showLabel(label, item)}>${label}</chiso-ui-button>`)}</nav>` : nothing}
      <div class="detail-tabs" role="tablist" aria-label="Work item details">
        ${detailTabs.map(entry => html`<chiso-ui-button id=${`work-tab-${entry.id}`} class="detail-tab" variant="quiet" control-role="tab" controls="work-detail-panel" ?tab-selected=${tab === entry.id} ?tab-stop=${tab === entry.id} @click=${() => this.selectTab(entry.id)} @keydown=${(event: KeyboardEvent) => this.onDetailTabKeydown(event, entry.id)}>${entry.label}</chiso-ui-button>`)}
      </div>
      <div id="work-detail-panel" class="detail-panel" role="tabpanel" aria-labelledby=${`work-tab-${tab}`} tabindex="0">
      ${tab === 'overview' ? html`
        <div class="overview">
          ${item.status !== 'done' && (move || unreadCount) ? html`<section class="section">
            ${move ? html`<h3>${item.status === 'blocked' ? 'What is needed' : 'Next move'}</h3><p>${move}</p>` : nothing}
            ${unreadCount ? html`<chiso-ui-button variant="quiet" size="small" @click=${() => this.selectTab('activity')}>Read ${unreadCount} unread ${unreadCount === 1 ? 'comment' : 'comments'}</chiso-ui-button>` : nothing}
          </section>` : nothing}
          ${item.outcome ? html`<section class="section"><h3>Outcome</h3><p>${item.outcome}</p></section>` : nothing}
          ${this.githubPublication(item)}
          <chiso-work-goal-review compact .item=${item} .remoteHost=${this.remoteHost} @work-goal-updated=${(event:CustomEvent<WorkItem>) => { this.detail=event.detail; void this.refresh(); }}></chiso-work-goal-review>
          ${observedGoal && (goalDiffers || observedGoal.summary) ? html`<p>
            ${goalDiffers ? `Last observed chat goal: ${observedGoal.state}` : nothing}${goalDiffers && observedGoal.summary ? ' · ' : nothing}${observedGoal.summary}
          </p>` : nothing}
          ${this.renderWorkChatGoal(item)}
          ${item.source ? html`<section class="section"><h3>Origin</h3><p>${item.source}</p></section>` : nothing}
        </div>
      ` : tab === 'sessions' ? html`
        <section class="section"><h3>Sessions</h3>
          <dl class="session-roles">
            <dt>Creator</dt><dd>${this.actor(item.createdBy)}</dd>
            <dt>Owner</dt><dd>${owner ? this.chatLink(owner) : 'Unassigned'}</dd>
            <dt>Reviewer</dt><dd>${item.reviewerSessionId ? this.chatLink(item.reviewerSessionId) : 'None assigned'}</dd>
            <dt>Linked chats</dt><dd>${item.sessionIds?.length ? item.sessionIds.map(id => this.chatLink(id)) : 'None linked'}</dd>
          </dl>
        </section>
        ${this.dependencies(item)}
      ` : tab === 'execution' ? html`
        ${this.renderExecution(item)}
        <section class="section"><h3>Worker agent</h3>${(item.status === 'open' || item.status === 'blocked') && !item.ownerSessionId && !item.dockerRun && (!item.dispatch || item.dispatch.state === 'failed') ? html`<chiso-ui-select label="Work harness" .value=${item.harness || ''} .options=${[{value:'',label:'AI default at dispatch'},...workHarnesses.map(harness => ({value:harness,label:harness})), ...(item.harness && !workHarnesses.includes(item.harness) ? [{value:item.harness,label:item.harness === 'amplifier' ? 'Amplifier (legacy)' : item.harness}] : [])]} ?disabled=${this.harnessSaving} @change=${(event: Event) => void this.changeHarness(item, (event.target as ChisoUISelect).value)}></chiso-ui-select><p>The selected agent must be available and able to run this Work goal.</p>` : html`<p>${item.harness ? `Selected on item: ${item.harness}` : 'AI default at dispatch'}${item.dispatch?.choiceSource ? ` · source: ${item.dispatch.choiceSource}` : ''}</p>`}</section>
        ${item.dispatch ? html`<section class="section"><h3>Dispatch</h3><p>${item.dispatch.state === 'starting' ? 'Checking kickoff delivery' : item.dispatch.state}${item.dispatch.sessionId ? html` · ${this.chatLink(item.dispatch.sessionId)}` : nothing}${item.dispatch.choiceSource ? ` · ${item.dispatch.choiceSource}` : ''}</p>${item.dispatch.selectionReason ? html`<p>${item.dispatch.selectionReason}</p>` : nothing}${item.dispatch.configuration ? html`<p>${item.dispatch.configuration.harness} · ${item.dispatch.configuration.provider || 'none'} · bundle ${item.dispatch.configuration.bundle || 'none'} · model ${item.dispatch.configuration.model || 'none'} · effort ${item.dispatch.configuration.effort || 'none'}</p>` : nothing}${item.dispatch.goalMode ? html`<p>Goal control: ${item.dispatch.goalMode === 'muxterm-work' ? 'Chiso-owned Work goal' : 'Native agent goal'}</p>` : nothing}${item.dispatch.detail ? html`<p>${item.dispatch.detail}</p>` : nothing}</section>` : nothing}
      ` : tab === 'plan' ? html`
        ${move && item.status !== 'done' ? html`<section class=${`next ${item.status === 'blocked' ? 'blocked' : ''}`}><h3>${item.status === 'blocked' ? 'What is needed' : 'Next move'}</h3><p>${move}</p></section>` : nothing}
        ${renderWorkPlan(planSteps)}
        ${item.progress ? html`<section class="section"><h3>Where things stand</h3><p>${item.progress}</p></section>` : nothing}
        ${item.planProtocol ? html`<section class="section"><h3>Update protocol</h3><p>${item.planProtocol}</p></section>` : nothing}
      ` : html`
        <section class="section"><h3>Recent activity</h3>${unreadCount ? html`<div class="comment-attention"><strong>${unreadCount} unread ${unreadCount === 1 ? 'comment' : 'comments'} for the owner</strong><chiso-ui-button variant="secondary" ?disabled=${this.ackSending} @click=${() => void this.acknowledgeComments(item)}>${this.ackSending ? 'Marking…' : 'Mark comments read'}</chiso-ui-button></div>` : nothing}<ol class="timeline">${updates.length ? updates.map(update => this.timelineEntry(update, item)) : html`<li><span class="timeline-icon">${icon('work')}</span><div><time>${this.date(item.createdAt)}</time><strong>Added to work</strong><p>${item.source || 'Created for this project.'}</p></div></li>`}</ol><div class="comment-form"><chiso-ui-text-area label="Add a comment" .value=${this.commentDraft} .rows=${4} placeholder="Coordinate on this Work item" @input=${(event: Event) => { this.commentDraft = (event.target as ChisoUITextArea).value; }}></chiso-ui-text-area><div class="comment-priority-field"><span>Delivery</span><chiso-ui-select aria-label="Comment delivery priority" .value=${this.commentPriority} .options=${[{value:'normal',label:'Normal · next owner update'}, {value:'high',label:'High · check-comments steer'}]} @change=${(event: Event) => { this.commentPriority = (event.target as ChisoUISelect).value as 'normal' | 'high'; }}></chiso-ui-select></div><chiso-ui-button variant="primary" ?disabled=${!this.commentDraft.trim() || this.commentSending} @click=${() => void this.postComment()}>${this.commentSending ? 'Posting…' : 'Post comment'}</chiso-ui-button></div></section>
        <div class="facts"><span>Created ${this.date(item.createdAt)}</span><span>Updated ${this.date(item.updatedAt)}</span></div>
      `}
      </div>
    </article>`;
  }
  @state() private githubPublishOpen = false;
  @state() private githubPublishing = false;
  @state() private githubPublishError = '';
  @state() private githubPublishFor = '';

  private async publishGitHub(item: WorkItem, result: boolean) {
    if (this.githubPublishing) return;
    const repository = this.renderRoot.querySelector<ChisoUITextField>('.github-publish-repo')?.liveValue.trim() ?? '';
    const [owner, repo] = repository.split('/');
    const assignee = this.renderRoot.querySelector<ChisoUITextField>('.github-publish-assignee')?.liveValue.trim() ?? '';
    this.githubPublishFor = item.id;
    this.githubPublishError = '';
    if (!result && !/^[a-z0-9_.-]{1,100}\/[a-z0-9_.-]{1,100}$/i.test(repository)) {
      this.githubPublishError = 'Enter a GitHub repository as owner/repo.';
      return;
    }
    this.githubPublishing = true;
    try {
      const updated = await this.request<WorkItem>(`/api/sdk-work/${encodeURIComponent(item.id)}/github-${result ? 'result' : 'publish'}`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({owner, repo, assignee}),
      });
      if (this.detail?.id === item.id) {
        this.detail = updated;
        if (!result) {
          this.githubPublishOpen = false;
          await this.updateComplete;
          this.renderRoot.querySelector<HTMLElement>('.github-issue-link')?.focus();
        }
      }
      void this.refresh();
    } catch (error) {
      this.githubPublishError = (error as Error).message;
    } finally {
      this.githubPublishing = false;
    }
  }

  private toggleGitHubPublication(open: boolean) {
    this.githubPublishOpen = open;
    this.githubPublishError = '';
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(open ? '.github-publish-repo' : '#work-github-publish')?.focus());
  }

  private githubPublication(item: WorkItem) {
    if (this.remoteHost) return nothing;
    const source = item.githubSource;
    return html`<section aria-label="GitHub publication">
      <div class="github-row">
        <h3>${icon('github')} GitHub issue</h3>
        ${source ? html`<a class="github-issue-link" target="_blank" rel="noopener noreferrer" href=${`https://github.com/${source.owner}/${source.repo}/issues/${source.number}`}>${source.owner}/${source.repo}#${source.number}</a>`
          : html`<chiso-ui-button id="work-github-publish" variant="quiet" expandable ?expanded=${this.githubPublishOpen} controls="work-github-form" ?disabled=${this.githubPublishing} @click=${() => this.toggleGitHubPublication(!this.githubPublishOpen)}>Publish… ${icon('chevron')}</chiso-ui-button>`}
      </div>
      ${source ? html`
        ${item.githubResultUrl ? html`<p><a target="_blank" rel="noopener noreferrer" href=${item.githubResultUrl}>View published result</a></p>`
          : item.status === 'done' ? html`<chiso-ui-button variant="secondary" ?disabled=${this.githubPublishing}
              @click=${() => void this.publishGitHub(item, true)}>Publish result</chiso-ui-button>` : nothing}
      ` : this.githubPublishOpen ? html`
        <form id="work-github-form" class="github-panel" aria-label="Publish to GitHub"
          @submit=${(event:SubmitEvent) => { event.preventDefault(); void this.publishGitHub(item, false); }}
          @keydown=${(event:KeyboardEvent) => {
            if (event.key === 'Escape' && !this.githubPublishing) {
              event.stopPropagation();
              this.toggleGitHubPublication(false);
            } else if (event.key === 'Enter' && event.target instanceof HTMLElement && event.target.matches('chiso-ui-text-field')) {
              event.preventDefault();
              void this.publishGitHub(item, false);
            }
          }}>
          <h3>Publish to GitHub</h3>
          <chiso-ui-text-field class="github-publish-repo" label="Repository" placeholder="owner/repo" .value=${this.githubRepo} ?disabled=${this.githubPublishing}></chiso-ui-text-field>
          <chiso-ui-text-field class="github-publish-assignee" label="Assignee (optional)" placeholder="GitHub username" ?disabled=${this.githubPublishing}></chiso-ui-text-field>
          ${this.githubPublishFor === item.id && this.githubPublishError ? html`<p role="alert">${this.githubPublishError}</p>` : nothing}
          <div class="github-actions">
            <chiso-ui-button variant="secondary" ?disabled=${this.githubPublishing} @click=${() => this.toggleGitHubPublication(false)}>Cancel</chiso-ui-button>
            <chiso-ui-button variant="primary" type="submit" ?disabled=${this.githubPublishing}
              @click=${(event:Event) => { event.preventDefault(); void this.publishGitHub(item, false); }}>${this.githubPublishing ? 'Publishing…' : 'Publish issue'}</chiso-ui-button>
          </div>
        </form>
      ` : nothing}
      ${source && this.githubPublishFor === item.id && this.githubPublishError ? html`<p role="alert">${this.githubPublishError}</p>` : nothing}
    </section>`;
  }

  @state() private githubRepo = '';
  @state() private githubError = '';
  @state() private githubSyncing = false;
  @state() private inboxSources:InboxSource[] = [];
  @state() private inboxHistory = false;
  @state() private inboxEditing:Partial<InboxSource> | undefined;
  @state() private githubStarting?: number;

  async showInbox(sourceId = '') {
    this.detail=undefined;
    this.workTab='github';
    await this.loadInbox();
    await this.updateComplete;
    const source=sourceId ? this.renderRoot.querySelector<HTMLElement>(`[data-inbox-source="${CSS.escape(sourceId)}"]`) : undefined;
    if(source) { source.tabIndex=-1; source.scrollIntoView({block:'nearest'}); source.focus({preventScroll:true}); }
  }

  private async loadInbox() {
    const key = this.refreshKey;
    const result = await this.request<{sources:InboxSource[]}>(`/api/work-inbox?project_id=${encodeURIComponent(this.workProjectId)}`);
    if (key !== this.refreshKey) return;
    this.inboxSources = result.sources;
  }
  @state() private inboxActions?: {sourceId:string; trigger:HTMLElement};

  private closeInboxActions(restoreFocus = false) {
    const trigger = this.inboxActions?.trigger;
    this.inboxActions = undefined;
    if (restoreFocus) trigger?.focus();
  }
  private onInboxActionsOutsideClick = (event:MouseEvent) => {
    if (!this.inboxActions) return;
    const path = event.composedPath();
    const menu = this.renderRoot.querySelector('.inbox-source-menu');
    if (!path.includes(this.inboxActions.trigger) && (!menu || !path.includes(menu))) this.closeInboxActions();
  };
  private async focusInboxSource(sourceId = '') {
    await this.updateComplete;
    const trigger = sourceId ? this.renderRoot.querySelector<HTMLElement>(`[data-inbox-source="${CSS.escape(sourceId)}"] .inbox-more`) : null;
    (trigger ?? this.renderRoot.querySelector<HTMLElement>('.inbox-add'))?.focus();
  }
  private cancelInboxEdit() {
    const sourceId = this.inboxEditing?.id;
    this.inboxEditing = undefined;
    void this.focusInboxSource(sourceId);
  }
  private inboxSourceControls(source:InboxSource) {
    const open = this.inboxActions?.sourceId === source.id;
    return html`<div class="inbox-actions">
      <chiso-ui-button variant="quiet" icon-only accessible-label=${`Refresh ${source.repository}`} tooltip="Refresh" ?disabled=${this.githubSyncing} @click=${() => void this.inboxSourceAction(source)}>${icon('refresh')}</chiso-ui-button>
      <chiso-ui-button class="inbox-more" variant="quiet" icon-only accessible-label=${`Actions for ${source.repository}`} tooltip="Source actions" haspopup="menu" .expanded=${open}
        @keydown=${(event:KeyboardEvent) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            this.inboxActions = {sourceId:source.id,trigger:event.currentTarget as HTMLElement};
          }
        }} @click=${(event:Event) => {
          if (open) this.closeInboxActions(true);
          else this.inboxActions = {sourceId:source.id,trigger:event.currentTarget as HTMLElement};
        }}>${icon('more')}</chiso-ui-button>
      ${popupPresence(open ? html`<chiso-ui-menu class="inbox-source-menu" label=${`Actions for ${source.repository}`} .reference=${this.inboxActions!.trigger}
        @menu-dismiss=${(event:CustomEvent<{restoreFocus:boolean}>) => {event.stopPropagation();this.closeInboxActions(event.detail.restoreFocus);}}>
        <chiso-ui-menu-item ?disabled=${this.githubSyncing} @click=${() => {this.closeInboxActions();this.editInbox(source);}}>${icon('edit')}Edit</chiso-ui-menu-item>
        <chiso-ui-menu-item tone="danger" ?disabled=${this.githubSyncing} @click=${() => {this.closeInboxActions(true);void this.inboxSourceAction(source,true);}}>${icon('remove')}Remove</chiso-ui-menu-item>
      </chiso-ui-menu>` : nothing)}
    </div>`;
  }
  private editInbox(source?:InboxSource) {
    this.inboxEditing = source ? {...source} : {repository:this.githubRepo, labels:'chiso:work', account:'', assignee:'', claimLabel:''};
    this.githubError = '';
    void this.updateComplete.then(() => this.renderRoot.querySelector<ChisoUITextField>('.inbox-repository')?.focus());
  }
  private async saveInbox() {
    if (this.githubSyncing || !this.inboxEditing) return;
    const key = this.refreshKey;
    this.githubSyncing = true;
    try {
      const read = (name:string) => this.renderRoot.querySelector<ChisoUITextField>(`.inbox-${name}`)?.liveValue.trim() ?? '';
      const saved = await this.request<InboxSource>('/api/work-inbox', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        id:this.inboxEditing.id,revision:this.inboxEditing.revision,provider:'github',projectId:this.workProjectId,repository:read('repository'),labels:read('labels'),account:read('account'),assignee:read('assignee'),claimLabel:read('claim'),
      })});
      if (key !== this.refreshKey) return;
      this.inboxEditing = undefined;
      this.githubError = '';
      notifyWorkInbox(this,{projectId:this.workProjectId,kind:'inbox.source-saved',id:`inbox.source-saved:${saved.id}:${saved.revision}`,sourceId:saved.id,message:`${saved.repository} saved`,severity:'success'});
      await this.loadInbox();
      await this.focusInboxSource(saved.id);
    } catch(error) { if (key === this.refreshKey) this.githubError = (error as Error).message; }
    finally { if (key === this.refreshKey) this.githubSyncing = false; }
  }
  private async inboxSourceAction(source:InboxSource,remove = false) {
    if (this.githubSyncing) return;
    const key = this.refreshKey;
    this.githubSyncing = true;
    try {
      await this.request(remove ? `/api/work-inbox/${source.id}?revision=${source.revision}` : `/api/work-inbox/${source.id}/refresh`,{method:remove ? 'DELETE' : 'POST'});
      if (key !== this.refreshKey) return;
      if (remove) notifyWorkInbox(this,{projectId:this.workProjectId,kind:'inbox.source-removed',sourceId:source.id,message:`${source.repository} disconnected. Imported Work is retained.`,severity:'success'});
      await this.loadInbox();
      this.githubError = '';
      if (remove) await this.focusInboxSource();
    } catch(error) { if (key === this.refreshKey) this.githubError = (error as Error).message; }
    finally { if (key === this.refreshKey) this.githubSyncing = false; }
  }
  private async inboxItemAction(source:InboxSource,entry:InboxEntry,action:'start'|'claim'|'return') {
    if (this.githubStarting !== undefined) return;
    const key = this.refreshKey;
    this.githubStarting = entry.issue.id;
    try {
      const result = await this.request<{work?:WorkItem;claimError?:string}>(`/api/work-inbox/${source.id}/items/${entry.issue.id}/${action}`,{method:'POST'},false);
      if (key !== this.refreshKey) return;
      if (action === 'return') notifyWorkInbox(this,{projectId:this.workProjectId,kind:'inbox.returned',sourceId:source.id,issueId:entry.issue.id,message:'Returned to Inbox. Existing Work and GitHub labels are retained.',severity:'success'});
      else if (result.work) notifyWorkInbox(this,result.claimError
        ? {projectId:this.workProjectId,kind:'inbox.claim-failed',sourceId:source.id,workId:result.work.id,message:result.claimError,severity:'error'}
        : {projectId:this.workProjectId,kind:'inbox.handoff',sourceId:source.id,workId:result.work.id,message:`Linked to ${result.work.reference || 'Work'}`,severity:'success'});
      await this.loadInbox();
      void this.refresh();
      this.githubError = result.claimError || '';
    } catch(error) {
      if (key === this.refreshKey) {
        this.githubError = (error as Error).message;
        if(!isManagedRequestError(error)) notifyWorkInbox(this,{projectId:this.workProjectId,kind:'inbox.error',sourceId:source.id,message:this.githubError,severity:'error'});
        // Reconcile a lost admission response from durable Work identity.
        await this.loadInbox().catch(() => {});
      }
    } finally { this.githubStarting = undefined; }
  }
  private githubInbox() {
    const draft = this.inboxEditing;
    const count = this.inboxSources.reduce((n,source) => n + source.items.filter(item => item.incoming).length,0);
    const visibleCount = this.inboxSources.reduce((n,source) => n + source.items.filter(item => this.inboxHistory ? !item.incoming : item.incoming).length,0);
    return html`<section class="section github-sync" aria-label="Inbox">
      <div class="inbox-heading"><div><h3>Inbox${count ? html`<span class="inbox-count" aria-label=${`${count} incoming issues`}>${count}</span>` : nothing}</h3></div>
        <chiso-ui-button class="inbox-add" variant="secondary" @click=${() => this.editInbox()}>Add source</chiso-ui-button></div>
      <div class="filters" aria-label="Inbox disposition">
        <chiso-ui-button variant="quiet" toggle .pressed=${!this.inboxHistory} @click=${() => {this.inboxHistory=false;}}>Incoming</chiso-ui-button>
        <chiso-ui-button variant="quiet" toggle .pressed=${this.inboxHistory} @click=${() => {this.inboxHistory=true;}}>Processed</chiso-ui-button>
      </div>
      ${draft ? html`<form class="inbox-editor" aria-label="GitHub source" @submit=${(event:SubmitEvent) => {event.preventDefault();void this.saveInbox();}}>
        <h3>${draft.id ? 'Edit source' : 'Add GitHub source'}</h3>
        <chiso-ui-text-field class="inbox-repository" label="Repository" placeholder="owner/repo" .value=${draft.repository || ''} ?disabled=${this.githubSyncing}></chiso-ui-text-field>
        <chiso-ui-text-field class="inbox-labels" label="Labels (comma separated)" .value=${draft.labels || ''} ?disabled=${this.githubSyncing}></chiso-ui-text-field>
        <chiso-ui-text-field class="inbox-account" label="GitHub account (optional)" placeholder="Active Connections account" .value=${draft.account || ''} ?disabled=${this.githubSyncing}></chiso-ui-text-field>
        <chiso-ui-text-field class="inbox-assignee" label="Assignee (optional)" placeholder="Username, * for assigned, none for unassigned" .value=${draft.assignee || ''} ?disabled=${this.githubSyncing}></chiso-ui-text-field>
        <chiso-ui-text-field class="inbox-claim" label="Acknowledgment label (optional)" placeholder="muxterm:claimed" .value=${draft.claimLabel || ''} ?disabled=${this.githubSyncing}></chiso-ui-text-field>
        <p>Start work links one local Work. An optional GitHub label signals handoff to teammates; it does not reserve exclusive ownership.</p>
        <div class="inbox-actions"><chiso-ui-button type="submit" variant="primary" ?disabled=${this.githubSyncing} @click=${(event:Event) => {event.preventDefault();void this.saveInbox();}}>Save source</chiso-ui-button><chiso-ui-button variant="quiet" ?disabled=${this.githubSyncing} @click=${this.cancelInboxEdit}>Cancel</chiso-ui-button></div>
      </form>` : nothing}
      ${this.githubError ? html`<p class="error" role="alert">${this.githubError}</p>` : nothing}
      ${!this.inboxSources.length ? html`<div class="empty"><strong>No sources yet</strong>Add a GitHub repository to collect incoming work for this project.</div>` : nothing}
      ${this.inboxSources.map(source => {
        const items = source.items.filter(entry => this.inboxHistory ? !entry.incoming : entry.incoming);
        return html`<section class="inbox-source" data-inbox-source=${source.id} aria-label=${source.repository}>
          <div class="inbox-heading"><div><h3>${source.repository}</h3>
            ${source.labels || source.assignee ? html`<p class="inbox-context">${[source.labels ? `Labels: ${source.labels}` : '',source.assignee ? `Assignee: ${source.assignee}` : ''].filter(Boolean).join(' · ')}</p>` : nothing}</div>
            ${this.inboxSourceControls(source)}</div>
          <details class="inbox-sync">
            <summary title="Source details">${source.lastSync && !source.lastSync.startsWith('0001') ? `Synced ${this.date(source.lastSync)}` : 'Waiting for first sync'}</summary>
            <dl><dt>Account</dt><dd>${source.account || 'Active GitHub account'}</dd>
              <dt>Requests</dt><dd>${source.requests}</dd><dt>Unchanged</dt><dd>${source.notModified}</dd>
              <dt>Next retrieval</dt><dd>${source.nextSync && !source.nextSync.startsWith('0001') ? new Date(source.nextSync).toLocaleString() : 'Scheduled'}</dd></dl>
            <p>Refresh respects the shared rate budget.</p>
          </details>
          ${source.error ? html`<p class="error" role="alert" aria-live="off" data-notification-managed>${source.error}. Cached items are retained.</p>` : nothing}
          ${items.length ? html`<ul class="inbox-items">${items.map(entry => html`<li>
            <div class="inbox-issue"><a target="_blank" rel="noopener noreferrer" href=${`https://github.com/${source.repository}/issues/${entry.issue.number}`}>#${entry.issue.number} ${entry.issue.title}</a>
              <small>${entry.issue.assignees.map(person => person.login).join(', ') || 'Unassigned'}${!entry.present ? ' · No longer matches this source' : entry.issue.state === 'closed' ? ' · Closed on GitHub' : ''}</small>
              ${entry.work ? html`<chiso-ui-button class="inbox-work-link" variant="quiet" size="small" @click=${() => void this.request<WorkItem>(`/api/sdk-work/${entry.work!.id}`).then(item => this.openDetail(item)).catch(error => {this.githubError=String(error);})}>${entry.work.reference || 'View Work'} · ${entry.work.status}</chiso-ui-button><small>${entry.claim === 'upstream' ? `GitHub acknowledged with ${source.claimLabel || 'label'}` : entry.claim === 'failed' ? 'Local handoff · GitHub acknowledgment failed' : 'Local handoff'} · Shared ownership is not exclusive</small>` : nothing}
              ${entry.claimError ? html`<p class="error" role="alert">${entry.claimError}</p>` : nothing}
            </div>
            <div class="inbox-actions">${entry.incoming ? html`<chiso-ui-button variant="secondary" size="small" ?disabled=${this.githubStarting !== undefined} @click=${() => void this.inboxItemAction(source,entry,'start')}>${this.githubStarting === entry.issue.id ? 'Starting…' : entry.work ? 'Use linked Work' : 'Start work'}</chiso-ui-button>` : html`<chiso-ui-button variant="quiet" size="small" ?disabled=${this.githubStarting !== undefined || entry.issue.state === 'closed' || !entry.present} @click=${() => void this.inboxItemAction(source,entry,'return')}>Return to Inbox</chiso-ui-button>`}
              ${entry.work && source.claimLabel && entry.claim !== 'upstream' ? html`<chiso-ui-button variant="secondary" size="small" ?disabled=${this.githubStarting !== undefined || !entry.present} @click=${() => void this.inboxItemAction(source,entry,'claim')}>${entry.claim === 'failed' ? 'Retry acknowledgment' : 'Acknowledge on GitHub'}</chiso-ui-button>` : nothing}</div>
          </li>`)}</ul>` : nothing}
        </section>`;
      })}
      ${this.inboxSources.length && !visibleCount ? html`<p class="inbox-empty">${this.inboxHistory ? 'No processed issues yet.' : 'No incoming issues.'}</p>` : nothing}
      ${this.inboxHistory && visibleCount ? html`<p>Reopening an issue on GitHub keeps its Work link and processed disposition. Return it to Inbox explicitly to revisit it. A failed or canceled worker remains linked here for recovery in Work.</p>` : nothing}
    </section>`;
  }

  private workNavigation() {
    if (this.remoteHost) return this.list();
    return html`<nav class="work-tabs" aria-label="Work views">
      <chiso-ui-button variant="quiet" ?selected=${this.workTab === 'local'} @click=${() => { this.workTab = 'local'; }}>Local work</chiso-ui-button>
      <chiso-ui-button variant="quiet" ?selected=${this.workTab === 'github'} @click=${() => { this.workTab = 'github'; void this.loadInbox().catch(error => { this.githubError = String(error); }); }}>Inbox</chiso-ui-button>
    </nav>
    ${this.workTab === 'github' ? this.githubInbox() : this.list()}`;
  }

  override render() {
    const project = this.projectName();
    return html`<div class=${this.detail ? 'wrap detail-wrap' : 'wrap'}><div class="top"><div>${this.detail ? nothing : html`<h2>Work</h2><div class="project">${icon('folder')}<span class="project-name" title=${project}>${project}</span></div>`}</div>${this.detail ? nothing : this.controls()}</div>${!this.workProjectId && !this.detail && this.workTab !== 'github' ? html`<div class="empty"><strong>Choose a project to see its work.</strong></div>` : this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}${this.detail ? this.detailView() : this.workProjectId ? this.workNavigation() : nothing}</div>`;
  }
}

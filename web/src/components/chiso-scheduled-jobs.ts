import { Archive, CalendarClock, Ellipsis, History, Pause, Pencil, Play, Zap } from 'lucide';
import { icon } from '../lib/icons.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { renderChatReference } from '../lib/chat-reference.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';
import { sdkChats, type SDKChat } from '../lib/sdk-chats.js';
import { requestPhoneJobAccess, type PhoneJobAccess, type PhoneTrigger, type PhoneEvent } from '../lib/native-phone-jobs.js';
import '../ui/button.js';
import '../ui/menu.js';
import { buttonGroupStyles } from '../ui/button-group.js';
import '../ui/dialog.js';
import '../ui/feedback.js';
import '../ui/nav-item.js';
import '../ui/page-intro.js';
import '../ui/screen-header.js';
import '../ui/select.js';
import '../ui/status-badge.js';
import '../ui/switch.js';
import '../ui/text-area.js';
import '../ui/text-field.js';
import type { ChisoUISwitch } from '../ui/switch.js';
import type { ChisoUISelect } from '../ui/select.js';
import type { ChisoUITextArea } from '../ui/text-area.js';
import type { ChisoUITextField } from '../ui/text-field.js';

type WorkTrigger = { events:string[]; projectIds?:string[]; labels?:string[] };
type WorkEvent = { workId:string; type:string; revision:number; title:string; summary?:string; blockedReason?:string; outcome?:string; projectIds:string[]; labels:string[] };
type SignalEvent = {id:string;type:string;source:string;subject:string;time:string;data:unknown;jobid:string;runid:string;detectorversion:number;detectorsha256:string;sequence:number};
type SignalTrigger = {sourceJobIds:string[];types:string[];subjects?:string[];predicates?:unknown[];predicatesJson?:string;replay?:boolean;replayKey?:string;id?:string;since?:string};
type CommandDefinition = {delivery?:string;version:number;observer:{executable:string;args:string[];timeoutSeconds:number;maxOutputBytes:number;outputContract?:string};artifact?:{name:string;version:number;source:string;sha256?:string};projection:{format:string;paths?:string[];sortArrays?:boolean;identityPath?:string};mode:string;predicate?:{op:string;path:string;value?:unknown;values?:unknown[]};continuous:boolean;ignoreInitialMatch?:boolean;intervalSeconds:number};
type Watch = {lastSignalJson?:string;signalCount?:number;lastSignal?:SignalEvent;conditionValueJson?:string;command?:CommandDefinition;commandState?:{baseline?:{at:string;digest:string};sequence:number;lastError?:string};executionDirectory?:string;credentialContext?:string;sourceUrl:string;condition:string;state:string;checks:number;requests:number;agentInvocations:number;last?:{head:string;state:string;summary:string;at:string}};
type Job = { phoneTrigger?:PhoneTrigger;signalTrigger?:SignalTrigger;signalState?:string;signalReceipts?:number;watch?:Watch; id:string; chatId:string; sessionMode?:string; name:string; brief:string; revision:number; schedule:string; scheduleLabel?:string; timezone:string; workTrigger?:WorkTrigger; knowledgeTrigger?:{projectId:string}; enabled:boolean; archivedAt?:string; nextRun?:string; activeRunId?:string; lastRunId?:string; latestRun?:Run; createdAt:string };
type Log = { at:string; kind:string; message:string };
type Run = { phoneEvent?:PhoneEvent;signalReaction?:{subscriptionId:string;event:SignalEvent;eventJson?:string};acceptedAt?:string;id:string; jobId:string; chatId:string; trigger:string; scheduledAt?:string; workEvent?:WorkEvent; knowledgeChange?:{revision:number; causeType:string; causeId:string}; revision:number; status:string; startedAt:string; finishedAt?:string; summary?:string; logs?:Log[] };
function runLabel(run:Run):string { return run.phoneEvent ? run.phoneEvent.type==='notification.received' ? `Notification · ${run.phoneEvent.notification?.appName || run.phoneEvent.notification?.packageName || ''}` : `${run.phoneEvent.type==='location.enter'?'Arrived at':'Left'} ${run.phoneEvent.location?.name || 'place'}` : run.signalReaction ? `Signal · ${run.signalReaction.event.type}` : run.workEvent ? `Work ${run.workEvent.type} · ${run.workEvent.title}` : run.trigger === 'knowledge' ? 'Project knowledge change' : run.trigger === 'manual' ? 'Manual' : 'Scheduled'; }
function timeLabel(value?: string): string { return value && !value.startsWith('0001-') ? new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}) : '—'; }
function naturalSchedule(input: string): string {
  const phrase = input.trim().toLowerCase();
  if (phrase === 'every hour' || phrase === 'hourly') return '0 * * * *';
  if (phrase === 'every day' || phrase === 'daily') return '0 9 * * *';
  const match = /^(every day|daily|weekdays|every weekday) at (\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(phrase);
  if (!match) return input.trim();
  let hour = Number(match[2]); const minute = Number(match[3] || '0');
  if (hour > 23 || minute > 59 || (match[4] && (hour < 1 || hour > 12))) return input.trim();
  if (match[4] === 'pm' && hour < 12) hour += 12;
  if (match[4] === 'am' && hour === 12) hour = 0;
  return `${minute} ${hour} * * ${match[1].includes('weekday') ? '1-5' : '*'}`;
}

@customElement('chiso-scheduled-jobs')
export class ChisoScheduledJobs extends LitElement {
  @property() createFromChat = '';
  @state() private jobs: Job[] = [];
  @state() private runs: Record<string,Run[]> = {};
  @state() private detail?: Run;
  @state() private selectedJob = '';
  @state() private query = '';
  @state() private statusFilter = 'all';
  @state() private error = '';
  @state() private refreshError = '';
  @state() private busy = '';
  @state() private archiving = '';
  @state() private menuJob = '';
  private menuTrigger?: HTMLElement;
  private runRefs = new Map<string,string>();
  private archivedJobs = new Set<string>();
  @state() private editorOpen = false;
  @state() private editorJob = '';
  @state() private editorChat?: SDKChat;
  @state() private formChat = '';
  @state() private formName = '';
  @state() private formBrief = '';
  @state() private formSessionMode = 'reuse';
  @state() private formSchedule = 'weekdays at 9am';
  @state() private formScheduleEnabled = true;
  @state() private formKnowledge = false;
  @state() private phoneAccess:PhoneJobAccess={available:false};
  @state() private formNotification=false;
  @state() private formNotificationApp='';
  @state() private formNotificationTitle='';
  @state() private formNotificationText='';
  @state() private formPlace=false;
  @state() private formPlaceName='';
  @state() private formLatitude='';
  @state() private formLongitude='';
  @state() private formRadius='200';
  @state() private formEnter=true;
  @state() private formExit=false;
  @state() private positionRequest='';
  private readonly phoneAccessChanged=(event:Event)=>{
    const detail=(event as CustomEvent<PhoneJobAccess>).detail;
    if(!detail||typeof detail.available!=='boolean')return;
    this.phoneAccess=detail;
    if(detail.requestId&&detail.requestId===this.positionRequest&&this.editorOpen){
      this.positionRequest='';
      if(detail.position){this.formLatitude=String(detail.position.latitude);this.formLongitude=String(detail.position.longitude);}
      else if(detail.error)this.error=detail.error;
    }
  };
  @state() private formSignals = false;
  @state() private formSignalSources: string[] = [];
  @state() private formSignalTypes = 'job.execution.succeeded';
  @state() private formSignalSubjects = '';
  @state() private formSignalPredicates = '[]';
  @state() private formSignalReplay = false;
  @state() private formSignalReplayKey = '';
  @state() private commandDelivery = 'alert';
  @state() private formEvents: string[] = [];
  @state() private formProject = '';
  @state() private formLabels = '';
  @state() private formZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  @state() private formEnabled = true;
  @state() private formWatch = false;
  @state() private formPRURL = '';
  @state() private formCommand = false;
  @state() private commandExecutable = '';
  @state() private commandArgs = '[]';
  @state() private commandFormat = 'json';
  @state() private commandPaths = '';
  @state() private commandIdentity = '';
  @state() private commandMode = 'change';
  @state() private commandOp = 'equals';
  @state() private commandPredicatePath = '';
  @state() private commandValue = '"Succeeded"';
  @state() private commandContinuous = false;
  @state() private commandIgnoreInitial = false;
  @state() private commandSortArrays = false;
  @state() private commandInterval = '30';
  @state() private commandTimeout = '15';
  @state() private commandContract = 'raw';
  @state() private commandOwned = false;
  @state() private commandSource = '';
  @state() private commandArtifactName = 'detector.py';
  @state() private commandArtifactVersion = '1';
  @state() private commandArtifactHash = '';
  private formCreateRef = '';
  private timer?: number;
  private lastCreateFromChat = '';
  private availableChats(): SDKChat[] {
    const chats=[...sdkChats.chats];
    if (this.editorChat && !chats.some(chat=>chat.id===this.editorChat?.id)) chats.unshift(this.editorChat);
    return chats.filter(chat => !chat.archived && (this.formWatch || !this.jobs.some(job => job.chatId === chat.id && !job.watch)));
  }

  static override styles = css`
    .phone-event-text { white-space:pre-wrap; overflow-wrap:anywhere; }
    ${buttonGroupStyles}
    :host {
      position:absolute; inset:0; z-index:var(--ui-z-screen); display:flex; flex-direction:column; overflow:hidden;
      background:var(--ui-surface-base); color:var(--ui-text);
      font:var(--ui-text-md)/1.5 var(--ui-font-sans);
    }
    .content { flex:1; min-height:0; overflow:auto; padding:var(--ui-space-7) var(--ui-space-9) var(--ui-space-10); }
    .content > chiso-ui-feedback { margin-bottom:var(--ui-space-5); }
    .summary { display:flex; gap:var(--ui-space-5); flex-wrap:wrap; margin-bottom:var(--ui-space-7); }
    .summary span {
      border:1px solid var(--ui-border); border-radius:var(--ui-radius-md);
      padding:var(--ui-space-4) var(--ui-space-5); min-width:var(--ui-jobs-summary-min-width); background:var(--ui-surface-raised);
    }
    .summary strong { display:block; font-size:var(--ui-text-xl); }
    .summary small { color:var(--ui-text-muted); }
    .toolbar { display:flex; gap:var(--ui-space-4); margin-bottom:var(--ui-space-5); }
    .toolbar chiso-ui-text-field { flex:1; min-width:var(--ui-jobs-search-min-width); }
    .toolbar chiso-ui-select { width:var(--ui-jobs-filter-width); }
    .table-wrap { border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg); overflow:auto; background:var(--ui-surface-raised); }
    table { width:100%; border-collapse:collapse; min-width:var(--ui-jobs-table-min-width); }
    th { color:var(--ui-text-muted); text-align:left; font-size:var(--ui-text-xs); letter-spacing:.06em; text-transform:uppercase; font-weight:650; background:var(--ui-surface-hover); }
    th,td { padding:var(--ui-space-5) var(--ui-space-6); border-bottom:1px solid var(--ui-border); vertical-align:middle; }
    tr:last-child td { border-bottom:0; }
    td { font-size:var(--ui-text-sm); }
    td small { display:block; color:var(--ui-text-muted); max-width:var(--ui-jobs-description-width); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .schedule { font:var(--ui-text-xs) var(--ui-font-mono); }
    .schedule small { margin-top:var(--ui-space-1); }
    .row-actions { display:flex; align-items:center; flex-wrap:nowrap; gap:var(--ui-space-2); width:max-content; }
    .row-actions .button-group { margin:0 var(--ui-space-2) 0 0; }
    .history {
      display:grid; grid-template-columns:minmax(230px,34%) minmax(0,1fr);
      margin-top:var(--ui-space-7); border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg);
      min-height:var(--ui-jobs-history-min-height); max-height:var(--ui-jobs-history-max-height); overflow:hidden; background:var(--ui-surface-raised);
    }
    .run-list { overflow:auto; border-right:1px solid var(--ui-border); }
    .run-list chiso-ui-nav-item { border-bottom:1px solid var(--ui-border); }
    .run-detail { overflow:auto; min-width:0; padding:var(--ui-space-6); }
    .panel-title {
      display:flex; align-items:center; justify-content:space-between;
      padding:var(--ui-space-5) var(--ui-space-6); border-bottom:1px solid var(--ui-border); font-weight:650;
    }
    .run-detail details { margin:0 0 var(--ui-space-5); }
    .run-detail summary { cursor:pointer; font-size:var(--ui-text-sm); }
    .run-detail pre { white-space:pre-wrap; overflow-wrap:anywhere; font:var(--ui-text-xs)/1.5 var(--ui-font-mono); }
    .run-detail h3 { margin:0 0 var(--ui-space-2); font-size:var(--ui-text-lg); }
    .run-detail p { margin:0 0 var(--ui-space-5); color:var(--ui-text-muted); }
    .log {
      display:grid; grid-template-columns:100px 85px minmax(0,1fr); gap:var(--ui-space-3);
      padding:var(--ui-space-4) 0; border-top:1px solid var(--ui-border);
      font-size:var(--ui-text-xs); overflow-wrap:anywhere;
    }
    .log time,.log .kind { color:var(--ui-text-muted); font:var(--ui-text-xs) var(--ui-font-mono); }
    .editor {
      box-sizing:border-box; height:100%; min-height:0; overflow:auto;
      padding:var(--ui-space-8); background:var(--ui-surface-overlay);
    }
    .editor h2 { margin:0 0 var(--ui-space-2); font-size:var(--ui-text-2xl); }
    .editor > p { margin:0 0 var(--ui-space-6); color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .editor chiso-ui-feedback { margin-bottom:var(--ui-space-5); }
    .editor .field { margin-top:var(--ui-space-6); }
    .editor .inline { display:grid; grid-template-columns:1fr 1fr; gap:var(--ui-space-5); }
    .editor chiso-ui-switch { margin-top:var(--ui-space-6); }
    .editor .hint { color:var(--ui-text-muted); font-size:var(--ui-text-xs); margin-top:var(--ui-space-2); overflow-wrap:anywhere; }
    .editor .trigger-group { margin-top:var(--ui-space-6); padding:var(--ui-space-5); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); }
    .editor .trigger-group h3 { margin:0; font-size:var(--ui-text-md); }
    .editor .trigger-group chiso-ui-switch { margin-top:var(--ui-space-4); }
    .editor .trigger-group .field { margin-top:var(--ui-space-4); }
    .editor .actions { display:flex; justify-content:flex-end; gap:var(--ui-space-4); margin-top:var(--ui-space-8); }
    @media(max-width:700px) {
      .content { padding:var(--ui-space-6); }
      .toolbar { flex-wrap:wrap; }
      .toolbar chiso-ui-text-field,.toolbar chiso-ui-select { flex:1 1 100%; width:100%; }
      .table-wrap { border:0; background:transparent; }
      table,thead,tbody,tr,td { display:block; min-width:0; }
      thead { display:none; }
      tr { margin-bottom:var(--ui-space-5); border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg); background:var(--ui-surface-raised); }
      td { padding:var(--ui-space-4) var(--ui-space-5); border:0; }
      td[data-label]::before { content:attr(data-label); display:block; margin-bottom:var(--ui-space-1); color:var(--ui-text-muted); font-size:var(--ui-text-xs); text-transform:uppercase; letter-spacing:.04em; }
      .history { grid-template-columns:1fr; max-height:none; }
      .run-list { max-height:var(--ui-jobs-run-list-max-height); border-right:0; border-bottom:1px solid var(--ui-border); }
      .editor .inline { grid-template-columns:1fr; }
    }
  `;

  override connectedCallback() { super.connectedCallback(); window.addEventListener('chiso-phone-job-access',this.phoneAccessChanged); requestPhoneJobAccess('status'); document.addEventListener('pointerdown',this.menuOutside,true); void this.refresh(); this.timer = window.setInterval(() => void this.refresh(), 5000); }
  override disconnectedCallback() { window.removeEventListener('chiso-phone-job-access',this.phoneAccessChanged); document.removeEventListener('pointerdown',this.menuOutside,true); if (this.timer) clearInterval(this.timer); super.disconnectedCallback(); }
  override updated() {
    if (this.createFromChat && this.createFromChat !== this.lastCreateFromChat) {
      this.lastCreateFromChat = this.createFromChat;
      void this.openEditorForChat(this.createFromChat);
    }
  }
  private async request<T>(path:string, init?:RequestInit):Promise<T> {
    const response = await fetch(apiPath(path), { ...init, headers: { 'Content-Type':'application/json', ...init?.headers } }, {reportErrors:false});
    if (!response.ok) throw new Error((await response.text()).trim() || `Request failed (${response.status})`);
    return response.json() as Promise<T>;
  }
  private async refresh() {
    try {
      const [jobs,phone]=await Promise.all([this.request<Job[]>('/api/sdk-jobs'),this.request<PhoneJobAccess>('/api/android/job-triggers').catch(()=>undefined)]);
      if(phone)this.phoneAccess=phone;
      await sdkChats.refresh();
      this.refreshError='';
      this.jobs = jobs.filter(job => !job.archivedAt && !this.archivedJobs.has(job.id));
      if (this.selectedJob && jobs.some(job => job.id === this.selectedJob)) {
        this.runs = {...this.runs, [this.selectedJob]: await this.request<Run[]>(`/api/sdk-jobs/${this.selectedJob}/runs`)};
      }
      if (this.selectedJob && !jobs.some(job => job.id === this.selectedJob)) this.selectedJob = '';
    } catch (error) { this.refreshError = error instanceof Error ? error.message : String(error); }
  }
  private chatFor(job:Job):SDKChat|undefined { return sdkChats.chats.find(chat => chat.id === job.chatId); }
  private latest(job:Job):Run|undefined { return job.latestRun; }
  private status(job:Job):string { if(job.watch) return ['delivered','emitted'].includes(job.watch.state) ? 'Delivered' : ['refused','undeliverable','budget-exhausted','closed','merged'].includes(job.watch.state) ? 'Needs attention' : !job.enabled ? 'Paused' : 'Watching'; const latest=this.latest(job); if(job.enabled&&!job.activeRunId&&job.phoneTrigger&&this.phoneNeedsAccess(job.phoneTrigger))return 'Needs access'; return job.signalState==='receipt-capacity' ? 'Needs attention' : job.activeRunId ? 'Running' : latest && ['failed','outcome-unknown'].includes(latest.status) ? 'Needs attention' : !job.enabled ? 'Paused' : 'Active'; }
  private async openHistory(job:Job) {
    this.selectedJob=job.id; this.detail=undefined;
    await this.refresh(); await this.loadRun(this.runs[job.id]?.[0]);
    await this.updateComplete;
    this.renderRoot.querySelector('.history')?.scrollIntoView({block:'start'});
  }
  private async loadRun(run?:Run) { if (!run) { this.detail=undefined; return; } try { this.detail=await this.request<Run>(`/api/sdk-jobs/${run.jobId}/runs/${run.id}`); } catch(error) { this.error=String(error); } }
  private async runNow(job:Job) {
    this.busy=job.id; this.error='';
    const clientRef=this.runRefs.get(job.id) || crypto.randomUUID();
    this.runRefs.set(job.id,clientRef);
    try {
      await this.request<Run>(`/api/sdk-jobs/${job.id}/run`,{method:'POST',body:JSON.stringify({clientRef})});
      this.runRefs.delete(job.id);
      await this.refresh(); await this.openHistory(job);
    } catch(error) { this.error=error instanceof Error ? error.message : String(error); }
    finally { this.busy=''; }
  }
  private readonly menuOutside = (event:PointerEvent) => {
    if (!this.menuJob) return;
    const menu=this.renderRoot.querySelector('chiso-ui-menu');
    if (!event.composedPath().includes(menu as EventTarget) && !event.composedPath().includes(this.menuTrigger as EventTarget)) this.closeMenu();
  };
  private closeMenu(restoreFocus=false) {
    this.menuJob='';
    if (restoreFocus) this.menuTrigger?.focus();
  }
  private async archive(job:Job) {
    this.closeMenu(); this.busy=job.id; this.archiving=job.id; this.error='';
    try {
      try { await this.request<Job>(`/api/sdk-jobs/${job.id}/archive`,{method:'POST',body:'{}'}); }
      catch(error) {
        // A lost response is resolved from the durable tombstone before retry.
        const current=await this.request<Job>(`/api/sdk-jobs/${job.id}`,{cache:'no-store'});
        if (!current.archivedAt) throw error;
      }
      this.archivedJobs.add(job.id);
      this.jobs=this.jobs.filter(item=>item.id!==job.id);
      if (this.selectedJob===job.id) { this.selectedJob=''; this.detail=undefined; }
      await this.refresh();
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLElement>('.row-actions chiso-ui-button, chiso-ui-page-intro chiso-ui-button')?.focus();
    } catch(error) { this.error=error instanceof Error ? error.message : String(error); }
    finally { this.busy=''; this.archiving=''; }
  }
  private async toggle(job:Job) { this.busy=job.id; this.error=''; try { await this.request<Job>(`/api/sdk-jobs/${job.id}`,{method:'PATCH',body:JSON.stringify({enabled:!job.enabled})}); await this.refresh(); } catch(error) { this.error=String(error); } finally { this.busy=''; } }
  private async openEditorForChat(chatID = '', jobID = '') {
    await this.refresh();
    const existing=jobID ? this.jobs.find(job=>job.id===jobID) : this.jobs.find(job=>job.chatId===chatID && !job.watch);
    this.formCommand=!!existing?.watch?.command;
    const d=existing?.watch?.command;
    this.commandDelivery=d?.delivery || 'alert';
    this.commandContract=d?.observer.outputContract || 'raw';this.commandOwned=!!d?.artifact;this.commandSource=d?.artifact?.source || '';this.commandArtifactName=d?.artifact?.name || 'detector.py';this.commandArtifactVersion=String(d?.artifact?.version || 1);this.commandArtifactHash=d?.artifact?.sha256 || '';
    this.commandExecutable=d?.observer.executable || ''; this.commandArgs=JSON.stringify(d?.observer.args || []);
    this.commandFormat=d?.projection.format || 'json'; this.commandPaths=d?.projection.paths?.join('\n') || ''; this.commandIdentity=d?.projection.identityPath || '';
    this.commandMode=d?.mode || 'change'; this.commandOp=d?.predicate?.op || 'equals'; this.commandPredicatePath=d?.predicate?.path || '';
    this.commandValue=existing?.watch?.conditionValueJson ?? JSON.stringify(d?.predicate?.op==='in' ? d.predicate.values : d?.predicate?.value ?? 'Succeeded');
    this.commandContinuous=d?.continuous || false; this.commandIgnoreInitial=d?.ignoreInitialMatch || false;this.commandSortArrays=d?.projection.sortArrays || false;
    this.commandInterval=String(d?.intervalSeconds || 30);this.commandTimeout=String(d?.observer.timeoutSeconds || 15);
    this.formWatch=!!existing?.watch; this.formPRURL=existing?.watch?.sourceUrl || ''; this.formCreateRef=crypto.randomUUID();
    let chat=sdkChats.chats.find(item=>item.id===chatID);
    if (chatID && !chat) {
      try { chat=await this.request<SDKChat>(`/api/sdk-chats/${encodeURIComponent(chatID)}`); }
      catch(error) { this.error=error instanceof Error?error.message:String(error); return; }
    }
    this.editorChat=chat;
    this.editorJob=existing?.id || ''; this.formChat=chatID;
    this.formSessionMode=existing?.sessionMode || 'reuse';
    this.formName=existing?.name || chat?.title || '';
    this.formBrief=existing?.brief || '';
    this.formSchedule=existing?.scheduleLabel || existing?.schedule || 'weekdays at 9am';
    this.formScheduleEnabled=existing ? !!existing.schedule : true;
    this.formKnowledge = !!existing?.knowledgeTrigger;
    const phone=existing?.phoneTrigger;
    this.formNotification=!!phone?.notification;this.formNotificationApp=phone?.notification?.packageName || '';
    this.formNotificationTitle=phone?.notification?.titleContains || '';this.formNotificationText=phone?.notification?.textContains || '';
    this.formPlace=!!phone?.location;this.formPlaceName=phone?.location?.name || '';
    this.formLatitude=phone?.location ? String(phone.location.latitude) : '';this.formLongitude=phone?.location ? String(phone.location.longitude) : '';
    this.formRadius=String(phone?.location?.radiusMeters || 200);this.formEnter=phone?.location?.transitions.includes('enter') ?? true;this.formExit=phone?.location?.transitions.includes('exit') ?? false;
    this.positionRequest='';requestPhoneJobAccess('status');
    const signal=existing?.signalTrigger;
    this.formSignals=!!signal;this.formSignalSources=[...(signal?.sourceJobIds || [])];
    this.formSignalTypes=signal?.types.join('\n') || 'job.execution.succeeded';this.formSignalSubjects=signal?.subjects?.join('\n') || '';
    this.formSignalPredicates=signal?.predicatesJson || JSON.stringify(signal?.predicates || []);
    this.formSignalReplay=signal?.replay || false;this.formSignalReplayKey=signal?.replayKey || crypto.randomUUID();
    this.formEvents=[...(existing?.workTrigger?.events || [])];
    this.formProject=existing?.workTrigger?.projectIds?.[0] || '';
    this.formLabels=(existing?.workTrigger?.labels || []).join(', ');
    this.formZone=existing?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    this.formEnabled=existing?.enabled ?? true;
    this.editorOpen=true;
  }
  private selectChat(chatID:string) {
    const chat=this.availableChats().find(item=>item.id===chatID);
    this.editorChat=chat;
    if (!chat?.workspaceId) this.formKnowledge = false;
    this.formChat=chatID;
    if (!this.formName.trim()) this.formName=chat?.title || '';
  }
  private async useLatestChatAnswer() {
    if (!this.formChat) return;
    const chatID=this.formChat;
    this.busy='chat-draft'; this.error='';
    try {
      const page=await this.request<{events:{type:string; text?:string; kind?:string}[]}>(`/api/sdk-chats/${encodeURIComponent(chatID)}/history?view=messages`);
      if (this.formChat!==chatID) return;
      let start=0;
      for (let i=page.events.length-1;i>=0;i--) {
        if (page.events[i].type==='input.accepted' && page.events[i].kind==='user') { start=i+1; break; }
      }
      const answer=page.events.slice(start).filter(event=>event.type==='assistant.delta').map(event=>event.text||'').join('').trim();
      if (!answer) throw new Error('This chat has no assistant answer yet. Continue the conversation, then try again.');
      this.formBrief=answer.slice(0,10000);
    } catch(error) { this.error=error instanceof Error?error.message:String(error); }
    finally { this.busy=''; }
  }
  private async saveEditor() {
    this.busy='editor'; this.error='';
    try {
      if(this.formWatch) {
        let definition:CommandDefinition|undefined;
        if(this.formCommand && !this.editorJob) {
          const args:unknown=JSON.parse(this.commandArgs); if(!Array.isArray(args) || !args.every(arg=>typeof arg==='string')) throw new Error('Arguments must be a JSON array of strings.');
          definition={version:1,delivery:this.commandDelivery,observer:{executable:this.commandExecutable.trim(),args,timeoutSeconds:Number(this.commandTimeout),maxOutputBytes:65536,outputContract:this.commandContract==='raw'?undefined:this.commandContract},projection:{format:this.commandFormat,paths:this.commandPaths.split('\n').map(path=>path.trim()).filter(Boolean),identityPath:this.commandIdentity,sortArrays:this.commandSortArrays},mode:this.commandMode,continuous:this.commandContinuous,ignoreInitialMatch:this.commandIgnoreInitial,intervalSeconds:Number(this.commandInterval)};
          if(this.commandOwned) definition.artifact={name:this.commandArtifactName,version:Number(this.commandArtifactVersion),source:this.commandSource};
          if(this.commandMode==='match') definition.predicate={op:this.commandOp,path:this.commandPredicatePath,...(this.commandOp==='exists'?{}:this.commandOp==='in'?{values:JSON.parse(this.commandValue)}:{value:JSON.parse(this.commandValue)})};
        }
        const payload=this.editorJob ? {name:this.formName.trim(),enabled:this.formEnabled} : {clientRef:this.formCreateRef,chatId:this.formChat,name:this.formName.trim(),...(this.formCommand?{definition}:{prUrl:this.formPRURL.trim(),condition:'required_checks_success'}),enabled:this.formEnabled};
        let body=JSON.stringify(payload);
        const configuredPredicate=definition?.predicate;
        if(configuredPredicate && this.commandOp!=='exists') {
          // The literal was validated above. Replace a unique JSON string token
          // after serialization so decimal values never pass through JS floats.
          const token=crypto.randomUUID();
          body=JSON.stringify(payload,(key,value)=>key==='predicate' && value===configuredPredicate ? {...value,[this.commandOp==='in'?'values':'value']:token} : value)
            .replace(JSON.stringify(token),()=>this.commandValue.trim());
        }
        await this.request<Job>(this.editorJob ? `/api/sdk-jobs/${this.editorJob}` : this.formCommand ? '/api/sdk-command-watches' : '/api/sdk-job-watches',{method:this.editorJob?'PATCH':'POST',body});
        this.editorOpen=false; await this.refresh(); return;
      }
      if (!this.formScheduleEnabled && !this.formEvents.length && !this.formKnowledge && !this.formSignals && !this.formNotification && !this.formPlace) throw new Error('Choose a trigger for this job.');
      const labels=this.formLabels.split(',').map(label=>label.trim()).filter(Boolean);
      const lines=(value:string)=>value.split('\n').map(item=>item.trim()).filter(Boolean);
      const predicates:unknown=this.formSignals?JSON.parse(this.formSignalPredicates):[];
      if(!Array.isArray(predicates)) throw new Error('Data conditions must be a JSON array.');
      const signalTrigger=this.formSignals?{sourceJobIds:this.formSignalSources,types:lines(this.formSignalTypes),subjects:lines(this.formSignalSubjects),predicates,replay:this.formSignalReplay,replayKey:this.formSignalReplay?this.formSignalReplayKey:undefined}:null;
      let phoneTrigger:PhoneTrigger|null=null;
      if(this.formNotification||this.formPlace) {
        phoneTrigger={};
        if(this.formNotification){if(!this.formNotificationApp)throw new Error('Choose an app');phoneTrigger.notification={packageName:this.formNotificationApp,titleContains:this.formNotificationTitle,textContains:this.formNotificationText};}
        if(this.formPlace){
          if(!this.formLatitude.trim()||!this.formLongitude.trim()||![Number(this.formLatitude),Number(this.formLongitude),Number(this.formRadius)].every(Number.isFinite))throw new Error('Choose a place');
          phoneTrigger.location={name:this.formPlaceName.trim(),latitude:Number(this.formLatitude),longitude:Number(this.formLongitude),radiusMeters:Number(this.formRadius),transitions:[...(this.formEnter?['enter']:[]),...(this.formExit?['exit']:[])]};
        }
      }
      const payload={clientRef:this.formCreateRef,sessionMode:this.formSessionMode,signalTrigger,phoneTrigger,knowledgeProjectId:this.formKnowledge ? this.editorChat?.workspaceId : undefined,chatId:this.formChat,name:this.formName.trim(),brief:this.formBrief.trim(),schedule:this.formScheduleEnabled?naturalSchedule(this.formSchedule):'',scheduleLabel:this.formScheduleEnabled?this.formSchedule.trim():'',timezone:this.formZone.trim(),workTrigger:this.formEvents.length?{events:this.formEvents,projectIds:this.formProject?[this.formProject]:[],labels}:null,enabled:this.formEnabled};
      let body=JSON.stringify(payload);
      if(signalTrigger) {
        const token=crypto.randomUUID();
        body=JSON.stringify(payload,(key,value)=>key==='predicates' && value===predicates?token:value).replace(JSON.stringify(token),()=>this.formSignalPredicates.trim());
      }
      await this.request<Job>(this.editorJob ? `/api/sdk-jobs/${this.editorJob}` : '/api/sdk-jobs',{method:this.editorJob?'PATCH':'POST',body});
      this.editorOpen=false; await this.refresh();
    } catch(error) { this.error=String(error); } finally { this.busy=''; }
  }
  private toggleEvent(event:string, enabled:boolean) {
    this.formEvents=enabled ? [...this.formEvents,event] : this.formEvents.filter(value=>value!==event);
  }
  private emit(type:string,detail?:object) { this.dispatchEvent(new CustomEvent(type,{bubbles:true,composed:true,detail})); }
  private renderJobRow(job: Job) {
    const last = this.latest(job);
    const status = this.status(job);
    const chatState = this.chatFor(job)?.state;
    const runDisabled = job.watch ? !job.enabled || !!this.busy : !!job.activeRunId || chatState === 'working' || chatState === 'starting'
      || chatState === 'uncertain' || !!this.busy;
    return html`
      <tr>
        <td data-label="Job">
          <span class="job-name">${job.name}</span>
          ${renderChatReference({sessionId:job.chatId, host:''}, job.name)}
          <small title=${job.brief}>${job.watch ? job.watch.commandState?.lastError || job.watch.last?.summary || (job.watch.commandState?.baseline ? `Observation ${job.watch.commandState.baseline.digest.slice(0,10)}` : 'Waiting for the first check') : job.brief}</small>
        </td>
        <td data-label="Status"><chiso-ui-status-badge dot
          tone=${status === 'Needs attention'||status === 'Needs access' ? 'warning' : status === 'Running' ? 'info' : status === 'Active' ? 'success' : 'neutral'}
          >${status}</chiso-ui-status-badge></td>
        <td class="schedule" data-label="Triggers" title=${job.schedule}>
          ${job.watch ? job.watch.command ? html`<span title=${`${job.watch.command.observer.executable} · ${job.watch.executionDirectory} · ${job.watch.credentialContext || 'Existing CLI login'}`}>${job.watch.command.observer.executable.split(/[\\/]/).pop()}</span><small title=${this.commandCondition(job.watch.command,job.watch.conditionValueJson)}>${this.commandCondition(job.watch.command,job.watch.conditionValueJson)}</small><small>${job.watch.command.continuous ? 'Continuous' : 'Once'} · ${job.watch.state} · ${job.watch.checks} checks · ${job.watch.command.delivery==='signals'?`${job.watch.signalCount || 0} signals`:`${job.watch.commandState?.sequence || 0} alerts${job.watch.command.delivery==='signals-and-alert'?` · ${job.watch.signalCount || 0} signals`:''}`} </small>` : html`<a href=${job.watch.sourceUrl} target="_blank" rel="noopener noreferrer">GitHub PR</a><small>Required checks succeed · once</small><small>${job.watch.state} · ${job.watch.requests} requests</small>` : nothing}
          ${job.signalTrigger ? html`Signals: ${job.signalTrigger.types.join(', ')}<small>${job.signalTrigger.sourceJobIds.map(id=>this.jobs.find(source=>source.id===id)?.name || id).join(', ')} → this job</small><small>${job.signalState || 'Subscribed'} · ${job.signalReceipts || 0} receipts</small>` : nothing}
          ${job.phoneTrigger?.notification ? html`<small>Notification · ${this.phoneAppLabel(job.phoneTrigger.notification.packageName)}</small>` : nothing}
          ${job.phoneTrigger?.location ? html`<small>${job.phoneTrigger.location.transitions.map(t=>t==='enter'?'Enter':'Leave').join(' / ')} · ${job.phoneTrigger.location.name}</small>` : nothing}
          ${job.knowledgeTrigger ? html`<small>Project knowledge changes</small>` : nothing}
          ${job.workTrigger ? html`Work: ${job.workTrigger.events.join(', ')}<small>${job.workTrigger.projectIds?.length ? `Project: ${job.workTrigger.projectIds.map(id=>sdkChats.projects.find(project=>project.id===id)?.name || id).join(', ')} · ` : ''}${job.workTrigger.labels?.length ? `Labels: ${job.workTrigger.labels.join(', ')}` : 'All labels'}</small>` : nothing}
          ${job.schedule ? html`${job.scheduleLabel || job.schedule}<small>${job.timezone} · ${job.schedule}</small>` : nothing}
        </td>
        <td data-label="Next run">${job.enabled ? job.watch || job.schedule ? timeLabel(job.nextRun) : 'On matching event' : '—'}</td>
        <td data-label="Last run">${job.watch ? html`${timeLabel(job.watch.commandState?.baseline?.at || job.watch.last?.at)}<small>${job.watch.last?.head ? `Head ${job.watch.last.head.slice(0,8)}` : job.watch.command ? 'Command observer · zero agent turns' : 'No observation yet'}</small>` : last ? html`${timeLabel(last.startedAt)}<small>${runLabel(last)} · ${last.status}</small>` : 'Never'}</td>
        <td data-label="Actions"><div class="row-actions">
          <div class="button-group" role="group" aria-label="Run controls for ${job.name}">
            <chiso-ui-button size="small" variant="quiet" icon-only accessible-label=${job.enabled ? 'Pause job' : 'Resume job'}
              tooltip=${job.enabled ? 'Pause job' : 'Resume job'} ?disabled=${!!this.busy || !!job.watch && ['emitted','delivered','undeliverable','closed','merged','budget-exhausted'].includes(job.watch.state) || !!job.watch?.state.startsWith('signal-journal-')}
              @click=${() => void this.toggle(job)}>${icon(job.enabled ? Pause : Play,{size:14})}</chiso-ui-button>
            <chiso-ui-button size="small" variant="quiet" icon-only accessible-label=${job.watch ? 'Check now' : 'Run now'}
              tooltip=${job.watch ? 'Check now' : chatState === 'working' ? 'Wait for the job chat to finish its current turn' : 'Run now'}
              ?disabled=${runDisabled} @click=${() => void this.runNow(job)}>${icon(Zap,{size:14})}</chiso-ui-button>
          </div>
          <chiso-ui-button size="small" variant="quiet" icon-only accessible-label="History" tooltip="History"
            @click=${() => void this.openHistory(job)}>${icon(History,{size:16})}</chiso-ui-button>
          <chiso-ui-button size="small" variant="quiet" icon-only accessible-label="Edit job" tooltip="Edit job" ?disabled=${!!this.busy}
            @click=${() => void this.openEditorForChat(job.chatId,job.id)}>${icon(Pencil,{size:16})}</chiso-ui-button>
          <chiso-ui-button class="job-menu-trigger" size="small" variant="quiet" icon-only accessible-label="More job actions" tooltip="More job actions"
            haspopup="menu" .expanded=${this.menuJob===job.id} ?busy=${this.archiving===job.id} ?disabled=${!!this.busy}
            @click=${(event:Event) => { this.menuTrigger=event.currentTarget as HTMLElement; this.menuJob=this.menuJob===job.id ? '' : job.id; }}>${icon(Ellipsis,{size:16})}</chiso-ui-button>
        </div></td>
      </tr>
    `;
  }

  private renderHistory(current: Job) {
    return html`<section class="history" aria-label="Run history for ${current.name}">
      <div class="run-list">
        <div class="panel-title">${current.name} · runs
          <chiso-ui-button size="small" variant="quiet" icon-only accessible-label="Close run history"
            @click=${() => { this.selectedJob = ''; this.detail = undefined; }}>×</chiso-ui-button>
        </div>
        ${(this.runs[current.id] || []).map(run => html`
          <chiso-ui-nav-item
            label=${`${runLabel(run)} · ${run.status}`}
            description=${`${timeLabel(run.startedAt)} · brief v${run.revision}`}
            ?active=${this.detail?.id === run.id}
            @click=${() => void this.loadRun(run)}></chiso-ui-nav-item>
        `)}
        ${!this.runs[current.id]?.length ? html`<chiso-ui-feedback align="center">No runs yet.</chiso-ui-feedback>` : nothing}
      </div>
      <div class="run-detail">
        ${current.watch?.lastSignal ? html`<h3>Last signal</h3><p>${current.watch.lastSignal.type} · ${current.watch.lastSignal.subject}<br>${current.watch.signalCount} retained facts · detector v${current.watch.lastSignal.detectorversion}<br>Event ${current.watch.lastSignal.id}</p><details><summary>Signal event JSON</summary><pre>${current.watch.lastSignalJson || JSON.stringify(current.watch.lastSignal,null,2)}</pre></details>` : nothing}
        ${current.signalTrigger ? html`<h3>Signal subscription</h3><p>${current.signalTrigger.types.join(', ')} · ${current.signalTrigger.sourceJobIds.map(id=>this.jobs.find(source=>source.id===id)?.name || id).join(', ')} → ${current.name}<br>${current.signalTrigger.since?.startsWith('0001-')?'Includes retained facts':`From ${timeLabel(current.signalTrigger.since)}`}</p><pre>${current.signalTrigger.predicatesJson || JSON.stringify(current.signalTrigger.predicates || [])}</pre>` : nothing}
        ${this.detail ? html`
          <h3>${runLabel(this.detail)} · ${this.detail.status}</h3>
          <p>${timeLabel(this.detail.startedAt)}${this.detail.finishedAt ? ` → ${timeLabel(this.detail.finishedAt)}` : ''} · brief revision ${this.detail.revision}</p>
          ${this.detail.phoneEvent?.notification ? html`<h4>${this.detail.phoneEvent.notification.title}</h4><p class="phone-event-text">${this.detail.phoneEvent.notification.text}</p>` : nothing}
          ${this.detail.phoneEvent?.location ? html`<p>${this.detail.phoneEvent.location.radiusMeters} m radius</p>` : nothing}
          ${this.detail.workEvent ? html`<p>Work ${this.detail.workEvent.workId} · item revision ${this.detail.workEvent.revision}. ${this.detail.workEvent.summary || this.detail.workEvent.blockedReason || this.detail.workEvent.outcome || ''}</p>` : nothing}
          ${this.detail.knowledgeChange ? html`<p>Knowledge revision ${this.detail.knowledgeChange.revision} · ${this.detail.knowledgeChange.causeType} · ${this.detail.knowledgeChange.causeId}</p>` : nothing}
          ${this.detail.signalReaction ? html`<p>Subscription ${this.detail.signalReaction.subscriptionId}<br>Event ${this.detail.signalReaction.event.id}<br>${this.detail.signalReaction.event.type} · ${this.detail.signalReaction.event.subject}<br>${this.detail.acceptedAt ? `Agent accepted ${timeLabel(this.detail.acceptedAt)}` : 'Awaiting confirmed agent admission'}</p><details><summary>Signal event JSON</summary><pre>${this.detail.signalReaction.eventJson || JSON.stringify(this.detail.signalReaction.event,null,2)}</pre></details>` : nothing}
          ${this.detail.summary ? html`<p>${this.detail.summary}</p>` : nothing}
          ${this.detail.chatId ? renderChatReference({sessionId:this.detail.chatId, host:''}, current.name, {label:title => `Open run chat: ${title}`}) : nothing}
          <h3 style="margin-top:var(--ui-space-7)">Run log</h3>
          ${(this.detail.logs || []).map(log => html`<div class="log">
            <time>${new Date(log.at).toLocaleTimeString()}</time>
            <span class="kind">${log.kind}</span><span>${log.message}</span>
          </div>`)}
        ` : html`<chiso-ui-feedback align="center">Select a run to read its log.</chiso-ui-feedback>`}
      </div>
    </section>`;
  }


  private commandCondition(d:CommandDefinition,rawValueJSON?:string):string {
    if(d.delivery==='signals') return 'Signals emitted by detector source';
    if(d.mode==='change') return `Changes: ${d.projection.paths?.join(', ') || 'complete output'}`;
    const p=d.predicate;
    return p ? `${p.path || 'Output'} ${p.op} ${p.op==='exists' ? '' : rawValueJSON ?? JSON.stringify(p.op==='in' ? p.values : p.value)}` : 'Condition matches';
  }
  private renderCommandFields(editing:boolean) {
    const text=(label:string,value:string,update:(value:string)=>void,description='')=>html`<chiso-ui-text-field class="field" .label=${label} .value=${value} .description=${description} ?readonly=${editing} @input=${(e:InputEvent)=>update((e.target as ChisoUITextField).value)}></chiso-ui-text-field>`;
    const select=(label:string,value:string,values:string[],update:(value:string)=>void)=>html`<chiso-ui-select class="field" .label=${label} .value=${value} .options=${values.map(value=>({value,label:value}))} ?disabled=${editing} @change=${(e:Event)=>update((e.target as ChisoUISelect).value)}></chiso-ui-select>`;
    const toggle=(label:string,value:boolean,update:(value:boolean)=>void)=>html`<chiso-ui-switch layout="row" .label=${label} .checked=${value} ?disabled=${editing} @change=${(e:Event)=>update((e.target as ChisoUISwitch).checked)}></chiso-ui-switch>`;
    return html`<section class="trigger-group" aria-label="Command observer"><h3>Command observer</h3>
      <p class="hint">Runs on the selected machine as its Chiso server user, in the conversation’s project folder, using that user’s existing CLI login. Use read-only commands and keep secrets out of arguments.</p>
      ${text('Executable',this.commandExecutable,v=>this.commandExecutable=v,'Executable name or absolute path. Shell commands are unsupported.')}
      ${text('Arguments (JSON array)',this.commandArgs,v=>this.commandArgs=v,'Each argument is passed literally, without shell expansion. Use {{artifact}} as one argument for owned source.')}
      ${select('Delivery',this.commandDelivery,['alert','signals','signals-and-alert'],v=>this.commandDelivery=v)}
      <p class="hint">${this.commandDelivery==='alert'?'Send informational alerts in this conversation.':this.commandDelivery==='signals'?'Persist detector facts. Only explicit matching Job subscriptions can start an agent.':'Persist detector facts and send informational alerts. Only explicit matching Job subscriptions can start an agent.'}</p>
      ${select('Observer output contract',this.commandContract,['raw','detector.v1'],v=>this.commandContract=v)}
      <p class="hint">${this.commandContract==='detector.v1'?'Reads {version:1, checkpoint} from stdin. Writes {version:1, observation, checkpoint} to stdout. Paths select fields inside observation; checkpoints are limited to 4 KiB.':'Writes ordinary JSON or text to stdout; stdin is closed.'}</p>
      ${toggle('Own a versioned detector script',this.commandOwned,v=>this.commandOwned=v)}
      ${this.commandOwned?html`${text('Artifact name',this.commandArtifactName,v=>this.commandArtifactName=v)}${text('Artifact version',this.commandArtifactVersion,v=>this.commandArtifactVersion=v)}<chiso-ui-text-area class="field" label="Detector source" description="Reviewed setup code, at most 16 KiB. Use an explicit interpreter as the executable. Keep credentials in its CLI login." .value=${this.commandSource} ?readonly=${editing} @input=${(e:InputEvent)=>this.commandSource=(e.target as ChisoUITextArea).value}></chiso-ui-text-area>${this.commandArtifactHash?html`<p class="hint">SHA-256 ${this.commandArtifactHash}</p>`:nothing}${editing?html`<chiso-ui-button size="small" variant="secondary" @click=${()=>{this.editorJob='';this.formCreateRef=crypto.randomUUID();this.commandArtifactVersion=String(Number(this.commandArtifactVersion)+1);this.commandArtifactHash='';this.formEnabled=false;}}>Create a revised detector</chiso-ui-button><p class="hint">Creates a separate paused detector with a new source version. Review its code, then update subscribing Jobs explicitly.</p>`:nothing}`:nothing}
      <div class="inline">${text('Check interval (seconds)',this.commandInterval,v=>this.commandInterval=v,'30–3600')}${text('Timeout (seconds)',this.commandTimeout,v=>this.commandTimeout=v,'1–40; output is limited to 64 KiB per stream')}</div>
    </section><section class="trigger-group" aria-label="Observation and condition"><h3>Observation and condition</h3>
      ${select('Output format',this.commandFormat,['json','text'],v=>this.commandFormat=v)}
      <chiso-ui-text-area class="field" label="Selected JSON paths" description="One JSON pointer per line, such as /properties/status. Leave empty to compare the complete output." .value=${this.commandPaths} ?readonly=${editing} @input=${(e:InputEvent)=>this.commandPaths=(e.target as ChisoUITextArea).value}></chiso-ui-text-area>
      ${toggle('Ignore array ordering',this.commandSortArrays,v=>this.commandSortArrays=v)}
      ${text('Execution identity path',this.commandIdentity,v=>this.commandIdentity=v,'Optional JSON pointer, such as /name. A new identity re-arms a matching condition.')}
      ${select('Alert mode',this.commandMode,['change','match'],v=>this.commandMode=v)}
      <p class="hint">${this.commandMode==='change'?'The first successful check establishes a quiet baseline. Alert when selected output changes.':'Alert when the condition is true. Continuous watches re-arm after false or a new execution identity.'}</p>
      ${this.commandMode==='match'?html`${select('Condition',this.commandOp,['equals','in','exists','contains'],v=>this.commandOp=v)}${text('Condition JSON path',this.commandPredicatePath,v=>this.commandPredicatePath=v,'Leave empty for the complete value.')}${this.commandOp!=='exists'?text('Condition value (JSON)',this.commandValue,v=>this.commandValue=v,this.commandOp==='in'?'Array of accepted JSON values.':'For text, use a quoted JSON string.'):nothing}${toggle('Ignore an initial matching observation',this.commandIgnoreInitial,v=>this.commandIgnoreInitial=v)}`:nothing}
      ${toggle('Continue after each alert',this.commandContinuous,v=>this.commandContinuous=v)}
      <p class="hint">Errors keep the last good baseline. Watches stop after 7 days or 2,000 checks. Definitions are fixed after creation; pause or archive before replacing one.</p>
    </section>`;
  }

  private phoneAppLabel(packageName:string):string {
    return this.phoneAccess.apps?.find(app=>app.packageName===packageName)?.label || packageName;
  }
  private phoneNeedsAccess(trigger:PhoneTrigger):boolean {
    return !!trigger.notification&&this.phoneAccess.notificationAccess===false || !!trigger.location&&(this.phoneAccess.locationSupported===false||this.phoneAccess.fineLocation===false||this.phoneAccess.backgroundLocation===false||this.phoneAccess.locationEnabled===false);
  }
  private phoneAction(action:'notifications'|'location'|'position') {
    this.error='';
    const request=action==='position'?crypto.randomUUID():undefined;
    if(request)this.positionRequest=request;
    if(!requestPhoneJobAccess(action,request)){this.positionRequest='';this.error='Open this Job on the phone';return;}
  }
  private renderPhoneFields() {
    if(!this.phoneAccess.available&&!this.formNotification&&!this.formPlace)return nothing;
    const apps=this.phoneAccess.apps || [];
    const options=[{value:'',label:'Choose an app'},...apps.map(app=>({value:app.packageName,label:app.label}))];
    if(this.formNotificationApp&&!apps.some(app=>app.packageName===this.formNotificationApp))options.push({value:this.formNotificationApp,label:this.formNotificationApp});
    return html`
      <section class="trigger-group" aria-label="Notification trigger">
        <h3>Notifications</h3>
        <chiso-ui-switch layout="row" label="Notification received" .checked=${this.formNotification}
          @change=${(event:Event)=>{this.formNotification=(event.target as ChisoUISwitch).checked;}}></chiso-ui-switch>
        ${this.formNotification?html`
          <chiso-ui-select class="field" label="App" .value=${this.formNotificationApp} .options=${options}
            @change=${(event:Event)=>{this.formNotificationApp=(event.target as ChisoUISelect).value;}}></chiso-ui-select>
          <chiso-ui-text-field class="field" label="Title contains" description="Optional" .value=${this.formNotificationTitle}
            @input=${(event:InputEvent)=>{this.formNotificationTitle=(event.target as ChisoUITextField).value;}}></chiso-ui-text-field>
          <chiso-ui-text-field class="field" label="Text contains" description="Optional" .value=${this.formNotificationText}
            @input=${(event:InputEvent)=>{this.formNotificationText=(event.target as ChisoUITextField).value;}}></chiso-ui-text-field>
          ${!this.phoneAccess.notificationAccess?html`<chiso-ui-button class="field" variant="secondary" @click=${()=>this.phoneAction('notifications')}>Allow notification access</chiso-ui-button>`:nothing}
        `:nothing}
      </section>
      <section class="trigger-group" aria-label="Location trigger">
        <h3>Location</h3>
        <chiso-ui-switch layout="row" label="Enter or leave a place" .checked=${this.formPlace}
          @change=${(event:Event)=>{this.formPlace=(event.target as ChisoUISwitch).checked;}}></chiso-ui-switch>
        ${this.formPlace?html`
          <chiso-ui-text-field class="field" label="Place name" .value=${this.formPlaceName}
            @input=${(event:InputEvent)=>{this.formPlaceName=(event.target as ChisoUITextField).value;}}></chiso-ui-text-field>
          <chiso-ui-button class="field" variant="secondary" ?busy=${!!this.positionRequest} @click=${()=>this.phoneAction('position')}>Use current location</chiso-ui-button>
          <div class="inline">
            <chiso-ui-text-field class="field" label="Latitude" type="number" step="any" .value=${this.formLatitude}
              @input=${(event:InputEvent)=>{this.positionRequest='';this.formLatitude=(event.target as ChisoUITextField).value;}}></chiso-ui-text-field>
            <chiso-ui-text-field class="field" label="Longitude" type="number" step="any" .value=${this.formLongitude}
              @input=${(event:InputEvent)=>{this.positionRequest='';this.formLongitude=(event.target as ChisoUITextField).value;}}></chiso-ui-text-field>
          </div>
          <chiso-ui-text-field class="field" label="Radius in metres" type="number" .value=${this.formRadius}
            @input=${(event:InputEvent)=>{this.formRadius=(event.target as ChisoUITextField).value;}}></chiso-ui-text-field>
          <chiso-ui-switch layout="row" label="Entered" .checked=${this.formEnter}
            @change=${(event:Event)=>{this.formEnter=(event.target as ChisoUISwitch).checked;}}></chiso-ui-switch>
          <chiso-ui-switch layout="row" label="Left" .checked=${this.formExit}
            @change=${(event:Event)=>{this.formExit=(event.target as ChisoUISwitch).checked;}}></chiso-ui-switch>
          ${this.phoneAccess.locationSupported===false?html`<small>Google Play services required</small><chiso-ui-button class="field" variant="secondary" @click=${()=>this.phoneAction('location')}>Set up location services</chiso-ui-button>`:!this.phoneAccess.fineLocation||!this.phoneAccess.backgroundLocation||!this.phoneAccess.locationEnabled?html`
            <chiso-ui-button class="field" variant="secondary" @click=${()=>this.phoneAction('location')}>${!this.phoneAccess.fineLocation?'Allow location access':!this.phoneAccess.locationEnabled?'Turn on location':'Allow background location'}</chiso-ui-button>
          `:this.phoneAccess.locationServiceError?html`<chiso-ui-button class="field" variant="secondary" @click=${()=>this.phoneAction('location')}>Set up location services</chiso-ui-button>`:this.phoneAccess.locationReady===false?html`<small>Waiting for location…</small>`:nothing}
        `:nothing}
      </section>`;
  }
  private renderSignalFields() {
    const sources=this.jobs.filter(job=>job.watch?.command?.delivery?.includes('signals') && job.chatId!==this.formChat && job.watch.executionDirectory===this.editorChat?.projectPath);
    return html`<section class="trigger-group" aria-label="Detector signal trigger">
      <h3>Detector signals</h3>
      <chiso-ui-switch layout="row" label="Run when a detector signal matches" .checked=${this.formSignals}
        @change=${(event:Event)=>{this.formSignals=(event.target as ChisoUISwitch).checked;}}></chiso-ui-switch>
      ${this.formSignals?html`
        <p class="hint">Choose the detectors this job may react to. Matches wait for this conversation to finish its current turn.</p>
        ${sources.map(source=>html`<chiso-ui-switch layout="row" .label=${source.name} .checked=${this.formSignalSources.includes(source.id)}
          @change=${(event:Event)=>{this.formSignalSources=(event.target as ChisoUISwitch).checked?[...this.formSignalSources,source.id]:this.formSignalSources.filter(id=>id!==source.id);}}></chiso-ui-switch>`)}
        ${!sources.length?html`<p class="hint">Create a detector with signal delivery in this project first, using a separate conversation.</p>`:nothing}
        <chiso-ui-text-area class="field" label="Signal types" description="One exact type per line, such as job.execution.succeeded." .value=${this.formSignalTypes}
          @input=${(event:InputEvent)=>{this.formSignalTypes=(event.target as ChisoUITextArea).value;}}></chiso-ui-text-area>
        <chiso-ui-text-area class="field" label="Subjects" description="Optional. One exact subject per line; empty accepts any subject from the selected detectors." .value=${this.formSignalSubjects}
          @input=${(event:InputEvent)=>{this.formSignalSubjects=(event.target as ChisoUITextArea).value;}}></chiso-ui-text-area>
        <chiso-ui-text-area class="field" label="Data conditions (JSON)" description='Optional array of up to 8 conditions. Example: [{"op":"equals","path":"/status","value":"Succeeded"}]. All conditions must match.' .value=${this.formSignalPredicates}
          @input=${(event:InputEvent)=>{this.formSignalPredicates=(event.target as ChisoUITextArea).value;}}></chiso-ui-text-area>
        <chiso-ui-switch layout="row" label="Include retained signals" description="Explicit replay. Saving the same subscription again keeps its admission receipts." .checked=${this.formSignalReplay}
          @change=${(event:Event)=>{this.formSignalReplay=(event.target as ChisoUISwitch).checked;this.formSignalReplayKey=crypto.randomUUID();}}></chiso-ui-switch>
        ${this.editorJob?html`<chiso-ui-button variant="quiet" size="small" @click=${()=>{this.formSignalReplay=true;this.formSignalReplayKey=crypto.randomUUID();}}>Replay retained signals again when saved</chiso-ui-button>`:nothing}
        <p class="hint">New subscriptions start from now unless replay is selected. Resuming a paused job starts from now. Signal data grants no additional permissions.</p>
      `:nothing}
    </section>`;
  }

  private renderEditor() {
    const editing = !!this.editorJob;
    const title = editing ? this.formWatch ? 'Edit watch' : 'Edit job' : this.formWatch ? this.formCommand ? 'Create command watch' : 'Create PR watch' : 'Create job';
    const conversation = sdkChats.chats.find(chat => chat.id === this.formChat)?.title || this.formChat;
    const chatOptions = [
      { value:'', label:'Choose a chat' },
      ...this.availableChats().map(chat => ({ value:chat.id, label:`${chat.title} · ${chat.projectPath}` })),
    ];
    return html`<chiso-ui-dialog class="job-editor" open label=${title}
      @dismiss=${() => { this.editorOpen = false; this.error = ''; }}>
      <div class="editor">
        <h2>${title}</h2>
        <p>${this.formWatch ? this.formCommand ? 'Observe selected command output and send alerts in this conversation.' : 'Get one alert in this conversation when the current PR head’s required checks succeed.' : 'Runs inherit this chat’s settings and permissions.'}</p>
        ${!editing ? html`<chiso-ui-select class="field" label="Job type" .value=${this.formWatch ? this.formCommand ? 'command' : 'watch' : 'agent'} .options=${[{value:'agent',label:'Agent job'},{value:'watch',label:'GitHub PR watch'},{value:'command',label:'Command watch'}]} @change=${(event:Event) => {const value=(event.target as ChisoUISelect).value;this.formWatch=value!=='agent';this.formCommand=value==='command';}}></chiso-ui-select>` : nothing}
        ${this.error ? html`<chiso-ui-feedback kind="error" appearance="panel" data-notification-managed>${this.error}</chiso-ui-feedback>` : nothing}
        <div class="field">
          ${editing
            ? html`<chiso-ui-text-field label="Conversation" .value=${conversation} readonly></chiso-ui-text-field>`
            : html`<chiso-ui-select label="Conversation" .value=${this.formChat} .options=${chatOptions}
                @change=${(event:Event) => this.selectChat((event.target as ChisoUISelect).value)}></chiso-ui-select>`}
        </div>
        ${!editing ? html`<chiso-ui-button class="field" size="small" variant="quiet"
          @click=${() => this.emit('job-new')}>Start a new chat for this job</chiso-ui-button>` : nothing}
        <chiso-ui-text-field class="field" label="Job name" .value=${this.formName}
          @input=${(event:InputEvent) => { this.formName = (event.target as ChisoUITextField).value; }}></chiso-ui-text-field>
        ${!this.formWatch ? html`<chiso-ui-text-area class="field" label="Standing instructions" .value=${this.formBrief}
          @input=${(event:InputEvent) => { this.formBrief = (event.target as ChisoUITextArea).value; }}></chiso-ui-text-area>
        <chiso-ui-button class="field" size="small" variant="quiet" ?disabled=${!this.formChat || !!this.busy}
          @click=${() => void this.useLatestChatAnswer()}>Use the latest chat answer as a draft</chiso-ui-button>
        <div class="hint">Changes apply to future runs.</div>
        <chiso-ui-select class="field" label="Run conversation" .value=${this.formSessionMode}
          .options=${[{value:'reuse',label:'Same chat'},{value:'fresh',label:'New chat each run'}]}
          @change=${(event:Event) => { this.formSessionMode = (event.target as ChisoUISelect).value; }}></chiso-ui-select>
        <section class="trigger-group" aria-label="Schedule trigger">
          <h3>Schedule</h3>
          <chiso-ui-switch layout="row" label="Run on a schedule" .checked=${this.formScheduleEnabled}
            @change=${(event:Event) => { this.formScheduleEnabled = (event.target as ChisoUISwitch).checked; }}></chiso-ui-switch>
        ${this.formScheduleEnabled ? html`<div class="inline">
          <chiso-ui-text-field class="field" label="When should it run?"
            description="Examples: weekdays at 9am, every day at 6pm, every hour, or five-field cron."
            .value=${this.formSchedule}
            @input=${(event:InputEvent) => { this.formSchedule = (event.target as ChisoUITextField).value; }}></chiso-ui-text-field>
          <chiso-ui-text-field class="field" label="Time zone" description="IANA zone, such as America/New_York."
            .value=${this.formZone}
            @input=${(event:InputEvent) => { this.formZone = (event.target as ChisoUITextField).value; }}></chiso-ui-text-field>
        </div>` : nothing}
        </section>
        ${this.renderPhoneFields()}
        ${this.renderSignalFields()}
        ${this.editorChat?.workspaceId || this.formKnowledge ? html`
          <section class="trigger-group" aria-label="Project knowledge trigger">
            <h3>Project knowledge</h3>
            <chiso-ui-switch layout="row" label="Run when project knowledge changes" .checked=${this.formKnowledge} ?disabled=${editing}
              @change=${(event:Event) => { this.formKnowledge = (event.target as ChisoUISwitch).checked; }}></chiso-ui-switch>
          </section>` : nothing}
        <section class="trigger-group" aria-label="Work event trigger">
          <h3>Work events</h3>
          <div class="hint">Run when an item enters a selected state. Each transition starts at most one run; updates made by this job are ignored.</div>
          ${([['review','Enters review'],['blocked','Becomes blocked'],['done','Completes']] as const).map(([event,label])=>html`
            <chiso-ui-switch layout="row" label=${label} .checked=${this.formEvents.includes(event)}
              @change=${(change:Event) => this.toggleEvent(event,(change.target as ChisoUISwitch).checked)}></chiso-ui-switch>`)}
          ${this.formEvents.length ? html`
            <chiso-ui-select class="field" label="Project filter" description="Optional. Match items in this project."
              .value=${this.formProject} .options=${[{value:'',label:'All projects'},...sdkChats.projects.filter(project=>!project.remoteHost).map(project=>({value:project.id,label:project.name}))]}
              @change=${(event:Event) => { this.formProject=(event.target as ChisoUISelect).value; }}></chiso-ui-select>
            <chiso-ui-text-field class="field" label="Label filters" description="Optional. Comma separated; an item must have every label."
              .value=${this.formLabels} @input=${(event:InputEvent) => { this.formLabels=(event.target as ChisoUITextField).value; }}></chiso-ui-text-field>
          ` : nothing}
        </section>
        ` : this.formCommand ? this.renderCommandFields(editing) : html`<chiso-ui-text-field class="field" label="GitHub PR URL" description="Alert once every required check reports success on the current head." .value=${this.formPRURL} ?readonly=${editing} @input=${(event:InputEvent) => {this.formPRURL=(event.target as ChisoUITextField).value;}}></chiso-ui-text-field>`}
        <chiso-ui-switch layout="row" label=${this.formWatch ? 'Enable watch' : 'Enable job'} description=${this.formWatch ? 'Check quietly; alerts never start an agent turn' : 'Allow automatic runs from the selected triggers'}
          .checked=${this.formEnabled} ?disabled=${!!this.busy}
          @change=${(event:Event) => { this.formEnabled = (event.target as ChisoUISwitch).checked; }}></chiso-ui-switch>
        <div class="actions">
          <chiso-ui-button variant="secondary" @click=${() => { this.editorOpen = false; this.error = ''; }}>Cancel</chiso-ui-button>
          <chiso-ui-button variant="primary" ?busy=${this.busy === 'editor'}
            ?disabled=${!!this.busy || !this.formChat || !this.formName.trim() || (this.formWatch ? this.formCommand ? !this.commandExecutable.trim() : !this.formPRURL.trim() : !this.formBrief.trim())}
            @click=${() => void this.saveEditor()}>${editing ? 'Save changes' : this.formWatch ? 'Create watch' : 'Create job'}</chiso-ui-button>
        </div>
      </div>
    </chiso-ui-dialog>`;
  }

  override render() {
    const rows = this.jobs.filter(job => `${job.name} ${job.brief}`.toLowerCase().includes(this.query.toLowerCase())
      && (this.statusFilter === 'all' || this.status(job).toLowerCase().replace(' ', '-') === this.statusFilter));
    const priority = (job:Job) => ({'Needs attention':0,'Needs access':0,'Running':1,'Active':2,'Paused':3})[this.status(job)] ?? 4;
    rows.sort((a,b) => priority(a)-priority(b) || Date.parse(a.nextRun || '')-Date.parse(b.nextRun || '') || a.name.localeCompare(b.name));
    const active = this.jobs.filter(job => job.enabled).length;
    const attention = this.jobs.filter(job => ['Needs attention','Needs access'].includes(this.status(job))).length;
    const current = this.jobs.find(job => job.id === this.selectedJob);
    const statusOptions = [
      { value:'all', label:'All statuses' }, { value:'active', label:'Active' },
      { value:'watching', label:'Watching' }, { value:'delivered', label:'Delivered' }, { value:'paused', label:'Paused' }, { value:'running', label:'Running' },
      { value:'needs-attention', label:'Needs attention' }, { value:'needs-access', label:'Needs access' },
    ];
    return html`
      <chiso-ui-screen-header context="screen" heading="Jobs" with-title-icon><span slot="title-icon">${icon(CalendarClock, {size:18})}</span></chiso-ui-screen-header>
      <chiso-ui-page-intro description="Run on schedules or matching events">
        <chiso-ui-button slot="action" variant="primary" @click=${() => void this.openEditorForChat()}>＋ New job</chiso-ui-button>
      </chiso-ui-page-intro>
      ${this.menuJob ? html`<chiso-ui-menu label="Job actions" .reference=${this.menuTrigger || null}
        @menu-dismiss=${(event:CustomEvent<{restoreFocus:boolean}>) => this.closeMenu(event.detail.restoreFocus)}>
        <chiso-ui-menu-item ?disabled=${!!this.busy} @click=${() => { const job=this.jobs.find(item=>item.id===this.menuJob); if(job) void this.archive(job); }}>${icon(Archive,{size:16})} Archive job</chiso-ui-menu-item>
      </chiso-ui-menu>` : nothing}
      <main class="content">
        ${this.error || !this.editorOpen&&this.refreshError ? html`<chiso-ui-feedback kind="error" appearance="panel" data-notification-managed>${this.error || this.refreshError}</chiso-ui-feedback>` : nothing}
        <div class="summary"><span><strong>${this.jobs.length}</strong><small>Total jobs</small></span>
          <span><strong>${active}</strong><small>Enabled jobs</small></span>
          <span><strong>${attention}</strong><small>Need attention</small></span></div>
        <div class="toolbar">
          <chiso-ui-text-field type="search" aria-label="Search scheduled jobs" placeholder="Search jobs"
            .value=${this.query} @input=${(event:InputEvent) => { this.query = (event.target as ChisoUITextField).value; }}></chiso-ui-text-field>
          <chiso-ui-select aria-label="Filter jobs by status" .value=${this.statusFilter} .options=${statusOptions}
            @change=${(event:Event) => { this.statusFilter = (event.target as ChisoUISelect).value; }}></chiso-ui-select>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Job</th><th>Status</th><th>Triggers</th><th>Next run</th><th>Last run</th><th>Actions</th></tr></thead>
          <tbody>${rows.map(job => this.renderJobRow(job))}</tbody>
        </table>
        ${!rows.length ? html`<chiso-ui-feedback align="center">${this.jobs.length ? 'No jobs match your filters.' : 'No jobs yet. Use New job to choose a chat or start one.'}</chiso-ui-feedback>` : nothing}
        </div>
        ${current ? this.renderHistory(current) : nothing}
      </main>
      ${this.editorOpen ? this.renderEditor() : nothing}
    `;
  }

}

declare global { interface HTMLElementTagNameMap { 'chiso-scheduled-jobs': ChisoScheduledJobs } }

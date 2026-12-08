import { NotificationErrors } from '../lib/notification-errors.js';
import { notificationFetch as fetch } from '../lib/app-notifications.js';
import { popupPresence } from '../lib/popup-presence.js';
import { chatMenuItems } from '../lib/chat-menu-items.js';
import { openChatPopout } from '../lib/chat-popout.js';
import { subtleScrollbars } from '../lib/subtle-scrollbars.js';
import { apiPath } from '../lib/base-path.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { Archive, ArchiveRestore, Check, Ellipsis, Folder, FolderOpen, FolderPlus, MessageCircle, Network, Pencil, Pin, PinOff, Plus, Settings2, Trash2, X } from 'lucide';
import { icon } from '../lib/icons.js';
import { sdkChats, sdkHarnessLabel, type SDKChat, type SDKProject } from '../lib/sdk-chats.js';
import { remotesStore } from '../lib/remotes-store.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import type { ChisoUIDialog } from '../ui/dialog.js';
import type { ChisoUIMenu } from '../ui/menu.js';
import { pointReference, type PopupReference } from '../lib/floating-popup.js';
import '../ui/text-field.js';
import '../ui/select.js';
import '../ui/button.js';
import '../ui/dialog.js';
import '../ui/feedback.js';
import '../ui/list-row.js';
import '../ui/menu.js';
import './chiso-folder-picker.js';
import './chiso-chat-purge.js';
import './chiso-project-folder-dialog.js';
import { harnessMarks } from '../lib/harness-marks.js';

function harnessMark(chat: SDKChat, className = 'chat-icon') {
  return html`<span slot="icon" class="${className} harness-mark ${chat.state}" style=${`--harness-mark:url("${harnessMarks[chat.harness]}")`} title=${`${sdkHarnessLabel(chat.harness)} · ${chat.state}`}></span>`;
}

function harnessGlyph(chat: SDKChat) {
  return html`<span class="chat-icon harness-mark ${chat.state}" style=${`--harness-mark:url("${harnessMarks[chat.harness]}")`} aria-hidden="true"></span>`;
}

const ARCHIVE_PAGE_SIZE = 25;
const ARCHIVE_ROW_HEIGHT = 32;
interface ChatGroup { id: string; name: string; remoteHost?: string; project?: SDKProject; chats: SDKChat[]; archived?: boolean; archiveStart?: number; total?: number; loading?: boolean; archiveError?: string }
function groupKey(group: ChatGroup): string {
  return JSON.stringify([group.remoteHost || '', group.id]);
}

function disclosureKey(group: ChatGroup): string {
  return `chiso-sessions-project-disclosure:${groupKey(group)}`;
}

function readDisclosure(group: ChatGroup): boolean | undefined {
  try {
    const value = localStorage.getItem(disclosureKey(group));
    if (value === 'expanded') return true;
    if (value === 'collapsed') return false;
  } catch {
    // Storage may be unavailable.
  }
  return undefined;
}

// The retained desktop column and phone drawer share disclosure choices even
// when storage is unavailable. Each surface keeps its own scroll position.
const projectDisclosureChanges = new EventTarget();

type PinnedItem =
  | { kind:'project'; id:string; name:string; project:SDKProject }
  | { kind:'chat'; id:string; name:string; chat:SDKChat };
type PendingConfirmation = { kind:'remove-project'; id:string; name:string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

@customElement('chiso-chat-workspace')
export class ChisoChatWorkspace extends LitElement {
  private readonly notificationErrors = new NotificationErrors(this);
  @property({ attribute: false }) model!: ChatGroup;
  @property() selectedSession = '';
  @property({ type: Boolean, reflect: true }) drawer = false;
  @property({ type: Boolean }) filtered = false;
  @state() private open = true;
  @state() private purgeOpen = false;
  @state() private purgeChatId = '';
  @state() private purgeHost = '';
  private purgeTrigger?:HTMLElement;
  private projectDisclosure?: boolean;
  private readonly onProjectDisclosure = (event: Event) => {
    const { key, open } = (event as CustomEvent<{ key: string; open: boolean }>).detail;
    if (this.model?.project && groupKey(this.model) === key) {
      this.projectDisclosure = open;
      this.open = open;
    }
  };
  @state() private menuFor = '';
  @state() private contextMenu = false;
  @state() private contextReference: PopupReference | null = null;
  @state() private movingChatId = '';
  @state() private editing = false;
  @state() private editName = '';
  @state() private editPath = '';
  @state() private error = '';
  @state() private renamingId = '';
  @state() private renameDraft = '';
  @state() private pendingConfirmation?: PendingConfirmation;

  private readonly onOutsidePointer = (event: PointerEvent) => {
    const path = event.composedPath();
    const menu = this.renderRoot.querySelector('chiso-ui-menu');
    const trigger = this.menuFor === 'project' ? this.renderRoot.querySelector('.row .action.more') : this.renderRoot.querySelector(`.chat-row .chat-harness[data-chat-id="${CSS.escape(this.menuFor)}"], .chat-row .action.more[data-chat-id="${CSS.escape(this.menuFor)}"]`);
    if (this.menuFor && ![menu, trigger].some(el => el !== null && path.includes(el))) this.closeMenu();
  };
  private readonly onEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { this.menuFor = ''; this.contextMenu = false; this.renamingId = ''; }
  };
  override connectedCallback() {
    super.connectedCallback();
    if (this.filtered) this.open = true;
    else if (this.model?.archived || (this.model?.id === 'ungrouped' && !this.model.chats.some(chat => chat.id === this.selectedSession))) this.open = false;
    document.addEventListener('pointerdown', this.onOutsidePointer);
    document.addEventListener('keydown', this.onEscape);
    projectDisclosureChanges.addEventListener('change', this.onProjectDisclosure);
  }
  override disconnectedCallback() {
    document.removeEventListener('pointerdown', this.onOutsidePointer);
    document.removeEventListener('keydown', this.onEscape);
    projectDisclosureChanges.removeEventListener('change', this.onProjectDisclosure);
    super.disconnectedCallback();
  }
  override willUpdate(changed: Map<string, unknown>) {
    const previous = changed.get('model') as ChatGroup | undefined;
    if (changed.has('model') && this.model?.project && (!previous?.project || groupKey(previous) !== groupKey(this.model))) {
      this.projectDisclosure = readDisclosure(this.model);
      this.open = this.projectDisclosure ?? true;
    }
    if (changed.has('filtered') && this.filtered) this.open = true;
    // Archiving the selected chat updates this group's model. Keep the user's
    // Archived folder expansion choice instead of opening it as a side effect.
    if (this.projectDisclosure === undefined && !this.model?.archived && changed.has('selectedSession') && this.model?.chats.some(chat => chat.id === this.selectedSession)) this.open = true;
  }
  override updated(changed: Map<string, unknown>) {
    if ((changed.has('selectedSession') || changed.has('model')) && this.selectedSession) {
      this.renderRoot.querySelector<HTMLElement>('.chat-row[selected]')?.scrollIntoView({ block:'nearest' });
    }
    if (changed.has('movingChatId') && this.menuFor) requestAnimationFrame(() => this.renderRoot.querySelector<ChisoUIMenu>('chiso-ui-menu')?.focusFirst());
  }
  reveal() { this.open = true; this.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }

  private toggleDisclosure() {
    this.open = !this.open;
    this.closeMenu();
    if (this.model.project) {
      this.projectDisclosure = this.open;
      try {
        localStorage.setItem(disclosureKey(this.model), this.open ? 'expanded' : 'collapsed');
      } catch {
        // Keep the current row usable when storage is unavailable.
      }
      projectDisclosureChanges.dispatchEvent(new CustomEvent('change', { detail: { key: groupKey(this.model), open: this.open } }));
    }
    if (this.model.archived) {
      this.dispatchEvent(new CustomEvent(this.open ? 'archive-open' : 'archive-close', { bubbles:true, composed:true }));
    }
  }

  onSidebarScroll(viewport: DOMRect): void {
    if (!this.model.archived || !this.open) return;
    const list = this.renderRoot.querySelector<HTMLElement>('.archive-list');
    if (!list) return;
    const bounds = list.getBoundingClientRect();
    if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) return;
    const visibleEnd = Math.max(0, Math.ceil((Math.min(bounds.bottom, viewport.bottom) - bounds.top) / ARCHIVE_ROW_HEIGHT) - 1);
    const index = Math.min((this.model.total || 1) - 1, visibleEnd);
    this.dispatchEvent(new CustomEvent('archive-visible', { detail:{index}, bubbles:true, composed:true }));
  }

  static styles = css`
    ${subtleScrollbars}
    :host { display:block; margin:0 0 var(--ui-space-1); font:var(--ui-text-sm)/var(--ui-sidebar-row-line-height,1.35) var(--ui-font-sans); color:var(--ui-text); }
    :host([drawer]) { margin-bottom:0; }
    button { font:inherit; color:inherit; border:0; cursor:pointer; background:transparent; }
    .row,.chat-row { display:flex; align-items:center; min-height:var(--ui-list-row-height,var(--ui-control-md)); border-radius:var(--ui-radius-md); position:relative; -webkit-user-select:none; user-select:none; }
    .row:hover,.chat-row:hover { background:var(--ui-surface-hover); }
    .folder { display:inline-flex; align-items:center; justify-content:center; flex:none; line-height:0; }
    .folder { width:var(--ui-list-row-icon-size,var(--ui-space-6)); color:var(--ui-text-muted); }
    .host-label { display:inline-flex; align-items:center; gap:var(--ui-space-3); margin-left:auto; max-width:50%; min-width:0; padding-right:var(--ui-space-3); color:var(--ui-text-muted); font-size:var(--ui-text-xs); white-space:nowrap; }
    .host-label > span:first-child { min-width:0; overflow:hidden; text-overflow:ellipsis; }
    .host-dot { width:var(--ui-status-dot-size); height:var(--ui-status-dot-size); border-radius:50%; background:var(--ui-text-muted); }
    .host-dot.connected { background:var(--ui-success); }
    .action { flex:none; opacity:0; }
    .row .action { display:none; opacity:1; }
    .row:hover .host-label,.row:focus-within .host-label { display:none; }
    .row:hover .action,.row:focus-within .action { display:inline-flex; }
    .chat-row .action { display:none; opacity:1; }
    .chat-row .action.more { display:none; }
    .chat-row:hover .action,.chat-row:has(.chat:focus-within) .action { display:inline-flex; }
    .row:has(chiso-ui-menu) .action.more { display:inline-flex; opacity:1; }
    .chat-row:has(chiso-ui-menu) .action.more { display:inline-flex; opacity:1; }
    .row:has(chiso-ui-menu) .host-label { display:none; }
    .chats { margin:0; padding-left:var(--ui-sidebar-session-indent,var(--ui-space-8)); }
    .archive-list { box-sizing:border-box; }
    .archive-list .chat-row { height:var(--ui-space-9); min-height:var(--ui-space-9); }
    .archive-spacer { pointer-events:none; }
    .archive-scope { margin:0; padding:var(--ui-space-3); max-width:240px; color:var(--ui-text-muted); font-size:var(--ui-text-xs); overflow-wrap:anywhere; }
    .archive-status { padding:var(--ui-space-3); color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .result-meta { flex:none; margin-right:var(--ui-space-2); color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .chat-row[selected] { background:var(--ui-nav-selected); }
    .chat-icon { width:var(--ui-icon-md); height:var(--ui-icon-md); display:inline-flex; align-items:center; justify-content:center; flex:none; color:var(--ui-text-muted); }
    .chat-harness {
      --ui-control-sm:var(--ui-sidebar-row-hit-target,var(--ui-space-8));
      --ui-control-lg:var(--ui-sidebar-row-hit-target,var(--ui-control-lg));
      flex:none;
      width:var(--ui-sidebar-row-hit-target,var(--ui-space-8));
      height:var(--ui-sidebar-row-hit-target,var(--ui-space-8));
      margin-inline-start:calc(var(--ui-list-row-icon-size,var(--ui-space-6)) + var(--ui-list-row-icon-label-gap,var(--ui-space-4)) - var(--ui-sidebar-row-hit-target,var(--ui-space-8)));
    }
    :host([drawer]) .chat-harness,
    :host([drawer]) .chat-row .action.more {
      width:var(--ui-sidebar-row-hit-target,var(--ui-control-lg));
      height:var(--ui-sidebar-row-hit-target,var(--ui-control-lg));
      margin-inline-start:0;
    }
    .chat-harness::part(button) {
      justify-content:flex-start;
      padding-inline-start:calc(var(--ui-sidebar-row-hit-target,var(--ui-space-8)) - var(--ui-list-row-icon-size,var(--ui-space-6)) - var(--ui-list-row-icon-label-gap,var(--ui-space-4)));
    }
    :host([drawer]) .chat-harness::part(button) { justify-content:center; padding-inline-start:0; }
    .chat-label-copy { display:flex; align-items:center; width:100%; min-width:0; gap:var(--ui-space-2); }
    .chat-title { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .chat-host { flex:none; max-width:45%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--ui-text-muted); font-size:var(--ui-text-xs); font-weight:400; }
    .harness-mark { background:currentColor; -webkit-mask:var(--harness-mark) center/contain no-repeat; mask:var(--harness-mark) center/contain no-repeat; }
    .harness-mark.working { color:var(--ui-success); }
    .harness-mark.blocked,.harness-mark.failed { color:var(--ui-danger); }
    .row:has(.rename-input):focus-within,.chat-row:has(.rename-input):focus-within { outline:none; }
    .status { width:var(--ui-status-dot-size); height:var(--ui-status-dot-size); border-radius:50%; background:var(--ui-text-muted); flex:none; }
    .status.working { background:var(--ui-success); }
    .status.lane { display:inline-flex; align-items:center; justify-content:center; width:var(--ui-icon-xs); height:var(--ui-icon-xs); border-radius:0; background:none; color:var(--ui-text-muted); }
    .status.lane.starting,.status.lane.working { background:none; color:var(--ui-accent); }
    .status.lane.ready { color:var(--ui-success); }
    .status.lane.failed,.status.lane.uncertain { color:var(--ui-danger); }
    .status.chat { display:inline-flex; align-items:center; justify-content:center; width:var(--ui-icon-xs); height:var(--ui-icon-xs); border-radius:0; background:none; color:var(--ui-text-muted); }
    .status.chat.working { color:var(--ui-success); }
    .status.chat.failed,.status.chat.uncertain { color:var(--ui-danger); }
    .rename-input { flex:1; min-width:0; margin:var(--ui-space-1) var(--ui-space-2); -webkit-user-select:text; user-select:text; }
    .rename-save { flex:none; margin-right:var(--ui-space-2); }
    .editor { box-sizing:border-box; width:100%; max-height:calc(80dvh - var(--ui-space-8)); overflow:auto; padding:var(--ui-space-6); display:grid; gap:var(--ui-space-4); background:var(--ui-surface-overlay); }
    .editor-head { display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-4); }
    .editor-head h2 { margin:0; font-size:var(--ui-text-xl); line-height:1.25; }
    .editor-intro { margin:0 0 var(--ui-space-2); color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .editor chiso-ui-text-field { width:100%; }
    .field-label { color:var(--ui-text-muted); font-size:var(--ui-text-md); font-weight:600; }
    .source { display:flex; align-items:center; gap:var(--ui-space-2); }
    .source chiso-ui-text-field { flex:1; }
    .editor-actions { display:flex; justify-content:flex-end; gap:var(--ui-space-2); margin-top:var(--ui-space-3); }
    .confirmation { box-sizing:border-box; padding:var(--ui-space-7); background:var(--ui-surface-overlay); color:var(--ui-text); font:var(--ui-text-md)/1.5 var(--ui-font-sans); }
    .confirmation h2 { margin:0; font-size:var(--ui-text-xl); }
    .confirmation p { margin:var(--ui-space-4) 0 var(--ui-space-7); color:var(--ui-text-muted); }
    .confirmation-actions { display:flex; justify-content:flex-end; gap:var(--ui-space-4); }
    @media(max-width:550px) {
      .row .action,.chat-row .action { display:none; opacity:1; }
      .row .action.more,.chat-row .action.more,.row:not(:has(.action.more)) .action.new-chat { display:inline-flex; }
      .chat-row:hover .action:not(.more),.chat-row:has(.chat:focus-within) .action:not(.more) { display:none; }
    }
    @media(max-width:700px) { .editor { max-height:calc(100dvh - env(safe-area-inset-top) - var(--ui-space-8)); padding:var(--ui-space-5) var(--ui-space-5) calc(var(--ui-space-5) + env(safe-area-inset-bottom)); } }
  `;

  private chatHarnessButton(chat: SDKChat) {
    return html`<chiso-ui-button class="chat-harness" icon-only size="small" variant="quiet" tone="muted" data-chat-id=${chat.id}
      accessible-label=${`Options for ${chat.title}`} tooltip="Chat options" haspopup="menu" .expanded=${this.menuFor === chat.id}
      @click=${() => { this.menuFor = this.menuFor === chat.id ? '' : chat.id; this.contextMenu = false; }}>
      ${harnessGlyph(chat)}
    </chiso-ui-button>`;
  }
  private closeMenu() { this.menuFor = ''; this.contextMenu = false; this.contextReference = null; this.movingChatId = ''; }
  private dismissMenu(event: CustomEvent<{restoreFocus:boolean}>) {
    const target = this.menuFor;
    this.closeMenu();
    if (!event.detail.restoreFocus) return;
    void this.updateComplete.then(() => {
      const row = target === 'project' ? this.renderRoot.querySelector('.row') : [...this.renderRoot.querySelectorAll('.chat-row')].find(element => element.querySelector<HTMLElement>('[data-chat-id]')?.getAttribute('data-chat-id') === target);
      (row?.querySelector<HTMLElement>('.chat-harness') || row?.querySelector<HTMLElement>('.action.more') || row?.querySelector<HTMLElement>('.chat'))?.focus();
    });
  }
  private showContext(event: MouseEvent, target: string) {
    event.preventDefault();
    this.menuFor = target;
    this.contextMenu = true;
    this.contextReference = pointReference(event, event.currentTarget as Element);
    this.movingChatId = '';
  }
  private startRename(id: string, title: string) {
    this.closeMenu();
    this.renamingId = id;
    this.renameDraft = title;
    void this.updateComplete.then(() => this.shadowRoot?.querySelector<ChisoUITextField>('.rename-input')?.focus());
  }
  private async saveRename() {
    const id = this.renamingId;
    const title = this.renameDraft.trim();
    if (!id || !title) return;
    try {
      await sdkChats.rename(id, title);
      this.renamingId = ''; this.error = '';
    } catch (error) { this.error = errorMessage(error); }
  }
  startEdit() {
    const project = this.model.project;
    if (!project) return;
    this.closeMenu();
    this.editName = project.name;
    this.editPath = project.path;
    this.error = '';
    this.editing = true;
    void this.updateComplete.then(async () => {
      await this.renderRoot.querySelector<ChisoUIDialog>('chiso-ui-dialog')?.updateComplete;
      this.renderRoot.querySelector<ChisoUITextField>('.editor chiso-ui-text-field')?.focus();
    });
  }
  private async saveProject() {
    try {
      await sdkChats.updateProject(this.model.id, { name:this.editName.trim(), ...(this.model.project?.managedFolder ? {} : {path:this.editPath.trim()}) });
      this.editing = false; this.error = '';
    } catch (error) { this.error = errorMessage(error); }
  }
  requestRemoveProject() {
    this.closeMenu();
    if (!this.model.project) return;
    this.pendingConfirmation = { kind:'remove-project', id:this.model.id, name:this.model.name };
  }
  private async confirmPendingAction() {
    const pending = this.pendingConfirmation;
    if (!pending) return;
    this.pendingConfirmation = undefined;
    try {
      await sdkChats.removeProject(pending.id);
      this.error = '';
    } catch (error) { this.error = errorMessage(error); }
  }
  private async pinProject() {
    this.closeMenu();
    try { await sdkChats.updateProject(this.model.id, { pinned: !this.model.project?.pinned }); this.error = ''; }
    catch (error) { this.error = errorMessage(error); }
  }
  async disconnectRemote() {
    const host = this.model.remoteHost || this.model.project?.remoteHost;
    if (!host) return;
    this.closeMenu();
    try {
      const response = await fetch(apiPath(`/api/remotes/${encodeURIComponent(host)}/disconnect`), {method:'POST'});
      if (!response.ok) throw new Error((await response.text()).trim() || `Disconnect failed (${response.status})`);
      remotesStore.forget(host);
      this.error = '';
      await sdkChats.refresh();
    } catch (error) { this.error = `Could not disconnect: ${errorMessage(error)}`; }
  }
  private async pinChat(chat: SDKChat) {
    this.closeMenu();
    try { await sdkChats.setPinned(chat.id, !chat.pinned); this.error = ''; }
    catch (error) { this.error = errorMessage(error); }
  }
  async toggleArchive(chat: SDKChat) {
    this.closeMenu();
    try { await sdkChats.setArchived(chat.id, !chat.archived); this.error = ''; }
    catch (error) { this.error = errorMessage(error); }
  }
  private async moveChat(chat: SDKChat, projectId: string) {
    this.closeMenu();
    try { await sdkChats.moveChat(chat.id, projectId); this.error = ''; }
    catch (error) { this.error = `Could not move chat: ${errorMessage(error)}`; }
  }
  private openChat(chat: SDKChat) {
    this.closeMenu();
    this.dispatchEvent(new CustomEvent('chat-open', { detail:{sessionId:chat.id}, bubbles:true, composed:true }));
  }
  newProjectChat() {
    this.closeMenu();
    this.dispatchEvent(new CustomEvent('chat-new-project', { detail:{projectId:this.model.id,remoteHost:this.model.remoteHost || this.model.project?.remoteHost || ''}, bubbles:true, composed:true }));
  }
  private projectMenu() {
    const p = this.model.project!;
    return html`<chiso-ui-menu .reference=${this.contextMenu ? this.contextReference : null} .placement=${this.contextMenu ? 'bottom-start' : 'bottom-end'} label="Project actions" @menu-dismiss=${this.dismissMenu}>
      <p class="archive-scope">${p.name} · ${sdkChats.remoteHosts.find(host => host.id === p.remoteHost)?.name || 'This machine'}</p>
      <chiso-ui-menu-item @click=${() => this.newProjectChat()}>${icon(Plus,{size:14})} New chat</chiso-ui-menu-item>
      <chiso-ui-menu-item @click=${() => { this.closeMenu(); this.dispatchEvent(new CustomEvent('archive-finished-work', {detail:{projectId:p.id,host:p.remoteHost || '',name:p.name},bubbles:true,composed:true})); }}>${icon(Archive,{size:14})} Archive finished Work sessions</chiso-ui-menu-item>
      <chiso-ui-menu-item @click=${() => this.startEdit()}>${icon(Settings2,{size:14})} Edit folder</chiso-ui-menu-item>
      <chiso-ui-menu-item @click=${() => void this.pinProject()}>${icon(p.pinned ? PinOff : Pin,{size:14})} ${p.pinned ? 'Unpin project' : 'Pin project'}</chiso-ui-menu-item>
      ${p.remoteHost ? html`<chiso-ui-menu-item @click=${() => void this.disconnectRemote()}>${icon(Network,{size:14})} Disconnect ${sdkChats.remoteHosts.find(host => host.id === p.remoteHost)?.name || p.remoteHost}</chiso-ui-menu-item>` : nothing}
      <chiso-ui-menu-item tone="danger" @click=${() => this.requestRemoveProject()}>${icon(Trash2,{size:14})} Remove from Sessions</chiso-ui-menu-item>
    </chiso-ui-menu>`;
  }
  private remoteMenu() {
    const host = this.model.remoteHost!;
    return html`<chiso-ui-menu .reference=${this.contextMenu ? this.contextReference : null} .placement=${this.contextMenu ? 'bottom-start' : 'bottom-end'} label="Remote actions" @menu-dismiss=${this.dismissMenu}>
      <chiso-ui-menu-item @click=${() => this.newProjectChat()}>${icon(Plus,{size:14})} New chat</chiso-ui-menu-item>
      <chiso-ui-menu-item @click=${() => void this.disconnectRemote()}>${icon(Network,{size:14})} Disconnect ${sdkChats.remoteHosts.find(item => item.id === host)?.name || host}</chiso-ui-menu-item>
    </chiso-ui-menu>`;
  }
  private chatMenu(chat: SDKChat) {
    const moving = this.movingChatId === chat.id;
    return html`<chiso-ui-menu .reference=${this.contextMenu ? this.contextReference : null} .placement=${this.contextMenu ? 'bottom-start' : 'bottom-end'} label=${moving ? 'Move chat to project' : 'Chat actions'} @menu-dismiss=${this.dismissMenu}>
      ${chatMenuItems(chat, moving, {
        open: () => this.openChat(chat),
        popOut: () => { this.closeMenu(); this.error = openChatPopout({sessionId:chat.id, host:chat.remoteHost || ''}); },
        pin: () => void this.pinChat(chat),
        rename: () => this.startRename(chat.id, chat.title),
        archive: () => void this.toggleArchive(chat),
        deletePermanently: () => { this.purgeTrigger=this.renderRoot.querySelector<HTMLElement>(`[data-chat-id="${CSS.escape(chat.id)}"]`) || undefined; this.closeMenu();this.purgeChatId=chat.id;this.purgeHost=chat.remoteHost || '';this.purgeOpen=true; },
        chooseProject: () => { this.movingChatId = chat.id; },
        move: project => void this.moveChat(chat, project),
        back: () => { this.movingChatId = ''; },
      })}
    </chiso-ui-menu>`;
  }

  override render() {
    const group = this.model;
    return html`
      <div class="row ${group.archived ? 'archived' : ''}" @contextmenu=${(e:MouseEvent) => { if (group.project || group.remoteHost) this.showContext(e, 'project'); }}>
        <chiso-ui-list-row class="group" variant="group" label=${group.name} tooltip=${group.project?.managedFolder ? group.name : group.project?.path || group.name} expandable .expanded=${this.open} ?muted=${group.archived} @click=${this.toggleDisclosure}>
          <span slot="icon" class="folder">${icon(group.project?.remoteHost || group.remoteHost ? Network : group.archived ? Archive : group.id === 'ungrouped' ? MessageCircle : this.open ? FolderOpen : Folder, { size: 16 })}</span>
        </chiso-ui-list-row>
          ${group.project?.remoteHost || group.remoteHost ? html`<span class="host-label" title=${`Remote project on ${group.project?.remoteHost || group.remoteHost}`}><span>${sdkChats.remoteHosts.find(host => host.id === (group.project?.remoteHost || group.remoteHost))?.name || group.project?.remoteHost || group.remoteHost}</span><span class="host-dot ${sdkChats.remoteHosts.find(host => host.id === (group.project?.remoteHost || group.remoteHost))?.state || ''}" aria-label=${sdkChats.remoteHosts.find(host => host.id === (group.project?.remoteHost || group.remoteHost))?.state || 'unavailable'}></span></span>` : nothing}
          ${group.archived ? html`<chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Clean up archived chats" tooltip="Clean up archived chats" @click=${(event:Event) => {this.purgeTrigger=event.currentTarget as HTMLElement;this.purgeChatId='';this.purgeHost='';this.purgeOpen=true;}}>${icon(Trash2,{size:15})}</chiso-ui-button>` : nothing}
          ${!group.archived ? html`<chiso-ui-button class="action new-chat" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`New chat in ${group.name}`} tooltip=${`New chat in ${group.name}`} @click=${() => this.newProjectChat()}>${icon(Plus,{size:15})}</chiso-ui-button>` : nothing}
          ${group.project ? html`
            <chiso-ui-button class="action" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`${group.project.pinned ? 'Unpin' : 'Pin'} ${group.name}`} tooltip=${group.project.pinned ? 'Unpin project' : 'Pin project'} @click=${() => void this.pinProject()}>${icon(group.project.pinned ? PinOff : Pin,{size:14})}</chiso-ui-button>
            <chiso-ui-button class="action" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`Edit ${group.name}`} tooltip="Edit project" @click=${() => this.startEdit()}>${icon(Pencil,{size:14})}</chiso-ui-button>
            <chiso-ui-button class="action more" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`Project options for ${group.name}`} tooltip="Project options" haspopup="menu" .expanded=${this.menuFor === 'project'} @click=${() => { this.menuFor = this.menuFor === 'project' ? '' : 'project'; this.contextMenu = false; }}>${icon(Ellipsis,{size:16})}</chiso-ui-button>` : group.remoteHost ? html`<chiso-ui-button class="action more" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`Remote options for ${group.remoteHost}`} tooltip="Remote options" haspopup="menu" .expanded=${this.menuFor === 'project'} @click=${() => { this.menuFor = this.menuFor === 'project' ? '' : 'project'; this.contextMenu = false; }}>${icon(Ellipsis,{size:16})}</chiso-ui-button>` : nothing}
        ${popupPresence(this.menuFor === 'project' ? group.project ? this.projectMenu() : group.remoteHost ? this.remoteMenu() : nothing : nothing)}
      </div>
      ${this.purgeOpen ? html`<chiso-chat-purge open .chatId=${this.purgeChatId} .host=${this.purgeHost} @dismiss=${() => {this.purgeOpen=false;void this.updateComplete.then(()=>{if(this.purgeTrigger?.isConnected)this.purgeTrigger.focus();else this.renderRoot.querySelector<HTMLElement>('.group')?.focus();});}} @purge-progress=${() => this.dispatchEvent(new CustomEvent('archive-open',{bubbles:true,composed:true}))}></chiso-chat-purge>` : nothing}
      ${popupPresence(this.editing && group.project ? html`<chiso-ui-dialog size="compact" presentation="adaptive" label="Edit folder" open @dismiss=${() => { this.editing=false; this.error=''; }}><div class="editor">
        <div class="editor-head"><h2>Edit folder</h2><chiso-ui-button variant="quiet" size="small" icon-only accessible-label="Close folder editor" @click=${() => { this.editing=false; this.error=''; }}>${icon(X,{size:18})}</chiso-ui-button></div>
        <chiso-ui-text-field label="Project name" aria-label="Edit project name" .value=${this.editName} @input=${(e:Event) => { this.editName = (e.target as ChisoUITextField).value; }}></chiso-ui-text-field>
        ${group.project.managedFolder ? html`<p class="editor-intro">This project uses Chiso’s private storage.</p>` : html`<label class="field-label">Project folder<chiso-folder-picker field label="Project folder" .remoteHost=${group.project.remoteHost || ''} .value=${this.editPath} .base=${this.editPath} @folder-selected=${(event:CustomEvent<{path:string}>) => { this.editPath = event.detail.path; }}></chiso-folder-picker></label>`}
        ${this.error ? html`<chiso-ui-feedback kind="error" appearance="panel" density="compact">${this.error}</chiso-ui-feedback>` : nothing}
        <div class="editor-actions"><chiso-ui-button size="small" variant="quiet" @click=${() => { this.editing=false; this.error=''; }}>Cancel</chiso-ui-button><chiso-ui-button size="small" variant="primary" ?disabled=${!this.editName.trim() || (!group.project.managedFolder && !this.editPath.trim())} @click=${() => void this.saveProject()}>Save folder</chiso-ui-button></div>
      </div></chiso-ui-dialog>` : nothing)}
      ${popupPresence(this.pendingConfirmation ? html`<chiso-ui-dialog size="compact" presentation="adaptive" label="Remove project" open @dismiss=${() => { this.pendingConfirmation=undefined; }}><div class="confirmation">
        <h2>Remove project?</h2>
        <p>Remove “${this.pendingConfirmation.name}” from Sessions? Its chats will move to Chat. The folder stays on disk.</p>
        <div class="confirmation-actions"><chiso-ui-button variant="secondary" @click=${() => { this.pendingConfirmation=undefined; }}>Cancel</chiso-ui-button><chiso-ui-button variant="danger" @click=${() => void this.confirmPendingAction()}>Remove project</chiso-ui-button></div>
      </div></chiso-ui-dialog>` : nothing)}
      ${this.error && !this.editing ? html`<chiso-ui-feedback kind="error" appearance="panel" density="compact">${this.error}</chiso-ui-feedback>` : nothing}
      ${this.open ? html`<div class=${group.archived ? 'chats archive-list' : 'chats'} role=${group.archived ? 'region' : nothing} aria-label=${group.archived ? 'Archived sessions' : nothing}>
        ${group.archived ? html`<div class="archive-spacer" style=${`height:${(group.archiveStart || 0) * ARCHIVE_ROW_HEIGHT}px`}></div>` : nothing}
        ${repeat(group.chats, chat => chat.id, chat => html`
        <div class="chat-row" ?selected=${this.selectedSession === chat.id} @contextmenu=${(e:MouseEvent) => this.showContext(e,chat.id)}>
          ${this.renamingId === chat.id ? html`<chiso-ui-text-field class="rename-input" aria-label="Chat name" .value=${this.renameDraft} @input=${(e:Event) => { this.renameDraft = (e.target as ChisoUITextField).value; }} @keydown=${(e:KeyboardEvent) => { if (e.key === 'Enter') void this.saveRename(); if (e.key === 'Escape') this.renamingId = ''; }}></chiso-ui-text-field><chiso-ui-button class="rename-save" variant="quiet" size="small" icon-only accessible-label="Save chat name" @click=${() => void this.saveRename()}>${icon(Check,{size:14})}</chiso-ui-button>` : html`
            ${!this.drawer ? this.chatHarnessButton(chat) : nothing}
            <chiso-ui-list-row class="chat" label=${chat.title} tooltip=${`${chat.title}\n${group.project?.managedFolder ? 'No folder' : chat.projectPath || 'Folder unknown'}`} ?hide-icon=${!this.drawer} ?selected=${this.selectedSession === chat.id} @click=${() => this.openChat(chat)}>
              ${this.drawer ? html`<span slot="icon" class="chat-icon" aria-hidden="true"></span>` : nothing}
              ${chat.remoteHost ? html`<span slot="label" class="chat-label-copy"><span class="chat-title">${chat.title}</span><span class="chat-host">${sdkChats.remoteHosts.find(host => host.id === chat.remoteHost)?.name || chat.remoteHost}</span></span>` : nothing}
            </chiso-ui-list-row>
            ${chat.purgedSideParentId ? html`<span class="result-meta" title=${`Original parent ${chat.purgedSideParentId} was permanently purged`}>Parent purged</span>` : nothing}
            ${this.filtered && chat.archived ? html`<span class="result-meta" title="Archived session">Archived</span>` : nothing}
            ${this.drawer ? this.chatHarnessButton(chat) : nothing}
            <chiso-ui-button class="action" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`${chat.pinned ? 'Unpin' : 'Pin'} ${chat.title}`} tooltip=${chat.pinned ? 'Unpin chat' : 'Pin chat'} @click=${() => void this.pinChat(chat)}>${icon(chat.pinned ? PinOff : Pin,{size:14})}</chiso-ui-button>
            <chiso-ui-button class="action" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`${chat.archived ? 'Restore' : 'Archive'} ${chat.title}`} tooltip=${chat.archived ? 'Restore chat' : 'Archive chat'} @click=${() => void this.toggleArchive(chat)}>${icon(chat.archived ? ArchiveRestore : Archive,{size:14})}</chiso-ui-button>`}

          ${popupPresence(this.menuFor === chat.id ? this.chatMenu(chat) : nothing)}
        </div>`)}
        ${group.archived ? html`<div class="archive-spacer" style=${`height:${Math.max(0,(group.total || 0) - (group.archiveStart || 0) - group.chats.length) * ARCHIVE_ROW_HEIGHT}px`}></div>${group.loading ? html`<div class="archive-status" role="status">Loading archived sessions…</div>` : group.archiveError ? html`<div class="archive-status" role="alert">${group.archiveError}</div>` : !group.total ? html`<div class="archive-status">No archived sessions</div>` : nothing}` : nothing}
      </div>` : nothing}
    `;
  }
}

@customElement('chiso-chat-list')
export class ChisoChatList extends LitElement {
  private readonly notificationErrors = new NotificationErrors(this);
  @state() private version = 0;
  @state() private pinError = '';
  @state() private sweepMenu = false;
  @state() private sweepBusy = false;
  @state() private sweepFeedback = '';
  @state() private sweepWarning = false;
  private readonly dismissSweep = (event?:CustomEvent<{restoreFocus:boolean}>) => {
    this.sweepMenu = false;
    if (event?.detail.restoreFocus) void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('[accessible-label="Finished Work session actions"]')?.focus());
  };
  private readonly onSweepPointer = (event:PointerEvent) => {
    if (!event.composedPath().includes(this.renderRoot.querySelector('.sweep-actions') as EventTarget)) this.dismissSweep();
  };
  private sweepScope() {
    return `All projects · ${['This machine',...sdkChats.remoteHosts.map(host => host.name)].join(', ')}`;
  }
  private async sweepFinishedWork(scope?:{projectId:string;host:string;name:string}) {
    if (this.sweepBusy) return;
    this.sweepBusy = true;
    this.sweepMenu = false;
    const label = scope ? `${scope.name} · ${sdkChats.remoteHosts.find(host => host.id === scope.host)?.name || 'This machine'}` : this.sweepScope();
    this.sweepFeedback = `${label}: Checking finished Work sessions…`;
    this.sweepWarning = false;
    try {
      const result = await sdkChats.archiveFinishedWork(scope, this.selectedSession);
      const reasons:Record<string,string> = {current:'current',unfinished:'unfinished Work',active:'active or uncertain',changed:'changed'};
      const skipped = Object.entries(result.skipped).map(([reason,count]) => `${count} ${reasons[reason] || reason}`).join(', ');
      this.sweepWarning = result.failed > 0 || result.unavailable.length > 0;
      this.sweepFeedback = `${label}: ${result.archived ? `Archived ${result.archived} session${result.archived === 1 ? '' : 's'}.` : this.sweepWarning ? 'Archived 0 sessions.' : 'No finished Work sessions to archive.'}${skipped ? ` Skipped ${skipped}.` : ''}${result.failed ? ` ${result.failed} failed; retry to finish.` : ''}${result.unavailable.length ? ` Could not check ${result.unavailable.join(', ')}; retry when available.` : ''} Restore from Archived.`;
      if (this.archiveExpanded) this.refreshArchive();
    } catch (error) {
      this.sweepWarning = true;
      this.sweepFeedback = `${label}: Could not complete cleanup. ${errorMessage(error)} Retry is safe.`;
    } finally { this.sweepBusy = false; }
  }

  @state() private pinnedMenuFor = '';
  @state() private pinnedMenuContext = false;
  @state() private pinnedContextReference: PopupReference | null = null;
  @state() private pinnedMovingChatId = '';
  @state() private pinnedRenamingChatId = '';
  @state() private pinnedRenameDraft = '';
  @state() private archiveRows: SDKChat[] = [];
  @state() private archiveStart = 0;
  @state() private archiveTotal = 0;
  @state() private archiveLoading = false;
  @state() private archiveError = '';
  private archiveGeneration = 0;
  private archiveExpanded = false;
  private archiveAnchorPage = 0;
  private archivePages = new Map<number, SDKChat[]>();
  private archivePending = new Set<number>();
  private lastArchivedCount = 0;
  @property() selectedSession = '';
  @property({ type: Boolean, reflect: true }) drawer = false;
  private unsub?: () => void;
  private readonly onChatOpen = (event: Event) => {
    const id = (event as CustomEvent<{ sessionId: string }>).detail?.sessionId;
    if (id) this.selectedSession = id;
  };
  private readonly onPinnedOutsidePointer = (event: PointerEvent) => {
    if (!this.pinnedMenuFor) return;
    const path = event.composedPath();
    const menu = this.renderRoot.querySelector('.pin-row chiso-ui-menu');
    const trigger = this.renderRoot.querySelector(`[data-pin-menu="${CSS.escape(this.pinnedMenuFor)}"]`);
    if (!path.includes(menu as EventTarget) && !path.includes(trigger as EventTarget)) this.closePinnedMenu();
  };
  private readonly onPinnedEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { this.closePinnedMenu(); this.pinnedRenamingChatId = ''; }
  };
  static styles = css`
    ${subtleScrollbars}
    :host { display:block; color:var(--ui-text-muted); font:var(--ui-text-sm)/var(--ui-sidebar-row-line-height,1.35) var(--ui-font-sans); }
    :host([drawer]) {
      --ui-sidebar-session-indent:0px;
      --ui-list-row-height:var(--ui-sidebar-session-row-height);
      --ui-list-row-icon-size:var(--ui-icon-md);
      --ui-list-row-icon-label-gap:var(--ui-sidebar-nav-icon-label-gap);
      --ui-list-row-horizontal-padding:var(--ui-sidebar-nav-horizontal-padding);
      --ui-list-row-vertical-padding:0px;
      --ui-sidebar-row-hit-target:44px;
      --ui-sidebar-row-line-height:1.25;
    }
    .heading { padding:var(--ui-space-4) var(--ui-list-row-horizontal-padding,var(--ui-space-2)) var(--ui-space-1); font-size:var(--ui-sidebar-section-font-size,inherit); font-weight:600; line-height:var(--ui-sidebar-row-line-height,1.35); letter-spacing:0; text-transform:none; }
    .heading-row { display:flex; align-items:center; justify-content:space-between; }
    .heading-actions { display:flex; align-items:center; }
    .sweep-actions { position:relative; }
    .sweep-scope { margin:0; padding:var(--ui-space-3); max-width:240px; font-size:var(--ui-text-xs); color:var(--ui-text-muted); overflow-wrap:anywhere; }
    .sweep-feedback { margin:var(--ui-space-2); overflow-wrap:anywhere; }

    .pinned { margin-bottom:var(--ui-space-4); }
    .pin-row { box-sizing:border-box; width:100%; display:flex; align-items:center; min-height:var(--ui-list-row-height,var(--ui-control-md)); padding-block:var(--ui-list-row-vertical-padding,var(--ui-space-1)); border-radius:var(--ui-radius-md); color:var(--ui-text); position:relative; -webkit-user-select:none; user-select:none; }
    .pin-row:hover,.pin-row:focus-within { background:var(--ui-surface-hover); }
    .pin-row[selected] { background:var(--ui-nav-selected); }
    .pin-icon { display:flex; flex:none; width:var(--ui-icon-md); height:var(--ui-icon-md); align-items:center; justify-content:center; color:var(--ui-text-muted); }
    .pin-icon.harness-mark { background:currentColor; -webkit-mask:var(--harness-mark) center/contain no-repeat; mask:var(--harness-mark) center/contain no-repeat; }
    .pin-icon.harness-mark.working { color:var(--ui-success); }
    .pin-icon.harness-mark.blocked,.pin-icon.harness-mark.failed { color:var(--ui-danger); }
    .pin-icon.lane.starting,.pin-icon.lane.working { color:var(--ui-accent); }
    .pin-icon.lane.ready { color:var(--ui-success); }
    .pin-icon.lane.failed,.pin-icon.lane.uncertain { color:var(--ui-danger); }
    .pin-action { display:none; flex:none; }
    .pin-row:hover .pin-action,.pin-row:focus-within .pin-action { display:inline-flex; }
    .pin-row:has(chiso-ui-menu) .pin-action.more { display:inline-flex; }
    .pin-rename { flex:1; min-width:0; margin:var(--ui-space-1) var(--ui-space-2); -webkit-user-select:text; user-select:text; }
    .pin-rename-save { flex:none; margin-right:var(--ui-space-2); }
    .pin-feedback { margin:var(--ui-space-1) var(--ui-space-2) var(--ui-space-4); }
    .project-preview { overflow-wrap:anywhere; color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    @media(hover:none), (max-width:550px) {
      .pin-row:hover .pin-action:not(.more),.pin-row:focus-within .pin-action:not(.more) { display:none; }
      .pin-row .pin-action.more { display:inline-flex; }
    }
  `;
  override connectedCallback() {
    super.connectedCallback();
    this.addEventListener('chat-open', this.onChatOpen);
    document.addEventListener('pointerdown', this.onSweepPointer);
    document.addEventListener('pointerdown', this.onPinnedOutsidePointer);
    document.addEventListener('keydown', this.onPinnedEscape);
    this.lastArchivedCount = sdkChats.archivedCount;
    this.unsub=sdkChats.subscribe(() => {
      this.version++;
      if (this.archiveExpanded && sdkChats.archivedCount !== this.lastArchivedCount) this.refreshArchive();
      this.lastArchivedCount = sdkChats.archivedCount;
    });
    void sdkChats.refresh();
  }
  override disconnectedCallback() { document.removeEventListener('pointerdown', this.onSweepPointer); this.removeEventListener('chat-open', this.onChatOpen); document.removeEventListener('pointerdown', this.onPinnedOutsidePointer); document.removeEventListener('keydown', this.onPinnedEscape); this.unsub?.(); super.disconnectedCallback(); }
  override updated(changed: Map<string, unknown>) {
    if (changed.has('sweepMenu') && this.sweepMenu) requestAnimationFrame(() => this.renderRoot.querySelector<ChisoUIMenu>('.sweep-actions chiso-ui-menu')?.focusFirst());
    if (changed.has('pinnedMovingChatId') && this.pinnedMenuFor) requestAnimationFrame(() => this.renderRoot.querySelector<ChisoUIMenu>('.pin-row chiso-ui-menu')?.focusFirst());
  }
  private openArchive() {
    this.archiveExpanded = true;
    this.archiveAnchorPage = 0;
    this.refreshArchive();
  }
  private refreshArchive() {
    this.archiveGeneration++;
    this.archivePages.clear();
    this.archivePending.clear();
    this.archiveRows = [];
    this.archiveStart = this.archiveAnchorPage * ARCHIVE_PAGE_SIZE;
    this.archiveError = '';
    void this.ensureArchivePage(this.archiveAnchorPage);
  }
  private showArchiveWindow() {
    for (const page of this.archivePages.keys()) if (Math.abs(page - this.archiveAnchorPage) > 1) this.archivePages.delete(page);
    const page = this.archivePages.has(this.archiveAnchorPage) ? this.archiveAnchorPage
      : this.archivePages.has(this.archiveAnchorPage - 1) ? this.archiveAnchorPage - 1
      : this.archivePages.has(this.archiveAnchorPage + 1) ? this.archiveAnchorPage + 1 : -1;
    if (page < 0) { this.archiveRows = []; this.archiveStart = this.archiveAnchorPage * ARCHIVE_PAGE_SIZE; }
    else {
      let first = page, last = page;
      while (this.archivePages.has(first - 1) && first > this.archiveAnchorPage - 1) first--;
      while (this.archivePages.has(last + 1) && last < this.archiveAnchorPage + 1) last++;
      this.archiveStart = first * ARCHIVE_PAGE_SIZE;
      this.archiveRows = Array.from({length:last-first+1}, (_,i) => this.archivePages.get(first+i) || []).flat();
    }
    this.archiveLoading = !this.archivePages.has(this.archiveAnchorPage) && this.archivePending.has(this.archiveAnchorPage);
  }
  private async ensureArchivePage(page:number) {
    if (!this.archiveExpanded || page < 0 || (this.archiveTotal > 0 && page * ARCHIVE_PAGE_SIZE >= this.archiveTotal) || this.archivePages.has(page) || this.archivePending.has(page)) return;
    const generation = this.archiveGeneration;
    this.archivePending.add(page);
    this.showArchiveWindow();
    try {
      const result = await sdkChats.archived(page);
      if (generation !== this.archiveGeneration || !this.archiveExpanded) return;
      this.archiveTotal = result.total;
      this.archivePages.set(page, result.chats);
      this.archiveError = '';
    } catch (error) { if (generation === this.archiveGeneration) this.archiveError = error instanceof Error ? error.message : String(error); }
    finally { if (generation === this.archiveGeneration) { this.archivePending.delete(page); this.showArchiveWindow(); } }
  }
  private onArchiveVisible(index:number) {
    const page = Math.floor(index / ARCHIVE_PAGE_SIZE);
    if (page !== this.archiveAnchorPage) { this.archiveAnchorPage = page; this.showArchiveWindow(); }
    void this.ensureArchivePage(page);
    if (index % ARCHIVE_PAGE_SIZE >= 8) void this.ensureArchivePage(page + 1);
    if (index % ARCHIVE_PAGE_SIZE <= 5) void this.ensureArchivePage(page - 1);
  }
  onSidebarScroll(viewport: DOMRect): void {
    this.renderRoot.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace').forEach(workspace => workspace.onSidebarScroll(viewport));
  }
  private closeArchive() {
    this.archiveExpanded = false; this.archiveGeneration++;
    this.archivePages.clear(); this.archivePending.clear();
    this.archiveRows = []; this.archiveStart = 0; this.archiveTotal = 0; this.archiveAnchorPage = 0; this.archiveLoading = false; this.archiveError = '';
  }
  private locateProject(id: string) {
    this.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace').forEach(row => { if (row.model.id === id) row.reveal(); });
  }
  private workspaceForProject(id: string): ChisoChatWorkspace | undefined {
    return [...this.renderRoot.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace')].find(row => row.model.id === id);
  }
  private workspaceForChat(id: string): ChisoChatWorkspace | undefined {
    return [...this.renderRoot.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace')].find(row => row.model.chats.some(chat => chat.id === id));
  }
  private closePinnedMenu() {
    this.pinnedMenuFor = '';
    this.pinnedMenuContext = false;
    this.pinnedContextReference = null;
    this.pinnedMovingChatId = '';
  }
  private showPinnedContext(event: MouseEvent, item: PinnedItem) {
    if (this.pinnedRenamingChatId === item.id) return;
    event.preventDefault();
    this.pinnedMenuFor = `${item.kind}:${item.id}`;
    this.pinnedMenuContext = true;
    this.pinnedContextReference = pointReference(event, event.currentTarget as Element);
    this.pinnedMovingChatId = '';
  }
  private dismissPinnedMenu(event: CustomEvent<{restoreFocus:boolean}>) {
    const target = this.pinnedMenuFor;
    this.closePinnedMenu();
    if (event.detail.restoreFocus) void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(`[data-pin-menu="${CSS.escape(target)}"]`)?.focus());
  }
  private openPinnedProjectChat(project: SDKProject) {
    this.closePinnedMenu();
    this.workspaceForProject(project.id)?.newProjectChat();
  }
  private editPinnedProject(id: string) {
    this.closePinnedMenu();
    this.workspaceForProject(id)?.startEdit();
  }
  private removePinnedProject(id: string) {
    this.closePinnedMenu();
    this.workspaceForProject(id)?.requestRemoveProject();
  }
  private async disconnectPinnedProject(id: string) {
    this.closePinnedMenu();
    await this.workspaceForProject(id)?.disconnectRemote();
  }
  private startPinnedRename(chat: SDKChat) {
    this.closePinnedMenu();
    this.pinnedRenamingChatId = chat.id;
    this.pinnedRenameDraft = chat.title;
    void this.updateComplete.then(() => this.renderRoot.querySelector<ChisoUITextField>('.pin-rename')?.focus());
  }
  private async savePinnedRename() {
    const id = this.pinnedRenamingChatId;
    const title = this.pinnedRenameDraft.trim();
    if (!id || !title) return;
    try { await sdkChats.rename(id, title); this.pinnedRenamingChatId = ''; this.pinError = ''; }
    catch (error) { this.pinError = `Could not rename chat: ${errorMessage(error)}`; }
  }
  private async archivePinnedChat(chat: SDKChat) {
    this.closePinnedMenu();
    await this.workspaceForChat(chat.id)?.toggleArchive(chat);
  }
  private async movePinnedChat(chat: SDKChat, projectId: string) {
    this.closePinnedMenu();
    try { await sdkChats.moveChat(chat.id, projectId); this.pinError = ''; }
    catch (error) { this.pinError = `Could not move chat: ${errorMessage(error)}`; }
  }
  private pinnedMenu(item: PinnedItem) {
    if (item.kind === 'project') {
      const project = item.project;
      return html`<chiso-ui-menu .reference=${this.pinnedMenuContext ? this.pinnedContextReference : null} .placement=${this.pinnedMenuContext ? 'bottom-start' : 'bottom-end'} label="Project actions" @menu-dismiss=${this.dismissPinnedMenu}>
        <chiso-ui-menu-item @click=${() => this.openPinnedProjectChat(project)}>${icon(Plus,{size:14})} New chat</chiso-ui-menu-item>
        <chiso-ui-menu-item @click=${() => this.editPinnedProject(project.id)}>${icon(Settings2,{size:14})} Edit folder</chiso-ui-menu-item>
        <chiso-ui-menu-item @click=${() => void this.unpin('project',project.id,project.name)}>${icon(PinOff,{size:14})} Unpin project</chiso-ui-menu-item>
        ${project.remoteHost ? html`<chiso-ui-menu-item @click=${() => void this.disconnectPinnedProject(project.id)}>${icon(Network,{size:14})} Disconnect ${sdkChats.remoteHosts.find(host => host.id === project.remoteHost)?.name || project.remoteHost}</chiso-ui-menu-item>` : nothing}
        <chiso-ui-menu-item tone="danger" @click=${() => this.removePinnedProject(project.id)}>${icon(Trash2,{size:14})} Remove from Sessions</chiso-ui-menu-item>
      </chiso-ui-menu>`;
    }
    const chat = item.chat;
    const moving = this.pinnedMovingChatId === chat.id;
    return html`<chiso-ui-menu .reference=${this.pinnedMenuContext ? this.pinnedContextReference : null} .placement=${this.pinnedMenuContext ? 'bottom-start' : 'bottom-end'} label=${moving ? 'Move chat to project' : 'Chat actions'} @menu-dismiss=${this.dismissPinnedMenu}>
      ${chatMenuItems(chat, moving, {
        open: () => { this.closePinnedMenu(); this.dispatchEvent(new CustomEvent('chat-open', { detail:{sessionId:chat.id}, bubbles:true, composed:true })); },
        popOut: () => { this.closePinnedMenu(); this.pinError = openChatPopout({sessionId:chat.id, host:chat.remoteHost || ''}); },
        pin: () => void this.unpin('chat',chat.id,chat.title),
        rename: () => this.startPinnedRename(chat),
        archive: () => void this.archivePinnedChat(chat),
        chooseProject: () => { this.pinnedMovingChatId = chat.id; },
        move: project => void this.movePinnedChat(chat, project),
        back: () => { this.pinnedMovingChatId = ''; },
      })}
    </chiso-ui-menu>`;
  }

  private async unpin(kind: 'project' | 'chat', id: string, name: string) {
    this.closePinnedMenu();
    try {
      if (kind === 'project') await sdkChats.updateProject(id, { pinned:false });
      else await sdkChats.setPinned(id, false);
      this.pinError = '';
    } catch (error) { this.pinError = `Could not unpin ${name}: ${errorMessage(error)}`; }
  }
  override render() {
    void this.version;
    const projects = [...sdkChats.projects].sort((a,b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const chats = [...sdkChats.chats].sort((a,b) => Date.parse(b.createdAt)-Date.parse(a.createdAt) || a.id.localeCompare(b.id));
    const active = chats.filter(chat => !chat.archived);
    const groups: ChatGroup[] = projects.map(project => ({ id:project.id, name:project.name, project, remoteHost:project.remoteHost, chats:active.filter(chat => chat.workspaceId === project.id && (chat.remoteHost || '') === (project.remoteHost || '')) }));
    const ungrouped = active.filter(chat => !chat.remoteHost && (!chat.workspaceId || !projects.some(project => project.id === chat.workspaceId && !project.remoteHost)));
    groups.unshift({ id:'ungrouped', name:'Chat', chats:ungrouped });
    for (const host of sdkChats.remoteHosts) {
      const remoteUngrouped = active.filter(chat => chat.remoteHost === host.id && (!chat.workspaceId || !projects.some(project => project.id === chat.workspaceId && project.remoteHost === host.id)));
      if (remoteUngrouped.length) groups.push({ id:`ungrouped:${host.id}`, name:'Chat', remoteHost:host.id, chats:remoteUngrouped });
    }
    groups.push({ id:'archived', name:'Archived', archived:true, chats:this.archiveRows, archiveStart:this.archiveStart, total:this.archiveTotal, loading:this.archiveLoading, archiveError:this.archiveError });
    const pinned: PinnedItem[] = [
      ...projects.filter(project => project.pinned).map(project => ({ kind:'project' as const, id:project.id, name:project.name, project })),
      ...active.filter(chat => chat.pinned).map(chat => ({ kind:'chat' as const, id:chat.id, name:chat.title, chat })),
    ];
    return html`
      ${pinned.length ? html`<div class="pinned"><div class="heading">Pinned</div>
        ${repeat(pinned, item => `${item.kind}:${item.id}`, item => html`
          <div class="pin-row" ?selected=${item.kind === 'chat' && this.selectedSession === item.id} @contextmenu=${(event:MouseEvent) => this.showPinnedContext(event,item)}>
            ${item.kind === 'chat' && this.pinnedRenamingChatId === item.id ? html`
              <chiso-ui-text-field class="pin-rename" aria-label="Chat name" .value=${this.pinnedRenameDraft} @input=${(event:Event) => { this.pinnedRenameDraft = (event.target as ChisoUITextField).value; }} @keydown=${(event:KeyboardEvent) => { if (event.key === 'Enter') void this.savePinnedRename(); }}></chiso-ui-text-field>
              <chiso-ui-button class="pin-rename-save" variant="quiet" size="small" icon-only accessible-label="Save chat name" @click=${() => void this.savePinnedRename()}>${icon(Check,{size:14})}</chiso-ui-button>
            ` : html`
              <chiso-ui-list-row class="pin-link" label=${item.name} tooltip=${item.name} ?selected=${item.kind === 'chat' && this.selectedSession === item.id} @click=${() => item.kind === 'project' ? this.locateProject(item.id) : this.dispatchEvent(new CustomEvent('chat-open', { detail:{sessionId:item.id}, bubbles:true, composed:true }))}>
                ${item.kind === 'project' ? html`<span slot="icon" class="pin-icon">${icon(item.project.remoteHost ? Network : Folder,{size:15})}</span>` : harnessMark(item.chat, 'pin-icon')}
              </chiso-ui-list-row>
              ${item.kind === 'project' ? html`
                <chiso-ui-button class="pin-action" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`New chat in ${item.name}`} tooltip=${`New chat in ${item.name}`} @click=${() => this.openPinnedProjectChat(item.project)}>${icon(Plus,{size:15})}</chiso-ui-button>
                <chiso-ui-button class="pin-action" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`Unpin ${item.name}`} tooltip="Unpin project" @click=${() => void this.unpin('project',item.id,item.name)}>${icon(PinOff,{size:14})}</chiso-ui-button>
                <chiso-ui-button class="pin-action" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`Edit ${item.name}`} tooltip="Edit project" @click=${() => this.editPinnedProject(item.id)}>${icon(Pencil,{size:14})}</chiso-ui-button>
              ` : html`
                <chiso-ui-button class="pin-action" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`Unpin ${item.name}`} tooltip="Unpin chat" @click=${() => void this.unpin('chat',item.id,item.name)}>${icon(PinOff,{size:14})}</chiso-ui-button>
                <chiso-ui-button class="pin-action" icon-only size="small" variant="quiet" tone="muted" accessible-label=${`Archive ${item.name}`} tooltip="Archive chat" @click=${() => void this.archivePinnedChat(item.chat)}>${icon(Archive,{size:14})}</chiso-ui-button>
              `}
              <chiso-ui-button class="pin-action more" icon-only size="small" variant="quiet" tone="muted" data-pin-menu=${`${item.kind}:${item.id}`} accessible-label=${`${item.kind === 'project' ? 'Project' : 'Chat'} options for ${item.name}`} tooltip=${item.kind === 'project' ? 'Project options' : 'Chat options'} haspopup="menu" .expanded=${this.pinnedMenuFor === `${item.kind}:${item.id}`} @click=${() => { const key = `${item.kind}:${item.id}`; this.pinnedMenuFor = this.pinnedMenuFor === key ? '' : key; this.pinnedMenuContext = false; this.pinnedMovingChatId = ''; }}>${icon(Ellipsis,{size:16})}</chiso-ui-button>
            `}
            ${popupPresence(this.pinnedMenuFor === `${item.kind}:${item.id}` ? this.pinnedMenu(item) : nothing)}
          </div>`)}
      </div>` : nothing}
      ${this.pinError ? html`<chiso-ui-feedback class="pin-feedback" kind="error" appearance="panel" density="compact">${this.pinError}</chiso-ui-feedback>` : nothing}
      <div class="heading-row"><div class="heading">Sessions</div><div class="heading-actions"><div class="sweep-actions"><chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Finished Work session actions" tooltip="Archive finished Work sessions" haspopup="menu" .expanded=${this.sweepMenu} ?disabled=${this.sweepBusy} @click=${() => { this.sweepMenu = !this.sweepMenu; }}>${icon(Archive,{size:16})}</chiso-ui-button>${popupPresence(this.sweepMenu ? html`<chiso-ui-menu label="Finished Work sessions" @menu-dismiss=${this.dismissSweep}><p class="sweep-scope">${this.sweepScope()}</p><chiso-ui-menu-item @click=${() => void this.sweepFinishedWork()}>${icon(Archive,{size:14})} Archive finished Work sessions</chiso-ui-menu-item></chiso-ui-menu>` : nothing)}</div><chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Add folder" tooltip="Add folder" @click=${(event: Event) => this.renderRoot.querySelector('chiso-project-folder-dialog')?.show('', '', event.currentTarget as HTMLElement)}>${icon(FolderPlus,{size:16})}</chiso-ui-button></div></div>
      <div role="status" aria-live="polite" aria-atomic="true">${this.sweepFeedback ? html`<chiso-ui-feedback class="sweep-feedback" kind=${this.sweepBusy ? 'loading' : this.sweepWarning ? 'warning' : 'info'} density="compact">${this.sweepFeedback}</chiso-ui-feedback>` : nothing}</div>
      ${repeat(groups, groupKey, group => html`<chiso-chat-workspace .model=${group} .selectedSession=${this.selectedSession} .drawer=${this.drawer} .filtered=${false} @archive-finished-work=${(event:CustomEvent<{projectId:string;host:string;name:string}>) => void this.sweepFinishedWork(event.detail)} @archive-open=${() => this.openArchive()} @archive-visible=${(event:CustomEvent<{index:number}>) => this.onArchiveVisible(event.detail.index)} @archive-close=${() => this.closeArchive()}></chiso-chat-workspace>`)}
      <chiso-project-folder-dialog></chiso-project-folder-dialog>
    `;
  }
}

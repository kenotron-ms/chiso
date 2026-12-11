import { isMissingChat, onMissingChat } from './missing-chats.js';
import { notificationFetch as fetch } from './app-notifications.js';
import { popupPresence } from './popup-presence.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { MessageSquare } from 'lucide';
import { icon } from './icons.js';
import { harnessMarks } from './harness-marks.js';
import { sdkChats, type SDKChat } from './sdk-chats.js';
import { apiPathForHost } from './base-path.js';
import { chatMenuItems } from './chat-menu-items.js';
import { openChatPopout } from './chat-popout.js';
import { pointReference, type PopupReference } from './floating-popup.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import '../ui/dialog.js';
import '../components/chiso-chat-purge.js';
import '../ui/button.js';
import '../ui/text-field.js';
import { rememberChatHost } from './remote-chat-routes.js';

export interface ChatReferenceTarget {
  sessionId: string;
  host: string;
}

export function chatReferenceHref({sessionId, host}: ChatReferenceTarget): string {
  const params = new URLSearchParams({chat:sessionId});
  params.set('host', host);
  return `#${params}`;
}

export function openChatReference(source: HTMLElement, target: ChatReferenceTarget): void {
  const open = new CustomEvent('chat-open', {
    bubbles:true,
    composed:true,
    cancelable:true,
    detail:{...target, revealConversation:true},
  });
  if (source.dispatchEvent(open)) location.hash = chatReferenceHref(target);
}

export function isAmbiguousChatReferenceTarget({sessionId, host}: ChatReferenceTarget): boolean {
  // The main chat view currently keys its routing table by session ID.
  return sdkChats.chats.some(chat => chat.id === sessionId && (chat.remoteHost || '') !== host);
}

export async function readChatReference(target: ChatReferenceTarget, signal?: AbortSignal): Promise<SDKChat | undefined> {
  if (isAmbiguousChatReferenceTarget(target)) return;
  const {sessionId, host} = target;
  const response = await fetch(apiPathForHost(host, `/api/sdk-chats/${encodeURIComponent(sessionId)}`), {cache:'no-store', signal});
  if (!response.ok) return;
  const chat = await response.json() as SDKChat;
  if (chat.id === sessionId && !isMissingChat(apiPathForHost(host, `/api/sdk-chats/${encodeURIComponent(sessionId)}`))) return chat;
}

@customElement('chiso-chat-ref')
export class ChisoChatReference extends LitElement {
  @property({attribute:false}) target!: ChatReferenceTarget;
  @property({attribute:false}) fallbackTitle = '';
  @property({attribute:false}) label = (title: string) => `Open chat: ${title}`;
  @property() variant: 'inline' | 'icon' = 'inline';
  @property({attribute:false}) activate?: (source: HTMLElement) => void;
  @state() private notice = '';
  @state() private purgeOpen = false;
  @state() private menuReference: PopupReference | null = null;
  @state() private moving = false;
  @state() private menuChat?: SDKChat;
  @state() private renameTarget?: SDKChat;
  @state() private renameDraft: string | null = null;
  @state() private renameError = '';
  @state() private renaming = false;
  private unsubscribe?: () => void;
  private navigation?: AbortController;
  private unsubscribeMissing?: () => void;

  static override styles = css`
    /* References appear in prose that preserves user-entered newlines.
       Keep template whitespace out of the badge, notices and action menu. */
    :host { white-space:normal; display:inline-block; max-inline-size:100%; min-inline-size:0; vertical-align:baseline; }
    a { box-sizing:border-box; display:inline-flex; max-inline-size:100%; align-items:baseline;
      gap:var(--ui-space-2); padding:0 var(--ui-space-3); border-radius:var(--ui-radius-sm);
      color:var(--ui-accent); background:var(--chat-reference-background, color-mix(in srgb,var(--ui-accent) 10%,transparent));
      font-weight:650; line-height:max(1.2em,var(--ui-space-8)); text-decoration:none; }
    a:hover { background:color-mix(in srgb,var(--ui-accent) 14%,transparent); }
    a:focus-visible { outline:2px solid var(--ui-accent); outline-offset:-2px; }
    .title { min-inline-size:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .mark { display:inline-flex; flex:none; align-self:center; }
    .harness { display:block; width:15px; height:15px; background:currentColor; mask:var(--mark) center/contain no-repeat; }
    :host([variant="icon"]) a { min-inline-size:var(--ui-space-8); justify-content:center; }
    .rename-form { display:grid; gap:var(--ui-space-5); padding:var(--ui-space-7); }
    .rename-actions { display:flex; justify-content:flex-end; gap:var(--ui-space-3); }
    .notice { margin-inline-start:var(--ui-space-2); }
  `;

  override connectedCallback() {
    super.connectedCallback();
    this.unsubscribeMissing=onMissingChat(({id,host})=>{
      if(this.target?.sessionId===id && this.target.host===host) {this.closeMenu();this.menuChat=undefined;this.notice='This chat is no longer available.';this.requestUpdate();}
    });
    this.unsubscribe = sdkChats.subscribe(() => this.requestUpdate());
  }

  override disconnectedCallback() {
    this.unsubscribe?.();
    this.unsubscribeMissing?.();
    this.navigation?.abort();
    this.closeMenu();
    super.disconnectedCallback();
  }

  private async open(event: MouseEvent) {
    if (isAmbiguousChatReferenceTarget(this.target)) { event.preventDefault(); return; }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    await this.openTarget();
  }

  private async openTarget() {
    if (this.activate) { this.activate(this); return; }
    this.navigation?.abort();
    const navigation = this.navigation = new AbortController();
    const target = this.target;
    this.notice = '';
    const chat = await readChatReference(target, navigation.signal).catch(() => undefined);
    if (navigation.signal.aborted || target.sessionId !== this.target.sessionId || target.host !== this.target.host) return;
    if (!chat || chat.archived) {
      this.notice = chat?.archived ? 'This chat is archived.' : 'This chat is unavailable.';
      return;
    }
    openChatReference(this, target);
  }

  private showMenu(event: MouseEvent | KeyboardEvent) {
    if (event instanceof KeyboardEvent && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    if (isAmbiguousChatReferenceTarget(this.target)) return;
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.currentTarget as HTMLElement;
    this.moving = false;
    this.notice = '';
    const reference = event instanceof MouseEvent && (event.clientX || event.clientY)
      ? pointReference(event, anchor) : anchor;
    const target = this.target;
    this.menuReference = reference;
    this.menuChat = undefined;
    document.addEventListener('pointerdown', this.dismissOutside);
    if (!this.findChat()) {
      void readChatReference(target).catch(() => undefined).then(chat => {
        if (this.menuReference !== reference || this.target.sessionId !== target.sessionId || this.target.host !== target.host) return;
        if (chat) this.menuChat = {...chat, remoteHost:target.host || undefined};
        else {
          this.closeMenu(true);
          this.notice = 'This chat is unavailable.';
        }
      });
    }
  }

  private readonly dismissOutside = (event: PointerEvent) => {
    if (!event.composedPath().includes(this)) this.closeMenu();
  };

  private closeMenu(restoreFocus = false) {
    this.menuReference = null;
    this.menuChat = undefined;
    document.removeEventListener('pointerdown', this.dismissOutside);
    if (restoreFocus) this.renderRoot.querySelector<HTMLElement>('a')?.focus();
  }

  private findChat(): SDKChat | undefined {
    const {sessionId, host} = this.target;
    return sdkChats.chats.find(item => item.id === sessionId && (item.remoteHost || '') === host);
  }

  private async runAction(chat: SDKChat, action: () => Promise<unknown>) {
    this.closeMenu(true);
    this.notice = '';
    rememberChatHost(chat.id, chat.remoteHost || '');
    try { await action(); }
    catch (error) { this.notice = error instanceof Error ? error.message : String(error); }
  }

  private startRename(chat: SDKChat) {
    this.closeMenu();
    this.renameTarget = chat;
    this.renameDraft = chat.title;
    this.renameError = '';
    void this.updateComplete.then(() => this.renderRoot.querySelector<ChisoUITextField>('.rename-form chiso-ui-text-field')?.focus());
  }

  private closeRename() {
    this.renameDraft = null;
    this.renameTarget = undefined;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('a')?.focus());
  }

  private async saveRename(chat: SDKChat) {
    const title = this.renameDraft?.trim();
    if (!title || this.renaming) return;
    this.renaming = true;
    this.renameError = '';
    rememberChatHost(chat.id, chat.remoteHost || '');
    try {
      await sdkChats.rename(chat.id, title);
      this.closeRename();
    } catch (error) {
      this.renameError = error instanceof Error ? error.message : String(error);
    } finally {
      this.renaming = false;
    }
  }

  override render() {
    if (!this.target) return nothing;
    const {sessionId, host} = this.target;
    const chat = this.findChat();
    const title = chat?.title || this.fallbackTitle || sessionId.slice(0, 8);
    const menuChat = chat ?? this.menuChat;
    const renameTarget = this.renameTarget;
    const mark = chat && harnessMarks[chat.harness];
    const ambiguous = isAmbiguousChatReferenceTarget(this.target) || isMissingChat(apiPathForHost(host,`/api/sdk-chats/${encodeURIComponent(sessionId)}`));
    const label = this.label(title) + (host ? ` on ${host}` : '') + (ambiguous ? ' · Unavailable' : '');
    return html`<a href=${ambiguous ? nothing : chatReferenceHref(this.target)}
      role=${ambiguous ? 'link' : nothing} aria-disabled=${ambiguous ? 'true' : nothing} draggable="false"
      title=${label} aria-label=${label} @click=${this.open} @contextmenu=${this.showMenu} @keydown=${this.showMenu}>
      <span class="mark" aria-hidden="true">${mark ? html`<span class="harness" style=${`--mark:url("${mark}")`}></span>` : icon(MessageSquare, {size:15})}</span>
      ${this.variant === 'icon' ? nothing : html`<span class="title">${title}${ambiguous ? ' · Unavailable' : ''}</span>`}
    </a>
    ${popupPresence(menuChat && !ambiguous && this.menuReference ? html`<chiso-ui-menu .reference=${this.menuReference} placement="bottom-start"
      label=${this.moving ? 'Move chat to project' : 'Chat actions'}
      @menu-dismiss=${(event: CustomEvent<{restoreFocus:boolean}>) => this.closeMenu(event.detail.restoreFocus)}>
      ${chatMenuItems(menuChat, this.moving, {
        open: () => { this.closeMenu(); void this.openTarget(); },
        popOut: () => { this.closeMenu(true); this.notice = openChatPopout(this.target); },
        pin: () => void this.runAction(menuChat, () => sdkChats.setPinned(menuChat.id, !menuChat.pinned)),
        rename: () => this.startRename(menuChat),
        archive: () => void this.runAction(menuChat, () => sdkChats.setArchived(menuChat.id, !menuChat.archived)),
        deletePermanently: () => {this.closeMenu();this.purgeOpen=true;},
        chooseProject: () => { this.moving = true; },
        move: project => void this.runAction(menuChat, () => sdkChats.moveChat(menuChat.id, project)),
        back: () => { this.moving = false; },
      })}
    </chiso-ui-menu>` : nothing)}
    ${popupPresence(renameTarget && !ambiguous && this.renameDraft !== null ? html`<chiso-ui-dialog size="compact" presentation="adaptive" label="Rename chat" open
      @dismiss=${this.closeRename}>
      <div class="rename-form">
        <chiso-ui-text-field label="Chat name" .value=${this.renameDraft} @input=${(event: Event) => { this.renameDraft = (event.target as ChisoUITextField).value; }}
          @keydown=${(event: KeyboardEvent) => { if (event.key === 'Enter') { event.preventDefault(); void this.saveRename(renameTarget); } }}></chiso-ui-text-field>
        ${this.renameError ? html`<span role="alert">${this.renameError}</span>` : nothing}
        <div class="rename-actions">
          <chiso-ui-button variant="quiet" @click=${this.closeRename}>Cancel</chiso-ui-button>
          <chiso-ui-button variant="primary" ?disabled=${this.renaming || !this.renameDraft.trim()} @click=${() => void this.saveRename(renameTarget)}>Save</chiso-ui-button>
        </div>
      </div>
    </chiso-ui-dialog>` : nothing)}
    ${this.purgeOpen ? html`<chiso-chat-purge open .chatId=${this.target.sessionId} .host=${this.target.host} @dismiss=${()=>{this.purgeOpen=false;void this.updateComplete.then(()=>this.renderRoot.querySelector<HTMLAnchorElement>('a')?.focus());}}></chiso-chat-purge>` : nothing}
    ${this.notice ? html`<span class="notice" role="status">${this.notice}</span>` : nothing}`;
  }
}

export function renderChatReference(
  target: ChatReferenceTarget,
  title = '',
  options: {
    variant?: 'inline' | 'icon';
    className?: string;
    label?: (title: string) => string;
    activate?: (source: HTMLElement) => void;
  } = {},
) {
  return html`<chiso-chat-ref class=${options.className ?? nothing} variant=${options.variant ?? 'inline'}
    .target=${target} .fallbackTitle=${title} .activate=${options.activate} .label=${options.label ?? ((name: string) => `Open chat: ${name}`)}></chiso-chat-ref>`;
}

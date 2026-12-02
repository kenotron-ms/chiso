import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { MessageSquare } from 'lucide';
import { icon } from './icons.js';
import { harnessMarks } from './harness-marks.js';
import { sdkChats, type SDKChat } from './sdk-chats.js';
import { apiPath } from './base-path.js';
import { remoteChatPath } from './remote-chat-routes.js';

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

function ambiguousTarget({sessionId, host}: ChatReferenceTarget): boolean {
  // The main chat view currently keys its routing table by session ID.
  return sdkChats.chats.some(chat => chat.id === sessionId && (chat.remoteHost || '') !== host);
}

export async function readChatReference(target: ChatReferenceTarget, signal?: AbortSignal): Promise<SDKChat | undefined> {
  if (ambiguousTarget(target)) return;
  const {sessionId, host} = target;
  const path = remoteChatPath(host, `/api/sdk-chats/${encodeURIComponent(sessionId)}`);
  const response = await fetch(apiPath(path), {cache:'no-store', signal});
  if (!response.ok) return;
  const chat = await response.json() as SDKChat;
  if (chat.id === sessionId) return chat;
}

@customElement('mux-chat-ref')
export class MuxChatReference extends LitElement {
  @property({attribute:false}) target!: ChatReferenceTarget;
  @property({attribute:false}) fallbackTitle = '';
  @property({attribute:false}) label = (title: string) => `Open chat: ${title}`;
  @property() variant: 'inline' | 'icon' = 'inline';
  @property({attribute:false}) activate?: (source: HTMLElement) => void;
  @state() private notice = '';
  private unsubscribe?: () => void;
  private navigation?: AbortController;

  static override styles = css`
    :host { display:inline-block; max-inline-size:100%; min-inline-size:0; vertical-align:baseline; }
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
    .notice { margin-inline-start:var(--ui-space-2); }
  `;

  override connectedCallback() {
    super.connectedCallback();
    this.unsubscribe = sdkChats.subscribe(() => this.requestUpdate());
  }

  override disconnectedCallback() {
    this.unsubscribe?.();
    this.navigation?.abort();
    super.disconnectedCallback();
  }

  private async open(event: MouseEvent) {
    if (ambiguousTarget(this.target)) { event.preventDefault(); return; }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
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

  override render() {
    if (!this.target) return nothing;
    const {sessionId, host} = this.target;
    const chat = sdkChats.chats.find(item => item.id === sessionId && (item.remoteHost || '') === host);
    const title = chat?.title || this.fallbackTitle || sessionId.slice(0, 8);
    const label = this.label(title) + (host ? ` on ${host}` : '');
    const mark = chat && harnessMarks[chat.harness];
    const ambiguous = ambiguousTarget(this.target);
    return html`<a href=${ambiguous ? nothing : chatReferenceHref(this.target)}
      role=${ambiguous ? 'link' : nothing} aria-disabled=${ambiguous ? 'true' : nothing} draggable="false"
      title=${label} aria-label=${label} @click=${this.open}>
      <span class="mark" aria-hidden="true">${mark ? html`<span class="harness" style=${`--mark:url("${mark}")`}></span>` : icon(MessageSquare, {size:15})}</span>
      ${this.variant === 'icon' ? nothing : html`<span class="title">${title}</span>`}
    </a>${this.notice ? html`<span class="notice" role="status">${this.notice}</span>` : nothing}`;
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
  return html`<mux-chat-ref class=${options.className ?? nothing} variant=${options.variant ?? 'inline'}
    .target=${target} .fallbackTitle=${title} .activate=${options.activate} .label=${options.label ?? ((name: string) => `Open chat: ${name}`)}></mux-chat-ref>`;
}

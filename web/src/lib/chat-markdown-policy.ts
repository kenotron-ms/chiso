import { isMissingChat } from './missing-chats.js';
import { renderChatReference } from './chat-reference.js';
import { html, nothing, type TemplateResult } from 'lit';
import { Circle, CircleAlert, CircleCheck, CirclePause, CirclePlay, Clock } from 'lucide';
import { icon } from './icons.js';
import { apiPath, apiPathForHost } from './base-path.js';
import type { MdLinkPolicy } from './markdown-view.js';
import { sdkChats, type SDKChat } from './sdk-chats.js';

const RASTER_IMAGE = /\.(?:png|jpe?g|gif|webp|avif)$/i;
const CHAT_ID = /[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const EXACT_CHAT_ID = new RegExp(`^(?:${CHAT_ID.source})$`, 'i');
const CHAT_MENTION = new RegExp(
  `(?:https?://[^\\s<>"']*#chat=|chat:|#chat=)(?:${CHAT_ID.source})(?:&host=[^\\s&#<>"'\\])]+)?|${CHAT_ID.source}|“[^”\\n]{1,160}”|"[^"\\n]{1,160}"`, 'gi',
);
// Codex app-server exposes these IDs in message text without a URL mapping.
const CODEX_CITATION = /cite(turn\d+(?:search|view)\d+(?:turn\d+(?:search|view)\d+)*)/g;
const WORK_MENTION = /Work #\d+|(?:Work\s+)?[0-9a-f]{32}/gi;

export type ChatReferenceBindings = Map<string, { id: string; host: string; title?:string }>;

export function renderWorkReference(
  item: WorkReference, sessionId: string, chatHost: string,
  open: (item: WorkReference, trigger: HTMLElement, ownerOnly?: boolean) => void,
): TemplateResult {
    const hash = new URLSearchParams({chat:sessionId, work:item.id});
    if (chatHost) hash.set('host', chatHost);
    if ((item.remoteHost || '') !== chatHost) hash.set('workHost', item.remoteHost || '');
    const hostLabel = item.remoteHost ? ` on ${item.remoteHost}` : '';
    const status = workStatuses[item.status as keyof typeof workStatuses] || workStatuses.open;
    const owner = sdkChats.chats.find(chat => chat.id === item.ownerSessionId &&
      (chat.remoteHost || '') === item.remoteHost && !chat.archived);
    return html`<span class="md-work-badge">
      <a class="md-work-link" href=${`#${hash}`} draggable="false"
        title=${`Open ${item.reference}${hostLabel}: ${item.title} (${status.label})`}
        aria-label=${`Open ${item.reference}${hostLabel} in Work pane: ${item.title}, ${status.label}`}
        @click=${(event: MouseEvent) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          open(item, event.currentTarget as HTMLElement);
        }}><span class="md-work-status" data-status=${item.status} aria-hidden="true">${icon(status.icon, {size:15})}</span><span class="md-work-reference">${item.reference}</span></a>
      ${owner ? renderChatReference({sessionId:owner.id, host:item.remoteHost || ''}, owner.title, {
        variant:'icon', className:'md-work-owner',
        label:title => `Open owner chat for ${item.reference}: ${title}`,
        activate:source => open(item, source, true),
      }) : nothing}</span>`;
}

export type WorkReference = { id: string; reference: string; title: string; remoteHost: string; status: string; ownerSessionId?: string };

const workStatuses = {
  open: {label: 'Open', icon: Circle},
  active: {label: 'In progress', icon: CirclePlay},
  blocked: {label: 'Blocked', icon: CircleAlert},
  review: {label: 'In review', icon: Clock},
  done: {label: 'Done', icon: CircleCheck},
  cancelled: {label: 'Cancelled', icon: CirclePause},
};

function uniqueChat(matches: SDKChat[]): SDKChat | undefined {
  if (matches.length !== 1) return undefined;
  const chat = matches[0];
  if (sdkChats.chats.some(other => other !== chat && other.id === chat.id) || chat.archived || (chat.remoteHost && !sdkChats.remoteHosts.some(host =>
    host.id === chat.remoteHost && host.state === 'connected'))) return undefined;
  return chat;
}

function chatForSession(value: string, host?: string): SDKChat | undefined {
  const id = value.toLowerCase();
  return uniqueChat(sdkChats.chats.filter(chat => (host === undefined || (chat.remoteHost || '') === host)
    && (chat.id.toLowerCase() === id || chat.nativeId?.toLowerCase() === id)));
}

function chatReference(value: string): SDKChat | undefined {
  if (/^(?:https?:|chat:|#chat=)/i.test(value)) return chatFromHref(value);
  if (EXACT_CHAT_ID.test(value)) return chatForSession(value);
  const title = value.replace(/^[“"]|[”"]$/g, '');
  return title === 'New chat' ? undefined : uniqueChat(sdkChats.chats.filter(chat => chat.title === title));
}

function chatFromHref(href: string): SDKChat | undefined {
  const raw = href.trim();
  if (/^chat:/i.test(raw)) return EXACT_CHAT_ID.test(raw.slice(5)) ? chatForSession(raw.slice(5)) : undefined;
  let hash = raw;
  if (!raw.startsWith('#')) {
    try {
      const url = new URL(raw, document.baseURI);
      if (url.origin !== location.origin || url.pathname !== new URL('.', document.baseURI).pathname) return undefined;
      hash = url.hash;
    } catch { return undefined; }
  }
  const params = new URLSearchParams(hash.slice(1));
  if (!hash.startsWith('#') || params.getAll('chat').length !== 1 || params.getAll('host').length > 1
    || [...params.keys()].some(key => key !== 'chat' && key !== 'host')) return undefined;
  const id = params.get('chat') ?? '';
  return EXACT_CHAT_ID.test(id) ? chatForSession(id, params.get('host') ?? '') : undefined;
}

function chatLink(chat: SDKChat): TemplateResult {
  return renderChatReference({sessionId:chat.id, host:chat.remoteHost || ''}, chat.title, {
    variant:'inline',
  });
}

function linkedChatMentions(text: string, bindings?: ChatReferenceBindings, onBind?: () => void): unknown {
  const parts: unknown[] = [];
  let end = 0;
  for (const match of text.matchAll(CHAT_MENTION)) {
    const start = match.index;
    const stop = start + match[0].length;
    if (/[\p{L}\p{N}_/?=#:.-]/u.test(text[start - 1] ?? '') || /[\p{L}\p{N}_/&#-]/u.test(text[stop] ?? '')) continue;
    const value = match[0];
    const identity = bindings?.get(value);
    const chat = identity
      ? uniqueChat(sdkChats.chats.filter(item => item.id === identity.id && (item.remoteHost || '') === identity.host))
      : chatReference(value);
    if (chat && !identity && bindings) {
      bindings.set(value, { id: chat.id, host: chat.remoteHost || '',title:chat.title });
      onBind?.();
    }
    const removed=identity && isMissingChat(apiPathForHost(identity.host,`/api/sdk-chats/${encodeURIComponent(identity.id)}`));
    if (!chat && !removed) continue;
    if (start > end) parts.push(text.slice(end, start));
    parts.push(chat ? chatLink(chat) : renderChatReference({sessionId:identity!.id,host:identity!.host},identity!.title || `Removed chat ${identity!.id.slice(0,8)}`));
    end = stop;
  }
  if (!parts.length) return text;
  if (end < text.length) parts.push(text.slice(end));
  return parts;
}

function linkedChatReferences(text: string, bindings?: ChatReferenceBindings, onBind?: () => void): unknown {
  const parts: unknown[] = [];
  let end = 0;
  for (const match of text.matchAll(CODEX_CITATION)) {
    if (match.index === undefined) continue;
    if (match.index > end) parts.push(linkedChatMentions(text.slice(end, match.index), bindings, onBind));
    const references = match[1].split('');
    parts.push(html`<span class="citation-unavailable" role="note"
      title=${`Codex did not provide source links for ${references.join(', ')}`}
      aria-label=${`${references.length} source link${references.length === 1 ? '' : 's'} unavailable`}>[${references.length === 1 ? 'source' : `${references.length} sources`} unavailable]</span>`);
    end = match.index + match[0].length;
  }
  if (!parts.length) return linkedChatMentions(text, bindings, onBind);
  if (end < text.length) parts.push(linkedChatMentions(text.slice(end), bindings, onBind));
  return parts;
}

/** Resolve a local Markdown image through the existing authenticated viewer. */
function localImage(raw: string): string | null {
  const value = raw.trim();
  if ((!value.startsWith('/') || value.startsWith('//')) && !value.startsWith('~/')) return null;
  let path: string;
  try { path = decodeURI(value); }
  catch { return null; }
  if (!RASTER_IMAGE.test(path)) return null;
  return `${apiPath('/api/artifact/raw')}?${new URLSearchParams({ path, max_bytes: String(8 << 20) }).toString()}`;
}

function memoryCitation(href: string, label: string): TemplateResult | null {
  if (!href.startsWith('/api/sdk-')) return null;
  const url = new URL(href, location.origin);
  if (!/^\/api\/sdk-(?:memory\/[a-z0-9-]+|projects\/[a-z0-9-]+\/memory\/[a-z0-9-]+)$/.test(url.pathname)
    || !/^\d+$/.test(url.searchParams.get('revision') || '')
    || !url.searchParams.get('page')
    || [...url.searchParams.keys()].length !== 2) return null;
  return html`<a href=${apiPath(url.pathname) + url.search} target="_blank" rel="noopener" draggable="false">${label}</a>`;
}

export const chatMarkdownPolicy: MdLinkPolicy = {
  draggable: false,
  diagrams: true,
  image: localImage,
  remoteImages: true,
  reference: (href, label) => {
    const chat = chatFromHref(href);
    return chat ? chatLink(chat) : memoryCitation(href, label);
  },
  referenceText: text => linkedChatReferences(text),
};

export function chatFileReference(href: string): { path: string; line?: number } | null {
  const match = /^(\/[^/].*?)(?::([1-9][0-9]*))?$/.exec(href);
  if (!match) return null;
  let path: string;
  try { path = decodeURIComponent(match[1]); }
  catch { return null; }
  const line = match[2] ? Number(match[2]) : undefined;
  if (path.startsWith('//') || path.endsWith('/') || /[\\\p{Cc}]/u.test(path) ||
      path.split('/').some(part => part === '.' || part === '..') ||
      (line !== undefined && !Number.isSafeInteger(line))) return null;
  return { path, line };
}

/** The server-provided index is the authority; unknown text is left untouched. */
export function chatMarkdownPolicyForWork(
  items: readonly WorkReference[], sessionId: string, chatHost: string,
  open: (item: WorkReference, trigger: HTMLElement, ownerOnly?: boolean) => void,
  showRawIds = false,
  bindings?: ChatReferenceBindings,
  onBind?: () => void,
): MdLinkPolicy & { sentText(text: string): unknown } {
  const byReference = new Map<string, WorkReference>();
  const counts = new Map<string, number>();
  for (const item of items) {
    byReference.set(item.id.toLowerCase(), item);
    counts.set(item.reference.toLowerCase(), (counts.get(item.reference.toLowerCase()) || 0) + 1);
  }
  for (const item of items) if (counts.get(item.reference.toLowerCase()) === 1) byReference.set(item.reference.toLowerCase(), item);
  const workLink = (item: WorkReference) => renderWorkReference(item, sessionId, chatHost, open);
  const linkedText = (text: string, fallback: (text: string) => unknown): unknown => {
    const parts: unknown[] = [];
    let end = 0;
    for (const match of text.matchAll(WORK_MENTION)) {
      if (match.index === undefined || match.index < end) continue;
      const start = match.index;
      const before = text[start - 1] || '';
      const after = text[start + match[0].length] || '';
      if (/[\p{L}\p{N}/?=#:]/u.test(before) || /[\p{L}\p{N}/]/u.test(after)) continue;
      if (showRawIds && !/^Work #/i.test(match[0])) continue;
      const item = byReference.get(match[0].replace(/^Work\s+(?=[0-9a-f]{32}$)/i, '').toLowerCase());
      if (!item) continue;
      if (start > end) parts.push(fallback(text.slice(end, start)));
      parts.push(workLink(item));
      end = start + match[0].length;
    }
    if (!parts.length) return fallback(text);
    if (end < text.length) parts.push(fallback(text.slice(end)));
    return parts;
  };
  const workFromHref = (href: string): WorkReference | undefined => {
    const raw = href.trim();
    if (raw.startsWith('work:')) {
      try { return byReference.get(decodeURIComponent(raw.slice(5)).toLowerCase()); }
      catch { return undefined; }
    }
    if (!raw.startsWith('#')) return undefined;
    const params = new URLSearchParams(raw.slice(1));
    if (params.get('workView') === 'owner') return undefined;
    if ((params.has('chat') && params.get('chat') !== sessionId) || (params.has('host') && params.get('host') !== chatHost)) return undefined;
    const item = byReference.get((params.get('work') || '').toLowerCase());
    if (params.has('workHost') && params.get('workHost') !== item?.remoteHost) return undefined;
    return item;
  };
  return {
    ...chatMarkdownPolicy,
    referenceText: text => linkedText(text, chunk => linkedChatReferences(chunk, bindings, onBind)),
    referenceCode: text => linkedText(text, chunk => chunk),
    sentText: text => linkedText(text, chunk => linkedChatMentions(chunk, bindings, onBind)),
    reference: (href, label) => {
      const work = workFromHref(href);
      if (work) return showRawIds && label.toLowerCase().includes(work.id.toLowerCase()) ? null : workLink(work);
      return chatMarkdownPolicy.reference?.(href, label) || null;
    },
  };
}

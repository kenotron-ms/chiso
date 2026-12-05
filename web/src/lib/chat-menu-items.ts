import { html, nothing } from 'lit';
import { Archive, ArchiveRestore, ExternalLink, MessageSquare, Pencil, Pin, PinOff, Trash2 } from 'lucide';
import { icon } from './icons.js';
import { sdkChats, type SDKChat } from './sdk-chats.js';
import '../ui/menu.js';

interface ChatMenuActions {
  open: () => void;
  popOut: () => void;
  pin: () => void;
  rename: () => void;
  archive: () => void;
  chooseProject: () => void;
  move: (projectId: string) => void;
  back: () => void;
  deletePermanently?: () => void;
}

export function chatMenuItems(chat: SDKChat, moving: boolean, actions: ChatMenuActions) {
  if (moving) return html`
    <chiso-ui-menu-item @click=${actions.back}>← Back</chiso-ui-menu-item>
    ${chat.workspaceId ? html`<chiso-ui-menu-item @click=${() => actions.move('')}>Move to Chat</chiso-ui-menu-item>` : nothing}
    ${sdkChats.projects.filter(project => project.id !== chat.workspaceId && (project.remoteHost || '') === (chat.remoteHost || '')).map(project => html`<chiso-ui-menu-item @click=${() => actions.move(project.id)}>Move to ${project.name}</chiso-ui-menu-item>`)}
  `;
  return html`
    <chiso-ui-menu-item @click=${actions.open}>${icon(MessageSquare,{size:14})} Open chat</chiso-ui-menu-item>
    <chiso-ui-menu-item @click=${actions.popOut}>${icon(ExternalLink,{size:14})} Pop out</chiso-ui-menu-item>
    <chiso-ui-menu-item @click=${actions.pin}>${icon(chat.pinned ? PinOff : Pin,{size:14})} ${chat.pinned ? 'Unpin chat' : 'Pin chat'}</chiso-ui-menu-item>
    <chiso-ui-menu-item @click=${actions.rename}>${icon(Pencil,{size:14})} Rename chat</chiso-ui-menu-item>
    <chiso-ui-menu-item @click=${actions.chooseProject}>Move to project…</chiso-ui-menu-item>
    ${chat.archived && actions.deletePermanently ? html`<chiso-ui-menu-item tone="danger" @click=${actions.deletePermanently}>${icon(Trash2,{size:14})} Delete permanently…</chiso-ui-menu-item>` : nothing}
    <chiso-ui-menu-item @click=${actions.archive}>${icon(chat.archived ? ArchiveRestore : Archive,{size:14})} ${chat.archived ? 'Restore chat' : 'Archive chat'}</chiso-ui-menu-item>
  `;
}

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
    <mux-ui-menu-item @click=${actions.back}>← Back</mux-ui-menu-item>
    ${chat.workspaceId ? html`<mux-ui-menu-item @click=${() => actions.move('')}>Move to Chat</mux-ui-menu-item>` : nothing}
    ${sdkChats.projects.filter(project => project.id !== chat.workspaceId && (project.remoteHost || '') === (chat.remoteHost || '')).map(project => html`<mux-ui-menu-item @click=${() => actions.move(project.id)}>Move to ${project.name}</mux-ui-menu-item>`)}
  `;
  return html`
    <mux-ui-menu-item @click=${actions.open}>${icon(MessageSquare,{size:14})} Open chat</mux-ui-menu-item>
    <mux-ui-menu-item @click=${actions.popOut}>${icon(ExternalLink,{size:14})} Pop out</mux-ui-menu-item>
    <mux-ui-menu-item @click=${actions.pin}>${icon(chat.pinned ? PinOff : Pin,{size:14})} ${chat.pinned ? 'Unpin chat' : 'Pin chat'}</mux-ui-menu-item>
    <mux-ui-menu-item @click=${actions.rename}>${icon(Pencil,{size:14})} Rename chat</mux-ui-menu-item>
    <mux-ui-menu-item @click=${actions.chooseProject}>Move to project…</mux-ui-menu-item>
    ${chat.archived && actions.deletePermanently ? html`<mux-ui-menu-item tone="danger" @click=${actions.deletePermanently}>${icon(Trash2,{size:14})} Delete permanently…</mux-ui-menu-item>` : nothing}
    <mux-ui-menu-item @click=${actions.archive}>${icon(chat.archived ? ArchiveRestore : Archive,{size:14})} ${chat.archived ? 'Restore chat' : 'Archive chat'}</mux-ui-menu-item>
  `;
}

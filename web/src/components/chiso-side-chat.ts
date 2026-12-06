import { LitElement, css, html } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { customElement, property } from 'lit/decorators.js';
import type { SDKChat } from '../lib/sdk-chats.js';
import type { ChisoSDKChat } from './chiso-sdk-chat.js';
import './chiso-sdk-chat.js';

@customElement('chiso-side-chat')
export class ChisoSideChat extends LitElement {
  @property() sessionId = '';
  @property() remoteHost = '';
  @property() tabId = '';
  @property() chatId = '';
  @property() draft = '';
  @property({ attribute:false }) onChatCreated?: (tabId: string, chat: SDKChat) => void;

  static styles = css`
    :host { position:relative; display:flex; height:100%; min-height:0; }
    chiso-sdk-chat { flex:1; min-width:0; }
  `;

  prepareForDetach(): void {
    this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat')?.prepareForDetach();
  }

  focusQuestion() {
    void this.updateComplete.then(() => this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat')?.focusComposer());
  }

  private chatCreated = (tabId: string, chat: SDKChat) => {
    this.onChatCreated?.(tabId, chat);
    if (this.tabId === tabId) this.chatId = chat.id;
  };

  override render() {
    return keyed(this.tabId, html`<chiso-sdk-chat side-mode .sessionId=${this.chatId} .sideParentId=${this.sessionId} .sideRemoteHost=${this.remoteHost} .sideTabId=${this.tabId} .initialSideDraft=${this.draft} .onSideChatCreated=${this.chatCreated}></chiso-sdk-chat>`);
  }
}

/** Narrow-mode navigation bar. */

import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import './chiso-pane-picker.js';
import './mic-button.js';
import '../ui/button.js';
import '../ui/shell-actions.js';
import type { HeaderContext } from '../ui/shell-actions.js';
import { icon } from '../lib/icons.js';
import { BookOpen, CalendarClock, Folder, FolderOpen, Menu, Puzzle, Search, Settings } from 'lucide';
import { apiPath } from '../lib/base-path.js';
import { homeSessions } from '../lib/home-sessions.js';
import { needsInputCount } from '../lib/session-state.js';
import { store, type ChisoStore } from '../state.js';
import { voiceInputController } from '../lib/voice-input-controller.js';
import type { VoiceInputPort } from './mic-button.js';

@customElement('chiso-title-bar')
export class ChisoTitleBar extends LitElement {
  @property({ attribute: false }) paneStore: ChisoStore = store;
  @property({ attribute: false }) voiceController: VoiceInputPort = voiceInputController;
  static styles = css`
    :host {
      /* D3. The ONE top-chrome height token, shared with <chiso-sidebar>'s
         .header. The semantic alias preserves that shared source. */

      display: flex;
      align-items: center;
      gap: var(--ui-space-1);
      background: var(--ui-surface-nav);
      /* D9. viewport-fit=cover has been set for as long as index.html has had
         a viewport meta and env(safe-area-inset-*) appeared in zero files; on
         a notched phone in landscape this bar started under the notch. The
         height GROWS by the inset rather than eating into the 44px row, so
         every target in here keeps its full touch size. */
      height: calc(var(--nav-h) + env(safe-area-inset-top, 0px));
      padding: env(safe-area-inset-top, 0px)
        max(env(safe-area-inset-right, 0px), var(--wco-right-inset, 0px)) 0
        max(env(safe-area-inset-left, 0px), var(--wco-left-inset, 0px));
      box-sizing: border-box;
      flex-shrink: 0;
      -webkit-user-select: none;
      user-select: none;
      cursor: default;
      position: relative;
    }

    :host([window-chrome]) {
      --nav-h: env(titlebar-area-height, 44px);
      position: fixed;
      top: env(titlebar-area-y, 0px);
      left: env(titlebar-area-x, 0px);
      width: env(titlebar-area-width, 100%);
      height: env(titlebar-area-height, var(--ui-control-lg));
      padding: 0 var(--ui-space-4);
      border: 0;
      z-index: var(--ui-z-window-chrome);
      -webkit-app-region: drag;
      app-region: drag;
    }
    :host([window-chrome]) chiso-ui-button,
    :host([window-chrome]) chiso-pane-picker,
    :host([window-chrome]) chiso-mic-button {
      -webkit-app-region: no-drag;
      app-region: no-drag;
    }
    :host([window-chrome]) .chat-title { font-weight: 500; }
    :host([window-chrome]) .brand { font-weight: 500; }
    :host([window-chrome]) .brand-sha { display: none; }
    @media (display-mode: window-controls-overlay) and (min-width:768px) {
      :host, .brand, .chat-title { -webkit-app-region:drag; app-region:drag; }
      chiso-ui-button, chiso-pane-picker, chiso-mic-button {
        -webkit-app-region: no-drag;
      }
    }
    :host([context='screen'][terminal-active]) .brand { display:none; }

    .brand {
      display: flex;
      align-items: center;
      gap: var(--ui-space-3);
      min-width: 0;
      /* Yields to the breadcrumb: on a 360px screen the pane name is the
         thing you navigate with and the host name is the thing you already
         know. */
      flex: 0 1 auto;
      overflow: hidden;
      color: var(--ui-text);
      font-size: var(--ui-text-md);
      font-weight: 600;
      white-space: nowrap;
    }

    .brand > span {
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .brand-logo {
      width: var(--ui-space-7);
      height: var(--ui-space-7);
      border-radius: var(--ui-radius-sm);
      flex-shrink: 0;
    }

    .brand-sha {
      font-size: var(--ui-text-xs);
      font-weight: 400;
      font-family: var(--ui-font-mono);
      color: var(--ui-text-muted);
      letter-spacing: 0;
    }

    .section-icon { display:flex; align-items:center; flex:none; margin-inline:var(--ui-space-2); color:var(--ui-text-muted); }
    .chat-title {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding: 0 var(--ui-space-3);
      color: var(--ui-text);
      font-size: var(--ui-text-lg);
      font-weight: 600;
    }

    /* The + button left this bar so the breadcrumb could have its width back.
       Measured at 390px, .brand was taking 130px against the breadcrumb's 117
       and handing the win straight back: flex: 0 1 auto shrinks, but its basis
       is its content, so a long host name still outbids the one control in
       the bar you actually navigate with. Cap it, and drop the build sha --
       on a phone that is a dev detail. */
    @media (max-width: 480px) {
      .brand {
        max-width: 33%;
      }

      .brand-sha {
        display: none;
      }
    }

    .right {
      display: flex;
      align-items: center;
      gap: var(--ui-space-2);
      flex: none;
      position: relative;
    }

    .drawer-action { position: relative; }

    /* Show an attention dot only when a session needs input. */
    .needs-dot {
      position: absolute;
      top: var(--ui-space-3);
      right: var(--ui-space-3);
      width: var(--ui-space-3);
      height: var(--ui-space-3);
      border-radius: var(--ui-radius-pill);
      background: var(--ui-attention);
      pointer-events: none;
    }

    .lucide-icon {
      display: inline-block;
      vertical-align: middle;
      flex-shrink: 0;
    }

  `;

  /**
   * True while the workspace drawer is open. Owned by <chiso-app> (the drawer
   * is its <chiso-sidebar>); this element only reports it as `aria-expanded`.
   */
  @property({ type: Boolean }) drawerOpen = false;

  @property({ type: String }) chatTitle = '';
  @property() section: '' | 'jobs' | 'memory' | 'skills' = '';

  /** Wide workspace chrome reuses this title bar without a drawer control. */
  @property({ type: Boolean, reflect: true }) desktop = false;

  /** The dock supplies the wide workspace menu when panes exist. */
  @property({ type: Boolean }) dockActionsVisible = false;
  @property({ type: Boolean }) showLauncher = true;
  @property({ type: Boolean, reflect:true, attribute:'terminal-active' }) terminalActive = false;
  @property({ reflect:true }) context: HeaderContext = 'modal';
  @property({ type: Boolean }) filesOpen = false;

  /** Bumped when the session list changes, so the badge re-derives. */
  @state() private _sessionVersion = 0;

  private _unsubSessions: (() => void) | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    // Same source the Start card counts from — see _needsCount.
    this._unsubSessions = homeSessions.subscribe(() => {
      this._sessionVersion++;
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this._unsubSessions?.();
    this._unsubSessions = null;
  }

  /** Whether any terminal session needs input. */
  private get _needs(): boolean {
    void this._sessionVersion;
    return needsInputCount(homeSessions.sessions) > 0;
  }

  /**
   * The drawer is <chiso-sidebar> inside a popover in <chiso-app>'s shadow root,
   * so `popovertarget` cannot reach it from here — the attribute resolves ids
   * within the INVOKER's root. The intent goes up instead and app.ts calls
   * togglePopover(); everything the Popover API provides (top layer, light
   * dismiss, Escape, focus) is unaffected by which side calls it.
   */
  private _toggleDrawer(): void {
    this.dispatchEvent(
      new CustomEvent('drawer-toggle', {
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    // Native window geometry owns this strip; screen controls live in the
    // content header below it, where narrow windows retain full-width targets.
    if (this.hasAttribute('window-chrome')) {
      return html`<span class="chat-title">${this.chatTitle || 'Chiso'}</span>`;
    }
    const needs = this._needs;

    return html`
      ${this.desktop
        ? ''
        : html`<chiso-ui-button
            class="drawer-action"
            icon-only size="large" variant="quiet"
            accessible-label="${needs
              ? 'Sessions need input. Open navigation.'
              : 'Open navigation'}"
            tooltip="Navigation" expandable .expanded=${this.drawerOpen}
            @click=${this._toggleDrawer}
          >
            ${icon(Menu, { size: 20 })}
            ${needs ? html`<span class="needs-dot" aria-hidden="true"></span>` : ''}
          </chiso-ui-button>`}
      ${this.section ? html`<span class="section-icon" aria-hidden="true">${icon({jobs:CalendarClock,memory:BookOpen,skills:Puzzle}[this.section],{size:18})}</span>` : ''}
      ${this.chatTitle
        ? html`<span class="chat-title">${this.chatTitle}</span>`
        : html`<div class="brand">
            <img class="brand-logo" src="${apiPath('/icons/icon.svg')}" alt="">
            <span>Chiso</span>
            <span class="brand-sha">${__GIT_SHA__}</span>
          </div><chiso-pane-picker .paneStore=${this.paneStore}></chiso-pane-picker>`}
      <div class="right">
        ${!this.desktop ? html`<chiso-ui-button icon-only size="large" variant="quiet" accessible-label="Search and launch" tooltip="Search" @click=${() => this.dispatchEvent(new CustomEvent('palette-open',{detail:{scope:'all'},bubbles:true,composed:true}))}>${icon(Search,{size:19})}</chiso-ui-button>` : ''}
        ${!this.desktop && !this.chatTitle && this.terminalActive ? html`<chiso-ui-button
          icon-only size="large" variant="quiet" toggle .pressed=${this.filesOpen}
          tooltip="${this.filesOpen ? 'Hide file explorer' : 'Show file explorer'}"
          accessible-label="${this.filesOpen ? 'Hide file explorer' : 'Show file explorer'}"
          @click=${() => this.dispatchEvent(new CustomEvent('file-explorer-toggle', { bubbles:true, composed:true }))}
        >${icon(this.filesOpen ? FolderOpen : Folder, { size:17 })}</chiso-ui-button>` : ''}
        ${this.desktop || this.chatTitle ? '' : html`<chiso-mic-button .paneStore=${this.paneStore} .voiceController=${this.voiceController}></chiso-mic-button>`}
        ${!this.showLauncher || (this.desktop && this.dockActionsVisible)
          ? ''
          : html`<chiso-ui-button
                icon-only size="large" variant="quiet"
                tooltip="Settings" accessible-label="Open settings"
                @click=${() => this.dispatchEvent(new CustomEvent('launcher-action', { detail: { action: 'settings' }, bubbles: true, composed: true }))}
              >${icon(Settings, { size: 16 })}</chiso-ui-button>`}
      </div>
      ${this.context === 'screen' ? html`<chiso-shell-actions context="screen" .compact=${!this.desktop}></chiso-shell-actions>` : ''}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'chiso-title-bar': ChisoTitleBar;
  }
}

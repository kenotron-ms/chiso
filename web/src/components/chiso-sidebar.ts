import { LitElement, css, html, nothing, unsafeCSS } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { BookOpen, CalendarClock, Globe, ChevronLeft, ChevronRight, Plus, Puzzle, Search, Settings, SquareTerminal } from 'lucide';
import { subtleScrollbars } from '../lib/subtle-scrollbars.js';
import { scrollEdgeFadeStyles, syncScrollEdgeFade } from '../lib/scroll-edge-fade.js';
import { phoneSurfacesAvailable, openPhoneSurface, phoneWorkspaceConnected } from '../lib/native-phone.js';
import { icon } from '../lib/icons.js';
import { SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH } from '../lib/sidebar-width.js';
import { fetchUpdateStatus, type UpdateStatus } from '../lib/update.js';
import { macAppVersion } from '../lib/mac-app.js';
import { appIconImage } from '../lib/pwa-icon.js';
import type { ChisoChatList } from './chiso-chat-list.js';
import '../ui/button.js';
import '../ui/notification-bell.js';
import '../ui/nav-item.js';
import './chiso-chat-list.js';

/** Persistent destinations, chat groups, and actions beside the current workspace. */
@customElement('chiso-sidebar')
export class ChisoSidebar extends LitElement {
  static override styles = css`
    ${subtleScrollbars}
    ${scrollEdgeFadeStyles}
    :host {
      display: flex;
      flex-direction: column;
      flex-shrink: 0;
      box-sizing: border-box;
      position: relative;
      overflow: hidden;
      width: auto;
      min-width: ${unsafeCSS(String(SIDEBAR_MIN_WIDTH))}px;
      max-width: ${unsafeCSS(String(SIDEBAR_MAX_WIDTH))}px;
      height: 100%;
      border-right: 0;
      background: var(--ui-surface-raised);
      color: var(--ui-text);
      font-family: var(--ui-font-sans);
      --ui-nav-horizontal-padding: var(--ui-space-4);
      --ui-nav-icon-size: var(--ui-space-7);
      --ui-nav-icon-label-gap: var(--ui-space-5);
      --ui-list-row-horizontal-padding: var(--ui-space-4);
      --ui-list-row-icon-size: var(--ui-space-7);
      --ui-list-row-icon-label-gap: var(--ui-space-5);
    }
    .header {
      box-sizing: border-box;
      display: flex;
      align-items: center;
      flex: none;
      height: var(--ui-nav-height);
      gap: var(--ui-space-1);
      padding: 0 var(--ui-space-3) 0 max(var(--ui-space-3), var(--wco-left-inset, 0px));
      background: var(--ui-surface-nav);
      color: var(--ui-text);
      font: var(--ui-text-md)/1.25 var(--ui-font-sans);
    }
    .header .history { display:flex; align-items:center; gap:var(--ui-space-1); margin-left:auto; }
    :host([drawer]) .header { display: none; }
    .fixed-actions,
    .nav-actions {
      display: flex;
      flex-direction: column;
      flex: none;
      gap: var(--ui-space-1);
    }
    .fixed-actions {
      padding: var(--ui-space-5) var(--ui-space-3) 0;
    }
    .nav-actions {
      padding-top: var(--ui-space-2);
    }
    .tab-content {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 0 var(--ui-space-3) var(--ui-space-6);
    }
    .footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--ui-space-2);
      flex: none;
      padding: var(--ui-space-4) var(--ui-space-3) var(--ui-space-5);
    }
    .app-actions { display:flex; align-items:center; gap:var(--ui-space-2); flex:none; }
    .about { min-width: 0; }
    .about::part(button) { min-width: 0; gap: var(--ui-space-4); font-weight: 500; }
    .brand-mark { position: relative; flex: none; width: calc(var(--ui-icon-lg) + var(--ui-space-2)); height: calc(var(--ui-icon-lg) + var(--ui-space-2)); }
    .brand-layer { position: absolute; inset: 0; mask: var(--brand-mask) center/contain no-repeat; }
    .brand-ink { background: var(--ui-accent); }
    .brand-paper { background: color-mix(in srgb, var(--ui-accent) 35%, transparent); }
    .version { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    @media (forced-colors: active) { .brand-ink { background: CanvasText; } .brand-paper { background: GrayText; } }
    .drawer-footer-actions { display: none; }
    :host([drawer]) .fixed-actions { display: none; }
    :host([drawer]) .nav-actions {
      gap: 0;
      padding-top: var(--ui-space-4);
    }
    :host([drawer]) .nav-actions chiso-ui-nav-item {
      --ui-nav-row-height: var(--ui-sidebar-nav-row-height);
      --ui-nav-icon-size: 20px;
      --ui-nav-font-size: var(--ui-sidebar-item-font-size);
      --ui-nav-icon-label-gap: var(--ui-sidebar-nav-icon-label-gap);
      --ui-nav-horizontal-padding: var(--ui-sidebar-nav-horizontal-padding);
    }
    :host([drawer]) .tab-content {
      padding: 0 var(--ui-sidebar-content-inset) calc(var(--ui-sidebar-footer-control-size) + env(safe-area-inset-bottom, 0px) + var(--ui-space-5) + var(--ui-space-8));
    }
    :host([drawer]) .chat-scroll {
      margin-top: var(--ui-sidebar-nav-divider-gap);
      padding-top: var(--ui-space-6);
      border-top: 1px solid var(--ui-border);
    }
    :host([drawer]) chiso-chat-list {
      --ui-text-sm: var(--ui-sidebar-item-font-size);
      --ui-list-row-font-weight: 450;
      --ui-list-row-group-font-weight: 500;
      --ui-sidebar-section-font-size: var(--ui-sidebar-section-label-font-size);
    }
    :host([drawer]) .drawer-footer-actions {
      position: absolute;
      z-index: var(--ui-z-menu);
      inset: auto 0 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 var(--ui-space-8) calc(env(safe-area-inset-bottom, 0px) + var(--ui-space-5));
      isolation: isolate;
    }
    :host([drawer]) .drawer-footer-actions::before {
      position: absolute;
      z-index: var(--ui-z-backdrop);
      inset: auto 0 calc(-1 * (env(safe-area-inset-bottom, 0px) + var(--ui-space-5)));
      height: calc(var(--ui-sidebar-footer-control-size) + env(safe-area-inset-bottom, 0px) + var(--ui-space-5) + var(--ui-space-8));
      background: linear-gradient(to bottom, transparent, var(--ui-surface-nav) 70%);
      content: "";
      pointer-events: none;
    }
    :host([drawer]) .drawer-footer-actions chiso-ui-button {
      flex: none;
      height: var(--ui-sidebar-footer-control-size);
    }
    :host([drawer]) .drawer-footer-actions .drawer-new-chat {
      width: var(--ui-sidebar-new-chat-width);
      flex: 0 1 var(--ui-sidebar-new-chat-width);
      min-width: 0;
    }
    :host([drawer]) .drawer-new-chat::part(button) {
      box-sizing: border-box;
      width: 100%;
      height: 100%;
      min-height: 100%;
      gap: var(--ui-space-3);
      padding: 0 var(--ui-space-6);
      border: 0;
      border-radius: var(--ui-radius-pill);
      background: var(--ui-accent);
      color: var(--ui-on-accent);
      font: 500 var(--ui-sidebar-item-font-size)/1.25 var(--ui-font-sans);
    }
    :host([drawer]) .drawer-new-chat::part(button):active { background: color-mix(in srgb, var(--ui-accent) 82%, black); }
    :host([drawer]) .drawer-settings {
      width: var(--ui-sidebar-footer-control-size);
    }
    :host([drawer]) .drawer-settings::part(button) {
      box-sizing: border-box;
      width: 100%;
      height: 100%;
      min-height: 100%;
      padding: 0;
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-pill);
      background: var(--ui-surface-raised);
      color: var(--ui-text);
    }
    :host([drawer]) .drawer-new-chat .lucide-icon,
    :host([drawer]) .drawer-settings .lucide-icon { width: var(--ui-icon-md); height: var(--ui-icon-md); }
    :host([drawer]) .drawer-footer-actions chiso-ui-button::part(button):focus-visible { outline: 2px solid var(--ui-focus); outline-offset: 2px; }
  `;

  @property({ type: Boolean }) notificationsActive = true;
  @property({ type: Boolean }) newChatActive = false;
  @property({ type: Boolean }) terminalActive = false;
  @property({ type: Boolean }) jobsActive = false;
  @property({ type: Boolean }) connectionsActive = false;
  @property({ type: Boolean }) memoryActive = false;
  @property({ type: Boolean }) skillsActive = false;
  @property({ type: String }) selectedSDKChat = '';
  /** The phone drawer has a title bar of its own above this component. */
  @property({ type: Boolean, reflect: true }) drawer = false;
  @property() appTheme = 'neutral';
  @property() backdrop = 'none';
  @state() private versionLoading = true;
  @state() private updateStatus: UpdateStatus | null = null;
  private readonly scrollFadeObserver = new ResizeObserver(() => this.updateScrollFade());

  private updateScrollFade(): void {
    const viewport = this.renderRoot.querySelector<HTMLElement>('.tab-content');
    if (viewport) syncScrollEdgeFade(viewport, 32);
  }

  private observeScrollFade(): void {
    const viewport = this.renderRoot.querySelector<HTMLElement>('.tab-content');
    const content = this.renderRoot.querySelector<HTMLElement>('.chat-scroll');
    if (viewport) this.scrollFadeObserver.observe(viewport);
    if (content) this.scrollFadeObserver.observe(content);
    this.updateScrollFade();
  }

  private phoneWorkspaceChanged = ():void => this.requestUpdate();
  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('chiso-phone-workspace',this.phoneWorkspaceChanged);
    window.addEventListener('chiso-update-checked', this.onUpdateChecked);
    void this.updateComplete.then(() => { if (this.isConnected) this.observeScrollFade(); });
  }

  override disconnectedCallback(): void {
    window.removeEventListener('chiso-phone-workspace',this.phoneWorkspaceChanged);
    window.removeEventListener('chiso-update-checked', this.onUpdateChecked);
    this.scrollFadeObserver.disconnect();
    super.disconnectedCallback();
  }

  override firstUpdated(): void {
    void fetchUpdateStatus()
      .then((status) => { if (this.isConnected) this.updateStatus = status; })
      .catch(() => { /* About remains available when the status endpoint is offline. */ })
      .finally(() => { if (this.isConnected) this.versionLoading = false; });
  }

  private onUpdateChecked = (event: Event): void => {
    this.updateStatus = (event as CustomEvent<UpdateStatus>).detail;
    this.versionLoading = false;
  };

  private onContentScroll = (event: Event): void => {
    const viewport = event.currentTarget as HTMLElement;
    syncScrollEdgeFade(viewport, 32);
    this.renderRoot.querySelector<ChisoChatList>('chiso-chat-list')?.onSidebarScroll(viewport.getBoundingClientRect());
  };

  private renderFooter() {
    if (this.drawer) {
      return html`<div class="drawer-footer-actions">
        <chiso-ui-button class="drawer-new-chat" variant="primary" size="large" accessible-label="New chat" aria-current=${this.newChatActive ? 'page' : nothing}
          @click=${() => this.dispatchEvent(new CustomEvent('chat-new', { bubbles: true, composed: true }))}>
          ${icon(Plus, { size: 20 })}<span>New chat</span>
        </chiso-ui-button>
        <div class="app-actions">
        ${this.notificationsActive ? html`<chiso-notification-bell compact sheet placement="top-end"></chiso-notification-bell>` : nothing}
        <chiso-ui-button class="drawer-settings" icon-only size="large" variant="secondary" accessible-label="Settings" tooltip="Settings"
          @click=${() => this.dispatchEvent(new CustomEvent('launcher-action', { detail: { action: 'settings' }, bubbles: true, composed: true }))}>
          ${icon(Settings, { size: 20 })}
        </chiso-ui-button>
        </div>
      </div>`;
    }
    const version = (macAppVersion() || this.updateStatus?.currentVersion || '').trim();
    const description = version ? version.startsWith('v') ? version : `v${version}`
      : !navigator.onLine ? 'Offline · Saved views' : this.versionLoading ? 'Loading…' : 'Version unavailable';
    const aboutLabel = `About Chiso · ${description}`;
    return html`<div class="footer">
      <chiso-ui-button class="about" variant="quiet" align="start" accessible-label=${aboutLabel} tooltip=${aboutLabel}
        @click=${() => this.dispatchEvent(new CustomEvent('launcher-action', { detail: { action: 'about' }, bubbles: true, composed: true }))}>
        <span class="brand-mark" aria-hidden="true">
          <span class="brand-layer brand-ink" style=${`--brand-mask:url("${appIconImage(this.backdrop, 'stamp-ink.png', this.appTheme)}")`}></span>
          <span class="brand-layer brand-paper" style=${`--brand-mask:url("${appIconImage(this.backdrop, 'stamp-paper.png', this.appTheme)}")`}></span>
        </span>
        <span class="version">${description}</span>
      </chiso-ui-button>
      <div class="app-actions">
      ${this.notificationsActive ? html`<chiso-notification-bell placement="top-start"></chiso-notification-bell>` : nothing}
      <chiso-ui-button icon-only variant="quiet" tone="muted" accessible-label="Settings" tooltip="Settings"
        @click=${() => this.dispatchEvent(new CustomEvent('launcher-action', { detail: { action: 'settings' }, bubbles: true, composed: true }))}>
        ${icon(Settings, { size: 18 })}
      </chiso-ui-button>
      </div>
    </div>`;
  }

  override render() {
    const navActions = [
      { label: 'Terminal', icon: SquareTerminal, active: this.terminalActive, event: 'terminal-open' },
      { label: 'Jobs', icon: CalendarClock, Globe, active: this.jobsActive, event: 'jobs-open' },
      { label: 'Memory', icon: BookOpen, active: this.memoryActive, event: 'memory-open' },
      { label: 'Skills', icon: Puzzle, active: this.skillsActive, event: 'skills-open' },
    ];
    const nav = html`<nav class="nav-actions" aria-label="Sidebar actions">
      ${navActions.filter(action => action.event !== 'terminal-open' || phoneWorkspaceConnected()).map(action => html`
        <chiso-ui-nav-item label=${action.label} ?active=${action.active}
          @click=${() => this.dispatchEvent(new CustomEvent(action.event, { bubbles: true, composed: true }))}>
          <span slot="icon">${icon(action.icon, { size: this.drawer ? 20 : 16 })}</span>
        </chiso-ui-nav-item>
      `)}
      ${phoneSurfacesAvailable()?html`<chiso-ui-nav-item label="Browser" @click=${()=>openPhoneSurface('browser')}><span slot="icon">${icon(Globe,{size:this.drawer?20:16})}</span></chiso-ui-nav-item><chiso-ui-nav-item label="Termux" @click=${()=>openPhoneSurface('termux')}><span slot="icon">${icon(SquareTerminal,{size:this.drawer?20:16})}</span></chiso-ui-nav-item>`:nothing}
    </nav>`;

    return html`
      <div class="header">
        <div class="history">
          <chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Back" tooltip="Back" @click=${() => window.history.back()}>${icon(ChevronLeft,{size:17})}</chiso-ui-button>
          <chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Forward" tooltip="Forward" @click=${() => window.history.forward()}>${icon(ChevronRight,{size:17})}</chiso-ui-button>
        </div>
        <chiso-ui-button icon-only size="small" variant="quiet" tone="muted" accessible-label="Search and launch" tooltip="Search · Ctrl+P" @click=${() => this.dispatchEvent(new CustomEvent('palette-open',{detail:{scope:'all'},bubbles:true,composed:true}))}>${icon(Search,{size:17})}</chiso-ui-button>
      </div>
      ${!this.drawer ? html`<nav class="fixed-actions" aria-label="New chat">
        <chiso-ui-nav-item label="New Chat" ?active=${this.newChatActive}
          @click=${() => this.dispatchEvent(new CustomEvent('chat-new', { bubbles: true, composed: true }))}>
          <span slot="icon">${icon(Plus, { size: 16 })}</span>
        </chiso-ui-nav-item>
      </nav>` : nothing}
      <div class="tab-content scroll-edge-fade" @scroll=${this.onContentScroll}>
        ${nav}
        <div class="chat-scroll"><chiso-chat-list .drawer=${this.drawer} .selectedSession=${this.selectedSDKChat}></chiso-chat-list></div>
      </div>
      ${this.renderFooter()}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap { 'chiso-sidebar': ChisoSidebar }
}

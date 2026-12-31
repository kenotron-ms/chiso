import { providerOnlyUI, phoneWorkspaceConnected, refreshPhoneWorkspace, openPhoneSurface } from './lib/native-phone.js';
import { inertWhen, hasModalBackground } from './lib/inert-background.js';
// Install the platform fallback before notification/custom-element modules run.
import './lib/popover-support.js';
import './components/chiso-work-bubbles.js';
import type { ChisoWorkBubbles } from './components/chiso-work-bubbles.js';
import { showWorkBubble } from './lib/work-bubbles.js';
import { hasBrowserStorageScope } from './lib/browser-storage.js';
import type { ChisoChatCoordination } from './components/chiso-chat-coordination.js';
import './ui/notification-host.js';
import { startAppNotifications, reportAppError, type AppNotification } from './lib/app-notifications.js';
import { notificationFetch as fetch } from './lib/app-notifications.js';
import { utilityPaneMotion, navigationPaneMotion } from './ui/utility-pane-motion.js';
import { mobileUtilityViewport } from './ui/utility-pane-geometry.js';
import { popupPresence } from './lib/popup-presence.js';
import { readChatReference, type ChatReferenceTarget } from './lib/chat-reference.js';
import { BASE_PATH } from './lib/base-path.js';
import { subtleScrollbars } from './lib/subtle-scrollbars.js';
import './ui/tokens.css';
import { ChisoUIDialog } from './ui/dialog.js';
import './ui/button.js';
import './ui/feedback.js';
import './ui/pane-divider.js';
import { LitElement, html, css } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { ref } from 'lit/directives/ref.js';
import { customElement, state } from 'lit/decorators.js';
import { store } from './state.js';
import { agentLibrary } from './lib/agent-library-store.js';
import { apiPath } from './lib/base-path.js';
import './components/chiso-agent-onboarding.js';
import './components/chiso-phone-workspace.js';
import { icon } from './lib/icons.js';
import { ChevronLeft, ChevronRight, Mic, MonitorX, PanelLeft, Plus, Square, X } from 'lucide';
import { ChisoSocket, buildWsUrl, type ReconnectState } from './ws.js';
import { terminalRegistry, configureTerminals } from './lib/terminal-registry.js';
import { parseResolvedConfig, patchConfig, configToGoJSON, newChatDefaultHarness, type ResolvedConfig } from './lib/config.js';
import { makeKeyHandler, installAppShortcuts, installHomeToggle, type UIActions } from './lib/keybindings.js';
import { applyThemeTokens, applyChromeTokens, resolvePalette } from './lib/theme.js';
import { applyAppAppearance } from './lib/app-appearance.js';
import { applyAppTypography, readAppTypography } from './lib/app-typography.js';
import { applyPWAIconLinks } from './lib/pwa-icon.js';
import { applyDocumentTitle } from './lib/instance-identity.js';
import { installPwaWindowControls } from './lib/pwa-window-controls.js';
import { injectTerminalFonts } from './lib/fonts.js';
import { voiceInputController } from './lib/voice-input-controller.js';
import { sdkVoiceCall, type ActiveVoiceCall } from './lib/sdk-voice-session.js';
import { fetchAIStatus, parseAIStatus } from './lib/ai.js';
import { browserStorageKey } from './lib/browser-storage.js';
import { registerServiceWorker } from './lib/sw.js';

// Inject @font-face for the server-bundled Nerd Font as early as possible so
// the CSS rules are in place before WebFontsAddon.loadFonts() is called.
injectTerminalFonts();

// PWA service worker. No-op unless the app is served at the origin root —
// see lib/sw.ts. Was an index.html snippet injected by vite-plugin-pwa.
registerServiceWorker();

// Side-effect imports — register child custom elements
import './components/title-bar.js';
import './components/chiso-dock.js';
import './components/settings-surface.js';
import type { SettingsSection } from './components/settings-surface.js';
import type { ChisoDock } from './components/chiso-dock.js';
import './components/close-confirmation-modal.js';
import type { CloseConfirmationModal } from './components/close-confirmation-modal.js';
import './components/reconnect-overlay.js';
import './components/terminal-connection-status.js';
import './components/chiso-sidebar.js';
import './components/chiso-sdk-chat.js';
import { workDetailModalChange, type ChisoSDKChat } from './components/chiso-sdk-chat.js';
import { containsComposed, nativeLayerBlocker } from './lib/native-browser-layers.js';
import { chatHost, rememberChatHost, rememberProjectHost, remoteChatPath } from './lib/remote-chat-routes.js';
import './components/chiso-new-chat.js';
import './components/chiso-scheduled-jobs.js';
import './components/chiso-connections.js';
import './components/chiso-skills.js';
import './components/chiso-memory.js';
import './components/chiso-sdk-utility.js';
import './components/chiso-global-palette.js';
import type { PaletteScope, PaletteTarget } from './components/chiso-global-palette.js';
import './components/workspace-create-dialog.js';
import { homeSessions } from './lib/home-sessions.js';
import { parseHostRef } from './lib/host-ref.js';
import { remotesStore } from './lib/remotes-store.js';
import type { SessionState } from './lib/session-state.js';


import { WorkspaceController } from './lib/workspace-controller.js';
import { PaneFocusCoordinator } from './lib/pane-focus-coordinator.js';
import { mintClientRef } from './lib/client-ref.js';
import { sdkChats, type SDKChat, type SDKProject } from './lib/sdk-chats.js';
import {
  SessiondType,
  SessiondErrorCode,
  type CloseConfirmationRequiredOutcome,
  type CloseOutcome,
  type CloseTarget,
  type LayoutCommand,
  type SessiondMessage,
} from './types.js';
import { currentLayoutMode } from './lib/breakpoint.js';
import { chisoLog, chisoLogReset } from './lib/chiso-log.js';
import Split from 'split.js';
import type { Instance as SplitInstance } from 'split.js';
import {
  restoreSidebarWidth,
  restoreSidebarCollapsed,
  persistSidebarCollapsed,
  persistSidebarWidth,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
} from './lib/sidebar-width.js';

type LauncherAction = 'settings' | 'shortcuts' | 'about' | 'reconnect' | 'new-workspace';

/** Split.js gutter size (px), used both as the `gutterSize` option passed to
 *  `Split(...)` in `_initSplit()` below and as the half-gutter compensation
 *  in `widthPxToSplitPercent()` — defined once so the two can never drift
 *  out of sync if the gutter size is ever changed. */
const SIDEBAR_GUTTER_SIZE = 1;
/** Small positive bias (px) that makes Split's percentage renderer round to
 *  the requested whole pixel instead of occasionally landing 1/64px short. */
const SIDEBAR_SUBPIXEL_ROUNDING_BIAS = 0.001;
const UTILITY_TITLES = new Map([
  ['new', 'New Chat'],
  ['jobs', 'Jobs'],
  ['connections', 'Customizations'],
  ['skills', 'Skills'],
  ['memory', 'Memory'],
]);
const LAST_MAIN_SURFACE_KEY = browserStorageKey('last-main-surface');
const HISTORY_MAIN_SURFACE_KEY = 'chisoMainSurface';
function chatFromHash(): string | null {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const id = params.get('chat');
  if (!id || !/^[0-9a-f]{32}$/i.test(id)) return null;
  const host = params.get('host');
  rememberChatHost(id, host || '');
  return id;
}
function workLinkFromHash(_chatId: string): {id:string; host:string; ownerOnly:boolean; goalRevision?:number} | null {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const id = params.get('work');
  if (!id || !/^[0-9a-f]{32}$/i.test(id)) return null;
  return {id, host:params.get('workHost') ?? (params.get('host') || ''), ownerOnly:params.get('workView') === 'owner', goalRevision:Number(params.get('workGoalRevision')) || undefined};
}

function setChatHash(id: string | null, replace = false): void {
  if (!id && !chatFromHash()) return;
  const host = id ? chatHost(id) : '';
  const next = id ? `#chat=${encodeURIComponent(id)}${host ? `&host=${encodeURIComponent(host)}` : ''}` : '';
  if (window.location.hash === next) return;
  window.history[replace ? 'replaceState' : 'pushState'](window.history.state, '', window.location.pathname + window.location.search + next);
}
interface CloseRequestState {
  target: CloseTarget;
  token: symbol;
}

interface CloseAlert {
  target: CloseTarget;
  message: string;
}

function closeTargetKey(target: CloseTarget): string {
  return target.targetKind === 'pane'
    ? JSON.stringify(['pane', target.workspaceId, target.paneId])
    : JSON.stringify(['workspace', target.workspaceId]);
}

function closeOutcomeTarget(outcome: CloseOutcome): CloseTarget {
  return outcome.targetKind === 'pane'
    ? {
        targetKind: 'pane',
        workspaceId: outcome.workspaceId,
        paneId: outcome.paneId,
      }
    : {
        targetKind: 'workspace',
        workspaceId: outcome.workspaceId,
      };
}

/** Converts a target sidebar pixel width into the percentage Split.js needs,
 *  compensating for its default renderer's half-gutter subtraction so the
 *  actual rendered width equals `targetPx`. Split's default
 *  `calc(size% - gutSize px)` renderer always subtracts a half-gutter share
 *  (`gutterSize / 2`) from whatever percentage-derived width it computes;
 *  without this compensation an unadjusted percentage renders
 *  `targetPx - gutterSize / 2`, not `targetPx` (e.g. a 220px target
 *  rendering as 218px). Used by both `_initSplit()`'s initial `sizes`
 *  computation and the `ResizeObserver` callback's `setSizes()`
 *  recalculation. `onDragEnd` first reads the actual rendered
 *  `getBoundingClientRect().width`, then uses this conversion once to snap it
 *  back to a whole pixel. The small positive bias keeps CSS subpixel
 *  quantization from resolving an otherwise exact target 1/64px short. */
function widthPxToSplitPercent(targetPx: number, containerWidth: number, gutterSize: number): number {
  return ((targetPx + gutterSize / 2 + SIDEBAR_SUBPIXEL_ROUNDING_BIAS) / containerWidth) * 100;
}

// Optimistic panes use a strictly-negative temp paneId so they never collide
// with the daemon's positive workspace-local ids (which start at 1); the real
// positive-id pane replaces it on settle (matched by clientRef).
let _nextTempPaneId = -1;

// ---------------------------------------------------------------------------
// Module-level keybinding wiring
// ---------------------------------------------------------------------------

/** Actions map passed to installKeybindings — populated with real handlers as
 *  each phase lands. Stubs use () => {} to keep wiring unconditional. */
const uiActions: UIActions = {
  openLauncher: () => window.dispatchEvent(new CustomEvent('open-launcher')),
  split: () => {}, // wired to create-pane in connectedCallback
  maximizeRegion: () => {},
  popOut: () => {},
  nextSession: () => {}, // wired to cycleTabInGroup in connectedCallback
  focusDriver: () => {},
};

/** Disposer for the currently-installed keydown handler. Re-set after each
 *  config frame so new key bindings take effect immediately. */
let disposeKeys: (() => void) | undefined;

/** Disposer for fixed app-level shortcuts (Cmd+W, Cmd+T). Installed once per
 *  app connection and not re-set on config changes — these are not configurable. */
let disposeAppShortcuts: (() => void) | undefined;

/** Disposer for the CAPTURE-phase home toggle. Separate from disposeKeys
 *  because the chord is printable and must beat xterm.js — see
 *  installHomeToggle. Re-set alongside disposeKeys on every config frame. */
let disposeHomeToggle: (() => void) | undefined;

/**
 * Installs a global keydown handler wired to the given UIActions.
 * Returns a cleanup function that removes the handler.
 */
export function installKeybindings(actions: UIActions): () => void {
  const handler = makeKeyHandler(store.config.keys, actions);
  window.addEventListener('keydown', handler);
  return () => window.removeEventListener('keydown', handler);
}

@customElement('chiso-app')
export class ChisoApp extends LitElement {
  static styles = css`
    ${subtleScrollbars}
    ${utilityPaneMotion}
    ${navigationPaneMotion}
    :host {
      --main-header-inline-padding: var(--ui-space-8);
      display: flex;
      flex-direction: column;
      width: 100vw;
      /* dvh (dynamic viewport height) collapses with the browser chrome on
         mobile so the status bar is never pushed below the fold. Falls back
         to svh (smallest stable viewport) then 100vh for older browsers. */
      height: 100vh;    /* fallback for browsers without dvh support */
      height: 100dvh;   /* dynamic viewport — shrinks with mobile browser chrome */
      background: var(--ui-surface-base);
      color: var(--ui-text);
      overflow: hidden;
    }

    .overlay {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      left: 0;
      background: var(--ui-connection-scrim);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: var(--ui-z-connection-overlay);
      color: var(--ui-warning);
      font-size: var(--ui-text-xl);
    }

    .overlay.hidden {
      display: none;
    }

    .onboarding-screen { position:fixed; inset:var(--ui-window-chrome-height,0px) 0 0; z-index:var(--ui-z-settings-page); display:flex; background:var(--ui-surface-base); }

    .shell-feedback-stack {
      position: fixed;
      top: calc(var(--ui-nav-height) + var(--ui-space-4));
      left: 50%;
      transform: translateX(-50%);
      display: flex;
      flex-direction: column;
      gap: var(--ui-space-4);
      width: min(var(--ui-shell-notice-max-width), calc(100vw - var(--ui-space-8)));
      z-index: var(--ui-z-alert-stack);
    }

    .shell-feedback-stack chiso-ui-feedback { box-shadow:var(--ui-shadow-menu); }

    /* The shared native dialog owns overlay geometry and focus. */
    .overlay-body {
      flex: 1;
      overflow: hidden;
      min-height: 0;
    }

    .settings-dialog::part(surface) {
      inset:max(env(safe-area-inset-top,0px),var(--ui-window-chrome-height,0px)) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);
      max-width:calc(100vw - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px));
      max-height:calc(100dvh - max(env(safe-area-inset-top,0px),var(--ui-window-chrome-height,0px)) - env(safe-area-inset-bottom,0px));
    }
    @media(max-width:767.98px) {
      .settings-dialog::part(surface) { inset:var(--ui-window-chrome-height,0px) 0 0; width:100%; max-width:none; height:calc(100dvh - var(--ui-window-chrome-height,0px)); max-height:100dvh; margin:0; border:0; border-radius:0; }
    }

    /* Empty workspace state — shown when the attached workspace has no panes.
       Fills the space the terminal composition would occupy. */
    .empty-workspace {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: var(--ui-space-6);
      background: var(--ui-surface-base);
      color: var(--ui-text-muted);
      user-select: none;
    }

    .empty-workspace .glyph {
      line-height: 1;
      opacity: 0.5;
    }

    .lucide-icon {
      display: inline-block;
      vertical-align: middle;
      flex-shrink: 0;
    }

    .empty-workspace .headline {
      font-size: var(--ui-text-xl);
      color: var(--ui-text);
      font-weight: 600;
    }

    .empty-workspace .subtext {
      font-size: var(--ui-text-md);
      color: var(--ui-text-muted);
    }

    .empty-workspace chiso-ui-button { margin-top:var(--ui-space-4); }

    .window-chrome { display: none; }
    .popout-chrome { display:flex; flex:1; flex-direction:column; min-height:0; }
    .popout-chat { position:relative; flex:1; min-height:0; }

    @media (display-mode: window-controls-overlay) {
      /* Fixed mobile drawers and pop-outs share the shell's reserved row. */
      :host {
        --ui-window-chrome-height: max(var(--ui-control-lg), calc(env(titlebar-area-y, 0px) + env(titlebar-area-height, var(--ui-control-lg))));
      }
      .popout-chat { --wco-right-inset:0px; }
      .window-chrome {
        display: block;
        flex: none;
        height: var(--ui-window-chrome-height);
        background: var(--ui-surface-nav);
        -webkit-app-region: drag;
        app-region: drag;
      }
      .window-chrome.integrated { display:none; }
      .mobile-title-bar { --wco-left-inset:0px; --wco-right-inset:0px; }
    }

    .content-area {
      flex: 1;
      display: flex;
      flex-direction: row;
      overflow: hidden;
      min-height: 0;
    }
    .voice-call-strip { display:flex; align-items:center; gap:var(--ui-space-3); flex:none; min-height:var(--ui-control-lg); padding:var(--ui-space-2) max(var(--ui-space-4),env(safe-area-inset-right,0px)) var(--ui-space-2) max(var(--ui-space-4),env(safe-area-inset-left,0px)); border-top:1px solid var(--ui-border); background:var(--ui-surface-raised); color:var(--ui-text); }
    .voice-call-mark { display:grid; place-items:center; flex:none; width:var(--ui-control-md); height:var(--ui-control-md); border-radius:50%; background:var(--ui-accent); color:var(--ui-surface-base); }
    .voice-call-info { display:flex; flex-direction:column; flex:1; min-width:0; line-height:1.25; }
    .voice-call-info strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--ui-text-sm); }
    .voice-call-info span { color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .voice-call-actions { display:flex; align-items:center; gap:var(--ui-space-1); flex:none; }
    @media(max-width:767.98px) { .voice-call-strip { position:relative; z-index:calc(var(--ui-z-sheet) + 1); padding-bottom:max(var(--ui-space-2),env(safe-area-inset-bottom,0px)); box-shadow:var(--ui-shadow-side-strong); } }
    @media(max-width:359px) { .voice-call-strip { gap:var(--ui-space-2); padding-inline:var(--ui-space-2); } .voice-call-mark { display:none; } }

    .main-pane {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      min-width: 0;
      /* Containing block for the chat view, which covers the pane
         as an absolute overlay rather than replacing the dock — see render(). */
      position: relative;
    }
    .main-pane.sidebar-toggle-visible {
      --ui-sidebar-trigger-inset: var(--ui-space-3);
      --ui-screen-header-padding-left: calc(var(--ui-sidebar-trigger-inset) + var(--ui-control-lg) + var(--ui-space-5));
      --ui-screen-header-clearance: var(--ui-screen-header-padding-left);
      /* A native PWA drag region can swallow clicks on an overlapping sibling. */
      --ui-screen-header-wco-padding-left: 0px;
    }
    .main-pane.sidebar-collapsed { --ui-sidebar-trigger-inset:max(var(--ui-space-3),var(--wco-left-inset,0px)); }
    .main-pane.sidebar-toggle-visible > chiso-title-bar { padding-left:var(--ui-screen-header-padding-left); }
    @media (display-mode:window-controls-overlay) {
      .main-pane.sidebar-toggle-visible > chiso-title-bar {
        margin-left:var(--ui-screen-header-clearance);
        padding-left:0;
      }
    }
    .main-pane.sidebar-toggle-visible chiso-dock .dv-tabs-and-actions-container[data-sidebar-trigger-owner] {
      box-sizing:border-box;
      padding-left:var(--ui-screen-header-padding-left);
    }
    .sidebar-toggle-position {
      position:absolute;
      top:0;
      left:var(--ui-sidebar-trigger-inset);
      z-index:var(--ui-z-drag-overlay);
      width:var(--ui-control-lg);
      height:var(--ui-nav-height);
      display:flex;
      align-items:center;
      justify-content:center;
      -webkit-app-region:no-drag;
      app-region:no-drag;
    }
    .sidebar-toggle-position chiso-ui-button::part(button) { -webkit-app-region:no-drag; app-region:no-drag; }
    .terminal-session { flex:1; min-height:0; min-width:0; display:flex; position:relative; overflow:clip; }
    .terminal-session > chiso-dock { width:0; min-width:0; flex:1 1 auto; }
    .terminal-utility { box-sizing:border-box; position:relative; --utility-motion-width:clamp(var(--ui-terminal-utility-min-width),var(--terminal-files-width,min(var(--ui-terminal-utility-width),42%)),60%); width:var(--utility-motion-width); max-width:60%; flex:none; display:flex; flex-direction:column; background:var(--ui-surface-base); color:var(--ui-text); }
    .terminal-utility > chiso-ui-pane-divider { position:absolute; top:0; bottom:0; left:0; z-index:var(--ui-z-local); }
    .terminal-utility > chiso-ui-pane-divider[fixed] { display:none; }
    .terminal-utility > chiso-sdk-utility { min-height:0; flex:1; }
    .palette-project-panel { position:fixed; inset:0; display:flex; width:100%; height:100%; max-width:none; max-height:none; margin:0; padding:0; border:0; background:var(--ui-surface-base); }
    .palette-project-panel > chiso-sdk-utility { width:100%; height:100%; }
    @media(max-width:767.98px) {
      .terminal-utility { ${mobileUtilityViewport} z-index:var(--ui-z-utility); right:0; width:min(88vw,var(--ui-terminal-utility-width)); max-width:none; box-shadow:var(--ui-shadow-side); }
      .terminal-utility > chiso-ui-pane-divider { display:none; }
      .terminal-utility > chiso-ui-pane-divider[fixed] { display:block; }
    }

    /* ── Surface 1: the workspace drawer ─────────────────────────────────
       The drawer IS <chiso-sidebar>. Not a new component, not a mobile port —
       the same element, in a different container. Wide gets a Split.js
       column; narrow gets this.

       popover="auto" (D1) buys the top layer, light dismiss, Escape, focus
       management and one-at-a-time for free — five behaviours app.ts would
       otherwise hand-roll, and two more numbers on a z-index ladder that
       already runs 1000/1500/2000/2500/3000.

       NON-MODAL by design, which is why it is a popover and not a modal
       <dialog>: the terminal behind it must stay visibly alive, because the
       live previews inside are the whole argument for the drawer.
       ─────────────────────────────────────────────────────────────────── */
    .drawer {
      --scrim: var(--ui-backdrop-sheet);
      --drawer-dur: var(--ui-motion-fast);

      position: fixed;
      inset: var(--ui-window-chrome-height, 0px) auto 0 0;
      width: 100vw;
      height: calc(100% - var(--ui-window-chrome-height, 0px));
      max-width: none;
      max-height: none;
      margin: 0;
      padding: 0;
      /* NO display in this rule -- it belongs in :popover-open below.
         A closed popover is display: none by UA rule; an unconditional
         author display here OVERRIDES that, and then the drawer is never
         actually hidden, only pushed off-screen by translate. A box-shadow
         paints OUTSIDE its element's box, so a 24px blur at +8px on a box
         whose right edge sits at x=0 spills across x=0..32 -- a dark band
         down the left edge of a screen with no drawer on it. Putting
         display on the open state is also the only thing that makes the
         display ... allow-discrete transition below mean anything. */
      flex-direction: column;
      overflow: hidden;
      background: var(--ui-surface-nav);
      color: var(--ui-text);
      border: 0;
      border-right: 0;
      border-radius: 0;
      box-shadow: var(--ui-shadow-drawer);
      translate: -100% 0;
      transition:
        translate var(--drawer-dur) ease,
        display var(--drawer-dur) allow-discrete,
        overlay var(--drawer-dur) allow-discrete;
    }

    .drawer:is(:popover-open, .\\:popover-open) {
      display: flex;
      translate: 0 0;
    }

    @starting-style {
      .drawer:is(:popover-open, .\\:popover-open) {
        translate: -100% 0;
      }
    }

    .drawer::backdrop {
      background: var(--scrim);
    }

    .drawer-header {
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex: none;
      min-height: calc(var(--ui-nav-height) + env(safe-area-inset-top, 0px));
      padding: env(safe-area-inset-top, 0px) max(var(--ui-sidebar-content-inset), env(safe-area-inset-right, 0px)) 0 max(var(--ui-sidebar-content-inset), env(safe-area-inset-left, 0px));
      background: var(--ui-surface-nav);
      font-size: var(--ui-sidebar-wordmark-size);
      font-weight: 600;
    }
    .drawer-history { display:flex; align-items:center; gap:var(--ui-space-1); }
    @media (display-mode:browser) {
      .drawer-header { padding-left:max(var(--ui-sidebar-content-inset),env(safe-area-inset-left,0px),var(--wco-left-inset,0px)); }
    }

    @media (prefers-reduced-motion: reduce) {
      .drawer {
        --drawer-dur: 0ms;
        transition: none;
      }
    }

    /* D9. In landscape on a notched phone the drawer starts under the notch,
       which is the case a missing safe-area inset actually shows. The insets
       go on the drawer BOX, so its own scroller and its pinned
       "+ New workspace" both stay clear. */
    .drawer > chiso-sidebar {
      flex: 1;
      min-height: 0;
      width: 100%;
      min-width: 0;
      max-width: none;
      border-right: 0;
      height: auto;
      padding-block: 0;
      padding-left: 0;
      padding-left: env(safe-area-inset-left);
      box-sizing: border-box;
    }
  `;

  /** Bumped whenever the store notifies; drives Lit re-render off wire state. */
  @state()
  _version = 0;

  @state()
  _connectionStatus: 'connected' | 'disconnected' | 'reconnecting' = 'disconnected';

  @state()
  _showReconnectOverlay = false;

  @state()
  _updatePending = false;

  @state()
  _reconnectMessage = '';

  /** The socket's real phase, so the overlay can stop claiming to be busy
   *  while the client is asleep in a backoff timer. */
  @state()
  _reconnectPhase: 'retrying' | 'waiting' | 'offline' = 'retrying';

  @state()
  _reconnectNextAttemptAt = 0;

  @state()
  _reconnectDetail = '';

  /**
   * True once the server has told us the session daemon is unreachable.
   *
   * It suppresses the "Connection lost. Reconnecting..." message that
   * onDisconnect would otherwise write over the diagnosis a moment later --
   * the server sends the error frame and THEN closes the socket, so the
   * disconnect handler always runs last and would restore the very lie the
   * diagnosis exists to replace.
   */
  @state()
  _daemonUnreachable = false;

  @state()
  private _creatingWorkspace = false;

  @state()
  private _showCreateModal = false;


  /**
   * Which host the open create-workspace modal will create on, as a
   * HostRef.ID; '' is the local daemon.
   *
   * Deliberately NOT @state(): nothing renders it, so it must not be able to
   * trigger a render. It is carried on the `workspace-create` event by the
   * per-host "+ New workspace" affordances and travels to the daemon as the
   * host selector (see ChisoSocket.createWorkspace). With no remotes, no
   * surface ever sets it and every create is byte-identical to today's.
   */
  private _createModalHost = '';
  private _terminalCreateRef = '';

  @state()
  private _overlayPanel: 'settings' | null = null;
  @state() private _settingsOpenSection: SettingsSection | null = null;

  @state()
  private _layoutMode: 'wide' | 'narrow' = currentLayoutMode();

  /**
   * True while the narrow-mode workspace drawer is open.
   *
   * Mirrored from the popover's own `toggle` event rather than set by the
   * code that opens it, so light dismiss and Escape — which no handler of
   * ours ever sees — cannot leave this out of step with what is on screen.
   *
   * Two consumers: the hamburger's `aria-expanded`, and D6's preview gate.
   */
  @state()
  private _drawerOpen = false;
  private _drawerReturnFocus: HTMLElement | null = null;

  @state() private _sdkChatId: string | null = null;
  private _selectedChatHost = '';
  @state() private _onboarding:'loading'|'setup'|'done' = 'loading';
  @state() private _onboardingError = '';
  private _onboardingLoad?:AbortController;
  @state() private _onboardingChatChoice:{key:number;harness:ResolvedConfig['ai']['defaultHarness']}|null=null;
  private readonly _chatPopout = new URLSearchParams(window.location.search).get('view') === 'chat-popout' && !!chatFromHash();
  @state() private _deferChatSettings = false;
  private _lastSelectedSDKChat: ChatReferenceTarget | null = null;
  @state() private _terminalUtilityOpen = false;
  private _terminalUtilityMounted = false;
  private _closeTerminalUtility = (): void => {
    this._terminalUtilityOpen = false;
    void this.updateComplete.then(() => {
      const trigger = this._layoutMode === 'narrow'
        ? this.renderRoot.querySelector('chiso-title-bar.mobile-title-bar')?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-button[accessible-label$="file explorer"]')
        : this.renderRoot.querySelector<HTMLElement>('chiso-dock .chiso-utility-toggle');
      trigger?.focus({preventScroll:true});
    });
  };
  @state() private _terminalFilesWidth = this._loadTerminalFilesWidth();
  private _terminalFilesDragOffset = 0;

  private _terminalFilesResizeObserver?: ResizeObserver;

  private _observeTerminalFilesDivider = (divider?: Element) => {
    this._terminalFilesResizeObserver?.disconnect();
    if (!divider) return;
    void this.updateComplete.then(() => {
      const sidebar = divider.parentElement;
      if (!divider.isConnected || !sidebar?.parentElement) return;
      this._terminalFilesResizeObserver = new ResizeObserver(() => {
        const { min, max } = this._terminalFilesLimits(sidebar);
        const width = Math.min(max, Math.round(sidebar.getBoundingClientRect().width));
        divider.setAttribute('aria-valuemin', String(min));
        divider.setAttribute('aria-valuemax', String(max));
        divider.setAttribute('aria-valuenow', String(width));
        divider.setAttribute('aria-valuetext', `${width} pixels`);
      });
      this._terminalFilesResizeObserver.observe(sidebar);
      this._terminalFilesResizeObserver.observe(sidebar.parentElement);
    });
  };

  private _loadTerminalFilesWidth(): number | undefined {
    try {
      const width = Number(localStorage.getItem('chiso.terminal-files-width'));
      return Number.isFinite(width) && width > 0 ? width : undefined;
    } catch {
      return undefined;
    }
  }

  private _persistTerminalFilesWidth() {
    if (this._terminalFilesWidth === undefined) return;
    try {
      localStorage.setItem('chiso.terminal-files-width', String(this._terminalFilesWidth));
    } catch {
      // The current width still applies when storage is unavailable.
    }
  }

  private _terminalFilesLimits(sidebar: HTMLElement) {
    const max = Math.floor(sidebar.parentElement!.clientWidth * 0.6);
    const preferredMin = parseFloat(getComputedStyle(sidebar).getPropertyValue('--ui-terminal-utility-min-width'));
    return { min: Math.min(preferredMin, max), max };
  }

  private _setTerminalFilesWidth(sidebar: HTMLElement, width: number) {
    const { min, max } = this._terminalFilesLimits(sidebar);
    this._terminalFilesWidth = Math.max(min, Math.min(max, Math.round(width)));
  }

  private _startTerminalFilesResize(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return;
    const divider = event.currentTarget as HTMLElement;
    this._terminalFilesDragOffset = event.clientX - divider.getBoundingClientRect().left;
    divider.setPointerCapture(event.pointerId);
    divider.focus();
    event.preventDefault();
  }

  private _moveTerminalFilesResize(event: PointerEvent) {
    const divider = event.currentTarget as HTMLElement;
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const sidebar = divider.parentElement!;
    this._setTerminalFilesWidth(sidebar, sidebar.getBoundingClientRect().right - event.clientX + this._terminalFilesDragOffset);
  }

  private _keyTerminalFilesResize(event: KeyboardEvent) {
    const sidebar = (event.currentTarget as HTMLElement).parentElement!;
    const { min, max } = this._terminalFilesLimits(sidebar);
    const width = sidebar.getBoundingClientRect().width;
    switch (event.key) {
      case 'ArrowLeft': this._setTerminalFilesWidth(sidebar, width + 20); break;
      case 'ArrowRight': this._setTerminalFilesWidth(sidebar, width - 20); break;
      case 'Home': this._setTerminalFilesWidth(sidebar, min); break;
      case 'End': this._setTerminalFilesWidth(sidebar, max); break;
      default: return;
    }
    event.preventDefault();
    this._persistTerminalFilesWidth();
  }
  @state() private _paletteOpen = false;
  @state() private _paletteScope: PaletteScope = 'all';
  @state() private _paletteProjectPanel: SDKProject | null = null;
  private _paletteReturnFocus: HTMLElement | null = null;
  private _paletteProjectReturnFocus: HTMLElement | null = null;
  @state() private _connectionSelection = 'github';
  @state() private _newChatFolder = '';
  @state() private _newChatProject = '';
  @state() private _newChatRemoteHost = '';
  @state() private _newChatPrompt = '';
  @state() private _newChatMemoryExcluded = false;
  @state() private _jobEditorChatId = '';
  private _newChatForJob = false;
  @state() private _newChatKey = 0;

  /** The initial screen is selected once per page load. */
  private _bootSurfaceApplied = false;
  private _bootChatId: string | null = null;
  private _bootChatHost = '';

  /**
   * A composer dispatch waiting on an attach: where it is going, and what to
   * run when it gets there. null = none.
   *
   * "Start it in workspace X" is necessarily two round-trips on this wire.
   * One browser connection is attached to exactly one workspace at a time
   * (internal/server/ws.go), and create-pane is CONNECTION-scoped: the daemon
   * resolves the target as `c.attached` and ignores any workspaceId on the
   * message (internal/sessiond/server.go createPane). So a dispatch aimed
   * anywhere other than the current attachment cannot be sent yet -- it is
   * parked here until its workspace's composition lands, then spawned.
   *
   * The parked `workspaceId` is the whole safety property, and it is why this
   * is a pair rather than a bare argv. The spawn fires on POSITIVE IDENTITY:
   * the arriving composition must be for the workspace the user picked. Any
   * other composition -- a recovery attach after the target was closed, a
   * bootstrap attach after a reconnect, a switch the user made in between --
   * simply does not match, so the prompt cannot start somewhere it was never
   * aimed. Enumerating every way an attach can go wrong and clearing at each
   * one is the weaker form of this: it holds only until someone adds a path
   * nobody remembered to clear.
   *
   * Identity alone is not enough, though: it validates the FRAME, not the
   * connection. create-pane is resolved against the daemon's `c.attached` at
   * the moment it lands, so a composition can match this target while the
   * connection has already been sent on somewhere else -- queue an attach to
   * B, then one to C, and B's composition still arrives with the connection
   * bound to C. So the spawn requires BOTH: the composition is for our
   * target, and `socket.lastAttachTarget` says the connection is still headed
   * there. A newer attach intent means the user moved on, and this dispatch
   * is stale.
   *
   * `workspaceId: null` means "the workspace I am about to create"; it is
   * filled in from the workspace-created reply before that workspace's
   * composition can arrive. `clientRef` is what makes that reply
   * attributable -- the create-workspace modal, another tab, and a recovery
   * all produce workspace-created frames too, and adopting the first one to
   * arrive would aim this dispatch at a workspace it did not ask for.
   *
   * `prompt` is kept verbatim so a drop can hand the words back to the user
   * rather than making them reconstruct the sentence from an argv array.
   *
   * Deliberately NOT @state: it never reaches the template, and a re-render
   * per dispatch would be noise.
   */
  private _pendingDispatch:
    | { workspaceId: string | null; cmd: string[]; prompt: string; clientRef: string }
    | null = null;

  /**
   * A composer dispatch that could not be started, surfaced to the user with
   * the prompt they typed. null = nothing to report.
   *
   * A prompt that silently evaporates is the worst outcome this feature has:
   * the user pressed enter, home closed, and nothing ever started. chisoLog is
   * console-only and off by default in production, so it cannot be the only
   * account of a dropped dispatch.
   */
  @state()
  private _dispatchAlert: { message: string; prompt: string } | null = null;

  /**
   * Pane the home view asked for, handed to chiso-dock as an input to its
   * workspace restore. -1 = no request, which is the default and leaves the
   * dock's behaviour byte-identical to before this existed.
   */
  @state()
  private _requestedPaneId = -1;

  @state()
  private _closeConfirmation: CloseConfirmationRequiredOutcome | null = null;

  @state()
  private _confirmingCloseKey: string | null = null;

  @state()
  private _closeAlerts = new Map<string, CloseAlert>();

  private _closeRequests = new Map<string, CloseRequestState>();

  private _socket: ChisoSocket | null = null;
  private _appSocket: ChisoSocket | null = null;
  private _terminalConnectionWanted = false;
  private _pendingTerminalOpen: {run:()=>void;host:string;returnView:string|null} | null = null;
  private _terminalRelayReady = false;
  private _workspaceCreateRef = '';
  @state() private _terminalActionWaiting = false;
  @state() private _workspaceCreateError = '';
  private _terminalAttachTarget: string | null = null;
  @state() private _terminalAttached = false;

  private _terminalActionReady(host=''): boolean {
    return this._terminalRelayReady && this._connectionStatus === 'connected' && (!host || !!this._socket?.isHostConnected(host));
  }
  private _runPendingTerminalAction(): boolean {
    const pending = this._pendingTerminalOpen;
    if (!pending || !this._terminalActionReady(pending.host)) return false;
    this._pendingTerminalOpen = null;
    this._terminalActionWaiting = false;
    pending.run();
    return true;
  }
  private _withTerminalConnection(action:()=>void, host=''): void {
    const returnView = this._pendingTerminalOpen?.returnView ?? this._sdkChatId;
    this._terminalAttachTarget = null;
    this._pendingTerminalOpen = {run:action,host,returnView};
    this._terminalActionWaiting = true;
    this._selectMainSurface(null);
    this._controller?.deferAttachment();
    this._runPendingTerminalAction();
  }
  private _unsubscribe: (() => void) | null = null;
  private _unsubscribeAgents?:()=>void;
  private _unsubscribeChats: (() => void) | null = null;
  private _unsubscribeVoiceCall: (() => void) | null = null;
  @state() private _activeVoiceCall: ActiveVoiceCall | null = sdkVoiceCall.active;
  private _unsubHomeSessions: (() => void) | null = null;
  private _controller: WorkspaceController | null = null;
  private _paneFocusCoordinator: PaneFocusCoordinator | null = null;
  private _disposePaneFocusListeners: (() => void) | null = null;
  private _disposePwaWindowControls: (() => void) | null = null;

  /** Split.js instance managing the sidebar/main-pane resize boundary,
   *  owned here (not chiso-sidebar.ts) since Split.js needs both sibling DOM
   *  elements at once — see
   *  docs/designs/2026-08-01-sidebar-resize-splitjs-design.md. */
  private _split: SplitInstance | null = null;
  /** Observes .content-area so the sidebar can be kept pixel-fixed across
   *  window resizes despite Split's percentage-based rendering. */
  private _resizeObserver: ResizeObserver | null = null;
  /** The fixed pixel width the sidebar should render at; updated only in
   *  onDragEnd, otherwise held constant across container resizes. */
  private _sidebarWidthPx = restoreSidebarWidth();
  @state() private _sidebarCollapsed = restoreSidebarCollapsed();
  /** True while a Split.js drag gesture is in progress; consulted by the
   *  ResizeObserver callback (skip recompute mid-drag) and by
   *  _destroySplit() (force a synthetic mouseup before teardown). */
  private _dragging = false;

  private _onOpenSettings = (): void => {
    if (this._showReconnectOverlay) return;
    this._openSettings();
  };

  private _notificationFocusOrigin: HTMLElement | null = null;
  private _notificationFocusFrame = 0;
  private _notificationFocusEpoch = 0;
  private readonly _cancelNotificationFocus = (): void => {
    this._notificationFocusEpoch++;
    this._notificationFocusOrigin = null;
    cancelAnimationFrame(this._notificationFocusFrame);
    document.removeEventListener('pointerdown', this._cancelNotificationFocus, true);
  };

  /** Keep notification focus on navigation when its responsive host changes. */
  private _rememberNotificationFocus(): void {
    let focused: Element | null = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    if (!focused) return;
    for (const sidebar of this.renderRoot.querySelectorAll('chiso-sidebar')) {
      const bell = sidebar.shadowRoot?.querySelector<HTMLElement>('chiso-notification-bell');
      if (bell && containsComposed(bell, focused)) {
        this._notificationFocusOrigin = bell;
        document.addEventListener('pointerdown', this._cancelNotificationFocus, true);
        break;
      }
    }
  }

  private _restoreNotificationFocus(): void {
    cancelAnimationFrame(this._notificationFocusFrame);
    const epoch = ++this._notificationFocusEpoch;
    this._notificationFocusFrame = requestAnimationFrame(async () => {
      this._notificationFocusFrame = 0;
      const dock = this._sdkChatId === null ? this.renderRoot.querySelector<ChisoDock>('chiso-dock') : null;
      await dock?.whenLayoutSettled();
      if (epoch !== this._notificationFocusEpoch) return;
      document.removeEventListener('pointerdown', this._cancelNotificationFocus, true);
      const origin = this._notificationFocusOrigin;
      this._notificationFocusOrigin = null;
      if (!origin || !this.isConnected) return;
      let focused: Element | null = document.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      // Preserve a new modal/editor, but not automatic terminal reattachment focus.
      if (focused instanceof HTMLElement && focused.isConnected && !focused.classList.contains('xterm-helper-textarea') && !containsComposed(origin, focused)
        && (focused.matches('button,input,textarea,select,a[href],[tabindex="0"],[role="dialog"]') || focused.isContentEditable)) return;
      const sidebar = this._layoutMode === 'wide'
        ? this.renderRoot.querySelector('chiso-sidebar:not([hidden]):not([inert])')
        : this._drawerEl?.matches(':popover-open') ? this._drawerEl.querySelector('chiso-sidebar') : null;
      const bell = sidebar?.shadowRoot?.querySelector('chiso-notification-bell')?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-button');
      const chat = this.renderRoot.querySelector('chiso-sdk-chat')?.shadowRoot;
      const title = this.renderRoot.querySelector('chiso-title-bar.mobile-title-bar')?.shadowRoot;
      const utility = chat?.querySelector('aside.drawer[data-open] chiso-sdk-utility');
      const targets = this._layoutMode === 'wide'
        ? [bell, this.renderRoot.querySelector<HTMLElement>('.sidebar-toggle-position chiso-ui-button')]
        : [bell, chat?.querySelector<HTMLElement>('.mobile-nav'),
          title?.querySelector<HTMLElement>('.drawer-action'),
          chat?.querySelector<HTMLElement>('.work-detail-return'),
          utility?.querySelector<HTMLElement>('button[aria-label="Close utility pane"]')];
      for (const target of targets) {
        target?.focus({preventScroll:true});
        let active: Element | null = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        if (target && active && containsComposed(target, active)) break;
      }
    });
  }

  /** Handles window resize; updates _layoutMode when crossing the 768px threshold. */
  private _onViewportResize = (): void => {
    const mode = currentLayoutMode();
    if (mode !== this._layoutMode) {
      this._rememberNotificationFocus();
      this._layoutMode = mode;
    }
  };

  // ── Surface 1: the workspace drawer ───────────────────────────────────────

  private get _drawerEl(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>('.drawer');
  }

  /**
   * The hamburger lives in <chiso-title-bar>'s shadow root and the drawer lives
   * in ours, so `popovertarget` cannot bind them — it resolves ids within the
   * INVOKER's root. The button reports the intent; we call togglePopover().
   * Everything the Popover API provides is unaffected by which side calls it.
   */
  private _onDrawerToggle = (): void => {
    try {
      if (this._drawerEl && !this._drawerEl.matches(':popover-open')) {
        let focused: Element | null = document.activeElement;
        while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
        this._drawerReturnFocus = focused instanceof HTMLElement && focused !== document.body ? focused : null;
      }
      this._drawerEl?.togglePopover();
    } catch {
      /* not connected yet, or no Popover API — nothing to toggle */
    }
  };

  /** Single source of truth for `_drawerOpen`; see the field's comment. */
  private _onDrawerPopoverToggle = (e: Event): void => {
    this._drawerOpen = (e as ToggleEvent).newState === 'open';
    if (!this._drawerOpen) {
      // Native popover restoration can stop at a shadow host. Restore the
      // original control without taking focus from another active surface.
      const target = this._drawerReturnFocus;
      this._drawerReturnFocus = null;
      const focused = this.shadowRoot?.activeElement;
      const focusInDrawer = focused && this._drawerEl?.contains(focused);
      if (target?.isConnected && target.getClientRects().length && (document.activeElement === document.body || focusInDrawer)) target.focus({ preventScroll: true });
    }
  };

  /**
   * Dismiss the drawer after an action that changes what is on screen.
   *
   * Approved default: switching workspace closes it, because the point of
   * switching is to see the terminal. Going home and opening the create
   * dialog are the same case — leaving a drawer parked over the surface the
   * user just asked for would be the one thing a non-modal drawer must not
   * do.
   */
  private _closeDrawer(event?: Event): void {
    // Screen-changing actions manage their own focus. The close button and
    // native Escape/light-dismiss path return to the drawer's invoker.
    if (!event) this._drawerReturnFocus = null;
    try {
      this._drawerEl?.hidePopover();
    } catch {
      /* already closed */
    }
  }

  /** Transport loss never dismisses application context. */
  private _revealReconnectOverlay(): void {
    if (!this._updatePending) { this._showReconnectOverlay = false; return; }
    // Keep the existing intentional-update wait above browser top-layer UI.
    this._overlayPanel = null;
    this._settingsOpenSection = null;
    this._showCreateModal = false;
    this._creatingWorkspace = false;
    this._paletteOpen = false;
    this._paletteProjectPanel = null;
    this._paletteReturnFocus = null;
    this._paletteProjectReturnFocus = null;
    this._closeDrawer();
    this._showReconnectOverlay = true;
  }

  private _lastResumeAt = 0;
  private _onAppResume = ():void => {
    this._syncTerminalConnection();
    if (document.hidden) { this._lastResumeAt = 0; sdkChats.suspend(); return; }
    if (Date.now()-this._lastResumeAt < 250) return;
    this._lastResumeAt = Date.now();
    sdkChats.resume();
  };

  private _phoneWorkspaceTimer?: number;
  private _onPhoneWorkspaceChanged = ():void => {
    if (!phoneWorkspaceConnected()) this._showReconnectOverlay = false;
    this._syncTerminalConnection();
    this.requestUpdate();
    if (phoneWorkspaceConnected()) void sdkChats.refresh();
  };
  private _syncTerminalConnection(): void {
    if (!this._socket) return;
    const wanted = this._sdkChatId === null && !this._chatPopout && !document.hidden && phoneWorkspaceConnected();
    if (wanted === this._terminalConnectionWanted) return;
    this._terminalConnectionWanted = wanted;
    this._appSocket?.appRemotesSubscribe(!wanted);
    if (wanted) {
      this._socket.connect();
    } else {
      this._pendingTerminalOpen = null;
      this._terminalActionWaiting = false;
      this._terminalRelayReady = false;
      this._terminalAttachTarget = null;
      this._terminalAttached = false;
      this._closeConfirmation = null;
      this._confirmingCloseKey = null;
      this._dropPendingDispatch('the terminal was closed');
      this._terminalCreateRef = '';
      this._socket.disconnect();
      this._connectionStatus = 'disconnected';
      homeSessions.markStale();
    }
  }

  private _onUpdateStarted = (): void => {
    this._updatePending = true;
  };

  private _onUpdateFailed = (): void => {
    this._updatePending = false;
    this._showReconnectOverlay = false;
  };

  private _onNativeBrowserOpen = (): void => {
    if (!window.__chisoDesktopBrowser) return;
    const pending = window.__chisoPendingBrowserOpens || [];
    for (const tab of pending) {
      if (!tab.sessionId || tab.sessionId === this._sdkChatId) continue;
      try {
        const key = 'chiso.sdk.utility.tabs.' + tab.sessionId;
        const saved = JSON.parse(localStorage.getItem(key) || '{"tabs":[],"activeTabId":""}');
        if (!saved.tabs.some((item: {id:string}) => item.id === tab.id)) saved.tabs.push({id:tab.id,kind:'browser',url:tab.url});
        if (!tab.background) saved.activeTabId = tab.id;
        localStorage.setItem(key, JSON.stringify(saved));
      } catch { /* The pending event still belongs to its originating chat. */ }
    }
    if (window.__chisoBrowserUtilityReady) return;
    // A tool's originating chat is fixed even while another chat is visible.
    if (!pending.some(tab => !tab.background && (!tab.sessionId || tab.sessionId === this._sdkChatId))) return;
    if (!this._sdkChatId || UTILITY_TITLES.has(this._sdkChatId)) {
      const last = this._lastSelectedSDKChat;
      const chat = sdkChats.chats.find(item => last !== null && item.id === last.sessionId && (item.remoteHost || '') === last.host && !item.archived)
        || sdkChats.chats.find(item => !item.archived);
      if (!chat) return;
      this._selectMainSurface(chat.id, 'push', false, undefined, false, chat.remoteHost || '');
    }
    void this.updateComplete.then(() => this.shadowRoot?.querySelector<ChisoSDKChat>('chiso-sdk-chat')?.openBrowserUtility());
  };

  connectedCallback(): void {
    super.connectedCallback();
    if (providerOnlyUI()) {
      window.addEventListener('chiso-phone-workspace', this._onPhoneWorkspaceChanged);
      void refreshPhoneWorkspace();
      this._phoneWorkspaceTimer = window.setInterval(()=>{ if (!document.hidden) void refreshPhoneWorkspace(); }, 2000);
    }
    this._unsubscribeAgents=agentLibrary.subscribe(()=>{});
    startAppNotifications();
    if (!document.querySelector('chiso-notification-host')) document.body.append(document.createElement('chiso-notification-host'));
    window.addEventListener('chiso-notification-open', this._onNotificationOpen);
    window.addEventListener(workDetailModalChange,this._onWorkDetailModalChange);

    this.addEventListener('memory-add-folder', this._onMemoryAddFolder);
    this.addEventListener('kb-lens-chat', this._onKBLensChat as EventListener);
    window.addEventListener('chiso-update-started', this._onUpdateStarted);
    document.addEventListener('visibilitychange', this._onAppResume);
    window.addEventListener('focus', this._onAppResume);
    window.addEventListener('online', this._onAppResume);
    window.addEventListener('pageshow', this._onAppResume);
    window.addEventListener('chiso-update-failed', this._onUpdateFailed);
    window.addEventListener('chiso-browser-open', this._onNativeBrowserOpen);
    if (window.__chisoPendingBrowserOpens?.length) this._onNativeBrowserOpen();
    this._unsubscribeChats = sdkChats.subscribe(() => {
      this._reconcileBootChat();
      if (window.__chisoPendingBrowserOpens?.length) this._onNativeBrowserOpen();
      this.requestUpdate();
    });
    this._unsubscribeVoiceCall = sdkVoiceCall.subscribe(() => { this._activeVoiceCall = sdkVoiceCall.active; });

    // Return from service authorization to the Connections page. Consume only
    // chiso's own marker and preserve any unrelated URL parameters.
    const url = new URL(window.location.href);
    const connectionReturn = url.searchParams.get('connections');
    if (!this._chatPopout && connectionReturn && ['github', 'gmail', 'google-drive', 'google-calendar', 'google-docs', 'google-sheets', 'google-slides'].includes(connectionReturn)) {
      this._connectionSelection = connectionReturn;
      url.searchParams.delete('connections');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      this._selectMainSurface('connections', 'replace');
    }
    if (this._sdkChatId === null) {
      const fromHash = chatFromHash();
      if (fromHash) {
        this._selectMainSurface(fromHash, 'none', !!workLinkFromHash(fromHash), undefined, !!history.state?.chisoSettings);
        void this._openWorkFromHash(fromHash);
      }
    }
    window.addEventListener('hashchange', this._onChatHistory);
    window.addEventListener('popstate', this._onChatHistory);
    // A reload preserves history.state, including an open Settings route.
    if (history.state?.chisoSettings) {
      this._applyBootSurface();
      this._onChatHistory();
    }
    // Opt-in AI capability: resolve the flag once on load. Fetched over HTTP
    // rather than carried on the config frame, because the key that backs it
    // deliberately never enters the config pipeline.
    void fetchAIStatus().then((s) => store.setAIStatus(s));
    // Track launcher-open state on the host element for E2E assertions.
    window.addEventListener('open-launcher', this._onOpenSettings);
    // Layout-command relay: window CustomEvent from ws.ts → chiso-dock routing.
    window.addEventListener('layout-command', this._onLayoutCommand);
    // One host-level policy boundary catches composed close events from the
    // dock, sidebar, mobile picker, and the dormant workspace picker.
    this.addEventListener('pane-close', this._onPaneCloseIntent);
    this.addEventListener('workspace-close', this._onWorkspaceCloseIntent);
    // Escape dismisses the open overlay panel — see _onOverlayPanelEscape.
    window.addEventListener('keydown', this._onOverlayPanelEscape, true);
    window.addEventListener('keydown', this._onPaletteShortcut, true);
    this.addEventListener('sdk-file-terminal', this._onFileTerminalOpen as EventListener);
    this.addEventListener('palette-open', this._onPaletteOpen as EventListener);
    // Update layout mode when the viewport crosses the 768px breakpoint.
    window.addEventListener('resize', this._onViewportResize);
    this._layoutMode = currentLayoutMode();
    // Apply default theme tokens immediately so --chiso-* and --chrome-* vars exist before any frame.
    applyThemeTokens(resolvePalette(store.config.theme.palette));
    applyChromeTokens(store.config.theme.palette);
    applyAppTypography(readAppTypography());
    applyAppAppearance(store.config.theme.app, store.config.theme.mode, store.config.theme.backdrop);
    applyPWAIconLinks(store.config.theme.backdrop, store.config.theme.app);
    // Reflect which machine this instance is running on — document title
    // (PWA window title / browser tab / Alt-Tab preview) and, if the user
    // picked one in Settings, a distinguishing title-bar accent color.
    // Per-browser (localStorage), not server config — see instance-identity.ts.
    applyDocumentTitle();
    this._disposePwaWindowControls = installPwaWindowControls();
    // Install keybindings with defaults immediately — mirrors applyThemeTokens.
    disposeKeys = installKeybindings(uiActions);
    disposeHomeToggle?.();
    disposeHomeToggle = installHomeToggle(store.config.keys.toggleHome, this._onChatNew);

    // The home view is fed live from the daemon (see _socket.onSessionState
    // below). Until the first session-state frame arrives the set is unknown:
    // a missing frame must not be rendered as an authoritative empty fleet.
    this._unsubHomeSessions = homeSessions.subscribe(() => {
      this._version++;
    });
    // Install fixed app-level shortcuts (Cmd+W close, Cmd+T new pane). These
    // override the browser's native tab-close / new-tab actions so chiso
    // feels like a native app. Installed once — not re-set on config changes.
    disposeAppShortcuts?.();
    disposeAppShortcuts = this._chatPopout ? undefined : installAppShortcuts({
      // Emits the same pre-removal pane-close intent as the custom tab button.
      closePane: () => this._dock?.closeActivePanel(),
      newPane: () => this._createPaneOptimistic(),
      // Cycle tabs within the active pane's group only (not across split panes).
      nextTab: () => this._dock?.cycleTabInGroup('next'),
      prevTab: () => this._dock?.cycleTabInGroup('prev'),
    });

    // Re-render whenever wire state (composition / workspaces / config) changes.
    this._unsubscribe = store.subscribe(() => {
      this._version++;
    });

    // Create WebSocket connection
    this._socket = new ChisoSocket(store, buildWsUrl('/ws'));
    // Browser-as-multiplexer coordination seam: feed every inbound frozen
    // sessiond message to BOTH the store (wire-state truth) and the controller
    // (next-action decisions: bootstrap, MRU, recovery).
    if (!this._chatPopout) this._controller = new WorkspaceController(store, this._socket);
    this._paneFocusCoordinator = new PaneFocusCoordinator(this._socket);
    // Non-authoritative clients: apply the daemon's canonical size directly,
    // without re-fitting to this client's own container (letterbox/scroll —
    // see terminal-registry.ts's applyServerResize).
    this._socket.onPaneResized = (paneId, cols, rows) => {
      terminalRegistry.applyServerResize(paneId, cols, rows);
    };
    this._applyBootSurface();
    void this._loadOnboarding();
    // Home view session state. Opt in once per connection; the daemon does no
    // work at all until we ask.
    //
    // ⚠ `sessions` is omitempty on the wire, so the N-to-zero transition
    // arrives as a bare {"type":"session-state"} with no field. The arrival of
    // the frame is the signal; a missing field means the empty set. Coalescing
    // those two cases here is what stops the needs-input badge sticking at its
    // last non-zero value.
    this._socket.onSessionState = (msg) => {
      const snapshot = msg as {
        sessions?: SessionState[];
        sessionStateStatus?: unknown;
        sessionStateRevision?: unknown;
      };
      const rows = snapshot.sessions ?? [];
      const status = snapshot.sessionStateStatus === 'partial' || snapshot.sessionStateStatus === 'unavailable'
        ? snapshot.sessionStateStatus
        : 'ready';
      const revision = typeof snapshot.sessionStateRevision === 'number'
        ? snapshot.sessionStateRevision
        : undefined;
      homeSessions.set(rows, 'live', status, revision);
    };
    this._socket.onSessionStateSubscribeResult = (msg) => {
      if ((msg as { ok?: unknown }).ok === false) homeSessions.markUnavailable();
    };
    this._socket.sessionStateSubscribe(true);
    // Per-host connection state. No subscription to send: the server pushes a
    // frame per registry member right after attach and one per transition
    // after that. A browser with no remotes receives NONE, which is exactly
    // why remotesStore.any stays false and every surface renders as it does
    // today.
    this._socket.onHostState = (m) => {
      remotesStore.applyHostState(m);
      if (m.state === 'unreachable' && this._pendingTerminalOpen?.host === m.host) {
        this._pendingTerminalOpen = null;
        this._terminalActionWaiting = false;
        this._workspaceCreateError = 'The selected machine is unavailable. Reconnect it, then try again.';
      }
      if (m.state === 'connected' && this._runPendingTerminalAction()) return;
      const target = this._socket?.lastAttachTarget;
      if (m.state === 'connected' && target && parseHostRef(target).host === m.host &&
          (!this._terminalAttached || store.attached !== target)) this._controller?.bootstrap(target);
    };
    // visibilitychange + window 'focus': this browser tab/window regaining
    // OS focus re-claims every currently-visible pane. Mirrors the existing
    // window.addEventListener('resize', ...) registration/cleanup pattern
    // just below.
    this._disposePaneFocusListeners = this._paneFocusCoordinator.installWindowListeners();
    this._socket.onSessiondMessage = (msg) => {
      if (msg.type === SessiondType.WorkspaceCreated && this._terminalCreateRef && msg.clientRef === this._terminalCreateRef && msg.workspaceId) {
        this._terminalCreateRef = '';
      }
      // For pane-added events carrying an explicit placement token (e.g. from
      // an MCP create_pane call), pre-wire the dock's placement intent BEFORE
      // applySessiond() triggers the Lit reactive update that runs the
      // reconciler. The dock reads _nextPlacement inside updated(), which runs
      // synchronously during the next microtask render — setting it here (still
      // synchronous) is safe because microtasks haven't run yet.
      if (msg.type === SessiondType.PaneAdded && msg.placement) {
        this._dock?.preparePlacementForPaneAdded(msg.placement, msg.referencePaneId);
      }
      const appliesToAttachedWorkspace =
        msg.type !== SessiondType.PaneClosed ||
        (typeof msg.workspaceId === 'string' && msg.workspaceId === store.attached);
      if (appliesToAttachedWorkspace) store.applySessiond(msg);
      if (msg.type === SessiondType.Composition) {
        this._terminalAttached = msg.workspaceId === this._socket?.lastAttachTarget;
        if (this._terminalAttached) {
          this._terminalAttachTarget = null;
          this._daemonUnreachable = false;
          this._reconnectDetail = '';
          this._reconnectMessage = '';
        }
      }
      if (msg.type === SessiondType.WorkspaceList) {
        this._terminalRelayReady = true;
        this._runPendingTerminalAction();
      }
      if (msg.type === SessiondType.Error && this._creatingWorkspace && msg.clientRef === this._workspaceCreateRef) {
        this._creatingWorkspace = false;
        this._workspaceCreateRef = '';
        this._workspaceCreateError = 'Workspace creation could not be confirmed. Check existing workspaces before retrying.';
      }
      this._reconcileCloseAuthority(msg);
      this._controller?.onMessage(msg);
      // Replay setup: must run synchronously here, BEFORE binary replay frames
      // are processed. Lit's willUpdate/_syncTerminals fires on the next render
      // cycle, which is AFTER the replay frames arrive as macrotasks.
      //
      // Flow per attach:
      //   1. ensure() → creates/reuses entry
      //   2. setExpectedReplayBytes(pane.totalSeq) → how many bytes to wait for
      //   3. replay frames arrive → write() accumulates into pendingData
      //   4. _settleAndDrain waits until replayBytes >= expected, then drains
      if (msg.type === SessiondType.Composition) {
        chisoLog('app composition', `workspaceId=${msg.workspaceId}`, {
          panes: (msg.panes ?? []).map(p => ({ paneId: p.paneId, totalSeq: p.totalSeq ?? 0 })),
          hasLayout: !!msg.layout,
          storeActivePaneId: store.activePaneId,
        });
        terminalRegistry.setWorkspace(msg.workspaceId ?? '');
        for (const pane of (msg.panes ?? [])) {
          const paneId = pane.paneId;
          if (paneId < 0) continue;
          // On reconnect an entry already exists with ready=true from the prior
          // session. Reset it before replay frames arrive so the barrier gate
          // works correctly (RC-6).
          if (terminalRegistry.isOpened(paneId)) {
            terminalRegistry.resetForReattach(paneId);
          }
          terminalRegistry.ensure(paneId, {
            onInput: (data) => this._socket?.sendPaneInput(paneId, data),
            onResize: (cols, rows) => this._controller?.reportResize(paneId, cols, rows),
            onSettled: () => this._paneFocusCoordinator?.claimPane(paneId),
          });
          terminalRegistry.setExpectedReplayBytes(paneId, pane.totalSeq ?? 0);
        }
      }
      // "The workspace I am about to create" becomes a real id here. The reply
      // to our own create-workspace is the only place that id exists before its
      // composition arrives, so the parked dispatch adopts it now -- otherwise
      // the identity check below could never match for the new-workspace route.
      //
      // Correlated by clientRef, not by arrival order: the create-workspace
      // modal, a second tab, and a recovery all produce workspace-created
      // frames on this same connection, and adopting whichever landed first
      // would aim the dispatch at a workspace the user never asked for.
      if (
        msg.type === SessiondType.WorkspaceCreated &&
        this._pendingDispatch &&
        this._pendingDispatch.workspaceId === null &&
        msg.clientRef === this._pendingDispatch.clientRef &&
        typeof msg.workspaceId === 'string'
      ) {
        this._pendingDispatch.workspaceId = msg.workspaceId;
      }
      // The composition IS the "you are now in that workspace" signal, so it is
      // where a parked composer dispatch (_pendingDispatch) finally spawns --
      // but only when the composition is for the workspace it was aimed at.
      //
      // It also STANDS IN for the one-terminal-per-workspace auto-spawn below,
      // rather than running alongside it: a freshly created workspace has zero
      // panes, so both would fire and the user would get a bare $SHELL next to
      // the harness they actually asked for -- two panes, the wanted one buried.
      //
      // One-terminal-per-workspace: when a composition is applied and the folded
      // store has zero panes, auto-spawn exactly one. Guarding on the FOLDED
      // getter means an already-overlaid optimistic pane suppresses a double-spawn.
      if (msg.type === SessiondType.Composition) {
        const pending = this._pendingDispatch;
        const isOurTarget = !!pending && pending.workspaceId === msg.workspaceId;
        // ...and the connection must still be headed there. A newer attach
        // (the user picked another workspace, or a recovery fired) means this
        // composition is a frame we are already leaving behind, and a
        // create-pane sent now would resolve against the NEWER attachment.
        const stillHeadedThere =
          this._socket?.lastAttachTarget === msg.workspaceId;
        if (isOurTarget && stillHeadedThere) {
          this._pendingDispatch = null;
          this._spawnPane(pending.cmd);
          // `pending` is necessarily non-null wherever isOurTarget is true --
          // it is the first term of that expression. The redundant-looking
          // test is TypeScript narrowing the reference, not a reachable case.
        } else if (isOurTarget && pending) {
          // Our target, but the connection has moved on. Do not chase it --
          // the user chose to be elsewhere. Hand the prompt back instead.
          this._dropPendingDispatch('the workspace was left before it started');
          if (store.panes.length === 0) this._createPaneOptimistic();
        } else if (store.panes.length === 0) {
          this._createPaneOptimistic();
        }
      }
      // The identity check above already prevents a parked dispatch from
      // spawning anywhere but its own target. These two drop it once that
      // target is known to be unreachable, so it cannot sit indefinitely
      // waiting for a composition that is never coming: the attach was
      // refused, or the workspace was closed out from under it.
      //
      // BOTH arms are correlated by workspace id. The relay's sendError
      // (internal/server/ws.go) populates WorkspaceID from the failing
      // request, and from DaemonError.WorkspaceID when it carries one -- the
      // same field WorkspaceController already recovers on. An uncorrelated
      // drop would let any unrelated failure take the dispatch down with it:
      // a debounced save-layout is timer-driven and fires with the PREVIOUS
      // workspace during a switch, so it can fail with unknown-workspace
      // inside the dispatch's own attach round-trip, with no user action
      // involved at all.
      if (
        this._pendingDispatch !== null &&
        this._pendingDispatch.workspaceId === msg.workspaceId &&
        ((msg.type === SessiondType.Error &&
          msg.code === SessiondErrorCode.UnknownWorkspace) ||
          msg.type === SessiondType.WorkspaceClosed)
      ) {
        this._dropPendingDispatch(
          msg.type === SessiondType.WorkspaceClosed
            ? 'the workspace was closed'
            : 'the workspace could not be reached',
        );
      }
      // The one state where correlation is impossible: still waiting on a
      // workspace to be created, so there is no id yet to match an error
      // against -- a rejected create-workspace cannot name the workspace it
      // failed to make, and the relay's sendError does not echo clientRef the
      // way workspace-created does. `null === undefined` is false, so the
      // correlated arm above can never fire for it.
      //
      // So this arm is deliberately broad, and the trade is deliberate too.
      // Being too eager costs a false drop: an unrelated error inside the same
      // round-trip ends a dispatch that would have worked, and the user is
      // told, with their prompt handed back. Being too narrow costs a dispatch
      // that waits forever for a composition that is never coming, silently.
      // A recoverable wrong answer beats an unrecoverable silent one.
      //
      // It cannot over-drop beyond that window: once the id has been adopted
      // from workspace-created, the dispatch has left the null state and this
      // arm stops applying to it.
      if (
        this._pendingDispatch !== null &&
        this._pendingDispatch.workspaceId === null &&
        msg.type === SessiondType.Error
      ) {
        this._dropPendingDispatch('the workspace could not be created');
      }
      // Server confirmed the workspace — clear loading state and close modal.
      if (msg.type === SessiondType.WorkspaceCreated && this._creatingWorkspace && msg.clientRef === this._workspaceCreateRef) {
        this._creatingWorkspace = false;
        this._workspaceCreateRef = '';
        this._workspaceCreateError = '';
        this._showCreateModal = false;
        this._createModalHost = '';
      }
    };
    // The split shortcut creates a connection-scoped pane (create-pane);
    // now optimistic so the provisional pane overlays instantly.
    uiActions.split = () => this._createPaneOptimistic();
    this._socket.onPaneOutput((paneId: number, data: Uint8Array) => {
      this._routePaneOutput(paneId, data);
    });
    this._socket.onControlMessage((msg: Record<string, unknown>) => {
      if (msg.type === SessiondType.Error && msg.code !== 'daemon-unreachable') void reportAppError('Terminal request failed', String(msg.message || msg.error || msg.code || 'The terminal request could not complete.'));

      // App events are delivered separately, independent of sessiond.
      if (msg.type === SessiondType.Error || 'detached' in msg) this._handleControlMessage(msg);
    });
    this._appSocket = new ChisoSocket(store, buildWsUrl('/ws?app=1'));
    this._appSocket.onControlMessage(msg => this._handleControlMessage(msg));
    this._appSocket.onHostState = msg => {
      if (!this._terminalConnectionWanted) remotesStore.applyHostState(msg);
      else void sdkChats.refresh();
    };
    this._appSocket.onReconnect = () => {
      this._appSocket?.appRemotesSubscribe(!this._terminalConnectionWanted);
      window.dispatchEvent(new Event('chiso-goal-reconnected'));
      window.dispatchEvent(new Event('chiso-app-reconnected'));
      sdkChats.resume();
    };
    this._appSocket.connect();
    // The overlay's honest state comes from the socket itself, not from a
    // fixed string set once at disconnect: only the socket knows whether an
    // attempt is in flight or a timer is pending, and when it is due.
    this._socket.onConnectionState = (state: ReconnectState) => {
      this._connectionStatus = state.phase === 'connected' ? 'connected'
        : state.phase === 'retrying' ? 'reconnecting' : 'disconnected';
      if (state.phase === 'connected') {
        window.dispatchEvent(new Event('chiso-goal-reconnected'));
        return;
      }
      if (state.phase === 'offline') {this._pendingTerminalOpen=null;this._terminalActionWaiting=false;}
      this._reconnectPhase = state.phase;
      this._reconnectNextAttemptAt = state.phase === 'waiting' ? state.nextAttemptAt : 0;
    };
    this._socket.onDisconnect = () => {
      if (this._creatingWorkspace) this._workspaceCreateError = 'Workspace creation could not be confirmed. Check existing workspaces before retrying.';
      else if (this._showCreateModal && this._pendingTerminalOpen) this._workspaceCreateError = 'The terminal connection is unavailable. Try again when it reconnects.';
      this._workspaceCreateRef = '';
      this._terminalRelayReady = false;
      this._terminalAttached = false;
      this._pendingTerminalOpen = null;
      this._terminalActionWaiting = false;
      this._terminalCreateRef = '';
      this._creatingWorkspace = false;
      // Session-state subscription is scoped to this daemon connection. Retain
      // any prior rows as a visible fallback, but mark even an empty prior set
      // stale until the reconnect delivers a fresh whole-state snapshot.
      homeSessions.markStale();
      this._revealReconnectOverlay();
      // Deliberately NOT a message: the overlay derives its headline from the
      // live phase. A message here is an override, reserved for the server
      // telling us something we cannot work out ourselves (see `detached`).
      //
      // Except when a daemon-unreachable diagnosis is already on screen. The
      // socket closing is a CONSEQUENCE of that failure, not new information,
      // and clearing the message here would drop the user back in front of a
      // countdown promising a reconnection which cannot happen.
      if (!this._daemonUnreachable) {
        this._reconnectMessage = '';
      }
      // The attach this dispatch was waiting on is gone. Reconnect replays its
      // own bootstrap attach; letting the argv survive would spawn the prompt
      // into whatever that lands on, minutes later and unasked.
      this._dropPendingDispatch('the connection was lost');
      // The coordinator retains drafts/history but drops connection-scoped
      // selection authority and any unconfirmed receipt claim.
      const interruptedTargets = new Map<string, CloseTarget>();
      for (const [key, request] of this._closeRequests) {
        interruptedTargets.set(key, request.target);
      }
      if (this._closeConfirmation) {
        const target = closeOutcomeTarget(this._closeConfirmation);
        interruptedTargets.set(closeTargetKey(target), target);
      }
      this._closeRequests.clear();
      this._closeConfirmation = null;
      this._confirmingCloseKey = null;
      for (const target of interruptedTargets.values()) {
        this._setCloseAlert(
          target,
          'The close outcome could not be confirmed because the connection was lost.',
        );
      }
    };
    this._socket.onReconnect = () => {
      this._connectionStatus = 'connected';
      this._terminalRelayReady = false;
      this._terminalAttached = false;
      // A socket may briefly reconnect to the old server during a service
      // restart. Keep the update wait visible until the version poll reloads.
      if (!this._updatePending) this._showReconnectOverlay = false;
      // A new composition, rather than a WebSocket handshake, clears any
      // daemon diagnosis. A half-up relay must keep that diagnosis actionable.
      chisoLogReset();
      chisoLog('terminal reconnect', 'WS connected, bootstrapping');
      // On (re)connect: attach the last/known workspace, or list + attach the
      // first. This is where the initial composition sync is requested.
      if (this._pendingTerminalOpen) this._controller?.deferAttachment();
      else this._controller?.bootstrap(this._terminalAttachTarget ?? undefined);
      // The preview opt-in is per daemon connection, so a reconnect (or a
      // daemon restart underneath us) silently loses it and tiles would just
      // stop arriving. Re-send it here, alongside the composition re-sync.
      // Re-negotiate first; this never replays a pending turn. The coordinator
      // explicitly chooses v2 selection or the unscoped legacy fallback.
    };
    this._syncTerminalConnection();

    // Reconnect-while-already-wide: if <chiso-app> disconnects and reconnects
    // while _layoutMode was already 'wide' throughout, no _layoutMode change
    // fires to trigger the updated() init path below, but
    // disconnectedCallback() has already nulled _split. Re-init here covers
    // that gap.
    if (this._layoutMode === 'wide' && !this._split) {
      this._initSplit();
    }
  }

  disconnectedCallback(): void {
    this._onboardingLoad?.abort();
    this._workViewIntent?.abort();
    this._closeNotificationPanel();
    this._unsubscribeAgents?.();
    this.removeEventListener('memory-add-folder', this._onMemoryAddFolder);
    this.removeEventListener('kb-lens-chat', this._onKBLensChat as EventListener);
    window.removeEventListener('chiso-phone-workspace', this._onPhoneWorkspaceChanged);
    window.clearInterval(this._phoneWorkspaceTimer);
    super.disconnectedCallback();
    window.removeEventListener('chiso-update-started', this._onUpdateStarted);
    document.removeEventListener('visibilitychange', this._onAppResume);
    window.removeEventListener('focus', this._onAppResume);
    window.removeEventListener('online', this._onAppResume);
    window.removeEventListener('pageshow', this._onAppResume);
    window.removeEventListener('chiso-update-failed', this._onUpdateFailed);
    window.removeEventListener('chiso-browser-open', this._onNativeBrowserOpen);
    this._unsubscribeChats?.();
    this._unsubscribeChats = null;
    this._unsubscribeVoiceCall?.();
    this._unsubscribeVoiceCall = null;
    window.removeEventListener('open-launcher', this._onOpenSettings);
    window.removeEventListener('layout-command', this._onLayoutCommand);
    window.removeEventListener('resize', this._onViewportResize);
    this._cancelNotificationFocus();
    window.removeEventListener('hashchange', this._onChatHistory);
    window.removeEventListener('popstate', this._onChatHistory);
    this.removeEventListener('pane-close', this._onPaneCloseIntent);
    this.removeEventListener('workspace-close', this._onWorkspaceCloseIntent);
    window.removeEventListener('keydown', this._onOverlayPanelEscape, true);
    window.removeEventListener('keydown', this._onPaletteShortcut, true);
    window.removeEventListener('chiso-notification-open', this._onNotificationOpen);
    window.removeEventListener(workDetailModalChange,this._onWorkDetailModalChange);
    for(const dialog of this._workDetailDialogs)nativeLayerBlocker(dialog,false);
    this._workDetailDialogs.clear();this._workDetailDialog=null;
    this.removeEventListener('sdk-file-terminal', this._onFileTerminalOpen as EventListener);
    this.removeEventListener('palette-open', this._onPaletteOpen as EventListener);
    this._disposePaneFocusListeners?.();
    this._disposePwaWindowControls?.();
    this._disposePwaWindowControls = null;
    this._disposePaneFocusListeners = null;
    this._paneFocusCoordinator = null;
    disposeAppShortcuts?.();
    disposeAppShortcuts = undefined;
    disposeKeys?.();
    disposeKeys = undefined;
    disposeHomeToggle?.();
    disposeHomeToggle = undefined;
    this._unsubHomeSessions?.();
    this._unsubHomeSessions = null;
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
    this._appSocket?.disconnect();
    this._appSocket = null;
    this._terminalConnectionWanted = false;
    if (this._socket) {
      // An intentional close also creates a new relay Client on re-insertion.
      // Reset its per-connection Fleet revision fence before the old socket is
      // made inert, just as onDisconnect does for an outage.
      homeSessions.markStale();
      this._socket.disconnect();
      this._socket = null;
    }
    this._closeRequests.clear();
    this._closeConfirmation = null;
    this._confirmingCloseKey = null;
    this._closeAlerts = new Map();
    this._destroySplit();
  }

  /**
   * Before each render, synchronise the terminal registry with the current
   * composition. This ensure()s a persistent Terminal for EVERY pane in the
   * attached workspace so background (tabbed-away) panes stay fed and keep
   * their scrollback. Panes no longer in the composition are prune()'d.
   */
  override willUpdate(changedProperties: Map<PropertyKey, unknown>): void {
    super.willUpdate(changedProperties);
    if (changedProperties.has('_sdkChatId')) {
      this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat')?.prepareForDetach();
    }
    if (this._terminalUtilityOpen) this._terminalUtilityMounted = true;
    this._syncTerminals();
    // Release Split's widths, gutter and drag listeners before hiding the
    // desktop column. Retain its subtree across breakpoints so returning from
    // the phone drawer preserves the desktop scroll position and disclosure.
    if (changedProperties.has('_layoutMode') && this._layoutMode === 'narrow' && this._split) {
      this._destroySplit();
    }
  }

  override updated(changed: Map<PropertyKey, unknown>): void {
    super.updated(changed);
    if (changed.has('_layoutMode') && this._notificationFocusOrigin) this._restoreNotificationFocus();
    this._mountWorkDetailBubbles();
    this._syncTerminalConnection();
    if (changed.has('_paletteProjectPanel') && this._paletteProjectPanel) {
      const panel = this.renderRoot.querySelector<HTMLDialogElement>('.palette-project-panel');
      if (panel && !panel.open) panel.showModal();
    }
    // Narrow→wide: init Split.js AFTER Lit has placed the sidebar/main-pane
    // elements back in the DOM (updated fires post-render) — see
    // docs/designs/2026-08-01-sidebar-resize-splitjs-design.md Architecture.
    if (this._layoutMode === 'wide' && !this._split) {
      this._initSplit();
    }
    // An overlay panel opening dismisses the drawer.
    //
    // The drawer is a popover, so it lives in the browser's TOP LAYER, which
    // is above EVERY z-index unconditionally — even the reconnect overlay
    // included. On a phone the drawer can open an overlay such as Settings,
    // which would otherwise be painted UNDERNEATH the drawer. No number
    // fixes that; the drawer has to leave.
    //
    // Keyed on the STATE rather than the Settings action that opens the panel,
    // because the three sibling
    // dismissals below — _onOpenCreateModal, _onChatNew,
    // _onWorkspaceSelected — are exactly the pattern this bug escaped from:
    // a per-call-site `_closeDrawer()` that a fourth surface forgot. Nothing
    // can show a panel without setting this field, so every door, including
    // ones added later, is covered by construction.
    //
    // ONE-WAY on purpose: closing the panel does not bring the drawer back.
    // The user's attention has moved on, and a drawer springing back over
    // the surface they just returned to is worse than the bug being fixed.
    if (changed.has('_overlayPanel') && this._overlayPanel) {
      this._closeDrawer();
    }
  }

  private _syncTerminals(): void {
    // Establish the workspace context so composite registry keys are correct.
    // This must be called before ensure() so pane terminals land in the right
    // workspace slot and don't collide with same-id panes in other workspaces.
    terminalRegistry.setWorkspace(store.attached ?? '');
    const liveIds = new Set<number>();
    for (const pane of store.panes) {
      const paneId = pane.paneId;
      // Skip provisional overlay panes: _nextTempPaneId starts at -1 and
      // decrements, so any negative id is a transient optimistic placeholder.
      // Mounting a terminal on a provisional pane produces a phantom cursor
      // that flickers once the real positive-id pane settles.
      if (paneId < 0) continue;
      terminalRegistry.ensure(paneId, {
        onInput: (data) => this._socket?.sendPaneInput(paneId, data),
        // Active-view-wins: only rendered/visible panes own a live
        // ResizeObserver, so tabbed-away panes never report a resize.
        onResize: (cols, rows) => this._controller?.reportResize(paneId, cols, rows),
        onSettled: () => this._paneFocusCoordinator?.claimPane(paneId),
      });
      liveIds.add(paneId);
    }
    terminalRegistry.prune(liveIds);
  }

  private _initSplit(): void {
    // `.content-area > chiso-sidebar`, never a bare `chiso-sidebar`: since the
    // drawer landed there are two of them in this shadow root, and the one
    // inside `.drawer` is a popover with no gutter and no sibling pane.
    // Handing Split that element would write inline percentage widths onto
    // the drawer's sidebar and attach a drag gutter into a surface that has
    // nothing to resize. The child combinator makes that structurally
    // impossible rather than merely unlikely.
    const sidebarEl = this.renderRoot.querySelector<HTMLElement>('.content-area > chiso-sidebar');
    const mainPaneEl = this.renderRoot.querySelector<HTMLElement>('.main-pane');
    const contentAreaEl = this.renderRoot.querySelector<HTMLElement>('.content-area');
    if (!sidebarEl || !mainPaneEl || !contentAreaEl || this._split) return;

    contentAreaEl.style.setProperty('--navigation-motion-width', `${this._sidebarWidthPx}px`);
    const pct = widthPxToSplitPercent(this._sidebarWidthPx, contentAreaEl.clientWidth, SIDEBAR_GUTTER_SIZE);

    this._split = Split([sidebarEl, mainPaneEl], {
      // Percentage sizes, Split's own default calc() renderer — no custom
      // elementStyle (see design doc's Architecture section for why the
      // prior custom pixel-based renderer was removed).
      sizes: [pct, 100 - pct],
      minSize: [SIDEBAR_MIN_WIDTH, 0],       // main-pane keeps today's "no enforced minimum"
      maxSize: [SIDEBAR_MAX_WIDTH, Infinity],
      // Split defaults to a 30px snap zone around min/max. The removed
      // hand-rolled handler clamped only at the exact boundaries, so disable
      // snapping to retain smooth, pointer-tracking behavior until then.
      snapOffset: 0,
      gutterSize: SIDEBAR_GUTTER_SIZE,        // one-pixel layout seam; the shared control supplies the hit target
      gutter: () => {
        const g = document.createElement('chiso-ui-pane-divider');
        g.setAttribute('aria-label', 'Resize sidebar');
        g.setAttribute('role', 'separator');
        g.setAttribute('aria-orientation', 'vertical');
        return g;
      },
      onDragStart: () => {
        this._dragging = true;
      },
      onDragEnd: () => {
        this._dragging = false;
        // Split's default percentage renderer may land 1/64px below an
        // integer pixel during a drag. Preserve the legacy integer-pixel
        // persistence contract, then apply the compensated percentage once
        // more so the rendered value matches the persisted integer exactly.
        this._sidebarWidthPx = Math.round(sidebarEl.getBoundingClientRect().width);
        const settledPct = widthPxToSplitPercent(
          this._sidebarWidthPx,
          contentAreaEl.clientWidth,
          SIDEBAR_GUTTER_SIZE,
        );
        this._split?.setSizes([settledPct, 100 - settledPct]);
        contentAreaEl.style.setProperty('--navigation-motion-width', `${this._sidebarWidthPx}px`);
        persistSidebarWidth(this._sidebarWidthPx);
      },
    });

    // Keep the sidebar's literal pixel width fixed across container resizes
    // — Split's percentage sizing is otherwise proportionally responsive to
    // .content-area's width, which today's implementation is not. Matches
    // today's exact fixed-until-next-drag behavior. Skipped mid-drag so it
    // doesn't fight the user's in-progress gesture.
    this._resizeObserver = new ResizeObserver(() => {
      if (!this._split || this._dragging) return;
      const newPct = widthPxToSplitPercent(this._sidebarWidthPx, contentAreaEl.clientWidth, SIDEBAR_GUTTER_SIZE);
      this._split.setSizes([newPct, 100 - newPct]);
    });
    this._resizeObserver.observe(contentAreaEl);
  }

  private _destroySplit(): void {
    if (this._dragging) {
      // Split.destroy() is not a drag-cancellation API — it does not remove
      // the global mousemove/mouseup/touchmove/touchend listeners
      // startDragging attached to `window`, nor reset the
      // user-select/pointer-events inline styles or document.body.style.cursor
      // it set (those are separate from the width styles destroy() does
      // reset). Force Split's own stopDragging cleanup to run first by
      // dispatching a synthetic mouseup.
      window.dispatchEvent(new MouseEvent('mouseup'));
    }
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    this._split?.destroy();
    this._split = null;
  }

  private _renderSettings(pageMode = false) {
    return html`<chiso-settings-surface
      .config=${store.config}
      .openSection=${this._settingsOpenSection}
      .pageMode=${pageMode}
      serverAddr=${window.location.host}
      @close=${this._closeOverlayPanel}
      @section-change=${this._onSettingsSection}
      @launcher-action=${this._onLauncherAction}
      @config-change=${this._onConfigChange}
      @terminal-open=${this._onSettingsTerminalOpen}
      @agent-command=${this._onSettingsAgentCommand}
      @chat-open=${(event: Event) => this._leaveSettings(() => this._onChatOpen(event))}
    ></chiso-settings-surface>`;
  }

  private _globalWorkBubbles?:ChisoWorkBubbles;
  private _workViewIntent?:AbortController;
  @state() private _notificationPanelDialog:HTMLElement|null=null;
  @state() private _workDetailDialog:HTMLDialogElement|null=null;
  private _workDetailDialogs=new Set<HTMLDialogElement>();
  private readonly _onWorkDetailModalChange=(event:Event)=>{
    const {owner,dialog,previous,navigation}=(event as CustomEvent<{owner:HTMLElement;dialog?:HTMLDialogElement|null;previous?:HTMLDialogElement;navigation?:boolean}>).detail;
    if(!(owner instanceof HTMLElement))return;
    const owned=containsComposed(this,owner) || !!this._notificationPanelDialog && containsComposed(this._notificationPanelDialog,owner);
    const known=!!previous && this._workDetailDialogs.has(previous);
    if(!owned && !known)return;
    if(navigation){this._workViewIntent?.abort();this._workNavigation?.abort();return;}
    let changed=false;
    if(previous && this._workDetailDialogs.delete(previous)){nativeLayerBlocker(previous,false);changed=true;}
    if(owned && dialog?.isConnected && dialog.open){this._workDetailDialogs.add(dialog);nativeLayerBlocker(dialog,true);changed=true;}
    if(!changed)return;
    this._workDetailDialog=[...this._workDetailDialogs].reverse().find(item=>item.isConnected && item.open)||null;
    this._mountWorkDetailBubbles();
  };
  // A new view intent also invalidates older Work-detail reads.
  private _beginWorkViewIntent():AbortController {
    this._workViewIntent?.abort();this._workNavigation?.abort();
    return this._workViewIntent=new AbortController();
  }
  private _workViewIntentCurrent(navigation:AbortController):boolean {
    return this.isConnected && !navigation.signal.aborted && this._workViewIntent===navigation;
  }
  private _workBubbleContext() {
    const detail=this._workDetailDialog?.isConnected && this._workDetailDialog.open ? this._workDetailDialog : null;
    const context=this._overlayPanel ? 'settings' : this._paletteProjectPanel ? 'project' : this._notificationPanelDialog ? 'notification' : null;
    const ordinary=context==='settings' ? this.renderRoot.querySelector('.settings-dialog') : context==='project' ? this.renderRoot.querySelector('.palette-project-panel') : this._notificationPanelDialog;
    if(detail && (!context || !!ordinary && containsComposed(ordinary,detail)))return 'detail';
    return context||'root';
  }
  // Restore externally mounted layers after an ordinary view above them closes.
  private _mountWorkDetailBubbles():void {
    const context=this._workBubbleContext();
    const target=context==='detail' && this._workDetailDialog ? this._workDetailDialog.querySelector('[data-app-work-layer]')||this._workDetailDialog : context==='notification' ? this._notificationPanelDialog : null;
    if(!target)return;
    const bubbles=this._renderWorkBubbles(context);
    if(bubbles instanceof Node && bubbles.parentNode!==target) {
      target.append(bubbles);
      if(document.activeElement===document.body) {
        const focus=context==='detail' ? this._workDetailDialog?.querySelector<HTMLElement>('.work-detail-return') : this._notificationPanelDialog?.querySelector<HTMLElement>('chiso-ui-button');
        focus?.focus({preventScroll:true});
      }
    }
  }
  private readonly _workBubblePanelBottom=():number|undefined=>{
    const composer=this.renderRoot.querySelector('chiso-sdk-chat,chiso-new-chat')?.shadowRoot?.querySelector<HTMLElement>('.composer');
    if(!composer?.getClientRects().length)return;
    const rect=composer.getBoundingClientRect();
    return rect.width>0 && rect.height>0 ? rect.top : undefined;
  };
  private _renderWorkBubbles(location:'root'|'settings'|'project'|'notification'|'detail'='root') {
    const context=this._workBubbleContext();
    if(!this._globalWorkBubbles) {
      this._globalWorkBubbles=document.createElement('chiso-work-bubbles') as ChisoWorkBubbles;
      this._globalWorkBubbles.addEventListener('bubble-focus-return',()=>{
        const context=this._workBubbleContext();
        if(context==='detail') {
          this._workDetailDialog?.querySelector<HTMLElement>('.work-detail-return')?.focus({preventScroll:true});
        }else if(context==='notification') {
          this._notificationPanelDialog?.querySelector<HTMLElement>('chiso-ui-button')?.focus({preventScroll:true});
        }else if(context==='project') {
          this.renderRoot.querySelector<HTMLElement>('.palette-project-panel chiso-sdk-utility chiso-ui-button')?.focus({preventScroll:true});
        }else if(context==='settings') {
          this.renderRoot.querySelector('chiso-settings-surface')?.shadowRoot?.querySelector<HTMLElement>('[accessible-label="Close settings"]')?.focus({preventScroll:true});
        }else {
          const chat=this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat');
          if(chat)chat.focusComposer();
          else {const content=this.renderRoot.querySelector<HTMLElement>('.content-area');if(content){content.tabIndex=-1;content.focus({preventScroll:true});}}
        }
      });
      this._globalWorkBubbles.addEventListener('bubble-work-open',event=>void this._onBubbleWorkOpen(event as CustomEvent<{id:string;host:string;ownerOnly:boolean;ownerSessionId?:string;projectId:string}>));
    }
    this._globalWorkBubbles.hostIds=['',...sdkChats.remoteHosts.filter(host=>host.state==='connected').map(host=>host.id)];
    this._globalWorkBubbles.panelBottom=context==='root' ? this._workBubblePanelBottom : undefined;
    if(location!==context)return '';
    return this._globalWorkBubbles;
  }

  private _onBubbleWorkOpen = (event:CustomEvent<{id:string;host:string;ownerOnly:boolean;ownerSessionId?:string;projectId:string}>):void => {
    event.stopPropagation();
    this._workViewIntent?.abort();this._workNavigation?.abort();
    const target=event.detail;
    const navigate=()=>{
      if(this._paletteProjectPanel)this._closePaletteProjectPanel();
      this._closeNotificationPanel();
      void this._navigateBubbleWork(target);
    };
    if(this._overlayPanel)this._leaveSettings(navigate);else navigate();
  };

  private async _navigateBubbleWork({id,host,ownerOnly,ownerSessionId,projectId}:{id:string;host:string;ownerOnly:boolean;ownerSessionId?:string;projectId:string}):Promise<void> {
    const navigation=this._beginWorkViewIntent();
    const surface=this._sdkChatId, sourceHost=this._chatHostForSurface();
    if(ownerOnly) {
      if(!ownerSessionId)return;
      const owner=await readChatReference({sessionId:ownerSessionId,host},navigation.signal).catch(()=>undefined);
      if(this._workViewIntentCurrent(navigation) && this._sdkChatId===surface && this._chatHostForSurface()===sourceHost && owner && !owner.archived)await this._showChatReference({sessionId:ownerSessionId,host},false,navigation);
      return;
    }
    const source=this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    if(source)await this._navigateWork(id,host,source,undefined,false,false,undefined,navigation);
    else await this._onNotificationOpen(new CustomEvent('notification-open',{detail:{workId:id,host,projectId}}),navigation);
  }

  private _closeNotificationPanel=():void=>{
    const dialog=this._notificationPanelDialog;
    this._notificationPanelDialog=null;
    dialog?.remove();
  };

  private async _loadOnboarding():Promise<void> {
    if(this._onboarding==='done')return;
    this._onboardingError='';
    if(this._chatPopout||chatFromHash()){this._dismissOnboarding();return;}
    this._onboardingLoad?.abort();
    const controller=this._onboardingLoad=new AbortController();
    const timer=window.setTimeout(()=>controller.abort(),10000);
    const before=store.config;
    const current=()=>this.isConnected&&this._onboarding==='loading'&&this._onboardingLoad===controller;
    try {
      const response=await globalThis.fetch(apiPath('/api/config'),{cache:'no-store',signal:controller.signal});
      if(!response.ok)throw new Error('Couldn’t load setup');
      const config=parseResolvedConfig(await response.json());
      if(!current())return;
      // Ordered broadcasts observed during this request outrank its snapshot.
      if(store.config===before)store.setConfig(config);
      if(store.config.ai.onboardingCompleted){this._dismissOnboarding();return;}
      if(providerOnlyUI()){this._onboarding='setup';return;}
      const history=await globalThis.fetch(apiPath('/api/sdk-chats?archived=false'),{cache:'no-store',signal:controller.signal});
      if(!history.ok)throw new Error('Couldn’t check chats');
      const chats=await history.json() as unknown[];
      if(!current())return;
      if(store.config.ai.onboardingCompleted||chats.length||Number(history.headers.get('X-Archived-Count')||0))this._dismissOnboarding();
      else this._onboarding='setup';
    } catch {
      if(current())this._onboardingError='Couldn’t load setup';
    } finally {
      window.clearTimeout(timer);
      if(this._onboardingLoad===controller)this._onboardingLoad=undefined;
    }
  }

  private _onOnboardingComplete=(event:CustomEvent<{config:ResolvedConfig;before:ResolvedConfig;harness?:ResolvedConfig['ai']['defaultHarness']}>):void=>{
    if(this._onboarding==='done')return;
    if(store.config===event.detail.before)store.setConfig(event.detail.config);
    this._leaveOnboarding();
    this._onChatNew();
    // Keep this explicit choice for this composer, even if another tab has
    // since selected a different shared default. New composer keys expire it.
    if(event.detail.harness)this._onboardingChatChoice={key:this._newChatKey,harness:event.detail.harness};
  };

  private _dismissOnboarding():void {
    this._onboarding='done';
    const controller=this._onboardingLoad;
    this._onboardingLoad=undefined;
    controller?.abort();
  }

  private _leaveOnboarding():void {
    this._dismissOnboarding();
    this._overlayPanel=null;
    this._settingsOpenSection=null;
    const route={...history.state};
    delete route.chisoSettings;
    history.replaceState(route,'');
  }

  render() {
    if (this._chatPopout && this._sdkChatId) {
      return html`${this._renderWorkBubbles()}<div class="popout-chrome">
        <div class="window-chrome" aria-hidden="true"></div>
        <div class="popout-chat">
          ${keyed(JSON.stringify([this._chatHostForSurface(),this._sdkChatId]),html`<chiso-sdk-chat .standalone=${true} .remoteHost=${this._chatHostForSurface()} .sessionId=${this._sdkChatId}
            .compact=${this._layoutMode === 'narrow'} @chat-open=${this._onChatOpen}
            @work-open=${this._onWorkOpen}></chiso-sdk-chat>`)}
        </div>
      </div>`;
    }
    // Exclude provisional overlay panes (negative IDs) from layout decisions.
    // They have no terminal and should not render as blank tiles.
    const panes = store.panes.filter((p) => p.paneId >= 0);
    const isWide = this._layoutMode === 'wide';
    const settingsPage = !isWide && this._overlayPanel === 'settings';
    const onboardingScreen=this._onboarding!=='done';
    const selectedSDKChat = this._sdkChatId && !UTILITY_TITLES.has(this._sdkChatId) ? this._sdkChatId : '';
    const chatTitle = this._sdkChatId
      ? UTILITY_TITLES.get(this._sdkChatId) || sdkChats.chats.find(chat => chat.id === this._sdkChatId)?.title || 'Chat'
      : '';

    return html`
      ${this._renderWorkBubbles()}
      <div class="window-chrome ${isWide ? 'integrated' : ''}" ${inertWhen(onboardingScreen)}>
        <chiso-title-bar window-chrome .chatTitle=${chatTitle}></chiso-title-bar>
      </div>
      ${!isWide && !settingsPage && !onboardingScreen && !selectedSDKChat ? html`<chiso-title-bar
        class="mobile-title-bar" context="screen"
        .drawerOpen="${this._drawerOpen}"
        .chatTitle="${chatTitle}"
        .section=${this._sdkChatId === 'jobs' || this._sdkChatId === 'memory' || this._sdkChatId === 'skills' ? this._sdkChatId : ''}
        .terminalActive="${this._sdkChatId === null}"
        .filesOpen="${this._terminalUtilityOpen}"
        @launcher-action="${this._onLauncherAction}"
        @file-explorer-toggle="${() => { this._terminalUtilityOpen = !this._terminalUtilityOpen; }}"
        @pane-select="${this._onActivePane}"
        @pane-create-request="${this._createPaneOptimistic}"
        @drawer-toggle="${this._onDrawerToggle}"
        @voice-transcript="${this._onVoiceTranscript}"
      ></chiso-title-bar>` : ''}
      <div class="content-area" style=${`--navigation-motion-width:${this._sidebarWidthPx}px`} ${inertWhen(settingsPage || !!this._paletteProjectPanel || onboardingScreen)}>
          <chiso-sidebar
            class="navigation-motion"
            .notificationsActive=${isWide && !this._sidebarCollapsed}
            .appTheme=${store.config.theme.app}
            .backdrop=${store.config.theme.backdrop}
            ?hidden=${!isWide}
            ?data-open=${!this._sidebarCollapsed}
            ${inertWhen(!isWide || this._sidebarCollapsed)}
            aria-hidden=${!isWide || this._sidebarCollapsed}
            .newChatActive="${this._sdkChatId === 'new'}"
            .terminalActive="${this._sdkChatId === null}"
            .jobsActive="${this._sdkChatId === 'jobs'}"
            .connectionsActive="${this._sdkChatId === 'connections'}"
            .skillsActive="${this._sdkChatId === 'skills'}"
            .memoryActive="${this._sdkChatId === 'memory'}"
            .selectedSDKChat="${selectedSDKChat}"
            @workspace-switch="${this._onWorkspaceSelected}"
            @chat-open="${this._onChatOpen}"
            @home-open="${this._onHomeOpen}"
            @chat-new="${this._onChatNew}"
            @terminal-open="${this._onTerminalOpen}"
            @jobs-open="${this._onJobsOpen}"
            @connections-open="${this._onConnectionsOpen}"
            @skills-open="${this._onSkillsOpen}"
            @memory-open="${this._onMemoryOpen}"
            @chat-new-project="${this._onChatNewProject}"
            @workspace-create="${this._onOpenCreateModal}"
            @workspace-rename="${this._onWorkspaceRename}"
            @launcher-action="${this._onLauncherAction}"
          ></chiso-sidebar>
        <div class="main-pane ${isWide ? 'sidebar-toggle-visible' : ''} ${isWide && this._sidebarCollapsed ? 'sidebar-collapsed' : ''}">
          ${isWide ? html`<div class="sidebar-toggle-position"><chiso-ui-button icon-only size="small" variant="quiet" toggle .pressed=${!this._sidebarCollapsed} accessible-label=${this._sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'} tooltip=${this._sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'} @click=${() => { this._sidebarCollapsed = !this._sidebarCollapsed; persistSidebarCollapsed(this._sidebarCollapsed); }}>${icon(PanelLeft,{size:17})}</chiso-ui-button></div>` : ''}
          ${isWide && !this._sdkChatId && panes.length === 0
            ? html`<chiso-title-bar
                context="screen" desktop
                @launcher-action="${this._onLauncherAction}"
                @pane-select="${this._onActivePane}"
                @pane-create-request="${this._createPaneOptimistic}"
              ></chiso-title-bar>`
            : ''}
          ${this._sdkChatId === null && (this._connectionStatus !== 'connected' || !this._terminalAttached) ? html`
            <chiso-terminal-connection-status .phase=${this._reconnectPhase}
              .nextAttemptAt=${this._reconnectNextAttemptAt} .message=${this._reconnectMessage}
              .detail=${this._reconnectDetail} .fatal=${this._daemonUnreachable}
              @retry-now=${this._onRetryNow}></chiso-terminal-connection-status>` : ''}
          ${this._sdkChatId !== null ? '' : !phoneWorkspaceConnected() ? html`<chiso-phone-workspace></chiso-phone-workspace>` : panes.length === 0
            ? html`
                <div class="empty-workspace">
                  <div class="glyph">${icon(MonitorX, { size: 48 })}</div>
                  <div class="headline">${this._connectionStatus === 'connected' ? 'No panes' : 'Terminal'}</div>
                  <div class="subtext">
                    ${this._connectionStatus === 'connected' ? 'This workspace has nothing running. Create a pane to get started.' : 'Terminal output will appear when the connection is ready.'}
                  </div>
                  <chiso-ui-button ?disabled=${this._connectionStatus !== 'connected'} @click="${this._onCreatePane}"><span slot="leading">${icon(Plus,{size:16})}</span>New pane</chiso-ui-button>
                </div>
              `
            : html`
              <div class="terminal-session">
                <chiso-dock
                  .panes="${panes}"
                  .activePaneId="${store.activePaneId}"
                  .workspaceKey="${store.attached ?? ''}"
                  .terminalUtilityOpen="${this._terminalUtilityOpen && !this._sdkChatId}"
                  .requestedPaneId="${this._requestedPaneId}"
                  .layout="${store.layout}"
                  .narrow="${!isWide}"
                  .workspaceActionsVisible="${!this._sdkChatId}"
                  @pane-select="${this._onActivePane}"
                  @pane-create="${this._createPaneOptimistic}"
                  @pane-rename="${this._onPaneRename}"
                  @workspace-switch="${this._onWorkspaceSelected}"
                  @terminal-utility-toggle="${() => { this._terminalUtilityOpen = !this._terminalUtilityOpen; }}"
                  @layout-save="${this._onLayoutSave}"
                ></chiso-dock>
                ${(this._terminalUtilityOpen || this._terminalUtilityMounted) && !this._sdkChatId ? html`
                  <aside id="terminal-files" class="terminal-utility utility-motion" ?data-open=${this._terminalUtilityOpen} ${inertWhen(!this._terminalUtilityOpen)} aria-hidden=${!this._terminalUtilityOpen} aria-label="File explorer"
                    style=${this._terminalFilesWidth === undefined ? '' : `--terminal-files-width:${this._terminalFilesWidth}px`}>
                    <chiso-ui-pane-divider ${ref(this._observeTerminalFilesDivider)} role="separator" aria-label="Resize file explorer"
                      aria-orientation="vertical" aria-controls="terminal-files" tabindex="0"
                      @pointerdown=${this._startTerminalFilesResize}
                      @pointermove=${this._moveTerminalFilesResize}
                      @lostpointercapture=${this._persistTerminalFilesWidth}
                      @keydown=${this._keyTerminalFilesResize}
                    ></chiso-ui-pane-divider>
                    <chiso-ui-pane-divider fixed aria-hidden="true"></chiso-ui-pane-divider>
                    <chiso-sdk-utility terminal-mode .sessionId=${'terminal'} @close=${this._closeTerminalUtility}></chiso-sdk-utility>
                  </aside>
                ` : ''}
              </div>
              `}
          ${this._sdkChatId ? this._sdkChatId === 'new' ? this._onboarding==='done' ? keyed(this._newChatKey, html`
            <chiso-new-chat .backdrop=${store.config.theme.backdrop} .appTheme=${store.config.theme.app} .initialHarness=${newChatDefaultHarness(this._onboardingChatChoice?.key===this._newChatKey?this._onboardingChatChoice.harness:store.config.ai.defaultHarness)} .initialFolder=${this._newChatFolder} .initialProject=${this._newChatProject} .initialRemoteHost=${this._newChatRemoteHost} .initialPrompt=${this._newChatPrompt} .initialMemoryExcluded=${this._newChatMemoryExcluded} @chat-created=${this._onChatCreated} @workspace-create=${this._onOpenCreateModal} @launcher-action=${this._onLauncherAction}></chiso-new-chat>`) : '' : this._sdkChatId === 'jobs' ? html`
            <chiso-scheduled-jobs .createFromChat=${this._jobEditorChatId} @job-new=${this._onJobNew} @chat-open=${this._onChatOpen}></chiso-scheduled-jobs>` : this._sdkChatId === 'connections' ? html`
            <chiso-connections .initialSelection=${this._connectionSelection} @connection-setup-chat=${this._onConnectionSetupChat}></chiso-connections>` : this._sdkChatId === 'skills' ? html`
            <chiso-skills></chiso-skills>` : this._sdkChatId === 'memory' ? html`
            <chiso-memory .reviewFolder=${this._memoryReviewFolder}></chiso-memory>` : keyed(JSON.stringify([this._chatHostForSurface(),this._sdkChatId]),html`
            <chiso-sdk-chat .remoteHost=${this._chatHostForSurface()} .deferSettings=${this._deferChatSettings} .sessionId=${this._sdkChatId} .compact=${this._layoutMode === 'narrow'} @drawer-toggle=${this._onDrawerToggle} @chat-open=${this._onChatOpen} @work-open=${this._onWorkOpen} @pane-select=${this._onActivePane} @pane-create=${this._createPaneOptimistic} @pane-rename=${this._onPaneRename} @layout-save=${this._onLayoutSave} @terminal-open=${this._onTerminalOpen} @workspace-create=${this._onOpenCreateModal}></chiso-sdk-chat>`) : ''}
        </div>

      </div>

      ${this._activeVoiceCall && this._activeVoiceCall.chatId !== selectedSDKChat ? html`
        <aside class="voice-call-strip" aria-label="Active voice call">
          <span class="voice-call-mark" aria-hidden="true">${icon(Mic,{size:16})}</span>
          <div class="voice-call-info" role="status"><strong>Voice call in ${sdkChats.chats.find(chat => chat.id === this._activeVoiceCall?.chatId)?.title || 'another chat'}</strong><span>${this._activeVoiceCall.state === 'connecting' ? 'Connecting microphone…' : 'Microphone active'}</span></div>
          <div class="voice-call-actions"><chiso-ui-button size="small" variant="quiet" accessible-label="Return to voice call" @click=${() => this._selectMainSurface(this._activeVoiceCall?.chatId || null)}>Return</chiso-ui-button><chiso-ui-button size="small" variant="quiet" tone="danger" accessible-label="Stop voice call" @click=${() => sdkVoiceCall.stop()}>${icon(Square,{size:14})}<span> Stop</span></chiso-ui-button></div>
        </aside>` : ''}

      ${!isWide
        ? html`
            <!-- The mobile workspace and chat sidebar lives in a popover drawer. -->
            <div
              class="drawer"
              popover="auto"
              aria-label="Navigation"
              @toggle="${this._onDrawerPopoverToggle}"
            >
              <div class="drawer-header"><div class="drawer-history"><chiso-ui-button icon-only size="large" variant="quiet" accessible-label="Back" tooltip="Back" @click=${() => window.history.back()}>${icon(ChevronLeft,{size:20})}</chiso-ui-button><chiso-ui-button icon-only size="large" variant="quiet" accessible-label="Forward" tooltip="Forward" @click=${() => window.history.forward()}>${icon(ChevronRight,{size:20})}</chiso-ui-button></div><chiso-ui-button icon-only size="large" variant="quiet" accessible-label="Close navigation" tooltip="Close navigation" @click=${this._closeDrawer}>${icon(X,{size:20})}</chiso-ui-button></div>
              <chiso-sidebar
                .drawer=${true}
                .notificationsActive=${this._drawerOpen}
                .newChatActive="${this._sdkChatId === 'new'}"
                .terminalActive="${this._sdkChatId === null}"
                .jobsActive="${this._sdkChatId === 'jobs'}"
                .connectionsActive="${this._sdkChatId === 'connections'}"
                .skillsActive="${this._sdkChatId === 'skills'}"
            .memoryActive="${this._sdkChatId === 'memory'}"
                .selectedSDKChat="${selectedSDKChat}"
                @workspace-switch="${this._onWorkspaceSelected}"
                @chat-open="${this._onChatOpen}"
                @home-open="${this._onHomeOpen}"
                @chat-new="${this._onChatNew}"
                @terminal-open="${this._onTerminalOpen}"
                @jobs-open="${this._onJobsOpen}"
                @connections-open="${this._onConnectionsOpen}"
                @skills-open="${this._onSkillsOpen}"
            @memory-open="${this._onMemoryOpen}"
                @chat-new-project="${this._onChatNewProject}"
                @workspace-create="${this._onOpenCreateModal}"
                @workspace-rename="${this._onWorkspaceRename}"
                @launcher-action="${this._onLauncherAction}"
              ></chiso-sidebar>
            </div>
          `
        : ''}

      <div class="shell-feedback-stack" aria-live="polite">
        ${this._dispatchAlert
          ? html`
              <chiso-ui-feedback kind="error" appearance="panel" density="compact" layout="inline">
                ${this._dispatchAlert.message} Your prompt:
                  "${this._dispatchAlert.prompt}"
                <chiso-ui-button
                  slot="action"
                  size="small"
                  accessible-label="Dismiss session start error"
                  @click="${() => {
                    this._dispatchAlert = null;
                  }}"
                >Dismiss</chiso-ui-button>
              </chiso-ui-feedback>
            `
          : ''}
        ${[...this._closeAlerts.entries()].map(
          ([key, alert]) => html`
            <chiso-ui-feedback kind="error" appearance="panel" density="compact" layout="inline">
              ${alert.message}
              <chiso-ui-button
                slot="action"
                size="small"
                accessible-label="Dismiss close error"
                @click="${() => this._dismissCloseAlert(key)}"
              >Dismiss</chiso-ui-button>
            </chiso-ui-feedback>
          `,
        )}
      </div>
      ${this._closeConfirmation
        ? html`
            <close-confirmation-modal
              .outcome="${this._closeConfirmation}"
              .confirming="${this._isCurrentCloseConfirming()}"
              @close-confirmation-cancel="${this._onCloseConfirmationCancel}"
              @close-confirmation-confirm="${this._onCloseConfirmationConfirm}"
            ></close-confirmation-modal>
          `
        : ''}

      ${popupPresence(this._showCreateModal ? html`<chiso-workspace-create-dialog open .busy=${this._creatingWorkspace} .connecting=${this._terminalActionWaiting} .error=${this._workspaceCreateError}
        @workspace-create-cancel=${this._cancelCreate}
        @workspace-create-submit=${this._submitCreate}></chiso-workspace-create-dialog>` : '')}
      ${onboardingScreen ? html`<section class="onboarding-screen" aria-label=${providerOnlyUI() ? 'Provider setup' : 'AI setup'}><chiso-agent-onboarding
        .config=${store.config} .loading=${this._onboarding==='loading'} .loadError=${this._onboardingError}
        @onboarding-terminal=${()=>{this._leaveOnboarding();this._onTerminalOpen();}}
        @chat-open=${this._onChatOpen}
        @onboarding-retry=${()=>void this._loadOnboarding()} @onboarding-complete=${this._onOnboardingComplete}
      ></chiso-agent-onboarding></section>` : ''}
      ${!onboardingScreen && this._overlayPanel ? html`
        <chiso-ui-dialog class="settings-dialog" history-navigation open size="wide" label="Settings" @history-back=${this._onSettingsHistoryBack} @dismiss=${this._closeOverlayPanel}>
          <div class="overlay-body">${this._renderSettings(!isWide)}${this._renderWorkBubbles('settings')}</div>
        </chiso-ui-dialog>
      ` : ''}
      ${this._paletteProjectPanel ? html`<dialog class="palette-project-panel" aria-label=${`Project ${this._paletteProjectPanel.name}`} @chat-open=${(event: Event) => {
        event.preventDefault();
        this._paletteProjectPanel = null;
        this._paletteProjectReturnFocus = null;
        this._onChatOpen(event);
      }} @cancel=${(event: Event) => { event.preventDefault(); this._closePaletteProjectPanel(); }}><chiso-sdk-utility project-mode .sessionId=${`project:${this._paletteProjectPanel.id}`} .projectId=${this._paletteProjectPanel.id} .projectPath=${this._paletteProjectPanel.path} .remoteHost=${this._paletteProjectPanel.remoteHost||''} @close=${this._closePaletteProjectPanel}></chiso-sdk-utility>${this._renderWorkBubbles('project')}</dialog>` : ''}
      <chiso-global-palette .open=${this._paletteOpen} .scope=${this._paletteScope} @palette-dismiss=${this._onPaletteDismiss} @palette-select=${this._onPaletteSelect}></chiso-global-palette>
      ${this._showReconnectOverlay
        ? html`<chiso-reconnect-overlay
            message="${this._reconnectMessage}"
            detail="${this._reconnectDetail}"
            ?fatal="${this._daemonUnreachable && !this._updatePending}"
            ?updating="${this._updatePending}"
            phase="${this._reconnectPhase}"
            .nextAttemptAt="${this._reconnectNextAttemptAt}"
            @retry-now="${this._onRetryNow}"
          ></chiso-reconnect-overlay>`
        : ''}
    `;
  }

  /** The overlay's "Retry now": cancel the pending timer and dial immediately. */
  private _onRetryNow = (): void => {
    if (this._terminalRelayReady && !this._terminalAttached && !this._pendingTerminalOpen) this._controller?.bootstrap();
    this._socket?.retryNow();
  };

  /** Client-local active-pane selection (sessiond has no select-pane message). */
  private _onActivePane = (e: CustomEvent<{ paneId: number }>): void => {
    // Any activation consumes an outstanding home request, so it can never
    // leak into a later, unrelated workspace switch.
    this._requestedPaneId = -1;
    // Auto-stop-and-invalidate: voice input should always target "the pane
    // I'm looking at right now" — see docs/designs/2026-07-31-voice-input-design.md.
    voiceInputController.invalidateIfActive({
      kind: 'terminal',
      workspaceId: store.attached ?? '',
      paneId: e.detail.paneId,
    });
    // ackPane is the component's responsibility (chiso-pane-picker._selectPane or
    // chiso-dock onDidActivePanelChange). Do not ack here — the component already did.
    store.setActivePane(e.detail.paneId);
    // This pane just became the visible tab in this client's layout, so it
    // should claim PTY-sizing authority (active-view-wins).
    this._paneFocusCoordinator?.claimPane(e.detail.paneId);
  };

  /**
   * Deliver a dictated transcript to the terminal it was captured for.
   * Defense-in-depth only — by the time this fires, the primary invalidation
   * (pane/workspace-switch calling invalidateIfActive above) should already
   * have stopped any session whose target no longer matches. See
   * docs/designs/2026-07-31-voice-input-design.md's Data Flow section.
   */
  private _onVoiceTranscript = (e: CustomEvent<{ text: string; workspaceId: string; paneId: number }>): void => {
    const { text, workspaceId, paneId } = e.detail;
    if (workspaceId !== (store.attached ?? '') || paneId !== store.activePaneId) return;
    this._socket?.sendPaneInput(paneId, new TextEncoder().encode(text));
    // Tapping the mic button (a toolbar UI element) can take DOM focus away
    // from xterm's hidden textarea. Without this, the user's next physical
    // keystroke (Enter) might not reach the PTY at all.
    terminalRegistry.focus(paneId);
  };

  /** Empty-state button: create a connection-scoped pane in the workspace. */
  private _onCreatePane = (): void => {
    this._createPaneOptimistic();
  };

  /**
   * Create a workspace: disables the button immediately via a local flag, sends
   * the create request to the daemon, and auto-switches when the confirmed
   * WorkspaceCreated reply arrives with the matching clientRef. No provisional
   * row is inserted — the flag is the only local state change.
   */
  private _onOpenCreateModal = (e?: CustomEvent<{ host?: string }>): void => {
    if (!phoneWorkspaceConnected()) { openPhoneSurface('termux'); return; }
    this._workViewIntent?.abort();this._workNavigation?.abort();
    if (this._showReconnectOverlay) return;
    this._workspaceCreateError = '';
    this._showCreateModal = true;
    // Unconditional assignment, not a conditional one: the target host is a
    // property of THIS opening, so an event without a host must reset the
    // previous opening's, never inherit it.
    this._createModalHost = typeof e?.detail?.host === 'string' ? e.detail.host : '';
    // The dialog is centred over the whole viewport; a drawer left open
    // behind it would sit on top of its own backdrop.
    this._closeDrawer();
  };

  private _submitCreate = (event: CustomEvent<{name:string}>): void => {
    const name = event.detail.name.trim();
    if (!name || this._creatingWorkspace) return;
    if (!this._terminalActionReady(this._createModalHost)) {
      this._workspaceCreateError = '';
      if (this._createModalHost && this._socket?.hostState(this._createModalHost) === 'unreachable') {
        this._workspaceCreateError = 'The selected machine is unavailable. Reconnect it, then try again.';
        return;
      }
      this._withTerminalConnection(() => this._submitCreate(event), this._createModalHost);
      return;
    }
    this._workspaceCreateError = '';
    this._workspaceCreateRef = mintClientRef();
    this._creatingWorkspace = true;
    // '' is the local daemon, and createWorkspace then sends exactly today's
    // message — no workspaceId field at all.
    if (!this._socket?.createWorkspace(name, this._workspaceCreateRef, this._createModalHost)) {
      this._creatingWorkspace = false;
      this._workspaceCreateRef = '';
      this._workspaceCreateError = 'The terminal connection is unavailable. Try again when it reconnects.';
    }
  };

  private _cancelCreate = (): void => {
    if (this._creatingWorkspace) return;
    const pending = this._pendingTerminalOpen;
    this._pendingTerminalOpen = null;
    this._terminalActionWaiting = false;
    this._workspaceCreateError = '';
    this._showCreateModal = false;
    this._createModalHost = '';
    if (pending?.returnView) this._selectMainSurface(pending.returnView,'replace');
    else if (pending && this._terminalConnectionWanted) this._controller?.bootstrap();
  };

  /**
   * Create a pane optimistically: a provisional pane appears instantly with a
   * strictly-negative temp paneId (so it never collides with the daemon's
   * positive workspace-local ids) keyed by a minted clientRef. The daemon echoes
   * the ref on the authoritative pane-added, which settles the pending mutation
   * by exact identity (clientRef match) and replaces the temp with the real id.
   */
  private _createPaneOptimistic = (): void => {
    // Wrapped, not aliased: this is bound as a DOM event handler
    // (@pane-create), which would otherwise pass the Event in as `cmd`.
    this._spawnPane();
  };

  /**
   * The body of the above, with the pane's argv as a parameter.
   *
   * `cmd` undefined => the daemon's default $SHELL (protocol.go "cmd"). A
   * composer dispatch passes harnessArgv() instead, so the pane RUNS the agent
   * with the prompt as an argv element rather than opening a shell and typing
   * at it.
   */
  private _spawnPane(cmd?: string[]): void {
    if (this._connectionStatus !== 'connected' || !this._terminalAttached || !store.attached) {
      this._selectMainSurface(null);
      return;
    }
    const ref = mintClientRef();
    const tempId = _nextTempPaneId--;
    store.mutate({
      workspaceId: ref,
      kind: 'create-pane',
      optimistic: (draft) => draft.panes.push({ paneId: tempId, cols: 0, rows: 0, clientRef: ref }),
      settled: (base) => base.panes.some((p) => p.clientRef === ref),
    });
    this._socket?.createPane(cmd, ref);
  }

  /** Forward a layout-command from the server (via window CustomEvent) to the dock. */
  private _onLayoutCommand = (e: Event): void => {
    const msg = (e as CustomEvent<LayoutCommand>).detail;
    this._dock?.handleLayoutCommand(msg);
  };

  private _handleControlMessage = (msg: Record<string, unknown>): void => {
    if (typeof msg.goalChanged === 'string') window.dispatchEvent(new CustomEvent('chiso-goal-changed', { detail: msg.goalChanged }));
    // The serve layer could not reach the session daemon, repeatedly. This is
    // NOT a transient disconnect: it arrives only after several consecutive
    // failed attach attempts, and it carries the reason plus the exact
    // recovery command when the daemon is alive-but-unreachable.
    if (msg['type'] === 'error' && msg['code'] === 'daemon-unreachable') {
      this._daemonUnreachable = true;
      this._revealReconnectOverlay();
      this._reconnectMessage =
        typeof msg['error'] === 'string'
          ? (msg['error'] as string)
          : 'Cannot reach the chiso session daemon.';
      this._reconnectDetail =
        typeof msg['detail'] === 'string' ? (msg['detail'] as string) : '';
      return;
    }
    if ('detached' in msg && msg.detached && typeof msg.detached === 'object') {
      const detached = msg.detached as { reason?: string };
      this._revealReconnectOverlay();
      this._reconnectMessage = detached.reason ?? 'Disconnected';
    }
    // {"type":"config",...} envelope (Phase 3 carry-forward): re-resolve theme,
    // terminal options, and keybindings from the daemon-provided config.
    if ('config' in msg) {
      const cfg = parseResolvedConfig(msg['config']);
      store.setConfig(cfg);
      applyThemeTokens(resolvePalette(cfg.theme.palette));
      applyChromeTokens(cfg.theme.palette);
      applyAppAppearance(cfg.theme.app, cfg.theme.mode, cfg.theme.backdrop);
      applyPWAIconLinks(cfg.theme.backdrop, cfg.theme.app);
      configureTerminals(cfg); // future Terminals pick up font/cursor/scrollback/palette
      disposeKeys?.();
      disposeKeys = installKeybindings(uiActions);
      disposeHomeToggle?.();
      disposeHomeToggle = installHomeToggle(cfg.keys.toggleHome, this._onChatNew);
    }
    // {"aiStatus":...} envelope (no "type" field, by design -- see sendAIStatus
    // in ws.go): a key was saved or cleared in this or another tab. Carries the
    // derived status only -- never the key.
    if ('aiStatus' in msg) {
      store.setAIStatus(parseAIStatus(msg['aiStatus']));
    }
    if (msg.type==='work-bubble-request') void this._applyWorkBubbleAction(msg);
    if ('chatUINavigation' in msg) {
      const nav = msg['chatUINavigation'] as { action: 'chat' | 'panel' | 'tab' | 'file' | 'note'; session_id: string; mode?: string; tab?: string; path?: string; note_id?: string };
      void this._navigateChatUI(nav);
    }
  };

  private async _applyWorkBubbleAction(request:Record<string,unknown>):Promise<void> {
    const socket=this._appSocket;
    const current=()=>{
      const view=this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat');
      return !document.hidden && typeof request.expiresAt==='number' && Date.now()<request.expiresAt && view?.sessionId===request.sessionId && sdkChats.chats.some(chat=>chat.id===request.sessionId && !chat.remoteHost && (chat.workspaceId || '')===request.projectId);
    };
    let result:Record<string,unknown>={status:'scope-mismatch'};
    if(current()) {
      result={status:'unavailable',reason:'The browser account scope is unconfirmed.'};
      if(hasBrowserStorageScope() && typeof request.workId==='string' && typeof request.projectId==='string' && typeof request.namespace==='string' && typeof request.watched==='boolean') {
        try {
          await showWorkBubble('',request.projectId,request.workId,request.watched,()=>current() && socket===this._appSocket,request.namespace);
          result={status:'applied',workId:request.workId,watched:request.watched};
        } catch(error) {result={status:'unavailable',reason:error instanceof Error ? error.message : String(error)};}
      }
    }
    socket?.workBubbleResult(String(request.requestId),result);
  }

  private async _navigateChatUI(nav: { action: 'chat' | 'panel' | 'tab' | 'file' | 'note'; session_id: string; mode?: string; tab?: string; path?: string; note_id?: string }): Promise<void> {
    this._onChatOpen(new CustomEvent('chat-open', { detail: { sessionId: nav.session_id } }));
    await this.updateComplete;
    const chat = this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    await chat?.navigateUI(nav.action, nav.mode, nav.tab, nav.path, nav.note_id);
  }

  // Phase 3: _onOpenWorkspacePicker will be re-introduced here for workspace management UI.

  /**
   * Rename a workspace optimistically: the overlay shows the new name instantly,
   * the socket send is the mutation's commit, and the daemon's workspace-renamed
   * echo settles (or times out) the pending record.
   */
  private _onWorkspaceRename = (e: CustomEvent<{ workspaceId: string; name: string }>): void => {
    const { workspaceId, name } = e.detail;
    store.mutate({
      workspaceId,
      kind: 'rename',
      optimistic: (draft) => {
        const ws = draft.workspaces.find((w) => w.workspaceId === workspaceId);
        if (ws) ws.name = name ? name : undefined;
      },
      settled: (base) => {
        const ws = base.workspaces.find((w) => w.workspaceId === workspaceId);
        return (ws?.name ?? '') === name;
      },
      commit: () => this._socket?.renameWorkspace(workspaceId, name),
    });
  };

  private _onWorkspaceCloseIntent = (e: Event): void => {
    const detail = (e as CustomEvent<{ workspaceId?: unknown }>).detail;
    if (!detail || typeof detail.workspaceId !== 'string' || !detail.workspaceId) return;
    this._requestClose({
      targetKind: 'workspace',
      workspaceId: detail.workspaceId,
    });
  };

  private _onPaneCloseIntent = (e: Event): void => {
    const detail = (e as CustomEvent<{
      workspaceId?: unknown;
      paneId?: unknown;
    }>).detail;
    if (
      !detail ||
      typeof detail.workspaceId !== 'string' ||
      !detail.workspaceId ||
      typeof detail.paneId !== 'number'
    ) {
      return;
    }
    this._requestClose({
      targetKind: 'pane',
      workspaceId: detail.workspaceId,
      paneId: detail.paneId,
    });
  };

  private _requestClose(target: CloseTarget): void {
    const key = closeTargetKey(target);

    if (this._closeConfirmation) {
      this._focusCloseCancel();
      return;
    }
    if (this._closeRequests.has(key)) return;
    this._clearCloseAlert(key);

    const socket = this._socket;
    if (!socket) {
      this._setCloseAlert(target, 'Cannot request close while disconnected.');
      return;
    }

    const token = Symbol(key);
    this._closeRequests.set(key, { target, token });
    void socket.closeIntent(target).then(
      (outcome) => this._handleCloseOutcome(target, key, token, outcome),
      (error: unknown) => this._handleCloseError(target, key, token, error),
    );
  }

  private _handleCloseOutcome(
    requestedTarget: CloseTarget,
    key: string,
    token: symbol,
    outcome: CloseOutcome,
  ): void {
    const request = this._closeRequests.get(key);
    if (!request || request.token !== token) return;

    const outcomeTarget = closeOutcomeTarget(outcome);
    if (closeTargetKey(outcomeTarget) !== key) {
      this._closeRequests.delete(key);
      this._clearMatchingConfirmation(key);
      this._setCloseAlert(
        requestedTarget,
        'The close service returned a mismatched target. Local state was left unchanged.',
      );
      return;
    }

    const wasConfirming = this._confirmingCloseKey === key;
    if (wasConfirming) this._confirmingCloseKey = null;
    switch (outcome.closeStatus) {
      case 'closed':
        // Keep the target coalesced until a structural broadcast or snapshot
        // authoritatively removes it. The reply reports request outcome only.
        this._clearMatchingConfirmation(key);
        break;
      case 'failed':
        this._closeRequests.delete(key);
        this._clearMatchingConfirmation(key);
        this._setCloseAlert(
          requestedTarget,
          wasConfirming &&
          (outcome.failureCode === 'invalid-close-ticket' ||
            outcome.failureCode === 'stale-close-ticket')
            ? 'This close confirmation is no longer valid. The target is still open. Select Close again to reassess it.'
            : outcome.error ?? 'The close request failed.',
        );
        break;
      case 'confirmation-required': {
        this._closeRequests.delete(key);
        if (
          this._closeConfirmation &&
          closeTargetKey(closeOutcomeTarget(this._closeConfirmation)) !== key
        ) {
          this._setCloseAlert(
            requestedTarget,
            'This target also needs confirmation. Finish the open close dialog, then try again.',
          );
          return;
        }
        // A still-authenticated retired ticket can receive a fresh assessment.
        // Replace the modal in place; only a new user confirmation may close.
        this._closeConfirmation = outcome;
        this._focusCloseCancel();
        break;
      }
    }
  }

  private _handleCloseError(
    target: CloseTarget,
    key: string,
    token: symbol,
    error: unknown,
  ): void {
    const request = this._closeRequests.get(key);
    if (!request || request.token !== token) return;
    const wasConfirming = this._confirmingCloseKey === key;
    this._closeRequests.delete(key);
    this._clearMatchingConfirmation(key);
    if (this._confirmingCloseKey === key) this._confirmingCloseKey = null;
    this._setCloseAlert(
      target,
      wasConfirming
        ? 'The close confirmation could not be completed. The target is still open. Select Close again to reassess it.'
        : error instanceof Error
          ? error.message
          : 'The close outcome could not be confirmed.',
    );
  }

  private _onCloseConfirmationConfirm = (
    e: CustomEvent<{ ticket: string }>,
  ): void => {
    const confirmation = this._closeConfirmation;
    if (!confirmation || e.detail?.ticket !== confirmation.ticket) return;

    const target = closeOutcomeTarget(confirmation);
    const key = closeTargetKey(target);
    if (this._confirmingCloseKey === key) return;
    if (this._closeRequests.has(key)) return;

    const socket = this._socket;
    if (!socket) {
      this._closeConfirmation = null;
      this._setCloseAlert(target, 'Cannot request close while disconnected.');
      return;
    }

    const token = Symbol(key);
    this._closeRequests.set(key, { target, token });
    this._confirmingCloseKey = key;
    void socket.closeConfirm(confirmation.ticket, target).then(
      (outcome) => this._handleCloseOutcome(target, key, token, outcome),
      (error: unknown) => this._handleCloseError(target, key, token, error),
    );
  };

  private _onCloseConfirmationCancel = (): void => {
    if (this._isCurrentCloseConfirming()) return;
    this._closeConfirmation = null;
  };

  private _isCurrentCloseConfirming(): boolean {
    return (
      this._closeConfirmation !== null &&
      this._confirmingCloseKey === closeTargetKey(closeOutcomeTarget(this._closeConfirmation))
    );
  }

  private _focusCloseCancel(): void {
    const focus = (): void => this._closeModal?.focusCancel();
    focus();
    void this.updateComplete.then(focus);
  }

  private _setCloseAlert(target: CloseTarget, message: string): void {
    const next = new Map(this._closeAlerts);
    next.set(closeTargetKey(target), { target, message });
    this._closeAlerts = next;
  }

  private _clearCloseAlert(key: string): void {
    if (!this._closeAlerts.has(key)) return;
    const next = new Map(this._closeAlerts);
    next.delete(key);
    this._closeAlerts = next;
  }

  private _dismissCloseAlert(key: string): void {
    this._clearCloseAlert(key);
  }

  private _clearMatchingConfirmation(key: string): void {
    if (
      this._closeConfirmation &&
      closeTargetKey(closeOutcomeTarget(this._closeConfirmation)) === key
    ) {
      this._closeConfirmation = null;
      if (this._confirmingCloseKey === key) this._confirmingCloseKey = null;
    }
  }

  private _reconcileCloseAuthority(msg: SessiondMessage): void {
    if (
      msg.type === SessiondType.PaneClosed &&
      typeof msg.workspaceId === 'string' &&
      typeof msg.paneId === 'number'
    ) {
      this._clearAuthoritativeCloseTarget({
        targetKind: 'pane',
        workspaceId: msg.workspaceId,
        paneId: msg.paneId,
      });
      return;
    }

    if (msg.type === SessiondType.WorkspaceClosed && typeof msg.workspaceId === 'string') {
      this._clearAuthoritativeWorkspace(msg.workspaceId);
      return;
    }

    if (msg.type === SessiondType.WorkspaceList) {
      const present = new Set((msg.workspaces ?? []).map((workspace) => workspace.workspaceId));
      const tracked = new Set<string>();
      for (const request of this._closeRequests.values()) {
        tracked.add(request.target.workspaceId);
      }
      for (const alert of this._closeAlerts.values()) {
        tracked.add(alert.target.workspaceId);
      }
      if (this._closeConfirmation) {
        tracked.add(this._closeConfirmation.workspaceId);
      }
      for (const workspaceId of tracked) {
        if (!present.has(workspaceId)) this._clearAuthoritativeWorkspace(workspaceId);
      }
      return;
    }

    if (msg.type === SessiondType.Composition && typeof msg.workspaceId === 'string') {
      const presentPanes = new Set((msg.panes ?? []).map((pane) => pane.paneId));
      const trackedPanes: CloseTarget[] = [];
      for (const request of this._closeRequests.values()) trackedPanes.push(request.target);
      for (const alert of this._closeAlerts.values()) trackedPanes.push(alert.target);
      if (this._closeConfirmation) trackedPanes.push(closeOutcomeTarget(this._closeConfirmation));
      for (const target of trackedPanes) {
        if (
          target.targetKind === 'pane' &&
          target.workspaceId === msg.workspaceId &&
          !presentPanes.has(target.paneId)
        ) {
          this._clearAuthoritativeCloseTarget(target);
        }
      }
    }
  }

  private _clearAuthoritativeCloseTarget(target: CloseTarget): void {
    const key = closeTargetKey(target);
    this._socket?.settleCloseTarget(target);
    this._closeRequests.delete(key);
    this._clearCloseAlert(key);
    this._clearMatchingConfirmation(key);
  }

  private _clearAuthoritativeWorkspace(workspaceId: string): void {
    this._socket?.settleCloseWorkspace(workspaceId);
    for (const [key, request] of this._closeRequests) {
      if (request.target.workspaceId === workspaceId) this._closeRequests.delete(key);
    }

    let alertsChanged = false;
    const alerts = new Map(this._closeAlerts);
    for (const [key, alert] of alerts) {
      if (alert.target.workspaceId === workspaceId) {
        alerts.delete(key);
        alertsChanged = true;
      }
    }
    if (alertsChanged) this._closeAlerts = alerts;

    if (
      this._closeConfirmation &&
      this._closeConfirmation.workspaceId === workspaceId
    ) {
      this._closeConfirmation = null;
      this._confirmingCloseKey = null;
    }
  }

  /**
   * Switch the attached workspace. The daemon's composition reply re-populates
   * the store, which triggers _syncTerminals() to call setWorkspace() with the
   * new ID — isolating pane terminals via composite keys so scrollback from
   * the previous workspace survives for when we switch back.
   */
  // -------------------------------------------------------------------------
  private _applyBootSurface(): void {
    if (this._bootSurfaceApplied) return;
    this._bootSurfaceApplied = true;
    // An authorization return or explicit chat link has already chosen a view.
    if (this._sdkChatId !== null) return;
    let saved: string | null = null;
    const entry = window.history.state?.[HISTORY_MAIN_SURFACE_KEY];
    if (entry === 'terminal') saved = 'terminal';
    else if (typeof entry === 'string' && UTILITY_TITLES.has(entry)) saved = `utility:${entry}`;
    else try { saved = localStorage.getItem(LAST_MAIN_SURFACE_KEY); } catch { /* storage unavailable */ }
    if (saved === 'terminal') {
      this._rememberHistorySurface(null);
      return;
    }
    if (saved?.startsWith('utility:')) {
      const view = saved.slice('utility:'.length);
      this._sdkChatId = UTILITY_TITLES.has(view) ? view : 'new';
      this._rememberHistorySurface(this._sdkChatId);
      return;
    }
    if (saved?.startsWith('chat:')) {
      const [id, encodedHost = ''] = saved.slice('chat:'.length).split('|', 2);
      if (/^[0-9a-f]{32}$/i.test(id)) {
        let host = '';
        try { host = decodeURIComponent(encodedHost); } catch { /* invalid stored host */ }
        rememberChatHost(id, host);
        this._bootChatId = id;
        this._bootChatHost = host;
        this._selectedChatHost = host;
        this._sdkChatId = id;
        this._lastSelectedSDKChat = {sessionId:id, host};
        (window as Window & { muxSelectedSDKChat?: string }).muxSelectedSDKChat = id;
        setChatHash(id, true);
        this._rememberHistorySurface(id);
        this._reconcileBootChat();
        return;
      }
    }
    this._sdkChatId = 'new';
    this._rememberHistorySurface('new');
  }

  private _reconcileBootChat(): void {
    const id = this._bootChatId;
    if (!id || !sdkChats.inventoryReady) return;
    if (sdkChats.chats.some(chat => chat.id === id && !chat.archived)) {
      this._bootChatId = null;
      this._bootChatHost = '';
      return;
    }
    // Keep an unavailable remote chat selected until that host reconnects.
    if (this._bootChatHost && (!sdkChats.remoteInventoryReady || !sdkChats.remoteHosts.some(host => host.id === this._bootChatHost && host.state === 'connected'))) return;
    // An explicit/history target gets its own local unavailable state after
    // authenticated reconciliation, rather than silently losing navigation.
    this._bootChatId = null;
    this._bootChatHost = '';
  }

  private _rememberHistorySurface(view: string | null): void {
    const current = window.history.state;
    const state = current && typeof current === 'object' && !Array.isArray(current) ? current as Record<string, unknown> : {};
    window.history.replaceState({ ...state, [HISTORY_MAIN_SURFACE_KEY]: view ?? 'terminal' }, '', window.location.href);
  }

  private _chatHostForSurface(id=this._sdkChatId):string {
    if (!id) return '';
    const route=new URLSearchParams(location.hash.slice(1));
    if (route.get('chat')===id) return route.get('host') || '';
    return chatHost(id);
  }

  private _selectMainSurface(view: string | null, history: 'push' | 'replace' | 'none' = 'push', deferChatSettings = false, intent?:AbortController, preserveStartup = false, targetHost?: string): void {
    if(intent && !this._workViewIntentCurrent(intent))return;
    const previousView = this._sdkChatId, previousHost = this._selectedChatHost;
    if(this._workViewIntent!==intent)this._workViewIntent?.abort();
    if (history === 'push') this._rememberHistorySurface(this._sdkChatId);
    const chatId = view && !UTILITY_TITLES.has(view) ? view : null;
    if(chatId&&/^[0-9a-f]{32}$/i.test(chatId))this._dismissOnboarding();
    // Utility screens share a URL with the terminal. Give each navigation a
    // history entry so the sidebar Back/Forward controls can revisit them.
    if (history === 'push' && view !== this._sdkChatId && !chatId && !chatFromHash()) {
      window.history.pushState(window.history.state, '', window.location.href);
    }
    this._bootChatId = null;
    this._bootChatHost = '';
    this._deferChatSettings = deferChatSettings;
    this._sdkChatId = view;
    if (view !== null) { this._pendingTerminalOpen = null; this._terminalActionWaiting = false; }
    (window as Window & { muxSelectedSDKChat?: string }).muxSelectedSDKChat = chatId ?? '';
    const route = history === 'none' ? new URLSearchParams(window.location.hash.slice(1)) : null;
    const host = chatId ? targetHost ?? (route?.get('chat') === chatId ? route.get('host') || '' : chatHost(chatId) || sdkChats.chats.find(chat => chat.id === chatId)?.remoteHost || '') : '';
    if (chatId) this._lastSelectedSDKChat = {sessionId:chatId, host};
    const unchanged = previousView === view && previousHost === host;
    this._selectedChatHost = host;
    if (chatId) rememberChatHost(chatId, host);
    if (history !== 'none') setChatHash(chatId, history === 'replace');
    this._rememberHistorySurface(view);
    this._syncTerminalConnection();
    this.requestUpdate(); // A same-ID host change is a different conversation.
    const saved = view === null ? 'terminal' : chatId ? `chat:${chatId}${host ? `|${encodeURIComponent(host)}` : ''}` : `utility:${view}`;
    if (this._chatPopout || preserveStartup || (history === 'none' && unchanged)) return;
    try { localStorage.setItem(LAST_MAIN_SURFACE_KEY, saved); } catch { /* storage unavailable */ }
  }

  private _onChatNew = (): void => {
    this._newChatKey++;
    this._newChatFolder = '';
    this._newChatProject = '';
    this._newChatRemoteHost = '';
    this._newChatPrompt = '';
    this._newChatMemoryExcluded = false;
    this._jobEditorChatId = '';
    this._newChatForJob = false;
    this._selectMainSurface('new');
    this._closeDrawer();
  };
  private _onFileTerminalOpen = (event: CustomEvent<{directory: string}>): void => {
    if (!phoneWorkspaceConnected()) { openPhoneSurface('termux'); return; }
    const directory = event.detail.directory;
    if (!this._terminalActionReady()) {
      this._withTerminalConnection(() => this._onFileTerminalOpen(event));
      return;
    }
    if (this._terminalCreateRef || !directory.startsWith('/')) return;
    const clientRef = mintClientRef();
    if (!this._socket?.createWorkspace(directory.split('/').filter(Boolean).at(-1) || 'Terminal', clientRef, undefined, directory)) return;
    this._terminalCreateRef = clientRef;
    if (this._paletteProjectPanel) this._closePaletteProjectPanel();
    this._selectMainSurface(null);
    this._closeDrawer();
  };
  private _onTerminalOpen = (): void => {
    if (!phoneWorkspaceConnected()) { openPhoneSurface('termux'); return; }
    if (providerOnlyUI()) {
      const termux=store.workspaces.filter(workspace=>workspace.workspaceId.startsWith('termux:phone/'));
      const workspace=termux.find(workspace=>workspace.workspaceId===store.attached)||termux.find(workspace=>workspace.paneCount>0)||termux[0];
      if (workspace) {
        this._onWorkspaceSelected(new CustomEvent('workspace-switch',{detail:{workspaceId:workspace.workspaceId}}));
        this._syncTerminalConnection();
        return;
      }
    }
    this._selectMainSurface(null);
    this._closeDrawer();
    // Bootstrap owns attachment; never queue a create during recovery.
    this._syncTerminalConnection();
  };
  private _onSettingsTerminalOpen = (): void => {
    this._leaveSettings(() => this._onTerminalOpen());
  };
  private _onSettingsAgentCommand = (event: CustomEvent<{ name: string; action: 'install' | 'update'; cmd: string[] }>): void => {
    if (this._overlayPanel === 'settings') {
      this._leaveSettings(() => this._onSettingsAgentCommand(event));
      return;
    }
    const { name, action, cmd } = event.detail;
    this._selectMainSurface(null);
    this._closeDrawer();
    if (!this._terminalActionReady()) {
      this._withTerminalConnection(() => this._onSettingsAgentCommand(event));
      return;
    }

    if (this._terminalAttached && store.attached) {
      this._spawnPane(cmd);
      return;
    }

    // A pane can only be created after the daemon confirms an attachment.
    // The composer dispatch already correlates workspace creation and waits
    // for its composition before spawning a command pane.
    if (this._pendingDispatch) this._dropPendingDispatch('another session was started');
    const prompt = `${action === 'install' ? 'Install' : 'Update'} ${name}`;
    const existing = store.workspaces[0];
    if (existing) {
      this._pendingDispatch = { workspaceId: existing.workspaceId, cmd, prompt, clientRef: '' };
      this._socket?.attachWithBreakpoint(existing.workspaceId, currentLayoutMode());
      return;
    }
    const clientRef = mintClientRef();
    this._pendingDispatch = { workspaceId: null, cmd, prompt, clientRef };
    this._terminalCreateRef = clientRef;
    if (!this._socket?.createWorkspace('Terminal', clientRef)) {
      this._terminalCreateRef = '';
      this._dropPendingDispatch('the terminal could not be created');
    }
  };
  private _onKBLensChat = (event: CustomEvent<{projectId:string; prompt:string}>): void => {
    this._onChatNew();
    this._newChatProject=event.detail.projectId;
    this._newChatPrompt=event.detail.prompt;
    this._newChatMemoryExcluded=true;
  };
  private _onConnectionSetupChat = (event: CustomEvent<{prompt:string}>): void => {
    this._onChatNew();
    this._newChatPrompt = event.detail.prompt;
  };
  private _onJobNew = (): void => {
    this._onChatNew();
    this._newChatForJob = true;
    this._newChatPrompt = 'Help me define a scheduled job. What should it do, when should it run, and how will we know it succeeded?';
  };
  private _onJobsOpen = (): void => {
    this._jobEditorChatId = '';
    this._newChatForJob = false;
    this._selectMainSurface('jobs');
    this._closeDrawer();
  };
  private _openUtility(view: 'connections' | 'skills' | 'memory'): void {
    this._jobEditorChatId = '';
    this._newChatForJob = false;
    this._selectMainSurface(view);
    this._closeDrawer();
  }
  private _onConnectionsOpen = (): void => this._openUtility('connections');
  @state() private _memoryReviewFolder = '';
  private _onMemoryOpen = (): void => {
    this._memoryReviewFolder = '';
    this._openUtility('memory');
  };
  private _onMemoryAddFolder = (event: Event): void => {
    const {path} = (event as CustomEvent<{path:string}>).detail;
    this._memoryReviewFolder = path;
    this._openUtility('memory');
  };
  private _onSkillsOpen = (): void => this._openUtility('skills');
  private _onChatCreated = (event: CustomEvent<{sessionId:string}>): void => {
    if (!this._newChatForJob) { this._onChatOpen(event); return; }
    this._newChatForJob = false;
    this._jobEditorChatId = event.detail.sessionId;
    this._selectMainSurface('jobs');
    this._closeDrawer();
  };
  private _onChatNewProject = (event: CustomEvent<{ projectId: string; remoteHost?: string }>): void => {
    this._onChatNew();
    this._newChatProject = event.detail.projectId;
    this._newChatRemoteHost = event.detail.remoteHost || '';
  };

  /**
   * Give up on a parked dispatch and tell the user, with their words.
   *
   * Every path that abandons a dispatch goes through here so that none of
   * them can be the silent one.
   */
  private _dropPendingDispatch(reason: string): void {
    const pending = this._pendingDispatch;
    if (!pending) return;
    this._pendingDispatch = null;
    chisoLog('home dispatch', `dropped: ${reason}`, {
      target: pending.workspaceId,
      cmd: pending.cmd,
    });
    this._dispatchAlert = {
      message: `That session did not start because ${reason}.`,
      prompt: pending.prompt,
    };
  }

  private _onHomeOpen = (e: Event): void => {
    const d = (e as CustomEvent<{ workspaceId: string; paneId: number }>).detail;
    if (!d) return;
    this._selectMainSurface(null);
    // Reveal the dock before selecting its pane.
    if (d.workspaceId && d.workspaceId !== store.attached) {
      // Hand the pane to the dock as an INPUT to its restore. Applying it from
      // out here after the fact does not work: the restore re-asserts its own
      // choice across two animation frames to beat the terminal-attach focus
      // storm, so an outside setter always loses. Measured three times before
      // the seam moved to where the decision is actually made.
      this._requestedPaneId = d.paneId;
      this._socket?.attachWithBreakpoint(d.workspaceId, currentLayoutMode());
      return;
    }
    this._onActivePane(
      new CustomEvent('pane-select', { detail: { paneId: d.paneId } }),
    );
  };

  private _onChatHistory = (): void => {
    const settings = history.state?.chisoSettings as {section:SettingsSection|null;depth:number} | undefined;
    const id = chatFromHash();
    if (id) {
      this._selectMainSurface(id, 'none', !!workLinkFromHash(id));
      void this._openWorkFromHash(id);
    } else {
      const stored = (window.history.state as Record<string, unknown> | null)?.[HISTORY_MAIN_SURFACE_KEY];
      const view = stored === 'terminal' ? null : typeof stored === 'string' && UTILITY_TITLES.has(stored) ? stored : 'new';
      this._selectMainSurface(view, 'none');
    }
    this._closeDrawer();
    this._overlayPanel = settings ? 'settings' : null;
    this._settingsOpenSection = settings?.section ?? null;
  };

  private async _openWorkFromHash(chatId: string): Promise<void> {
    const link = workLinkFromHash(chatId);
    if (!link) return;
    const intent=this._workViewIntent;
    await this.updateComplete;
    if(intent!==this._workViewIntent)return;
    const source = this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    if (source?.sessionId === chatId) await this._navigateWork(link.id, link.host, source, undefined, true, link.ownerOnly, link.goalRevision);
  }

  private _onNotificationOpen = async (event: Event, intent?:AbortController): Promise<void> => {
    if(!intent && this._overlayPanel) {
      this._workViewIntent?.abort();this._workNavigation?.abort();
      this._leaveSettings(()=>void this._onNotificationOpen(event));
      return;
    }
    const navigation=intent||this._beginWorkViewIntent();
    const current=()=>this._workViewIntentCurrent(navigation);
    if(!current())return;
    if(this._paletteProjectPanel)this._closePaletteProjectPanel();
    this._closeDrawer();
    this._closeNotificationPanel();
    const n = (event as CustomEvent<AppNotification>).detail;
    const host = n.host || '';
    if (n.workId) {
      let source = this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat');
      if (!source) {
        try {
          const response=await fetch(BASE_PATH+remoteChatPath(host,`/api/sdk-work/${encodeURIComponent(n.workId)}`).slice(1),{cache:'no-store',signal:navigation.signal});
          if(!current())return;
          if(response.ok) {
            const item=await response.json() as {ownerSessionId?:string};
            if(!current())return;
            if(item.ownerSessionId) {
              const owner=await readChatReference({sessionId:item.ownerSessionId,host},navigation.signal).catch(()=>undefined);
              if(!current())return;
              if(owner && !owner.archived) {
                await this._showChatReference({sessionId:item.ownerSessionId,host},false,navigation);
                if(!current())return;
                source=this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat');
              }
            }
          }
        } catch { if(!current())return; }
      }
      if(!current())return;
      if (source) { await this._navigateWork(n.workId,host,source,undefined,false,false,undefined,navigation); return; }
    }
    if (n.sessionId && !n.workId) { await this._showChatReference({sessionId:n.sessionId,host},false,navigation); return; }
    if(!current())return;
    const dialog = document.createElement('chiso-ui-dialog');
    dialog.label=n.workId ? 'Work item' : 'Inbox';
    dialog.size='wide';
    this._closeNotificationPanel();
    this._notificationPanelDialog=dialog;
    const close=document.createElement('chiso-ui-button'); close.textContent='Close'; close.addEventListener('click',this._closeNotificationPanel);
    dialog.addEventListener('dismiss',this._closeNotificationPanel);
    dialog.addEventListener('chat-open',event=>{this._closeNotificationPanel();void this._onChatOpen(event);});
    const panel=document.createElement('chiso-chat-coordination') as ChisoChatCoordination;
    panel.style.cssText='display:block;height:min(72dvh,var(--ui-dialog-wide-height))';
    panel.remoteHost=host;
    if(n.projectId) panel.projectId=n.projectId;
    dialog.append(close,panel,this._renderWorkBubbles('notification')); document.body.append(dialog); dialog.open=true; await panel.updateComplete;
    if(!current() || !dialog.isConnected)return;
    if (n.workId) await panel.showWorkItem(n.workId,undefined,undefined,navigation.signal);
    else if (n.repo || n.sourceId) await panel.showInbox(n.sourceId || '');
  };

  private _workNavigation?: AbortController;

  private _onWorkOpen = (event: CustomEvent<{id:string; host:string; source:ChisoSDKChat; trigger?:HTMLElement; ownerOnly?:boolean; goalRevision?:number}>): void => {
    event.preventDefault();
    const {id, host, source, trigger, ownerOnly, goalRevision} = event.detail;
    void this._navigateWork(id, host, source, trigger, false, ownerOnly, goalRevision);
  };

  private async _navigateWork(id: string, host: string, source: ChisoSDKChat, trigger?: HTMLElement, fromHash = false, ownerOnly = false, goalRevision?: number, intent?:AbortController): Promise<void> {
    if(intent && !this._workViewIntentCurrent(intent))return;
    if(this._workViewIntent!==intent)this._workViewIntent?.abort();
    this._workNavigation?.abort();
    const navigation = this._workNavigation = new AbortController();
    const sourceId = source.sessionId;
    const surface = this._sdkChatId;
    const current = () => !navigation.signal.aborted && (!intent || this._workViewIntentCurrent(intent)) && this._sdkChatId === surface && source.isConnected && source.sessionId === sourceId;
    const read = async <T>(path: string): Promise<T> => {
      const response = await fetch(BASE_PATH + remoteChatPath(host, path).slice(1), {cache:'no-store', signal:navigation.signal});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json() as T;
    };
    let item: {id:string; title:string; ownerSessionId?:string};
    try {
      item = await read(`/api/sdk-work/${encodeURIComponent(id)}`);
    } catch {
      if (current() && !ownerOnly) await source.navigateWork(id,host,undefined,undefined,trigger,goalRevision,intent?.signal||navigation.signal);
      return;
    }
    if (!current()) return;
    const ownerId = item.ownerSessionId;
    const sourceHost = source.sideMode ? source.sideRemoteHost : source.remoteHost ?? chatHost(sourceId);
    let notice: string | undefined;
    if (ownerOnly) {
      if (!ownerId) return;
      const target = {sessionId:ownerId, host};
      const owner = await readChatReference(target, navigation.signal).catch(() => undefined);
      if (current() && owner && !owner.archived) await this._showChatReference(target,fromHash,intent);
      return;
    }
    if (ownerId && (ownerId !== sourceId || host !== sourceHost)) {
      const owner = await read<SDKChat>(`/api/sdk-chats/${encodeURIComponent(ownerId)}`).catch(() => undefined);
      if (!current()) return;
      if (owner?.id === ownerId && !owner.archived) {
        this._selectMainSurface(ownerId,fromHash ? 'none' : 'push',true,intent,false,host);
        this._jobEditorChatId = '';
        this._newChatForJob = false;
        this._closeDrawer();
        await this.updateComplete;
        const destination = this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat');
        if (destination?.sessionId === ownerId && !navigation.signal.aborted && (!intent || this._workViewIntentCurrent(intent))) {
          await destination.navigateWork(item.id,host,undefined,item.title,undefined,goalRevision,intent?.signal||navigation.signal);
        }
        return;
      }
      notice = 'The owning chat is unavailable. Showing this Work item here.';
    }
    await source.navigateWork(item.id,host,notice,item.title,trigger,goalRevision,intent?.signal||navigation.signal);
  }

  private _onChatOpen = async (e: Event): Promise<void> => {
    const detail = (e as CustomEvent<{ sessionId: string; host?: string; revealConversation?: boolean }>).detail;
    if (!detail?.sessionId) return;
    e.preventDefault();
    if (detail.revealConversation) {
      await this._showChatReference({sessionId:detail.sessionId, host:detail.host || ''});
      return;
    }
    this._selectMainSurface(detail.sessionId,'push',false,undefined,false,detail.host);
    this._jobEditorChatId = '';
    this._newChatForJob = false;
    this._closeDrawer();
  };

  private async _showChatReference({sessionId, host}: ChatReferenceTarget, replace = false, intent?:AbortController) {
    if(intent && !this._workViewIntentCurrent(intent))return;
    this._workNavigation?.abort();
    const sameConversation = this._sdkChatId === sessionId && this._chatHostForSurface(sessionId) === host;
    this._selectMainSurface(sessionId,replace ? 'replace' : 'push',false,intent,false,host);
    this._jobEditorChatId = '';
    this._newChatForJob = false;
    this._closeDrawer();
    await this.updateComplete;
    if(intent && !this._workViewIntentCurrent(intent))return;
    const chat = this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    if (chat?.sessionId === sessionId && chatHost(sessionId) === host) await chat.revealConversation(sameConversation);
  }

  private _onPaletteShortcut = (event: KeyboardEvent): void => {
    if (event.key.toLowerCase() !== 'p' || event.altKey || event.shiftKey || event.isComposing || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    event.stopPropagation();
    if (hasModalBackground() || event.composedPath().some(node => node instanceof Element && node.matches('chiso-ui-menu[content][data-sheet]'))) return;
    this._openPalette('all');
  };
  private _onPaletteOpen = (event: Event): void => {
    const scope = (event as CustomEvent<{scope?:PaletteScope}>).detail?.scope;
    this._openPalette(scope === 'files' ? 'files' : 'all');
  };
  private _openPalette(scope: PaletteScope): void {
    this._workViewIntent?.abort();this._workNavigation?.abort();
    if (!this._paletteOpen) {
      let focused: Element | null = document.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      this._paletteReturnFocus = focused instanceof HTMLElement ? focused : null;
    }
    this._paletteScope = scope;
    this._paletteOpen = true;
  }
  private _onPaletteDismiss = (): void => {
    this._paletteOpen = false;
    const focus = this._paletteReturnFocus;
    this._paletteReturnFocus = null;
    void this.updateComplete.then(() => { if (focus?.isConnected) focus.focus({preventScroll:true}); });
  };
  private _onPaletteSelect = (event: CustomEvent<PaletteTarget>): void => {
    this._workViewIntent?.abort();this._workNavigation?.abort();
    const target=event.detail;
    this._paletteProjectReturnFocus = target.kind==='project' || ((target.kind==='file' || target.kind==='work') && !target.chat) ? this._paletteReturnFocus : null;
    this._paletteOpen = false;
    this._paletteReturnFocus = null;
    this._overlayPanel = null;
    void this._navigatePaletteTarget(target);
  };
  private _closePaletteProjectPanel = (): void => {
    const panel=this.renderRoot.querySelector<HTMLDialogElement>('.palette-project-panel');
    if (panel?.open) panel.close();
    this._paletteProjectPanel = null;
    const focus=this._paletteProjectReturnFocus;
    this._paletteProjectReturnFocus=null;
    void this.updateComplete.then(() => {
      const fallback=this.renderRoot.querySelector('chiso-sidebar:not([hidden]):not([inert]), chiso-title-bar.mobile-title-bar')?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-button[accessible-label="Search and launch"]');
      const sidebarToggle=this.renderRoot.querySelector<HTMLElement>('.sidebar-toggle-position chiso-ui-button');
      (focus?.isConnected ? focus : fallback || sidebarToggle)?.focus({preventScroll:true});
    });
  };
  private async _navigatePaletteTarget(target: PaletteTarget): Promise<void> {
    if (target.kind === 'action') {
      this._paletteProjectPanel = null;
      switch (target.action) {
        case 'new-chat': this._onChatNew(); return;
        case 'new-workspace': this._onOpenCreateModal(); return;
        case 'terminal': this._onTerminalOpen(); return;
        case 'jobs': this._onJobsOpen(); return;
        case 'connections': this._onConnectionsOpen(); return;
        case 'skills': this._onSkillsOpen(); return;
        case 'memory': this._onMemoryOpen(); return;
      }
    }
    if (target.kind === 'project') {
      rememberProjectHost(target.project.id,target.project.remoteHost||'');
      this._paletteProjectPanel=target.project;
      return;
    }
    let chat: SDKChat;
    if (target.kind === 'chat') {
      chat = target.chat;
    } else if (target.chat) {
      chat = target.chat;
    } else {
      this._paletteProjectPanel = target.project;
      await this.updateComplete;
      const utility=this.renderRoot.querySelector<import('./components/chiso-sdk-utility.js').ChisoSDKUtility>('.palette-project-panel chiso-sdk-utility');
      if (target.kind === 'file') await utility?.showFile(target.path);
      else await utility?.showWorkItem(target.id);
      return;
    }
    this._paletteProjectPanel = null;
    this._onChatOpen(new CustomEvent('chat-open',{detail:{sessionId:chat.id,host:chat.remoteHost||''}}));
    if (target.kind === 'chat') return;
    await this.updateComplete;
    const view=this.renderRoot.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    await view?.updateComplete;
    if (target.kind === 'file') await view?.navigateUI('file',undefined,undefined,target.path);
    else await view?.navigateWork(target.id);
  }

  private _onWorkspaceSelected = (e: CustomEvent<{ workspaceId: string }>): void => {
    this._terminalAttachTarget = e.detail.workspaceId;
    // Picking a workspace closes the drawer covering the terminal.
    this._selectMainSurface(null);
    this._closeDrawer();
    if (e.detail.workspaceId === store.attached) return;
    // Workspace switches are asynchronous (new pane list/active pane arrive
    // only after a round-trip), so there is no new-workspace pane identity to
    // compare against yet — invalidate unconditionally. See
    // docs/designs/2026-07-31-voice-input-design.md.
    voiceInputController.invalidateIfActive();
    // Do NOT call disposeAll() — workspace-scoped composite keys in
    // terminalRegistry isolate paneIds across workspaces, so old terminals
    // stay alive with their scrollback until explicitly pruned or disposed.
    if (this._connectionStatus === 'connected') this._controller?.bootstrap(e.detail.workspaceId);
  };

  /** The live <chiso-dock> element in our shadow root, or null when absent. */
  private get _dock(): ChisoDock | null {
    return (this.renderRoot as ShadowRoot).querySelector('chiso-dock')
      || (this.renderRoot as ShadowRoot).querySelector<ChisoSDKChat>('chiso-sdk-chat')?.shadowRoot?.querySelector('chiso-dock')
      || null;
  }

  private get _closeModal(): CloseConfirmationModal | null {
    return (this.renderRoot as ShadowRoot).querySelector('close-confirmation-modal');
  }

  private _onPaneRename = (e: CustomEvent<{ paneId: number; name: string }>): void => {
    this._socket?.renamePane(e.detail.paneId, e.detail.name);
  };

  private _onLayoutSave = (e: CustomEvent<{ layout: string }>): void => {
    const ws = store.attached;
    if (!ws) return;
    // Narrow (phone) has no persisted layout — it's a tab view only.
    if (currentLayoutMode() !== 'wide') return;
    this._socket?.saveLayout(ws, 'wide', e.detail.layout);
  };

  private _onLauncherAction = (e: Event): void => {
    const detail = (e as CustomEvent<{ action: LauncherAction; section?: SettingsSection }>).detail;
    const action = detail?.action;
    if (this._showReconnectOverlay && action !== 'reconnect') return;
    switch (action) {
      case 'settings':
        this._openSettings(detail?.section ?? null);
        break;
      case 'shortcuts':
      case 'about':
        this._openSettings(action);
        break;
      case 'reconnect':
        window.location.reload();
        break;
      case 'new-workspace':
        this._overlayPanel = null;
        this._onOpenCreateModal();
        break;
    }
  };

  private _openSettings(section: SettingsSection | null = null): void {
    this._workViewIntent?.abort();this._workNavigation?.abort();
    if (this._overlayPanel === 'settings') { this._navigateSettingsSection(section); return; }
    history.pushState({...history.state, chisoSettings:{section:null,depth:1}}, '');
    this._overlayPanel = 'settings';
    this._settingsOpenSection = section;
    if (section) {
      const route = {...history.state, chisoSettings:{section,depth:2}};
      if (history.state?.chisoSettings?.depth === 2) history.replaceState(route, '');
      else history.pushState(route, '');
    }
  }

  private _onSettingsHistoryBack = (event: Event): void => {
    event.stopPropagation();
    if (history.state?.chisoSettings?.depth > 1) this._navigateSettingsSection(null);
    else this._closeOverlayPanel();
  };

  private _onSettingsSection = (event: CustomEvent<{section:SettingsSection|null}>): void => {
    this._navigateSettingsSection(event.detail.section);
  };

  private _navigateSettingsSection(section: SettingsSection | null): void {
    this._settingsOpenSection = section;
    if (!section && history.state?.chisoSettings?.depth === 2) history.back();
    else if (section) {
      const route = {...history.state, chisoSettings:{section,depth:2}};
      if (history.state?.chisoSettings?.depth === 2) history.replaceState(route, '');
      else history.pushState(route, '');
    }
  }

  /** Return through our own entries before performing an action in the caller. */
  private _leaveSettings(action?: () => void): void {
    const depth = history.state?.chisoSettings?.depth;
    this._overlayPanel = null;
    if (depth) {
      if (action) window.addEventListener('popstate', () => action(), {once:true});
      history.go(-depth);
    } else action?.();
  }

  private _closeOverlayPanel = (): void => { this._leaveSettings(); };

  /**
   * Escape closes the open overlay panel.
   *
   * Until the drawer learned to get out of a panel's way, Escape on a phone
   * always had something to dismiss: the drawer parked on top. With the
   * drawer gone the panel is the only surface open, and Escape would be a
   * dead key on a modal-looking box whose other two exits (× and the
   * backdrop) are both pointer gestures — worse still on desktop, where the
   * keyboard is how the box is expected to close.
   *
   * CAPTURE phase, and the event is consumed: the page underneath is mostly
   * TERMINALS, and an Escape typed at an open panel must never also reach a
   * shell or dismiss the chat behind it. The guard is
   * the first line, so with no panel open this handler is one comparison and
   * the drawer's own popover Escape is untouched.
   */
  private _onOverlayPanelEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this._overlayPanel || this._paletteOpen || this._paletteProjectPanel) return;
    // A nested plan or popup owns Escape before the enclosing Settings surface.
    if(this._globalWorkBubbles?.expanded && e.composedPath().includes(this._globalWorkBubbles))return;
    if (hasModalBackground() || e.composedPath().some(node => node instanceof Element && node.matches('chiso-ui-menu'))) return;
    e.preventDefault();
    e.stopPropagation();
    // Async terminal removal can leave focus on the document. Use modal
    // ownership, not the event path, so Escape still dismisses only the top.
    if (!ChisoUIDialog.dismissTopModal('Settings')) this._closeOverlayPanel();
  };

  /**
   * Apply a config change from the settings surface: update the store, then
   * re-apply all three subsystems that read from config.
   *   • theme tokens  — immediate (CSS vars)
   *   • terminal config — affects new panes only (no hot-reload in v1)
   *   • keybindings  — immediate (reinstalls the global keydown handler)
   */
  private _onConfigChange = (e: Event): void => {
    const cfg = (e as CustomEvent<{ config: ResolvedConfig }>).detail?.config;
    if (!cfg) return;
    store.setConfig(cfg);
    applyThemeTokens(resolvePalette(cfg.theme.palette));
    applyChromeTokens(cfg.theme.palette);
    applyAppAppearance(cfg.theme.app, cfg.theme.mode, cfg.theme.backdrop);
    configureTerminals(cfg);
    disposeKeys?.();
    disposeKeys = installKeybindings(uiActions);
    disposeHomeToggle?.();
    disposeHomeToggle = installHomeToggle(cfg.keys.toggleHome, this._onChatNew);
    // Persist the change: debounced PATCH /api/config → server merges,
    // writes to disk, and broadcasts to all connected clients.
    patchConfig(configToGoJSON(cfg));
  };

  private _routePaneOutput(paneId: number, data: Uint8Array): void {
    // Write directly to the registry — works for ALL panes (including
    // background panes whose chiso-pane element is not in the DOM).
    terminalRegistry.write(paneId, data);
  }

}

declare global {
  interface HTMLElementTagNameMap {
    'chiso-app': ChisoApp;
  }
}

// ---------------------------------------------------------------------------
// Dev window accessors — exposed for E2E testing (config assertions)
// Guarded behind import.meta.env.DEV: never leaks store state in production.
// ---------------------------------------------------------------------------
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>)['__muxStore'] = store;

  (window as unknown as Record<string, unknown>)['__muxFirstPaneId'] = (): number | null => {
    return store.panes[0]?.paneId ?? null;
  };

  (window as unknown as Record<string, unknown>)['__muxRegistry'] = {
    peek: (paneId: number) => terminalRegistry.getTerminal(paneId),
  };
}

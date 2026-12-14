import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { withSharedContext } from './browser/client.mjs';

const baseURL = process.env.STORYBOOK_URL || 'http://127.0.0.1:6006';
let outputDir = process.env.STORYBOOK_REVIEW_DIR || new URL('../storybook-static/review-screenshots/', import.meta.url).pathname;
const mode = process.env.CHISO_BROWSER_MODE || 'shared';
if (mode === 'shared' && !process.env.STORYBOOK_REVIEW_DIR)
  throw new Error('Set STORYBOOK_REVIEW_DIR to an absolute task artifact directory');
if (!['shared', 'dedicated'].includes(mode)) throw new Error('CHISO_BROWSER_MODE must be shared or dedicated');
if (mode === 'dedicated' && !process.env.CHISO_BROWSER_DEDICATED_REASON)
  throw new Error('Dedicated Chromium requires CHISO_BROWSER_DEDICATED_REASON');
console.log(`Storybook browser: ${mode}${mode === 'dedicated' ? ` (${process.env.CHISO_BROWSER_DEDICATED_REASON})` : ''}`);
let dedicatedBrowser;
async function runCase(name, contextOptions, run) {
  if (mode === 'shared') return withSharedContext({ owner: `storybook-${name}`, contextOptions,
    artifactRoot: process.env.CHISO_BROWSER_ARTIFACTS || outputDir }, async ({ context }) => run(context));
  dedicatedBrowser ||= await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await dedicatedBrowser.newContext(contextOptions);
  try { return await run(context); } finally { await context.close(); }
}
const captures = [
  { file: 'unavailable-popout-phone.png', id: 'screens-chat--phone-removed-popout', width: 390, height: 844, ready: 'chiso-sdk-chat chiso-ui-screen-header[heading="Chat unavailable"] chiso-ui-button[accessible-label="Open in main app"]' },
  { file: 'notification-history-long-phone.png', id: 'ui-notification-history--long-drawer', width: 390, height: 844, ready: 'chiso-notification-bell chiso-ui-menu[data-sheet]' },
  { file: 'chat-unavailable-navigation-phone.png', id: 'screens-chat--phone-removed-chat', width: 390, height: 844, ready: 'chiso-sdk-chat chiso-ui-screen-header[heading="Chat unavailable"] .mobile-nav' },
  { file: 'notification-drawer-history-701.png', id: 'ui-notification-history--drawer', width: 701, height: 844, ready: 'chiso-notification-bell chiso-ui-menu[data-sheet]' },
  { file: 'notification-drawer-history-767.png', id: 'ui-notification-history--drawer', width: 767, height: 844, ready: 'chiso-notification-bell chiso-ui-menu[data-sheet]' },
  { file: 'notifications-app-navigation.png', id: 'shell-global-notification-actions--new-chat', width: 1200, height: 800, ready: 'chiso-sidebar chiso-notification-bell' },
  { file: 'notifications-drawer-390.png', id: 'shell-global-notification-actions--phone', width: 390, height: 844, ready: 'chiso-sidebar chiso-notification-bell' },
  { file: 'notifications-drawer-320.png', id: 'shell-global-notification-actions--phone', width: 320, height: 740, ready: 'chiso-sidebar chiso-notification-bell' },
  { file:'work-bubbles-collapsed.png', id:'work-floating-plans--selected', width:1440, height:1000, ready:'chiso-work-bubbles [role=button]' },
  { file:'work-bubbles-expanded.png', id:'work-floating-plans--selected', width:1440, height:1000, ready:'chiso-work-bubbles [role=button]', openBubbles:true },
  { file:'work-bubbles-phone.png', id:'work-floating-plans--phone', width:390, height:844, ready:'chiso-work-bubbles [role=button]', openBubbles:true },
  { file:'work-bubbles-narrow.png', id:'work-floating-plans--selected', width:320, height:844, ready:'chiso-work-bubbles [role=button]', openBubbles:true },
  { file:'onboarding-grid-desktop.png', id:'onboarding-agents--grid', width:1440, height:1000, ready:'chiso-agent-onboarding chiso-agent-library .grid' },
  { file:'onboarding-grid-phone.png', id:'onboarding-agents--phone-grid', width:390, height:844, ready:'chiso-agent-onboarding chiso-agent-library .grid' },
  { file:'onboarding-loading.png', id:'onboarding-agents--loading', width:1200, height:800, ready:'chiso-agent-onboarding chiso-ui-feedback[kind="loading"]' },
  { file:'onboarding-load-error.png', id:'onboarding-agents--load-failure', width:390, height:844, ready:'chiso-agent-onboarding chiso-ui-feedback[kind="error"]', readyText:'Try again' },
  { file:'markdown-preview-phone.png', id:'screens-utility--markdown-narrow', width:390, height:844, ready:'chiso-markdown-chunk[data-preview-visible] .md-h' },
  { file:'markdown-preview-767.png', id:'screens-utility--markdown-width-767', width:1280, height:900, ready:'chiso-markdown-chunk[data-preview-visible] .md-h' },
  { file:'markdown-preview-768.png', id:'screens-utility--markdown-width-768', width:1280, height:900, ready:'chiso-markdown-chunk[data-preview-visible] .md-h' },
  { file:'markdown-preview-769.png', id:'screens-utility--markdown-width-769', width:1280, height:900, ready:'chiso-markdown-chunk[data-preview-visible] .md-h' },
  { file:'markdown-preview-880.png', id:'screens-utility--markdown-width-880', width:1280, height:900, ready:'chiso-markdown-chunk[data-preview-visible] .md-h' },
  { file:'markdown-preview-wide.png', id:'screens-utility--markdown-wide', width:1440, height:1000, ready:'chiso-markdown-chunk[data-preview-visible] .md-h' },
  { file:'markdown-preview-hidden-reveal.png', id:'screens-utility--markdown-hidden-reveal', width:1280, height:900, ready:'chiso-markdown-chunk[data-preview-visible] .md-h' },
  { file:'markdown-preview-long.png', id:'screens-utility--markdown-long-document', width:1280, height:900, ready:'chiso-markdown-chunk[data-preview-visible] .md-h' },
  { file: 'notification-inline-error.png', id: 'ui-notifications--inline-error', width: 1200, height: 800, ready: 'chiso-inline-diagnostic-example [role="alert"]', noNotifications: true },
  { file: 'notification-work-only.png', id: 'ui-notifications--work-only', width: 1200, height: 800, ready: 'chiso-notification-host [data-sonner-toast][data-type="success"]' },
  { file: 'notification-work-attention.png', id: 'ui-notifications--work-attention', width: 1200, height: 800, ready: 'chiso-notification-host [data-sonner-toast][data-type="error"]' },
  { file: 'notification-work-attention-phone.png', id: 'ui-notifications--work-attention', width: 390, height: 844, ready: 'chiso-notification-host [data-sonner-toast][data-type="error"]' },
  { file: 'notification-work-history.png', id: 'ui-notification-history--work-only', width: 1200, height: 800, ready: 'chiso-notification-bell [data-notification-id]' },
  { file: 'notification-work-history-320.png', id: 'ui-notification-history--work-only', width: 320, height: 740, ready: 'chiso-notification-bell [data-notification-id]' },
  { file: 'notification-work-history-phone.png', id: 'ui-notification-history--work-only', width: 390, height: 844, ready: 'chiso-notification-bell [data-notification-id]' },
  { file: 'chat-recovery-checking.png', id: 'screens-chat--recovery-checking', width: 1200, height: 800, ready: '.activity-trigger', openActivity: true, quietController: true, noActivityErrors: true, noNotifications: true },
  { file: 'chat-recovery-reconciled.png', id: 'screens-chat--recovery-reconciled', width: 1200, height: 800, ready: 'chiso-sdk-chat .composer', quietController: true, noActivityErrors: true, noNotifications: true },
  { file: 'chat-steering-pending.png', id: 'screens-chat--human-steering-pending', width: 1200, height: 800, ready: '[aria-label="Your steering message"]', quietController: true, noActivityErrors: true },
  { file: 'chat-steering-uncertain.png', id: 'screens-chat--human-steering-uncertain', width: 1200, height: 800, ready: '[aria-label="Your steering message"]', quietController: true, noActivityErrors: true },
  { file: 'chat-steering-pending-phone.png', id: 'screens-chat--phone-human-steering-pending', width: 390, height: 844, ready: '[aria-label="Your steering message"]', quietController: true, noActivityErrors: true },
  { file: 'chat-steering-uncertain-phone.png', id: 'screens-chat--phone-human-steering-uncertain', width: 390, height: 844, ready: '[aria-label="Your steering message"]', quietController: true, noActivityErrors: true },
  { file: 'settings-remotes-recovered.png', id: 'screens-settings--remotes-recovered-transient', width: 1200, height: 800, ready: 'chiso-settings-surface', readyText: 'build-box', noNotifications: true },
  { file: 'side-chat-source-citations.png', id: 'screens-chat--side-chat-source-citations', width: 1200, height: 900, ready: 'chiso-side-chat chiso-sdk-chat .md-file-link' },
  { file: 'side-chat-source-file.png', id: 'screens-chat--side-chat-source-file', width: 1200, height: 900, ready: 'chiso-monaco-source .monaco-editor' },
  { file: 'side-chat-source-unavailable.png', id: 'screens-chat--side-chat-source-unavailable', width: 1200, height: 900, ready: 'chiso-ui-feedback[kind="error"]' },
  { file: 'side-chat-source-file-phone.png', id: 'screens-chat--phone-side-chat-source-file', width: 390, height: 844, ready: 'chiso-monaco-source .monaco-editor' },
  { file: 'theme-lab-desktop.png', id: 'foundations-theme-lab--custom-palette', width: 1200, height: 800, ready: 'chiso-ui-page-intro', readyText: 'Project workspace' },
  { file: 'tokens-layer-order.png', id: 'foundations-tokens--semantic-scale', width: 1200, height: 900, ready: 'section', readyText: 'Layer order' },
  { file: 'screen-header-desktop.png', id: 'patterns-screen-header--standard', width: 1200, height: 600, ready: 'chiso-ui-screen-header', readyText: 'Skills' },
  { file: 'screen-header-workspace.png', id: 'patterns-screen-header--with-workspace', width: 1200, height: 600, ready: 'chiso-ui-screen-header', readyText: 'New chat' },
  { file: 'screen-header-actions-desktop.png', id: 'patterns-screen-header--action-toolbar', width: 1200, height: 600, ready: 'chiso-ui-screen-header[with-actions]' },
  { file: 'screen-header-actions-phone.png', id: 'patterns-screen-header--phone-action-toolbar', width: 390, height: 844, ready: 'chiso-ui-screen-header[with-actions]' },
  { file: 'screen-header-actions-light.png', id: 'patterns-screen-header--light-action-toolbar', width: 1200, height: 600, ready: 'chiso-ui-screen-header[with-actions]' },
  { file: 'screen-header-actions-long.png', id: 'patterns-screen-header--long-action-toolbar', width: 900, height: 600, ready: 'chiso-ui-screen-header[with-actions]' },
  { file: 'screen-header-long-labels.png', id: 'patterns-screen-header--long-labels', width: 900, height: 600, ready: 'chiso-ui-screen-header', readyText: 'Scheduled jobs' },
  { file: 'action-tile-phone.png', id: 'primitives-action-tile--phone', width: 390, height: 844, ready: 'chiso-ui-action-tile' },
  { file: 'breadcrumb-phone.png', id: 'primitives-breadcrumb--phone-path', width: 390, height: 844, ready: 'chiso-ui-breadcrumb' },
  { file: 'navigation-status-desktop.png', id: 'primitives-navigation-item--descriptions-and-status', width: 1200, height: 800, ready: 'chiso-ui-nav-item' },
  { file: 'navigation-danger-desktop.png', id: 'primitives-navigation-item--danger-status', width: 1200, height: 600, ready: 'chiso-ui-nav-item[status-tone="danger"]' },
  { file: 'attachment-ready-desktop.png', id: 'components-attachment--ready', width: 1200, height: 600, ready: 'chiso-ui-attachment[state="ready"]' },
  { file: 'attachment-failed-desktop.png', id: 'components-attachment--failed', width: 1200, height: 600, ready: 'chiso-ui-attachment[state="error"]' },
  { file: 'attachment-image-desktop.png', id: 'components-attachment--image-preview', width: 1200, height: 600, ready: 'chiso-ui-attachment[preview-url]' },
  { file: 'attachment-phone.png', id: 'components-attachment--phone', width: 390, height: 844, ready: 'chiso-ui-attachment' },
  { file: 'chat-references-desktop.png', id: 'components-chat-reference--in-content', width: 900, height: 320, ready: 'chiso-chat-ref a' },
  { file: 'chat-references-phone.png', id: 'components-chat-reference--phone', width: 320, height: 580, ready: 'chiso-chat-ref a' },
  { file: 'status-badges-desktop.png', id: 'foundations-status-badge--all-states', width: 1200, height: 800, ready: 'chiso-ui-status-badge' },
  { file: 'status-inline-desktop.png', id: 'foundations-status-badge--inline-states', width: 1200, height: 600, ready: 'chiso-ui-status-badge[appearance="plain"]' },
  { file: 'status-inline-phone.png', id: 'foundations-status-badge--phone-inline-states', width: 390, height: 844, ready: 'chiso-ui-status-badge[appearance="plain"]' },
  { file: 'status-inline-light.png', id: 'foundations-status-badge--light-inline-states', width: 1200, height: 600, ready: 'chiso-ui-status-badge[appearance="plain"]' },
  { file: 'voice-bars-resting.png', id: 'components-voice-bars--resting', width: 1200, height: 600, ready: 'chiso-ui-voice-bars' },
  { file: 'voice-bars-speaking.png', id: 'components-voice-bars--speaking', width: 1200, height: 600, ready: 'chiso-ui-voice-bars' },
  { file: 'shell-feedback-desktop.png', id: 'patterns-feedback--inline-shell-error', width: 1200, height: 600, ready: 'chiso-ui-feedback[layout="inline"]' },
  { file: 'shell-feedback-phone.png', id: 'patterns-feedback--phone-inline-shell-error', width: 390, height: 844, ready: 'chiso-ui-feedback[layout="inline"]' },
  { file: 'shell-feedback-long-desktop.png', id: 'patterns-feedback--long-inline-shell-error', width: 1200, height: 600, ready: 'chiso-ui-feedback[layout="inline"]' },
  { file: 'button-links-desktop.png', id: 'foundations-actions-button--navigation-links', width: 1200, height: 600, ready: 'chiso-ui-button[href]' },
  { file: 'button-links-phone.png', id: 'foundations-actions-button--phone-navigation-links', width: 390, height: 844, ready: 'chiso-ui-button[href]' },
  { file: 'command-search-phone.png', id: 'primitives-command-search--phone-results', width: 390, height: 844, ready: 'chiso-ui-command-search' },
  { file: 'choice-picker-phone.png', id: 'components-choice-picker--phone-sheet', width: 390, height: 844, ready: 'chiso-ui-choice-picker[open]', readyText: 'GPT-6-Astra' },
  { file: 'choice-picker-beside-buttons.png', id: 'components-choice-picker--beside-buttons', width: 900, height: 400, ready: 'chiso-ui-choice-picker', readyText: 'Choose project' },
  { file: 'choice-picker-pending-summary.png', id: 'components-choice-picker--pending-summary', width: 900, height: 400, ready: 'chiso-ui-choice-picker', readyText: 'Choose an option' },
  { file: 'action-menu-phone.png', id: 'components-action-menu--phone-sheet', width: 390, height: 844, ready: 'chiso-ui-menu' },
  { file: 'menu-item-desktop.png', id: 'components-menu-item--actions', width: 1200, height: 800, ready: 'chiso-ui-menu-item', readyText: 'Remove project' },
  { file: 'sessions-add-folder-desktop.png', id: 'composites-chat-list--add-folder', width: 1200, height: 800, ready: 'chiso-project-folder-dialog .folder-row', readyText: 'web' },
  { file: 'sessions-add-folder-phone.png', id: 'composites-chat-list--phone-add-folder', width: 390, height: 844, ready: 'chiso-project-folder-dialog chiso-ui-dialog[open]' },
  { file: 'new-chat-folder-creation.png', id: 'screens-new-chat--new-folder-dialog', width: 1200, height: 800, ready: 'chiso-project-folder-dialog .folder-row.editing' },
  { file: 'chat-project-actions-phone.png', id: 'composites-chat-list--phone-project-actions', width: 390, height: 844, ready: 'chiso-ui-menu-item', readyText: 'Remove from Sessions' },
  { file: 'chat-project-error-desktop.png', id: 'composites-chat-list--project-action-error', width: 1200, height: 800, ready: 'chiso-ui-feedback[kind="error"]', readyText: 'Could not update this project. Try again.' },
  { file: 'chat-project-error-phone.png', id: 'composites-chat-list--phone-project-action-error', width: 390, height: 844, ready: 'chiso-ui-feedback[kind="error"]', readyText: 'Could not update this project. Try again.' },
  { file: 'chat-project-editor-error-phone.png', id: 'composites-chat-list--phone-edit-project-error', width: 390, height: 844, ready: 'chiso-ui-dialog[open] chiso-ui-feedback[kind="error"]', readyText: 'Could not update this project. Try again.' },
  { file: 'chat-pinned-error-phone.png', id: 'composites-chat-list--phone-pinned-action-error', width: 390, height: 844, ready: 'chiso-ui-feedback[kind="error"]', readyText: 'Could not unpin Atlas: Could not update this project. Try again.' },
  { file: 'utility-file-actions-desktop.png', id: 'screens-utility--file-open-actions', width: 1200, height: 800, ready: 'chiso-ui-menu-item', readyText: 'Download file' },
  { file: 'utility-file-actions-phone.png', id: 'screens-utility--phone-file-open-actions', width: 390, height: 844, ready: 'chiso-ui-dialog.mobile-file-actions-dialog[open]', readyText: 'Download file' },
  { file: 'utility-note-editor-desktop.png', id: 'screens-utility--note-editor', width: 1200, height: 800, ready: 'chiso-sdk-utility .page-title' },
  { file: 'utility-notes-phone.png', id: 'screens-utility--phone-notes', width: 390, height: 844, ready: 'chiso-ui-rail-row[label="Component review"]' },
  { file: 'listbox-phone.png', id: 'components-listbox--phone-sheet', width: 390, height: 844, ready: 'chiso-ui-listbox' },
  { file: 'title-bar-phone.png', id: 'composites-title-bar--mobile-workspace', width: 390, height: 844, ready: 'chiso-title-bar' },
  { file: 'dock-attention-session-desktop.png', id: 'composites-terminal-dock--attention-and-session', width: 1200, height: 700, ready: '.chiso-bell-prefix' },
  { file: 'dock-title-change-desktop.png', id: 'composites-terminal-dock--title-change-keeps-status', width: 1200, height: 700, ready: '.dv-tab', readyText: 'Renamed shell' },
  { file: 'microphone-error-desktop.png', id: 'composites-microphone-button--error-toast', width: 1200, height: 800, ready: 'chiso-mic-button' },
  { file: 'reconnect-desktop.png', id: 'patterns-reconnect-overlay--fatal', width: 1200, height: 800, ready: 'chiso-reconnect-overlay .overlay' },
  { file: 'new-chat-amplifier-desktop.png', id: 'screens-new-chat--amplifier', width: 1200, height: 800, ready: 'chiso-new-chat .agent-picker[open] chiso-ui-choice-item' },
  { file: 'new-chat-amplifier-phone.png', id: 'screens-new-chat--phone-amplifier', width: 390, height: 844, ready: 'chiso-new-chat .agent-picker[open] chiso-ui-choice-item' },
  { file: 'settings-amplifier-desktop.png', id: 'screens-settings--ai-amplifier', width: 1200, height: 800, ready: 'chiso-agent-library [data-agent="amplifier-unified"]', readyText: 'Amplifier' },
  { file: 'new-chat-desktop.png', id: 'screens-new-chat--chat', width: 1200, height: 800, ready: 'chiso-new-chat' },
  { file: 'new-chat-folder-desktop.png', id: 'screens-new-chat--folder', width: 1200, height: 800, ready: 'chiso-new-chat .composer textarea' },
  { file: 'new-chat-folder-phone.png', id: 'screens-new-chat--phone-worktree', width: 390, height: 844, ready: 'chiso-new-chat .composer textarea' },
  { file: 'new-chat-attachment-desktop.png', id: 'screens-new-chat--attachment-ready', width: 1200, height: 800, ready: 'chiso-new-chat chiso-ui-attachment[state="ready"]' },
  { file: 'new-chat-attachment-phone.png', id: 'screens-new-chat--phone-attachment', width: 390, height: 844, ready: 'chiso-new-chat chiso-ui-attachment[state="ready"]' },
  { file: 'new-chat-attachment-error.png', id: 'screens-new-chat--attachment-upload-failed', width: 1200, height: 800, ready: 'chiso-new-chat chiso-ui-attachment[state="error"]' },
  { file: 'chat-desktop.png', id: 'screens-chat--conversation', width: 1200, height: 800, ready: 'chiso-sdk-chat' },
  { file: 'chat-activity-running.png', id: 'screens-chat--activity-running', width: 1200, height: 800, ready: 'chiso-sdk-chat .activity-trigger[data-working]' },
  { file: 'chat-activity-open.png', id: 'screens-chat--activity-open', width: 1200, height: 800, ready: 'chiso-sdk-chat .activity-panel:popover-open [role=timer]' },
  { file: 'chat-activity-pending.png', id: 'screens-chat--activity-pending', width: 1200, height: 800, ready: 'chiso-sdk-chat .activity-panel:popover-open [role=timer]' },
  { file: 'chat-activity-between-turns.png', id: 'screens-chat--activity-between-turns', width: 1200, height: 800, ready: 'chiso-sdk-chat .activity-panel:popover-open .activity-goal-status' },
  { file: 'chat-goal-paused.png', id: 'screens-chat--activity-goal-paused', width: 390, height: 844, ready: '.activity-panel:popover-open .activity-goal-status', readyText: 'Goal paused' },
  { file: 'chat-goal-blocked.png', id: 'screens-chat--activity-goal-blocked', width: 320, height: 800, ready: '.activity-panel:popover-open .activity-goal-status', readyText: 'Goal blocked' },
  { file: 'chat-goal-uncertain.png', id: 'screens-chat--activity-goal-uncertain', width: 390, height: 844, ready: '.activity-panel:popover-open .activity-goal-status', readyText: 'Goal needs review' },
  { file: 'chat-goal-achieved.png', id: 'screens-chat--activity-goal-achieved', width: 1200, height: 800, ready: '.activity-panel:popover-open .activity-goal-status', readyText: 'Goal achieved' },
  { file: 'chat-work-goal-review.png', id: 'screens-chat--work-goal-review-pending', width: 390, height: 844, ready: 'chiso-sdk-chat .composer', noWorkReports: true },
  { file: 'chat-work-goal-resolved.png', id: 'screens-chat--work-goal-review-resolved', width: 390, height: 844, ready: 'chiso-sdk-chat .composer', noWorkReports: true },
  { file: 'chat-work-attention-account-changed.png', id: 'screens-chat--attention-after-account-change', width: 390, height: 844, ready: 'chiso-sdk-chat[data-account-attention-fenced]' },
  { file: 'chat-work-goal-report.png', id: 'screens-chat--goal-report-without-journal', width: 390, height: 844, ready: 'chiso-sdk-chat .composer', noWorkReports: true },
  { file: 'chat-work-plan.png', id: 'screens-chat--live-work-plan', width: 1440, height: 1000, ready: 'chiso-work-ref', noWorkReports: true },
  { file: 'chat-work-plan-popup.png', id: 'screens-chat--live-work-plan-popup', width: 1440, height: 1000, ready: '.work-plan-popup .plan-list' },
  { file: 'chat-work-plan-short-phone.png', id: 'screens-chat--short-work-plan-phone', width: 390, height: 844, ready: '.work-plan-popup .plan-list' },
  { file: 'chat-work-plan-long-phone.png', id: 'screens-chat--long-work-plan-phone', width: 360, height: 640, ready: '.work-plan-popup .plan-list' },
  { file: 'chat-work-plan-phone.png', id: 'screens-chat--live-work-plan-phone', width: 390, height: 844, ready: '.work-plan-popup .plan-list' },
  { file: 'chat-work-plan-blocked.png', id: 'screens-chat--blocked-work-plan', width: 1440, height: 1000, ready: '.work-plan-popup .plan-list' },
  { file: 'chat-work-plan-completed.png', id: 'screens-chat--completed-work-plan', width: 1440, height: 1000, ready: 'chiso-work-ref a.action' },
  { file: 'chat-work-plan-all-steps.png', id: 'screens-chat--all-steps-done-work-active', width: 1440, height: 1000, ready: '.work-plan-popup .plan-list' },
  { file: 'chat-work-plan-empty.png', id: 'screens-chat--empty-work-plan', width: 1440, height: 1000, ready: 'chiso-work-ref a.action' },
  { file: 'chat-work-owner-ambiguous.png', id: 'screens-chat--ambiguous-work-owner', width: 390, height: 844, ready: '.work-plan-popup', readyText: 'Owner chat unavailable' },
  { file: 'chat-work-plan-unavailable.png', id: 'screens-chat--unavailable-work-plan', width: 1440, height: 1000, ready: '.work-plan-popup' },
  { file: 'chat-work-plan-held.png', id: 'screens-chat--held-work-plan', width: 1440, height: 1000, ready: '.work-plan-popup .plan-list' },
  { file: 'chat-activity-phone.png', id: 'screens-chat--phone-activity-open', width: 390, height: 844, ready: 'chiso-sdk-chat .activity-panel:popover-open [role=timer]' },
  { file: 'chat-scroll-bottom.png', id: 'screens-chat--scroll-to-bottom', width: 1200, height: 700, ready: 'chiso-ui-button.scroll-bottom' },
  { file: 'chat-recovery-desktop.png', id: 'screens-chat--recovery-required', openActivity: true, readyText: 'Continue interrupted turn', noActivityErrors: true, noNotifications: true, width: 1200, height: 800, ready: '.activity-trigger' },
  { file: 'chat-recovery-phone.png', id: 'screens-chat--phone-recovery-required', openActivity: true, readyText: 'Continue interrupted turn', noActivityErrors: true, noNotifications: true, width: 390, height: 844, ready: '.activity-trigger' },
  { file: 'chat-recovery-light.png', id: 'screens-chat--light-recovery-required', openActivity: true, readyText: 'Continue interrupted turn', noActivityErrors: true, noNotifications: true, width: 1200, height: 800, ready: '.activity-trigger' },
  { file: 'chat-actionable-recovery-desktop.png', id: 'screens-chat--turn-errors-in-status-chip', width: 1200, height: 800, ready: '[data-issue-kind=attachment]', readyText: 'Retry upload', noNotifications: true },
  { file: 'chat-actionable-recovery-phone.png', id: 'screens-chat--turn-errors-in-status-chip-phone', width: 390, height: 844, ready: '[data-issue-kind=attachment]', readyText: 'Retry upload', noNotifications: true },
  { file: 'chat-attachment-desktop.png', id: 'screens-chat--file-attached', width: 1200, height: 800, ready: 'chiso-sdk-chat chiso-ui-attachment[state="ready"]' },
  { file: 'chat-attachment-phone.png', id: 'screens-chat--phone-file-attached', width: 390, height: 844, ready: 'chiso-sdk-chat chiso-ui-attachment[state="ready"]' },
  { file: 'chat-attachment-error.png', id: 'screens-chat--file-upload-failed', width: 1200, height: 800, ready: 'chiso-sdk-chat chiso-ui-attachment[state="error"]' },
  { file: 'chat-header-phone.png', id: 'screens-chat--embedded-phone-chat', width: 390, height: 844, ready: 'chiso-ui-screen-header[with-actions]' },
  { file: 'chat-header-agent-desktop.png', id: 'screens-chat--delegated-work-open', width: 1200, height: 800, ready: 'chiso-ui-screen-header[with-actions] chiso-ui-breadcrumb[slot="heading"]' },
  { file: 'jobs-desktop.png', id: 'screens-scheduled-jobs--statuses', width: 1200, height: 800, ready: 'chiso-scheduled-jobs' },
  { file: 'work-percentages-desktop.png', id: 'screens-work--plan-percentages', width: 1200, height: 900, ready: '.row-percent' },
  { file: 'work-percentages-phone.png', id: 'screens-work--plan-percentages-phone', width: 390, height: 844, ready: '.row-percent' },
  { file: 'work-percentages-narrow.png', id: 'screens-work--plan-percentages-narrow', width: 320, height: 780, ready: '.row-percent' },
  { file: 'work-actions-closed.png', id: 'screens-work--detail', width: 480, height: 800, ready: '.work-actions-trigger' },
  { file: 'work-actions-open.png', id: 'screens-work--detail-actions-open', width: 1000, height: 800, ready: '.work-actions-menu:popover-open', readyText: 'Pause goal' },
  { file: 'work-actions-open-phone.png', id: 'screens-work--detail-actions-phone', width: 320, height: 800, ready: '.work-actions-menu:popover-open', readyText: 'Pause goal' },
  { file: 'work-actions-without-goal.png', id: 'screens-work--detail-actions-without-goal', width: 390, height: 844, ready: '.work-actions-menu:popover-open', readyText: 'Mark complete' },
  { file: 'work-finished-overview.png', id: 'screens-work--finished-overview', width: 480, height: 800, ready: '.overview h3', readyText: 'Outcome' },
  { file: 'work-publication-open-phone.png', id: 'screens-work--publication-open', width: 390, height: 844, ready: '.github-panel' },
  { file: 'work-publication-linked.png', id: 'screens-work--publication-linked', width: 480, height: 800, ready: '.github-issue-link' },
  { file: 'work-sessions-dependencies.png', id: 'screens-work--sessions-with-dependencies', width: 480, height: 800, ready: '#work-tab-sessions[tab-selected]', readyText: 'Dependencies' },
  { file: 'work-session-links.png', id: 'screens-work--session-links', width: 480, height: 800, ready: 'chiso-chat-coordination[data-session-links-verified]' },
  { file: 'work-session-links-phone.png', id: 'screens-work--session-links-phone', width: 390, height: 844, ready: 'chiso-chat-coordination[data-session-links-verified]' },
  { file: 'work-narrow-detail.png', id: 'screens-work--narrow-detail', width: 320, height: 800, ready: '.overview h3', readyText: 'Outcome' },
  { file: 'jobs-phone.png', id: 'screens-scheduled-jobs--phone-statuses', width: 390, height: 844, ready: 'chiso-scheduled-jobs' },
  { file: 'skills-desktop.png', id: 'screens-skills--installed', width: 1200, height: 800, ready: 'chiso-skills' },
  { file: 'skills-phone.png', id: 'screens-skills--phone-installed', width: 390, height: 844, ready: 'chiso-skills' },
  { file: 'connections-google-desktop.png', id: 'screens-connections--google-tool-selection', width: 1200, height: 800, ready: 'chiso-connections', readyText: 'Choose a Google service' },
  { file: 'connections-google-pending-desktop.png', id: 'screens-connections--google-sign-in-pending', width: 1200, height: 800, ready: 'chiso-ui-nav-item[status-tone="info"]', readyText: 'Sign-in in progress' },
  { file: 'connections-google-pending-phone.png', id: 'screens-connections--phone-google-sign-in-pending', width: 390, height: 844, ready: 'chiso-ui-nav-item[status-tone="info"]', readyText: 'Sign-in in progress' },
  { file: 'connections-google-finish-setup-desktop.png', id: 'screens-connections--google-finish-setup', width: 1200, height: 800, ready: 'chiso-ui-nav-item[status-tone="info"]' },
  { file: 'connections-google-choose-tools-desktop.png', id: 'screens-connections--google-choose-tools', width: 1200, height: 800, ready: 'chiso-ui-nav-item[status-tone="info"]', readyText: 'Choose tools' },
  { file: 'connections-google-guide-desktop.png', id: 'screens-connections--google-manual-entry', width: 1200, height: 800, ready: 'chiso-ui-button[href]' },
  { file: 'connections-github-sign-in-desktop.png', id: 'screens-connections--git-hub-device-code', width: 1200, height: 800, ready: 'chiso-ui-button[href]' },
  { file: 'connections-microsoft-sign-in-phone.png', id: 'screens-connections--phone-microsoft-pending', width: 390, height: 844, ready: 'chiso-ui-button[href]' },
  { file: 'connections-microsoft-phone.png', id: 'screens-connections--phone-microsoft-ready', width: 390, height: 844, ready: 'chiso-connections', readyText: 'Personal Microsoft account' },
  { file: 'settings-appearance-phone.png', id: 'screens-settings--phone-appearance', width: 390, height: 844, ready: 'chiso-settings-surface', readyText: 'Appearance' },
  { file: 'settings-notifications-enabled-desktop.png', id: 'screens-settings--notifications-enabled', width: 1200, height: 800, ready: 'chiso-ui-status-badge[tone="success"]', readyText: 'Enabled' },
  { file: 'settings-notifications-blocked-phone.png', id: 'screens-settings--phone-notifications-blocked', width: 390, height: 844, ready: 'chiso-ui-feedback[kind="warning"]', readyText: 'Check again' },
  { file: 'settings-remotes-recovered-500-desktop.png', id: 'screens-settings--remotes-load-error', width: 1200, height: 800, ready: 'chiso-settings-surface', readyText: 'build-box', noNotifications: true },
  { file: 'settings-remotes-recovered-500-phone.png', id: 'screens-settings--phone-remotes-load-error', width: 390, height: 844, ready: 'chiso-settings-surface', readyText: 'build-box', noNotifications: true },
  { file: 'settings-add-host-error-phone.png', id: 'screens-settings--phone-remotes-add-error', width: 390, height: 844, ready: 'chiso-ui-feedback[kind="error"]', readyText: 'That host address could not be added.' },
  { file:'settings-runtime-menu-desktop.png', id:'screens-settings--ai-agent-runtime-menu', width:1200, height:900, ready:'chiso-ui-menu', readyText:'Force restart…' },
  { file:'settings-runtime-menu-phone.png', id:'screens-settings--phone-ai-agent-runtime-menu', width:390, height:844, ready:'chiso-ui-menu', readyText:'Force restart…' },
  { file:'settings-force-restart-desktop.png', id:'screens-settings--ai-agent-force-restart', width:1200, height:900, ready:'.confirm-force-restart', readyText:'Restart shared runtime?' },
  { file:'settings-force-restart-phone.png', id:'screens-settings--phone-ai-agent-force-restart', width:390, height:844, ready:'.confirm-force-restart', readyText:'Restart shared runtime?' },
  { file:'settings-force-restart-recovered.png', id:'screens-settings--ai-agent-force-restart-recovery', width:1200, height:900, ready:'chiso-ui-feedback[kind="success"]', readyText:'Runtime replaced · Responding' },
  { file:'settings-force-restart-error.png', id:'screens-settings--ai-agent-force-restart-error', width:390, height:844, ready:'.retry-runtime-impact', readyText:'Restart failed · Check impact again' },
  { file: 'settings-ai-error-desktop.png', id: 'screens-settings--ai-agent-scan-error', width: 1200, height: 800, ready: 'chiso-agent-library chiso-ui-feedback.recovery', readyText: 'Check the action status' },
  { file: 'agent-update-compatible.png', id: 'features-agent-library--update', width: 1200, height: 800, ready: 'chiso-agent-library .details', readyText: 'Installed version 1.2.3 · Latest version 1.2.4' },
  { file: 'agent-update-incompatible.png', id: 'features-agent-library--incompatible-update', width: 1200, height: 800, ready: 'chiso-agent-library .details', readyText: 'Update check unavailable' },
  { file: 'agent-update-incompatible-phone.png', id: 'features-agent-library--phone-incompatible-update', width: 390, height: 844, ready: 'chiso-agent-library .details', readyText: 'Update check unavailable' },
  { file: 'agent-update-failed.png', id: 'features-agent-library--update-failed', width: 1200, height: 800, ready: 'chiso-agent-library .recovery', readyText: 'Update didn’t finish' },
  { file: 'agent-update-failed-phone.png', id: 'features-agent-library--phone-update-failed', width: 390, height: 844, ready: 'chiso-agent-library .recovery', readyText: 'Update didn’t finish' },
  { file: 'agent-recovery-install.png', id: 'features-agent-library--install-failed', width: 1200, height: 800, ready: 'chiso-agent-library .recovery', readyText: 'Retry install' },
  { file: 'agent-recovery-runtime.png', id: 'features-agent-library--runtime-unavailable', width: 1200, height: 800, ready: 'chiso-agent-library .recovery', readyText: 'Repair runtime' },
  { file: 'agent-recovery-phone.png', id: 'features-agent-library--phone-recovery', width: 390, height: 844, ready: 'chiso-agent-library .recovery', readyText: 'Repair runtime' },
  { file: 'agent-recovery-setup.png', id: 'features-agent-library--finish-setup', width: 1200, height: 800, ready: 'chiso-agent-library .recovery', readyText: 'Finish setup' },
  { file: 'settings-version-error-desktop.png', id: 'screens-settings--about-check-error', width: 1200, height: 800, ready: 'chiso-ui-feedback[kind="error"]', readyText: 'Could not check the version. Try again.' },
  { file: 'project-editor-phone.png', id: 'composites-chat-list--phone-edit-project', width: 390, height: 844, ready: 'chiso-ui-dialog[open]' },
  { file: 'pane-picker-phone.png', id: 'composites-mobile-pane-picker--many-panes', width: 390, height: 844, ready: 'chiso-pane-picker .sheet:popover-open' },
  { file: 'page-chart-bar-desktop.png', id: 'composites-page-visualization--bar', width: 1000, height: 700, ready: 'chiso-blocknote-page .page-widget', readyText: 'Requests handled' },
  { file: 'page-chart-line-desktop.png', id: 'composites-page-visualization--line', width: 1000, height: 700, ready: 'chiso-blocknote-page .page-widget', readyText: 'Requests handled' },
  { file: 'page-chart-dark-document.png', id: 'composites-page-visualization--dark-document', width: 1000, height: 700, ready: 'chiso-blocknote-page .page-widget', readyText: 'Requests handled' },
  { file: 'page-chart-phone.png', id: 'composites-page-visualization--phone', width: 390, height: 844, ready: 'chiso-blocknote-page .page-widget', readyText: 'Requests handled' },
];

async function verifyActivityDismissal(context) {
  const page = await context.newPage();
  try {
    await page.goto(`${baseURL}/iframe.html?id=screens-chat--activity-dismissal&viewMode=story`);
    const trigger = page.getByRole('button', { name: 'Activity', exact: true });
    const panel = page.locator('.activity-panel:popover-open');
    const composer = page.locator('.composer textarea');
    const openGoal = panel.getByRole('button', { name: 'Open Goal' });
    await page.locator('.activity-trigger[data-working]').waitFor();
    await trigger.click();
    await panel.waitFor();
    await composer.click();
    await panel.waitFor({ state: 'hidden' });
    await trigger.click();
    await panel.waitFor();
    await openGoal.focus();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    if (!(await trigger.evaluate(element => element.getRootNode().activeElement === element))) {
      throw new Error('Escape did not restore focus to Activity');
    }
    await trigger.click();
    await openGoal.click();
    await panel.waitFor({ state: 'hidden' });
    await page.getByRole('tabpanel', { name: 'Goal', exact: true }).waitFor();
    console.log('Activity dismissal: outside click, Escape and focus, Open Goal passed');
  } finally {
    await page.close();
  }
}

await mkdir(outputDir, { recursive: true });
if (mode === 'shared') outputDir = await mkdtemp(join(outputDir, 'storybook-'));
console.log(`Storybook review artifacts: ${outputDir}`);
let outputBytes = 0;
const outputLimit = Number(process.env.CHISO_BROWSER_ARTIFACT_MIB || 256) * 1024 ** 2;
try {
  await runCase('activity-dismissal', {}, verifyActivityDismissal);
  for (const capture of captures) {
    await runCase(capture.file.replace('.png', ''), { viewport: { width: capture.width, height: capture.height }, deviceScaleFactor: 1, hasTouch: capture.width <= 430 }, async context => {
      const page = await context.newPage();
      try {
        const url = `${baseURL}/iframe.html?id=${capture.id}&viewMode=story`;
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await page.locator(capture.ready).first().waitFor({ state: 'visible', timeout: 30000 });
        if (capture.openActivity) {
          await page.locator('.activity-trigger').click();
          await page.locator('.activity-panel:popover-open').waitFor();
        }
        if (capture.openBubbles) {
          await page.locator('chiso-work-bubbles').getByRole('button', {name:/Work #/}).click();
          await page.locator('chiso-work-bubbles [role=region]:visible').first().waitFor();
        }
        if (capture.readyText) await page.getByText(capture.readyText, { exact: true }).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 30000 });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(400);
        if (capture.quietController) {
          if (await page.locator('chiso-sdk-chat .body .status,chiso-sdk-chat .body .error').count() ||
              await page.getByText(/^(Waiting for confirmation|Delivery unconfirmed|Checking the interrupted turn\.)$/).count()) {
            throw new Error(`${capture.id} rendered controller or receipt chatter in the conversation`);
          }
          if (await page.locator('chiso-sdk-chat .composer textarea').isDisabled()) {
            throw new Error(`${capture.id} disabled human input during controller recovery`);
          }
        }
        if (capture.noActivityErrors && await page.locator('.activity-errors-indicator').count()) {
          throw new Error(`${capture.id} promoted an interrupted status to a chip error`);
        }
        if (capture.noWorkReports) {
          const generated = await page.locator('chiso-sdk-chat').evaluate(chat =>
            chat.blocks.some(block => block.kind === 'work-digest') ||
            chat.transcriptRows().some(row => row.key === 'live-work-plan' || row.block.kind === 'work-digest'));
          if (generated || await page.locator('.work-charm,.work-digest').count()) {
            throw new Error(`${capture.id} created an automatic Work report`);
          }
        }
        if (capture.noNotifications) {
          const active = await page.evaluate(() => {
            return Object.keys(localStorage).filter(key => key.endsWith(':muxterm:notifications:v2')).flatMap(key => {
              const saved = JSON.parse(localStorage.getItem(key) || '{}');
              return Array.isArray(saved) ? saved : saved.rows || [];
            }).filter(row => !row.resolved);
          });
          if (active.length || await page.locator('chiso-notification-host [data-sonner-toast]').count()) {
            throw new Error(`${capture.id} promoted a recovered interruption to a notification`);
          }
        }
        await page.screenshot({ path: join(outputDir, capture.file), fullPage: true });
        outputBytes += (await stat(join(outputDir, capture.file))).size;
        if (outputBytes > outputLimit) throw new Error(`Storybook artifact limit ${outputLimit} bytes exceeded`);
        console.log(`${capture.file}: ${url}`);
      } finally {
        await page.close();
      }
    });
  }
} finally {
  await dedicatedBrowser?.close();
}

const storyBase = mode === 'shared' ? `${baseURL}/` : '../';
const links = captures.map(capture => `<li><a href="${capture.file}">${capture.file}</a> — <a href="${storyBase}iframe.html?id=${capture.id}&amp;viewMode=story">open story</a></li>`).join('\n');
await writeFile(join(outputDir, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><title>Chiso Storybook review screenshots</title><style>body{font:16px/1.5 system-ui;margin:3rem;max-width:55rem}li{margin:.5rem 0}</style><h1>Chiso Storybook review screenshots</h1><p>Captured from this artifact's Storybook build in Chromium. Screens are fixture states; live session behavior is described in the pull request.</p><ul>${links}</ul></html>\n`);

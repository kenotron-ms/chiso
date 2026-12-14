import { LitElement, css, html, nothing } from 'lit';
import { nativeLayerBlocker, containsComposed } from '../lib/native-browser-layers.js';
import { customElement, property } from 'lit/decorators.js';
import { visuallyHidden } from './visually-hidden.js';
import { sheetMotion, dismissSheet, resumeSheet, revealSheet, trackSheetViewport, popupFocusTarget } from '../lib/sheet-motion.js';

export type DialogSize = 'standard' | 'compact' | 'wide';
export type DialogPresentation = 'centered' | 'adaptive';

/** A modal shell for content owned by a feature. Native dialog provides the
 * top layer, focus containment, and Escape behavior. The feature supplies an
 * accessible label and closes itself when `dismiss` is emitted. */
@customElement('chiso-ui-dialog')
export class ChisoUIDialog extends LitElement {
  private static readonly modalStack: ChisoUIDialog[] = [];
  static hasModalAbove(surface: HTMLElement, path: EventTarget[] = []): boolean {
    const dialog = path.find((node): node is HTMLDialogElement => node instanceof HTMLDialogElement && node.matches(':modal'))
      || [...this.modalStack].reverse().find(owner => owner._dialog?.open)?._dialog;
    return !!dialog && !containsComposed(dialog, surface);
  }
  static dismissTopModal(exceptLabel = ''): boolean {
    const top = [...this.modalStack].reverse().find(owner => owner._dialog?.open);
    if (!top || top.label === exceptLabel) return false;
    if (top.dismissable) top._dismiss();
    return true;
  }
  @property({ type: Boolean, reflect: true }) open = false;
  @property({ reflect: true }) size: DialogSize = 'standard';
  @property({ reflect: true }) presentation: DialogPresentation = 'centered';
  @property() label = '';
  @property() description = '';
  @property({ type:Boolean }) dismissable = true;
  /** When set, the owner handles native Back through its browser history. */
  @property({ type:Boolean, attribute:'history-navigation' }) historyNavigation = false;
  private motionGeneration = 0;
  private stopViewport?: () => void;
  private returnFocusTarget: HTMLElement | null = null;
  private readonly phone = matchMedia('(max-width:700px)');
  private readonly viewportChanged = (): void => { this.requestUpdate(); };

  override connectedCallback(): void {
    super.connectedCallback();
    this.stopViewport = trackSheetViewport(this);
    this.phone.addEventListener('change', this.viewportChanged);
  }

  static override styles = css`
    ${sheetMotion}
    :host { display: contents; }
    dialog {
      box-sizing: border-box;
      margin: auto;
      padding: 0;
      width: min(var(--ui-dialog-width), calc(100vw - var(--ui-space-9)));
      height: min(80dvh, var(--ui-dialog-height));
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-lg);
      background: var(--ui-surface-overlay);
      background-image: var(--ui-overlay-backdrop-image);
      color: var(--ui-text);
      box-shadow: var(--ui-shadow-overlay);
      overflow: hidden;
    }
    dialog[open] { display: flex; flex-direction: column; }
    dialog:not([open]) { display: none; }
    dialog:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: 2px; }
    .a11y-description { ${visuallyHidden} }
    dialog::backdrop {
      background: var(--ui-backdrop);
      background-image: var(--ui-app-backdrop-image);
    }
    :host([size='compact']) dialog {
      width: min(var(--ui-dialog-compact-width), calc(100vw - var(--ui-space-9)));
      height: fit-content;
      max-height: min(80dvh, var(--ui-dialog-compact-max-height));
    }
    :host([size='compact']) dialog[open] { display: block; }
    :host([size='wide']) dialog {
      width: min(var(--ui-dialog-wide-width), calc(100vw - var(--ui-space-9)));
      height: min(92dvh, var(--ui-dialog-wide-height));
    }
    @media (max-width: 700px) {
      :host([presentation='adaptive']) dialog {
        width: 100vw;
        max-width: none;
        max-height: calc(var(--ui-sheet-viewport-height,100dvh) - env(safe-area-inset-top) - var(--ui-space-8));
        bottom: var(--ui-sheet-bottom,0px);
        height: fit-content;
        margin: auto 0 0;
        border-radius: var(--ui-radius-lg) var(--ui-radius-lg) 0 0;
        border-bottom: 0;
        box-shadow: var(--ui-shadow-sheet);
      }
      :host([presentation='adaptive']) dialog::before {
        content: '';
        display: block;
        width: var(--ui-control-md);
        height: var(--ui-space-2);
        margin: var(--ui-space-3) auto 0;
        border-radius: var(--ui-radius-pill);
        background: var(--ui-border);
      }
      :host([presentation='adaptive'][size='compact']) dialog {
        width: 100vw;
        max-height: calc(var(--ui-sheet-viewport-height,100dvh) - env(safe-area-inset-top) - var(--ui-space-8));
      }
    }
    ::slotted(*) { min-height: 0; }
  `;

  protected override updated(): void {
    const dialog = this._dialog;
    if (!dialog?.isConnected) return;
    dialog.toggleAttribute('data-sheet', this.presentation === 'adaptive' && this.phone.matches);
    if (this.open) {
      this.motionGeneration++;
      resumeSheet(dialog);
      if (!dialog.open) {
        const tracked = ChisoUIDialog.modalStack.includes(this);
        if (!this.historyNavigation || !tracked) this.returnFocusTarget = popupFocusTarget();
        revealSheet(dialog, () => {
          dialog.showModal();
          nativeLayerBlocker(this,true);
          if (!tracked) ChisoUIDialog.modalStack.push(this);
        });
      }
    } else if (dialog.open) {
      const generation = ++this.motionGeneration;
      void this.dismissMotion().then(() => {
        if (!this.open && generation === this.motionGeneration) this.closeDialog();
      });
    }
  }

  async dismissMotion(): Promise<void> {
    if (this._dialog?.hasAttribute('data-sheet')) await dismissSheet(this._dialog);
  }
  resumeMotion(): void {
    this.motionGeneration++;
    if (this._dialog) resumeSheet(this._dialog);
  }

  override disconnectedCallback(): void {
    this.stopViewport?.();
    this.phone.removeEventListener('change', this.viewportChanged);
    this.closeDialog();
    super.disconnectedCallback();
  }

  private closeDialog(): void {
    nativeLayerBlocker(this,false);
    const index = ChisoUIDialog.modalStack.indexOf(this);
    if (index >= 0) ChisoUIDialog.modalStack.splice(index, 1);
    if (!this._dialog?.open) return;
    this._dialog.close();
    if (this.returnFocusTarget?.isConnected) this.returnFocusTarget.focus({preventScroll:true});
  }

  private get _dialog(): HTMLDialogElement | null {
    return this.renderRoot.querySelector('dialog');
  }

  private _dismiss(): void {
    this.open = false;
    this.dispatchEvent(new CustomEvent('dismiss', { bubbles: true, composed: true }));
  }

  private _requestHistoryBack(): void {
    this.dispatchEvent(new CustomEvent('history-back', { bubbles:true, composed:true }));
  }

  private _onNativeClose(event: Event): void {
    if (event.target !== this._dialog) return;
    // Some platform requests cannot be canceled. Keep the same content while
    // its owner moves to the preceding route, reopening only if it stays live.
    if (!this.historyNavigation || !this.open || !this.isConnected) return;
    this._requestHistoryBack();
    this.requestUpdate();
  }

  private _onCancel(event: Event): void {
    if (event.target !== this._dialog) return;
    if (this.historyNavigation) {
      if (event.cancelable) { event.preventDefault(); this._requestHistoryBack(); }
      return;
    }
    event.preventDefault();
    if (this.dismissable) this._dismiss();
  }

  private _onClick(event: MouseEvent): void {
    if (this.dismissable && event.target === this._dialog) this._dismiss();
  }

  override render() {
    return html`<dialog part="surface" aria-modal="true" aria-label=${this.label || nothing} aria-describedby=${this.description ? 'dialog-desc' : nothing} @cancel=${this._onCancel} @close=${this._onNativeClose} @click=${this._onClick}>
      ${this.description ? html`<span id="dialog-desc" class="a11y-description">${this.description}</span>` : nothing}
      <slot></slot>
    </dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { 'chiso-ui-dialog': ChisoUIDialog }
}

import { LitElement, css, html, nothing } from 'lit';
import { nativeLayerBlocker } from '../lib/native-browser-layers.js';
import { inertBackground, isTopModalBackground } from '../lib/inert-background.js';
import { customElement, property } from 'lit/decorators.js';
import { subtleScrollbars } from '../lib/subtle-scrollbars.js';
import { floatPopup, type PopupReference } from '../lib/floating-popup.js';
import './menu-item.js';
import { ChisoUIDialog } from './dialog.js';
import { sheetMotion, dismissSheet, resumeSheet, trackSheetViewport, consumeOutsideGesture, popupFocusTarget, watchPopupClose, targetsAnotherPopup } from '../lib/sheet-motion.js';

/** An action menu for shared Menu Items. */
@customElement('chiso-ui-menu')
export class ChisoUIMenu extends LitElement {
  @property({type:Boolean}) content = false;
  /** Explicit drawer surfaces retain sheet layout and focus behavior. */
  @property({type:Boolean}) sheet = false;
  @property({type:Boolean,attribute:'data-sheet'}) private sheetActive = false;
  @property() label = 'Actions';
  @property({ attribute:false }) reference: PopupReference | null = null;
  @property() placement: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' = 'bottom-end';
  private stopFloating?: () => void;
  private stopCloseWatcher?: () => void;
  private stopViewport?: () => void;
  private releaseBackground?: () => void;
  popupFocusTarget: HTMLElement | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    nativeLayerBlocker(this,true);
    this.popupFocusTarget = this.reference instanceof HTMLElement ? this.reference
      : this.reference && 'contextElement' in this.reference && this.reference.contextElement instanceof HTMLElement ? this.reference.contextElement
      : this.previousElementSibling instanceof HTMLElement ? this.previousElementSibling : popupFocusTarget();
    this.stopViewport = trackSheetViewport(this);
    document.addEventListener('pointerdown', this.onOutsidePointer, true);
    document.addEventListener('keydown', this.onModalKeyDown, true);
    this.addEventListener('click', this.onSurfaceClick, true);
    this.watchClose();
  }

  private watchClose(): void {
    this.stopCloseWatcher ??= watchPopupClose(() => { this.stopCloseWatcher = undefined; this.dismiss(); });
  }

  private dismiss(): void {
    this.releaseModalBackground();
    this.dispatchEvent(new CustomEvent('menu-dismiss', { bubbles:true, composed:true, detail:{restoreFocus:true} }));
  }

  private readonly onOutsidePointer = (event: PointerEvent): void => {
    if (!this.hasAttribute('data-sheet') || event.composedPath().includes(this)) return;
    if (ChisoUIDialog.hasModalAbove(this, event.composedPath())) return;
    if (this.hasAttribute('data-closing') && targetsAnotherPopup(event, this)) return;
    consumeOutsideGesture(event);
    if (!this.hasAttribute('data-closing')) this.dismiss();
  };

  private readonly onSurfaceClick = (event: MouseEvent): void => {
    if (this.hasAttribute('data-closing')) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };

  private readonly onModalKeyDown = (event: KeyboardEvent): void => {
    if ((event.key === 'Tab' || event.key === 'Escape') && isTopModalBackground(this) && !event.composedPath().includes(this)
      && !ChisoUIDialog.hasModalAbove(this, event.composedPath())) this.onKeyDown(event);
  };

  static override styles = css`
    ${sheetMotion}
    ${subtleScrollbars}
    :host {
      box-sizing:border-box; display:block; position:absolute; z-index:var(--ui-z-menu);
      top:0; left:0;
      width:max-content; min-width:var(--ui-menu-min-width); max-width:min(var(--ui-menu-width,var(--ui-picker-width)),calc(100vw - var(--ui-space-8)));
      max-height:var(--ui-menu-max-height); overflow:auto; padding:var(--ui-space-2);
      border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg);
      background:var(--ui-surface-raised); background-image:var(--ui-overlay-backdrop-image); box-shadow:var(--ui-shadow-menu);
      color:var(--ui-text); font:var(--ui-text-sm)/1.4 var(--ui-font-sans);
      -webkit-user-select:none; user-select:none;
    }
    ::slotted([role='separator']) { display:block; height:var(--ui-divider-thickness); margin:var(--ui-space-3) var(--ui-space-2); background:var(--ui-border); }
    :host([data-sheet]) {
      position:fixed; z-index:var(--ui-z-sheet); inset:auto 0 var(--ui-sheet-bottom,0px); width:100vw; min-width:0; max-width:none;
      max-height:min(78dvh,calc(var(--ui-sheet-viewport-height,100dvh) - var(--ui-space-8)),var(--ui-dialog-height)); padding:var(--ui-space-6) var(--ui-space-6) calc(var(--ui-space-6) + env(safe-area-inset-bottom));
      border-radius:var(--ui-radius-xl) var(--ui-radius-xl) 0 0; border-bottom:0; box-shadow:var(--ui-shadow-sheet);
    }
    :host([data-sheet])::before { content:''; display:block; width:var(--ui-control-md); height:var(--ui-space-2); margin:0 auto var(--ui-space-5); border-radius:var(--ui-radius-pill); background:var(--ui-border); }
  `;

  private syncModalBackground(): void {
    if (this.content && this.sheetActive && this.isConnected && !this.hasAttribute('data-closing')) {
      this.releaseBackground ??= inertBackground(this);
      if (document.activeElement === document.body && !this.matches(':focus-within')) this.focusFirst();
    } else this.releaseModalBackground();
  }
  releaseModalBackground(): void {
    this.releaseBackground?.();
    this.releaseBackground = undefined;
  }

  override updated(changed: Map<string, unknown>): void {
    if (!this.stopFloating || changed.has('reference') || changed.has('placement') || changed.has('sheet')) {
      this.stopFloating?.();
      const reference = this.reference || this.previousElementSibling || this.parentElement;
      if (reference) this.stopFloating = floatPopup(reference, this, this.placement, 6, this.sheet ? 'always' : true);
    }
    this.syncModalBackground();
  }
  async dismissMotion(): Promise<void> {
    this.releaseModalBackground();
    this.stopCloseWatcher?.();
    this.stopCloseWatcher = undefined;
    await dismissSheet(this);
  }
  resumeMotion(): void { resumeSheet(this); this.watchClose(); this.syncModalBackground(); }
  override disconnectedCallback(): void {
    this.releaseModalBackground();
    nativeLayerBlocker(this,false);
    this.stopViewport?.();
    document.removeEventListener('pointerdown', this.onOutsidePointer, true);
    document.removeEventListener('keydown', this.onModalKeyDown, true);
    this.removeEventListener('click', this.onSurfaceClick, true);
    this.stopCloseWatcher?.();
    this.stopCloseWatcher = undefined;
    this.stopFloating?.();
    this.stopFloating = undefined;
    super.disconnectedCallback();
  }

  private items(): HTMLElement[] {
    const slot = this.renderRoot.querySelector('slot');
    return (slot?.assignedElements({ flatten:true }) ?? []).filter((element): element is HTMLElement =>
      element instanceof HTMLElement && element.tagName === 'CHISO-UI-MENU-ITEM' && !element.hasAttribute('disabled'));
  }
  focusFirst(): void { if (this.content) this.querySelector<HTMLElement>('button,chiso-ui-button,[tabindex]')?.focus(); else this.items()[0]?.focus(); }

  private onKeyDown(event: KeyboardEvent): void {
    if (this.content) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.dismiss(); }
      if (event.key === 'Tab') {
        if (event.ctrlKey && this.hasAttribute('data-sheet')) { event.preventDefault(); event.stopPropagation(); return; }
        const controls = [...this.querySelectorAll<HTMLElement>('button:not([disabled]),chiso-ui-button:not([disabled]),input:not([disabled]):not([type="hidden"]),[tabindex="0"]')];
        const current = controls.findIndex(item => event.composedPath().includes(item));
        if (this.hasAttribute('data-sheet')) {
          event.preventDefault(); controls[current < 0 ? (event.shiftKey ? controls.length - 1 : 0) : (current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
        } else if ((event.shiftKey && current === 0) || (!event.shiftKey && current === controls.length - 1)) {
          this.dispatchEvent(new CustomEvent('menu-dismiss', {bubbles:true,composed:true,detail:{restoreFocus:false}}));
        }
      }
      return;
    }
    const items = this.items();
    const path = event.composedPath();
    const current = items.findIndex(item => path.includes(item));
    let next = current;
    if (event.key === 'ArrowDown') next = (current + 1) % items.length;
    else if (event.key === 'ArrowUp') next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'Escape' || event.key === 'Tab') {
      event.stopPropagation();
      if (event.key === 'Escape') event.preventDefault();
      this.dispatchEvent(new CustomEvent('menu-dismiss', { bubbles:true, composed:true, detail:{ restoreFocus:event.key === 'Escape' } }));
      return;
    } else return;
    if (!items.length) return;
    event.preventDefault();
    items[next]?.focus();
  }

  override render() {
    return html`<div role=${this.content ? "dialog" : "menu"} aria-label=${this.label || nothing} aria-modal=${this.content && this.sheetActive ? 'true' : nothing} @keydown=${this.onKeyDown}><slot @slotchange=${this.focusFirst}></slot></div>`;
  }
}

declare global { interface HTMLElementTagNameMap { 'chiso-ui-menu': ChisoUIMenu } }

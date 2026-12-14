import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { Plus, X } from 'lucide';
import { icon } from '../lib/icons.js';
import { revealTab, scrollTabsOnWheel } from './tab-scroll.js';

export interface TabStripItem {
  id: string;
  label: string;
  title?: string;
  icon?: TemplateResult;
}

/** A closable tab row with roving focus and automatic selection on arrow keys.
 * The owner keeps tab content and persistence; this element owns tab controls. */
@customElement('chiso-ui-tab-strip')
export class ChisoUITabStrip extends LitElement {
  @property({ attribute: false }) tabs: TabStripItem[] = [];
  @property({ attribute: 'active-id' }) activeId = '';
  @property({ attribute: 'accessible-label' }) accessibleLabel = 'Tabs';

  static override styles = css`
    :host { box-sizing:border-box; display:flex; align-items:center; flex:none; gap:var(--ui-space-2); min-width:0; height:var(--ui-nav-height); padding:0 max(var(--ui-space-4),var(--wco-right-inset,0px)) 0 var(--ui-space-4); background:var(--ui-tab-strip-background,var(--ui-surface-nav)); color:var(--ui-text); font:var(--ui-text-sm) var(--ui-font-sans); }
    .viewport { position:relative; flex:1; min-width:0; height:100%; }
    .tabs { display:flex; align-items:center; height:100%; gap:var(--ui-tab-gap); overflow-x:auto; overflow-y:hidden; overscroll-behavior-inline:contain; scrollbar-width:none; }
    .tabs::-webkit-scrollbar { display:none; }
    .thumb { position:absolute; z-index:var(--ui-z-local); inset:0 auto auto 0; height:var(--ui-tab-scrollbar-height); border-radius:var(--ui-radius-pill); background:var(--ui-tab-scrollbar-color); opacity:0; pointer-events:none; touch-action:none; }
    .viewport:hover .thumb,.viewport:has(:focus-visible) .thumb,.thumb[data-dragging] { opacity:1; pointer-events:auto; }
    .tab { box-sizing:border-box; display:flex; align-items:center; flex:0 1 var(--ui-tab-max-width); min-width:var(--ui-tab-min-width); height:var(--ui-tab-height); border:1px solid transparent; border-radius:var(--ui-tab-radius); color:var(--ui-text-muted); }
    .tab.active { border-color:var(--ui-tab-selected-border); background:var(--ui-tab-selected-background); }
    .tab:not(.active):hover { background:var(--ui-tab-hover-background); }
    .tab:hover,.tab.active { color:var(--ui-text); }
    .tab.active .select { font-weight:600; }
    button { box-sizing:border-box; display:inline-flex; align-items:center; justify-content:center; flex:none; min-height:var(--ui-control-sm); padding:0; border:0; border-radius:var(--ui-radius-md); background:transparent; color:inherit; font:inherit; cursor:pointer; -webkit-user-select:none; user-select:none; }
    button:focus-visible { outline:2px solid var(--ui-focus); outline-offset:-2px; }
    .add:hover { background:var(--ui-surface-hover); }
    .select { flex:1; justify-content:flex-start; gap:var(--ui-space-4); min-width:0; min-height:0; height:100%; padding:0 var(--ui-space-3) 0 var(--ui-space-5); font-weight:500; }
    .select svg { flex:none; }
    .select span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .close { width:var(--ui-control-sm); visibility:hidden; }
    .tab.active .close,.tab:hover .close,.tab:focus-within .close { visibility:visible; }
    .add { width:var(--ui-tab-height); height:var(--ui-tab-height); }
    @media (display-mode:window-controls-overlay) { :host { -webkit-app-region:no-drag; app-region:no-drag; } }
    @media (pointer:coarse) {
      :host { --ui-tab-height:var(--ui-tab-touch-height); height:var(--ui-tab-touch-strip-height); }
      .close { width:var(--ui-control-lg); visibility:visible; }
      .thumb { display:none; }
    }
  `;

  private readonly resizeObserver = new ResizeObserver(() => this.syncThumb());
  private drag?: { x: number; scroll: number };

  override connectedCallback() {
    super.connectedCallback();
    void this.updateComplete.then(() => {
      const viewport = this.renderRoot.querySelector('.tabs');
      if (this.isConnected && viewport) this.resizeObserver.observe(viewport);
    });
  }

  override disconnectedCallback() {
    this.resizeObserver.disconnect();
    this.endThumbDrag();
    super.disconnectedCallback();
  }

  private syncThumb() {
    const tabs = this.renderRoot.querySelector<HTMLElement>('.tabs');
    const thumb = this.renderRoot.querySelector<HTMLElement>('.thumb');
    if (!tabs || !thumb) return;
    const { clientWidth, scrollWidth, scrollLeft } = tabs;
    const ratio = clientWidth / scrollWidth;
    thumb.hidden = clientWidth === 0 || ratio >= 1;
    if (!thumb.hidden) {
      thumb.style.width = `${clientWidth * ratio}px`;
      thumb.style.transform = `translateX(${scrollLeft * ratio}px)`;
    }
  }

  private onWheel(event: WheelEvent) {
    const tabs = this.renderRoot.querySelector<HTMLElement>('.tabs');
    if (tabs) scrollTabsOnWheel(tabs, event);
  }

  private onThumbDown(event: PointerEvent) {
    if (event.button !== 0 || this.drag) return;
    const tabs = this.renderRoot.querySelector<HTMLElement>('.tabs');
    if (!tabs) return;
    event.preventDefault();
    this.drag = { x:event.clientX, scroll:tabs.scrollLeft };
    const thumb = event.currentTarget as HTMLElement;
    thumb.setPointerCapture(event.pointerId);
    thumb.setAttribute('data-dragging', '');
  }

  private onThumbMove(event: PointerEvent) {
    if (!this.drag || !(event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId)) return;
    const tabs = this.renderRoot.querySelector<HTMLElement>('.tabs');
    if (tabs?.clientWidth) {
      tabs.scrollLeft = this.drag.scroll + (event.clientX - this.drag.x) * tabs.scrollWidth / tabs.clientWidth;
    }
  }

  private endThumbDrag() {
    this.drag = undefined;
    this.renderRoot?.querySelector('.thumb')?.removeAttribute('data-dragging');
  }

  private emit(name: string, id?: string) {
    this.dispatchEvent(new CustomEvent(name, { detail:id ? {id} : undefined, bubbles:true, composed:true }));
  }

  private focusTab(id: string) {
    void this.updateComplete.then(() => {
      if (!this.isConnected) return;
      for (const button of this.renderRoot.querySelectorAll<HTMLButtonElement>('button[role="tab"]')) {
        if (button.dataset.id === id) { button.focus({preventScroll:true}); this.revealActiveTab(); break; }
      }
    });
  }

  private revealActiveTab() {
    const strip = this.renderRoot.querySelector<HTMLElement>('.tabs');
    const active = strip?.querySelector('.tab.active');
    if (strip && active) revealTab(strip, active);
  }

  protected override updated(changed: PropertyValues<this>) {
    const previousTabs = changed.get('tabs');
    // Utility content updates can rebuild the array while the user is scrolling.
    const tabOrderChanged = previousTabs && (previousTabs.length !== this.tabs.length ||
      previousTabs.some((tab, index) => tab.id !== this.tabs[index]?.id));
    if (changed.has('activeId') || tabOrderChanged) this.revealActiveTab();
    this.syncThumb();
  }

  focusActiveTab() {
    if (!this.activeId) {
      void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>('.add')?.focus({preventScroll:true}));
    } else this.focusSelectedAfterChange();
  }

  private focusSelectedAfterChange() {
    window.requestAnimationFrame(() => { if (this.isConnected) this.focusTab(this.activeId); });
  }

  private onTabKeydown(event: KeyboardEvent, id: string) {
    const index = this.tabs.findIndex(tab => tab.id === id);
    if (index < 0) return;
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % this.tabs.length;
    else if (event.key === 'ArrowLeft') next = (index + this.tabs.length - 1) % this.tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = this.tabs.length - 1;
    else if (event.key === 'Delete') {
      event.preventDefault();
      this.emit('tab-close', id);
      this.focusSelectedAfterChange();
      return;
    } else return;
    event.preventDefault();
    const nextId = this.tabs[next].id;
    this.emit('tab-select', nextId);
    this.focusTab(nextId);
  }

  override render() {
    return html`<div class="viewport" @wheel=${this.onWheel}><div class="tabs" role="tablist" aria-label=${this.accessibleLabel}
      @scroll=${this.syncThumb}>
      ${this.tabs.map(tab => html`<div class="tab ${tab.id === this.activeId ? 'active' : ''}"
        @mousedown=${(event:MouseEvent) => { if (event.button === 1) event.preventDefault(); }}
        @auxclick=${(event:MouseEvent) => { if (event.button !== 1) return; event.preventDefault(); this.emit('tab-close',tab.id); this.focusSelectedAfterChange(); }}>
        <button class="select" type="button" role="tab" data-id=${tab.id} title=${tab.title || tab.label}
          aria-selected=${String(tab.id === this.activeId)} tabindex=${tab.id === this.activeId ? 0 : -1}
          @click=${() => this.emit('tab-select',tab.id)} @keydown=${(event:KeyboardEvent) => this.onTabKeydown(event,tab.id)}>
          ${tab.icon || nothing}<span>${tab.label}</span>
        </button>
        <button class="close" type="button" aria-label=${`Close ${tab.label} tab`} title=${`Close ${tab.label} tab`}
          @click=${() => { this.emit('tab-close',tab.id); this.focusSelectedAfterChange(); }}>${icon(X,{size:13})}</button>
      </div>`)}
    </div><div class="thumb" hidden aria-hidden="true"
      @pointerdown=${this.onThumbDown} @pointermove=${this.onThumbMove}
      @lostpointercapture=${this.endThumbDrag}></div></div><button class="add" type="button" aria-label="New tab" title="New tab" aria-keyshortcuts="Control+T" @click=${() => this.emit('tab-add')}>${icon(Plus,{size:17})}</button>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { 'chiso-ui-tab-strip': ChisoUITabStrip }
}

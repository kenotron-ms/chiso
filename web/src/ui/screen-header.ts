import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { type HeaderContext } from './shell-actions.js';
import './shell-actions.js';

/** Shared screen location and control row. Most screens hide it on phones,
 * where the app title bar supplies location. Active Chat controls can keep it
 * visible there without repeating the workspace section. */
@customElement('chiso-ui-screen-header')
export class ChisoUIScreenHeader extends LitElement {
  /** Only top-level screens opt into global actions; embedded/modal headers do not. */
  @property({ reflect:true }) context: HeaderContext = 'modal';
  @property({ type:Boolean, reflect:true, attribute:'below-window-chrome' }) belowWindowChrome = false;
  @property() section = '';
  @property() heading = '';
  @property() label = '';
  /** A page icon belongs to the title, independently of optional breadcrumbs. */
  @property({ type:Boolean, reflect:true, attribute:'with-title-icon' }) withTitleIcon = false;
  @property({ type:Boolean, reflect:true, attribute:'with-section-icon' }) withSectionIcon = false;
  @property({ type:Boolean, reflect:true, attribute:'with-actions' }) withActions = false;
  @property({ type:Boolean, reflect:true, attribute:'with-leading' }) withLeading = false;
  @property({ type:Boolean, reflect:true, attribute:'show-on-phone' }) showOnPhone = false;

  static override styles = css`
    :host { box-sizing:border-box; display:block; flex:none; min-width:0; width:var(--ui-screen-header-width,100%); color:var(--ui-text); font:var(--ui-text-md)/1.5 var(--ui-font-sans); }
    header { box-sizing:border-box; height:var(--ui-nav-height); display:flex; align-items:center; gap:var(--ui-screen-header-gap,var(--ui-space-4)); min-width:0; padding:0 var(--ui-screen-header-padding-right,var(--ui-space-5)) 0 var(--ui-screen-header-padding-left,var(--ui-space-6)); background:var(--ui-screen-header-background,var(--ui-surface-nav)); -webkit-user-select:none; user-select:none; cursor:default; }
    .section { display:inline-flex; align-items:center; gap:var(--ui-space-3); min-width:0; max-width:38%; overflow:hidden; white-space:nowrap; color:var(--ui-text-muted); }
    :host([with-section-icon]) .section { font-size:var(--ui-text-sm); font-weight:500; }
    .section-icon { display:flex; align-items:center; justify-content:center; flex:none; width:var(--ui-icon-xs); height:var(--ui-icon-xs); }
    slot[name='section-icon']::slotted(*) { display:flex; align-items:center; justify-content:center; width:100%; height:100%; line-height:0; }
    .section-label { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .divider { flex:none; color:var(--ui-text-muted); }
    .title-icon { display:flex; align-items:center; justify-content:center; flex:none; width:var(--ui-icon-md); height:var(--ui-icon-md); color:var(--ui-text-muted); }
    slot[name='title-icon']::slotted(*) { display:flex; align-items:center; justify-content:center; width:100%; height:100%; line-height:0; }
    .heading { display:flex; align-items:center; flex:1; min-width:0; overflow:hidden; }
    slot[name='heading'] { display:flex; align-items:center; min-width:0; overflow:hidden; }
    strong,h1 { margin:0; font:inherit; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:600; }
    slot[name='actions'] { display:flex; align-items:center; flex:none; margin-left:auto; }
    slot[name='leading'] { display:flex; align-items:center; flex:none; }
    slot[name='shell-actions'] { display:flex; align-items:center; flex:none; -webkit-app-region:no-drag; app-region:no-drag; }
    @media (max-width:767.98px) {
      :host(:not([show-on-phone])) { display:none; }
      :host([show-on-phone]) .section,:host([show-on-phone]) .divider { display:none; }
      :host([show-on-phone]) header { gap:var(--ui-space-3); padding-left:var(--ui-space-5); padding-right:var(--ui-space-5); }
      :host([show-on-phone]) header { height:calc(var(--ui-nav-height) + env(safe-area-inset-top, 0px)); padding-top:env(safe-area-inset-top, 0px); }
    }
    @media (display-mode:browser) and (max-width:767.98px) {
      :host([context='screen'][show-on-phone]:not([below-window-chrome])) header { padding-left:max(var(--ui-space-5),var(--wco-left-inset,0px)); }
    }
    @media (display-mode:window-controls-overlay) and (min-width:768px) { :host([context='screen']:not([below-window-chrome])) header,:host([context='screen']:not([below-window-chrome])) .section,:host([context='screen']:not([below-window-chrome])) .divider,:host([context='screen']:not([below-window-chrome])) .heading { -webkit-app-region:drag; app-region:drag; } }
    @media (display-mode:window-controls-overlay) and (min-width:768px) {
      /* Keep the native reservation outside the animated width. Switching
         padding when a utility opens would expose controls for the first
         animation frames. max-width also clamps changing native geometry. */
      :host([context='screen']) {
        --ui-screen-header-safe-width:calc(var(--ui-screen-header-available-width,100%) - max(0px,calc(var(--wco-right-inset,0px) - var(--ui-space-5))));
        margin-left:var(--ui-screen-header-clearance,0px);
        width:calc(min(var(--ui-screen-header-width,100%),var(--ui-screen-header-safe-width)) - var(--ui-screen-header-clearance,0px));
        max-width:calc(var(--ui-screen-header-safe-width) - var(--ui-screen-header-clearance,0px));
      }
      :host([context='screen']) header { padding-left:var(--ui-screen-header-wco-padding-left,var(--ui-screen-header-padding-left,var(--ui-space-6))); padding-right:var(--ui-screen-header-padding-right,var(--ui-space-5)); }
    }
    @media (display-mode:window-controls-overlay) { slot[name='actions'],slot[name='leading'],slot[name='actions']::slotted(*),slot[name='leading']::slotted(*),slot[name='shell-actions']::slotted(*) { -webkit-app-region:no-drag; app-region:no-drag; } }
  `;

  override render() {
    return html`<header aria-label=${this.label || nothing}>${this.withLeading ? html`<slot name="leading"></slot>` : nothing}${this.section ? html`<span class="section">${this.withSectionIcon ? html`<span class="section-icon" aria-hidden="true"><slot name="section-icon"></slot></span>` : nothing}<span class="section-label">${this.section}</span></span><span class="divider" aria-hidden="true">›</span>` : nothing}${this.withTitleIcon ? html`<span class="title-icon" aria-hidden="true"><slot name="title-icon"></slot></span>` : nothing}<span class="heading"><slot name="heading">${this.withTitleIcon ? html`<h1>${this.heading}</h1>` : html`<strong>${this.heading}</strong>`}</slot></span>${this.withActions ? html`<slot name="actions"></slot>` : nothing}${this.context === 'screen' ? html`<slot name="shell-actions"><chiso-shell-actions context="screen" .compact=${this.showOnPhone}></chiso-shell-actions></slot>` : nothing}</header>`;
  }
}

declare global { interface HTMLElementTagNameMap { 'chiso-ui-screen-header': ChisoUIScreenHeader } }

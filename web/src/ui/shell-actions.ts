import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { PanelRight, Settings, X } from 'lucide';
import { icon } from '../lib/icons.js';
import './notification-bell.js';
import '../components/chiso-chat-library.js';

export type HeaderContext = 'screen' | 'modal';

/** Shared actions stay inside their screen header. Notifications is last; only the utility
 * trigger follows it. Absent actions consume no space. */
@customElement('chiso-shell-actions')
export class ChisoShellActions extends LitElement {
  /** Global history belongs only to an explicitly opted-in top-level screen. */
  @property() context: HeaderContext = 'modal';
  @property() sessionId = '';
  @property({type:Boolean}) library = false;
  @property({type:Boolean}) utility = false;
  @property({type:Boolean}) navigation = false;
  @property({type:Boolean}) terminal = false;
  @property({type:Boolean}) utilityOpen = false;
  @property({type:Boolean}) compact = false;
  static override styles = css`
    :host { display:flex; align-items:center; gap:var(--ui-space-4); height:var(--ui-nav-height); -webkit-app-region:no-drag; app-region:no-drag; }
    .slot { display:flex; align-items:center; justify-content:center; flex:none; width:var(--ui-control-sm); }
    @media(max-width:767.98px) {
      :host { gap:var(--ui-space-1); }
      .slot { width:var(--ui-control-lg); }
    }
  `;
  override render() {
    return html`
      ${this.library ? html`<div class="slot"><chiso-chat-library .sessionId=${this.sessionId} .compact=${this.compact}></chiso-chat-library></div>` : nothing}
      ${this.terminal ? html`<div class="slot"><chiso-ui-button icon-only size="large" variant="quiet" accessible-label="Open settings" tooltip="Settings" @click=${() => this.dispatchEvent(new CustomEvent('launcher-action',{detail:{action:'settings'},bubbles:true,composed:true}))}>${icon(Settings,{size:16})}</chiso-ui-button></div>` : nothing}
      ${this.navigation ? html`<div class="slot"><chiso-ui-button variant="quiet" size="large" icon-only accessible-label="Close navigation" tooltip="Close navigation" @click=${() => this.dispatchEvent(new CustomEvent('navigation-close',{bubbles:true,composed:true}))}>${icon(X,{size:20})}</chiso-ui-button></div>` : nothing}
      ${this.context === 'screen' ? html`<div class="slot"><chiso-notification-bell .compact=${this.compact}></chiso-notification-bell></div>` : nothing}
      ${this.utility ? html`<div class="slot"><chiso-ui-button variant="quiet" size=${this.compact ? 'large' : 'small'} icon-only toggle .pressed=${this.utilityOpen} accessible-label=${this.utilityOpen ? 'Close utility pane' : 'Open utility pane'} tooltip=${this.utilityOpen ? 'Close utility pane' : 'Open utility pane'} @click=${() => this.dispatchEvent(new CustomEvent('utility-toggle',{bubbles:true,composed:true}))}>${icon(PanelRight,{size:this.compact ? 20 : 17})}</chiso-ui-button></div>` : nothing}`;
  }
}

declare global { interface HTMLElementTagNameMap { 'chiso-shell-actions': ChisoShellActions } }

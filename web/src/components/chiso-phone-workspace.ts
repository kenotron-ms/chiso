import { LitElement, css, html } from 'lit';
import { customElement } from 'lit/decorators.js';
import { openPhoneSurface } from '../lib/native-phone.js';
import '../ui/button.js';

@customElement('chiso-phone-workspace')
export class ChisoPhoneWorkspace extends LitElement {
  static override styles = css`
    :host { display:flex; flex:1; align-items:center; justify-content:center; padding:var(--ui-space-6); }
  `;
  override render() {
    return html`<chiso-ui-button @click=${()=>openPhoneSurface('termux')}>Set up Termux</chiso-ui-button>`;
  }
}

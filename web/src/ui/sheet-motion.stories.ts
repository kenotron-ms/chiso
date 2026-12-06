import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { popupPresence } from '../lib/popup-presence.js';
import './menu.js';
import './dialog.js';
import './button.js';
import './text-field.js';
import './choice-picker.js';
import './choice-item.js';
import './select-combobox.js';
import type { ChisoUIChoicePicker } from './choice-picker.js';

@customElement('chiso-sheet-motion-demo')
export class SheetMotionDemo extends LitElement {
  @property() kind = 'menu';
  @state() private open = false;
  @state() private rename = false;
  @state() private parentSaves = 0;
  @state() private result = 'Choose an action, dismiss outside, or press Escape.';
  static override styles = css`
    :host { display:block; min-height:100dvh; box-sizing:border-box; padding:var(--ui-space-7); background:var(--ui-surface-nav); color:var(--ui-text); font:var(--ui-text-md)/1.5 var(--ui-font-sans); }
    .content { padding:var(--ui-space-6); display:grid; gap:var(--ui-space-5); }
  `;
  private close(result = 'Dismissed'): void {
    this.open = false;
    this.rename = false;
    this.result = result;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('#trigger')?.focus());
  }
  override render() {
    if (this.kind === 'nested') return html`<chiso-ui-dialog open presentation="adaptive" size="compact" label="Sheet containing a picker"><div class="content">
      <h2>Sheet containing a picker</h2>
      <chiso-ui-button @click=${() => this.parentSaves++}>Save parent (${this.parentSaves})</chiso-ui-button>
      <chiso-ui-choice-picker label="Options" summary="Choose"><chiso-ui-choice-item label="One" @click=${(event: Event) => (event.currentTarget as HTMLElement).closest<ChisoUIChoicePicker>('chiso-ui-choice-picker')?.close(true)}></chiso-ui-choice-item></chiso-ui-choice-picker>
    </div></chiso-ui-dialog>`;
    if (this.kind === 'choice') return html`<chiso-ui-choice-picker label="Model" summary="Standard">
      <chiso-ui-choice-item label="Standard" @click=${(event: Event) => (event.currentTarget as HTMLElement).closest<ChisoUIChoicePicker>('chiso-ui-choice-picker')?.close(true)}></chiso-ui-choice-item>
      <chiso-ui-choice-item label="Detailed" @click=${(event: Event) => (event.currentTarget as HTMLElement).closest<ChisoUIChoicePicker>('chiso-ui-choice-picker')?.close(true)}></chiso-ui-choice-item>
    </chiso-ui-choice-picker>`;
    if (this.kind === 'listbox') return html`<chiso-ui-select-combobox label="Project" value="notes" .options=${[{value:'notes',label:'Notes'},{value:'code',label:'Code'}]}></chiso-ui-select-combobox>`;
    return html`
      <chiso-ui-button id="trigger" variant="secondary" @click=${() => { this.open = !this.open; }}>Open ${this.kind === 'dialog' ? 'sheet' : 'actions'}</chiso-ui-button>
      <p role="status">${this.result}</p>
      <p>Use a narrow viewport for the bottom sheet. Resize while open and try reduced motion.</p>
      <chiso-ui-button variant="quiet" @click=${() => { this.open = true; setTimeout(() => { this.open = false; setTimeout(() => { this.open = true; }, 40); }, 40); }}>Rapid open / close / reopen</chiso-ui-button>
      ${popupPresence(this.open && this.kind !== 'dialog' ? html`<chiso-ui-menu label="Chat actions" .reference=${this.renderRoot.querySelector('#trigger')} @menu-dismiss=${() => this.close()}>
        <chiso-ui-menu-item @click=${() => { if (this.kind.startsWith('menu-dialog')) { this.open = false; this.rename = true; } else this.close('Renamed'); }}>Rename chat</chiso-ui-menu-item>
        <chiso-ui-menu-item @click=${() => this.close('Archived')}>Archive chat</chiso-ui-menu-item>
        <chiso-ui-menu-item @click=${() => this.close('Restored')}>Restore chat</chiso-ui-menu-item>
      </chiso-ui-menu>` : nothing)}
      ${popupPresence(this.rename || this.open && this.kind === 'dialog' ? html`<chiso-ui-dialog open .presentation=${this.kind === 'menu-dialog-centered' ? 'centered' : 'adaptive'} size="compact" label="Rename chat" @dismiss=${() => this.close()}>
        <div class="content"><h2>Rename chat</h2><chiso-ui-text-field label="Chat name" value="Sheet motion"></chiso-ui-text-field><chiso-ui-button @click=${() => this.close('Saved')}>Save</chiso-ui-button></div>
      </chiso-ui-dialog>` : nothing)}
    `;
  }
}

const meta = { title:'Components/Sheet Motion', parameters:{layout:'fullscreen'}, render:({kind}) => html`<chiso-sheet-motion-demo .kind=${kind}></chiso-sheet-motion-demo>`, args:{kind:'menu'} } satisfies Meta<{kind:string}>;
export default meta;
type Story = StoryObj<{kind:string}>;
export const DesktopMenu: Story = {};
export const PhoneMenu: Story = { globals:{viewport:{value:'phone390',isRotated:false}} };
export const AdaptiveDialog: Story = { args:{kind:'dialog'}, globals:{viewport:{value:'phone390',isRotated:false}} };
export const MenuToDialog: Story = { args:{kind:'menu-dialog'}, globals:{viewport:{value:'phone390',isRotated:false}} };
export const MenuToCenteredDialog: Story = { args:{kind:'menu-dialog-centered'}, globals:{viewport:{value:'phone390',isRotated:false}} };
export const PickerInsideDialog: Story = { args:{kind:'nested'}, globals:{viewport:{value:'phone390',isRotated:false}} };
export const ChoiceSheet: Story = { args:{kind:'choice'}, globals:{viewport:{value:'phone390',isRotated:false}} };
export const ListboxSheet: Story = { args:{kind:'listbox'}, globals:{viewport:{value:'phone390',isRotated:false}} };
export const ReducedMotion: Story = { ...PhoneMenu, parameters:{docs:{description:{story:'Enable prefers-reduced-motion in the browser. Open, dismiss, and rapidly reverse: the sheet and backdrop change immediately.'}}} };

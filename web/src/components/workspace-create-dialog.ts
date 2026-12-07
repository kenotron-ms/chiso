import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { ChisoUIDialog } from '../ui/dialog.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import '../ui/dialog.js';
import '../ui/text-field.js';
import '../ui/button.js';
import '../ui/feedback.js';

/** Workspace creation UI. The app owns the sessiond request and result. */
@customElement('chiso-workspace-create-dialog')
export class ChisoWorkspaceCreateDialog extends LitElement {
  @property({ type:Boolean }) open = false;
  @property({ type:Boolean }) busy = false;
  @property({ type:Boolean }) connecting = false;
  @property() error = '';
  @state() private name = '';

  static styles = css`
    :host { display:contents; }
    .content { box-sizing:border-box; display:grid; gap:var(--ui-space-6); width:100%; padding:var(--ui-space-7); color:var(--ui-text); font:var(--ui-text-md)/1.4 var(--ui-font-sans); }
    h2 { margin:0; font-size:var(--ui-text-xl); line-height:1.3; }
    .actions { display:flex; justify-content:flex-end; gap:var(--ui-space-3); }
    @media(max-width:700px) { .content { padding:var(--ui-space-6) var(--ui-space-6) calc(var(--ui-space-6) + env(safe-area-inset-bottom)); } }
  `;

  override updated(changed: Map<PropertyKey,unknown>): void {
    if (!this.open || !changed.has('open')) return;
    void this.renderRoot.querySelector<ChisoUIDialog>('chiso-ui-dialog')?.updateComplete.then(() => {
      this.renderRoot.querySelector<ChisoUITextField>('chiso-ui-text-field')?.focus();
    });
  }
  private cancel(): void {
    if (this.busy) return;
    this.dispatchEvent(new CustomEvent('workspace-create-cancel',{bubbles:true,composed:true}));
  }
  private submit(): void {
    const field = this.renderRoot.querySelector<ChisoUITextField>('chiso-ui-text-field');
    const name = (field?.liveValue ?? this.name).trim();
    if (!name || this.busy || this.connecting) return;
    this.dispatchEvent(new CustomEvent('workspace-create-submit',{detail:{name},bubbles:true,composed:true}));
  }
  private onNameKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    this.submit();
  }
  override render() {
    return html`<chiso-ui-dialog .open=${this.open} .dismissable=${!this.busy} size="compact" presentation="adaptive" label="New workspace" @dismiss=${this.cancel}>
      <div class="content">
        <h2>New workspace</h2>
        ${this.connecting ? html`<chiso-ui-feedback kind="loading" compact>Connecting to the terminal… You can cancel this request.</chiso-ui-feedback>` : this.error ? html`<chiso-ui-feedback kind="error" compact>${this.error}</chiso-ui-feedback>` : nothing}
        <chiso-ui-text-field aria-label="Workspace name" placeholder="Workspace name" .value=${this.name} ?disabled=${this.busy || this.connecting}
          @input=${(event:Event) => { this.name=(event.target as ChisoUITextField).value; }} @keydown=${this.onNameKeyDown}></chiso-ui-text-field>
        <div class="actions">
          <chiso-ui-button variant="quiet" ?disabled=${this.busy} @click=${this.cancel}>Cancel</chiso-ui-button>
          <chiso-ui-button variant="primary" ?busy=${this.busy} ?disabled=${!this.name.trim() || this.connecting} @click=${this.submit}>${this.busy ? 'Creating…' : 'Create'}</chiso-ui-button>
        </div>
      </div>
    </chiso-ui-dialog>`;
  }
}

declare global { interface HTMLElementTagNameMap { 'chiso-workspace-create-dialog': ChisoWorkspaceCreateDialog } }

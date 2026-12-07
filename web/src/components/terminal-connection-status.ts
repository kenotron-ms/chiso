import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import '../ui/button.js';

/** Connection feedback belongs to the terminal, leaving navigation usable. */
@customElement('chiso-terminal-connection-status')
export class ChisoTerminalConnectionStatus extends LitElement {
  @property() phase: 'retrying' | 'waiting' | 'offline' = 'retrying';
  @property({type: Number}) nextAttemptAt = 0;
  @property() message = '';
  @property() detail = '';
  @property({type: Boolean}) fatal = false;
  @state() private now = Date.now();
  private timer?: ReturnType<typeof setInterval>;

  override connectedCallback() {
    super.connectedCallback();
    this.timer = setInterval(() => { this.now = Date.now(); }, 1000);
  }
  override disconnectedCallback() {
    clearInterval(this.timer);
    super.disconnectedCallback();
  }
  static styles = css`
    :host { display:block; flex:none; }
    .status { display:flex; align-items:center; flex-wrap:wrap; gap:var(--ui-space-4);
      padding:var(--ui-space-4) var(--ui-space-6); border-bottom:1px solid var(--ui-border);
      color:var(--ui-text-muted); background:var(--ui-surface-raised);
      font:var(--ui-text-sm) var(--ui-font-sans); }
    @media (min-width:768px) {
      .status { padding-left:calc(var(--ui-space-6) + var(--ui-control-md) + var(--ui-space-4)); }
    }
    p { margin:0; flex:1; min-width:12em; }
    details { flex-basis:100%; }
    pre { white-space:pre-wrap; overflow-wrap:anywhere; font:inherit; user-select:text; }
  `;
  override render() {
    const headline = this.message || (this.phase === 'offline' ? 'Terminal is offline.'
      : this.phase === 'waiting' ? `Terminal disconnected. Retrying in ${Math.max(0, Math.ceil((this.nextAttemptAt-this.now)/1000))}s.`
      : 'Connecting terminal…');
    return html`<section class="status" aria-label="Terminal connection">
      <p role="status">${headline}</p>
      <chiso-ui-button size="small" @click=${() => this.dispatchEvent(new CustomEvent('retry-now'))}>Retry now</chiso-ui-button>
      ${this.fatal && this.detail ? html`<details><summary>Connection details</summary><pre>${this.detail}</pre></details>` : nothing}
    </section>`;
  }
}

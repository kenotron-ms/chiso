import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { DEFAULT_RESOLVED_CONFIG, type ResolvedConfig } from '../lib/config.js';
import { completeAgentOnboarding } from '../lib/agent-onboarding.js';
import { store } from '../state.js';
import { providerOnlyUI, openPhoneSurface, phoneSurfacesAvailable } from '../lib/native-phone.js';
import './chiso-agent-library.js';
import './chiso-provider-settings.js';
import '../ui/button.js';
import '../ui/feedback.js';

/** First launch hosts the same agent grid and setup dialogs as AI settings. */
@customElement('chiso-agent-onboarding')
export class ChisoAgentOnboarding extends LitElement {
  @property({attribute:false}) config:ResolvedConfig = DEFAULT_RESOLVED_CONFIG;
  @property({type:Boolean}) providerOnly = providerOnlyUI();
  @property({type:Boolean}) loading = false;
  @property() loadError = '';
  @state() private saving = false;
  @state() private error = '';

  static override styles = css`
    :host { display:flex; flex-direction:column; width:100%; height:100%; min-height:0; color:var(--ui-text); background:var(--ui-surface-base); }
    header { flex:none; padding:calc(var(--ui-space-6) + env(safe-area-inset-top,0px)) var(--ui-space-8) var(--ui-space-6); border-bottom:var(--ui-divider-thickness) solid var(--ui-border); font-weight:600; padding-inline-start:max(var(--ui-space-8),var(--wco-left-inset,0px)); }
    main { flex:1; min-height:0; overflow:auto; padding:var(--ui-space-10) var(--ui-space-8); }
    .library { max-width:var(--ui-agent-library-width); margin-inline:auto; }
    .loading { display:flex; align-items:center; justify-content:center; }
    footer { flex:none; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--ui-space-5); padding:var(--ui-space-5) var(--ui-space-8) calc(var(--ui-space-5) + env(safe-area-inset-bottom,0px)); border-top:var(--ui-divider-thickness) solid var(--ui-border); }
    footer p { margin:0; color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    footer chiso-ui-feedback { flex-basis:100%; }
    @media(max-width:500px) { header,footer { padding-inline:var(--ui-space-6); } main { padding:var(--ui-space-8) var(--ui-space-6); } header { padding-inline-start:max(var(--ui-space-6),var(--wco-left-inset,0px)); } }
  `;

  private async skip():Promise<void> {
    if (this.saving) return;
    this.saving=true; this.error='';
    const before=store.config;
    try {
      const config=await completeAgentOnboarding();
      this.dispatchEvent(new CustomEvent('onboarding-complete',{detail:{config,before},bubbles:true,composed:true}));
    } catch(error) { this.error=error instanceof Error ? error.message : 'Couldn’t save setup'; }
    finally { this.saving=false; }
  }

  override render() {
    return html`<header>${this.providerOnly ? 'Set up providers' : 'Welcome to Chiso'}</header>
      <main class=${this.loading ? 'loading' : ''}>
        ${this.loading ? html`<chiso-ui-feedback kind=${this.loadError ? 'error' : 'loading'}>${this.loadError || 'Getting ready…'}${this.loadError ? html`<chiso-ui-button slot="action" @click=${()=>this.dispatchEvent(new CustomEvent('onboarding-retry',{bubbles:true,composed:true}))}>Try again</chiso-ui-button>` : ''}</chiso-ui-feedback>`
          : html`<div class="library"><chiso-provider-settings .providerOnly=${this.providerOnly} .config=${this.config} ?onboarding=${this.providerOnly}></chiso-provider-settings>${phoneSurfacesAvailable() ? html`<chiso-ui-button variant="quiet" @click=${()=>openPhoneSurface('termux')}>Set up Termux</chiso-ui-button>` : ''}${this.providerOnly ? '' : html`<chiso-agent-library onboarding .config=${this.config}></chiso-agent-library>`}</div>`}
      </main>
      ${this.loading ? html`<footer><chiso-ui-button variant="quiet" @click=${()=>this.dispatchEvent(new CustomEvent('onboarding-terminal',{bubbles:true,composed:true}))}>${this.providerOnly ? 'Set up Termux' : 'Use terminal'}</chiso-ui-button></footer>` : html`<footer>
        ${this.error ? html`<chiso-ui-feedback kind="error" local>${this.error}<chiso-ui-button slot="action" variant="quiet" @click=${()=>this.dispatchEvent(new CustomEvent('onboarding-terminal',{bubbles:true,composed:true}))}>${this.providerOnly ? 'Set up Termux' : 'Use terminal'}</chiso-ui-button></chiso-ui-feedback>` : ''}
        <chiso-ui-button variant="quiet" ?disabled=${this.saving} @click=${()=>void this.skip()}>${this.saving ? 'Saving…' : 'Skip for now'}</chiso-ui-button>
        ${this.providerOnly ? '' : html`<p>More agents in AI settings</p>`}
      </footer>`}`;
  }
}

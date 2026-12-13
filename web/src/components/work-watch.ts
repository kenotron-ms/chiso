import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { Eye, EyeOff } from 'lucide';
import { icon } from '../lib/icons.js';
import { bubbleKey, migrateBubbleSelections, selectedBubbles, showWorkBubble, workBubbleChange } from '../lib/work-bubbles.js';
import { subscribeWorkSnapshot } from '../lib/work-snapshot.js';
import '../ui/button.js';

/** A view of the existing scoped selection, shared by every Work entry point. */
@customElement('chiso-work-watch')
export class ChisoWorkWatch extends LitElement {
  static override shadowRootOptions:ShadowRootInit={mode:'open',delegatesFocus:true};
  override focus(options?:FocusOptions) {this.renderRoot.querySelector<HTMLElement>('chiso-ui-button')?.focus(options);}
  @property() hostId='';
  @property() projectId='';
  @property() workId='';
  @property({type:Boolean}) text=false;
  @property({attribute:false}) scopeIsCurrent?:()=>boolean;
  @state() private selected=false;
  @state() private available=false;
  @state() private pending=false;
  @state() private error='';
  private scope='';
  private key='';
  private namespace='';
  private stop?:()=>void;
  static override styles=css`
    :host([hidden]) { display:none; }
    :host { display:inline-flex; align-items:center; max-width:100%; }
    chiso-ui-button::part(button) { min-height:var(--ui-control-lg); }
    .error { color:var(--ui-danger); font-size:var(--ui-text-sm); overflow-wrap:anywhere; }
  `;
  override connectedCallback() { super.connectedCallback(); window.addEventListener(workBubbleChange,this.changed); }
  override disconnectedCallback() { this.stop?.();this.stop=undefined;this.scope='';window.removeEventListener(workBubbleChange,this.changed);super.disconnectedCallback(); }
  protected override updated() {
    this.tabIndex=this.available && !this.pending ? 0 : -1;
    const scope=JSON.stringify([this.hostId,this.projectId,this.workId]);
    if(scope===this.scope)return;
    this.stop?.();this.scope=scope;this.key='';this.available=false;this.selected=false;this.error='';
    this.stop=subscribeWorkSnapshot(this.hostId,(items,_fresh,namespace)=>{
      this.key=items && namespace && items.some(item=>item.id===this.workId) ? bubbleKey(this.hostId,this.projectId,namespace) : '';
      if(items && namespace)migrateBubbleSelections(this.hostId,namespace,items);
      this.namespace=this.key ? namespace : '';
      this.available=!!this.key;this.changed();
    });
  }
  private readonly changed=()=>{this.selected=!!this.key && selectedBubbles(this.key).includes(this.workId);};
  private async toggle() {
    if(!this.available || this.pending)return;
    const scope=this.scope, selected=!this.selected, namespace=this.namespace;
    const parentScope=this.scopeIsCurrent;
    const stillCurrent=parentScope || (()=>this.isConnected && this.scope===scope);
    this.pending=true;this.error='';
    try {
      await showWorkBubble(this.hostId,this.projectId,this.workId,selected,stillCurrent,namespace);
      this.dispatchEvent(new CustomEvent('work-watch-applied',{bubbles:true,composed:true,detail:{watched:selected}}));
    } catch(error) { if(this.scope===scope)this.error=error instanceof Error ? error.message : String(error); }
    finally {this.pending=false;}
  }
  override render() {
    const label=this.selected ? 'Unwatch Work' : 'Watch Work';
    return html`<chiso-ui-button variant="quiet" size=${this.text ? 'small' : 'large'} ?icon-only=${!this.text} toggle ?pressed=${this.selected} accessible-label=${label} tooltip=${this.available ? label : 'Work is unavailable'} ?disabled=${!this.available} ?busy=${this.pending} @click=${()=>void this.toggle()}>${icon(this.selected ? EyeOff : Eye,{size:18})}${this.text ? label : nothing}</chiso-ui-button>${this.error ? html`<span class="error" role="alert">${this.error}</span>` : nothing}`;
  }
}

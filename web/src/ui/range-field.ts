import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';

/** A labelled native range input with a consistent value and endpoint layout. */
@customElement('chiso-ui-range-field')
export class ChisoUIRangeField extends LitElement {
  @property() label = '';
  @property({ attribute:'accessible-label' }) accessibleLabel = '';
  @property({ attribute:false }) valueLabels: string[] = [];
  @property() unit = '';
  @property({ type:Boolean, attribute:'hide-value', reflect:true }) hideValue = false;
  @property({ attribute:'min-label' }) minLabel = '';
  @property({ attribute:'max-label' }) maxLabel = '';
  @property({ type:Number }) min = 0;
  @property({ type:Number }) max = 100;
  @property({ type:Number }) step = 1;
  @property({ type:Number }) value = 0;
  @property({ type:Boolean, reflect:true }) disabled = false;
  @property({ reflect:true }) appearance: 'standard' | 'magic' = 'standard';
  @property({ reflect:true }) layout: 'stacked' | 'inline' = 'stacked';

  static override styles = css`
    :host { display:block; box-sizing:border-box; min-width:0; padding:var(--ui-space-3) var(--ui-space-5) var(--ui-space-5); color:var(--ui-text); font:var(--ui-text-sm)/1.4 var(--ui-font-sans); }
    :host([disabled]) { opacity:.55; }
    :host([appearance='magic']) input { appearance:none; background:transparent; }
    :host([appearance='magic']) input::-webkit-slider-runnable-track { height:var(--ui-space-5); border-radius:var(--ui-radius-pill); background:linear-gradient(90deg,var(--ui-agent-magic-start) 0%,var(--ui-agent-magic-end) var(--ui-range-fill),var(--ui-border) var(--ui-range-fill),var(--ui-border) 100%); box-shadow:0 0 var(--ui-space-5) color-mix(in srgb,var(--ui-agent-magic-start) 25%,transparent); }
    :host([appearance='magic']) input::-moz-range-track { height:var(--ui-space-5); border-radius:var(--ui-radius-pill); background:linear-gradient(90deg,var(--ui-agent-magic-start) 0%,var(--ui-agent-magic-end) var(--ui-range-fill),var(--ui-border) var(--ui-range-fill),var(--ui-border) 100%); }
    :host([appearance='magic']) input::-webkit-slider-thumb { appearance:none; width:var(--ui-space-8); height:var(--ui-space-8); margin-top:calc(-1 * var(--ui-space-4)); border:var(--ui-space-1) solid var(--ui-agent-magic-start); border-radius:var(--ui-radius-pill); background:var(--ui-agent-sticker-paper); box-shadow:var(--ui-shadow-control); }
    :host([appearance='magic']) input::-moz-range-thumb { width:var(--ui-space-8); height:var(--ui-space-8); border:var(--ui-space-1) solid var(--ui-agent-magic-start); border-radius:var(--ui-radius-pill); background:var(--ui-agent-sticker-paper); }
    .field { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; column-gap:var(--ui-space-4); }
    .label { color:var(--ui-text); font-weight:600; }
    .value { text-align:right; font-variant-numeric:tabular-nums; font-weight:600; }
    input { grid-column:1/-1; box-sizing:border-box; width:100%; min-height:var(--ui-control-md); margin:var(--ui-space-2) 0 0; padding:0; accent-color:var(--ui-accent); cursor:pointer; }
    input:disabled { cursor:default; }
    input:focus-visible { outline:2px solid var(--ui-focus); outline-offset:2px; border-radius:var(--ui-radius-sm); }
    .ends { grid-column:1/-1; display:flex; justify-content:space-between; gap:var(--ui-space-4); color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .ends:empty { display:none; }
    :host([hide-value]) .ends { margin-top:var(--ui-space-3); }
    :host([layout='inline']) { padding:var(--ui-space-3) var(--ui-space-5); }
    :host([layout='inline']) .field { grid-template-columns:var(--ui-row-touch) minmax(0,1fr) auto; gap:var(--ui-space-5); }
    :host([layout='inline']) .label { color:var(--ui-text-muted); font-weight:400; }
    :host([layout='inline']) input { grid-column:2; margin:0; }
    :host([layout='inline']) .value { grid-column:3; min-width:var(--ui-control-sm); }
    :host([layout='inline']) .ends { grid-column:2; }
    @media(max-width:700px) {
      :host([layout='inline']) .field { grid-template-columns:minmax(0,1fr) auto; gap:var(--ui-space-2); }
      :host([layout='inline']) input, :host([layout='inline']) .ends { grid-column:1/-1; }
      :host([layout='inline']) .value { grid-column:2; min-width:0; }
    }
  `;

  override focus(options?: FocusOptions): void { this.renderRoot.querySelector('input')?.focus(options); }

  private updateValue(event: Event): void {
    event.stopPropagation();
    this.value = Number((event.target as HTMLInputElement).value);
    this.dispatchEvent(new CustomEvent(event.type, { detail:{ value:this.value }, bubbles:true, composed:true }));
  }

  override render() {
    const labelIndex = Math.round((this.value - this.min) / this.step);
    const displayValue = this.valueLabels[labelIndex] ?? `${this.value}${this.unit}`;
    return html`<div class="field">
      <span class="label">${this.label}</span>
      ${this.hideValue ? nothing : html`<span class="value">${displayValue}</span>`}
      <input type="range" aria-label=${this.accessibleLabel || this.label || nothing}
        style=${`--ui-range-fill:${this.max===this.min?0:Math.max(0,Math.min(100,(this.value-this.min)/(this.max-this.min)*100))}%`}
        aria-valuetext=${this.valueLabels.length ? displayValue : nothing} min=${this.min} max=${this.max} step=${this.step}
        .value=${String(this.value)} ?disabled=${this.disabled}
        @input=${this.updateValue} @change=${this.updateValue}>
      ${this.minLabel || this.maxLabel ? html`<div class="ends"><span>${this.minLabel}</span><span>${this.maxLabel}</span></div>` : nothing}
    </div>`;
  }
}

declare global { interface HTMLElementTagNameMap { 'chiso-ui-range-field': ChisoUIRangeField } }

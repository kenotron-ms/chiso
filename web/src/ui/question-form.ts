import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { parseMarkdown } from '../lib/markdown-stream.js';
import { renderSegments, type MdLinkPolicy } from '../lib/markdown-view.js';

export type QuestionPrompt = { id:string; header:string; question:string; isOther:boolean; isSecret:boolean; multiple?:boolean; distinguishChoice?:boolean; options:{label:string;value?:string;description:string}[]|null };

/** A compact, accessible answer form for agent questions. Answers leave only
 * through the submit event; the completed view removes every input. */
@customElement('chiso-ui-question-form')
export class ChisoUIQuestionForm extends LitElement {
  @property({ attribute:false }) questions:QuestionPrompt[] = [];
  @property({ attribute:false }) markdownPolicy?:MdLinkPolicy;
  @property() agentLabel = 'Agent';
  @property({ type:Boolean }) permission = false;
  @property({ type:Boolean }) pending = false;
  @property({ type:Boolean }) answered = false;
  @property() error = '';
  @property() outcome = '';
  @property({ type:Boolean }) dismissible = false;

  @state() private validationError = '';

  static override styles = css`
    :host { display:block; min-width:0; font-family:var(--ui-font-sans); }
    .card { box-sizing:border-box; padding:var(--ui-space-6); border:1px solid var(--ui-border); border-radius:var(--ui-radius-lg); background:var(--ui-surface-raised); color:var(--ui-text); }
    h3 { margin:0 0 var(--ui-space-5); font-size:var(--ui-text-lg); font-weight:650; }
    fieldset { min-width:0; margin:0 0 var(--ui-space-5); padding:0; border:0; }
    legend { margin-bottom:var(--ui-space-2); font-size:var(--ui-text-lg); font-weight:650; }
    .prompt { margin-bottom:var(--ui-space-3); font-size:var(--ui-text-lg); line-height:1.5; }
    .rich { min-width:0; overflow-wrap:anywhere; }
    .rich > :first-child { margin-top:0; }
    .rich > :last-child { margin-bottom:0; }
    .md-p { margin:0 0 var(--ui-space-3); }
    .md-ul,.md-ol { padding-left:var(--ui-space-6); margin:var(--ui-space-3) 0; }
    .md-li + .md-li { margin-top:var(--ui-space-1); }
    .md-li .md-p { margin:0; }
    .md-link { color:var(--ui-accent); text-decoration:underline; }
    .md-link:focus-visible { outline:2px solid var(--ui-focus); outline-offset:2px; }
    .md-code,.md-pre { font-family:var(--ui-font-mono); background:var(--ui-surface-base); }
    .md-code { padding:0 var(--ui-space-1); border-radius:var(--ui-radius-sm); }
    .md-pre { max-width:100%; overflow:auto; padding:var(--ui-space-3); }
    .md-tablewrap { overflow:auto; }
    .md-file-link { max-inline-size:100%; vertical-align:baseline; font-family:inherit; }
    .md-file-link::part(button) { min-inline-size:0; min-height:0; gap:var(--ui-space-2); padding:0 var(--ui-space-2); color:var(--ui-accent); font:inherit; }
    .md-file-icon { display:inline-flex; flex:none; align-self:center; }
    .md-file-label { min-width:0; overflow:hidden; text-overflow:ellipsis; }
    .md-file-line { flex:none; font-size:var(--ui-text-xs); }
    .option-content { flex:1; min-width:0; }
    .option label { display:block; cursor:pointer; }
    .description { margin-top:var(--ui-space-1); color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
    .option { display:flex; align-items:flex-start; gap:var(--ui-space-3); margin:var(--ui-space-2) 0; padding:var(--ui-space-3) var(--ui-space-4); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); cursor:pointer; }
    .option:has(input:checked) { border-color:var(--ui-accent); background:color-mix(in srgb,var(--ui-accent) 7%,var(--ui-surface-raised)); }
    .option input { margin:var(--ui-space-1) 0 0; accent-color:var(--ui-accent); }
    .answer { box-sizing:border-box; width:100%; min-height:var(--ui-control-lg); padding:var(--ui-space-3) var(--ui-space-4); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-base); color:var(--ui-text); font:inherit; }
    .actions { display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-4); }
    button { min-height:var(--ui-control-sm); padding:0 var(--ui-space-4); border:1px solid var(--ui-accent); border-radius:var(--ui-radius-md); background:var(--ui-accent); color:var(--ui-on-accent); font:600 var(--ui-text-sm) var(--ui-font-sans); cursor:pointer; }
    button:focus-visible,.answer:focus-visible { outline:2px solid var(--ui-focus); outline-offset:2px; }
    button:disabled { opacity:.5; cursor:default; }
    .error { color:var(--ui-danger); font-size:var(--ui-text-sm); }
    .done { color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
  `;

  private submit(event:SubmitEvent) {
    event.preventDefault();
    if (this.answered || this.pending) return;
    const data = new FormData(event.currentTarget as HTMLFormElement);
    const answers:Record<string,string> = {};
    for (const [index, question] of this.questions.entries()) {
      const choice = String(data.get(`q-${index}`) || '');
      const typed = String(data.get(`other-${index}`) || '').trim();
      const values = data.getAll(`q-${index}`).map(String);
      if (question.multiple && (values.length || typed)) {
        answers[question.id] = JSON.stringify({ values, custom:typed });
        continue;
      }
      const answer = choice === '__other__' || !question.options?.length ? typed : choice;
      if (!answer) { this.validationError = `Answer ${question.header || index + 1} to continue.`; return; }
      if (question.distinguishChoice) answers[choice === '__other__' || !question.options?.length ? 'text' : 'option'] = choice.startsWith('option:') ? choice.slice(7) : answer;
      else answers[question.id] = answer;
    }
    this.validationError = '';
    this.dispatchEvent(new CustomEvent('question-submit', { detail:answers, bubbles:true, composed:true }));
  }

  private rich(text:string) {
    return renderSegments(parseMarkdown(text), this.markdownPolicy);
  }

  override render() {
    const label = this.permission ? `Permission request from ${this.agentLabel}` : `Question from ${this.agentLabel}`;
    if (this.answered) return html`<section class="card" aria-label=${label}><h3>${this.permission ? label : `${this.agentLabel} asked`}</h3>${this.questions.map(question => html`<div class="prompt rich">${this.rich(question.question)}</div>`)}<span class="done">${this.outcome || 'Answered'}</span></section>`;
    const error = this.error || this.validationError;
    return html`<form class="card" aria-label=${label} @submit=${this.submit}>
      <h3>${this.permission ? label : `${this.agentLabel} asks`}</h3>
      ${this.questions.map((question,index) => html`<fieldset ?disabled=${this.pending} aria-describedby=${`prompt-${index}`}>
        <legend>${question.header || `Question ${index + 1}`}</legend>
        <div class="prompt rich" id=${`prompt-${index}`}>${this.rich(question.question)}</div>
        ${question.options?.map((option,optionIndex) => html`<div class="option"><input id=${`option-${index}-${optionIndex}`} type=${question.multiple ? 'checkbox' : 'radio'} name=${`q-${index}`} value=${question.distinguishChoice ? `option:${option.value ?? option.label}` : option.value ?? option.label} aria-describedby=${option.description ? `description-${index}-${optionIndex}` : nothing}><div class="option-content"><label for=${`option-${index}-${optionIndex}`}>${option.label}</label>${option.description ? html`<div class="description rich" id=${`description-${index}-${optionIndex}`}>${this.rich(option.description)}</div>` : nothing}</div></div>`)}
        ${question.isOther && !question.multiple && question.options?.length ? html`<label class="option"><input type="radio" name=${`q-${index}`} value="__other__"><span>Other answer</span></label>` : nothing}
        ${!question.options?.length || question.isOther ? html`<input class="answer" name=${`other-${index}`} type=${question.isSecret ? 'password' : 'text'} aria-label=${`${question.options?.length ? 'Other answer' : 'Answer'} for ${question.header || `Question ${index + 1}`}`} aria-describedby=${`prompt-${index}`} placeholder="Type your answer…" autocomplete="off">` : nothing}
      </fieldset>`)}
      <div class="actions"><span class="error" role=${error ? 'alert' : nothing}>${error}</span>${this.dismissible ? html`<button type="button" ?disabled=${this.pending} @click=${() => this.dispatchEvent(new CustomEvent('question-dismiss', { bubbles:true, composed:true }))}>Dismiss</button>` : nothing}<button type="submit" ?disabled=${this.pending}>${this.pending ? 'Sending…' : this.permission ? 'Send decision' : 'Send answer'}</button></div>
    </form>`;
  }
}

declare global { interface HTMLElementTagNameMap { 'chiso-ui-question-form': ChisoUIQuestionForm } }

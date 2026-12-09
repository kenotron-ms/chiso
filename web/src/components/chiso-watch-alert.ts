import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';

export type WatchAlert = {id:string;watchId:string;sourceUrl:string;condition:string;observation:{head:string;at:string;summary:string;checks?:{name:string;state:string}[]}};
@customElement('chiso-watch-alert')
export class ChisoWatchAlert extends LitElement {
  @property({attribute:false}) alert?:WatchAlert;
  static override styles=css`
    :host{display:block;color:var(--ui-text);font:var(--ui-text-md)/1.5 var(--ui-font-sans)}
    article{border:1px solid var(--ui-border);border-left:3px solid var(--ui-success);border-radius:var(--ui-radius-md);background:var(--ui-surface-raised);padding:var(--ui-space-5);overflow-wrap:anywhere}
    .source{font-size:var(--ui-text-sm);color:var(--ui-text-muted)}
    p{margin:var(--ui-space-3) 0}a{color:var(--ui-accent)}small{color:var(--ui-text-muted)}
  `;
  override render(){
    const alert=this.alert;if(!alert?.observation)return nothing;
    const safe=/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/.test(alert.sourceUrl);
    return html`<article aria-label="GitHub PR watch alert">
      <div class="source">GitHub PR watch · one-time alert</div>
      <p><strong>Required checks succeeded</strong></p>
      ${safe ? html`<a href=${alert.sourceUrl} target="_blank" rel="noopener noreferrer">${alert.sourceUrl.replace('https://github.com/','')}</a>` : nothing}
      <p>${alert.observation.summary}</p>
      <small>Head ${alert.observation.head.slice(0,12)} · observed ${new Date(alert.observation.at).toLocaleString()}</small>
    </article>`;
  }
}

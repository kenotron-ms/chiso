import { css, html, type TemplateResult } from 'lit';
import { ChevronDown, Clock, CircleAlert } from 'lucide';
import { icon } from '../lib/icons.js';

// Shared by the empty composer and the chat's persistent per-turn Activity chip.
export const chatActivityStyles = css`
    .activity-row { anchor-name:--chat-activity; display:flex; justify-content:flex-end; width:min(100%,var(--ui-chat-transcript-width)); margin:0 auto var(--ui-space-3); }
    .activity-trigger { max-width:100%; font:inherit; display:flex; align-items:center; gap:var(--ui-space-2); cursor:pointer; min-height:var(--ui-control-sm); box-sizing:border-box; padding:0 var(--ui-space-2); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); color:var(--ui-text); font-size:var(--ui-text-xs); }
    .activity-trigger:focus-visible { outline:2px solid var(--ui-accent); outline-offset:2px; }
    .activity-chip-part { display:flex; align-items:center; gap:var(--ui-space-2); font-variant-numeric:tabular-nums; }
    .activity-chip-part + .activity-chip-part { border-inline-start:1px solid var(--ui-border); padding-inline-start:var(--ui-space-2); }
    .activity-panel { position:fixed; position-anchor:--chat-activity; inset:auto; bottom:calc(anchor(top) + var(--ui-space-2)); right:anchor(right); margin:0; box-sizing:border-box; inline-size:min(22rem,calc(100vw - 2rem)); max-block-size:calc(100dvh - 2rem); overflow:auto; padding:var(--ui-space-4); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); background:var(--ui-surface-raised); color:var(--ui-text); font-size:var(--ui-text-sm); box-shadow:var(--ui-shadow-menu); }
    .turn-metrics dl { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.6fr); gap:var(--ui-space-2); margin:var(--ui-space-2) 0 0; }
    .turn-metrics dt,.activity-panel p,.turn-metrics p { color:var(--ui-text-muted); }
    .turn-metrics dd { min-width:0; overflow-wrap:anywhere; margin:0; text-align:end; font-variant-numeric:tabular-nums; }
    .activity-panel section + section { border-top:1px solid var(--ui-border); margin-top:var(--ui-space-3); padding-top:var(--ui-space-3); }
    .activity-goal-status { display:block; }
    .activity-goal-icon { display:inline-flex; }
    .activity-goal-icon[data-tone="success"] { color:var(--ui-success); }
    .activity-goal-icon[data-tone="attention"] { color:var(--ui-warning); }
    .activity-panel p { overflow-wrap:anywhere; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3; overflow:hidden; margin:var(--ui-space-2) 0; }
    @media(max-width:560px) {
      .activity-trigger { flex-wrap:wrap; }
      .activity-cost { display:none; }
      .activity-trigger[data-stopping] .activity-cost { display:none; }
    }
    .activity-panel .activity-goal-help,.activity-panel .activity-goal-feedback { display:block; overflow:visible; font-size:var(--ui-text-xs); }
    .activity-panel .activity-goal-feedback { color:var(--ui-text); }
    .activity-goal-controls .goal-primary::part(button) { color:var(--ui-accent); }
    .activity-panel .activity-goal-details { display:flex; width:max-content; }
    .activity-panel .activity-goal-details::part(button) { color:var(--ui-accent); padding-inline:0; }
    .activity-errors-indicator { color:var(--ui-warning); }
    .activity-errors { margin:var(--ui-space-3) 0 0; padding-inline-start:var(--ui-space-6); }
    .activity-errors li { overflow-wrap:anywhere; margin-block:var(--ui-space-2); }
    .activity-panel .activity-actions { display:flex; flex-wrap:wrap; gap:var(--ui-space-2); margin-top:var(--ui-space-3); }
    .activity-panel .activity-detail { display:block; overflow:visible; -webkit-line-clamp:unset; }

`;

export function chatActivity(options: {working?:boolean; stopping?:boolean; parts?:TemplateResult; content?:TemplateResult; errors?:readonly string[]; issueDetails?:boolean; pending?:boolean} = {}) {
  return html`<div class="activity-row" @keydown=${(event:KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    const row = event.currentTarget as HTMLElement;
    const panel = row.querySelector<HTMLElement>('.activity-panel:popover-open');
    if (!panel) return;
    event.preventDefault();
    event.stopPropagation();
    panel.hidePopover();
    row.querySelector<HTMLButtonElement>('.activity-trigger')?.focus();
  }}>
    <button class="activity-trigger" type="button" popovertarget="chat-activity" aria-label=${['Activity',options.pending ? 'send pending' : '',options.errors?.length ? 'errors on this turn' : ''].filter(Boolean).join(', ')}
      ?data-working=${options.working} ?data-stopping=${options.stopping}>
      ${options.parts ?? html`<span class="activity-chip-part">${icon(Clock,{size:13})}Activity</span>`}
      ${options.errors?.length ? html`<span class="activity-chip-part activity-errors-indicator" role="status">${icon(CircleAlert,{size:13})}<span>Errors on this turn</span></span>` : ''}
      ${icon(ChevronDown,{size:12})}
    </button>
    <div class="activity-panel" id="chat-activity" popover="auto">
      ${options.errors?.length && !options.issueDetails ? html`<section aria-label="Errors on this turn"><strong>Errors on this turn</strong><ul class="activity-errors">${options.errors.map(error => html`<li>${error}</li>`)}</ul></section>` : ''}
      ${options.content ?? html`<section aria-label="Activity"><strong>Activity</strong><p>No turn yet. Usage and cost will appear here when available.</p></section>`}
    </div>
  </div>`;
}

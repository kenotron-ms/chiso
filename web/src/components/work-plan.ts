import { css, html, nothing } from 'lit';

export type WorkStep = { id:string; title:string; status:'pending'|'in_progress'|'done'|'blocked'|'skipped' };
export const planCounts = (steps:readonly WorkStep[] = []) => ({
  total:steps.filter(step => step.status !== 'skipped').length,
  done:steps.filter(step => step.status === 'done').length,
  skipped:steps.filter(step => step.status === 'skipped').length,
});

/** Completion comes only from filed step states; unavailable plans have no percentage. */
export function planCompletion(steps:readonly WorkStep[] = []) {
  const counts = planCounts(steps);
  const known = steps.every(step => ['pending','in_progress','done','blocked','skipped'].includes(step.status));
  return {...counts, percent:known && counts.total ? Math.round(counts.done / counts.total * 100) : undefined};
}

export const workPlanStyles = css`
  .plan { margin-top:var(--ui-space-9); padding:var(--ui-space-7) var(--ui-space-8); border:1px solid var(--ui-border); border-radius:var(--ui-radius-xl); background:var(--ui-surface-raised); }
  .plan-head { display:flex; align-items:baseline; justify-content:space-between; flex-wrap:wrap; gap:var(--ui-space-3); }
  .plan-count { color:var(--ui-text-muted); font-size:var(--ui-text-sm); }
  .plan progress { display:block; width:100%; height:var(--ui-space-3); margin:var(--ui-space-5) 0 var(--ui-space-6); accent-color:var(--ui-accent); }
  .plan-list { list-style:none; margin:0; padding:0; }
  .plan-list li { display:flex; gap:var(--ui-space-4); padding:var(--ui-space-3) 0; border-top:1px solid var(--ui-border); }
  .plan-list .step-state { flex:none; width:var(--ui-space-13); color:var(--ui-text-muted); font-size:var(--ui-text-sm); font-weight:650; }
  .plan-list .step-state.done { color:var(--ui-success); }
  .plan-list .step-state.blocked { color:var(--ui-danger); }
  .plan-list .step-state.in_progress { color:var(--ui-accent); }
  .plan-list .step-title { min-width:0; overflow-wrap:anywhere; }
`;

/** Canonical read-only plan presentation, shared by Work detail surfaces. */
export function renderWorkPlan(steps:readonly WorkStep[] = [], compact = false) {
  if (!steps.length) return html`<section class="section" aria-label="Work plan">${compact ? nothing : html`<h3>Plan</h3>`}<p>No steps filed yet.</p></section>`;
  const {done,total,skipped} = planCounts(steps);
  return html`<section class="plan" aria-label="Work plan"><div class="plan-head">${compact ? nothing : html`<h3>Plan</h3>`}<span class="plan-count">${done} of ${total} steps done${skipped ? ` · ${skipped} skipped` : ''}${steps.some(step => step.status === 'blocked') ? ' · blocked' : ''}</span></div>
    ${total && !compact ? html`<progress aria-label="Work plan steps done" .value=${done} .max=${total}></progress>` : nothing}
    <ol class="plan-list">${steps.map(step => html`<li aria-current=${step.status === 'in_progress' ? 'step' : nothing}><span class=${`step-state ${step.status}`}>${step.status === 'in_progress' ? 'In progress' : step.status.charAt(0).toUpperCase() + step.status.slice(1)}</span><span class="step-title">${step.title}</span></li>`)}</ol>
  </section>`;
}

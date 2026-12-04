import { css } from 'lit';

/** Compact actions using the shared button's focus, disabled and touch behavior. */
export const pillActionGroupStyles = css`
  .pill-action-group { display:flex; flex-wrap:wrap; gap:var(--ui-space-2); margin-block:var(--ui-space-3); }
  .pill-action-group mux-ui-button::part(button) { border-radius:var(--ui-radius-pill); }
`;

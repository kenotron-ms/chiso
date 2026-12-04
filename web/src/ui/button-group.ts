import { css } from 'lit';

/** Joined shared buttons retain their own focus, disabled and touch behavior. */
export const buttonGroupStyles = css`
  .button-group { display:inline-flex; align-items:stretch; gap:0; width:max-content; margin-block:var(--ui-space-3); border:1px solid var(--ui-border); border-radius:var(--ui-radius-md); }
  .button-group > mux-ui-button { flex:none; }
  .button-group > mux-ui-button + mux-ui-button { border-inline-start:1px solid var(--ui-border); }
  .button-group > mux-ui-button::part(button) { border:0; border-radius:0; }
  .button-group > mux-ui-button:first-child::part(button) { border-start-start-radius:var(--ui-radius-md); border-end-start-radius:var(--ui-radius-md); }
  .button-group > mux-ui-button:last-child::part(button) { border-start-end-radius:var(--ui-radius-md); border-end-end-radius:var(--ui-radius-md); }
  .button-group > mux-ui-button:focus-within { position:relative; z-index:var(--ui-z-local); }
`;

import { css } from 'lit';

// Reserve the control row before choices exist. Only ready controls animate;
// there is no loading control to tab into or announce.
export const composeReadinessStyles = css`
  .picker, .agent-picker, .settings-picker { animation:compose-ready 160ms ease-out; }
  @keyframes compose-ready { from { opacity:0; } to { opacity:1; } }
  @media (prefers-reduced-motion:reduce) {
    .picker, .agent-picker, .settings-picker { animation:none; }
  }
`;

// Narrow composers already need two choice rows. Reserve that same space before
// their authoritative values arrive, including in a desktop side panel.
export const composeChoiceRows = css`
  @container compose-controls (max-width:380px) {
    :host { min-height:calc(var(--ui-control-md) * 2 + var(--ui-space-1)); }
    .model-picker { flex-basis:100%; }
  }
  @media(pointer:coarse) {
    @container compose-controls (max-width:380px) {
      :host { min-height:calc(var(--ui-control-lg) * 2 + var(--ui-space-1)); }
    }
  }
`;

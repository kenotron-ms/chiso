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

// Share the shrink chain across current, new and side-chat composers. Labels
// yield space to their chevrons; the trigger itself retains its touch target.
export const composePickerStyles = css`
  .picker, .agent-picker, .settings-picker { flex:0 1 auto; min-width:var(--ui-control-md); }
  .picker::part(summary), .agent-picker::part(summary), .settings-picker::part(summary) {
    width:100%; min-height:var(--ui-control-md); padding:0 var(--ui-space-4); gap:var(--ui-space-2);
  }
  @container compose-controls (max-width:380px) {
    .picker::part(summary), .agent-picker::part(summary), .settings-picker::part(summary) {
      padding-inline:clamp(var(--ui-space-1),1cqi,var(--ui-space-4)); gap:var(--ui-space-1);
    }
  }
  @media(pointer:coarse) {
    .picker, .agent-picker, .settings-picker { min-width:var(--ui-control-lg); }
    .picker::part(summary), .agent-picker::part(summary), .settings-picker::part(summary) { min-height:var(--ui-control-lg); }
  }
`;

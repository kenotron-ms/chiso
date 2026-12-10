import { css } from 'lit';

/** Mobile utilities cover app headers, but stay below actual native chrome.
 * The surface owns the safe area once, including when native chrome already
 * occupies part of the top inset. Width and horizontal placement belong to
 * the chat/terminal composition. */
export const mobileUtilityViewport = css`
  box-sizing:border-box;
  position:fixed;
  top:var(--ui-window-chrome-height,0px);
  bottom:0;
  height:calc(100dvh - var(--ui-window-chrome-height,0px));
  padding-top:max(0px,calc(env(safe-area-inset-top,0px) - var(--ui-window-chrome-height,0px)));
  padding-left:env(safe-area-inset-left,0px);
  padding-right:env(safe-area-inset-right,0px);
`;

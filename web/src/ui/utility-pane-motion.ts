import { css } from 'lit';

/** Keep the surface at its final width while its share of the layout slides in.
 * Owners retain the mounted pane and make closed controls inert. */
export const utilityPaneMotion = css`
  .utility-motion {
    margin-right: calc(-1 * var(--utility-motion-width));
    visibility: hidden;
    transition: margin-right var(--ui-motion-fast) ease,
      visibility var(--ui-motion-fast) allow-discrete;
  }
  .utility-motion[data-open] { margin-right: 0; visibility: visible; }
  @media (min-width: 768px) {
    @starting-style {
      .utility-motion[data-open] { margin-right: calc(-1 * var(--utility-motion-width)); }
    }
  }
  @media (max-width: 767.98px) {
    .utility-motion {
      margin-right: 0;
      translate: 100% 0;
      transition: translate var(--ui-motion-fast) ease,
        visibility var(--ui-motion-fast) allow-discrete;
    }
    .utility-motion[data-open] { translate: 0 0; }
    @starting-style { .utility-motion[data-open] { translate: 100% 0; } }
  }
  @media (prefers-reduced-motion: reduce) {
    .utility-motion { transition: none; }
  }
`;

/** The left navigation keeps its Split.js width and mounted subtree while the
 * negative margin returns that space (including the seam) to the main pane.
 * No starting-style: restored navigation must paint directly in its saved state. */
export const navigationPaneMotion = css`
  .navigation-motion[hidden] { display: none; }
  .navigation-motion {
    margin-left: calc(-1 * (var(--navigation-motion-width) + var(--ui-divider-thickness)));
    visibility: hidden;
    transition: margin-left var(--ui-motion-fast) ease,
      visibility var(--ui-motion-fast) allow-discrete;
  }
  .navigation-motion[data-open] { margin-left: 0; visibility: visible; }
  .navigation-motion:not([data-open]) + chiso-ui-pane-divider {
    visibility: hidden;
    pointer-events: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .navigation-motion { transition: none; }
  }
`;

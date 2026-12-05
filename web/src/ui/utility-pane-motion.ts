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

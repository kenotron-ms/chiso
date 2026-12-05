import '@oddbird/popover-polyfill';
import { injectStyles, isPolyfilled } from '@oddbird/popover-polyfill/fn';
import { LitElement } from 'lit';

const styledRoots = new WeakSet<ShadowRoot>();

/** Frameworks can replace the sheet injected by the polyfill's attachShadow
 * hook. Restore its defaults after the component has adopted its own styles. */
export function ensurePopoverStyles(root: ShadowRoot): void {
  if (!isPolyfilled() || styledRoots.has(root)) return;
  injectStyles(root);
  styledRoots.add(root);
}

if (isPolyfilled()) {
  LitElement.addInitializer(element => {
    element.addController({ hostConnected() {
      if (element.shadowRoot) ensurePopoverStyles(element.shadowRoot);
    } });
  });
}

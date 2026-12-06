import '@oddbird/popover-polyfill';
import { injectStyles, isPolyfilled } from '@oddbird/popover-polyfill/fn';
import { LitElement } from 'lit';

const installedStyles = new WeakMap<ShadowRoot, {
  sheets: CSSStyleSheet[];
  elements: Element[];
}>();

/** Frameworks can replace the sheet injected by the polyfill's attachShadow
 * hook. Restore its defaults after the component has adopted its own styles. */
export function ensurePopoverStyles(root: ShadowRoot): void {
  if (!isPolyfilled()) return;
  const installed = installedStyles.get(root);
  if (installed && installed.sheets.every(sheet => root.adoptedStyleSheets?.includes(sheet))
    && installed.elements.every(element => element.parentNode === root)) return;
  const beforeSheets = Array.from(root.adoptedStyleSheets ?? []);
  const beforeElements = new Set(root.children);
  injectStyles(root);
  installedStyles.set(root, {
    sheets: (root.adoptedStyleSheets ?? []).filter(sheet => !beforeSheets.includes(sheet)),
    elements: Array.from(root.children).filter(element => !beforeElements.has(element)),
  });
}

if (isPolyfilled()) {
  LitElement.addInitializer(element => {
    element.addController({ hostConnected() {
      if (element.shadowRoot) ensurePopoverStyles(element.shadowRoot);
    } });
  });
}

import { css } from 'lit';

let focusHandoff: HTMLElement | null = null;
let focusHandoffGeneration = 0;

/** CloseWatcher routes native Back as well as Escape to manual popovers. */
export function watchPopupClose(close: () => void): () => void {
  type Watcher = EventTarget & { destroy(): void };
  const API = (window as Window & { CloseWatcher?: new () => Watcher }).CloseWatcher;
  if (!API) return () => {};
  const watcher = new API();
  watcher.addEventListener('close', () => { watcher.destroy(); close(); });
  return () => watcher.destroy();
}

/** Follow focus through shadow roots and through a menu that may disappear
 * while its action opens a modal. That modal must return to the menu trigger. */
export function popupFocusTarget(): HTMLElement | null {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  let ancestor: Element | null = active;
  while (ancestor) {
    const target = (ancestor as HTMLElement & { popupFocusTarget?: HTMLElement }).popupFocusTarget;
    if (target instanceof HTMLElement) return target;
    const root = ancestor.getRootNode();
    ancestor = ancestor.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  if (active === document.body && focusHandoff?.isConnected) return focusHandoff;
  return active instanceof HTMLElement ? active : null;
}

/** Shared by popovers and native modal sheets; actual presentation opts in. */
export const sheetMotion = css`
  [data-sheet], :host([data-sheet]) {
    translate: 0 0;
    transition: translate var(--ui-motion-surface, 200ms) var(--ui-ease-surface, cubic-bezier(.2,.8,.2,1));
  }
  [data-sheet][data-closing], :host([data-sheet][data-closing]),
  [data-sheet][data-entering], :host([data-sheet][data-entering]) { translate: 0 100%; }
  [data-sheet][data-entering], :host([data-sheet][data-entering]),
  [data-sheet][data-entering]::backdrop, :host([data-sheet][data-entering])::backdrop { transition: none; }
  [data-sheet]::backdrop, :host([data-sheet])::backdrop {
    background: var(--ui-backdrop-sheet);
    opacity: 1;
    transition: opacity var(--ui-motion-surface, 200ms) var(--ui-ease-surface, cubic-bezier(.2,.8,.2,1));
  }
  [data-sheet][data-closing]::backdrop, :host([data-sheet][data-closing])::backdrop,
  [data-sheet][data-entering]::backdrop, :host([data-sheet][data-entering])::backdrop { opacity: 0; }
  @starting-style {
    [data-sheet], :host([data-sheet]) { translate: 0 100%; }
    [data-sheet]::backdrop, :host([data-sheet])::backdrop { opacity: 0; }
  }
  @media (prefers-reduced-motion: reduce) {
    [data-sheet], :host([data-sheet]), [data-sheet]::backdrop, :host([data-sheet])::backdrop { transition: none; }
  }
`;

export function revealSheet(surface: HTMLElement, show: () => void): void {
  if (!surface.hasAttribute('data-sheet') || matchMedia('(prefers-reduced-motion:reduce)').matches) {
    show();
    return;
  }
  surface.setAttribute('data-entering', '');
  show();
  // A custom element can be laid out before floatPopup puts it in the top
  // layer. Seed the actual sheet state explicitly instead of relying on its
  // insertion's @starting-style, which has already been consumed by then.
  void getComputedStyle(surface).translate;
  requestAnimationFrame(() => surface.removeAttribute('data-entering'));
}

export async function dismissSheet(surface: HTMLElement): Promise<void> {
  if (surface.matches(':focus-within')) {
    // Lit may remove the old menu and mount its action's dialog in one update.
    // Inerting the menu blurs its item before the dialog's first update runs.
    focusHandoff = popupFocusTarget();
    const generation = ++focusHandoffGeneration;
    setTimeout(() => { if (generation === focusHandoffGeneration) focusHandoff = null; }, 0);
  }
  surface.setAttribute('data-closing', '');
  // Keep the surface/backdrop as a pointer shield while disabling its actions.
  surface.setAttribute('aria-hidden', 'true');
  for (const child of surface.children) if (child instanceof HTMLElement) child.inert = true;
  void getComputedStyle(surface).translate;
  await Promise.all(surface.getAnimations().map(animation => animation.finished.catch(() => {})));
}

export function resumeSheet(surface: HTMLElement): void {
  surface.removeAttribute('data-closing');
  surface.removeAttribute('aria-hidden');
  for (const child of surface.children) if (child instanceof HTMLElement) child.inert = false;
}

/** Follow the visible area when a mobile keyboard pans or shrinks it. */
export function trackSheetViewport(host: HTMLElement): () => void {
  const viewport = window.visualViewport;
  const sync = () => {
    host.style.setProperty('--ui-sheet-viewport-height', `${viewport?.height ?? innerHeight}px`);
    host.style.setProperty('--ui-sheet-bottom', `${Math.max(0, innerHeight - (viewport?.height ?? innerHeight) - (viewport?.offsetTop ?? 0))}px`);
  };
  sync();
  viewport?.addEventListener('resize', sync);
  viewport?.addEventListener('scroll', sync);
  window.addEventListener('resize', sync);
  return () => {
    viewport?.removeEventListener('resize', sync);
    viewport?.removeEventListener('scroll', sync);
    window.removeEventListener('resize', sync);
  };
}

/** An exiting sheet must not shield a new top-layer dialog or popup. Its
 * containing modal still counts as the page underneath, so follow slots and
 * shadow hosts when excluding ancestors. */
export function targetsAnotherPopup(event: PointerEvent, surface: HTMLElement): boolean {
  const ancestors = new Set<Node>();
  for (let node: Node | null = surface; node;) {
    ancestors.add(node);
    node = node instanceof Element && node.assignedSlot ? node.assignedSlot
      : node instanceof ShadowRoot ? node.host : node.parentNode;
  }
  return event.composedPath().some(node => node instanceof HTMLElement && !ancestors.has(node)
    && (node instanceof HTMLDialogElement && node.open || node.matches(':popover-open')));
}

/** A manual popover's backdrop cannot receive pointer events. Consume an
 * outside gesture through its final click, even if the sheet exits before the
 * finger lifts, so dismissal never activates the control underneath. */
export function consumeOutsideGesture(event: PointerEvent): void {
  event.preventDefault();
  event.stopImmediatePropagation();
  const pointerId = event.pointerId;
  const cleanup = () => {
    document.removeEventListener('pointerup', up, true);
    document.removeEventListener('pointercancel', cancel, true);
    document.removeEventListener('click', click, true);
    window.removeEventListener('blur', cleanup);
  };
  const up = (next: PointerEvent) => {
    if (next.pointerId !== pointerId) return;
    next.preventDefault();
    next.stopImmediatePropagation();
    setTimeout(cleanup, 0);
  };
  const cancel = (next: PointerEvent) => { if (next.pointerId === pointerId) cleanup(); };
  const click = (next: MouseEvent) => {
    if (next instanceof PointerEvent && next.pointerId !== pointerId) return;
    next.preventDefault();
    next.stopImmediatePropagation();
    cleanup();
  };
  document.addEventListener('pointerup', up, true);
  document.addEventListener('pointercancel', cancel, true);
  document.addEventListener('click', click, true);
  window.addEventListener('blur', cleanup, { once:true });
}

/** Reveal the selected tab without scrolling any ancestor of the tab strip. */
export function revealTab(strip: HTMLElement, tab: Element): void {
  const viewport = strip.getBoundingClientRect();
  const bounds = tab.getBoundingClientRect();
  if (bounds.left < viewport.left) strip.scrollLeft += bounds.left - viewport.left;
  else if (bounds.right > viewport.right) strip.scrollLeft += bounds.right - viewport.right;
}

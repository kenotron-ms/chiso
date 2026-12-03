/** Reveal the selected tab without scrolling any ancestor of the tab strip. */
export function revealTab(strip: HTMLElement, tab: Element): void {
  const viewport = strip.getBoundingClientRect();
  const bounds = tab.getBoundingClientRect();
  if (bounds.left < viewport.left) strip.scrollLeft += bounds.left - viewport.left;
  else if (bounds.right > viewport.right) strip.scrollLeft += bounds.right - viewport.right;
}

/** Map a vertical mouse wheel to the strip and leave native horizontal gestures to the browser. */
export function scrollTabsOnWheel(strip: HTMLElement, event: WheelEvent): void {
  const mode = event.deltaMode;
  if (event.deltaX || !event.deltaY || event.ctrlKey || event.shiftKey || !event.cancelable) return;
  const scale = mode === WheelEvent.DOM_DELTA_LINE ? 16
    : mode === WheelEvent.DOM_DELTA_PAGE ? strip.clientWidth : 1;
  const previous = strip.scrollLeft;
  strip.scrollLeft += event.deltaY * scale;
  if (strip.scrollLeft !== previous) event.preventDefault();
}

// Read-only geometry and wheel receipts for the isolated native integration check.
// No page text, input values, credentials or arbitrary script API are exposed.
(() => {
  const state = globalThis.chisoNativeScrollProbe ||= {documents: new WeakSet(), lastWheel: null};
  const scrollers = [];
  function visit(root, prefix = '', dx = 0, dy = 0) {
    const doc = root.ownerDocument || root;
    if (!state.documents.has(doc)) {
      state.documents.add(doc);
      doc.addEventListener('wheel', event => {
        const target = event.composedPath()[0];
        state.lastWheel = {x: event.clientX + dx, y: event.clientY + dy,
          deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode,
          trusted: event.isTrusted, target: prefix + (target?.id || target?.tagName || '')};
      }, {capture: true, passive: true});
    }
    for (const element of root.querySelectorAll('*')) {
      const r = element.getBoundingClientRect(), style = doc.defaultView.getComputedStyle(element);
      const visible = style.visibility === 'visible' && element.checkVisibility?.({checkOpacity: true, checkVisibilityCSS: true}) !== false;
      const vertical = element.scrollHeight > element.clientHeight + 2 && /auto|scroll/.test(style.overflowY);
      const horizontal = element.scrollWidth > element.clientWidth + 2 && /auto|scroll/.test(style.overflowX);
      if ((vertical || horizontal) && visible && r.width > 8 && r.height > 8 && scrollers.length < 100) {
        scrollers.push({key: prefix + (element.id || element.tagName + '.' + String(element.className).slice(0, 100)),
          x: r.x + dx, y: r.y + dy, width: r.width, height: r.height,
          top: element.scrollTop, left: element.scrollLeft,
          scrollHeight: element.scrollHeight, scrollWidth: element.scrollWidth,
          clientHeight: element.clientHeight, clientWidth: element.clientWidth, vertical, horizontal});
      }
      if (element.shadowRoot) visit(element.shadowRoot, prefix + 'shadow/', dx, dy);
      if (element.tagName === 'IFRAME') {
        try { if (element.contentDocument) visit(element.contentDocument, prefix + 'frame/', dx + r.x + element.clientLeft, dy + r.y + element.clientTop); }
        catch { /* Cross-origin frame geometry is deliberately not inspected. */ }
      }
    }
  }
  visit(document);
  return JSON.stringify({width: innerWidth, height: innerHeight, y: scrollY, scrollers, wheel: state.lastWheel});
})()

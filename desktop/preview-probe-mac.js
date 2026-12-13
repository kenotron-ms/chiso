// Build-time instrumentation for a disposable Mac verification app only.
// verify-markdown-preview-mac.py removes this suffix after the instrumented build.
(() => {
  const endpoint = 'http://127.0.0.1:8379';
  const q = (selector, root = document) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) {
        const nested = q(selector, element.shadowRoot);
        if (nested) return nested;
      }
    }
    return null;
  };
  window.__previewProbe = { q };
  const poll = async () => {
    try {
      const command = await (await fetch(`${endpoint}/next`)).json();
      if (command.id) {
        let result;
        try {
          const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
          result = { value: await new AsyncFunction(command.source)() };
        } catch (error) { result = { error: String(error), stack: error.stack }; }
        await fetch(`${endpoint}/result`, { method:'POST', body:JSON.stringify({ id:command.id, ...result }) });
      }
    } catch { /* The collector may not be listening until the app is ready. */ }
    setTimeout(poll, 100);
  };
  poll();
})();

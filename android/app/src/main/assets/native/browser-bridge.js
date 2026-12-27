(() => {
  if (window.__muxtermDesktopBrowser) return;
  window.__muxtermDesktopBrowser = {
    platform: 'android',
    send(message) {
      window.chisoPhone.postMessage(JSON.stringify({type:'browser',message}));
    },
  };
  window.__muxtermDesktopReceive = detail => window.dispatchEvent(new CustomEvent('muxterm-browser-state',{detail}));
  window.__muxtermPendingBrowserOpens ||= [];
  window.__muxtermDesktopOpen = detail => {
    window.__muxtermPendingBrowserOpens.push(detail);
    window.dispatchEvent(new CustomEvent('muxterm-browser-open',{detail}));
  };
  window.__chisoAndroidBrowserReset = () => window.dispatchEvent(new Event('chiso-browser-reset'));
  window.dispatchEvent(new Event('muxterm-browser-ready'));
})();

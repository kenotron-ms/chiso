(() => {
  if (window.__chisoDesktopBrowser) return;
  window.__chisoDesktopBrowser = {
    platform: 'android',
    send(message) {
      window.chisoPhone.postMessage(JSON.stringify({type:'browser',message}));
    },
  };
  window.__chisoDesktopReceive = detail => window.dispatchEvent(new CustomEvent('chiso-browser-state',{detail}));
  window.__chisoPendingBrowserOpens ||= [];
  window.__chisoDesktopOpen = detail => {
    window.__chisoPendingBrowserOpens.push(detail);
    window.dispatchEvent(new CustomEvent('chiso-browser-open',{detail}));
  };
  window.__chisoAndroidBrowserReset = () => window.dispatchEvent(new Event('chiso-browser-reset'));
  window.dispatchEvent(new Event('chiso-browser-ready'));
})();

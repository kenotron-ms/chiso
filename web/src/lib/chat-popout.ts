import type { ChatReferenceTarget } from './chat-reference.js';

declare global { interface Window { __muxtermOpenChatPopout?: (url: string) => void } }

export const chatPopoutOpening = 'chiso-chat-popout-opening';

export function openChatPopout({sessionId, host}: ChatReferenceTarget): string {
  if (!/^[0-9a-f]{32}$/i.test(sessionId)) return 'This chat is unavailable.';
  window.dispatchEvent(new CustomEvent(chatPopoutOpening, {detail:{sessionId, host}}));
  const url = new URL(window.location.href);
  url.searchParams.set('view', 'chat-popout');
  const target = new URLSearchParams({chat:sessionId});
  if (host) target.set('host', host);
  url.hash = target.toString();

  if (window.__muxtermOpenChatPopout) {
    window.__muxtermOpenChatPopout(url.href);
    return '';
  }
  const desktop = window.__muxtermDesktopBrowser;
  if (desktop && desktop.platform!=='android') {
    if (!desktop.chatPopout) return 'Update the Mac app to use Pop out, or open this chat in your browser.';
    desktop.send({type:'chat-popout', url:url.href});
    return '';
  }

  const popup = window.open('', '_blank', 'popup,width=920,height=760');
  if (!popup) return 'Allow pop-ups for this site, then choose Pop out again.';
  popup.opener = null;
  popup.location.replace(url.href);
  popup.focus();
  return '';
}

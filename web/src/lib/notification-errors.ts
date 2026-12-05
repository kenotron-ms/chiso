import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { reportAppError } from './app-notifications.js';

/** Migrate existing inline alert surfaces without losing their local context.
 * The app notification host owns the live announcement; inline text remains
 * discoverable beside the failed control. Each changed message is reported once.
 */
export class NotificationErrors implements ReactiveController {
  private observer?: MutationObserver;
  private last = new WeakMap<Element,string>();
  constructor(private host: ReactiveControllerHost & HTMLElement & {renderRoot:HTMLElement | DocumentFragment}) { host.addController(this); }
  hostUpdated() {
    if (!this.observer) {
      this.observer=new MutationObserver(()=>this.scan());
      this.observer.observe(this.host.renderRoot,{subtree:true,childList:true,characterData:true});
    }
    this.scan();
  }
  hostDisconnected() { this.observer?.disconnect(); this.observer=undefined; }
  private scan() {
    if (!document.querySelector('chiso-notification-host')) return;
    for(const node of this.host.renderRoot.querySelectorAll<HTMLElement>('[role="alert"]:not([data-notification-managed])')) {
      const content=node.cloneNode(true) as HTMLElement;
      content.querySelectorAll('button,chiso-ui-button,[slot=action]').forEach(n=>n.remove());
      const message=content.textContent?.trim() || '';
      if (!message) { this.last.delete(node); continue; }
      if (this.last.get(node)===message) continue;
      this.last.set(node,message);
      node.setAttribute('aria-live','off');
      void reportAppError('Action needs attention',message,this.host.localName);
    }
  }
}

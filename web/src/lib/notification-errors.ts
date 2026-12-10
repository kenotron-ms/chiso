import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { reportAppError } from './app-notifications.js';

/** Capture local failures without changing their contextual ARIA announcement. */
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
    for(const node of this.host.renderRoot.querySelectorAll<HTMLElement>('[role="alert"]:not([data-notification-managed])')) {
      const content=node.cloneNode(true) as HTMLElement;
      content.querySelectorAll('button,chiso-ui-button,[slot=action]').forEach(n=>n.remove());
      const message=content.textContent?.trim() || '';
      if (!message) { this.last.delete(node); continue; }
      if (this.last.get(node)===message) continue;
      this.last.set(node,message);
      void reportAppError('Action needs attention',message,this.host.localName);
    }
  }
}

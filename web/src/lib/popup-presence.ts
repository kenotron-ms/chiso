import { nothing, type ChildPart } from 'lit';
import { AsyncDirective } from 'lit/async-directive.js';
import { directive, PartType, type PartInfo } from 'lit/directive.js';

interface MotionPopup extends HTMLElement {
  dismissMotion(): Promise<void>;
  resumeMotion(): void;
}

/** Keep a conditional popup mounted until its shared surface has left. Actions
 * and feature state still update immediately; the retained surface is inert. */
class PopupPresence extends AsyncDirective {
  private part?: ChildPart;
  private value: unknown = nothing;
  private generation = 0;

  constructor(info: PartInfo) {
    super(info);
    if (info.type !== PartType.CHILD) throw new Error('popupPresence requires a child expression');
  }

  render(value: unknown): unknown { return value; }

  private popups(): MotionPopup[] {
    const result: MotionPopup[] = [];
    const collect = (element: Element) => {
      if (element.matches('chiso-ui-menu,chiso-ui-dialog,chiso-ui-listbox')) {
        result.push(element as MotionPopup);
        return;
      }
      for (const child of element.children) collect(child);
      for (const child of element.shadowRoot?.children ?? []) collect(child);
    };
    for (let node = this.part?.startNode?.nextSibling; node && node !== this.part?.endNode; node = node.nextSibling) {
      if (!(node instanceof Element)) continue;
      collect(node);
    }
    return result;
  }

  override update(part: ChildPart, [value]: [unknown]): unknown {
    this.part = part;
    const generation = ++this.generation;
    if (value !== nothing && value !== '' && value !== null && value !== undefined && value !== false) {
      this.popups().forEach(popup => popup.resumeMotion());
      this.value = value;
      return value;
    }
    const popups = this.popups();
    if (!popups.length) return this.value = value;
    void Promise.all(popups.map(popup => popup.dismissMotion())).then(() => {
      if (this.isConnected && generation === this.generation) {
        this.value = value;
        this.setValue(value);
      }
    });
    return this.value;
  }

  protected override disconnected(): void { this.generation++; }
}

export const popupPresence = directive(PopupPresence);

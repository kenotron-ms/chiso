import { nothing } from 'lit';
import { Directive, directive, type ElementPart } from 'lit/directive.js';

const leases = new WeakMap<HTMLElement, { count: number; layout: boolean; managed: boolean }>();
const modalOwners = new Set<HTMLElement>();

/** Layout and modal ownership must not overwrite each other's inert state. */
export const inertWhen = directive(class extends Directive {
  render(_value: boolean) { return nothing; }
  override update(part: ElementPart, [value]: [boolean]) {
    const element = part.element as HTMLElement;
    const lease = leases.get(element) || { count: 0, layout: element.inert, managed: true };
    lease.layout = value;
    lease.managed = true;
    leases.set(element, lease);
    element.inert = value || lease.count > 0;
    return nothing;
  }
});

export function hasModalBackground(): boolean { return modalOwners.size > 0; }
export function isTopModalBackground(owner: HTMLElement): boolean { return [...modalOwners].at(-1) === owner; }

/** Keep composed siblings inert while an existing popup owns modal input. */
export function inertBackground(owner: HTMLElement): () => void {
  modalOwners.add(owner);
  const targets = new Set<HTMLElement>();
  let branch: Element = owner;
  while (branch !== document.body) {
    const parent = branch.assignedSlot || branch.parentNode;
    if (!parent) break;
    const siblings = parent instanceof HTMLSlotElement ? parent.assignedElements() : 'children' in parent ? parent.children : [];
    for (const sibling of siblings) {
      if (sibling !== branch && sibling instanceof HTMLElement) targets.add(sibling);
    }
    if (parent instanceof ShadowRoot) branch = parent.host;
    else if (parent instanceof Element) branch = parent;
    else break;
  }
  for (const target of targets) {
    const lease = leases.get(target) || { count: 0, layout: target.inert, managed: false };
    lease.count++;
    leases.set(target, lease);
    target.inert = true;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    modalOwners.delete(owner);
    for (const target of targets) {
      const lease = leases.get(target);
      if (!lease || --lease.count) continue;
      target.inert = lease.layout;
      if (!lease.managed) leases.delete(target);
    }
  };
}

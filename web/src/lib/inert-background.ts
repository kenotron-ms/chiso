const leases = new WeakMap<HTMLElement, { count: number; previous: boolean }>();

/** Keep composed siblings inert while an existing popup owns modal input. */
export function inertBackground(owner: HTMLElement): () => void {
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
    const lease = leases.get(target) || { count: 0, previous: target.inert };
    lease.count++;
    leases.set(target, lease);
    target.inert = true;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const target of targets) {
      const lease = leases.get(target);
      if (!lease || --lease.count) continue;
      target.inert = lease.previous;
      leases.delete(target);
    }
  };
}

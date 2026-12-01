(command, showCue) => {
  const stateKey = Symbol.for('muxterm.browserAutomation');
  if (!window[stateKey]) {
    window[stateKey] = {};
    const releaseTarget = event => {
      if (event.isTrusted) {
        delete window[stateKey].target;
        delete window[stateKey].editRange;
      }
    };
    window.addEventListener('pointerdown', releaseTarget, true);
    window.addEventListener('keydown', releaseTarget, true);
  }
  const state = window[stateKey];
  const activeTarget = () => state.target?.isConnected ? state.target : document.activeElement;
  const cue = (target, action) => {
    if (!showCue) return;
    const rect = target.getBoundingClientRect();
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const right = Math.min(rect.right, left + (viewport?.width ?? innerWidth));
    const bottom = Math.min(rect.bottom, top + (viewport?.height ?? innerHeight));
    const x1 = Math.max(rect.left, left);
    const y1 = Math.max(rect.top, top);
    if (right <= x1 || bottom <= y1) return;
    const point = action === 'click' && !command.selector && Number.isFinite(command.x) && Number.isFinite(command.y);
    const x = point ? command.x : (x1 + right) / 2;
    const y = point ? command.y : (y1 + bottom) / 2;
    if (x < x1 || x > right || y < y1 || y > bottom) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = state.point;
    state.clearCue?.();

    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important';
    const root = host.attachShadow({mode: 'closed'});
    const marker = document.createElement('span');
    marker.style.cssText = 'position:absolute;pointer-events:none;left:0;top:0';
    const dot = document.createElement('span');
    dot.style.cssText = 'display:block;width:12px;height:12px;margin:-6px;border:2px solid white;border-radius:50%;background:#5544cf;box-shadow:0 0 0 1px #30277a,0 2px 5px #0006;box-sizing:border-box';
    const badge = document.createElement('span');
    badge.textContent = action === 'type' ? 'Agent typing' : 'Agent click';
    badge.style.cssText = 'position:absolute;top:12px;left:0;white-space:nowrap;color:white;background:#30277a;border:1px solid white;border-radius:5px;padding:3px 6px;font:600 11px system-ui';
    if (x > left + (viewport?.width ?? innerWidth) - 100) {
      badge.style.left = 'auto';
      badge.style.right = '0';
    }
    if (y > top + (viewport?.height ?? innerHeight) - 36) {
      badge.style.top = 'auto';
      badge.style.bottom = '12px';
    }
    marker.append(dot, badge);
    root.append(marker);
    document.documentElement.append(host);

    const position = (px, py) => `translate(${px}px,${py}px)`;
    marker.style.transform = position(x, y);
    state.point = {x, y};
    const lifecycle = new AbortController();
    const clear = () => {
      lifecycle.abort();
      clearTimeout(timer);
      host.remove();
      delete state.clearCue;
      delete state.point;
    };
    const timer = setTimeout(clear, 1050);
    state.clearCue = clear;
    const options = {signal: lifecycle.signal, capture:true};
    for (const event of ['resize', 'pagehide', 'popstate', 'hashchange', 'pointerdown']) {
      window.addEventListener(event, clear, options);
    }
    window.addEventListener('scroll', () => {
      const current = target.getBoundingClientRect();
      if (!target.isConnected || current.x !== rect.x || current.y !== rect.y) clear();
    }, options);
    document.addEventListener('visibilitychange', clear, options);
    viewport?.addEventListener('resize', clear, options);
    viewport?.addEventListener('scroll', clear, options);

    if (!reduced) {
      const start = from ?? {x: Math.max(left + 7, x - 44), y: Math.max(top + 7, y - 24)};
      const lift = Math.min(36, Math.hypot(x - start.x, y - start.y) / 3);
      const frames = Array.from({length: 13}, (_, index) => {
        const t = index / 12;
        return {transform: position(start.x + (x - start.x) * t,
          Math.max(Math.min(y, top + 7), start.y + (y - start.y) * t - 4 * lift * t * (1 - t)))};
      });
      marker.animate(frames, {duration: 220, easing: 'ease-out'});
      badge.animate([{opacity: 0}, {opacity: 0}], {duration: 220});
      if (action === 'click') {
        dot.animate([{boxShadow: '0 0 0 1px #5544cf'}, {boxShadow: '0 0 0 12px #5544cf00'}],
          {delay: 220, duration: 330, easing: 'ease-out'});
      }
    }
  };
  const showAction = (target, action) => {
    // A page may navigate or remove the target while handling an action.
    if (target.isConnected) {
      try { cue(target, action); } catch { /* Feedback must not change the action result. */ }
    }
  };
  const visible = (element) => element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible' &&
    !element.closest('[hidden],[aria-hidden="true"]');
  const selectorFor = (element) => {
    if (element.id && document.querySelectorAll(`#${CSS.escape(element.id)}`).length === 1) {
      return `#${CSS.escape(element.id)}`;
    }
    const parts = [];
    for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
      const siblings = [...node.parentElement.children].filter(candidate => candidate.tagName === node.tagName);
      parts.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(node) + 1})`);
    }
    return parts.join(' > ');
  };
  const nameFor = (item) => {
    const labelledBy = item.getAttribute('aria-labelledby');
    const labelled = labelledBy?.split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ').trim();
    return (item.getAttribute('aria-label') || labelled || item.labels?.[0]?.innerText ||
      item.getAttribute('alt') || item.getAttribute('title') || item.getAttribute('placeholder') ||
      item.innerText || '').trim().slice(0, 240);
  };
  const element = () => {
    const target = command.selector ? document.querySelector(command.selector) :
      document.elementFromPoint(command.x ?? 0, command.y ?? 0);
    if (!target) throw new Error('Element not found');
    if (command.selector) target.scrollIntoView({block:'nearest', inline:'nearest', behavior:'instant'});
    if (!visible(target)) throw new Error('Element is not visible');
    return target;
  };
  try {
    let result;
    switch (command.action) {
      case 'inspect':
        result = {
          title: document.title,
          url: location.href,
          text: (document.body?.innerText || '').slice(0, 2000),
          elements: [...document.querySelectorAll('a,button,input,textarea,select,[role="button"],[contenteditable="true"]')]
            .filter(visible).slice(0, 40).map(item => {
              const rect = item.getBoundingClientRect();
              return {selector: selectorFor(item), tag: item.tagName.toLowerCase(), role: item.getAttribute('role'), type: item.getAttribute('type'),
                label: nameFor(item),
                x: rect.x + rect.width / 2, y: rect.y + rect.height / 2};
            }),
        };
        break;
      case 'click': {
        const target = element();
        state.target = target;
        delete state.editRange;
        target.click();
        showAction(target, command.action);
        result = {clicked:true};
        break;
      }
      case 'type': {
        const target = command.selector ? element() : activeTarget();
        if (!target || typeof command.text !== 'string') throw new Error('Choose an element and provide text');
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
          const start = target.selectionStart ?? target.value.length;
          const end = target.selectionEnd ?? start;
          const next = target.value.slice(0, start) + command.text + target.value.slice(end);
          const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value')?.set;
          if (!setter) throw new Error('Input is not editable');
          setter.call(target, next);
          if (target.selectionStart !== null) {
            target.setSelectionRange(start + command.text.length, start + command.text.length);
          }
          target.dispatchEvent(new Event('input', {bubbles:true}));
          target.dispatchEvent(new Event('change', {bubbles:true}));
        } else if (target.isContentEditable) {
          const selection = document.getSelection();
          const currentRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
          const previousRange = (state.target === target ? state.editRange : null) ?? currentRange;
          const range = previousRange && target.contains(previousRange.commonAncestorContainer) ?
            previousRange.cloneRange() : document.createRange();
          if (!previousRange || !target.contains(previousRange.commonAncestorContainer)) {
            range.selectNodeContents(target);
            range.collapse(false);
          }
          const input = {bubbles: true, inputType: 'insertText', data: command.text};
          if (target.dispatchEvent(new InputEvent('beforeinput', {...input, cancelable: true}))) {
            range.deleteContents();
            const text = document.createTextNode(command.text);
            range.insertNode(text);
            range.setStartAfter(text);
            range.collapse(true);
            state.editRange = range;
            target.dispatchEvent(new InputEvent('input', input));
          }
        } else {
          throw new Error('Element is not editable');
        }
        state.target = target;
        showAction(target, command.action);
        result = {typed:true};
        break;
      }
      case 'key': {
        const allowed = ['Enter','Tab','Escape','Backspace','ArrowLeft','ArrowUp','ArrowRight','ArrowDown','Home','End','Delete'];
        if (!allowed.includes(command.key)) throw new Error('Unsupported key');
        const target = activeTarget();
        if (!target) throw new Error('No focused element');
        target.dispatchEvent(new KeyboardEvent('keydown', {key:command.key,bubbles:true,cancelable:true}));
        if (command.key === 'Enter' && target instanceof HTMLElement) {
          const form = target.closest('form');
          if (form && target.tagName !== 'TEXTAREA') form.requestSubmit();
        }
        target.dispatchEvent(new KeyboardEvent('keyup', {key:command.key,bubbles:true}));
        result = {pressed:command.key};
        break;
      }
      case 'scroll':
        window.scrollBy({left:command.deltaX || 0, top:command.deltaY || 0, behavior:'instant'});
        result = {scrolled:true};
        break;
      default:
        throw new Error('Unsupported browser action');
    }
    return JSON.stringify({result});
  } catch (error) {
    return JSON.stringify({error:String(error?.message || error)});
  }
}

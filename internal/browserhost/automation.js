(command, showCue) => {
  const stateKey = Symbol.for('chiso.browserAutomation');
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
  state.documentID ||= Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16)).join('-');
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
  const roleFor = item => {
    const explicit = item.getAttribute('role')?.trim().split(/\s+/)[0];
    if (explicit && /^[a-z][a-z0-9-]{0,32}$/.test(explicit)) return explicit;
    if (item.isContentEditable && !item.parentElement?.isContentEditable) return 'textbox';
    if (item instanceof HTMLInputElement) {
      return ({
        button:'button', submit:'button', reset:'button', image:'button', checkbox:'checkbox',
        radio:'radio', range:'slider', number:'spinbutton', search:'searchbox', hidden:'',
        color:'input', date:'input', file:'input', time:'input',
      })[item.type] ?? 'textbox';
    }
    if (item instanceof HTMLSelectElement) return item.multiple || item.size > 1 ? 'listbox' : 'combobox';
    if (/^H[1-6]$/.test(item.tagName)) return 'heading';
    return ({
      A:item.hasAttribute('href') ? 'link' : '', BUTTON:'button', TEXTAREA:'textbox',
      MAIN:'main', NAV:'navigation', ASIDE:'complementary', ARTICLE:'article',
      FIELDSET:'group', FORM:'form', UL:'list', OL:'list', LI:'listitem', TABLE:'table',
      TR:'row', TH:'columnheader', TD:'cell', IMG:'img', SUMMARY:'button',
    })[item.tagName] || '';
  };
  const nameFor = (item, role) => {
    const labelled = item.getAttribute('aria-labelledby')?.trim().split(/\s+/)
      .map(id => document.getElementById(id)?.textContent || '').join(' ').trim();
    const labels = [...(item.labels || [])].map(label => label.innerText).join(' ');
    const content = /^(button|link|heading|checkbox|radio|switch|tab|option|menuitem|cell|columnheader|rowheader)$/.test(role) ?
      item.innerText : '';
    return (labelled || item.getAttribute('aria-label') || labels || item.getAttribute('alt') ||
      (item instanceof HTMLInputElement && /^(button|submit|reset)$/.test(item.type) ? item.value : '') ||
      content || item.getAttribute('title') || item.getAttribute('placeholder') || '')
      .replace(/\s+/g, ' ').trim().slice(0, 120);
  };
  const statesFor = item => {
    const states = {};
    for (const state of ['checked','disabled','expanded','pressed','readonly','required','selected','current','level']) {
      const value = item.getAttribute('aria-' + state);
      if (value !== null) states[state] = value.slice(0, 32);
    }
    if (item.matches(':disabled')) states.disabled = 'true';
    if (item.required) states.required = 'true';
    if (item.readOnly) states.readonly = 'true';
    if (item instanceof HTMLInputElement && /^(checkbox|radio)$/.test(item.type)) {
      states.checked = item.indeterminate ? 'mixed' : String(item.checked);
    }
    if (/^H[1-6]$/.test(item.tagName)) states.level ||= item.tagName[1];
    return states;
  };
  const snapshot = () => {
    const nodes = [];
    const parents = new Map();
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT);
    const actionable = /^(button|link|textbox|searchbox|checkbox|radio|switch|combobox|listbox|option|tab|menuitem|menuitemcheckbox|menuitemradio|slider|spinbutton|input)$/;
    for (let item = walker.nextNode(); item && nodes.length < 100; item = walker.nextNode()) {
      const role = roleFor(item);
      if (!role || role === 'none' || role === 'presentation' || !visible(item) || item.closest('[inert]')) continue;
      const name = nameFor(item, role);
      if ((role === 'form' || role === 'img') && !name) continue;
      let depth = 0;
      for (let parent = item.parentElement; parent; parent = parent.parentElement) {
        if (parents.has(parent)) {
          depth = parents.get(parent) + 1;
          break;
        }
      }
      parents.set(item, depth);
      nodes.push({role, name, states: statesFor(item), depth,
        selector: actionable.test(role) ? selectorFor(item) : ''});
    }
    return {title: document.title, url: location.href,
      text: (document.body?.innerText || '').slice(0, 2000), nodes};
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
        result = snapshot();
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
        const target = command.selector ? element() : activeTarget();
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
    if(command.action === "inspect") result.documentID = state.documentID;
    return JSON.stringify({result});
  } catch (error) {
    return JSON.stringify({error:String(error?.message || error)});
  }
}

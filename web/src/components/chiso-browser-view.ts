import { LitElement, css, html, nothing } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { customElement, property, state } from 'lit/decorators.js';
import { Plus, RefreshCw, X } from 'lucide';
import { apiPathForHost } from '../lib/base-path.js';
import { remotesStore } from '../lib/remotes-store.js';
import { icon } from '../lib/icons.js';
import '../ui/button.js';
import { type ChisoUISelect } from '../ui/select.js';
import '../ui/select.js';

interface ViewTab { canResize?:boolean; canKeyboard?:boolean; canPointer?:boolean; canClick?:boolean; id:string; hostId:string; url:string; title:string }

interface FrameViewport { cssWidth:number; cssHeight:number }

interface ViewerControl { local?:boolean; viewer:number; controller:number; generation:number }

@customElement('chiso-browser-view')
export class ChisoBrowserView extends LitElement {
  @property() sessionId = '';
  @property() remoteHost = '';
  @property() selected = '';
  @state() private tabs: ViewTab[] = [];
  @state() private creationHost = '';
  @state() private enteringAddress = false;
  @state() private creating = false;
  @state() private creationError = '';
  @state() private status = 'Loading tabs…';
  @state() private control?: ViewerControl;
  private readonly viewportObserver = new ResizeObserver(() => this.resizeSource());
  private paintedViewport?: FrameViewport;
  private requestedDpr = 0;
  private requestedWidth = 0;
  private requestedHeight = 0;
  private composing = false;
  private activePointer?: number;
  private request?: AbortController;
  private socket?: WebSocket;
  private retry?: number;

  static override styles = css`
    :host { display:flex; flex-direction:column; width:100%; height:100%; min-width:0; min-height:0; }
    header { display:flex; align-items:center; gap:var(--ui-space-2); padding:var(--ui-space-2); border-bottom:1px solid var(--ui-border); }
    @media(any-pointer:coarse) {
      /* Keep the toolbar's touch hit areas clear of the first source row. */
      header { padding-bottom:var(--ui-space-6); }
    }
    chiso-ui-select { flex:1; min-width:0; }
    form { display:flex; align-items:center; gap:var(--ui-space-2); width:100%; }
    input, button[type=submit] { box-sizing:border-box; height:var(--ui-control-sm); border:1px solid var(--ui-border);
      border-radius:var(--ui-radius-md); background:var(--ui-surface); color:var(--ui-text); font:inherit; padding:0 var(--ui-space-4); }
    input { flex:1; min-width:0; font-size:16px; }
    button[type=submit] { cursor:pointer; font:600 var(--ui-text-sm) var(--ui-font-sans); }
    [role=alert] { padding:var(--ui-space-2); color:var(--ui-danger); }
    .identity { display:flex; flex-direction:column; flex:none; max-width:33%; color:var(--ui-text-muted); font:var(--ui-text-xs)/1.2 var(--ui-font-sans); }
    .host { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .owner { color:var(--ui-text); }
    .viewport { position:relative; display:grid; flex:1; min-height:0; min-width:0; place-items:center; grid-template: minmax(0,1fr) / minmax(0,1fr); overflow:hidden; }
    canvas { grid-area:1 / 1; width:100%; height:100%; min-height:0; min-width:0; object-fit:contain; }
    canvas[controlled] { touch-action:none; user-select:none; }
    textarea { position:absolute; width:1px; height:1px; padding:0; border:0; opacity:0; pointer-events:none; font-size:16px; }
    canvas[hidden] { display:none; }
    [role=status] { grid-area:1 / 1; color:var(--ui-text-muted); }
  `;

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener('blur', this.cancelPointer);
    void this.updateComplete.then(() => { if (this.isConnected) void this.refresh(); });
  }

  override disconnectedCallback() {
    window.removeEventListener('blur', this.cancelPointer);
    this.request?.abort();
    this.creating = this.enteringAddress = false;
    this.creationHost = this.creationError = '';
    this.disconnect();
    super.disconnectedCallback();
  }

  private disconnect() {
    this.stopResizing();
    this.clearPointer();
    this.control = undefined;
    clearTimeout(this.retry);
    this.socket?.close();
    this.socket = undefined;
  }

  private get endpoint() {
    return apiPathForHost(this.remoteHost, `/api/sdk-chats/${encodeURIComponent(this.sessionId)}/browser`);
  }

  private async refresh() {
    if (this.creating) return;
    this.request?.abort();
    const request = this.request = new AbortController();
    try {
      const response = await fetch(this.endpoint, {signal: request.signal});
      if (!response.ok) throw Error();
      const listing = await response.json() as {tabs:ViewTab[]; hostId:string; canCreate:boolean; routeCanCreate?:boolean};
      if (request.signal.aborted) return;
      this.creationHost = listing.canCreate && (!this.remoteHost || listing.routeCanCreate === true) ? listing.hostId : '';
      if (!this.creationHost) this.enteringAddress = false;
      this.tabs = listing.tabs;
      const tab = this.tabs.find(item => item.id === this.selected) || this.tabs[0];
      if (tab) {
        if (tab.id !== this.selected || !this.socket) this.connect(tab);
      } else {
        this.disconnect();
        this.status = listing.canCreate ? 'No open tabs' : 'Browser unavailable';
      }
    } catch {
      if (request.signal.aborted) return;
      this.creationHost = '';
      this.enteringAddress = false;
      if (!this.socket) this.status = 'Tabs unavailable';
    }
  }

  private async editAddress(open:boolean) {
    this.creationError = '';
    this.enteringAddress = open;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>(open ? 'input' : '[accessible-label="New tab"]')?.focus();
  }

  private async createTab(event:SubmitEvent) {
    event.preventDefault();
    if (this.creating || !this.creationHost) return;
    const url = this.renderRoot.querySelector('input')!.value.trim();
    this.request?.abort();
    const request = this.request = new AbortController();
    this.creating = true;
    this.creationError = '';
    try {
      const response = await fetch(this.endpoint, {
        method:'POST', signal:request.signal, headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'new_tab', hostId:this.creationHost, url}),
      });
      if (request.signal.aborted) return;
      if (response.status === 400) {
        this.creationError = 'Use an HTTP or HTTPS address';
        return;
      }
      if (!response.ok) throw Error();
      const tab:ViewTab = await response.json();
      if (request.signal.aborted) return;
      this.tabs = [...this.tabs, tab];
      this.connect(tab);
      await this.editAddress(false);
    } catch {
      if (request.signal.aborted) return;
      this.enteringAddress = false;
      this.creationError = 'Tab creation unconfirmed';
      this.creating = false;
      await this.refresh();
    } finally {
      if (!request.signal.aborted) this.creating = false;
    }
  }

  private connect(tab:ViewTab) {
    this.disconnect();
    this.paintedViewport = undefined;
    this.selected = tab.id;
    this.dispatchEvent(new CustomEvent('view-selected', {detail:tab.id}));
    this.status = 'Connecting…';
    const url = new URL(`${this.endpoint}/${encodeURIComponent(tab.hostId)}/tabs/${encodeURIComponent(tab.id)}/view`, location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = this.socket = new WebSocket(url, tab.hostId === 'local-mac' && !tab.canClick ? [] : ['chiso-browser-control.v2', 'chiso-browser-control.v1']);
    let viewport:FrameViewport | undefined;
    socket.onopen = () => socket.send('next');
    socket.onmessage = async ({data}) => {
      try {
        if (this.socket !== socket) return;
        if (typeof data === 'string') {
          const next = JSON.parse(data) as ViewerControl | FrameViewport;
          if ('cssWidth' in next) { viewport = next; return; }
          const changed = this.control?.generation !== next.generation;
          this.control = next;
          if (changed) {
            this.stopResizing();
            if (this.hasControl && this.canResize) this.startResizing();
            this.clearPointer();
            this.composing = false;
          }
          return;
        }
        const image = await createImageBitmap(data);
        try {
          if (this.socket !== socket) return;
          const canvas = this.renderRoot.querySelector('canvas')!;
          if (canvas.width !== image.width) canvas.width = image.width;
          if (canvas.height !== image.height) canvas.height = image.height;
          canvas.getContext('2d')!.drawImage(image, 0, 0);
          this.paintedViewport = viewport ?? {cssWidth:image.width, cssHeight:image.height};
          this.status = '';
        } finally { image.close(); }
        if (socket.readyState === WebSocket.OPEN) socket.send('next');
      } catch { socket.close(); }
    };
    socket.onclose = event => {
      if (this.socket !== socket) return;
      this.clearPointer();
      this.socket = undefined;
      this.stopResizing();
      this.control = undefined;
      this.status = event.code === 1008 ? 'Tab closed' : 'Reconnecting…';
      if (event.code !== 1008) this.retry = window.setTimeout(() => this.connect(tab), 2000);
    };
  }

  private get hasControl() {
    return !!this.control && this.control.controller === this.control.viewer;
  }

  // Monitor display changes even when the pane keeps its CSS dimensions.
  private resolution?: MediaQueryList;
  private watchDensity = () => {
    this.resolution?.removeEventListener('change', this.watchDensity);
    this.resolution = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    this.resolution.addEventListener('change', this.watchDensity);
    this.resizeSource();
  };

  private startResizing() {
    this.viewportObserver.observe(this.renderRoot.querySelector('.viewport')!);
    this.watchDensity();
  }

  private stopResizing() {
    this.resolution?.removeEventListener('change', this.watchDensity);
    this.resolution = undefined;
    this.viewportObserver.disconnect();
    this.requestedWidth = this.requestedHeight = 0;
  }

  private resizeSource() {
    if (!this.hasControl) return;
    const viewport = this.renderRoot.querySelector<HTMLElement>('.viewport')!;
    if (!viewport.clientWidth || !viewport.clientHeight) return;
    // Keep very large captures bounded while preserving their aspect ratio.
    const scale = Math.min(1, 4096 / Math.max(viewport.clientWidth, viewport.clientHeight));
    const width = Math.max(1, Math.round(viewport.clientWidth * scale));
    const height = Math.max(1, Math.round(viewport.clientHeight * scale));
    const dpr = this.socket?.protocol === 'chiso-browser-control.v2' ? window.devicePixelRatio : 1;
    if (width === this.requestedWidth && height === this.requestedHeight && dpr === this.requestedDpr) return;
    this.cancelPointer();
    this.requestedWidth = width;
    this.requestedHeight = height;
    this.requestedDpr = dpr;
    this.sendInput('resize', {width, height, dpr});
  }

  private toggleControl() {
    if (this.control && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(this.hasControl ? 'release' : 'take');
    }
  }

  private clearPointer() {
    const id = this.activePointer;
    this.activePointer = undefined;
    const canvas = this.renderRoot.querySelector('canvas');
    if (id !== undefined && canvas?.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }

  private sendInput(type:string, data:Record<string,number|string> = {}) {
    if (this.hasControl && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({type, generation:this.control!.generation, ...data}));
    }
  }

  private cancelPointer = () => {
    if (this.activePointer === undefined) return;
    this.clearPointer();
    this.sendInput('cancel');
  };

  private get currentTab() { return this.tabs.find(t => t.id === this.selected); }
  private get canResize() { return this.currentTab?.hostId !== 'local-mac' || this.currentTab.canResize; }
  private get clickOnly() { return this.currentTab?.hostId === 'local-mac' && !this.currentTab.canPointer; }

  private framePoint(event:MouseEvent) {
    const canvas = event.currentTarget as HTMLCanvasElement;
    // Wait for a frame from the requested viewport before admitting a gesture.
    if (!this.paintedViewport || (this.canResize && (this.paintedViewport.cssWidth !== this.requestedWidth || this.paintedViewport.cssHeight !== this.requestedHeight))) return;
    const box = canvas.getBoundingClientRect();
    const scale = Math.min(box.width / canvas.width, box.height / canvas.height);
    if (!scale) return;
    const width = canvas.width * scale;
    const height = canvas.height * scale;
    const x = (event.clientX - box.left - (box.width - width) / 2) / width;
    const y = (event.clientY - box.top - (box.height - height) / 2) / height;
    return {x,y,width,height,inside:x >= 0 && x < 1 && y >= 0 && y < 1};
  }

  private pointer(event:PointerEvent) {
    if (!this.hasControl || !event.isPrimary) return;
    const active = this.activePointer === event.pointerId;
    if (this.activePointer !== undefined && !active) return;
    if (event.type === 'pointercancel' || event.type === 'lostpointercapture') {
      if (active) this.cancelPointer();
      return;
    }
    const point = this.framePoint(event);
    if (!point) {
      if (active) this.cancelPointer();
      return;
    }
    const {x,y,inside} = point;
    switch (event.type) {
      case 'pointerdown':
        if (active || !inside || event.button !== 0) return;
        (event.currentTarget as HTMLCanvasElement).setPointerCapture(event.pointerId);
        this.activePointer = event.pointerId;
        const keyboard = this.renderRoot.querySelector('textarea');
        if (keyboard) {
          const box = keyboard.parentElement!.getBoundingClientRect();
          keyboard.style.left = (event.clientX - box.left) + 'px';
          keyboard.style.top = (event.clientY - box.top) + 'px';
          keyboard.focus({preventScroll:true});
        }
        if (!this.clickOnly) this.sendInput('down', {x,y});
        break;
      case 'pointermove':
        if (this.clickOnly || (!inside && !active)) return;
        // Capture can be revoked before the browser delivers got/lostpointercapture.
        if (active && (!(event.buttons & 1) || !(event.currentTarget as HTMLCanvasElement).hasPointerCapture(event.pointerId))) {
          this.cancelPointer();
          return;
        }
        // Keep selecting to the nearest edge while dragging through a letterbox.
        this.sendInput('move', {x:Math.max(0,Math.min(1-Number.EPSILON,x)), y:Math.max(0,Math.min(1-Number.EPSILON,y))});
        break;
      case 'pointerup':
        if (!active) return;
        if (!(event.currentTarget as HTMLCanvasElement).hasPointerCapture(event.pointerId)) {
          this.cancelPointer();
          return;
        }
        this.clearPointer();
        if (inside) this.sendInput(this.clickOnly ? 'click' : 'up', {x,y});
        else this.sendInput('cancel');
        break;
    }
    event.preventDefault();
  }

  private wheel(event:WheelEvent) {
    if (!this.hasControl || this.clickOnly) return;
    const point = this.framePoint(event);
    if (!point?.inside) return;
    event.preventDefault();
    const {x,y,width,height} = point;
    const page = event.deltaMode === WheelEvent.DOM_DELTA_PAGE;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    this.sendInput('wheel', {x,y, deltaX:event.deltaX * (page ? 1 : unit/width), deltaY:event.deltaY * (page ? 1 : unit/height)});
  }

  // Editing events stay on the focused input for this ownership generation.
  private currentKeyboard(event:Event) {
    const keyboard = event.currentTarget as HTMLTextAreaElement;
    return this.hasControl && keyboard.dataset.generation === String(this.control?.generation);
  }

  private key(event:KeyboardEvent) {
    event.stopPropagation();
    if (!this.currentKeyboard(event) || event.isComposing || this.composing ||
        event.keyCode === 229 || ['Dead','Process','Unidentified'].includes(event.key)) return;
    // Let the viewer browser read its clipboard and deliver one paste event.
    if (((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') ||
        (event.shiftKey && event.key === 'Insert')) return;
    event.preventDefault();
    const modifiers = Number(event.altKey) | Number(event.ctrlKey) << 1 |
      Number(event.metaKey) << 2 | Number(event.shiftKey) << 3;
    const printable = (!event.ctrlKey && !event.metaKey || event.getModifierState('AltGraph')) &&
      [...event.key].length === 1;
    const text = event.key === 'Enter' ? '\r' : printable ? event.key : '';
    this.sendInput(event.type === 'keydown' ? 'keyDown' : 'keyUp',
      {key:event.key, code:event.code, keyCode:event.keyCode, modifiers, text});
  }

  private composition(event:CompositionEvent) {
    event.stopPropagation();
    if (!this.currentKeyboard(event)) return;
    if (event.type === 'compositionstart') {
      this.composing = true;
    } else if (this.composing) {
      const done = event.type === 'compositionend';
      this.sendInput(done ? 'commit' : 'preedit', {text:event.data});
      this.composing = !done;
      if (done) (event.currentTarget as HTMLTextAreaElement).value = '';
    }
  }

  private insertText(text:string) {
    // Each chunk fits the socket limit even after JSON escaping.
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + 8192, text.length);
      if (end < text.length && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end--;
      this.sendInput('text', {text:text.slice(start,end)});
      start = end;
    }
  }

  private paste(event:ClipboardEvent) {
    event.stopPropagation();
    event.preventDefault();
    if (this.currentKeyboard(event)) this.insertText(event.clipboardData?.getData('text/plain') ?? '');
  }

  private beforeInput(event:InputEvent) {
    event.stopPropagation();
    if (!this.currentKeyboard(event) || event.isComposing || this.composing) return;
    // Soft keyboards and dictation can insert text without a physical key.
    event.preventDefault();
    if (event.inputType === 'insertText' && event.data) this.insertText(event.data);
    if (event.inputType === 'insertLineBreak') this.insertText('\n');
    if (event.inputType === 'deleteContentBackward' || event.inputType === 'deleteContentForward') {
      const backward = event.inputType === 'deleteContentBackward';
      const key = backward ? 'Backspace' : 'Delete';
      const data = {key, code:key, keyCode:backward ? 8 : 46};
      this.sendInput('keyDown', data);
      this.sendInput('keyUp', data);
    }
  }

  private blurKeyboard(event:FocusEvent) {
    if (this.currentKeyboard(event)) this.sendInput('blur');
    this.composing = false;
    (event.currentTarget as HTMLTextAreaElement).value = '';
  }

  override render() {
    const selected = this.tabs.find(tab => tab.id === this.selected);
    const mac = selected?.hostId === 'local-mac';
    const hostLabel = this.remoteHost
      ? remotesStore.get(this.remoteHost)?.name || this.remoteHost.replace(/^ssh:/, '')
      : mac ? 'Mac browser' : 'Local Chromium';
    return html`<header>
      ${this.enteringAddress ? html`<form @submit=${this.createTab}
        @keydown=${(event:KeyboardEvent) => {
          if (event.key === 'Escape' && !this.creating) { event.stopPropagation(); void this.editAddress(false); }
        }}>
        <input type="url" required aria-label="Tab address" placeholder="https://…" autocomplete="off" spellcheck="false"
          ?readonly=${this.creating} @input=${() => { this.creationError = ''; }}>
        <button type="submit" ?disabled=${this.creating}>Open</button>
        <chiso-ui-button icon-only size="small" variant="quiet" accessible-label="Cancel" tooltip="Cancel"
          ?disabled=${this.creating} @click=${() => this.editAddress(false)}>${icon(X, {size:16})}</chiso-ui-button>
      </form>` : html`
      <chiso-ui-select size="small" aria-label="Shared browser tab" .value=${this.tabs.length ? this.selected : ''}
        .options=${this.tabs.length ? this.tabs.map(tab => ({value:tab.id,label:tab.url || tab.title})) : [{value:'',label:'Shared tabs'}]}
        @change=${(event:Event) => {
          const tab = this.tabs.find(item => item.id === (event.target as ChisoUISelect).value);
          if (tab) this.connect(tab);
        }}></chiso-ui-select>
      ${selected ? html`
        <span class="identity"><span class="host" title=${hostLabel}>${hostLabel}</span>
          <span class="owner" aria-live="polite">${mac && !selected.canClick ? 'View only' : this.control?.local ? 'Mac user' : this.control ? (this.control.controller ? `Viewer ${this.control.controller}` : 'No controller') : '—'}</span>
        </span>
        ${mac && !selected.canClick ? nothing : html`<chiso-ui-button size="small" ?disabled=${!this.control} @click=${this.toggleControl}>${this.hasControl ? 'Release' : 'Take control'}</chiso-ui-button>`}` : nothing}
      ${this.creationHost ? html`<chiso-ui-button icon-only size="small" variant="quiet" accessible-label="New tab" tooltip="New tab"
        @click=${() => this.editAddress(true)}>${icon(Plus, {size:16})}</chiso-ui-button>` : nothing}
      <chiso-ui-button icon-only variant="quiet" size="small" accessible-label="Refresh tabs" @click=${this.refresh}>${icon(RefreshCw, {size:16})}</chiso-ui-button>`}
    </header>${this.creationError ? html`<span role="alert">${this.creationError}</span>` : nothing}
    <div class="viewport"><canvas ?controlled=${this.hasControl}
      @pointerdown=${this.pointer} @pointermove=${this.pointer} @pointerup=${this.pointer}
      @pointercancel=${this.pointer} @lostpointercapture=${this.pointer} @wheel=${this.wheel} ?hidden=${!!this.status} aria-label="Shared browser page"></canvas>
      ${(!mac || selected?.canKeyboard) && this.hasControl && !this.status ? keyed(this.control!.generation, html`<textarea
        aria-label="Shared page keyboard" data-generation=${this.control!.generation} autocapitalize="off"
        autocomplete="off" spellcheck="false" @keydown=${this.key} @keyup=${this.key} @beforeinput=${this.beforeInput}
        @compositionstart=${this.composition} @compositionupdate=${this.composition} @compositionend=${this.composition}
        @blur=${this.blurKeyboard} @paste=${this.paste}></textarea>`) : nothing}
      ${this.status ? html`<span role="status">${this.status}</span>` : nothing}</div>`;
  }
}

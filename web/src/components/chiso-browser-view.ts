import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { RefreshCw } from 'lucide';
import { apiPathForHost } from '../lib/base-path.js';
import { icon } from '../lib/icons.js';
import '../ui/button.js';
import { type ChisoUISelect } from '../ui/select.js';
import '../ui/select.js';

interface ViewTab { id:string; hostId:string; url:string; title:string }

interface ViewerControl { viewer:number; controller:number; generation:number }

@customElement('chiso-browser-view')
export class ChisoBrowserView extends LitElement {
  @property() sessionId = '';
  @property() selected = '';
  @state() private tabs: ViewTab[] = [];
  @state() private status = 'Loading tabs…';
  @state() private control?: ViewerControl;
  private activePointer?: number;
  private request?: AbortController;
  private socket?: WebSocket;
  private retry?: number;

  static override styles = css`
    :host { display:flex; flex-direction:column; width:100%; height:100%; min-width:0; min-height:0; }
    header { display:flex; align-items:center; gap:var(--ui-space-2); padding:var(--ui-space-2); border-bottom:1px solid var(--ui-border); }
    chiso-ui-select { flex:1; min-width:0; }
    .identity { display:flex; flex-direction:column; flex:none; color:var(--ui-text-muted); font:var(--ui-text-xs)/1.2 var(--ui-font-sans); }
    .owner { color:var(--ui-text); }
    .viewport { display:grid; flex:1; min-height:0; min-width:0; place-items:center; overflow:hidden; }
    canvas { grid-area:1 / 1; width:100%; height:100%; min-height:0; min-width:0; object-fit:contain; }
    canvas[controlled] { touch-action:none; user-select:none; }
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
    this.disconnect();
    super.disconnectedCallback();
  }

  private disconnect() {
    this.clearPointer();
    this.control = undefined;
    clearTimeout(this.retry);
    this.socket?.close();
    this.socket = undefined;
  }

  private get endpoint() {
    return apiPathForHost('', `/api/sdk-chats/${encodeURIComponent(this.sessionId)}/browser`);
  }

  private async refresh() {
    this.request?.abort();
    const request = this.request = new AbortController();
    try {
      const response = await fetch(this.endpoint, {signal: request.signal});
      if (!response.ok) throw Error();
      const listing = await response.json() as {tabs:ViewTab[]; canCreate:boolean};
      if (request.signal.aborted) return;
      this.tabs = listing.tabs;
      const tab = this.tabs.find(item => item.id === this.selected) || this.tabs[0];
      if (tab) {
        if (tab.id !== this.selected || !this.socket) this.connect(tab);
      } else {
        this.disconnect();
        this.status = listing.canCreate ? 'No open tabs' : 'Browser unavailable';
      }
    } catch {
      if (!request.signal.aborted && !this.socket) this.status = 'Tabs unavailable';
    }
  }

  private connect(tab:ViewTab) {
    this.disconnect();
    this.selected = tab.id;
    this.dispatchEvent(new CustomEvent('view-selected', {detail:tab.id}));
    this.status = 'Connecting…';
    const url = new URL(`${this.endpoint}/${encodeURIComponent(tab.hostId)}/tabs/${encodeURIComponent(tab.id)}/view`, location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = this.socket = new WebSocket(url, 'chiso-browser-control.v1');
    socket.onopen = () => socket.send('next');
    socket.onmessage = async ({data}) => {
      try {
        if (this.socket !== socket) return;
        if (typeof data === 'string') {
          const next = JSON.parse(data) as ViewerControl;
          if (this.control?.generation !== next.generation) this.clearPointer();
          this.control = next;
          return;
        }
        const image = await createImageBitmap(data);
        try {
          if (this.socket !== socket) return;
          const canvas = this.renderRoot.querySelector('canvas')!;
          if (canvas.width !== image.width) canvas.width = image.width;
          if (canvas.height !== image.height) canvas.height = image.height;
          canvas.getContext('2d')!.drawImage(image, 0, 0);
          this.status = '';
        } finally { image.close(); }
        if (socket.readyState === WebSocket.OPEN) socket.send('next');
      } catch { socket.close(); }
    };
    socket.onclose = event => {
      if (this.socket !== socket) return;
      this.clearPointer();
      this.socket = undefined;
      this.control = undefined;
      this.status = event.code === 1008 ? 'Tab closed' : 'Reconnecting…';
      if (event.code !== 1008) this.retry = window.setTimeout(() => this.connect(tab), 2000);
    };
  }

  private get hasControl() {
    return !!this.control && this.control.controller === this.control.viewer;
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

  private sendInput(type:string, data:Record<string,number> = {}) {
    if (this.hasControl && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({type, generation:this.control!.generation, ...data}));
    }
  }

  private cancelPointer = () => {
    if (this.activePointer === undefined) return;
    this.clearPointer();
    this.sendInput('cancel');
  };

  private framePoint(event:MouseEvent) {
    const canvas = event.currentTarget as HTMLCanvasElement;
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
        this.sendInput('down', {x,y});
        break;
      case 'pointermove':
        if (!inside && !active) return;
        if (active && !(event.buttons & 1)) { this.cancelPointer(); return; }
        // Keep selecting to the nearest edge while dragging through a letterbox.
        this.sendInput('move', {x:Math.max(0,Math.min(1-Number.EPSILON,x)), y:Math.max(0,Math.min(1-Number.EPSILON,y))});
        break;
      case 'pointerup':
        if (!active) return;
        this.clearPointer();
        if (inside) this.sendInput('up', {x,y});
        else this.sendInput('cancel');
        break;
    }
    event.preventDefault();
  }

  private wheel(event:WheelEvent) {
    if (!this.hasControl) return;
    const point = this.framePoint(event);
    if (!point?.inside) return;
    event.preventDefault();
    const {x,y,width,height} = point;
    const page = event.deltaMode === WheelEvent.DOM_DELTA_PAGE;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    this.sendInput('wheel', {x,y, deltaX:event.deltaX * (page ? 1 : unit/width), deltaY:event.deltaY * (page ? 1 : unit/height)});
  }

  override render() {
    return html`<header>
      <chiso-ui-select size="small" aria-label="Shared browser tab" .value=${this.tabs.length ? this.selected : ''}
        .options=${this.tabs.length ? this.tabs.map(tab => ({value:tab.id,label:tab.url || tab.title})) : [{value:'',label:'Shared tabs'}]}
        @change=${(event:Event) => {
          const tab = this.tabs.find(item => item.id === (event.target as ChisoUISelect).value);
          if (tab) this.connect(tab);
        }}></chiso-ui-select>
      ${this.tabs.some(tab => tab.id === this.selected) ? html`
        <span class="identity"><span>Local Chromium</span>
          <span class="owner" aria-live="polite">${this.control ? (this.control.controller ? `Viewer ${this.control.controller}` : 'No controller') : '—'}</span>
        </span>
        <chiso-ui-button size="small" ?disabled=${!this.control} @click=${this.toggleControl}>${this.hasControl ? 'Release' : 'Take control'}</chiso-ui-button>` : nothing}
      <chiso-ui-button icon-only variant="quiet" size="small" accessible-label="Refresh tabs" @click=${this.refresh}>${icon(RefreshCw, {size:16})}</chiso-ui-button>
    </header><div class="viewport"><canvas ?controlled=${this.hasControl}
      @pointerdown=${this.pointer} @pointermove=${this.pointer} @pointerup=${this.pointer}
      @pointercancel=${this.pointer} @lostpointercapture=${this.pointer} @wheel=${this.wheel} ?hidden=${!!this.status} aria-label="Shared browser page"></canvas>
      ${this.status ? html`<span role="status">${this.status}</span>` : nothing}</div>`;
  }
}

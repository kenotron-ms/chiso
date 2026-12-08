import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { apiPath } from '../lib/base-path.js';
import { icon } from '../lib/icons.js';
import { RefreshCw, X } from 'lucide';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import xtermCSS from '@xterm/xterm/css/xterm.css?inline';
import '../ui/dialog.js';
import '../ui/button.js';
import '../ui/switch.js';
import codex from '../assets/agent-library/icons/codex.png?url';
import claude from '../assets/agent-library/icons/claude.png?url';
import antigravity from '../assets/agent-library/icons/antigravity.png?url';
import copilot from '../assets/agent-library/icons/copilot.svg?url';
import opencode from '../assets/agent-library/icons/opencode.svg?url';
import pi from '../assets/agent-library/icons/pi.svg?url';
import deepseek from '../assets/agent-library/icons/deepseek.png?url';
import amplifier from '../assets/agent-library/icons/amplifier.png?url';

interface AgentOperation { id: string; kind: string; state: string; authConfirmed?: boolean; workspace?: string; pane?: number; error?: string }
export interface LibraryAgent {
  id: string; name: string; installation: 'unknown' | 'absent' | 'present'; enabled: boolean;
  auth: string; runtime: string; revision: number; checking?: boolean;
  version?: string; latestVersion?: string; updateAvailable: boolean; uncertainty?: string; error?: string;
  operation?: AgentOperation;
}
export const AGENT_LIBRARY_NAMES: Record<string,string> = {codex:'Codex',claude:'Claude Code',antigravity:'Antigravity',copilot:'GitHub Copilot',opencode:'OpenCode',pi:'Pi',deepseek:'DeepSeek Harness','amplifier-unified':'Amplifier'};
const marks: Record<string, string> = { codex, claude, antigravity, copilot, opencode, pi, deepseek, 'amplifier-unified': amplifier };
const tileColors: Record<string,string> = Object.fromEntries(Object.keys(AGENT_LIBRARY_NAMES).map(id=>[id,`var(--ui-agent-tile-${id})`]));
const contexts: Record<string, string> = { codex: 'ChatGPT', claude: 'Claude', antigravity: 'Google' };
function description(a: LibraryAgent): string {
  const parts = [a.name, a.installation === 'absent' ? 'Not installed' : a.installation === 'present' ? 'Installed' : 'Installation unknown'];
  if (a.installation === 'present') parts.push(a.enabled ? 'Enabled' : 'Disabled');
  if (a.operation && !a.operation.authConfirmed && ['running', 'uncertain'].includes(a.operation.state)) parts.push(a.operation.kind === 'auth' ? 'Official sign-in' : a.operation.kind === 'update' ? 'Updating' : 'Installing');
  if (a.runtime === 'running' || a.runtime === 'starting') parts.push(a.runtime);
  if (a.error) parts.push(a.error);
  if (a.uncertainty) parts.push(a.uncertainty);
  if (a.id === 'deepseek') parts.push('DeepSeek vendor icon');
  return parts.join('. ');
}

@customElement('chiso-agent-library')
export class ChisoAgentLibrary extends LitElement {
  @state() private agents: LibraryAgent[] = Object.entries(AGENT_LIBRARY_NAMES).map(([id,name])=>({id,name,installation:'unknown',enabled:false,auth:'unknown',runtime:'unknown',revision:0,updateAvailable:false}));
  @state() private selected = '';
  @state() private busy: ReadonlySet<string> = new Set();
  @state() private error = '';
  @state() private actionErrors: ReadonlyMap<string,string> = new Map();
  private timer?: number;
  private generation = 0;
  private readonly resumed = (): void => { if (!document.hidden) { void fetch(apiPath('/api/ai/library/reconcile'),{method:'POST',headers:{'X-Chiso-Connection-Request':'1'}}); void this.load(); } };
  static override styles = css`
    :host { display:block; }
    h2 { margin:0 0 var(--ui-space-4); font-size:var(--ui-text-4xl); letter-spacing:-.035em; }
    .intro { margin:0; color:var(--ui-text-muted); line-height:1.5; }
    .grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:var(--ui-space-10) var(--ui-space-8); max-width:var(--ui-agent-library-width); padding:var(--ui-space-11) 0 var(--ui-space-8); }
    .agent { appearance:none; display:flex; flex-direction:column; align-items:center; gap:var(--ui-space-6); padding:var(--ui-space-5) var(--ui-space-2); background:transparent; border:0; color:var(--ui-text); font:inherit; cursor:pointer; border-radius:var(--ui-radius-xl); }
    .agent:focus-visible { outline:var(--ui-space-1) solid var(--ui-focus); outline-offset:var(--ui-space-3); }
    .tile { position:relative; display:grid; place-items:center; width:var(--ui-agent-icon-size); height:var(--ui-agent-icon-size); border-radius:var(--ui-agent-icon-radius); box-shadow:var(--ui-shadow-control); }
    .tile::before { content:''; position:absolute; inset:0; border-radius:inherit; background:var(--tile-color,var(--ui-agent-mark-surface)); }
    .tile img { position:relative; color-scheme:light; width:var(--ui-agent-mark-size); height:var(--ui-agent-mark-size); object-fit:contain; border-radius:var(--ui-radius-lg); }
    img.native-size { object-fit:scale-down; }
    .absent::before,.absent img { filter:grayscale(1); }
    .installing::before,.installing img { animation:installation 1.6s ease-in-out infinite alternate; }
    .name { font-size:var(--ui-text-lg); font-weight:550; text-align:center; overflow-wrap:anywhere; }
    .dot { position:absolute; top:calc(-1 * var(--ui-space-2)); right:calc(-1 * var(--ui-space-2)); width:var(--ui-agent-dot-size); height:var(--ui-agent-dot-size); border-radius:var(--ui-radius-pill); background:var(--ui-agent-running); border:var(--ui-space-1) solid var(--ui-surface-overlay); }
    .dot.failure { background:var(--ui-danger); }
    .dot.starting { animation:connecting 1.2s ease-in-out infinite alternate; }
    chiso-ui-dialog { --ui-dialog-compact-width:var(--ui-agent-dialog-width); --ui-dialog-compact-max-height:90dvh; }
    .details { padding:var(--ui-space-8); overflow:auto; max-height:82dvh; box-sizing:border-box; }
    header { display:flex; gap:var(--ui-space-6); align-items:center; padding-bottom:var(--ui-space-8); border-bottom:var(--ui-divider-thickness) solid var(--ui-border); }
    header img { background:var(--ui-agent-mark-surface); color-scheme:light; width:var(--ui-agent-header-mark-size); height:var(--ui-agent-header-mark-size); border-radius:var(--ui-radius-xl); object-fit:contain; }
    header img.native-size { object-fit:scale-down; }
    h3 { margin:0; font-size:var(--ui-text-3xl); letter-spacing:-.025em; }
    .context { color:var(--ui-text-muted); font-size:var(--ui-text-sm); margin-top:var(--ui-space-2); }
    header .icon-button { margin-left:auto; align-self:flex-start; }
    .row { display:flex; align-items:center; gap:var(--ui-space-6); min-height:var(--ui-agent-row-size); padding-top:var(--ui-space-7); }
    .row .refresh { margin-left:auto; }
    .installed { font-size:var(--ui-text-lg); }
    .versions { margin:var(--ui-space-4) 0 0; color:var(--ui-text-muted); font-size:var(--ui-text-sm); line-height:1.5; }
    .error { color:var(--ui-danger); font-size:var(--ui-text-md); line-height:1.5; }
    .uncertain { color:var(--ui-text-muted); font-size:var(--ui-text-md); }
    .spinner { display:inline-block; width:1em; height:1em; border:var(--ui-space-1) solid var(--ui-border); border-top-color:var(--ui-text); border-radius:var(--ui-radius-pill); animation:spin .8s linear infinite; }
    @keyframes spin { to { transform:rotate(360deg); } }
    @keyframes installation { from { filter:grayscale(1); } to { filter:grayscale(0); } }
    @keyframes connecting { from { opacity:.3; } to { opacity:1; } }
    @media (prefers-reduced-motion:reduce) { .spinner,.installing::before,.installing img,.dot.starting { animation:none; } }
    @media (max-width:500px) { .grid { gap:var(--ui-space-8) var(--ui-space-5); padding-top:var(--ui-space-8); } .tile { width:var(--ui-agent-icon-size-phone); height:var(--ui-agent-icon-size-phone); border-radius:var(--ui-radius-2xl); } .tile img { width:var(--ui-agent-mark-size-phone); height:var(--ui-agent-mark-size-phone); } .name { font-size:var(--ui-text-sm); } .details { padding:var(--ui-space-7); } }
  `;
  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('visibilitychange', this.resumed);
    window.addEventListener('focus', this.resumed);
    void this.load();
  }
  override disconnectedCallback(): void {
    ++this.generation; window.clearTimeout(this.timer);
    document.removeEventListener('visibilitychange', this.resumed);
    window.removeEventListener('focus', this.resumed);
    super.disconnectedCallback();
  }
  private async load(): Promise<void> {
    const generation = ++this.generation;
    window.clearTimeout(this.timer);
    try {
      const response = await fetch(apiPath('/api/ai/library'));
      if (!response.ok) throw new Error('Could not read agent library');
      const data = await response.json() as { agents: LibraryAgent[] };
      if (!Array.isArray(data.agents)) throw new Error('Could not read agent library');
      if (generation !== this.generation || !this.isConnected) return;
      const terminalHadFocus = !!this.renderRoot.querySelector('chiso-agent-terminal')?.matches(':focus-within');
      const selected = this.selected;
      this.agents = data.agents; this.error = '';
      this.dispatchEvent(new CustomEvent('library-state', { detail: this.agents, bubbles: true, composed: true }));
      if (terminalHadFocus) {
        await this.updateComplete;
        if (this.selected === selected && !this.renderRoot.querySelector('chiso-agent-terminal')) {
          const control = this.renderRoot.querySelector<LitElement>('.row chiso-ui-switch, .row chiso-ui-button:not([disabled])');
          if (control) await control.updateComplete;
          const target = control?.shadowRoot?.querySelector<HTMLElement>('button:not(:disabled),input:not(:disabled)') || this.renderRoot.querySelector<LitElement>('.details header chiso-ui-button')?.shadowRoot?.querySelector<HTMLElement>('button');
          if (target?.isConnected && this.selected === selected) target.focus({preventScroll:true});
        }
      }
    } catch (error) { if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Could not read agent library'; }
    finally { if (generation === this.generation && this.isConnected) this.timer = window.setTimeout(() => void this.load(), document.hidden ? 15_000 : 2000); }
  }
  private async action(a: LibraryAgent, action: string): Promise<void> {
    if (this.busy.has(a.id)) return;
    this.busy = new Set([...this.busy, a.id]);
    try {
      const response = await fetch(apiPath(`/api/ai/library/${a.id}/${action}`), { method: 'POST', headers: { 'X-Chiso-Connection-Request': '1' } });
      if (!response.ok) throw new Error((await response.text()).trim() || 'Agent operation failed');
      const errors = new Map(this.actionErrors); errors.delete(a.id); this.actionErrors = errors;
      await this.load();
    } catch (error) { this.actionErrors = new Map([...this.actionErrors, [a.id, error instanceof Error ? error.message : 'Agent operation failed']]); }
    finally { this.busy = new Set([...this.busy].filter(id => id !== a.id)); }
  }
  private openAgent(a: LibraryAgent): void {
    this.selected = a.id;
    if (!a.operation || (!['running','uncertain'].includes(a.operation.state) || a.operation.authConfirmed)) void this.action(a, 'refresh');
  }
  private details(a: LibraryAgent) {
    const operation = a.operation && !a.operation.authConfirmed && ['running', 'uncertain'].includes(a.operation.state) ? a.operation : undefined;
    const busy = this.busy.has(a.id) || a.checking || !!operation;
    const installed = a.installation === 'present';
    const terminal = operation && ['install','update','auth'].includes(operation.kind);
    return html`<chiso-ui-dialog open size="compact" label=${a.name} @dismiss=${(event: Event) => { event.stopPropagation(); this.selected = ''; }}>
      <div class="details">
        <header><img class=${a.id === 'amplifier-unified' ? 'native-size' : ''} src=${marks[a.id]} alt=""><div><h3>${a.name}</h3>${contexts[a.id] ? html`<div class="context">${contexts[a.id]}</div>` : nothing}</div><chiso-ui-button class="icon-button" variant="quiet" icon-only accessible-label="Close" @click=${() => { this.selected = ''; }}>${icon(X, { size: 18 })}</chiso-ui-button></header>
        <div class="row" aria-busy=${busy ? 'true' : 'false'}>
          ${operation?.kind === 'install' || operation?.kind === 'update'
            ? html`<span>${operation.kind === 'install' ? 'Installing…' : 'Updating…'}</span>`
            : installed ? a.updateAvailable ? html`<chiso-ui-button variant="primary" ?disabled=${busy} @click=${() => void this.action(a, 'update')}>Update</chiso-ui-button>` : html`<span class="installed">Installed</span>`
            : a.installation === 'absent' ? html`<chiso-ui-button variant="primary" ?disabled=${busy} @click=${() => void this.action(a, 'install')}>Install</chiso-ui-button>` : html`<span>Installation unknown</span>`}
          ${busy ? html`<span class="spinner" role="status" aria-label=${operation?.kind === 'auth' ? 'Awaiting official sign-in' : 'Loading'}></span>` : installed ? html`<chiso-ui-switch label=${a.enabled ? 'Enabled' : 'Disabled'} .checked=${a.enabled} @change=${(e: CustomEvent<{ checked: boolean }>) => void this.action(a, e.detail.checked ? 'enable' : 'disable')}></chiso-ui-switch>` : nothing}
          <chiso-ui-button class="icon-button refresh" variant="quiet" icon-only accessible-label=${`Refresh ${a.name}`} ?disabled=${busy} @click=${() => void this.action(a, 'refresh')}>${icon(RefreshCw, { size: 18 })}</chiso-ui-button>
        </div>
        <p class="versions">${installed ? `Installed version ${a.version || 'unknown'} · ` : ''}Latest version ${a.latestVersion || 'not checked'}</p>
        ${a.error || this.actionErrors.has(a.id) ? html`<p class="error" role="alert">${a.error || this.actionErrors.get(a.id)}</p>` : nothing}
        ${a.uncertainty || operation?.error ? html`<p class="uncertain">${a.uncertainty || operation?.error}</p>` : nothing}
        ${terminal && operation.workspace ? keyed(operation.id, html`<chiso-agent-terminal .agent=${a.id} .operation=${operation.id}></chiso-agent-terminal>`) : nothing}
      </div>
    </chiso-ui-dialog>`;
  }
  override render() {
    const selected = this.agents.find(a => a.id === this.selected);
    return html`<h2>Agents</h2><p class="intro">Choose an agent to set it up or manage it.</p>
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
      <div class="grid" aria-label="Agent library">${this.agents.map(a => {
        const installing = a.operation && !a.operation.authConfirmed && ['running', 'uncertain'].includes(a.operation.state) && a.operation.kind === 'install';
        const state = description(a);
        return html`<button class="agent" data-agent=${a.id} title=${state} aria-label=${state} @click=${() => this.openAgent(a)}>
          <span style=${`--tile-color:${tileColors[a.id] || 'var(--ui-agent-mark-surface)'}`} class=${`tile ${installing ? 'installing' : a.installation === 'absent' ? 'absent' : ''}`}>
            <img class=${a.id === 'amplifier-unified' ? 'native-size' : ''} src=${marks[a.id]} alt="">
            ${a.error || !this.error && (a.runtime === 'running' || a.runtime === 'starting') ? html`<span class=${`dot ${a.error ? 'failure' : a.runtime === 'starting' ? 'starting' : ''}`} aria-hidden="true"></span>` : nothing}
          </span><span class="name">${a.name}</span>
        </button>`;
      })}</div>${selected ? this.details(selected) : nothing}`;
  }
}

const xtermStyles = new CSSStyleSheet();
xtermStyles.replaceSync(xtermCSS);

@customElement('chiso-agent-terminal')
export class ChisoAgentTerminal extends LitElement {
  @property() agent = '';
  @property() operation = '';
  private terminal?: Terminal;
  private socket?: WebSocket;
  private observer?: ResizeObserver;
  private reconnect?: number;
  @state() private connected = false;
  static override styles = [xtermStyles, css`
    :host { position:relative; display:block; padding:var(--ui-space-5); margin-top:var(--ui-space-7); border-radius:var(--ui-radius-lg); background:var(--ui-agent-terminal-background); }
    .connection { position:absolute; top:var(--ui-space-7); right:var(--ui-space-7); padding:var(--ui-space-3) var(--ui-space-4); background:var(--ui-agent-terminal-background); color:var(--ui-agent-terminal-foreground); font:var(--ui-text-sm) var(--ui-font-mono,monospace); pointer-events:none; }
    #terminal { height:var(--ui-agent-terminal-height); min-height:var(--ui-agent-terminal-min-height); }
    @media(max-width:500px) { :host { padding:var(--ui-space-4); } }
  `];
  protected override firstUpdated(): void {
    const terminal = new Terminal({ disableStdin:true, fontSize: matchMedia('(max-width:500px)').matches ? 10 : 10.5, fontFamily: 'ui-monospace,monospace', cursorBlink: !matchMedia('(prefers-reduced-motion:reduce)').matches, theme: { background: getComputedStyle(this).getPropertyValue('--ui-agent-terminal-background').trim() }, scrollback: 3000 });
    // sessiond's VTBuffer owns these exact queries. Never send duplicate replies.
    terminal.parser.registerCsiHandler({ final: 'n' }, params => params.length === 1 && params[0] === 6);
    terminal.parser.registerOscHandler(11, value => value === '?');
    this.terminal = terminal;
    const fit = new FitAddon(); terminal.loadAddon(fit);
    terminal.loadAddon(new WebLinksAddon());
    terminal.open(this.renderRoot.querySelector('#terminal') as HTMLElement);
    const resize = (): void => { fit.fit(); this.send({ cols: terminal.cols, rows: terminal.rows }); };
    terminal.onData(input => this.send({ input }));
    this.observer = new ResizeObserver(resize); this.observer.observe(this);
    if (this.agent && this.operation) this.connect(resize);
  }
  private send(value: unknown): void { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(value)); }
  private connect(resize: () => void): void {
    const url = new URL(apiPath(`/api/ai/library/${this.agent}/terminal`), location.href); url.searchParams.set('operation',this.operation); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url); this.socket = socket; socket.binaryType = 'arraybuffer';
    socket.onopen = () => { this.connected = true; if (this.terminal) this.terminal.options.disableStdin = false; this.terminal?.reset(); resize(); this.terminal?.focus(); };
    socket.onmessage = event => { if (event.data instanceof ArrayBuffer) this.terminal?.write(new Uint8Array(event.data)); };
    socket.onclose = () => { this.connected = false; if (this.terminal) this.terminal.options.disableStdin = true; if (this.isConnected) this.reconnect = window.setTimeout(() => this.connect(resize), 2000); };
  }
  override disconnectedCallback(): void { window.clearTimeout(this.reconnect); this.observer?.disconnect(); if (this.socket) this.socket.onclose = null; this.socket?.close(); this.terminal?.dispose(); super.disconnectedCallback(); }
  override render() { return html`<div id="terminal" role="region" aria-label="Official agent setup terminal" aria-busy=${this.connected ? 'false' : 'true'}></div>${!this.connected ? html`<span class="connection" role="status">Connecting…</span>` : nothing}`; }
}

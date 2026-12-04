import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { apiPath } from '../lib/base-path.js';
import { remoteChatPath } from '../lib/remote-chat-routes.js';
import { sdkChats, sdkHarnessLabel, type SDKHarnessName } from '../lib/sdk-chats.js';
import '../ui/dialog.js';
import '../ui/button.js';
import '../ui/select.js';
import '../ui/text-field.js';
import type {MuxUISelect} from '../ui/select.js';
import type {MuxUITextField} from '../ui/text-field.js';

export interface ChatPurgeItem { id:string; title?:string; harness:string; archivedAt:string; state:string; detail?:string; native:string; fileBytes:number }
export interface ChatPurgeBatch { id:string; createdAt:string; cutoff:string; state:string; missingDates:number; excluded:number; more:boolean; items:ChatPurgeItem[]; sqlite:string }
const receiptKey = (host:string) => `mux-chat-purge:${host || 'local'}`;
@customElement('mux-chat-purge')
export class MuxChatPurge extends LitElement {
  @property({type:Boolean}) open = false;
  @property() host = '';
  @property({attribute:false}) batch?:ChatPurgeBatch;
  @state() private cutoff = new Date(Date.now()-90*86400000).toISOString().slice(0,10);
  @state() private selected = new Set<string>();
  @state() private unfinished:ChatPurgeBatch[]=[];
  @state() private confirmation = '';
  @state() private busy = false;
  @state() private processing = false;
  @state() private error = '';
  private generation = 0;
  static override styles = css`
    :host { display:contents; font:var(--ui-text-sm)/1.5 var(--ui-font-sans); color:var(--ui-text); }
    * { box-sizing:border-box; }
    .surface { display:flex; flex-direction:column; height:100%; min-height:0; }
    header,footer { padding:var(--ui-space-6); flex:none; }
    header { border-bottom:1px solid var(--ui-border); }
    h2 { margin:0 0 var(--ui-space-2); font-size:var(--ui-text-lg); font-weight:600; }
    p { margin:var(--ui-space-2) 0; max-width:72ch; }
    .muted,small { color:var(--ui-text-muted); }
    main { overflow:auto; padding:var(--ui-space-6); min-height:0; flex:1; }
    .controls,.actions { display:flex; flex-wrap:wrap; align-items:end; gap:var(--ui-space-4); }
    label { display:flex; flex-direction:column; gap:var(--ui-space-2); }
    input { min-height:var(--ui-control-md); border:1px solid var(--ui-border); border-radius:var(--ui-radius-sm); padding:var(--ui-space-2) var(--ui-space-3); background:var(--ui-surface); color:var(--ui-text); font:inherit; }
    input:focus-visible { outline:2px solid var(--ui-focus); outline-offset:2px; }
    input[type=checkbox] { accent-color:var(--ui-text); width:var(--ui-icon-md); height:var(--ui-icon-md); min-height:var(--ui-icon-md); flex:none; }
    .all { flex-direction:row; align-items:center; margin:var(--ui-space-5) 0 var(--ui-space-3); }
    ul { list-style:none; padding:0; margin:var(--ui-space-3) 0; border-top:1px solid var(--ui-border); }
    li { border-bottom:1px solid var(--ui-border); padding:var(--ui-space-4) 0; }
    .candidate { display:flex; flex-direction:row; align-items:start; gap:var(--ui-space-3); }
    .candidate input { margin-top:var(--ui-space-2); }
    .text { min-width:0; overflow-wrap:anywhere; }
    .title { font-weight:600; }
    .metadata { display:flex; flex-wrap:wrap; gap:var(--ui-space-3); color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    .native { display:block; font-size:var(--ui-text-xs); margin-top:var(--ui-space-2); }
    .error { color:var(--ui-danger); }
    .scope { margin-top:var(--ui-space-5); }
    footer { border-top:1px solid var(--ui-border); display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--ui-space-4); }
    .actions { align-items:center; margin-left:auto; }
    progress { width:100%; accent-color:var(--ui-text); }
    @media(max-width:600px) { header,main,footer { padding:var(--ui-space-4); } .actions { width:100%; justify-content:end; } }
  `;
  override updated(changed:Map<string,unknown>) {
    if (changed.has('open') && this.open && !this.batch) void this.recover();
    if (changed.has('batch') && this.batch?.state==='preview') this.selected=new Set(this.batch.items.map(item=>item.id));
  }
  override disconnectedCallback() { this.generation++; this.processing=false; super.disconnectedCallback(); }
  private async request(path:string,body?:unknown):Promise<ChatPurgeBatch> {
    const response=await fetch(apiPath(remoteChatPath(this.host,path)),body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {});
    if (!response.ok) throw new Error(await response.text());
    return response.json() as Promise<ChatPurgeBatch>;
  }
  private remember() { if (this.batch) localStorage.setItem(receiptKey(this.host),this.batch.id); }
  private async recover() {
    const id=localStorage.getItem(receiptKey(this.host));
    this.busy=true;
    try {
      const response=await fetch(apiPath(remoteChatPath(this.host,'/api/sdk-chat-purges')));
      if (!response.ok) throw new Error(await response.text());
      this.unfinished=((await response.json()) as {batches:ChatPurgeBatch[]}).batches;
      if (id) this.batch=await this.request(`/api/sdk-chat-purges/${encodeURIComponent(id)}`);
      else if (this.unfinished.length) {this.batch=this.unfinished[0];this.remember();}
    }
    catch (error) { this.error=`Could not load the saved purge receipt. ${String(error)}`; }
    finally { this.busy=false; }
  }
  private async preview() {
    this.busy=true; this.error=''; this.confirmation='';
    try { this.batch=await this.request('/api/sdk-chat-purges',{cutoff:new Date(`${this.cutoff}T00:00:00`).toISOString()}); this.remember(); }
    catch (error) { this.error=String(error); }
    finally { this.busy=false; }
  }
  private async confirm() {
    if (!this.batch || this.confirmation!=='PURGE' || !this.selected.size) return;
    this.busy=true; this.error='';
    try { this.batch=await this.request(`/api/sdk-chat-purges/${this.batch.id}`,{action:'confirm',ids:[...this.selected],confirmation:this.confirmation}); this.remember(); await this.process(); }
    catch (error) { this.error=`Purge may have been accepted. Reload its receipt before retrying. ${String(error)}`; }
    finally { this.busy=false; }
  }
  private async process() {
    if (!this.batch) return;
    this.processing=true; this.error=''; const generation=++this.generation;
    try {
      this.batch=await this.request(`/api/sdk-chat-purges/${this.batch.id}`);
      while (this.processing && generation===this.generation && this.batch.state==='running') {
        this.batch=await this.request(`/api/sdk-chat-purges/${this.batch.id}`,{action:'step'});
        if (this.batch.items.some(item=>item.state==='failed')) {this.error='Cleanup paused on a failed item. Review its details and retry when ready.'; break;}
      }
      await sdkChats.refresh();
      this.dispatchEvent(new CustomEvent('purge-progress',{bubbles:true,composed:true}));
    } catch (error) { this.error=`Processing paused. The saved receipt can be resumed. ${String(error)}`; }
    finally { this.processing=false; }
  }
  private dismiss() { this.processing=false; this.generation++; this.open=false; this.dispatchEvent(new CustomEvent('dismiss',{bubbles:true,composed:true})); }
  private toggle(id:string,checked:boolean) { const next=new Set(this.selected);if(checked)next.add(id);else next.delete(id);this.selected=next; }
  private newPreview() { this.batch=undefined;this.confirmation='';this.error='';localStorage.removeItem(receiptKey(this.host)); }
  private chatWord(count:number) {return count===1?'chat':'chats';}
  override render() {
    const batch=this.batch, preview=batch?.state==='preview';
    const done=batch?.items.filter(item=>['purged','skipped','unselected'].includes(item.state)).length || 0;
    const purged=batch?.items.filter(item=>item.state==='purged') || [];
    return html`<mux-ui-dialog size="wide" label="Purge archived chats" .open=${this.open} @dismiss=${this.dismiss}><div class="surface">
      <header><h2>Purge archived chats</h2><p class="muted">Permanently remove old archived chats from ${sdkChats.remoteHosts.find(host=>host.id===this.host)?.name || this.host || 'this machine'}.</p></header>
      <main>${this.unfinished.length>1 ? html`<mux-ui-select label="Unfinished cleanup" .value=${this.batch?.id || ''} .options=${this.unfinished.map(receipt=>({value:receipt.id,label:`${new Date(receipt.createdAt).toLocaleString()} (${receipt.items.filter(item=>item.state==='pending'||item.state==='failed'||item.state==='removing').length} remaining)`}))} ?disabled=${this.processing || this.busy} @change=${(event:Event)=>{const id=(event.target as MuxUISelect).value;this.batch=this.unfinished.find(batch=>batch.id===id);this.remember();}}></mux-ui-select>` : nothing}${!batch ? html`<div class="controls"><mux-ui-select label="Machine" size="small" .value=${this.host} .options=${[{value:'',label:'This machine'},...sdkChats.remoteHosts.filter(host=>host.state==='connected').map(host=>({value:host.id,label:host.name}))]} ?disabled=${this.busy} @change=${(event:Event)=>{this.host=(event.target as MuxUISelect).value;void this.recover();}}></mux-ui-select><label>Archived before<input type="date" .value=${this.cutoff} max=${new Date().toISOString().slice(0,10)} @input=${(event:Event)=>{this.cutoff=(event.target as HTMLInputElement).value;}}></label><mux-ui-button ?disabled=${this.busy || !this.cutoff} @click=${this.preview}>Preview eligible chats</mux-ui-button></div><p class="muted">The cutoff uses the archive date. Chats without a recorded archive date stay archived.</p>` : html`
        <p><strong>${preview ? `${batch.items.length} eligible ${this.chatWord(batch.items.length)}` : batch.state==='complete' ? `${purged.length} ${this.chatWord(purged.length)} permanently removed` : 'Purge in progress'}</strong></p>
        ${preview ? html`<p>Removes owned transcripts, goals, Notes, recordings and unshared attachments. Project files, shared memory and Work records are preserved.</p>` : nothing}
        <p class="muted">Archived before ${new Date(batch.cutoff).toLocaleDateString()}. ${batch.missingDates} missing archive dates; ${batch.excluded} waiting for another operation.</p>
        ${batch.more ? html`<p>Showing the oldest 500 chats. Start another preview after this batch to review more.</p>` : nothing}
        ${!preview ? html`<progress aria-label="Purge progress" .max=${batch.items.length || 1} .value=${done}></progress><p role="status">${done} of ${batch.items.length} processed.</p>` : batch.items.length ? html`<label class="all"><input type="checkbox" .checked=${this.selected.size===batch.items.length} @change=${(event:Event)=>{this.selected=(event.target as HTMLInputElement).checked ? new Set(batch.items.map(item=>item.id)) : new Set();}}>Select all ${batch.items.length} ${this.chatWord(batch.items.length)}</label>` : html`<p>No chats match this cutoff.</p>`}
        <ul>${batch.items.map(item=>html`<li><label class="candidate">${preview ? html`<input type="checkbox" aria-label=${`Select ${item.title || item.id}`} .checked=${this.selected.has(item.id)} @change=${(event:Event)=>this.toggle(item.id,(event.target as HTMLInputElement).checked)}>` : nothing}<span class="text"><span class="title">${item.title || `Purged chat ${item.id.slice(0,8)}`}</span><span class="metadata"><span>${sdkHarnessLabel(item.harness as SDKHarnessName) || item.harness}</span><span>Archived ${new Date(item.archivedAt).toLocaleDateString()}</span><span>${({eligible:'Eligible',pending:'Waiting',removing:'Removing',purged:'Permanently removed',skipped:'Skipped',unselected:'Not selected',failed:'Cleanup failed'} as Record<string,string>)[item.state]}</span></span><span class="native">${item.native}</span>${item.detail ? html`<p class=${item.state==='failed' ? 'error' : 'muted'}>${item.detail}</p>` : nothing}</span></label></li>`)}</ul>
        ${batch.state==='complete' ? html`<p>${purged.reduce((sum,item)=>sum+item.fileBytes,0).toLocaleString()} observed bytes of owned files removed. Native storage is reported separately. ${batch.sqlite}</p>` : nothing}
      `}
      ${(!batch || preview) ? html`<div class="scope"><p>Removes Muxterm transcripts, goals and observations, Notes and recordings owned by each chat, and attachments with no surviving references. Supported native cleanup appears in the preview.</p><p class="muted">Work records keep a purged-chat reference. Project files, shared memory, shared attachments and active chats are preserved. This cannot be undone.</p></div>` : nothing}
      ${this.error ? html`<p role="alert" class="error">${this.error}</p>` : nothing}</main>
      <footer>${preview && batch.items.length ? html`<mux-ui-text-field label="Type PURGE to confirm" aria-label="Type PURGE to confirm" size="small" autocomplete="off" .value=${this.confirmation} @input=${(event:Event)=>{this.confirmation=(event.target as MuxUITextField).value;}}></mux-ui-text-field>` : nothing}<div class="actions">
        <mux-ui-button variant="quiet" @click=${this.dismiss}>${this.processing ? 'Pause and close' : 'Close'}</mux-ui-button>
        ${this.error && !this.processing ? html`<mux-ui-button variant="quiet" @click=${this.recover}>Reload receipt</mux-ui-button>` : nothing}
        ${batch?.state==='running' && !this.processing ? html`<mux-ui-button ?disabled=${this.busy} @click=${this.process}>Resume cleanup</mux-ui-button>` : nothing}
        ${preview ? html`<mux-ui-button variant="quiet" ?disabled=${this.busy} @click=${this.newPreview}>Change cutoff</mux-ui-button><mux-ui-button tone="danger" ?disabled=${this.busy || this.confirmation!=='PURGE' || !this.selected.size} @click=${this.confirm}>Permanently purge ${this.selected.size} ${this.chatWord(this.selected.size)}</mux-ui-button>` : batch?.state==='complete' ? html`<mux-ui-button @click=${this.newPreview}>New preview</mux-ui-button>` : nothing}
      </div></footer>
    </div></mux-ui-dialog>`;
  }
}

import { browserStorageKey } from '../lib/browser-storage.js';
import { markMissingChat } from '../lib/missing-chats.js';
import { NotificationErrors } from '../lib/notification-errors.js';
import { notificationFetch as fetch, isConnectionRecoveryError, isManagedRequestError } from '../lib/app-notifications.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { apiPath, apiPathForHost } from '../lib/base-path.js';
import { remoteChatPath } from '../lib/remote-chat-routes.js';
import { sdkChats, sdkHarnessLabel, type SDKHarnessName } from '../lib/sdk-chats.js';
import '../ui/dialog.js';
import '../ui/button.js';
import '../ui/select.js';
import '../ui/text-field.js';
import type {ChisoUISelect} from '../ui/select.js';
import type {ChisoUITextField} from '../ui/text-field.js';

export interface ChatPurgeItem { id:string; title?:string; harness:string; projectPath?:string; archivedAt:string; state:string; detail?:string; native:string; fileBytes:number }
export interface ChatPurgeBatch { id:string; createdAt:string; cutoff:string; state:string; missingDates:number; excluded:number; more:boolean; items:ChatPurgeItem[]; sqlite:string }
const receiptKey = (host:string) => browserStorageKey(`chiso-chat-purge:${host || 'local'}`);
const PAGE_SIZE=25;
@customElement('chiso-chat-purge')
export class ChisoChatPurge extends LitElement {
  private readonly notificationErrors = new NotificationErrors(this);
  @property({type:Boolean}) open = false;
  @property() host = '';
  @property() chatId = '';
  @property({attribute:false}) batch?:ChatPurgeBatch;
  @state() private cutoff = '';
  @state() private search = '';
  @state() private project = '';
  @state() private harness = '';
  @state() private page = 0;
  @state() private selected = new Set<string>();
  @state() private unfinished:ChatPurgeBatch[]=[];
  @state() private confirming = false;
  @state() private confirmationUncertain = false;
  @state() private scope = '';
  @state() private busy = false;
  @state() private processing = false;
  @state() private error = '';
  @state() private errorManaged = false;
  private generation = 0;
  private confirmationTrigger?:HTMLElement;
  static override styles = css`
    :host { display:contents; font:var(--ui-text-sm)/1.5 var(--ui-font-sans); color:var(--ui-text); }
    * { box-sizing:border-box; }
    .surface { display:flex; flex-direction:column; height:100%; min-height:0; }
    header,footer { padding:var(--ui-space-4) var(--ui-space-5); flex:none; }
    header { border-bottom:1px solid var(--ui-border); }
    h2 { margin:0 0 var(--ui-space-2); font-size:var(--ui-text-lg); font-weight:600; }
    p { margin:var(--ui-space-2) 0; max-width:72ch; }
    .muted,small { color:var(--ui-text-muted); }
    main { overflow:auto; padding:var(--ui-space-4) var(--ui-space-5); min-height:0; flex:1; }
    .controls,.actions { display:flex; flex-wrap:wrap; align-items:end; gap:var(--ui-space-4); }
    label { display:flex; flex-direction:column; gap:var(--ui-space-2); }
    input { min-height:var(--ui-control-md); border:1px solid var(--ui-border); border-radius:var(--ui-radius-sm); padding:var(--ui-space-2) var(--ui-space-3); background:var(--ui-surface); color:var(--ui-text); font:inherit; }
    input:focus-visible { outline:2px solid var(--ui-focus); outline-offset:2px; }
    input[type=date] { width:100%; min-width:0; }
    input[type=checkbox] { accent-color:var(--ui-text); width:var(--ui-icon-md); height:var(--ui-icon-md); min-height:var(--ui-icon-md); flex:none; }
    .all { flex-direction:row; align-items:center; margin:var(--ui-space-5) 0 var(--ui-space-3); }
    ul { list-style:none; padding:0; margin:var(--ui-space-3) 0; border-top:1px solid var(--ui-border); }
    li { border-bottom:1px solid var(--ui-border); padding:var(--ui-space-3) 0; }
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
    .filters { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:var(--ui-space-3); margin:var(--ui-space-3) 0; }
    chiso-ui-text-field { display:block; }
    .summary,.pagination { display:flex; align-items:center; justify-content:space-between; gap:var(--ui-space-3); flex-wrap:wrap; }
    .all { margin:0; }
    .confirmation { padding:var(--ui-space-5); max-height:70dvh; overflow:auto; }
    .confirmation ul { max-height:25dvh; overflow:auto; }
    .confirmation .actions { justify-content:end; margin-top:var(--ui-space-5); }
    details { margin-top:var(--ui-space-3); color:var(--ui-text-muted); font-size:var(--ui-text-xs); }
    summary { cursor:pointer; }
    @media(max-width:450px) { .filters { grid-template-columns:1fr 1fr; } .filters > :last-child { grid-column:1 / -1; } }
    @media(max-width:600px) { header,main,footer { padding:var(--ui-space-4); } .actions { width:100%; justify-content:end; } }
  `;
  override updated(changed:Map<string,unknown>) {
    if (changed.has('open') && this.open && !this.batch) void this.load();
  }
  override disconnectedCallback() { this.generation++; this.processing=false; super.disconnectedCallback(); }
  private async request(path:string,body?:unknown,host=this.host):Promise<ChatPurgeBatch> {
    const response=await fetch(apiPath(remoteChatPath(host,path)),{cache:'no-store',...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
    if (!response.ok) throw new Error(await response.text());
    return response.json() as Promise<ChatPurgeBatch>;
  }
  private remember() { if (this.batch) localStorage.setItem(receiptKey(this.host),this.batch.id); }
  private async load() {
    this.busy=true; this.error='';this.errorManaged=false; this.selected=new Set(); this.confirming=false; this.confirmationUncertain=false; this.page=0;
    try {
      const response=await fetch(apiPath(remoteChatPath(this.host,'/api/sdk-chat-purges')));
      if (!response.ok) throw new Error(await response.text());
      this.unfinished=((await response.json()) as {batches:ChatPurgeBatch[]}).batches;
      const saved=localStorage.getItem(receiptKey(this.host));
      // Only resume a receipt on explicit request. A new context action must
      // never inherit an unrelated bulk selection from a previous dialog.
      if (saved && !this.unfinished.some(batch=>batch.id===saved)) localStorage.removeItem(receiptKey(this.host));
      this.batch=await this.request('/api/sdk-chat-purges',this.chatId ? {ids:[this.chatId]} : {});
      if (this.chatId && this.batch.items.length) {
        this.selected=new Set(this.batch.items.map(item=>item.id));
        this.scope=`This archived chat on ${this.machineName()}`; this.confirming=true;
        this.focusConfirmation();
      }
    } catch (error) { this.fail('Could not load archived chats. ',error); }
    finally { this.busy=false; }
  }
  private async reloadReceipt() {
    if (!this.batch) return;
    this.busy=true;
    try {this.batch=await this.request(`/api/sdk-chat-purges/${this.batch.id}`);this.confirmationUncertain=false;this.error='';this.errorManaged=false;}
    catch(error) {this.fail('Could not reload the receipt. ',error);}
    finally {this.busy=false;}
  }
  private async confirm() {
    if (!this.batch || !this.selected.size || this.busy || this.confirmationUncertain) return;
    this.busy=true; this.error='';this.errorManaged=false; this.remember();
    try {
      this.batch=await this.request(`/api/sdk-chat-purges/${this.batch.id}`,{action:'confirm',ids:[...this.selected],confirmed:true});
      this.confirming=false; await this.process();
    } catch (error) {
      this.confirming=false;
      this.confirmationUncertain=true;
      this.fail('Confirmation may have been accepted. Reload the receipt before retrying. ',error);
      // Reconcile before exposing any further confirmation attempt.
      await this.reloadReceipt();
    } finally { this.busy=false; }
  }
  private fail(prefix:string,error:unknown) {
    this.errorManaged=isManagedRequestError(error);
    this.error=prefix+String(error);
  }
  private async reconcileProgress(batch:ChatPurgeBatch,host:string) {
    for(const item of batch.items) if(item.state==='purged') markMissingChat(apiPathForHost(host,`/api/sdk-chats/${encodeURIComponent(item.id)}`));
    await sdkChats.refresh();
    this.dispatchEvent(new CustomEvent('purge-progress',{bubbles:true,composed:true}));
  }
  private async process() {
    if (!this.batch || this.processing) return;
    const id=this.batch.id,host=this.host,generation=++this.generation;
    this.processing=true; this.error='';this.errorManaged=false;
    try {
      const receipt=await this.request(`/api/sdk-chat-purges/${id}`,undefined,host);
      if(generation!==this.generation) return;
      this.batch=receipt;
      while (this.processing && generation===this.generation && this.batch.state==='running') {
        const next=await this.request(`/api/sdk-chat-purges/${id}`,{action:'step'},host);
        if(generation!==this.generation) return;
        this.batch=next;
        if (this.batch.items.some(item=>item.state==='failed')) {this.error='Cleanup paused. Fix the failed item, then retry remaining chats.'; break;}
      }
      await this.reconcileProgress(this.batch,host);
    } catch (error) {
      if(isConnectionRecoveryError(error)) {
        try {
          // The step may have committed. Read its durable receipt before any
          // retry; a completed batch needs no further action or announcement.
          const receipt=await this.request(`/api/sdk-chat-purges/${id}`,undefined,host);
          if(generation!==this.generation) return;
          this.batch=receipt;
          await this.reconcileProgress(receipt,host);
          if(receipt.state==='complete') return;
        } catch { /* Keep uncertainty local; never replay an unconfirmed step. */ }
      }
      if(generation===this.generation) this.fail('Processing paused. Reload the saved receipt or retry remaining chats. ',error);
    } finally { if(generation===this.generation) this.processing=false; }
  }
  private dismiss() { this.processing=false; this.generation++; this.open=false; this.dispatchEvent(new CustomEvent('dismiss',{bubbles:true,composed:true})); }
  private cancelConfirmation() {
    if (this.chatId) this.dismiss();
    else {this.confirming=false;requestAnimationFrame(()=>this.confirmationTrigger?.focus());}
  }
  private focusConfirmation() {requestAnimationFrame(()=>this.renderRoot.querySelector<HTMLElement>('[data-confirm-cancel]')?.focus());}
  private toggle(id:string,checked:boolean) { const next=new Set(this.selected);if(checked)next.add(id);else next.delete(id);this.selected=next; }
  private filterChanged() {this.selected=new Set();this.page=0;}
  private matching() {
    const query=this.search.trim().toLocaleLowerCase();
    return (this.batch?.items || []).filter(item=>(!query || `${item.title || ''} ${item.projectPath || ''} ${item.id}`.toLocaleLowerCase().includes(query)) && (!this.project || item.projectPath===this.project) && (!this.harness || item.harness===this.harness) && (!this.cutoff || (this.hasDate(item) && item.archivedAt < new Date(`${this.cutoff}T00:00:00`).toISOString())));
  }
  private hasDate(item:ChatPurgeItem) {return !item.archivedAt.startsWith('0001-');}
  private projectName(path:string) {return sdkChats.projects.find(project=>project.path===path && (project.remoteHost || '')===this.host)?.name || path || 'No project';}
  private ask(empty=false) {
    if (!this.batch || this.confirmationUncertain) return;
    this.confirmationTrigger=this.shadowRoot?.activeElement as HTMLElement || undefined;
    if (empty) this.selected=new Set(this.batch.items.map(item=>item.id));
    this.scope=empty ? `All ${this.selected.size} available archived chats on ${this.machineName()}, ignoring filters` : `${this.selected.size} selected ${this.chatWord(this.selected.size)}`;
    this.confirming=true;this.focusConfirmation();
  }
  private machineName() {return sdkChats.remoteHosts.find(host=>host.id===this.host)?.name || this.host || 'this machine';}
  private chatWord(count:number) {return count===1?'chat':'chats';}
  private details(items:ChatPurgeItem[]) {
    return html`<details><summary>Cleanup details</summary><p>Removes owned transcripts, goals, Notes, recordings and unshared attachments. Project files, shared memory and Work records are preserved. Native history may remain.</p><ul>${items.map(item=>html`<li>${item.title || item.id}: ${item.native}${item.detail ? html` — ${item.detail}` : nothing}</li>`)}</ul>${this.batch?.state==='complete' ? html`<p>${items.reduce((sum,item)=>sum+item.fileBytes,0).toLocaleString()} observed bytes removed. ${this.batch.sqlite}</p>` : nothing}</details>`;
  }
  override render() {
    const batch=this.batch, preview=batch?.state==='preview', matches=this.matching();
    const targets=batch?.items.filter(item=>this.selected.has(item.id)) || [];
    const results=batch?.items.filter(item=>item.state!=='unselected') || [];
    const purged=results.filter(item=>item.state==='purged').length;
    const done=results.filter(item=>['purged','skipped'].includes(item.state)).length;
    const pages=Math.max(1,Math.ceil(matches.length/PAGE_SIZE));
    const page=Math.min(this.page,pages-1);
    return html`<chiso-ui-dialog size="standard" label="Clean up archived chats" .open=${this.open && !this.confirming} @dismiss=${(event:Event)=>{event.stopPropagation();this.dismiss();}}><div class="surface">
      <header><h2>Clean up archived chats</h2><p class="muted">Choose archived chats to permanently delete from ${this.machineName()}.</p></header>
      <main>
        ${this.unfinished.length && preview ? html`<div class="actions">${this.unfinished.map(receipt=>html`<chiso-ui-button size="small" variant="quiet" @click=${()=>{this.batch=receipt;this.remember();}}>Resume cleanup (${receipt.items.filter(item=>['pending','failed','removing'].includes(item.state)).length} remaining)</chiso-ui-button>`)}</div>` : nothing}
        ${!this.chatId && preview ? html`
          ${sdkChats.remoteHosts.some(host=>host.state==='connected') ? html`<chiso-ui-select label="Machine" size="small" .value=${this.host} .options=${[{value:'',label:'This machine'},...sdkChats.remoteHosts.filter(host=>host.state==='connected').map(host=>({value:host.id,label:host.name}))]} @change=${(event:Event)=>{this.host=(event.target as ChisoUISelect).value;this.batch=undefined;this.project='';this.harness='';void this.load();}}></chiso-ui-select>` : nothing}
          <chiso-ui-text-field label="Search archived chats" size="small" .value=${this.search} @input=${(event:Event)=>{this.search=(event.target as ChisoUITextField).value;this.filterChanged();}}></chiso-ui-text-field>
          <div class="filters">
            <chiso-ui-select label="Project" size="small" .value=${this.project} .options=${[{value:'',label:'All projects'},...[...new Set(batch.items.map(item=>item.projectPath).filter((path):path is string=>!!path))].sort().map(path=>({value:path,label:this.projectName(path)}))]} @change=${(event:Event)=>{this.project=(event.target as ChisoUISelect).value;this.filterChanged();}}></chiso-ui-select>
            <chiso-ui-select label="Harness" size="small" .value=${this.harness} .options=${[{value:'',label:'All harnesses'},...[...new Set(batch.items.map(item=>item.harness))].sort().map(value=>({value,label:sdkHarnessLabel(value as SDKHarnessName) || value}))]} @change=${(event:Event)=>{this.harness=(event.target as ChisoUISelect).value;this.filterChanged();}}></chiso-ui-select>
            <label>Archived before (optional)<input type="date" .value=${this.cutoff} @input=${(event:Event)=>{this.cutoff=(event.target as HTMLInputElement).value;this.filterChanged();}}></label>
          </div>
          <div class="summary"><label class="all"><input type="checkbox" aria-label="Select all matching chats" .checked=${!!matches.length && this.selected.size===matches.length} .indeterminate=${this.selected.size>0 && this.selected.size<matches.length} ?disabled=${!matches.length} @change=${(event:Event)=>{this.selected=(event.target as HTMLInputElement).checked ? new Set(matches.map(item=>item.id)) : new Set();}}>All ${matches.length} matching</label><span role="status">${this.selected.size} selected across all pages</span></div>
          <ul>${matches.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map(item=>html`<li><label class="candidate"><input type="checkbox" aria-label=${`Select ${item.title || item.id}`} .checked=${this.selected.has(item.id)} @change=${(event:Event)=>this.toggle(item.id,(event.target as HTMLInputElement).checked)}><span class="text"><span class="title">${item.title || item.id}</span><span class="metadata"><span>${this.projectName(item.projectPath || '')}</span><span>${sdkHarnessLabel(item.harness as SDKHarnessName) || item.harness}</span><span>${this.hasDate(item) ? `Archived ${new Date(item.archivedAt).toLocaleDateString()}` : 'Archive date unavailable'}</span></span></span></label></li>`)}</ul>
          ${!matches.length ? html`<p role="status">${batch.items.length ? 'No archived chats match these filters.' : 'No archived chats available to delete.'}</p>` : html`<div class="pagination"><span>${page*PAGE_SIZE+1}–${Math.min((page+1)*PAGE_SIZE,matches.length)} of ${matches.length} matching</span>${pages>1 ? html`<div class="actions"><chiso-ui-button size="small" variant="quiet" ?disabled=${page===0} @click=${()=>{this.page=page-1;}}>Previous</chiso-ui-button><span>Page ${page+1} of ${pages}</span><chiso-ui-button size="small" variant="quiet" ?disabled=${page+1===pages} @click=${()=>{this.page=page+1;}}>Next</chiso-ui-button></div>` : nothing}</div>`}
          ${batch.excluded ? html`<p class="muted">${batch.excluded} archived chats are busy or waiting for another operation and will stay archived.</p>` : nothing}
        ` : batch && !preview ? html`
          <p role="status"><strong>${purged} ${this.chatWord(purged)} permanently deleted</strong>${results.some(item=>item.state==='skipped') ? `; ${results.filter(item=>item.state==='skipped').length} skipped` : ''}</p>
          ${batch.state==='running' ? html`<progress aria-label="Cleanup progress" .max=${results.length || 1} .value=${done}></progress><p>${done} of ${results.length} processed${this.processing ? '…' : '.'}</p>` : nothing}
          ${results.filter(item=>['failed','skipped'].includes(item.state)).map(item=>html`<p class=${item.state==='failed'?'error':'muted'}>${item.title || item.id}: ${item.detail}</p>`)}
          ${this.details(results)}
        ` : html`<p role="status">${this.busy ? 'Loading archived chats…' : this.chatId ? 'This chat is no longer available to delete. It may have been restored or be busy.' : 'Archived chats could not be loaded.'}</p>`}
        ${this.error ? html`<p role="alert" ?data-notification-managed=${this.errorManaged} class="error">${this.error}</p>` : nothing}
      </main>
      <footer>${preview && !this.chatId ? html`<chiso-ui-button variant="quiet" tone="danger" ?disabled=${this.busy || this.confirmationUncertain || !batch.items.length} @click=${()=>this.ask(true)}>Empty archived…</chiso-ui-button>` : nothing}<div class="actions">
        <chiso-ui-button variant="quiet" @click=${this.dismiss}>${this.processing ? 'Pause and close' : 'Close'}</chiso-ui-button>
        ${this.error && !batch ? html`<chiso-ui-button @click=${this.load}>Try again</chiso-ui-button>` : nothing}
        ${this.error && batch ? html`<chiso-ui-button variant="quiet" ?disabled=${this.busy || this.processing} @click=${this.reloadReceipt}>Reload receipt</chiso-ui-button>` : nothing}
        ${batch?.state==='running' && !this.processing ? html`<chiso-ui-button ?disabled=${this.busy} @click=${this.process}>Retry remaining chats</chiso-ui-button>` : nothing}
        ${preview && !this.chatId ? html`<chiso-ui-button tone="danger" ?disabled=${this.busy || this.confirmationUncertain || !this.selected.size} @click=${()=>this.ask()}>Delete selected (${this.selected.size})…</chiso-ui-button>` : nothing}
        ${batch?.state==='complete' && !this.chatId ? html`<chiso-ui-button @click=${this.load}>Back to archived chats</chiso-ui-button>` : nothing}
      </div></footer>
    </div></chiso-ui-dialog>
    <chiso-ui-dialog size="compact" label="Delete archived chats permanently?" .open=${this.open && this.confirming} @dismiss=${(event:Event)=>{event.stopPropagation();this.cancelConfirmation();}}><div class="confirmation">
      <h2>Delete ${targets.length} ${this.chatWord(targets.length)} permanently?</h2><p>${this.scope}.</p>
      <ul>${targets.map(item=>html`<li>${item.title || item.id}</li>`)}</ul>
      <p>Deletes their transcripts, Notes, recordings and unshared attachments. This cannot be undone.</p>
      ${this.details(targets)}
      <div class="actions"><chiso-ui-button data-confirm-cancel variant="quiet" ?disabled=${this.busy} @click=${this.cancelConfirmation}>Cancel</chiso-ui-button><chiso-ui-button tone="danger" ?disabled=${this.busy || !targets.length} @click=${this.confirm}>${this.busy ? 'Deleting…' : `Delete permanently (${targets.length})`}</chiso-ui-button></div>
    </div></chiso-ui-dialog>`;
  }
}
